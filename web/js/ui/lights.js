// Controles de iluminación: tarjeta rápida y panel avanzado (brillo y temperatura de color).
// Cada control aparece solo si el dispositivo anuncia esa capacidad.

import { el, icon } from "./dom.js";
import { createSlider } from "./slider.js";
import { openSheet } from "./sheet.js";
import { store, viewOf, canAct, targetOf } from "../store.js";
import { cap, canRead, canWrite, isPlanOnly, lightRgb, lightLevel, lightStateText, kelvinRgb, TONE_LABEL } from "../model.js";
import { toggleLight, channel } from "../commands.js";

const live = (dev) => store.devices.get(dev.id) || dev;
export const hasAdvancedLight = (dev) => canWrite(dev, "brightness") || canRead(dev, "colorTemperature");

/** Qué se muestra en el control de brillo: lo que el usuario fija, o lo confirmado. */
function shownLevel(dev, st) {
  const t = targetOf(dev.id, "level");
  if (typeof t === "number") return t;
  return st.on ? st.level ?? 0 : 0;
}

function paintLight(node, dev, st, level) {
  const on = level > 0 || Boolean(st.on);
  node.dataset.on = String(on);
  node.style.setProperty("--c", lightRgb(dev, st));
  node.style.setProperty("--lvl", String(lightLevel(dev, { ...st, on, level: typeof st.level === "number" ? level : undefined })));
}

export function LightControl(dev, scope) {
  const writable = canWrite(dev, "onOff");
  const stateText = el("span", { class: "state" });
  const bulb = el("span", { class: "bulb", "aria-hidden": "true" }, icon("bulb"));
  const text = el("span", { class: "text" }, el("span", { class: "name" }, dev.name), stateText);
  const head = writable
    ? el("button", { class: "lamp-btn", type: "button", onclick: () => toggleLight(live(dev)) }, bulb, text, el("span", { class: "toggle", "aria-hidden": "true" }))
    : el("div", { class: "lamp-btn" }, bulb, text, isPlanOnly(dev)
      ? el("span", { class: "chip warn", title: "Solo está ubicada en el plano: todavía no se conocen sus joins" }, icon("alert"), "Sin probar")
      : el("span", { class: "chip" }, icon("lock"), "Solo lectura"));
  const card = el("article", { class: "card light", "aria-label": dev.name }, el("div", { class: "card-head" }, head));

  let slider = null;
  let meter = null;
  if (canWrite(dev, "brightness")) {
    slider = createSlider({
      label: `Intensidad de ${dev.name}`,
      className: "light-level",
      iconName: "sun",
      onInput: (v) => {
        paintLight(card, dev, live(dev).state, v);
        channel(dev, "level").push(v);
      },
    });
    card.append(slider.el);
  } else if (canRead(dev, "brightness")) {
    // Nivel que informa la casa, sin control: el sistema no permite fijarlo desde aquí.
    meter = el("i");
    card.append(el("div", { class: "row level-row" }, el("div", { class: "meter", style: { flex: "1" }, "aria-hidden": "true" }, meter)));
  }

  if (hasAdvancedLight(dev)) {
    card.append(el("div", { class: "row end" },
      el("button", { class: "btn quiet", type: "button", onclick: () => LightDetail(live(dev)) }, icon("sliders", "sm"), "Ajustar")));
  }

  function update() {
    const d = live(dev);
    const v = viewOf(d);
    const level = shownLevel(d, v.state);
    paintLight(card, d, v.state, slider?.dragging ? slider.value : level);
    card.dataset.pending = String(v.pending);
    card.dataset.stale = String(v.stale);
    stateText.replaceChildren(v.pending ? el("span", { class: "spinner" }) : "", v.stale && !v.pending ? "Último estado conocido · " : "", lightStateText(d, v));
    if (writable) {
      head.disabled = !canAct();
      if (canRead(d, "onOff")) head.setAttribute("aria-pressed", String(Boolean(v.state.on)));
      head.setAttribute("aria-label", `${d.name}: ${lightStateText(d, v)}. ${v.state.on ? "Toca para apagar" : "Toca para encender"}`);
    }
    if (slider) {
      slider.setValue(level);
      slider.setConfirmed(v.confirmed.on ? v.confirmed.level : 0);
      slider.setDisabled(!canAct());
    }
    if (meter) {
      meter.style.width = `${v.state.on ? v.state.level ?? 0 : 0}%`;
      meter.closest(".level-row").hidden = !v.state.on; // apagada, el texto ya lo dice
    }
  }
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return card;
}

