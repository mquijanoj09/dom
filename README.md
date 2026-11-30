# Casa: interfaz propia para la Crestron MC3

Dos piezas:

- **Puente** (`bridge/`): un servicio en Python que se conecta a la MC3 como si fuera un panel táctil y expone una API simple por HTTP y WebSocket.
- **Interfaz** (`web/`): una web app instalable (PWA) en HTML, CSS y JavaScript sin dependencias ni paso de compilación.

La interfaz habla con el puente. Por eso las funciones nuevas (escenas combinadas, horarios, voz, un agente) se agregan en el puente o en la interfaz sin tocar el programa de la MC3.

## Probarlo ahora, sin la casa

Necesita Python 3.13 o superior (lo pide la librería `pycrestron-cip`).

```bash
python -m venv .venv
source .venv/bin/activate        # en Windows: .venv\Scripts\activate
pip install -r requirements.txt
python -m bridge.server --demo
```

Abre http://127.0.0.1:8080. Verás una casa simulada: las luces cambian, las escenas mueven varias luces a la vez y la temperatura varía sola. La casa simulada usa los joins de ejemplo de `house.json`.

Para correr la prueba automática: `python tests/smoke.py`.

## Conectarlo a la MC3 real

Antes de empezar, lo que necesitas saber de la MC3:

1. **Un IP ID de panel libre.** La MC3 acepta los IP ID definidos en el programa. Si dos clientes usan el mismo IP ID, comparten el mismo panel y uno puede cambiar lo que ve el otro. En `Gardens 1002`, el `0x03` corresponde a Crestron App y sirvió para la prueba de conexión mientras estaba libre. El panel físico `TSW-752` usa `0x04`.
2. **El mapa de joins.** Los números de `house.json` son inventados para la demo. Usa el programa SIMPL y el proyecto de panel para identificar los joins reales de cada control y de su estado.
3. **Autenticación.** Si el procesador pide usuario y contraseña para CIP, define `CIP_USER` y `CIP_PASSWORD` como variables de entorno. Esa parte de la librería no está verificada con hardware, según su propia documentación.

Pasos sugeridos:

1. Crea `house.real.json` con los dispositivos reales y pon la IP de la MC3 y el IP ID en `processor`.
2. Arranca primero en solo lectura, sin enviar ninguna orden:

   ```bash
   python -m bridge.server --config house.real.json --read-only
   ```

3. Comprueba los joins con la sonda de la librería, que solo escucha. Detén el puente antes de correr la sonda y usa la IP real de la MC3 con un IP ID de panel libre:

   ```bash
   pycrestron-cip-probe 192.168.1.10 0x03 --seconds 120 --log probe.log --json probe.json
   ```

   Mientras corre, cambia luces desde otro panel o interruptor de la casa y mira qué joins digitales cambian: esos son los de estado. No publiques estos logs, contienen nombres de cuartos y direcciones de tu casa.
4. Identifica en SIMPL el efecto de cada join de pulsación antes de verificarlo en el equipo real. Prueba los controles de uno en uno.
5. Cuando hayas verificado los controles, quita `--read-only` y comprueba que `read_only` sea `false` en la configuración.

## Acceso desde el celular y desde fuera de casa

Por defecto el puente solo escucha en `127.0.0.1`. Para usarlo desde el teléfono:

```bash
export BRIDGE_TOKEN="una-clave-larga-y-aleatoria"
python -m bridge.server --host 0.0.0.0
```

El puente se niega a escuchar en la red sin token. La interfaz pide el token una vez y lo guarda en el dispositivo. Para entrar desde fuera de casa usa una VPN como Tailscale o WireGuard hacia la red de la casa. Mantén el puente y la MC3 en la red privada. El token viaja por HTTP en la red local o la VPN; si quieres HTTPS, ponle un proxy delante.

Para instalarla como app: ábrela en el navegador del celular y elige "Agregar a la pantalla de inicio".

## Descubrir joins escuchando

`tools/analizar.py` sirve para saber qué join corresponde a cada luz sin enviar nada a la casa. Corre la sonda unos 100 segundos y, con el cronómetro, enciende y apaga **una** luz con su interruptor físico (sin tocar nada los primeros 15 segundos):

