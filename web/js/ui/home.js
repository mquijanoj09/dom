// Inicio: identidad de la casa, accesos a los cuartos, ambientes, luces encendidas,
// controles de toda la casa y un resumen.

import { el, icon, activityRing } from "./dom.js";
import { store, viewOf, canAct, isPending } from "../store.js";
import { roomsOf, roomGroups, houseControlsOf, summarize, roomStatusText, activeKinds, roomIcon, greeting, shadeOpen, canRead, canWrite, sourceName, isSound, isPlanOnly } from "../model.js";
import { toggleLight, tvPower, houseLights, houseAudio, controllableLights } from "../commands.js";
import { StatusIndicator } from "./misc.js";
import { mediaDevicesOf } from "./media.js";
import { openSheet } from "./sheet.js";
import { RoomList } from "./shell.js";
import { CurtainControl, ShadeGroupControl } from "./curtains.js";
import { LightControl } from "./lights.js";
import { SoundPanel } from "./sound.js";

const view = (d) => viewOf(store.devices.get(d.id) || d);

/** Estado corto para el acceso rápido de un cuarto. */
function tileStatus(sum) {
  const parts = [];
  if (sum.lightsOn) parts.push(`${sum.lightsOn} ${sum.lightsOn === 1 ? "luz" : "luces"}`);
  if (sum.moving) parts.push("Cortina en movimiento");
  if (sum.audioOn) parts.push(sum.audioSource || "Sonido");
  // "Apagado" solo si de verdad no hay nada prendido (antes salía "Apagado · Blu-ray").
  if (!parts.length && sum.lightsKnown) parts.push("Apagado");
  // Nada informa su estado: al menos decir qué hay, en vez de "Sin dispositivos".
  if (!parts.length && sum.lights) parts.push(sum.lights === 1 ? "1 luz" : `${sum.lights} luces`);
  if (!parts.length && sum.shades) parts.push(sum.shades === 1 ? "1 cortina" : `${sum.shades} cortinas`);
  return parts.join(" · ") || "Sin dispositivos";
}

/** Acceso rápido a un cuarto: pequeño, y se ilumina según sus luces. */
export function RoomTile(room, scope, { onOpen = null, note = null } = {}) {
  const sub = el("span", { class: "sub" });
  const body = [
    el("span", { class: "glyph", "aria-hidden": "true" }, icon(roomIcon(room))),
    el("span", { class: "text" }, el("span", { class: "name" }, room.name), sub)];
  const tile = onOpen
    ? el("button", { class: "room-tile", type: "button", "aria-haspopup": "dialog", onclick: onOpen }, ...body)
    : el("a", { class: "room-tile", href: `#/room/${room.id}` }, ...body);
  const lights = room.devices.filter((d) => d.type === "light");
  const update = () => {
    const sum = summarize(room.devices, view);
    // Con dispositivos solo ubicados en el plano (sin joins) no hay estado que mostrar: "Sin conectar".
    const text = !room.devices.length ? "Sin dispositivos" : room.devices.every(isPlanOnly) ? "Sin conectar" : tileStatus(sum);
    const shown = note ? note(sum) : text;
    sub.textContent = shown;
    tile.setAttribute("aria-label", onOpen ? `${room.name}: ${shown}. Ver zonas` : `${room.name}: ${room.devices.length ? roomStatusText(sum) : text}. Abrir cuarto`);
    // Más luces encendidas (y con más nivel) = el acceso se ve más iluminado.
    const glow = lights.reduce((acc, d) => {
      const st = view(d).state;
      return acc + (st.on ? (typeof st.level === "number" ? Math.max(0.25, st.level / 100) : 1) : 0);
    }, 0) / Math.max(1, lights.length);
    tile.style.setProperty("--glow", glow.toFixed(2));
    tile.dataset.lit = String(sum.lightsOn > 0);
    tile.dataset.audio = String(sum.audioOn > 0);
    activityRing(tile, activeKinds(sum)); // borde del color de lo prendido; mitad y mitad si hay dos cosas
  };
  room.devices.forEach((d) => scope.watch(d.id, update));
  scope.watch("link", update);
  update();
  return tile;
}

