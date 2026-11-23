from pathlib import Path
import re

SOURCE = Path('/Users/mquijanoj/.t3/userdata/attachments/55fe0a56-c8d9-4667-914d-81ce89801f8d-f80162c3-ab62-48c4-9f7d-80c864c7ad87-smw.smw')
V1_DIR = Path('tmp/modules-v1')
V2_DIR = Path('tmp/modules-v2')
OUTPUT = Path('Gardens 1002 Alexa Migrado v2.smw')
BLOCK_RE = re.compile(r'\[\r\n.*?\r\n\]', re.S)
FIELD_RE = re.compile(r'^([^=]+)=(.*)$')
GROUP_BEGIN = re.compile(r'^\[~BeginGroup~\](.*)$')
GROUP_END = re.compile(r'^\[~EndGroup~\](.*)$')
CATEGORY_BY_GROUP = {
    'Events': 'Events',
    'LightLoads': 'Lights',
    'LightScenes': 'Lights',
    'ShadeLoads': 'Shades',
    'ShadeScenes': 'Shades',
    'Climate': 'Climate',
    'Generic_Devices': 'Generic',
}
CATEGORY_CMC = {
    'Lights': 'Voice Control Room Lights v2.0.0.cmc',
    'Shades': 'Voice Control Room Shades v2.0.0.cmc',
    'Generic': 'Voice Control Room Generic Devices v2.0.0.cmc',
    'Climate': 'Voice Control Room Climate v2.0.0.cmc',
    'Events': 'Voice Control Room Events v2.0.0.cmc',
}
CATEGORY_ORDER = ['Lights', 'Shades', 'Generic', 'Climate', 'Events']
RESERVED_IDS = {'57', '323', '327'}


def parse_record(block):
    out = {}
    for line in block.split('\r\n')[1:-1]:
        m = FIELD_RE.match(line)
        if m:
            out[m.group(1)] = m.group(2)
    return out


def read_cues(path):
    text = path.read_bytes().decode('cp1252')
    meta = {k: v for k, v in (FIELD_RE.match(line).groups() for line in text.splitlines() if FIELD_RE.match(line))}
    cues = {}
    for direction in ('InputCue', 'OutputCue', 'ParamCue'):
        mapping = {}
        groups = {}
        group = None
        for n, raw in re.findall(rf'^{direction}(\d+)=(.*)$', text, re.M):
            value = raw.strip()
            name = value.split(',', 1)[0] if direction == 'ParamCue' else value
            b = GROUP_BEGIN.match(name)
            e = GROUP_END.match(name)
            if b:
                group = b.group(1)
                mapping[int(n)] = name
                groups[int(n)] = None
            elif e:
                mapping[int(n)] = name
                groups[int(n)] = None
                group = None
            else:
                mapping[int(n)] = name
                groups[int(n)] = group
        cues[direction] = mapping
        cues[direction + 'Group'] = groups
    return meta, cues


def block(fields):
    return '[\r\n' + '\r\n'.join(f'{k}={v}' for k, v in fields) + '\r\n]'


def set_fields(original_block, updates, remove_keys=()):
    lines = original_block.split('\r\n')
    result = [lines[0]]
    remaining = dict(updates)
    remove = set(remove_keys)
    for line in lines[1:-1]:
        m = FIELD_RE.match(line)
        if not m:
            result.append(line)
            continue
        key = m.group(1)
        if key in remove:
            continue
        if key in remaining:
            result.append(f'{key}={remaining.pop(key)}')
        else:
            result.append(line)
    for key, value in remaining.items():
        result.append(f'{key}={value}')
    result.append(lines[-1])
    return '\r\n'.join(result)


