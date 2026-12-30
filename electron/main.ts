import { app, BrowserWindow, protocol, net, Menu, ipcMain, globalShortcut, webContents } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as url from "url";
import { registerVaultHandlers } from "./ipc/vault";
import { registerCloudSyncHandlers } from "./ipc/cloudSync";
import { registerClipboardHandlers } from "./ipc/clipboard";
import { registerGitHandlers } from "./ipc/git";
import { registerAIHandlers } from "./ipc/ai";
import { registerSystemHandlers, cleanupWatcher } from "./ipc/system";
import { registerVaultLockHandlers, getPrimaryHolderWebContentsId } from "./ipc/vaultLock";
import { registerWebhookHandlers, cleanupWebhookServer } from "./ipc/webhookServer";
import { registerOutboundWebhookHandlers } from "./ipc/outboundWebhook";
import { registerPlaudHandlers } from "./ipc/plaud";
import { registerCalendarHandlers } from "./ipc/calendarSync";
import { registerMailHandlers } from "./ipc/mailSync";
import { registerAgentBridgeHandlers, cleanupAgentBridge } from "./ipc/agentBridge";
import { registerHistoryHandlers } from "./ipc/history";
import { isAllowedPath, isAllowedVault, allowFile, allowRoot, assertAllowedVault, seedAllowedRootsFromConfig } from "./ipc/pathRegistry";
import { attachCloseGuard, attachWindowSecurity, cancelForceClose } from "./windowGuard";
import { parseLaunchTarget, type LaunchTarget } from "./launchArgs";
import { parseGrimoireUri, findGrimoireUriInArgv } from "./uriProtocol";

function linuxNeedsNoSandbox(): boolean {
  if (process.platform !== "linux") return false;
  if (process.env.APPIMAGE || process.env.GRIMOIRE_NO_SANDBOX === "1") return true;
  try {
    const val = fs.readFileSync("/proc/sys/kernel/unprivileged_userns_clone", "utf-8").trim();
    if (val === "0") return true;
  } catch { /* file not present on all kernels */ }
  try {
    const val = fs.readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf-8").trim();
    if (val === "1") return true;
  } catch { /* file not present on all kernels */ }
  return false;
}

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-dev-shm-usage");
app.commandLine.appendSwitch("use-gl", "swiftshader");

if (linuxNeedsNoSandbox()) {
  app.commandLine.appendSwitch("no-sandbox");
  app.commandLine.appendSwitch("disable-setuid-sandbox");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
}

if (process.platform === "linux" && process.env.WAYLAND_DISPLAY) {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations,VaapiVideoDecoder");
}

if (process.platform === "linux") {
  app.commandLine.appendSwitch("in-process-gpu");
}

const windows = new Set<BrowserWindow>();
let lastFocusedWindow: BrowserWindow | null = null;

function getMainWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed() && windows.has(focused)) return focused;
  if (lastFocusedWindow && !lastFocusedWindow.isDestroyed() && windows.has(lastFocusedWindow)) {
    return lastFocusedWindow;
  }
  for (const win of windows) {
    if (!win.isDestroyed()) return win;
  }
  return null;
}

function findWindowByWebContentsId(id: number): BrowserWindow | null {
  for (const win of windows) {
    if (!win.isDestroyed() && win.webContents.id === id) return win;
  }
  return null;
}

const pendingStartupUris: NonNullable<ReturnType<typeof parseGrimoireUri>>[] = [];
const pendingUriByWebContents = new Map<number, NonNullable<ReturnType<typeof parseGrimoireUri>>[]>();
const readyUriWebContents = new Set<number>();

function forwardGrimoireUri(rawUri: string): boolean {
  const action = parseGrimoireUri(rawUri);
  if (!action) return false;
  const targetWin = getMainWindow();
  if (targetWin && !targetWin.isDestroyed()) {
    const id = targetWin.webContents.id;
    if (targetWin.isMinimized()) targetWin.restore();
    targetWin.focus();
    if (readyUriWebContents.has(id)) {
      targetWin.webContents.send("app:uri-action", action);
    } else {
      const queue = pendingUriByWebContents.get(id) ?? [];
      queue.push(action);
      pendingUriByWebContents.set(id, queue);
    }
  } else {
    pendingStartupUris.push(action);
  }
  return true;
}

