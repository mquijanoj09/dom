"""Genera los íconos de la app (estilo ícono de sistema iOS).

Uso: python3 tools/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

WEB = Path(__file__).resolve().parent.parent / "web"
S = 2048  # lienzo de trabajo; se reduce con LANCZOS para bordes suaves
TOP, BOTTOM = (255, 196, 64), (255, 140, 0)


def background():
    grad = Image.new("RGB", (1, S))
    for y in range(S):
        t = y / (S - 1)
        grad.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM)))
    return grad.resize((S, S))


def glyph_mask():
    """Bombillo relleno al estilo SF Symbols, en coordenadas de 1024."""
    m = Image.new("L", (S, S), 0)
    d = ImageDraw.Draw(m)
    k = S / 1024
    z = 0.88  # escala del glifo respecto al centro
    sc = lambda *v: [round((512 + (x - 512) * z) * k) for x in v]
    cx, cy, r = 512, 405, 220
    d.ellipse(sc(cx - r, cy - r, cx + r, cy + r), fill=255)
    # cuello que se estrecha desde la esfera
    d.polygon([tuple(sc(358, 560)), tuple(sc(666, 560)), tuple(sc(606, 676)), tuple(sc(418, 676))], fill=255)
    d.rounded_rectangle(sc(418, 640, 606, 700), radius=round(28 * k * z), fill=255)
    # redondea la unión esfera-cuello (desenfoque + umbral)
    m = m.filter(ImageFilter.GaussianBlur(S * 0.018)).point(lambda v: 255 if v > 128 else 0)
    d = ImageDraw.Draw(m)
    # rosca
    d.rounded_rectangle(sc(420, 728, 604, 772), radius=round(22 * k * z), fill=255)
    d.rounded_rectangle(sc(450, 798, 574, 838), radius=round(20 * k * z), fill=255)
    return m.filter(ImageFilter.GaussianBlur(1.2))


def render():
    img = background()
    mask = glyph_mask()
    # sombra muy sutil, como en los íconos de Apple
    shadow = mask.filter(ImageFilter.GaussianBlur(S * 0.012)).point(lambda v: v * 0.22)
    offset = Image.new("L", (S, S), 0)
    offset.paste(shadow, (0, round(S * 0.008)))
    img.paste((150, 70, 0), mask=offset)
    img.paste((255, 255, 255), mask=mask)
    return img


if __name__ == "__main__":
    big = render()
    for name, size in (("icon-512.png", 512), ("icon-192.png", 192), ("apple-touch-icon.png", 180)):
        big.resize((size, size), Image.LANCZOS).save(WEB / name, optimize=True)
        print("ok", name)
