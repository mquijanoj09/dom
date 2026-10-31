// Navegación sin recargar. En la app agregada a la pantalla de inicio, iOS a veces trata el toque en un
// enlace "#/..." como una navegación nueva y vuelve a cargar la página (se ve como un parpadeo). Por eso los
// enlaces internos no navegan solos: se interceptan y se cambia la ruta con history.pushState.

const listeners = new Set();

export function onRouteChange(fn) {
  listeners.add(fn);
}

/** Lleva a una ruta interna ("#/", "#/room/sala"). replace: true no deja entrada en el historial. */
export function navigate(hash, { replace = false } = {}) {
  if (hash === location.hash || (hash === "#/" && !location.hash)) return;
  history[replace ? "replaceState" : "pushState"](null, "", hash);
  listeners.forEach((fn) => fn());
}

// Atrás y adelante (gesto o botón del sistema) y cambios de hash que no pasen por navigate().
window.addEventListener("popstate", () => listeners.forEach((fn) => fn()));
window.addEventListener("hashchange", () => listeners.forEach((fn) => fn()));

document.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const a = event.target.closest?.("a[href^='#']");
  if (!a) return;
  event.preventDefault();
  navigate(a.getAttribute("href"));
});
