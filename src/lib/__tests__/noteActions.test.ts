import { describe, it, expect, vi } from "vitest";

vi.mock("@/components/ui/AppDialog", () => ({ appPrompt: vi.fn(), appConfirm: vi.fn(), appAlert: vi.fn() }));
vi.mock("@/components/ui/FolderPicker", () => ({ openFolderPicker: vi.fn() }));
vi.mock("@/components/ui/VersionHistory", () => ({ openVersionHistory: vi.fn() }));
vi.mock("@/lib/bridge", () => ({ getBridge: () => ({ isMobile: false }), invoke: vi.fn(), WebviewWindow: vi.fn() }));
vi.mock("@/lib/vault", () => ({ deleteNoteFile: vi.fn(), writeNote: vi.fn() }));
vi.mock("@/lib/liveContent", () => ({ renameNoteAndLinks: vi.fn(), getLiveNoteContent: vi.fn(), applyNoteContentChange: vi.fn() }));
vi.mock("@/store", () => ({ useStore: { getState: () => ({}) } }));

import {
  grimoireUrl, absoluteNotePath, resolveLinkTarget, tabsToCloseForOthers, tabsToCloseToRight,
  tabsToCloseAll, addFrontmatterProperty, yamlScalar, deleteConfirmMessage, nextUntitledPath,
} from "@/lib/noteActions";
import { linkAtOffset, wikilinkNoteTarget } from "@/lib/linkAtOffset";
import type { Note } from "@/store";

const n = (path: string, title = path.replace(/\.md$/, "").split("/").pop()!): Note =>
  ({ id: path, path, title, content: "", tags: [], createdAt: 0, updatedAt: 0, wordCount: 0 }) as Note;

describe("path helpers", () => {
  it("builds a Grimoire URL without the .md extension", () => {
    expect(grimoireUrl("My Vault", "dir/Note one.md")).toBe("grimoire://open?vault=My%20Vault&file=dir%2FNote%20one");
  });
  it("NEGATIVE: keeps non-Markdown extensions in the URL", () => {
    expect(grimoireUrl("V", "a.pdf")).toContain("file=a.pdf");
  });
  it("joins vault and note paths without doubling slashes", () => {
    expect(absoluteNotePath("/home/me/vault/", "a/b.md")).toBe("/home/me/vault/a/b.md");
    expect(absoluteNotePath(null, "a/b.md")).toBe("a/b.md");
  });
});

describe("resolveLinkTarget", () => {
  const notes = [n("Projects/Alpha.md"), n("beta.md")];
  it("matches by title, path or path without .md, case-insensitively", () => {
    expect(resolveLinkTarget(notes, "alpha")?.id).toBe("Projects/Alpha.md");
    expect(resolveLinkTarget(notes, "Projects/Alpha")?.id).toBe("Projects/Alpha.md");
    expect(resolveLinkTarget(notes, "BETA.md")?.id).toBe("beta.md");
  });
  it("NEGATIVE: unknown or blank targets resolve to nothing", () => {
    expect(resolveLinkTarget(notes, "gamma")).toBeUndefined();
    expect(resolveLinkTarget(notes, "   ")).toBeUndefined();
  });
});

describe("tab close sets", () => {
  const tabs = ["a", "b", "c", "d"];
  it("Close others keeps the clicked tab and pinned tabs", () => {
    expect(tabsToCloseForOthers(tabs, ["d"], "b")).toEqual(["a", "c"]);
  });
  it("Close tabs to the right closes only tabs after it, never pinned ones", () => {
    expect(tabsToCloseToRight(tabs, ["d"], "b")).toEqual(["c"]);
    expect(tabsToCloseToRight(tabs, [], "d")).toEqual([]);
  });
  it("NEGATIVE: Close tabs to the right on an unknown tab closes nothing", () => {
    expect(tabsToCloseToRight(tabs, [], "zzz")).toEqual([]);
  });
  it("Close all keeps pinned tabs", () => {
    expect(tabsToCloseAll(tabs, ["a", "c"])).toEqual(["b", "d"]);
  });
});