def rewrite_children(original_block, child_handles):
    lines = original_block.split('\r\n')
    result = [lines[0]]
    for line in lines[1:-1]:
        m = FIELD_RE.match(line)
        if m and re.fullmatch(r'C\d+', m.group(1)):
            continue
        if m and m.group(1) == 'mC':
            result.append(f'mC={len(child_handles)}')
            result.extend(f'C{i}={h}' for i, h in enumerate(child_handles, 1))
        else:
            result.append(line)
    result.append(lines[-1])
    return '\r\n'.join(result)


def indexed_fields(rec, prefix):
    return {int(k[len(prefix):]): v for k, v in rec.items() if re.fullmatch(re.escape(prefix) + r'\d+', k)}


def group_states(cue_map, n):
    values = [0] * n
    group_number = 0
    inside = False
    for idx, name in cue_map.items():
        b = GROUP_BEGIN.match(name)
        e = GROUP_END.match(name)
        if b:
            group_number += 1
            inside = True
            values[idx - 1] = 4 if group_number == 1 else 3
        elif e:
            values[idx - 1] = 6 if group_number == 1 else 5
            inside = False
        elif inside:
            values[idx - 1] = 2 if group_number == 1 else 1
    return values


def is_string_param(raw):
    return ',0d,1d' not in raw and ',2d' not in raw and ',4d' not in raw and ',7d' not in raw


def quote_string(v):
    if v.startswith('"') and v.endswith('"'):
        v = v[1:-1]
    return '"' + v.replace('"', '\\"') + '"'


def cue_category(cues, direction, idx):
    name = cues[direction].get(idx, '')
    if direction == 'InputCue' and name == 'Initialize':
        return None
    if direction == 'OutputCue' and name == 'InitializationComplete':
        return None
    group = cues[direction + 'Group'].get(idx)
    return CATEGORY_BY_GROUP.get(group)


def instance_category(record, source_cues, signal_ids):
    params = {source_cues['ParamCue'][idx]: val for idx, val in indexed_fields(record, 'P').items() if idx in source_cues['ParamCue']}
    found = set()
    # Configuration parameters can enable category modules without any feedback pins.
    for cat, enable_name in [('Lights', 'EnableRoomLight'), ('Shades', 'EnableRoomShade'), ('Climate', 'EnableRoomThermostat')]:
        if params.get(enable_name) == '1d':
            found.add(cat)
    for name, value in params.items():
        if value in ('""', '') or not name.endswith(('Name', 'Description')):
            continue
        if name.startswith('Light'):
            found.add('Lights')
        elif name.startswith('Shade'):
            found.add('Shades')
        elif name.startswith('GenericDevice'):
            found.add('Generic')
        elif name.startswith('Thermostat'):
            found.add('Climate')
    for direction, prefix in [('InputCue', 'I'), ('OutputCue', 'O')]:
        for idx, sig in indexed_fields(record, prefix).items():
            name = source_cues[direction].get(idx, '')
            if sig in RESERVED_IDS or name.startswith('[~'):
                continue
            cat = cue_category(source_cues, direction, idx)
            if cat:
                found.add(cat)
            elif name == 'InitializationComplete' and 'Lights' not in found:
                # Its output can be carried by the first enabled room category.
                pass
    return [c for c in CATEGORY_ORDER if c in found]


def input_feedback(old_record, old_cues, allowed_names):
    pins = indexed_fields(old_record, 'I')
    return any(pins.get(idx) not in (None, *RESERVED_IDS) and name in allowed_names
               for idx, name in old_cues['InputCue'].items())


