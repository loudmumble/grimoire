import type { ReactNode } from "react";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import type { Note, PluginSettingField, PluginSettingType } from "@/store";
import { loadGlobalConfig, saveGlobalConfig, saveGlobalConfigAsync } from "@/lib/globalConfig";
import { getActiveCmEditorView } from "@/components/editor/cmEditorViewRef";
import { completeJSON, streamChat, type ChatMessage } from "@/lib/aiClient";
import { getSecret as getKeychainSecret, setSecret as setKeychainSecret } from "@/lib/secrets";
import { renderTemplate as renderTemplateEngine } from "@/lib/templateEngine";
import {
  loadSandboxedPlugin,
  parseDeclaredPermissions,
  sanitizeSettingsSchema,
  type PluginPermission,
  type SandboxedPluginHandle,
} from "@/lib/pluginWorkerHost";

export type { PluginPermission, PluginSettingField, PluginSettingType };

export interface PluginAIOptions {
  /** Which configured Grimoire AI role to use (defaults to "inline"). */
  role?: "inline" | "agent";
  /** Optional system prompt prepended when `messages` is a string. */
  system?: string;
  /** Pass "json" to request structured JSON output. */
  format?: "json";
}

// ─── Public API surface ───────────────────────────────────────────────────────
// This is what every plugin receives in onLoad().

export interface PluginAPI {
  // Note access
  getActiveNote(): Note | null;
  getNotes(): Note[];
  openNote(id: string): void;

  // Note manipulation
  updateNoteContent(noteId: string, content: string): void;
  createNote(title: string, content: string, folder?: string): string;
  /**
   * Create-or-update a note at a STABLE path (unlike createNote, which uses a
   * timestamp filename). Re-calling with the same path updates in place, so
   * generators (e.g. agent-data pulls) stay idempotent. Returns the note id.
   */
  upsertNote(path: string, content: string, title?: string): string;
  deleteNote(noteId: string): void;
  searchNotes(query: string): Note[];

  // Editor manipulation
  getSelection(): string;
  insertText(text: string): void;
  replaceSelection(text: string): void;
  wrapSelection(prefix: string, suffix?: string): void;

  // Vault info
  getVaultPath(): string | null;
  getStarredNoteIds(): string[];
  getTags(): string[];

  // Registry
  registerCommand(id: string, label: string, handler: () => void, shortcut?: string): void;
  registerView(id: string, title: string, render: () => ReactNode): void;
  registerStatusBarItem(id: string, render: () => ReactNode): void;
  registerRibbonIcon(id: string, icon: string, tooltip: string, handler: () => void): void;

  // Events (returns unsubscribe fn)
  on(event: "note:open" | "note:change" | "note:save" | "vault:load", handler: (note: Note) => void): () => void;

  // Markdown post-processing
  registerMarkdownPostProcessor(id: string, processor: (html: string) => string): void;

  getSetting<T>(key: string, defaultValue: T): T;
  setSetting<T>(key: string, value: T): void;

  /** Read a plugin-namespaced secret from the OS keychain (empty string if unset). */
  getSecret(key: string): Promise<string>;
  /** Store a plugin-namespaced secret in the OS keychain (empty string clears it). */
  setSecret(key: string, value: string): Promise<void>;

  /** Run a completion using Grimoire's configured Inline or Agentic AI provider. */
  completeAI(messages: ChatMessage[] | string, options?: PluginAIOptions): Promise<string>;

  /** Render a template string with {{var}}, {{date:FMT}}, and {{#each list}}...{{/each}}. */
  renderTemplate(template: string, data?: Record<string, unknown>, now?: Date): string;

  // UI helpers
  showNotice(message: string, durationMs?: number): void;
}

// ─── Plugin manifest ──────────────────────────────────────────────────────────

export interface GrimoirePlugin {
  id: string;
  name: string;
  version: string;
  permissions?: PluginPermission[];
  settingsSchema?: PluginSettingField[];
  onLoad(api: PluginAPI): void;
  onUnload?(): void;
}

// ─── Shared plugin settings & secrets helpers (used by Settings UI & PluginAPI) ─

