"""Puente entre la interfaz web y un procesador Crestron por CIP.

La interfaz habla con este servicio por HTTP y WebSocket. Este servicio habla con la
MC3 como si fuera un panel táctil (un IP ID de panel).

Uso rápido:
    python -m bridge.server --demo                 # casa simulada, sin hardware
    python -m bridge.server --config house.real.json --read-only    # procesador real
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import os
import re
import secrets
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any

from aiohttp import WSMsgType, web
from pycrestron_cip import (
    AuthError,
    CipClient,
    CipError,
    ConnectionState,
    IpidNotDefinedError,
    JoinType,
    JoinUpdate,
)

log = logging.getLogger("bridge")

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"

# Qué joins necesita cada tipo de dispositivo. "feedback" siempre es opcional.
REQUIRED_JOINS: dict[str, tuple[str, ...]] = {
    "light": (),
    "scene": ("press",),
    "shade": ("up", "down"),
    "sensor": (),
    "audio": (),
    "tv": (),
}
SENSOR_KINDS = ("digital", "analog", "serial")
SHADE_ACTIONS = ("up", "down", "stop")
AUDIO_PRESS = ("volume_up", "volume_down", "play", "pause", "next", "previous")
AUDIO_TEXT = ("title", "artist", "album", "source_name")
# Televisores: comparten con el audio encendido, volumen, silencio y entradas ('sources').
MEDIA = ("audio", "tv")
TV_PRESS = ("channel_up", "channel_down")
TV_KEYS = ("up", "down", "left", "right", "ok", "back", "home", "menu", "info", "guide", "exit",
           "play", "pause", "rewind", "forward")
LIGHT_TONES = ("warm", "neutral", "white", "color")  # 'color': bombillo de colores (RGB)
SHADE_STYLES = ("roller", "drape", "slide")  # slide: un solo paño que corre de lado a lado
ROOM_ICONS = ("sofa", "bed", "kitchen", "dining", "bath", "office", "kids", "tv", "garden", "door", "stairs", "home")

# Campos que son números de join o enteros de escala.
INT_FIELDS = (
    "press", "feedback", "level", "level_max", "level_set",
    "cct", "cct_set", "cct_raw_max", "cct_min", "cct_max",
    "up", "down", "stop", "position", "position_set", "position_max",
    "power", "power_feedback", "volume", "volume_set", "volume_max", "mute", "mute_feedback",
    "power_on", "power_off", "channel",
    *AUDIO_PRESS, *AUDIO_TEXT, *TV_PRESS, *SENSOR_KINDS,
)

# Si una cortina no dice cuánto tarda, se asume este recorrido para dejar de mostrarla en movimiento.
DEFAULT_TRAVEL_S = 20.0
# Posición estimada de las cortinas: se guarda para no perderla cada vez que el puente se reinicia.
SHADE_STATE_FILE = ROOT / "estado-cortinas.json"
# Una parada que llega a menos de esto del final del recorrido cuenta como llegada al tope.
SHADE_END_MARGIN_S = 2.0


# --------------------------------------------------------------------------------------
# Configuración
# --------------------------------------------------------------------------------------


class ConfigError(ValueError):
    """El archivo de configuración tiene un problema que hay que corregir."""


def _as_int(value: Any, where: str) -> int:
    try:
        return int(str(value), 0)  # acepta 3, "3" y "0x03"
    except (TypeError, ValueError):
        raise ConfigError(f"{where}: se esperaba un número y llegó {value!r}") from None


def _as_float(value: Any, where: str) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ConfigError(f"{where}: se esperaba un número y llegó {value!r}") from None


def slug(text: str) -> str:
    """'Habitación principal' -> 'habitacion-principal'. Sirve de id estable para las URLs."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-") or "cuarto"


def _as_ref(value: Any, where: str) -> int | dict[str, int]:
    """Un join normal (entero) o un join de smart object: {"so": id_del_objeto, "join": n}."""
    if isinstance(value, dict):
        if set(value) != {"so", "join"}:
            raise ConfigError(f"{where}: un smart object es {{\"so\": id, \"join\": n}}")
        return {"so": _as_int(value["so"], f"{where}.so"), "join": _as_int(value["join"], f"{where}.join")}
    return _as_int(value, where)


def _media_zone(dev: dict[str, Any]) -> bool:
    """Zona de sonido manejada por medios (pestañas del panel antiguo) y con su Apagar."""
    return bool(dev.get("media_off")) and all("feedback" in s for s in dev.get("sources", []))


def _check_buttons(items: Any, where: str) -> None:
    """Lista de botones simples: {"name", "press"} y, si el panel lo informa, "feedback" (activo)."""
    if not isinstance(items, list):
        raise ConfigError(f"{where} debe ser una lista")
    for i, b in enumerate(items):
        if not isinstance(b, dict) or not b.get("name") or "press" not in b:
            raise ConfigError(f"{where}[{i}] necesita 'name' y 'press'")
        b.setdefault("id", slug(b["name"]))
        b["press"] = _as_ref(b["press"], f"{where}[{i}].press")
        if "feedback" in b:
            b["feedback"] = _as_int(b["feedback"], f"{where}[{i}].feedback")


def build_smart_digital(obj: int, join: int, value: bool) -> bytes:
    """Digital de un smart object: sub-paquete 0x38 con [00 00 00][id] y dentro un digital normal.
    Es el espejo de lo que la librería decodifica al recibir; no está verificado con un procesador real."""
    from pycrestron_cip import protocol as proto
    raw = join - 1
    inner = bytes([3, proto.Cresnet.DIGITAL_REPEAT, raw & 0xFF, (raw >> 8) | (0 if value else 0x80)])
    body = bytes([proto.Cresnet.SMART_OBJECT, 0, 0, 0, obj]) + inner
    return proto.frame(proto.FrameType.DATA, bytes([0, 0, len(body)]) + body)


def _check_plan(plan: Any, where: str) -> None:
    """Un plano 2D es opcional: ancho y alto en metros y, si se quiere, el contorno."""
    if not isinstance(plan, dict):
        raise ConfigError(f"{where}: 'plan' debe ser un objeto")
    for key in ("width", "height"):
        if _as_float(plan.get(key), f"{where}.plan.{key}") <= 0:
            raise ConfigError(f"{where}.plan.{key} debe ser mayor que cero")
    for i, point in enumerate(plan.get("outline", [])):
        if not (isinstance(point, list) and len(point) == 2):
            raise ConfigError(f"{where}.plan.outline[{i}] debe ser [x, y]")
    # 'decor': muebles del plano como un trazo SVG en metros (solo M, L, C, Z y números).
    if "decor" in plan and not (isinstance(plan["decor"], str) and re.fullmatch(r"[MLCZ0-9 .,\-]*", plan["decor"])):
        raise ConfigError(f"{where}.plan.decor debe ser un trazo SVG (M, L, C, Z y números, en metros)")


