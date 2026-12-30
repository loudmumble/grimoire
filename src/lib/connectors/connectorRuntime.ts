/**
 * Unified Connector Runtime Daemon.
 *
 * Mounted once in `App.tsx` when running on Desktop Electron with an active,
 * lock-acquired vault. Sole owner of Webhook & Agent Bridge server lifecycle.
 * Coordinates all connectors together safely without port, file, or timer conflicts:
 *   1. Starts/stops loopback servers (Webhook + Agent Bridge) based on persisted
 *      store settings, gated strictly on `vault:acquire-lock` succeeding.
 *   2. Subscribes to main-process `connector:activity` push events scoped to the
 *      active vault and writes them to the persisted Activity Log.
 *   3. Runs background Plaud Direct Sync when `plaudEnabled && plaudSyncIntervalMins > 0`
 *      under a single-flight mutex.
 *   4. Watches `vault:file-changed` (debounced 2s, coalesced single-flight) to
 *      auto-ingest new `.json` payloads in `plaudInboxFolder` and new audio files
 *      in `audioInboxFolder`, draining any pending scan that arrived mid-run.
 *   5. Performs vault-scoped, per-meeting-serialized bidirectional Meeting-to-Plaud
 *      auto-linking whenever new Plaud/audio notes are ingested.
 */

import { useEffect } from "react";
import { useStore } from "@/store";
import { invoke, getBridge } from "@/lib/bridge";
import { getSecret, setSecret } from "@/lib/secrets";
import { processAudioInbox, isAudioPath } from "@/lib/connectors/audioInbox";
import { recordConnectorActivity, type ConnectorKind } from "@/lib/connectors/activityLog";
import {
  findMatchingMeetingsForRecording,
  appendRecordingLinksToMeeting,
} from "@/lib/connectors/meetingLinker";
import { sanitizeVaultFolder } from "@/lib/connectors/ingestNote";
import { commitLiveEditorContent } from "@/lib/liveContent";
import { localDateString } from "@/lib/templateEngine";
import { extractNoteMeta } from "@/lib/noteMeta";

/**
 * Single-flight lock with optional pending-trigger coalescing.
 * - `run(fn)` skips if already active (returns `null`).
 * - `runCoalesced(fn)` retains a pending flag if triggered while active and
 *   drains one follow-up execution immediately after the active run completes.
 */
export class SingleFlightLock {
  private active = false;
  private pendingFn: (() => Promise<void>) | null = null;

  isRunning(): boolean {
    return this.active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.active) return null;
    this.active = true;
    try {
      return await fn();
    } finally {
      this.active = false;
    }
  }

  async runCoalesced(fn: () => Promise<void>): Promise<boolean> {
    if (this.active) {
      this.pendingFn = fn;
      return false;
    }
    this.active = true;
    let current: (() => Promise<void>) | null = fn;
    try {
      while (current) {
        const toRun = current;
        this.pendingFn = null;
        await toRun();
        current = this.pendingFn;
      }
    } finally {
      this.active = false;
      this.pendingFn = null;
    }
    return true;
  }
}

export const plaudSyncLock = new SingleFlightLock();
export const plaudInboxLock = new SingleFlightLock();
export const incomingInboxLock = new SingleFlightLock();
export const audioInboxLock = new SingleFlightLock();

/**
 * Shared per-(vault, meetingPath) serialization queue so concurrent read → append → write
 * sequences on the same meeting note never overlap, while different meeting notes remain
 * completely independent.
 */
const meetingWriteQueues = new Map<string, Promise<unknown>>();

export function enqueueMeetingWrite<T>(
  vaultPath: string,
  meetingPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = `${vaultPath}::${meetingPath.replace(/\\/g, "/").toLowerCase()}`;
  const prev = meetingWriteQueues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => undefined,
    () => undefined,
  ).finally(() => {
    if (meetingWriteQueues.get(key) === cleanup) {
      meetingWriteQueues.delete(key);
    }
  });
  meetingWriteQueues.set(key, cleanup);
  return next;
}