function forwardLaunchTarget(argv: string[], cwd: string): void {
  const uriArg = findGrimoireUriInArgv(argv);
  if (uriArg && forwardGrimoireUri(uriArg)) return;
  const rawTarget = parseLaunchTarget(argv, cwd);
  const appPath = path.resolve(app.getAppPath());
  // Ignore "." / app directory passed by `electron .` launches — treat as no target.
  const target = rawTarget && path.resolve(rawTarget.vault) !== appPath ? rawTarget : null;
  if (!target) {
    // Launching Grimoire again with no arguments opens a fresh window so the
    // user can work in a second notebook side-by-side (per-vault locking).
    createWindow({ fresh: true });
    return;
  }
  allowRoot(target.vault);
  const holderId = getPrimaryHolderWebContentsId(target.vault);
  if (holderId !== null) {
    const ownerWin = findWindowByWebContentsId(holderId);
    if (ownerWin) {
      if (ownerWin.isMinimized()) ownerWin.restore();
      ownerWin.focus();
      ownerWin.webContents.send("app:open-target", target);
      return;
    }
  }
  // Vault is not open in any window yet — open it in its own window.
  createWindow({ target });
}

// Per-vault locking (electron/ipc/vaultLock.ts) prevents two processes or
// windows from editing the same notebook simultaneously, so no app-wide
// single-instance lock is used — launching Grimoire again opens a new window.

let pendingMacOpenFile: string | null = null;
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  if (windows.size > 0) {
    forwardLaunchTarget([filePath], process.cwd());
  } else {
    pendingMacOpenFile = filePath;
  }
});

app.on("open-url", (event, rawUrl) => {
  event.preventDefault();
  forwardGrimoireUri(rawUrl);
});

// Capture any grimoire:// URI passed in initial process.argv (Linux/Windows cold launch)
const initialUriArg = findGrimoireUriInArgv(process.argv.slice(1));
if (initialUriArg) {
  forwardGrimoireUri(initialUriArg);
}

function createWindow(opts?: { target?: LaunchTarget | null; fresh?: boolean }) {
  const existingWin = getMainWindow();
  const bounds = existingWin && !existingWin.isDestroyed() ? existingWin.getBounds() : null;
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...(bounds ? { x: bounds.x + 36, y: bounds.y + 36 } : {}),
    minWidth: 800,
    minHeight: 560,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  windows.add(win);
  lastFocusedWindow = win;
  const wcId = win.webContents.id;
  win.on("focus", () => { lastFocusedWindow = win; });

  attachCloseGuard(win);
  attachWindowSecurity(win);

  win.on("closed", () => {
    windows.delete(win);
    readyUriWebContents.delete(wcId);
    pendingUriByWebContents.delete(wcId);
    if (lastFocusedWindow === win) {
      lastFocusedWindow = getMainWindow();
    }
  });

  const query: Record<string, string> = {};
  if (opts?.target) {
    allowRoot(opts.target.vault);
    query.vault = opts.target.vault;
    query.name = opts.target.name;
    if (opts.target.noteId) query.noteId = opts.target.noteId;
  } else if (opts?.fresh) {
    query.fresh = "1";
  } else if (process.env.GRIMOIRE_VAULT) {
    allowRoot(process.env.GRIMOIRE_VAULT);
    query.vault = process.env.GRIMOIRE_VAULT;
    query.name = process.env.GRIMOIRE_VAULT_NAME || "E2E Test Vault";
  } else {
    const cliArgs = pendingMacOpenFile
      ? [pendingMacOpenFile]
      : process.argv.slice(process.defaultApp ? 2 : 1);
    pendingMacOpenFile = null;
    const target = parseLaunchTarget(cliArgs, process.cwd());
    if (target) {
      allowRoot(target.vault);
      query.vault = target.vault;
      query.name = target.name;
      if (target.noteId) query.noteId = target.noteId;
    }
  }

  if (process.env.VITE_DEV_SERVER_URL) {
    const devUrl = new URL(process.env.VITE_DEV_SERVER_URL);
    for (const [k, v] of Object.entries(query)) devUrl.searchParams.set(k, v);
    void win.loadURL(devUrl.toString());
  } else {
    void win.loadFile(path.join(__dirname, "..", "dist", "index.html"), { query });
  }
}

