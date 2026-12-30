import { contextBridge, ipcRenderer, webUtils } from "electron";

const ALLOWED_INVOKE_CHANNELS = new Set([
  // Vault & file operations
  "list_vault_files",
  "read_file",
  "read_binary_file",
  "write_file",
  "delete_file",
  "rename_file",
  "move_file",
  "create_folder",
  "rename_folder",
  "copy_folder",
  "delete_folder",
  "list_vault_folders",
  "search_vault",
  "warm_search_index",
  "find_unlinked_mentions",
  "find_backlinks",
  "find_link_candidates",
  "scan_vault_meta",
  "scan_vault_tags",
  "read_file_metadata",
  "list_plugins",
  "list_snippets",
  "write_absolute_file",
  "copy_file_to_vault",
  "write_binary_to_vault",
  "export_pdf",
  // Clipboard
  "read_clipboard_image",
  // Git
  "git_status",
  "git_init",
  "git_log",
  "git_diff",
  "git_commit",
  "git_stage",
  "git_unstage",
  "git_add_to_gitignore",
  "git_show_file",
  "git_commit_file_diff",
  "git_file_log",
  // AI / semantic index
  "index_vault",
  "index_note",
  "get_index_stats",
  "semantic_search",
  "hybrid_rag_search",
  // System, vault lifecycle, watcher, spellcheck, secrets
  "dialog:open",
  "dialog:save",
  "vault:create",
  "vault:acquire-lock",
  "vault:release-lock",
  "window:minimize",
  "window:toggle-maximize",
  "window:close",
  "window:destroy",
  "window:cancel-close",
  "window:open-note",
  "window:new",
  "html-sandbox:register",
  "html-sandbox:unregister",
  "show_in_explorer",
  "open_in_default_app",
  "watcher:start",
  "watcher:stop",
  "spellcheck:replace",
  "spellcheck:add-word",
  "system:write-config",
  "secrets:get",
  "secrets:set",
  "secrets:delete",
  // Connectors: webhook server, outbound sharing & file-based inbox
  "webhook:start",
  "webhook:stop",
  "webhook:status",
  "webhook:generate-token",
  "webhook:send-outbound",
  "connectors:scan-plaud-inbox",
  "connectors:scan-incoming-inbox",
  "connectors:ensure-inbox-folders",
  // Plaud Direct Sync (Route A)
  "plaud:test-connection",
  "plaud:sync",
  // Calendar & Mail Connectors (Phase 3)
  "calendar:fetch-events",
  "calendar:create-meeting-note",
  "mail:test-connection",
  "mail:sync-folder",
  // Agentic Bridge (Phase 4: MCP + OpenAPI)
  "agent-bridge:start",
  "agent-bridge:stop",
  "agent-bridge:status",
  // Local File Recovery Snapshots & Soft-Delete Trash
  "history:list",
  "history:read",
  "history:restore",
  "trash:move",
  "trash:list",
  "trash:restore",
  "trash:empty",
  "create_file_exclusive",
  // Cloud sync (Google Drive / OneDrive) and iCloud Drive helpers
  "cloud:fs-list",
  "cloud:fs-stat",
  "cloud:fs-read",
  "cloud:fs-write",
  "cloud:fs-trash",
  "cloud:http",
  "icloud:info",
  "icloud:prepare-parent",
  "icloud:download",
  "app:drain-pending-uris",
  "app:uri-not-ready",
]);

const ALLOWED_ON_CHANNELS = new Set([
  "vault:file-changed",
  "index://progress",
  "window:close-requested",
  "editor:spellcheck-context",
  "app:open-target",
  "connector:activity",
  "app:uri-action",
  "app:quick-capture",
]);

contextBridge.exposeInMainWorld("electronAPI", {
  // Allowlisted IPC invoke
  invoke: (channel: string, args?: Record<string, unknown>) => {
    if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`));
    }
    return ipcRenderer.invoke(channel, args);
  },

  // Allowlisted event listening (returns unsubscribe function)
  on: (channel: string, callback: (...args: unknown[]) => void) => {
    if (!ALLOWED_ON_CHANNELS.has(channel)) {
      return () => { /* channel not allowed */ };
    }
    const handler = (_event: Electron.IpcRendererEvent, ...args: unknown[]) =>
      callback(...args);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },

  // Dialog
  showOpenDialog: (opts: Record<string, unknown>) =>
    ipcRenderer.invoke("dialog:open", opts),
  showSaveDialog: (opts: Record<string, unknown>) =>
    ipcRenderer.invoke("dialog:save", opts),

  // Window controls
  windowMinimize: () => ipcRenderer.invoke("window:minimize"),
  windowMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
  windowClose: () => ipcRenderer.invoke("window:close"),
  windowDestroy: () => ipcRenderer.invoke("window:destroy"),
  onCloseRequested: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on("window:close-requested", handler);
    return () => ipcRenderer.removeListener("window:close-requested", handler);
  },

  // Multi-window
  openNoteWindow: (opts: { url: string; title: string }) =>
    ipcRenderer.invoke("window:open-note", opts),

  // Native path of a dropped File (File.path was removed in Electron 32).
  // Also tells the main process the user chose this file, so it may be read.
  getPathForFile: (file: File): string => {
    const p = webUtils.getPathForFile(file);
    if (p) ipcRenderer.send("paths:grant-dropped", p);
    return p;
  },

  convertFileSrc: (filePath: string) =>
    `grimoire-asset://${encodeURI(filePath).replace(/#/g, "%23").replace(/\?/g, "%3F")}`,

  // Config Storage (sync for startup/unload, async for debounced runtime writes)
  readConfigSync: (key: string) => ipcRenderer.sendSync("system:read-config-sync", key),
  writeConfigSync: (key: string, data: string) => ipcRenderer.sendSync("system:write-config-sync", key, data),
  writeConfigAsync: (key: string, data: string) => ipcRenderer.invoke("system:write-config", { key, data }),
});
