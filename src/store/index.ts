import type { ReactNode } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AIRoleConfig, ModelTuningOptions, ProviderType } from "@/lib/aiClient";
import { invoke } from "@/lib/bridge";
import { openInDefaultAppFailed, opensInGrimoire } from "@/lib/fileTypes";
import { appAlert } from "@/components/ui/AppDialog";
import { loadGlobalConfig, saveGlobalConfig } from "@/lib/globalConfig";
import { createFileStorage } from "@/lib/fileStorage";
import { extractNoteMeta, type NoteMeta } from "@/lib/noteMeta";
import { getSecret, setSecret } from "@/lib/secrets";
import { clearNoteViewports, remapNoteViewport } from "@/lib/noteViewport";
import type { OutboundWebhookTarget } from "@/lib/connectors/automationPayloads";

const isDesktopKeychain = () =>
  typeof window !== "undefined" &&
  Boolean((window as unknown as { electronAPI?: unknown }).electronAPI);

function stripApiKey(cfg: AIRoleConfig): AIRoleConfig {
  return { ...cfg, provider: { ...cfg.provider, apiKey: "" } };
}

const DEBOUNCE_MS = 50; // Debounce for typing responsiveness
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingContent = new Map<string, string>();

/**
 * Immediately flush all pending content changes into the store.
 * Called before editor remounts (mode switch, note switch, rename) to prevent
 * content loss from the debounce timer being orphaned.
 */
function flushPendingContent(set: (fn: (state: GrimoireState) => Partial<GrimoireState> | GrimoireState) => void) {
  const entries = [...pendingContent.entries()];
  pendingContent.clear();
  for (const [noteId] of entries) {
    const existingTimer = debounceTimers.get(noteId);
    if (existingTimer) clearTimeout(existingTimer);
    debounceTimers.delete(noteId);
  }
  if (entries.length === 0) return;
  set((state) => {
    const newMap = new Map(state.noteContent);
    for (const [noteId, content] of entries) {
      if (state.noteContent.get(noteId) !== content) newMap.set(noteId, content);
    }
    return { noteContent: newMap };
  });
}

/**
 * Clear all transient (non-persisted) editor state for deleted notes: pending
 * debounced content and its save timer. Called on delete so a removed note can
 * never be re-saved/resurrected by a pending timer, and so the window-close
 * save loop (which iterates unsavedNoteIds) can't recreate a deleted file.
 */
function clearNoteTransients(ids: Iterable<string>) {
  for (const id of ids) {
    const t = debounceTimers.get(id);
    if (t) clearTimeout(t);
    debounceTimers.delete(id);
    pendingContent.delete(id);
  }
}

export type { AIRoleConfig, ModelTuningOptions, ProviderType };

export type NewNoteLocation = "vault-root" | "same-folder" | "specific-folder";
export type ExcalidrawLocation = "vault-root" | "same-folder" | "specific-folder";
export type NewTabBehavior = "new-note" | "home-dashboard";
export type PrivacyRevealMode = "line" | "paragraph" | "note";
export type EditorMode = "edit" | "read" | "source";
// Which view a newly opened note starts in (user-configurable). Distinct from
// EditorMode because "reading" maps to the "read" editor mode.
export type OpenView = "edit" | "reading" | "source";
export function openViewToMode(v: OpenView): EditorMode {
  return v === "reading" ? "read" : v === "source" ? "source" : "edit";
}
export type WikilinkFormat = "wikilink" | "wikilink-alias";
export type EditorFontFamily = "System Default" | "JetBrains Mono" | "Fira Code" | "Source Code Pro" | "Cascadia Code" | "monospace";
export type TabSizeOption = 2 | 4 | 8;

export interface CloudSyncVaultConfig {
  provider: "gdrive" | "onedrive";
  /** Folder name in the cloud (under Grimoire/ on Drive, the app folder on OneDrive). */
  remoteFolder: string;
}

export interface HotkeyBinding {
  id: string;
  label: string;
  binding: string;
  defaultBinding: string;
}

export const DEFAULT_HOTKEYS: HotkeyBinding[] = [
  { id: "command-palette", label: "Command palette", binding: "Ctrl+P", defaultBinding: "Ctrl+P" },
  { id: "daily-note", label: "Daily note", binding: "Ctrl+D", defaultBinding: "Ctrl+D" },
  { id: "toggle-sidebar", label: "Toggle sidebar", binding: "Ctrl+\\", defaultBinding: "Ctrl+\\" },
  { id: "split-preview", label: "Toggle split preview", binding: "Ctrl+E", defaultBinding: "Ctrl+E" },
  { id: "force-save", label: "Force save", binding: "Ctrl+S", defaultBinding: "Ctrl+S" },
  { id: "grimoire-query", label: "GrimoireQuery: Toggle Preview", binding: "Ctrl+Shift+P", defaultBinding: "Ctrl+Shift+P" },
  { id: "new-note", label: "New note", binding: "Ctrl+N", defaultBinding: "Ctrl+N" },
  { id: "search", label: "Search in vault", binding: "Ctrl+Shift+F", defaultBinding: "Ctrl+Shift+F" },
  { id: "close-note", label: "Close current note", binding: "Ctrl+W", defaultBinding: "Ctrl+W" },
  { id: "quit-app", label: "Quit application", binding: "Ctrl+Q", defaultBinding: "Ctrl+Q" },
  { id: "graph-view", label: "Open graph view", binding: "Ctrl+G", defaultBinding: "Ctrl+G" },
  { id: "ai-summarize", label: "AI: Summarize selection", binding: "Ctrl+Shift+S", defaultBinding: "Ctrl+Shift+S" },
  { id: "ai-expand", label: "AI: Expand selection", binding: "Ctrl+Shift+E", defaultBinding: "Ctrl+Shift+E" },
  { id: "ai-rewrite", label: "AI: Rewrite selection", binding: "Ctrl+Shift+R", defaultBinding: "Ctrl+Shift+R" },
  { id: "ai-presets", label: "AI: Show presets menu", binding: "Ctrl+Shift+A", defaultBinding: "Ctrl+Shift+A" },
];

export interface Note {
  id: string;
  title: string;
  /**
   * NOT the note's text for most notes: "" for every note loaded from disk
   * (text is lazy-loaded into `noteContent`). Read live text with
   * `getLiveNoteContent` / `useLiveNoteContent` (src/lib/liveContent.ts) and
   * vault-wide facts from `noteMeta`. Never write a file derived from this.
   */
  content: string;
  path: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  wordCount: number;
  size?: number;
}

export interface Folder {
  name: string;
  path: string;
  children: Folder[];
  noteCount: number;
}

interface GrimoireState {
  // Vault
  vaultPath: string | null;
  vaultName: string;

  // Notes
  notes: Note[];
  noteContent: Map<string, string>;
  /**
   * Vault-wide metadata (tags, tasks, links, frontmatter, snippet) for EVERY
   * note, from scan_vault_meta and refreshed on load/save. Vault-wide panels
   * read this — never notes[].content, which is "" for lazily loaded notes.
   */
  noteMeta: Map<string, NoteMeta>;
  setNoteMetaAll: (entries: [string, NoteMeta][]) => void;
  setNoteMetaFromContent: (noteId: string, content: string) => void;
  activeNoteId: string | null;
  unsavedNoteIds: Set<string>;
  loadedNoteIds: Set<string>;
  vaultLoading: boolean;

  getNoteContent: (noteId: string) => string;
  setNoteContent: (noteId: string, content: string) => void;
  forceSetNoteContent: (noteId: string, content: string) => void;
  flushPendingContent: () => void;

  // UI
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  theme: string;
  showPreview: boolean;
  settingsOpen: boolean;
  commandPaletteOpen: boolean;
  conflictCleanupOpen: boolean;

  // Search
  searchQuery: string;

  // Grip sync
  gripSyncEnabled: boolean;
  gripUrl: string;
  gripApiKey: string;
  /** Stable per-install identifier, used to name sync conflict-copy sidecars. */
  deviceId: string;

  // AI
  aiEnabled: boolean;
  ollamaUrl: string;
  ollamaModel: string;
  embedModel: string;

  // AI multi-provider config
  inlineAI: AIRoleConfig;
  agentAI: AIRoleConfig;
  embedAI: AIRoleConfig;
  transcribeAI: AIRoleConfig;
  aiToolsEnabled: { vaultWrite: boolean; webSearch: boolean };
  /** Opt-in: automatically re-embed a single note in the background after save. */
  autoIndexEmbeddings: boolean;
  /** Opt-in: allow legacy main-thread DOM vault plugins (default: false; sandboxed worker preferred). */
  allowLegacyDomPlugins: boolean;

  // Connectors (Phase 1 & 2: Plaud Direct Sync + Webhook/Zapier Inbox + Local Audio Auto-Pipeline)
  plaudEnabled: boolean;
  plaudFolder: string;
  plaudSinceDays: number;
  plaudSyncIntervalMins: number;
  /** Cloud sync (Google Drive / OneDrive), configured per vault path. */
  cloudSyncByVault: Record<string, CloudSyncVaultConfig>;
  cloudSyncIntervalMins: number;
  cloudSyncGoogleClientId: string;
  cloudSyncOneDriveClientId: string;
  webhookEnabled: boolean;
  webhookPort: number;
  webhookFolder: string;
  plaudInboxFolder: string;
  incomingInboxEnabled: boolean;
  incomingInboxFolder: string;
  incomingInboxTargetFolder: string;
  outboundWebhooks: OutboundWebhookTarget[];
  outboundRedactSecrets: boolean;
  audioInboxEnabled: boolean;
  audioInboxFolder: string;
  audioInboxTargetFolder: string;
  audioInboxSummarize: boolean;
  agentBridgeEnabled: boolean;
  agentBridgePort: number;
  agentBridgeAllowWrite: boolean;
  agentBridgeIncludeExternalIngested: boolean;
  agentBridgeAllowUnrestrictedWrites: boolean;
  agentBridgeWriteFolder: string;
  agentBridgeRedactSecrets: boolean;
  agentBridgeEncapsulateOutput: boolean;

  // General settings
  autoSaveEnabled: boolean;
  autoSaveInterval: number;
  spellCheck: boolean;
  newNoteLocation: NewNoteLocation;
  newTabBehavior: NewTabBehavior;
  specificFolderPath: string;
  showHiddenFolders: boolean;
  showHiddenFiles: boolean;
  excalidrawLocation: ExcalidrawLocation;
  excalidrawFolderPath: string;

  // Editor settings
  editorFontFamily: EditorFontFamily;
  editorFontSize: number;
  lineHeight: number;
  editorPadding: number;
  showLineNumbers: boolean;
  tabSize: TabSizeOption;
  wordWrap: boolean;
  showFrontmatter: boolean;
  readableLineLength: boolean;
  markdownFormatHighlighting: boolean;

  // Reading-mode settings. When readingMatchEditor is true, Reading mode uses
  // the editor's font size / line height so switching modes only removes
  // editing; the reading* values apply only when it is false.
  readingMatchEditor: boolean;
  readingFontSize: number;
  readingLineHeight: number;
  readingParagraphSpacing: number;

