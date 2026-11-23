"""Extrae conexiones del panel y un borrador de luces, escenas y cortinas.

No se conecta a la MC3. Los joins digitales se conservan con su índice de panel;
los smart objects se inventarían por separado porque el puente aún no los envía.
"""
from __future__ import annotations
import argparse
from collections import Counter
import json
from pathlib import Path
import re

ROOMS = {
    'Hall': 'Hall', 'Alcoba_Ppal': 'Alcoba principal', 'WC_Ppal': 'Baño principal',
    'WC': 'Vestier principal', 'Alcoba2': 'Alcoba Pablo', 'Alcoba3': 'Alcoba Miguel',
    'Corredor': 'Corredor', 'Estar': 'Estar', 'Balcon': 'Balcón', 'Salon': 'Salón',
    'Acceso': 'Acceso', 'Lampara': 'Lámpara', 'Comedor': 'Comedor', 'Cocina': 'Cocina',
    'Auxiliar': 'Cocina auxiliar', 'Oficina': 'Oficina', 'Huesped': 'Alcoba huéspedes',
    'Central': 'Alcoba huéspedes auxiliar', 'General': 'Toda la casa',
}

def records(path):
    text = path.read_bytes().decode('cp1252')
    return [dict(line.split('=', 1) for line in b.splitlines() if '=' in line)
            for b in re.findall(r'^\[\r?\n(.*?)^\]\r?$', text, re.M | re.S)]


# Alias de SIMPL (con sus variantes) -> cuarto de la app.
MEDIA_ALIASES = {
    'Alcoba_Ppal': 'Alcoba principal', 'Alcoba_Ppal.': 'Alcoba principal', 'Alcoba': 'Alcoba principal',
    'Alcoba2': 'Alcoba Pablo', 'Alcoba_2': 'Alcoba Pablo',
    'Alcoba3': 'Alcoba Miguel', 'Alcoba_3': 'Alcoba Miguel',
    'Estar': 'Estar', 'Balcon': 'Balcón', 'Cocina': 'Cocina',
}
# Teclas de la app -> sufijo del join en SIMPL (cursor y teclado numérico son smart objects: no se envían).
KEYS = {'guide': 'Guide', 'menu': 'Menu', 'back': 'Return', 'exit': 'Exit', 'info': 'Info',
        'play': 'Play', 'pause': 'Pause', 'rewind': 'Rew', 'forward': 'Fwd'}
TV_KEYS_ALT = {'back': ('Back',), 'rewind': ('Rewind',), 'forward': ('Forward',)}


