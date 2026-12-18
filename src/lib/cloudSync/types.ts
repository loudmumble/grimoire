/**
 * Cloud sync — shared types.
 *
 * The sync engine (engine.ts) is provider-agnostic: it reconciles a LocalFs
 * (the vault on this device) with a RemoteProvider (Google Drive, OneDrive)
 * using a per-vault SyncState snapshot of what both sides looked like after
 * the last successful sync — a classic three-way comparison.
 */

export type CloudProviderId = "gdrive" | "onedrive";

export interface LocalEntry {
  size: number;
  /** Modification time in ms since epoch. */
  mtime: number;
}

export interface RemoteEntry {
  id: string;
  /**
   * Content revision marker. Changes whenever the remote content changes
   * (Drive md5Checksum, OneDrive cTag). Compared against SyncState.
   */
  rev: string;
  size: number;
  /** Optional concurrency token (OneDrive eTag) used for If-Match on upload. */
  etag?: string;
}

/** The vault on this device, addressed by vault-relative POSIX paths. */
export interface LocalFs {
  list(): Promise<Map<string, LocalEntry>>;
  stat(path: string): Promise<LocalEntry | null>;
  read(path: string): Promise<Uint8Array>;
  /** Atomically write (creating parent folders). Returns the new stat. */
  write(path: string, bytes: Uint8Array): Promise<LocalEntry>;
  /** Move a file out of the vault into a recoverable trash. */
  trash(path: string): Promise<void>;
}

export interface RemoteProvider {
  readonly id: CloudProviderId;
  /** Every file under the vault's remote folder, keyed by vault-relative path. */
  list(): Promise<Map<string, RemoteEntry>>;
  download(path: string, entry: RemoteEntry): Promise<Uint8Array>;
  /** Create or overwrite. `existing` is the entry from list() when known. */
  upload(path: string, bytes: Uint8Array, existing?: RemoteEntry): Promise<RemoteEntry>;
  /** Move to the provider's recycle bin (never a hard delete). */
  remove(path: string, entry: RemoteEntry): Promise<void>;
}

export interface SyncedFile {
  /** SHA-256 hex of the content both sides agreed on. */
  hash: string;
  localSize: number;
  localMtime: number;
  remoteId: string;
  remoteRev: string;
}

export interface SyncState {
  version: 1;
  provider: CloudProviderId;
  files: Record<string, SyncedFile>;
  lastSyncAt?: number;
}

export interface SyncConflict {
  path: string;
  /** Where the other side's version was preserved. */
  conflictPath: string;
  reason: "both-changed" | "both-created" | "edited-while-syncing" | "unsaved-edits";
}

export interface SyncReport {
  uploaded: string[];
  downloaded: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  conflicts: SyncConflict[];
  errors: { path: string; message: string }[];
  /** Local files this run created, changed or removed (for editor refresh). */
  changedLocal: string[];
}

// ─── HTTP abstraction (main-process proxy on Electron, native on mobile) ────

export interface HttpRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>; // lower-cased names
  body: Uint8Array;
}

export type HttpFn = (req: HttpRequest) => Promise<HttpResponse>;

export class HttpError extends Error {
  constructor(public status: number, message: string, public body = "") {
    super(message);
    this.name = "HttpError";
  }
}

/** Thrown by a provider when an upload lost a race with another device. */
export class RemoteChangedError extends Error {
  constructor(path: string) {
    super(`"${path}" changed in the cloud while uploading; will retry next sync`);
    this.name = "RemoteChangedError";
  }
}
