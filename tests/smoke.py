"""Prueba de humo del puente completo contra la casa simulada.

    python tests/smoke.py

Levanta el puente en modo demo dentro del mismo proceso y revisa lo esencial:
estado inicial, órdenes, actualizaciones por WebSocket, token y modo solo lectura.
"""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

import aiohttp
from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bridge.server import ROOT, build  # noqa: E402


def make_args(**over: object) -> SimpleNamespace:
    base = dict(config=ROOT / "house.json", demo=True, read_only=False, token=None)
    base.update(over)
    return SimpleNamespace(**base)


async def start(**over: object) -> tuple[web.AppRunner, str]:
    app = await build(make_args(**over))
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # noqa: SLF001
    return runner, f"http://127.0.0.1:{port}"


async def wait_ready(http: aiohttp.ClientSession, base: str, **kw: object) -> dict:
    for _ in range(50):
        async with http.get(f"{base}/api/house", **kw) as r:
            data = await r.json()
        if data["link"]["state"] == "ready":
            return data
        await asyncio.sleep(0.1)
    raise AssertionError("el puente no llegó a 'ready'")


def states(data: dict) -> dict[str, dict]:
    return {d["id"]: d["state"] for d in data["devices"]}


async def test_actions_and_websocket() -> None:
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            before = states(await wait_ready(http, base))
            assert before["sala-luz"] == {"on": True}
            assert before["sala-lampara"] == {"on": False}

            async with http.ws_connect(f"{base}/ws") as ws:
                first = await ws.receive_json()
                assert first["type"] == "snapshot" and first["link"]["state"] == "ready"

                async with http.post(f"{base}/api/devices/sala-luz/toggle") as r:
                    assert r.status == 200
                msg = await asyncio.wait_for(ws.receive_json(), 2)
                assert msg == {"type": "state", "id": "sala-luz", "state": {"on": False}}, msg

                # "on" cuando ya está encendida no debe mandar ningún pulso
                async with http.post(f"{base}/api/devices/sala-lampara/off") as r:
                    assert r.status == 200
                async with http.post(f"{base}/api/devices/sala-lampara/on") as r:
                    assert r.status == 200
                msg = await asyncio.wait_for(ws.receive_json(), 2)
                assert msg["id"] == "sala-lampara" and msg["state"] == {"on": True}, msg

                async with http.post(f"{base}/api/devices/cine/run") as r:
                    assert r.status == 200
                await asyncio.sleep(0.4)

            after = states(await wait_ready(http, base))
            assert after["cine"] == {"on": True} and after["bienvenida"] == {"on": False}
            assert after["sala-lampara"] == {"on": True}  # la escena cine la deja prendida
            assert after["sala-luz"] == {"on": False} and after["cocina-luz"] == {"on": False}

            for path, code in (
                ("nada/toggle", 404),
                ("cine/toggle", 400),
                ("alcoba-cortina/stop", 400),  # esa cortina no tiene join de stop
                ("sala-luz/dim", 400),
            ):
                async with http.post(f"{base}/api/devices/{path}") as r:
                    assert r.status == code, (path, r.status)

            async with http.post(f"{base}/api/devices/sala-cortina/up") as r:
                assert r.status == 200
    finally:
        await runner.cleanup()


async def test_token() -> None:
    runner, base = await start(token="secreto")
    try:
        async with aiohttp.ClientSession() as http:
            async with http.get(f"{base}/api/house") as r:
                assert r.status == 401
            async with http.get(f"{base}/") as r:
                assert r.status == 200  # la interfaz se sirve sin token; los datos no
            headers = {"Authorization": "Bearer secreto"}
            await wait_ready(http, base, headers=headers)
            async with http.get(f"{base}/ws") as r:
                assert r.status == 401
            async with http.ws_connect(f"{base}/ws?token=secreto") as ws:
                assert (await ws.receive_json())["type"] == "snapshot"
    finally:
        await runner.cleanup()


async def test_read_only() -> None:
    runner, base = await start(read_only=True)
    try:
        async with aiohttp.ClientSession() as http:
            data = await wait_ready(http, base)
            assert data["read_only"] is True
            async with http.post(f"{base}/api/devices/sala-luz/toggle") as r:
                assert r.status == 403
    finally:
        await runner.cleanup()


