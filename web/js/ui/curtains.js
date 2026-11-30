// Cortinas motorizadas.
//
// Convención de posición en toda la interfaz: 0 % = cerrada, 100 % = abierta.
// Si el programa de la casa usa la contraria, el puente la voltea ('position_inverted').
// Sin sensor, si la cortina tiene 'travel_s' se muestra una posición estimada por tiempo, marcada
// como aproximada ("≈"). Sin sensor ni recorrido, solo la última orden y su dirección.

import { el, icon } from "./dom.js";
import { createSlider } from "./slider.js";
import { openSheet } from "./sheet.js";
import { store, viewOf, canAct, targetOf } from "../store.js";
import { canRead, canWrite, sideways, shadeWords, shadeStateText, shadeOpen, shadeVisual, shadeAtLimit } from "../model.js";
import { moveShade, channel } from "../commands.js";

const live = (dev) => store.devices.get(dev.id) || dev;

/** Ventana con la tela. 'open' de 0 a 1; null cuando la posición no se conoce. */
export function CurtainPositionVisualizer(dev, { large = false } = {}) {
  const style = sideways(dev) ? dev.style : "roller";
  const fabrics = style === "drape"
    ? [el("span", { class: "fabric l" }), el("span", { class: "fabric r" })]
    : [el("span", { class: "fabric" })];
  const motion = el("span", { class: "motion", "aria-hidden": "true" });
  const pct = large ? el("span", { class: "pct num", "aria-hidden": "true" }) : null;
  // El sol queda detrás de la tela: se descubre a medida que la cortina se abre.
  const sun = el("span", { class: "sun", "aria-hidden": "true" });
  // Sin posición conocida no se dibuja una tela a medias (confundía): solo un signo de pregunta.
  const unknown = el("span", { class: "unknown", "aria-hidden": "true" }, "?");
  // Divisiones de la ventana real ('panes'): travesaño horizontal y un vertical en cada paño.
  const p = dev.panes;
  const frames = p ? [
    p.split ? el("span", { class: "mul h", style: { top: `${p.split * 100}%` } }) : null,
    p.top ? el("span", { class: "mul v", style: { left: `${p.top * 100}%`, top: "5px", height: p.split ? `calc(${p.split * 100}% - 5px)` : "auto", bottom: p.split ? "auto" : "5px" } }) : null,
    p.bottom && p.split ? el("span", { class: "mul v", style: { left: `${p.bottom * 100}%`, top: `${p.split * 100}%`, bottom: "5px" } }) : null,
  ].filter(Boolean) : [];
  const node = el("div", { class: `window${large ? " lg" : ""}`, dataset: p ? { style, panes: "true" } : { style } }, sun, ...frames, ...fabrics, motion, unknown, pct);
  return {
    el: node,
    paint({ open, known, motion: dir, label }) {
      node.dataset.known = String(known);
      node.dataset.full = String(known && open >= 0.99 && !dir);
      node.style.setProperty("--open", String(open));
      if (dir) {
        node.dataset.motion = dir;
        const up = dir === "up";
        motion.replaceChildren(icon(style !== "roller" ? (up ? "openH" : "closeH") : up ? "arrowUp" : "arrowDown"));
      } else {
        delete node.dataset.motion;
      }
      if (pct) {
        pct.hidden = label === null;
        pct.textContent = label ?? "";
      }
    },
  };
}

function shadeButtons(dev, { large = false, limits = true } = {}) {
  const w = shadeWords(dev);
  const defs = [
    ["up", w.up, sideways(dev) ? "openH" : "arrowUp"],
    ...(canWrite(dev, "stop") ? [["stop", "Parar", "stop"]] : []),
    ["down", w.down, sideways(dev) ? "closeH" : "arrowDown"],
  ];
  const buttons = defs.map(([action, label, ic]) => el("button", {
    class: `btn${action === "stop" ? " stop" : ""}`,
    type: "button",
    "aria-label": `${label} ${dev.name}`,
    onclick: () => moveShade(live(dev), action),
  }, icon(ic, large ? "" : "sm"), label));
  const box = el("div", { class: "shade-btns", style: { "--n": String(buttons.length) } }, ...buttons);
  return {
    el: box,
    update(st) {
      const enabled = canAct();
      const limit = limits ? shadeAtLimit(dev, st) : null;
      buttons.forEach((b, i) => {
        const action = defs[i][0];
        // Ya en el tope: no tiene sentido mandarla hacia ese lado.
        b.disabled = !enabled || limit === action;
        b.title = limit === action ? (action === "up" ? `Ya está ${w.open.toLowerCase()}` : `Ya está ${w.closed.toLowerCase()}`) : "";
        b.dataset.active = String(st.motion === action);
        if (action !== "stop") b.setAttribute("aria-pressed", String(st.motion === action));
      });
    },
  };
}

