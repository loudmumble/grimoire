import { BrowserWindow, shell } from "electron";
import * as path from "path";
import * as url from "url";

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

function isSameAppNavigation(navUrl: string): boolean {
  if (process.env.VITE_DEV_SERVER_URL) {
    try {
      const dev = new URL(process.env.VITE_DEV_SERVER_URL);
      const target = new URL(navUrl);
      return target.origin === dev.origin;
    } catch {
      return false;
    }
  }
  try {
    const appHtml = url.pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href;
    const target = navUrl.split(/[?#]/)[0];
    return target === appHtml;
  } catch {
    return false;
  }
}

/**
 * Attach navigation guards, safe external-URL handling, and spellcheck context
 * forwarding to any Grimoire BrowserWindow (main or secondary).
 */
export function attachWindowSecurity(win: BrowserWindow): void {
  win.webContents.on("will-navigate", (e, navUrl) => {
    if (isSameAppNavigation(navUrl)) return;
    e.preventDefault();
    if (isSafeExternalUrl(navUrl)) {
      void shell.openExternal(navUrl);
    }
  });

  win.webContents.setWindowOpenHandler(({ url: openUrl }) => {
    if (isSafeExternalUrl(openUrl)) {
      void shell.openExternal(openUrl);
    }
    return { action: "deny" };
  });

  win.webContents.on("context-menu", (_e, params) => {
    if (win.isDestroyed()) return;
    win.webContents.send("editor:spellcheck-context", {
      x: params.x,
      y: params.y,
      misspelledWord: params.misspelledWord || "",
      suggestions: params.dictionarySuggestions ?? [],
      isEditable: params.isEditable,
    });
  });
}

/**
 * Save-before-close protocol for ANY Grimoire window: intercept close, ask the
 * renderer to flush unsaved notes ("window:close-requested"), and force-destroy
 * after 10s only if the renderer never answers. The renderer cancels the
 * backstop (window:cancel-close) when a save failed and it stays open on
 * purpose. Previously only the main window had this, so secondary note
 * windows closed without saving (P1-5).
 */
const timers = new WeakMap<BrowserWindow, ReturnType<typeof setTimeout>>();

export function attachCloseGuard(win: BrowserWindow): void {
  win.on("close", (e) => {
    if (win.isDestroyed()) return;
    e.preventDefault();
    win.webContents.send("window:close-requested");
    const prev = timers.get(win);
    if (prev) clearTimeout(prev);
    timers.set(win, setTimeout(() => {
      timers.delete(win);
      if (!win.isDestroyed()) {
        console.warn("Force-destroying window after 10s timeout — renderer may not have flushed saves");
        win.destroy();
      }
    }, 10000));
  });
}

export function cancelForceClose(win: BrowserWindow | null | undefined): void {
  if (!win) return;
  const t = timers.get(win);
  if (t) { clearTimeout(t); timers.delete(win); }
}
