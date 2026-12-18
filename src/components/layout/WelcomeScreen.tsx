import { FolderOpen, Plus, Trash2, BookOpen, Clock, HardDrive, ArrowRight, ArrowLeft, ExternalLink } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { getBridge, invoke } from "@/lib/bridge";

interface WelcomeScreenProps {
  onOpenVault: () => void;
  onNewVault?: () => void;
  onSelectVault?: (path: string, name: string) => void;
  onSwitchVault?: () => void;
  /** Mobile-only: open the in-app folder browser instead of the OS dialog. */
  onBrowseFolder?: () => void;
}

export default function WelcomeScreen({ onOpenVault, onNewVault, onSelectVault, onSwitchVault, onBrowseFolder }: WelcomeScreenProps) {
  const { recentVaults, removeRecentVault, setVaultPath } = useStore(useShallow((s) => ({ recentVaults: s.recentVaults, removeRecentVault: s.removeRecentVault, setVaultPath: s.setVaultPath })));

  const sorted = [...recentVaults].sort((a, b) => b.lastOpened - a.lastOpened);

  function openRecent(vault: { path: string; name: string }) {
    if (onSelectVault) {
      onSelectVault(vault.path, vault.name);
    } else {
      setVaultPath(vault.path, vault.name);
      useStore.getState().addRecentVault(vault.path, vault.name);
    }
  }

  function formatDate(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return "Today";
    if (diff < 172800000) return "Yesterday";
    if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  }

  function folderName(path: string): string {
    return path.split(/[/\\]/).pop() || path;
  }

  return (
    <div style={containerStyle}>
      <div style={innerStyle}>
        {/* Header */}
        <div style={{ textAlign: "center", marginBottom: 40 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, marginBottom: 10 }}>
            <BookOpen size={32} color="var(--mauve)" strokeWidth={1.5} />
            <h1 style={{ fontSize: 30, fontWeight: 700, color: "var(--text)", margin: 0, letterSpacing: "-0.02em" }}>Grimoire</h1>
          </div>
          <p style={{ fontSize: 13, color: "var(--muted)", margin: 0, lineHeight: 1.5 }}>
            Local-first markdown knowledge base
          </p>
        </div>

        {/* Vault grid */}
        {sorted.length > 0 && (
          <div style={{ marginBottom: 28 }}>
            <div style={sectionLabelStyle}>
              <HardDrive size={11} />
              Your Notebooks
            </div>
            {/* Continue button for most recent vault */}
            <button
              style={continueBtnStyle}
              onClick={() => openRecent(sorted[0])}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.borderColor = "var(--mauve)";
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.borderColor = "var(--overlay)";
              }}
            >
              <BookOpen size={14} color="var(--mauve)" />
              <div style={{ flex: 1, textAlign: "left" }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>Continue</div>
                <div style={{ fontSize: 11, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {sorted[0].name || folderName(sorted[0].path)}
                </div>
              </div>
              <ArrowRight size={14} color="var(--mauve)" />
            </button>
            <div style={vaultGridStyle}>
              {sorted.map((vault) => (
                <div
                  key={vault.path}
                  role="button"
                  tabIndex={0}
                  style={vaultCardStyle}
                  onClick={() => openRecent(vault)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openRecent(vault);
                    }
                  }}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLElement).style.borderColor = "var(--lavender)";
                    (e.currentTarget as HTMLElement).style.background = "var(--overlay)";
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLElement).style.borderColor = "var(--overlay)";
                    (e.currentTarget as HTMLElement).style.background = "var(--surface)";
                  }}
                  title={vault.path}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", width: "100%" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                      <FolderOpen size={18} color="var(--lavender)" style={{ flexShrink: 0 }} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {vault.name || folderName(vault.path)}
                        </div>
                        <div style={{ fontSize: 10, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                          {vault.path}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      {!getBridge().isMobile && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void invoke("window:new", {
                              vault: vault.path,
                              name: vault.name || folderName(vault.path),
                            });
                          }}
                          style={removeBtnStyle}
                          title="Open in new window"
                        >
                          <ExternalLink size={10} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecentVault(vault.path);
                        }}
                        style={removeBtnStyle}
                        title="Remove from recent"
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", marginTop: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, color: "var(--subtle)" }}>
                      <Clock size={9} />
                      {formatDate(vault.lastOpened)}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 10, color: "var(--lavender)", fontWeight: 500 }}>
                      Open <ArrowRight size={9} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Actions */}
        <div style={{ display: "flex", gap: 10, marginBottom: 16 }}>
          {onSwitchVault && (
            <button
              onClick={onSwitchVault}
              style={{ ...actionBtnStyle, flex: 0, transition: "border-color 0.15s, background 0.15s" }}
              onMouseEnter={(e) => { 
                (e.currentTarget as HTMLElement).style.borderColor = "var(--mauve)";
                (e.currentTarget as HTMLElement).style.background = "var(--surface0)";
              }}
              onMouseLeave={(e) => { 
                (e.currentTarget as HTMLElement).style.borderColor = "var(--overlay)";
                (e.currentTarget as HTMLElement).style.background = "var(--surface)";
              }}
            >
              <ArrowLeft size={18} color="var(--subtle)" />
            </button>
          )}
          <button
            onClick={async () => {
              // Mobile: drill through shared storage to an existing vault folder
              // (the OS has no native directory dialog).
              if (onBrowseFolder) {
                onBrowseFolder();
                return;
              }
              try {
                // Bridge-routed: Electron shows the native directory dialog,
                // Capacitor creates/returns the default vault directory.
                const result = await getBridge().open({ directory: true });
                if (result && onSelectVault) {
                  const folderPath = Array.isArray(result) ? result[0] : result;
                  onSelectVault(folderPath, folderPath.split(/[/\\]/).pop() ?? folderPath);
                }
              } catch (err) {
                console.warn("WelcomeScreen: open dialog failed:", err);
                onOpenVault();
              }
            }}
            style={actionBtnStyle}
            onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.borderColor = "var(--mauve)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.borderColor = "var(--overlay)"; }}
          >
            <FolderOpen size={18} color="var(--mauve)" />
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>Open Vault</div>
              <div style={{ fontSize: 10, color: "var(--muted)" }}>Browse for a folder</div>
            </div>
          </button>
          <button
            onClick={onNewVault ?? onOpenVault}
            style={actionBtnStyle}
            onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.borderColor = "var(--green)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.borderColor = "var(--overlay)"; }}
          >
            <Plus size={18} color="var(--green)" />
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>New Vault</div>
              <div style={{ fontSize: 10, color: "var(--muted)" }}>Create from empty folder</div>
            </div>
          </button>
          {!getBridge().isMobile && (
            <button
              onClick={() => { void invoke("window:new").catch(console.error); }}
              style={actionBtnStyle}
              onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.borderColor = "var(--lavender)"; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.borderColor = "var(--overlay)"; }}
            >
              <ExternalLink size={18} color="var(--lavender)" />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>New Window</div>
                <div style={{ fontSize: 10, color: "var(--muted)" }}>Open another notebook</div>
              </div>
            </button>
          )}
        </div>

        {/* Footer */}
        <div style={{ textAlign: "center", fontSize: 10, color: "var(--subtle)", marginTop: 20 }}>
          <kbd style={kbdStyle}>Ctrl+P</kbd> command palette
        </div>
      </div>
    </div>
  );
}

