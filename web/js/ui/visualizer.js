// Representación 2D de un cuarto.
//
// - Con plano ('plan' en el cuarto, en metros) dibuja el contorno real y ubica cada dispositivo
//   que tenga coordenadas ('plan': {x, y} en el dispositivo). Los que no tienen quedan listados aparte.
// - Sin plano dibuja una vista esquemática: una pared con una lámpara por luz, una ventana por
//   cortina y un parlante por zona de audio. No representa la geometría real del cuarto.
//
// Tocar una luz la enciende o apaga; tocar una cortina o una zona de audio lleva a sus controles.

import { el, svg, icon } from "./dom.js";
import { store, viewOf, canAct, targetOf } from "../store.js";
import { tvStateText } from "../model.js";
import { cap, canRead, canWrite, lightRgb, lightLevel, lightStateText, shadeStateText, shadeVisual, shadeAtLimit, audioStateText, formatReading } from "../model.js";
import { toggleLight } from "../commands.js";

const live = (dev) => store.devices.get(dev.id) || dev;
let uid = 0;
const COOL_GLOW_RGB = "96 156 255"; // resplandor de la luz blanca en modo claro

function trunc(text, n) {
  return text.length > n ? text.slice(0, n - 1) + "…" : text;
}

/** Hace de un grupo SVG un botón accesible. */
function interactive(g, dev, onActivate) {
  g.setAttribute("class", "viz-node");
  g.setAttribute("role", "button");
  g.setAttribute("tabindex", "0");
  g.addEventListener("click", () => onActivate(live(dev)));
  g.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate(live(dev));
    }
  });
}

// Qué hacer al tocar una TV, un parlante o una cortina en el mapa (ir a sus controles). Lo fija cada vista de cuarto.
let onSoundHandler = null;
let onShadeHandler = null;

function activateFor(dev) {
  if (dev.type === "tv" || dev.type === "audio") return onSoundHandler;
  if (dev.type === "light") return canWrite(dev, "onOff") ? (d) => { if (canAct()) toggleLight(d); } : null;
  if (dev.type === "shade") return onShadeHandler;
  return null;
}

function describe(dev) {
  const v = viewOf(live(dev));
  if (dev.type === "light") return `${dev.name}: ${lightStateText(dev, v)}`;
  if (dev.type === "shade") return `${dev.name}: ${shadeStateText(dev, v.state)}`;
  if (dev.type === "audio") return `${dev.name}: ${audioStateText(dev, v)}`;
  if (dev.type === "tv") return `${dev.name}: ${tvStateText(dev, v)}`;
  return dev.name;
}

// --- piezas ------------------------------------------------------------------------

function gradient(defs, id) {
  const stop0 = svg("stop", { offset: "0" });
  const stop1 = svg("stop", { offset: ".45" });
  const stop2 = svg("stop", { offset: "1", "stop-opacity": "0" });
  defs.append(svg("radialGradient", { id }, stop0, stop1, stop2));
  return (rgb) => {
    stop0.setAttribute("style", `stop-color: rgb(${rgb}); stop-opacity: .95`);
    stop1.setAttribute("style", `stop-color: rgb(${rgb}); stop-opacity: .35`);
    stop2.setAttribute("style", `stop-color: rgb(${rgb})`);
  };
}

