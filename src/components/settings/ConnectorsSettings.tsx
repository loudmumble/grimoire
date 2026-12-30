import { useState, useEffect, useMemo, useSyncExternalStore } from "react";
import { RefreshCw, Copy, Check, KeyRound, Mic, Webhook, FolderInput, Send, Plus, Trash2, FolderPlus } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { invoke, getBridge } from "@/lib/bridge";
import { getSecret, setSecret, deleteSecret } from "@/lib/secrets";
import { processAudioInbox } from "@/lib/connectors/audioInbox";
import {
  recordConnectorActivity,
  getConnectorActivity,
  subscribeConnectorActivity,
  clearConnectorActivity,
} from "@/lib/connectors/activityLog";
import {
  assertDistinctConnectorPorts,
  backfillMeetingLinksForRecordingPaths,
  enqueueMeetingWrite,
  plaudSyncLock,
  plaudInboxLock,
  incomingInboxLock,
  audioInboxLock,
} from "@/lib/connectors/connectorRuntime";
import {
  findMatchingRecordingsForMeeting,
  appendRecordingLinksToMeeting,
} from "@/lib/connectors/meetingLinker";
import {
  buildAutomationRecipes,
  detectWebhookFormat,
  extractSafeHostHint,
  formatLabel,
  type OutboundPayloadMode,
  type OutboundWebhookFormat,
  type OutboundWebhookTarget,
} from "@/lib/connectors/automationPayloads";
import { testOutboundTarget } from "@/lib/connectors/outboundDispatch";
import { Toggle, SettingRow, SectionHeader } from "./shared";

const inputStyle: React.CSSProperties = {
  background: "var(--surface0, var(--overlay))",
  border: "1px solid var(--overlay0, var(--overlay))",
  borderRadius: 6,
  color: "var(--text)",
  fontSize: 12,
  padding: "5px 8px",
  width: 200,
};

const btnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  padding: "5px 10px",
  borderRadius: 6,
  border: "1px solid var(--overlay0, var(--overlay))",
  background: "var(--surface0, var(--overlay))",
  color: "var(--text)",
  fontSize: 11,
  fontWeight: 500,
  cursor: "pointer",
};

