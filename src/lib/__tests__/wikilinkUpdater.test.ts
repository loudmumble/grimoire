import { describe, it, expect } from "vitest";
import { updateWikilinks } from "../wikilinkUpdater";
import type { Note } from "@/store";

function makeNote(overrides: Partial<Note> & { id: string; content: string }): Note {
  return {
    title: overrides.id.replace(/\.md$/, ""),
    path: overrides.id,
    tags: [],
    createdAt: 0,
    updatedAt: 0,
    wordCount: 0,
    ...overrides,
  };
}

describe("updateWikilinks", () => {
  it("updates [[title]] wikilinks in other notes", () => {
    const notes = [
      makeNote({ id: "old-name.md", title: "Old Name", content: "# Old Name" }),
      makeNote({ id: "other.md", title: "Other", content: "See [[Old Name]] for details." }),
    ];
    const result = updateWikilinks(notes, "Old Name", "old-name.md", "New Name", "new-name.md");
    expect(result).toHaveLength(1);
    expect(result[0].noteId).toBe("other.md");
    expect(result[0].newContent).toBe("See [[New Name]] for details.");
  });

  it("updates [[title|alias]] preserving the alias", () => {
    const notes = [
      makeNote({ id: "old-name.md", title: "Old Name", content: "# Old" }),
      makeNote({ id: "ref.md", title: "Ref", content: "Check [[Old Name|my alias]] here." }),
    ];
    const result = updateWikilinks(notes, "Old Name", "old-name.md", "New Name", "new-name.md");
    expect(result).toHaveLength(1);
    expect(result[0].newContent).toBe("Check [[New Name|my alias]] here.");
  });

  it("updates [[path]] wikilinks without extension", () => {
    const notes = [
      makeNote({ id: "folder/old-name.md", title: "Old Name", content: "# Old" }),
      makeNote({ id: "ref.md", title: "Ref", content: "Link: [[folder/old-name]]" }),
    ];
    const result = updateWikilinks(notes, "Old Name", "folder/old-name.md", "New Name", "folder/new-name.md");
    expect(result).toHaveLength(1);
    expect(result[0].newContent).toBe("Link: [[folder/new-name]]");
  });

  it("does not modify the renamed note itself", () => {
    const notes = [
      makeNote({ id: "old-name.md", title: "Old Name", content: "Self-ref: [[Old Name]]" }),
      makeNote({ id: "other.md", title: "Other", content: "No links here." }),
    ];
    const result = updateWikilinks(notes, "Old Name", "old-name.md", "New Name", "new-name.md");
    expect(result).toHaveLength(0);
  });

  it("does not modify notes without matching wikilinks", () => {
    const notes = [
      makeNote({ id: "old-name.md", title: "Old Name", content: "# Old" }),
      makeNote({ id: "unrelated.md", title: "Unrelated", content: "Nothing to see [[here]]." }),
    ];
    const result = updateWikilinks(notes, "Old Name", "old-name.md", "New Name", "new-name.md");
    expect(result).toHaveLength(0);
  });

  it("updates multiple wikilinks in the same note", () => {
    const notes = [
      makeNote({ id: "old.md", title: "Old", content: "# Old" }),
      makeNote({ id: "ref.md", title: "Ref", content: "First [[Old]], then [[Old|alias]], done." }),
    ];
    const result = updateWikilinks(notes, "Old", "old.md", "New", "new.md");
    expect(result).toHaveLength(1);
    expect(result[0].newContent).toBe("First [[New]], then [[New|alias]], done.");
  });

  it("handles special regex characters in titles", () => {
    const notes = [
      makeNote({ id: "c++.md", title: "C++", content: "# C++" }),
      makeNote({ id: "ref.md", title: "Ref", content: "Learn [[C++]] programming." }),
    ];
    const result = updateWikilinks(notes, "C++", "c++.md", "CPP", "cpp.md");
    expect(result).toHaveLength(1);
    expect(result[0].newContent).toBe("Learn [[CPP]] programming.");
  });
});

// Regression for P0-4: rename must rewrite every link form that resolves to the
// renamed note, not just bare [[Title]] / [[Title|alias]].
describe("updateWikilinks — heading, block, embed and case variants", () => {
  const base = () => makeNote({ id: "Old Note.md", title: "Old Note", content: "# Old" });

  it("keeps #heading and ^block suffixes", () => {
    const notes = [base(), makeNote({ id: "a.md", content: "[[Old Note#Intro]] and [[Old Note^abc123]] and [[Old Note#Intro|see intro]]" })];
    const [r] = updateWikilinks(notes, "Old Note", "Old Note.md", "New Note", "New Note.md");
    expect(r.newContent).toBe("[[New Note#Intro]] and [[New Note^abc123]] and [[New Note#Intro|see intro]]");
  });

  it("rewrites embeds and case-insensitive references", () => {
    const notes = [base(), makeNote({ id: "a.md", content: "![[Old Note]] and [[old note]]" })];
    const [r] = updateWikilinks(notes, "Old Note", "Old Note.md", "New Note", "New Note.md");
    expect(r.newContent).toBe("![[New Note]] and [[New Note]]");
  });

  it("does not touch links to a different note that shares a prefix", () => {
    const notes = [base(), makeNote({ id: "a.md", content: "[[Old Note Extended]] stays" })];
    expect(updateWikilinks(notes, "Old Note", "Old Note.md", "New Note", "New Note.md")).toHaveLength(0);
  });
});
