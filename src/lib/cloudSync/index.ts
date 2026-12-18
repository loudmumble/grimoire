/**
 * Cloud sync controller: wires the engine to this device (bridge commands),
 * the provider APIs, stored credentials and the per-vault sync state, and
 * exposes a small status store for the UI.
 */

import { invoke } from "@/lib/bridge";
import { getSecret, setSecret, deleteSecret, type SecretKey } from "@/lib/secrets";
import { ApiClient } from "./api";
import { fromBase64, fromUtf8, toBase64, utf8 } from "./bytes";
import { emptyState, MassDeleteError, runSync, SYNC_STATE_DIR } from "./engine";
import { GoogleDriveProvider } from "./googleDrive";
import { OneDriveProvider } from "./oneDrive";
import {
  startDeviceFlow, waitForDeviceFlow, TokenSource,
  type DeviceCodeChallenge, type OAuthClientConfig,
} from "./oauth";
import type {
  CloudProviderId, HttpFn, LocalEntry, LocalFs, RemoteProvider, SyncReport, SyncState,
} from "./types";

export type { CloudProviderId, SyncReport } from "./types";
export { MassDeleteError } from "./engine";

export const PROVIDER_LABEL: Record<CloudProviderId, string> = {
  gdrive: "Google Drive",
  onedrive: "OneDrive",
};

// ─── Bridge adapters ────────────────────────────────────────────────────────

export const bridgeHttp: HttpFn = async (req) => {
  const body = req.body;
  const res = await invoke<{ status: number; headers: Record<string, string>; bodyBase64: string }>("cloud:http", {
    method: req.method,
    url: req.url,
    headers: req.headers ?? {},
    ...(body instanceof Uint8Array ? { bodyBase64: toBase64(body) } : body !== undefined ? { bodyText: body } : {}),
  });
  return { status: res.status, headers: res.headers, body: fromBase64(res.bodyBase64) };
};

export function bridgeLocalFs(vault: string): LocalFs {
  return {
    async list() {
      const rows = await invoke<{ path: string; size: number; mtime: number }[]>("cloud:fs-list", { vault });
      return new Map(rows.map((r) => [r.path, { size: r.size, mtime: r.mtime }]));
    },
    stat: (path) => invoke<LocalEntry | null>("cloud:fs-stat", { vault, path }),
    async read(path) {
      return fromBase64(await invoke<string>("cloud:fs-read", { vault, path }));
    },
    async write(path, bytes) {
      const st = await invoke<LocalEntry | null>("cloud:fs-write", { vault, path, base64: toBase64(bytes) });
      if (!st) throw new Error(`Wrote ${path} but can't stat it`);
      return st;
    },
    trash: (path) => invoke<void>("cloud:fs-trash", { vault, path }),
  };
}

// ─── Credentials ────────────────────────────────────────────────────────────

const REFRESH_KEY: Record<CloudProviderId, SecretKey> = {
  gdrive: "cloud:gdrive:refreshToken",
  onedrive: "cloud:onedrive:refreshToken",
};

export async function clientConfig(provider: CloudProviderId, clientId: string): Promise<OAuthClientConfig> {
  return provider === "gdrive"
    ? { clientId, clientSecret: await getSecret("cloud:gdrive:clientSecret") }
    : { clientId };
}

export async function isSignedIn(provider: CloudProviderId): Promise<boolean> {
  return !!(await getSecret(REFRESH_KEY[provider]));
}

export async function signOut(provider: CloudProviderId): Promise<void> {
  await deleteSecret(REFRESH_KEY[provider]);
}

/** Start sign-in: returns the code to show; `done` resolves once approved. */
export async function beginSignIn(
  provider: CloudProviderId,
  clientId: string,
  signal?: AbortSignal,
): Promise<{ challenge: DeviceCodeChallenge; done: Promise<void> }> {
  const client = await clientConfig(provider, clientId);
  const challenge = await startDeviceFlow(bridgeHttp, provider, client);
  const done = waitForDeviceFlow(bridgeHttp, provider, client, challenge, signal).then(async (tokens) => {
    await setSecret(REFRESH_KEY[provider], tokens.refreshToken);
  });
  return { challenge, done };
}

export async function makeProvider(
  provider: CloudProviderId,
  clientId: string,
  remoteFolder: string,
): Promise<RemoteProvider> {
  const refresh = await getSecret(REFRESH_KEY[provider]);
  if (!refresh) throw new Error(`Not signed in to ${PROVIDER_LABEL[provider]}`);
  const tokens = new TokenSource(
    bridgeHttp, provider, await clientConfig(provider, clientId), refresh,
    (rotated) => setSecret(REFRESH_KEY[provider], rotated),
  );
  const api = new ApiClient(bridgeHttp, tokens);
  return provider === "gdrive" ? new GoogleDriveProvider(api, remoteFolder) : new OneDriveProvider(api, remoteFolder);
}