async def test_state_only_lights() -> None:
    """Luces sin 'press': muestran estado y nivel, y no aceptan órdenes."""
    cfg = {
        "name": "Prueba",
        "devices": [
            {"id": "a", "name": "Luz", "room": "Uno", "type": "light", "level": 15},
            {"id": "b", "name": "Luz", "room": "Dos", "type": "light", "feedback": 470, "level": 10},
        ],
    }
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "house.json"
        path.write_text(json.dumps(cfg))
        runner, base = await start(config=path)
        try:
            async with aiohttp.ClientSession() as http:
                data = await wait_ready(http, base)
                dev = {d["id"]: d for d in data["devices"]}
                assert dev["a"]["can_press"] is False and dev["a"]["has_level"] is True
                assert dev["a"]["state"] == {"on": False, "level": 0}

                proc = runner.app["demo"].proc
                async with http.ws_connect(f"{base}/ws") as ws:
                    await ws.receive_json()
                    proc.set_analog(15, 65535)  # sin join on/off: encendida = nivel mayor que cero
                    msg = await asyncio.wait_for(ws.receive_json(), 2)
                    assert msg["id"] == "a" and msg["state"] == {"on": True, "level": 100}, msg

                    proc.set_analog(10, 22359)  # el nivel que subió la luz de la habitación principal
                    msg = await asyncio.wait_for(ws.receive_json(), 2)
                    assert msg["id"] == "b" and msg["state"]["level"] == 34, msg
                    assert msg["state"]["on"] is False  # su on/off (d470) todavía no cambió
                    proc.set_digital(470, True)
                    msg = await asyncio.wait_for(ws.receive_json(), 2)
                    assert msg["id"] == "b" and msg["state"] == {"on": True, "level": 34}, msg

                async with http.post(f"{base}/api/devices/a/toggle") as r:
                    assert r.status == 400  # no tiene join de pulsación
        finally:
            await runner.cleanup()


async def next_state(ws: aiohttp.ClientWebSocketResponse, dev_id: str, until: object = None) -> dict:
    """Lee mensajes hasta el estado de dev_id (y, si se da, hasta que cumpla 'until')."""
    async def loop() -> dict:
        while True:
            msg = await ws.receive_json()
            if msg.get("type") == "state" and msg["id"] == dev_id and (until is None or until(msg["state"])):
                return msg["state"]
    return await asyncio.wait_for(loop(), 5)


async def test_capabilities() -> None:
    """Cada dispositivo anuncia solo lo que sus joins permiten."""
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            data = await wait_ready(http, base)
            assert data["demo"] is True
            caps = {d["id"]: d["capabilities"] for d in data["devices"]}
            assert caps["sala-luz"] == {"onOff": {"read": True, "write": True}}
            assert caps["sala-pie"]["brightness"]["write"] is True
            assert "colorTemperature" not in caps["sala-pie"]
            assert caps["alcoba-lectura"]["colorTemperature"] == {
                "read": True, "write": True, "min": 2700, "max": 6500, "unit": "K"}
            assert caps["sala-cortina"]["position"]["write"] is True
            # Todos los cuartos tienen el mismo sistema de sonido.
            assert caps["sala-sonido"] == caps["cocina-sonido"] == caps["alcoba-sonido"]
            opts = caps["sala-sonido"]["sourceSelection"]["options"]
            assert [o["id"] for o in opts] == ["appletv", "ps5", "tv"]
            assert [o["remote"] for o in opts] == [False, False, True]  # solo la TV muestra el control remoto
            rooms = [r["id"] for r in data["rooms"]]
            assert rooms == ["sala", "cocina", "alcoba"], rooms  # 'General' es de toda la casa, no un cuarto
            general = next(d for d in data["devices"] if d["id"] == "todas-cortinas")
            assert general["scope"] == "house"
            assert caps["alcoba-cortina"] == {"openClose": {"write": True}, "positionEstimate": {"read": True, "write": False, "travel_s": 6.0}}
            assert "positionEstimate" not in caps["sala-cortina"]  # con sensor no se estima
    finally:
        await runner.cleanup()


