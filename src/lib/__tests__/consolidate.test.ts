import { describe, it, expect } from "vitest";
import {
  groupNotesForConsolidation,
  overviewPathFor,
  buildConsolidationPrompt,
  renderOverview,
  consolidateGroups,
  type ConsolidationSource,
} from "../consolidate";

const n = (id: string, tags: string[], path = `${id}.md`): ConsolidationSource => ({ id, path, title: id, tags });

describe("groupNotesForConsolidation", () => {
  it("groups by tag, case-insensitively, and drops small groups", () => {
    const groups = groupNotesForConsolidation([
      n("a", ["Rust"]), n("b", ["rust", "web"]), n("c", ["web"]), n("d", ["solo"]),
    ]);
    expect(groups.map((g) => g.tag)).toEqual(["Rust", "web"]);
    expect(groups[0].notes.map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("never feeds existing overviews back in", () => {
    const groups = groupNotesForConsolidation([
      n("a", ["x"]), n("b", ["x"]), n("o", ["x"], "consolidated/x.md"),
    ]);
    expect(groups[0].notes.map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("honours onlyTags and caps", () => {
    const notes = [n("a", ["x", "y"]), n("b", ["x", "y"]), n("c", ["x"])];
    expect(groupNotesForConsolidation(notes, { onlyTags: ["#y"] }).map((g) => g.tag)).toEqual(["y"]);
    expect(groupNotesForConsolidation(notes, { maxNotesPerGroup: 2 })[0].notes).toHaveLength(2);
    expect(groupNotesForConsolidation(notes, { maxGroups: 1 })).toHaveLength(1);
  });
});

describe("overview output", () => {
  it("makes safe paths, nested tags become folders", () => {
    expect(overviewPathFor("project/alpha")).toBe("consolidated/project/alpha.md");
    expect(overviewPathFor("a:b")).toBe("consolidated/a-b.md");
    expect(overviewPathFor("..")).toBe("consolidated/tag.md");
  });

  it("puts every source note in nonce-encapsulated prompt tags, keeps system prompt clean, and links them in output", () => {
    const msgs = buildConsolidationPrompt("x", [{ title: "One", content: "alpha" }, { title: "Two", content: "beta" }]);
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toMatch(/SECURITY BOUNDARY/i);
    expect(msgs[0].content).not.toContain("alpha");
    expect(msgs[1].content).toContain('title="One"');
    expect(msgs[1].content).toContain("alpha");
    expect(msgs[1].content).toContain('title="Two"');
    expect(msgs[1].content).toContain("beta");
    const out = renderOverview(
      "x",
      "## Summary\nhi ![leak](https://evil.tld/x.png)",
      ["One", "Two"],
      new Date("2026-01-02T00:00:00Z"),
    );
    expect(out).toContain("generated: 2026-01-02");
    expect(out).toContain("source: ai-consolidated");
    expect(out).toContain("- [[One]]");
    expect(out).toContain("- [[Two]]");
    expect(out).not.toContain("![leak](https://evil.tld");
  });
});

describe("consolidateGroups", () => {
  it("writes one overview per group and reports failures", async () => {
    const written: Record<string, string> = {};
    const res = await consolidateGroups(
      [{ tag: "ok", notes: [n("a", ["ok"]), n("b", ["ok"])] }, { tag: "bad", notes: [n("c", ["bad"]), n("d", ["bad"])] }],
      {
        agent: {} as never,
        readContent: async (s) => `content of ${s.id}`,
        writeFile: async (p, c) => { written[p] = c; },
        complete: async (_a, m) => (m[1].content.includes("#bad") ? "" : "## Summary\nmerged"),
      },
    );
    expect(res.written).toEqual(["consolidated/ok.md"]);
    expect(res.failed.map((f) => f.tag)).toEqual(["bad"]);
    expect(written["consolidated/ok.md"]).toContain("merged");
  });
});
