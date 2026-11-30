// Piezas del sistema de sonido y TV (ver sound.js): encendido, silencio, fuentes y control remoto.
// Cada parte del control (cruceta, teclas, canal, teclado) aparece solo si el equipo la tiene.

import { el, icon } from "./dom.js";
import { store, canAct } from "../store.js";
import { cap, canRead, canWrite } from "../model.js";
import { tvPower, tvKey, tvDigit, tvChannel, toggleMute, stepVolume, selectSource } from "../commands.js";

const live = (dev) => store.devices.get(dev.id) || dev;
const KEY_LABEL = {
  up: "Arriba", down: "Abajo", left: "Izquierda", right: "Derecha", ok: "OK", back: "Atrás", home: "Inicio",
  menu: "Menú", info: "Información", guide: "Guía", exit: "Salir", play: "Reproducir", pause: "Pausa",
  rewind: "Retroceder", forward: "Adelantar",
};
const KEY_ICON = { back: "back", home: "home", menu: "menu", info: "info", guide: "guide", exit: "exit", play: "play", pause: "pause", rewind: "rewind", forward: "forward" };

/** Un toque que se siente: vibración breve donde exista y un destello visual. */
function press(btn, action) {
  return () => {
    if (!canAct()) return;
    navigator.vibrate?.(8);
    btn.classList.add("pressed");
    clearTimeout(btn.pressTimer);
    btn.pressTimer = setTimeout(() => btn.classList.remove("pressed"), 160); // solo un destello
    action();
  };
}

/**
 * Mantener hundido: da un paso al tocar y, si se sigue sosteniendo, lo repite hasta soltar (volumen).
 * Cada repetición espera a que la anterior termine, así no se amontonan órdenes en el puente.
 */
