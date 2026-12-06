import { describe, it, expect } from "vitest";
import { parseFrontmatterProps, serialiseFrontmatterProps } from "../frontmatter";

describe("parseFrontmatterProps", () => {
  it("returns no props and the full body when there is no frontmatter", () => {
    const r = parseFrontmatterProps("# Hello\n\nbody");
    expect(r.hasFrontmatter).toBe(false);
    expect(r.props).toEqual([]);
    expect(r.body).toBe("# Hello\n\nbody");
  });

  it("parses typed scalar properties", () => {
    const { props } = parseFrontmatterProps(
      `---\ntitle: My Note\ncount: 42\ndone: true\ndue: 2026-01-15\n---\nbody`,
    );
    expect(props).toEqual([
      { key: "title", type: "text", value: "My Note" },
      { key: "count", type: "number", value: "42" },
      { key: "done", type: "checkbox", value: "true" },
      { key: "due", type: "date", value: "2026-01-15" },
    ]);
  });

  it("parses inline and block lists", () => {
    const inline = parseFrontmatterProps(`---\ntags: [a, b, c]\n---\nx`);
    expect(inline.props[0]).toEqual({ key: "tags", type: "list", value: ["a", "b", "c"] });
    const block = parseFrontmatterProps(`---\ntags:\n  - a\n  - b\n---\nx`);
    expect(block.props[0]).toEqual({ key: "tags", type: "list", value: ["a", "b"] });
  });

  it("separates body from frontmatter", () => {
    const r = parseFrontmatterProps(`---\ntitle: T\n---\n# Heading\n\ntext`);
    expect(r.body).toBe("# Heading\n\ntext");
  });
});

describe("serialiseFrontmatterProps", () => {
  it("round-trips scalar + list properties", () => {
    const src = `---\ntitle: My Note\ntags: [x, y]\ncount: 3\n---\nbody here`;
    const { props, body } = parseFrontmatterProps(src);
    expect(serialiseFrontmatterProps(props, body)).toBe(src);
  });

  it("drops the frontmatter block entirely when all props are removed", () => {
    expect(serialiseFrontmatterProps([], "just body")).toBe("just body");
  });

  it("quotes values containing a colon", () => {
    const out = serialiseFrontmatterProps([{ key: "url", type: "text", value: "http://x" }], "b");
    expect(out).toContain('url: "http://x"');
  });

  it("serialises checkbox as true/false", () => {
    const out = serialiseFrontmatterProps([{ key: "done", type: "checkbox", value: "true" }], "b");
    expect(out).toContain("done: true");
  });

  it("ignores empty-key entries", () => {
    const out = serialiseFrontmatterProps([{ key: "", type: "text", value: "x" }, { key: "a", type: "text", value: "1" }], "b");
    expect(out).toContain("a: 1");
    expect(out).not.toContain(": x");
  });
});
