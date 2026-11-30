"""Prueba de la interfaz en un navegador real (Chrome sin cabeza, con Playwright).

    pip install playwright        # solo para desarrollo; usa el Chrome instalado
    python tests/ui_check.py

Levanta el puente en modo demo y revisa con clics, teclado y arrastres:
- que una orden se muestre como pendiente y luego como confirmada por la casa,
- que arrastrar un deslizador no inunde la casa de órdenes,
- cortinas, audio, el selector de tema claro/oscuro y la ausencia de errores en la consola,
- que con la configuración real (house.real.json, sobre el procesador simulado) no aparezcan
  controles que el hardware no tiene.
"""

from __future__ import annotations

import asyncio
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
import re
from pathlib import Path

from playwright.async_api import Page, async_playwright, expect

ROOT = Path(__file__).resolve().parent.parent


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextmanager
def bridge(*args: str):
    port = free_port()
    proc = subprocess.Popen([sys.executable, "-m", "bridge.server", "--demo", "--port", str(port), *args],
                            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", port)) == 0:
                    break
            time.sleep(0.1)
        yield f"http://127.0.0.1:{port}"
    finally:
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:  # un WebSocket abierto puede demorar el cierre ordenado
            proc.kill()


async def open_page(browser, base: str, *, width: int = 1280, height: int = 900) -> tuple[Page, list[str]]:
    ctx = await browser.new_context(viewport={"width": width, "height": height})
    page = await ctx.new_page()
    errors: list[str] = []
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e)))
    await page.goto(base + "/")
    await expect(page.locator(".status[data-tone='ok']:visible").first).to_be_visible(timeout=8000)
    return page, errors