  // Editor features
  linkAutocompleteEnabled: boolean;
  calloutsEnabled: boolean;
  noteEmbedsEnabled: boolean;
  openNotesInNewTab: boolean;
  openInNewWindowByDefault: boolean;
  openVaultsInNewWindow: boolean;

  // Media settings
  mediaAutoplay: boolean;

  // Files & Links settings
  wikilinkFormat: WikilinkFormat;
  autoUpdateLinks: boolean;
  detectAllExtensions: boolean;
  defaultAttachmentFolder: string;
  excludeAttachmentsFromSearch: boolean;
  searchNoteDirForImages: boolean;

  // Appearance settings
  interfaceFontSize: number;
  showNoteHealth: boolean;
  compactMode: boolean;

  // Hotkeys
  hotkeys: HotkeyBinding[];

  // AI plugin toggles
  enableSmartConnections: boolean;
  enableAIAssistant: boolean;
  aiToolSummarize: boolean;
  aiToolExpand: boolean;
  aiToolRewrite: boolean;
  aiToolTags: boolean;
  aiPromptPresets: { id: string; name: string; prompt: string; icon?: string; pinned?: boolean }[];

  // Editor / Reader mode
  editorMode: EditorMode;

  // Read-only / Immutable notes
  readOnlyNoteIds: string[];
  defaultOpenView: OpenView;

  // Privacy Glasses
  privacyGlassesEnabled: boolean;
  privacyRevealMode: PrivacyRevealMode;
  privacyBlurSidebar: boolean;
  privacyBlurStrength: number;

  // Tree view sorting & folder state
  sortOrder: "name-asc" | "name-desc" | "modified-newest" | "modified-oldest" | "created-newest";
  expandedFolders: string[];
  folders: string[];

  // Starred notes
  starredNoteIds: string[];

  // Graph view
  graphViewOpen: boolean;
  graphNodeLimit: number;



  // Unified right sidebar tab
  rightSidebarTab: string | null;
  rightSidebarWidth: number;
  lastRightSidebarTab: string;

  // Sidebar view
  sidebarView: "notes" | "tags" | "folders" | "starred";

  vaultSearchCollapsed: boolean;
  vaultSearchCaseSensitive: boolean;
  vaultSearchUseRegex: boolean;
  vaultSearchSortBy: string;

  // Recent vaults
  recentVaults: { path: string; name: string; lastOpened: number }[];

  // Tabs
  openTabs: string[];
  activeTabId: string | null;

  // Navigation history
  navigationHistory: string[];
  navigationIndex: number;
  pendingScrollLine: number | null;
  pendingScrollNoteId: string | null;

  // Pinned tabs
  pinnedTabIds: string[];

  // Tab stacking
  tabStackingEnabled: boolean;

  // Appearance
  accentColor: string;
  fontFamily: string;
  fontSize: number;

  // Views
  kanbanViewOpen: boolean;

  // Plugins
  pluginCommands: PluginCommand[];
  pluginViews: PluginView[];
  pluginStatusItems: PluginStatusItem[];
  loadedPlugins: LoadedPlugin[];
  activePluginViewId: string | null;
  disabledPlugins: string[];
  vimMode: boolean;
  outlineAutoScroll: boolean;
  tasksAutoFollow: boolean;

  // New note flow
  pendingRenameNoteId: string | null;

  // Actions
  setVaultPath: (path: string, name: string) => void;
  setVaultLoading: (loading: boolean) => void;
  setNotes: (notes: Note[]) => void;
  setFolders: (folders: string[]) => void;
  updateNoteMeta: (noteId: string, tags: string[], wordCount: number) => void;
  setActiveNote: (id: string | null) => void;
  updateNote: (id: string, updates: Partial<Note>) => void;
  loadNoteContent: (id: string, force?: boolean) => Promise<void>;
  addNote: (note: Note) => void;
  deleteNote: (id: string) => void;
  renameNote: (oldId: string, newId: string, newTitle: string, newPath: string) => void;
  markUnsaved: (id: string) => void;
  markSaved: (id: string) => void;
  // Editor-remount counter per note. The editor's React key includes this, so
  // bumping it forces a fresh mount that re-reads content (mounted Milkdown
  // never re-reads its content prop). Used for sync/external edits AND restore.
  externalVersions: Record<string, number>;
  bumpExternalVersion: (noteId: string) => void;
  // Reference (split) pane — shows ANOTHER note read-only beside the editor, so
  // you can reference one note while editing another. Read-only by design: the
  // active-editor refs (getActiveEditorView/Cm) are single-instance, so a second
  // LIVE editor would break FindBar/AI/template-insert.
  splitNoteId: string | null;
  setSplitNoteId: (id: string | null) => void;
  setPendingRenameNoteId: (id: string | null) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setSearchQuery: (q: string) => void;
  setOllamaModel: (model: string) => void;
  setEmbedModel: (model: string) => void;
  setTheme: (theme: string) => void;
  setShowPreview: (v: boolean) => void;
  setSettingsOpen: (v: boolean) => void;
  setCommandPaletteOpen: (v: boolean) => void;
  setConflictCleanupOpen: (v: boolean) => void;
  setGripSyncEnabled: (v: boolean) => void;
  setGripUrl: (url: string) => void;
  setGripApiKey: (key: string) => void;
  setOllamaUrl: (url: string) => void;
  setInlineAI: (cfg: AIRoleConfig) => void;
  setAgentAI: (cfg: AIRoleConfig) => void;
  setEmbedAI: (cfg: AIRoleConfig) => void;
  setTranscribeAI: (cfg: AIRoleConfig) => void;
  setAIToolsEnabled: (tools: { vaultWrite: boolean; webSearch: boolean }) => void;
  registerPluginCommand: (cmd: PluginCommand) => void;
  registerPluginView: (view: PluginView) => void;
  registerPluginStatusItem: (item: PluginStatusItem) => void;
  addLoadedPlugin: (plugin: LoadedPlugin) => void;
  clearPluginRegistrations: () => void;
  setActivePluginViewId: (id: string | null) => void;
  togglePlugin: (id: string) => void;
  setVimMode: (on: boolean) => void;
  setOutlineAutoScroll: (on: boolean) => void;
  setTasksAutoFollow: (on: boolean) => void;
  setLinkAutocompleteEnabled: (v: boolean) => void;
  setCalloutsEnabled: (v: boolean) => void;
  setNoteEmbedsEnabled: (v: boolean) => void;
  setMediaAutoplay: (v: boolean) => void;
  setOpenNotesInNewTab: (v: boolean) => void;
  setOpenInNewWindowByDefault: (v: boolean) => void;
  setOpenVaultsInNewWindow: (v: boolean) => void;
  toggleStar: (id: string) => void;
  setGraphViewOpen: (v: boolean) => void;
  setGraphNodeLimit: (v: number) => void;
  setRightSidebarTab: (tab: string | null) => void;
  setRightSidebarWidth: (width: number) => void;
  setSidebarView: (v: "notes" | "tags" | "folders" | "starred") => void;
  addRecentVault: (path: string, name: string) => void;
  removeRecentVault: (path: string) => void;
  setAccentColor: (v: string) => void;
  setFontFamily: (v: string) => void;
  openTab: (noteId: string) => void;
  openNoteRespectingSetting: (noteId: string, line?: number) => void;
  openTabNew: (noteId: string) => void;
  focusTabIfOpen: (noteId: string) => void;
  closeTab: (noteId: string, force?: boolean) => void;
  setActiveTab: (noteId: string | null) => void;
  reorderTabs: (fromIndex: number, toIndex: number) => void;

  // Navigation history
  navigateToNote: (noteId: string, line?: number) => void;
  navigateBack: () => void;
  navigateForward: () => void;
  canNavigateBack: () => boolean;
  canNavigateForward: () => boolean;

  // Pinned tabs
  pinTab: (noteId: string) => void;
  unpinTab: (noteId: string) => void;
  isPinned: (noteId: string) => boolean;

  // Tab stacking
  setTabStackingEnabled: (v: boolean) => void;
  setKanbanViewOpen: (v: boolean) => void;
  bulkDeleteNotes: (ids: string[]) => void;
  bulkAddTag: (ids: string[], tag: string) => void;
  bulkMoveNotes: (ids: string[], targetFolder: string) => void;

  // New settings actions
  setAutoIndexEmbeddings: (v: boolean) => void;
  setAllowLegacyDomPlugins: (v: boolean) => void;
  setPlaudEnabled: (v: boolean) => void;
  setPlaudFolder: (v: string) => void;
  setPlaudSinceDays: (v: number) => void;
  setPlaudSyncIntervalMins: (v: number) => void;
  setCloudSyncForVault: (vaultPath: string, cfg: CloudSyncVaultConfig | null) => void;
  setCloudSyncIntervalMins: (v: number) => void;
  setCloudSyncGoogleClientId: (v: string) => void;
  setCloudSyncOneDriveClientId: (v: string) => void;
  setWebhookEnabled: (v: boolean) => void;
  setWebhookPort: (v: number) => void;
  setWebhookFolder: (v: string) => void;
  setPlaudInboxFolder: (v: string) => void;
  setAudioInboxEnabled: (v: boolean) => void;
  setAudioInboxFolder: (v: string) => void;
  setAudioInboxTargetFolder: (v: string) => void;
  setAudioInboxSummarize: (v: boolean) => void;
  setAgentBridgeEnabled: (v: boolean) => void;
  setAgentBridgePort: (v: number) => void;
  setAgentBridgeAllowWrite: (v: boolean) => void;
  setAgentBridgeIncludeExternalIngested: (v: boolean) => void;
  setAgentBridgeAllowUnrestrictedWrites: (v: boolean) => void;
  setAgentBridgeWriteFolder: (v: string) => void;
  setAgentBridgeRedactSecrets: (v: boolean) => void;
  setAgentBridgeEncapsulateOutput: (v: boolean) => void;
  setIncomingInboxEnabled: (v: boolean) => void;
  setIncomingInboxFolder: (v: string) => void;
  setIncomingInboxTargetFolder: (v: string) => void;
  setOutboundWebhooks: (v: OutboundWebhookTarget[]) => void;
  addOutboundWebhook: (t: OutboundWebhookTarget) => void;
  updateOutboundWebhook: (id: string, patch: Partial<OutboundWebhookTarget>) => void;
  removeOutboundWebhook: (id: string) => void;
  setOutboundRedactSecrets: (v: boolean) => void;
  setAutoSaveEnabled: (v: boolean) => void;
  setAutoSaveInterval: (v: number) => void;
  setSpellCheck: (v: boolean) => void;
  setNewNoteLocation: (v: NewNoteLocation) => void;
  setNewTabBehavior: (v: NewTabBehavior) => void;
  setSpecificFolderPath: (v: string) => void;
  setShowHiddenFolders: (v: boolean) => void;
  setShowHiddenFiles: (v: boolean) => void;
  setExcalidrawLocation: (v: ExcalidrawLocation) => void;
  setExcalidrawFolderPath: (v: string) => void;
  setEditorFontFamily: (v: EditorFontFamily) => void;
  setEditorFontSize: (v: number) => void;
  setLineHeight: (v: number) => void;
  setReadingMatchEditor: (v: boolean) => void;
  setReadingFontSize: (v: number) => void;
  setReadingLineHeight: (v: number) => void;
  setReadingParagraphSpacing: (v: number) => void;
  setEditorPadding: (v: number) => void;
  setShowLineNumbers: (v: boolean) => void;
  setTabSize: (v: TabSizeOption) => void;
  setWordWrap: (v: boolean) => void;
  setShowFrontmatter: (v: boolean) => void;
  setReadableLineLength: (v: boolean) => void;
  setMarkdownFormatHighlighting: (v: boolean) => void;
  setWikilinkFormat: (v: WikilinkFormat) => void;
  setAutoUpdateLinks: (v: boolean) => void;
  setDetectAllExtensions: (v: boolean) => void;
  setDefaultAttachmentFolder: (v: string) => void;
  setExcludeAttachmentsFromSearch: (v: boolean) => void;
  setSearchNoteDirForImages: (v: boolean) => void;
  setInterfaceFontSize: (v: number) => void;
  setShowNoteHealth: (v: boolean) => void;
  setCompactMode: (v: boolean) => void;
  setHotkeys: (v: HotkeyBinding[]) => void;
  resetHotkey: (id: string) => void;
  setVaultSearchCollapsed: (v: boolean) => void;
  setVaultSearchCaseSensitive: (v: boolean) => void;
  setVaultSearchUseRegex: (v: boolean) => void;
  setVaultSearchSortBy: (v: string) => void;
  setEnableSmartConnections: (v: boolean) => void;
  setEnableAIAssistant: (v: boolean) => void;
  setAIToolSummarize: (v: boolean) => void;
  setAIToolExpand: (v: boolean) => void;
  setAIToolRewrite: (v: boolean) => void;
  setAIToolTags: (v: boolean) => void;
  setAIPromptPresets: (presets: { id: string; name: string; prompt: string; icon?: string; pinned?: boolean }[]) => void;
  addAIPromptPreset: (preset: { id: string; name: string; prompt: string; icon?: string; pinned?: boolean }) => void;
  updateAIPromptPreset: (id: string, updates: { name?: string; prompt?: string; icon?: string; pinned?: boolean }) => void;
  removeAIPromptPreset: (id: string) => void;

