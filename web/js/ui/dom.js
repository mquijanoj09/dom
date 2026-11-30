// Utilidades mínimas para construir DOM sin framework.

const SVG_NS = "http://www.w3.org/2000/svg";

/** el("button", { class: "btn", onclick }, "Texto", otroNodo) */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  setProps(node, props);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

/** Igual que el() pero en el espacio de nombres SVG. */
export function svg(tag, props = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  setProps(node, props);
  node.append(...children.flat().filter(Boolean));
  return node;
}

function setProps(node, props) {
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.setAttribute("class", v);
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? "" : v);
  }
}

// Iconos propios: trazos de 24×24, sin relleno salvo que se indique.
const PATHS = {
  home: "M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z",
  rooms: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  bulb: "M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3zM9.5 18.5h5M10.5 21h3",
  roller: "M4 4h16M5.5 4v9.5h13V4M5.5 13.5h13M12 13.5V16M10.5 17.5h3",
  drape: "M3 4h18M5 4c0 6 .8 11 2 16M7 4c0 6 1 11 3 16H5M19 4c0 6-.8 11-2 16M17 4c0 6-1 11-3 16h5",
  speaker: "M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM12 7.5h.01M12 11a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z",
  music: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  volume: "M4 9.5h3.5L12 5v14l-4.5-4.5H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11",
  mute: "M4 9.5h3.5L12 5v14l-4.5-4.5H4zM16 9.5l5 5M21 9.5l-5 5",
  power: "M12 3v8M6.6 6.6a8 8 0 1 0 10.8 0",
  back: "M15 5l-7 7 7 7",
  chevron: "M9 5l7 7-7 7",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  stop: "M7 7h10v10H7z",
  arrowUp: "M12 19V5M6 11l6-6 6 6",
  arrowDown: "M12 5v14M6 13l6 6 6-6",
  openH: "M9 12H3M6 9l-3 3 3 3M15 12h6M18 9l3 3-3 3",
  menu: "M4 7h16M4 12h16M4 17h16",
  rewind: "M11 6.5v11L3.5 12zM20.5 6.5v11L13 12z",
  forward: "M13 6.5v11l7.5-5.5zM3.5 6.5v11L11 12z",
  guide: "M4 5h16v14H4zM4 9h16M9 9v10",
  exit: "M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5M10 16l-4-4 4-4M6 12h10",
  keypad: "M6 5h.01M12 5h.01M18 5h.01M6 10h.01M12 10h.01M18 10h.01M6 15h.01M12 15h.01M18 15h.01M12 20h.01",
  closeH: "M3 12h6M6 9l3 3-3 3M21 12h-6M18 9l-3 3 3 3",
  sliders: "M4 7h10M18 7h2M4 17h4M12 17h8M16 4.5v5M10 14.5v5",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5.5M12 7.5h.01",
  offline: "M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 4.5-2.6M12 20h.01M2 8.8a15 15 0 0 1 4.3-2.7M14.5 6.3A15 15 0 0 1 22 8.8M17.6 12a10 10 0 0 1 1.4 1",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  moon: "M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z",
  sun: "M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 2v2M12 20v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2 12h2M20 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  film: "M4 5h16v14H4zM4 9h16M4 15h16M8 5v4M16 5v4M8 15v4M16 15v4",
  play: "M8 5.5v13l10.5-6.5z",
  pause: "M8 5v14M16 5v14",
  next: "M6 5.5v13l9-6.5zM18 5v14",
  previous: "M18 5.5v13l-9-6.5zM6 5v14",
  thermo: "M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0zM12 9v7",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5",
  plan: "M4 5h16v14H4zM4 12h7M11 5v4M15 12v7M15 12h5",
  sofa: "M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3M3 13a2 2 0 0 1 4 0v2h10v-2a2 2 0 1 1 4 0v5H3zM5 18v2M19 18v2",
  bed: "M3 19V6M3 15h18v4M21 15v-3a3 3 0 0 0-3-3h-7v6M7 12.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
  kitchen: "M5 3v7a2 2 0 0 0 2 2h0a2 2 0 0 0 2-2V3M7 12v9M17 21V3c-2 1.5-3 4-3 7s1 4 3 4",
  dining: "M4 10h16M6 10v9M18 10v9M8 6h8M12 6V3",
  bath: "M4 12h16v3a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM6 12V6a2 2 0 0 1 4 0M7 20l-1 2M17 20l1 2",
  office: "M3 20h18M5 20V9h14v11M9 9V5h6v4M9 13h6",
  kids: "M12 3l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 15.4l-4.8 2.5.9-5.4-3.9-3.8 5.4-.8z",
  tv: "M3 6h18v12H3zM8 21h8",
  garden: "M12 21v-8M12 13c-4 0-6-2.5-6-6 3.5 0 6 2 6 6zM12 11c0-3.5 2.5-6 6-6 0 3.5-2 6-6 6zM6 21h12",
  door: "M6 3h12v18H6zM14.5 12h.01M3 21h18",
  stairs: "M3 20h5v-5h5v-5h5V5h3",
  layers: "M12 4 3 8.5l9 4.5 9-4.5zM3 12.5l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5",
  // medios del panel de sonido y TV
  satellite: "M5 20l3.5-3.5M4.5 9.5a10 10 0 0 0 10 10L4.5 9.5zM10 14l3-3M14 4a6 6 0 0 1 6 6M14 7.5a2.5 2.5 0 0 1 2.5 2.5",
  plate: "M6 3h12v18H6zM9.5 8h5v3h-5zM10.5 15.5h3",
  box: "M4 9h16v7H4zM8 20h8M15.5 12.5h1",
  radio: "M4 9h16v11H4zM6 9l11-5M8.5 14.5m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M14 13h3M14 16h3",
  game: "M7 9h10a4 4 0 0 1 4 4v1.5a2.5 2.5 0 0 1-4.6 1.4L15 14H9l-1.4 1.9A2.5 2.5 0 0 1 3 14.5V13a4 4 0 0 1 4-4zM8 11v3M6.5 12.5h3M15.5 12h.01M17.5 13.5h.01",
  disc: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  minus: "M6 12h12",
  plus: "M6 12h12M12 6v12",
};

/**
 * Borde del color de lo que está prendido (luces, sonido, cortinas). Con dos o más, el borde se reparte
 * en partes iguales de cada color. Sin nada prendido, sin borde.
 */
export function activityRing(node, kinds) {
  if (!kinds.length) {
    delete node.dataset.ring;
    node.style.removeProperty("--ring");
    return;
  }
  const colors = kinds.map((k) => `var(--${k === "light" ? "lamp" : k})`);
  const step = 100 / colors.length;
  node.style.setProperty("--ring", colors.length === 1 ? colors[0]
    : `linear-gradient(90deg, ${colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(", ")})`);
  node.dataset.ring = kinds.join(" ");
}

export function icon(name, cls = "") {
  const node = svg("svg", { viewBox: "0 0 24 24", class: `ico ${cls}`.trim(), "aria-hidden": "true", focusable: "false" });
  const d = PATHS[name] || PATHS.sparkle;
  const filled = ["play", "next", "previous", "rewind", "forward"].includes(name);
  node.append(svg("path", { d, ...(filled ? { fill: "currentColor" } : {}) }));
  return node;
}

let toastTimer;
export function toast(text, tone = "warn") {
  const box = document.getElementById("toast");
  box.replaceChildren(icon(tone === "ok" ? "check" : "alert", "sm"), el("span", {}, text));
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 4200);
}

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