async def check_demo(browser, base: str) -> None:
    page, errors = await open_page(browser, base)
    await expect(page.locator("#view .home")).to_be_visible()
    # La URL inicial no tiene hash. El aviso de carga de los 700 ms no debe reemplazar Inicio.
    await page.wait_for_timeout(750)
    await expect(page.locator("#view .home")).to_be_visible(timeout=500)
    await page.goto(base + "/#/room/sala")
    # "Todo" es un resumen con acciones; los controles detallados están en cada filtro.
    await expect(page.locator(".overview")).to_be_visible()
    assert await page.locator(".controls > .section:not(.overview):not([hidden])").count() == 0
    await page.locator(".filter.light").click()
    lamp = page.locator("#dev-sala-lampara .lamp-btn")
    await expect(lamp).to_have_attribute("aria-pressed", "false")

    # Encender: primero pendiente, luego confirmada por la casa.
    await lamp.click()
    await expect(lamp).to_have_attribute("aria-pressed", "true", timeout=4000)
    await expect(page.locator("#dev-sala-lampara")).to_have_attribute("data-pending", "false", timeout=4000)
    await expect(page.locator("#dev-sala-lampara .state")).to_have_text("Encendida")

    # Dimmer: teclado (Fin = 100 %) y confirmación por el puente.
    dimmer = page.locator("#dev-sala-pie [role=slider]")
    await dimmer.focus()
    await page.keyboard.press("End")
    await expect(page.locator("#dev-sala-pie .state")).to_have_text("Encendida · 100 %", timeout=4000)

    # Arrastrar con 60 movimientos: la casa recibe como mucho una orden cada 200 ms
    # (no una por movimiento), y la última es el valor final.
    sent: list[str] = []
    page.on("request", lambda r: "/sala-pie/set" in r.url and sent.append(r.post_data or ""))
    box = await dimmer.bounding_box()
    y = box["y"] + box["height"] / 2
    await page.mouse.move(box["x"] + box["width"] * 0.9, y)
    await page.mouse.down()
    t0 = time.monotonic()
    for i in range(60):
        await page.mouse.move(box["x"] + box["width"] * (0.9 - 0.6 * (i + 1) / 60), y)
        await page.wait_for_timeout(25)
    await page.mouse.up()
    allowed = int((time.monotonic() - t0) / 0.2) + 2
    await page.wait_for_timeout(800)
    assert 2 <= len(sent) <= min(allowed, 30), f"{len(sent)} órdenes para 60 movimientos (máximo {allowed})"
    final = await dimmer.get_attribute("aria-valuenow")
    assert f'"level": {final}' in sent[-1] or f'"level":{final}' in sent[-1], (final, sent[-1])
    await expect(page.locator("#dev-sala-pie .state")).to_have_text(f"Encendida · {final} %", timeout=4000)

    # Cortina con posición: el panel abre, Inicio la manda a 0 % y se ve el movimiento.
    await page.locator(".filter.shade").click()
    await page.locator("#dev-sala-cortina").get_by_role("button", name="Posición", exact=True).click()
    window = page.locator("#sheet [role=slider]")
    await expect(window).to_be_visible()
    await window.focus()
    await page.keyboard.press("Home")
    await expect(page.locator("#sheet .head p")).to_contain_text("Cerrando", timeout=4000)
    await page.keyboard.press("Escape")
    await expect(page.locator("#sheet")).not_to_have_attribute("open", "", timeout=2000)

    # Sonido: un solo panel con volumen y fuentes siempre a la vista; el control remoto solo con la fuente TV.
    await page.locator(".filter.audio").click()
    panel = page.locator("#dev-sala-sonido")
    await expect(panel.locator(".sound-volume [role=slider]")).to_be_visible()
    await expect(panel.locator(".remote-box")).to_be_hidden()  # Apple TV: sin control
    await panel.locator(".source-chip").filter(has_text=re.compile("^TV$")).click()
    await expect(panel.locator(".remote-box")).to_be_visible(timeout=4000)
    await panel.get_by_role("button", name="Teclado numérico").click()
    for d in "42":
        await panel.get_by_role("button", name=f"{d} · Sonido").click()
    await expect(panel.locator(".state")).to_contain_text("Canal 42", timeout=4000)
    await panel.locator(".source-chip").filter(has_text=re.compile("^PS5$")).click()
    await expect(panel.locator(".remote-box")).to_be_hidden(timeout=4000)
    assert await page.locator(".viz").is_hidden()  # el mapa solo se ve en "Todo"
    await panel.get_by_role("button", name="Silenciar · Sonido").click()
    await expect(panel.get_by_role("button", name="Activar sonido · Sonido")).to_have_attribute("aria-pressed", "true", timeout=4000)

    # Luces de todo el cuarto.
    await page.locator(".filter.light").click()
    await page.get_by_role("button", name="Apagar todas").click()
    await expect(page.locator("#dev-sala-luz .lamp-btn")).to_have_attribute("aria-pressed", "false", timeout=4000)
    await expect(page.locator("#dev-sala-pie .lamp-btn")).to_have_attribute("aria-pressed", "false", timeout=4000)

    # Categorías: Cocina no tiene cortinas, así que esa sección no existe.
    await page.goto(base + "/#/room/cocina")
    assert await page.locator(".filter.light").count() == 1
    assert await page.locator(".filter.shade").count() == 0 and await page.locator("#cat-shade").count() == 0
    await page.locator(".filter.audio").click()
    # El sonido de cada cuarto es igual: volumen con deslizador y las mismas fuentes.
    await expect(page.locator("#dev-cocina-sonido .sound-volume [role=slider]")).to_be_visible()
    assert await page.locator("#dev-cocina-sonido .source-chip").all_inner_texts() == ["Apple TV", "PS5", "TV"]
    assert await page.locator(".viz").is_hidden()  # el mapa solo se ve en "Todo"

    # Temperatura de color solo donde existe.
    await page.goto(base + "/#/room/alcoba")
    assert await page.locator("#dev-alcoba-luz").get_by_role("button", name="Ajustar").count() == 0
    await page.locator(".filter.light").click()
    await page.locator("#dev-alcoba-lectura").get_by_role("button", name="Ajustar").click()
    await expect(page.locator("#sheet").get_by_text("Temperatura de color")).to_be_visible()
    await page.keyboard.press("Escape")

    # Desde otro filtro, "Todo" vuelve al resumen; tocarlo otra vez, ya elegido, lleva al inicio.
    await page.locator(".filter.all").click()
    await expect(page.locator(".filter.all")).to_have_attribute("aria-pressed", "true")
    await expect(page).to_have_url(re.compile(r"#/room/alcoba$"))
    await page.locator(".filter.all").click()
    await expect(page).to_have_url(re.compile(r"#/$"))
    await expect(page.locator(".room-tile").first).to_be_visible()

    # Ambientes propios del cuarto y "Encender todo" en "Todo".
    await page.goto(base + "/#/room/alcoba")
    await expect(page.locator(".viz")).to_be_visible()
    assert await page.locator(".ov-scenes .scene .name").all_inner_texts() == ["Leer", "Dormir"]
    await page.locator(".ov-scenes .scene", has_text="Leer").click()
    await expect(page.locator(".ov-scenes .scene", has_text="Leer")).to_have_attribute("aria-pressed", "true", timeout=4000)
    await page.locator(".overview").get_by_role("button", name="Encender todo").click()
    await expect(page.locator(".overview .ov-state")).to_contain_text("sonido", timeout=4000)

    # "Todo" > Apagar todo: luces, música y TV del cuarto.
    await page.goto(base + "/#/room/sala")
    overview = page.locator(".overview")
    await overview.get_by_role("button", name="Encender las luces de Sala").click()
    await expect(overview.locator(".ov-state")).to_contain_text("luces", timeout=4000)
    await overview.get_by_role("button", name="Apagar todo").click()
    await expect(overview.locator(".ov-state")).to_have_text("Todo apagado", timeout=4000)
    await overview.get_by_role("button", name="Ver Cortinas").click()
    await expect(page.locator("#dev-sala-cortina")).to_be_visible()
    await page.goto(base + "/#/room/alcoba")

    # Tema: el selector fuerza oscuro y claro, y la elección queda guardada.
    await page.locator(".sidebar .mode").get_by_role("button", name="Modo oscuro").click()
    await expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    await page.locator(".sidebar .mode").get_by_role("button", name="Modo claro").click()
    await expect(page.locator("html")).to_have_attribute("data-theme", "light")
    await expect(page).to_have_url(f"{base}/#/room/alcoba")

    assert not errors, errors
    await page.context.close()


