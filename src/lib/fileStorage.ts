/**
 * File-based storage adapter for Zustand persist middleware.
 * Replaces localStorage with ~/.grimoire/ JSON files via Electron IPC.
 * Falls back to Capacitor Filesystem on mobile.
 */

function getElectronAPI() {
  if (typeof window !== "undefined" && window.electronAPI) {
    return window.electronAPI;
  }
  return null;
}

const pendingWrites = new Map<string, string>();
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
let unloadHooked = false;

function flushPendingSync(): void {
  const api = getElectronAPI();
  if (!api?.writeConfigSync) return;
  for (const [fullKey, str] of pendingWrites) {
    const t = writeTimers.get(fullKey);
    if (t) { clearTimeout(t); writeTimers.delete(fullKey); }
    try { api.writeConfigSync(fullKey, str); } catch { /* ignore */ }
  }
  pendingWrites.clear();
}

function ensureUnloadHook(): void {
  if (unloadHooked || typeof window === "undefined") return;
  unloadHooked = true;
  window.addEventListener("beforeunload", flushPendingSync);
  window.addEventListener("pagehide", flushPendingSync);
}

export function createFileStorage(name: string) {
  return {
    getItem: async (key: string) => {
      try {
        const api = getElectronAPI();
        if (api && api.readConfigSync) {
          const raw = api.readConfigSync(`${name}_${key}`);
          return raw ? JSON.parse(raw) : null;
        }
        try {
          const { Filesystem, Directory, Encoding } = await import("@capacitor/filesystem");
          const result = await Filesystem.readFile({
            path: `.grimoire/${name}_${key}.json`,
            directory: Directory.Data,
            encoding: Encoding.UTF8,
          });
          return JSON.parse(result.data as string);
        } catch {
          return null;
        }
      } catch {
        return null;
      }
    },
    setItem: async (key: string, value: unknown): Promise<void> => {
      if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("window") === "secondary") return;
      try {
        const str = JSON.stringify(value);
        const api = getElectronAPI();
        const fullKey = `${name}_${key}`;
        if (api && (api.writeConfigAsync || api.writeConfigSync)) {
          ensureUnloadHook();
          pendingWrites.set(fullKey, str);
          const prev = writeTimers.get(fullKey);
          if (prev) clearTimeout(prev);
          writeTimers.set(fullKey, setTimeout(() => {
            writeTimers.delete(fullKey);
            const data = pendingWrites.get(fullKey);
            if (data === undefined) return;
            pendingWrites.delete(fullKey);
            if (api.writeConfigAsync) {
              void api.writeConfigAsync(fullKey, data);
            } else if (api.writeConfigSync) {
              api.writeConfigSync(fullKey, data);
            }
          }, 300));
          return;
        }
        try {
          const { Filesystem, Directory, Encoding } = await import("@capacitor/filesystem");
          await Filesystem.writeFile({
            path: `.grimoire/${fullKey}.json`,
            data: str,
            directory: Directory.Data,
            encoding: Encoding.UTF8,
            recursive: true,
          });
        } catch { /* ignore */ }
      } catch { /* ignore */ }
    },
    removeItem: async (key: string): Promise<void> => {
      if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("window") === "secondary") return;
      try {
        const fullKey = `${name}_${key}`;
        pendingWrites.delete(fullKey);
        const prev = writeTimers.get(fullKey);
        if (prev) { clearTimeout(prev); writeTimers.delete(fullKey); }
        const api = getElectronAPI();
        if (api && api.writeConfigAsync) {
          await api.writeConfigAsync(fullKey, "null");
          return;
        }
        if (api && api.writeConfigSync) {
          api.writeConfigSync(fullKey, "null");
          return;
        }
        try {
          const { Filesystem, Directory } = await import("@capacitor/filesystem");
          await Filesystem.deleteFile({
            path: `.grimoire/${fullKey}.json`,
            directory: Directory.Data,
          });
        } catch { /* ignore */ }
      } catch { /* ignore */ }
    },
  };
}
