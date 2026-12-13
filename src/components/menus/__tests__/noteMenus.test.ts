import { describe, it, expect, vi, beforeEach } from "vitest";

// The builders only reference these modules; stub the heavy UI/IPC ones so
// the menu definitions can be checked in plain Node.
vi.mock("@/components/ui/AppDialog", () => ({ appPrompt: vi.fn(), appConfirm: vi.fn(), appAlert: vi.fn() }));
vi.mock("@/components/ui/FolderPicker", () => ({ openFolderPicker: vi.fn() }));
vi.mock("@/components/ui/VersionHistory", () => ({ openVersionHistory: vi.fn() }));
vi.mock("@/lib/bridge", () => ({ getBridge: () => ({ isMobile: false }), invoke: vi.fn(), WebviewWindow: vi.fn() }));
vi.mock("@/lib/vault", () => ({ deleteNoteFile: vi.fn(), writeNote: vi.fn() }));
vi.mock("@/lib/liveContent", () => ({ renameNoteAndLinks: vi.fn(), getLiveNoteContent: vi.fn(), applyNoteContentChange: vi.fn() }));
const store = {
  openTabs: [] as string[], pinnedTabIds: [] as string[], closeTab: vi.fn(),
  setEditorMode: vi.fn(), activeTabId: "a.md", activeNoteId: null,
  readOnlyNoteIds: [] as string[],
};
vi.mock("@/store", () => ({ useStore: { getState: () => store } }));

import { buildNoteFileMenu, buildTabMenu, buildLinkMenu, buildEditorFileItems, type NoteMenuSurface, type NoteMenuOptions } from "../noteMenus";
import { normalizeMenuItems, flattenMenu } from "../menuModel";
import { MENU_PARITY, DESKTOP_ONLY_IDS } from "../menuParitySpec";
import type { MenuItemDef } from "@/components/ContextMenu";
import type { Note } from "@/store";

const note = (path: string): Note => ({
  id: path, path, title: path.split("/").pop()!.replace(/\.[^.]+$/, ""), content: "",
  tags: [], createdAt: 0, updatedAt: 0, wordCount: 0,
} as Note);

function build(surface: NoteMenuSurface, extra: Partial<NoteMenuOptions> = {}): MenuItemDef[] {
  const o: NoteMenuOptions = {
    surface, note: note("folder/a.md"), mobile: false, starred: false, editorMode: "edit",
    onMakeCopy: vi.fn(), onRenameInline: vi.fn(), hasOtherTabs: true, hasTabsToRight: true,
    ...extra,
  };
  const raw = surface === "tab" ? buildTabMenu(o)
    : surface === "editor" || surface === "reading" ? buildEditorFileItems(o)
    : buildNoteFileMenu(o);
  return normalizeMenuItems(raw);
}

const ids = (items: MenuItemDef[]) => flattenMenu(items).map((f) => f.item.id).filter(Boolean) as string[];
const byId = (items: MenuItemDef[], id: string) => flattenMenu(items).find((f) => f.item.id === id)?.item;
const SURFACES: NoteMenuSurface[] = ["explorer", "tab", "more", "editor", "reading"];

describe("context menu parity (positive)", () => {
  for (const surface of SURFACES) {
    it(`${surface}: shows every required item`, () => {
      const got = new Set(ids(build(surface)));
      const missing = MENU_PARITY[surface].required.filter((id) => !got.has(id));
      expect(missing).toEqual([]);
    });

    it(`${surface}: every actionable item does something`, () => {
      for (const { item } of flattenMenu(build(surface))) {
        expect(Boolean(item.onClick || item.submenu), `${item.id ?? item.label}`).toBe(true);
      }
    });
  }

  it("Export to PDF is enabled for Markdown notes on every surface", () => {
    for (const surface of SURFACES) {
      const items = build(surface);
      const exp = byId(items, surface === "editor" || surface === "reading" ? `${surface}.export-pdf` : "file.export-pdf");
      expect(exp?.disabled, surface).toBeFalsy();
    }
  });

  it("Export to PDF dispatches an export request for THIS note", () => {
    const seen: string[] = [];
    const g = globalThis as unknown as { window?: unknown };
    const prev = g.window;
    g.window = { dispatchEvent: (e: CustomEvent) => { seen.push(`${e.type}:${e.detail.noteId}`); return true; } };
    (globalThis as unknown as { CustomEvent: unknown }).CustomEvent ??= class<T> { type: string; detail: T; constructor(t: string, i: { detail: T }) { this.type = t; this.detail = i.detail; } };
    byId(build("tab", { note: note("x/b.md") }), "file.export-pdf")!.onClick!();
    g.window = prev;
    expect(seen).toEqual(["grimoire:export-pdf:x/b.md"]);
  });

  it("view items offer the modes you are NOT in", () => {
    expect(ids(build("more", { editorMode: "read" }))).toEqual(expect.arrayContaining(["view.edit", "view.source"]));
    expect(ids(build("more", { editorMode: "source" }))).toEqual(expect.arrayContaining(["view.edit", "view.read"]));
  });
});

