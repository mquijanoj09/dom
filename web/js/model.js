// Lógica de dispositivos, sin DOM: capacidades, agrupación por cuartos, textos y colores.
// Toda decisión de "qué control mostrar" pasa por las capacidades que anuncia el puente.

export const cap = (dev, name) => dev.capabilities?.[name] || null;
export const canRead = (dev, name) => Boolean(cap(dev, name)?.read);
export const canWrite = (dev, name) => Boolean(cap(dev, name)?.write);

export const isSound = (d) => d.type === "audio" || d.type === "tv";
// Sin ninguna capacidad: el dispositivo solo está ubicado en el plano, aún sin joins.
// Solo en el plano: nada que se pueda leer ni mandar (una fuente sin join todavía no cuenta).
export const isPlanOnly = (d) => !Object.values(d.capabilities || {}).some((c) => c.read || c.write);

export const CATEGORIES = [
  { key: "light", title: "Iluminación", short: "Iluminación", icon: "bulb", match: (d) => d.type === "light" },
  { key: "shade", title: "Cortinas", short: "Cortinas", icon: "roller", match: (d) => d.type === "shade" },
  // Sonido: el sistema de parlantes del cuarto. La TV, el PS5 y la música del Apple TV suenan por ahí.
  { key: "audio", title: "Sonido", short: "Sonido", icon: "volume", match: isSound },
  { key: "other", title: "Clima y sensores", short: "Clima", icon: "thermo", match: (d) => d.type === "sensor" },
];

/** Cuartos con sus dispositivos, en el orden del puente. */
export function roomsOf(house) {
  if (!house) return [];
  const rooms = (house.rooms || []).map((r) => ({ ...r, devices: [] }));
  for (const d of house.devices) {
    if (d.type === "scene" || d.scope === "house") continue;
    let room = rooms.find((r) => r.id === d.room_id);
    if (!room) rooms.push((room = { id: d.room_id, name: d.room, devices: [] }));
    room.devices.push(d);
  }
  return rooms;
}

/** Cuartos visibles y los agrupados en "Otros" (los que traen 'group' en la configuración), cada lista en su orden. */
export function roomGroups(house) {
  const rooms = roomsOf(house);
  return { main: rooms.filter((r) => !r.group), others: rooms.filter((r) => r.group) };
}

// Ambientes de toda la casa (en Inicio) y de cada cuarto (en su vista "Todo").
export const scenesOf = (house) => (house ? house.devices.filter((d) => d.type === "scene" && d.scope === "house") : []);
export const roomScenesOf = (house, room) => (house ? house.devices.filter((d) => d.type === "scene" && d.scope !== "house" && d.room_id === room.id) : []);
export const houseControlsOf = (house) => (house ? house.devices.filter((d) => d.scope === "house" && d.type !== "scene") : []);

/** Resumen de un conjunto de dispositivos. 'view' devuelve el estado a mostrar de cada uno. */
export function summarize(devices, view) {
  const s = { lights: 0, lightsOn: 0, lightsKnown: 0, shades: 0, moving: 0, audio: 0, audioOn: 0, audioSource: "", readings: [] };
  for (const d of devices) {
    const st = view(d).state;
    if (d.type === "light") {
      s.lights += 1;
      if (canRead(d, "onOff")) {
        s.lightsKnown += 1;
        if (st.on) s.lightsOn += 1;
      }
    } else if (d.type === "shade") {
      s.shades += 1;
      if (st.motion) s.moving += 1;
    } else if (isSound(d)) {
      s.audio += 1;
      if (st.on || (!canRead(d, "onOff") && st.volume > 0)) {
        s.audioOn += 1;
        s.audioSource ||= sourceName(d, st);
      }
    } else if (d.type === "sensor") {
      s.readings.push({ name: d.name, text: formatReading(d, st.value) });
    }
  }
  return s;
}

/** Qué está prendido en un resumen, en orden fijo: luces, sonido, cortinas en movimiento. */
export function activeKinds(sum) {
  return [sum.lightsOn > 0 && "light", sum.audioOn > 0 && "audio", sum.moving > 0 && "shade"].filter(Boolean);
}

export function roomStatusText(sum) {
  const parts = [];
  if (sum.lightsKnown) parts.push(sum.lightsOn ? `${sum.lightsOn} ${sum.lightsOn === 1 ? "luz encendida" : "luces encendidas"}` : "Luces apagadas");
  else if (sum.lights) parts.push(`${sum.lights} ${sum.lights === 1 ? "luz" : "luces"}`);
  if (sum.moving) parts.push(sum.moving === 1 ? "Cortina en movimiento" : `${sum.moving} cortinas en movimiento`);
  if (sum.audioOn) parts.push(sum.audioSource ? `Sonando ${sum.audioSource}` : "Sonido encendido");
  return parts.join(" · ") || "Sin dispositivos";
}

