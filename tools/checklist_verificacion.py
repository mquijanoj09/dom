"""Genera una lista de verificación por cuarto a partir de un borrador de configuración.

No se conecta a la casa. Ordena los controles de menor a mayor riesgo para probarlos uno por uno
con tools/probar_pulso.py.
"""
import argparse, json
from collections import defaultdict
from pathlib import Path

RISK = {'light': 1, 'audio': 2, 'tv': 2, 'shade': 3, 'scene': 4}
LABEL = {1: 'Luces', 2: 'Sonido y pantallas', 3: 'Cortinas (se mueven)', 4: 'Escenas (mueven varias cosas)'}


def joins(d):
    out = []
    for k, v in d.items():
        if k in ('press', 'up', 'down', 'stop', 'power', 'mute', 'volume_up', 'volume_down', 'channel_up', 'channel_down'):
            out.append(f'{k}={v}')
    for k, v in d.get('keys', {}).items():
        out.append(f'{k}=' + (f"SO{v['so']}.{v['join']}" if isinstance(v, dict) else str(v)))
    return ', '.join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('config', type=Path)
    ap.add_argument('--out', type=Path, default=Path('tmp/verificacion.md'))
    a = ap.parse_args()
    cfg = json.loads(a.config.read_text())
    rooms = defaultdict(list)
    for d in cfg['devices']:
        rooms[d.get('room', 'Toda la casa')].append(d)
    lines = ['# Verificación de controles', '',
             'Prueba de a uno, con `python tools/probar_pulso.py <IP> 0x03 <join>`. Marca cuando haga lo esperado.', '',
             'Orden sugerido: cuartos con menos riesgo primero; dentro de cada cuarto, luces, sonido y pantallas, cortinas y escenas.', '']
    for room, devs in rooms.items():
        lines += [f'## {room}', '']
        for risk in sorted({RISK[d['type']] for d in devs}):
            lines.append(f'**{LABEL[risk]}**')
            for d in devs:
                if RISK[d['type']] == risk:
                    lines.append(f"- [ ] {d['name']} — {joins(d)}")
            lines.append('')
    a.out.write_text('\n'.join(lines))
    print(a.out.resolve(), sum(len(v) for v in rooms.values()), 'dispositivos')


main()