def load_config(path: Path) -> dict[str, Any]:
    try:
        cfg = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ConfigError(f"No existe el archivo {path}") from None
    except json.JSONDecodeError as err:
        raise ConfigError(f"{path} no es un JSON válido: {err}") from None

    room_ids: set[str] = set()
    for room in cfg.get("rooms", []):
        if not room.get("name"):
            raise ConfigError(f"Un cuarto de 'rooms' no tiene 'name': {room}")
        room.setdefault("id", slug(room["name"]))
        if room["id"] in room_ids:
            raise ConfigError(f"El cuarto '{room['id']}' está repetido en 'rooms'")
        room_ids.add(room["id"])
        if "icon" in room and room["icon"] not in ROOM_ICONS:
            raise ConfigError(f"Cuarto '{room['name']}': icono desconocido {room['icon']!r}. Usa {list(ROOM_ICONS)}")
        if "plan" in room:
            _check_plan(room["plan"], f"Cuarto '{room['name']}'")

    seen: set[str] = set()
    shades = {d.get("id") for d in cfg.get("devices", []) if d.get("type") == "shade"}
    for dev in cfg.get("devices", []):
        dev_id = dev.get("id")
        if not dev_id:
            raise ConfigError(f"Un dispositivo no tiene 'id': {dev}")
        if dev_id in seen:
            raise ConfigError(f"El id '{dev_id}' está repetido")
        seen.add(dev_id)

        kind = dev.get("type")
        if kind not in REQUIRED_JOINS:
            raise ConfigError(f"'{dev_id}': tipo desconocido {kind!r}. Usa {sorted(REQUIRED_JOINS)}")
        for key in REQUIRED_JOINS[kind]:
            if key not in dev:
                raise ConfigError(f"'{dev_id}' ({kind}) necesita el campo '{key}'")
        # Una luz o un audio sin joins se aceptan solo para dibujarlos en el plano, y deben decir que no están probados.
        placeholder = bool(dev.get("speakers") or dev.get("fixtures") or dev.get("plan")) and dev.get("verified") is False
        if kind == "light" and not placeholder and not any(k in dev for k in ("press", "feedback", "level")):
            raise ConfigError(
                f"'{dev_id}' (light) necesita al menos 'press', 'feedback' o 'level'"
                " (o, solo para el plano, 'fixtures' o 'plan' con \"verified\": false)"
            )
        # 'on_by_level': el dimmer no obedece a un botón de prender; se prende fijando el nivel (on_level, 100 por
        # defecto) y se apaga con 0. Necesita 'level_set' (el analógico que fija el nivel) y 'level' (su estado).
        if "on_by_level" in dev:
            if kind != "light" or not dev.get("level_set") or "level" not in dev:
                raise ConfigError(f"'{dev_id}'.on_by_level solo va en una luz con 'level_set' y 'level'")
            dev["on_level"] = _as_float(dev.get("on_level", 100), f"'{dev_id}'.on_level")
        if kind == "light" and "level_set" in dev and "level" not in dev:
            raise ConfigError(f"'{dev_id}': 'level_set' necesita también 'level' para confirmar el nivel")
        if kind == "light" and "cct_set" in dev and "cct" not in dev:
            raise ConfigError(f"'{dev_id}': 'cct_set' necesita también 'cct' para confirmar la temperatura")
        if kind == "light" and dev.get("tone", "warm") not in LIGHT_TONES:
            raise ConfigError(f"'{dev_id}': 'tone' debe ser uno de {list(LIGHT_TONES)}")
        if kind == "shade" and dev.get("style", "roller") not in SHADE_STYLES:
            raise ConfigError(f"'{dev_id}': 'style' debe ser uno de {list(SHADE_STYLES)}")
        if kind == "shade" and "position_set" in dev and "position" not in dev:
            raise ConfigError(f"'{dev_id}': 'position_set' necesita también 'position' para confirmar la posición")
        if kind == "sensor" and not any(k in dev for k in SENSOR_KINDS):
            raise ConfigError(f"'{dev_id}' (sensor) necesita 'digital', 'analog' o 'serial'")
        if kind == "audio" and not (placeholder and dev.get("speakers")) and not any(
            k in dev for k in ("power", "power_feedback", "volume", "volume_set", "volume_up", "mute")
        ):
            raise ConfigError(
                f"'{dev_id}' (audio) necesita al menos 'power', 'volume', 'volume_up' o 'mute'"
                " (o, solo para el plano, 'speakers' con \"verified\": false)"
            )
        if kind == "tv":
            if not any(k in dev for k in ("power", "power_on", "power_feedback", "volume_up", "channel_up", "keys", "sources")):
                raise ConfigError(f"'{dev_id}' (tv) necesita al menos 'power', 'power_on', 'volume_up', 'channel_up', 'keys' o 'sources'")
            if ("power_on" in dev) != ("power_off" in dev):
                raise ConfigError(f"'{dev_id}': 'power_on' y 'power_off' van juntos")
            keys = dev.get("keys", {})
            if not isinstance(keys, dict) or any(k not in TV_KEYS for k in keys):
                raise ConfigError(f"'{dev_id}'.keys: usa solo {list(TV_KEYS)}")
            dev["keys"] = {k: _as_ref(v, f"'{dev_id}'.keys.{k}") for k, v in keys.items()} if keys else {}
            if "digits" in dev:
                if not isinstance(dev["digits"], list) or len(dev["digits"]) != 10:
                    raise ConfigError(f"'{dev_id}'.digits: deben ser 10 joins, del 0 al 9")
                dev["digits"] = [_as_ref(v, f"'{dev_id}'.digits[{i}]") for i, v in enumerate(dev["digits"])]
        if dev.get("scope", "room") not in ("room", "house"):
            raise ConfigError(f"'{dev_id}': 'scope' debe ser 'room' o 'house'")
        for member in dev.get("members", []):
            if kind != "shade" or member not in shades or member == dev_id:
                raise ConfigError(f"'{dev_id}'.members: '{member}' debe ser el id de otra cortina")

        for key in INT_FIELDS:
            if key in dev:
                dev[key] = _as_int(dev[key], f"'{dev_id}'.{key}")
        if "travel_s" in dev:
            dev["travel_s"] = _as_float(dev["travel_s"], f"'{dev_id}'.travel_s")
        # 'panes': cómo se divide la ventana de la cortina, solo para el dibujo (fracciones de 0 a 1):
        # 'split' = altura del travesaño horizontal; 'top' y 'bottom' = dónde va el vertical de cada paño.
        if "panes" in dev:
            panes = dev["panes"]
            if kind != "shade" or not isinstance(panes, dict) or not all(
                isinstance(panes.get(k), (int, float)) and 0 < panes[k] < 1 for k in panes
            ) or not set(panes) <= {"split", "top", "bottom"}:
                raise ConfigError(f"'{dev_id}'.panes debe ser {{\"split\", \"top\", \"bottom\"}} con valores entre 0 y 1, en una cortina")
        if "members_sequential" in dev and (kind != "shade" or not dev.get("members")):
            raise ConfigError(f"'{dev_id}'.members_sequential solo va en un grupo de cortinas ('members')")
        if "members_delay_s" in dev:
            dev["members_delay_s"] = _as_float(dev["members_delay_s"], f"'{dev_id}'.members_delay_s")
        if "members_direct" in dev and (kind != "shade" or not dev.get("members")):
            raise ConfigError(f"'{dev_id}'.members_direct solo va en un grupo de cortinas ('members')")
        # Estado del motor que da el programa (módulo de relés): en alto mientras sube, baja o está parado.
        for key in ("up_feedback", "down_feedback", "stop_feedback"):
            if key in dev:
                if kind != "shade":
                    raise ConfigError(f"'{dev_id}'.{key} solo va en una cortina")
                dev[key] = _as_int(dev[key], f"'{dev_id}'.{key}")
        if "cct" in dev and dev.get("cct_min", 2700) >= dev.get("cct_max", 6500):
            raise ConfigError(f"'{dev_id}': 'cct_min' debe ser menor que 'cct_max'")
        for i, src in enumerate(dev.get("sources", [])):
            # Sin 'press' solo se admite en un equipo sin probar: la fuente se ve pero no se puede elegir todavía.
            if not src.get("name") or ("press" not in src and dev.get("verified") is not False):
                raise ConfigError(f"'{dev_id}'.sources[{i}] necesita 'name' y 'press'"
                                  " (o, mientras no se conozca el join, \"verified\": false en el equipo)")
            src.setdefault("id", slug(src["name"]))
            # 'press' puede ser un botón de smart object: así se pulsa el mismo botón de medio del panel antiguo
            # (DirecTV, Placa, Smart TV...), y el programa de la casa hace el resto (prender, entradas, audio).
            if "press" in src:
                src["press"] = _as_ref(src["press"], f"'{dev_id}'.sources[{i}].press")
            if "feedback" in src:
                src["feedback"] = _as_int(src["feedback"], f"'{dev_id}'.sources[{i}].feedback")
            # 'remote': true (el equipo mismo tiene el control) o el id del equipo cuyo control se muestra.
            if "remote" in src and not isinstance(src["remote"], (bool, str)):
                raise ConfigError(f"'{dev_id}'.sources[{i}].remote debe ser true/false o el id de un equipo")
            # 'controls': botones propios del medio (entradas HDMI/RCA de la placa, FM/AM y presintonías de la radio).
            _check_buttons(src.setdefault("controls", []), f"'{dev_id}'.sources[{i}].controls")
        # 'media_off': botones que apagan los medios del cuarto (el "Apagado" del menú y los apagados de sonido,
        # TV y decodificador), en orden. Es el botón Apagar del panel de medios.
        if "media_off" in dev:
            if kind not in MEDIA or not isinstance(dev["media_off"], list) or not dev["media_off"]:
                raise ConfigError(f"'{dev_id}'.media_off debe ser una lista de joins en un equipo de sonido")
            dev["media_off"] = [_as_ref(r, f"'{dev_id}'.media_off[{i}]") for i, r in enumerate(dev["media_off"])]
        # 'modes': modos de sonido del receptor (Stereo, Pro Logic...). Solo se pulsan.
        if "modes" in dev:
            if kind not in MEDIA:
                raise ConfigError(f"'{dev_id}'.modes solo va en un equipo de sonido o TV")
            _check_buttons(dev["modes"], f"'{dev_id}'.modes")
        if "plan" in dev:
            pos = dev["plan"]
            if not isinstance(pos, dict):
                raise ConfigError(f"'{dev_id}': 'plan' debe ser {{\"x\": ..., \"y\": ...}}")
            pos["x"], pos["y"] = _as_float(pos.get("x"), f"'{dev_id}'.plan.x"), _as_float(pos.get("y"), f"'{dev_id}'.plan.y")
            if "w" in pos:  # ancho de la ventana de una cortina o de la pantalla de una TV, en metros
                if kind not in ("shade", "tv") or _as_float(pos["w"], f"'{dev_id}'.plan.w") <= 0:
                    raise ConfigError(f"'{dev_id}'.plan.w (ancho en metros) solo va en una cortina o una TV y debe ser mayor que cero")
                pos["w"] = float(pos["w"])
            if "wall" in pos:  # pared donde cuelga una TV: el dibujo queda a lo largo de esa pared
                if kind != "tv" or pos["wall"] not in ("top", "bottom", "left", "right"):
                    raise ConfigError(f"'{dev_id}'.plan.wall solo va en una TV y debe ser top, bottom, left o right")
        # 'screen': un equipo (DirecTV, Blu-ray...) que se ve en la pantalla de otra TV del mismo cuarto.
        # En el plano queda ubicado con esa TV, sin dibujo propio.
        if "screen" in dev and (kind != "tv" or not isinstance(dev["screen"], str)):
            raise ConfigError(f"'{dev_id}'.screen debe ser el id de una TV y solo va en una TV")
        if kind == "scene" and "room" not in dev:
            dev.setdefault("scope", "house")  # un ambiente sin cuarto es de toda la casa (se ve en Inicio)
        for i, spk in enumerate(dev.get("speakers", [])):
            if kind not in MEDIA or not isinstance(spk, dict):
                raise ConfigError(f"'{dev_id}'.speakers[{i}] debe ser {{\"x\": ..., \"y\": ...}} en un equipo de sonido")
            spk["x"], spk["y"] = _as_float(spk.get("x"), f"'{dev_id}'.speakers[{i}].x"), _as_float(spk.get("y"), f"'{dev_id}'.speakers[{i}].y")
        for i, fix in enumerate(dev.get("fixtures", [])):
            if kind != "light" or not isinstance(fix, dict):
                raise ConfigError(f"'{dev_id}'.fixtures[{i}] debe ser {{\"x\": ..., \"y\": ...}} en una luz")
            fix["x"], fix["y"] = _as_float(fix.get("x"), f"'{dev_id}'.fixtures[{i}].x"), _as_float(fix.get("y"), f"'{dev_id}'.fixtures[{i}].y")
        dev.setdefault("room", "Casa")
    ids = {d["id"]: d for d in cfg["devices"]}
    for dev in cfg["devices"]:
        for src in dev.get("sources", []):
            if isinstance(src.get("remote"), str) and ids.get(src["remote"], {}).get("type") != "tv":
                raise ConfigError(f"'{dev['id']}': la fuente '{src['name']}' usa el control de '{src['remote']}', que no es una TV de la configuración")
        if "screen" in dev and ids.get(dev["screen"], {}).get("type") != "tv":
            raise ConfigError(f"'{dev['id']}'.screen: '{dev['screen']}' no es una TV de la configuración")
    return cfg