// --- luces ------------------------------------------------------------------------

const TONE_KELVIN = { warm: 2700, neutral: 3600, white: 5000 };
export const TONE_LABEL = { warm: "Luz cálida", neutral: "Luz neutra", white: "Luz blanca", color: "Luz multicolor" };
const MULTICOLOR_RGB = "236 132 220"; // bombillo de colores: un tono propio para distinguirlo en el plano

/** Color aproximado de una temperatura de color, como "r g b". */
export function kelvinRgb(k) {
  const stops = [[2200, [255, 160, 80]], [2700, [255, 184, 108]], [3500, [255, 212, 160]], [4500, [255, 234, 210]], [5500, [250, 244, 240]], [6500, [232, 240, 255]]];
  if (k <= stops[0][0]) return stops[0][1].join(" ");
  for (let i = 1; i < stops.length; i++) {
    const [k1, c1] = stops[i];
    const [k0, c0] = stops[i - 1];
    if (k <= k1) {
      const t = (k - k0) / (k1 - k0);
      return c0.map((v, j) => Math.round(v + (c1[j] - v) * t)).join(" ");
    }
  }
  return stops.at(-1)[1].join(" ");
}

export function lightKelvin(dev, state) {
  if (canRead(dev, "colorTemperature") && typeof state.cct === "number") return state.cct;
  return TONE_KELVIN[dev.tone] || TONE_KELVIN.warm;
}

export const lightRgb = (dev, state) =>
  dev.tone === "color" && !canRead(dev, "colorTemperature") ? MULTICOLOR_RGB : kelvinRgb(lightKelvin(dev, state));

/** 0..1 para la intensidad del brillo visual. Sin nivel conocido, encendida = 1. */
export function lightLevel(dev, state) {
  if (!state.on) return 0;
  return typeof state.level === "number" ? Math.max(0.15, state.level / 100) : 1;
}

export function lightStateText(dev, v) {
  if (v.pending) return v.pendingLabel;
  if (isPlanOnly(dev)) return "Sin conectar";
  if (!canRead(dev, "onOff")) return "Toca para alternar";
  const st = v.state;
  if (!st.on) return "Apagada";
  return typeof st.level === "number" ? `Encendida · ${st.level} %` : "Encendida";
}

// --- cortinas ---------------------------------------------------------------------

// Cortinas que se mueven de lado (dos paños desde el centro, o un solo paño de lado a lado), no de arriba a abajo.
export const sideways = (dev) => dev.style === "drape" || dev.style === "slide";

// Todas las cortinas (de tela, enrollables o blackout) se abren y se cierran: así se dice en toda la interfaz.
export function shadeWords() {
  return { up: "Abrir", down: "Cerrar", upping: "Abriendo", downing: "Cerrando", open: "Abierta", closed: "Cerrada" };
}

/**
 * Apertura a mostrar (0 cerrada .. 100 abierta): la del sensor si existe; si no, la estimada por
 * tiempo, avanzada desde que llegó el último estado; null si no se sabe.
 */
export function shadeOpen(dev, st, now = performance.now()) {
  if (canRead(dev, "position") && typeof st.position === "number") return { value: st.position, estimated: false };
  const travel = cap(dev, "positionEstimate")?.travel_s;
  if (!travel || typeof st.estimate !== "number") return null;
  let v = st.estimate;
  if (st.motion && st._at) v += ((st.motion === "up" ? 1 : -1) * (now - st._at)) / 10 / travel;
  return { value: Math.round(Math.max(0, Math.min(100, v))), estimated: true };
}

const UNKNOWN_OPEN = 35; // dibujo neutro cuando no se sabe dónde está la cortina

/**
 * Apertura a dibujar (0..1). Usa la posición real o estimada; si no se conoce pero la cortina se
 * mueve, el dibujo avanza desde la posición neutra al ritmo del recorrido, solo como animación
 * (sin porcentaje). 'known' dice si el valor se puede presentar como posición.
 */
export function shadeVisual(dev, st, now = performance.now()) {
  const pos = shadeOpen(dev, st, now);
  if (pos) return { open: pos.value / 100, known: true };
  let v = UNKNOWN_OPEN;
  if (st.motion && st._at) v += ((st.motion === "up" ? 1 : -1) * (now - st._at)) / 10 / (dev.travel_s || 20);
  return { open: Math.max(0, Math.min(100, v)) / 100, known: false };
}