def media_devices(outputs, inputs):
    """Audio, TV, DirecTV, Blu-ray y Apple TV a partir de los comandos de pulsación (solo digitales)."""
    by = {}
    for join, item in outputs.items():
        if 'digital_join' not in item:
            continue
        m = re.fullmatch(r'\[([^\]]+)\](.+)', item['signal'])
        if m and m[1] in MEDIA_ALIASES:
            by.setdefault((MEDIA_ALIASES[m[1]], m[1]), {})[m[2]] = join
    fb = {}
    for join, item in inputs.items():
        m = re.fullmatch(r'\[([^\]]+)\](.+)', item['signal'])
        if m and m[1] in MEDIA_ALIASES and 'digital_join' in item:
            fb.setdefault(MEDIA_ALIASES[m[1]], {})[m[2]] = join
    out = []
    base = {'verified': False, 'mapping_status': 'extracted_from_simpl_not_physically_verified'}
    rooms = {}
    for (room, alias), sigs in by.items():
        rooms.setdefault(room, {}).update({k: (v, alias) for k, v in sigs.items()})
    for room, sigs in rooms.items():
        key = re.sub(r'[^a-z0-9]+', '-', room.lower().replace('ó', 'o')).strip('-')
        j = lambda n: sigs[n][0] if n in sigs else None
        # Zona de volumen del cuarto (sin estado de encendido propio por botón).
        vol = {}
        for field, names in (('volume_up', ('Room_Volume_Up_Press', 'Vol+_Press')),
                             ('volume_down', ('Room_Volume_Dn_Press', 'Vol-_Press')),
                             ('mute', ('Room_Volume_Mute_Press', 'Mute_Press', 'Tv_vol_Mute_Press')),
                             ):
            for n in names:
                if j(n):
                    vol[field] = j(n); break
        if 'volume_up' not in vol:
            for n, f in (('Tv_vol_+_Press', 'volume_up'), ('Tv_vol_-_Press', 'volume_down')):
                if j(n):
                    vol[f] = j(n)
        if vol:
            dev = dict(base, id=key + '-sonido', type='audio', name='Sonido ' + room, room=room, **vol)
            f = fb.get(room, {})
            for n, field in (('Room_Is_On', 'power_feedback'), ('Room_Volume_Mute_Is_On', 'mute_feedback')):
                if n in f:
                    dev[field] = f[n]
            off = j('Room_Power_Off_Press') or j('Equipos_Off_Press')
            if off:
                dev['power_off_press'] = off  # el servidor aún no admite "solo apagar"; se conserva para después
            out.append(dev)
        for label, prefix, power in (('TV', 'Tv_', 'Tv_Power_Press'), ('DirecTV', 'Directv_', 'Directv_Power_Press'),
                                     ('Blu-ray', 'Bluray_', 'Bluray_Power_Press')):
            if power not in sigs and not any(n.startswith(prefix) for n in sigs):
                continue
            dev = dict(base, id=key + '-' + label.lower().replace('-', ''), type='tv', name=label + ' ' + room, room=room)
            if power in sigs:
                dev['power'] = sigs[power][0]
            offname = {'TV': 'Tv_Power_Off_Press', 'DirecTV': 'DirecTv_Power_Off_Press'}.get(label)
            for n in sigs:
                if offname and n.lower() == offname.lower():
                    dev['power_off_press'] = sigs[n][0]
            keys = {}
            for k, suffix in KEYS.items():
                for cand in (suffix, *TV_KEYS_ALT.get(k, ())):
                    for n in sigs:
                        if n.lower() == (prefix + cand + '_Press').lower():
                            keys[k] = sigs[n][0]
                    if k in keys:
                        break
            if keys:
                dev['keys'] = keys
            for field, suffix in (('channel_up', 'CH+'), ('channel_down', 'CH-')):
                for n in sigs:
                    if n.lower() == (prefix + suffix + '_Press').lower():
                        dev[field] = sigs[n][0]
            if any(k in dev for k in ('power', 'keys', 'channel_up')):
                out.append(dev)
        if 'AppleTV_Play-Pause_Press' in sigs:
            keys = {'play': sigs['AppleTV_Play-Pause_Press'][0]}
            if 'AppleTV_Menu_Press' in sigs:
                keys['menu'] = sigs['AppleTV_Menu_Press'][0]
            out.append(dict(base, id=key + '-appletv', type='tv', name='Apple TV ' + room, room=room, keys=keys))
    return out