/** Apertura a dibujar: la que el usuario está fijando, o la real/estimada/animada. */
function shown(dev, st) {
  const t = targetOf(dev.id, "position");
  return typeof t === "number" ? { open: t / 100, known: true } : shadeVisual(dev, st);
}

/** Texto bajo la tarjeta de un grupo: qué cortinas mueve a la vez. */
function groupNote(dev) {
  const members = (dev.members || []).map((id) => store.devices.get(id)).filter(Boolean);
  if (!members.length) return null;
  const names = members.map((m) => (m.name === "Cortina" ? m.room : `${m.name} · ${m.room}`));
  return el("p", { class: "note" }, `Mueve a la vez ${members.length} cortinas: ${names.join(", ")}.`);
}

export function CurtainControl(dev, scope) {
  const stateText = el("span", { class: "state" });
  const vis = CurtainPositionVisualizer(dev);
  const hasPos = canRead(dev, "position");
  const btns = shadeButtons(dev);
  const opener = hasPos
    ? el("button", { type: "button", class: "icon-btn", style: { width: "auto", height: "auto", borderRadius: "14px", padding: "0" }, "aria-label": `Ajustar posición de ${dev.name}`, onclick: () => CurtainDetail(live(dev)) }, vis.el)
    : vis.el;
  const head = el("div", { class: "card-head" },
    el("span", { class: "bulb", style: { background: "color-mix(in srgb, var(--shade) 16%, var(--surface))", color: "var(--shade)" }, "aria-hidden": "true" }, icon(sideways(dev) ? "drape" : "roller")),
    el("div", { class: "text" }, el("span", { class: "name" }, dev.name), stateText),
    dev.verified === false ? el("span", { class: "chip warn", title: "Estos joins todavía no se han probado en la casa" }, icon("alert"), "Sin probar") : null,
  );
  const card = el("article", { class: "card shade-card", "aria-label": dev.name }, head, el("div", { class: "body" }, opener, btns.el), groupNote(dev));
  if (hasPos) {
    card.append(el("div", { class: "row end" },
      el("button", { class: "btn quiet", type: "button", onclick: () => CurtainDetail(live(dev)) }, icon("sliders", "sm"), "Posición")));
  }

  function update() {
    const d = live(dev);
    const v = viewOf(d);
    const st = v.state;
    vis.paint({ ...shown(d, st), motion: st.motion, label: null });
    stateText.replaceChildren(v.stale ? "Último estado conocido · " : "", shadeStateText(d, st));
    btns.update(st);
    card.dataset.stale = String(v.stale);
  }
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return card;
}

/**
 * Grupo de cortinas ("Todas las cortinas"): cada una está en su propia posición, así que no se
 * dibuja una ventana. Solo botones y un resumen de las cortinas del grupo.
 */
export function ShadeGroupControl(dev, scope) {
  const w = shadeWords(dev);
  const stateText = el("span", { class: "state" });
  const members = () => (dev.members || []).map((id) => store.devices.get(id)).filter(Boolean);
  const btns = shadeButtons(dev, { limits: false });
  const card = el("article", { class: "card shade-card group-card", "aria-label": dev.name },
    el("div", { class: "card-head" },
      el("span", { class: "bulb", style: { background: "color-mix(in srgb, var(--shade) 16%, var(--surface))", color: "var(--shade)" }, "aria-hidden": "true" }, icon("roller")),
      el("div", { class: "text" }, el("span", { class: "name" }, dev.name), stateText),
      dev.verified === false ? el("span", { class: "chip warn", title: "Estos joins todavía no se han probado en la casa" }, icon("alert"), "Sin probar") : null),
    btns.el,
    groupNote(dev));

  function summary() {
    const st = live(dev).state;
    const list = members();
    if (st.motion) return `${st.motion === "up" ? w.upping : w.downing} · orden enviada${list.length ? ` a ${list.length} cortinas` : ""}`;
    if (!list.length) return "Mueve varias cortinas a la vez";
    const moving = list.filter((m) => m.state.motion).length;
    if (moving) return `${moving} de ${list.length} en movimiento`;
    const pos = list.map((m) => shadeOpen(m, m.state));
    if (pos.some((x) => !x)) return `${list.length} cortinas`;
    const approx = pos.some((x) => x.estimated) ? " (aprox.)" : "";
    if (pos.every((x) => x.value >= 99)) return `Todas ${w.open.toLowerCase()}${approx}`;
    if (pos.every((x) => x.value <= 1)) return `Todas ${w.closed.toLowerCase()}${approx}`;
    return `Posiciones distintas${approx}`;
  }
  const update = () => {
    const v = viewOf(live(dev));
    stateText.replaceChildren(v.stale ? "Último estado conocido · " : "", summary());
    btns.update(v.state);
    card.dataset.stale = String(v.stale);
  };
  for (const id of [dev.id, ...(dev.members || [])]) scope.watch(id, update);
  scope.watch("link", update);
  update();
  return card;
}