/**
 * Guard against configuring both loopback servers on the same TCP port.
 */
export function assertDistinctConnectorPorts(
  webhookEnabled: boolean,
  webhookPort: number,
  agentBridgeEnabled: boolean,
  agentBridgePort: number,
): void {
  if (webhookEnabled && agentBridgeEnabled && webhookPort === agentBridgePort) {
    throw new Error(
      `Port conflict: Webhook Server and Agent Bridge are both configured for port ${webhookPort}. Use distinct ports (e.g. 27125 and 27126).`,
    );
  }
}

/**
 * Reverse-direction cross-connector workflow: given newly ingested Plaud/audio
 * note paths, find matching existing meeting notes in the same vault and
 * idempotently append `[[path|title]]` under `## Related Recordings`.
 */
export async function backfillMeetingLinksForRecordingPaths(
  vaultPath: string,
  recordingPaths: string[],
): Promise<number> {
  if (!vaultPath || recordingPaths.length === 0) return 0;
  const st = useStore.getState();
  // Never cross-pollinate metadata from a different active vault
  if (st.vaultPath !== vaultPath) return 0;

  let linkedCount = 0;

  for (const relPath of recordingPaths) {
    const filename = relPath.split("/").pop() ?? relPath;
    const stem = filename.replace(/\.md$/i, "").replace(/^\d{4}-\d{2}-\d{2}\s*-\s*/, "");

    let rawRec: string;
    try {
      rawRec = await invoke<string>("read_file", { vault: vaultPath, path: relPath });
    } catch {
      // Do not guess timestamps or modify meetings if the recording cannot be read in this vault
      continue;
    }

    // Re-verify active vault hasn't switched during async read
    const curState = useStore.getState();
    if (curState.vaultPath !== vaultPath) return linkedCount;

    const createdMatch = rawRec.match(/^created:\s*["']?([^"'\n]+)["']?/m);
    const createdIso = createdMatch?.[1]?.trim() || "";

    const matchingMeetings = findMatchingMeetingsForRecording(
      stem,
      createdIso,
      curState.notes,
      curState.noteMeta,
      45,
      relPath,
    );

    for (const meeting of matchingMeetings) {
      const didUpdate = await enqueueMeetingWrite(vaultPath, meeting.path, async () => {
        try {
          const rawMeeting = await invoke<string>("read_file", { vault: vaultPath, path: meeting.path });
          const updated = appendRecordingLinksToMeeting(rawMeeting, [
            {
              noteId: relPath,
              title: stem,
              path: relPath,
              reason: meeting.reason,
              deltaMinutes: meeting.deltaMinutes,
            },
          ]);
          if (updated !== rawMeeting) {
            await invoke("write_file", { vault: vaultPath, path: meeting.path, content: updated });
            return true;
          }
        } catch {
          // best-effort backfill
        }
        return false;
      });
      if (didUpdate) linkedCount++;
    }
  }
  return linkedCount;
}

function getElectronOn(): ((ch: string, cb: (...args: unknown[]) => void) => () => void) | null {
  const api = (window as unknown as { electronAPI?: { on?: (ch: string, cb: (...args: unknown[]) => void) => () => void } }).electronAPI;
  return typeof api?.on === "function" ? api.on : null;
}

// Per-connector serialization chains on renderer side so token generation & start/stop
// IPC calls never race each other.
let webhookOpChain: Promise<unknown> = Promise.resolve();
let agentBridgeOpChain: Promise<unknown> = Promise.resolve();

function serializeWebhookOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = webhookOpChain.then(fn, fn);
  webhookOpChain = next.catch(() => { /* keep chain alive */ });
  return next;
}

function serializeAgentBridgeOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = agentBridgeOpChain.then(fn, fn);
  agentBridgeOpChain = next.catch(() => { /* keep chain alive */ });
  return next;
}

