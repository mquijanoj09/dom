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
  // 'depth': cuántas pantallas hay detrás dentro de la app, para que "Volver" sepa si puede ir atrás.
  const depth = (history.state?.depth || 0) + (replace ? 0 : 1);
  history[replace ? "replaceState" : "pushState"]({ depth }, "", hash);
  listeners.forEach((fn) => fn());
}

/**
 * Volver a la pantalla anterior (por ejemplo, de un cuarto a "Todas las luces" si se entró desde ahí).
 * Si se abrió la app directamente en esta pantalla, no hay a dónde volver: va a 'fallback'.
 */
export function goBack(fallback = "#/") {
  if (history.state?.depth > 0) history.back();
  else navigate(fallback, { replace: true });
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