async def test_set_values() -> None:
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            await wait_ready(http, base)
            async with http.ws_connect(f"{base}/ws") as ws:
                await ws.receive_json()

                async with http.post(f"{base}/api/devices/sala-pie/set", json={"level": 40}) as r:
                    assert r.status == 200, await r.text()
                st = await next_state(ws, "sala-pie", lambda s: s["level"] == 40)
                assert st["on"] is True

                async with http.post(f"{base}/api/devices/alcoba-lectura/set", json={"cct": 4600}) as r:
                    assert r.status == 200
                st = await next_state(ws, "alcoba-lectura", lambda s: abs(s["cct"] - 4600) <= 1)

                async with http.post(f"{base}/api/devices/sala-sonido/set", json={"volume": 55}) as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: s["volume"] == 55)
                async with http.post(f"{base}/api/devices/sala-sonido/set", json={"source": "ps5"}) as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: s["source"] == "ps5" and s["title"] == "")
                async with http.post(f"{base}/api/devices/sala-sonido/set", json={"source": "appletv"}) as r:
                    assert r.status == 200
                st = await next_state(ws, "sala-sonido", lambda s: s["title"] == "Clair de Lune")
                assert st["source"] == "appletv" and st["source_name"] == "Apple TV"
                async with http.post(f"{base}/api/devices/sala-sonido/mute") as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: s["muted"] is True)

                # Cortina con posición: la orden marca el movimiento; la posición llega después, del procesador.
                async with http.post(f"{base}/api/devices/sala-cortina/set", json={"position": 50}) as r:
                    assert r.status == 200
                st = await next_state(ws, "sala-cortina", lambda s: s["motion"] == "down")
                st = await next_state(ws, "sala-cortina", lambda s: s.get("position", 100) < 100)
                async with http.post(f"{base}/api/devices/sala-cortina/stop") as r:
                    assert r.status == 200
                await next_state(ws, "sala-cortina", lambda s: s["motion"] is None)

            # Un analógico enviado no queda guardado para repetirse al reconectar.
            panel = runner.app["house"].panel
            assert not any(k[0].value == "a" for k in panel._outputs), panel._outputs  # noqa: SLF001

            for dev, body, code in (
                ("sala-luz", {"level": 50}, 400),        # luz sin dimmer escribible
                ("sala-pie", {"level": 140}, 400),       # fuera de rango
                ("sala-pie", {"level": "mucho"}, 400),
                ("sala-pie", {"level": 1, "cct": 3000}, 400),
                ("alcoba-cortina", {"position": 30}, 400),  # cortina sin posición
                ("sala-sonido", {"source": "vinilo"}, 400),
                ("nada", {"level": 1}, 404),
            ):
                async with http.post(f"{base}/api/devices/{dev}/set", json=body) as r:
                    assert r.status == code, (dev, body, r.status, await r.text())
            async with http.post(f"{base}/api/devices/sala-pie/set", data="no es json") as r:
                assert r.status == 400
    finally:
        await runner.cleanup()


async def test_room_lights() -> None:
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            await wait_ready(http, base)
            async with http.post(f"{base}/api/rooms/sala/lights/on") as r:
                assert r.status == 200
                assert (await r.json())["skipped"] == 0
            await asyncio.sleep(0.4)
            after = states(await wait_ready(http, base))
            assert all(after[i]["on"] for i in ("sala-luz", "sala-lampara", "sala-pie")), after
            assert after["cocina-barra"]["on"] is False  # otro cuarto no cambia
            async with http.post(f"{base}/api/rooms/sala/lights/off") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            after = states(await wait_ready(http, base))
            assert not any(after[i]["on"] for i in ("sala-luz", "sala-lampara", "sala-pie")), after
            async with http.post(f"{base}/api/rooms/garaje/lights/on") as r:
                assert r.status == 404
            async with http.post(f"{base}/api/rooms/sala/lights/blink") as r:
                assert r.status == 400
    finally:
        await runner.cleanup()


