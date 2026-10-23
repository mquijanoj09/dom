// Deslizador propio. Se usa para brillo, temperatura de color, volumen y posición de cortinas.
//
// - Arrastrar mueve el valor de forma relativa (no salta bajo el dedo): permite ajustes finos.
// - Un toque sin arrastre salta al punto tocado (opcional).
// - Teclado: flechas ±step, Re Pág/Av Pág ±10 %, Inicio/Fin.
// - Muestra a la vez lo que el usuario está fijando (--v) y lo confirmado por la casa (--conf).

import { el, icon } from "./dom.js";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function createSlider({
  label,
  min = 0,
  max = 100,
  step = 1,
  orientation = "h",
  className = "",
  format = (v) => `${v} %`,
  iconName = null,
  jump = true,
  root = null,        // elemento propio (por ejemplo la ventana de una cortina); si no, se crea uno
  paint = null,       // dibuja el valor en el elemento propio: paint(fraccion)
  onInput = () => {},
  onCommit = () => {},
}) {
  const vertical = orientation === "v";
  const node = root || el("div", { class: `slider ${vertical ? "v" : "h"} ${className}`.trim() });
  node.setAttribute("role", "slider");
  node.setAttribute("tabindex", "0");
  node.setAttribute("aria-label", label);
  node.setAttribute("aria-valuemin", String(min));
  node.setAttribute("aria-valuemax", String(max));
  node.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");

  let text = null;
  if (!root) {
    text = el("span", { class: "num" });
    node.append(
      el("span", { class: "fill" }),
      el("span", { class: "knob" }),
      el("span", { class: "mark", "aria-hidden": "true" }),
      el("span", { class: "lbl", "aria-hidden": "true" }, iconName ? icon(iconName) : el("span"), text),
    );
  }

  let value = min;
  let confirmed = null;
  let disabled = false;
  let drag = null;

  const frac = (v) => (v - min) / (max - min);
  const snap = (v) => clamp(Math.round(v / step) * step, min, max);

  function draw() {
    node.style.setProperty("--v", String(frac(value)));
    node.setAttribute("aria-valuenow", String(value));
    node.setAttribute("aria-valuetext", format(value));
    if (text) text.textContent = format(value);
    const diverged = confirmed !== null && Math.abs(confirmed - value) > step;
    node.dataset.diverged = String(diverged);
    if (confirmed !== null) node.style.setProperty("--conf", String(frac(confirmed)));
    paint?.(frac(value));
  }

  function set(v, commit) {
    const next = snap(v);
    if (next === value && !commit) return;
    value = next;
    draw();
    onInput(value);
    if (commit) onCommit(value);
  }

  function fromPoint(e) {
    const r = node.getBoundingClientRect();
    const f = vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    return min + clamp(f, 0, 1) * (max - min);
  }

  node.addEventListener("pointerdown", (e) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    const r = node.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: value, size: vertical ? r.height : r.width, moved: false };
    node.setPointerCapture(e.pointerId);
  });
  node.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const delta = vertical ? drag.y - e.clientY : e.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      node.classList.add("dragging");
    }
    set(drag.start + (delta / drag.size) * (max - min), false);
  });
  const end = (e, cancelled) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, start } = drag;
    drag = null;
    node.classList.remove("dragging");
    if (cancelled) {
      // El navegador se quedó el gesto (por ejemplo, para desplazar la página).
      if (moved) set(start, false);
      return;
    }
    if (moved) onCommit(value);
    else if (jump) set(fromPoint(e), true);
  };
  node.addEventListener("pointerup", (e) => end(e, false));
  node.addEventListener("pointercancel", (e) => end(e, true));

  node.addEventListener("keydown", (e) => {
    if (disabled) return;
    const big = Math.max(step, Math.round((max - min) / 10 / step) * step);
    const moves = {
      ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step,
      PageUp: big, PageDown: -big, Home: -Infinity, End: Infinity,
    };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const d = moves[e.key];
    set(d === Infinity ? max : d === -Infinity ? min : value + d, true);
  });

  draw();

  return {
    el: node,
    get value() { return value; },
    get dragging() { return Boolean(drag?.moved); },
    /** Valor a mostrar. Se ignora mientras el usuario arrastra, para que el dedo mande. */
    setValue(v) {
      if (drag) return;
      value = snap(v);
      draw();
    },
    setConfirmed(v) {
      confirmed = typeof v === "number" ? v : null;
      draw();
    },
    setDisabled(d) {
      disabled = d;
      node.setAttribute("aria-disabled", String(d));
      node.setAttribute("tabindex", d ? "-1" : "0");
    },
    nudge(delta) { if (!disabled) set(value + delta, true); },
  };
}