# --------------------------------------------------------------------------------------
# Modelo de la casa
# --------------------------------------------------------------------------------------


def _pct(raw: int, top: int) -> int:
    return max(0, min(100, round(100 * raw / top)))


class House:
    """Traduce entre dispositivos con nombre y joins de Crestron."""

    def __init__(self, cfg: dict[str, Any], panel: CipClient, *, read_only: bool, demo: bool = False) -> None:
        self.name: str = cfg.get("name", "Casa")
        self.devices: dict[str, dict[str, Any]] = {d["id"]: d for d in cfg.get("devices", [])}
        self.rooms = self._rooms(cfg)
        self.panel = panel
        self.read_only = read_only
        self.demo = demo
        self.link: str = ConnectionState.DISCONNECTED.value
        self.link_detail: str = ""
        self.clients: set[web.WebSocketResponse] = set()
        self._tasks: set[asyncio.Task[None]] = set()
        # Las órdenes se ejecutan una tras otra, en el orden en que llegan. Así "Apagar todo" justo
        # después de "Encender" ve las luces ya encendidas y no las salta.
        self.commands = asyncio.Lock()
        # Cortinas: última orden de movimiento (dirección, temporizador, inicio, estimación al empezar).
        self._motion: dict[str, tuple[str, asyncio.TimerHandle, float, float | None]] = {}
        # Cortinas sin sensor con 'travel_s': posición estimada por tiempo, en %. None = aún no se sabe.
        self._estimate: dict[str, float | None] = {}
        self._group_tasks: dict[str, asyncio.Task[None]] = {}  # secuencias de grupos de cortinas en curso
        if not demo:
            self._estimate.update(self._load_estimates())

        # (tipo de join, número) -> dispositivos que lo muestran
        self._index: dict[tuple[str, int], list[str]] = {}
        for dev in self.devices.values():
            for jtype, join in self._feedback_joins(dev):
                self._index.setdefault((jtype.value, join), []).append(dev["id"])

        panel.subscribe(self._on_join)
        panel.subscribe_state(self._on_state)

    @staticmethod
    def _rooms(cfg: dict[str, Any]) -> list[dict[str, Any]]:
        """Los cuartos de 'rooms' en su orden, más los que solo aparecen en los dispositivos."""
        rooms = {r["name"]: dict(r) for r in cfg.get("rooms", [])}
        for dev in cfg.get("devices", []):
            if dev.get("scope", "room") == "room" and dev["type"] != "scene":
                rooms.setdefault(dev["room"], {"id": slug(dev["room"]), "name": dev["room"]})
        return list(rooms.values())

    @staticmethod
    def _feedback_joins(dev: dict[str, Any]) -> list[tuple[JoinType, int]]:
        kind = dev["type"]
        found: list[tuple[JoinType, int]] = []

        def add(key: str, jtype: JoinType) -> None:
            if key in dev:
                found.append((jtype, dev[key]))

        if kind == "light":
            add("feedback", JoinType.DIGITAL)
            add("level", JoinType.ANALOG)
            add("cct", JoinType.ANALOG)
        elif kind == "scene":
            add("feedback", JoinType.DIGITAL)
        elif kind == "shade":
            add("position", JoinType.ANALOG)
            add("up_feedback", JoinType.DIGITAL)
            add("down_feedback", JoinType.DIGITAL)
            add("stop_feedback", JoinType.DIGITAL)
        elif kind == "sensor":
            for k in SENSOR_KINDS:
                add(k, JoinType(k[0]))
        elif kind in MEDIA:
            add("power_feedback", JoinType.DIGITAL)
            add("mute_feedback", JoinType.DIGITAL)
            add("volume", JoinType.ANALOG)
            for k in (*AUDIO_TEXT, "channel"):
                add(k, JoinType.SERIAL)
            found += [(JoinType.DIGITAL, s["feedback"]) for s in dev.get("sources", []) if "feedback" in s]
            found += [(JoinType.DIGITAL, c["feedback"]) for s in dev.get("sources", []) for c in s.get("controls", []) if "feedback" in c]
        return found

    # --- capacidades ----------------------------------------------------------------

    @staticmethod
    def capabilities(dev: dict[str, Any]) -> dict[str, Any]:
        """Lo que la interfaz puede mostrar y ordenar para este dispositivo, según sus joins.

        'read' significa que la casa informa el valor; 'write' que el puente puede cambiarlo.
        La interfaz dibuja solo lo que aparece aquí, así nunca muestra un control que no existe.
        """
        kind = dev["type"]
        caps: dict[str, Any] = {}
        if kind == "light":
            if any(k in dev for k in ("press", "feedback", "level")):  # sin joins (solo plano) no hay nada que ofrecer
                caps["onOff"] = {"read": "feedback" in dev or "level" in dev, "write": "press" in dev or bool(dev.get("on_by_level"))}
            if "level" in dev:
                caps["brightness"] = {"read": True, "write": "level_set" in dev, "min": 0, "max": 100, "unit": "%"}
            if "cct" in dev:
                caps["colorTemperature"] = {
                    "read": True, "write": "cct_set" in dev,
                    "min": dev.get("cct_min", 2700), "max": dev.get("cct_max", 6500), "unit": "K",
                }
        elif kind == "scene":
            caps["activate"] = {"read": "feedback" in dev, "write": True}
        elif kind == "shade":
            caps["openClose"] = {"write": True}
            if "stop" in dev:
                caps["stop"] = {"write": True}
            if "position" in dev:
                caps["position"] = {"read": True, "write": "position_set" in dev, "min": 0, "max": 100, "unit": "%"}
            elif "travel_s" in dev:
                caps["positionEstimate"] = {"read": True, "write": False, "travel_s": dev["travel_s"]}
        elif kind == "sensor":
            caps["reading"] = {"read": True, "unit": dev.get("unit", "")}
        elif kind in MEDIA:
            if any(k in dev for k in ("power", "power_on", "power_feedback")):
                caps["onOff"] = {"read": "power_feedback" in dev, "write": "power" in dev or "power_on" in dev}
                if "power" not in dev and "power_on" in dev:
                    caps["onOff"]["discrete"] = True  # dos botones: encender y apagar
            if _media_zone(dev):
                # Zona de medios: prendida = hay un medio activo (como en el panel antiguo). Se prende con su
                # pestaña y se apaga con Apagar ('media_off'), así que no hay botón de encendido aparte.
                caps["onOff"] = {"read": True, "write": True, "offOnly": True}
            if any(k in dev for k in ("volume", "volume_set", "volume_up", "volume_down")):
                caps["volume"] = {
                    "read": "volume" in dev, "write": "volume_set" in dev,
                    "step": "volume_up" in dev and "volume_down" in dev, "min": 0, "max": 100, "unit": "%",
                }
            if "mute" in dev or "mute_feedback" in dev:
                caps["mute"] = {"read": "mute_feedback" in dev, "write": "mute" in dev}
            if dev.get("sources"):
                caps["sourceSelection"] = {
                    "read": all("feedback" in s for s in dev["sources"]) or "source_name" in dev,
                    "write": any("press" in s for s in dev["sources"]),
                    # 'remote': al elegir esa fuente (por ejemplo la TV) la interfaz muestra el control remoto.
                    # 'write': falso si todavía no se conoce su join; la interfaz la muestra deshabilitada.
                    # 'device': el equipo (TV, DirecTV...) cuyo control remoto se muestra con esa fuente.
                    # 'controls': botones propios de la fuente; 'read' si el panel dice cuál está activo.
                    "options": [{"id": s["id"], "name": s["name"], "remote": bool(s.get("remote")), "write": "press" in s,
                                 **({"device": s["remote"]} if isinstance(s.get("remote"), str) else {}),
                                 **({"controls": [{"id": c["id"], "name": c["name"], "read": "feedback" in c} for c in s["controls"]]}
                                    if s.get("controls") else {})}
                                for s in dev["sources"]],
                }
            if dev.get("media_off"):
                caps["mediaOff"] = {"write": True}
            if dev.get("modes"):
                caps["soundModes"] = {"write": True, "options": [{"id": m["id"], "name": m["name"]} for m in dev["modes"]]}
            playback = [a for a in ("play", "pause", "previous", "next") if a in dev]
            if playback:
                caps["playback"] = {"write": True, "actions": playback}
            fields = [k for k in ("title", "artist", "album") if k in dev]
            if fields:
                caps["metadata"] = {"read": True, "fields": fields}
            if "channel_up" in dev or "channel" in dev:
                caps["channel"] = {"read": "channel" in dev, "write": "channel_up" in dev and "channel_down" in dev}
            if dev.get("digits"):
                caps["keypad"] = {"write": True}
            if dev.get("keys"):
                caps["remoteKeys"] = {"write": True, "keys": [k for k in TV_KEYS if k in dev["keys"]]}
        return caps

    # --- estado -------------------------------------------------------------------

    def state_of(self, dev: dict[str, Any]) -> dict[str, Any]:
        kind = dev["type"]
        p = self.panel
        if kind == "light":
            state: dict[str, Any] = {}
            if "feedback" in dev:
                state["on"] = p.get_digital(dev["feedback"])
            if "level" in dev:
                raw = p.get_analog(dev["level"])
                state["level"] = _pct(raw, dev.get("level_max", 65535))
                state.setdefault("on", raw > 0)  # sin join on/off, encendida = nivel mayor que cero
            if "cct" in dev:
                lo, hi = dev.get("cct_min", 2700), dev.get("cct_max", 6500)
                raw = p.get_analog(dev["cct"])
                state["cct"] = round(lo + (hi - lo) * min(raw, dev.get("cct_raw_max", 65535)) / dev.get("cct_raw_max", 65535))
            return state
        if kind == "scene":
            if "feedback" not in dev:
                return {}
            return {"on": p.get_digital(dev["feedback"])}
        if kind == "shade":
            state = {"motion": self._motion[dev["id"]][0] if dev["id"] in self._motion else None}
            if self._estimates(dev):
                est = self._estimate_now(dev)
                state["estimate"] = None if est is None else round(est, 1)
            if "position" in dev:
                # Convención de la interfaz: 0 = cerrada, 100 = abierta.
                # Si el programa usa la contraria, 'position_inverted' la voltea aquí y en set_value.
                pct = _pct(p.get_analog(dev["position"]), dev.get("position_max", 65535))
                state["position"] = 100 - pct if dev.get("position_inverted") else pct
            return state
        if kind == "sensor":
            if "analog" in dev:
                raw = p.get_analog(dev["analog"])
                return {"value": round(raw * dev.get("scale", 1), 1)}
            if "digital" in dev:
                return {"value": p.get_digital(dev["digital"])}
            return {"value": p.get_serial(dev["serial"])}
        if kind in MEDIA:
            state = {}
            if "power_feedback" in dev:
                state["on"] = p.get_digital(dev["power_feedback"])
            if "volume" in dev:
                state["volume"] = _pct(p.get_analog(dev["volume"]), dev.get("volume_max", 65535))
            if "mute_feedback" in dev:
                state["muted"] = p.get_digital(dev["mute_feedback"])
            if dev.get("sources"):
                active = [s["id"] for s in dev["sources"] if "feedback" in s and p.get_digital(s["feedback"])]
                state["source"] = active[0] if active else None
                lit = [c["id"] for s in dev["sources"] for c in s.get("controls", []) if "feedback" in c and p.get_digital(c["feedback"])]
                if any(s.get("controls") for s in dev["sources"]):
                    state["controls"] = lit
                if _media_zone(dev):
                    state["on"] = state["source"] is not None
            for key in (*AUDIO_TEXT, "channel"):
                if key in dev:
                    state[key] = p.get_serial(dev[key]).strip()
            return state
        return {}

    def describe(self, d: dict[str, Any]) -> dict[str, Any]:
        info = {
            "id": d["id"],
            "name": d.get("name", d["id"]),
            "room": d["room"],
            "room_id": slug(d["room"]),
            "type": d["type"],
            "scope": d.get("scope", "room"),
            "capabilities": self.capabilities(d),
            "state": self.state_of(d),
            # Campos de la versión anterior, para clientes viejos.
            "unit": d.get("unit", ""),
            "can_stop": "stop" in d,
            "has_feedback": bool(self._feedback_joins(d)),
            "has_level": "level" in d,
            "can_press": d["type"] not in ("light", "scene") or "press" in d,
        }
        for key in ("tone", "style", "plan", "verified", "travel_s", "members", "speakers", "fixtures", "screen", "panes"):
            if key in d:
                info[key] = d[key]
        return info

    def snapshot(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "read_only": self.read_only,
            "demo": self.demo,
            "link": {"state": self.link, "detail": self.link_detail},
            "rooms": self.rooms,
            "devices": [self.describe(d) for d in self.devices.values()],
        }

    # --- eventos desde el procesador ---------------------------------------------

    def _on_join(self, update: JoinUpdate) -> None:
        for dev_id in self._index.get((update.type.value, update.join), []):
            dev = self.devices[dev_id]
            if dev["type"] == "shade" and update.type is JoinType.DIGITAL and update.value:
                # El motor empezó a subir, a bajar o se paró (desde la app, la pared o Alexa): se sigue igual.
                current = self._motion.get(dev_id, (None,))[0]
                if update.join == dev.get("up_feedback") and current != "up":
                    self._set_motion(dev, "up")
                    continue
                if update.join == dev.get("down_feedback") and current != "down":
                    self._set_motion(dev, "down")
                    continue
                if update.join == dev.get("stop_feedback") and current is not None:
                    self._set_motion(dev, None)
                    continue
            self._push_state(dev_id)

    def _push_state(self, dev_id: str) -> None:
        dev = self.devices[dev_id]
        self._spawn(self.broadcast({"type": "state", "id": dev_id, "state": self.state_of(dev)}))

    def _on_state(self, state: ConnectionState) -> None:
        self.set_link(state.value)
        if state is ConnectionState.READY:
            # Tras reconectar, vuelve a mandar todo para que nadie quede con datos viejos.
            self._spawn(self.broadcast({"type": "snapshot", **self.snapshot()}))

    def set_link(self, state: str, detail: str = "") -> None:
        self.link, self.link_detail = state, detail
        self._spawn(self.broadcast({"type": "link", "state": state, "detail": detail}))

    # --- órdenes hacia el procesador ---------------------------------------------

    def _ready_for(self, dev_id: str) -> dict[str, Any]:
        dev = self.devices.get(dev_id)
        if dev is None:
            raise web.HTTPNotFound(text=f"No existe el dispositivo '{dev_id}'")
        if self.read_only:
            raise web.HTTPForbidden(text="El puente está en modo solo lectura")
        if not self.panel.available:
            raise web.HTTPServiceUnavailable(text="Sin conexión con el procesador")
        return dev

    async def act(self, dev_id: str, action: str) -> None:
        dev = self._ready_for(dev_id)
        kind = dev["type"]
        if kind == "light":
            if "press" not in dev and dev.get("on_by_level"):
                current = self.state_of(dev).get("on")
                if action not in ("toggle", "on", "off"):
                    raise web.HTTPBadRequest(text=f"La acción '{action}' no existe para '{dev_id}'")
                want = (not current) if action == "toggle" else action == "on"
                if current is None or bool(current) != want:
                    self._light_to_level(dev, dev["on_level"] if want else 0)
                return
            if "press" not in dev:
                raise web.HTTPBadRequest(text=f"'{dev_id}' es solo de lectura: no tiene join 'press'")
            await self._toggle(dev, "press", self.state_of(dev).get("on"), action)
        elif kind == "scene" and action == "run":
            await self.panel.pulse(dev["press"])
        elif kind == "shade" and action in SHADE_ACTIONS:
            if action not in dev:
                raise web.HTTPBadRequest(text=f"La cortina '{dev_id}' no tiene join '{action}'")
            members = [self.devices[m] for m in dev.get("members", [])]
            if members and dev.get("members_sequential"):
                await self._group_sequence(dev, members, action)
                return
            if members and dev.get("members_direct"):
                # El botón del grupo en el programa corta el recorrido a los ~16 s con un Parar general, y las
                # cortinas de 20 s quedan a medias. Cada una recibe su propia orden, que sí completa el recorrido.
                # Los motores no arrancan si se mandan los cuatro a la vez (de a uno sí): se escalonan.
                gap = float(dev.get("members_delay_s", 0))
                for i, member in enumerate(members):
                    if action not in member:
                        continue
                    await self.panel.pulse(member[action])
                    self._set_motion(member, None if action == "stop" else action)
                    if gap and action != "stop" and i < len(members) - 1:
                        await asyncio.sleep(gap)
            else:
                await self.panel.pulse(dev[action])
            for target in (dev, *([] if dev.get("members_direct") else members)):
                self._set_motion(target, None if action == "stop" else action)
        elif kind in MEDIA and action in ("toggle", "on", "off"):
            await self._power(dev, action)
        elif kind in MEDIA and action in ("mute", "unmute", "toggle_mute"):
            if "mute" not in dev:
                raise web.HTTPBadRequest(text=f"'{dev_id}' no tiene join 'mute'")
            want = {"mute": "on", "unmute": "off", "toggle_mute": "toggle"}[action]
            await self._toggle(dev, "mute", self.state_of(dev).get("muted"), want)
        elif kind in MEDIA and action in (*AUDIO_PRESS, *TV_PRESS):
            if action not in dev:
                raise web.HTTPBadRequest(text=f"'{dev_id}' no tiene join '{action}'")
            await self.panel.pulse(dev[action])
        elif kind in MEDIA and action.startswith("control:") and action.count(":") == 2:
            _, src_id, ctl_id = action.split(":")
            src = next((s for s in dev.get("sources", []) if s["id"] == src_id), None)
            ctl = next((c for c in (src or {}).get("controls", []) if c["id"] == ctl_id), None)
            if ctl is None:
                raise web.HTTPBadRequest(text=f"'{dev_id}' no tiene el botón '{ctl_id}' en la fuente '{src_id}'")
            await self._pulse_ref(ctl["press"])
        elif kind in MEDIA and action == "media_off":
            if not dev.get("media_off"):
                raise web.HTTPBadRequest(text=f"'{dev_id}' no tiene 'media_off'")
            await self._media_off(dev)
        elif kind in MEDIA and action.startswith("mode:"):
            mode = next((m for m in dev.get("modes", []) if m["id"] == action[5:]), None)
            if mode is None:
                raise web.HTTPBadRequest(text=f"'{dev_id}' no tiene el modo de sonido '{action[5:]}'")
            await self._pulse_ref(mode["press"])
        elif kind == "tv" and action.startswith("key:"):
            key = action[4:]
            if key not in dev.get("keys", {}):
                raise web.HTTPBadRequest(text=f"El control de '{dev_id}' no tiene la tecla '{key}'")
            await self._pulse_ref(dev["keys"][key])
        elif kind == "tv" and action.startswith("digit:") and action[6:].isdigit() and len(action) == 7:
            if not dev.get("digits"):
                raise web.HTTPBadRequest(text=f"El control de '{dev_id}' no tiene teclado numérico")
            await self._pulse_ref(dev["digits"][int(action[6:])])
        else:
            raise web.HTTPBadRequest(text=f"La acción '{action}' no existe para un dispositivo '{kind}'")
        log.info("acción %s -> %s", dev_id, action)

    async def _pulse_ref(self, ref: int | dict[str, int]) -> None:
        """Pulsa un join normal o uno de smart object."""
        if isinstance(ref, int):
            await self.panel.pulse(ref)
            return
        self.panel._write(build_smart_digital(ref["so"], ref["join"], True))  # noqa: SLF001
        try:
            await asyncio.sleep(0.1)
        finally:
            self.panel._write(build_smart_digital(ref["so"], ref["join"], False))  # noqa: SLF001

    async def _group_sequence(self, dev: dict[str, Any], members: list[dict[str, Any]], action: str) -> None:
        """Grupo de cortinas de a una: cada cortina arranca cuando termina la anterior (los motores no
        arrancan todos a la vez). La orden vuelve de inmediato; 'stop' corta la secuencia y para a todas."""
        old = self._group_tasks.pop(dev["id"], None)
        if old and not old.done():
            old.cancel()
        if action == "stop":
            for member in members:
                if "stop" in member:
                    await self.panel.pulse(member["stop"])
                self._set_motion(member, None)
            self._set_motion(dev, None)
            return

        async def run() -> None:
            try:
                self._set_motion(dev, action)
                for member in members:
                    if action not in member:
                        continue
                    await self.panel.pulse(member[action])
                    self._set_motion(member, action)
                    self._set_motion(dev, action)  # el grupo sigue "en movimiento" hasta la última
                    await asyncio.sleep(member.get("travel_s", DEFAULT_TRAVEL_S) + 0.7)
            finally:
                self._set_motion(dev, None)

        task = asyncio.get_running_loop().create_task(run())
        self._group_tasks[dev["id"]] = task
        task.add_done_callback(lambda t: t.cancelled() or t.exception())  # no dejar errores sin leer

    async def _media_off(self, dev: dict[str, Any]) -> None:
        """Apagar de una zona de medios: el Apagado del menú y los apagados de sonido, TV y decodificador."""
        for ref in dev["media_off"]:
            await self._pulse_ref(ref)
            await asyncio.sleep(0.15)  # una orden tras otra, como al tocarlas en el panel

    async def _power(self, dev: dict[str, Any], action: str) -> None:
        """Encendido de audio o TV: un botón que alterna ('power') o dos botones ('power_on', 'power_off')."""
        current = self.state_of(dev).get("on")
        if _media_zone(dev):
            # Se prende eligiendo un medio; aquí solo se apaga.
            if action == "off" or (action == "toggle" and current):
                await self._media_off(dev)
                return
            if action == "on" and current:
                return
            raise web.HTTPBadRequest(text="Para prender el sonido, elige un medio (Smart TV, DirecTV...)")
        if "power" in dev:
            await self._toggle(dev, "power", current, action)
            return
        if "power_on" not in dev:
            raise web.HTTPBadRequest(text=f"'{dev['id']}' no tiene join de encendido")
        if action == "toggle":
            if current is None:
                raise web.HTTPBadRequest(text="Este equipo no informa si está encendido; usa 'on' u 'off'")
            action = "off" if current else "on"
        await self.panel.pulse(dev["power_on" if action == "on" else "power_off"])

    async def _toggle(self, dev: dict[str, Any], join_key: str, current: bool | None, action: str) -> None:
        """Un botón que alterna. 'on' y 'off' solo pulsan si hace falta, y necesitan saber el estado."""
        if action == "toggle":
            await self.panel.pulse(dev[join_key])
        elif action in ("on", "off"):
            if current is None:
                raise web.HTTPBadRequest(text="Este dispositivo no reporta su estado, usa 'toggle'")
            if current != (action == "on"):
                await self.panel.pulse(dev[join_key])
        else:
            raise web.HTTPBadRequest(text=f"La acción '{action}' no existe para '{dev['id']}'")

    async def set_value(self, dev_id: str, values: dict[str, Any]) -> None:
        """Fija un valor absoluto: nivel, temperatura de color, posición, volumen o fuente."""
        dev = self._ready_for(dev_id)
        if len(values) != 1:
            raise web.HTTPBadRequest(text="Manda un solo valor por orden, por ejemplo {\"level\": 40}")
        (key, value), = values.items()
        allowed = {
            "light": {"level": "level_set", "cct": "cct_set"},
            "shade": {"position": "position_set"},
            "audio": {"volume": "volume_set", "source": "sources"},
            "tv": {"volume": "volume_set", "source": "sources"},
        }.get(dev["type"], {})
        if key not in allowed:
            raise web.HTTPBadRequest(text=f"'{key}' no se puede fijar en un dispositivo '{dev['type']}'")
        if allowed[key] not in dev:
            raise web.HTTPBadRequest(text=f"'{dev_id}' no admite fijar '{key}': falta '{allowed[key]}' en la configuración")

        if key == "source":
            src = next((s for s in dev["sources"] if s["id"] == value), None)
            if src is None:
                raise web.HTTPBadRequest(text=f"La zona '{dev_id}' no tiene la fuente {value!r}")
            if "press" not in src:
                raise web.HTTPBadRequest(text=f"La fuente {value!r} de '{dev_id}' todavía no tiene join ('press')")
            await self._pulse_ref(src["press"])
            log.info("fuente %s -> %s", dev_id, value)
            return

        if key == "cct":
            lo, hi = dev.get("cct_min", 2700), dev.get("cct_max", 6500)
            kelvin = self._number(value, lo, hi, "cct")
            raw = round((kelvin - lo) / (hi - lo) * dev.get("cct_raw_max", 65535))
        else:
            pct = self._number(value, 0, 100, key)
            if key == "position":
                current = self.state_of(dev).get("position", pct)
                pct_out = 100 - pct if dev.get("position_inverted") else pct
                raw = round(pct_out / 100 * dev.get("position_max", 65535))
                if pct != current:
                    self._set_motion(dev, "up" if pct > current else "down")
            else:
                raw = round(pct / 100 * dev.get(f"{key}_max", 65535))
        self._send_analog_once(dev[allowed[key]], raw)
        log.info("valor %s -> %s=%s", dev_id, key, value)

    @staticmethod
    def _number(value: Any, lo: float, hi: float, name: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise web.HTTPBadRequest(text=f"'{name}' debe ser un número")
        if not lo <= value <= hi:
            raise web.HTTPBadRequest(text=f"'{name}' debe estar entre {lo:g} y {hi:g}")
        return value

    def _light_to_level(self, dev: dict[str, Any], pct: float) -> None:
        """Prende (nivel) o apaga (0) una luz que se maneja fijando su nivel."""
        self._send_analog_once(dev["level_set"], round(pct / 100 * dev.get("level_max", 65535)))
        log.info("nivel %s -> %s %%", dev["id"], pct)

    def _send_analog_once(self, join: int, raw: int) -> None:
        # La librería guarda los analógicos fijados y los repite al reconectar. Para un volumen o un
        # nivel eso sería repetir una orden vieja, así que lo olvidamos apenas se envía.
        self.panel.set_analog(join, raw)
        latched = getattr(self.panel, "_outputs", None)
        if isinstance(latched, dict):
            latched.pop((JoinType.ANALOG, join, None), None)

    async def room_lights(self, room_id: str, action: str) -> dict[str, int]:
        """Enciende o apaga las luces de un cuarto que se pueden mandar y que informan su estado."""
        if action not in ("on", "off"):
            raise web.HTTPBadRequest(text="Usa 'on' u 'off'")
        lights = [d for d in self.devices.values()
                  if d["type"] == "light" and slug(d["room"]) == room_id and d.get("scope", "room") == "room"]
        if not lights:
            raise web.HTTPNotFound(text=f"El cuarto '{room_id}' no tiene luces")
        result = await self._bulk(lights, "press", "on", action == "on")
        log.info("cuarto %s: luces %s (%d órdenes, %d sin control)", room_id, action, result["sent"], result["skipped"])
        return result

    def _room_devices(self, room_id: str) -> list[dict[str, Any]]:
        devices = [d for d in self.devices.values() if slug(d["room"]) == room_id and d.get("scope", "room") == "room"]
        if not devices:
            raise web.HTTPNotFound(text=f"El cuarto '{room_id}' no tiene dispositivos")
        return devices

    async def room_on(self, room_id: str) -> dict[str, int]:
        """Enciende las luces y el sonido del cuarto que informan su estado (y los de botón propio de encender)."""
        devices = self._room_devices(room_id)
        lights = await self._bulk([d for d in devices if d["type"] == "light"], "press", "on", True)
        media = await self._bulk([d for d in devices if d["type"] in MEDIA and "power" in d], "power", "on", True)
        discrete = [d for d in devices if d["type"] in MEDIA and "power" not in d and "power_on" in d]
        for dev in discrete:
            self._ready_for(dev["id"])
            await self.panel.pulse(dev["power_on"])
        sent = lights["sent"] + media["sent"] + len(discrete)
        skipped = lights["skipped"] + media["skipped"]
        log.info("cuarto %s: encender todo (%d órdenes, %d sin control)", room_id, sent, skipped)
        return {"sent": sent, "skipped": skipped}

    async def room_off(self, room_id: str) -> dict[str, int]:
        """Apaga todo lo del cuarto que se puede apagar con seguridad: luces, audio y TV."""
        devices = self._room_devices(room_id)
        lights = await self._bulk([d for d in devices if d["type"] == "light"], "press", "on", False)
        media = await self._bulk([d for d in devices if d["type"] in MEDIA and "power" in d], "power", "on", False)
        # Un equipo con botón propio de apagar se apaga aunque no informe su estado: pulsar 'apagar' es seguro.
        discrete = [d for d in devices if d["type"] in MEDIA and "power" not in d and "power_off" in d]
        for dev in discrete:
            self._ready_for(dev["id"])
            await self.panel.pulse(dev["power_off"])
        # Zonas de medios prendidas: su Apagar (TV, decodificador y sonido, como en el panel antiguo).
        zones = [d for d in devices if _media_zone(d) and self.state_of(d).get("on")]
        for dev in zones:
            await self._media_off(dev)
        sent = lights["sent"] + media["sent"] + len(discrete) + len(zones)
        skipped = lights["skipped"] + media["skipped"]
        log.info("cuarto %s: apagar todo (%d órdenes, %d sin control)", room_id, sent, skipped)
        return {"sent": sent, "skipped": skipped}

    async def room_shades(self, room_id: str, action: str) -> dict[str, int]:
        """Sube, para o baja todas las cortinas del cuarto."""
        if action not in SHADE_ACTIONS:
            raise web.HTTPBadRequest(text="Usa 'up', 'down' o 'stop'")
        shades = [d for d in self._room_devices(room_id) if d["type"] == "shade"]
        if not shades:
            raise web.HTTPNotFound(text=f"El cuarto '{room_id}' no tiene cortinas")
        sent = skipped = 0
        for dev in shades:
            if action not in dev:
                skipped += 1  # por ejemplo, una cortina sin 'stop'
                continue
            self._ready_for(dev["id"])
            await self.panel.pulse(dev[action])
            self._set_motion(dev, None if action == "stop" else action)
            sent += 1
        log.info("cuarto %s: cortinas %s (%d órdenes, %d sin control)", room_id, action, sent, skipped)
        return {"sent": sent, "skipped": skipped}

    async def house_lights(self, action: str) -> dict[str, int]:
        """Enciende o apaga todas las luces de la casa que se pueden mandar y que informan su estado."""
        if action not in ("on", "off"):
            raise web.HTTPBadRequest(text="Usa 'on' u 'off'")
        lights = [d for d in self.devices.values() if d["type"] == "light" and d.get("scope", "room") == "room"]
        if not lights:
            raise web.HTTPNotFound(text="La casa no tiene luces")
        result = await self._bulk(lights, "press", "on", action == "on")
        log.info("casa: luces %s (%d órdenes, %d sin control)", action, result["sent"], result["skipped"])
        return result

    async def house_audio(self, action: str) -> dict[str, int]:
        """Apaga, silencia o reactiva todas las zonas de audio que informan ese estado."""
        how = {"off": ("power", "on", False), "mute": ("mute", "muted", True), "unmute": ("mute", "muted", False)}
        if action not in how:
            raise web.HTTPBadRequest(text="Usa 'off', 'mute' o 'unmute'")
        zones = [d for d in self.devices.values() if d["type"] in MEDIA]  # el sonido de la TV también
        if not zones:
            raise web.HTTPNotFound(text="La casa no tiene zonas de audio")
        on: list[dict[str, Any]] = []
        if action == "off":
            on = [d for d in zones if _media_zone(d) and self.state_of(d).get("on")]
            for dev in on:
                await self._media_off(dev)
            zones = [d for d in zones if not _media_zone(d)]
        result = await self._bulk(zones, *how[action])
        result["sent"] += len(on)
        log.info("casa: audio %s (%d órdenes, %d sin control)", action, result["sent"], result["skipped"])
        return result

    async def _bulk(self, devices: list[dict[str, Any]], join_key: str, state_key: str, want: bool) -> dict[str, int]:
        """Deja varios botones que alternan en el estado pedido, pulsando solo los que hace falta."""
        sent = skipped = 0
        for dev in devices:
            current = self.state_of(dev).get(state_key)
            if join_key == "press" and "press" not in dev and dev.get("on_by_level") and current is not None:
                if current != want:
                    self._ready_for(dev["id"])
                    self._light_to_level(dev, dev["on_level"] if want else 0)
                    sent += 1
                continue
            if join_key not in dev or current is None:
                skipped += 1  # sin botón o sin estado no hay forma segura de dejarlo como se pidió
                continue
            if current != want:
                self._ready_for(dev["id"])
                await self.panel.pulse(dev[join_key])
                sent += 1
        return {"sent": sent, "skipped": skipped}

    @staticmethod
    def _estimates(dev: dict[str, Any]) -> bool:
        """Solo se estima por tiempo si la cortina no tiene sensor y su recorrido está configurado."""
        return dev["type"] == "shade" and "position" not in dev and "travel_s" in dev

    def _estimate_now(self, dev: dict[str, Any]) -> float | None:
        """Posición estimada ahora: la del inicio del movimiento más lo recorrido desde entonces.

        Al arrancar el puente no se sabe dónde está la cortina (None). Tras un recorrido completo
        sin interrupciones queda al tope, y desde ahí la estimación tiene un punto de partida.
        """
        moving = self._motion.get(dev["id"])
        if moving is None:
            return self._estimate.get(dev["id"])
        direction, _, started, start = moving
        if start is None:
            return None
        delta = (time.monotonic() - started) / dev["travel_s"] * 100
        return max(0.0, min(100.0, start + delta if direction == "up" else start - delta))

    def _set_motion(self, dev: dict[str, Any], direction: str | None) -> None:
        """Recuerda la última orden de una cortina durante su recorrido, para mostrarla en todos los clientes."""
        if self._estimates(dev):
            moving = self._motion.get(dev["id"])
            if moving and direction is None and time.monotonic() - moving[2] >= dev["travel_s"] - SHADE_END_MARGIN_S:
                # Parada al terminar el recorrido (el relé del programa dura lo mismo que el recorrido y su aviso
                # de "parado" puede llegar un instante antes que el temporizador): cuenta como recorrido completo.
                self._estimate[dev["id"]] = 100.0 if moving[0] == "up" else 0.0
            else:
                self._estimate[dev["id"]] = self._estimate_now(dev)  # congela donde iba
            self._save_estimates()
        old = self._motion.pop(dev["id"], None)
        if old:
            old[1].cancel()
        if direction:
            handle = asyncio.get_running_loop().call_later(
                dev.get("travel_s", DEFAULT_TRAVEL_S), self._end_motion, dev["id"]
            )
            self._motion[dev["id"]] = (direction, handle, time.monotonic(), self._estimate.get(dev["id"]))
        self._push_state(dev["id"])

    def _end_motion(self, dev_id: str) -> None:
        moving = self._motion.pop(dev_id, None)
        if moving:
            if self._estimates(self.devices[dev_id]):
                # Un recorrido completo sin interrupciones deja la cortina en el tope.
                self._estimate[dev_id] = 100.0 if moving[0] == "up" else 0.0
                self._save_estimates()
            self._push_state(dev_id)

    def _load_estimates(self) -> dict[str, float]:
        try:
            data = json.loads(SHADE_STATE_FILE.read_text())
        except (OSError, ValueError):
            return {}
        return {k: float(v) for k, v in data.items() if k in self.devices and isinstance(v, (int, float))}

    def _save_estimates(self) -> None:
        if self.demo:
            return
        known = {k: round(v, 1) for k, v in self._estimate.items() if v is not None}
        with contextlib.suppress(OSError):
            SHADE_STATE_FILE.write_text(json.dumps(known))

    # --- WebSocket ----------------------------------------------------------------

    async def broadcast(self, message: dict[str, Any]) -> None:
        for ws in list(self.clients):
            with contextlib.suppress(ConnectionError, RuntimeError):
                await ws.send_json(message)

    def _spawn(self, coro: Any) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def close(self) -> None:
        for _, handle, _, _ in self._motion.values():
            handle.cancel()
        self._motion.clear()


# --------------------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------------------


def _token_ok(request: web.Request) -> bool:
    expected: str | None = request.app["token"]
    if expected is None:
        return True
    header = request.headers.get("Authorization", "")
    given = header.removeprefix("Bearer ") if header.startswith("Bearer ") else request.query.get("token", "")
    return secrets.compare_digest(given.encode(), expected.encode())


@web.middleware
async def auth_middleware(request: web.Request, handler: Any) -> web.StreamResponse:
    private = request.path.startswith("/api/") or request.path == "/ws"
    if private and not _token_ok(request):
        raise web.HTTPUnauthorized(text="Falta el token o es incorrecto")
    return await handler(request)


async def api_house(request: web.Request) -> web.Response:
    return web.json_response(request.app["house"].snapshot())


async def api_joins(request: web.Request) -> web.Response:
    """Diagnóstico de solo lectura: los digitales en alto que el procesador ha enviado, por smart object
    (None = joins normales del panel). Sirve para comprobar números de join y de smart object."""
    panel = request.app["house"].panel
    high: dict[str, list[int]] = {}
    for (kind, join, so), value in getattr(panel, "_inputs", {}).items():  # noqa: SLF001
        if getattr(kind, "name", str(kind)) == "DIGITAL" and value:
            high.setdefault(str(so), []).append(join)
    return web.json_response({k: sorted(v) for k, v in sorted(high.items())})


async def api_action(request: web.Request) -> web.Response:
    house: House = request.app["house"]
    async with house.commands:
        await house.act(request.match_info["id"], request.match_info["action"])
    return web.json_response({"ok": True})


async def api_set(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise web.HTTPBadRequest(text="El cuerpo debe ser JSON, por ejemplo {\"level\": 40}") from None
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="El cuerpo debe ser un objeto JSON")
    house: House = request.app["house"]
    async with house.commands:
        await house.set_value(request.match_info["id"], body)
    return web.json_response({"ok": True})


def _ready_house(request: web.Request) -> House:
    house: House = request.app["house"]
    if house.read_only:
        raise web.HTTPForbidden(text="El puente está en modo solo lectura")
    if not house.panel.available:
        raise web.HTTPServiceUnavailable(text="Sin conexión con el procesador")
    return house


async def api_room_lights(request: web.Request) -> web.Response:
    house = _ready_house(request)
    async with house.commands:
        result = await house.room_lights(request.match_info["room"], request.match_info["action"])
    return web.json_response({"ok": True, **result})


async def api_room_on(request: web.Request) -> web.Response:
    house = _ready_house(request)
    async with house.commands:
        result = await house.room_on(request.match_info["room"])
    return web.json_response({"ok": True, **result})


async def api_room_off(request: web.Request) -> web.Response:
    house = _ready_house(request)
    async with house.commands:
        result = await house.room_off(request.match_info["room"])
    return web.json_response({"ok": True, **result})


async def api_room_shades(request: web.Request) -> web.Response:
    house = _ready_house(request)
    async with house.commands:
        result = await house.room_shades(request.match_info["room"], request.match_info["action"])
    return web.json_response({"ok": True, **result})


async def api_house_lights(request: web.Request) -> web.Response:
    house = _ready_house(request)
    async with house.commands:
        result = await house.house_lights(request.match_info["action"])
    return web.json_response({"ok": True, **result})


async def api_house_audio(request: web.Request) -> web.Response:
    house = _ready_house(request)
    async with house.commands:
        result = await house.house_audio(request.match_info["action"])
    return web.json_response({"ok": True, **result})


async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    house: House = request.app["house"]
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    house.clients.add(ws)
    try:
        await ws.send_json({"type": "snapshot", **house.snapshot()})
        async for msg in ws:  # el navegador no manda nada; solo detectamos el cierre
            if msg.type in (WSMsgType.ERROR, WSMsgType.CLOSE):
                break
    finally:
        house.clients.discard(ws)
    return ws


async def index(_: web.Request) -> web.FileResponse:
    return web.FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})