async def test_shade_motion_expires() -> None:
    """Sin posición, el movimiento es la última orden y se borra al acabar el recorrido."""
    cfg = {"devices": [{"id": "c", "name": "Cortina", "room": "Uno", "type": "shade", "up": 1, "down": 2, "travel_s": 0.3}]}
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "house.json"
        path.write_text(json.dumps(cfg))
        runner, base = await start(config=path)
        try:
            async with aiohttp.ClientSession() as http:
                await wait_ready(http, base)
                async with http.ws_connect(f"{base}/ws") as ws:
                    await ws.receive_json()
                    async with http.post(f"{base}/api/devices/c/down") as r:
                        assert r.status == 200
                    st = await next_state(ws, "c")
                    assert st == {"motion": "down", "estimate": None}, st  # al arrancar no se sabe dónde está
                    # Tras el recorrido completo queda abajo, y desde ahí se estima por tiempo.
                    assert (await next_state(ws, "c")) == {"motion": None, "estimate": 0.0}
                    async with http.post(f"{base}/api/devices/c/up") as r:
                        assert r.status == 200
                    await asyncio.sleep(0.15)
                    est = (await (await http.get(f"{base}/api/house")).json())["devices"][0]["state"]["estimate"]
                    assert 25 <= est <= 75, est
                    assert (await next_state(ws, "c", lambda s: s["motion"] is None))["estimate"] == 100.0
        finally:
            await runner.cleanup()


async def test_house_wide() -> None:
    """Todas las luces y todo el audio de la casa, solo donde se puede hacer con seguridad."""
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            await wait_ready(http, base)
            async with http.post(f"{base}/api/house/lights/on") as r:
                assert r.status == 200 and (await r.json())["skipped"] == 0
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            lights = ["sala-luz", "sala-lampara", "sala-pie", "cocina-luz", "cocina-barra", "alcoba-luz", "alcoba-lectura"]
            assert all(st[i]["on"] for i in lights), st
            async with http.post(f"{base}/api/house/lights/off") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert not any(st[i]["on"] for i in lights), st

            async with http.post(f"{base}/api/house/audio/mute") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert st["sala-sonido"]["muted"] and st["cocina-sonido"]["muted"], st
            async with http.post(f"{base}/api/house/audio/off") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert not st["sala-sonido"]["on"] and not st["cocina-sonido"]["on"], st
            async with http.post(f"{base}/api/house/audio/loud") as r:
                assert r.status == 400
    finally:
        await runner.cleanup()


async def test_room_off_and_shades() -> None:
    """Apagar todo un cuarto (luces, música y TV) y mover todas sus cortinas."""
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            await wait_ready(http, base)
            async with http.post(f"{base}/api/devices/sala-sonido/on") as r:
                assert r.status == 200
            async with http.post(f"{base}/api/rooms/sala/lights/on") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert st["sala-sonido"]["on"] and st["sala-luz"]["on"], st
            async with http.post(f"{base}/api/rooms/sala/off") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert not any(st[i]["on"] for i in ("sala-luz", "sala-lampara", "sala-pie", "sala-sonido")), st
            assert st["cocina-luz"]["on"]  # otro cuarto no cambia
            # Encender todo: luces y sonido del cuarto.
            async with http.post(f"{base}/api/rooms/alcoba/on") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert st["alcoba-luz"]["on"] and st["alcoba-lectura"]["on"] and st["alcoba-sonido"]["on"], st
            assert not st["sala-sonido"]["on"]  # otro cuarto no cambia

            async with http.post(f"{base}/api/rooms/alcoba/shades/down") as r:
                assert r.status == 200
            assert states(await wait_ready(http, base))["alcoba-cortina"]["motion"] == "down"
            async with http.post(f"{base}/api/rooms/alcoba/shades/stop") as r:
                assert (await r.json())["skipped"] == 1  # esa cortina no tiene 'stop'
            async with http.post(f"{base}/api/rooms/cocina/shades/up") as r:
                assert r.status == 404
            async with http.post(f"{base}/api/rooms/sala/shades/spin") as r:
                assert r.status == 400
    finally:
        await runner.cleanup()