/** Panel avanzado: brillo grande y preciso, y temperatura de color si existe. */
export function LightDetail(dev) {
  const sub = [TONE_LABEL[dev.tone] && !canRead(dev, "colorTemperature") ? TONE_LABEL[dev.tone] : "", dev.room].filter(Boolean).join(" · ");
  openSheet({
    title: dev.name,
    subtitle: sub,
    build(content, scope) {
      const wrap = el("article", { class: "light sheet-light" });
      content.append(wrap);
      const updaters = [];

      // Encendido
      if (canWrite(dev, "onOff")) {
        const btn = el("button", { class: "btn primary", type: "button", onclick: () => toggleLight(live(dev)) });
        wrap.append(el("div", { class: "group" }, btn));
        updaters.push((v) => {
          btn.disabled = !canAct();
          btn.replaceChildren(icon("power", "sm"), v.state.on ? "Apagar" : "Encender");
          if (canRead(dev, "onOff")) btn.setAttribute("aria-pressed", String(Boolean(v.state.on)));
        });
      }

      // Brillo
      if (canRead(dev, "brightness")) {
        const value = el("span", { class: "v num" });
        const note = el("span", { class: "k" });
        const readout = el("div", { class: "readout" }, value, note);
        const group = el("section", { class: "group" }, el("h3", {}, "Intensidad"));
        if (canWrite(dev, "brightness")) {
          const s = createSlider({
            label: `Intensidad de ${dev.name}`,
            orientation: "v",
            className: "light-level",
            iconName: "sun",
            onInput: (v) => {
              value.replaceChildren(String(v), el("small", {}, "%"));
              channel(dev, "level").push(v);
            },
          });
          const stepper = el("div", { class: "stepper" },
            el("button", { type: "button", "aria-label": "Bajar 1 %", onclick: () => s.nudge(-1) }, "−"),
            el("button", { type: "button", "aria-label": "Subir 1 %", onclick: () => s.nudge(1) }, "+"));
          readout.append(stepper);
          group.append(el("div", { class: "big-control" }, s.el, readout));
          updaters.push((v) => {
            const lvl = shownLevel(dev, v.state);
            s.setValue(lvl);
            s.setConfirmed(v.confirmed.on ? v.confirmed.level : 0);
            s.setDisabled(!canAct());
            stepper.querySelectorAll("button").forEach((b) => { b.disabled = !canAct(); });
            const shown = s.dragging ? s.value : lvl;
            value.replaceChildren(String(shown), el("small", {}, "%"));
            const conf = v.confirmed.on ? v.confirmed.level ?? 0 : 0;
            note.textContent = Math.abs(conf - shown) > 1 ? `Enviando… la casa indica ${conf} %` : "Confirmado por la casa";
          });
        } else {
          group.append(el("div", { class: "big-control" }, readout));
          updaters.push((v) => {
            value.replaceChildren(String(v.state.on ? v.state.level ?? 0 : 0), el("small", {}, "%"));
            note.textContent = "Nivel informado por la casa. Este dimmer no se puede ajustar desde aquí.";
          });
        }
        wrap.append(group);
      }

      // Temperatura de color
      const cct = cap(dev, "colorTemperature");
      if (cct) {
        const value = el("span", { class: "num", style: { fontWeight: "650" } });
        const group = el("section", { class: "group" }, el("h3", {}, "Temperatura de color"));
        const row = el("div", { class: "row", style: { justifyContent: "space-between", marginBottom: "12px" } },
          el("span", { class: "chip" }, "Cálida"), value, el("span", { class: "chip" }, "Fría"));
        group.append(row);
        if (cct.write) {
          const s = createSlider({
            label: `Temperatura de color de ${dev.name}`,
            min: cct.min, max: cct.max, step: 50,
            className: "cct",
            format: (k) => `${k.toLocaleString("es-CO")} K`,
            onInput: (k) => {
              value.textContent = `${k.toLocaleString("es-CO")} K`;
              channel(dev, "cct").push(k);
            },
          });
          s.el.querySelector(".lbl").style.display = "none";
          const presets = el("div", { class: "row", style: { flexWrap: "wrap", marginTop: "12px" } });
          for (const k of [2700, 3000, 4000, 5000, 6500].filter((k) => k >= cct.min && k <= cct.max)) {
            presets.append(el("button", {
              class: "btn quiet", type: "button", onclick: () => s.nudge(k - s.value),
              style: { minHeight: "36px", padding: "0 14px", gap: "6px" },
            }, el("i", { style: { width: "10px", height: "10px", borderRadius: "50%", background: `rgb(${kelvinRgb(k)})`, boxShadow: "inset 0 0 0 1px rgba(0,0,0,.15)" } }), `${k} K`));
          }
          group.append(s.el, presets);
          updaters.push((v) => {
            const t = targetOf(dev.id, "cct");
            const k = typeof t === "number" ? t : v.state.cct;
            s.setValue(k);
            s.setConfirmed(v.confirmed.cct);
            s.setDisabled(!canAct());
            presets.querySelectorAll("button").forEach((b) => { b.disabled = !canAct(); });
            if (!s.dragging) value.textContent = `${k.toLocaleString("es-CO")} K`;
          });
        } else {
          updaters.push((v) => { value.textContent = `${v.state.cct.toLocaleString("es-CO")} K`; });
          group.append(el("p", { class: "note" }, "Temperatura informada por la casa."));
        }
        wrap.append(group);
      }

      const update = () => {
        const v = viewOf(live(dev));
        paintLight(wrap, live(dev), v.state, shownLevel(dev, v.state));
        updaters.forEach((fn) => fn(v));
      };
      scope.watch(dev.id, update);
      scope.watch("link", update);
      update();
    },
  });
}
