// Estructura de navegación: barra lateral (escritorio), barra superior (móvil y tableta) con el
// selector de modo 2D/3D, avisos de conexión y la vista de 3D "próximamente".
// El dock inferior no se arma aquí: lo llena cada vista con sus propios controles (p. ej. los filtros del cuarto).

import { el, svg, icon, activityRing } from "./dom.js";
import { store, watch, viewOf, linkReady } from "../store.js";
import { roomsOf, roomGroups, roomIcon, canRead, summarize, roomStatusText, activeKinds } from "../model.js";
import { token } from "../api.js";
import { StatusIndicator } from "./misc.js";
import { openSheet } from "./sheet.js";
import { ALL_KINDS } from "./all.js";
import { goBack } from "../nav.js";

const view = (d) => viewOf(store.devices.get(d.id) || d);
const litCount = (room) => room.devices.filter((d) => d.type === "light" && canRead(d, "onOff") && view(d).state.on).length;

/** Selector 2D / 3D. El modo 3D todavía no existe: abre la vista "próximamente". */
export function ModeSwitcher(route, nav) {
  const mode = route.mode;
  const b2 = el("button", { type: "button", "aria-pressed": String(mode === "2d"), onclick: () => nav.mode("2d") }, "2D");
  const b3 = el("button", { type: "button", "aria-pressed": String(mode === "3d"), onclick: () => nav.mode("3d") }, "3D");
  return el("div", { class: "mode", role: "group", "aria-label": "Modo de vista", dataset: { mode } },
    el("span", { class: "thumb", "aria-hidden": "true" }), b2, b3);
}

export function Sidebar(route, nav, scope) {
  const house = store.house;
  const rooms = roomsOf(house);
  const { main, others } = roomGroups(house);
  const link = (r) => {
    const s = el("span", { class: "s num" });
    const a = el("a", { href: `#/room/${r.id}`, "aria-current": route.mode === "2d" && route.room === r.id ? "page" : null },
      icon(roomIcon(r), "sm"), el("span", { class: "t" }, r.name), s);
    const update = () => {
      const n = litCount(r);
      s.textContent = n ? `${n} ${n === 1 ? "luz" : "luces"}` : "";
      s.classList.toggle("lit", n > 0);
    };
    r.devices.forEach((d) => scope.watch(d.id, update));
    update();
    return a;
  };
  const logout = token.get()
    ? el("button", { class: "btn quiet", type: "button", onclick: () => { token.clear(); location.reload(); } }, icon("lock", "sm"), "Borrar token de este dispositivo")
    : null;
  return [
    el("div", { class: "brand" },
      el("p", { class: "eyebrow" }, "Hogar"),
      el("h1", {}, house.name),
      el("div", { class: "line" }, StatusIndicator(scope), house.demo ? el("span", { class: "badge-demo" }, "DEMO") : null)),
    el("nav", { "aria-label": "Secciones" },
      el("a", { href: "#/", "aria-current": route.mode === "2d" && !route.room && !route.all ? "page" : null }, icon("home", "sm"), el("span", { class: "t" }, "Inicio")),
      rooms.length ? el("p", { class: "eyebrow label" }, "Zonas") : null,
      ...main.map(link),
      others.length ? el("p", { class: "eyebrow label" }, "Otros") : null,
      ...others.map(link)),
    el("div", { class: "bottom" }, ModeSwitcher(route, nav), logout),
  ];
}

export function Topbar(route, nav) {
  const room = route.room ? roomsOf(store.house).find((r) => r.id === route.room) : null;
  const all = route.all ? ALL_KINDS[route.all] : null;
  const title = route.mode === "3d" ? "Modo 3D" : room ? room.name : all ? all.title : store.house.name;
  return [
    (room || all) && route.mode === "2d"
      ? el("button", { class: "icon-btn", type: "button", "aria-label": "Volver", onclick: () => goBack("#/") }, icon("back"))
      : el("span", { class: "icon-btn", "aria-hidden": "true" }, icon(route.mode === "3d" ? "cube" : "home")),
    el("span", { class: "title" }, title),
    store.house.demo ? el("span", { class: "badge-demo", title: "Casa simulada: ningún estado viene de dispositivos reales" }, "DEMO") : null,
    // Aparece al desplazarse, junto con el título. En 3D se queda visible: esa vista casi no tiene scroll.
    el("div", { class: `topbar-mode${route.mode === "3d" ? " pinned" : ""}` }, ModeSwitcher(route, nav)),
  ].filter(Boolean);
}

/** Filas para entrar a un cuarto desde una hoja; la del cuarto actual queda marcada. */
export function RoomList(rooms, scope, currentId = null) {
  return el("div", { class: "room-list" }, ...rooms.map((r) => {
    const state = el("span", { class: "s" });
    const row = el("a", { href: `#/room/${r.id}`, "aria-current": r.id === currentId ? "page" : null },
      el("span", { class: "glyph", "aria-hidden": "true" }, icon(roomIcon(r))),
      el("span", { class: "t" }, r.name), state, icon("chevron", "sm"));
    const update = () => {
      const sum = summarize(r.devices, view);
      const kinds = activeKinds(sum);
      state.textContent = kinds.length ? roomStatusText(sum).split(" · ").filter((t) => !/apagad/i.test(t)).join(" · ") : "Apagado";
      activityRing(row, kinds); // se ve de una vez qué cuarto tiene algo prendido
    };
    r.devices.forEach((d) => scope.watch(d.id, update));
    update();
    return row;
  }));
}

