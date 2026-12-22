import { ipcMain, dialog, shell, BrowserWindow, safeStorage } from "electron";
import * as chokidar from "chokidar";
import * as path from "path";
import * as os from "os";
import * as fs from "fs";
import * as fsp from "fs/promises";
import * as crypto from "crypto";
import { invalidateSearchIndex } from "./vault";
import { registerSecondaryWindow } from "./vaultLock";
import { attachCloseGuard, attachWindowSecurity } from "../windowGuard";
import {
  allowRoot,
  allowParentDir,
  isAllowedParentDir,
  allowFile,
  assertAllowedPath,
  assertAllowedVault,
} from "./pathRegistry";

const GRIMOIRE_CONFIG_DIR = path.join(os.homedir(), ".grimoire");
const SECRETS_FILE = path.join(GRIMOIRE_CONFIG_DIR, "secrets.json");

function readSecretsMap(): Record<string, string> {
  try {
    if (!fs.existsSync(SECRETS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(SECRETS_FILE, "utf-8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSecretsMap(map: Record<string, string>): void {
  ensureConfigDir();
  fs.writeFileSync(SECRETS_FILE, JSON.stringify(map, null, 2), { encoding: "utf-8", mode: 0o600 });
}

const BLOCKED_OPEN_EXTS = new Set([
  ".sh", ".bash", ".zsh", ".fish", ".csh", ".ksh",
  ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".wsf", ".wsh",
  ".exe", ".msi", ".msp", ".com", ".scr", ".pif", ".cpl",
  ".desktop", ".app", ".command", ".action", ".workflow",
  ".js", ".mjs", ".cjs", ".jar", ".py", ".rb", ".pl",
]);

const WELCOME_NOTE = (name: string) => `# Welcome to ${name}

This is your new Grimoire vault. Every note is a plain Markdown file in this folder.

- Create a note with **Ctrl+N**
- Link notes with [[double brackets]]
- Open the command palette with **Ctrl+P**
`;

function ensureConfigDir(): string {
  if (!fs.existsSync(GRIMOIRE_CONFIG_DIR)) {
    fs.mkdirSync(GRIMOIRE_CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
  return GRIMOIRE_CONFIG_DIR;
}
const SKIP_DIRS = [
  "node_modules", "target", "dist", "build", "__pycache__",
  ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
];

interface WatcherEntry {
  watcher: chokidar.FSWatcher;
  subscribers: Set<number>;
  batchTimer: ReturnType<typeof setTimeout> | null;
}
const watchers = new Map<string, WatcherEntry>();

function configFileFor(key: string): string {
  const base = key.endsWith(".json") ? key.slice(0, -5) : key;
  const safe = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(base) && !base.includes("..")
    ? base
    : base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/\.{2,}/g, "_").slice(0, 80) +
      "-" + crypto.createHash("sha1").update(base).digest("hex").slice(0, 12);
  return path.join(ensureConfigDir(), `${safe}.json`);
}

function legacyConfigFileFor(key: string): string | null {
  if (/[\\/]/.test(key) || key.includes("..")) return null;
  return path.join(ensureConfigDir(), key.endsWith(".json") ? key : `${key}.json`);
}

function senderWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

export function registerSystemHandlers(getMainWindow: () => BrowserWindow | null) {
  ipcMain.on("system:read-config-sync", (event, key: string) => {
    try {
      const filePath = configFileFor(key);
      if (fs.existsSync(filePath)) {
        event.returnValue = fs.readFileSync(filePath, "utf-8");
        return;
      }
      const legacy = legacyConfigFileFor(key);
      event.returnValue = legacy && fs.existsSync(legacy) ? fs.readFileSync(legacy, "utf-8") : null;
    } catch {
      event.returnValue = null;
    }
  });

  ipcMain.on("system:write-config-sync", (event, key: string, data: string) => {
    try {
      fs.writeFileSync(configFileFor(key), data, { encoding: "utf-8", mode: 0o600 });
      event.returnValue = true;
    } catch {
      event.returnValue = false;
    }
  });

  const configWriteQueues = new Map<string, Promise<unknown>>();
  ipcMain.handle("system:write-config", async (_event, args: { key: string; data: string }) => {
    const filePath = configFileFor(args.key);
    const prev = configWriteQueues.get(filePath) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        try {
          await fsp.writeFile(filePath, args.data, { encoding: "utf-8", mode: 0o600 });
          return true;
        } catch {
          return false;
        }
      });
    const cleanup = next
      .then(() => undefined, () => undefined)
      .finally(() => {
        if (configWriteQueues.get(filePath) === cleanup) {
          configWriteQueues.delete(filePath);
        }
      });
    configWriteQueues.set(filePath, cleanup);
    return next;
  });

  // OS-keychain-backed secret storage (Electron safeStorage)
  ipcMain.handle("secrets:set", (_event, args: { key: string; value: string }) => {
    if (!args.key || typeof args.value !== "string") return false;
    const map = readSecretsMap();
    if (!args.value) {
      delete map[args.key];
      writeSecretsMap(map);
      return true;
    }
    if (safeStorage.isEncryptionAvailable()) {
      map[args.key] = "enc:" + safeStorage.encryptString(args.value).toString("base64");
    } else {
      map[args.key] = "b64:" + Buffer.from(args.value, "utf-8").toString("base64");
    }
    writeSecretsMap(map);
    return true;
  });

  ipcMain.handle("secrets:get", (_event, args: { key: string }) => {
    const map = readSecretsMap();
    const raw = map[args.key];
    if (!raw) return "";
    try {
      if (raw.startsWith("enc:") && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(raw.slice(4), "base64"));
      }
      if (raw.startsWith("b64:")) {
        return Buffer.from(raw.slice(4), "base64").toString("utf-8");
      }
    } catch {
      return "";
    }
    return "";
  });

  ipcMain.handle("secrets:delete", (_event, args: { key: string }) => {
    const map = readSecretsMap();
    delete map[args.key];
    writeSecretsMap(map);
    return true;
  });

  // Dialog: open
  ipcMain.handle("dialog:open", async (event, opts: {
    directory?: boolean; multiple?: boolean; title?: string;
    filters?: { name: string; extensions: string[] }[];
    properties?: string[];
  }) => {
    const win = senderWindow(event) ?? getMainWindow();
    if (!win) return null;
    const props: Electron.OpenDialogOptions["properties"] = [];
    if (opts.directory) props.push("openDirectory", "createDirectory");
    if (opts.multiple) props.push("multiSelections");
    if (opts.properties) {
      if (opts.properties.includes("openDirectory")) props.push("openDirectory");
      if (opts.properties.includes("multiSelections")) props.push("multiSelections");
      if (opts.properties.includes("openFile")) props.push("openFile");
    }
    if (!opts.directory) props.push("openFile");

    const result = await dialog.showOpenDialog(win, {
      title: opts.title,
      properties: props,
      filters: opts.filters,
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    for (const p of result.filePaths) {
      if (opts.directory) {
        allowRoot(p);
        allowParentDir(p);
      } else {
        allowFile(p);
      }
    }
    return opts.multiple ? result.filePaths : result.filePaths[0];
  });

  // Create a new vault folder `name` inside a user-picked `parent`, seeded with
  // a welcome note, and return its absolute path.
  ipcMain.handle("vault:create", async (_event, args: { parent: string; name: string }) => {
    const name = (args.name || "").trim();
    if (!name || name === "." || name === ".." || /[\\/:*?"<>|]/.test(name)) {
      throw new Error("Invalid vault name");
    }
    if (!args.parent || !path.isAbsolute(args.parent)) throw new Error("Invalid location");
    if (!isAllowedParentDir(args.parent)) {
      throw new Error("Parent folder must be chosen through the folder picker");
    }
    const target = path.join(args.parent, name);
    if (fs.existsSync(target)) {
      if (!fs.statSync(target).isDirectory()) throw new Error(`"${name}" already exists and is not a folder`);
      const entries = fs.readdirSync(target).filter((e) => !e.startsWith("."));
      if (entries.length > 0) throw new Error(`"${target}" already exists and is not empty`);
    } else {
      fs.mkdirSync(target, { recursive: true });
    }
    const welcome = path.join(target, "Welcome.md");
    if (!fs.existsSync(welcome)) fs.writeFileSync(welcome, WELCOME_NOTE(name), "utf-8");
    allowRoot(target);
    return target;
  });

  // Dialog: save
  ipcMain.handle("dialog:save", async (event, opts: {
    title?: string; defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => {
    const win = senderWindow(event) ?? getMainWindow();
    if (!win) return null;
    const result = await dialog.showSaveDialog(win, {
      title: opts.title,
      defaultPath: opts.defaultPath,
      filters: opts.filters,
    });
    if (result.canceled || !result.filePath) return null;
    allowFile(result.filePath);
    return result.filePath;
  });

  // Window controls act on the window that ASKED.
  ipcMain.handle("window:minimize", (e) => { senderWindow(e)?.minimize(); });
  ipcMain.handle("window:toggle-maximize", (e) => {
    const win = senderWindow(e);
    if (win?.isMaximized()) win.unmaximize();
    else win?.maximize();
  });
  ipcMain.handle("window:close", (e) => { senderWindow(e)?.close(); });
  ipcMain.handle("window:destroy", (e) => { senderWindow(e)?.destroy(); });

  // Multi-window: a note in its own window, on the same vault.
  ipcMain.handle("window:open-note", async (event, opts: { url: string; title: string }) => {
    const win = new BrowserWindow({
      width: 900,
      height: 700,
      title: opts.title || "Grimoire",
      frame: false,
      webPreferences: {
        preload: path.join(__dirname, "..", "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    attachCloseGuard(win);
    attachWindowSecurity(win);
    registerSecondaryWindow(win.webContents);
    const opener = senderWindow(event) ?? getMainWindow();
    const queryStr = opts.url.includes("?") ? opts.url.split("?")[1] : "";
    if (opener && !opener.isDestroyed()) {
      const baseUrl = opener.webContents.getURL().split("?")[0];
      await win.loadURL(queryStr ? `${baseUrl}?${queryStr}` : baseUrl);
    } else if (process.env.VITE_DEV_SERVER_URL) {
      const devUrl = new URL(process.env.VITE_DEV_SERVER_URL);
      if (queryStr) devUrl.search = queryStr;
      await win.loadURL(devUrl.toString());
    } else {
      const query: Record<string, string> = {};
      for (const [k, v] of new URLSearchParams(queryStr)) query[k] = v;
      await win.loadFile(path.join(__dirname, "..", "..", "dist", "index.html"), { query });
    }
  });

  // Shell: open in explorer (vault/dialog paths only)
  ipcMain.handle("show_in_explorer", async (_event, args: { path: string }) => {
    assertAllowedPath(args.path, "Path");
    // The renderer joins vault + relative path with "/"; Explorer wants native separators.
    shell.showItemInFolder(path.normalize(args.path));
  });

  // Shell: open in default app (vault/dialog non-executable paths only)
  ipcMain.handle("open_in_default_app", async (_event, args: { path: string }) => {
    assertAllowedPath(args.path, "Path");
    // Normalize first so the extension check sees the same path the shell opens
    // (e.g. "payload.exe\\." normalizes to "payload.exe").
    const target = path.normalize(args.path);
    const refuseExecutable = (file: string) => {
      const ext = path.extname(file).toLowerCase();
      if (BLOCKED_OPEN_EXTS.has(ext)) throw new Error(`Refusing to execute file type: ${ext}`);
    };
    refuseExecutable(target);
    if (!fs.existsSync(target)) throw new Error(`File not found: ${target}`);
    // A symlink called "report.pdf" may point at a script.
    refuseExecutable(fs.realpathSync(target));
    const failure = await shell.openPath(target);
    if (failure) throw new Error(failure);
  });

  // Per-vault file watcher management so multiple windows on different vaults
  // don't clobber each other's watchers.
  ipcMain.handle("watcher:start", async (event, args: { path: string }) => {
    assertAllowedVault(args.path);
    const id = event.sender.id;
    const key = path.resolve(args.path);

    // Unsubscribe this window from any other vault it previously watched.
    for (const [otherKey] of watchers) {
      if (otherKey !== key) await unsubscribeFrom(otherKey, id);
    }

    const existing = watchers.get(key);
    if (existing) {
      if (!existing.subscribers.has(id)) {
        existing.subscribers.add(id);
        event.sender.once("destroyed", () => { void unsubscribeAll(id); });
      }
      return;
    }

    const root = args.path;
    const ignored = (p: string) => {
      const rel = path.relative(root, p);
      if (!rel || rel.startsWith("..")) return false;
      return rel.split(/[\\/]/).some((seg) => seg.startsWith(".") || SKIP_DIRS.includes(seg));
    };

    const w = chokidar.watch(args.path, {
      ignoreInitial: true,
      depth: 8,
      ignored,
      awaitWriteFinish: { stabilityThreshold: 500 },
    });

    const entry: WatcherEntry = { watcher: w, subscribers: new Set([id]), batchTimer: null };
    watchers.set(key, entry);
    event.sender.once("destroyed", () => { void unsubscribeAll(id); });

    let pendingChanges: { event: string; path: string }[] = [];
    w.on("all", (ev, changedPath) => {
      invalidateSearchIndex();
      const rel = path.relative(root, changedPath).replace(/\\/g, "/");
      pendingChanges.push({ event: ev, path: rel });
      if (entry.batchTimer) return;
      entry.batchTimer = setTimeout(() => {
        entry.batchTimer = null;
        const batch = pendingChanges;
        pendingChanges = [];
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && entry.subscribers.has(win.webContents.id)) {
            win.webContents.send("vault:file-changed", batch);
          }
        }
      }, 250);
    });
  });

  ipcMain.handle("watcher:stop", async (event) => {
    await unsubscribeAll(event.sender.id);
  });
}

async function unsubscribeFrom(key: string, id: number): Promise<void> {
  const entry = watchers.get(key);
  if (!entry) return;
  entry.subscribers.delete(id);
  if (entry.subscribers.size > 0) return;
  if (entry.batchTimer) {
    clearTimeout(entry.batchTimer);
    entry.batchTimer = null;
  }
  watchers.delete(key);
  await entry.watcher.close();
}

async function unsubscribeAll(id: number): Promise<void> {
  for (const key of [...watchers.keys()]) {
    await unsubscribeFrom(key, id);
  }
}

export function cleanupWatcher() {
  for (const [key, entry] of watchers) {
    if (entry.batchTimer) {
      clearTimeout(entry.batchTimer);
      entry.batchTimer = null;
    }
    void entry.watcher.close();
    watchers.delete(key);
  }
}
