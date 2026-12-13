/**
 * Sandboxed WebWorker host for third-party vault plugins.
 *
 * Vault plugins executed here run inside an isolated module WebWorker with:
 *   - NO `window`, NO `document`, NO `localStorage`, NO `window.electronAPI`
 *   - Structured `postMessage` RPC to a permission-gated subset of `PluginAPI`
 *   - Explicit manifest permissions (`notes:read`, `notes:write`, `editor`, `ui`, `network`)
 *
 * Legacy DOM plugins (which need direct React/DOM access) are disabled by
 * default and only run when the user opts into `allowLegacyDomPlugins`.
 */

import type { PluginAPI } from "@/lib/plugins";
import type { PluginSettingField, PluginSettingType } from "@/store";

export type PluginPermission = "notes:read" | "notes:write" | "editor" | "ui" | "network" | "ai" | "secrets";

const VALID_PERMS = new Set<PluginPermission>([
  "notes:read",
  "notes:write",
  "editor",
  "ui",
  "network",
  "ai",
  "secrets",
]);

const VALID_SETTING_TYPES = new Set<PluginSettingType>([
  "string",
  "secret",
  "number",
  "boolean",
  "select",
]);

/** Validate and sanitize a plugin-declared settingsSchema array. */
export function sanitizeSettingsSchema(raw: unknown): PluginSettingField[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginSettingField[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj.key === "string" ? obj.key.trim() : "";
    const label = typeof obj.label === "string" ? obj.label.trim() : "";
    const type = obj.type as PluginSettingType;
    if (!key || !label || !VALID_SETTING_TYPES.has(type) || seen.has(key)) continue;
    seen.add(key);

    const field: PluginSettingField = { key, label, type };
    if (typeof obj.description === "string" && obj.description.trim()) {
      field.description = obj.description.trim();
    }
    if (typeof obj.placeholder === "string" && obj.placeholder.trim()) {
      field.placeholder = obj.placeholder.trim();
    }
    if (
      typeof obj.defaultValue === "string" ||
      typeof obj.defaultValue === "number" ||
      typeof obj.defaultValue === "boolean"
    ) {
      field.defaultValue = obj.defaultValue;
    }
    if (typeof obj.min === "number" && Number.isFinite(obj.min)) field.min = obj.min;
    if (typeof obj.max === "number" && Number.isFinite(obj.max)) field.max = obj.max;
    if (typeof obj.step === "number" && Number.isFinite(obj.step)) field.step = obj.step;
    if (type === "select" && Array.isArray(obj.options)) {
      const opts: { label: string; value: string }[] = [];
      for (const o of obj.options) {
        if (o && typeof o === "object") {
          const rec = o as Record<string, unknown>;
          if (typeof rec.label === "string" && typeof rec.value === "string") {
            opts.push({ label: rec.label, value: rec.value });
          }
        }
      }
      if (opts.length > 0) field.options = opts;
    }
    out.push(field);
  }
  return out;
}

/**
 * Extract declared permissions from a vault plugin's source before executing it.
 * Supports either:
 *   - `// @permissions notes:read, ui`
 *   - `permissions: ["notes:read", "ui"]`
 * Defaults to `["notes:read", "ui"]` if undeclared.
 */
export function parseDeclaredPermissions(source: string): PluginPermission[] {
  const found = new Set<PluginPermission>();

  const pragma = source.match(/\/\/\s*@permissions\s+([^\n]+)/i);
  if (pragma) {
    for (const raw of pragma[1].split(/[,\s]+/)) {
      const p = raw.trim() as PluginPermission;
      if (VALID_PERMS.has(p)) found.add(p);
    }
  }

  const prop = source.match(/permissions\s*:\s*\[([^\]]*)\]/);
  if (prop) {
    for (const m of prop[1].matchAll(/["']([^"']+)["']/g)) {
      const p = m[1].trim() as PluginPermission;
      if (VALID_PERMS.has(p)) found.add(p);
    }
  }

  return found.size > 0 ? Array.from(found) : ["notes:read", "ui"];
}

/** Map each RPC method to the permission required to invoke it. */
const METHOD_PERMISSION: Record<string, PluginPermission> = {
  getActiveNote: "notes:read",
  getNotes: "notes:read",
  searchNotes: "notes:read",
  getVaultPath: "notes:read",
  getStarredNoteIds: "notes:read",
  getTags: "notes:read",
  renderTemplate: "notes:read",
  openNote: "ui",
  showNotice: "ui",
  registerCommand: "ui",
  getSetting: "ui",
  setSetting: "ui",
  updateNoteContent: "notes:write",
  createNote: "notes:write",
  upsertNote: "notes:write",
  deleteNote: "notes:write",
  getSelection: "editor",
  insertText: "editor",
  replaceSelection: "editor",
  wrapSelection: "editor",
  completeAI: "ai",
  getSecret: "secrets",
  setSecret: "secrets",
};

