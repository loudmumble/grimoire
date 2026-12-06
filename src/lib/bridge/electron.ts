/**
 * Electron bridge — implements IBridge by delegating to window.electronAPI.
 */

import type { IBridge, DialogOpenOpts, DialogSaveOpts, BridgeWindow, WatchOpts } from "./types";

declare global {
  interface Window {
    electronAPI: {
      invoke: (channel: string, args?: Record<string, unknown>) => Promise<unknown>;
      on: (channel: string, callback: (...args: unknown[]) => void) => () => void;
      showOpenDialog: (opts: Record<string, unknown>) => Promise<string | string[] | null>;
      showSaveDialog: (opts: Record<string, unknown>) => Promise<string | null>;
      windowMinimize: () => void;
      windowMaximize: () => void;
      windowClose: () => void;
      windowDestroy: () => void;
      onCloseRequested: (callback: () => void) => () => void;
      openNoteWindow: (opts: { url: string; title: string }) => Promise<void>;
      convertFileSrc: (path: string) => string;
      getPathForFile?: (file: File) => string;
      readConfigSync?: (key: string) => string | null;
      writeConfigSync?: (key: string, data: string) => void;
      writeConfigAsync?: (key: string, data: string) => Promise<boolean>;
    };
  }
}

export class ElectronBridge implements IBridge {
  readonly platform = "electron" as const;
  readonly isMobile = false;

  private get api() {
    return window.electronAPI!;
  }

  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    return this.api.invoke(cmd, args) as Promise<T>;
  }

  async open(opts: DialogOpenOpts): Promise<string | string[] | null> {
    return this.api.showOpenDialog(opts as Record<string, unknown>);
  }

  async save(opts?: DialogSaveOpts): Promise<string | null> {
    return this.api.showSaveDialog((opts ?? {}) as Record<string, unknown>);
  }

  async watchDir(
    vaultPath: string,
    callback: (deltas?: import("./types").FileChangeDelta[]) => void,
    _opts?: WatchOpts,
  ): Promise<() => void> {
    await this.api.invoke("watcher:start", { path: vaultPath });
    const unsub = this.api.on("vault:file-changed", (...args: unknown[]) => {
      const payload = Array.isArray(args[0])
        ? (args[0] as import("./types").FileChangeDelta[])
        : undefined;
      callback(payload);
    });
    return () => {
      unsub();
      this.api.invoke("watcher:stop", {});
    };
  }

  getCurrentWindow(): BridgeWindow {
    return {
      minimize: () => this.api.windowMinimize(),
      toggleMaximize: () => this.api.windowMaximize(),
      close: () => this.api.windowClose(),
      destroy: () => {
        this.api.windowDestroy();
        return Promise.resolve();
      },
      onCloseRequested: (
        handler: (event: { preventDefault: () => void }) => void | Promise<void>,
      ) => {
        const unsub = this.api.onCloseRequested(() => {
          let prevented = false;
          const event = { preventDefault: () => { prevented = true; } };
          const result = handler(event);
          if (result instanceof Promise) {
            result.then(() => {
              if (!prevented) this.api.windowDestroy();
            }).catch(() => {
              this.api.windowDestroy();
            });
          } else {
            if (!prevented) this.api.windowDestroy();
          }
        });
        return Promise.resolve(unsub);
      },
    };
  }

  convertFileSrc(filePath: string): string {
    return this.api.convertFileSrc(filePath);
  }

  listen<T = unknown>(
    event: string,
    handler: (e: { payload: T }) => void,
  ): Promise<() => void> {
    const unsub = this.api.on(event, (payload: unknown) => {
      handler({ payload: payload as T });
    });
    return Promise.resolve(unsub);
  }

  async openNoteWindow(opts: { url: string; title: string }): Promise<void> {
    await this.api.openNoteWindow(opts);
  }
}
