/**
 * Platform-agnostic bridge interface.
 * Every native backend (Electron, Capacitor) implements this contract.
 */

// ─── Dialog types ───────────────────────────────────────────────────────────

export interface DialogOpenOpts {
  directory?: boolean;
  multiple?: boolean;
  title?: string;
  filters?: { name: string; extensions: string[] }[];
}

export interface DialogSaveOpts {
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}

// ─── Window types ───────────────────────────────────────────────────────────

export interface BridgeWindow {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  destroy: () => Promise<void>;
  onCloseRequested: (
    handler: (event: { preventDefault: () => void }) => void | Promise<void>,
  ) => Promise<() => void>;
}

// ─── Watch types ────────────────────────────────────────────────────────────

export interface WatchOpts {
  delayMs?: number;
  recursive?: boolean;
}

export interface FileChangeDelta {
  event: string;
  path: string;
}

// ─── Bridge interface ───────────────────────────────────────────────────────

export interface IBridge {
  /** Generic IPC invoke — routes commands to the native backend. */
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;

  /** Open file/directory picker dialog. */
  open(opts: DialogOpenOpts): Promise<string | string[] | null>;

  /** Save file dialog. */
  save(opts?: DialogSaveOpts): Promise<string | null>;

  /** Watch a directory for file changes. Returns an unsubscribe function. */
  watchDir(
    path: string,
    callback: (deltas?: FileChangeDelta[]) => void,
    opts?: WatchOpts,
  ): Promise<() => void>;

  /** Get window control handle. */
  getCurrentWindow(): BridgeWindow;

  /** Convert a native file path to a URL the webview can load. */
  convertFileSrc(filePath: string): string;

  /** Subscribe to named events from the native layer. Returns unsubscribe. */
  listen<T = unknown>(
    event: string,
    handler: (e: { payload: T }) => void,
  ): Promise<() => void>;

  /** Open a note in a new window (desktop) or no-op (mobile). */
  openNoteWindow(opts: { url: string; title: string }): Promise<void>;

  /** Current platform identifier. */
  readonly platform: "electron" | "capacitor";

  /** Whether running on a mobile device. */
  readonly isMobile: boolean;
}
