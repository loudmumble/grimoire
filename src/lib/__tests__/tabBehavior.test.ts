import { describe, it, expect, beforeEach } from "vitest";
import { useStore, type Note } from "@/store";

function note(id: string): Note {
  return { id, title: id, content: "", path: id, tags: [], createdAt: 0, updatedAt: 0, wordCount: 0 };
}

function resetStore() {
  useStore.setState({
    openTabs: [],
    activeTabId: null,
    notes: [],
    noteContent: new Map(),
    loadedNoteIds: new Set(),
    unsavedNoteIds: new Set(),
    pinnedTabIds: [],
    navigationHistory: [],
    navigationIndex: -1,
  });
}

// Regression: navigateToNote must honor the "Open in new tab" setting. It used
// to ALWAYS append a tab, so opening notes (new note, daily note, random note,
// wikilink target, ?noteId=) ignored the setting.
describe("navigateToNote respects openNotesInNewTab", () => {
  beforeEach(resetStore);

  it("opens each note in a new tab when the setting is ON", () => {
    useStore.setState({ openNotesInNewTab: true });
    useStore.getState().navigateToNote("a.md");
    useStore.getState().navigateToNote("b.md");
    expect(useStore.getState().openTabs).toEqual(["a.md", "b.md"]);
    expect(useStore.getState().activeTabId).toBe("b.md");
  });

  it("reuses the active tab when the setting is OFF", () => {
    useStore.setState({ openNotesInNewTab: false });
    useStore.getState().navigateToNote("a.md");
    useStore.getState().navigateToNote("b.md");
    // b replaces a in the same tab slot — no extra tab spawned.
    expect(useStore.getState().openTabs).toEqual(["b.md"]);
    expect(useStore.getState().activeTabId).toBe("b.md");
  });

  it("never replaces a PINNED active tab, even with reuse ON", () => {
    useStore.setState({ openNotesInNewTab: false });
    useStore.getState().navigateToNote("a.md");
    useStore.setState({ pinnedTabIds: ["a.md"] });
    useStore.getState().navigateToNote("b.md");
    expect(useStore.getState().openTabs).toEqual(["a.md", "b.md"]);
    expect(useStore.getState().activeTabId).toBe("b.md");
  });

  it("focuses an already-open tab instead of duplicating it (reuse OFF)", () => {
    useStore.setState({ openNotesInNewTab: false });
    useStore.getState().navigateToNote("a.md");
    useStore.getState().navigateToNote("b.md"); // a reused -> [b]
    useStore.setState({ openTabs: ["a.md", "b.md"], activeTabId: "b.md" });
    useStore.getState().navigateToNote("a.md"); // already open -> focus, no replace
    expect(useStore.getState().openTabs).toEqual(["a.md", "b.md"]);
    expect(useStore.getState().activeTabId).toBe("a.md");
  });
});

// F3 safety: deleting a note must fully evict its editor state so it can never
// be resurrected by a pending save, the close-save loop, or the sync watcher's
// unsaved-edit preservation.
describe("deleteNote / bulkDeleteNotes evict editor state", () => {
  beforeEach(resetStore);

  it("deleteNote clears unsavedNoteIds, loadedNoteIds, and noteContent", () => {
    useStore.setState({
      notes: [note("x.md")],
      unsavedNoteIds: new Set(["x.md"]),
      loadedNoteIds: new Set(["x.md"]),
      noteContent: new Map([["x.md", "dirty"]]),
    });
    useStore.getState().deleteNote("x.md");
    const s = useStore.getState();
    expect(s.unsavedNoteIds.has("x.md")).toBe(false);
    expect(s.loadedNoteIds.has("x.md")).toBe(false);
    expect(s.noteContent.has("x.md")).toBe(false);
    expect(s.notes.find((n) => n.id === "x.md")).toBeUndefined();
  });

  it("bulkDeleteNotes clears editor state for every deleted note", () => {
    useStore.setState({
      notes: [note("a.md"), note("b.md"), note("c.md")],
      unsavedNoteIds: new Set(["a.md", "b.md"]),
      loadedNoteIds: new Set(["a.md", "b.md", "c.md"]),
      noteContent: new Map([["a.md", "ca"], ["b.md", "cb"], ["c.md", "cc"]]),
    });
    useStore.getState().bulkDeleteNotes(["a.md", "b.md"]);
    const s = useStore.getState();
    expect(s.unsavedNoteIds.has("a.md")).toBe(false);
    expect(s.unsavedNoteIds.has("b.md")).toBe(false);
    expect(s.loadedNoteIds.has("a.md")).toBe(false);
    expect(s.loadedNoteIds.has("b.md")).toBe(false);
    expect(s.noteContent.has("a.md")).toBe(false);
    expect(s.noteContent.has("b.md")).toBe(false);
    // c.md was not deleted — its state remains intact.
    expect(s.loadedNoteIds.has("c.md")).toBe(true);
    expect(s.noteContent.get("c.md")).toBe("cc");
  });
});