function lampNode(dev, defs, { x, y, glowR, pendant, cord = 0 }, scope) {
  const gid = `vg${++uid}`;
  const tint = gradient(defs, gid);
  const glow = svg("ellipse", { cx: x, cy: y + (pendant ? glowR * 0.45 : 0), rx: glowR, ry: pendant ? glowR * 1.25 : glowR, fill: `url(#${gid})`, class: "viz-glow" });
  const pool = pendant ? svg("ellipse", { cx: x, cy: 246, rx: glowR * 0.75, ry: 11, fill: `url(#${gid})`, class: "viz-glow" }) : null;
  const parts = [];
  if (pendant) {
    parts.push(svg("line", { x1: x, y1: 0, x2: x, y2: y - 16, class: "viz-cord" }));
    parts.push(svg("path", { d: `M${x - 9} ${y - 16}h18l13 18h-44z`, class: "viz-shade" }));
  }
  const bulb = svg("circle", { cx: x, cy: y + (pendant ? 6 : 0), r: pendant ? 7 : 15, class: "viz-bulb" });
  const ring = svg("circle", { cx: x, cy: y + (pendant ? 0 : 0), r: pendant ? 30 : 24, class: "focus-ring" });
  const title = svg("title", {});
  const g = svg("g", {}, title, ring, ...parts, bulb);
  if (!pendant) g.append(svg("path", { d: `M${x - 4} ${y + 3}h8M${x - 3} ${y + 6}h6`, class: "viz-bulb-base" }));
  const act = activateFor(dev);
  if (act) interactive(g, dev, act);
  else g.setAttribute("role", "img");

  const update = () => {
    const d = live(dev);
    const v = viewOf(d);
    const lvl = lightLevel(d, v.state);
    // La luz blanca es casi blanca sobre el fondo crema del modo claro y su resplandor no se vería: ahí se pinta
    // de azul frío, con la misma fuerza que el ámbar de la cálida.
    const light = window.matchMedia?.("(prefers-color-scheme: light)").matches;
    tint(d.tone === "white" && light ? COOL_GLOW_RGB : lightRgb(d, v.state));
    glow.style.opacity = String(lvl * 0.85);
    if (pool) pool.style.opacity = String(lvl * 0.8);
    g.dataset.on = String(Boolean(v.state.on));
    g.dataset.tone = d.tone || "warm"; // el CSS distingue la luz blanca, que en modo claro casi no se ve
    g.dataset.pending = String(v.pending);
    // Apagada conserva un toque de su tono, para distinguir en el plano la luz cálida de la blanca.
    const rgb = lightRgb(d, v.state);
    bulb.style.fill = v.state.on ? `rgb(${rgb})` : `color-mix(in srgb, rgb(${rgb}) 40%, var(--line-2))`;
    const label = describe(d);
    title.textContent = label;
    g.setAttribute("aria-label", act ? `${label}. ${v.state.on ? "Toca para apagar" : "Toca para encender"}` : label);
    if (act) g.setAttribute("aria-disabled", String(!canAct()));
  };
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return { glow: [glow, pool].filter(Boolean), node: g };
}

