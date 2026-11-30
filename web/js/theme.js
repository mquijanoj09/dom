// Tema claro / oscuro. Sin elección, la app sigue al sistema; al elegir uno en el selector de la barra superior
// queda guardado en este dispositivo y se aplica con <html data-theme="light|dark"> (ver los bloques por tema del CSS).

import { emit } from "./store.js";

const KEY = "dom-theme";
const COLOR = { light: "#F3F0EA", dark: "#0E0D0C" }; // barra de estado de iOS: el fondo de cada tema

export function storedTheme() {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch { return null; }
}

const systemDark = () => Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);

/** El tema que se está viendo: el elegido o, si no hay, el del sistema. */
export const currentTheme = () => storedTheme() || (systemDark() ? "dark" : "light");
export const isLight = () => currentTheme() === "light";

export function applyTheme() {
  const root = document.documentElement;
  const t = storedTheme();
  if (t) root.dataset.theme = t; else delete root.dataset.theme;
  const color = COLOR[currentTheme()];
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", color));
}

export function setTheme(t) {
  try { localStorage.setItem(KEY, t); } catch { /* sin almacenamiento: vale solo mientras la app está abierta */ }
  applyTheme();
  emit("link"); // lo que se dibuja según el tema (resplandores del plano, selector) se actualiza
}

// Sin tema elegido, seguir los cambios del sistema (por ejemplo, el cambio automático de día a noche).
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
  if (!storedTheme()) { applyTheme(); emit("link"); }
});