export interface SandboxedPluginHandle {
  id: string;
  name: string;
  version: string;
  permissions: PluginPermission[];
  settingsSchema?: PluginSettingField[];
  terminate: () => void;
}

/**
 * Build the self-contained module worker bootstrap script that loads the
 * plugin source from a nested blob URL, injects the RPC-backed `api` proxy,
 * and invokes `plugin.onLoad(api)`.
 */
function buildWorkerBootstrap(pluginBlobUrl: string, allowNetwork: boolean): string {
  const blockNetwork = allowNetwork
    ? ""
    : `
      const blocked = () => { throw new Error("Plugin lacks 'network' permission"); };
      const netGlobals = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "importScripts"];
      for (let proto = self; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const key of netGlobals) {
          if (key in proto) {
            try { Object.defineProperty(proto, key, { value: blocked, configurable: false, writable: false }); } catch {}
          }
        }
      }
    `;

  return `
    ${blockNetwork}
    let nextReqId = 1;
    const pending = new Map();
    const commandHandlers = new Map();

    function rpc(method, args = []) {
      const reqId = nextReqId++;
      return new Promise((resolve, reject) => {
        pending.set(reqId, { resolve, reject });
        self.postMessage({ type: "rpc", reqId, method, args });
      });
    }

    const api = {
      getActiveNote: () => rpc("getActiveNote"),
      getNotes: () => rpc("getNotes"),
      openNote: (id) => rpc("openNote", [id]),
      updateNoteContent: (id, content) => rpc("updateNoteContent", [id, content]),
      createNote: (title, content, folder) => rpc("createNote", [title, content, folder]),
      upsertNote: (path, content, title) => rpc("upsertNote", [path, content, title]),
      deleteNote: (id) => rpc("deleteNote", [id]),
      searchNotes: (query) => rpc("searchNotes", [query]),
      getSelection: () => rpc("getSelection"),
      insertText: (text) => rpc("insertText", [text]),
      replaceSelection: (text) => rpc("replaceSelection", [text]),
      wrapSelection: (prefix, suffix) => rpc("wrapSelection", [prefix, suffix]),
      getVaultPath: () => rpc("getVaultPath"),
      getStarredNoteIds: () => rpc("getStarredNoteIds"),
      getTags: () => rpc("getTags"),
      getSetting: (key, defaultValue) => rpc("getSetting", [key, defaultValue]),
      setSetting: (key, value) => rpc("setSetting", [key, value]),
      getSecret: (key) => rpc("getSecret", [key]),
      setSecret: (key, value) => rpc("setSecret", [key, value]),
      completeAI: (messages, options) => rpc("completeAI", [messages, options]),
      renderTemplate: (template, data) => rpc("renderTemplate", [template, data]),
      showNotice: (message, durationMs) => rpc("showNotice", [message, durationMs]),
      registerCommand: (id, label, handler, shortcut) => {
        commandHandlers.set(id, handler);
        return rpc("registerCommand", [id, label, shortcut]);
      },
    };

    let resolveAdmitted = null;
    const admittedPromise = new Promise((res) => { resolveAdmitted = res; });

    self.onmessage = async (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "init-admitted") {
        if (resolveAdmitted) { resolveAdmitted(); resolveAdmitted = null; }
      } else if (msg.type === "rpc-result") {
        const p = pending.get(msg.reqId);
        if (!p) return;
        pending.delete(msg.reqId);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg.result);
      } else if (msg.type === "invoke-command") {
        const fn = commandHandlers.get(msg.commandId);
        if (typeof fn === "function") {
          try { await fn(); } catch (err) { console.warn("[sandboxed-plugin]", err); }
        }
      }
    };

    (async () => {
      try {
        const mod = await import(${JSON.stringify(pluginBlobUrl)});
        const plugin = mod.default ?? mod;
        if (!plugin || typeof plugin.onLoad !== "function") {
          self.postMessage({ type: "init-error", error: "Plugin must export default { id, name, version, onLoad }" });
          return;
        }
        const resolvedId = String(plugin.id || "unnamed-plugin");
        self.postMessage({ type: "init-meta", id: resolvedId });
        await admittedPromise;
        await plugin.onLoad(api);
        self.postMessage({
          type: "init-ok",
          meta: {
            id: resolvedId,
            name: String(plugin.name || plugin.id || "Unnamed Plugin"),
            version: String(plugin.version || "0.0.0"),
            settingsSchema: Array.isArray(plugin.settingsSchema) ? plugin.settingsSchema : undefined,
          },
        });
      } catch (err) {
        self.postMessage({ type: "init-error", error: err instanceof Error ? err.message : String(err) });
      }
    })();
  `;
}

/**
 * Load and execute a vault plugin inside an isolated WebWorker sandbox.
 */