async def no_stale_files(request: web.Request, response: web.StreamResponse) -> None:
    """Los archivos de la interfaz se revalidan siempre. Sin esto Safari guarda copias por su cuenta y
    mezcla versiones (un main.js viejo con un shell.js nuevo) después de cada actualización."""
    if request.path.startswith("/api/") or request.path == "/ws":
        return
    response.headers.setdefault("Cache-Control", "no-cache")


# --------------------------------------------------------------------------------------
# Conexión con el procesador
# --------------------------------------------------------------------------------------


async def connect_forever(house: House) -> None:
    """Intenta conectar hasta lograrlo. Después, la librería reconecta sola."""
    panel = house.panel
    while True:
        try:
            house.set_link(ConnectionState.CONNECTING.value)
            await panel.connect()
            log.info("Conectado al procesador %s (IP ID 0x%02X)", panel.host, panel.ipid)
            return
        except IpidNotDefinedError:
            detail = (
                f"El procesador no tiene definido el IP ID 0x{panel.ipid:02X}. "
                "Hay que usar un IP ID de panel que exista en el programa y esté libre."
            )
        except AuthError:
            detail = "El procesador rechazó el usuario o la contraseña."
        except CipError as err:
            detail = f"No se pudo conectar: {err}"
        log.warning(detail)
        house.set_link("error", detail)
        await asyncio.sleep(15)


