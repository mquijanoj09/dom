// Estado de la aplicación. Una sola fuente de verdad: lo último que confirmó el puente,
// más las órdenes en curso (pendientes) que todavía no se han confirmado.

export const store = {
  house: null,          // última foto completa del puente
  devices: new Map(),   // id -> dispositivo (con .state confirmado)
  bridgeUp: false,      // hay WebSocket abierto con el puente
  pending: new Map(),   // id -> { optimistic, expect, label, timer }
  targets: new Map(),   // "id:clave" -> valor que el usuario está fijando y aún no se confirma
  guessedMute: new Map(), // id -> silencio supuesto, en zonas que no informan si están silenciadas
};

const watchers = new Map(); // clave -> Set(fn). Claves: id de dispositivo, "*", "link", "snapshot"

export function watch(key, fn) {
  if (!watchers.has(key)) watchers.set(key, new Set());
  watchers.get(key).add(fn);
  return () => watchers.get(key)?.delete(fn);
}

export function emit(key) {
  for (const fn of [...(watchers.get(key) || [])]) fn();
  if (key !== "*" && key !== "link" && key !== "snapshot") {
    for (const fn of [...(watchers.get("*") || [])]) fn();
  }
}

/** Agrupa suscripciones de una vista para soltarlas todas al salir. */
export class Scope {
  constructor() { this.offs = []; }
  watch(key, fn) { this.offs.push(watch(key, fn)); return fn; }
  add(off) { this.offs.push(off); }
  dispose() { this.offs.splice(0).forEach((off) => off()); }
}

// --- entradas desde el puente -----------------------------------------------------

export function setSnapshot(msg) {
  const now = performance.now();
  for (const d of msg.devices) d.state._at = now; // cuándo llegó, para interpolar estimaciones
  store.house = msg;
  store.devices = new Map(msg.devices.map((d) => [d.id, d]));
  for (const id of [...store.pending.keys()]) if (!store.devices.has(id)) dropPending(id);
  emit("snapshot");
  emit("link");
}

export function setDeviceState(id, state) {
  const dev = store.devices.get(id);
  if (!dev) return;
  state._at = performance.now();
  dev.state = state;
  const p = store.pending.get(id);
  if (p && p.expect(state)) dropPending(id);
  for (const [key, t] of store.targets) {
    if (key.startsWith(id + ":") && t.confirm(state)) {
      clearTimeout(t.timer);
      store.targets.delete(key);
    }
  }
  emit(id);
}

export function setLink(link) {
  if (!store.house) return;
  store.house.link = link;
  emit("link");
}

export function setBridgeUp(up) {
  store.bridgeUp = up;
  emit("link");
}

// Mientras una cortina se mueve, su posición estimada avanza aunque no llegue ningún mensaje:
// se vuelve a dibujar cada cuarto de segundo (y las transiciones de 260 ms lo suavizan).
setInterval(() => {
  for (const d of store.devices.values()) if (d.type === "shade" && d.state?.motion) emit(d.id);
}, 250);

export const linkReady =() => Boolean(store.bridgeUp && store.house && store.house.link.state === "ready");
export const canAct = () => linkReady() && !store.house.read_only;

// --- órdenes en curso ---------------------------------------------------------------

/**
 * Marca un dispositivo como "esperando confirmación". La interfaz muestra el estado esperado
 * con una señal de pendiente; el estado real lo reemplaza apenas llega del puente.
 */
export function beginPending(id, { optimistic = {}, expect, label = "", timeoutMs = 6000, onTimeout, key = null }) {
  dropPending(id);
  const timer = setTimeout(() => {
    store.pending.delete(id);
    emit(id);
    onTimeout?.();
  }, timeoutMs);
  store.pending.set(id, { optimistic, expect, label, timer, key });
  emit(id);
}

export function dropPending(id) {
  const p = store.pending.get(id);
  if (!p) return;
  clearTimeout(p.timer);
  store.pending.delete(id);
  emit(id);
}

/**
 * ¿Hay una orden en curso? Con 'key', solo cuenta si es sobre ese mismo control: así cambiar de
 * fuente y silenciar enseguida no chocan, pero dos toques seguidos al mismo botón sí se evitan.
 */
export const isPending = (id, key) => store.pending.has(id) && (key === undefined || store.pending.get(id).key === key);

export function setTarget(id, key, value, { confirm, timeoutMs = 5000, onTimeout }) {
  const k = `${id}:${key}`;
  clearTimeout(store.targets.get(k)?.timer);
  const timer = setTimeout(() => {
    store.targets.delete(k);
    emit(id);
    onTimeout?.();
  }, timeoutMs);
  store.targets.set(k, { value, confirm, timer });
}

export function clearTarget(id, key) {
  const k = `${id}:${key}`;
  clearTimeout(store.targets.get(k)?.timer);
  store.targets.delete(k);
  emit(id);
}

export const targetOf = (id, key) => store.targets.get(`${id}:${key}`)?.value;

const withGuess = (dev, st) => (store.guessedMute.has(dev.id) && !("muted" in st) ? { ...st, muted: store.guessedMute.get(dev.id) } : st);

/** Lo que se dibuja: el estado confirmado, más lo esperado si hay una orden en curso. */
export function viewOf(dev) {
  const p = store.pending.get(dev.id);
  return {
    // Sin estado de silencio en la casa, se muestra el que se supone por los toques en este dispositivo.
    state: withGuess(dev, p ? { ...dev.state, ...p.optimistic } : dev.state),
    confirmed: dev.state,
    pending: Boolean(p),
    pendingLabel: p?.label || "",
    stale: !linkReady(),
  };
}