def feedback_for_param(param_name, old_record, old_cues):
    if param_name == 'RoomLightSupportsFeedback':
        allowed = {'RoomLightIsOn', 'RoomCurrentLightLevel'}
    elif param_name.startswith('Light') and param_name.endswith('SupportsFeedback'):
        n = re.match(r'Light(\d+)', param_name).group(1)
        allowed = {f'Light{n}IsOn', f'CurrentLight{n}Level'}
    elif param_name == 'RoomShadeSupportsFeedback':
        allowed = {'RoomShadeIsOpen', 'RoomShadeIsClosed', 'RoomCurrentShadePosition'}
    elif param_name.startswith('Shade') and param_name.endswith('SupportsFeedback'):
        n = re.match(r'Shade(\d+)', param_name).group(1)
        allowed = {f'Shade{n}IsOpen', f'Shade{n}IsClosed', f'CurrentShade{n}Position'}
    elif param_name.startswith('GenericDevice') and param_name.endswith('SupportsFeedback'):
        n = re.match(r'GenericDevice(\d+)', param_name).group(1)
        allowed = {f'GenericDevice{n}IsOn', f'CurrentGenericDevice{n}Level'}
    elif param_name == 'ThermostatSupportsFeedback':
        allowed = {name for name in old_cues['InputCue'].values()
                   if not name.startswith('[~') and name not in {'Initialize', 'ThermostatIsOffline'}}
    else:
        return '0d'
    return '1d' if input_feedback(old_record, old_cues, allowed) else '0d'


def generated_instance(handle, room_record, category, old_record, old_cues, target_meta, target_cues, first_light_output=False):
    in_count = int(target_meta['NumFixedInputs'])
    out_count = int(target_meta['NumFixedOutputs'])
    param_count = int(target_meta['NumFixedParams'])
    old_inputs = indexed_fields(old_record, 'I')
    old_outputs = indexed_fields(old_record, 'O')
    new_input_cues = {name: idx for idx, name in target_cues['InputCue'].items() if not name.startswith('[~')}
    new_output_cues = {name: idx for idx, name in target_cues['OutputCue'].items() if not name.startswith('[~')}
    new_params = {idx: name for idx, name in target_cues['ParamCue'].items()}
    old_params = {source_cues_global['ParamCue'].get(idx): val for idx, val in indexed_fields(old_record, 'P').items()}
    actual_inputs = {}
    actual_outputs = {}
    for idx, signal in old_inputs.items():
        name = old_cues['InputCue'].get(idx, '')
        old_cat = cue_category(old_cues, 'InputCue', idx)
        if signal in RESERVED_IDS or name.startswith('[~'):
            continue
        if name == 'Initialize':
            if 'Initialize' in new_input_cues:
                actual_inputs[new_input_cues[name]] = signal
        elif old_cat == category and name in new_input_cues:
            actual_inputs[new_input_cues[name]] = signal
    for idx, signal in old_outputs.items():
        name = old_cues['OutputCue'].get(idx, '')
        old_cat = cue_category(old_cues, 'OutputCue', idx)
        if signal in RESERVED_IDS or name.startswith('[~'):
            continue
        if name == 'InitializationComplete':
            if first_light_output and name in new_output_cues:
                actual_outputs[new_output_cues[name]] = signal
        elif old_cat == category and name in new_output_cues:
            actual_outputs[new_output_cues[name]] = signal

    params = {}
    for idx, name in new_params.items():
        raw_cue = target_param_raw[category][idx]
        is_enum_or_bool = ',' in raw_cue
        if name == 'PrependRoomNameToDeviceName':
            value = '1d'
        elif name.endswith('SupportsFeedback'):
            value = feedback_for_param(name, old_record, old_cues)
        elif name in old_params:
            value = old_params[name]
        elif name.startswith('EnableRoom'):
            value = '0d'
        elif 'Supports' in name:
            value = '1d'
        else:
            value = ''
        params[idx] = value if is_enum_or_bool else quote_string(value)

    fields = [
        ('ObjTp', 'Sm'), ('H', str(handle)), ('SmC', '155'),
        ('Nm', CATEGORY_CMC[category]), ('ObjVer', '1'), ('PrH', '571'),
        ('CF', '1'), ('Cmn1', room_record.get('Cmn1', '')),
        ('n1I', str(in_count)), ('n1O', str(out_count)), ('mI', str(in_count)),
    ]
    fields.extend((f'I{i}', v) for i, v in sorted(actual_inputs.items()))
    fields.extend([('mO', str(out_count)), ('tO', str(out_count))])
    fields.extend((f'O{i}', v) for i, v in sorted(actual_outputs.items()))
    fields.append(('mP', str(param_count)))
    fields.extend((f'P{i}', params[i]) for i in range(1, param_count + 1))
    input_groups = group_states(target_cues['InputCue'], in_count)
    output_groups = group_states(target_cues['OutputCue'], out_count)
    fields.append(('NGrpStI', str(in_count)))
    fields.extend((f'GrpStI{i}', str(v)) for i, v in enumerate(input_groups, 1))
    fields.append(('NGrpStO', str(out_count)))
    fields.extend((f'GrpStO{i}', str(v)) for i, v in enumerate(output_groups, 1))
    return block(fields), actual_inputs, actual_outputs, params


