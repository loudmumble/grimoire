import { describe, it, expect } from "vitest";
import { toggleTaskAtLine, toggleTaskAtIndex } from "@/lib/taskToggle";

describe("taskToggle", () => {
  it("toggles incomplete and complete tasks at a specific 1-based line number", () => {
    const md = "# Tasks\n\n- [ ] Buy milk\n  - [x] Nested done\n* [ ] Star bullet\n";
    expect(toggleTaskAtLine(md, 3)).toContain("- [x] Buy milk");
    expect(toggleTaskAtLine(md, 4)).toContain("  - [ ] Nested done");
    expect(toggleTaskAtLine(md, 5)).toContain("* [x] Star bullet");
    expect(toggleTaskAtLine(md, 1)).toBeNull();
  });

  it("toggles by 0-based task index while skipping frontmatter and fenced code blocks", () => {
    const md = [
      "---",
      "title: Test",
      "---",
      "",
      "```md",
      "- [ ] Not a real task",
      "```",
      "",
      "- [ ] First real task",
      "- [x] Second real task",
    ].join("\n");

    const toggled0 = toggleTaskAtIndex(md, 0);
    expect(toggled0).toContain("- [ ] Not a real task");
    expect(toggled0).toContain("- [x] First real task");
    expect(toggled0).toContain("- [x] Second real task");

    const toggled1 = toggleTaskAtIndex(md, 1);
    expect(toggled1).toContain("- [ ] First real task");
    expect(toggled1).toContain("- [ ] Second real task");
  });

  it("counts and toggles ordered-list and blockquoted tasks consistently", () => {
    const md = [
      "1. [ ] Ordered task",
      "",
      "> - [ ] Quoted task",
      "- [ ] Bullet task",
    ].join("\n");

    expect(toggleTaskAtIndex(md, 0)).toContain("1. [x] Ordered task");
    expect(toggleTaskAtIndex(md, 1)).toContain("> - [x] Quoted task");
    expect(toggleTaskAtIndex(md, 2)).toContain("- [x] Bullet task");
  });

  it("refuses to toggle when expected text or done state no longer matches", () => {
    const md = "- [ ] Buy milk\n- [x] Walk dog\n";
    expect(toggleTaskAtLine(md, 1, { text: "Buy milk", done: false })).toContain("- [x] Buy milk");
    expect(toggleTaskAtLine(md, 1, { text: "Different task", done: false })).toBeNull();
    expect(toggleTaskAtLine(md, 1, { text: "Buy milk", done: true })).toBeNull();
  });
});
