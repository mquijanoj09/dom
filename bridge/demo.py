"""Casa simulada para desarrollar sin conectar el procesador real.

Usa el procesador falso de pycrestron-cip y le agrega un "programa" mínimo: cada botón
alterna su luz, los dimmers siguen su nivel, las cortinas con posición recorren su camino,
las zonas de audio responden y la temperatura se mueve sola.
Los joins de la simulación se cargan desde house.json.
"""

from __future__ import annotations

import asyncio
import random
from typing import Any

from pycrestron_cip import JoinType, JoinUpdate
from pycrestron_cip.testing import FakeProcessor

# Qué hace cada escena de ejemplo. Se identifica por el id del dispositivo en house.json.
# "lights": all_on/all_off (en su cuarto si el ambiente tiene uno); "keep_on": luces que quedan prendidas;
# "levels": nivel en % para dimmers; "sound": encender/apagar el sonido del cuarto y elegir fuente.
SCENE_EFFECTS: dict[str, dict[str, Any]] = {
    "bienvenida": {"lights": "all_on"},
    "cine": {"lights": "all_off", "keep_on": {"sala-lampara"}},
    "noche": {"lights": "all_off"},
    "sala-pelicula": {"lights": "all_off", "keep_on": {"sala-pie"}, "levels": {"sala-pie": 20}, "sound": {"on": True, "source": "tv"}},
    "sala-visita": {"lights": "all_on", "sound": {"on": True, "source": "appletv"}},
    "cocina-cocinar": {"lights": "all_on", "sound": {"on": True, "source": "appletv"}},
    "alcoba-leer": {"lights": "all_off", "keep_on": {"alcoba-lectura"}, "levels": {"alcoba-lectura": 80}},
    "alcoba-dormir": {"lights": "all_off", "sound": {"on": False}},
}

# Lo que "suena" en la demo. Son datos simulados; la interfaz marca la demo como tal.
DEMO_TRACKS: dict[str, tuple[str, str, str]] = {
    "appletv": ("Clair de Lune", "Claude Debussy", "Suite bergamasque"),
}

FULL = 65535
SHADE_DEMO_TRAVEL_S = 8.0