async def test_sound_variants() -> None:
    """Equipos más sencillos que los de la demo: solo + / − de volumen, y TV sin estado de encendido."""
    cfg = {"devices": [
        {"id": "parlantes", "name": "Parlantes", "room": "Uno", "type": "audio", "power": 1, "power_feedback": 1,
         "volume": 2, "volume_up": 3, "volume_down": 4},
        {"id": "tv", "name": "TV", "room": "Uno", "type": "tv", "power_on": 5, "power_off": 6, "volume_up": 7, "volume_down": 8},
    ]}
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "house.json"
        path.write_text(json.dumps(cfg))
        runner, base = await start(config=path)
        try:
            async with aiohttp.ClientSession() as http:
                data = await wait_ready(http, base)
                caps = {d["id"]: d["capabilities"] for d in data["devices"]}
                assert caps["parlantes"]["volume"] == {"read": True, "write": False, "step": True, "min": 0, "max": 100, "unit": "%"}
                assert caps["tv"]["onOff"] == {"read": False, "write": True, "discrete": True}
                assert "channel" not in caps["tv"] and "remoteKeys" not in caps["tv"]
                for path_, code in (
                    ("parlantes/volume_up", 200), ("parlantes/play", 400),
                    ("tv/on", 200), ("tv/toggle", 400),  # sin estado no se sabe hacia dónde alternar
                    ("tv/key:ok", 400), ("tv/channel_up", 400),
                ):
                    async with http.post(f"{base}/api/devices/{path_}") as r:
                        assert r.status == code, (path_, r.status, await r.text())
                async with http.post(f"{base}/api/devices/parlantes/set", json={"volume": 30}) as r:
                    assert r.status == 400  # solo sube y baja
                async with http.post(f"{base}/api/rooms/uno/off") as r:  # la TV sin estado recibe su botón de apagar
                    assert r.status == 200 and (await r.json())["sent"] >= 1
        finally:
            await runner.cleanup()


async def test_room_scenes() -> None:
    """Un ambiente de cuarto solo cambia ese cuarto, y su marca de activo no apaga la de otros cuartos."""
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            data = await wait_ready(http, base)
            scenes = {d["id"]: d for d in data["devices"] if d["type"] == "scene"}
            assert scenes["cine"]["scope"] == "house" and scenes["sala-pelicula"]["room_id"] == "sala"
            async with http.post(f"{base}/api/devices/alcoba-leer/run") as r:
                assert r.status == 200
            async with http.post(f"{base}/api/devices/sala-pelicula/run") as r:
                assert r.status == 200
            await asyncio.sleep(0.4)
            st = states(await wait_ready(http, base))
            assert st["sala-pelicula"]["on"] and st["alcoba-leer"]["on"], st  # cada cuarto con su ambiente
            assert st["sala-pie"] == {"on": True, "level": 20} and not st["sala-luz"]["on"], st
            assert st["sala-sonido"]["on"] and st["sala-sonido"]["source"] == "tv", st
            assert st["cocina-luz"]["on"]  # otro cuarto no cambia
            assert st["alcoba-lectura"]["level"] == 80 and not st["alcoba-luz"]["on"], st
            async with http.post(f"{base}/api/devices/sala-luz/toggle") as r:  # cambio a mano en la sala
                assert r.status == 200
            await asyncio.sleep(0.3)
            st = states(await wait_ready(http, base))
            assert not st["sala-pelicula"]["on"] and st["alcoba-leer"]["on"], st
    finally:
        await runner.cleanup()