/**
 * Stop both loopback connector servers (Webhook + Agent Bridge) through their
 * serialized lifecycle queues. Awaited before releasing the per-vault lock so
 * neither server can continue reading/writing an unlocked vault.
 */
export async function stopAllConnectorServers(): Promise<void> {
  if (getBridge().platform !== "electron") return;
  await Promise.all([
    serializeWebhookOp(async () => {
      try { await invoke("webhook:stop"); } catch { /* best-effort */ }
    }),
    serializeAgentBridgeOp(async () => {
      try { await invoke("agent-bridge:stop"); } catch { /* best-effort */ }
    }),
  ]);
}

/**
 * Create a new Markdown note atomically via `create_file_exclusive` (`wx` flag).
 * Never overwrites an existing note — appends a unique collision-safe suffix if
 * `baseRelPath` already exists.
 */
export async function createExclusiveNote(
  vaultPath: string,
  baseRelPath: string,
  content: string,
): Promise<string> {
  const extMatch = baseRelPath.match(/(\.[^./\\]+)$/);
  const ext = extMatch ? extMatch[1] : ".md";
  const stem = extMatch ? baseRelPath.slice(0, -ext.length) : baseRelPath;

  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate =
      attempt === 0
        ? `${stem}${ext}`
        : `${stem}-${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}${ext}`;
    try {
      await invoke("create_file_exclusive", { vault: vaultPath, path: candidate, content });
      return candidate;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("EEXIST") || msg.includes("already exists")) {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Could not create unique file for ${baseRelPath}`);
}

/**
 * Serialized, live-editor-safe append to today's Daily Note (`daily/YYYY-MM-DD.md`).
 * Prevents concurrent captures (Quick Capture + grimoire://daily) from dropping
 * entries and updates the live store/editor so closing the window never overwrites
 * the capture with stale editor content.
 */
export function appendToDailyNoteSerialized(
  vaultPath: string,
  line: string,
  dateStr = localDateString(),
): Promise<string> {
  const dailyPath = `daily/${dateStr}.md`;
  return enqueueMeetingWrite(vaultPath, dailyPath, async () => {
    const st = useStore.getState();
    const sameVault = st.vaultPath === vaultPath;
    const existingNote = sameVault
      ? st.notes.find((n) => n.path.toLowerCase() === dailyPath.toLowerCase())
      : undefined;

    let baseContent: string;
    if (existingNote && (st.unsavedNoteIds.has(existingNote.id) || st.noteContent.has(existingNote.id))) {
      commitLiveEditorContent(existingNote.id);
      baseContent = useStore.getState().getNoteContent(existingNote.id);
    } else {
      try {
        baseContent = await invoke<string>("read_file", { vault: vaultPath, path: dailyPath });
      } catch {
        baseContent = `# ${dateStr}\n`;
      }
    }

    const updated = `${baseContent.trimEnd()}\n\n${line}\n`;
    await invoke("write_file", { vault: vaultPath, path: dailyPath, content: updated });

    // Sync live store & editor state only if this vault is still active
    const afterSt = useStore.getState();
    if (afterSt.vaultPath === vaultPath) {
      const note = afterSt.notes.find((n) => n.path.toLowerCase() === dailyPath.toLowerCase());
      const meta = extractNoteMeta(updated);
      if (note) {
        afterSt.forceSetNoteContent(note.id, updated);
        afterSt.markSaved(note.id);
        afterSt.bumpExternalVersion(note.id);
        useStore.setState((s) => {
          const nextMeta = new Map(s.noteMeta);
          nextMeta.set(note.id, meta);
          return { noteMeta: nextMeta };
        });
      } else {
        const now = Date.now();
        afterSt.addNote({
          id: dailyPath,
          title: dateStr,
          content: updated,
          path: dailyPath,
          wordCount: meta.wordCount,
          createdAt: now,
          updatedAt: now,
          tags: meta.tags,
        });
      }
    }

    return dailyPath;
  });
}

