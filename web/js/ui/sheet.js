// Panel de controles avanzados. En el teléfono es una hoja que sube desde abajo y se cierra
// deslizándola; en escritorio es un panel a la derecha. Usa <dialog>, así el foco queda dentro
// y Escape lo cierra.

import { el, icon, reducedMotion } from "./dom.js";
import { Scope } from "../store.js";

const dialog = () => document.getElementById("sheet");
let scope = null;
let returnFocus = null;

/** openSheet({ title, subtitle, build(content, scope) }) */
export function openSheet({ title, subtitle = "", build }) {
  const dlg = dialog();
  if (dlg.open) finish(dlg);
  scope = new Scope();
  returnFocus = document.activeElement;

  const subtitleEl = el("p", {}, subtitle);
  const content = el("div", { class: "content" });
  const head = el("div", { class: "head" },
    el("div", { class: "text" }, el("h2", { id: "sheet-title" }, title), subtitleEl),
    el("button", { class: "icon-btn ghost", type: "button", "aria-label": "Cerrar", onclick: () => closeSheet() }, icon("close")),
  );
  const grab = el("div", { class: "grab", "aria-hidden": "true" });
  dlg.replaceChildren(grab, head, content);
  build(content, scope, { setSubtitle: (t) => { subtitleEl.textContent = t; } });

  dlg.classList.remove("closing");
  dlg.style.transform = "";
  dlg.showModal();
  head.querySelector("button").focus({ preventScroll: true });
  enableSwipe(dlg, [grab, head]);
}

/** immediate: cierra sin animación (al cambiar de pantalla, el fundido de la vista ya lo cubre). */
export function closeSheet({ immediate = false } = {}) {
  const dlg = dialog();
  if (!dlg.open) return;
  if (immediate || reducedMotion()) return finish(dlg);
  dlg.classList.add("closing");
  dlg.addEventListener("animationend", () => finish(dlg), { once: true });
}

function finish(dlg) {
  dlg.classList.remove("closing");
  dlg.style.transform = "";
  if (dlg.open) dlg.close();
  scope?.dispose();
  scope = null;
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
}

/** Deslizar hacia abajo desde la manija o el título cierra la hoja (solo en modo hoja). */
function enableSwipe(dlg, handles) {
  for (const h of handles) {
    h.onpointerdown = (e) => {
      if (window.matchMedia("(min-width: 1024px)").matches || e.target.closest("button")) return;
      const y0 = e.clientY;
      const t0 = performance.now();
      h.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dy = Math.max(0, ev.clientY - y0);
        dlg.style.transition = "none";
        dlg.style.transform = `translateY(${dy}px)`;
      };
      const up = (ev) => {
        h.removeEventListener("pointermove", move);
        const dy = ev.clientY - y0;
        const speed = dy / (performance.now() - t0);
        dlg.style.transition = "";
        if (dy > 120 || speed > 0.6) {
          dlg.style.transform = "";
          closeSheet();
        } else {
          dlg.style.transition = "transform 240ms cubic-bezier(.22,1,.36,1)";
          dlg.style.transform = "";
        }
      };
      h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", up, { once: true });
      h.addEventListener("pointercancel", up, { once: true });
    };
  }
}

// Escape y toque en el fondo cierran con animación.
export function initSheet() {
  const dlg = dialog();
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeSheet();
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) closeSheet();
  });
}
