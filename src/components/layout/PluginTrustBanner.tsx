import { useSyncExternalStore } from "react";
import { Shield } from "lucide-react";
import {
  getPendingPlugins,
  subscribePendingPlugins,
  approvePendingPlugins,
  denyPendingPlugins,
} from "@/lib/plugins";

export default function PluginTrustBanner() {
  const pending = useSyncExternalStore(subscribePendingPlugins, getPendingPlugins);

  if (!pending) return null;

  const allPerms = pending.permissions
    ? Array.from(new Set(Object.values(pending.permissions).flat()))
    : [];

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
      padding: "8px 16px", background: "rgba(250,179,135,0.12)",
      borderBottom: "1px solid var(--overlay)", fontSize: 12,
      color: "var(--peach)",
    }}>
      <Shield size={14} />
      <span>
        This vault has <strong>{pending.files.length}</strong> plugin{pending.files.length > 1 ? "s" : ""}
        {allPerms.length > 0 && (
          <> requesting permissions: <code style={{ fontSize: 11, opacity: 0.9 }}>{allPerms.join(", ")}</code></>
        )}
        . Do you trust plugins from this vault?
      </span>
      <button
        onClick={async () => { await approvePendingPlugins(); }}
        style={{
          marginLeft: "auto", padding: "3px 12px", borderRadius: 4,
          background: "var(--green)", color: "var(--bg)", border: "none",
          fontSize: 11, fontWeight: 600, cursor: "pointer",
        }}
      >
        Trust &amp; Load
      </button>
      <button
        onClick={() => { denyPendingPlugins(); }}
        style={{
          padding: "3px 12px", borderRadius: 4,
          background: "transparent", color: "var(--muted)", border: "1px solid var(--overlay)",
          fontSize: 11, cursor: "pointer",
        }}
      >
        Don&apos;t Load
      </button>
    </div>
  );
}
