/**
 * Direct Plaud.ai Sync Engine (Plaud Route A).
 *
 * Runs in Electron's main process so bearer tokens remain out of renderer
 * config and requests are not blocked by browser CORS.
 *
 * Note: Plaud does not currently offer a public consumer REST API; this client
 * targets Plaud's web API shape (matching `web.plaud.ai`) with defensive
 * schema parsing so minor backend changes degrade gracefully rather than
 * corrupting vault notes.
 */

import { ipcMain } from "electron";
import { assertAllowedVault } from "./pathRegistry";
import { assertSafeExternalUrl, safeExternalFetch } from "./urlGuard";
import { writeIngestedPayload } from "./webhookServer";

export const DEFAULT_PLAUD_API_BASE = "https://api.plaud.ai";

class PlaudHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "PlaudHttpError";
    this.status = status;
  }
}

export interface PlaudTranscriptSegment {
  speaker?: string;
  start_time?: number;
  end_time?: number;
  content?: string;
  text?: string;
}

export interface PlaudRecordingRaw {
  id: string;
  filename?: string;
  title?: string;
  start_time?: number | string;
  created_at?: string;
  duration?: number;
  summary?: string;
  ai_summary?: string;
  highlights?: string[];
  transcript?: string | PlaudTranscriptSegment[];
  trans_result?: PlaudTranscriptSegment[];
  tags?: string[];
}

export interface PlaudSyncOptions {
  vaultPath: string;
  token: string;
  targetFolder?: string;
  sinceDays?: number;
  apiBaseUrl?: string;
  maxPages?: number;
  /** Test-only override to allow local mock HTTP servers. Never enabled from IPC. */
  allowLocalHttp?: boolean;
}

export interface PlaudSyncResult {
  synced: number;
  created: number;
  updated: number;
  skipped: number;
  notes: string[];
  errors: string[];
}