  // Editor mode
  setEditorMode: (v: EditorMode) => void;

  // Read-only
  toggleReadOnly: (noteId: string) => void;
  setDefaultOpenView: (v: OpenView) => void;

  // Privacy Glasses
  setPrivacyGlassesEnabled: (v: boolean) => void;
  setPrivacyRevealMode: (v: PrivacyRevealMode) => void;
  setPrivacyBlurSidebar: (v: boolean) => void;
  setPrivacyBlurStrength: (v: number) => void;

  // Tree view sorting & folder state
  setSortOrder: (v: "name-asc" | "name-desc" | "modified-newest" | "modified-oldest" | "created-newest") => void;
  toggleFolderExpanded: (path: string) => void;
  setAllFoldersExpanded: (expanded: boolean, allPaths: string[]) => void;
  ensureFoldersExpanded: (paths: string[]) => void;
}

// ─── Plugin types ─────────────────────────────────────────────────────────────

export interface PluginCommand {
  id: string;
  label: string;
  shortcut?: string;
  handler: () => void;
  pluginId: string;
}

export interface PluginView {
  id: string;
  title: string;
  render: () => ReactNode;
  pluginId: string;
}

export interface PluginStatusItem {
  id: string;
  render: () => ReactNode;
  pluginId: string;
}

export type PluginSettingType = "string" | "secret" | "number" | "boolean" | "select";

export interface PluginSettingField {
  key: string;
  label: string;
  type: PluginSettingType;
  description?: string;
  defaultValue?: string | number | boolean;
  placeholder?: string;
  options?: { label: string; value: string }[];
  min?: number;
  max?: number;
  step?: number;
}

export interface LoadedPlugin {
  id: string;
  name: string;
  version: string;
  source: "builtin" | "vault";
  settingsSchema?: PluginSettingField[];
  permissions?: string[];
}

const MAX_NAV_HISTORY = 200;
// Exported for unit testing (N3: history dedup + index drift). Keep pure.
export function pushNavigation(s: { navigationHistory: string[]; navigationIndex: number }, noteId: string): { history: string[]; index: number } {
  let history = s.navigationIndex < s.navigationHistory.length - 1
    ? s.navigationHistory.slice(0, s.navigationIndex + 1)
    : [...s.navigationHistory];
  const lastEntry = history.length > 0 ? history[history.length - 1] : null;
  if (lastEntry !== noteId) {
    history.push(noteId);
    if (history.length > MAX_NAV_HISTORY) history = history.slice(history.length - MAX_NAV_HISTORY);
  }
  return { history, index: history.length - 1 };
}