export function getPluginSettingValue<T>(pluginId: string, key: string, defaultValue: T): T {
  const storageKey = `grimoire-plugin:${pluginId}:${key}`;
  try {
    const raw = loadGlobalConfig<string | null>(storageKey, null);
    return raw !== null ? (JSON.parse(raw) as T) : defaultValue;
  } catch (err) {
    console.warn(`Plugin setting parse failed for "${pluginId}:${key}":`, err);
    return defaultValue;
  }
}

export function setPluginSettingValue<T>(pluginId: string, key: string, value: T): void {
  saveGlobalConfig(`grimoire-plugin:${pluginId}:${key}`, JSON.stringify(value));
}

function pluginSecretKey(pluginId: string, key: string): `plugin:${string}:${string}` {
  const safePlugin = pluginId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `plugin:${safePlugin}:${safeKey}`;
}

export function getPluginSecretValue(pluginId: string, key: string): Promise<string> {
  return getKeychainSecret(pluginSecretKey(pluginId, key));
}

export function setPluginSecretValue(pluginId: string, key: string, value: string): Promise<void> {
  return setKeychainSecret(pluginSecretKey(pluginId, key), value);
}

// ─── API factory ─────────────────────────────────────────────────────────────

// ─── Plugin registries (global, survive across API instances) ─────────────────

const markdownPostProcessors = new Map<string, (html: string) => string>();
const pluginEventUnsubs = new Set<() => void>();
const ribbonIcons: { id: string; icon: string; tooltip: string; handler: () => void; pluginId: string }[] = [];

/** Apply all registered markdown post-processors to HTML. */
export function applyPostProcessors(html: string): string {
  for (const processor of markdownPostProcessors.values()) {
    html = processor(html);
  }
  return html;
}

// Ribbon icons live outside the store, so the ribbon subscribes here to
// re-render when a plugin adds one after first paint (P1-6).
const ribbonListeners = new Set<() => void>();
let ribbonSnapshot: typeof ribbonIcons = [];
function notifyRibbon() {
  ribbonSnapshot = [...ribbonIcons];
  for (const l of ribbonListeners) l();
}
export function subscribeRibbonIcons(listener: () => void): () => void {
  ribbonListeners.add(listener);
  return () => { ribbonListeners.delete(listener); };
}

/** Get registered ribbon icons for rendering (stable snapshot). */
export function getRibbonIcons() {
  return ribbonSnapshot;
}

/** Get registered plugin views. */
export function getPluginViews() {
  return useStore.getState().pluginViews;
}

/** Get registered plugin status items. */
export function getPluginStatusItems() {
  return useStore.getState().pluginStatusItems;
}

/** The CodeMirror view, when Source or Vim mode is the visible editor. */
function activeCodeMirror() {
  const st = useStore.getState();
  if (!(st.vimMode || st.editorMode === "source")) return null;
  return getActiveCmEditorView();
}