function Stat(k, scope, compute, tone = "light") {
  const v = el("span", { class: "v num" });
  const sub = el("span", { class: "n" });
  const node = el("div", { class: `stat ${tone}` }, el("span", { class: "k" }, k), v, sub);
  const update = () => {
    const { value, unit = "", lit = false, note = "" } = compute();
    v.replaceChildren(String(value), unit ? el("small", {}, unit) : "");
    sub.textContent = note;
    sub.hidden = !note;
    node.classList.toggle("lit", lit);
  };
  scope.watch("*", update);
  scope.watch("link", update);
  update();
  return node;
}

/** Un grupo de "Encendido ahora" (luces o música) con su título, en una o dos filas que se desplazan de lado. */
function ActiveGroup({ kind, title, maxRows }) {
  const count = el("span", { class: "count" });
  const rows = Array.from({ length: maxRows }, () => el("div", { class: "active-row" }));
  const node = el("div", { class: `active-group ${kind}` },
    el("h3", { class: "active-title" }, el("i", { class: `cat-dot ${kind}` }), title, count),
    el("div", { class: "active-list" }, ...rows));
  return {
    node,
    set(chips) {
      node.hidden = chips.length === 0;
      count.textContent = String(chips.length);
      const per = Math.ceil(chips.length / maxRows) || 1;
      rows.forEach((row, i) => {
        row.replaceChildren(...chips.slice(i * per, (i + 1) * per));
        row.hidden = row.childElementCount === 0;
      });
    },
  };
}

/** Luces encendidas y música sonando, por separado, para apagarlas desde el inicio sin entrar al cuarto. */
function ActiveNow(rooms, scope) {
  const lights = ActiveGroup({ kind: "light", title: "Luces", maxRows: 2 });
  const sound = ActiveGroup({ kind: "audio", title: "Sonido", maxRows: 1 });
  const section = el("section", { class: "section", "aria-labelledby": "active-h" },
    el("div", { class: "section-head" }, el("h2", { id: "active-h" }, "Encendido ahora")), lights.node, sound.node);

  const KIND = {
    light: { cls: "", turnOff: toggleLight, word: "encendida" },
    audio: { cls: " audio-chip", turnOff: (d) => tvPower(d), word: "sonando", icon: "volume" },
    tv: { cls: " audio-chip", turnOff: (d) => tvPower(d), word: "sonando", icon: "volume" },
  };
  // Al tocar para apagar: el botón dice "Apagando…" con un indicador mientras la casa confirma, y cuando
  // se confirma muestra "Apagado" con un visto un momento antes de desaparecer. Así se sabe que funcionó.
  const done = new Map(); // id -> { r, d } recién apagados, que se ven un momento más
  let wasPending = new Set();
  function chip(r, d, { finished = false } = {}) {
    const k = KIND[d.type];
    const writable = canWrite(d, "onOff");
    const pending = !finished && isPending(d.id);
    const extra = d.type === "light" ? "" : sourceName(d, view(d).confirmed);
    const label = `${r.name} · ${d.name}${extra ? ` · ${extra}` : ""}`;
    const tail = finished ? el("span", { class: "chip-status" }, icon("check", "sm"), d.type === "light" ? "Apagada" : "Apagado")
      : pending ? el("span", { class: "chip-status" }, el("span", { class: "spinner" }), "Apagando…")
        : writable ? icon("power", "sm") : null;
    return el(writable && !finished ? "button" : "span", {
      class: `btn lit-chip${k.cls}`, type: writable && !finished ? "button" : null,
      "aria-label": `${label}, ${finished ? "apagado" : pending ? "apagando" : k.word}.${writable && !finished && !pending ? " Toca para apagar" : ""}`,
      onclick: writable && !finished ? () => k.turnOff(store.devices.get(d.id)) : null,
      disabled: writable && !finished && (!canAct() || pending),
      dataset: { pending: String(pending), done: String(finished) },
    }, k.icon ? icon(k.icon, "sm") : el("i", { class: "bulb-dot", "aria-hidden": "true" }), label, tail);
  }

  const update = () => {
    // Estado confirmado: el elemento sigue (pendiente) hasta que la casa confirma que se apagó.
    const pendingNow = new Set();
    const on = (match) => rooms.flatMap((r) => r.devices
      .filter((d) => match(d) && canRead(d, "onOff"))
      .flatMap((d) => {
        if (view(d).confirmed.on) {
          if (isPending(d.id)) pendingNow.add(d.id);
          done.delete(d.id);
          return [chip(r, d)];
        }
        // Se acaba de confirmar apagado tras tocarlo aquí: se queda un momento con el visto.
        if (wasPending.has(d.id) && !done.has(d.id)) {
          done.set(d.id, true);
          setTimeout(() => { done.delete(d.id); update(); }, 1400);
        }
        return done.has(d.id) ? [chip(r, d, { finished: true })] : [];
      }));
    const l = on((d) => d.type === "light");
    const m = on(isSound);
    wasPending = pendingNow;
    lights.set(l);
    sound.set(m);
    section.hidden = l.length + m.length === 0;
  };
  scope.watch("*", update);
  scope.watch("link", update);
  update();
  return section;
}

