import React, { useEffect, useState, useRef, useCallback, useSyncExternalStore } from "react";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import {
  getConnectorActivity,
  subscribeConnectorActivity,
  clearConnectorActivity,
} from "@/lib/connectors/activityLog";

// ─── Types ───────────────────────────────────────────────────────────────────

type AIStatus = "connected" | "unreachable" | "disabled";

interface GitQuickStatus {
  branch: string;
  dirty: boolean;
  isRepo: boolean;
}

// ─── Tiny SVG icons (16px, no extra deps) ────────────────────────────────────

function DotIcon({ color }: { color: string }) {
  return (
    <svg width={8} height={8} viewBox="0 0 8 8" style={{ flexShrink: 0 }}>
      <circle cx={4} cy={4} r={4} fill={color} />
    </svg>
  );
}

// ─── Individual indicators ───────────────────────────────────────────────────

const SmartConnectionsIndicator = React.memo(function SmartConnectionsIndicator() {
  const enabled = useStore(s => s.enableSmartConnections);

  const label = enabled ? "Smart Connections: ready" : "Smart Connections: disabled";

  return (
    <div title={label} style={indicatorStyle}>
      <DotIcon color={enabled ? "var(--green)" : "var(--overlay)"} />
    </div>
  );
});

const AIBackendIndicator = React.memo(function AIBackendIndicator() {
  const [status, setStatus] = useState<AIStatus>("disabled");
  const enableAIAssistant = useStore(s => s.enableAIAssistant);
  const inlineAI = useStore(s => s.inlineAI);
  const checkRef = useRef<ReturnType<typeof setInterval>>();

  const check = useCallback(async (controller: AbortController, isCancelled: () => boolean) => {
    if (!enableAIAssistant || isCancelled()) {
      if (!isCancelled()) setStatus("disabled");
      return;
    }
    const baseUrl = inlineAI.provider.baseUrl || (inlineAI.provider.type === "llamacpp" ? "http://localhost:11435" : "http://localhost:11434");
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 3000);
    try {
      const pingUrl = baseUrl.replace(/\/$/, "") + (
        inlineAI.provider.type === "ollama" ? "/api/tags"
        : "/v1/models"
      );
      const headers: Record<string, string> = {};
      if (inlineAI.provider.apiKey) {
        if (inlineAI.provider.type === "anthropic") {
          headers["x-api-key"] = inlineAI.provider.apiKey;
          headers["anthropic-version"] = "2023-06-01";
        } else {
          headers["Authorization"] = "Bearer " + inlineAI.provider.apiKey;
        }
      }
      const resp = await fetch(pingUrl, { method: "GET", signal: controller.signal, headers });
      clearTimeout(timeout);
      if (isCancelled() || (controller.signal.aborted && !timedOut)) return;
      setStatus(resp.ok ? "connected" : "unreachable");
    } catch (err) {
      clearTimeout(timeout);
      if (isCancelled() || (controller.signal.aborted && !timedOut)) return;
      console.warn("AI status check failed:", err);
      setStatus("unreachable");
    }
  }, [enableAIAssistant, inlineAI]);

  useEffect(() => {
    if (!enableAIAssistant) {
      setStatus("disabled");
      return;
    }
    let cancelled = false;
    let activeController: AbortController | null = null;

    const runCheck = () => {
      if (cancelled) return;
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;
      void check(ctrl, () => cancelled).finally(() => {
        if (activeController === ctrl) activeController = null;
      });
    };

    runCheck();
    // Re-check every 30s, but pause when tab is hidden
    const startInterval = () => {
      if (checkRef.current) clearInterval(checkRef.current);
      checkRef.current = setInterval(runCheck, 30000);
    };
    const stopInterval = () => {
      if (checkRef.current) { clearInterval(checkRef.current); checkRef.current = undefined; }
    };
    const handleVisibility = () => {
      if (document.hidden) { stopInterval(); } else { runCheck(); startInterval(); }
    };
    startInterval();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      activeController?.abort();
      activeController = null;
      stopInterval();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [check, enableAIAssistant]);

  const label = status === "connected" ? `AI: connected (${inlineAI.provider.type})`
    : status === "unreachable" ? `AI: unreachable (${inlineAI.provider.baseUrl || (inlineAI.provider.type === "llamacpp" ? "http://localhost:11435" : "http://localhost:11434")})`
    : "AI: disabled";

  const color = status === "connected" ? "var(--green)"
    : status === "unreachable" ? "var(--red)"
    : "var(--overlay)";

  return (
    <div title={label} style={indicatorStyle}>
      <svg width={12} height={12} viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
        <rect x={2} y={5} width={12} height={6} rx={1.5} fill="none" stroke={color} strokeWidth={1.3} />
        <circle cx={5.5} cy={8} r={1.2} fill={color} />
        <circle cx={8} cy={8} r={1.2} fill={color} />
        <circle cx={10.5} cy={8} r={1.2} fill={color} />
      </svg>
    </div>
  );
});

