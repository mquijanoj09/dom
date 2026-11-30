// Estructura de navegación: barra lateral (escritorio), barra superior (móvil y tableta) con el
// selector de tema claro/oscuro y los avisos de conexión.
// El dock inferior no se arma aquí: lo llena cada vista con sus propios controles (p. ej. los filtros del cuarto).

import { el, icon, activityRing } from "./dom.js";
import { store, watch, viewOf, linkReady } from "../store.js";
import { roomsOf, roomGroups, roomIcon, canRead, summarize, roomStatusText, activeKinds } from "../model.js";
import { token } from "../api.js";
import { StatusIndicator } from "./misc.js";
import { openSheet } from "./sheet.js";
import { ALL_KINDS } from "./all.js";
import { goBack } from "../nav.js";
import { currentTheme, setTheme } from "../theme.js";

const view = (d) => viewOf(store.devices.get(d.id) || d);
const litCount = (room) => room.devices.filter((d) => d.type === "light" && canRead(d, "onOff") && view(d).state.on).length;

/** Selector de tema: claro u oscuro. Se queda guardado en este dispositivo. */
export function ThemeSwitcher(scope) {
  const light = el("button", { type: "button", "aria-label": "Modo claro", title: "Modo claro", onclick: () => setTheme("light") }, icon("sun", "sm"));
  const dark = el("button", { type: "button", "aria-label": "Modo oscuro", title: "Modo oscuro", onclick: () => setTheme("dark") }, icon("moon", "sm"));
  const node = el("div", { class: "mode", role: "group", "aria-label": "Tema de la app" }, el("span", { class: "thumb", "aria-hidden": "true" }), light, dark);
  const update = () => {
    const t = currentTheme();
    node.dataset.mode = t;
    light.setAttribute("aria-pressed", String(t === "light"));
    dark.setAttribute("aria-pressed", String(t === "dark"));
  };
  scope.watch("link", update);
  update();
  return node;
}

export function Sidebar(route, scope) {
  const house = store.house;
  const rooms = roomsOf(house);
  const { main, others } = roomGroups(house);
  const link = (r) => {
    const s = el("span", { class: "s num" });
    const a = el("a", { href: `#/room/${r.id}`, "aria-current": route.room === r.id ? "page" : null },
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
      el("a", { href: "#/", "aria-current": !route.room && !route.all ? "page" : null }, icon("home", "sm"), el("span", { class: "t" }, "Inicio")),
      rooms.length ? el("p", { class: "eyebrow label" }, "Zonas") : null,
      ...main.map(link),
      others.length ? el("p", { class: "eyebrow label" }, "Otros") : null,
      ...others.map(link)),
    el("div", { class: "bottom" }, ThemeSwitcher(scope), logout),
  ];
}

export function Topbar(route, scope) {
  const room = route.room ? roomsOf(store.house).find((r) => r.id === route.room) : null;
  const all = route.all ? ALL_KINDS[route.all] : null;
  const title = room ? room.name : all ? all.title : store.house.name;
  return [
    room || all
      ? el("button", { class: "icon-btn", type: "button", "aria-label": "Volver", onclick: () => goBack("#/") }, icon("back"))
      : el("span", { class: "icon-btn", "aria-hidden": "true" }, icon("home")),
    el("span", { class: "title" }, title),
    store.house.demo ? el("span", { class: "badge-demo", title: "Casa simulada: ningún estado viene de dispositivos reales" }, "DEMO") : null,
    el("div", { class: "topbar-mode pinned" }, ThemeSwitcher(scope)),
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
    } else if (h?.demo && !route.room && !route.all) {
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