function windowNode(dev, { x, y, w, h, label = true }, scope) {
  const inset = 6;
  const iw = w - inset * 2;
  const ih = h - inset * 2;
  const clip = `vc${++uid}`;
  const fabrics = dev.style === "drape"
    ? [svg("rect", { class: "viz-fabric", y: y + inset, height: ih }), svg("rect", { class: "viz-fabric", y: y + inset, height: ih })]
    : dev.style === "slide" // un solo paño, recogido a la izquierda
      ? [svg("rect", { class: "viz-fabric", x: x + inset, y: y + inset, height: ih })]
      : [svg("rect", { class: "viz-fabric", x: x + inset, y: y + inset, width: iw })];
  const arrow = svg("path", { class: "viz-arrow" });
  const title = svg("title", {});
  const g = svg("g", {},
    title,
    svg("clipPath", { id: clip }, svg("rect", { x: x + inset, y: y + inset, width: iw, height: ih, rx: 3 })),
    svg("rect", { x: x - 4, y: y - 4, width: w + 8, height: h + 8, rx: 10, class: "focus-ring" }),
    svg("rect", { x, y, width: w, height: h, rx: 6, class: "viz-frame" }),
    svg("rect", { x: x + inset, y: y + inset, width: iw, height: ih, rx: 3, class: "viz-glass" }),
    svg("g", { "clip-path": `url(#${clip})`, class: "viz-sun" },
      svg("circle", { cx: x + iw * 0.72, cy: y + ih * 0.3, r: Math.min(iw, ih) * 0.22, class: "viz-sun-glow" }),
      svg("circle", { cx: x + iw * 0.72, cy: y + ih * 0.3, r: Math.min(iw, ih) * 0.13, class: "viz-sun-core" })),
    svg("g", { "clip-path": `url(#${clip})` }, ...fabrics),
    svg("line", { x1: x + w / 2, y1: y + inset, x2: x + w / 2, y2: y + h - inset, class: "viz-mullion" }),
    arrow,
    label ? svg("text", { x: x + w / 2, y: y + h + 20, "text-anchor": "middle", class: "viz-label" }, trunc(dev.name, 16)) : null,
  );
  const act = activateFor(dev);
  if (act) interactive(g, dev, act);
  else g.setAttribute("role", "img");

  const update = () => {
    const d = live(dev);
    const v = viewOf(d);
    const st = v.state;
    const t = targetOf(d.id, "position");
    const { open, known } = typeof t === "number" ? { open: t / 100, known: true } : shadeVisual(d, st);
    g.dataset.full = String(shadeAtLimit(d, st) === "up");
    if (d.style === "drape") {
      const each = (1 - open) * (iw / 2) + iw * 0.06;
      fabrics[0].setAttribute("x", x + inset);
      fabrics[0].setAttribute("width", each);
      fabrics[1].setAttribute("x", x + inset + iw - each);
      fabrics[1].setAttribute("width", each);
    } else if (d.style === "slide") {
      fabrics[0].setAttribute("width", (1 - open) * iw * 0.94 + iw * 0.06);
    } else {
      fabrics[0].setAttribute("height", Math.max(4, (1 - open) * ih));
    }
    g.dataset.known = String(known);
    g.dataset.motion = st.motion || "";
    const cx = x + w / 2;
    const cy = y + h / 2;
    // De lado (tela): abrir corre hacia la izquierda y cerrar hacia la derecha. Enrollable: arriba y abajo.
    const side = d.style === "drape" || d.style === "slide";
    arrow.setAttribute("d", st.motion === "up" ? (side ? `M${cx + 4} ${cy - 9}l-9 9 9 9` : `M${cx - 9} ${cy + 4}l9-9 9 9`)
      : st.motion === "down" ? (side ? `M${cx - 4} ${cy - 9}l9 9-9 9` : `M${cx - 9} ${cy - 4}l9 9 9-9`) : "");
    const label = describe(d);
    title.textContent = label;
    g.setAttribute("aria-label", act ? `${label}. Abre los controles` : label);
  };
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return g;
}

/**
 * Parlantes de techo de un sistema de sonido. El sonido de un cuarto sale por ahí (la TV, el PS5 o la
 * música), así que se dibujan los parlantes y no la TV. Con sonido, ondas suaves; tocarlos abre el panel.
 * mode "plan": vistos desde arriba; mode "wall": empotrados en el techo, en la vista esquemática.
 */
function ceilingSpeakers(dev, points, mode, scope) {
  const nodes = [];
  const act = activateFor(dev);
  for (const { x, y } of points) {
    const title = svg("title", {});
    const g = mode === "plan"
      ? svg("g", {}, title,
          svg("circle", { cx: x, cy: y, r: 34, class: "focus-ring" }),
          svg("circle", { cx: x, cy: y, r: 30, class: "viz-wave" }),
          svg("circle", { cx: x, cy: y, r: 30, class: "viz-wave w2" }),
          svg("circle", { cx: x, cy: y, r: 20, class: "viz-ceiling-spk" }),
          svg("circle", { cx: x, cy: y, r: 13, class: "viz-grille" }),
          svg("circle", { cx: x, cy: y, r: 6, class: "viz-grille" }))
      : svg("g", {}, title,
          svg("rect", { x: x - 30, y: -4, width: 60, height: 52, rx: 10, class: "focus-ring" }),
          svg("path", { d: `M${x - 18} 22q18 12 36 0`, class: "viz-wave-arc" }),
          svg("path", { d: `M${x - 26} 34q26 16 52 0`, class: "viz-wave-arc w2" }),
          svg("rect", { x: x - 22, y: 0, width: 44, height: 9, rx: 4.5, class: "viz-ceiling-spk" }),
          svg("path", { d: `M${x - 14} 4.5h28`, class: "viz-grille-line" }));
    if (act) interactive(g, dev, act);
    else g.setAttribute("role", "img");
    nodes.push({ g, title });
  }
  const update = () => {
    const d = live(dev);
    const v = viewOf(d);
    const playing = canRead(d, "onOff") && Boolean(v.state.on) && !v.state.muted;
    const text = describe(d);
    for (const { g, title } of nodes) {
      g.dataset.on = String(playing);
      title.textContent = text;
      g.setAttribute("aria-label", act ? `${text}. Abre el panel de sonido` : text);
    }
  };
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return nodes.map((n) => n.g);
}