async def on_startup(app: web.Application) -> None:
    house: House = app["house"]
    app["connect_task"] = asyncio.create_task(connect_forever(house))


async def on_cleanup(app: web.Application) -> None:
    app["connect_task"].cancel()
    await asyncio.gather(app["connect_task"], return_exceptions=True)
    app["house"].close()
    await app["house"].panel.close()
    if (demo := app.get("demo")) is not None:
        await demo.stop()


def make_app(house: House, token: str | None) -> web.Application:
    app = web.Application(middlewares=[auth_middleware])
    app["house"] = house
    app["token"] = token
    app.router.add_get("/", index)
    app.router.add_get("/api/house", api_house)
    app.router.add_get("/api/debug/joins", api_joins)
    app.router.add_post("/api/devices/{id}/set", api_set)  # antes que la ruta genérica de acciones
    app.router.add_post("/api/devices/{id}/{action}", api_action)
    app.router.add_post("/api/rooms/{room}/lights/{action}", api_room_lights)
    app.router.add_post("/api/rooms/{room}/on", api_room_on)
    app.router.add_post("/api/rooms/{room}/off", api_room_off)
    app.router.add_post("/api/rooms/{room}/shades/{action}", api_room_shades)
    app.router.add_post("/api/house/lights/{action}", api_house_lights)
    app.router.add_post("/api/house/audio/{action}", api_house_audio)
    app.router.add_get("/ws", ws_handler)
    app.router.add_static("/", WEB_DIR, show_index=False)
    app.on_response_prepare.append(no_stale_files)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


