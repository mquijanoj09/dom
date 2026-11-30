// Panel de sonido: un solo lugar para el sonido de un cuarto.
//
// En la casa el sonido sale por los parlantes: la TV, el PS5 y la música del Apple TV suenan por ahí.
// Por eso el panel muestra siempre el encendido, el silencio, el volumen y las fuentes. Cuando la
// fuente activa necesita control (por ejemplo la TV, marcada con "remote": true), aparece el control
// remoto debajo. Lo que suena (canción, artista) se muestra solo si la casa lo envía.

import { el, icon } from "./dom.js";
import { store, viewOf } from "../store.js";
import { cap, audioStateText, tvStateText } from "../model.js";
import { volumeControl, nowPlaying, Transport } from "./audio.js";
import { PowerButtons, MuteButton, SourceChips, RemoteKeys, wantsRemote } from "./tv.js";
import { MediaPanel, isMediaZone } from "./media.js";

const live = (dev) => store.devices.get(dev.id) || dev;
const stateText = (dev, v) => (dev.type === "tv" ? tvStateText(dev, v) : audioStateText(dev, v));

export function SoundPanel(dev, scope) {
  // Zona con medios (DirecTV, placa, Smart TV...): el panel de pestañas, como el de la casa.
  if (isMediaZone(dev)) return MediaPanel(dev, scope);
  const state = el("span", { class: "state" });
  const power = PowerButtons(dev);
  const mute = MuteButton(dev);
  const sources = SourceChips(dev);
  const volume = volumeControl(dev);
  const meta = cap(dev, "metadata") ? nowPlaying(dev) : null;
  const transport = Transport(dev);
  // El volumen ya está arriba (deslizador o + / −), así que el control remoto no lo repite.
  const remote = RemoteKeys(dev);
  const remoteBox = remote ? el("div", { class: "remote-box" }, el("p", { class: "eyebrow" }, "Control remoto"), remote.el) : null;

  const panel = el("article", { class: "card sound-panel", "aria-label": `Sonido · ${dev.name}` },
    el("div", { class: "card-head" },
      el("span", { class: "bulb sound-glyph", "aria-hidden": "true" }, icon("speaker")),
      el("div", { class: "text" }, el("span", { class: "name" }, dev.name), state),
      dev.verified === false ? el("span", { class: "chip warn", title: "Estos joins todavía no se han probado en la casa" }, icon("alert"), "Sin probar") : null,
      mute.el,
      power.inline ? power.el : null),
    power.inline ? null : power.el,
    volume ? el("div", { class: "sound-volume" }, volume.el) : null,
    sources.el ? el("div", { class: "sound-sources" }, el("p", { class: "eyebrow" }, "Fuente"), sources.el) : null,
    meta?.el,
    transport?.el,
    remoteBox);

  const update = () => {
    const d = live(dev);
    const v = viewOf(d);
    const st = v.state;
    panel.dataset.on = String(Boolean(st.on));
    panel.dataset.stale = String(v.stale);
    state.replaceChildren(v.pending ? el("span", { class: "spinner" }) : "", v.stale && !v.pending ? "Último estado conocido · " : "", stateText(d, v));
    power.update(v);
    mute.update(v);
    sources.update(v);
    volume?.update(v);
    transport?.update(v);
    if (meta) {
      meta.update(v);
      meta.el.hidden = !st.title; // sin canción conocida no hay nada que mostrar
    }
    if (remoteBox) {
      remoteBox.hidden = !wantsRemote(d, st);
      remote.update(v);
    }
  };
  scope.watch(dev.id, update);
  scope.watch("link", update);
  update();
  return panel;
}