/** Todas las zonas, para saltar de un cuarto a otro sin volver a Inicio. */
export function ZonesSheet(currentId) {
  const { main, others } = roomGroups(store.house);
  openSheet({
    title: "Zonas",
    subtitle: store.house.name,
    build(content, scope) {
      content.append(RoomList(main, scope, currentId));
      if (others.length) content.append(el("div", { class: "group" }, el("h3", {}, "Otros"), RoomList(others, scope, currentId)));
    },
  });
}

/**
 * Avisos claros cuando algo impide controlar la casa. Se crea una sola vez y sobrevive a la navegación:
 * así no vuelve a aparecer en cada cambio de zona. Los avisos de conexión esperan un momento antes de
 * mostrarse, para que una reconexión corta (al volver de segundo plano, por ejemplo) no haga parpadear la pantalla.
 */
export function Banners() {
  const box = el("div");
  let route = { mode: "2d", room: null };
  let shown = "";
  let timer = null;
  const pick = () => {
    const h = store.house;
    if (!store.bridgeUp) {
      return ["bad", "offline", "Sin conexión con el puente", "Revisa que el puente esté encendido y que este dispositivo esté en la red de la casa o conectado por VPN. Lo que ves es el último estado conocido.", true];
    } else if (h && h.link.state === "error") {
      return ["bad", "alert", "El puente no logra hablar con el procesador", h.link.detail || "Vuelve a intentarlo en unos segundos."];
    } else if (h && !linkReady()) {
      return ["warn", "info", "Conectando con la casa", "Los estados pueden estar desactualizados hasta que termine la conexión.", true];
    } else if (h?.read_only) {
      return ["info", "lock", "Modo solo lectura", "Puedes ver el estado de la casa, pero las órdenes no se envían."];
    } else if (h?.demo && route.mode === "2d" && !route.room) {
      // En los demás cuartos la insignia DEMO de la barra superior y la lateral lo sigue indicando.
      return ["info", "info", "Modo demo", "Esta es una casa simulada. Ningún estado viene de dispositivos reales."];
    }
    return null;
  };
  // Sin conexión o conectando: ventana al centro con el fondo oscurecido, que bloquea toda la app (como la
  // de Crestron) hasta que haya conexión. Los demás avisos (solo lectura, demo) siguen como tarjeta arriba.
  const blocking = (b) => b && (b[0] === "bad" || b[0] === "warn");
  const gate = el("div", { class: "gate", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "gate-t", hidden: true });
  document.body.append(gate);
  const app = document.getElementById("app");
  const setGate = (b) => {
    const on = Boolean(blocking(b));
    if (on) {
      const failing = b[0] === "bad" && b[1] === "alert"; // el procesador no responde: no es una espera
      gate.replaceChildren(el("div", { class: "gate-card", dataset: { tone: b[0] } },
        failing ? icon("alert", "lg") : el("span", { class: "spinner gate-spin", "aria-hidden": "true" }),
        el("b", { id: "gate-t" }, b[2]),
        el("p", {}, failing ? b[3] : "Intentando conectar… no se puede usar la app hasta que se conecte.")));
    }
    gate.hidden = !on;
    // Nada detrás recibe toques, foco ni lector de pantalla mientras está la ventana.
    if (app) app.inert = on;
  };
  const show = (b) => {
    const key = b ? b[2] : "";
    if (key === shown) return; // el mismo aviso no se vuelve a dibujar ni a animar
    shown = key;
    setGate(b);
    box.replaceChildren(b && !blocking(b) ? el("div", { class: "banner", dataset: { tone: b[0] }, role: null },
      icon(b[1]), el("div", {}, el("b", {}, b[2]), b[3])) : "");
  };
  const update = () => {
    const b = pick();
    clearTimeout(timer);
    if (b?.[4] && shown !== b[2]) timer = setTimeout(() => show(pick()), 1500);
    else show(b);
  };
  watch("link", update);
  update();
  return {
    el: box,
    setRoute(r) { route = r; update(); },
  };
}

/** Vista del modo 3D. Solo una presentación: no hay nada de 3D implementado todavía. */
export function ComingSoon3D(nav) {
  // Ilustración plana (SVG 2D) de unas losas isométricas: sugiere profundidad sin motor 3D.
  const tile = (x, y, cls = "") => svg("path", { d: `M${x} ${y}l60 -34 60 34 -60 34z`, class: `tile ${cls}`.trim() });
  const side = (x, y) => [
    svg("path", { d: `M${x} ${y}l60 34v26l-60 -34z`, class: "tile" }),
    svg("path", { d: `M${x + 120} ${y}l-60 34v26l60 -34z`, class: "tile" }),
  ];
  const art = svg("svg", { viewBox: "0 0 340 220", class: "art", "aria-hidden": "true" },
    svg("g", { transform: "translate(50 120)" }, ...side(0, 0), tile(0, 0, "top")),
    svg("g", { transform: "translate(110 86)", class: "float" }, ...side(0, 0), tile(0, 0, "lit")),
    svg("g", { transform: "translate(170 120)" }, ...side(0, 0), tile(0, 0, "top")));
  return el("div", { class: "view" },
    el("section", { class: "soon", "aria-labelledby": "soon-h" },
      el("div", {},
        art,
        el("span", { class: "tag" }, "Modo 3D · Próximamente"),
        el("h1", { id: "soon-h" }, "Tu casa en una nueva dimensión"),
        el("p", {}, "Estamos preparando una forma de recorrer tus espacios en 3D y controlarlos desde ahí. Mientras tanto, todo funciona en el modo 2D."),
        el("button", { class: "btn primary", type: "button", onclick: () => nav.mode("2d") }, icon("back", "sm"), "Volver al modo 2D"))));
}
