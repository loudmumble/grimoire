/**
 * Renderer-side outbound webhook dispatcher (Grimoire -> Slack / Discord /
 * Microsoft Teams / Zapier / Make / n8n / Custom HTTPS Webhooks).
 *
 * Reads webhook URLs and optional Authorization headers from the OS keychain
 * (`safeStorage`) and delegates transmission to Electron's main-process
 * `webhook:send-outbound` IPC (which enforces HTTPS, SSRF checks, and secret
 * redaction).
 */

import { useStore, type Note } from "@/store";
import { invoke, getBridge } from "@/lib/bridge";
import { getSecret } from "@/lib/secrets";
import { getLiveNoteContent } from "@/lib/liveContent";
import { appConfirm } from "@/components/ui/AppDialog";
import { recordConnectorActivity } from "@/lib/connectors/activityLog";
import {
  extractNoteShareData,
  formatLabel,
  type OutboundPayloadMode,
  type OutboundWebhookTarget,
  type ResolvedOutboundFormat,
} from "@/lib/connectors/automationPayloads";

export interface OutboundSendOutcome {
  ok: boolean;
  cancelled?: boolean;
  message: string;
  format?: ResolvedOutboundFormat;
  redactedCount?: number;
}

interface MainOutboundResponse {
  ok: boolean;
  status: number;
  format: ResolvedOutboundFormat;
  redactedCount: number;
  responseSnippet?: string;
  error?: string;
}

function emitToast(message: string, type: "success" | "error" | "info" = "info", duration = 4500): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("grimoire:toast", { detail: { message, type, duration } }));
}

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/** Tracks last auto-triggered content hash per (vault, noteId, targetId) to prevent spam loops. */
const autoTriggeredHashes = new Map<string, string>();
/** Tracks currently in-flight auto-tag dispatches to suppress concurrent duplicate sends while allowing retry on failure. */
const autoTriggeredInFlight = new Set<string>();
/** Monotonic sequence per dedupeKey so older out-of-order completions cannot overwrite a newer delivered hash. */
const autoTriggeredSeq = new Map<string, number>();

export function clearAutoTriggerCache(): void {
  autoTriggeredHashes.clear();
  autoTriggeredInFlight.clear();
  autoTriggeredSeq.clear();
}

/**
 * Send a note (full content, summary excerpt, or open `- [ ]` tasks) to a
 * configured outbound webhook target.
 */
export async function sendNoteToOutboundTarget(
  note: Note,
  target: OutboundWebhookTarget,
  opts?: {
    modeOverride?: OutboundPayloadMode;
    silentToast?: boolean;
    skipPrivatePrompt?: boolean;
    contentOverride?: string;
  },
): Promise<OutboundSendOutcome> {
  if (getBridge().platform !== "electron") {
    const msg = "Outbound webhooks are currently available on the desktop app.";
    if (!opts?.silentToast) emitToast(msg, "info");
    return { ok: false, message: msg };
  }

  const st = useStore.getState();
  const vaultPath = st.vaultPath;
  if (!vaultPath) {
    return { ok: false, message: "Open a vault before sending a note." };
  }

  const url = (await getSecret(`outbound:${target.id}:url`)).trim();
  if (!url) {
    const msg = `No webhook URL saved for "${target.name}". Configure it in Settings → Connectors & Agents.`;
    if (!opts?.silentToast) emitToast(msg, "error");
    return { ok: false, message: msg };
  }

  let content: string;
  if (opts?.contentOverride !== undefined) {
    content = opts.contentOverride;
  } else {
    try {
      content = await getLiveNoteContent(vaultPath, note);
    } catch (err) {
      const msg = `Could not read "${note.title}": ${err instanceof Error ? err.message : String(err)}`;
      if (!opts?.silentToast) emitToast(msg, "error");
      return { ok: false, message: msg };
    }
  }

  const mode = opts?.modeOverride ?? target.mode;
  const parsed = extractNoteShareData(content, note.title, note.path);

  if (parsed.isPrivate && !opts?.skipPrivatePrompt) {
    const proceed = await appConfirm(
      `"${note.title}" is marked private (#private or ai: false).\n\nSend it to "${target.name}" anyway?`,
    );
    if (!proceed) {
      return { ok: false, cancelled: true, message: "Cancelled sending private note." };
    }
  }

  if (mode === "tasks" && parsed.openTasks.length === 0) {
    const msg = `"${note.title}" has no open action items (- [ ]) to send.`;
    if (!opts?.silentToast) emitToast(msg, "info");
    return { ok: false, message: msg };
  }

  const authHeader = target.hasAuthHeader
    ? (await getSecret(`outbound:${target.id}:auth`)).trim()
    : "";

  try {
    const res = await invoke<MainOutboundResponse>("webhook:send-outbound", {
      url,
      format: target.format,
      mode,
      title: note.title,
      notePath: note.path,
      content,
      vaultName: st.vaultName || "",
      authHeader: authHeader || undefined,
      redactSecrets: st.outboundRedactSecrets,
    });

    if (!res.ok) {
      const msg = `Failed to send "${note.title}" to ${target.name}: ${res.error || `HTTP ${res.status}`}`;
      recordConnectorActivity({ connector: "webhook", status: "error", summary: msg, notePath: note.path });
      if (!opts?.silentToast) emitToast(msg, "error", 6000);
      return { ok: false, message: msg, format: res.format, redactedCount: res.redactedCount };
    }

    const redactNote = res.redactedCount > 0 ? ` (${res.redactedCount} secret${res.redactedCount === 1 ? "" : "s"} redacted)` : "";
    const modeLabel = mode === "tasks" ? `${parsed.openTasks.length} task${parsed.openTasks.length === 1 ? "" : "s"} from ` : "";
    const msg = `Sent ${modeLabel}"${note.title}" to ${target.name} (${formatLabel(res.format)})${redactNote}.`;
    recordConnectorActivity({ connector: "webhook", status: "ok", summary: msg, notePath: note.path });
    if (!opts?.silentToast) emitToast(msg, "success");
    return { ok: true, message: msg, format: res.format, redactedCount: res.redactedCount };
  } catch (err) {
    const msg = `Failed to send "${note.title}" to ${target.name}: ${err instanceof Error ? err.message : String(err)}`;
    recordConnectorActivity({ connector: "webhook", status: "error", summary: msg, notePath: note.path });
    if (!opts?.silentToast) emitToast(msg, "error", 6000);
    return { ok: false, message: msg };
  }
}