function makeAPI(pluginId: string): PluginAPI {
  const store = () => useStore.getState();

  return {
    getActiveNote() {
      const s = store();
      const id = s.activeTabId ?? s.activeNoteId;
      const note = s.notes.find((n) => n.id === id);
      if (!note) return null;
      // Give plugins the live text, not the (often empty) notes[].content.
      return { ...note, content: s.noteContent.get(note.id) ?? note.content };
    },
    getNotes: () => store().notes,
    openNote: (id) => store().openNoteRespectingSetting(id),

    // Note manipulation
    updateNoteContent(noteId, content) {
      const words = content.trim().split(/\s+/).filter(Boolean).length;
      store().updateNote(noteId, { content, wordCount: words });
      store().forceSetNoteContent(noteId, content);
      const vp = store().vaultPath;
      const note = store().notes.find((n) => n.id === noteId);
      if (vp && note) {
        void import("@/lib/vault").then(({ writeNote }) => {
          writeNote(vp, note.path || noteId, content).catch((err) => {
            console.warn(`[grimoire] updateNoteContent: failed to persist "${noteId}":`, err);
          });
        });
      }
    },
    createNote(title, content, folder) {
      const id = folder ? `${folder}/${Date.now()}.md` : `${Date.now()}.md`;
      const now = Date.now();
      const words = content.trim().split(/\s+/).filter(Boolean).length;
      store().addNote({ id, title, content, path: id, tags: [], createdAt: now, updatedAt: now, wordCount: words });
      const vaultPath = store().vaultPath;
      if (vaultPath) {
        invoke("write_file", { vault: vaultPath, path: id, content }).catch((err: unknown) => {
          console.warn(`[grimoire] createNote: failed to persist "${id}":`, err);
        });
      }
      return id;
    },
    upsertNote(path, content, title) {
      const s = store();
      const p = path.endsWith(".md") ? path : `${path}.md`;
      const existing = s.notes.find((n) => n.path === p || n.id === p);
      const now = Date.now();
      const words = content.trim().split(/\s+/).filter(Boolean).length;
      if (existing) {
        s.updateNote(existing.id, { content, wordCount: words, updatedAt: now });
        s.forceSetNoteContent(existing.id, content);
        s.bumpExternalVersion(existing.id); // remount if the note is open
      } else {
        const t = title ?? (p.split("/").pop() ?? p).replace(/\.md$/i, "");
        s.addNote({ id: p, title: t, content, path: p, tags: [], createdAt: now, updatedAt: now, wordCount: words });
      }
      const vp = s.vaultPath;
      if (vp) {
        void import("@/lib/vault").then(({ writeNote }) => {
          writeNote(vp, p, content).catch((err) => {
            console.warn(`[grimoire] upsertNote: failed to persist "${p}":`, err);
          });
        });
      }
      return existing ? existing.id : p;
    },
    deleteNote(noteId) {
      const s = store();
      const note = s.notes.find((n) => n.id === noteId);
      s.deleteNote(noteId);
      if (s.vaultPath && note) {
        invoke("delete_file", { vault: s.vaultPath, path: note.path }).catch((err: unknown) => {
          console.warn(`[grimoire] deleteNote: failed to delete "${note.path}":`, err);
        });
      }
    },
    searchNotes(query) {
      const lower = query.toLowerCase();
      // Match title, live text for loaded notes, else the metadata snippet/tags
      // (notes[].content is "" for lazily loaded notes — P1-1).
      const s = store();
      return s.notes.filter((n) => {
        if (n.title.toLowerCase().includes(lower)) return true;
        const live = s.noteContent.get(n.id);
        if (live !== undefined) return live.toLowerCase().includes(lower);
        const meta = s.noteMeta.get(n.id);
        return !!meta && (meta.snippet.toLowerCase().includes(lower) || meta.tags.some((t) => t.toLowerCase().includes(lower)));
      });
    },

    // Editor manipulation. WYSIWYG uses ProseMirror; Source and Vim modes use
    // CodeMirror — these used to no-op outside WYSIWYG (P1-6).
    getSelection() {
      const cm = activeCodeMirror();
      if (cm) {
        const { from, to } = cm.state.selection.main;
        return cm.state.sliceDoc(from, to);
      }
      return window.getSelection()?.toString() ?? "";
    },
    insertText(text) {
      const cm = activeCodeMirror();
      if (cm) {
        const { from } = cm.state.selection.main;
        cm.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length } });
        cm.focus();
        return;
      }
      void import("@/components/editor/GrimoireEditor").then(({ getActiveEditorView }) => {
        const view = getActiveEditorView();
        if (!view) return;
        const { from } = view.state.selection;
        view.dispatch(view.state.tr.replaceWith(from, from, view.state.schema.text(text)));
        view.focus();
      });
    },
    replaceSelection(text) {
      const cm = activeCodeMirror();
      if (cm) {
        const { from, to } = cm.state.selection.main;
        cm.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
        cm.focus();
        return;
      }
      void import("@/components/editor/GrimoireEditor").then(({ getActiveEditorView }) => {
        const view = getActiveEditorView();
        if (!view) return;
        const { from, to } = view.state.selection;
        view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.text(text)));
        view.focus();
      });
    },
    wrapSelection(prefix, suffix) {
      const cm = activeCodeMirror();
      if (cm) {
        const { from, to } = cm.state.selection.main;
        const wrapped = prefix + cm.state.sliceDoc(from, to) + (suffix ?? prefix);
        cm.dispatch({ changes: { from, to, insert: wrapped } });
        cm.focus();
        return;
      }
      void import("@/components/editor/GrimoireEditor").then(({ getActiveEditorView }) => {
        const view = getActiveEditorView();
        if (!view) return;
        const { from, to } = view.state.selection;
        const selected = view.state.doc.textBetween(from, to, "\n");
        const wrapped = prefix + selected + (suffix ?? prefix);
        view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.text(wrapped)));
        view.focus();
      });
    },

    // Vault info
    getVaultPath: () => store().vaultPath,
    getStarredNoteIds: () => store().starredNoteIds,
    getTags() {
      const tags = new Set<string>();
      for (const note of store().notes) {
        for (const tag of note.tags) tags.add(tag);
      }
      return [...tags].sort();
    },

    registerCommand(id, label, handler, shortcut) {
      store().registerPluginCommand({
        id: `${pluginId}:${id}`,
        label,
        handler,
        shortcut,
        pluginId,
      });
    },
    registerView(id, title, render) {
      store().registerPluginView({
        id: `${pluginId}:${id}`,
        title,
        render,
        pluginId,
      });
    },
    registerStatusBarItem(id, render) {
      store().registerPluginStatusItem({
        id: `${pluginId}:${id}`,
        render,
        pluginId,
      });
    },
    registerRibbonIcon(id, icon, tooltip, handler) {
      const fullId = `${pluginId}:${id}`;
      const idx = ribbonIcons.findIndex((r) => r.id === fullId);
      if (idx >= 0) ribbonIcons[idx] = { id: fullId, icon, tooltip, handler, pluginId };
      else ribbonIcons.push({ id: fullId, icon, tooltip, handler, pluginId });
      notifyRibbon();
    },

    // Events. They watched `activeNoteId`, which nothing set, so none fired;
    // note:change watched updatedAt, which only moves on save (P1-6).
    on(event, handler) {
      const activeId = (st: ReturnType<typeof store>) => st.activeTabId ?? st.activeNoteId;
      const withLive = (st: ReturnType<typeof store>, n: Note): Note => ({ ...n, content: st.noteContent.get(n.id) ?? n.content });
      let prevId: string | null = null;
      let prevContent: string | undefined;
      let prevUnsaved = new Set<string>();
      let prevVault: string | null = null;
      let prevNotesLoaded = false;
      const unsub = useStore.subscribe((state) => {
        const id = activeId(state);
        const active = id ? state.notes.find((n) => n.id === id) ?? null : null;
        if (event === "note:open") {
          if (active && active.id !== prevId) handler(withLive(state, active));
        } else if (event === "note:change") {
          const content = id ? state.noteContent.get(id) : undefined;
          if (active && active.id === prevId && content !== undefined && prevContent !== undefined && content !== prevContent) {
            handler(withLive(state, active));
          }
          prevContent = content;
        } else if (event === "note:save") {
          // A note left the unsaved set → it was written to disk.
          for (const savedId of prevUnsaved) {
            if (!state.unsavedNoteIds.has(savedId)) {
              const n = state.notes.find((x) => x.id === savedId);
              if (n) handler(withLive(state, n));
            }
          }
          prevUnsaved = new Set(state.unsavedNoteIds);
        } else if (event === "vault:load") {
          const loaded = !state.vaultLoading && state.notes.length > 0;
          if (loaded && (!prevNotesLoaded || state.vaultPath !== prevVault)) {
            const first = active ?? state.notes[0];
            if (first) handler(withLive(state, first));
          }
          prevNotesLoaded = loaded;
          prevVault = state.vaultPath;
        }
        prevId = id;
      });
      const wrappedUnsub = () => {
        pluginEventUnsubs.delete(wrappedUnsub);
        unsub();
      };
      pluginEventUnsubs.add(wrappedUnsub);
      return wrappedUnsub;
    },

    registerMarkdownPostProcessor(id, processor) {
      markdownPostProcessors.set(`${pluginId}:${id}`, processor);
    },

    getSetting<T>(key: string, defaultValue: T): T {
      return getPluginSettingValue(pluginId, key, defaultValue);
    },
    setSetting<T>(key: string, value: T) {
      setPluginSettingValue(pluginId, key, value);
    },

    getSecret(key: string): Promise<string> {
      return getPluginSecretValue(pluginId, key);
    },
    setSecret(key: string, value: string): Promise<void> {
      return setPluginSecretValue(pluginId, key, value);
    },

    async completeAI(messages: ChatMessage[] | string, options: PluginAIOptions = {}): Promise<string> {
      const s = store();
      const roleCfg = options.role === "agent" ? s.agentAI : s.inlineAI;
      const chatMessages: ChatMessage[] =
        typeof messages === "string"
          ? [
              ...(options.system?.trim() ? [{ role: "system" as const, content: options.system.trim() }] : []),
              { role: "user" as const, content: messages },
            ]
          : messages;

      if (options.format === "json") {
        return completeJSON(roleCfg, chatMessages);
      }
      let out = "";
      for await (const chunk of streamChat(roleCfg, chatMessages)) {
        out += chunk;
      }
      return out;
    },

    renderTemplate(template: string, data?: Record<string, unknown>, now?: Date): string {
      return renderTemplateEngine(template, data, now);
    },

    showNotice(message, durationMs = 3000) {
      const el = document.createElement("div");
      el.textContent = message;
      Object.assign(el.style, {
        position: "fixed", bottom: "40px", left: "50%", transform: "translateX(-50%)",
        background: "var(--surface)", color: "var(--text)", padding: "8px 16px",
        borderRadius: "8px", fontSize: "12px", border: "1px solid var(--overlay)",
        boxShadow: "0 4px 16px rgba(0,0,0,0.3)", zIndex: "9999",
        transition: "opacity 0.3s", opacity: "1",
      });
      document.body.appendChild(el);
      setTimeout(() => {
        el.style.opacity = "0";
        setTimeout(() => el.remove(), 300);
      }, durationMs);
    },
  };
}