async def test_tv() -> None:
    """Televisor: encendido, canal, teclado numérico, teclas del control y entradas."""
    runner, base = await start()
    try:
        async with aiohttp.ClientSession() as http:
            data = await wait_ready(http, base)
            caps = {d["id"]: d["capabilities"] for d in data["devices"]}
            tv = caps["sala-sonido"]
            assert tv["onOff"] == {"read": True, "write": True}
            assert tv["channel"] == {"read": True, "write": True} and tv["keypad"] == {"write": True}
            assert tv["remoteKeys"]["keys"][:5] == ["up", "down", "left", "right", "ok"]

            async with http.ws_connect(f"{base}/ws") as ws:
                await ws.receive_json()
                async with http.post(f"{base}/api/devices/sala-sonido/off") as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: not s.get("on"))
                async with http.post(f"{base}/api/devices/sala-sonido/toggle") as r:
                    assert r.status == 200
                st = await next_state(ws, "sala-sonido", lambda s: s.get("on") and s.get("channel") == "7")
                async with http.post(f"{base}/api/devices/sala-sonido/channel_up") as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: s["channel"] == "8")
                for digit in "25":
                    async with http.post(f"{base}/api/devices/sala-sonido/digit:{digit}") as r:
                        assert r.status == 200
                    await asyncio.sleep(0.25)
                await next_state(ws, "sala-sonido", lambda s: s["channel"] == "25")
                async with http.post(f"{base}/api/devices/sala-sonido/set", json={"source": "ps5"}) as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: s["source"] == "ps5" and s["source_name"] == "PS5")
                async with http.post(f"{base}/api/devices/sala-sonido/set", json={"volume": 35}) as r:
                    assert r.status == 200
                await next_state(ws, "sala-sonido", lambda s: s["volume"] == 35)

            for path, code in (
                ("sala-sonido/key:ok", 200), ("sala-sonido/key:volar", 400), ("sala-sonido/digit:x", 400), ("sala-sonido/digit:12", 400),
            ):
                async with http.post(f"{base}/api/devices/{path}") as r:
                    assert r.status == code, (path, r.status, await r.text())
    finally:
        await runner.cleanup()


def test_config_errors() -> None:
    from bridge.server import ConfigError, load_config

    bad = [
        {"devices": [{"id": "x", "type": "light", "press": 1, "level_set": 2}]},
        {"devices": [{"id": "x", "type": "light", "press": 1, "tone": "rosa"}]},
        {"devices": [{"id": "x", "type": "audio"}]},
        {"devices": [{"id": "x", "type": "audio", "speakers": [{"x": 1, "y": 1}]}]},  # sin joins hace falta "verified": false
        {"devices": [{"id": "x", "type": "light", "fixtures": [{"x": 1, "y": 1}]}]},  # igual en una luz
        {"devices": [{"id": "x", "type": "shade", "up": 1, "down": 2, "fixtures": [{"x": 1, "y": 1}]}]},  # 'fixtures' es solo de luces
        {"devices": [{"id": "x", "type": "shade", "up": 1, "down": 2, "plan": {"x": 1, "y": 1, "w": 0}}]},
        {"devices": [{"id": "x", "type": "light", "press": 1, "plan": {"x": 1, "y": 1, "w": 2}}]},  # 'w' es solo de cortinas
        {"devices": [{"id": "x", "type": "tv"}]},
        {"devices": [{"id": "x", "type": "tv", "power_on": 1}]},
        {"devices": [{"id": "x", "type": "tv", "keys": {"volar": 1}}]},
        {"devices": [{"id": "x", "type": "tv", "power": 1, "digits": [1, 2, 3]}]},
        {"devices": [{"id": "x", "type": "shade", "up": 1, "down": 2, "position_set": 3}]},
        {"devices": [{"id": "x", "type": "audio", "power": 1, "sources": [{"name": "TV"}]}]},
        {"rooms": [{"name": "Sala", "icon": "nave"}], "devices": []},
        {"rooms": [{"name": "Sala", "plan": {"width": 0, "height": 3}}], "devices": []},
        {"rooms": [{"name": "Sala", "plan": {"width": 3, "height": 3, "decor": "M0 0L1 1<script>"}}], "devices": []},  # solo trazos
    ]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "house.json"
        for cfg in bad:
            path.write_text(json.dumps(cfg))
            try:
                load_config(path)
            except ConfigError:
                continue
            raise AssertionError(f"debió fallar: {cfg}")
    for name in ("house.json", "house.real.json"):
        if (ROOT / name).exists():  # house.real.json no se sube a git
            load_config(ROOT / name)


async def main() -> None:
    test_config_errors()
    print("ok   test_config_errors")
    for test in (test_actions_and_websocket, test_token, test_read_only, test_state_only_lights,
                 test_capabilities, test_set_values, test_room_lights, test_house_wide, test_room_off_and_shades, test_sound_variants, test_room_scenes, test_tv, test_shade_motion_expires):
        await test()
        print("ok  ", test.__name__)


if __name__ == "__main__":
    asyncio.run(main())