/**
 * TV en el plano, vista desde arriba: una pantalla delgada pegada a su pared ('plan.wall'). Encendida, deja
 * un abanico de luz hacia el cuarto. Tocarla abre el panel de sonido, donde están la TV y sus equipos.
 * 'plan': centro de la pantalla en metros; 'w': ancho en metros (1.2 si no se dice).
 */
function tvNode(dev, S, scope, zone = null) {
  const { x: mx, y: my, w: mw = 1.2, wall = "top" } = dev.plan;
  const vertical = wall === "left" || wall === "right";
  const len = mw * S;
  const thick = 9;
  const cx = mx * S;
  const cy = my * S;
  // Hacia dónde mira la pantalla (hacia adentro del cuarto).
  const dir = { top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0] }[wall] || [0, 1];
  const r = vertical
    ? { x: cx - thick / 2, y: cy - len / 2, width: thick, height: len }
    : { x: cx - len / 2, y: cy - thick / 2, width: len, height: thick };
  const reach = Math.max(len * 0.9, 80);
  const [dx, dy] = dir;
  const half = len / 2;
  const ends = vertical ? [[cx, cy - half], [cx, cy + half]] : [[cx - half, cy], [cx + half, cy]];
  const far = vertical
    ? [[cx + dx * reach, cy - half * 1.6], [cx + dx * reach, cy + half * 1.6]]
    : [[cx - half * 1.6, cy + dy * reach], [cx + half * 1.6, cy + dy * reach]];
  const gid = `vt${++uid}`;
  // Degradado de la pared hacia el cuarto: opaco junto a la pantalla, transparente al final.
  const grad = svg("linearGradient", { id: gid, x1: dx < 0 ? 1 : 0, y1: dy < 0 ? 1 : 0, x2: dx > 0 ? 1 : 0, y2: dy > 0 ? 1 : 0 },
    svg("stop", { offset: "0", class: "viz-tv-beam-0" }), svg("stop", { offset: "1", class: "viz-tv-beam-1" }));
  const beam = svg("polygon", { points: [ends[0], ends[1], far[1], far[0]].map((p) => p.join(",")).join(" "), fill: `url(#${gid})`, class: "viz-tv-beam" });
  const title = svg("title", {});
  const pad = 10;
  const g = svg("g", {}, title,
    svg("defs", {}, grad),
    beam,
    svg("rect", { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2, rx: 8, class: "focus-ring" }),
    svg("rect", { ...r, rx: 3, class: "viz-tv" }),
    svg("rect", { x: r.x + 2, y: r.y + 2, width: r.width - 4, height: r.height - 4, rx: 1.5, class: "viz-tv-screen" }));
  const act = activateFor(dev);
  if (act) interactive(g, dev, act);
  else g.setAttribute("role", "img");
  const update = () => {
    const d = live(dev);
    const v = viewOf(d);
    // La TV no informa si está prendida; se toma de la zona de medios del cuarto: prendida si suena un medio
    // de video (cualquiera menos la radio).
    const z = zone ? viewOf(live(zone)).state : null;
    const viaZone = z?.source ? !/radio|fm|am\b/i.test(z.source) : false;
    g.dataset.on = String((canRead(d, "onOff") && Boolean(v.state.on)) || viaZone);
    const text = describe(d);
    title.textContent = text;
    g.setAttribute("aria-label", act ? `${text}. Abre el panel de sonido y TV` : text);
  };
  scope.watch(dev.id, update);
  if (zone) scope.watch(zone.id, update);
  scope.watch("link", update);
  update();
  return { g, box: { x0: r.x - pad, y0: r.y - pad, x1: r.x + r.width + pad, y1: r.y + r.height + pad } };
}