/**
 * Hace que la cabecera de una tarjeta de "Toda la casa" lleve a su página (todas las luces, todo el sonido,
 * todas las cortinas). Los botones de la tarjeta siguen funcionando como antes.
 */
function openable(card, key, title) {
  if (!card) return null;
  const head = card.querySelector(".card-head");
  head.classList.add("openable");
  head.append(el("a", { class: "card-link", href: `#/all/${key}`, "aria-label": `Ver ${title.toLowerCase()} de la casa` }, icon("chevron", "sm")));
  return card;
}

/** Tarjeta para toda la casa: icono, nombre, estado y acciones. */
function HouseCard({ iconName, tone, name, scope, watchIds, render }) {
  const stateText = el("span", { class: "state" });
  const glyph = el("span", { class: "bulb", "aria-hidden": "true" }, icon(iconName));
  const actions = el("div", { class: "row" });
  const note = el("p", { class: "note" });
  const card = el("article", { class: `card house-card ${tone}`, "aria-label": name },
    el("div", { class: "card-head" }, glyph, el("div", { class: "text" }, el("span", { class: "name" }, name), stateText)),
    actions, note);
  const update = () => {
    const out = render();
    stateText.textContent = out.state;
    card.dataset.on = String(out.active);
    actions.replaceChildren(...out.actions);
    note.textContent = out.note || "";
    note.hidden = !out.note;
  };
  watchIds.forEach((id) => scope.watch(id, update));
  scope.watch("link", update);
  update();
  return card;
}

function HouseLightsControl(all, scope) {
  const lights = all.filter((d) => d.type === "light");
  const ctl = controllableLights(lights);
  if (!ctl.length) return null;
  return HouseCard({
    iconName: "bulb", tone: "lights", name: "Todas las luces", scope, watchIds: lights.map((d) => d.id),
    render() {
      const known = lights.filter((d) => canRead(d, "onOff"));
      const on = known.filter((d) => view(d).state.on).length;
      const states = ctl.map((d) => Boolean(view(d).state.on));
      return {
        active: on > 0,
        state: on ? `${on} de ${known.length} encendidas` : "Todas apagadas",
        actions: [
          el("button", { class: "btn", type: "button", disabled: !canAct() || states.every(Boolean), onclick: () => houseLights(true) }, icon("bulb", "sm"), "Encender todas"),
          el("button", { class: "btn", type: "button", disabled: !canAct() || !states.some(Boolean), onclick: () => houseLights(false) }, icon("power", "sm"), "Apagar todas"),
        ],
        note: lights.length > ctl.length ? `${lights.length - ctl.length} no se pueden mandar desde aquí y quedan como están.` : "",
      };
    },
  });
}

