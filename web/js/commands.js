// Órdenes hacia la casa. Toda orden pasa por aquí para que las pantallas no repitan lógica:
// - una orden enviada no es una orden cumplida: se espera el estado confirmado del puente;
// - si el puente rechaza la orden, lo esperado se descarta y se muestra el error;
// - los deslizadores mandan como mucho una orden en vuelo y una cada INTERVAL_MS.

import { api } from "./api.js";
import { canAct, isPending, beginPending, dropPending, setTarget, clearTarget, store, emit } from "./store.js";
import { canRead, canWrite, shadeWords } from "./model.js";
import { toast } from "./ui/dom.js";

const INTERVAL_MS = 200;

function notConfirmed(dev, what) {
  toast(`«${dev.name}» no confirmó ${what}. Revisa el dispositivo o inténtalo de nuevo.`);
}

function failed(dev, err) {
  dropPending(dev.id);
  toast(err?.message || `No se pudo mandar la orden a «${dev.name}».`);
}

/** Alterna un botón con estado (luz, encendido o silencio del audio) y espera la confirmación. */
async function toggleWithState(dev, { action, key, label }) {
  if (!canAct() || isPending(dev.id, key)) return; // evita órdenes contradictorias sobre el mismo control
  const current = Boolean(dev.state[key]);
  beginPending(dev.id, {
    key,
    optimistic: { [key]: !current },
    expect: (s) => Boolean(s[key]) === !current,
    label: label(!current),
    onTimeout: () => notConfirmed(dev, "el cambio"),
  });
  try {
    await api.action(dev.id, action);
  } catch (err) {
    failed(dev, err);
  }
}

async function fire(dev, action, okText = "") {
  if (!canAct()) return;
  try {
    await api.action(dev.id, action);
    if (okText) toast(okText, "ok");
  } catch (err) {
    failed(dev, err);
  }
}

// --- luces --------------------------------------------------------------------------

export function toggleLight(dev) {
  if (!canWrite(dev, "onOff")) return;
  if (!canRead(dev, "onOff")) return fire(dev, "toggle", `Orden enviada a «${dev.name}». Esta luz no informa su estado.`);
  return toggleWithState(dev, { action: "toggle", key: "on", label: (on) => (on ? "Encendiendo…" : "Apagando…") });
}

/**
 * Orden para varios dispositivos a la vez (luces de un cuarto, de la casa, todo el audio).
 * El puente solo pulsa los que tienen botón y estado conocido; aquí cada uno queda pendiente
 * hasta que la casa lo confirme.
 */
async function bulk(devices, key, want, label, send) {
  if (!canAct()) return;
  const changing = devices.filter((d) => Boolean(d.state[key]) !== want && !isPending(d.id));
  for (const d of changing) {
    beginPending(d.id, {
      optimistic: { [key]: want },
      expect: (s) => Boolean(s[key]) === want,
      label,
      onTimeout: () => notConfirmed(d, "el cambio"),
    });
  }
  try {
    await send();
  } catch (err) {
    changing.forEach((d) => dropPending(d.id));
    toast(err.message);
  }
}

export const controllableLights = (devices) => devices.filter((d) => d.type === "light" && d.scope !== "house" && canWrite(d, "onOff") && canRead(d, "onOff"));

export function roomLights(room, on) {
  return bulk(controllableLights(room.devices), "on", on, on ? "Encendiendo…" : "Apagando…", () => api.roomLights(room.id, on ? "on" : "off"));
}

/** Enciende luces y sonido del cuarto. Lo que informa su estado queda pendiente hasta confirmarse. */
export function roomOn(room) {
  // Una zona de medios no se prende aquí: se prende eligiendo un medio en su panel.
  const known = room.devices.filter((d) => ["light", "audio", "tv"].includes(d.type) && canWrite(d, "onOff") && canRead(d, "onOff")
    && !d.capabilities?.onOff?.offOnly);
  return bulk(known, "on", true, "Encendiendo…", () => api.roomOn(room.id));
}

/** Apaga luces, música y TV del cuarto. Lo que informa su estado queda pendiente hasta confirmarse. */
export function roomOff(room) {
  const known = room.devices.filter((d) => ["light", "audio", "tv"].includes(d.type) && canWrite(d, "onOff") && canRead(d, "onOff"));
  return bulk(known, "on", false, "Apagando…", () => api.roomOff(room.id));
}

/** up, down o stop para todas las cortinas del cuarto. El puente marca su movimiento. */
export async function roomShades(room, action) {
  if (!canAct()) return;
  try {
    await api.roomShades(room.id, action);
  } catch (err) {
    toast(err.message);
  }
}

export function houseLights(on) {
  const lights = controllableLights([...store.devices.values()]);
  return bulk(lights, "on", on, on ? "Encendiendo…" : "Apagando…", () => api.houseLights(on ? "on" : "off"));
}

/** off, mute o unmute en todas las zonas que informan ese estado. */
export function houseAudio(action) {
  const zones = [...store.devices.values()].filter((d) => d.type === "audio" || d.type === "tv");
  if (action === "off") {
    return bulk(zones.filter((d) => canWrite(d, "onOff") && canRead(d, "onOff")), "on", false, "Apagando…", () => api.houseAudio("off"));
  }
  const mute = action === "mute";
  return bulk(zones.filter((d) => canWrite(d, "mute") && canRead(d, "mute")), "muted", mute,
    mute ? "Silenciando…" : "Activando sonido…", () => api.houseAudio(action));
}

// --- escenas ------------------------------------------------------------------------

