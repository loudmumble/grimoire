import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RefreshCw, LogIn, LogOut, Copy, Check, ExternalLink, Cloud, FolderPlus } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { invoke, getBridge } from "@/lib/bridge";
import { getSecret, setSecret } from "@/lib/secrets";
import {
  beginSignIn, describeReport, getCloudSyncStatus, isSignedIn, PROVIDER_LABEL, resetState, signOut,
  subscribeCloudSyncStatus, type CloudProviderId,
} from "@/lib/cloudSync";
import { appConfirm, appPrompt, appAlert } from "@/components/ui/AppDialog";
import { Dropdown, SectionHeader, SettingRow } from "./shared";

const DOCS_URL = "https://github.com/loudmumble/grimoire/blob/main/docs/CLOUD_SYNC.md";

const inputStyle: React.CSSProperties = {
  background: "var(--surface0, var(--overlay))",
  border: "1px solid var(--overlay0, var(--overlay))",
  borderRadius: 6,
  color: "var(--text)",
  fontSize: 12,
  padding: "5px 8px",
  width: 220,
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

const noteStyle: React.CSSProperties = {
  fontSize: 11,
  color: "var(--subtext0, var(--muted))",
  lineHeight: 1.5,
  margin: "6px 0",
};

function timeAgo(ms?: number): string {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(ms).toLocaleString();
}

/** Client ID / sign-in block for one provider. */
function AccountBlock({ provider }: { provider: CloudProviderId }) {
  const { clientId, setClientId } = useStore(useShallow((s) => provider === "gdrive"
    ? { clientId: s.cloudSyncGoogleClientId, setClientId: s.setCloudSyncGoogleClientId }
    : { clientId: s.cloudSyncOneDriveClientId, setClientId: s.setCloudSyncOneDriveClientId }));
  const [secret, setSecretState] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [pending, setPending] = useState<{ code: string; url: string } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void isSignedIn(provider).then(setSignedIn);
    if (provider === "gdrive") void getSecret("cloud:gdrive:clientSecret").then(setSecretState);
    return () => abortRef.current?.abort();
  }, [provider]);

  const signIn = async () => {
    setError("");
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      if (provider === "gdrive") await setSecret("cloud:gdrive:clientSecret", secret.trim());
      const { challenge, done } = await beginSignIn(provider, clientId, ac.signal);
      setPending({ code: challenge.userCode, url: challenge.verificationUrl });
      try { await navigator.clipboard.writeText(challenge.userCode); } catch { /* clipboard blocked */ }
      window.open(challenge.verificationUrl, "_blank");
      await done;
      setSignedIn(true);
      setPending(null);
    } catch (err) {
      if (!ac.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      setPending(null);
    }
  };

  const label = PROVIDER_LABEL[provider];
  return (
    <>
      <SectionHeader title={`${label} account`} />
      <SettingRow
        label="Client ID"
        description={provider === "gdrive"
          ? 'From a Google Cloud OAuth client of type "TVs and Limited Input devices". Use the same one on every device.'
          : 'From a Microsoft Entra app registration with "Allow public client flows" turned on.'}
      >
        <input
          style={inputStyle}
          value={clientId}
          placeholder={provider === "gdrive" ? "…apps.googleusercontent.com" : "00000000-0000-…"}
          onChange={(e) => setClientId(e.target.value)}
          spellCheck={false}
        />
      </SettingRow>
      {provider === "gdrive" && (
        <SettingRow label="Client secret" description="Shown next to the client ID in Google Cloud. Stored encrypted.">
          <input
            style={inputStyle}
            type="password"
            value={secret}
            onChange={(e) => setSecretState(e.target.value)}
            onBlur={() => void setSecret("cloud:gdrive:clientSecret", secret.trim())}
            spellCheck={false}
          />
        </SettingRow>
      )}
      <SettingRow label="Account" description={signedIn ? `Signed in to ${label}.` : `Not signed in.`}>
        {signedIn ? (
          <button style={btnStyle} onClick={() => { void signOut(provider).then(() => setSignedIn(false)); }}>
            <LogOut size={12} /> Sign out
          </button>
        ) : pending ? (
          <button style={btnStyle} onClick={() => { abortRef.current?.abort(); setPending(null); }}>Cancel</button>
        ) : (
          <button
            style={{ ...btnStyle, opacity: clientId && (provider !== "gdrive" || secret) ? 1 : 0.5 }}
            disabled={!clientId || (provider === "gdrive" && !secret)}
            onClick={() => void signIn()}
          >
            <LogIn size={12} /> Sign in
          </button>
        )}
      </SettingRow>
      {pending && (
        <div style={{ padding: "10px 12px", margin: "8px 0", borderRadius: 8, background: "var(--surface0, var(--overlay))" }}>
          <div style={{ fontSize: 12, color: "var(--text)" }}>
            Open <a href={pending.url} target="_blank" rel="noreferrer">{pending.url}</a> and enter this code:
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 6 }}>
            <code style={{ fontSize: 20, letterSpacing: 2, fontWeight: 600, color: "var(--text)" }}>{pending.code}</code>
            <button
              style={btnStyle}
              onClick={() => {
                void navigator.clipboard.writeText(pending.code).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />} Copy
            </button>
          </div>
          <div style={noteStyle}>Waiting for approval… You can approve it on your phone too.</div>
        </div>
      )}
      {error && <div style={{ ...noteStyle, color: "var(--red)" }}>{error}</div>}
    </>
  );
}

