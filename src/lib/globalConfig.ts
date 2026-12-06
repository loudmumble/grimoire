/**
 * Global config storage for Grimoire (settings that are not vault-specific,
 * e.g. recent vaults, plugin settings, vault-trust flags).
 *
 * Desktop: persisted to ~/.grimoire/ via Electron IPC.
 * Mobile/web: there is no Electron IPC, so we fall back to localStorage, which
 * the Capacitor WebView persists across app restarts. Without this fallback,
 * recent vaults (and other global config) silently vanished on every cold start.
 */

function getElectronAPI() {
  if (typeof window !== "undefined" && window.electronAPI) {
    return window.electronAPI;
  }
  return null;
}

const WEB_PREFIX = "grimoire-config:";

export function loadGlobalConfig<T>(key: string, fallback: T): T {
  try {
    const api = getElectronAPI();
    if (api && api.readConfigSync) {
      const raw = api.readConfigSync(key);
      if (raw) return JSON.parse(raw) as T;
      return fallback;
    }
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(WEB_PREFIX + key);
      if (raw) return JSON.parse(raw) as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveGlobalConfig<T>(key: string, data: T): void {
  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("window") === "secondary") return;
  try {
    const str = JSON.stringify(data, null, 2);
    const api = getElectronAPI() as (ReturnType<typeof getElectronAPI> & {
      writeConfigAsync?: (key: string, data: string) => Promise<boolean>;
    }) | null;
    if (api?.writeConfigAsync) {
      void api.writeConfigAsync(key, str)
        .then((ok) => {
          if (ok === false) {
            console.warn(`Failed to save global config ${key}: write returned false`);
          }
        })
        .catch((err) => {
          console.warn(`Failed to save global config ${key}:`, err);
        });
      return;
    }
    if (api?.writeConfigSync) {
      api.writeConfigSync(key, str);
      return;
    }
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(WEB_PREFIX + key, str);
    }
  } catch (err) {
    console.warn(`Failed to save global config ${key}:`, err);
  }
}

export async function saveGlobalConfigAsync<T>(key: string, data: T): Promise<boolean> {
  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("window") === "secondary") return true;
  try {
    const str = JSON.stringify(data, null, 2);
    const api = getElectronAPI() as (ReturnType<typeof getElectronAPI> & {
      writeConfigAsync?: (key: string, data: string) => Promise<boolean>;
    }) | null;
    if (api?.writeConfigAsync) {
      const ok = await api.writeConfigAsync(key, str);
      if (ok === false) {
        console.warn(`Failed to save global config ${key}: write returned false`);
        return false;
      }
      return true;
    }
    if (api?.writeConfigSync) {
      return (api.writeConfigSync(key, str) as unknown) !== false;
    }
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(WEB_PREFIX + key, str);
    }
    return true;
  } catch (err) {
    console.warn(`Failed to save global config ${key}:`, err);
    return false;
  }
}