// ─── Sync state (stored in the vault, never synced itself) ──────────────────

function statePath(provider: CloudProviderId, remoteFolder: string): string {
  const safe = remoteFolder.replace(/[^\w.-]+/g, "_");
  return `${SYNC_STATE_DIR}/${provider}-${safe}.json`;
}

async function loadState(vault: string, provider: CloudProviderId, remoteFolder: string): Promise<SyncState> {
  const p = statePath(provider, remoteFolder);
  try {
    if (!(await invoke<LocalEntry | null>("cloud:fs-stat", { vault, path: p }))) return emptyState(provider);
    const s = JSON.parse(fromUtf8(fromBase64(await invoke<string>("cloud:fs-read", { vault, path: p })))) as SyncState;
    return s && s.version === 1 && s.files ? s : emptyState(provider);
  } catch {
    return emptyState(provider);
  }
}

async function saveState(vault: string, remoteFolder: string, state: SyncState): Promise<void> {
  await invoke("cloud:fs-write", {
    vault,
    path: statePath(state.provider, remoteFolder),
    base64: toBase64(utf8(JSON.stringify(state))),
  });
}

/** Forget what was synced (e.g. after switching folder) — next run is a full merge. */
export async function resetState(vault: string, provider: CloudProviderId, remoteFolder: string): Promise<void> {
  await saveState(vault, remoteFolder, emptyState(provider));
}

// ─── Status store (useSyncExternalStore-friendly) ───────────────────────────

export interface CloudSyncStatus {
  running: boolean;
  progress?: { done: number; total: number };
  lastRunAt?: number;
  lastReport?: SyncReport;
  lastError?: string;
  /** Set when the last run stopped at the mass-delete guard. */
  needsDeleteConfirm?: boolean;
}

let status: CloudSyncStatus = { running: false };
const listeners = new Set<() => void>();

function setStatus(patch: Partial<CloudSyncStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((l) => l());
}

export function getCloudSyncStatus(): CloudSyncStatus {
  return status;
}

export function subscribeCloudSyncStatus(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ─── Run ────────────────────────────────────────────────────────────────────

export interface RunCloudSyncOptions {
  vault: string;
  provider: CloudProviderId;
  clientId: string;
  remoteFolder: string;
  deviceId: string;
  isDirty?: (path: string) => boolean;
  allowMassDelete?: boolean;
}

let current: Promise<SyncReport | null> | null = null;

/** Run one sync; concurrent calls share the in-flight run. */
export function runCloudSync(opts: RunCloudSyncOptions): Promise<SyncReport | null> {
  if (current) return current;
  current = (async () => {
    setStatus({ running: true, progress: undefined, lastError: undefined, needsDeleteConfirm: false });
    try {
      const remote = await makeProvider(opts.provider, opts.clientId, opts.remoteFolder);
      const state = await loadState(opts.vault, opts.provider, opts.remoteFolder);
      const { state: next, report } = await runSync({
        local: bridgeLocalFs(opts.vault),
        remote,
        state,
        deviceId: opts.deviceId,
        isDirty: opts.isDirty,
        allowMassDelete: opts.allowMassDelete,
        onProgress: (done, total) => setStatus({ progress: { done, total } }),
      });
      await saveState(opts.vault, opts.remoteFolder, next);
      setStatus({
        lastRunAt: Date.now(),
        lastReport: report,
        lastError: report.errors.length ? `${report.errors.length} file(s) failed: ${report.errors[0].message}` : undefined,
      });
      return report;
    } catch (err) {
      setStatus({
        lastRunAt: Date.now(),
        lastError: err instanceof Error ? err.message : String(err),
        needsDeleteConfirm: err instanceof MassDeleteError,
      });
      return null;
    } finally {
      setStatus({ running: false, progress: undefined });
      current = null;
    }
  })();
  return current;
}

export function describeReport(r: SyncReport): string {
  const parts: string[] = [];
  if (r.downloaded.length) parts.push(`${r.downloaded.length} down`);
  if (r.uploaded.length) parts.push(`${r.uploaded.length} up`);
  const del = r.deletedLocal.length + r.deletedRemote.length;
  if (del) parts.push(`${del} deleted`);
  if (r.conflicts.length) parts.push(`${r.conflicts.length} conflict${r.conflicts.length > 1 ? "s" : ""} (kept both)`);
  if (r.errors.length) parts.push(`${r.errors.length} failed`);
  return parts.length ? parts.join(", ") : "Up to date";
}
