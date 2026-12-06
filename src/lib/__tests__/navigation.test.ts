import { describe, it, expect, beforeEach } from "vitest";
import { useStore } from "@/store";

describe("Navigation history", () => {
  beforeEach(() => {
    useStore.setState({
      navigationHistory: [],
      navigationIndex: -1,
      openTabs: [],
      activeTabId: null,
      notes: [],
      noteContent: new Map(),
      loadedNoteIds: new Set(),
    });
  });

  function getState() {
    const s = useStore.getState();
    return {
      navigationHistory: s.navigationHistory,
      navigationIndex: s.navigationIndex,
      openTabs: s.openTabs,
      activeTabId: s.activeTabId,
    };
  }

  describe("navigateToNote", () => {
    it("adds note to history and opens tab", () => {
      useStore.getState().navigateToNote("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md"]);
      expect(s.navigationIndex).toBe(0);
      expect(s.activeTabId).toBe("note-a.md");
      expect(s.openTabs).toContain("note-a.md");
    });

    it("does not duplicate consecutive identical entries", () => {
      useStore.getState().navigateToNote("note-a.md");
      useStore.getState().navigateToNote("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md"]);
      expect(s.navigationIndex).toBe(0);
    });

    it("tracks distinct notes in sequence", () => {
      useStore.getState().navigateToNote("note-a.md");
      useStore.getState().navigateToNote("note-b.md");
      useStore.getState().navigateToNote("note-c.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md", "note-b.md", "note-c.md"]);
      expect(s.navigationIndex).toBe(2);
    });

    it("truncates forward history when navigating after going back", () => {
      useStore.getState().navigateToNote("note-a.md");
      useStore.getState().navigateToNote("note-b.md");
      useStore.getState().navigateToNote("note-c.md");
      useStore.getState().navigateBack();
      useStore.getState().navigateBack();
      const afterBack = getState();
      expect(afterBack.navigationIndex).toBe(0);

      useStore.getState().navigateToNote("note-d.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md", "note-d.md"]);
      expect(s.navigationIndex).toBe(1);
    });
  });

  describe("openTab", () => {
    it("adds note to navigation history", () => {
      useStore.getState().openTab("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md"]);
      expect(s.navigationIndex).toBe(0);
      expect(s.activeTabId).toBe("note-a.md");
    });

    it("does not duplicate consecutive identical entries", () => {
      useStore.getState().openTab("note-a.md");
      useStore.getState().openTab("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md"]);
      expect(s.navigationIndex).toBe(0);
    });

    it("tracks history across different notes", () => {
      useStore.getState().openTab("note-a.md");
      useStore.getState().openTab("note-b.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md", "note-b.md"]);
      expect(s.navigationIndex).toBe(1);
    });
  });

  describe("openTabNew", () => {
    it("adds note to navigation history", () => {
      useStore.getState().openTabNew("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toContain("note-a.md");
      expect(s.activeTabId).toBeTruthy();
    });
  });

  describe("focusTabIfOpen", () => {
    it("adds existing tab to navigation history", () => {
      useStore.getState().openTab("note-a.md");
      useStore.getState().openTab("note-b.md");
      useStore.getState().focusTabIfOpen("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md", "note-b.md", "note-a.md"]);
      expect(s.navigationIndex).toBe(2);
      expect(s.activeTabId).toBe("note-a.md");
    });

    it("does nothing if tab is not open", () => {
      useStore.getState().openTab("note-a.md");
      useStore.getState().focusTabIfOpen("note-z.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md"]);
      expect(s.navigationIndex).toBe(0);
    });
  });

  describe("setActiveTab", () => {
    it("adds note to navigation history", () => {
      useStore.getState().openTab("note-a.md");
      useStore.getState().openTab("note-b.md");
      useStore.getState().setActiveTab("note-a.md");
      const s = getState();
      expect(s.navigationHistory).toEqual(["note-a.md", "note-b.md", "note-a.md"]);
      expect(s.navigationIndex).toBe(2);
    });

    it("handles null", () => {
      useStore.getState().openTab("note-a.md");
      useStore.getState().setActiveTab(null);
      const s = getState();
      expect(s.activeTabId).toBeNull();
    });
  });

  describe("navigateBack / navigateForward", () => {
    it("navigates back and forward correctly", () => {
      useStore.getState().navigateToNote("a.md");
      useStore.getState().navigateToNote("b.md");
      useStore.getState().navigateToNote("c.md");

      useStore.getState().navigateBack();
      expect(getState().activeTabId).toBe("b.md");
      expect(getState().navigationIndex).toBe(1);

      useStore.getState().navigateBack();
      expect(getState().activeTabId).toBe("a.md");
      expect(getState().navigationIndex).toBe(0);

      useStore.getState().navigateForward();
      expect(getState().activeTabId).toBe("b.md");
      expect(getState().navigationIndex).toBe(1);
    });

    it("does nothing at history boundaries", () => {
      useStore.getState().navigateToNote("a.md");
      const before = getState();
      useStore.getState().navigateBack();
      const after = getState();
      expect(after.navigationIndex).toBe(before.navigationIndex);
    });
  });

  describe("canNavigateBack / canNavigateForward", () => {
    it("returns correct values at boundaries", () => {
      useStore.getState().navigateToNote("a.md");
      expect(useStore.getState().canNavigateBack()).toBe(false);
      expect(useStore.getState().canNavigateForward()).toBe(false);

      useStore.getState().navigateToNote("b.md");
      expect(useStore.getState().canNavigateBack()).toBe(true);
      expect(useStore.getState().canNavigateForward()).toBe(false);
    });
  });

  describe("history limits", () => {
    it("caps history at 200 entries", () => {
      for (let i = 0; i < 210; i++) {
        useStore.getState().navigateToNote(`note-${i}.md`);
      }
      const s = getState();
      expect(s.navigationHistory.length).toBeLessThanOrEqual(200);
      expect(s.navigationIndex).toBe(s.navigationHistory.length - 1);
    });
  });

  describe("deleteNote cleans up history", () => {
    it("removes deleted note from history and adjusts index", () => {
      useStore.getState().navigateToNote("a.md");
      useStore.getState().navigateToNote("b.md");
      useStore.getState().navigateToNote("c.md");

      useStore.getState().deleteNote("b.md");
      const s = getState();
      expect(s.navigationHistory).not.toContain("b.md");
    });
  });
});