async def check_real_config(browser, base: str) -> None:
    """La casa real sobre el procesador simulado: solo los controles que el hardware tiene."""
    page, errors = await open_page(browser, base, width=390, height=844)
    await page.goto(base + "/#/room/habitacion-papas")
    # Nivel solo de lectura: se muestra, pero no hay deslizador ni panel de ajuste.
    assert await page.locator("#dev-hab-papas-luz [role=slider]").count() == 0
    assert await page.locator("#dev-hab-papas-luz").get_by_role("button", name="Ajustar").count() == 0
    # Tocar una cortina en el plano lleva a la sección de cortinas, sin abrir ningún panel encima.
    await page.locator("figure.viz [role=button][aria-label^='Cortina']").click()
    await expect(page.locator(".filter.shade")).to_have_attribute("aria-pressed", "true")
    await expect(page.locator("#dev-papas-cortina")).to_be_visible()
    assert not await page.locator("#sheet[open]").count()
    await page.locator(".filter.all").click()
    # Luz sin joins, solo para el plano: "Sin conectar" y ningún botón; en el plano no se puede tocar.
    await page.locator(".filter.light").click()
    placeholder = page.locator("#dev-papas-estar")
    await expect(placeholder.locator(".state")).to_have_text("Sin conectar")
    await expect(placeholder.get_by_text("Sin probar")).to_be_visible()
    assert await placeholder.get_by_role("button").count() == 0
    assert await page.locator("figure.viz [role=img][aria-label^='Luz silla']").count() == 1
    assert await page.locator("figure.viz [role=button][aria-label^='Luz silla']").count() == 0
    # Un circuito con varias luces se dibuja en cada una: 2 de "Luz cama" + 1 de "Luz silla".
    assert await page.locator("figure.viz .viz-bulb").count() == 3
    # Cortinas sin sensor: posición estimada por tiempo, desconocida hasta un recorrido completo,
    # y ningún control de posición.
    await page.locator(".filter.shade").click()
    card = page.locator("#dev-papas-cortina")
    await expect(card.locator(".state")).to_have_text("Posición por estimar")
    assert await card.get_by_role("button", name="Posición", exact=True).count() == 0
    # Todas las cortinas se abren y se cierran: ningún botón dice subir ni bajar.
    assert await page.get_by_role("button", name="Bajar Cortina").count() == 0
    assert await page.get_by_role("button", name="Subir Blackout").count() == 0
    await card.get_by_role("button", name="Cerrar Cortina").click()
    await expect(card.locator(".state")).to_have_text("Cerrando · orden enviada", timeout=3000)
    await card.get_by_role("button", name="Parar Cortina").click()
    await expect(card.locator(".state")).to_have_text("Posición por estimar", timeout=3000)
    # "Todas las cortinas" mueve también las de cada cuarto.
    await page.goto(base + "/#/")
    await page.locator(".card", has_text="Todas las cortinas").get_by_role("button", name="Abrir Todas las cortinas").click()
    await page.goto(base + "/#/room/habitacion-papas")
    await expect(card.locator(".state")).to_have_text("Abriendo · orden enviada", timeout=3000)
    await expect(page.locator("#dev-papas-blackout .state")).to_have_text("Abriendo · orden enviada")
    # Sonido sin joins, solo para el plano: se ve "Sin conectar" y no ofrece controles. Las fuentes de la
    # placa multimedia se ven, pero quedan deshabilitadas hasta que tengan su join.
    await page.locator(".filter.audio").click()
    audio = page.locator(".sound-panel")
    await expect(audio.locator(".state")).to_have_text("Sin conectar")
    await expect(audio.get_by_text("Sin probar")).to_be_visible()
    assert await audio.locator("[role=slider]").count() == 0
    assert await audio.locator(".source-chip").all_inner_texts() == ["Placa HDMI", "Placa RCA"]
    assert await audio.get_by_role("button").count() == await audio.locator(".source-chip:disabled").count() == 2
    # Desde la barra de abajo se salta a otra zona sin volver a Inicio.
    await page.locator("#dock .filter.zones").click()
    await expect(page.locator(".room-list a[aria-current=page]")).to_have_text(re.compile("Habitación Papás"))
    await page.locator(".room-list a", has_text="Balcón").click()
    await expect(page).to_have_url(re.compile(r"#/room/balcon$"))
    await page.locator(".filter.audio").click()
    assert await page.locator(".sound-panel .source-chip").all_inner_texts() == ["Placa RCA"]
    # Al salir de un cuarto y volver a entrar se empieza siempre en "Todo", aunque se hubiera elegido otro filtro.
    await page.goto(base + "/#/")
    await page.goto(base + "/#/room/habitacion-papas")
    await expect(page.locator(".filter.all")).to_have_attribute("aria-pressed", "true")
    # Inicio: 7 cuartos visibles más "Otros" (que agrupa los otros 6), en el orden pedido y sin desplazar de lado.
    await page.goto(base + "/#/")
    tiles = page.locator(".room-tiles .room-tile")
    assert await tiles.count() == 8
    assert await tiles.locator(".name").all_inner_texts() == [
        "Habitación Papás", "Habitación Pablo", "Habitación Miguel", "Sala de juegos", "Sala de estar", "Balcón", "Cocina", "Otros"]
    await tiles.last.click()
    await expect(page.locator(".room-list a")).to_have_count(6)
    await page.locator(".room-list a", has_text="Oficina").click()
    await expect(page).to_have_url(re.compile(r"#/room/oficina$"))
    await page.goto(base + "/#/")
    assert await page.evaluate("() => { const n = document.querySelector('.room-tiles'); return n.scrollWidth <= n.clientWidth + 1; }")
    assert await page.evaluate("() => [...document.querySelectorAll('.room-tiles .room-tile')].every((t) => t.getBoundingClientRect().right <= innerWidth)")
    # El grupo general está marcado como no probado.
    await page.goto(base + "/#/")
    await expect(page.get_by_text("Sin probar")).to_be_visible()
    assert not errors, errors
    await page.context.close()


async def main() -> None:
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome")
        with bridge() as base:
            await check_demo(browser, base)
            print("ok   check_demo")
        if (ROOT / "house.real.json").exists():  # no se sube a git
            with bridge("--config", str(ROOT / "house.real.json")) as base:
                await check_real_config(browser, base)
                print("ok   check_real_config")
        await browser.close()

        browser = await p.chromium.launch(channel="chrome")
        with bridge("--read-only") as base:
            page = await (await browser.new_context()).new_page()
            await page.goto(base + "/#/room/sala")
            await expect(page.locator(".banner").get_by_text("Modo solo lectura")).to_be_visible(timeout=8000)
            await expect(page.locator("#dev-sala-luz .lamp-btn")).to_be_disabled()
            print("ok   check_read_only")
        await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
