// Piezas de sonido que comparten las zonas de audio y los televisores (ver sound.js):
// volumen, lo que está sonando y los botones de reproducción.
// Canción, artista y álbum se muestran únicamente si la casa los envía.

import { el, icon } from "./dom.js";
import { createSlider } from "./slider.js";
import { store, viewOf, canAct, targetOf } from "../store.js";
import { cap, canRead, sourceName } from "../model.js";
import { stepVolume, playback, channel } from "../commands.js";
import { holdRepeat } from "./tv.js";

const live = (dev) => store.devices.get(dev.id) || dev;
const isOn = (dev, st) => (canRead(dev, "onOff") ? Boolean(st.on) : true);

/** Volumen: deslizador si se puede fijar un valor exacto; si no, botones de paso. Lo usan audio y TV. */
export function volumeControl(dev, { vertical = false } = {}) {
  const vol = cap(dev, "volume");
  if (!vol) return null;
  if (vol.write) {
    const s = createSlider({
      label: `Volumen de ${dev.name}`,
      orientation: vertical ? "v" : "h",
      className: "volume",
      iconName: "volume",
      onInput: (v) => channel(dev, "volume").push(v),
    });
    return {
      el: s.el,
      update(v) {
        const t = targetOf(dev.id, "volume");
        s.setValue(typeof t === "number" ? t : v.state.volume ?? 0);
        s.setConfirmed(v.confirmed.volume);
        s.setDisabled(!canAct());
        s.el.dataset.muted = String(Boolean(v.state.muted));
      },
    };
  }
  // Solo subir y bajar: el nivel (si se conoce) se muestra, pero se cambia por pasos.
  const meter = el("i");
  const label = el("span", { class: "num", style: { fontSize: "var(--t-xs)", color: "var(--ink-3)" } });
  const down = el("button", { class: "btn quiet", type: "button", "aria-label": `Bajar volumen de ${dev.name}` }, "−");
  const up = el("button", { class: "btn quiet", type: "button", "aria-label": `Subir volumen de ${dev.name}` }, "+");
  holdRepeat(down, () => stepVolume(live(dev), false));
  holdRepeat(up, () => stepVolume(live(dev), true));
  const mid = vol.read
    ? el("div", { style: { display: "grid", gap: "6px" } }, el("div", { class: "meter", "aria-hidden": "true" }, meter), label)
    : el("span", { class: "note", style: { textAlign: "center" } }, "Volumen");
  return {
    el: el("div", { class: "vol-step" }, down, mid, up),
    update(v) {
      down.disabled = up.disabled = !canAct();
      if (vol.read) {
        meter.style.width = `${v.state.volume ?? 0}%`;
        label.textContent = `Volumen ${v.state.volume ?? 0} %`;
      }
    },
  };
}

/** Lo que está sonando. Solo se muestra cuando la casa envía al menos el título. */
export function nowPlaying(dev) {
  const meta = cap(dev, "metadata");
  const title = el("span", { class: "t" });
  const sub = el("span", { class: "a" });
  const eq = el("span", { class: "eq", "aria-hidden": "true" }, el("i"), el("i"), el("i"));
  const box = el("div", { class: "now" }, el("span", { class: "art", "aria-hidden": "true" }, icon("music", "lg")), el("div", {}, title, sub));
  return {
    el: box,
    update(v) {
      const st = v.state;
      const src = sourceName(dev, st);
      const on = isOn(dev, st);
      const hasTitle = meta && st.title;
      title.replaceChildren(on && !st.muted && hasTitle ? eq : "", hasTitle ? ` ${st.title}` : src || (on ? "Encendido" : "Apagado"));
      const line = hasTitle ? [st.artist, st.album].filter(Boolean).join(" · ") : "";
      sub.textContent = line || (hasTitle ? src : on ? (src ? "Fuente seleccionada" : "Sin información de lo que suena") : "Toca encender para escuchar");
    },
  };
}

/** Anterior, reproducir, pausa, siguiente: solo los que la zona anuncia. */
export function Transport(dev) {
  const play = cap(dev, "playback");
  if (!play) return null;
  const map = { previous: ["previous", "Anterior"], play: ["play", "Reproducir"], pause: ["pause", "Pausa"], next: ["next", "Siguiente"] };
  const order = ["previous", "play", "pause", "next"].filter((a) => play.actions.includes(a));
  const buttons = order.map((a) => el("button", {
    type: "button", class: a === "play" ? "play" : null, "aria-label": `${map[a][1]} · ${dev.name}`, onclick: () => playback(live(dev), a),
  }, icon(map[a][0])));
  return { el: el("div", { class: "transport" }, ...buttons), update() { buttons.forEach((b) => { b.disabled = !canAct(); }); } };
}