// ─── Vault trust (hash-pinned per plugin file) ───────────────────────────────

const TRUST_KEY_PREFIX = "grimoire-plugin-trust:";
const TRUST_HASHES_PREFIX = "grimoire-plugin-hashes:";

function getVaultTrustKey(vaultPath: string): string {
  return TRUST_KEY_PREFIX + vaultPath;
}

function getVaultHashesKey(vaultPath: string): string {
  return TRUST_HASHES_PREFIX + vaultPath;
}

async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Deterministic fallback if SubtleCrypto is unavailable in test env
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function getTrustedHashes(vaultPath: string): Record<string, string> {
  return loadGlobalConfig<Record<string, string>>(getVaultHashesKey(vaultPath), {});
}

export function isVaultTrusted(vaultPath: string): boolean {
  return loadGlobalConfig<string | null>(getVaultTrustKey(vaultPath), null) === "trusted";
}

export function setVaultTrusted(vaultPath: string, trusted: boolean, hashes?: Record<string, string>): void {
  if (trusted) {
    saveGlobalConfig(getVaultTrustKey(vaultPath), "trusted");
    if (hashes) saveGlobalConfig(getVaultHashesKey(vaultPath), hashes);
  } else {
    saveGlobalConfig(getVaultTrustKey(vaultPath), null);
    saveGlobalConfig(getVaultHashesKey(vaultPath), {});
  }
}

