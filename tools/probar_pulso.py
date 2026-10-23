"""Presiona UN join digital, una sola vez, y muestra qué cambia en respuesta.

    python tools/probar_pulso.py 192.168.1.100 0x04 501

Es lo mismo que haría un toque en un botón de una pantalla. Por seguridad:
  - pide confirmación escrita antes de enviar nada,
  - presiona un solo join por ejecución, sin bucles,
  - antes de presionar escucha un segundo para saber qué ya se movía solo.

No lo uses con joins cuyo efecto no conoces: un botón puede abrir una puerta, mover un
portón o tocar la alarma. Úsalo con joins que ya sabes que pertenecen a una luz.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import time

from pycrestron_cip import CipClient, CipError, IpidNotDefinedError, JoinType, JoinUpdate


def resumir(eventos: list[tuple[float, JoinUpdate]], t0: float) -> list[str]:
    """Digitales tal cual; analógicos como 'de X a Y' (cada valor llega repetido)."""
    lineas: list[tuple[float, str]] = []
    analogos: dict[int, list[tuple[float, int]]] = {}
    for t, u in eventos:
        if u.type is JoinType.ANALOG:
            analogos.setdefault(u.join, []).append((t, int(u.value)))
        else:
            lineas.append((t, f"{u.type.value}{u.join}  {u.value}   (a los {t - t0:.1f} s)"))
    for join, pasos in analogos.items():
        valores: list[int] = []
        for _, v in pasos:
            if not valores or valores[-1] != v:
                valores.append(v)
        lineas.append(
            (pasos[0][0], f"a{join}  {valores[0]} -> {valores[-1]}   ({len(valores)} valores, de {pasos[0][0] - t0:.1f} s a {pasos[-1][0] - t0:.1f} s)")
        )
    return [texto for _, texto in sorted(lineas)]


async def ejecutar(args: argparse.Namespace, ipid: int) -> None:
    eventos: list[tuple[float, JoinUpdate]] = []
    try:
        async with CipClient(args.host, ipid, port=args.port, reconnect=False) as panel:
            panel.subscribe(lambda u: eventos.append((time.monotonic(), u)))
            await asyncio.sleep(1.0)  # lo que llegue ahora ya se movía solo
            t_pulso = time.monotonic()
            await panel.pulse(args.join, hold=args.hold)
            await asyncio.sleep(args.seconds)
    except IpidNotDefinedError:
        sys.exit(f"El procesador no tiene definido el IP ID 0x{ipid:02X}. No se envió nada.")
    except CipError as err:
        sys.exit(f"No se pudo conectar: {err}. No se envió nada.")

    antes = [(t, u) for t, u in eventos if t < t_pulso]
    despues = [(t, u) for t, u in eventos if t >= t_pulso]

    if antes:
        print("\nYa se movían solos antes de pulsar (ignóralos):")
        for linea in resumir(antes, t_pulso):
            print("  " + linea)

    print(f"\nReacción en los {args.seconds:g} s siguientes a pulsar d{args.join}:")
    lineas = resumir(despues, t_pulso)
    if lineas:
        for linea in lineas:
            print("  " + linea)
    else:
        print("  Nada cambió. Este join no parece ser el botón de una luz en este panel.")


def main() -> None:
    ap = argparse.ArgumentParser(description="Presiona un join digital una vez y muestra la reacción.")
    ap.add_argument("host")
    ap.add_argument("ipid", help="por ejemplo 0x04")
    ap.add_argument("join", type=int, help="número del join digital a presionar")
    ap.add_argument("--seconds", type=float, default=6.0, help="cuánto escuchar después de pulsar")
    ap.add_argument("--hold", type=float, default=0.1, help="cuánto dura el toque, en segundos")
    ap.add_argument("--port", type=int, default=None)
    args = ap.parse_args()

    ipid = int(args.ipid, 0)
    if not 1 <= args.join <= 32767:
        sys.exit("El join digital debe estar entre 1 y 32767.")

    print(f"Voy a presionar y soltar el digital d{args.join} UNA vez, usando el IP ID 0x{ipid:02X}.")
    print("Es lo mismo que haría tocar ese botón en una pantalla. Si no sabes qué hace, no sigas.")
    if input('Escribe "si" para continuar: ').strip().lower() != "si":
        sys.exit("Cancelado. No se envió nada.")

    asyncio.run(ejecutar(args, ipid))


if __name__ == "__main__":
    main()