def extra_devices(outputs, devices):
    """Segunda pasada: receivers, modos de sonido, entradas, apagados por cuarto y temporizadores de sueño."""
    j = {i['signal']: n for n, i in outputs.items() if 'digital_join' in i}
    base = {'verified': False, 'mapping_status': 'extracted_from_simpl_not_physically_verified'}
    by_id = {d['id']: d for d in devices}
    new = []
    def audio(room_id):
        return by_id.get(room_id)
    # Modos de sonido del receiver: se muestran como fuentes del sonido del cuarto.
    modes = (('Stereo', 'Stereo_Press'), ('Pro Logic II Movie', 'Pro_Logic_II_Movie_Press'),
             ('Pro Logic II Music', 'Pro_Logic_II_Music_Press'), ('Pro Logic II Game', 'Pro_Logic_II_Game_Press'),
             ('Neo:6 Cinema', 'Neo_6_Cinema_Press'), ('Neo:6 Music', 'Neo_6_Music_Press'), ('DTS Neo:6', 'Dts_Neo_6_Press'))
    for room_id, prefix, note in (('estar-sonido', 'Estar_', None),
                                  ('alcoba-principal-sonido', '', 'cuarto asumido: la señal no trae alias')):
        dev = audio(room_id)
        if dev:
            srcs = [{'name': n, 'press': j[prefix + sig]} for n, sig in modes if prefix + sig in j]
            if srcs:
                dev.setdefault('sources', []).extend(srcs)
                if note:
                    dev['sources_note'] = note
    # Entradas HDMI/RCA de la placa multimedia.
    for room_id, home in (('alcoba-pablo-sonido', '[Alcoba_2_Home_'), ('alcoba-miguel-sonido', '[Alcoba_3_Home_'),
                          ('estar-sonido', '[Estar_Home_')):
        dev = audio(room_id)
        if dev:
            for n, sig in (('HDMI', 'HDMI_Press'), ('RCA', 'RCA_Press')):
                if home + sig in j:
                    dev.setdefault('sources', []).append({'name': n, 'press': j[home + sig]})
    # Receivers (FM/AM, apagar).
    for room, alias, rid in (('Alcoba principal', 'Alcoba_Ppal.', 'alcoba-principal-receiver'), ('Estar', 'Estar', 'estar-receiver')):
        off = j.get('[%s]Receiver_Power_Off_Press' % alias)
        if off:
            srcs = [{'name': n, 'press': j['[%s][Receiver]%s_Buf' % (alias, k)]} for n, k in (('FM', 'FM'), ('AM', 'AM'))
                    if '[%s][Receiver]%s_Buf' % (alias, k) in j]
            dev = dict(base, id=rid, type='audio', name='Receiver ' + room, room=room, power_off_press=off,
                       volume_up=by_id[rid.replace('receiver', 'sonido')]['volume_up'],
                       volume_down=by_id[rid.replace('receiver', 'sonido')]['volume_down'],
                       radio={'preset_down': j.get('[%s][Receiver]Preset_-_Buf' % alias),
                              'preset_up': j.get('[%s][Receiver]Preset_+_Buf' % alias),
                              'dial_down': j.get('[%s][Receiver]Dial_-_Buf' % alias),
                              'dial_up': j.get('[%s][Receiver]Dial_+_Buf' % alias)})
            if srcs:
                dev['sources'] = srcs
            new.append(dev)
    # Apagar todo el cuarto y temporizadores de sueño.
    for alias, room, key in (('Alcoba2', 'Alcoba Pablo', 'alcoba-pablo'), ('Alcoba3', 'Alcoba Miguel', 'alcoba-miguel'),
                             ('Estar', 'Estar', 'estar'), ('Balcon', 'Balcón', 'balcon')):
        if '[%s]Full_Off_Press' % alias in j:
            new.append(dict(base, id=key + '-apagar-todo', type='scene', name='Apagar todo', room=room,
                            press=j['[%s]Full_Off_Press' % alias], mapping_source='[%s]Full_Off_Press' % alias))
    for alias, room, key in (('Cocina', 'Cocina', 'cocina'), ('Alcoba', 'Alcoba principal', 'alcoba-principal')):
        for sig in ('Luces_Power_Off_Press',):
            if '[%s]%s' % (alias, sig) in j:
                new.append(dict(base, id=key + '-luces-off', type='scene', name='Apagar luces', room=room,
                                press=j['[%s]%s' % (alias, sig)], mapping_source='[%s]%s' % (alias, sig)))
    for alias, room, key in (('Alcoba_Ppal.', 'Alcoba principal', 'alcoba-principal'), ('Alcoba2', 'Alcoba Pablo', 'alcoba-pablo'),
                             ('Alcoba3', 'Alcoba Miguel', 'alcoba-miguel')):
        for mins in ('30', '60'):
            sig = '[%s]Sleep_%s_Minutos_Press' % (alias, mins)
            if sig in j:
                new.append(dict(base, id='%s-sleep-%s' % (key, mins), type='scene', name='Dormir en %s min' % mins,
                                room=room, press=j[sig], mapping_source=sig))
    return new


def analog_pass(devices, inputs, outputs, n_digital):
    """Une dimmers y volúmenes (analógicos). Join analógico = pin - joins digitales del panel."""
    to_join = lambda pin: int(pin[1:]) - n_digital
    by_source = {d.get('mapping_source'): d for d in devices if d.get('mapping_source')}
    by_id = {d['id']: d for d in devices}
    out_levels = {}
    for item in outputs.values():
        m = re.fullmatch(r'\[([^\]]+)\](Iluminacion_level_(Press|Fb))', item['signal'])
        if m and item['signal_type'] == 'analog':
            out_levels[m[1]] = to_join(item['pin'])
    for item in inputs.values():
        if item['signal_type'] != 'analog':
            continue
        sig, join = item['signal'], to_join(item['pin'])
        m = re.fullmatch(r'\[([^\]]+)\]Iluminacion_level_Press', sig)
        if m:
            dev = by_source.get('[%s]Luces_On/Off' % m[1])
            if dev:
                dev['level'] = join
                if m[1] in out_levels:
                    dev['level_set_candidate'] = out_levels[m[1]]
                    dev['level_note'] = ('la misma señal sale y entra del panel: el nivel leído es el último enviado, '
                                         'no necesariamente el real del dimmer; level_set_candidate sin probar')
            continue
        m = re.fullmatch(r'\[([^\]]+)\](Room_Volume_Fb|Vol_Fb)', sig)
        if m:
            target = {'Alcoba_2': 'alcoba-pablo-sonido', 'Alcoba_3': 'alcoba-miguel-sonido', 'Balcon': 'balcon-sonido',
                      'Alcoba_Ppal.': 'alcoba-principal-sonido', 'Estar': 'estar-sonido'}.get(m[1])
            if target in by_id:
                by_id[target]['volume'] = join
                by_id[target]['volume_note'] = 'escala del analógico sin comprobar (por defecto 0..65535)'