/** Si la posición conocida ya está en un tope, el botón hacia ese tope no tiene sentido. */
export function shadeAtLimit(dev, st) {
  if (st.motion) return null;
  const pos = shadeOpen(dev, st);
  if (!pos) return null;
  if (pos.value >= 99) return "up";
  if (pos.value <= 1) return "down";
  return null;
}

export function shadeStateText(dev, st) {
  const w = shadeWords(dev);
  const pos = shadeOpen(dev, st);
  const pct = pos ? `${pos.estimated ? "≈ " : ""}${pos.value} %` : "";
  if (st.motion) {
    const verb = st.motion === "up" ? w.upping : w.downing;
    return pos ? `${verb} · ${pct}` : `${verb} · orden enviada`;
  }
  if (!pos) return cap(dev, "positionEstimate") ? "Posición desconocida · ábrela o ciérrala una vez" : "Sin sensor de posición";
  const tail = pos.estimated ? " (aprox.)" : "";
  if (pos.value >= 99) return w.open + tail;
  if (pos.value <= 1) return w.closed + tail;
  return `Abierta ${pct}${tail}`;
}

// --- audio ------------------------------------------------------------------------

export function sourceName(dev, st) {
  if (st.source_name) return st.source_name;
  const opt = cap(dev, "sourceSelection")?.options.find((o) => o.id === st.source);
  return opt ? opt.name : "";
}

export function audioStateText(dev, v) {
  if (v.pending) return v.pendingLabel;
  if (isPlanOnly(dev)) return "Sin conectar";
  const st = v.state;
  if (canRead(dev, "onOff") && !st.on) return "Apagado";
  if (st.muted) return "Silenciado";
  const src = sourceName(dev, st);
  const vol = typeof st.volume === "number" ? `${st.volume} %` : "";
  return [src || (canRead(dev, "onOff") ? "Encendido" : ""), vol].filter(Boolean).join(" · ") || "Listo";
}

// --- televisores ------------------------------------------------------------------

export function tvStateText(dev, v) {
  if (v.pending) return v.pendingLabel;
  const st = v.state;
  if (canRead(dev, "onOff") && !st.on) return "Apagado";
  const parts = [];
  if (canRead(dev, "onOff")) parts.push("Encendido");
  const src = sourceName(dev, st);
  if (src) parts.push(src);
  // El canal solo importa cuando suena la TV (o un equipo sin fuentes); con Apple TV o PS5 sobra.
  const sources = cap(dev, "sourceSelection");
  const active = sources?.options.find((o) => o.id === st.source);
  if (st.channel && (!sources || active?.remote)) parts.push(`Canal ${st.channel}`);
  if (st.muted) parts.push("Silenciado");
  return parts.join(" · ") || "Listo para usar";
}

// --- otros ------------------------------------------------------------------------

export function formatReading(d, value) {
  if (typeof value === "number") {
    return value.toLocaleString("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + (d.unit ? " " + d.unit : "");
  }
  if (typeof value === "boolean") return value ? "Sí" : "No";
  return String(value ?? "—");
}

const ROOM_GUESS = [
  [/alcoba|habitaci|dormitor|cuarto|bed/i, "bed"],
  [/sala|living|estar/i, "sofa"],
  [/cocina|kitchen/i, "kitchen"],
  [/comedor|dining/i, "dining"],
  [/baño|bano|bath/i, "bath"],
  [/estudio|oficina|office/i, "office"],
  [/tv|cine|teatro/i, "tv"],
  [/jard|terraza|patio|balc/i, "garden"],
  [/entrada|hall|recib/i, "door"],
  [/escalera/i, "stairs"],
];

export function roomIcon(room) {
  if (room.icon) return room.icon;
  return ROOM_GUESS.find(([re]) => re.test(room.name))?.[1] || "home";
}

export function sceneIcon(scene) {
  const n = scene.name.toLowerCase();
  if (/noche|dormir|descans/.test(n)) return "moon";
  if (/cine|pel|tv/.test(n)) return "film";
  if (/leer|lectura|estudi/.test(n)) return "bulb";
  if (/cocin|comer|cena|desayun/.test(n)) return "kitchen";
  if (/visita|fiesta|reuni/.test(n)) return "sofa";
  if (/bienven|llegada|hola|mañana|dia|día/.test(n)) return "sun";
  return "sparkle";
}

export function greeting(date = new Date()) {
  const h = date.getHours();
  if (h < 5) return "Buenas noches";
  if (h < 12) return "Buenos días";
  if (h < 19) return "Buenas tardes";
  return "Buenas noches";
}
