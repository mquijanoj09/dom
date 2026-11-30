// Arranque: conexión en vivo, enrutador por hash y montaje de la vista.
//
// Rutas:  #/            inicio (2D)
//         #/room/<id>   un cuarto (2D)
//         #/3d          modo 3D (por ahora, "próximamente")
// Cada modo tiene su propio renderizador en VIEWS; el 3D podrá reemplazar el suyo sin tocar la navegación.

import { connectLive, token } from "./api.js";
import { store, Scope, setSnapshot, setDeviceState, setLink, setBridgeUp } from "./store.js";
import { roomsOf } from "./model.js";
import { el, reducedMotion } from "./ui/dom.js";
import { navigate, onRouteChange } from "./nav.js";
import { initSheet, closeSheet } from "./ui/sheet.js";
import { HomeOverview } from "./ui/home.js";
import { RoomDetail, forgetRoomFilters } from "./ui/room.js";
import { AllDevices, ALL_KINDS } from "./ui/all.js";
import { Sidebar, Topbar, Banners, ComingSoon3D } from "./ui/shell.js";

const $ = (id) => document.getElementById(id);
let scope = new Scope();
let last2d = "#/";
let rendered = null;
let banners = null;

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "3d") return { mode: "3d", room: null };
  if (parts[0] === "room" && parts[1]) return { mode: "2d", room: decodeURIComponent(parts[1]) };
  // Toda la casa por categoría: #/all/luces, #/all/sonido, #/all/cortinas.
  if (parts[0] === "all" && parts[1]) return { mode: "2d", room: null, all: parts[1] };
  return { mode: "2d", room: null };
}

const nav = {
  mode(m) {
    navigate(m === "3d" ? "#/3d" : last2d);
  },
};

const VIEWS = {
  "2d": (route, s) => (route.room ? RoomDetail(route.room, s) : route.all ? AllDevices(route.all, s) : HomeOverview(s)),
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
  if (!banners) {
    banners = Banners();
    $("banners").replaceChildren(banners.el);
  }
  banners.setRoute(route);
  const content = VIEWS[route.mode](route, scope);
  // Cada vista puede dejar sus controles en el dock inferior; si no trae ninguno, el dock no se muestra.
  const dock = $("dock");
  const wasHidden = dock.hidden;
  dock.replaceChildren(...(content.dock ? [content.dock] : []));
  dock.hidden = !content.dock;
  // Al cambiar de vista el dock vuelve a su tamaño sin el rebote del resorte; solo entra animado si no estaba.
  if (!sameRoute) {
    dock.style.transition = "none";
    dock.classList.remove("compact");
    void dock.offsetWidth;
    dock.style.transition = "";
    dock.classList.toggle("entering", wasHidden && !dock.hidden && animate);
  }
  $("app").classList.toggle("has-dock", Boolean(content.dock));
  if (!animate || sameRoute) content.style.animation = "none";
  $("view").replaceChildren(content);

  const room = route.room && roomsOf(store.house).find((r) => r.id === route.room);
  const page = route.all && ALL_KINDS[route.all]?.title;
  document.title = route.mode === "3d" ? `3D · ${store.house.name}` : room ? `${room.name} · ${store.house.name}` : page ? `${page} · ${store.house.name}` : store.house.name;

  if (sameRoute) {
    window.scrollTo(0, scrollY); // un snapshot nuevo (reconexión) no debe mover la pantalla
  } else {
    window.scrollTo(0, 0);
    lastY = 0;
    $("topbar").classList.remove("scrolled");
    if (rendered !== null) $("view").focus({ preventScroll: true }); // lectores de pantalla: anuncia la nueva vista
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

// --- última foto de la casa en el dispositivo -----------------------------------------
// Al abrir la app (o si iOS la recarga por su cuenta) se dibuja al instante con lo último conocido, sin
// pasar por la pantalla de "Conectando". El puente la reemplaza en cuanto responde.

const SNAPSHOT_KEY = "casa-snapshot";
const saveSnapshot = () => {
  try { if (store.house) localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(store.house)); } catch { /* sin almacenamiento */ }
};
const savedSnapshot = () => {
  try { return JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || "null"); } catch { return null; }
};
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveSnapshot(); });
window.addEventListener("pagehide", saveSnapshot);