export const useStore = create<GrimoireState>()(
  persist(
    (set, get) => ({
      vaultPath: null,
      vaultName: "Grimoire",
      notes: [],
      noteContent: new Map(),
      noteMeta: new Map(),
      setNoteMetaAll: (entries) => set({ noteMeta: new Map(entries) }),
      setNoteMetaFromContent: (noteId, content) =>
        set((s) => ({ noteMeta: new Map(s.noteMeta).set(noteId, extractNoteMeta(content)) })),
      activeNoteId: null,
      unsavedNoteIds: new Set(),
      loadedNoteIds: new Set(),
      externalVersions: {},
      vaultLoading: false,
      pendingRenameNoteId: null,
      sidebarWidth: 240,
      sidebarCollapsed: false,
      theme: "catppuccin-mocha",
      showPreview: false,
      settingsOpen: false,
      commandPaletteOpen: false,
      conflictCleanupOpen: false,
      searchQuery: "",
      gripSyncEnabled: false,
      gripUrl: "http://localhost:8430",
      gripApiKey: "",
      // Generated once per install; the persisted value (via merge) wins on reload.
      deviceId:
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID().slice(0, 8)
          : Math.random().toString(36).slice(2, 10),
      aiEnabled: true,
      ollamaUrl: "http://localhost:11434",
      ollamaModel: "llama3.2",
      embedModel: "nomic-embed-text",

      // Multi-provider AI role configs
      inlineAI: {
        provider: { type: "ollama" as const, baseUrl: "http://localhost:11434", apiKey: "" },
        model: "llama3.2",
      },
      agentAI: {
        provider: { type: "ollama" as const, baseUrl: "http://localhost:11434", apiKey: "" },
        model: "llama3.2",
      },
      embedAI: {
        provider: { type: "ollama" as const, baseUrl: "http://localhost:11434", apiKey: "" },
        model: "nomic-embed-text",
      },
      // Local-first default: an OpenAI-compatible Whisper server on localhost
      // (e.g. whisper.cpp server, faster-whisper-server). Configurable in settings.
      transcribeAI: {
        provider: { type: "openai-compatible" as const, baseUrl: "http://localhost:8000", apiKey: "" },
        model: "whisper-1",
      },
      aiToolsEnabled: { vaultWrite: false, webSearch: false },
      autoIndexEmbeddings: false,
      allowLegacyDomPlugins: false,
      plaudEnabled: false,
      plaudFolder: "Plaud",
      plaudSinceDays: 30,
      plaudSyncIntervalMins: 0,
      cloudSyncByVault: {},
      cloudSyncIntervalMins: 5,
      cloudSyncGoogleClientId: "",
      cloudSyncOneDriveClientId: "",
      webhookEnabled: false,
      webhookPort: 27125,
      webhookFolder: "Plaud",
      plaudInboxFolder: "inbox/plaud",
      incomingInboxEnabled: true,
      incomingInboxFolder: "inbox/incoming",
      incomingInboxTargetFolder: "Inbox",
      outboundWebhooks: [],
      outboundRedactSecrets: true,
      audioInboxEnabled: false,
      audioInboxFolder: "inbox/audio",
      audioInboxTargetFolder: "Plaud",
      audioInboxSummarize: true,
      agentBridgeEnabled: false,
      agentBridgePort: 27126,
      agentBridgeAllowWrite: false,
      agentBridgeIncludeExternalIngested: false,
      agentBridgeAllowUnrestrictedWrites: false,
      agentBridgeWriteFolder: "Agent-Drafts",
      agentBridgeRedactSecrets: true,
      agentBridgeEncapsulateOutput: true,

      // General settings
      autoSaveEnabled: true,
      autoSaveInterval: 1000,
      spellCheck: false,
      newNoteLocation: "vault-root" as NewNoteLocation,
      newTabBehavior: "new-note" as NewTabBehavior,
      specificFolderPath: "",
      showHiddenFolders: false,
      showHiddenFiles: false,
      excalidrawLocation: "vault-root" as ExcalidrawLocation,
      excalidrawFolderPath: "",

      // Editor settings
      editorFontFamily: "System Default" as EditorFontFamily,
      editorFontSize: 16,
      lineHeight: 1.6,
      editorPadding: 40,
      showLineNumbers: true,
      tabSize: 4 as TabSizeOption,
      wordWrap: true,
      showFrontmatter: true,
      readableLineLength: true,
      markdownFormatHighlighting: true,
      readingMatchEditor: true,
      readingFontSize: 16,
      readingLineHeight: 1.6,
      readingParagraphSpacing: 0.45,

      // Media settings
      mediaAutoplay: false,
      openNotesInNewTab: true,
      openInNewWindowByDefault: false,
      openVaultsInNewWindow: false,

      // Files & Links settings
      wikilinkFormat: "wikilink" as WikilinkFormat,
      autoUpdateLinks: true,
      detectAllExtensions: true,
      defaultAttachmentFolder: "",
      excludeAttachmentsFromSearch: true,
      searchNoteDirForImages: true,

      // Appearance settings
      interfaceFontSize: 14,
      showNoteHealth: true,
      compactMode: false,

      // Hotkeys
      hotkeys: [...DEFAULT_HOTKEYS],

      // AI plugin toggles
      enableSmartConnections: true,
      enableAIAssistant: true,
      aiToolSummarize: true,
      aiToolExpand: true,
      aiToolRewrite: true,
      aiToolTags: true,
      aiPromptPresets: [
        { id: "translate", name: "Translate", prompt: "Translate the following text to English, preserving the original meaning and tone:\n\n" },
        { id: "simplify", name: "Simplify", prompt: "Simplify the following text to make it easier to understand, suitable for a general audience:\n\n" },
        { id: "proofread", name: "Proofread", prompt: "Proofread the following text for grammar, spelling, and punctuation errors. List any issues found and provide corrected text:\n\n" },
        { id: "brainstorm", name: "Brainstorm", prompt: "Based on the following text, brainstorm 5 related ideas or extensions:\n\n" },
      ],

      // Editor / Reader mode
      editorMode: "edit" as EditorMode,

      // Read-only notes
      readOnlyNoteIds: [] as string[],
      defaultOpenView: "edit",

      // Tree view sorting & folder state
      sortOrder: "name-asc" as const,
      expandedFolders: [] as string[],
      folders: [] as string[],

      // Privacy Glasses
      privacyGlassesEnabled: false,
      privacyRevealMode: "line" as PrivacyRevealMode,
      privacyBlurSidebar: true,
      privacyBlurStrength: 8,

      // Plugins
      pluginCommands: [],
      pluginViews: [],
      pluginStatusItems: [],
      loadedPlugins: [],
      activePluginViewId: null,
      disabledPlugins: [],
      vimMode: false,
      outlineAutoScroll: false,
      tasksAutoFollow: false,

      setVaultPath: (path, name) => set((s) => {
        if (s.vaultPath !== path) clearNoteViewports();
        return { vaultPath: path, vaultName: name };
      }),
      setVaultLoading: (loading) => set({ vaultLoading: loading }),
      setNotes: (notes) => set((s) => {
        const noteIds = new Set(notes.map(n => n.id));
        const openTabs = s.openTabs.filter(id => noteIds.has(id));
        const pinnedTabIds = s.pinnedTabIds.filter(id => noteIds.has(id));
        const activeTabId = s.activeTabId && noteIds.has(s.activeTabId) ? s.activeTabId : (openTabs[0] ?? null);
        let removedAtOrBefore = 0;
        const navigationHistory: string[] = [];
        for (let i = 0; i < s.navigationHistory.length; i++) {
          const hid = s.navigationHistory[i];
          if (noteIds.has(hid)) {
            navigationHistory.push(hid);
          } else if (i <= s.navigationIndex) {
            removedAtOrBefore++;
          }
        }
        const navigationIndex = navigationHistory.length === 0
          ? -1
          : Math.max(0, Math.min(s.navigationIndex - removedAtOrBefore, navigationHistory.length - 1));
        return { notes, openTabs, pinnedTabIds, activeTabId, navigationHistory, navigationIndex };
      }),
      setFolders: (folders) => set({ folders }),
      updateNoteMeta: (noteId, tags, wordCount) =>
        set((s) => ({
          notes: s.notes.map((n) =>
            n.id === noteId ? { ...n, tags, wordCount } : n
          ),
        })),
      setActiveNote: (id) => set({ activeNoteId: id }),
      bumpExternalVersion: (noteId) =>
        set((s) => ({
          externalVersions: { ...s.externalVersions, [noteId]: (s.externalVersions[noteId] ?? 0) + 1 },
        })),
      splitNoteId: null,
      setSplitNoteId: (id) => set({ splitNoteId: id }),
      updateNote: (id, updates) =>
        set((s) => {
          const newNoteContent = updates.content != null
            ? new Map(s.noteContent).set(id, updates.content)
            : s.noteContent;
          return {
            notes: s.notes.map((n) =>
              n.id === id ? { ...n, ...updates, updatedAt: Date.now() } : n
            ),
            noteContent: newNoteContent,
            ...(updates.content != null ? {
              loadedNoteIds: new Set([...s.loadedNoteIds, id]),
              noteMeta: new Map(s.noteMeta).set(id, extractNoteMeta(updates.content)),
            } : {}),
          };
        }),
      loadNoteContent: async (id, force) => {
        const s = get();
        const note = s.notes.find((n) => n.id === id);
        if (!force && s.loadedNoteIds.has(id)) return;
        if (!note || !s.vaultPath) {
          set((st) => ({ loadedNoteIds: new Set([...st.loadedNoteIds, id]) }));
          return;
        }
        try {
          const { readNote } = await import("@/lib/vault");
          const content = await readNote(s.vaultPath, note.path || id);
          set((st) => {
            const newMap = new Map(st.noteContent);
            // Refresh insertion order for LRU
            newMap.delete(id);
            newMap.set(id, content);
            const nextLoaded = new Set([...st.loadedNoteIds, id]);
            const MAX_CACHED_NOTES = 100;
            if (newMap.size > MAX_CACHED_NOTES) {
              const pinned = new Set<string>([
                ...st.openTabs,
                ...st.unsavedNoteIds,
                ...(st.activeNoteId ? [st.activeNoteId] : []),
                ...(st.activeTabId ? [st.activeTabId] : []),
                ...(st.splitNoteId ? [st.splitNoteId] : []),
                id,
              ]);
              for (const k of newMap.keys()) {
                if (newMap.size <= MAX_CACHED_NOTES) break;
                if (pinned.has(k)) continue;
                newMap.delete(k);
                nextLoaded.delete(k);
              }
            }
            const nextMeta = extractNoteMeta(content);
            const prevMeta = st.noteMeta.get(id);
            const metaUnchanged =
              prevMeta !== undefined &&
              prevMeta.wordCount === nextMeta.wordCount &&
              prevMeta.status === nextMeta.status &&
              prevMeta.snippet === nextMeta.snippet &&
              prevMeta.tags.length === nextMeta.tags.length &&
              prevMeta.links.length === nextMeta.links.length &&
              prevMeta.tasks.length === nextMeta.tasks.length &&
              prevMeta.tags.every((t, idx) => t === nextMeta.tags[idx]) &&
              prevMeta.links.every((l, idx) => l === nextMeta.links[idx]) &&
              prevMeta.tasks.every((t, idx) => {
                const nt = nextMeta.tasks[idx];
                return t.line === nt.line && t.text === nt.text && t.done === nt.done;
              }) &&
              (() => {
                const prevKeys = Object.keys(prevMeta.frontmatter);
                const nextKeys = Object.keys(nextMeta.frontmatter);
                return prevKeys.length === nextKeys.length &&
                  prevKeys.every((k) => prevMeta.frontmatter[k] === nextMeta.frontmatter[k]);
              })();
            return {
              noteContent: newMap,
              loadedNoteIds: nextLoaded,
              ...(metaUnchanged ? {} : { noteMeta: new Map(st.noteMeta).set(id, nextMeta) }),
            };
          });
        } catch (err) {
          console.warn(`Failed to load note content for "${id}":`, err);
          set((st) => ({
            loadedNoteIds: new Set([...st.loadedNoteIds, id]),
          }));
        }
      },
      addNote: (note) => set((s) => {
        const loadedNoteIds = new Set(s.loadedNoteIds);
        loadedNoteIds.add(note.id);
        const noteContent = new Map(s.noteContent);
        noteContent.set(note.id, note.content ?? "");
        return {
          notes: [note, ...s.notes],
          loadedNoteIds,
          noteContent,
          noteMeta: new Map(s.noteMeta).set(note.id, extractNoteMeta(note.content ?? "")),
        };
      }),
      getNoteContent: (noteId) => {
        const pending = pendingContent.get(noteId);
        if (pending !== undefined) return pending;
        const s = get();
        return s.noteContent.get(noteId) ?? s.notes.find((n) => n.id === noteId)?.content ?? "";
      },
      setNoteContent: (noteId, content) => {
        pendingContent.set(noteId, content);
        const existingTimer = debounceTimers.get(noteId);
        if (existingTimer) clearTimeout(existingTimer);
        debounceTimers.set(noteId, setTimeout(() => {
          debounceTimers.delete(noteId);
          const pending = pendingContent.get(noteId);
          if (pending !== undefined) {
            set((s) => {
              if (s.noteContent.get(noteId) === pending) return s;
              const newMap = new Map(s.noteContent);
              newMap.set(noteId, pending);
              return { noteContent: newMap };
            });
            pendingContent.delete(noteId);
          }
        }, DEBOUNCE_MS));
      },
      forceSetNoteContent: (noteId, content) => {
        const existingTimer = debounceTimers.get(noteId);
        if (existingTimer) clearTimeout(existingTimer);
        debounceTimers.delete(noteId);
        pendingContent.delete(noteId);
        set((s) => {
          const newMap = new Map(s.noteContent);
          newMap.set(noteId, content);
          return { noteContent: newMap, noteMeta: new Map(s.noteMeta).set(noteId, extractNoteMeta(content)) };
        });
      },
      flushPendingContent: () => {
        flushPendingContent(set);
      },
      deleteNote: (id) => {
        clearNoteTransients([id]);
        set((s) => {
          const nextTabs = s.openTabs.filter((tid) => tid !== id);
          let nextActiveTab = s.activeTabId;
          if (s.activeTabId === id) {
            const idx = s.openTabs.indexOf(id);
            nextActiveTab = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
          }
          const nextUnsaved = new Set(s.unsavedNoteIds); nextUnsaved.delete(id);
          const nextLoaded = new Set(s.loadedNoteIds); nextLoaded.delete(id);
          const nextContent = new Map(s.noteContent); nextContent.delete(id);
          const nextMeta = new Map(s.noteMeta); nextMeta.delete(id);
          const wasCurrent = s.navigationHistory[s.navigationIndex] === id;
          let removedAtOrBefore = 0;
          const nextHistory: string[] = [];
          for (let i = 0; i < s.navigationHistory.length; i++) {
            if (s.navigationHistory[i] !== id) {
              nextHistory.push(s.navigationHistory[i]);
            } else if (i <= s.navigationIndex) {
              removedAtOrBefore++;
            }
          }
          let nextNavIndex = nextHistory.length === 0
            ? -1
            : Math.max(0, Math.min(s.navigationIndex - removedAtOrBefore, nextHistory.length - 1));
          if (wasCurrent && nextActiveTab) {
            const replacementIdx = nextHistory.lastIndexOf(nextActiveTab);
            if (replacementIdx >= 0) nextNavIndex = replacementIdx;
          }
          return {
            noteMeta: nextMeta,
            notes: s.notes.filter((n) => n.id !== id),
            activeNoteId: s.activeNoteId === id ? null : s.activeNoteId,
            splitNoteId: s.splitNoteId === id ? null : s.splitNoteId,
            readOnlyNoteIds: s.readOnlyNoteIds.filter((rid) => rid !== id),
            starredNoteIds: s.starredNoteIds.filter((sid) => sid !== id),
            openTabs: nextTabs,
            activeTabId: nextActiveTab,
            pinnedTabIds: s.pinnedTabIds.filter((pid) => pid !== id),
            navigationHistory: nextHistory,
            navigationIndex: nextNavIndex,
            unsavedNoteIds: nextUnsaved,
            loadedNoteIds: nextLoaded,
            noteContent: nextContent,
          };
        });
      },
      renameNote: (oldId, newId, newTitle, newPath) => {
        flushPendingContent(set);
        remapNoteViewport(oldId, newId);
        set((s) => {
          const nextUnsaved = new Set(s.unsavedNoteIds);
          if (nextUnsaved.has(oldId)) {
            nextUnsaved.delete(oldId);
            nextUnsaved.add(newId);
          }
          const nextLoaded = new Set(s.loadedNoteIds);
          if (nextLoaded.has(oldId)) {
            nextLoaded.delete(oldId);
            nextLoaded.add(newId);
          }
          const oldContent = s.noteContent.get(oldId);
          const newNoteContent = new Map(s.noteContent);
          if (oldContent !== undefined) {
            newNoteContent.set(newId, oldContent);
            newNoteContent.delete(oldId);
          }
          const nextMeta = new Map(s.noteMeta);
          const oldMeta = nextMeta.get(oldId);
          if (oldMeta) { nextMeta.delete(oldId); nextMeta.set(newId, oldMeta); }
          const nextExternalVersions = { ...s.externalVersions };
          if (oldId in nextExternalVersions) {
            nextExternalVersions[newId] = nextExternalVersions[oldId];
            delete nextExternalVersions[oldId];
          }
          return {
            noteMeta: nextMeta,
            externalVersions: nextExternalVersions,
            notes: s.notes.map((n) =>
              n.id === oldId ? { ...n, id: newId, path: newPath, title: newTitle, updatedAt: Date.now(), content: oldContent ?? n.content } : n
            ),
            noteContent: newNoteContent,
            loadedNoteIds: nextLoaded,
            activeNoteId: s.activeNoteId === oldId ? newId : s.activeNoteId,
            splitNoteId: s.splitNoteId === oldId ? newId : s.splitNoteId,
            pendingRenameNoteId: s.pendingRenameNoteId === oldId ? null : s.pendingRenameNoteId,
            pendingScrollNoteId: s.pendingScrollNoteId === oldId ? newId : s.pendingScrollNoteId,
            readOnlyNoteIds: s.readOnlyNoteIds.map((rid) => (rid === oldId ? newId : rid)),
            starredNoteIds: s.starredNoteIds.map((sid) => (sid === oldId ? newId : sid)),
            openTabs: s.openTabs.map((tid) => (tid === oldId ? newId : tid)),
            activeTabId: s.activeTabId === oldId ? newId : s.activeTabId,
            pinnedTabIds: s.pinnedTabIds.map((pid) => (pid === oldId ? newId : pid)),
            navigationHistory: s.navigationHistory.map((nid) => (nid === oldId ? newId : nid)),
            unsavedNoteIds: nextUnsaved,
          };
        });
      },
      markUnsaved: (id) =>
        set((s) => ({ unsavedNoteIds: new Set([...s.unsavedNoteIds, id]) })),
      markSaved: (id) =>
        set((s) => {
          const next = new Set(s.unsavedNoteIds);
          next.delete(id);
          return { unsavedNoteIds: next };
        }),
      setPendingRenameNoteId: (pendingRenameNoteId) => set({ pendingRenameNoteId }),
      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
      setSidebarWidth: (width) => set({ sidebarWidth: width }),
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      setOllamaModel: (ollamaModel) => set({ ollamaModel }),
      setEmbedModel: (embedModel) => set({ embedModel }),

      // Editor features
      linkAutocompleteEnabled: true,
      calloutsEnabled: true,
      noteEmbedsEnabled: true,

      // Starred notes & graph
      starredNoteIds: [],
      graphViewOpen: false,
      graphNodeLimit: 1000,
      setGraphNodeLimit: (graphNodeLimit) => set({ graphNodeLimit }),
      rightSidebarTab: "outline",
      rightSidebarWidth: 260,
      lastRightSidebarTab: "outline",
      sidebarView: "folders" as const,
      recentVaults: loadGlobalConfig("RECENT_VAULTS", [] as { path: string; name: string; lastOpened: number }[]),

      // Tabs
      openTabs: [],
      activeTabId: null,

      // Navigation history
      navigationHistory: [],
      navigationIndex: -1,
      pendingScrollLine: null,
      pendingScrollNoteId: null,

      // Pinned tabs
      pinnedTabIds: [],

      // Tab stacking
      tabStackingEnabled: false,

      vaultSearchCollapsed: false,
      vaultSearchCaseSensitive: false,
      vaultSearchUseRegex: false,
      vaultSearchSortBy: "matches",

      // Appearance
      accentColor: "mauve",
      fontFamily: "system",
      fontSize: 13,

      // Views
      kanbanViewOpen: false,

      registerPluginCommand: (cmd) =>
        set((s) => ({ pluginCommands: [...s.pluginCommands.filter((c) => c.id !== cmd.id), cmd] })),
      registerPluginView: (view) =>
        set((s) => ({ pluginViews: [...s.pluginViews.filter((v) => v.id !== view.id), view] })),
      registerPluginStatusItem: (item) =>
        set((s) => ({ pluginStatusItems: [...s.pluginStatusItems.filter((i) => i.id !== item.id), item] })),
      addLoadedPlugin: (plugin) =>
        set((s) => ({ loadedPlugins: [...s.loadedPlugins.filter((p) => p.id !== plugin.id), plugin] })),
      clearPluginRegistrations: () =>
        set({ pluginCommands: [], pluginViews: [], pluginStatusItems: [], loadedPlugins: [] }),
      setActivePluginViewId: (id) => set({ activePluginViewId: id }),
      togglePlugin: (id) => set((s) => ({
        disabledPlugins: s.disabledPlugins.includes(id)
          ? s.disabledPlugins.filter((p) => p !== id)
          : [...s.disabledPlugins, id],
      })),
      setVimMode: (vimMode) => set({ vimMode }),
      setOutlineAutoScroll: (outlineAutoScroll) => set({ outlineAutoScroll }),
      setTasksAutoFollow: (tasksAutoFollow) => set({ tasksAutoFollow }),
      setLinkAutocompleteEnabled: (linkAutocompleteEnabled) => set({ linkAutocompleteEnabled }),
      setCalloutsEnabled: (calloutsEnabled) => set({ calloutsEnabled }),
      setNoteEmbedsEnabled: (noteEmbedsEnabled) => set({ noteEmbedsEnabled }),
      setMediaAutoplay: (mediaAutoplay) => set({ mediaAutoplay }),
      setOpenNotesInNewTab: (openNotesInNewTab) => set({ openNotesInNewTab }),
      setOpenInNewWindowByDefault: (openInNewWindowByDefault) => set({ openInNewWindowByDefault }),
      setOpenVaultsInNewWindow: (openVaultsInNewWindow) => set({ openVaultsInNewWindow }),
      toggleStar: (id) =>
        set((s) => ({
          starredNoteIds: s.starredNoteIds.includes(id)
            ? s.starredNoteIds.filter((sid) => sid !== id)
            : [...s.starredNoteIds, id],
        })),
      setGraphViewOpen: (graphViewOpen) => set({ graphViewOpen }),
      setRightSidebarTab: (rightSidebarTab) => set((s) => ({
        rightSidebarTab,
        lastRightSidebarTab: rightSidebarTab ?? s.rightSidebarTab ?? s.lastRightSidebarTab,
      })),
      setSidebarView: (sidebarView) => set({ sidebarView }),
      addRecentVault: (path, name) => {
        const s = get();
        const filtered = s.recentVaults.filter((v) => v.path !== path);
        const updated = [{ path, name, lastOpened: Date.now() }, ...filtered].slice(0, 10);
        set({ recentVaults: updated });
        saveGlobalConfig("RECENT_VAULTS", updated);
      },
      removeRecentVault: (path) => {
        const s = get();
        const updated = s.recentVaults.filter((v) => v.path !== path);
        set({ recentVaults: updated });
        saveGlobalConfig("RECENT_VAULTS", updated);
      },
      setRightSidebarWidth: (rightSidebarWidth) => set({ rightSidebarWidth }),
      setAccentColor: (accentColor) => set({ accentColor }),
      setFontFamily: (fontFamily) => set({ fontFamily }),
      openTab: (noteId) => {
        set((s) => {
          const isNew = !s.openTabs.includes(noteId);
          const isExcalidraw = noteId.endsWith(".excalidraw");
          const { history, index } = pushNavigation(s, noteId);
          return {
            openTabs: isNew ? [...s.openTabs, noteId] : s.openTabs,
            activeTabId: noteId,
            editorMode: isNew && !isExcalidraw ? openViewToMode(s.defaultOpenView) : s.editorMode,
            navigationHistory: history,
            navigationIndex: index,
          };
        });
        get().loadNoteContent(noteId);
      },
      openNoteRespectingSetting: (noteId, line) => {
        // Links, search and the dashboard reach here too. A zip or a sound file
        // opened in the Markdown editor would be damaged by the first save.
        const { vaultPath, notes } = get();
        const path = notes.find((n) => n.id === noteId)?.path;
        if (vaultPath && path && !opensInGrimoire(path)) {
          void invoke("open_in_default_app", { path: `${vaultPath}/${path}` }).catch((err) => {
            console.error("Open in default app error:", err);
            void appAlert(openInDefaultAppFailed(path));
          });
          return;
        }
        if (get().openNotesInNewTab) {
          get().openTab(noteId);
          if (line != null) set({ pendingScrollLine: line, pendingScrollNoteId: noteId });
          return;
        }
        set((st) => {
          const { history, index } = pushNavigation(st, noteId);
          const existingIdx = st.openTabs.indexOf(noteId);
          let newOpenTabs: string[];
          if (existingIdx >= 0) {
            newOpenTabs = st.openTabs;
          } else {
            const activeIdx = st.activeTabId ? st.openTabs.indexOf(st.activeTabId) : -1;
            const isPinned = st.activeTabId ? st.pinnedTabIds.includes(st.activeTabId) : false;
            if (activeIdx >= 0 && !isPinned) {
              newOpenTabs = [...st.openTabs];
              newOpenTabs[activeIdx] = noteId;
            } else {
              newOpenTabs = [...st.openTabs, noteId];
            }
          }
          const isExcalidraw = noteId.endsWith(".excalidraw");
          const isNew = !st.openTabs.includes(noteId);
          return {
            openTabs: newOpenTabs,
            activeTabId: noteId,
            editorMode: isNew && !isExcalidraw ? openViewToMode(st.defaultOpenView) : st.editorMode,
            navigationHistory: history,
            navigationIndex: index,
            pendingScrollLine: line ?? null,
            pendingScrollNoteId: line != null ? noteId : null,
          };
        });
        get().loadNoteContent(noteId);
      },
      openTabNew: (noteId) => {
        set((s) => {
          const existingTabIndex = s.openTabs.findIndex((t) => t === noteId || t.startsWith(noteId + "-_"));
          const existingTab = existingTabIndex >= 0 ? s.openTabs[existingTabIndex] : null;
          const newTabs = existingTab ? s.openTabs.filter((t) => t !== existingTab) : [...s.openTabs];
          const newTabId = noteId + "-_" + Date.now();
          const isExcalidraw = noteId.endsWith(".excalidraw");
          const { history, index } = pushNavigation(s, noteId);
          return {
            openTabs: [...newTabs, newTabId],
            activeTabId: newTabId,
            editorMode: !isExcalidraw ? openViewToMode(s.defaultOpenView) : s.editorMode,
            navigationHistory: history,
            navigationIndex: index,
          };
        });
        get().loadNoteContent(noteId);
      },
      focusTabIfOpen: (noteId) => {
        set((s) => {
          const existingTab = s.openTabs.find((t) => t === noteId || t.startsWith(noteId + "-_"));
          if (!existingTab) return s;
          const { history, index } = pushNavigation(s, noteId);
          return {
            activeTabId: existingTab,
            navigationHistory: history,
            navigationIndex: index,
          };
        });
      },
      closeTab: (noteId, force) =>
        set((s) => {
          if (!force && s.pinnedTabIds.includes(noteId)) return s;
          const next = s.openTabs.filter((id) => id !== noteId);
          const nextPinned = s.pinnedTabIds.filter((id) => id !== noteId);
          let nextActive = s.activeTabId;
          if (s.activeTabId === noteId) {
            const idx = s.openTabs.indexOf(noteId);
            nextActive = next[Math.min(idx, next.length - 1)] ?? null;
          }
          return { openTabs: next, pinnedTabIds: nextPinned, activeTabId: nextActive };
        }),
      setActiveTab: (noteId) => set((s) => {
        if (!noteId) return { activeTabId: null };
        const { history, index } = pushNavigation(s, noteId);
        return { activeTabId: noteId, navigationHistory: history, navigationIndex: index };
      }),
      reorderTabs: (fromIndex, toIndex) =>
        set((s) => {
          if (fromIndex < 0 || fromIndex >= s.openTabs.length) return s;
          if (toIndex < 0 || toIndex >= s.openTabs.length) return s;
          if (fromIndex === toIndex) return s;
          const newTabs = [...s.openTabs];
          const [moved] = newTabs.splice(fromIndex, 1);
          newTabs.splice(toIndex, 0, moved);
          return { openTabs: newTabs };
        }),
      navigateToNote: (noteId, line) => {
        // Respect the user's "Open in new tab" setting, exactly like
        // openNoteRespectingSetting. Previously this ALWAYS appended a tab,
        // which ignored the setting: with it OFF, opening a note (new note,
        // daily note, random note, wikilink target, ?noteId=) still spawned a
        // new tab instead of reusing the active one. (Read-mode/lock behavior
        // is intentionally NOT applied here, so creating a new note still opens
        // it in edit mode.)
        set((s) => {
          const { history, index } = pushNavigation(s, noteId);
          let newOpenTabs: string[];
          const existingIdx = s.openTabs.indexOf(noteId);
          if (existingIdx >= 0) {
            // Already open — just focus it, regardless of the setting.
            newOpenTabs = s.openTabs;
          } else if (s.openNotesInNewTab) {
            // New tab.
            newOpenTabs = [...s.openTabs, noteId];
          } else {
            // Reuse the active tab (unless it's pinned), matching
            // openNoteRespectingSetting's reuse semantics.
            const activeIdx = s.activeTabId ? s.openTabs.indexOf(s.activeTabId) : -1;
            const isPinned = s.activeTabId ? s.pinnedTabIds.includes(s.activeTabId) : false;
            if (activeIdx >= 0 && !isPinned) {
              newOpenTabs = [...s.openTabs];
              newOpenTabs[activeIdx] = noteId;
            } else {
              newOpenTabs = [...s.openTabs, noteId];
            }
          }
          return {
            navigationHistory: history,
            navigationIndex: index,
            openTabs: newOpenTabs,
            activeTabId: noteId,
            pendingScrollLine: line ?? null,
            pendingScrollNoteId: line != null ? noteId : null,
          };
        });
        get().loadNoteContent(noteId);
      },
      navigateBack: () => {
        let targetId: string | null = null;
        set((s) => {
          const hasNotes = s.notes.length > 0;
          const noteIds = hasNotes ? new Set(s.notes.map((n) => n.id)) : null;
          let idx = s.navigationIndex - 1;
          while (idx >= 0 && noteIds && !noteIds.has(s.navigationHistory[idx])) {
            idx--;
          }
          if (idx < 0) return s;
          const noteId = s.navigationHistory[idx];
          targetId = noteId;
          const openTabs = s.openTabs.includes(noteId) ? s.openTabs : [...s.openTabs, noteId];
          return { navigationIndex: idx, activeTabId: noteId, openTabs };
        });
        if (targetId) get().loadNoteContent(targetId);
      },
      navigateForward: () => {
        let targetId: string | null = null;
        set((s) => {
          const hasNotes = s.notes.length > 0;
          const noteIds = hasNotes ? new Set(s.notes.map((n) => n.id)) : null;
          let idx = s.navigationIndex + 1;
          while (idx < s.navigationHistory.length && noteIds && !noteIds.has(s.navigationHistory[idx])) {
            idx++;
          }
          if (idx >= s.navigationHistory.length) return s;
          const noteId = s.navigationHistory[idx];
          targetId = noteId;
          const openTabs = s.openTabs.includes(noteId) ? s.openTabs : [...s.openTabs, noteId];
          return { navigationIndex: idx, activeTabId: noteId, openTabs };
        });
        if (targetId) get().loadNoteContent(targetId);
      },
      canNavigateBack: () => get().navigationIndex > 0,
      canNavigateForward: () => get().navigationIndex < get().navigationHistory.length - 1,
      pinTab: (noteId) => set((s) => ({ pinnedTabIds: s.pinnedTabIds.includes(noteId) ? s.pinnedTabIds : [...s.pinnedTabIds, noteId] })),
      unpinTab: (noteId) => set((s) => ({ pinnedTabIds: s.pinnedTabIds.filter((id) => id !== noteId) })),
      isPinned: (noteId) => get().pinnedTabIds.includes(noteId),
      setTabStackingEnabled: (tabStackingEnabled) => set({ tabStackingEnabled }),
      setKanbanViewOpen: (kanbanViewOpen) => set({ kanbanViewOpen }),
      bulkDeleteNotes: (ids) => {
        clearNoteTransients(ids);
        set((s) => {
          const idSet = new Set(ids);
          const nextTabs = s.openTabs.filter((tid) => !idSet.has(tid));
          let nextActiveTab = s.activeTabId;
          if (s.activeTabId && idSet.has(s.activeTabId)) {
            const idx = s.openTabs.indexOf(s.activeTabId);
            nextActiveTab = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
          }
          const nextNavHistory = s.navigationHistory.filter((nid) => !idSet.has(nid));
          const deletedBeforeCurrent = s.navigationHistory.slice(0, s.navigationIndex + 1).filter((nid) => idSet.has(nid)).length;
          const nextNavIndex = nextNavHistory.length === 0 ? -1 : Math.min(Math.max(0, s.navigationIndex - deletedBeforeCurrent), nextNavHistory.length - 1);
          // Fully evict editor state for the deleted notes (see deleteNote, F3).
          const nextUnsaved = new Set(s.unsavedNoteIds);
          const nextLoaded = new Set(s.loadedNoteIds);
          const nextContent = new Map(s.noteContent);
          const nextMeta = new Map(s.noteMeta);
          for (const id of idSet) { nextUnsaved.delete(id); nextLoaded.delete(id); nextContent.delete(id); nextMeta.delete(id); }
          return {
            noteMeta: nextMeta,
            notes: s.notes.filter((n) => !idSet.has(n.id)),
            activeNoteId: idSet.has(s.activeNoteId ?? "") ? null : s.activeNoteId,
            splitNoteId: idSet.has(s.splitNoteId ?? "") ? null : s.splitNoteId,
            readOnlyNoteIds: s.readOnlyNoteIds.filter((rid) => !idSet.has(rid)),
            starredNoteIds: s.starredNoteIds.filter((sid) => !idSet.has(sid)),
            openTabs: nextTabs,
            activeTabId: nextActiveTab,
            pinnedTabIds: s.pinnedTabIds.filter((pid) => !idSet.has(pid)),
            navigationHistory: nextNavHistory,
            navigationIndex: nextNavIndex,
            unsavedNoteIds: nextUnsaved,
            loadedNoteIds: nextLoaded,
            noteContent: nextContent,
          };
        });
      },
      bulkAddTag: (ids, tag) =>
        set((s) => {
          const idSet = new Set(ids);
          const nextMeta = new Map(s.noteMeta);
          const nextNotes = s.notes.map((n) => {
            if (!idSet.has(n.id) || n.tags.includes(tag)) return n;
            const nextTags = [...n.tags, tag];
            const prevMeta = nextMeta.get(n.id);
            if (prevMeta) {
              nextMeta.set(n.id, { ...prevMeta, tags: prevMeta.tags.includes(tag) ? prevMeta.tags : [...prevMeta.tags, tag] });
            }
            return { ...n, tags: nextTags, updatedAt: Date.now() };
          });
          return { notes: nextNotes, noteMeta: nextMeta };
        }),
      bulkMoveNotes: (ids, targetFolder) => {
        flushPendingContent(set);
        set((s) => {
          const idSet = new Set(ids);
          const idMap = new Map<string, string>();
          for (const n of s.notes) {
            if (!idSet.has(n.id)) continue;
            const filename = n.path.split("/").pop() ?? n.path;
            const newPath = targetFolder ? `${targetFolder}/${filename}` : filename;
            idMap.set(n.id, newPath);
            remapNoteViewport(n.id, newPath);
          }
          const remap = (id: string) => idMap.get(id) ?? id;
          const remapMap = <V,>(m: Map<string, V>) => new Map([...m].map(([k, v]) => [remap(k), v] as [string, V]));
          return {
            noteMeta: remapMap(s.noteMeta),
            noteContent: remapMap(s.noteContent),
            loadedNoteIds: new Set([...s.loadedNoteIds].map(remap)),
            unsavedNoteIds: new Set([...s.unsavedNoteIds].map(remap)),
            notes: s.notes.map((n) => idSet.has(n.id) ? { ...n, path: idMap.get(n.id)!, id: idMap.get(n.id)!, updatedAt: Date.now() } : n),
            activeNoteId: s.activeNoteId ? remap(s.activeNoteId) : null,
            activeTabId: s.activeTabId ? remap(s.activeTabId) : null,
            splitNoteId: s.splitNoteId ? remap(s.splitNoteId) : null,
            readOnlyNoteIds: s.readOnlyNoteIds.map(remap),
            openTabs: s.openTabs.map(remap),
            pinnedTabIds: s.pinnedTabIds.map(remap),
            starredNoteIds: s.starredNoteIds.map(remap),
            navigationHistory: s.navigationHistory.map(remap),
          };
        });
      },
      setTheme: (theme) => set({ theme }),
      setShowPreview: (showPreview) => set({ showPreview }),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
      setConflictCleanupOpen: (conflictCleanupOpen) => set({ conflictCleanupOpen }),
      setGripSyncEnabled: (gripSyncEnabled) => set({ gripSyncEnabled }),
      setGripUrl: (gripUrl) => set({ gripUrl }),
      setGripApiKey: (gripApiKey) => {
        set({ gripApiKey });
        void setSecret("grip:apiKey", gripApiKey);
      },
      setOllamaUrl: (ollamaUrl) => set({ ollamaUrl }),
      setInlineAI: (inlineAI) => {
        set({ inlineAI });
        void setSecret("ai:inline:apiKey", inlineAI.provider.apiKey ?? "");
      },
      setAgentAI: (agentAI) => {
        set({ agentAI });
        void setSecret("ai:agent:apiKey", agentAI.provider.apiKey ?? "");
      },
      setEmbedAI: (embedAI) => {
        set({ embedAI });
        void setSecret("ai:embed:apiKey", embedAI.provider.apiKey ?? "");
      },
      setTranscribeAI: (transcribeAI) => {
        set({ transcribeAI });
        void setSecret("ai:transcribe:apiKey", transcribeAI.provider.apiKey ?? "");
      },
      setAIToolsEnabled: (aiToolsEnabled) => set({ aiToolsEnabled }),
      setAutoIndexEmbeddings: (autoIndexEmbeddings) => set({ autoIndexEmbeddings }),
      setAllowLegacyDomPlugins: (allowLegacyDomPlugins) => set({ allowLegacyDomPlugins }),
      setPlaudEnabled: (plaudEnabled) => set({ plaudEnabled }),
      setPlaudFolder: (plaudFolder) => set({ plaudFolder }),
      setPlaudSinceDays: (plaudSinceDays) => set({ plaudSinceDays }),
      setPlaudSyncIntervalMins: (plaudSyncIntervalMins) => set({ plaudSyncIntervalMins }),
      setCloudSyncForVault: (vaultPath, cfg) => set((s) => {
        const next = { ...s.cloudSyncByVault };
        if (cfg) next[vaultPath] = cfg; else delete next[vaultPath];
        return { cloudSyncByVault: next };
      }),
      setCloudSyncIntervalMins: (cloudSyncIntervalMins) => set({ cloudSyncIntervalMins }),
      setCloudSyncGoogleClientId: (cloudSyncGoogleClientId) => set({ cloudSyncGoogleClientId: cloudSyncGoogleClientId.trim() }),
      setCloudSyncOneDriveClientId: (cloudSyncOneDriveClientId) => set({ cloudSyncOneDriveClientId: cloudSyncOneDriveClientId.trim() }),
      setWebhookEnabled: (webhookEnabled) => set({ webhookEnabled }),
      setWebhookPort: (webhookPort) => set({ webhookPort }),
      setWebhookFolder: (webhookFolder) => set({ webhookFolder }),
      setPlaudInboxFolder: (plaudInboxFolder) => set({ plaudInboxFolder }),
      setIncomingInboxEnabled: (incomingInboxEnabled) => set({ incomingInboxEnabled }),
      setIncomingInboxFolder: (incomingInboxFolder) => set({ incomingInboxFolder }),
      setIncomingInboxTargetFolder: (incomingInboxTargetFolder) => set({ incomingInboxTargetFolder }),
      setOutboundWebhooks: (outboundWebhooks) => set({ outboundWebhooks }),
      addOutboundWebhook: (t) => set((s) => ({ outboundWebhooks: [...s.outboundWebhooks, t] })),
      updateOutboundWebhook: (id, patch) => set((s) => ({
        outboundWebhooks: s.outboundWebhooks.map((w) => (w.id === id ? { ...w, ...patch } : w)),
      })),
      removeOutboundWebhook: (id) => set((s) => ({
        outboundWebhooks: s.outboundWebhooks.filter((w) => w.id !== id),
      })),
      setOutboundRedactSecrets: (outboundRedactSecrets) => set({ outboundRedactSecrets }),
      setAudioInboxEnabled: (audioInboxEnabled) => set({ audioInboxEnabled }),
      setAudioInboxFolder: (audioInboxFolder) => set({ audioInboxFolder }),
      setAudioInboxTargetFolder: (audioInboxTargetFolder) => set({ audioInboxTargetFolder }),
      setAudioInboxSummarize: (audioInboxSummarize) => set({ audioInboxSummarize }),
      setAgentBridgeEnabled: (agentBridgeEnabled) => set({ agentBridgeEnabled }),
      setAgentBridgePort: (agentBridgePort) => set({ agentBridgePort }),
      setAgentBridgeAllowWrite: (agentBridgeAllowWrite) => set({ agentBridgeAllowWrite }),
      setAgentBridgeIncludeExternalIngested: (agentBridgeIncludeExternalIngested) => set({ agentBridgeIncludeExternalIngested }),
      setAgentBridgeAllowUnrestrictedWrites: (agentBridgeAllowUnrestrictedWrites) => set({ agentBridgeAllowUnrestrictedWrites }),
      setAgentBridgeWriteFolder: (agentBridgeWriteFolder) => set({ agentBridgeWriteFolder }),
      setAgentBridgeRedactSecrets: (agentBridgeRedactSecrets) => set({ agentBridgeRedactSecrets }),
      setAgentBridgeEncapsulateOutput: (agentBridgeEncapsulateOutput) => set({ agentBridgeEncapsulateOutput }),
      setAutoSaveEnabled: (autoSaveEnabled) => set({ autoSaveEnabled }),
      setAutoSaveInterval: (autoSaveInterval) => set({ autoSaveInterval }),
      setSpellCheck: (spellCheck) => set({ spellCheck }),
      setNewNoteLocation: (newNoteLocation) => set({ newNoteLocation }),
      setNewTabBehavior: (newTabBehavior) => set({ newTabBehavior }),
      setSpecificFolderPath: (specificFolderPath) => set({ specificFolderPath }),
      setShowHiddenFolders: (showHiddenFolders) => set({ showHiddenFolders }),
      setShowHiddenFiles: (showHiddenFiles) => set({ showHiddenFiles }),
      setExcalidrawLocation: (excalidrawLocation) => set({ excalidrawLocation }),
      setExcalidrawFolderPath: (excalidrawFolderPath) => set({ excalidrawFolderPath }),
      setEditorFontFamily: (editorFontFamily) => set({ editorFontFamily }),
      setEditorFontSize: (editorFontSize) => set({ editorFontSize }),
      setLineHeight: (lineHeight) => set({ lineHeight }),
      setReadingMatchEditor: (readingMatchEditor) => set({ readingMatchEditor }),
      setReadingFontSize: (v) => set({ readingFontSize: Math.min(32, Math.max(10, Math.round(v))) }),
      setReadingLineHeight: (v) => set({ readingLineHeight: Math.min(3, Math.max(1, Math.round(v * 10) / 10)) }),
      setReadingParagraphSpacing: (v) => set({ readingParagraphSpacing: Math.min(3, Math.max(0, Math.round(v * 100) / 100)) }),
      setEditorPadding: (editorPadding) => set({ editorPadding }),
      setShowLineNumbers: (showLineNumbers) => set({ showLineNumbers }),
      setTabSize: (tabSize) => set({ tabSize }),
      setWordWrap: (wordWrap) => set({ wordWrap }),
      setShowFrontmatter: (showFrontmatter) => set({ showFrontmatter }),
      setReadableLineLength: (readableLineLength) => set({ readableLineLength }),
      setMarkdownFormatHighlighting: (markdownFormatHighlighting) => set({ markdownFormatHighlighting }),
      setWikilinkFormat: (wikilinkFormat) => set({ wikilinkFormat }),
      setAutoUpdateLinks: (autoUpdateLinks) => set({ autoUpdateLinks }),
      setDetectAllExtensions: (detectAllExtensions) => set({ detectAllExtensions }),
      setDefaultAttachmentFolder: (defaultAttachmentFolder) => set({ defaultAttachmentFolder }),
      setExcludeAttachmentsFromSearch: (excludeAttachmentsFromSearch) => set({ excludeAttachmentsFromSearch }),
      setSearchNoteDirForImages: (searchNoteDirForImages) => set({ searchNoteDirForImages }),
      setInterfaceFontSize: (interfaceFontSize) => set({ interfaceFontSize }),
      setShowNoteHealth: (showNoteHealth) => set({ showNoteHealth }),
      setCompactMode: (compactMode) => set({ compactMode }),
      setHotkeys: (hotkeys) => set({ hotkeys }),
      resetHotkey: (id) => set((s) => ({ hotkeys: s.hotkeys.map((h) => h.id === id ? { ...h, binding: h.defaultBinding } : h) })),
      setVaultSearchCollapsed: (vaultSearchCollapsed) => set({ vaultSearchCollapsed }),
      setVaultSearchCaseSensitive: (vaultSearchCaseSensitive) => set({ vaultSearchCaseSensitive }),
      setVaultSearchUseRegex: (vaultSearchUseRegex) => set({ vaultSearchUseRegex }),
      setVaultSearchSortBy: (vaultSearchSortBy) => set({ vaultSearchSortBy }),
      setEnableSmartConnections: (enableSmartConnections) => set({ enableSmartConnections }),
      setEnableAIAssistant: (enableAIAssistant) => set({ enableAIAssistant }),
      setAIToolSummarize: (aiToolSummarize) => set({ aiToolSummarize }),
      setAIToolExpand: (aiToolExpand) => set({ aiToolExpand }),
      setAIToolRewrite: (aiToolRewrite) => set({ aiToolRewrite }),
      setAIToolTags: (aiToolTags) => set({ aiToolTags }),
      setAIPromptPresets: (presets) => set({ aiPromptPresets: presets }),
      addAIPromptPreset: (preset) => set((s) => ({ aiPromptPresets: [...s.aiPromptPresets, preset] })),
      updateAIPromptPreset: (id, updates) => set((s) => ({ aiPromptPresets: s.aiPromptPresets.map((p) => p.id === id ? { ...p, ...updates } : p) })),
      removeAIPromptPreset: (id) => set((s) => ({ aiPromptPresets: s.aiPromptPresets.filter((p) => p.id !== id) })),
      setEditorMode: (editorMode) => set({ editorMode }),
      toggleReadOnly: (noteId) => set((s) => ({ readOnlyNoteIds: s.readOnlyNoteIds.includes(noteId) ? s.readOnlyNoteIds.filter((id) => id !== noteId) : [...s.readOnlyNoteIds, noteId] })),
      setDefaultOpenView: (defaultOpenView) => set({ defaultOpenView }),
      setPrivacyGlassesEnabled: (privacyGlassesEnabled) => set({ privacyGlassesEnabled }),
      setPrivacyRevealMode: (privacyRevealMode) => set({ privacyRevealMode }),
      setPrivacyBlurSidebar: (privacyBlurSidebar) => set({ privacyBlurSidebar }),
      setPrivacyBlurStrength: (privacyBlurStrength) => set({ privacyBlurStrength }),
      setSortOrder: (sortOrder) => set({ sortOrder }),
      toggleFolderExpanded: (path) => set((s) => ({ expandedFolders: s.expandedFolders.includes(path) ? s.expandedFolders.filter((p) => p !== path) : [...s.expandedFolders, path] })),
      setAllFoldersExpanded: (expanded, allPaths) => set({ expandedFolders: expanded ? allPaths : [] }),
      ensureFoldersExpanded: (paths) => set((s) => {
        const current = new Set(s.expandedFolders);
        let changed = false;
        for (const p of paths) { if (!current.has(p)) { current.add(p); changed = true; } }
        return changed ? { expandedFolders: [...current] } : {};
      }),
    }),
    {
      name: "grimoire-store",
      version: 7,
      storage: createFileStorage("store"),
      merge: (persisted: unknown, current: GrimoireState) => {
        const p = persisted as Partial<GrimoireState> | null;
        if (!p) return current;
        let recentVaults = p.recentVaults;
        if (!recentVaults || recentVaults.length === 0) {
          const saved = loadGlobalConfig("RECENT_VAULTS", []);
          if (saved.length > 0) recentVaults = saved;
        }
        const { defaultAttachmentFolder: _daf, excludeAttachmentsFromSearch: _eafs, ...rest } = p;
        // Keep the user's bindings but start from the CURRENT default list, so
        // hotkeys added in newer versions appear for upgraded users instead of
        // being dropped by the older persisted array (P1-8).
        const savedBindings = new Map((p.hotkeys ?? []).map((h) => [h.id, h.binding]));
        const hotkeys = current.hotkeys.map((h) => ({ ...h, binding: savedBindings.get(h.id) ?? h.binding }));
        return { ...current, ...rest, hotkeys, recentVaults: recentVaults || current.recentVaults };
      },
      migrate: (persisted: unknown, version: number) => {
        if (!persisted || typeof persisted !== "object") return {};
        const state = persisted as Record<string, unknown>;
        if (version < 2) { if (state.sortOrder === "modified-newest") state.sortOrder = "name-asc"; }
        if (!state.sortOrder) state.sortOrder = "name-asc";
        if (version < 3) {
          const hotkeys = state.hotkeys;
          if (Array.isArray(hotkeys)) {
            for (const hk of hotkeys) {
              const h = hk as Record<string, unknown>;
              if (h && h.id === "quit-app" && h.binding === "Super+Q") { h.binding = "Ctrl+Q"; h.defaultBinding = "Ctrl+Q"; }
            }
          }
        }
        if (version < 4) {
          state.excludeAttachmentsFromSearch = true;
        }
        if (version < 5) {
          delete state.defaultAttachmentFolder;
          delete state.excludeAttachmentsFromSearch;
        }
        if (version < 6) {
          if (state.searchNoteDirForImages === undefined) state.searchNoteDirForImages = true;
        }
        if (version < 7) {
          // "Open notes locked by default" + "Auto-load in reading mode" toggles
          // were replaced by a single "Open notes in {edit|reading|source}" view.
          // Preserve a reading-mode preference; locking is now manual-only.
          if (state.defaultOpenView === undefined) {
            state.defaultOpenView = state.defaultReadMode ? "reading" : "edit";
          }
          delete state.defaultReadMode;
          delete state.defaultNoteLocked;
        }
        // Safety for Sets
        if (state.unsavedNoteIds && typeof (state.unsavedNoteIds as { has?: unknown }).has !== "function") delete state.unsavedNoteIds;
        if (state.loadedNoteIds && typeof (state.loadedNoteIds as { has?: unknown }).has !== "function") delete state.loadedNoteIds;
        return state;
      },
      partialize: (s) => ({
        sidebarWidth: s.sidebarWidth, sidebarCollapsed: s.sidebarCollapsed, showPreview: s.showPreview, theme: s.theme,
        aiEnabled: s.aiEnabled, ollamaUrl: s.ollamaUrl, ollamaModel: s.ollamaModel, embedModel: s.embedModel,
        linkAutocompleteEnabled: s.linkAutocompleteEnabled, calloutsEnabled: s.calloutsEnabled, noteEmbedsEnabled: s.noteEmbedsEnabled,
        mediaAutoplay: s.mediaAutoplay, openNotesInNewTab: s.openNotesInNewTab, openInNewWindowByDefault: s.openInNewWindowByDefault, openVaultsInNewWindow: s.openVaultsInNewWindow,
        vimMode: s.vimMode, starredNoteIds: s.starredNoteIds, sortOrder: s.sortOrder, expandedFolders: s.expandedFolders,
        inlineAI: isDesktopKeychain() ? stripApiKey(s.inlineAI) : s.inlineAI,
        agentAI: isDesktopKeychain() ? stripApiKey(s.agentAI) : s.agentAI,
        embedAI: isDesktopKeychain() ? stripApiKey(s.embedAI) : s.embedAI,
        transcribeAI: isDesktopKeychain() ? stripApiKey(s.transcribeAI) : s.transcribeAI,
        aiToolsEnabled: s.aiToolsEnabled,
        autoIndexEmbeddings: s.autoIndexEmbeddings,
        allowLegacyDomPlugins: s.allowLegacyDomPlugins,
        plaudEnabled: s.plaudEnabled,
        plaudFolder: s.plaudFolder,
        plaudSinceDays: s.plaudSinceDays,
        plaudSyncIntervalMins: s.plaudSyncIntervalMins,
        cloudSyncByVault: s.cloudSyncByVault,
        cloudSyncIntervalMins: s.cloudSyncIntervalMins,
        cloudSyncGoogleClientId: s.cloudSyncGoogleClientId,
        cloudSyncOneDriveClientId: s.cloudSyncOneDriveClientId,
        webhookEnabled: s.webhookEnabled,
        webhookPort: s.webhookPort,
        webhookFolder: s.webhookFolder,
        plaudInboxFolder: s.plaudInboxFolder,
        incomingInboxEnabled: s.incomingInboxEnabled,
        incomingInboxFolder: s.incomingInboxFolder,
        incomingInboxTargetFolder: s.incomingInboxTargetFolder,
        outboundWebhooks: s.outboundWebhooks,
        outboundRedactSecrets: s.outboundRedactSecrets,
        audioInboxEnabled: s.audioInboxEnabled,
        audioInboxFolder: s.audioInboxFolder,
        audioInboxTargetFolder: s.audioInboxTargetFolder,
        audioInboxSummarize: s.audioInboxSummarize,
        agentBridgeEnabled: s.agentBridgeEnabled,
        agentBridgePort: s.agentBridgePort,
        agentBridgeAllowWrite: s.agentBridgeAllowWrite,
        agentBridgeIncludeExternalIngested: s.agentBridgeIncludeExternalIngested,
        agentBridgeAllowUnrestrictedWrites: s.agentBridgeAllowUnrestrictedWrites,
        agentBridgeWriteFolder: s.agentBridgeWriteFolder,
        agentBridgeRedactSecrets: s.agentBridgeRedactSecrets,
        agentBridgeEncapsulateOutput: s.agentBridgeEncapsulateOutput,
        openTabs: s.openTabs, activeTabId: s.activeTabId, accentColor: s.accentColor, fontFamily: s.fontFamily,
        autoSaveEnabled: s.autoSaveEnabled, autoSaveInterval: s.autoSaveInterval, spellCheck: s.spellCheck,
        newNoteLocation: s.newNoteLocation, newTabBehavior: s.newTabBehavior, specificFolderPath: s.specificFolderPath,
        showHiddenFolders: s.showHiddenFolders, showHiddenFiles: s.showHiddenFiles,
        excalidrawLocation: s.excalidrawLocation, excalidrawFolderPath: s.excalidrawFolderPath,
        editorFontFamily: s.editorFontFamily, editorFontSize: s.editorFontSize, lineHeight: s.lineHeight,
        editorPadding: s.editorPadding, showLineNumbers: s.showLineNumbers, tabSize: s.tabSize, wordWrap: s.wordWrap,
        showFrontmatter: s.showFrontmatter, readableLineLength: s.readableLineLength, wikilinkFormat: s.wikilinkFormat,
        markdownFormatHighlighting: s.markdownFormatHighlighting,
        readingMatchEditor: s.readingMatchEditor, readingFontSize: s.readingFontSize,
        readingLineHeight: s.readingLineHeight, readingParagraphSpacing: s.readingParagraphSpacing,
        autoUpdateLinks: s.autoUpdateLinks, detectAllExtensions: s.detectAllExtensions,
        searchNoteDirForImages: s.searchNoteDirForImages,
        interfaceFontSize: s.interfaceFontSize, showNoteHealth: s.showNoteHealth, compactMode: s.compactMode, hotkeys: s.hotkeys,
        enableSmartConnections: s.enableSmartConnections, enableAIAssistant: s.enableAIAssistant, aiToolSummarize: s.aiToolSummarize,
        aiToolExpand: s.aiToolExpand, aiToolRewrite: s.aiToolRewrite, aiToolTags: s.aiToolTags, aiPromptPresets: s.aiPromptPresets,
        editorMode: s.editorMode, readOnlyNoteIds: s.readOnlyNoteIds,
        defaultOpenView: s.defaultOpenView,
        privacyGlassesEnabled: s.privacyGlassesEnabled, privacyRevealMode: s.privacyRevealMode, privacyBlurSidebar: s.privacyBlurSidebar,
        privacyBlurStrength: s.privacyBlurStrength, pinnedTabIds: s.pinnedTabIds, tabStackingEnabled: s.tabStackingEnabled,
        disabledPlugins: s.disabledPlugins, outlineAutoScroll: s.outlineAutoScroll, tasksAutoFollow: s.tasksAutoFollow,
        rightSidebarWidth: s.rightSidebarWidth, rightSidebarTab: s.rightSidebarTab, lastRightSidebarTab: s.lastRightSidebarTab,
        sidebarView: s.sidebarView, navigationHistory: s.navigationHistory, navigationIndex: s.navigationIndex,
        folders: s.folders,
        vaultSearchCollapsed: s.vaultSearchCollapsed, vaultSearchCaseSensitive: s.vaultSearchCaseSensitive,
        vaultSearchUseRegex: s.vaultSearchUseRegex, vaultSearchSortBy: s.vaultSearchSortBy,
        gripSyncEnabled: s.gripSyncEnabled, gripUrl: s.gripUrl,
        gripApiKey: isDesktopKeychain() ? "" : s.gripApiKey,
        deviceId: s.deviceId,
        graphNodeLimit: s.graphNodeLimit,
      }),
    }
  )
);