export default function ConnectorsSettings() {
  const {
    vaultPath,
    transcribeAI,
    agentAI,
    plaudEnabled, setPlaudEnabled,
    plaudFolder, setPlaudFolder,
    plaudSinceDays, setPlaudSinceDays,
    plaudSyncIntervalMins, setPlaudSyncIntervalMins,
    webhookEnabled, setWebhookEnabled,
    webhookPort, setWebhookPort,
    webhookFolder, setWebhookFolder,
    plaudInboxFolder, setPlaudInboxFolder,
    incomingInboxEnabled, setIncomingInboxEnabled,
    incomingInboxFolder, setIncomingInboxFolder,
    incomingInboxTargetFolder, setIncomingInboxTargetFolder,
    outboundWebhooks, addOutboundWebhook, updateOutboundWebhook, removeOutboundWebhook,
    outboundRedactSecrets, setOutboundRedactSecrets,
    audioInboxEnabled, setAudioInboxEnabled,
    audioInboxFolder, setAudioInboxFolder,
    audioInboxTargetFolder, setAudioInboxTargetFolder,
    audioInboxSummarize, setAudioInboxSummarize,
    agentBridgeEnabled, setAgentBridgeEnabled,
    agentBridgePort, setAgentBridgePort,
    agentBridgeAllowWrite, setAgentBridgeAllowWrite,
    agentBridgeIncludeExternalIngested, setAgentBridgeIncludeExternalIngested,
    agentBridgeAllowUnrestrictedWrites, setAgentBridgeAllowUnrestrictedWrites,
    agentBridgeWriteFolder, setAgentBridgeWriteFolder,
    agentBridgeRedactSecrets, setAgentBridgeRedactSecrets,
    agentBridgeEncapsulateOutput, setAgentBridgeEncapsulateOutput,
  } = useStore(useShallow((s) => ({
    vaultPath: s.vaultPath,
    transcribeAI: s.transcribeAI,
    agentAI: s.agentAI,
    plaudEnabled: s.plaudEnabled, setPlaudEnabled: s.setPlaudEnabled,
    plaudFolder: s.plaudFolder, setPlaudFolder: s.setPlaudFolder,
    plaudSinceDays: s.plaudSinceDays, setPlaudSinceDays: s.setPlaudSinceDays,
    plaudSyncIntervalMins: s.plaudSyncIntervalMins, setPlaudSyncIntervalMins: s.setPlaudSyncIntervalMins,
    webhookEnabled: s.webhookEnabled, setWebhookEnabled: s.setWebhookEnabled,
    webhookPort: s.webhookPort, setWebhookPort: s.setWebhookPort,
    webhookFolder: s.webhookFolder, setWebhookFolder: s.setWebhookFolder,
    plaudInboxFolder: s.plaudInboxFolder, setPlaudInboxFolder: s.setPlaudInboxFolder,
    incomingInboxEnabled: s.incomingInboxEnabled, setIncomingInboxEnabled: s.setIncomingInboxEnabled,
    incomingInboxFolder: s.incomingInboxFolder, setIncomingInboxFolder: s.setIncomingInboxFolder,
    incomingInboxTargetFolder: s.incomingInboxTargetFolder, setIncomingInboxTargetFolder: s.setIncomingInboxTargetFolder,
    outboundWebhooks: s.outboundWebhooks,
    addOutboundWebhook: s.addOutboundWebhook,
    updateOutboundWebhook: s.updateOutboundWebhook,
    removeOutboundWebhook: s.removeOutboundWebhook,
    outboundRedactSecrets: s.outboundRedactSecrets, setOutboundRedactSecrets: s.setOutboundRedactSecrets,
    audioInboxEnabled: s.audioInboxEnabled, setAudioInboxEnabled: s.setAudioInboxEnabled,
    audioInboxFolder: s.audioInboxFolder, setAudioInboxFolder: s.setAudioInboxFolder,
    audioInboxTargetFolder: s.audioInboxTargetFolder, setAudioInboxTargetFolder: s.setAudioInboxTargetFolder,
    audioInboxSummarize: s.audioInboxSummarize, setAudioInboxSummarize: s.setAudioInboxSummarize,
    agentBridgeEnabled: s.agentBridgeEnabled, setAgentBridgeEnabled: s.setAgentBridgeEnabled,
    agentBridgePort: s.agentBridgePort, setAgentBridgePort: s.setAgentBridgePort,
    agentBridgeAllowWrite: s.agentBridgeAllowWrite, setAgentBridgeAllowWrite: s.setAgentBridgeAllowWrite,
    agentBridgeIncludeExternalIngested: s.agentBridgeIncludeExternalIngested,
    setAgentBridgeIncludeExternalIngested: s.setAgentBridgeIncludeExternalIngested,
    agentBridgeAllowUnrestrictedWrites: s.agentBridgeAllowUnrestrictedWrites,
    setAgentBridgeAllowUnrestrictedWrites: s.setAgentBridgeAllowUnrestrictedWrites,
    agentBridgeWriteFolder: s.agentBridgeWriteFolder,
    setAgentBridgeWriteFolder: s.setAgentBridgeWriteFolder,
    agentBridgeRedactSecrets: s.agentBridgeRedactSecrets,
    setAgentBridgeRedactSecrets: s.setAgentBridgeRedactSecrets,
    agentBridgeEncapsulateOutput: s.agentBridgeEncapsulateOutput,
    setAgentBridgeEncapsulateOutput: s.setAgentBridgeEncapsulateOutput,
  })));

  const isDesktop = getBridge().platform === "electron";
  const [plaudToken, setPlaudToken] = useState("");
  const [bearerToken, setBearerToken] = useState("");
  const [newTargetName, setNewTargetName] = useState("");
  const [newTargetUrl, setNewTargetUrl] = useState("");
  const [newTargetFormat, setNewTargetFormat] = useState<OutboundWebhookFormat>("auto");
  const [newTargetMode, setNewTargetMode] = useState<OutboundPayloadMode>("summary");
  const [newTargetAuth, setNewTargetAuth] = useState("");
  const [newTargetAutoTag, setNewTargetAutoTag] = useState("");
  const [showOutboundAdvanced, setShowOutboundAdvanced] = useState(false);
  const [activeRecipeId, setActiveRecipeId] = useState("cloud-drop");
  const [protonCalUrl, setProtonCalUrl] = useState("");
  const [googleCalUrl, setGoogleCalUrl] = useState("");
  const [calEvents, setCalEvents] = useState<Array<{ uid: string; calendarName: string; summary: string; start: string; end: string; allDay: boolean; location: string; description: string; attendees: string[]; meetingUrl?: string }>>([]);
  const loadImapConfig = () => {
    try {
      const raw = localStorage.getItem("grimoire:imap-config");
      if (raw) return JSON.parse(raw) as Partial<{ host: string; port: number; secure: boolean; user: string; mailbox: string; targetFolder: string }>;
    } catch { /* ignore */ }
    return {};
  };
  const initialImap = loadImapConfig();
  const [imapHost, setImapHost] = useState(initialImap.host ?? "127.0.0.1");
  const [imapPort, setImapPort] = useState(initialImap.port ?? 1143);
  const [imapSecure, setImapSecure] = useState(initialImap.secure ?? false);
  const [imapUser, setImapUser] = useState(initialImap.user ?? "");
  const [imapPassword, setImapPassword] = useState("");
  const [imapMailbox, setImapMailbox] = useState(initialImap.mailbox ?? "INBOX");
  const [imapTargetFolder, setImapTargetFolder] = useState(initialImap.targetFolder ?? "Mail");

  useEffect(() => {
    try {
      localStorage.setItem(
        "grimoire:imap-config",
        JSON.stringify({
          host: imapHost,
          port: imapPort,
          secure: imapSecure,
          user: imapUser,
          mailbox: imapMailbox,
          targetFolder: imapTargetFolder,
        }),
      );
    } catch { /* ignore */ }
  }, [imapHost, imapPort, imapSecure, imapUser, imapMailbox, imapTargetFolder]);
  const [mcpToken, setMcpToken] = useState("");
  const [webhookStatus, setWebhookStatus] = useState<{ running: boolean; port: number | null }>({ running: false, port: null });
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getSecret("plaud:token").then((t) => setPlaudToken(t));
    void getSecret("webhook:bearerToken").then((t) => setBearerToken(t));
    void getSecret("cal:protonUrl").then((t) => setProtonCalUrl(t));
    void getSecret("cal:googleUrl").then((t) => setGoogleCalUrl(t));
    void getSecret("imap:password").then((t) => setImapPassword(t));
    void getSecret("mcp:bearerToken").then((t) => setMcpToken(t));
    if (isDesktop) {
      invoke<{ running: boolean; port: number | null }>("webhook:status")
        .then((st) => setWebhookStatus(st))
        .catch(() => { /* ignore */ });
      invoke<{ running: boolean; port: number | null }>("agent-bridge:status")
        .then((st) => {
          if (st.running && st.port) setAgentBridgePort(st.port);
        })
        .catch(() => { /* ignore */ });
    }
  }, [isDesktop, setAgentBridgePort]);

  const handleToggleAgentBridge = async (next: boolean) => {
    setStatusMsg(null);
    try {
      if (next) {
        assertDistinctConnectorPorts(webhookEnabled, webhookPort, true, agentBridgePort);
      }
      // `connectorRuntime` owns serialized start/stop & keychain token consistency
      setAgentBridgeEnabled(next);
      setStatusMsg(
        next
          ? `Starting Agent Bridge on http://127.0.0.1:${agentBridgePort} (${agentBridgeAllowWrite ? "read-write" : "read-only"})…`
          : "Stopping Agent Bridge…",
      );
      if (isDesktop && next) {
        setTimeout(() => {
          void getSecret("mcp:bearerToken").then((t) => { if (t) setMcpToken(t); });
        }, 300);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setAgentBridgeEnabled(false);
      setStatusMsg(`Agent Bridge error: ${errMsg}`);
      recordConnectorActivity({ connector: "agent-bridge", status: "error", summary: errMsg });
    }
  };

  const handleFetchCalendars = async () => {
    if (!isDesktop) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const feeds: Array<{ name: string; url: string }> = [];
      if (protonCalUrl.trim()) feeds.push({ name: "Proton Calendar", url: protonCalUrl.trim() });
      if (googleCalUrl.trim()) feeds.push({ name: "Google Calendar", url: googleCalUrl.trim() });
      const now = new Date();
      const end = new Date(now.getTime() + 14 * 86_400_000);
      const res = await invoke<{ events: typeof calEvents; errors: string[] }>("calendar:fetch-events", {
        feeds,
        startDate: now.toISOString(),
        endDate: end.toISOString(),
      });
      setCalEvents(res.events);
      const msg = `Calendar sync: loaded ${res.events.length} upcoming event(s) for the next 14 days${res.errors.length ? ` (${res.errors.join("; ")})` : ""}.`;
      setStatusMsg(msg);
      recordConnectorActivity({
        connector: "calendar",
        status: res.errors.length > 0 ? "error" : "ok",
        summary: msg,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Calendar sync failed: ${errMsg}`);
      recordConnectorActivity({ connector: "calendar", status: "error", summary: `Calendar sync failed: ${errMsg}` });
    } finally {
      setBusy(false);
    }
  };

  const activity = useSyncExternalStore(subscribeConnectorActivity, getConnectorActivity);

  const handleCreateMeetingNote = async (ev: (typeof calEvents)[number]) => {
    if (!isDesktop || !vaultPath) return;
    try {
      const res = await invoke<{ relativePath: string }>("calendar:create-meeting-note", {
        vault: vaultPath,
        event: ev,
        targetFolder: "Meetings",
      });
      // Cross-connector workflow: auto-link matching Plaud / audio transcripts from the same time window
      const st = useStore.getState();
      const matches = st.vaultPath === vaultPath
        ? findMatchingRecordingsForMeeting(ev.summary, ev.start, st.notes, st.noteMeta)
        : [];
      if (matches.length > 0) {
        await enqueueMeetingWrite(vaultPath, res.relativePath, async () => {
          try {
            const raw = await invoke<string>("read_file", { vault: vaultPath, path: res.relativePath });
            const linked = appendRecordingLinksToMeeting(raw, matches);
            if (linked !== raw) {
              await invoke("write_file", { vault: vaultPath, path: res.relativePath, content: linked });
            }
          } catch {
            // best-effort linking
          }
        });
      }
      const msg =
        matches.length > 0
          ? `Created meeting note: ${res.relativePath} (linked ${matches.length} Plaud/audio recording${matches.length === 1 ? "" : "s"})`
          : `Created meeting note: ${res.relativePath}`;
      setStatusMsg(msg);
      recordConnectorActivity({ connector: "calendar", status: "ok", summary: msg, notePath: res.relativePath });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Meeting note failed: ${errMsg}`);
      recordConnectorActivity({ connector: "calendar", status: "error", summary: errMsg });
    }
  };

  const handleTestImap = async () => {
    if (!isDesktop) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await invoke<{ ok: boolean; mailboxes?: string[]; error?: string }>("mail:test-connection", {
        host: imapHost,
        port: imapPort,
        secure: imapSecure,
        user: imapUser,
        password: imapPassword,
        allowSelfSignedLocalhost: true,
      });
      setStatusMsg(
        res.ok
          ? `IMAP connected! Found ${res.mailboxes?.length ?? 0} mailbox(es).`
          : `IMAP error: ${res.error ?? "Connection failed"}`,
      );
    } catch (err) {
      setStatusMsg(`IMAP test failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSyncImap = async () => {
    if (!isDesktop || !vaultPath) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await invoke<{ synced: number; created: number; updated: number; notes?: string[] }>("mail:sync-folder", {
        vault: vaultPath,
        host: imapHost,
        port: imapPort,
        secure: imapSecure,
        user: imapUser,
        password: imapPassword,
        mailbox: imapMailbox,
        targetFolder: imapTargetFolder,
        limit: 25,
        allowSelfSignedLocalhost: true,
      });
      const msg = `Mail sync complete: ${res.created} created, ${res.updated} updated.`;
      setStatusMsg(msg);
      recordConnectorActivity({ connector: "mail", status: "ok", summary: msg, notePath: res.notes?.[0] });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Mail sync failed: ${errMsg}`);
      recordConnectorActivity({ connector: "mail", status: "error", summary: `Mail sync failed: ${errMsg}` });
    } finally {
      setBusy(false);
    }
  };

  const handleSavePlaudToken = async (val: string) => {
    setPlaudToken(val);
    await setSecret("plaud:token", val.trim());
  };

  const handleTestPlaud = async () => {
    if (!isDesktop) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await invoke<{ ok: boolean; count?: number; error?: string }>("plaud:test-connection", {
        token: plaudToken,
      });
      setStatusMsg(
        res.ok
          ? `Plaud connected! Found ${res.count ?? 0} recording(s).`
          : `Plaud connection failed: ${res.error ?? "Unknown error"}`,
      );
    } catch (err) {
      setStatusMsg(`Plaud test failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSyncPlaud = async () => {
    if (!isDesktop || !vaultPath) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const ran = await plaudSyncLock.run(async () => {
        const res = await invoke<{ synced: number; created: number; updated: number; skipped: number; notes: string[]; errors: string[] }>("plaud:sync", {
          vault: vaultPath,
          token: plaudToken,
          targetFolder: plaudFolder,
          sinceDays: plaudSinceDays,
        });
        const linked = res.notes.length > 0
          ? await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes)
          : 0;
        const msg = `Plaud Sync complete: ${res.created} created, ${res.updated} updated, ${res.skipped} skipped${linked > 0 ? `, linked to ${linked} meeting(s)` : ""}${res.errors.length ? ` (${res.errors.length} error(s))` : ""}.`;
        setStatusMsg(msg);
        recordConnectorActivity({
          connector: "plaud",
          status: res.errors.length > 0 ? "error" : "ok",
          summary: msg,
          notePath: res.notes[0],
        });
      });
      if (ran === null) {
        setStatusMsg("Plaud sync is already running in the background.");
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Plaud sync failed: ${errMsg}`);
      recordConnectorActivity({ connector: "plaud", status: "error", summary: `Plaud sync failed: ${errMsg}` });
    } finally {
      setBusy(false);
    }
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleGenerateToken = async () => {
    let token: string;
    if (isDesktop) {
      token = await invoke<string>("webhook:generate-token");
    } else {
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    setBearerToken(token);
    await setSecret("webhook:bearerToken", token);
    setStatusMsg("Generated new Bearer token (stored encrypted in OS keychain).");
  };

  const handleToggleWebhook = async (next: boolean) => {
    setStatusMsg(null);
    try {
      if (next) {
        assertDistinctConnectorPorts(true, webhookPort, agentBridgeEnabled, agentBridgePort);
      }
      // `connectorRuntime` owns serialized start/stop & keychain token consistency
      setWebhookEnabled(next);
      setWebhookStatus({ running: next, port: next ? webhookPort : null });
      setStatusMsg(next ? `Starting Webhook server on http://127.0.0.1:${webhookPort}…` : "Stopping Webhook server…");
      if (isDesktop && next) {
        setTimeout(() => {
          void getSecret("webhook:bearerToken").then((t) => { if (t) setBearerToken(t); });
          void invoke<{ running: boolean; port: number | null }>("webhook:status")
            .then((st) => setWebhookStatus(st))
            .catch(() => { /* ignore */ });
        }, 300);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setWebhookEnabled(false);
      setStatusMsg(`Webhook error: ${errMsg}`);
      recordConnectorActivity({ connector: "webhook", status: "error", summary: errMsg });
    }
  };

  const handleScanPlaudInbox = async () => {
    if (!vaultPath || !isDesktop) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const ran = await plaudInboxLock.run(async () => {
        const res = await invoke<{ processed: number; notes: string[] }>("connectors:scan-plaud-inbox", {
          vault: vaultPath,
          inboxFolder: plaudInboxFolder,
          targetFolder: webhookFolder,
        });
        const linked = res.notes.length > 0
          ? await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes)
          : 0;
        const msg = `Plaud JSON Inbox: imported ${res.processed} note${res.processed === 1 ? "" : "s"}${linked > 0 ? ` (linked to ${linked} meeting(s))` : ""}.`;
        setStatusMsg(msg);
        recordConnectorActivity({ connector: "webhook", status: "ok", summary: msg, notePath: res.notes[0] });
      });
      if (ran === null) {
        setStatusMsg("Plaud JSON inbox scan is already running.");
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Inbox scan failed: ${errMsg}`);
      recordConnectorActivity({ connector: "webhook", status: "error", summary: `Inbox scan failed: ${errMsg}` });
    } finally {
      setBusy(false);
    }
  };

  const handleRunAudioInbox = async () => {
    if (!vaultPath) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const ran = await audioInboxLock.run(async () => {
        const res = await processAudioInbox({
          vaultPath,
          inboxFolder: audioInboxFolder,
          targetFolder: audioInboxTargetFolder,
          summarize: audioInboxSummarize,
          transcribeAI,
          agentAI,
        });
        const linked = res.notes.length > 0
          ? await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes)
          : 0;
        const msg = `Audio Inbox: transcribed ${res.processed} file${res.processed === 1 ? "" : "s"} (${res.skipped} already processed${linked > 0 ? `, linked to ${linked} meeting(s)` : ""}${res.errors.length > 0 ? `, ${res.errors.length} error(s)` : ""}).`;
        setStatusMsg(msg);
        recordConnectorActivity({
          connector: "audio",
          status: res.errors.length > 0 ? "error" : "ok",
          summary: msg,
          notePath: res.notes[0],
        });
      });
      if (ran === null) {
        setStatusMsg("Audio inbox pipeline is already running.");
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Audio pipeline failed: ${errMsg}`);
      recordConnectorActivity({ connector: "audio", status: "error", summary: `Audio pipeline failed: ${errMsg}` });
    } finally {
      setBusy(false);
    }
  };

  const handleScanIncomingInbox = async () => {
    if (!vaultPath || !isDesktop) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const started = await incomingInboxLock.runCoalesced(async () => {
        try {
          const res = await invoke<{ processed: number; failed: number; malformed?: number; notes: string[] }>("connectors:scan-incoming-inbox", {
            vault: vaultPath,
            inboxFolder: incomingInboxFolder,
            targetFolder: incomingInboxTargetFolder,
          });
          const linked = res.notes.length > 0
            ? await backfillMeetingLinksForRecordingPaths(vaultPath, res.notes)
            : 0;
          const malformedCount = res.malformed ?? 0;
          const processingErrors = Math.max(0, res.failed - malformedCount);
          const failureParts: string[] = [];
          if (malformedCount > 0) failureParts.push(`${malformedCount} malformed moved to .failed/`);
          if (processingErrors > 0) failureParts.push(`${processingErrors} processing error${processingErrors === 1 ? "" : "s"} left pending`);
          const failureSuffix = failureParts.length > 0 ? ` (${failureParts.join(", ")})` : "";
          const msg = `Automation Drop-Inbox: imported ${res.processed} item${res.processed === 1 ? "" : "s"}${failureSuffix}${linked > 0 ? ` (linked to ${linked} meeting(s))` : ""}.`;
          setStatusMsg(msg);
          recordConnectorActivity({ connector: "webhook", status: res.failed > 0 ? "error" : "ok", summary: msg, notePath: res.notes[0] });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          setStatusMsg(`Drop-inbox scan failed: ${errMsg}`);
          recordConnectorActivity({ connector: "webhook", status: "error", summary: `Drop-inbox scan failed: ${errMsg}` });
        }
      });
      if (!started) {
        setStatusMsg("Automation drop-inbox scan is already running; queued a follow-up scan.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEnsureInboxFolders = async () => {
    if (!vaultPath || !isDesktop) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await invoke<{ created: string[] }>("connectors:ensure-inbox-folders", {
        vault: vaultPath,
        folders: [incomingInboxFolder, plaudInboxFolder],
      });
      setStatusMsg(`Inbox folders ready in vault: ${res.created.join(", ")}. Point Zapier / Drive / OneDrive here.`);
    } catch (err) {
      setStatusMsg(`Could not create inbox folders: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddOutboundTarget = async (runTestAfter: boolean) => {
    const cleanUrl = newTargetUrl.trim();
    if (!cleanUrl) {
      setStatusMsg("Paste an HTTPS webhook URL first (Slack, Discord, Teams, Zapier, Make, or n8n).");
      return;
    }
    const detected = detectWebhookFormat(cleanUrl);
    const hostHint = extractSafeHostHint(cleanUrl);
    const cleanName = newTargetName.trim() || `${formatLabel(newTargetFormat === "auto" ? detected : newTargetFormat)} Webhook`;
    const id = `wh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const cleanAuth = newTargetAuth.trim();
    const cleanTag = newTargetAutoTag.trim().replace(/^#/, "");

    const target: OutboundWebhookTarget = {
      id,
      name: cleanName,
      format: newTargetFormat,
      mode: newTargetMode,
      enabled: true,
      autoTriggerTag: cleanTag || undefined,
      hasAuthHeader: Boolean(cleanAuth),
      hostHint: hostHint || undefined,
    };

    setBusy(true);
    setStatusMsg(null);
    let urlSaved = false;
    try {
      await setSecret(`outbound:${id}:url`, cleanUrl, { throwOnError: true });
      urlSaved = true;
      if (cleanAuth) {
        await setSecret(`outbound:${id}:auth`, cleanAuth, { throwOnError: true });
      }
      addOutboundWebhook(target);
      setNewTargetName("");
      setNewTargetUrl("");
      setNewTargetAuth("");
      setNewTargetAutoTag("");
      setNewTargetFormat("auto");

      if (runTestAfter && isDesktop) {
        const res = await testOutboundTarget(target, cleanUrl, cleanAuth);
        setStatusMsg(res.ok ? `Added "${cleanName}" — ${res.message}` : `Added "${cleanName}", but ${res.message}`);
      } else {
        setStatusMsg(`Added "${cleanName}" (${formatLabel(newTargetFormat === "auto" ? detected : newTargetFormat)}). Available now in Note menu & Command Palette.`);
      }
    } catch (err) {
      if (urlSaved) {
        await deleteSecret(`outbound:${id}:url`);
      }
      setStatusMsg(
        `Could not save webhook credentials to your keychain (${err instanceof Error ? err.message : String(err)}). Target was not added.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTestOutbound = async (target: OutboundWebhookTarget) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await testOutboundTarget(target);
      setStatusMsg(res.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveOutbound = async (target: OutboundWebhookTarget) => {
    await deleteSecret(`outbound:${target.id}:url`);
    await deleteSecret(`outbound:${target.id}:auth`);
    removeOutboundWebhook(target.id);
    setStatusMsg(`Removed outbound destination "${target.name}".`);
  };

  const recipes = useMemo(
    () =>
      buildAutomationRecipes({
        port: webhookPort,
        token: bearerToken,
        plaudFolder: webhookFolder,
        incomingFolder: incomingInboxFolder,
      }),
    [webhookPort, bearerToken, webhookFolder, incomingInboxFolder],
  );
  const activeRecipe = recipes.find((r) => r.id === activeRecipeId) ?? recipes[0];
  const detectedNewFormat = newTargetUrl.trim() ? detectWebhookFormat(newTargetUrl) : null;

  const zapierSnippet = recipes.find((r) => r.id === "plaud-zapier")?.code ?? "";

  return (
    <div style={{ paddingBottom: 32 }}>
      <h2 style={{ fontSize: 18, fontWeight: 600, color: "var(--text)", marginBottom: 4 }}>
        Connectors &amp; Agents
      </h2>
      <p style={{ fontSize: 12, color: "var(--subtext0, var(--muted))", marginBottom: 16 }}>
        All connector tokens are stored encrypted in your OS keychain (never in config.json). Every local server binds strictly to <code>127.0.0.1</code>.
      </p>

      {statusMsg && (
        <div
          style={{
            padding: "8px 12px",
            borderRadius: 6,
            marginBottom: 12,
            fontSize: 12,
            background: "var(--surface0, var(--overlay))",
            color: "var(--text)",
            border: "1px solid var(--mauve)",
          }}
        >
          {statusMsg}
        </div>
      )}

      {/* ─── Route A: Direct Plaud.ai Sync ─── */}
      <SectionHeader title="Direct Plaud.ai Sync (Route A)" />

      <SettingRow
        label="Enable Direct Plaud Sync"
        description="Pulls speaker-labeled transcripts, AI summaries, and highlights directly from Plaud.ai into your vault (uses unofficial web.plaud.ai session API)."
      >
        <Toggle value={plaudEnabled} onChange={setPlaudEnabled} />
      </SettingRow>

      <SettingRow
        label="Plaud Session Token"
        description="Log in at web.plaud.ai → DevTools Console → localStorage.getItem('tokenstr'). Stored encrypted in OS keychain."
      >
        <input
          type="password"
          placeholder="bearer eyJ..."
          value={plaudToken}
          onChange={(e) => { void handleSavePlaudToken(e.target.value); }}
          style={{ ...inputStyle, width: 220 }}
        />
      </SettingRow>

      <SettingRow label="Plaud Target Folder" description="Vault-relative folder for synced Plaud recordings.">
        <input
          type="text"
          value={plaudFolder}
          onChange={(e) => setPlaudFolder(e.target.value)}
          style={inputStyle}
        />
      </SettingRow>

      <SettingRow label="Lookback Window (Days)" description="Only sync recordings from the last N days (0 = all).">
        <input
          type="number"
          min={0}
          max={3650}
          value={plaudSinceDays}
          onChange={(e) => setPlaudSinceDays(Math.max(0, Number(e.target.value) || 0))}
          style={{ ...inputStyle, width: 90 }}
        />
      </SettingRow>

      <SettingRow label="Auto-Sync Interval (Minutes)" description="0 = manual only, or 15 / 30 / 60 minutes.">
        <input
          type="number"
          min={0}
          max={1440}
          value={plaudSyncIntervalMins}
          onChange={(e) => setPlaudSyncIntervalMins(Math.max(0, Number(e.target.value) || 0))}
          style={{ ...inputStyle, width: 90 }}
        />
      </SettingRow>

      <SettingRow label="Plaud Actions" description="Test your Plaud token or trigger an immediate idempotent sync.">
        <div style={{ display: "flex", gap: 6 }}>
          <button style={btnStyle} disabled={busy || !isDesktop || !plaudToken} onClick={() => { void handleTestPlaud(); }}>
            Test Connection
          </button>
          <button style={btnStyle} disabled={busy || !isDesktop || !plaudToken || !vaultPath} onClick={() => { void handleSyncPlaud(); }}>
            {busy ? <RefreshCw size={12} style={{ animation: "spin 1s linear infinite" }} /> : <RefreshCw size={12} />}
            Sync Plaud Now
          </button>
        </div>
      </SettingRow>

      {/* ─── Outbound Sharing & Webhooks (Slack, Discord, Teams, Zapier, Make, n8n) ─── */}
      <SectionHeader title="Outbound Sharing &amp; Webhooks (Slack, Discord, Teams, Zapier, Make, n8n)" />

      <div style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 10, lineHeight: 1.5 }}>
        Paste any Slack, Discord, Microsoft Teams, Zapier Catch Hook, Make, or n8n HTTPS URL — Grimoire auto-detects the payload format and stores the URL encrypted in your OS keychain. Once added, share any note or its open <code>- [ ]</code> action items via right-click → <strong>Send to Webhook</strong> or <code>Ctrl+P</code>.
      </div>

      <SettingRow
        label="Redact secrets before sending"
        description="Automatically mask API keys, tokens, passwords, and private keys before posting notes to external webhooks."
      >
        <Toggle value={outboundRedactSecrets} onChange={setOutboundRedactSecrets} />
      </SettingRow>

      <div
        style={{
          padding: 10,
          borderRadius: 8,
          border: "1px solid var(--overlay0, var(--overlay))",
          background: "var(--surface0, var(--overlay))",
          marginBottom: 12,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input
            type="text"
            placeholder="Name (e.g. #team-updates or Zapier → Todoist)"
            value={newTargetName}
            onChange={(e) => setNewTargetName(e.target.value)}
            style={{ ...inputStyle, flex: "1 1 180px", background: "var(--bg)" }}
          />
          <input
            type="password"
            placeholder="https://hooks.slack.com/... or hooks.zapier.com/..."
            value={newTargetUrl}
            onChange={(e) => setNewTargetUrl(e.target.value)}
            style={{ ...inputStyle, flex: "2 1 260px", background: "var(--bg)" }}
          />
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select
            value={newTargetFormat}
            onChange={(e) => setNewTargetFormat(e.target.value as OutboundWebhookFormat)}
            style={{ ...inputStyle, width: 165, background: "var(--bg)" }}
            title="Payload format"
          >
            <option value="auto">
              Format: Auto{detectedNewFormat ? ` (${formatLabel(detectedNewFormat)})` : ""}
            </option>
            <option value="slack">Slack (Block Kit)</option>
            <option value="discord">Discord (Embed)</option>
            <option value="teams">Microsoft Teams</option>
            <option value="zapier">Zapier / Make / n8n JSON</option>
            <option value="generic">Generic JSON</option>
          </select>
          <select
            value={newTargetMode}
            onChange={(e) => setNewTargetMode(e.target.value as OutboundPayloadMode)}
            style={{ ...inputStyle, width: 165, background: "var(--bg)" }}
            title="Default content to send"
          >
            <option value="summary">Send: Summary / Excerpt</option>
            <option value="full">Send: Full Note</option>
            <option value="tasks">Send: Open Tasks Only</option>
          </select>
          <button
            type="button"
            style={{ ...btnStyle, background: "transparent" }}
            onClick={() => setShowOutboundAdvanced((v) => !v)}
          >
            {showOutboundAdvanced ? "Hide Advanced" : "Advanced (Auth / #tag)"}
          </button>
          <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button
              type="button"
              style={btnStyle}
              disabled={busy || !newTargetUrl.trim()}
              onClick={() => { void handleAddOutboundTarget(false); }}
            >
              <Plus size={12} /> Add
            </button>
            <button
              type="button"
              style={{ ...btnStyle, borderColor: "var(--mauve)", color: "var(--mauve)" }}
              disabled={busy || !isDesktop || !newTargetUrl.trim()}
              onClick={() => { void handleAddOutboundTarget(true); }}
            >
              <Send size={12} /> Add &amp; Test
            </button>
          </div>
        </div>
        {showOutboundAdvanced && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid var(--overlay)" }}>
            <input
              type="password"
              placeholder="Optional Authorization header (e.g. Bearer xxx)"
              value={newTargetAuth}
              onChange={(e) => setNewTargetAuth(e.target.value)}
              style={{ ...inputStyle, flex: "2 1 220px", background: "var(--bg)" }}
            />
            <input
              type="text"
              placeholder="Optional auto-send #tag on save (e.g. publish)"
              value={newTargetAutoTag}
              onChange={(e) => setNewTargetAutoTag(e.target.value)}
              style={{ ...inputStyle, flex: "1 1 180px", background: "var(--bg)" }}
            />
          </div>
        )}
      </div>

      {outboundWebhooks.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
          {outboundWebhooks.map((target) => (
            <div
              key={target.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid var(--overlay0, var(--overlay))",
                background: "var(--surface0, var(--overlay))",
                fontSize: 12,
                flexWrap: "wrap",
              }}
            >
              <Toggle
                value={target.enabled}
                onChange={(enabled) => updateOutboundWebhook(target.id, { enabled })}
              />
              <div style={{ flex: 1, minWidth: 160 }}>
                <div style={{ fontWeight: 600, color: "var(--text)" }}>{target.name}</div>
                <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {target.hostHint && <span>{target.hostHint}</span>}
                  <span>{formatLabel(target.format)}</span>
                  <span>mode: {target.mode}</span>
                  {target.autoTriggerTag && <span style={{ color: "var(--mauve)" }}>auto: #{target.autoTriggerTag}</span>}
                </div>
              </div>
              <button
                type="button"
                style={btnStyle}
                disabled={busy || !isDesktop}
                onClick={() => { void handleTestOutbound(target); }}
              >
                <Send size={11} /> Test
              </button>
              <button
                type="button"
                style={{ ...btnStyle, color: "var(--red)" }}
                disabled={busy}
                onClick={() => { void handleRemoveOutbound(target); }}
                title="Remove destination"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ─── Route B: Universal Zero-Tunnel Drop-Inbox & Local Webhook Server ─── */}
      <SectionHeader title="Inbound Automation: Zero-Tunnel Drop-Inbox &amp; Webhook Server (Route B)" />

      <SettingRow
        label="Auto-Watch Universal Drop-Inbox (Zero-Tunnel)"
        description="Recommended for cloud Zapier / Make / n8n: drop .json or .txt files via Google Drive / OneDrive / Dropbox into this folder. Auto-ingests on startup and on arrival — no port forwarding or tunnels needed."
      >
        <Toggle value={incomingInboxEnabled} onChange={setIncomingInboxEnabled} />
      </SettingRow>

      <SettingRow
        label="Drop-Inbox Folder &amp; Default Target"
        description="Supports standalone notes, Plaud transcripts, web clips, and Daily Note tasks (action: 'task' | 'daily')."
      >
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input
            type="text"
            value={incomingInboxFolder}
            onChange={(e) => setIncomingInboxFolder(e.target.value)}
            style={{ ...inputStyle, width: 125 }}
            title="Watched drop-inbox folder"
          />
          <span style={{ fontSize: 11, color: "var(--muted)" }}>→</span>
          <input
            type="text"
            value={incomingInboxTargetFolder}
            onChange={(e) => setIncomingInboxTargetFolder(e.target.value)}
            style={{ ...inputStyle, width: 95 }}
            title="Default destination folder"
          />
          <button style={btnStyle} disabled={busy || !isDesktop || !vaultPath} onClick={() => { void handleEnsureInboxFolders(); }} title="Create inbox folders in vault">
            <FolderPlus size={12} /> Create
          </button>
          <button style={btnStyle} disabled={busy || !isDesktop || !vaultPath} onClick={() => { void handleScanIncomingInbox(); }}>
            <FolderInput size={12} /> Scan Now
          </button>
        </div>
      </SettingRow>

      <SettingRow
        label="Enable Local Webhook Server"
        description={`Receives authenticated POSTs on 127.0.0.1:${webhookPort} (/api/v1/ingest/note, /ingest/daily, /ingest/plaud). ${webhookStatus.running ? "Status: Running" : "Status: Stopped"}`}
      >
        <Toggle value={webhookEnabled} onChange={(v) => { void handleToggleWebhook(v); }} />
      </SettingRow>

      <SettingRow label="Webhook Port" description="Loopback port (1024–65535). Restart toggle after changing.">
        <input
          type="number"
          min={1024}
          max={65535}
          value={webhookPort}
          onChange={(e) => setWebhookPort(Number(e.target.value) || 27125)}
          style={{ ...inputStyle, width: 100 }}
        />
      </SettingRow>

      <SettingRow label="Plaud Target Vault Folder" description="Where ingested Plaud Markdown notes are saved.">
        <input
          type="text"
          value={webhookFolder}
          onChange={(e) => setWebhookFolder(e.target.value)}
          style={inputStyle}
        />
      </SettingRow>

      <SettingRow
        label="Webhook Bearer Token"
        description="Required in Authorization: Bearer <token> for local HTTP POSTs. Stored in OS keychain."
      >
        <div style={{ display: "flex", gap: 6 }}>
          <button style={btnStyle} onClick={() => { void handleGenerateToken(); }}>
            <KeyRound size={12} /> {bearerToken ? "Rotate" : "Generate"}
          </button>
          {bearerToken && (
            <button style={btnStyle} onClick={() => copyText("token", bearerToken)}>
              {copiedKey === "token" ? <Check size={12} color="var(--green)" /> : <Copy size={12} />} Copy Token
            </button>
          )}
          <button style={btnStyle} onClick={() => copyText("zapier", zapierSnippet)}>
            {copiedKey === "zapier" ? <Check size={12} color="var(--green)" /> : <Webhook size={12} />} Copy Plaud JSON
          </button>
        </div>
      </SettingRow>

      <SettingRow
        label="File-Based Plaud JSON Inbox"
        description="Dedicated Plaud drop folder (auto-watched alongside the universal inbox)."
      >
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input
            type="text"
            value={plaudInboxFolder}
            onChange={(e) => setPlaudInboxFolder(e.target.value)}
            style={{ ...inputStyle, width: 140 }}
          />
          <button style={btnStyle} disabled={busy || !isDesktop} onClick={() => { void handleScanPlaudInbox(); }}>
            <FolderInput size={12} /> Scan Now
          </button>
        </div>
      </SettingRow>

      {/* Guided Copyable Recipes */}
      <div
        style={{
          marginTop: 8,
          marginBottom: 14,
          padding: 10,
          borderRadius: 8,
          border: "1px solid var(--overlay0, var(--overlay))",
          background: "var(--surface0, var(--overlay))",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text)" }}>
            Ready-to-Paste Recipes (Zapier / Make / n8n / Shortcuts)
          </span>
          <button
            type="button"
            style={btnStyle}
            onClick={() => copyText(`recipe-${activeRecipe.id}`, activeRecipe.code)}
          >
            {copiedKey === `recipe-${activeRecipe.id}` ? <Check size={12} color="var(--green)" /> : <Copy size={12} />} Copy Recipe
          </button>
        </div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 8 }}>
          {recipes.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setActiveRecipeId(r.id)}
              style={{
                ...btnStyle,
                fontSize: 10,
                padding: "3px 8px",
                borderColor: activeRecipe.id === r.id ? "var(--mauve)" : "var(--overlay0, var(--overlay))",
                color: activeRecipe.id === r.id ? "var(--mauve)" : "var(--subtext0, var(--muted))",
                background: activeRecipe.id === r.id ? "rgba(var(--accent-rgb), 0.12)" : "var(--bg)",
              }}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 6 }}>
          {activeRecipe.subtitle}
        </div>
        <pre
          style={{
            margin: 0,
            padding: 8,
            borderRadius: 6,
            background: "var(--bg)",
            color: "var(--text)",
            fontSize: 11,
            overflowX: "auto",
            maxHeight: 170,
            lineHeight: 1.4,
          }}
        >
          {activeRecipe.code}
        </pre>
      </div>

      {/* ─── Route C: Local Audio Watch-Folder Auto-Pipeline ─── */}
      <SectionHeader title="Local Audio Auto-Pipeline (Route C)" />

      <SettingRow
        label="Enable Audio Watch-Folder"
        description="Automatically transcribe exported Plaud/voice audio files (.mp3, .m4a, .wav, .ogg, .webm) using your configured Whisper endpoint."
      >
        <Toggle value={audioInboxEnabled} onChange={setAudioInboxEnabled} />
      </SettingRow>

      <SettingRow label="Audio Watch Folder" description="Vault-relative folder to monitor for new audio files.">
        <input
          type="text"
          value={audioInboxFolder}
          onChange={(e) => setAudioInboxFolder(e.target.value)}
          style={inputStyle}
        />
      </SettingRow>

      <SettingRow label="Transcript Output Folder" description="Vault-relative folder where transcribed notes are created.">
        <input
          type="text"
          value={audioInboxTargetFolder}
          onChange={(e) => setAudioInboxTargetFolder(e.target.value)}
          style={inputStyle}
        />
      </SettingRow>

      <SettingRow
        label="Auto-Summarize Transcripts"
        description="Use your configured Agent AI model to generate bullet-point takeaways and checkbox action items."
      >
        <Toggle value={audioInboxSummarize} onChange={setAudioInboxSummarize} />
      </SettingRow>

      <SettingRow
        label="Run Audio Pipeline Now"
        description="Transcribe any unprocessed audio files in the watch folder immediately."
      >
        <button style={btnStyle} disabled={busy || !vaultPath} onClick={() => { void handleRunAudioInbox(); }}>
          {busy ? <RefreshCw size={12} style={{ animation: "spin 1s linear infinite" }} /> : <Mic size={12} />}
          Process Audio Inbox
        </button>
      </SettingRow>

      {/* ─── Phase 3: Calendar Connector (Proton Calendar + Google Calendar ICS) ─── */}
      <SectionHeader title="Calendars (Proton Calendar & Google Calendar ICS)" />

      <SettingRow
        label="Proton Calendar Private ICS URL"
        description="Proton Calendar → Settings → Share via link (.ics). Stored encrypted in OS keychain."
      >
        <input
          type="password"
          placeholder="https://calendar.proton.me/api/calendar/v1/url/..."
          value={protonCalUrl}
          onChange={(e) => { setProtonCalUrl(e.target.value); void setSecret("cal:protonUrl", e.target.value.trim()); }}
          style={{ ...inputStyle, width: 240 }}
        />
      </SettingRow>

      <SettingRow
        label="Google Calendar Secret iCal URL"
        description="Google Calendar → Settings → Secret address in iCal format (.ics). Stored encrypted in OS keychain."
      >
        <input
          type="password"
          placeholder="https://calendar.google.com/calendar/ical/..."
          value={googleCalUrl}
          onChange={(e) => { setGoogleCalUrl(e.target.value); void setSecret("cal:googleUrl", e.target.value.trim()); }}
          style={{ ...inputStyle, width: 240 }}
        />
      </SettingRow>

      <SettingRow
        label="Upcoming Events (14 Days)"
        description="Fetch events from your configured ICS feeds and scaffold Meeting Notes in one click."
      >
        <button style={btnStyle} disabled={busy || !isDesktop || (!protonCalUrl && !googleCalUrl)} onClick={() => { void handleFetchCalendars(); }}>
          <RefreshCw size={12} /> Sync Calendars
        </button>
      </SettingRow>

      {calEvents.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8, marginBottom: 12 }}>
          {calEvents.slice(0, 8).map((ev) => (
            <div
              key={ev.uid}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                padding: "6px 10px", borderRadius: 6, background: "var(--surface0, var(--overlay))", fontSize: 12,
              }}
            >
              <div>
                <div style={{ fontWeight: 500, color: "var(--text)" }}>{ev.summary}</div>
                <div style={{ fontSize: 10, color: "var(--muted)" }}>
                  {ev.calendarName} · {ev.start.slice(0, 16).replace("T", " ")}
                </div>
              </div>
              <button style={btnStyle} onClick={() => { void handleCreateMeetingNote(ev); }}>
                Meeting Note
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ─── Phase 3: Email Connector (Proton Mail Bridge & Gmail IMAP) ─── */}
      <SectionHeader title="Email (Proton Mail Bridge & Gmail IMAP)" />

      <SettingRow
        label="Quick IMAP Presets"
        description="Proton Mail Bridge runs locally on 127.0.0.1:1143; Gmail uses imap.gmail.com:993 with an App Password."
      >
        <div style={{ display: "flex", gap: 6 }}>
          <button
            style={btnStyle}
            onClick={() => { setImapHost("127.0.0.1"); setImapPort(1143); setImapSecure(false); }}
          >
            Proton Bridge
          </button>
          <button
            style={btnStyle}
            onClick={() => { setImapHost("imap.gmail.com"); setImapPort(993); setImapSecure(true); }}
          >
            Gmail IMAP
          </button>
        </div>
      </SettingRow>

      <SettingRow label="IMAP Host & Port" description="Server hostname and port (STARTTLS or TLS).">
        <div style={{ display: "flex", gap: 6 }}>
          <input type="text" value={imapHost} onChange={(e) => setImapHost(e.target.value)} style={{ ...inputStyle, width: 150 }} />
          <input type="number" value={imapPort} onChange={(e) => setImapPort(Number(e.target.value) || 993)} style={{ ...inputStyle, width: 70 }} />
        </div>
      </SettingRow>

      <SettingRow label="IMAP Username & Password" description="Password / Bridge token is stored encrypted in OS keychain.">
        <div style={{ display: "flex", gap: 6 }}>
          <input type="text" placeholder="you@proton.me" value={imapUser} onChange={(e) => setImapUser(e.target.value)} style={{ ...inputStyle, width: 140 }} />
          <input
            type="password"
            placeholder="App / Bridge password"
            value={imapPassword}
            onChange={(e) => { setImapPassword(e.target.value); void setSecret("imap:password", e.target.value); }}
            style={{ ...inputStyle, width: 140 }}
          />
        </div>
      </SettingRow>

      <SettingRow label="Mailbox & Target Folder" description="IMAP folder/label to ingest (e.g. Grimoire or INBOX) and vault destination.">
        <div style={{ display: "flex", gap: 6 }}>
          <input type="text" value={imapMailbox} onChange={(e) => setImapMailbox(e.target.value)} style={{ ...inputStyle, width: 110 }} />
          <input type="text" value={imapTargetFolder} onChange={(e) => setImapTargetFolder(e.target.value)} style={{ ...inputStyle, width: 110 }} />
        </div>
      </SettingRow>

      <SettingRow label="Mail Actions" description="Test IMAP connection or sync recent messages into your vault.">
        <div style={{ display: "flex", gap: 6 }}>
          <button style={btnStyle} disabled={busy || !isDesktop || !imapUser || !imapPassword} onClick={() => { void handleTestImap(); }}>
            Test IMAP
          </button>
          <button style={btnStyle} disabled={busy || !isDesktop || !vaultPath || !imapUser || !imapPassword} onClick={() => { void handleSyncImap(); }}>
            <RefreshCw size={12} /> Sync Mail Now
          </button>
        </div>
      </SettingRow>

      {/* ─── Phase 4: Agentic Bridge (MCP + OpenAPI for Claude Code, Antigravity, Grokbot) ─── */}
      <SectionHeader title="Agentic Tools Bridge (Claude Code, Antigravity & Grokbot)" />

      <SettingRow
        label="Enable Local Agent Bridge (MCP + OpenAPI)"
        description={`Exposes /mcp (JSON-RPC 2.0) and /openapi.json on 127.0.0.1:${agentBridgePort} with Bearer auth.`}
      >
        <Toggle value={agentBridgeEnabled} onChange={(v) => { void handleToggleAgentBridge(v); }} />
      </SettingRow>

      <SettingRow
        label="Allow Agent Writes (Read-Only by Default)"
        description="Off by default: external agents can search & read notes only. When enabled, writes are sandboxed to the staging folder below unless unrestricted writes are enabled."
      >
        <Toggle value={agentBridgeAllowWrite} onChange={setAgentBridgeAllowWrite} />
      </SettingRow>

      {agentBridgeAllowWrite && (
        <>
          <SettingRow
            label="Agent Write Sandbox Folder"
            description="When writes are enabled, write_note / append_to_note are restricted to this folder (plus daily/ for daily notes)."
          >
            <input
              type="text"
              value={agentBridgeWriteFolder}
              disabled={agentBridgeAllowUnrestrictedWrites}
              onChange={(e) => setAgentBridgeWriteFolder(e.target.value)}
              placeholder="Agent-Drafts"
              style={{ ...inputStyle, width: 180, opacity: agentBridgeAllowUnrestrictedWrites ? 0.5 : 1 }}
            />
          </SettingRow>

          <SettingRow
            label="Allow Unrestricted Full-Vault Writes"
            description="Caution: lets external agents overwrite any note outside .grimoire/. Leave off to confine writes to the sandbox folder."
          >
            <Toggle value={agentBridgeAllowUnrestrictedWrites} onChange={setAgentBridgeAllowUnrestrictedWrites} />
          </SettingRow>
        </>
      )}

      <SettingRow
        label="Include External Connector Notes in MCP"
        description="Off by default: excludes Mail/, Plaud/, Inbox/, and notes with connector source: frontmatter to block indirect prompt injection from external senders."
      >
        <Toggle value={agentBridgeIncludeExternalIngested} onChange={setAgentBridgeIncludeExternalIngested} />
      </SettingRow>

      <SettingRow
        label="Nonce-Encapsulate & Strip Stealth Channels"
        description="On by default: wraps note data in per-call randomized XML tags and strips invisible Unicode tags, BiDi overrides, HTML comments, and hidden HTML."
      >
        <Toggle value={agentBridgeEncapsulateOutput} onChange={setAgentBridgeEncapsulateOutput} />
      </SettingRow>

      <SettingRow
        label="Redact Secrets from Agent Output"
        description="On by default: masks API keys, private keys, tokens, and credentials before returning note text to external agents."
      >
        <Toggle value={agentBridgeRedactSecrets} onChange={setAgentBridgeRedactSecrets} />
      </SettingRow>

      <SettingRow label="Agent Bridge Port" description="Loopback port for HTTP MCP & OpenAPI (default 27126).">
        <input
          type="number"
          min={1024}
          max={65535}
          value={agentBridgePort}
          onChange={(e) => setAgentBridgePort(Number(e.target.value) || 27126)}
          style={{ ...inputStyle, width: 100 }}
        />
      </SettingRow>

      <SettingRow
        label="One-Click Agent Setup Snippets"
        description="Copy ready-to-use configs for Claude Code, Claude Desktop / Antigravity (stdio MCP), or Grokbot (OpenAPI 3.1)."
      >
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button
            style={btnStyle}
            onClick={() => {
              const extraFlags = [
                ...(agentBridgeAllowWrite ? ["--allow-write"] : []),
                ...(agentBridgeAllowWrite && agentBridgeAllowUnrestrictedWrites ? ["--allow-unrestricted-writes"] : []),
                ...(agentBridgeAllowWrite && !agentBridgeAllowUnrestrictedWrites && agentBridgeWriteFolder.trim() && agentBridgeWriteFolder.trim() !== "Agent-Drafts"
                  ? [`--write-folder "${agentBridgeWriteFolder.trim()}"`]
                  : []),
                ...(agentBridgeIncludeExternalIngested ? ["--include-ingested"] : []),
                ...(!agentBridgeEncapsulateOutput ? ["--raw"] : []),
                ...(!agentBridgeRedactSecrets ? ["--no-redact"] : []),
              ];
              copyText(
                "claude-code",
                `claude mcp add grimoire -- node scripts/grimoire-mcp.mjs --vault "${vaultPath || "/path/to/vault"}"${extraFlags.length ? " " + extraFlags.join(" ") : ""}`,
              );
            }}
          >
            {copiedKey === "claude-code" ? <Check size={12} color="var(--green)" /> : <Copy size={12} />} Claude Code
          </button>
          <button
            style={btnStyle}
            onClick={() =>
              copyText(
                "mcp-json",
                JSON.stringify(
                  {
                    mcpServers: {
                      grimoire: {
                        command: "node",
                        args: [
                          "scripts/grimoire-mcp.mjs",
                          "--vault",
                          vaultPath || "/path/to/vault",
                          ...(agentBridgeAllowWrite ? ["--allow-write"] : []),
                          ...(agentBridgeAllowWrite && agentBridgeAllowUnrestrictedWrites ? ["--allow-unrestricted-writes"] : []),
                          ...(agentBridgeAllowWrite && !agentBridgeAllowUnrestrictedWrites && agentBridgeWriteFolder.trim() && agentBridgeWriteFolder.trim() !== "Agent-Drafts"
                            ? ["--write-folder", agentBridgeWriteFolder.trim()]
                            : []),
                          ...(agentBridgeIncludeExternalIngested ? ["--include-ingested"] : []),
                          ...(!agentBridgeEncapsulateOutput ? ["--raw"] : []),
                          ...(!agentBridgeRedactSecrets ? ["--no-redact"] : []),
                        ],
                      },
                    },
                  },
                  null,
                  2,
                ),
              )
            }
          >
            {copiedKey === "mcp-json" ? <Check size={12} color="var(--green)" /> : <Copy size={12} />} Claude / Antigravity
          </button>
          <button
            style={btnStyle}
            onClick={() =>
              copyText(
                "grokbot",
                JSON.stringify(
                  {
                    openapiUrl: `http://127.0.0.1:${agentBridgePort}/openapi.json`,
                    mcpUrl: `http://127.0.0.1:${agentBridgePort}/mcp`,
                    authorization: `Bearer ${mcpToken || "<ENABLE_BRIDGE_TO_GENERATE>"}`,
                  },
                  null,
                  2,
                ),
              )
            }
          >
            {copiedKey === "grokbot" ? <Check size={12} color="var(--green)" /> : <Copy size={12} />} Grokbot / OpenAPI
          </button>
        </div>
      </SettingRow>

      {/* ─── Phase 5: Unified Connector Activity Log ─── */}
      <SectionHeader title="Recent Connector Activity" />
      {activity.length === 0 ? (
        <p style={{ fontSize: 12, color: "var(--subtext0, var(--muted))", padding: "8px 0" }}>
          No connector events recorded in this session yet.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button style={btnStyle} onClick={() => clearConnectorActivity()}>
              Clear Log
            </button>
          </div>
          {activity.slice(0, 10).map((entry) => (
            <div
              key={entry.id}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                gap: 8, padding: "6px 10px", borderRadius: 6,
                background: "var(--surface0, var(--overlay))", fontSize: 11,
              }}
            >
              <div>
                <span style={{ fontWeight: 600, color: entry.status === "ok" ? "var(--green)" : "var(--red)", marginRight: 6 }}>
                  [{entry.connector}]
                </span>
                <span style={{ color: "var(--text)" }}>{entry.summary}</span>
              </div>
              {entry.notePath && (
                <button
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    useStore.getState().openNoteRespectingSetting(entry.notePath!);
                    useStore.getState().setSettingsOpen(false);
                  }}
                >
                  Open
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