// ─── Pending plugin state (reactive for PluginTrustBanner) ───────────────────

export interface PendingPluginsState {
  files: string[];
  vaultPath: string;
  permissions?: Record<string, PluginPermission[]>;
}

let pendingSnapshot: PendingPluginsState | null = null;
let pendingHashes: Record<string, string> = {};
const pendingListeners = new Set<() => void>();

function setPendingState(next: PendingPluginsState | null, hashes: Record<string, string> = {}): void {
  pendingSnapshot = next;
  pendingHashes = hashes;
  for (const fn of pendingListeners) fn();
}

export function subscribePendingPlugins(listener: () => void): () => void {
  pendingListeners.add(listener);
  return () => pendingListeners.delete(listener);
}

export function getPendingPlugins(): PendingPluginsState | null {
  return pendingSnapshot;
}

export async function setVaultTrustedAsync(
  vaultPath: string,
  trusted: boolean,
  hashes?: Record<string, string>,
): Promise<boolean> {
  if (trusted) {
    const writes: Promise<boolean>[] = [saveGlobalConfigAsync(getVaultTrustKey(vaultPath), "trusted")];
    if (hashes) writes.push(saveGlobalConfigAsync(getVaultHashesKey(vaultPath), hashes));
    const results = await Promise.all(writes);
    return results.every(Boolean);
  }
  const results = await Promise.all([
    saveGlobalConfigAsync(getVaultTrustKey(vaultPath), null),
    saveGlobalConfigAsync(getVaultHashesKey(vaultPath), {}),
  ]);
  return results.every(Boolean);
}