function normalizeBearer(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return /^bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

function formatTimestamp(ms?: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatPlaudTranscript(
  raw: PlaudRecordingRaw,
): { transcript: string; speakers: string[] } {
  if (typeof raw.transcript === "string" && raw.transcript.trim()) {
    return { transcript: raw.transcript.trim(), speakers: [] };
  }

  const segments = Array.isArray(raw.transcript)
    ? raw.transcript
    : Array.isArray(raw.trans_result)
      ? raw.trans_result
      : [];

  if (segments.length === 0) return { transcript: "", speakers: [] };

  const speakerSet = new Set<string>();
  const lines: string[] = [];
  for (const seg of segments) {
    const text = (seg.content ?? seg.text ?? "").trim();
    if (!text) continue;
    const speaker = (seg.speaker ?? "").trim();
    if (speaker) speakerSet.add(speaker);
    const ts = formatTimestamp(seg.start_time);
    const prefix = [ts ? `[${ts}]` : "", speaker ? `**${speaker}:**` : ""]
      .filter(Boolean)
      .join(" ");
    lines.push(prefix ? `${prefix} ${text}` : text);
  }
  return { transcript: lines.join("\n\n"), speakers: Array.from(speakerSet) };
}

function parseCreatedIso(raw: PlaudRecordingRaw): string {
  if (typeof raw.created_at === "string" && raw.created_at) {
    const d = new Date(raw.created_at);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof raw.start_time === "number" && raw.start_time > 0) {
    const ms = raw.start_time < 1e12 ? raw.start_time * 1000 : raw.start_time;
    return new Date(ms).toISOString();
  }
  if (typeof raw.start_time === "string" && raw.start_time) {
    const d = new Date(raw.start_time);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

async function plaudFetchJson<T>(
  url: string,
  token: string,
  fetchFn: typeof fetch = fetch,
  allowLocalHttp = false,
): Promise<T> {
  const res = await safeExternalFetch(
    url,
    {
      method: "GET",
      headers: {
        Authorization: normalizeBearer(token),
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(20_000),
    },
    { allowLocalHttp, fetchFn },
  );
  if (res.status === 401 || res.status === 403) {
    throw new PlaudHttpError("Plaud session token expired or unauthorized (HTTP 401). Copy a fresh token from web.plaud.ai.", res.status);
  }
  if (res.status === 429) {
    throw new PlaudHttpError("Plaud API rate limit reached (HTTP 429). Please retry in a few minutes.", res.status);
  }
  if (!res.ok) {
    throw new PlaudHttpError(`Plaud API request failed (HTTP ${res.status})`, res.status);
  }
  return (await res.json()) as T;
}

export async function testPlaudConnection(
  token: string,
  apiBaseUrl = DEFAULT_PLAUD_API_BASE,
  fetchFn: typeof fetch = fetch,
  allowLocalHttp = false,
): Promise<{ ok: boolean; count?: number; error?: string }> {
  if (!token.trim()) return { ok: false, error: "Plaud bearer token is empty" };
  try {
    const base = apiBaseUrl.replace(/\/+$/, "");
    const data = await plaudFetchJson<{ data_file_list?: PlaudRecordingRaw[]; items?: PlaudRecordingRaw[]; data_file_total?: number }>(
      `${base}/file/simple/web?skip=0&limit=5&is_trash=0`,
      token,
      fetchFn,
      allowLocalHttp,
    );
    const list = data.data_file_list ?? data.items ?? [];
    return { ok: true, count: data.data_file_total ?? list.length };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function syncPlaudRecordings(
  options: PlaudSyncOptions,
  fetchFn: typeof fetch = fetch,
): Promise<PlaudSyncResult> {
  const base = (options.apiBaseUrl || DEFAULT_PLAUD_API_BASE).replace(/\/+$/, "");
  const allowLocalHttp = Boolean(options.allowLocalHttp);
  assertSafeExternalUrl(base, { allowLocalHttp });
  const targetFolder = options.targetFolder || "Plaud";
  const maxPages = options.maxPages ?? 10;
  const pageSize = 50;
  const cutoffMs =
    typeof options.sinceDays === "number" && options.sinceDays > 0
      ? Date.now() - options.sinceDays * 86_400_000
      : 0;

  const notes: string[] = [];
  const errors: string[] = [];
  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (let page = 0; page < maxPages; page++) {
    const skip = page * pageSize;
    const listRes = await plaudFetchJson<{
      data_file_list?: PlaudRecordingRaw[];
      items?: PlaudRecordingRaw[];
    }>(`${base}/file/simple/web?skip=${skip}&limit=${pageSize}&is_trash=0`, options.token, fetchFn, allowLocalHttp);

    const items = listRes.data_file_list ?? listRes.items ?? [];
    if (items.length === 0) break;

    for (const item of items) {
      if (!item?.id) continue;
      const createdIso = parseCreatedIso(item);
      if (cutoffMs > 0 && new Date(createdIso).getTime() < cutoffMs) {
        skipped++;
        continue;
      }

      try {
        // Fetch detail payload when transcript/summary are not embedded in the list item
        let detail = item;
        if (!item.transcript && !item.trans_result && !item.summary && !item.ai_summary) {
          try {
            const detRes = await plaudFetchJson<{ data?: PlaudRecordingRaw } & PlaudRecordingRaw>(
              `${base}/file/detail/${encodeURIComponent(item.id)}`,
              options.token,
              fetchFn,
              allowLocalHttp,
            );
            detail = detRes.data ?? detRes;
          } catch (detErr) {
            // Only fall back to list metadata when the backend explicitly reports
            // the detail endpoint is unsupported (404/405/501). Propagate timeouts,
            // auth/rate-limit errors, 5xx, and transient network failures so we
            // never overwrite an existing transcript with metadata-only content.
            const isUnsupported =
              detErr instanceof PlaudHttpError &&
              (detErr.status === 404 || detErr.status === 405 || detErr.status === 501);
            if (!isUnsupported) {
              throw detErr;
            }
          }
        }

        const { transcript, speakers } = formatPlaudTranscript(detail);
        const title = (detail.title || detail.filename || item.filename || `Plaud Recording ${item.id}`).trim();
        const summary = (detail.summary || detail.ai_summary || "").trim();
        const durationSeconds =
          typeof detail.duration === "number"
            ? detail.duration > 86_400
              ? Math.round(detail.duration / 1000)
              : Math.round(detail.duration)
            : undefined;

        const res = await writeIngestedPayload(
          options.vaultPath,
          {
            id: `plaud-${item.id}`,
            title,
            source: "plaud",
            folder: targetFolder,
            createdAt: createdIso,
            tags: ["plaud", ...(Array.isArray(detail.tags) ? detail.tags : [])],
            speakers,
            durationSeconds,
            summary: summary || undefined,
            highlights: Array.isArray(detail.highlights) ? detail.highlights : undefined,
            transcript: transcript || undefined,
          },
          "plaud",
          targetFolder,
        );

        if (res.created) created++;
        else updated++;
        notes.push(res.relativePath);
      } catch (err) {
        errors.push(`${item.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (items.length < pageSize) break;
  }

  return {
    synced: created + updated,
    created,
    updated,
    skipped,
    notes,
    errors,
  };
}

export function registerPlaudHandlers() {
  ipcMain.handle("plaud:test-connection", async (_event, args: { token: string; apiBaseUrl?: string }) => {
    return testPlaudConnection(args.token ?? "", args.apiBaseUrl);
  });

  ipcMain.handle("plaud:sync", async (_event, args: {
    vault: string;
    token: string;
    targetFolder?: string;
    sinceDays?: number;
    apiBaseUrl?: string;
  }) => {
    assertAllowedVault(args.vault);
    if (!args.token?.trim()) throw new Error("Plaud bearer token is required");
    return syncPlaudRecordings({
      vaultPath: args.vault,
      token: args.token,
      targetFolder: args.targetFolder,
      sinceDays: args.sinceDays,
      apiBaseUrl: args.apiBaseUrl,
    });
  });
}
