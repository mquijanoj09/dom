// Página de una categoría para toda la casa: todas las luces, todo el sonido o todas las cortinas.
// Arriba las acciones generales (las mismas de la tarjeta de Inicio) y debajo cada cuarto con sus
// controles, para manejar todo lo de un tipo desde un solo lugar.

import { el, icon, activityRing } from "./dom.js";
import { store, viewOf, canAct } from "../store.js";
import { roomsOf, roomIcon, summarize, activeKinds, canRead, isSound, houseControlsOf } from "../model.js";
import { houseLights, houseAudio, controllableLights, moveShade } from "../commands.js";
import { LightControl } from "./lights.js";
import { CurtainControl } from "./curtains.js";
import { SoundPanel } from "./sound.js";
import { mediaDevicesOf } from "./media.js";

const view = (d) => viewOf(store.devices.get(d.id) || d);

export const ALL_KINDS = {
  luces: { title: "Todas las luces", icon: "bulb", match: (d) => d.type === "light", control: LightControl },
  sonido: { title: "Todo el sonido", icon: "speaker", match: isSound, control: SoundPanel },
  cortinas: { title: "Todas las cortinas", icon: "roller", match: (d) => d.type === "shade", control: CurtainControl },
};

/** Acciones generales de la categoría, arriba de la página. */
function Actions(key, devices, scope) {
  const row = el("div", { class: "row all-actions" });
  const update = () => {
    const btn = (label, iconName, onclick, disabled) =>
      el("button", { class: "btn", type: "button", disabled: !canAct() || disabled, onclick }, icon(iconName, "sm"), label);
    if (key === "luces") {
      const on = controllableLights(devices).map((d) => Boolean(view(d).state.on));
      row.replaceChildren(btn("Encender todas", "bulb", () => houseLights(true), on.every(Boolean)),
        btn("Apagar todas", "power", () => houseLights(false), !on.some(Boolean)));
    } else if (key === "sonido") {
      const playing = devices.some((d) => canRead(d, "onOff") && view(d).state.on);
      row.replaceChildren(btn("Apagar todo", "power", () => houseAudio("off"), !playing),
        btn("Silenciar todo", "mute", () => houseAudio("mute"), !playing));
    } else {
      // El grupo "Todas las cortinas" de la casa, si existe; si no, una por una.
      const group = houseControlsOf(store.house).find((d) => d.type === "shade");
      const move = (action) => (group ? moveShade(store.devices.get(group.id) || group, action) : devices.forEach((d) => moveShade(store.devices.get(d.id) || d, action)));
      row.replaceChildren(btn("Abrir", "arrowUp", () => move("up"), false),
        btn("Parar", "stop", () => move("stop"), false),
        btn("Cerrar", "arrowDown", () => move("down"), false));
    }
  };
  devices.forEach((d) => scope.watch(d.id, update));
  scope.watch("link", update);
  update();
  return row;
}

export function AllDevices(key, scope) {
  const kind = ALL_KINDS[key];
  if (!kind) {
    return el("div", { class: "view" }, el("div", { class: "empty" }, el("b", {}, "Esta página no existe."), el("a", { href: "#/" }, "Volver al inicio")));
  }
  const rooms = roomsOf(store.house);
  // La TV y los decodificadores ya están dentro del panel de medios de su cuarto: no salen aparte.
  const groups = rooms.map((r) => {
    const inMedia = mediaDevicesOf(r.devices);
    return { room: r, devices: r.devices.filter((d) => kind.match(d) && d.scope !== "house" && !inMedia.has(d.id)) };
  }).filter((g) => g.devices.length);
  const devices = groups.flatMap((g) => g.devices);

  const summary = el("p", { class: "summary" });
  const updateSummary = () => {
    const s = summarize(devices, view);
    summary.textContent = key === "luces" ? (s.lightsOn ? `${s.lightsOn} de ${s.lightsKnown} encendidas` : "Todas apagadas")
      : key === "sonido" ? (s.audioOn ? `${s.audioOn} de ${groups.length} ${groups.length === 1 ? "cuarto sonando" : "cuartos sonando"}` : "Todo apagado")
        : s.moving ? `${s.moving} en movimiento` : `${devices.length} cortinas`;
  };
  devices.forEach((d) => scope.watch(d.id, updateSummary));
  updateSummary();

  const page = el("div", { class: "view all-page" },
    el("header", { class: "room-head" },
      el("div", { class: "crumbs" }, el("p", { class: "eyebrow" }, "Toda la casa")),
      el("h1", {}, kind.title),
      summary),
    devices.length ? Actions(key, devices, scope) : null);

  if (!devices.length) {
    page.append(el("div", { class: "empty", style: { marginTop: "24px" } }, el("b", {}, "No hay nada de este tipo en la casa.")));
    return page;
  }
  for (const { room, devices: list } of groups) {
    const head = el("a", { class: "all-room", href: `#/room/${room.id}`, "aria-label": `Abrir ${room.name}` },
      el("span", { class: "glyph", "aria-hidden": "true" }, icon(roomIcon(room), "sm")), el("span", { class: "t" }, room.name), icon("chevron", "sm"));
    const updateHead = () => activityRing(head, activeKinds(summarize(list, view)));
    list.forEach((d) => scope.watch(d.id, updateHead));
    updateHead();
    const grid = el("div", { class: "grid" }, ...list.map((d) => {
      const node = kind.control(d, scope);
      node.id = `dev-${d.id}`;
      return node;
    }));
    page.append(el("section", { class: "section all-section", "aria-label": room.name }, head, grid));
  }
  return page;
}