def smart_pass(devices, objects):
    """Cursor y teclado numérico viven en smart objects: se guardan como {"so": id, "join": n}."""
    by_id = {d['id']: d for d in devices}
    kinds = {'tv': 'tv', 'directv': 'directv', 'bluray': 'bluray', 'appletv': 'appletv'}
    cursor = {'up': 'up', 'down': 'down', 'left': 'left', 'right': 'right', 'select': 'ok', 'ok': 'ok'}
    attached = 0
    for obj in objects:
        so = re.match(r'(\d+)', obj.get('id_parameter') or '')
        if not so:
            continue
        so = int(so[1])
        for pin, sig in obj['connections'].items():
            m = re.fullmatch(r'O(\d+)', pin)
            n = re.fullmatch(r'\[([^\]]+)\](Tv|DirecTv|Bluray|AppleTV)_(Up|Down|Left|Right|Select|Ok|\d)_Press', sig, re.I)
            if not (m and n and n[1] in MEDIA_ALIASES):
                continue
            room = MEDIA_ALIASES[n[1]]
            key = re.sub(r'[^a-z0-9]+', '-', room.lower().replace('ó', 'o')).strip('-')
            dev = by_id.get(key + '-' + kinds[n[2].lower()])
            if not dev:
                continue
            ref = {'so': so, 'join': int(m[1])}
            word = n[3].lower()
            if word in cursor and 'teclado' in obj['name'].lower():
                continue  # el 'Ok' del teclado numérico no es el del cursor
            if word in cursor:
                dev.setdefault('keys', {})[cursor[word]] = ref
            else:
                dev.setdefault('digits', [None] * 10)[int(word)] = ref
            attached += 1
    for d in devices:
        if 'digits' in d and None in d['digits']:
            del d['digits']  # el servidor exige los 10 dígitos
    return attached