# --------------------------------------------------------------------------------------
# Arranque
# --------------------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Puente web para procesadores Crestron por CIP")
    ap.add_argument("--config", type=Path, default=ROOT / "house.json")
    ap.add_argument("--demo", action="store_true", help="usa una casa simulada, sin procesador real")
    ap.add_argument("--read-only", action="store_true", help="solo muestra estados, no envía órdenes")
    ap.add_argument("--host", default="127.0.0.1", help="dirección donde escucha (0.0.0.0 para toda la red)")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--token", default=os.environ.get("BRIDGE_TOKEN"), help="o variable BRIDGE_TOKEN")
    ap.add_argument("--no-auth", action="store_true", help="permite escuchar en la red sin token (no recomendado)")
    ap.add_argument("-v", "--verbose", action="store_true")
    return ap.parse_args(argv)


async def build(args: argparse.Namespace) -> web.Application:
    cfg = load_config(args.config)
    proc_cfg = cfg.get("processor", {})
    demo = None

    if args.demo:
        from .demo import start_demo_house  # import tardío: solo se necesita en modo demo

        demo = await start_demo_house(cfg)
        host, port, ipid = "127.0.0.1", demo.port, 0x03
    else:
        host = proc_cfg.get("host")
        if not host:
            raise ConfigError("Falta 'processor.host' en la configuración")
        port = _as_int(proc_cfg.get("port", 41794), "processor.port")
        ipid = _as_int(proc_cfg.get("ip_id", 0x03), "processor.ip_id")

    panel = CipClient(
        host,
        ipid,
        port=port,
        username=os.environ.get("CIP_USER"),
        password=os.environ.get("CIP_PASSWORD"),
    )
    house = House(cfg, panel, read_only=args.read_only or bool(cfg.get("read_only")), demo=bool(args.demo))
    app = make_app(house, args.token)
    if demo is not None:
        app["demo"] = demo
    return app


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, format="%(asctime)s %(message)s")

    exposed = args.host not in ("127.0.0.1", "localhost", "::1")
    if exposed and not args.token and not args.no_auth:
        sys.exit("Escuchar en la red sin token deja la casa abierta a cualquiera en esa red.\n"
                 "Define BRIDGE_TOKEN (o --token) o usa --no-auth si de verdad lo quieres.")

    try:
        load_config(args.config)  # falla temprano y con un mensaje claro
    except ConfigError as err:
        sys.exit(f"Configuración inválida: {err}")

    log.info("Interfaz en http://%s:%d  (modo %s%s)", args.host, args.port,
             "demo" if args.demo else "real", ", solo lectura" if args.read_only else "")
    # build() se ejecuta dentro del loop de aiohttp, para que la casa simulada viva en el mismo loop.
    web.run_app(build(args), host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
