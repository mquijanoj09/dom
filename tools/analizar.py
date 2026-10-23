import json, sys

archivo, on, off = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
MARGEN = 6

d = json.load(open(archivo))
ev = [e for e in d["events"] if "join" in e and e["t"] > 12]
clave = lambda e: (e["type"], e["join"])

def ventana(t):
    return [e for e in ev if t - 2 <= e["t"] <= t + MARGEN]

def resumen(v):
    """Digitales tal cual; analógicos colapsados a 'de X a Y' (cada valor llega repetido)."""
    lineas, analogos = [], {}
    for e in v:
        if e["type"] == "a":
            analogos.setdefault(clave(e), []).append(e)
        else:
            lineas.append((e["t"], f'{e["type"]}{e["join"]}  {e["value"]}'))
    for (_, j), es in analogos.items():
        valores = []
        for e in es:
            if not valores or valores[-1] != e["value"]:
                valores.append(e["value"])
        lineas.append((es[0]["t"], f"a{j}  {valores[0]} -> {valores[-1]}  ({len(valores)} valores, de {es[0]['t']:.1f}s a {es[-1]['t']:.1f}s)"))
    return sorted(lineas)

v_on, v_off = ventana(on), ventana(off)
usados = {id(e) for e in v_on + v_off}
solos = [e for e in ev if id(e) not in usados]

for nombre, t, v in (("ENCENDÍ", on, v_on), ("APAGUÉ", off, v_off)):
    print(f"-- {nombre} a los {t:g} s --")
    for tt, texto in resumen(v):
        print(f"  {tt:6.1f}s  {texto}")
    if not v:
        print("  nada")

print("-- cambios sin que tocaras nada (después de los 12 s) --")
for tt, texto in resumen(solos):
    print(f"  {tt:6.1f}s  {texto}")
if not solos:
    print("  ninguno")

ult_on = {clave(e): e["value"] for e in v_on}
ult_off = {clave(e): e["value"] for e in v_off}
propios = {clave(e) for e in solos}
print("-- candidatos: cambian con tus acciones y no cambian solos --")
hay = False
for k in sorted(set(ult_on) & set(ult_off)):
    if ult_on[k] != ult_off[k] and k not in propios:
        hay = True
        print(f"  {k[0]}{k[1]}: al encender={ult_on[k]}  al apagar={ult_off[k]}")
if not hay:
    print("  ninguno")