```bash
pycrestron-cip-probe 192.168.1.100 0x03 --seconds 100 --log luz.log --json luz.json
python tools/analizar.py luz.json 20 50      # 20 = segundo en que la enciendes, 50 = segundo en que la apagas
```

El script muestra qué joins cambiaron al encender y al apagar, y descarta los que también cambian solos. Una rampa analógica de 0 al máximo y de vuelta es el nivel de un dimmer. Los joins que solo escuchando no se pueden descubrir son los de pulsación (los que enciende el puente), porque no hay forma segura de adivinarlos.

Guarda tu configuración real en `house.real.json` (está en `.gitignore`, no se sube) y arranca con `python -m bridge.server --config house.real.json`.

## Probar un join de pulsación (controlar desde la interfaz)

En un proyecto de pantalla táctil, un botón suele usar el mismo número de join para el toque y para su indicador. Por eso el join de estado de una luz es el primer candidato a ser su botón. Es una convención, no una garantía: hay que comprobarlo.

`tools/probar_pulso.py` presiona **un** join, una sola vez, y muestra qué cambia. Pide confirmación escrita, no hace bucles y avisa de lo que ya se movía solo antes de pulsar. Apaga el puente antes, porque necesita el IP ID para él solo:

```bash
python tools/probar_pulso.py 192.168.1.100 0x03 501
```

Si una luz reacciona (cambia su nivel y su estado), ese join es el botón. Entonces, en `house.real.json`, agrega `"press": 501` a esa luz y cambia `"read_only"` a `false`. Úsalo solo con joins que ya sabes que pertenecen a una luz: un botón desconocido puede abrir una puerta, mover un portón o tocar la alarma.

## Cómo agregar funciones

Todo sale del archivo de configuración (`house.json` o `house.real.json`). Cada dispositivo tiene un `id`, un `name`, un `room` y un `type`. **La interfaz solo dibuja lo que los joins permiten**: el puente traduce los campos de cada dispositivo a una lista explícita de capacidades (`capabilities` en `/api/house`, por ejemplo `onOff`, `brightness`, `colorTemperature`, `openClose`, `stop`, `position`, `volume`, `mute`, `sourceSelection`, `playback`, `metadata`), cada una con `read` (la casa informa el valor) y `write` (el puente puede cambiarlo). Un control que no está en esa lista no aparece.