function HouseAudioControl(all, scope) {
  // Una zona por cuarto con sonido: las TV y decodificadores ya están dentro del panel de medios de su cuarto.
  const inMedia = mediaDevicesOf(all);
  const zones = all.filter((d) => isSound(d) && !inMedia.has(d.id));
  const power = zones.filter((d) => canWrite(d, "onOff") && canRead(d, "onOff"));
  const mute = zones.filter((d) => canWrite(d, "mute") && canRead(d, "mute"));
  if (!power.length && !mute.length) return null;
  return HouseCard({
    iconName: "speaker", tone: "audio", name: "Todo el sonido", scope, watchIds: zones.map((d) => d.id),
    render() {
      const playing = zones.filter((d) => canRead(d, "onOff") && view(d).state.on);
      const audible = mute.filter((d) => !view(d).state.muted && (!canRead(d, "onOff") || view(d).state.on));
      const anyMuted = mute.some((d) => view(d).state.muted);
      const actions = [];
      if (power.length) {
        actions.push(el("button", { class: "btn", type: "button", disabled: !canAct() || !power.some((d) => view(d).state.on), onclick: () => houseAudio("off") }, icon("power", "sm"), "Apagar todo"));
      }
      if (mute.length) {
        actions.push(audible.length || !anyMuted
          ? el("button", { class: "btn", type: "button", disabled: !canAct() || !audible.length, onclick: () => houseAudio("mute") }, icon("mute", "sm"), "Silenciar todo")
          : el("button", { class: "btn", type: "button", disabled: !canAct(), onclick: () => houseAudio("unmute") }, icon("volume", "sm"), "Activar sonido"));
      }
      return {
        active: playing.length > 0,
        state: playing.length ? `${playing.length} de ${zones.length} ${zones.length === 1 ? "cuarto sonando" : "cuartos sonando"}` : "Todo apagado",
        actions,
      };
    },
  });
}

/** Las zonas agrupadas en "Otros", en una hoja para entrar a cualquiera con el pulgar. */
function OthersSheet(rooms) {
  openSheet({ title: "Otros", subtitle: `${rooms.length} zonas`, build: (content, scope) => content.append(RoomList(rooms, scope)) });
}

/** Tarjeta "Otros": junta todos los dispositivos de las zonas agrupadas para mostrar su estado. */
function OthersTile(rooms, scope) {
  const group = { name: "Otros", icon: "rooms", devices: rooms.flatMap((r) => r.devices) };
  const note = (sum) => [
    sum.lightsOn ? `${sum.lightsOn} ${sum.lightsOn === 1 ? "luz" : "luces"}` : "",
    sum.audioOn ? "sonido" : "",
  ].filter(Boolean).join(" · ") || `${rooms.length} zonas`;
  return RoomTile(group, scope, { onOpen: () => OthersSheet(rooms), note });
}