export async function approvePendingPlugins(): Promise<void> {
  if (!pendingSnapshot) return;
  const vp = pendingSnapshot.vaultPath;
  const merged = { ...getTrustedHashes(vp), ...pendingHashes };
  const saved = await setVaultTrustedAsync(vp, true, merged);
  if (!saved) {
    console.warn("Failed to persist vault plugin trust settings; keeping trust prompt open.");
    return;
  }
  setPendingState(null);
  await loadVaultPlugins(vp);
}

export function denyPendingPlugins(): void {
  setPendingState(null);
}

// ─── Loader ───────────────────────────────────────────────────────────────────

const loaded = new Map<string, GrimoirePlugin>();
const sandboxedHandles = new Map<string, SandboxedPluginHandle>();

/** Load a single plugin and call onLoad. Idempotent by plugin ID. */
export async function loadPlugin(
  plugin: GrimoirePlugin,
  source: "builtin" | "vault"
): Promise<void> {
  if (loaded.has(plugin.id)) return;

  if (source === "vault") authorizePlugin(plugin.id);
  const api = makeAPI(plugin.id);
  plugin.onLoad(api);
  loaded.set(plugin.id, plugin);

  const schema = sanitizeSettingsSchema(plugin.settingsSchema);
  useStore.getState().addLoadedPlugin({
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    source,
    ...(schema.length > 0 ? { settingsSchema: schema } : {}),
    ...(plugin.permissions?.length ? { permissions: plugin.permissions } : {}),
  });
}

/** Unload all plugins (call on vault change). */
export function unloadAllPlugins(): void {
  for (const plugin of loaded.values()) {
    plugin.onUnload?.();
  }
  loaded.clear();
  for (const handle of sandboxedHandles.values()) {
    handle.terminate();
  }
  sandboxedHandles.clear();
  for (const unsub of [...pluginEventUnsubs]) {
    try { unsub(); } catch { /* ignore */ }
  }
  pluginEventUnsubs.clear();
  authorizedPluginIds.clear();
  markdownPostProcessors.clear();
  ribbonIcons.length = 0;
  notifyRibbon();
  setPendingState(null);
  useStore.getState().clearPluginRegistrations();
}