export function holdRepeat(btn, run, { delay = 420, every = 90 } = {}) {
  let timer = null;
  let held = false;
  const stop = () => { held = false; clearTimeout(timer); };
  const loop = async () => {
    if (!held) return;
    await run();
    if (held) timer = setTimeout(loop, every);
  };
  btn.addEventListener("pointerdown", (e) => {
    if (e.button || btn.disabled) return;
    held = true;
    btn.setPointerCapture?.(e.pointerId);
    navigator.vibrate?.(6);
    run();
    timer = setTimeout(loop, delay);
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((t) => btn.addEventListener(t, stop));
  btn.addEventListener("contextmenu", (e) => e.preventDefault()); // el toque largo no abre el menú del navegador
  btn.addEventListener("click", (e) => { if (e.detail === 0 && !btn.disabled) run(); }); // teclado: un paso por pulsación
}

function key(dev, name, { cls = "", label = null, iconName = null } = {}) {
  const btn = el("button", { type: "button", class: `rk ${cls}`.trim(), "aria-label": `${KEY_LABEL[name] || name} · ${dev.name}` });
  btn.append(iconName ? icon(iconName) : el("span", {}, label ?? KEY_LABEL[name]));
  btn.addEventListener("click", press(btn, () => tvKey(live(dev), name)));
  return btn;
}

/** Encendido: un botón que alterna si el equipo informa su estado, o Encender y Apagar si no. */
export function PowerButtons(dev) {
  const onOff = cap(dev, "onOff");
  if (!onOff?.write) return { el: null, inline: false, update() {} };
  if (onOff.read) {
    const btn = el("button", { type: "button", class: "power" }, icon("power"));
    btn.addEventListener("click", () => tvPower(live(dev)));
    return {
      el: btn,
      inline: true,
      update(v) {
        btn.disabled = !canAct();
        btn.setAttribute("aria-pressed", String(Boolean(v.state.on)));
        btn.dataset.pending = String(v.pending);
        btn.setAttribute("aria-label", v.state.on ? `Apagar ${dev.name}` : `Encender ${dev.name}`);
      },
    };
  }
  const on = el("button", { type: "button", class: "btn sm", onclick: () => tvPower(live(dev), "on") }, icon("power", "sm"), "Encender");
  const off = el("button", { type: "button", class: "btn sm", onclick: () => tvPower(live(dev), "off") }, "Apagar");
  return {
    el: el("div", { class: "row power-row" }, on, off),
    inline: false,
    update() { on.disabled = off.disabled = !canAct(); },
  };
}

/** Silencio como botón redondo. */
export function MuteButton(dev) {
  if (!canWrite(dev, "mute")) return { el: null, update() {} };
  const btn = el("button", { type: "button", class: "icon-btn", onclick: () => toggleMute(live(dev)) });
  return {
    el: btn,
    update(v) {
      btn.disabled = !canAct();
      btn.replaceChildren(icon(v.state.muted ? "mute" : "volume"));
      btn.setAttribute("aria-label", v.state.muted ? `Activar sonido · ${dev.name}` : `Silenciar · ${dev.name}`);
      if (canRead(dev, "mute")) btn.setAttribute("aria-pressed", String(Boolean(v.state.muted)));
    },
  };
}

/** Fuentes (Apple TV, PS5, TV, placa multimedia…). Siempre a la vista para cambiar con un toque. */
export function SourceChips(dev) {
  const sources = cap(dev, "sourceSelection");
  if (!sources) return { el: null, update() {} };
  const buttons = sources.options.map((o) => el("button", { type: "button", class: "source-chip", onclick: () => selectSource(live(dev), o.id) },
    o.remote ? icon("tv", "sm") : null, o.name));
  return {
    el: el("div", { class: "source-chips", role: "group", "aria-label": `Fuente de ${dev.name}` }, ...buttons),
    update(v) {
      buttons.forEach((b, i) => {
        const ready = sources.options[i].write !== false; // sin join todavía: se ve, pero no se puede elegir
        b.disabled = !canAct() || !ready;
        b.title = ready ? "" : "Todavía no está conectada";
        if (sources.read) b.setAttribute("aria-pressed", String(v.state.source === sources.options[i].id));
      });
    },
  };
}

/** ¿Este equipo tiene teclas de control? */
const hasRemoteKeys = (dev) => Boolean(cap(dev, "remoteKeys") || cap(dev, "keypad") || cap(dev, "channel")?.write);

/** ¿Mostrar el control remoto? Sin fuentes, siempre; con fuentes, según la fuente activa ("remote": true). */
export function wantsRemote(dev, st) {
  if (!hasRemoteKeys(dev)) return false;
  const sources = cap(dev, "sourceSelection");
  if (!sources) return true;
  const active = sources.options.find((o) => o.id === st.source);
  if (!sources.read || !active) return sources.options.some((o) => o.remote); // sin saber cuál está activa
  return active.remote;
}

/** Teclas del control remoto: cruceta, atrás/inicio/menú, canal, reproducción y teclado numérico. */
export function RemoteKeys(dev, { withVolumeSteps = false } = {}) {
  if (!hasRemoteKeys(dev)) return null;
  const keys = cap(dev, "remoteKeys")?.keys || [];
  const has = (k) => keys.includes(k);
  const parts = [];

  if (["up", "down", "left", "right", "ok"].some(has)) {
    parts.push(el("div", { class: "dpad", role: "group", "aria-label": "Navegación", dataset: { part: "nav" } },
      has("up") ? key(dev, "up", { cls: "d-up", iconName: "up" }) : null,
      has("left") ? key(dev, "left", { cls: "d-left", iconName: "back" }) : null,
      has("ok") ? key(dev, "ok", { cls: "d-ok", label: "OK" }) : null,
      has("right") ? key(dev, "right", { cls: "d-right", iconName: "chevron" }) : null,
      has("down") ? key(dev, "down", { cls: "d-down", iconName: "down" }) : null));
  }
  const nav = ["back", "home", "menu", "guide", "info", "exit"].filter(has);
  if (nav.length) parts.push(el("div", { class: "rk-row", dataset: { part: "nav" } }, ...nav.map((k) => key(dev, k, { iconName: KEY_ICON[k] }))));

  const rockers = [];
  if (withVolumeSteps && cap(dev, "volume")?.step) {
    const up = el("button", { type: "button", class: "rk", "aria-label": `Subir volumen · ${dev.name}` }, icon("up"));
    const down = el("button", { type: "button", class: "rk", "aria-label": `Bajar volumen · ${dev.name}` }, icon("down"));
    up.addEventListener("click", press(up, () => stepVolume(live(dev), true)));
    down.addEventListener("click", press(down, () => stepVolume(live(dev), false)));
    rockers.push(el("div", { class: "rocker" }, up, el("span", { class: "rocker-label" }, "VOL"), down));
  }
  if (cap(dev, "channel")?.write) {
    const up = el("button", { type: "button", class: "rk", "aria-label": `Canal siguiente · ${dev.name}` }, icon("up"));
    const down = el("button", { type: "button", class: "rk", "aria-label": `Canal anterior · ${dev.name}` }, icon("down"));
    up.addEventListener("click", press(up, () => tvChannel(live(dev), true)));
    down.addEventListener("click", press(down, () => tvChannel(live(dev), false)));
    rockers.push(el("div", { class: "rocker" }, up, el("span", { class: "rocker-label" }, "CH"), down));
  }
  if (rockers.length) parts.push(el("div", { class: "rockers", dataset: { part: "nav" } }, ...rockers));

  const playback = ["rewind", "play", "pause", "forward"].filter(has);
  if (playback.length) parts.push(el("div", { class: "rk-row", dataset: { part: "play" } }, ...playback.map((k) => key(dev, k, { iconName: KEY_ICON[k] }))));

  if (cap(dev, "keypad")) {
    const pad = el("div", { class: "keypad", hidden: true });
    for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, null]) {
      if (d === null) { pad.append(el("span")); continue; }
      const b = el("button", { type: "button", class: "rk num", "aria-label": `${d} · ${dev.name}` }, String(d));
      b.addEventListener("click", press(b, () => tvDigit(live(dev), d)));
      pad.append(b);
    }
    const toggle = el("button", { type: "button", class: "btn quiet", "aria-expanded": "false" }, icon("keypad", "sm"), "Teclado numérico");
    toggle.addEventListener("click", () => {
      pad.hidden = !pad.hidden;
      toggle.setAttribute("aria-expanded", String(!pad.hidden));
    });
    parts.push(el("div", { class: "keypad-wrap", dataset: { part: "keys" } }, toggle, pad));
  }
  if (!parts.length) return null;
  const node = el("div", { class: "remote", role: "group", "aria-label": `Control remoto · ${dev.name}` }, ...parts);
  return { el: node, update() { node.querySelectorAll(".rk").forEach((b) => { b.disabled = !canAct(); }); } };
}