function ICloudBlock() {
  const isMobile = getBridge().isMobile;
  const vaultPath = useStore((s) => s.vaultPath);
  const [info, setInfo] = useState<{ path: string | null; vaultInICloud: boolean; platform: string } | null>(null);

  useEffect(() => {
    if (isMobile) return;
    invoke<{ path: string | null; vaultInICloud: boolean; platform: string }>("icloud:info", { vault: vaultPath })
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [isMobile, vaultPath]);

  const createInICloud = async () => {
    const raw = await appPrompt("Name for the new iCloud vault:", "My Vault");
    const name = raw?.trim();
    if (!name) return;
    try {
      const parent = await invoke<string>("icloud:prepare-parent");
      const dir = await invoke<string>("vault:create", { parent, name });
      window.dispatchEvent(new CustomEvent("grimoire:open-vault", { detail: { path: dir, name } }));
    } catch (err) {
      await appAlert(`Couldn't create the vault: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <>
      <SectionHeader title="iCloud Drive" />
      {isMobile ? (
        <p style={noteStyle}>
          iCloud on iPhone and iPad needs a build signed with an Apple Developer account that has the iCloud
          capability, so this build can't use it yet. On iOS your vault is visible in the Files app under
          "On My iPhone → Grimoire". To share it with your other devices, use Google Drive or OneDrive above.
        </p>
      ) : info?.path ? (
        <>
          <p style={noteStyle}>
            iCloud Drive keeps a vault in sync across your Macs and PCs by itself: put the vault in iCloud Drive and
            open it here. Grimoire downloads files that iCloud has offloaded, and if two devices edit the same note,
            it keeps both versions.
            {info.vaultInICloud ? " This vault is already in iCloud Drive." : ""}
          </p>
          <SettingRow label="New vault in iCloud Drive" description={`Created in ${info.path}/Grimoire`}>
            <button style={btnStyle} onClick={() => void createInICloud()}>
              <FolderPlus size={12} /> Create…
            </button>
          </SettingRow>
        </>
      ) : (
        <p style={noteStyle}>
          iCloud Drive wasn't found on this computer. On a Mac, turn on iCloud Drive in System Settings; on Windows,
          install iCloud for Windows. Then you can create a vault in it here.
          {info?.platform === "linux" ? " Apple doesn't offer iCloud Drive for Linux, so use Google Drive or OneDrive instead." : ""}
        </p>
      )}
    </>
  );
}

export default function CloudSyncSettings() {
  const {
    vaultPath, vaultName, cfg, setCloudSyncForVault, intervalMins, setIntervalMins,
  } = useStore(useShallow((s) => ({
    vaultPath: s.vaultPath,
    vaultName: s.vaultName,
    cfg: s.vaultPath ? s.cloudSyncByVault[s.vaultPath] : undefined,
    setCloudSyncForVault: s.setCloudSyncForVault,
    intervalMins: s.cloudSyncIntervalMins,
    setIntervalMins: s.setCloudSyncIntervalMins,
  })));
  const status = useSyncExternalStore(subscribeCloudSyncStatus, getCloudSyncStatus);
  const [folderDraft, setFolderDraft] = useState(cfg?.remoteFolder ?? "");
  useEffect(() => setFolderDraft(cfg?.remoteFolder ?? ""), [cfg?.remoteFolder]);

  const provider: CloudProviderId | "off" = cfg?.provider ?? "off";
  const defaultFolder = (vaultName || "Vault").replace(/[\\/]/g, "-");

  const setProvider = async (p: CloudProviderId | "off") => {
    if (!vaultPath) return;
    if (p === "off") return setCloudSyncForVault(vaultPath, null);
    if (!(await isSignedIn(p))) {
      await appAlert(`Sign in to ${PROVIDER_LABEL[p]} below first, then turn sync on.`);
      return;
    }
    const remoteFolder = cfg?.remoteFolder || defaultFolder;
    const ok = await appConfirm(
      `Sync this vault with ${PROVIDER_LABEL[p]} folder "${remoteFolder}"?\n\n` +
        "Files on both sides are merged. Nothing is overwritten: if a file differs on the two sides, both versions are kept.",
    );
    if (!ok) return;
    setCloudSyncForVault(vaultPath, { provider: p, remoteFolder });
  };

  const commitFolder = async () => {
    if (!vaultPath || !cfg) return;
    const name = folderDraft.trim();
    if (!name || name === cfg.remoteFolder) return setFolderDraft(cfg.remoteFolder);
    if (/[\\/]/.test(name)) {
      await appAlert("The cloud folder name can't contain / or \\");
      return setFolderDraft(cfg.remoteFolder);
    }
    await resetState(vaultPath, cfg.provider, name);
    setCloudSyncForVault(vaultPath, { ...cfg, remoteFolder: name });
  };

  const syncNow = (allowMassDelete = false) =>
    window.dispatchEvent(new CustomEvent("grimoire:cloud-sync-now", { detail: { allowMassDelete } }));

  if (!vaultPath) {
    return <p style={noteStyle}>Open a vault to set up cloud sync.</p>;
  }

  return (
    <div>
      <p style={noteStyle}>
        Two-way sync of this vault with Google Drive or OneDrive, on desktop, Android and iOS. Each service needs a
        one-time app registration under your own account.{" "}
        <a href={DOCS_URL} target="_blank" rel="noreferrer" style={{ color: "var(--accent, var(--blue))" }}>
          Setup guide <ExternalLink size={10} style={{ verticalAlign: "middle" }} />
        </a>
      </p>

      <SectionHeader title="This vault" />
      <SettingRow label="Sync with" description="Each vault can sync with one service.">
        <Dropdown<CloudProviderId | "off">
          value={provider}
          options={[
            { value: "off", label: "Off" },
            { value: "gdrive", label: "Google Drive" },
            { value: "onedrive", label: "OneDrive" },
          ]}
          onChange={(v) => void setProvider(v)}
        />
      </SettingRow>
      {cfg && (
        <>
          <SettingRow
            label="Cloud folder"
            description={cfg.provider === "gdrive"
              ? `My Drive / Grimoire / ${cfg.remoteFolder}. Use the same name on your other devices.`
              : `OneDrive / Apps / (your app name) / ${cfg.remoteFolder}. Use the same name on your other devices.`}
          >
            <input
              style={inputStyle}
              value={folderDraft}
              onChange={(e) => setFolderDraft(e.target.value)}
              onBlur={() => void commitFolder()}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
            />
          </SettingRow>
          <SettingRow
            label="Status"
            description={status.running
              ? `Syncing${status.progress ? ` ${status.progress.done}/${status.progress.total}` : ""}…`
              : status.lastError
                ? status.lastError
                : status.lastReport
                  ? `${describeReport(status.lastReport)} · ${timeAgo(status.lastRunAt)}`
                  : "Not synced yet this session"}
          >
            <button style={btnStyle} disabled={status.running} onClick={() => syncNow()}>
              <RefreshCw size={12} className={status.running ? "spin" : undefined} /> Sync now
            </button>
          </SettingRow>
          {status.needsDeleteConfirm && (
            <div style={{ padding: "10px 12px", margin: "8px 0", borderRadius: 8, background: "var(--surface0, var(--overlay))" }}>
              <div style={{ fontSize: 12, color: "var(--text)", marginBottom: 6 }}>
                Sync paused to protect your files: it would delete many of them. This happens when the cloud folder was
                renamed, emptied or points somewhere new. Deleted files go to the trash, not away for good.
              </div>
              <button
                style={{ ...btnStyle, color: "var(--red)" }}
                onClick={() => {
                  void appConfirm("Go ahead and apply these deletions?").then((ok) => { if (ok) syncNow(true); });
                }}
              >
                Apply deletions and sync
              </button>
            </div>
          )}
        </>
      )}
      <SettingRow label="Sync every" description="Also syncs when the app opens and when you come back to it.">
        <Dropdown<string>
          value={String(intervalMins)}
          options={[
            { value: "0", label: "Only on open / focus" },
            { value: "1", label: "1 minute" },
            { value: "5", label: "5 minutes" },
            { value: "15", label: "15 minutes" },
            { value: "60", label: "1 hour" },
          ]}
          onChange={(v) => setIntervalMins(Number(v))}
        />
      </SettingRow>

      <AccountBlock provider="gdrive" />
      <AccountBlock provider="onedrive" />
      <ICloudBlock />
      <p style={{ ...noteStyle, marginTop: 16 }}>
        <Cloud size={10} style={{ verticalAlign: "middle" }} /> Not synced: the .grimoire folder (search index, history,
        sync state), .git and .trash. Use one sync method per vault: don't also put a Drive- or OneDrive-synced vault
        inside iCloud Drive or the OneDrive desktop folder.
      </p>
    </div>
  );
}