export async function runScene(scene) {
  if (!canAct() || isPending(scene.id)) return;
  if (!canRead(scene, "activate")) return fire(scene, "run", `Escena «${scene.name}» enviada.`);
  beginPending(scene.id, {
    optimistic: { on: true },
    expect: (s) => s.on === true,
    label: "Activando…",
    onTimeout: () => notConfirmed(scene, "la escena"),
  });
  try {
    await api.action(scene.id, "run");
  } catch (err) {
    failed(scene, err);
  }
}

// --- cortinas -----------------------------------------------------------------------

/** up, down o stop. El puente marca el movimiento apenas acepta la orden y lo difunde a todos. */
export async function moveShade(dev, action) {
  if (!canAct()) return;
  if (action === "stop") clearTarget(dev.id, "position");
  if (dev.state.motion === action) return; // ya va en esa dirección: no repetir el pulso
  try {
    await api.action(dev.id, action);
  } catch (err) {
    toast(err.message || `No se pudo mover «${dev.name}» (${shadeWords(dev)[action] || action}).`);
  }
}

// --- audio --------------------------------------------------------------------------

export function toggleAudioPower(dev) {
  if (!canRead(dev, "onOff")) return fire(dev, "toggle", `Orden enviada a «${dev.name}».`);
  return toggleWithState(dev, { action: "toggle", key: "on", label: (on) => (on ? "Encendiendo…" : "Apagando…") });
}

export function toggleMute(dev) {
  if (!canRead(dev, "mute")) {
    // La casa no dice si quedó silenciado: basta con cambiar el icono, sin aviso emergente.
    store.guessedMute.set(dev.id, !store.guessedMute.get(dev.id));
    emit(dev.id);
    return fire(dev, "toggle_mute");
  }
  return toggleWithState(dev, { action: "toggle_mute", key: "muted", label: (m) => (m ? "Silenciando…" : "Activando sonido…") });
}

export const stepVolume = (dev, up) => fire(dev, up ? "volume_up" : "volume_down");

// --- televisores ----------------------------------------------------------------------

/** Encendido de una TV: con estado, alterna y espera confirmación; sin estado, botones 'on' y 'off'. */
export function tvPower(dev, action = "toggle") {
  if (canRead(dev, "onOff")) return toggleAudioPower(dev);
  return fire(dev, action, `Orden enviada a «${dev.name}». Este equipo no informa si está encendido.`);
}

// Las teclas del control no tienen estado: se manda el pulso y solo se avisa si falla.
export const tvKey = (dev, key) => fire(dev, `key:${key}`);
export const tvDigit = (dev, digit) => fire(dev, `digit:${digit}`);
export const tvChannel = (dev, up) => fire(dev, up ? "channel_up" : "channel_down");
export const playback = (dev, action) => fire(dev, action);
/** Botón propio de un medio (entrada HDMI/RCA de la placa, FM/AM de la radio...). */
export const mediaControl = (dev, sourceId, controlId) => fire(dev, `control:${sourceId}:${controlId}`);
/** Apagar los medios del cuarto (TV, decodificador y sonido), como el "Apagado" del panel antiguo. */
export const mediaOff = (dev) => fire(dev, "media_off");
/** Modo de sonido del receptor (Stereo, Pro Logic...). */
export const soundMode = (dev, modeId, name) => fire(dev, `mode:${modeId}`, `Modo «${name}» enviado.`);

export async function selectSource(dev, sourceId) {
  if (!canAct() || isPending(dev.id, "source") || dev.state.source === sourceId) return;
  const confirmable = canRead(dev, "sourceSelection") && "source" in dev.state;
  if (confirmable) {
    beginPending(dev.id, {
      key: "source",
      optimistic: { source: sourceId, source_name: "" },
      expect: (s) => s.source === sourceId,
      label: "Cambiando fuente…",
      onTimeout: () => notConfirmed(dev, "el cambio de fuente"),
    });
  }
  try {
    await api.set(dev.id, { source: sourceId });
  } catch (err) {
    failed(dev, err);
  }
}

// --- valores continuos ------------------------------------------------------------

const TOLERANCE = { level: 1, volume: 1, position: 1, cct: 60 };
const channels = new Map();

/**
 * Canal de un valor continuo (nivel, temperatura, posición o volumen) de un dispositivo.
 * push(v) actualiza la vista previa al instante y manda a la casa de forma controlada:
 * nunca más de una orden en vuelo, nunca más de una cada INTERVAL_MS, y el último valor siempre llega.
 */
export function channel(dev, key) {
  const k = `${dev.id}:${key}`;
  if (channels.has(k)) return channels.get(k);
  let inflight = false;
  let queued = null;
  let lastSent = 0;
  let timer = null;

  async function pump() {
    if (inflight || queued === null) return;
    const wait = lastSent + INTERVAL_MS - performance.now();
    if (wait > 0) {
      clearTimeout(timer);
      timer = setTimeout(pump, wait);
      return;
    }
    const value = queued;
    queued = null;
    inflight = true;
    lastSent = performance.now();
    try {
      await api.set(dev.id, { [key]: value });
    } catch (err) {
      queued = null;
      clearTarget(dev.id, key);
      toast(err.message);
    } finally {
      inflight = false;
      pump();
    }
  }

  const ch = {
    push(value) {
      if (!canAct()) return;
      const live = store.devices.get(dev.id) || dev;
      const slow = key === "position";
      setTarget(dev.id, key, value, {
        confirm: (s) => typeof s[key] === "number" && Math.abs(s[key] - value) <= TOLERANCE[key],
        // Una cortina tarda su recorrido; un nivel o un volumen deberían confirmarse en segundos.
        timeoutMs: slow ? ((live.travel_s || 20) + 4) * 1000 : 5000,
        onTimeout: slow ? undefined : () => notConfirmed(live, "el nuevo valor"),
      });
      queued = value;
      pump();
    },
  };
  channels.set(k, ch);
  return ch;
}