/** Load all .js plugin files from vault/.grimoire/plugins/ */
export async function loadVaultPlugins(vaultPath: string): Promise<void> {
  let files: string[];
  try {
    files = await invoke<string[]>("list_plugins", { vault: vaultPath });
  } catch (err) {
    console.warn("No plugins dir or command not ready:", err);
    return;
  }

  if (files.length === 0) {
    setPendingState(null);
    return;
  }

  // Read sources, compute SHA-256 hashes, and parse declared permissions
  // before executing anything so new/modified plugins always re-prompt.
  const sources = new Map<string, string>();
  const hashes: Record<string, string> = {};
  const permsByFile: Record<string, PluginPermission[]> = {};
  for (const filename of files) {
    try {
      const src = await invoke<string>("read_file", { vault: vaultPath, path: `.grimoire/plugins/${filename}` });
      sources.set(filename, src);
      hashes[filename] = await sha256Hex(src);
      permsByFile[filename] = parseDeclaredPermissions(src);
    } catch (e) {
      console.warn(`[grimoire] Failed to read plugin ${filename}:`, e);
    }
  }

  const trustedHashes = getTrustedHashes(vaultPath);
  const untrustedFiles = files.filter((f) => hashes[f] && trustedHashes[f] !== hashes[f]);

  if (!isVaultTrusted(vaultPath) || untrustedFiles.length > 0) {
    const pendingH: Record<string, string> = {};
    const pendingPerms: Record<string, PluginPermission[]> = {};
    const targetFiles = untrustedFiles.length > 0 ? untrustedFiles : files;
    for (const f of targetFiles) {
      if (hashes[f]) pendingH[f] = hashes[f];
      if (permsByFile[f]) pendingPerms[f] = permsByFile[f];
    }
    setPendingState({ files: targetFiles, vaultPath, permissions: pendingPerms }, pendingH);
  }

  const state = useStore.getState();
  const disabled = new Set(state.disabledPlugins);
  const allowLegacyDom = state.allowLegacyDomPlugins;

  for (const filename of files) {
    if (!isVaultTrusted(vaultPath) || trustedHashes[filename] !== hashes[filename]) continue;
    const src = sources.get(filename);
    if (!src) continue;
    const perms = permsByFile[filename] ?? ["notes:read", "ui"];

    if (!allowLegacyDom) {
      // Default: run vault plugin inside isolated WebWorker sandbox
      try {
        const handle = await loadSandboxedPlugin(
          filename,
          src,
          perms,
          makeAPI,
          (id) => !disabled.has(id) && !sandboxedHandles.has(id),
        );
        if (disabled.has(handle.id) || sandboxedHandles.has(handle.id)) {
          handle.terminate();
          continue;
        }
        sandboxedHandles.set(handle.id, handle);
        useStore.getState().addLoadedPlugin({
          id: handle.id,
          name: handle.name,
          version: handle.version,
          source: "vault",
          ...(handle.settingsSchema?.length ? { settingsSchema: handle.settingsSchema } : {}),
          ...(handle.permissions.length ? { permissions: handle.permissions } : {}),
        });
      } catch (e) {
        console.warn(`[grimoire] Failed to load sandboxed plugin ${filename}:`, e);
      }
      continue;
    }

    // Opt-in legacy main-thread DOM plugin path
    let blobUrl: string | null = null;
    try {
      const blob = new Blob([src], { type: "text/javascript" });
      blobUrl = URL.createObjectURL(blob);
      const mod = await import(/* @vite-ignore */ blobUrl);
      const plugin: GrimoirePlugin = mod.default ?? mod;
      if (plugin?.id && typeof plugin.onLoad === "function") {
        if (disabled.has(plugin.id)) continue;
        await loadPlugin(plugin, "vault");
      }
    } catch (e) {
      console.warn(`[grimoire] Failed to load legacy plugin ${filename}:`, e);
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }
}

// ─── Global API exposure for external plugins ─────────────────────────────────
// Only externally loaded vault plugins are authorized for window.__grimoire.createAPI;
// built-in plugins receive their API directly via onLoad(api), preventing XSS from
// impersonating built-in IDs like "word-count".

const authorizedPluginIds = new Set<string>();

function gatedCreateAPI(pluginId: string) {
  if (!authorizedPluginIds.has(pluginId)) {
    console.warn(`Unauthorized createAPI call for plugin "${pluginId}"`);
    throw new Error("Plugin is not loaded or authorized");
  }
  return makeAPI(pluginId);
}

/** Call during vault plugin load to authorize a plugin for global API access. */
export function authorizePlugin(pluginId: string): void {
  authorizedPluginIds.add(pluginId);
}

declare global {
  interface Window {
    __grimoire: {
      createAPI: typeof gatedCreateAPI;
    };
  }
}

if (typeof window !== "undefined") {
  window.__grimoire = {
    createAPI: gatedCreateAPI,
  };
}