function setupMenu() {
  if (process.platform !== "darwin") return;

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "Grimoire",
      submenu: [
        { label: "About Grimoire", click: () => { app.showAboutPanel(); } },
        { type: "separator" },
        { label: "Hide Grimoire", accelerator: "Command+H", click: () => app.hide() },
        { type: "separator" },
        { label: "Quit Grimoire", accelerator: "Cmd+Q", click: () => app.quit() },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { label: "New Window", accelerator: "Cmd+Shift+N", click: () => createWindow({ fresh: true }) },
        { type: "separator" },
        { role: "minimize" },
        { role: "close" },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  // Seed pathRegistry from persisted recent vaults in ~/.grimoire before any
  // renderer code runs, so previously opened vaults work without trusting IPC.
  seedAllowedRootsFromConfig();

  interface SandboxFrameEntry {
    html: string;
    ownerId: number;
  }
  const sandboxFrames = new Map<string, SandboxFrameEntry>();
  const ownerFrameCleanupHooked = new Set<number>();
  const MAX_SANDBOX_FRAMES_PER_OWNER = 100;
  const SANDBOX_FRAME_CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';";

  ipcMain.handle("html-sandbox:register", (event, args: { id: string; html: string }) => {
    if (!args || typeof args.id !== "string" || typeof args.html !== "string") return false;
    if (!/^[a-zA-Z0-9_-]{16,80}$/.test(args.id)) return false;
    const ownerId = event.sender.id;
    const existing = sandboxFrames.get(args.id);
    if (existing && existing.ownerId !== ownerId) {
      return false;
    }
    if (!ownerFrameCleanupHooked.has(ownerId)) {
      ownerFrameCleanupHooked.add(ownerId);
      event.sender.once("destroyed", () => {
        ownerFrameCleanupHooked.delete(ownerId);
        for (const [fid, entry] of sandboxFrames) {
          if (entry.ownerId === ownerId) sandboxFrames.delete(fid);
        }
      });
    }
    sandboxFrames.delete(args.id);
    sandboxFrames.set(args.id, { html: args.html, ownerId });
    // Cap entries per owner so one window cannot evict another window's frames
    let ownerCount = 0;
    let oldestForOwner: string | undefined;
    for (const [fid, entry] of sandboxFrames) {
      if (entry.ownerId === ownerId) {
        if (oldestForOwner === undefined) oldestForOwner = fid;
        ownerCount++;
      }
    }
    if (ownerCount > MAX_SANDBOX_FRAMES_PER_OWNER && oldestForOwner !== undefined) {
      sandboxFrames.delete(oldestForOwner);
    }
    return true;
  });

  ipcMain.handle("html-sandbox:unregister", (event, args: { id: string }) => {
    if (!args || typeof args.id !== "string") return false;
    const existing = sandboxFrames.get(args.id);
    if (existing && existing.ownerId !== event.sender.id) return false;
    sandboxFrames.delete(args.id);
    return true;
  });

  protocol.handle("grimoire-sandbox", (request) => {
    // Only serve sandboxed HTML documents to iframe navigations; block direct
    // fetch/XHR or top-level navigations. Combined with 128-bit CSPRNG frame IDs
    // and live-owner verification, each URL acts as a short-lived iframe capability.
    const dest = request.headers.get("sec-fetch-dest");
    if (dest && dest !== "iframe") {
      return new Response("Forbidden", { status: 403 });
    }
    const clean = request.url.replace("grimoire-sandbox://frame/", "").split(/[?#]/)[0];
    const entry = sandboxFrames.get(clean);
    if (entry === undefined) {
      return new Response("Not Found", { status: 404 });
    }
    const owner = webContents.fromId(entry.ownerId);
    if (!owner || owner.isDestroyed()) {
      sandboxFrames.delete(clean);
      return new Response("Not Found", { status: 404 });
    }
    return new Response(entry.html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": SANDBOX_FRAME_CSP,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  protocol.handle("grimoire-asset", (request) => {
    const rawPath = request.url.replace("grimoire-asset://", "").split(/[?#]/)[0];
    let filePath: string;
    try {
      filePath = decodeURIComponent(rawPath);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    if (!path.isAbsolute(filePath) || filePath.split(/[\\/]/).includes("..") || !isAllowedPath(filePath)) {
      return new Response("Forbidden", { status: 403 });
    }
    return net.fetch(url.pathToFileURL(filePath).toString());
  });

  registerVaultHandlers();
  registerClipboardHandlers();
  registerGitHandlers();
  registerAIHandlers();
  registerSystemHandlers(getMainWindow);
  registerVaultLockHandlers();
  registerWebhookHandlers();
  registerOutboundWebhookHandlers();
  registerPlaudHandlers();
  registerCalendarHandlers();
  registerMailHandlers();
  registerAgentBridgeHandlers();
  registerHistoryHandlers();
  registerCloudSyncHandlers();

  ipcMain.handle("app:drain-pending-uris", (event) => {
    const id = event.sender.id;
    readyUriWebContents.add(id);
    const startup = pendingStartupUris.splice(0);
    const forWindow = pendingUriByWebContents.get(id) ?? [];
    pendingUriByWebContents.delete(id);
    return [...startup, ...forWindow];
  });

  ipcMain.handle("app:uri-not-ready", (event) => {
    readyUriWebContents.delete(event.sender.id);
  });

  ipcMain.handle("window:new", (_event, args?: { vault?: string; name?: string }) => {
    if (args?.vault) {
      if (!isAllowedVault(args.vault)) {
        seedAllowedRootsFromConfig();
      }
      assertAllowedVault(args.vault);
      const holderId = getPrimaryHolderWebContentsId(args.vault);
      if (holderId !== null) {
        const ownerWin = findWindowByWebContentsId(holderId);
        if (ownerWin) {
          if (ownerWin.isMinimized()) ownerWin.restore();
          ownerWin.focus();
          return;
        }
      }
      createWindow({
        target: {
          vault: args.vault,
          name: args.name || path.basename(args.vault),
        },
      });
      return;
    }
    createWindow({ fresh: true });
  });

  try {
    app.setAsDefaultProtocolClient("grimoire");
  } catch {
    // Non-fatal in dev or sandboxed environments
  }

  ipcMain.handle("window:cancel-close", (e) => {
    cancelForceClose(BrowserWindow.fromWebContents(e.sender));
  });

  ipcMain.on("paths:grant-dropped", (_e, p: unknown) => {
    if (typeof p === "string") allowFile(p);
  });

  ipcMain.handle("spellcheck:replace", (event, args: { text: string }) => {
    BrowserWindow.fromWebContents(event.sender)?.webContents.replaceMisspelling(args.text);
  });
  ipcMain.handle("spellcheck:add-word", (event, args: { word: string }) => {
    event.sender.session.addWordToSpellCheckerDictionary(args.word);
  });

  setupMenu();
  createWindow();

  try {
    globalShortcut.register("CommandOrControl+Shift+G", () => {
      const targetWin = getMainWindow();
      if (targetWin && !targetWin.isDestroyed()) {
        if (targetWin.isMinimized()) targetWin.restore();
        targetWin.show();
        targetWin.focus();
        targetWin.webContents.send("app:quick-capture");
      }
    });
  } catch {
    // Global shortcut registration may be unavailable in headless environments
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  cleanupWatcher();
  void cleanupWebhookServer();
  void cleanupAgentBridge();
  if (process.platform !== "darwin") {
    app.quit();
  }
});