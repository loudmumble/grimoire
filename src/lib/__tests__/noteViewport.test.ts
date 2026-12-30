import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  saveNoteViewport,
  getNoteViewport,
  remapNoteViewport,
  isRenamedFrom,
  clearNoteViewports,
  scheduleScrollRestore,
} from "../noteViewport";

describe("noteViewport", () => {
  beforeEach(() => {
    clearNoteViewports();
  });

  it("saves and retrieves scrollTop and cursorPos per note", () => {
    saveNoteViewport("notes/alpha.md", { scrollTop: 420, cursorPos: 128 });
    expect(getNoteViewport("notes/alpha.md")).toEqual({ scrollTop: 420, cursorPos: 128 });
  });

  it("preserves previously saved cursorPos when a scroll-only update arrives", () => {
    saveNoteViewport("notes/alpha.md", { scrollTop: 100, cursorPos: 55 });
    saveNoteViewport("notes/alpha.md", { scrollTop: 350 });
    expect(getNoteViewport("notes/alpha.md")).toEqual({ scrollTop: 350, cursorPos: 55 });
  });

  it("clamps negative and non-finite values to 0", () => {
    saveNoteViewport("notes/alpha.md", { scrollTop: -25, cursorPos: -4 });
    expect(getNoteViewport("notes/alpha.md")).toEqual({ scrollTop: 0, cursorPos: 0 });

    saveNoteViewport("notes/beta.md", { scrollTop: Number.NaN });
    expect(getNoteViewport("notes/beta.md")).toEqual({ scrollTop: 0, cursorPos: undefined });
  });

  it("remaps saved viewport and records rename mapping when a note is renamed", () => {
    saveNoteViewport("old.md", { scrollTop: 612, cursorPos: 90 });
    remapNoteViewport("old.md", "new.md");
    expect(getNoteViewport("old.md")).toBeUndefined();
    expect(getNoteViewport("new.md")).toEqual({ scrollTop: 612, cursorPos: 90 });
    expect(isRenamedFrom("old.md", "new.md")).toBe(true);
    expect(isRenamedFrom("old.md", "other.md")).toBe(false);

    // Records rename mapping even when no prior viewport was saved
    remapNoteViewport("Untitled.md", "My Title.md");
    expect(isRenamedFrom("Untitled.md", "My Title.md")).toBe(true);
  });

  it("evicts oldest entries beyond the LRU cap", () => {
    for (let i = 0; i < 205; i++) {
      saveNoteViewport(`note-${i}.md`, { scrollTop: i * 10 });
    }
    expect(getNoteViewport("note-0.md")).toBeUndefined();
    expect(getNoteViewport("note-4.md")).toBeUndefined();
    expect(getNoteViewport("note-5.md")).toEqual({ scrollTop: 50, cursorPos: undefined });
    expect(getNoteViewport("note-204.md")).toEqual({ scrollTop: 2040, cursorPos: undefined });
  });
});

describe("scheduleScrollRestore", () => {
  it("waits until isReady() returns true, fires onReady once, and restores scrollTop", () => {
    const callbacks: FrameRequestCallback[] = [];
    const origRaf = globalThis.window?.requestAnimationFrame;
    const origCancel = globalThis.window?.cancelAnimationFrame;

    const fakeWindow = {
      requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
        callbacks.push(cb);
        return callbacks.length;
      }),
      cancelAnimationFrame: vi.fn(),
    };
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });

    try {
      const listeners = new Map<string, Set<EventListener>>();
      const el = {
        scrollTop: 0,
        addEventListener: vi.fn((type: string, fn: EventListener) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        }),
        removeEventListener: vi.fn((type: string, fn: EventListener) => {
          listeners.get(type)?.delete(fn);
        }),
      } as unknown as HTMLElement;

      let ready = false;
      const onReady = vi.fn();
      const cancel = scheduleScrollRestore(el, {
        targetScrollTop: 480,
        isReady: () => ready,
        onReady,
      });

      // Frame 1: not ready yet
      callbacks.shift()!(16);
      expect(onReady).not.toHaveBeenCalled();
      expect(el.scrollTop).toBe(0);

      // Frame 2: ready -> onReady called and scrollTop applied
      ready = true;
      callbacks.shift()!(32);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(el.scrollTop).toBe(480);

      // Frame 3: target held steady -> finishes and cleans up listeners
      callbacks.shift()!(48);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(el.scrollTop).toBe(480);
      expect(listeners.get("wheel")?.size ?? 0).toBe(0);

      cancel();
    } finally {
      if (origRaf) {
        Object.defineProperty(globalThis, "window", {
          value: { requestAnimationFrame: origRaf, cancelAnimationFrame: origCancel },
          configurable: true,
        });
      }
    }
  });

  it("cancels restoration immediately if user scrolls with wheel", () => {
    const callbacks: FrameRequestCallback[] = [];
    const fakeWindow = {
      requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
        callbacks.push(cb);
        return callbacks.length;
      }),
      cancelAnimationFrame: vi.fn(),
    };
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });

    const listeners = new Map<string, Set<EventListener>>();
    const el = {
      scrollTop: 0,
      addEventListener: vi.fn((type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      }),
    } as unknown as HTMLElement;

    const onReady = vi.fn();
    scheduleScrollRestore(el, { targetScrollTop: 500, onReady });

    // Simulate user wheel before first rAF fires
    for (const fn of listeners.get("wheel") ?? []) {
      fn(new Event("wheel"));
    }
    expect(fakeWindow.cancelAnimationFrame).toHaveBeenCalled();

    // Even if queued callback ran, it should be a no-op
    callbacks.shift()?.(16);
    expect(onReady).not.toHaveBeenCalled();
    expect(el.scrollTop).toBe(0);
  });
});