/** Panel: ventana grande arrastrable (si hay posicionamiento real), atajos y botones. */
export function CurtainDetail(dev) {
  const w = shadeWords(dev);
  openSheet({
    title: dev.name,
    subtitle: dev.room,
    build(content, scope, { setSubtitle }) {
      const vis = CurtainPositionVisualizer(dev, { large: true });
      const canSet = canWrite(dev, "position");
      let slider = null;
      if (canSet) {
        slider = createSlider({
          label: `Apertura de ${dev.name}`,
          orientation: sideways(dev) ? "h" : "v",
          root: vis.el,
          jump: !sideways(dev),
          format: (v) => `Abierta al ${v} %`,
          paint: (f) => vis.el.style.setProperty("--open", String(f)),
          onInput: () => {},
          onCommit: (v) => channel(dev, "position").push(v),
        });
      }
      const btns = shadeButtons(dev, { large: true });
      const presets = canSet ? el("div", { class: "row", style: { flexWrap: "wrap", justifyContent: "center" } },
        ...[[0, w.closed], [25, "25 %"], [50, "50 %"], [75, "75 %"], [100, w.open]].map(([p, label]) =>
          el("button", { class: "btn quiet", type: "button", style: { minHeight: "38px" }, onclick: () => slider.nudge(p - slider.value) }, label))) : null;

      content.append(...[
        el("div", { style: { display: "grid", placeItems: "center" } }, vis.el),
        canSet ? el("p", { class: "note", style: { textAlign: "center", margin: "0" } },
          sideways(dev) ? "Desliza sobre la ventana para elegir la apertura." : "Desliza sobre la ventana o tócala para elegir la apertura.") : null,
        presets,
        el("section", { class: "group" }, el("h3", {}, "Movimiento"), btns.el),
        canRead(dev, "position") ? null : el("p", { class: "note" }, canRead(dev, "positionEstimate")
          ? `Esta cortina no informa su posición. El porcentaje se estima por tiempo (recorrido completo de ${dev.travel_s} s), así que es aproximado. Al encender el puente no se conoce: se vuelve a saber después de un recorrido completo.`
          : "Esta cortina no informa su posición, así que no se muestra un porcentaje. Mientras se mueve verás la última orden enviada, no una confirmación del motor."),
        groupNote(dev),
        dev.verified === false ? el("p", { class: "note" }, "Estos joins todavía no se han probado en la casa. Úsalos con cuidado.") : null,
      ].filter(Boolean));

      const update = () => {
        const d = live(dev);
        const v = viewOf(d);
        const st = v.state;
        const t = targetOf(d.id, "position");
        const { open, known } = shown(d, st);
        if (slider) {
          slider.setDisabled(!canAct());
          if (known) slider.setValue(Math.round(open * 100));
          slider.setConfirmed(st.position);
          presets.querySelectorAll("button").forEach((b) => { b.disabled = !canAct(); });
        }
        if (!slider?.dragging) {
          const pos = shadeOpen(d, st);
          vis.paint({ open, known, motion: st.motion, label: pos ? `${pos.estimated ? "≈ " : ""}${pos.value} %` : null });
        }
        btns.update(st);
        const goal = typeof t === "number" && st.motion ? ` · objetivo ${t} %` : "";
        setSubtitle(`${d.room} · ${shadeStateText(d, st)}${goal}`);
      };
      scope.watch(dev.id, update);
      scope.watch("link", update);
      update();
    },
  });
}