const GitIndicator = React.memo(function GitIndicator() {
  const vaultPath = useStore(s => s.vaultPath);
  const [git, setGit] = useState<GitQuickStatus | null>(null);

  useEffect(() => {
    // No git on Android, so no git chip there.
    if (!vaultPath) { setGit(null); return; }
    let cancelled = false;
    const check = async () => {
      try {
        const status = await invoke<{ branch: string; changes: { status: string; path: string }[]; is_git_repo: boolean }>("git_status", { vault: vaultPath });
        if (!cancelled) {
          setGit({ branch: status.branch, dirty: status.changes.length > 0, isRepo: status.is_git_repo });
        }
      } catch (err) {
        console.warn("Git status check failed:", err);
        if (!cancelled) setGit(null);
      }
    };
    check();
    const interval = setInterval(check, 60000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [vaultPath]);

  if (!git || !git.isRepo) return null;

  return (
    <div title={`Git: ${git.branch}${git.dirty ? " (modified)" : ""}`} style={{ ...indicatorStyle, gap: 3 }}>
      <svg width={11} height={11} viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
        <path d="M6 3v4.5M6 11v2M10 7v2M10 13v0" stroke="var(--peach)" strokeWidth={1.5} strokeLinecap="round" fill="none" />
        <circle cx={6} cy={2} r={1.5} fill="var(--peach)" />
        <circle cx={6} cy={8.5} r={1.5} fill="var(--peach)" />
        <circle cx={10} cy={6} r={1.5} fill="var(--peach)" />
        <line x1={7.3} y1={7.8} x2={8.7} y2={6.7} stroke="var(--peach)" strokeWidth={1.3} />
      </svg>
      <span style={{ fontSize: 10, color: "var(--subtext0)" }}>{git.branch}</span>
      {git.dirty && <span style={{ fontSize: 10, color: "var(--yellow)" }}>●</span>}
    </div>
  );
});

const UnsavedIndicator = React.memo(function UnsavedIndicator() {
  const unsavedCount = useStore(s => s.unsavedNoteIds.size);
  const activeTabId = useStore(s => s.activeTabId);
  const activeNoteId = useStore(s => s.activeNoteId);
  const unsavedNoteIds = useStore(s => s.unsavedNoteIds);

  const effectiveId = activeTabId ?? activeNoteId;
  const currentUnsaved = effectiveId ? unsavedNoteIds.has(effectiveId) : false;

  if (!currentUnsaved && unsavedCount === 0) return null;

  const label = currentUnsaved
    ? `Modified${unsavedCount > 1 ? ` (+${unsavedCount - 1} more)` : ""}`
    : `${unsavedCount} unsaved note${unsavedCount !== 1 ? "s" : ""}`;

  return (
    <div title={label} style={{ ...indicatorStyle, gap: 3 }}>
      {currentUnsaved && <DotIcon color="var(--yellow)" />}
      <span style={{ fontSize: 10, color: "var(--yellow)" }}>
        {currentUnsaved ? "Modified" : `${unsavedCount} unsaved`}
      </span>
    </div>
  );
});

const ConnectorsStatusIndicator = React.memo(function ConnectorsStatusIndicator() {
  const webhookEnabled = useStore((s) => s.webhookEnabled);
  const agentBridgeEnabled = useStore((s) => s.agentBridgeEnabled);
  const plaudEnabled = useStore((s) => s.plaudEnabled);
  const audioInboxEnabled = useStore((s) => s.audioInboxEnabled);
  const navigateToNote = useStore((s) => s.navigateToNote);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);

  const activity = useSyncExternalStore(subscribeConnectorActivity, getConnectorActivity);
  const [open, setOpen] = useState(false);

  const activeCount = [webhookEnabled, agentBridgeEnabled, plaudEnabled, audioInboxEnabled].filter(Boolean).length;
  const hasError = activity[0]?.status === "error";

  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  if (activeCount === 0 && activity.length === 0) return null;

  const dotColor = hasError ? "var(--red)" : activeCount > 0 ? "var(--green)" : "var(--overlay)";

  return (
    <div ref={popoverRef} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`Connectors: ${activeCount} active (${activity.length} recent events)`}
        style={{
          ...indicatorStyle,
          background: "transparent",
          border: "none",
          cursor: "pointer",
          color: "var(--muted)",
          fontSize: 10,
        }}
      >
        <DotIcon color={dotColor} />
        <span>Connectors{activeCount > 0 ? `: ${activeCount}` : ""}</span>
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            bottom: 26,
            right: 0,
            width: 310,
            maxHeight: 280,
            background: "var(--base)",
            border: "1px solid var(--overlay)",
            borderRadius: 8,
            boxShadow: "0 10px 30px rgba(0,0,0,0.4)",
            zIndex: 9000,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 10px", borderBottom: "1px solid var(--overlay)", fontSize: 11, fontWeight: 600, color: "var(--text)" }}>
            <span>Connectors ({activeCount} active)</span>
            <div style={{ display: "flex", gap: 6 }}>
              {activity.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearConnectorActivity()}
                  style={{ background: "transparent", border: "none", color: "var(--muted)", fontSize: 10, cursor: "pointer" }}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => { setOpen(false); setSettingsOpen(true); }}
                style={{ background: "transparent", border: "none", color: "var(--mauve)", fontSize: 10, cursor: "pointer" }}
              >
                Settings
              </button>
            </div>
          </div>
          <div style={{ overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {activity.length === 0 ? (
              <div style={{ fontSize: 11, color: "var(--muted)", padding: 4 }}>No recent connector activity.</div>
            ) : (
              activity.slice(0, 12).map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    fontSize: 11,
                    padding: "5px 7px",
                    borderRadius: 5,
                    background: "var(--surface)",
                    borderLeft: `3px solid ${ev.status === "error" ? "var(--red)" : "var(--green)"}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)", fontSize: 10 }}>
                    <span style={{ textTransform: "uppercase", fontWeight: 600 }}>{ev.connector}</span>
                    <span>{new Date(ev.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <div style={{ color: "var(--text)", wordBreak: "break-word" }}>{ev.summary}</div>
                  {ev.notePath && (
                    <button
                      type="button"
                      onClick={() => { navigateToNote(ev.notePath!); setOpen(false); }}
                      style={{ alignSelf: "flex-start", background: "transparent", border: "none", color: "var(--blue)", fontSize: 10, padding: 0, cursor: "pointer" }}
                    >
                      Open {ev.notePath}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
});

// ─── Composite component ─────────────────────────────────────────────────────

export default function StatusIndicators() {
  return (
    <>
      <UnsavedIndicator />
      <ConnectorsStatusIndicator />
      <GitIndicator />
      <SmartConnectionsIndicator />
      <AIBackendIndicator />
    </>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const indicatorStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  cursor: "default",
  padding: "0 2px",
};
