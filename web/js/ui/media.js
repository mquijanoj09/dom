// Panel de medios de un cuarto, como el del panel antiguo de la casa:
//
//   arriba   pestañas con los medios (DirecTV, Placa multimedia, Smart TV, Apple TV, Radio...)
//   centro   el control del medio elegido (el control remoto de su equipo o sus propios botones)
//   abajo    el volumen del cuarto, siempre a la mano: el sonido sale por el medio que esté activo
//
// Elegir un medio pulsa el mismo botón del panel antiguo, y el programa de la casa hace el resto:
// prende la TV y el equipo, cambia la entrada y lleva el audio del cuarto a ese medio.
// Se usa cuando las fuentes de la zona de sonido traen 'device' (equipo con control) o 'controls'.

import { el, icon } from "./dom.js";
import { store, viewOf, canAct } from "../store.js";
import { cap, canRead } from "../model.js";
import { selectSource, mediaControl, soundMode, toggleMute, stepVolume, mediaOff } from "../commands.js";
import { RemoteKeys, holdRepeat } from "./tv.js";

const live = (dev) => store.devices.get(dev.id) || dev;

/** ¿Las fuentes de esta zona son medios con control propio? */
export const isMediaZone = (dev) => (cap(dev, "sourceSelection")?.options || []).some((o) => o.device || o.controls);

/** Ids de los equipos (TV, DirecTV...) que ya se manejan dentro de un panel de medios. */
export function mediaDevicesOf(devices) {
  const ids = new Set();
  for (const d of devices) {
    for (const o of cap(d, "sourceSelection")?.options || []) if (o.device) ids.add(o.device);
  }
  return ids;
}

const MEDIA_ICON = [
  [/directv/i, "satellite"], [/placa|multimedia/i, "plate"], [/apple/i, "box"], [/radio|fm|am\b/i, "radio"],
  [/xbox|wii|ps\d|play/i, "game"], [/blu/i, "disc"], [/tv/i, "tv"],
];
const mediaIcon = (name) => MEDIA_ICON.find(([re]) => re.test(name))?.[1] || "music";

/** Contenido del medio: el control de su equipo, sus botones o una nota. */
function Stage(dev, option, scope) {
  const parts = [];
  const updates = [];
  if (option.device) {
    const tv = store.devices.get(option.device);
    if (tv) {
      // Sin botones de encender: tocar la pestaña ya prende el equipo, y Apagar (arriba) apaga todo.
      const remote = RemoteKeys(tv);
      if (remote) {
        // Como el panel antiguo: Navegar, Reproducir y Teclado, cada uno por separado (el control entero es muy largo).
        const views = [["nav", "Navegar"], ["play", "Reproducir"], ["keys", "Teclado"]]
          .filter(([k]) => remote.el.querySelector(`[data-part="${k}"]`));
        if (views.length > 1) {
          const pad = remote.el.querySelector(".keypad");
          const segs = views.map(([k, label]) => el("button", { type: "button", role: "tab", onclick: () => pick(k) }, label));
          const pick = (k) => {
            remote.el.dataset.view = k;
            segs.forEach((b, i) => b.setAttribute("aria-selected", String(views[i][0] === k)));
            if (pad) pad.hidden = k !== "keys";
          };
          parts.push(el("div", { class: "remote-views", role: "tablist", "aria-label": `Control de ${tv.name}` }, ...segs));
          pick(views[0][0]);
        }
        parts.push(remote.el);
      }
      const update = () => remote?.update(viewOf(live(tv)));
      scope.watch(tv.id, update);
      updates.push(update);
    }
  }
  if (option.controls?.length) {
    const buttons = option.controls.map((c) => el("button", {
      type: "button", class: "source-chip", onclick: () => mediaControl(live(dev), option.id, c.id),
    }, c.name));
    parts.push(el("div", { class: "media-controls", role: "group", "aria-label": `Botones de ${option.name}` }, ...buttons));
    updates.push(() => {
      const st = viewOf(live(dev)).state;
      buttons.forEach((b, i) => {
        b.disabled = !canAct();
        if (option.controls[i].read) b.setAttribute("aria-pressed", String((st.controls || []).includes(option.controls[i].id)));
      });
    });
  }
  if (!parts.length) {
    parts.push(el("p", { class: "media-note" }, icon(mediaIcon(option.name)),
      el("span", {}, `${option.name} suena por los parlantes del cuarto. Para navegar, usa su propio control.`)));
  }
  const node = el("div", { class: "media-stage", role: "tabpanel", "aria-label": option.name }, ...parts);
  return { el: node, update: () => updates.forEach((u) => u()) };
}

