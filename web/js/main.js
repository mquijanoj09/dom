// Arranque: conexión en vivo, enrutador por hash y montaje de la vista.
//
// Rutas:  #/            inicio (2D)
//         #/room/<id>   un cuarto (2D)
//         #/3d          modo 3D (por ahora, "próximamente")
// Cada modo tiene su propio renderizador en VIEWS; el 3D podrá reemplazar el suyo sin tocar la navegación.

import { connectLive, token } from "./api.js";
import { store, Scope, setSnapshot, setDeviceState, setLink, setBridgeUp } from "./store.js";
import { roomsOf } from "./model.js";
import { el } from "./ui/dom.js";
import { initSheet, closeSheet } from "./ui/sheet.js";
import { HomeOverview } from "./ui/home.js";
import { RoomDetail, forgetRoomFilters } from "./ui/room.js";
import { Sidebar, Topbar, Banners, ComingSoon3D } from "./ui/shell.js";

const $ = (id) => document.getElementById(id);
let scope = new Scope();
let last2d = "#/";
let rendered = "";

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "3d") return { mode: "3d", room: null };
  if (parts[0] === "room" && parts[1]) return { mode: "2d", room: decodeURIComponent(parts[1]) };
  return { mode: "2d", room: null };
}

const nav = {
  mode(m) {
    if (m === "3d") location.hash = "#/3d";
    else location.hash = last2d;
  },
};

const VIEWS = {
  "2d": (route, s) => (route.room ? RoomDetail(route.room, s) : HomeOverview(s)),
  "3d": () => ComingSoon3D(nav),
};

function render({ animate = true } = {}) {
  if (!store.house) return;
  const route = parseRoute();
  if (route.mode === "2d") last2d = location.hash || "#/";
  const key = location.hash;
  const sameRoute = key === rendered;
  const scrollY = window.scrollY;

  if (!sameRoute) forgetRoomFilters(); // al entrar a un cuarto se empieza siempre en "Todo"
  scope.dispose();
  scope = new Scope();
  $("sidebar").replaceChildren(...Sidebar(route, nav, scope));
  $("topbar").replaceChildren(...Topbar(route, nav));
  $("banners").replaceChildren(Banners(scope, route));
  const content = VIEWS[route.mode](route, scope);
  // Cada vista puede dejar sus controles en el dock inferior; si no trae ninguno, el dock no se muestra.
  $("dock").replaceChildren(...(content.dock ? [content.dock] : []));
  $("dock").hidden = !content.dock;
  $("app").classList.toggle("has-dock", Boolean(content.dock));
  if (!animate || sameRoute) content.style.animation = "none";
  $("view").replaceChildren(content);

  const room = route.room && roomsOf(store.house).find((r) => r.id === route.room);
  document.title = route.mode === "3d" ? `3D · ${store.house.name}` : room ? `${room.name} · ${store.house.name}` : store.house.name;

  if (sameRoute) {
    window.scrollTo(0, scrollY); // un snapshot nuevo (reconexión) no debe mover la pantalla
  } else {
    window.scrollTo(0, 0);
    if (rendered) $("view").focus({ preventScroll: true }); // lectores de pantalla: anuncia la nueva vista
  }
  rendered = key;
}

// --- acceso con token ---------------------------------------------------------------

function showAuth() {
  $("auth").hidden = false;
  $("app").hidden = true;
  $("token").focus();
}

function hideAuth() {
  $("auth").hidden = true;
  $("app").hidden = false;
}

// --- arranque -----------------------------------------------------------------------

initSheet();

const live = connectLive({
  open() {
    hideAuth();
    setBridgeUp(true);
  },
  message(msg) {
    if (msg.type === "snapshot") {
      setSnapshot(msg);
      render({ animate: !rendered });
    } else if (msg.type === "state") {
      setDeviceState(msg.id, msg.state);
    } else if (msg.type === "link") {
      setLink({ state: msg.state, detail: msg.detail });
    }
  },
  close() {
    setBridgeUp(false);
  },
  unauthorized: showAuth,
});

$("auth").addEventListener("submit", (event) => {
  event.preventDefault();
  token.set($("token").value.trim());
  $("token").value = "";
  live.connect();
});

window.addEventListener("hashchange", () => {
  closeSheet();
  render();
});

// La barra superior se separa del contenido al desplazarse. El dock se achica al bajar y vuelve al subir
// (o al llegar arriba), como la barra de Instagram; unos píxeles de margen evitan que parpadee.
let lastY = window.scrollY;
const onScroll = () => {
  const y = window.scrollY;
  $("topbar").classList.toggle("scrolled", y > 24);
  if (y < 24) $("dock").classList.remove("compact");
  else if (Math.abs(y - lastY) > 6) $("dock").classList.toggle("compact", y > lastY);
  else return;
  lastY = y;
};
window.addEventListener("scroll", onScroll, { passive: true });

// Primer dibujo mientras llega el estado: un esqueleto discreto.
$("view").replaceChildren(el("div", { class: "view", style: { paddingTop: "40px", color: "var(--ink-3)" } }, "Conectando con la casa…"));

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => { /* la app funciona igual sin instalarse */ });
}

live.connect();
