import { describe, it, expect } from "vitest";
import {
  isUntitledNotePath,
  extractTitleFromHeading,
  buildUniqueRenamedPath,
  replaceUntitledHeading,
  ancestorFolderPaths,
  shouldKeepNoteUnfiltered,
} from "@/lib/noteTitleSync";

describe("isUntitledNotePath", () => {
  it("matches Untitled.md and Untitled-N.md in root or subfolders", () => {
    expect(isUntitledNotePath("Untitled.md")).toBe(true);
    expect(isUntitledNotePath("Untitled-2.md")).toBe(true);
    expect(isUntitledNotePath("projects/2026/Untitled.md")).toBe(true);
    expect(isUntitledNotePath("projects/untitled-12.MD")).toBe(true);
  });

  it("rejects named notes and non-markdown files", () => {
    expect(isUntitledNotePath("Meeting Notes.md")).toBe(false);
    expect(isUntitledNotePath("My Untitled Thoughts.md")).toBe(false);
    expect(isUntitledNotePath("Untitled.canvas")).toBe(false);
    expect(isUntitledNotePath("Untitled.excalidraw")).toBe(false);
    expect(isUntitledNotePath("")).toBe(false);
  });
});

describe("extractTitleFromHeading", () => {
  it("extracts title from a simple level-1 heading", () => {
    expect(extractTitleFromHeading("# Project Roadmap\n\nDetails here")).toBe("Project Roadmap");
    expect(extractTitleFromHeading("# Project Roadmap")).toBe("Project Roadmap");
  });

  it("skips YAML frontmatter and leading blank lines", () => {
    const content = "---\ntags: [work]\n---\n\n\n# Weekly Sync\n\nNotes";
    expect(extractTitleFromHeading(content)).toBe("Weekly Sync");
  });

  it("handles CRLF line endings and optional closing hashes", () => {
    expect(extractTitleFromHeading("---\r\na: 1\r\n---\r\n# Quarterly Plan ###\r\nBody")).toBe("Quarterly Plan");
  });

  it("sanitizes filesystem-unsafe characters", () => {
    expect(extractTitleFromHeading("# Q1/Q2: Goals & \"Targets\"?")).toBe("Q1-Q2 Goals & Targets");
    expect(extractTitleFromHeading("# Trailing dots...")).toBe("Trailing dots");
  });

  it("returns null for default Untitled headings, subheadings, or plain text", () => {
    expect(extractTitleFromHeading("# Untitled\n\n")).toBeNull();
    expect(extractTitleFromHeading("# untitled-2\n\nBody")).toBeNull();
    expect(extractTitleFromHeading("## Not an H1\n\nBody")).toBeNull();
    expect(extractTitleFromHeading("Plain paragraph\n# Later heading")).toBeNull();
    expect(extractTitleFromHeading("# ???\n\n")).toBeNull();
    expect(extractTitleFromHeading("")).toBeNull();
  });
});

describe("buildUniqueRenamedPath", () => {
  it("preserves parent folder and extension when no collision exists", () => {
    expect(buildUniqueRenamedPath("notes/Untitled.md", "Pasta Carbonara", ["notes/Pesto.md"]))
      .toEqual({ path: "notes/Pasta Carbonara.md", title: "Pasta Carbonara" });
  });

  it("appends an incrementing number on case-insensitive collision", () => {
    const existing = ["notes/Untitled.md", "notes/pasta carbonara.md", "notes/Pasta Carbonara 2.md"];
    expect(buildUniqueRenamedPath("notes/Untitled.md", "Pasta Carbonara", existing))
      .toEqual({ path: "notes/Pasta Carbonara 3.md", title: "Pasta Carbonara 3" });
  });

  it("ignores the note's own current path when checking collisions", () => {
    expect(buildUniqueRenamedPath("notes/Demo.md", "Demo", ["notes/Demo.md"]))
      .toEqual({ path: "notes/Demo.md", title: "Demo" });
  });
});

describe("replaceUntitledHeading", () => {
  it("updates # Untitled to the new title while keeping body and line endings", () => {
    expect(replaceUntitledHeading("# Untitled\n\nBody text\n", "My Note"))
      .toBe("# My Note\n\nBody text\n");
    expect(replaceUntitledHeading("# Untitled\r\n\r\nBody", "My Note"))
      .toBe("# My Note\r\n\r\nBody");
  });

  it("preserves YAML frontmatter before # Untitled", () => {
    const doc = "---\nstatus: draft\n---\n\n# Untitled\n\nHello";
    expect(replaceUntitledHeading(doc, "Design Doc"))
      .toBe("---\nstatus: draft\n---\n\n# Design Doc\n\nHello");
  });

  it("does not overwrite a heading the user already customized", () => {
    expect(replaceUntitledHeading("# Custom Heading\n\nBody", "Other Name")).toBeNull();
    expect(replaceUntitledHeading("No heading here", "Other Name")).toBeNull();
    expect(replaceUntitledHeading("# Untitled\n\n", "Untitled")).toBeNull();
  });
});

describe("ancestorFolderPaths", () => {
  it("expands nested folders and strips trailing slashes", () => {
    expect(ancestorFolderPaths("a/b/c/")).toEqual(["a", "a/b", "a/b/c"]);
    expect(ancestorFolderPaths("a/b/Untitled.md", true)).toEqual(["a", "a/b"]);
    expect(ancestorFolderPaths("Untitled.md", true)).toEqual([]);
    expect(ancestorFolderPaths("")).toEqual([]);
  });
});

describe("shouldKeepNoteUnfiltered", () => {
  it("keeps the pending-rename note unfiltered regardless of its title", () => {
    expect(shouldKeepNoteUnfiltered({ id: "dir/1700000.md", path: "dir/1700000.md" }, "dir/1700000.md", null)).toBe(true);
  });

  it("keeps the active Untitled note unfiltered until its filename is set", () => {
    expect(shouldKeepNoteUnfiltered({ id: "dir/Untitled.md", path: "dir/Untitled.md" }, null, "dir/Untitled.md")).toBe(true);
    expect(shouldKeepNoteUnfiltered({ id: "dir/Untitled-2.md", path: "dir/Untitled-2.md" }, null, "dir/Untitled-2.md")).toBe(true);
  });

  it("does not exempt renamed notes or inactive Untitled notes once pending rename clears", () => {
    expect(shouldKeepNoteUnfiltered({ id: "dir/My Note.md", path: "dir/My Note.md" }, null, "dir/My Note.md")).toBe(false);
    expect(shouldKeepNoteUnfiltered({ id: "dir/Untitled.md", path: "dir/Untitled.md" }, null, "dir/Other.md")).toBe(false);
  });
});