// --- vistas ------------------------------------------------------------------------

function schematic(room, scope) {
  const W = 640;
  const H = 300;
  const lights = room.devices.filter((d) => d.type === "light");
  const shades = room.devices.filter((d) => d.type === "shade");
  const sound = room.devices.filter((d) => d.type === "audio" || d.type === "tv");
  const sensors = room.devices.filter((d) => d.type === "sensor");

  const defs = svg("defs", {},
    svg("linearGradient", { id: "viz-sky", x1: "0", y1: "0", x2: "0", y2: "1" },
      svg("stop", { offset: "0", class: "viz-sky-0" }), svg("stop", { offset: "1", class: "viz-sky-1" })));
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": `Vista esquemática de ${room.name}` }, defs);
  root.append(svg("rect", { x: 0, y: 0, width: W, height: 238, class: "viz-wallface" }));
  root.append(svg("rect", { x: 0, y: 238, width: W, height: H - 238, class: "viz-floor" }));
  root.append(svg("line", { x1: 0, y1: 238, x2: W, y2: 238, class: "viz-baseboard" }));

  const glowLayer = svg("g", { class: "viz-glows" });
  const back = svg("g");
  const front = svg("g");
  root.append(glowLayer, back, front);

  // Ventanas, centradas en la pared.
  if (shades.length) {
    const n = shades.length;
    const w = Math.min(132, (W - 120) / n - 28);
    const gap = 36;
    const total = n * w + (n - 1) * gap;
    shades.forEach((d, i) => back.append(windowNode(d, { x: (W - total) / 2 + i * (w + gap), y: 58, w, h: 136 }, scope)));
  }

  // Lámparas colgantes repartidas por el techo.
  lights.forEach((d, i) => {
    const x = (W * (i + 0.5)) / lights.length;
    const y = 50 + (i % 2) * 22 + (lights.length === 1 ? 6 : 0);
    const lamp = lampNode(d, defs, { x, y, glowR: 120, pendant: true }, scope);
    glowLayer.append(...lamp.glow);
    front.append(lamp.node);
    front.append(svg("text", { x, y: 276, "text-anchor": "middle", class: "viz-label dim" }, trunc(d.name, 18)));
  });

  // Parlantes empotrados en el techo, hacia los extremos (entre las lámparas no estorban).
  sound.forEach((d, i) => {
    const n = d.speakers?.length || 2;
    const xs = n === 1 ? [W / 2] : Array.from({ length: n }, (_, k) => 56 + i * 36 + (k * (W - 112 - i * 72)) / (n - 1));
    front.append(...ceilingSpeakers(d, xs.map((x) => ({ x, y: 0 })), "wall", scope));
  });

  if (sensors.length) {
    const readout = svg("text", { x: W - 22, y: 32, "text-anchor": "end", class: "viz-label" });
    const update = () => {
      readout.textContent = sensors.map((d) => formatReading(d, viewOf(live(d)).state.value)).join("   ");
    };
    sensors.forEach((d) => scope.watch(d.id, update));
    update();
    root.append(readout);
  }
  return { svg: root, unplaced: [] };
}

// El plano entero cabe en un cuadro de este tamaño (px). Las piezas y los nombres se dibujan a tamaño fijo
// en pantalla, así se leen igual en un baño que en el balcón; las distancias sí son reales.
const PLAN_BOX = 340;