export function HomeOverview(scope) {
  const house = store.house;
  const rooms = roomsOf(house);
  const { main, others } = roomGroups(house);
  const general = houseControlsOf(house);
  const all = rooms.flatMap((r) => r.devices);

  const hero = el("header", { class: "hero" },
    el("p", { class: "greet" }, greeting()),
    el("h1", {}, house.name),
    el("div", { class: "line" }, StatusIndicator(scope), house.demo ? el("span", { class: "badge-demo" }, "DEMO · datos simulados") : null));

  const sum0 = summarize(all, view);
  const stats = el("div", { class: "stat-row" });
  if (sum0.lights) {
    stats.append(Stat(["Luces", el("br"), "encendidas"], scope, () => {
      const s = summarize(all, view);
      return { value: s.lightsKnown ? s.lightsOn : "—", unit: s.lightsKnown ? ` de ${s.lightsKnown}` : "", lit: s.lightsOn > 0 };
    }));
  }
  // Cortinas: cuántas abiertas y cuántas cerradas (y las que se mueven o aún no tienen posición).
  const shades = all.filter((d) => d.type === "shade" && d.scope !== "house");
  if (shades.length) stats.append(Stat(["Cortinas", el("br"), "abiertas"], scope, () => {
    let open = 0, closed = 0, moving = 0, unknown = 0;
    for (const d of shades) {
      const st = view(d).state;
      const pos = shadeOpen(d, st);
      if (st.motion) moving += 1;
      else if (!pos) unknown += 1;
      else if (pos.value <= 1) closed += 1;
      else open += 1;
    }
    const note = [closed && `${closed} ${closed === 1 ? "cerrada" : "cerradas"}`, moving && `${moving} en movimiento`,
      unknown && `${unknown} sin posición`].filter(Boolean).join(" · ");
    return { value: open, unit: ` de ${shades.length}`, note, lit: open > 0 || moving > 0 };
  }, "shade"));
  // Sonido: por cuarto (zonas de sonido), no por cada TV o decodificador.
  const inMedia = mediaDevicesOf(all);
  const zones = all.filter((d) => isSound(d) && !inMedia.has(d.id));
  if (zones.length) stats.append(Stat(["Sonido", el("br"), "activo"], scope, () => {
    const s = summarize(zones, view);
    return { value: s.audioOn, unit: ` de ${zones.length}`, lit: s.audioOn > 0 };
  }, "audio"));
  for (const d of all.filter((x) => x.type === "sensor").slice(0, 2)) {
    stats.append(Stat(`${d.name} · ${d.room}`, scope, () => {
      const value = view(d).state.value;
      return typeof value === "number"
        ? { value: value.toLocaleString("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }), unit: d.unit ? ` ${d.unit}` : "" }
        : { value: String(value ?? "—") };
    }));
  }

  const out = el("div", { class: "view home" }, hero);

  // Lo más usado primero: entrar a un cuarto.
  out.append(el("section", { class: "section", "aria-labelledby": "rooms-h" },
    el("div", { class: "section-head" }, el("h2", { id: "rooms-h" }, "Zonas"), el("span", { class: "count" }, `${rooms.length}`)),
    rooms.length
      ? el("nav", { class: "room-tiles", "aria-label": "Zonas" }, ...main.map((r) => RoomTile(r, scope)), others.length ? OthersTile(others, scope) : null)
      : el("div", { class: "empty" }, el("b", {}, "Todavía no hay cuartos"), "Agrega dispositivos con su 'room' en la configuración del puente.")));

  // Orden: Zonas, Toda la casa, Encendido ahora y Resumen.
  const grid = el("div", { class: "grid" },
    openable(HouseLightsControl(all, scope), "luces", "Todas las luces"),
    openable(HouseAudioControl(all, scope), "sonido", "Todo el sonido"));
  for (const d of general) {
    // Un grupo de cortinas no se dibuja como ventana: cada una está en su propia posición.
    if (d.type === "shade") grid.append(openable(d.members?.length ? ShadeGroupControl(d, scope) : CurtainControl(d, scope), "cortinas", "Todas las cortinas"));
    else if (d.type === "light") grid.append(LightControl(d, scope));
    else if (isSound(d)) grid.append(SoundPanel(d, scope));
  }
  if (grid.childElementCount) {
    out.append(el("section", { class: "section", "aria-labelledby": "general-h", "aria-describedby": "general-d" },
      el("div", { class: "section-head" }, el("h2", { id: "general-h" }, "Toda la casa")),
      el("p", { id: "general-d", class: "section-sub" }, "Controles que actúan sobre varios cuartos a la vez."),
      grid));
  }

  out.append(ActiveNow(rooms, scope));

  if (stats.childElementCount) {
    // Todas del mismo tamaño: una columna por tarjeta (hasta 3) y la misma altura.
    stats.style.gridTemplateColumns = `repeat(${Math.min(3, stats.childElementCount)}, minmax(0, 1fr))`;
    out.append(el("section", { class: "section", "aria-labelledby": "stats-h" },
      el("div", { class: "section-head" }, el("h2", { id: "stats-h" }, "Resumen")), stats));
  }
  return out;
}