source_bytes = SOURCE.read_bytes()
if source_bytes.count(b'\r\n') != source_bytes.count(b'\n'):
    raise ValueError('Unexpected source line endings')
text = source_bytes.decode('cp1252')
parts = re.split(r'(\[\r\n.*?\r\n\])', text, flags=re.S)
blocks = [p for p in parts if p.startswith('[\r\n')]
records = [parse_record(b) for b in blocks]
if not blocks or not any(r.get('ObjTp') == 'Hd' for r in records) or sum(bool(r.get('ObjTp')) for r in records) < 100:
    raise ValueError('Could not parse SMW object records')

source_cmc_meta, source_cues_global = read_cues(V1_DIR / 'Voice Control Room v1.3.0.cmc')
# The CMC has the same cue map in all instances; save the module's full parameter cue labels.
targets = {}
target_param_raw = {}
for cat, fname in CATEGORY_CMC.items():
    meta, cues = read_cues(V2_DIR / fname)
    targets[cat] = (meta, cues)
    ctext = (V2_DIR / fname).read_bytes().decode('cp1252')
    target_param_raw[cat] = {int(i): raw.strip() for i, raw in re.findall(r'^ParamCue(\d+)=(.*)$', ctext, re.M)}

rec_by_sm_h = {r.get('H'): r for r in records if r.get('ObjTp') == 'Sm'}
alexa = rec_by_sm_h['571']
children = [alexa[f'C{i}'] for i in range(1, int(alexa['mC']) + 1)]
old_registration = rec_by_sm_h['575']
old_rooms = [rec_by_sm_h[h] for h in children if h in rec_by_sm_h and rec_by_sm_h[h].get('Nm') == 'Voice Control Room v1.3.0.cmc']
if len(old_rooms) != 11:
    raise ValueError(f'Expected 11 old room modules, got {len(old_rooms)}')

# Reserved signal sentinels are deliberately prewired to otherwise unused CMC pins.
signal_names = {r.get('H'): r.get('Nm', '') for r in records if r.get('ObjTp') == 'Sg'}
reserved_ids = {h for h, name in signal_names.items() if name.startswith('//__')}
RESERVED_IDS = RESERVED_IDS | reserved_ids

# Keep the parent subsystem order, then migrate each room's connected categories.
module_max = max(int(r['H']) for r in records if r.get('ObjTp') == 'Sm' and r.get('H', '').isdigit())
next_handle = module_max + 1
created = []
child_handles = ['476']
room_to_categories = {}
all_pin_routes = []
for old in old_rooms:
    cats = instance_category(old, source_cues_global, signal_names)
    if not cats:
        raise ValueError(f'No enabled voice category found for room handle {old.get("H")}')
    room_to_categories[old['H']] = cats
    for cat in cats:
        if old['H'] == '572' and cat == 'Lights':
            handle = 477  # Reuse the already-present v2 Lights placeholder.
        else:
            handle = next_handle
            next_handle += 1
        meta, target_cues = targets[cat]
        is_first_lights = cat == 'Lights'
        rec_block, new_i, new_o, params = generated_instance(handle, old, cat, old, source_cues_global, meta, target_cues, first_light_output=is_first_lights)
        created.append((old['H'], cat, handle, rec_block))
        child_handles.append(str(handle))
        all_pin_routes.append((old['H'], cat, len(new_i), len(new_o)))