describe("addFrontmatterProperty", () => {
  it("adds to existing frontmatter", () => {
    expect(addFrontmatterProperty("---\ntitle: x\n---\nbody", "status", "done")).toBe("---\ntitle: x\nstatus: done\n---\nbody");
  });
  it("creates frontmatter when there is none", () => {
    expect(addFrontmatterProperty("body", "k", "v")).toBe("---\nk: v\n---\n\nbody");
  });
  it("fills empty frontmatter instead of adding a second block", () => {
    expect(addFrontmatterProperty("---\n---\nbody", "k", "v")).toBe("---\nk: v\n---\nbody");
  });
  it("NEGATIVE: a horizontal rule in the body is not taken as the closing ---", () => {
    expect(addFrontmatterProperty("---\na: 1\n---\ntext\n\n---\nmore", "b", "2"))
      .toBe("---\na: 1\nb: 2\n---\ntext\n\n---\nmore");
  });
  it("quotes values YAML would misread", () => {
    expect(yamlScalar("#project")).toBe('"#project"');
    expect(yamlScalar("a: b")).toBe('"a: b"');
    expect(yamlScalar("yes")).toBe('"yes"');
    expect(yamlScalar("")).toBe('""');
    expect(addFrontmatterProperty("body", "tag", "#x")).toBe('---\ntag: "#x"\n---\n\nbody');
  });
  it("NEGATIVE: leaves ordinary values unquoted", () => {
    expect(yamlScalar("done")).toBe("done");
    expect(yamlScalar("Jane Doe")).toBe("Jane Doe");
    expect(yamlScalar("http://x.test/a")).toBe("http://x.test/a");
  });
  it("NEGATIVE: never drops the note body", () => {
    expect(addFrontmatterProperty("---\na: 1\n---\n# H\n\ntext", "b", "2")).toContain("# H\n\ntext");
  });
});

describe("deleteConfirmMessage", () => {
  it("desktop says trash (it is restorable)", () => {
    expect(deleteConfirmMessage(n("a.md"), false)).toMatch(/trash/i);
  });
  it("NEGATIVE: desktop does not claim the delete is permanent", () => {
    expect(deleteConfirmMessage(n("a.md"), false)).not.toMatch(/cannot be undone/i);
  });
  it("mobile warns that delete is permanent", () => {
    expect(deleteConfirmMessage(n("a.md"), true)).toMatch(/cannot be undone/i);
  });
});

describe("nextUntitledPath", () => {
  it("picks the first free name in the folder", () => {
    expect(nextUntitledPath(["f/Untitled.canvas", "f/untitled-2.canvas"], "f", "canvas")).toBe("f/Untitled-3.canvas");
    expect(nextUntitledPath([], "", "canvas")).toBe("Untitled.canvas");
  });
});

describe("linkAtOffset (Source and Vim mode)", () => {
  const line = "See [[Alpha#Intro|the intro]] and [site](https://a.test/x) or https://b.test/y.";
  it("finds a wikilink under the cursor, without heading or alias", () => {
    expect(linkAtOffset(line, line.indexOf("Alpha"))).toEqual({ kind: "wikilink", target: "Alpha", raw: "Alpha#Intro" });
  });
  it("finds a Markdown link URL and a bare URL", () => {
    expect(linkAtOffset(line, line.indexOf("site"))).toEqual({ kind: "url", url: "https://a.test/x" });
    expect(linkAtOffset(line, line.indexOf("b.test"))).toEqual({ kind: "url", url: "https://b.test/y" });
  });
  it("NEGATIVE: plain text is not a link", () => {
    expect(linkAtOffset(line, 1)).toBeNull();
    expect(linkAtOffset(line, line.indexOf(" and ") + 2)).toBeNull();
  });
  it("wikilinkNoteTarget strips alias, heading and block refs", () => {
    expect(wikilinkNoteTarget("Note^abc")).toBe("Note");
    expect(wikilinkNoteTarget(" Note|Alias ")).toBe("Note");
  });
});
