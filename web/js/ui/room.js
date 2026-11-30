// Vista de un cuarto: encabezado, filtros por categoría, representación 2D y controles.
// Los filtros solo cambian la lista de controles; el mapa siempre muestra todo el cuarto.
// "Todo" no repite las secciones: muestra un resumen del cuarto con sus acciones rápidas.
// El sonido (parlantes, TV, PS5, Apple TV) se maneja desde un solo panel, en el filtro Sonido.

import { el, icon } from "./dom.js";
import { store, viewOf, canAct } from "../store.js";
import { roomsOf, roomScenesOf, summarize, roomStatusText, CATEGORIES, cap, canRead, canWrite, shadeStateText, audioStateText, tvStateText, formatReading } from "../model.js";
import { roomLights, controllableLights, roomOn, roomOff, roomShades, tvPower } from "../commands.js";
import { LightControl, LightDetail, hasAdvancedLight } from "./lights.js";
import { CurtainControl } from "./curtains.js";
import { SensorReading, SceneButton } from "./misc.js";
import { RoomVisualizer2D } from "./visualizer.js";
import { SoundPanel } from "./sound.js";
import { mediaDevicesOf } from "./media.js";
import { ZonesSheet } from "./shell.js";
import { navigate } from "../nav.js";

const view = (d) => viewOf(store.devices.get(d.id) || d);

const CONTROL = { light: LightControl, shade: CurtainControl, audio: SoundPanel, tv: SoundPanel, sensor: SensorReading };

// Filtro elegido en cada cuarto. Solo vale mientras se sigue en esa pantalla (por ejemplo, si la vista se
// redibuja al reconectar): al salir y volver a entrar se empieza siempre en "Todo".
const chosenFilter = new Map();
export const forgetRoomFilters = () => chosenFilter.clear();