# Preserve the pre-existing non-voice subsystem containers in their existing order.
child_handles.extend(h for h in children if h not in {'575', '572', '581', '582', '583', '587', '597', '598', '599', '606', '610', '612', '476', '477'})

# Audit that every real old cue signal has a destination cue in its split module.
for old in old_rooms:
    cats = room_to_categories[old['H']]
    for direction, prefix in [('InputCue', 'I'), ('OutputCue', 'O')]:
        for idx, signal in indexed_fields(old, prefix).items():
            name = source_cues_global[direction].get(idx, '')
            if signal in RESERVED_IDS or name.startswith('[~'):
                continue
            if name == 'Initialize':
                for cat in cats:
                    target_cues = targets[cat][1]
                    if name not in target_cues[direction].values():
                        raise ValueError(f'Missing Initialize route for old room {old["H"]} -> {cat}')
                continue
            if name == 'InitializationComplete':
                dest_cat = 'Lights' if 'Lights' in cats else cats[0]
            else:
                dest_cat = cue_category(source_cues_global, direction, idx)
            if dest_cat not in cats:
                raise ValueError(f'Unmapped real cue {name} ({direction}{idx}) in old room {old["H"]}')
            if name not in targets[dest_cat][1][direction].values():
                raise ValueError(f'No v2 cue {name} in {dest_cat}')

# Merge the v1 registration status/logging wires into the already-configured v2 instance.
reg_i = indexed_fields(old_registration, 'I')
reg_o = indexed_fields(old_registration, 'O')
reg_copy_i = {11: reg_i[11], 12: reg_i[12]}
reg_copy_o = {idx: val for idx, val in reg_o.items() if idx in {1, 3, 4, 6, 7, 9} and val not in RESERVED_IDS}
reg_block_current = next(b for b, r in zip(blocks, records) if r.get('ObjTp') == 'Sm' and r.get('H') == '476')
reg_lines = reg_block_current.split('\r\n')
reg_rewritten = [reg_lines[0]]
for line in reg_lines[1:-1]:
    m = FIELD_RE.match(line)
    if m and (re.fullmatch(r'I\d+', m.group(1)) or re.fullmatch(r'O\d+', m.group(1))):
        continue
    if m and m.group(1) == 'mI':
        reg_rewritten.append(line)
        existing_i = indexed_fields(parse_record(reg_block_current), 'I')
        merged_i = dict(existing_i); merged_i.update(reg_copy_i)
        reg_rewritten.extend(f'I{i}={v}' for i, v in sorted(merged_i.items()))
    elif m and m.group(1) == 'tO':
        reg_rewritten.append(line)
        existing_o = indexed_fields(parse_record(reg_block_current), 'O')
        merged_o = dict(existing_o); merged_o.update(reg_copy_o)
        reg_rewritten.extend(f'O{i}={v}' for i, v in sorted(merged_o.items()))
    else:
        reg_rewritten.append(line)
reg_rewritten.append(reg_lines[-1])
reg_rewritten = '\r\n'.join(reg_rewritten)

# Construct the parent child list. The room modules are inserted after Registration.
parent_block = next(b for b, r in zip(blocks, records) if r.get('ObjTp') == 'Sm' and r.get('H') == '571')
parent_rewritten = rewrite_children(parent_block, child_handles)