| Tipo | Campos | Qué hace |
|---|---|---|
| `light` | `press`, `feedback`, `level`, `level_max` (hace falta al menos uno de `press`, `feedback` o `level`) | `press` alterna la luz; `feedback` es el digital que dice si está encendida; `level` es el analógico con el nivel (0 a `level_max`, por defecto 65535), mostrado en porcentaje |
| | `level_set` (opcional) | Analógico para **fijar** el nivel. Solo con esto aparece el deslizador de brillo. Úsalo solo si comprobaste que el programa lo obedece (ver límites abajo) |
| | `cct`, `cct_set`, `cct_min`, `cct_max`, `cct_raw_max` (opcionales) | Temperatura de color: `cct` la informa, `cct_set` la fija. El crudo 0..`cct_raw_max` se traduce linealmente a `cct_min`..`cct_max` kelvin (por defecto 2700..6500) |
| | `tone` (opcional): `warm`, `neutral`, `white` o `color` | Solo visual: el color con que se dibuja una luz fija cálida o blanca, o un bombillo multicolor (`color`). En el plano se nota también apagada |
| | `fixtures` (opcional, lista de `{x, y}` en metros) | Un circuito con varias luces (por ejemplo las 4 de la sala que prende un mismo interruptor): se dibuja una en cada punto del plano y todas siguen el mismo estado. Reemplaza a `plan` |
| | `fixtures` o `plan` + `"verified": false`, sin joins | Solo para el plano: una luz cuyos joins aún no se conocen. Se muestra como "Sin conectar" y "Sin probar", sin ningún control |
| `scene` | `press`, `feedback` (opcional), `room` (opcional) | Lanza un ambiente; con `feedback` se marca como activo. Con `room` es un ambiente de ese cuarto y aparece en su vista "Todo"; sin `room` es de toda la casa y aparece en Inicio |
| `shade` | `up`, `down`, `stop` (opcional), `travel_s` (opcional, segundos) | Subir, parar, bajar. `travel_s` es lo que tarda un recorrido completo: con él, una cortina sin sensor muestra su posición **estimada por tiempo** ("≈ 45 %", marcada como aproximada). Sin `travel_s` solo se muestra la última orden durante 20 s |
| | `members` (opcional, lista de ids de cortinas) | Para un grupo como "Todas las cortinas": al mover el grupo, la interfaz también mueve la estimación de cada cortina de la lista |
| | `position`, `position_set`, `position_max`, `position_inverted` (opcionales) | Posición real: `position` la informa y `position_set` la fija. Solo con estos aparece un porcentaje o el control de apertura |
| | `style` (opcional): `roller`, `drape` o `slide` | Dibujo: enrollable (se recoge hacia arriba), de tela en dos paños que se abren desde el centro (`drape`) o de un solo paño que corre de lado a lado (`slide`). En todas los botones dicen abrir y cerrar |
| `audio` | `power`, `power_feedback`, `volume`, `volume_set`, `volume_max`, `volume_up`, `volume_down`, `mute`, `mute_feedback` | Zona de audio. Volumen con deslizador si hay `volume_set`; si solo hay `volume_up`/`volume_down`, botones de paso |
| | `speakers` + `"verified": false`, sin joins | Solo para el plano: dibuja los parlantes de techo de una zona cuyos joins aún no se conocen. Se muestra como "Sin conectar" y "Sin probar", sin ningún control |
| | `sources` (lista de `{name, press, feedback}`), `play`, `pause`, `next`, `previous`, `title`, `artist`, `album`, `source_name` (seriales) | Fuentes, reproducción y lo que suena. Los metadatos solo se muestran si la casa los envía |
| `tv` | `power` (alterna) o `power_on` + `power_off`, `power_feedback`, `volume_set` (con él, el volumen es un deslizador, igual que el de la música), `volume_up`, `volume_down`, `volume`, `mute`, `mute_feedback`, `channel_up`, `channel_down`, `channel` (serial con el canal actual) | TV o sistema de sonido del cuarto (parlantes con varias fuentes) |
| | `speakers` (lista de `{x, y}` en metros) | Dónde están los parlantes de techo de ese sistema: así se dibuja el sonido en el plano del cuarto |
| | `sources` con `"remote": true` | Al elegir esa fuente (por ejemplo la TV) aparece el control remoto en el panel de sonido; con las demás (Apple TV, PS5) se oculta |
| | `sources` sin `press` (solo con `"verified": false` en el equipo) | La fuente se ve pero queda deshabilitada hasta conocer su join. Así están hoy la placa multimedia (HDMI y RCA) en `house.real.json` |
| | `keys` (objeto: `up`, `down`, `left`, `right`, `ok`, `back`, `home`, `menu`, `info`, `guide`, `exit`, `play`, `pause`, `rewind`, `forward`), `digits` (10 joins, del 0 al 9), `sources` (entradas: `{name, press, feedback}`), `source_name` | Cruceta, teclas, teclado numérico y entradas (HDMI, apps). Solo aparecen las teclas configuradas. Cada tecla o dígito es un join (`12`) o un join de smart object (`{"so": 36, "join": 1}`); el segundo formato no está verificado con un procesador real |
| `sensor` | `analog`, `digital` o `serial`, `scale`, `unit` | Muestra un valor; `scale` convierte el número crudo (0.1 para décimas) |

Campos comunes opcionales: `"scope": "house"` saca el dispositivo de los cuartos y lo pone en "Toda la casa" (por ejemplo, todas las cortinas); `"verified": false` lo marca en la interfaz como "Sin probar"; `"plan": {"x": 1.2, "y": 0.5}` lo ubica en el plano de su cuarto, en metros.

**Cuartos.** Un cuarto nuevo es solo usar un `room` nuevo. Opcionalmente, la lista `rooms` fija el orden, el icono (`sofa`, `bed`, `kitchen`, `dining`, `bath`, `office`, `kids`, `tv`, `garden`, `door`, `stairs`, `home`) y un plano 2D:

