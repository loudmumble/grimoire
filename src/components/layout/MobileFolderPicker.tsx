/**
 * Mobile-only folder browser for choosing a vault on shared external storage.
 *
 * Desktop uses the OS-native directory dialog; Capacitor has no such dialog, and
 * before this the mobile "Open Vault" could only ever open one hardcoded folder.
 * This drills through /storage/emulated/0 (Directory.ExternalStorage) so the user
 * can point Grimoire at an existing Syncthing/Grip-synced vault anywhere on the
 * device. Returns the chosen path RELATIVE to the storage root — the same shape
 * the capacitor bridge resolves every file op against.
 */
import { useCallback, useEffect, useState } from "react";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { FolderOpen, Folder, FileText, ArrowUp, X, Check, ShieldAlert } from "lucide-react";
import { ensureAllFilesAccess, hasAllFilesAccess, openAllFilesAccessSettings } from "@/lib/bridge/storagePermission";

interface MobileFolderPickerProps {
  onSelect: (path: string, name: string) => void;
  onCancel: () => void;
}

function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join("/").replace(/\/+/g, "/");
}

export default function MobileFolderPicker({ onSelect, onCancel }: MobileFolderPickerProps) {
  const [granted, setGranted] = useState<boolean | null>(null);
  const [current, setCurrent] = useState(""); // "" = storage root
  const [folders, setFolders] = useState<string[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [mdCount, setMdCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadDir = useCallback(async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await Filesystem.readdir({ path, directory: Directory.ExternalStorage });
      const dirs = result.files
        .filter((f) => f.type === "directory" && !f.name.startsWith("."))
        .map((f) => f.name)
        .sort((a, b) => a.localeCompare(b));
      const fileNames = result.files
        .filter((f) => f.type !== "directory" && !f.name.startsWith("."))
        .map((f) => f.name)
        .sort((a, b) => a.localeCompare(b));
      setFolders(dirs);
      setFiles(fileNames);
      setMdCount(fileNames.filter((n) => n.toLowerCase().endsWith(".md")).length);
      setCurrent(path);
    } catch (err) {
      // Surface the real reason (logcat + UI) instead of silently showing
      // "empty" — vital for diagnosing device-specific storage failures.
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`MobileFolderPicker: readdir failed for "${path}":`, err);
      setError(`Can't read this folder: ${msg}`);
      setFolders([]);
      setFiles([]);
      setMdCount(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const ok = await hasAllFilesAccess();
      setGranted(ok);
      if (ok) loadDir("");
    })();
  }, [loadDir]);

  async function requestAccess() {
    const ok = await ensureAllFilesAccess();
    setGranted(ok);
    if (ok) loadDir("");
  }

  // Force-opens the settings screen (even if "granted") and reloads the current
  // folder on return — the escape hatch when a folder reads empty under scoped
  // access (e.g. GrapheneOS Storage Scopes).
  async function fixAccess() {
    await openAllFilesAccessSettings();
    const ok = await hasAllFilesAccess();
    setGranted(ok);
    loadDir(current);
  }

  function goUp() {
    if (!current) return;
    const parent = current.split("/").slice(0, -1).join("/");
    loadDir(parent);
  }

  const folderName = current ? current.split("/").pop()! : "Internal storage";

  return (
    <div style={overlayStyle}>
      <div style={panelStyle} className="grimoire-folder-picker">
        {/* Header */}
        <div style={headerStyle}>
          <FolderOpen size={18} color="var(--mauve)" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>Open Vault</div>
            <div style={{ fontSize: 11, color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              /{current}
            </div>
          </div>
          <button onClick={onCancel} style={iconBtnStyle} aria-label="Cancel">
            <X size={18} />
          </button>
        </div>

        {granted === false ? (
          <div style={messageStyle}>
            <ShieldAlert size={32} color="var(--yellow)" />
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>Storage access needed</div>
            <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>
              To open a vault that syncs with your other devices, Grimoire needs
              “All files access.” You’ll be sent to a system settings screen — enable
              it, then return here.
            </div>
            <button onClick={requestAccess} style={primaryBtnStyle}>Grant access</button>
          </div>
        ) : (
          <>
            {/* Navigation row */}
            <div style={navRowStyle}>
              <button onClick={goUp} disabled={!current} style={{ ...navBtnStyle, opacity: current ? 1 : 0.4 }}>
                <ArrowUp size={15} /> Up
              </button>
              <div style={{ flex: 1, fontSize: 12, fontWeight: 600, color: "var(--subtext)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "center" }}>
                {folderName}
              </div>
              <button onClick={() => loadDir(current)} style={navBtnStyle}>Refresh</button>
            </div>

            {/* Folder + file list */}
            <div style={listStyle}>
              {loading ? (
                <div style={emptyStyle}>Loading…</div>
              ) : error ? (
                <div style={{ ...emptyStyle, color: "var(--red)" }}>{error}</div>
              ) : folders.length === 0 && files.length === 0 ? (
                <div style={messageStyle}>
                  <ShieldAlert size={28} color="var(--yellow)" />
                  <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>Nothing readable here</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>
                    If this folder isn’t actually empty, Grimoire doesn’t have real
                    access to it. On GrapheneOS, the per-app “Files and media”
                    toggle and “Storage Scopes” are <b>not</b> enough — grant the
                    separate <b>All files access</b> (Settings → Apps → Grimoire →
                    Permissions → Files and media → <b>Allow management of all files</b>),
                    then come back and Refresh. Note: each user profile has its own
                    storage, so open the notebook in the same profile you extracted it in.
                  </div>
                  <button onClick={fixAccess} style={primaryBtnStyle}>Open storage-access settings</button>
                </div>
              ) : (
                <>
                  {folders.map((name) => (
                    <button key={`d:${name}`} onClick={() => loadDir(joinPath(current, name))} style={folderRowStyle}>
                      <Folder size={16} color="var(--lavender)" style={{ flexShrink: 0 }} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                    </button>
                  ))}
                  {/* Files are shown (non-tappable) so you can confirm a notebook's
                      contents are actually readable before opening it as a vault. */}
                  {files.map((name) => (
                    <div key={`f:${name}`} style={fileRowStyle}>
                      <FileText size={15} color="var(--subtle)" style={{ flexShrink: 0 }} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                    </div>
                  ))}
                </>
              )}
            </div>

            {/* Confirm */}
            {!error && (
              <div style={{ fontSize: 11, color: "var(--muted)", textAlign: "center", padding: "6px 12px 0" }}>
                {folders.length} folder{folders.length === 1 ? "" : "s"} · {files.length} file{files.length === 1 ? "" : "s"}
                {mdCount > 0 ? ` · ${mdCount} markdown` : ""}
              </div>
            )}
            <button onClick={() => onSelect(current, folderName)} style={primaryBtnStyle}>
              <Check size={16} /> Open “{folderName}” as vault
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: "fixed", inset: 0, zIndex: 4000,
  background: "rgba(0,0,0,0.55)",
  display: "flex", alignItems: "stretch", justifyContent: "center",
};

const panelStyle: React.CSSProperties = {
  display: "flex", flexDirection: "column",
  width: "100%", background: "var(--bg)",
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingBottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
};

const headerStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10,
  padding: "12px 14px", borderBottom: "1px solid var(--overlay)",
};

const navRowStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8,
  padding: "8px 12px", borderBottom: "1px solid var(--overlay)",
};

const navBtnStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 4,
  background: "var(--surface)", border: "1px solid var(--overlay)",
  borderRadius: 6, padding: "8px 12px", color: "var(--subtext)",
  fontSize: 12, fontWeight: 600, cursor: "pointer",
};

const iconBtnStyle: React.CSSProperties = {
  background: "none", border: "none", color: "var(--subtext)",
  cursor: "pointer", display: "flex", padding: 6, flexShrink: 0,
};

const listStyle: React.CSSProperties = {
  flex: 1, overflowY: "auto", padding: "6px 10px",
};

const folderRowStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, width: "100%",
  padding: "12px 10px", background: "transparent", border: "none",
  borderBottom: "1px solid var(--overlay)", color: "var(--text)",
  fontSize: 14, textAlign: "left", cursor: "pointer",
};

const fileRowStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, width: "100%",
  padding: "10px 10px", borderBottom: "1px solid var(--overlay)",
  color: "var(--subtext)", fontSize: 13,
};

const emptyStyle: React.CSSProperties = {
  padding: "24px 16px", textAlign: "center",
  fontSize: 12, color: "var(--muted)",
};

const messageStyle: React.CSSProperties = {
  flex: 1, display: "flex", flexDirection: "column",
  alignItems: "center", justifyContent: "center", gap: 12,
  padding: "24px 28px", textAlign: "center",
};

const primaryBtnStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "center", gap: 8,
  margin: "10px 12px 0", padding: "14px 16px",
  background: "var(--mauve)", color: "var(--base, #1e1e2e)",
  border: "none", borderRadius: 8, fontSize: 14, fontWeight: 700,
  cursor: "pointer",
};