class DemoHouse:
    def __init__(self, cfg: dict[str, Any]) -> None:
        self.proc = FakeProcessor(ipids={0x03})
        self.devices = {d["id"]: d for d in cfg.get("devices", [])}
        # join digital que se presiona -> (dispositivo, qué hace)
        self._press_map: dict[int, tuple[dict[str, Any], str]] = {}
        # join analógico que fija la interfaz -> (dispositivo, qué valor)
        self._analog_map: dict[int, tuple[dict[str, Any], str]] = {}
        for dev in self.devices.values():
            for key in ("press", "up", "down", "stop", "power", "mute", "volume_up", "volume_down", "play", "pause",
                        "next", "previous", "power_on", "power_off", "channel_up", "channel_down"):
                if key in dev:
                    self._press_map[dev[key]] = (dev, key)
            for i, join in enumerate(dev.get("digits", [])):
                if isinstance(join, int):  # los de smart object no los simula el procesador falso
                    self._press_map[join] = (dev, f"digit:{i}")
            for name, join in dev.get("keys", {}).items():
                if isinstance(join, int):
                    self._press_map[join] = (dev, f"key:{name}")
            for i, src in enumerate(dev.get("sources", [])):
                if isinstance(src.get("press"), int):  # los de smart object no los simula el procesador falso
                    self._press_map[src["press"]] = (dev, f"source:{i}")
            for key in ("level_set", "cct_set", "position_set", "volume_set"):
                if key in dev:
                    self._analog_map[dev[key]] = (dev, key)
        self._down: set[int] = set()  # botones que están en alto ahora mismo
        self._last_level: dict[str, int] = {}
        self._typed: dict[str, tuple[str, float]] = {}  # dígitos de canal recién marcados en cada TV
        self._moves: dict[str, asyncio.Task[None]] = {}
        self._drift: asyncio.Task[None] | None = None

    @property
    def port(self) -> int:
        return self.proc.port

    async def start(self) -> None:
        await self.proc.start()
        self.proc.on_join = self._program
        a, d = self.proc.analog, self.proc.digital
        for dev in self.devices.values():
            if dev["type"] == "sensor" and "analog" in dev:
                a[dev["analog"]] = 243  # 24.3 con scale 0.1
            if dev["type"] == "light" and "cct" in dev:
                a[dev["cct"]] = FULL // 3
            if dev["type"] == "shade" and "position" in dev:
                a[dev["position"]] = FULL
        for dev_id in ("sala-luz", "cocina-luz"):  # arranca con algo prendido
            if (dev := self.devices.get(dev_id)) and "feedback" in dev:
                d[dev["feedback"]] = True
        if (dev := self.devices.get("sala-pie")) and "level" in dev:
            d[dev["feedback"]] = True
            a[dev["level"]] = round(FULL * 0.62)
        if dev := self.devices.get("sala-sonido"):
            d[dev["power_feedback"]] = True
            a[dev["volume"]] = round(FULL * 0.28)
            self.proc.serial[dev["channel"]] = "7"
            self._select_source(self.proc, dev, 0)
        self._drift = asyncio.create_task(self._drift_temperature())

    async def stop(self) -> None:
        tasks = [t for t in (self._drift, *self._moves.values()) if t]
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self.proc.stop()

    # --- el "programa" de la casa -------------------------------------------------

    def _program(self, proc: FakeProcessor, update: JoinUpdate) -> None:
        if update.type is JoinType.ANALOG:
            if update.join in self._analog_map:
                self._on_analog(proc, *self._analog_map[update.join], int(update.value))
            return
        if update.type is not JoinType.DIGITAL:
            return
        # Un digital es un nivel, no un evento. El cliente repite "presionado" cada 0.5 s mientras
        # el botón siga en alto. Imitamos un solo flanco de subida.
        if update.value is not True:
            self._down.discard(update.join)
            return
        if update.join in self._down:
            return
        self._down.add(update.join)
        if update.join in self._press_map:
            self._on_press(proc, *self._press_map[update.join])

    def _on_press(self, proc: FakeProcessor, dev: dict[str, Any], role: str) -> None:
        kind = dev["type"]
        if kind == "light" and "feedback" in dev:
            self._set_light(proc, dev, not proc.digital.get(dev["feedback"], False))
            self._clear_scenes(proc, dev.get("room"))
        elif kind == "scene":
            self._run_scene(proc, dev)
        elif kind == "shade":
            for target in (dev, *(self.devices[m] for m in dev.get("members", []))):
                if role == "stop":
                    self._stop_move(target["id"])
                elif "position" in target:
                    self._move_shade(proc, target, FULL if role == "up" else 0)
        elif kind in ("audio", "tv"):
            self._on_audio(proc, dev, role)

    def _on_analog(self, proc: FakeProcessor, dev: dict[str, Any], key: str, value: int) -> None:
        if key == "level_set":
            self._set_light(proc, dev, value > 0, value)
            self._clear_scenes(proc, dev.get("room"))
        elif key == "cct_set":
            proc.set_analog(dev["cct"], value)
        elif key == "position_set":
            self._move_shade(proc, dev, value)
        elif key == "volume_set":
            proc.set_analog(dev["volume"], value)

    def _set_light(self, proc: FakeProcessor, dev: dict[str, Any], on: bool, level: int | None = None) -> None:
        if "feedback" in dev:
            proc.set_digital(dev["feedback"], on)
        if "level" in dev:
            current = proc.analog.get(dev["level"], 0)
            if current:
                self._last_level[dev["id"]] = current
            if level is None:
                level = self._last_level.get(dev["id"], FULL) if on else 0
            proc.set_analog(dev["level"], level)

    def _clear_scenes(self, proc: FakeProcessor, room: str | None = None) -> None:
        # Como haría un programa bien hecho: tocar una luz a mano deja de ser el ambiente
        # (el de la casa y el de ese cuarto).
        for dev in self.devices.values():
            mine = room is None or dev.get("scope") == "house" or dev.get("room") == room
            if dev["type"] == "scene" and "feedback" in dev and mine and proc.digital.get(dev["feedback"]):
                proc.set_digital(dev["feedback"], False)

    def _run_scene(self, proc: FakeProcessor, scene: dict[str, Any]) -> None:
        effect = SCENE_EFFECTS.get(scene["id"], {})
        keep_on = effect.get("keep_on", set())
        room = scene.get("room") if scene.get("scope") != "house" else None
        here = [d for d in self.devices.values() if room is None or d.get("room") == room]
        for dev in here:
            if dev["type"] == "light" and "feedback" in dev and effect.get("lights"):
                on = effect["lights"] == "all_on" or dev["id"] in keep_on
                level = effect.get("levels", {}).get(dev["id"])
                self._set_light(proc, dev, on, round(FULL * level / 100) if on and level else None)
        if (sound := effect.get("sound")) is not None:
            for dev in here:
                if dev["type"] in ("audio", "tv") and "power_feedback" in dev:
                    proc.set_digital(dev["power_feedback"], sound["on"])
                    ids = [s["id"] for s in dev.get("sources", [])]
                    if sound.get("source") in ids:
                        self._select_source(proc, dev, ids.index(sound["source"]))
        # Un ambiente de la casa reemplaza a todos; uno de cuarto, solo a los de su cuarto.
        for dev in self.devices.values():
            if dev["type"] == "scene" and "feedback" in dev and (room is None or dev.get("room") == room or dev["id"] == scene["id"]):
                proc.set_digital(dev["feedback"], dev["id"] == scene["id"])

    # --- cortinas -----------------------------------------------------------------

    def _move_shade(self, proc: FakeProcessor, dev: dict[str, Any], target: int) -> None:
        self._stop_move(dev["id"])
        self._moves[dev["id"]] = asyncio.get_running_loop().create_task(self._travel(proc, dev, target))

    def _stop_move(self, dev_id: str) -> None:
        if task := self._moves.pop(dev_id, None):
            task.cancel()

    async def _travel(self, proc: FakeProcessor, dev: dict[str, Any], target: int) -> None:
        step = FULL / (SHADE_DEMO_TRAVEL_S / 0.25)
        while (pos := proc.analog.get(dev["position"], 0)) != target:
            await asyncio.sleep(0.25)
            nxt = min(target, pos + step) if target > pos else max(target, pos - step)
            proc.set_analog(dev["position"], round(nxt))
        self._moves.pop(dev["id"], None)

    # --- audio --------------------------------------------------------------------

    def _on_audio(self, proc: FakeProcessor, dev: dict[str, Any], role: str) -> None:
        if role == "power" and "power_feedback" in dev:
            on = not proc.digital.get(dev["power_feedback"], False)
            proc.set_digital(dev["power_feedback"], on)
            if on and dev["type"] == "tv" and "channel" in dev and not proc.serial.get(dev["channel"]):
                proc.set_serial(dev["channel"], "7")
        elif role in ("power_on", "power_off") and "power_feedback" in dev:
            proc.set_digital(dev["power_feedback"], role == "power_on")
        elif role in ("channel_up", "channel_down") and "channel" in dev:
            current = int(proc.serial.get(dev["channel"]) or "1")
            proc.set_serial(dev["channel"], str(max(1, current + (1 if role == "channel_up" else -1))))
        elif role.startswith("digit:") and "channel" in dev:
            # Como un control real: dos dígitos seguidos forman el canal.
            digit = role.split(":")[1]
            prev, at = self._typed.get(dev["id"], ("", 0.0))
            now = asyncio.get_running_loop().time()
            typed = (prev + digit)[-2:] if now - at < 2 else digit
            self._typed[dev["id"]] = (typed, now)
            proc.set_serial(dev["channel"], str(int(typed)))
        elif role == "mute" and "mute_feedback" in dev:
            proc.set_digital(dev["mute_feedback"], not proc.digital.get(dev["mute_feedback"], False))
        elif role in ("volume_up", "volume_down") and "volume" in dev:
            delta = FULL // 20 if role == "volume_up" else -FULL // 20
            proc.set_analog(dev["volume"], max(0, min(FULL, proc.analog.get(dev["volume"], 0) + delta)))
        elif role.startswith("source:"):
            self._select_source(proc, dev, int(role.split(":")[1]))

    def _select_source(self, proc: FakeProcessor, dev: dict[str, Any], index: int) -> None:
        for i, src in enumerate(dev.get("sources", [])):
            if "feedback" in src:
                proc.set_digital(src["feedback"], i == index)
        src = dev["sources"][index]
        if "source_name" in dev:
            proc.set_serial(dev["source_name"], src["name"])
        title, artist, album = DEMO_TRACKS.get(src["id"], ("", "", ""))
        for key, text in (("title", title), ("artist", artist), ("album", album)):
            if key in dev:
                proc.set_serial(dev[key], text)

    async def _drift_temperature(self) -> None:
        sensors = [d for d in self.devices.values() if d["type"] == "sensor" and "analog" in d]
        while sensors:
            await asyncio.sleep(4)
            for dev in sensors:
                value = self.proc.analog.get(dev["analog"], 243) + random.choice((-1, 0, 1))
                self.proc.set_analog(dev["analog"], max(180, min(300, value)))


async def start_demo_house(cfg: dict[str, Any]) -> DemoHouse:
    demo = DemoHouse(cfg)
    await demo.start()
    return demo


__all__ = ["DemoHouse", "start_demo_house"]
