/**
 * Platform bridge — auto-detects Electron vs Capacitor and exports
 * the same function signatures as the old electron-bridge.ts.
 *
 * All consumers import from "@/lib/bridge" instead of "@/lib/electron-bridge".
 */

import type { IBridge, DialogOpenOpts, DialogSaveOpts, WatchOpts } from "./types";

export type { IBridge, DialogOpenOpts, DialogSaveOpts, BridgeWindow, WatchOpts } from "./types";

// ─── Platform detection ─────────────────────────────────────────────────────

import { ElectronBridge } from "./electron";
import { CapacitorBridge } from "./capacitor";

// ─── Platform detection ─────────────────────────────────────────────────────

function detectPlatform(): "electron" | "capacitor" {
  if (typeof window !== "undefined" && window.electronAPI) return "electron";
  return "capacitor";
}

// ─── Lazy singleton ─────────────────────────────────────────────────────────

let _bridge: IBridge | undefined;

export function getBridge(): IBridge {
  if (_bridge) return _bridge;

  const platform = detectPlatform();
  if (platform === "electron") {
    _bridge = new ElectronBridge() as IBridge;
  } else {
    _bridge = new CapacitorBridge() as IBridge;
  }
  return _bridge!;
}

// ─── Re-exports (backward-compatible with electron-bridge.ts signatures) ────

export function invoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  return getBridge().invoke<T>(cmd, args);
}

export function open(opts: DialogOpenOpts): Promise<string | string[] | null> {
  return getBridge().open(opts);
}

export function save(opts?: DialogSaveOpts): Promise<string | null> {
  return getBridge().save(opts);
}

export function watchDir(
  path: string,
  callback: (deltas?: import("./types").FileChangeDelta[]) => void,
  opts?: WatchOpts,
): Promise<() => void> {
  return getBridge().watchDir(path, callback, opts);
}

export function getCurrentWindow() {
  return getBridge().getCurrentWindow();
}

export function convertFileSrc(filePath: string): string {
  return getBridge().convertFileSrc(filePath);
}

export function listen<T = unknown>(
  event: string,
  handler: (e: { payload: T }) => void,
): Promise<() => void> {
  return getBridge().listen<T>(event, handler);
}

// ─── WebviewWindow (desktop multi-window; no-op on mobile) ──────────────────

export class WebviewWindow {
  constructor(
    _label: string,
    opts: {
      url?: string;
      title?: string;
      width?: number;
      height?: number;
      minWidth?: number;
      minHeight?: number;
      decorations?: boolean;
    },
  ) {
    getBridge().openNoteWindow({
      url: opts.url ?? "",
      title: opts.title ?? "Grimoire",
    });
  }

  once(_event: string, _handler: (...args: unknown[]) => void) {
    // Stub — multi-window events not portable
  }
}