const containerStyle: React.CSSProperties = {
  flex: 1,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "var(--bg)",
  padding: 40,
  overflowY: "auto",
  overflowX: "clip",
};

const innerStyle: React.CSSProperties = {
  maxWidth: 520,
  width: "100%",
};

const sectionLabelStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 5,
  fontSize: 10,
  fontWeight: 600,
  color: "var(--muted)",
  textTransform: "uppercase",
  letterSpacing: "0.08em",
  marginBottom: 10,
};

const vaultGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
  gap: 8,
};

const vaultCardStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  padding: "12px 14px",
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 8,
  cursor: "pointer",
  textAlign: "left",
  transition: "border-color 0.15s, background 0.15s",
  width: "100%",
};

const removeBtnStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  cursor: "pointer",
  color: "var(--subtle)",
  padding: 3,
  borderRadius: 3,
  display: "flex",
  flexShrink: 0,
  opacity: 0.4,
  transition: "opacity 0.1s",
};

const actionBtnStyle: React.CSSProperties = {
  flex: 1,
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "14px 16px",
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 8,
  cursor: "pointer",
  textAlign: "left",
  transition: "border-color 0.15s",
};

const kbdStyle: React.CSSProperties = {
  display: "inline-block",
  fontSize: 9,
  fontFamily: "monospace",
  background: "var(--overlay)",
  padding: "1px 5px",
  borderRadius: 3,
  color: "var(--subtext)",
};

const continueBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "10px 14px",
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 8,
  cursor: "pointer",
  textAlign: "left",
  transition: "border-color 0.15s",
  width: "100%",
  marginBottom: 8,
};