def export(source, prefix):
    rs = records(source)
    symbols = {r['H']: r for r in rs if r.get('ObjTp') == 'Sm'}
    signals = {r['H']: r for r in rs if r.get('ObjTp') == 'Sg'}
    panel = next(r for r in symbols.values() if r.get('Nm') == 'Crestron App')
    inputs, outputs = {}, {}
    for key, value in panel.items():
        m = re.fullmatch(r'([IO])(\d+)', key)
        if not m:
            continue
        sig = signals.get(value, {})
        if sig.get('Nm', '').startswith('//__') or not sig.get('Nm'):
            continue
        item = {'pin': key, 'signal_handle': int(value), 'signal': sig['Nm'],
                'signal_type': {'2': 'analog', '4': 'serial'}.get(sig.get('SgTp'), 'digital')}
        if item['signal_type'] == 'digital' and int(m[2]) <= int(panel['n1O']):
            item['digital_join'] = int(m[2])
        (inputs if m[1] == 'I' else outputs)[int(m[2])] = item
    objects = []
    for i in range(1, int(panel.get('mC', '0')) + 1):
        child = symbols[panel[f'C{i}']]
        if 'CedH' in child:
            objects.append({'handle': int(child['H']), 'name': child['Nm'],
                            'id_parameter': child.get('P1'),
                            'connections': {k: signals.get(v, {}).get('Nm', v)
                                            for k, v in child.items() if re.fullmatch(r'[IO]\d+', k)},
                            'dom_status': 'requires_smart_object_support'})
    devices = []
    shade_parts = {}
    for join, item in sorted(outputs.items()):
        if 'digital_join' not in item:
            continue
        name = item['signal']
        m = re.fullmatch(r'\[([^\]]+)\](Luces_On/Off|Escena(\d+)_Press|(Cortina|Blackout|Cortinas)_(Up|Down|Stop)_Press)', name)
        if not m:
            continue
        alias = m[1]
        room = ROOMS.get(alias, alias.replace('_', ' '))
        key = re.sub(r'[^a-z0-9]+', '-', alias.lower()).strip('-')
        base = {'room': room, 'verified': False, 'mapping_source': name,
                'mapping_status': 'extracted_from_simpl_not_physically_verified'}
        if m[2] == 'Luces_On/Off':
            dev = dict(base, id=key+'-luz', type='light', name='Luz '+room, press=join)
            if join in inputs:
                dev['feedback'] = join
            devices.append(dev)
        elif m[3]:
            dev = dict(base, id=key+'-escena-'+m[3], type='scene', name='Escena '+m[3], press=join)
            if join in inputs:
                dev['feedback'] = join
            devices.append(dev)
        else:
            group = (alias, m[4])
            dev = shade_parts.setdefault(group, dict(base, id=key+'-'+m[4].lower(),
                                                     type='shade', name=m[4]))
            dev[m[5].lower()] = join
            if alias == 'General':
                dev['scope'] = 'house'
    devices.extend(d for d in shade_parts.values() if 'up' in d and 'down' in d)
    devices.extend(media_devices(outputs, inputs))
    devices.extend(extra_devices(outputs, devices))
    analog_pass(devices, inputs, outputs, int(panel['n1O']))
    smart_pass(devices, objects)
    netflix = next((n for n, i in outputs.items() if i['signal'] == '[Estar]Tv_Netflix_Press' and 'digital_join' in i), None)
    estar_tv = next((d for d in devices if d['id'] == 'estar-tv'), None)
    if netflix and estar_tv:
        estar_tv.setdefault('sources', []).append({'name': 'Netflix', 'press': netflix})
    for join, name, ident in ((514, 'Apagar todas las luces', 'general-luces-off'),
                              (515, 'Apagar todos los equipos', 'general-equipos-off')):
        item = outputs.get(join)
        if item and item['signal_type'] == 'digital' and item['signal'].startswith('[General]'):
            devices.append({'id': ident, 'type': 'scene', 'name': name, 'press': join, 'verified': False,
                            'mapping_source': item['signal'],
                            'mapping_status': 'extracted_from_simpl_not_physically_verified'})
    unique_devices = {}
    for dev in devices:
        previous = unique_devices.get(dev['id'])
        if previous:
            if previous['mapping_source'] != dev['mapping_source']:
                raise ValueError('Conflicting device ID: ' + dev['id'])
            old_signal = outputs[previous['press']]['signal_handle']
            if outputs[dev['press']]['signal_handle'] != old_signal:
                raise ValueError('Same name refers to distinct signals: ' + dev['id'])
            dev['alternate_press_joins'] = previous.get('alternate_press_joins', []) + [previous['press']]
        unique_devices[dev['id']] = dev
    devices = list(unique_devices.values())
    cfg = {'name': 'Gardens 1002', 'read_only': True,
           'notes': 'Borrador extraído de SIMPL. No sustituye la configuración ya probada. Validar nombres físicos y controles antes de activar escritura.',
           'processor': {'host': '192.168.100.230', 'ip_id': '0x03', 'port': 41794},
           'rooms': [{'name': room} for room in dict.fromkeys(d['room'] for d in devices if 'room' in d)],
           'devices': devices}
    report = {'source': str(source), 'panel': {'name': panel['Nm'], 'handle': panel['H'], 'ip_id': '0x03'},
              'notes': ['Panel outputs are commands from DOM to MC3; inputs are feedback to DOM.',
                        'Handles are SIMPL internal references, never CIP join numbers.',
                        'Non-digital pin indices require device-definition decoding before use as CIP joins.',
                        'The draft does not include every feature. All remaining raw connections are retained below.'],
              'counts': {'commands': len(outputs), 'feedback': len(inputs), 'smart_objects': len(objects),
                         'draft_devices': dict(Counter(d['type'] for d in devices))},
              'commands': list(outputs.values()), 'feedback': list(inputs.values()), 'smart_objects': objects}
    inventory = Path(str(prefix) + '.inventory.json')
    draft = Path(str(prefix) + '.json')
    inventory.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n')
    draft.write_text(json.dumps(cfg, ensure_ascii=False, indent=2)+'\n')
    print(json.dumps(report['counts'], ensure_ascii=False))
    print(inventory.resolve())
    print(draft.resolve())

if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('source', type=Path)
    ap.add_argument('--output-prefix', type=Path, default=Path('house.real.mapeo'))
    args = ap.parse_args()
    export(args.source, args.output_prefix)
