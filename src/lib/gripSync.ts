/**
 * Grip WebSocket sync client.
 *
 * Connects to the Grip server's /api/ws endpoint and notifies the app when
 * remote files change so the vault can be reloaded without a manual refresh.
 *
 * Event types broadcast by the Grip server:
 *   { type: "file_pushed",   path: string }
 *   { type: "files_deleted", files_deleted: string[] }
 *   { type: "sync_triggered", files_synced: number }
 */

export type GripEvent =
  | { type: "file_pushed"; path: string; file_id?: string; hash?: string; size?: number }
  | { type: "file_synced"; path: string } // legacy alias for file_pushed (older Grip servers)
  | { type: "files_deleted"; files_deleted: string[] }
  | { type: "sync_triggered"; files_synced: number };

export type GripSyncStatus = "connected" | "connecting" | "disconnected" | "error";

export interface GripSyncHandle {
  disconnect: () => void;
}

const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 30_000;
const RECONNECT_JITTER_MS = 1_000;

/**
 * Connect to the Grip WebSocket hub. Reconnects automatically on failure.
 *
 * @param httpUrl  Base Grip server URL, e.g. "http://localhost:8430"
 * @param onEvent  Called for every sync event received
 * @param onStatus Called whenever the connection state changes
 * @param apiKey   Optional Grip API key (passed as ?token= query param)
 * @returns        Handle with a `disconnect()` method
 */
export function connectGripSync(
  httpUrl: string,
  onEvent: (e: GripEvent) => void,
  onStatus: (s: GripSyncStatus) => void,
  apiKey?: string,
): GripSyncHandle {
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const trimmed = httpUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    onStatus("error");
    return { disconnect() { stopped = true; } };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    onStatus("error");
    return { disconnect() { stopped = true; } };
  }
  const wsProto = parsed.protocol === "https:" ? "wss:" : "ws:";
  const base = `${wsProto}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}/api/ws`;
  const wsUrl = apiKey ? `${base}?token=${encodeURIComponent(apiKey)}` : base;

  function connect() {
    if (stopped) return;
    onStatus("connecting");
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      onStatus("error");
      return;
    }

    ws.onopen = () => {
      attempt = 0;
      onStatus("connected");
    };

    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data as string) as GripEvent;
        onEvent(data);
      } catch {
        // Ignore unparseable messages
      }
    };

    ws.onerror = () => {
      onStatus("error");
    };

    ws.onclose = () => {
      if (stopped) return;
      onStatus("disconnected");
      const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS)
        + Math.random() * RECONNECT_JITTER_MS;
      attempt++;
      reconnectTimer = setTimeout(connect, delay);
    };
  }

  connect();

  return {
    disconnect() {
      stopped = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      ws?.close();
      ws = null;
    },
  };
}