/**
 * Hydrate API keys from OS-keychain-backed safeStorage on startup, and migrate
 * any legacy plaintext keys that were previously stored in ~/.grimoire/config.json.
 */
export async function hydrateSecretsFromKeychain(): Promise<void> {
  if (!isDesktopKeychain()) return;
  const st = useStore.getState();

  const pairs: Array<{
    key: "ai:inline:apiKey" | "ai:agent:apiKey" | "ai:embed:apiKey" | "ai:transcribe:apiKey" | "grip:apiKey";
    current: string;
    apply: (val: string) => void;
  }> = [
    {
      key: "ai:inline:apiKey",
      current: st.inlineAI.provider.apiKey ?? "",
      apply: (v) => useStore.setState((s) => ({ inlineAI: { ...s.inlineAI, provider: { ...s.inlineAI.provider, apiKey: v } } })),
    },
    {
      key: "ai:agent:apiKey",
      current: st.agentAI.provider.apiKey ?? "",
      apply: (v) => useStore.setState((s) => ({ agentAI: { ...s.agentAI, provider: { ...s.agentAI.provider, apiKey: v } } })),
    },
    {
      key: "ai:embed:apiKey",
      current: st.embedAI.provider.apiKey ?? "",
      apply: (v) => useStore.setState((s) => ({ embedAI: { ...s.embedAI, provider: { ...s.embedAI.provider, apiKey: v } } })),
    },
    {
      key: "ai:transcribe:apiKey",
      current: st.transcribeAI.provider.apiKey ?? "",
      apply: (v) => useStore.setState((s) => ({ transcribeAI: { ...s.transcribeAI, provider: { ...s.transcribeAI.provider, apiKey: v } } })),
    },
    {
      key: "grip:apiKey",
      current: st.gripApiKey ?? "",
      apply: (v) => useStore.setState({ gripApiKey: v }),
    },
  ];

  let migratedAny = false;
  for (const p of pairs) {
    const stored = await getSecret(p.key);
    if (stored) {
      if (stored !== p.current) p.apply(stored);
    } else if (p.current) {
      // Legacy plaintext key found in config.json → migrate into safeStorage
      await setSecret(p.key, p.current);
      migratedAny = true;
    }
  }
  if (migratedAny) {
    // Trigger a re-persist so partialize strips the migrated plaintext keys from config.json
    useStore.setState((s) => ({ gripUrl: s.gripUrl }));
  }
}

// Keep the legacy `activeNoteId` in step with the tab system. Nothing set it
// once tabs were introduced, so every reader of it saw null: the Star command
// never appeared, plugin note events never fired, and the sidebar, title bar,
// status bar and properties editor lost track of the open note.
// It mirrors null too, so closing the last tab doesn't leave a stale "active" note.
useStore.subscribe((s) => {
  if (s.activeTabId !== s.activeNoteId) {
    useStore.setState({ activeNoteId: s.activeTabId });
  }
});
