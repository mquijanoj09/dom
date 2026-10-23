// Comunicación con el puente: HTTP para las órdenes, WebSocket para el estado en vivo.
// La interfaz nunca habla con la CP3; todo pasa por el puente.

export const token = {
  get() { try { return localStorage.getItem("casa-token") || ""; } catch { return ""; } },
  set(v) { try { localStorage.setItem("casa-token", v); } catch { /* sin almacenamiento: se pedirá otra vez */ } },
  clear() { try { localStorage.removeItem("casa-token"); } catch { /* nada que borrar */ } },
};

const authHeaders = () => (token.get() ? { Authorization: "Bearer " + token.get() } : {});
const enc = encodeURIComponent;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized = () => {};

async function post(path, body) {
  let res;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { ...authHeaders(), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "No se pudo hablar con el puente. Revisa que estés en la red de la casa o en la VPN.");
  }
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, (await res.text()) || "La casa no aceptó la orden.");
  return res.json().catch(() => ({}));
}

export const api = {
  action: (id, action) => post(`/api/devices/${enc(id)}/${enc(action)}`),
  set: (id, values) => post(`/api/devices/${enc(id)}/set`, values),
  roomLights: (roomId, action) => post(`/api/rooms/${enc(roomId)}/lights/${enc(action)}`),
  roomOn: (roomId) => post(`/api/rooms/${enc(roomId)}/on`),
  roomOff: (roomId) => post(`/api/rooms/${enc(roomId)}/off`),
  roomShades: (roomId, action) => post(`/api/rooms/${enc(roomId)}/shades/${enc(action)}`),
  houseLights: (action) => post(`/api/house/lights/${enc(action)}`),
  houseAudio: (action) => post(`/api/house/audio/${enc(action)}`),
};

/**
 * Mantiene el WebSocket abierto y reconecta con espera creciente.
 * handlers: { open(), message(msg), close(), unauthorized() }
 */
export function connectLive(handlers) {
  let ws = null;
  let retries = 0;
  let retryTimer = null;
  onUnauthorized = handlers.unauthorized;

  function connect() {
    if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
    clearTimeout(retryTimer);
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const t = token.get();
    let opened = false;
    ws = new WebSocket(`${proto}//${location.host}/ws` + (t ? `?token=${enc(t)}` : ""));

    ws.addEventListener("open", () => {
      opened = true;
      retries = 0;
      handlers.open();
    });
    ws.addEventListener("message", (event) => {
      try { handlers.message(JSON.parse(event.data)); } catch (err) { console.error(err); }
    });
    ws.addEventListener("close", async () => {
      handlers.close();
      if (!opened) {
        // Un WebSocket rechazado no dice por qué. Preguntamos por HTTP para distinguir token malo de falta de red.
        try {
          const res = await fetch("/api/house", { headers: authHeaders() });
          if (res.status === 401) { handlers.unauthorized(); return; }
        } catch { /* sin red: seguimos al reintento */ }
      }
      retries += 1;
      retryTimer = setTimeout(connect, Math.min(1000 * 2 ** Math.min(retries, 4), 15000));
    });
  }

  // Al volver a la app desde segundo plano, reconectar ya en lugar de esperar al temporizador.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (ws && ws.readyState === WebSocket.OPEN) return;
    retries = 0;
    connect();
  });

  return {
    connect() { retries = 0; connect(); },
  };
}