function openDetail(d) {
  if (d.type === "light" && hasAdvancedLight(d)) LightDetail(d);
  else document.getElementById(`dev-${d.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

/** Encender o apagar todas las luces del cuarto. Vive en la sección de Iluminación. */
function RoomLightActions(room, scope) {
  const lights = controllableLights(room.devices);
  if (!lights.length) return null;
  const many = lights.length > 1;
  const on = el("button", { class: "btn sm", type: "button", onclick: () => roomLights(room, true) }, icon("bulb", "sm"), many ? "Encender todas" : "Encender");
  const off = el("button", { class: "btn sm", type: "button", onclick: () => roomLights(room, false) }, icon("power", "sm"), many ? "Apagar todas" : "Apagar");
  const update = () => {
    const states = lights.map((d) => Boolean(view(d).state.on));
    on.disabled = !canAct() || states.every(Boolean);
    off.disabled = !canAct() || !states.some(Boolean);
  };
  lights.forEach((d) => scope.watch(d.id, update));
  scope.watch("link", update);
  update();
  return el("div", { class: "section-actions", role: "group", "aria-label": `Luces de ${room.name}` }, on, off);
}

/**
 * Resumen de "Todo": un botón para apagar todo el cuarto y una fila por categoría con su acción
 * rápida. Tocar el nombre de una categoría lleva a sus controles detallados.
 */
function RoomOverview(room, categories, scope, { goTo }) {
  const of = (type) => room.devices.filter((d) => d.type === type);
  const isOn = (d) => canRead(d, "onOff") && Boolean(view(d).state.on);
  const offable = room.devices.filter((d) => ["light", "audio", "tv"].includes(d.type) && canWrite(d, "onOff"));
  const blind = offable.filter((d) => !canRead(d, "onOff")); // apagables sin estado (p. ej. TV con botón de apagar)
  const btn = (label, iconName, onclick, opts = {}) =>
    el("button", { class: `btn sm${opts.primary ? " primary" : ""}`, type: "button", onclick, "aria-label": opts.aria || null }, iconName ? icon(iconName, "sm") : null, label);

  const heroState = el("p", { class: "ov-state" });
  const onAll = el("button", { class: "btn ov-on", type: "button", onclick: () => roomOn(room) }, icon("bulb"), "Encender todo");
  const offAll = el("button", { class: "btn primary ov-off", type: "button", onclick: () => roomOff(room) }, icon("power"), "Apagar todo");
  const hero = el("div", { class: "ov-hero" }, el("div", {}, el("h2", {}, "Todo el cuarto"), heroState),
    offable.length ? el("div", { class: "ov-hero-actions" }, onAll, offAll) : null);

  const rows = [];
  for (const cat of categories) {
    const status = el("span", { class: "ov-status" });
    const actions = el("div", { class: "ov-actions" });
    let render = () => {};
    if (cat.key === "light") {
      const lights = of("light");
      const ctl = controllableLights(lights);
      const on = btn("Encender", "bulb", () => roomLights(room, true), { aria: `Encender las luces de ${room.name}` });
      const off = btn("Apagar", "power", () => roomLights(room, false), { aria: `Apagar las luces de ${room.name}` });
      if (ctl.length) actions.append(on, off);
      render = () => {
        const known = lights.filter((d) => canRead(d, "onOff"));
        const n = known.filter(isOn).length;
        status.textContent = known.length ? (n ? `${n} de ${known.length} encendidas` : "Apagadas") : `${lights.length} luces`;
        on.disabled = !canAct() || ctl.every(isOn);
        off.disabled = !canAct() || !ctl.some(isOn);
      };
    } else if (cat.key === "shade") {
      const shades = of("shade");
      const anyStop = shades.some((d) => canWrite(d, "stop"));
      const buttons = [
        btn("Abrir", "openH", () => roomShades(room, "up"), { aria: `Abrir las cortinas de ${room.name}` }),
        anyStop ? btn("Parar", "stop", () => roomShades(room, "stop"), { aria: `Parar las cortinas de ${room.name}` }) : null,
        btn("Cerrar", "closeH", () => roomShades(room, "down"), { aria: `Cerrar las cortinas de ${room.name}` }),
      ].filter(Boolean);
      actions.append(...buttons);
      render = () => {
        const moving = shades.filter((d) => view(d).state.motion).length;
        status.textContent = shades.length === 1 ? shadeStateText(shades[0], view(shades[0]).state)
          : moving ? `${moving} de ${shades.length} en movimiento` : `${shades.length} cortinas`;
        buttons.forEach((b) => { b.disabled = !canAct(); });
      };
    } else if (cat.key === "audio") {
      const inMedia = mediaDevicesOf(room.devices);
      const zones = room.devices.filter(cat.match).filter((d) => !inMedia.has(d.id));
      const power = (on) => zones.forEach((d) => {
        const live = store.devices.get(d.id);
        if (!canRead(d, "onOff")) tvPower(live, on ? "on" : "off");
        else if (isOn(d) !== on) tvPower(live);
      });
      const onBtn = btn("Encender", "volume", () => power(true), { aria: `Encender el sonido de ${room.name}` });
      const off = btn("Apagar", "power", () => power(false), { aria: `Apagar el sonido de ${room.name}` });
      // Las zonas de medios se prenden eligiendo un medio en su panel: aquí solo Apagar.
      const offOnly = zones.every((d) => cap(d, "onOff")?.offOnly);
      if (zones.some((d) => canWrite(d, "onOff"))) actions.append(...(offOnly ? [off] : [onBtn, off]));
      render = () => {
        const one = zones[0];
        const playing = zones.filter(isOn);
        status.textContent = zones.length === 1
          ? (one.type === "tv" ? tvStateText(one, view(one)) : audioStateText(one, view(one)))
          : playing.length ? `${playing.length} de ${zones.length} encendidos` : "Apagado";
        const allKnown = zones.every((d) => canRead(d, "onOff"));
        off.disabled = !canAct() || (allKnown && !playing.length);
        onBtn.disabled = !canAct() || (allKnown && playing.length === zones.length);
      };
    } else {
      const sensors = of("sensor");
      render = () => { status.textContent = sensors.map((d) => `${d.name} ${formatReading(d, view(d).state.value)}`).join(" · "); };
    }
    const title = el("button", { class: "ov-title", type: "button", onclick: () => goTo(cat.key), "aria-label": `Ver ${cat.title}` },
      el("span", { class: `ov-glyph ${cat.key}`, "aria-hidden": "true" }, icon(cat.icon)),
      el("span", { class: "ov-text" }, el("span", { class: "ov-name" }, cat.title), status),
      icon("chevron", "sm"));
    rows.push(el("div", { class: "ov-row" }, title, actions.childElementCount ? actions : null));
    room.devices.filter(cat.match).forEach((d) => scope.watch(d.id, render));
    scope.watch("link", render);
    render();
  }

  const renderHero = () => {
    const on = offable.filter(isOn);
    const parts = [];
    const lightsOn = on.filter((d) => d.type === "light").length;
    if (lightsOn) parts.push(`${lightsOn} ${lightsOn === 1 ? "luz" : "luces"}`);
    if (on.some((d) => d.type === "audio" || d.type === "tv")) parts.push("sonido");
    heroState.textContent = parts.length ? `Encendido: ${parts.join(", ")}` : blind.length ? "Nada encendido que se pueda confirmar" : "Todo apagado";
    offAll.disabled = !canAct() || (!on.length && !blind.length);
    onAll.disabled = !canAct() || (on.length === offable.length - blind.length && !blind.length);
  };
  room.devices.forEach((d) => scope.watch(d.id, renderHero));
  scope.watch("link", renderHero);
  renderHero();

  // Ambientes propios del cuarto, al final.
  const scenes = roomScenesOf(store.house, room);
  const sceneRow = scenes.length
    ? el("div", { class: "ov-scenes" }, el("p", { class: "eyebrow" }, "Ambientes"), el("div", { class: "scenes" }, ...scenes.map((sc) => SceneButton(sc, scope))))
    : null;
  // Orden: primero cada categoría (iluminación, cortinas, sonido), luego todo el cuarto y al final los ambientes.
  return el("section", { class: "section overview", "aria-label": `Resumen de ${room.name}` }, el("div", { class: "ov-rows" }, ...rows), hero, sceneRow);
}

/** Contenido de la barra de abajo: los filtros del cuarto y, separado, el acceso a las demás zonas. */
function RoomDock(room, filters) {
  const zones = el("button", { type: "button", class: "filter zones", "aria-label": "Otras zonas", title: "Otras zonas", "aria-haspopup": "dialog",
    onclick: () => ZonesSheet(room.id) }, icon("layers"));
  return el("div", { class: "dock-row" }, filters, el("span", { class: "sep", "aria-hidden": "true" }), zones);
}

/** Filtros: Todo y una opción por cada categoría que el cuarto tiene. */
function CategoryFilter(room, categories, onChange) {
  let selectFn = null;
  const options = [{ key: "all", short: "Todo", icon: "rooms", count: room.devices.length }, ...categories];
  let current = chosenFilter.get(room.id);
  if (!options.some((o) => o.key === current)) current = "all";
  // Solo iconos: caben todos sin desplazarse. El elegido muestra su nombre.
  // Tocar "Todo" cuando ya está elegido vuelve al inicio, como tocar otra vez la pestaña activa en una app.
  const press = (key) => (key === "all" && current === "all" ? navigate("#/") : select(key));
  const buttons = options.map((o) => el("button", {
    type: "button", class: `filter ${o.key}`, onclick: () => press(o.key), "aria-label": o.short, title: o.short,
  }, icon(o.icon), el("span", { class: "lbl" }, o.short)));
  function select(key) {
    current = key;
    chosenFilter.set(room.id, key);
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i].key === key)));
    onChange(key);
  }
  selectFn = select;
  return {
    el: el("div", { class: "filters", role: "group", "aria-label": "Mostrar controles de" }, ...buttons),
    start: () => select(current),
    select: (key) => selectFn(key),
  };
}

export function RoomDetail(roomId, scope) {
  const rooms = roomsOf(store.house);
  const room = rooms.find((r) => r.id === roomId);
  if (!room) {
    return el("div", { class: "view" },
      el("div", { class: "room-head" }, el("h1", {}, "Cuarto no encontrado")),
      el("div", { class: "empty", style: { marginTop: "24px" } }, el("b", {}, "Este cuarto ya no existe en la configuración."),
        el("a", { href: "#/" }, "Volver al inicio")));
  }

  const summary = el("p", { class: "summary" });
  const updateSummary = () => { summary.textContent = room.devices.length ? roomStatusText(summarize(room.devices, view)) : "Sin dispositivos configurados"; };
  room.devices.forEach((d) => scope.watch(d.id, updateSummary));
  updateSummary();

  const head = el("header", { class: "room-head" },
    el("div", { class: "crumbs" }, el("p", { class: "eyebrow" }, "Zona")),
    el("h1", {}, room.name),
    summary);

  if (!room.devices.length) {
    const page = el("div", { class: "view room" }, head,
      el("div", { class: "empty", style: { marginTop: "24px" } }, el("b", {}, "Sin dispositivos"),
        "Este cuarto está en la configuración pero todavía no tiene dispositivos asociados."));
    page.dock = RoomDock(room, CategoryFilter(room, [], () => {}).el);
    return page;
  }

  const controls = el("div", { class: "controls" });
  const categories = [];
  const sections = [];
  let filter = null;
  // Tocar la TV o un parlante en el mapa lleva al panel de sonido; una cortina, a la sección de cortinas.
  const openSound = () => filter?.select("audio");
  const openShades = (d) => {
    filter?.select("shade");
    requestAnimationFrame(() => document.getElementById(`dev-${d.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };
  // La TV, el DirecTV y demás equipos que ya están dentro de un panel de medios no salen aparte.
  const inMedia = mediaDevicesOf(room.devices);
  for (const cat of CATEGORIES) {
    const devices = room.devices.filter(cat.match).filter((d) => !inMedia.has(d.id));
    if (!devices.length) continue; // nunca categorías vacías
    categories.push({ ...cat, count: devices.length });
    const grid = el("div", { class: "grid" });
    for (const d of devices) {
      const node = CONTROL[d.type](d, scope);
      node.id = `dev-${d.id}`;
      grid.append(node);
    }
    const section = el("section", { class: "section", "aria-labelledby": `cat-${cat.key}`, dataset: { cat: cat.key } },
      el("div", { class: "section-head" },
        el("h2", { id: `cat-${cat.key}` }, el("i", { class: `cat-dot ${cat.key}` }), cat.title),
        el("span", { class: "count" }, String(devices.length))),
      cat.key === "light" ? RoomLightActions(room, scope) : null,
      grid);
    sections.push(section);
    controls.append(section);
  }

  const sound = (d) => d.type === "audio" || d.type === "tv";
  const map = RoomVisualizer2D(room, scope, {
    onUnplaced: (d) => (sound(d) ? openSound() : d.type === "shade" ? openShades(d) : openDetail(d)),
    onSound: openSound,
    onShade: openShades,
  });
  const visual = el("div", { class: "visual" }, map);
  const layout = el("div", { class: "room-layout" }, visual, controls);

  // Todos los cuartos llevan la barra de abajo, aunque solo tengan "Todo" y una categoría.
  {
    const overview = RoomOverview(room, categories, scope, { goTo: (key) => filter?.select(key) });
    controls.prepend(overview);
    filter = CategoryFilter(room, categories, (key) => {
      // El mapa solo se ve en "Todo"; en cada categoría los controles usan todo el ancho.
      visual.hidden = key !== "all";
      layout.classList.toggle("no-map", key !== "all");
      overview.hidden = key !== "all";
      overview.classList.toggle("first", key === "all");
      let first = key !== "all";
      for (const s of sections) {
        // "Todo" muestra el resumen; cada filtro, sus controles.
        s.hidden = key === "all" || s.dataset.cat !== key;
        s.classList.toggle("first", !s.hidden && first);
        if (!s.hidden) first = false;
      }
    });
    filter.start();
  }

  const page = el("div", { class: "view room" }, head, layout);
  page.dock = RoomDock(room, filter.el); // los filtros viven en el dock inferior
  return page;
}
