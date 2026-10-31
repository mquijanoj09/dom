// Service worker mínimo: guarda la interfaz para que abra al instante.
// Los datos de la casa (/api y /ws) nunca se guardan, siempre vienen del puente.
const CACHE = "casa-v26";
const SHELL = [
  "/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/css/app.css",
  "/js/main.js", "/js/nav.js", "/js/api.js", "/js/store.js", "/js/model.js", "/js/commands.js",
  "/js/ui/dom.js", "/js/ui/slider.js", "/js/ui/sheet.js", "/js/ui/lights.js", "/js/ui/curtains.js",
  "/js/ui/audio.js", "/js/ui/misc.js", "/js/ui/visualizer.js", "/js/ui/home.js", "/js/ui/room.js", "/js/ui/shell.js", "/js/ui/tv.js", "/js/ui/sound.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname === "/ws") return;

  // Red primero, para que los cambios de la interfaz lleguen; si no hay red, usa lo guardado.
  // "no-cache" revalida con el puente en vez de aceptar una copia vieja de la caché del navegador.
  event.respondWith(
    fetch(event.request, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(event.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