old_room_handles = {r['H'] for r in old_rooms}
remove_sm_handles = old_room_handles | {'575'}
output_parts = []
insert_after_477 = False
for part in parts:
    if not part.startswith('[\r\n'):
        output_parts.append(part)
        continue
    rec = parse_record(part)
    if rec.get('ObjTp') == 'Sm' and rec.get('H') in remove_sm_handles:
        continue
    if rec.get('ObjTp') == 'Bw' and rec.get('SH') in remove_sm_handles:
        continue
    if rec.get('ObjTp') == 'Sm' and rec.get('H') == '571':
        output_parts.append(parent_rewritten)
    elif rec.get('ObjTp') == 'Sm' and rec.get('H') == '476':
        output_parts.append(reg_rewritten)
    else:
        output_parts.append(part)
    if rec.get('ObjTp') == 'Sm' and rec.get('H') == '477':
        # Regenerate the reused placeholder as the Living Room Lights instance.
        living_old = next(r for r in old_rooms if r.get('H') == '572')
        meta, cues = targets['Lights']
        living_block = next(item[3] for item in created if item[0] == '572' and item[1] == 'Lights')
        output_parts[-1] = living_block
        extra = [entry[3] for entry in created if entry[2] != 477]
        output_parts.append('\r\n' + '\r\n'.join(extra))

output = ''.join(output_parts)
result = output.encode('cp1252')
if result.count(b'\r\n') != result.count(b'\n'):
    raise ValueError('Output lost Windows CRLF line endings')

# Structural static checks before writing.
out_parts = BLOCK_RE.split(output)
out_blocks = BLOCK_RE.findall(output)
out_records = [parse_record(b) for b in out_blocks]
out_sm = [r for r in out_records if r.get('ObjTp') == 'Sm']
if any(r.get('Nm') == 'Voice Control Room v1.3.0.cmc' or r.get('Nm') == 'Voice Control Registration v1.1.0.cmc' for r in out_sm):
    raise ValueError('A legacy v1 voice module remained in the output')
if sum(1 for r in out_sm if r.get('Nm') == 'Voice Control Room Lights v2.0.0.cmc') != 11:
    raise ValueError('Expected exactly 11 Lights v2 room instances')
for old_h, category, new_h, _ in created:
    rr = next(r for r in out_sm if r.get('H') == str(new_h))
    meta, _ = targets[category]
    for key, expected in [('mI', meta['NumFixedInputs']), ('mO', meta['NumFixedOutputs']), ('mP', meta['NumFixedParams'])]:
        if rr.get(key) != expected:
            raise ValueError(f'{new_h} {key} count mismatch')
    if rr.get('PrH') != '571' or rr.get('CF') != '1':
        raise ValueError(f'{new_h} parent/config mismatch')
parent = next(r for r in out_sm if r.get('H') == '571')
final_children = [parent[f'C{i}'] for i in range(1, int(parent['mC']) + 1)]
if final_children != child_handles:
    raise ValueError('Parent children list did not serialize as planned')
if any(h in {r.get('H') for r in out_sm} for h in remove_sm_handles):
    raise ValueError('Legacy instance handle survived')
if any(r.get('ObjTp') == 'Bw' and r.get('SH') in remove_sm_handles for r in out_records):
    raise ValueError('Stale workspace window survived')

OUTPUT.write_bytes(result)
print(f'Wrote {OUTPUT.resolve()} ({len(result)} bytes)')
print('Room category counts:', {cat: sum(cat in cats for cats in room_to_categories.values()) for cat in CATEGORY_ORDER})
print('Created category module instances:', {cat: sum(item[1] == cat for item in created) for cat in CATEGORY_ORDER})
print('Alexa child count:', len(child_handles), 'non-voice subsystems preserved:', len(child_handles) - 1 - len(created))
print('New input/output cue routes per module:')
for old_h, cat, handle, ni, no in [(r[0], r[1], r[2], n_i, n_o) for r, (_, _, n_i, n_o) in zip(created, all_pin_routes)]:
    print(f'  old {old_h} -> {cat} H={handle}: {ni} inputs, {no} outputs')
print('Registration merged: I11/I12 and outputs', sorted(reg_copy_o), '; existing v2 I9 code input retained')
print('Static structure: passed; legacy room/reg CMC instances and stale windows absent')