/** Volumen del cuarto: silencio, bajar y subir. Fijo abajo del panel. */
function VolumeBar(dev) {
  const vol = cap(dev, "volume");
  const mute = canWritable(dev, "mute")
    ? el("button", { type: "button", class: "vb-btn", onclick: () => toggleMute(live(dev)) }, icon("mute"))
    : null;
  const down = vol?.step ? el("button", { type: "button", class: "vb-btn", "aria-label": `Bajar volumen · ${dev.name}` }, icon("minus")) : null;
  const up = vol?.step ? el("button", { type: "button", class: "vb-btn", "aria-label": `Subir volumen · ${dev.name}` }, icon("plus")) : null;
  // Mantener hundido sigue subiendo o bajando el volumen hasta soltar.
  if (down) holdRepeat(down, () => stepVolume(live(dev), false));
  if (up) holdRepeat(up, () => stepVolume(live(dev), true));
  const meter = el("i");
  const level = vol?.read ? el("div", { class: "vb-level" }, el("div", { class: "meter", "aria-hidden": "true" }, meter), el("span", { class: "num" })) : el("span", { class: "vb-label" }, "Volumen");
  if (!mute && !down && !up) return null;
  return {
    el: el("div", { class: "volume-bar", role: "group", "aria-label": `Volumen · ${dev.name}` }, mute, down, level, up),
    update(v) {
      [mute, down, up].forEach((b) => { if (b) b.disabled = !canAct(); });
      if (mute) {
        mute.replaceChildren(icon(v.state.muted ? "mute" : "volume"));
        mute.setAttribute("aria-label", v.state.muted ? `Activar sonido · ${dev.name}` : `Silenciar · ${dev.name}`);
        if (canRead(dev, "mute")) mute.setAttribute("aria-pressed", String(Boolean(v.state.muted)));
      }
      if (vol?.read) {
        meter.style.width = `${v.state.volume ?? 0}%`;
        level.lastChild.textContent = `${v.state.volume ?? 0} %`;
      }
    },
  };
}
const canWritable = (dev, name) => Boolean(cap(dev, name)?.write);

/** Modos de sonido del receptor, plegados: se usan poco. */
function Modes(dev) {
  const modes = cap(dev, "soundModes");
  if (!modes) return null;
  const buttons = modes.options.map((m) => el("button", { type: "button", class: "source-chip", onclick: () => soundMode(live(dev), m.id, m.name) }, m.name));
  return {
    el: el("details", { class: "media-modes" }, el("summary", {}, icon("sliders", "sm"), "Modo de sonido"), el("div", { class: "source-chips" }, ...buttons)),
    update() { buttons.forEach((b) => { b.disabled = !canAct(); }); },
  };
}

export function MediaPanel(dev, scope) {
  const options = cap(dev, "sourceSelection").options;
  const state = el("span", { class: "state" });
  // Medio a la vista: el activo según la casa; al tocar una pestaña se muestra de una vez, sin esperar.
  let shown = viewOf(live(dev)).state.source || options[0].id;
  let followed = viewOf(live(dev)).state.source || null;

  const tabs = options.map((o) => el("button", {
    type: "button", role: "tab", class: "media-tab", dataset: { id: o.id }, title: o.write ? "" : "Todavía no está conectado",
    onclick: () => {
      shown = o.id;
      renderStage();
      paintTabs();
      if (o.write) selectSource(live(dev), o.id);
    },
  }, icon(mediaIcon(o.name), "lg"), el("span", {}, o.name)));
  // Columnas según cuántos medios hay, para que ninguno quede solo en una fila: 4 → 4, 5 → 3 + 2, 7 → 4 + 3.
  const n = options.length;
  const cols = n <= 4 ? n : n === 5 || n === 6 ? 3 : 4;
  const tabRow = el("div", { class: "media-tabs", role: "tablist", "aria-label": `Medios · ${dev.name}`, style: { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } }, ...tabs);

  const stageBox = el("div", { class: "media-stage-box" });
  let stage = null;
  function renderStage() {
    const option = options.find((o) => o.id === shown) || options[0];
    // Los avisos de un medio que ya no está a la vista se ignoran (la vista del cuarto los suelta al salir).
    const own = { watch: (key, fn) => scope.watch(key, () => { if (stage?.owner === own) fn(); }) };
    stage = Stage(dev, option, own);
    stage.owner = own;
    stageBox.replaceChildren(stage.el);
    stage.update();
  }

  // Apagar: lo único que hace falta, porque cada medio se prende al tocar su pestaña.
  const off = cap(dev, "mediaOff")
    ? el("button", { type: "button", class: "btn sm media-off", onclick: () => mediaOff(live(dev)) }, icon("power", "sm"), "Apagar")
    : null;
  const volume = VolumeBar(dev);
  const modes = Modes(dev);
  const panel = el("article", { class: "card sound-panel media-panel", "aria-label": `Sonido y TV · ${dev.name}` },
    el("div", { class: "card-head" },
      el("span", { class: "bulb sound-glyph", "aria-hidden": "true" }, icon("speaker")),
      el("div", { class: "text" }, el("span", { class: "name" }, "Sonido y TV"), state),
      off),
    tabRow,
    stageBox,
    modes?.el,
    volume?.el);

  function paintTabs() {
    const st = viewOf(live(dev)).state;
    tabs.forEach((b, i) => {
      const o = options[i];
      b.setAttribute("aria-selected", String(o.id === shown));
      b.dataset.active = String(o.id === st.source); // prendido: el que suena según la casa (morado)
      b.disabled = !canAct() || !o.write;
    });
    if (off) off.disabled = !canAct() || !st.source;
  }

  const update = () => {
    const d = live(dev);
    const v = viewOf(d);
    const st = v.state;
    // Si la casa cambia de medio (desde otro panel o por voz), el panel lo sigue.
    if (st.source && st.source !== followed) {
      followed = st.source;
      if (shown !== st.source) {
        shown = st.source;
        renderStage();
      }
    }
    panel.dataset.on = String(Boolean(st.source)); // prendido = hay un medio activo
    const active = options.find((o) => o.id === st.source);
    state.replaceChildren(v.pending ? el("span", { class: "spinner" }) : "", active ? `Suena: ${active.name}` : "Apagado");
    paintTabs();
    stage?.update();
    volume?.update(v);
    modes?.update();
  };
  scope.watch(dev.id, update);
  scope.watch("link", update);
  renderStage();
  update();
  return panel;
}