/**
 * Mount once inside `App.tsx`. Pass `vaultLockAcquired = true` ONLY after
 * `vault:acquire-lock` has succeeded for the active `vaultPath`.
 */
export function useConnectorRuntime(vaultLockAcquired: boolean): void {
  const isDesktop = getBridge().platform === "electron";
  const vaultPath = useStore((s) => s.vaultPath);
  const plaudEnabled = useStore((s) => s.plaudEnabled);
  const webhookEnabled = useStore((s) => s.webhookEnabled);
  const webhookPort = useStore((s) => s.webhookPort);
  const webhookFolder = useStore((s) => s.webhookFolder);
  const agentBridgeEnabled = useStore((s) => s.agentBridgeEnabled);
  const agentBridgePort = useStore((s) => s.agentBridgePort);
  const agentBridgeAllowWrite = useStore((s) => s.agentBridgeAllowWrite);
  const agentBridgeIncludeExternalIngested = useStore((s) => s.agentBridgeIncludeExternalIngested);
  const agentBridgeAllowUnrestrictedWrites = useStore((s) => s.agentBridgeAllowUnrestrictedWrites);
  const agentBridgeWriteFolder = useStore((s) => s.agentBridgeWriteFolder);
  const agentBridgeRedactSecrets = useStore((s) => s.agentBridgeRedactSecrets);
  const agentBridgeEncapsulateOutput = useStore((s) => s.agentBridgeEncapsulateOutput);
  const plaudSyncIntervalMins = useStore((s) => s.plaudSyncIntervalMins);
  const plaudFolder = useStore((s) => s.plaudFolder);
  const plaudSinceDays = useStore((s) => s.plaudSinceDays);
  const plaudInboxFolder = useStore((s) => s.plaudInboxFolder);
  const incomingInboxEnabled = useStore((s) => s.incomingInboxEnabled);
  const incomingInboxFolder = useStore((s) => s.incomingInboxFolder);
  const incomingInboxTargetFolder = useStore((s) => s.incomingInboxTargetFolder);
  const audioInboxEnabled = useStore((s) => s.audioInboxEnabled);
  const audioInboxFolder = useStore((s) => s.audioInboxFolder);
  const audioInboxTargetFolder = useStore((s) => s.audioInboxTargetFolder);
  const audioInboxSummarize = useStore((s) => s.audioInboxSummarize);

  const ready = isDesktop && Boolean(vaultPath) && vaultLockAcquired;

  // 1. Subscribe to main-process `connector:activity` push events (scoped to active vault)
  useEffect(() => {
    if (!ready) return;
    const on = getElectronOn();
    if (!on) return;

    const unsub = on("connector:activity", (raw) => {
      if (!raw || typeof raw !== "object") return;
      const ev = raw as {
        connector?: ConnectorKind;
        status?: "ok" | "error";
        summary?: string;
        vaultPath?: string;
        notePath?: string;
      };
      if (!ev.connector || !ev.summary) return;
      // Ignore activity emitted for a different open vault window
      if (ev.vaultPath && ev.vaultPath !== vaultPath) return;

      recordConnectorActivity({
        connector: ev.connector,
        status: ev.status === "error" ? "error" : "ok",
        summary: ev.summary,
        notePath: ev.notePath,
      });
      if (ev.connector === "plaud" && ev.status === "ok" && ev.notePath && ev.vaultPath === vaultPath) {
        void backfillMeetingLinksForRecordingPaths(vaultPath, [ev.notePath]);
      }
    });

    return unsub;
  }, [ready, vaultPath]);

  // 2. Sole owner of Webhook Server lifecycle (start when enabled+ready, stop otherwise)
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;

    void serializeWebhookOp(async () => {
      if (cancelled) return;
      if (!ready || !webhookEnabled || !vaultPath) {
        try {
          await invoke("webhook:stop");
        } catch {
          // best-effort stop
        }
        return;
      }

      try {
        assertDistinctConnectorPorts(true, webhookPort, agentBridgeEnabled, agentBridgePort);
        let token = await getSecret("webhook:bearerToken");
        if (!token || token.length < 16) {
          token = await invoke<string>("webhook:generate-token");
          await setSecret("webhook:bearerToken", token);
        }
        if (cancelled) return;
        const st = await invoke<{ running: boolean; port: number }>("webhook:start", {
          vault: vaultPath,
          port: webhookPort,
          bearerToken: token,
          defaultPlaudFolder: webhookFolder,
        });
        if (st.running) {
          recordConnectorActivity({
            connector: "webhook",
            status: "ok",
            summary: `Webhook server listening on http://127.0.0.1:${st.port}`,
          });
        }
      } catch (err) {
        recordConnectorActivity({
          connector: "webhook",
          status: "error",
          summary: `Webhook server error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [isDesktop, ready, vaultPath, webhookEnabled, webhookPort, webhookFolder, agentBridgeEnabled, agentBridgePort]);

  // 3. Sole owner of Agent Bridge lifecycle (start when enabled+ready, stop otherwise)
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;

    void serializeAgentBridgeOp(async () => {
      if (cancelled) return;
      if (!ready || !agentBridgeEnabled || !vaultPath) {
        try {
          await invoke("agent-bridge:stop");
        } catch {
          // best-effort stop
        }
        return;
      }

      try {
        assertDistinctConnectorPorts(webhookEnabled, webhookPort, true, agentBridgePort);
        let token = await getSecret("mcp:bearerToken");
        if (!token || token.length < 16) {
          token = await invoke<string>("webhook:generate-token");
          await setSecret("mcp:bearerToken", token);
        }
        if (cancelled) return;
        const stateNow = useStore.getState();
        const st = await invoke<{ running: boolean; port: number }>("agent-bridge:start", {
          vault: vaultPath,
          port: agentBridgePort,
          bearerToken: token,
          allowWrite: agentBridgeAllowWrite,
          encapsulateOutput: agentBridgeEncapsulateOutput,
          redactSecrets: agentBridgeRedactSecrets,
          ollamaUrl: stateNow.embedAI?.provider?.baseUrl || undefined,
          embedModel: stateNow.embedAI?.model || undefined,
          policy: {
            includeExternalIngested: agentBridgeIncludeExternalIngested,
            writeSandboxFolder: agentBridgeAllowUnrestrictedWrites
              ? null
              : (agentBridgeWriteFolder.trim() || "Agent-Drafts"),
          },
        });
        if (st.running) {
          recordConnectorActivity({
            connector: "agent-bridge",
            status: "ok",
            summary: `Agent Bridge listening on http://127.0.0.1:${st.port} (${agentBridgeAllowWrite ? (agentBridgeAllowUnrestrictedWrites ? "read-write" : `sandboxed-write:${agentBridgeWriteFolder.trim() || "Agent-Drafts"}`) : "read-only"})`,
          });
        }
      } catch (err) {
        recordConnectorActivity({
          connector: "agent-bridge",
          status: "error",
          summary: `Agent Bridge error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    isDesktop,
    ready,
    vaultPath,
    agentBridgeEnabled,
    agentBridgePort,
    agentBridgeAllowWrite,
    agentBridgeIncludeExternalIngested,
    agentBridgeAllowUnrestrictedWrites,
    agentBridgeWriteFolder,
    agentBridgeRedactSecrets,
    agentBridgeEncapsulateOutput,
    webhookEnabled,
    webhookPort,
  ]);

  // 4. Background Plaud Direct Sync poller (honors plaudEnabled && plaudSyncIntervalMins > 0)
  useEffect(() => {
    if (!ready || !vaultPath || !plaudEnabled || plaudSyncIntervalMins <= 0) return;
    const intervalMs = Math.max(1, plaudSyncIntervalMins) * 60_000;

    const tick = async () => {
      await plaudSyncLock.run(async () => {
        const token = await getSecret("plaud:token");
        if (!token.trim()) return;
        try {
          const res = await invoke<{
            synced: number;
            created: number;
            updated: number;
            skipped: number;
            notes: string[];
            errors: string[];
          }>("plaud:sync", {
            vault: vaultPath,
            token,
            targetFolder: plaudFolder,
            sinceDays: plaudSinceDays,
          });
          if (res.notes.length > 0) {
            await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes);
          }
          if (res.created > 0 || res.updated > 0 || res.errors.length > 0) {
            recordConnectorActivity({
              connector: "plaud",
              status: res.errors.length > 0 ? "error" : "ok",
              summary: `Auto-sync: ${res.created} created, ${res.updated} updated${res.errors.length ? ` (${res.errors.length} error(s))` : ""}`,
              notePath: res.notes[0],
            });
          }
        } catch (err) {
          recordConnectorActivity({
            connector: "plaud",
            status: "error",
            summary: `Auto-sync failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });
    };

    const timer = setInterval(() => {
      void tick();
    }, intervalMs);

    return () => clearInterval(timer);
  }, [ready, vaultPath, plaudEnabled, plaudSyncIntervalMins, plaudFolder, plaudSinceDays]);

  // 5. Watch-folder auto-ingest on `vault:file-changed` (debounced 2s, coalesced pending-scan drain)
  //    plus a one-time catch-up scan on vault ready so files synced while offline/asleep ingest OOB.
  useEffect(() => {
    if (!ready || !vaultPath) return;

    const runUniversalScan = () => {
      void incomingInboxLock.runCoalesced(async () => {
        try {
          const res = await invoke<{ processed: number; failed: number; malformed?: number; notes: string[] }>("connectors:scan-incoming-inbox", {
            vault: vaultPath,
            inboxFolder: incomingInboxFolder,
            targetFolder: incomingInboxTargetFolder,
          });
          const malformedCount = res.malformed ?? 0;
          const processingErrors = Math.max(0, res.failed - malformedCount);
          const failureParts: string[] = [];
          if (malformedCount > 0) failureParts.push(`${malformedCount} malformed moved to .failed/`);
          if (processingErrors > 0) failureParts.push(`${processingErrors} processing error${processingErrors === 1 ? "" : "s"} left pending`);
          if (res.processed > 0) {
            await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes);
            recordConnectorActivity({
              connector: "webhook",
              status: res.failed > 0 ? "error" : "ok",
              summary: `Auto-imported ${res.processed} automation inbox file${res.processed === 1 ? "" : "s"}${failureParts.length > 0 ? ` (${failureParts.join(", ")})` : ""}`,
              notePath: res.notes[0],
            });
          } else if (res.failed > 0) {
            recordConnectorActivity({
              connector: "webhook",
              status: "error",
              summary: `Automation inbox: ${failureParts.join(", ") || `${res.failed} failed`}`,
            });
          }
        } catch (err) {
          recordConnectorActivity({
            connector: "webhook",
            status: "error",
            summary: `Automation inbox auto-scan failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });
    };

    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    if (incomingInboxEnabled) {
      startupTimer = setTimeout(runUniversalScan, 2500);
    }

    const on = getElectronOn();
    if (!on) {
      return () => {
        if (startupTimer) clearTimeout(startupTimer);
      };
    }

    const jsonPrefix = sanitizeVaultFolder(plaudInboxFolder, "inbox/plaud").toLowerCase() + "/";
    const incomingPrefix = sanitizeVaultFolder(incomingInboxFolder, "inbox/incoming").toLowerCase() + "/";
    const audioPrefix = sanitizeVaultFolder(audioInboxFolder, "inbox/audio").toLowerCase() + "/";
    let jsonTimer: ReturnType<typeof setTimeout> | null = null;
    let incomingTimer: ReturnType<typeof setTimeout> | null = null;
    let audioTimer: ReturnType<typeof setTimeout> | null = null;

    const unsub = on("vault:file-changed", (batch) => {
      const paths: string[] = Array.isArray(batch)
        ? batch.map((e) => (typeof e === "string" ? e : String((e as { path?: string })?.path ?? "")))
        : [];
      if (paths.length === 0) return;

      let triggerJson = false;
      let triggerIncoming = false;
      let triggerAudio = false;
      for (const rawPath of paths) {
        const norm = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
        const isArchived = norm.includes("/.processed/") || norm.includes("/.failed/");
        if (!isArchived && norm.startsWith(jsonPrefix) && norm.endsWith(".json")) {
          triggerJson = true;
        }
        if (
          incomingInboxEnabled &&
          !isArchived &&
          norm.startsWith(incomingPrefix) &&
          (norm.endsWith(".json") || norm.endsWith(".txt"))
        ) {
          triggerIncoming = true;
        }
        if (audioInboxEnabled && norm.startsWith(audioPrefix) && isAudioPath(norm)) {
          triggerAudio = true;
        }
      }

      if (triggerIncoming) {
        if (incomingTimer) clearTimeout(incomingTimer);
        incomingTimer = setTimeout(runUniversalScan, 2000);
      }

      if (triggerJson) {
        if (jsonTimer) clearTimeout(jsonTimer);
        jsonTimer = setTimeout(() => {
          void plaudInboxLock.runCoalesced(async () => {
            try {
              const res = await invoke<{ processed: number; notes: string[] }>("connectors:scan-plaud-inbox", {
                vault: vaultPath,
                inboxFolder: plaudInboxFolder,
                targetFolder: webhookFolder,
              });
              if (res.processed > 0) {
                await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes);
                recordConnectorActivity({
                  connector: "webhook",
                  status: "ok",
                  summary: `Auto-imported ${res.processed} Plaud JSON inbox file${res.processed === 1 ? "" : "s"}`,
                  notePath: res.notes[0],
                });
              }
            } catch (err) {
              recordConnectorActivity({
                connector: "webhook",
                status: "error",
                summary: `Plaud JSON inbox auto-scan failed: ${err instanceof Error ? err.message : String(err)}`,
              });
            }
          });
        }, 2000);
      }

      if (triggerAudio) {
        if (audioTimer) clearTimeout(audioTimer);
        audioTimer = setTimeout(() => {
          void audioInboxLock.runCoalesced(async () => {
            try {
              const st = useStore.getState();
              if (st.vaultPath !== vaultPath) return;
              const res = await processAudioInbox({
                vaultPath,
                inboxFolder: audioInboxFolder,
                targetFolder: audioInboxTargetFolder,
                summarize: audioInboxSummarize,
                transcribeAI: st.transcribeAI,
                agentAI: st.agentAI,
              });
              if (res.processed > 0) {
                await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes);
                recordConnectorActivity({
                  connector: "audio",
                  status: res.errors.length > 0 ? "error" : "ok",
                  summary: `Auto-transcribed ${res.processed} audio file${res.processed === 1 ? "" : "s"}`,
                  notePath: res.notes[0],
                });
              } else if (res.errors.length > 0) {
                recordConnectorActivity({
                  connector: "audio",
                  status: "error",
                  summary: `Audio auto-pipeline error: ${res.errors[0].error}`,
                });
              }
            } catch (err) {
              recordConnectorActivity({
                connector: "audio",
                status: "error",
                summary: `Audio auto-pipeline failed: ${err instanceof Error ? err.message : String(err)}`,
              });
            }
          });
        }, 2000);
      }
    });

    return () => {
      unsub();
      if (startupTimer) clearTimeout(startupTimer);
      if (incomingTimer) clearTimeout(incomingTimer);
      if (jsonTimer) clearTimeout(jsonTimer);
      if (audioTimer) clearTimeout(audioTimer);
    };
  }, [
    ready,
    vaultPath,
    plaudInboxFolder,
    incomingInboxEnabled,
    incomingInboxFolder,
    incomingInboxTargetFolder,
    webhookFolder,
    audioInboxEnabled,
    audioInboxFolder,
    audioInboxTargetFolder,
    audioInboxSummarize,
  ]);
}