export function loadSandboxedPlugin(
  filename: string,
  source: string,
  permissions: PluginPermission[],
  apiFactory: (pluginId: string) => PluginAPI,
  authorizePluginId?: (pluginId: string) => boolean,
): Promise<SandboxedPluginHandle> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === "undefined") {
      reject(new Error("WebWorker is not available in this environment"));
      return;
    }

    const permSet = new Set<PluginPermission>(permissions);
    const pluginBlob = new Blob([source], { type: "text/javascript" });
    const pluginBlobUrl = URL.createObjectURL(pluginBlob);

    const bootstrap = buildWorkerBootstrap(pluginBlobUrl, permSet.has("network"));
    const workerBlob = new Blob([bootstrap], { type: "text/javascript" });
    const workerUrl = URL.createObjectURL(workerBlob);

    const worker = new Worker(workerUrl, { type: "module" });
    let boundId: string | null = null;
    let api: PluginAPI | null = null;
    let settled = false;

    const cleanupUrls = () => {
      URL.revokeObjectURL(workerUrl);
      URL.revokeObjectURL(pluginBlobUrl);
    };

    const rejectAndTerminate = (err: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        worker.terminate();
        cleanupUrls();
        reject(err);
      } else {
        worker.terminate();
        cleanupUrls();
      }
    };

    const timeout = setTimeout(() => {
      if (!settled) {
        rejectAndTerminate(new Error(`Plugin "${filename}" timed out during sandboxed initialization`));
      }
    }, 10_000);

    worker.onerror = (ev) => {
      if (!settled) {
        rejectAndTerminate(new Error(ev.message || `Worker error in plugin "${filename}"`));
      }
    };

    worker.onmessage = async (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: "init-meta"; id: string }
        | { type: "init-ok"; meta: { id: string; name: string; version: string; settingsSchema?: unknown } }
        | { type: "init-error"; error: string }
        | { type: "rpc"; reqId: number; method: string; args?: unknown[] };

      if (!msg || typeof msg !== "object") return;

      if (msg.type === "init-meta") {
        // Accept init-meta at most once before settlement; never allow identity rebinding.
        if (settled || boundId !== null) {
          rejectAndTerminate(new Error(`Plugin "${filename}" attempted to rebind its identity`));
          return;
        }
        const candidateId = typeof msg.id === "string" ? msg.id.trim() : "";
        if (!candidateId) {
          rejectAndTerminate(new Error(`Plugin "${filename}" declared an empty id`));
          return;
        }
        if (authorizePluginId && !authorizePluginId(candidateId)) {
          rejectAndTerminate(new Error(`Plugin "${candidateId}" is disabled or already loaded`));
          return;
        }
        boundId = candidateId;
        api = apiFactory(boundId);
        worker.postMessage({ type: "init-admitted" });
        return;
      }

      if (msg.type === "init-ok") {
        if (!settled) {
          if (!boundId || !api || msg.meta?.id !== boundId) {
            rejectAndTerminate(new Error(`Plugin "${filename}" init-ok identity mismatch`));
            return;
          }
          settled = true;
          clearTimeout(timeout);
          const schema = sanitizeSettingsSchema(msg.meta.settingsSchema);
          resolve({
            id: boundId,
            name: msg.meta.name,
            version: msg.meta.version,
            permissions,
            settingsSchema: schema.length > 0 ? schema : undefined,
            terminate: () => {
              worker.terminate();
              cleanupUrls();
            },
          });
        }
        return;
      }

      if (msg.type === "init-error") {
        if (!settled) {
          rejectAndTerminate(new Error(msg.error));
        }
        return;
      }

      if (msg.type === "rpc") {
        if (!api || !boundId) {
          worker.postMessage({ type: "rpc-result", reqId: msg.reqId, error: "Plugin not admitted" });
          return;
        }
        const required = METHOD_PERMISSION[msg.method];
        if (!required) {
          worker.postMessage({ type: "rpc-result", reqId: msg.reqId, error: `Unknown RPC method: ${msg.method}` });
          return;
        }
        if (!permSet.has(required)) {
          worker.postMessage({
            type: "rpc-result",
            reqId: msg.reqId,
            error: `Permission denied: "${msg.method}" requires "${required}"`,
          });
          return;
        }
        try {
          const args = Array.isArray(msg.args) ? msg.args : [];
          let result: unknown;
          if (msg.method === "registerCommand") {
            const [cmdId, label, shortcut] = args as [string, string, string | undefined];
            api.registerCommand(
              String(cmdId),
              String(label),
              () => worker.postMessage({ type: "invoke-command", commandId: String(cmdId) }),
              shortcut ? String(shortcut) : undefined,
            );
            result = true;
          } else {
            const fn = (api as unknown as Record<string, (...a: unknown[]) => unknown>)[msg.method];
            result = typeof fn === "function" ? await fn(...args) : undefined;
          }
          worker.postMessage({ type: "rpc-result", reqId: msg.reqId, result });
        } catch (err) {
          worker.postMessage({
            type: "rpc-result",
            reqId: msg.reqId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };
  });
}