/**
 * Send a lightweight sample test payload to verify an outbound destination URL.
 */
export async function testOutboundTarget(
  target: OutboundWebhookTarget,
  overrideUrl?: string,
  overrideAuth?: string,
): Promise<OutboundSendOutcome> {
  if (getBridge().platform !== "electron") {
    return { ok: false, message: "Outbound webhooks are only available on desktop." };
  }
  const st = useStore.getState();
  const url = (overrideUrl ?? (await getSecret(`outbound:${target.id}:url`))).trim();
  if (!url) {
    return { ok: false, message: "Enter a webhook URL first." };
  }
  const authHeader = (
    overrideAuth !== undefined
      ? overrideAuth
      : target.hasAuthHeader
        ? await getSecret(`outbound:${target.id}:auth`)
        : ""
  ).trim();

  try {
    const res = await invoke<MainOutboundResponse>("webhook:send-outbound", {
      url,
      format: target.format,
      mode: target.mode,
      title: "Grimoire Connection Test",
      notePath: "Grimoire Test.md",
      content:
        "# Grimoire Connection Test\n\n## Summary\n\nYour Grimoire outbound webhook is connected and ready to share notes and action items.\n\n- [ ] Verify message appeared in destination\n",
      vaultName: st.vaultName || "Grimoire",
      authHeader: authHeader || undefined,
      redactSecrets: st.outboundRedactSecrets,
    });
    if (!res.ok) {
      return { ok: false, message: `Test failed (${res.error || `HTTP ${res.status}`}).`, format: res.format };
    }
    const msg = `Connected to ${target.name} (${formatLabel(res.format)}, HTTP ${res.status}).`;
    recordConnectorActivity({ connector: "webhook", status: "ok", summary: `Test ping OK: ${target.name}` });
    return { ok: true, message: msg, format: res.format };
  } catch (err) {
    return { ok: false, message: `Test failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Opt-in tag-triggered automation: when a note is saved and matches an enabled
 * target's `autoTriggerTag`, dispatch once per content hash (never auto-sends
 * `#private` / `ai: false` notes).
 */
export async function triggerAutoTagWebhooks(
  vaultPath: string,
  note: Note,
  savedContent: string,
): Promise<void> {
  if (getBridge().platform !== "electron") return;
  const st = useStore.getState();
  if (st.vaultPath !== vaultPath) return;

  const autoTargets = st.outboundWebhooks.filter(
    (t) => t.enabled && Boolean(t.autoTriggerTag?.trim()),
  );
  if (autoTargets.length === 0) return;

  const parsed = extractNoteShareData(savedContent, note.title, note.path);
  if (parsed.isPrivate) return; // Never auto-transmit private notes
  const lowerTags = new Set(parsed.tags.map((t) => t.toLowerCase()));
  const contentHash = simpleHash(savedContent);

  for (const target of autoTargets) {
    const triggerTag = target.autoTriggerTag!.replace(/^#/, "").trim().toLowerCase();
    if (!triggerTag || !lowerTags.has(triggerTag)) continue;
    const dedupeKey = `${vaultPath}::${note.id}::${target.id}`;
    const inFlightKey = `${dedupeKey}::${contentHash}`;
    if (autoTriggeredHashes.get(dedupeKey) === contentHash) continue;
    if (autoTriggeredInFlight.has(inFlightKey)) continue;
    const seq = (autoTriggeredSeq.get(dedupeKey) ?? 0) + 1;
    autoTriggeredSeq.set(dedupeKey, seq);
    autoTriggeredInFlight.add(inFlightKey);
    void sendNoteToOutboundTarget(note, target, {
      skipPrivatePrompt: true,
      contentOverride: savedContent,
    })
      .then((outcome) => {
        if (outcome.ok && autoTriggeredSeq.get(dedupeKey) === seq) {
          autoTriggeredHashes.set(dedupeKey, contentHash);
        }
      })
      .catch(() => { /* handled inside sendNoteToOutboundTarget */ })
      .finally(() => {
        autoTriggeredInFlight.delete(inFlightKey);
      });
  }
}