```json
"rooms": [
  { "name": "Sala", "icon": "sofa",
    "plan": { "width": 6.4, "height": 4.8, "outline": [[0,0],[6.4,0],[6.4,4.8],[0,4.8]] } }
]
```

Con `plan` (medidas reales en metros), la vista del cuarto dibuja el contorno y ubica los dispositivos que tengan `plan`. Sin plano, muestra una vista esquemática (una lámpara por luz, una ventana por cortina, un parlante por zona de audio) que no pretende representar la geometría real. El plano de la Sala en `house.json` es inventado, solo para la demo.

Opcionalmente, `plan.decor` lleva los muebles del cuarto (camas, sofás, mesas, sanitarios...) como un trazo SVG en metros (solo `M`, `L`, `C`, `Z` y números). Se dibujan casi invisibles, debajo de todo, para dar contexto sin competir con luces, sonido y cortinas. En `house.real.json` salen del plano de sonido del apartamento.

**Convención de cortinas:** en toda la interfaz, 0 % = cerrada y 100 % = abierta. Si el programa de la casa usa la convención contraria, pon `"position_inverted": true` y el puente traduce en ambos sentidos. Sin `position` no se muestra ningún porcentaje: solo la última orden ("Bajando · orden enviada"), que no es una confirmación del motor. Con `travel_s` se estima la posición por tiempo: al encender el puente no se sabe dónde está cada cortina ("Posición por estimar"), y tras el primer recorrido completo sin interrupciones (subir o bajar del todo) la estimación tiene punto de partida. Es tan buena como `travel_s`: cronometra cada cortina de tope a tope y ajústalo. Si alguien mueve una cortina desde un interruptor de pared, la estimación no se entera hasta el siguiente recorrido completo.

**API del puente:**

- `GET /api/house` y `GET /ws`: foto completa y cambios en vivo.
- `POST /api/devices/{id}/{acción}`: `toggle`/`on`/`off` (luces, audio y TV), `channel_up`/`channel_down`, `key:<tecla>` y `digit:<0-9>` (TV), `run` (escena), `up`/`down`/`stop` (cortina), `toggle_mute`/`mute`/`unmute`, `volume_up`, `volume_down`, `play`, `pause`, `next`, `previous`.
- `POST /api/devices/{id}/set` con un solo valor: `{"level": 40}`, `{"cct": 3000}`, `{"position": 50}`, `{"volume": 30}` o `{"source": "spotify"}`.
- `POST /api/rooms/{cuarto}/lights/{on|off}`: todas las luces del cuarto que tienen botón y estado conocido.
- `POST /api/rooms/{cuarto}/on`: enciende luces y sonido del cuarto.
- `POST /api/rooms/{cuarto}/off`: apaga luces, música y TV del cuarto (lo que tiene estado conocido, o un botón propio de apagar). `POST /api/rooms/{cuarto}/shades/{up|down|stop}`: todas sus cortinas.
- `POST /api/house/lights/{on|off}` y `POST /api/house/audio/{off|mute|unmute}`: lo mismo para toda la casa.

El puente ejecuta las órdenes una tras otra, en el orden en que llegan.

Los analógicos se envían una sola vez: la librería los repetiría al reconectar, y eso podría reponer un volumen o un nivel viejo.

Para un tipo de dispositivo nuevo hay que tocar: la validación en `load_config`, `capabilities`, `state_of` y `act` en `bridge/server.py`, y un componente en `web/js/ui/`.

El puente también permite agregar escenas combinadas, horarios, reglas como «si baja la temperatura, haz tal cosa» y un servidor MCP para que un agente controle la casa.

## La interfaz

**Sonido:** en cada cuarto el sonido es un solo sistema (los parlantes): la TV, el PS5 y la música del Apple TV salen por ahí. Por eso audio y TV comparten una sola sección, **Sonido**, con el encendido, el silencio, el volumen y las fuentes siempre a la vista, y el control remoto solo cuando la fuente activa lo necesita.

Sin dependencias ni paso de compilación: módulos de JavaScript nativos.