const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function insidePolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function floorPlan(room, scope) {
  const S = 100; // unidades por metro
  const { width, height, outline } = room.plan;
  const W = width * S;
  const H = height * S;
  const px = Math.max(W, H) / (PLAN_BOX - 32); // unidades del dibujo que ocupan 1 px, con 16 px de margen
  const pad = 16 * px;
  const mark = 0.55 * px; // escala de lámparas y parlantes (dibujados para verse a ~1 unidad por px)
  const defs = svg("defs", {});
  const root = svg("svg", { viewBox: `${-pad} ${-pad} ${W + pad * 2} ${H + pad * 2}`, role: "group", "aria-label": `Plano de ${room.name}` }, defs);
  const poly = (outline?.length ? outline : [[0, 0], [width, 0], [width, height], [0, height]]).map(([x, y]) => [x * S, y * S]);
  const pts = poly.map(([x, y]) => `${x},${y}`).join(" ");
  root.append(svg("polygon", { points: pts, class: "viz-room" }));
  const clip = `url(#pc${++uid})`;
  defs.append(svg("clipPath", { id: `pc${uid}` }, svg("polygon", { points: pts })));
  // Muebles del plano (camas, sofás, sanitarios...): solo contexto, casi invisibles, debajo de todo.
  if (room.plan.decor) {
    root.append(svg("g", { "clip-path": clip, "aria-hidden": "true" },
      svg("path", { d: room.plan.decor, class: "viz-decor", transform: `scale(${S})`, "vector-effect": "non-scaling-stroke" })));
  }
  const glowLayer = svg("g", { class: "viz-glows", "clip-path": clip });
  const front = svg("g");
  const names = svg("g");
  root.append(glowLayer, svg("polygon", { points: pts, class: "viz-walls", style: { strokeWidth: 4 * px } }), front, names);

  const taken = []; // lo que ya ocupa espacio: piezas y nombres
  const groups = []; // [dispositivo, tipo de nombre, cajas de sus piezas]
  const box = (x, y, r) => ({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
  const scaled = (node, x, y) => svg("g", { transform: `translate(${x} ${y}) scale(${mark}) translate(${-x} ${-y})` }, node);

  const unplaced = [];
  for (const d of room.devices) {
    if (d.type === "sensor") continue;
    // Un equipo que se ve en la pantalla de otra TV del cuarto (DirecTV, Blu-ray...) queda ubicado con ella.
    if (d.type === "tv" && d.screen && room.devices.some((t) => t.id === d.screen && t.plan)) continue;
    if (d.type === "tv" && d.plan && !d.speakers?.length) {
      // La zona de medios que usa esta TV (o la de su decodificador) dice si está prendida.
      const uses = (z) => (cap(z, "sourceSelection")?.options || []).some((o) => o.device === d.id || room.devices.some((x) => x.id === o.device && x.screen === d.id));
      const zone = room.devices.find((z) => z.type === "audio" && uses(z)) || null;
      const { g, box: b } = tvNode(d, S, scope, zone);
      front.append(g);
      groups.push([d, "tv", [b]]);
      continue;
    }
    if (d.type === "audio" || d.type === "tv") {
      // El sonido se ubica por sus parlantes; si no están, en la posición del equipo.
      const points = (d.speakers?.length ? d.speakers : d.plan ? [d.plan] : []).map((p) => ({ x: p.x * S, y: p.y * S }));
      if (!points.length) { unplaced.push(d); continue; }
      ceilingSpeakers(d, points, "plan", scope).forEach((g, i) => front.append(scaled(g, points[i].x, points[i].y)));
      groups.push([d, "audio", points.map((p) => box(p.x, p.y, 21 * mark))]);
      continue;
    }
    if (d.type === "light") {
      // Un circuito con varias luces ('fixtures'): todas siguen el mismo estado y el nombre va una sola vez.
      const points = (d.fixtures?.length ? d.fixtures : d.plan ? [d.plan] : []).map((p) => ({ x: p.x * S, y: p.y * S }));
      if (!points.length) { unplaced.push(d); continue; }
      for (const { x, y } of points) {
        const lamp = lampNode(d, defs, { x, y, glowR: 170, pendant: false }, scope);
        glowLayer.append(...lamp.glow);
        front.append(scaled(lamp.node, x, y));
      }
      groups.push([d, `light tone-${d.tone || "warm"}`, points.map((p) => box(p.x, p.y, 16 * mark))]); // color del nombre según su tono
      continue;
    }
    if (d.type === "shade" && d.plan) {
      // 'plan': centro (x) y borde de arriba (y) de la ventana; 'w' es su ancho en metros.
      const w = (d.plan.w || 1.1) * S;
      const h = 50;
      const r = { x: d.plan.x * S - w / 2, y: d.plan.y * S, w, h };
      front.append(windowNode(d, { ...r, label: false }, scope));
      groups.push([d, "shade", [{ x0: r.x, y0: r.y, x1: r.x + w, y1: r.y + h }]]);
      continue;
    }
    unplaced.push(d);
  }
  taken.push(...groups.flatMap(([, , boxes]) => boxes));

  // Nombres: junto a su grupo, en el primer sitio libre dentro del cuarto. Si las piezas están repartidas,
  // junto a la pieza donde el nombre quede más cerca.
  const font = 11 * px;
  const gap = 4 * px;
  const lh = font * 1.3; // alto del texto con acentos y borde
  const m = 4 * px; // separación de las paredes (que se dibujan con grosor hacia adentro)
  const fits = (r) => [[r.x0 - m, r.y0 - m], [r.x1 + m, r.y0 - m], [r.x0 - m, r.y1 + m], [r.x1 + m, r.y1 + m],
    [(r.x0 + r.x1) / 2, r.y0 - m], [(r.x0 + r.x1) / 2, r.y1 + m]].every(([x, y]) => insidePolygon(poly, x, y));
  const free = (r) => !taken.some((t) => overlaps(r, t));
  // Primero los sitios de siempre (debajo, encima, a los lados); si ninguno sirve, el sitio libre más cercano.
  const center = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const placeNear = (a, w, own, others) => {
    const cx = (a.x0 + a.x1) / 2;
    const cy = (a.y0 + a.y1) / 2;
    // Que el nombre quede más cerca de una pieza suya que de cualquier otra: así no se confunde de quién es.
    const nearest = (r, list) => Math.min(...list.map((b) => Math.hypot(...center(r).map((v, i) => v - center(b)[i]))));
    const mine = (r) => !others.length || nearest(r, own) < nearest(r, others);
    const at = (x0, y0) => ({ x0, y0, x1: x0 + w, y1: y0 + lh });
    const dist = (r) => Math.hypot(r.x0 + w / 2 - cx, r.y0 + lh / 2 - cy);
    const options = [
      at(cx - w / 2, a.y1 + gap), at(cx - w / 2, a.y0 - gap - lh),
      at(a.x1 + gap, cy - lh / 2), at(a.x0 - gap - w, cy - lh / 2),
      at(a.x0, a.y1 + gap), at(a.x1 - w, a.y1 + gap), at(a.x0, a.y0 - gap - lh), at(a.x1 - w, a.y0 - gap - lh),
    ];
    // Pegado al borde de abajo o de arriba, corrido a lo largo de la pieza hasta el primer hueco (lo más centrado posible).
    const slide = [];
    const reach = (a.x1 - a.x0) / 2 + w / 2;
    for (let dx = 0; dx <= reach; dx += 2 * px) {
      for (const s of dx ? [1, -1] : [1]) {
        slide.push(at(cx - w / 2 + s * dx, a.y1 + gap), at(cx - w / 2 + s * dx, a.y0 - gap - lh));
      }
    }
    options.push(...slide);
    const near = [];
    for (let dy = -70; dy <= 70; dy += 3) {
      for (let dx = -90; dx <= 90; dx += 3) near.push(at(cx - w / 2 + dx * px, cy - lh / 2 + dy * px));
    }
    near.sort((p, q) => dist(p) - dist(q));
    const all = [...options, ...near];
    const spot = all.find((r) => fits(r) && free(r) && mine(r)) || all.find((r) => fits(r) && free(r));
    return spot ? { spot, d: dist(spot) + (mine(spot) ? 0 : 1e6) } : { spot: options.find(fits) || options[0], d: Infinity };
  };
  for (const [d, kind, boxes] of groups) {
    const all = { x0: Math.min(...boxes.map((b) => b.x0)), y0: Math.min(...boxes.map((b) => b.y0)), x1: Math.max(...boxes.map((b) => b.x1)), y1: Math.max(...boxes.map((b) => b.y1)) };
    const anchors = Math.max(all.x1 - all.x0, all.y1 - all.y0) <= 120 + 32 * mark ? [all] : boxes;
    const text = trunc(d.name, 18);
    const w = text.length * 0.62 * font + 3 * px; // con el borde de contraste
    const others = groups.filter((g) => g[0] !== d).flatMap((g) => g[2]);
    const { spot } = anchors.map((a) => placeNear(a, w, boxes, others)).reduce((best, c) => (c.d < best.d ? c : best));
    taken.push(spot);
    // La línea base deja espacio arriba para acentos.
    names.append(svg("text", {
      x: spot.x0 + w / 2, y: spot.y0 + lh * 0.78, "text-anchor": "middle", class: `viz-label ${kind}`,
      style: { fontSize: `${font}px`, strokeWidth: `${3 * px}px` },
    }, text));
  }
  return { svg: root, unplaced };
}

/**
 * Color del punto "Luces" en la leyenda: el tono de las luces de la zona. Con dos o más tonos (por ejemplo
 * cálida y blanca) el punto se parte en diagonal, de abajo a la izquierda hacia arriba a la derecha.
 */
function toneSwatch(room) {
  const tones = [...new Set(room.devices.filter((d) => d.type === "light").map((d) => (d.tone === "neutral" ? "white" : d.tone || "warm")))];
  if (tones.length === 1) return `var(--dot-${tones[0]})`;
  const step = 100 / tones.length;
  return `linear-gradient(135deg, ${tones.map((t, i) => `var(--dot-${t}) ${i * step}% ${(i + 1) * step}%`).join(", ")})`;
}

/** RoomVisualizer2D: devuelve el bloque visual del cuarto. */
export function RoomVisualizer2D(room, scope, { onUnplaced, onSound, onShade } = {}) {
  onSoundHandler = onSound ? (d) => onSound(d) : null;
  onShadeHandler = onShade ? (d) => onShade(d) : null;
  const hasPlan = Boolean(room.plan);
  const { svg: drawing, unplaced } = hasPlan ? floorPlan(room, scope) : schematic(room, scope);
  const keys = [
    room.devices.some((d) => d.type === "light") && el("span", {}, el("i", { class: "cat-dot light", style: { background: toneSwatch(room) } }), "Luces"),
    room.devices.some((d) => d.type === "shade") && el("span", {}, el("i", { class: "cat-dot shade" }), "Cortinas"),
    room.devices.some((d) => d.type === "audio" || d.type === "tv") && el("span", {}, el("i", { class: "cat-dot audio" }), "Sonido"),
  ];
  const kind = hasPlan
    ? el("span", { class: "chip" }, icon("plan"), `Plano · ${room.plan.width.toLocaleString("es-CO")} × ${room.plan.height.toLocaleString("es-CO")} m`)
    : el("span", { class: "chip", title: "No hay plano de este cuarto. Agrega 'plan' en la configuración para ver la distribución real." }, icon("sparkle"), "Vista esquemática");
  const box = el("figure", { class: `viz ${hasPlan ? "is-plan" : "is-schematic"}`, style: { margin: "0" } },
    drawing,
    el("figcaption", { class: "legend" }, el("span", { class: "keys" }, ...keys), kind));
  if (unplaced.length) {
    box.append(el("div", { class: "viz-unplaced" },
      el("span", { class: "note", style: { width: "100%" } }, "Sin ubicación en el plano:"),
      ...unplaced.map((d) => el("button", { class: "chip", type: "button", onclick: () => onUnplaced?.(d) }, d.name))));
  }
  return box;
}