describe("context menu parity (negative)", () => {
  for (const surface of SURFACES) {
    it(`${surface}: shows no forbidden item`, () => {
      const got = new Set(ids(build(surface)));
      expect(MENU_PARITY[surface].forbidden.filter((id) => got.has(id))).toEqual([]);
    });

    it(`${surface}: no duplicate ids and no duplicate labels at one level`, () => {
      const items = build(surface);
      const all = ids(items);
      expect(all.length).toBe(new Set(all).size);
      const check = (level: MenuItemDef[]) => {
        const labels = level.filter((i) => !i.separator).map((i) => i.label);
        expect(labels.length, labels.join(",")).toBe(new Set(labels).size);
        level.forEach((i) => i.submenu && check(i.submenu));
      };
      check(items);
    });

    it(`${surface}: no leading, trailing or doubled separators`, () => {
      const check = (level: MenuItemDef[]) => {
        expect(level[0]?.separator).toBeFalsy();
        expect(level[level.length - 1]?.separator).toBeFalsy();
        level.forEach((i, n) => {
          if (i.separator) expect(level[n + 1]?.separator).toBeFalsy();
          if (i.submenu) check(i.submenu);
        });
      };
      check(build(surface));
    });

    it(`${surface}: desktop-only items are hidden on mobile`, () => {
      const got = new Set(ids(build(surface, { mobile: true })));
      expect(DESKTOP_ONLY_IDS.filter((id) => got.has(id))).toEqual([]);
    });
  }

  it("delete is destructive and is never the first item", () => {
    for (const surface of SURFACES) {
      const items = build(surface);
      const del = byId(items, "file.delete")!;
      expect(del.destructive).toBe(true);
      expect(items[0].id).not.toBe("file.delete");
    }
  });

  it("Export to PDF is disabled for files that are not Markdown", () => {
    for (const path of ["a.pdf", "b.png", "c.canvas", "d.excalidraw", "e.html"]) {
      const exp = byId(build("tab", { note: note(path) }), "file.export-pdf");
      expect(exp?.disabled, path).toBe(true);
    }
  });

  it("Markdown-only items are hidden for other files", () => {
    const got = new Set(ids(build("more", { note: note("a.pdf") })));
    for (const id of ["file.merge", "file.add-property", "file.replace", "view.read", "view.source", "layout.preview"]) {
      expect(got.has(id), id).toBe(false);
    }
  });

  it("explorer without a copy handler does not offer Make a copy", () => {
    expect(ids(build("explorer", { onMakeCopy: undefined }))).not.toContain("file.make-copy");
  });

  it("tab close items are disabled when there is nothing to close", () => {
    const items = build("tab", { hasOtherTabs: false, hasTabsToRight: false });
    expect(byId(items, "tab.close-others")?.disabled).toBe(true);
    expect(byId(items, "tab.close-right")?.disabled).toBe(true);
  });

  it("Vim mode hides Find and Replace (Vim has its own search)", () => {
    for (const surface of ["tab", "more", "editor"] as NoteMenuSurface[]) {
      const got = ids(build(surface, { vimActive: true }));
      expect(got, surface).not.toContain("file.find");
      expect(got, surface).not.toContain("file.replace");
    }
  });

  it("a locked note offers nothing that rewrites its content", () => {
    for (const surface of SURFACES) {
      const got = ids(build(surface, { locked: true }));
      expect(got, surface).not.toContain("file.merge");
      expect(got, surface).not.toContain("file.add-property");
    }
  });

  it("explorer reads the lock from the store when the caller omits it", () => {
    store.readOnlyNoteIds = ["folder/a.md"];
    try {
      const got = ids(build("explorer"));
      expect(got).not.toContain("file.merge");
      expect(got).not.toContain("file.add-property");
    } finally {
      store.readOnlyNoteIds = [];
    }
    expect(ids(build("explorer"))).toContain("file.merge");
  });

  it("pinned tab offers Unpin, not Pin", () => {
    expect(byId(build("tab", { pinned: true }), "tab.pin")?.label).toBe("Unpin");
    expect(byId(build("tab", { pinned: false }), "tab.pin")?.label).toBe("Pin");
  });
});

describe("link menu", () => {
  const notes = [note("Projects/Alpha.md")];

  it("resolved wikilink offers every open option", () => {
    expect(ids(normalizeMenuItems(buildLinkMenu({ kind: "wikilink", target: "Alpha", raw: "Alpha" }, notes, false))))
      .toEqual(["link.open", "link.open-tab", "link.open-right", "link.open-window", "link.copy"]);
  });

  it("NEGATIVE: unresolved wikilink offers Create, never Open", () => {
    const got = ids(normalizeMenuItems(buildLinkMenu({ kind: "wikilink", target: "Missing", raw: "Missing" }, notes, false)));
    expect(got).toContain("link.create");
    expect(got.some((id) => id.startsWith("link.open"))).toBe(false);
  });

  it("web URL offers Open link and Copy URL only", () => {
    expect(ids(normalizeMenuItems(buildLinkMenu({ kind: "url", url: "https://x.test" }, notes, false))))
      .toEqual(["link.open-url", "link.copy-url"]);
  });

  it("NEGATIVE: no link, no link items", () => {
    expect(buildLinkMenu(null, notes, false)).toEqual([]);
  });

  it("NEGATIVE: Open in new window is hidden on mobile", () => {
    expect(ids(normalizeMenuItems(buildLinkMenu({ kind: "wikilink", target: "Alpha", raw: "Alpha" }, notes, true)))).not.toContain("link.open-window");
  });
});

describe("normalizeMenuItems", () => {
  const S = { label: "", separator: true };
  it("drops hidden items and tidies separators", () => {
    const out = normalizeMenuItems([S, { label: "a" }, S, S, { label: "b", hidden: true }, S, { label: "c" }, S]);
    expect(out.map((i) => i.label || "|")).toEqual(["a", "|", "c"]);
  });
  it("drops submenus that end up empty", () => {
    expect(normalizeMenuItems([{ label: "x", submenu: [{ label: "y", hidden: true }] }])).toEqual([]);
  });
});

beforeEach(() => { vi.clearAllMocks(); });
