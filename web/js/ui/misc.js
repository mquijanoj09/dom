// Componentes pequeños: lectura de sensores, botón de escena e indicador de estado.

import { el, icon } from "./dom.js";
import { store, viewOf, canAct, linkReady } from "../store.js";
import { canRead, formatReading, sceneIcon } from "../model.js";
import { runScene } from "../commands.js";

const live = (dev) => store.devices.get(dev.id) || dev;

export function SensorReading(dev, scope) {
  const value = el("span", { class: "v num" });
  const card = el("article", { class: "card", "aria-label": dev.name },
    el("div", { class: "card-head" },
      el("span", { class: "bulb", "aria-hidden": "true" }, icon(dev.unit?.includes("°") ? "thermo" : "info")),
      el("div", { class: "text" }, el("span", { class: "name" }, dev.name), el("span", { class: "state" }, "Lectura de la casa")),
      value));
  const update = () => {
    const v = viewOf(live(dev));
    value.textContent = formatReading(dev, v.state.value);
    card.dataset.stale = String(v.stale);
  };
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return card;
}

export function SceneButton(scene, scope) {
  const sub = el("span", { class: "sub" });
  const btn = el("button", { class: "scene", type: "button", onclick: () => runScene(live(scene)) },
    el("span", { class: "glyph", "aria-hidden": "true" }, icon(sceneIcon(scene))),
    el("span", {}, el("span", { class: "name" }, scene.name), sub));
  const update = () => {
    const v = viewOf(live(scene));
    btn.disabled = !canAct();
    btn.dataset.pending = String(v.pending);
    if (canRead(scene, "activate")) {
      btn.setAttribute("aria-pressed", String(Boolean(v.state.on)));
      sub.textContent = v.pending ? v.pendingLabel : v.state.on ? "Activa" : "Toca para activar";
    } else {
      sub.textContent = "Toca para activar";
    }
  };
  scope.watch(scene.id, update);
  scope.watch("link", update);
  update();
  return btn;
}

/** Píldora de conexión: puente, procesador, solo lectura. */
export function StatusIndicator(scope) {
  const text = el("span");
  const node = el("span", { class: "status", role: "status" }, el("span", { class: "dot", "aria-hidden": "true" }), text);
  const update = () => {
    const h = store.house;
    let tone = "warn";
    let label = "Conectando";
    if (!store.bridgeUp) { tone = "bad"; label = "Sin conexión"; }
    else if (h && h.link.state === "error") { tone = "bad"; label = "Procesador sin respuesta"; }
    else if (linkReady()) { tone = h.read_only ? "ro" : "ok"; label = h.read_only ? "Solo lectura" : "Conectado"; }
    else if (h) { label = "Conectando con la casa"; }
    node.dataset.tone = tone;
    text.textContent = label;
  };
  scope.watch("link", update);
  update();
  return node;
}