// --- arranque -----------------------------------------------------------------------

initSheet();

let opened = false;
const live = connectLive({
  open() {
    opened = true;
    hideAuth();
    setBridgeUp(true);
    if (rendered !== null) hideSplash();
  },
  message(msg) {
    if (msg.type === "snapshot") {
      setSnapshot(msg);
      saveSnapshot();
      render({ animate: rendered === null && splashGone });
      hideSplash();
    } else if (msg.type === "state") {
      setDeviceState(msg.id, msg.state);
    } else if (msg.type === "link") {
      setLink({ state: msg.state, detail: msg.detail });
    }
  },
  close() {
    opened = true;
    setBridgeUp(false);
  },
  unauthorized() { hideSplash(); showAuth(); },
});

$("auth").addEventListener("submit", (event) => {
  event.preventDefault();
  token.set($("token").value.trim());
  $("token").value = "";
  live.connect();
});

// Cambio de pantalla: fundido cruzado entre la vista vieja y la nueva (View Transitions, iOS 18 y Chrome),
// así nunca queda la pantalla vacía en medio. Donde no existe, la vista nueva entra con un fundido corto.
onRouteChange(() => {
  if (location.hash === rendered) return; // atrás dispara popstate y hashchange: se dibuja una vez
  closeSheet({ immediate: true });
  if (document.startViewTransition && !reducedMotion() && rendered !== null) {
    // Si se toca otra zona antes de que termine, la anterior se salta (la vista se dibuja igual).
    document.startViewTransition(() => render({ animate: false })).ready.catch(() => {});
  } else {
    render();
  }
});

// El anillo de foco es para quien usa teclado. Con el dedo, iOS lo pintaba al abrir y cerrar hojas
// (la X y el botón de zonas quedaban con fondo azul, como recién tocados).
document.addEventListener("pointerdown", () => { document.documentElement.dataset.input = "pointer"; }, true);
document.addEventListener("keydown", () => { document.documentElement.dataset.input = "key"; }, true);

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

// --- pantalla de carga ----------------------------------------------------------------
// Al abrir la app (una vez por sesión) se ve el logo mientras se conecta. Se queda lo justo para que la
// animación se lea y se va en cuanto hay casa que mostrar; si el puente tarda, sale igual a los 4 s.

const splash = $("splash");
const splashStart = performance.now();
let splashGone = !splash || document.documentElement.classList.contains("no-splash");
function hideSplash() {
  if (splashGone) return;
  splashGone = true;
  try { sessionStorage.setItem("dom-splash", "1"); } catch { /* se verá otra vez, no pasa nada */ }
  setTimeout(() => {
    splash.classList.add("out");
    splash.addEventListener("animationend", () => splash.remove(), { once: true });
  }, Math.max(0, 1400 - (performance.now() - splashStart)));
}
if (splashGone) splash?.remove();
else setTimeout(hideSplash, 4000);

// Primer dibujo: la última foto guardada, sin animación. Mientras el puente responde se da por conectado
// (en la red de casa tarda milisegundos); si no responde pronto, se marca sin conexión como siempre.
const saved = savedSnapshot();
if (saved?.devices) {
  setSnapshot(saved);
  store.bridgeUp = true;
  render({ animate: false });
  setTimeout(() => { if (!opened) setBridgeUp(false); }, 1500);
}

// Sin foto guardada (primera vez): un aviso discreto, solo si tarda.
setTimeout(() => {
  if (rendered === null) $("view").replaceChildren(el("div", { class: "view", style: { paddingTop: "40px", color: "var(--ink-3)" } }, "Conectando con la casa…"));
}, 700);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => { /* la app funciona igual sin instalarse */ });
}

live.connect();