- **Inicio:** nombre de la casa, resumen en vivo, ambientes (escenas), controles de toda la casa, luces encendidas ahora (para apagarlas sin entrar al cuarto) y una tarjeta por cuarto que se ilumina según sus luces.
- **Cuarto:** acciones rápidas (encender/apagar todas), representación 2D en la que tocar una lámpara la enciende o apaga, y controles agrupados por categoría (solo las categorías que el cuarto tiene).
- **Controles avanzados** (brillo preciso, temperatura de color, apertura de cortina, fuentes de audio) en una hoja inferior en el teléfono y en un panel lateral en escritorio.
- **Confiabilidad:** una orden se muestra como pendiente hasta que la casa confirma el estado; si el puente la rechaza o la casa no la confirma en unos segundos, se descarta y se avisa. Los deslizadores muestran al instante lo que fijas, marcan aparte el valor confirmado y mandan como mucho una orden cada 200 ms.
- **Tema claro/oscuro:** el selector está en la barra lateral (escritorio) y en la barra superior (teléfono y tableta). Sin elección sigue al sistema; al elegir uno se guarda en el dispositivo y se aplica con `<html data-theme>` (`web/js/theme.js`). Las reglas de cada tema del CSS existen dos veces: dentro de `@media (prefers-color-scheme)` y con `:root[data-theme=...]`.
- Tema claro y oscuro automáticos, movimiento reducido respetado, navegación por teclado y etiquetas de accesibilidad.

## Qué está probado y qué no

Probado:
- El puente completo contra el procesador falso de la librería: estado inicial, órdenes, WebSocket, token, solo lectura, luces de solo estado, capacidades, valores absolutos, validación, acciones por cuarto, movimiento de cortinas y que los analógicos no se repitan al reconectar (`python tests/smoke.py`).
- La interfaz en Chrome sin cabeza con clics, teclado y arrastres reales: confirmación de órdenes, límite de órdenes al arrastrar, cortinas, audio, categorías, selector de tema, modo solo lectura, y `house.real.json` sobre el procesador simulado para comprobar que no aparecen controles que el hardware no tiene (`pip install playwright` y `python tests/ui_check.py`; usa el Chrome instalado).
- Capturas en teléfono (390 px), tableta (834 px) y escritorio (1440 px), en tema claro y oscuro.

- El puente se conectó a la MC3 real en solo lectura por el IP ID `0x03`, recibió señales y respondió a `GET /api/house`.

**Pendiente:** verificar estados y órdenes por dispositivo en la MC3 real, probar la interfaz en un iPhone o iPad físico y verificar su instalación como PWA. `pycrestron-cip` es una librería alfa y su API puede cambiar.

Límites conocidos de la librería: no envía a smart objects, y fijar directamente un analógico que el programa controla (por ejemplo el nivel de un dimmer) suele no hacer nada, porque el programa espera los botones de subir y bajar. Por eso `level_set`, `cct_set`, `position_set` y `volume_set` son opcionales y no están en `house.real.json`: agrégalos solo después de comprobar que el programa los obedece.

## Estructura

```
bridge/server.py       puente: API HTTP, WebSocket, capacidades, validación de la configuración
bridge/demo.py         casa simulada para desarrollar sin hardware
web/index.html         esqueleto de la interfaz
web/css/app.css        sistema de diseño: colores, tipografía, espaciado, componentes, tamaños
web/js/api.js          comunicación con el puente (HTTP y WebSocket)
web/js/store.js        estado de la app y órdenes pendientes de confirmar
web/js/model.js        lógica de dispositivos: capacidades, cuartos, textos y colores
web/js/commands.js     órdenes con confirmación y envío controlado de deslizadores
web/js/main.js         arranque y navegación (#/, #/room/<id>, #/all/<categoría>)
web/js/ui/             componentes: home, room, visualizer (2D), lights, curtains, audio, slider, sheet, shell
web/sw.js              service worker: abre la interfaz al instante
house.json             casa de ejemplo para la demo (joins inventados)
house.real.json        joins descubiertos en la casa real
tools/analizar.py      analiza una sonda para encontrar los joins de una luz
tools/probar_pulso.py  presiona un join una vez y muestra qué cambia
tests/smoke.py         prueba de punta a punta del puente
tests/ui_check.py      prueba de la interfaz en un navegador real
```
