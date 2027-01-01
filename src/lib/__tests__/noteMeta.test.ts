import { describe, it, expect } from "vitest";
import { extractNoteMeta } from "@/lib/noteMeta";
import { extractNoteMeta as extractNoteMetaElectron } from "../../../electron/ipc/noteMeta";

const SAMPLE = [
  "---",
  "title: Project X",
  "status: In-Progress",
  "tags: [work, \"urgent\"]",
  "aliases:",
  "  - PX",
  "  - Proj X",
  "---",
  "# Project X",
  "",
  "Links: [[Alpha]], [[Beta#Goals|goals]], ![[Diagram.png]] and [[Alpha]] again, [[Gamma^b1]].",
  "- [ ] write spec #planning",
  "- [x] kickoff",
  "  * [ ] nested task",
  "```",
  "- [ ] not a task #nottag [[NotALink]]",
  "```",
].join("\n");

describe("extractNoteMeta", () => {
  const m = extractNoteMeta(SAMPLE);

  it("parses frontmatter scalars, inline lists and block lists", () => {
    expect(m.frontmatter.title).toBe("Project X");
    expect(m.frontmatter.aliases).toBe("PX, Proj X");
    expect(m.status).toBe("in-progress");
  });

  it("collects frontmatter and inline tags, skipping code blocks", () => {
    expect(m.tags.join(",")).toBe("work,urgent,planning");
  });

  it("collects tasks with real line numbers, skipping code blocks", () => {
    expect(m.tasks.length).toBe(3);
    expect(m.tasks[0].text).toBe("write spec #planning");
    expect(m.tasks[0].done).toBe(false);
    expect(m.tasks[0].line).toBe(11);
    expect(m.tasks[1].done).toBe(true);
  });

  it("collects unique link targets without heading/block/alias", () => {
    expect(m.links.join(",")).toBe("Alpha,Beta,Diagram.png,Gamma");
  });

  it("builds a body snippet without frontmatter", () => {
    expect(m.snippet.startsWith("# Project X Links:")).toBe(true);
  });

  it("handles CRLF files", () => {
    const crlf = extractNoteMeta(SAMPLE.replace(/\n/g, "\r\n"));
    expect(crlf.status).toBe("in-progress");
    expect(crlf.tags.join(",")).toBe("work,urgent,planning");
    expect(crlf.tasks.length).toBe(3);
  });

  it("returns empty metadata for empty notes", () => {
    const e = extractNoteMeta("");
    expect(e.tags.length).toBe(0);
    expect(e.tasks.length).toBe(0);
    expect(e.status).toBe(null);
  });
  it("extracts local Markdown links while ignoring external URLs, anchors, and images", () => {
    const md = [
      "See [Spec](docs/Spec.md#section \"Title\"), [Spaced](<My Note.md>), and [Rel](../Other%20Note.md).",
      "Skip ![Pic](img.png), [Web](https://example.com), [Anchor](#top), and [[Wiki]].",
      "```",
      "[InCode](skip.md)",
      "```",
    ].join("\n");
    expect(extractNoteMeta(md).links).toEqual(["docs/Spec.md", "My Note.md", "../Other%20Note.md", "Wiki"]);
    expect(extractNoteMetaElectron(md).links).toEqual(["docs/Spec.md", "My Note.md", "../Other%20Note.md", "Wiki"]);
  });
});

// The Electron main process keeps its own copy (it can't import from src/).
describe("electron/ipc/noteMeta.ts stays identical to src/lib/noteMeta.ts", () => {
  for (const sample of [SAMPLE, SAMPLE.replace(/\n/g, "\r\n"), "", "no frontmatter #tag [[Link]] [Doc](a/b.md)"]) {
    it(`same output for a ${sample.length}-char sample`, () => {
      expect(JSON.stringify(extractNoteMetaElectron(sample))).toBe(JSON.stringify(extractNoteMeta(sample)));
    });
  }
});
