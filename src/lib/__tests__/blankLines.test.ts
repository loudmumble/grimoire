import { describe, it, expect } from "vitest";
import { materializeBlankLines, grimoireFlowJoin } from "@/components/editor/blankLinePlugin";
import { cleanContent } from "@/lib/cleanContent";
import type { Node as MdastNode, Parent as MdastParent } from "unist";

function block(type: string, startLine: number, endLine: number): MdastNode {
  return {
    type,
    position: {
      start: { line: startLine, column: 1 },
      end: { line: endLine, column: 1 },
    },
  } as MdastNode;
}

function rootOf(...children: MdastNode[]): MdastParent {
  return { type: "root", children } as MdastParent;
}

const types = (root: MdastParent) => root.children.map((c) => c.type);

describe("materializeBlankLines", () => {
  it("leaves single-blank-line separation untouched", () => {
    // "a\n\nb" — a ends line 1, b starts line 3
    const root = rootOf(block("paragraph", 1, 1), block("paragraph", 3, 3));
    materializeBlankLines(root);
    expect(types(root)).toEqual(["paragraph", "paragraph"]);
  });

  it("inserts one empty paragraph per extra blank line", () => {
    // "a\n\n\nb" — two blank lines → one extra
    const root = rootOf(block("paragraph", 1, 1), block("paragraph", 4, 4));
    materializeBlankLines(root);
    expect(types(root)).toEqual(["paragraph", "paragraph", "paragraph"]);
    expect((root.children[1] as MdastParent).children).toEqual([]);

    // "a\n\n\n\nb" — three blank lines → two extra
    const root2 = rootOf(block("paragraph", 1, 1), block("paragraph", 5, 5));
    materializeBlankLines(root2);
    expect(types(root2)).toEqual(["paragraph", "paragraph", "paragraph", "paragraph"]);
  });

  it("handles multi-line blocks (code fences, lists) by their end line", () => {
    // fence spans lines 1-3, next para at line 6 → one extra blank line
    const root = rootOf(block("code", 1, 3), block("paragraph", 6, 6));
    materializeBlankLines(root);
    expect(types(root)).toEqual(["code", "paragraph", "paragraph"]);
  });

  it("skips pairs without position info", () => {
    const root = rootOf({ type: "paragraph", children: [] } as MdastNode, block("paragraph", 9, 9));
    materializeBlankLines(root);
    expect(types(root)).toEqual(["paragraph", "paragraph"]);
  });
});

describe("grimoireFlowJoin", () => {
  const emptyPara = { type: "paragraph", children: [] };
  const para = { type: "paragraph", children: [{ type: "text", value: "x" }] };
  const join = grimoireFlowJoin as (l: unknown, r: unknown, p: unknown) => number | undefined;

  it("joins an empty paragraph to the next block with a single newline", () => {
    // '\n\n' before + '\n' after ⇒ 1 empty paragraph ⇔ 1 extra blank line
    expect(join(emptyPara, para, { type: "root", children: [] })).toBe(0);
  });

  it("treats milkdown's empty-text-child paragraph as empty", () => {
    // Milkdown serializes an empty PM paragraph as { children: [{ text: "" }] }
    // — the original length-0 check missed it and gaps doubled every save.
    const milkdownEmpty = { type: "paragraph", children: [{ type: "text", value: "" }] };
    expect(join(milkdownEmpty, para, { type: "root", children: [] })).toBe(0);
  });

  it("keeps tight lists tight despite milkdown's string spread", () => {
    // Upstream bug: parsed lists carry spread "false" (string) which is
    // truthy and previously fell through to the loose-list default '\n\n'.
    const item = { type: "listItem" };
    expect(join(item, item, { type: "list", spread: "false", children: [] })).toBe(0);
  });

  it("keeps genuinely loose lists loose", () => {
    const item = { type: "listItem" };
    expect(join(item, item, { type: "list", spread: "true", children: [] })).toBe(1);
  });

  it("keeps typed/Tab-indented items tight (boolean schema default)", () => {
    // list_item schema default is spread: true (boolean) — freshly typed
    // items must not gain blank lines before nested lists.
    const nestedList = { type: "list", children: [] };
    expect(join(para, nestedList, { type: "listItem", spread: true, children: [] })).toBe(0);
  });

  it("never merges adjacent paragraphs inside a list item", () => {
    expect(join(para, para, { type: "listItem", spread: true, children: [] })).toBeUndefined();
  });

  it("defers to defaults elsewhere", () => {
    expect(join(para, para, { type: "root", children: [] })).toBeUndefined();
  });
});

describe("cleanContent — empty paragraph round-trip", () => {
  // Milkdown serializes an empty paragraph as a solo "<br />" line.
  // cleanContent must remove the line WITH its newline: one empty paragraph
  // ⇔ exactly one extra blank line, which materializeBlankLines maps back
  // 1:1 on the next parse. (Converting to '\n' left an extra newline that
  // compounded every save.)
  it("maps one solo <br /> line to one extra blank line", () => {
    expect(cleanContent("a\n\n<br />\n\nb\n")).toBe("a\n\n\nb\n");
  });

  it("maps k solo <br /> lines to k extra blank lines", () => {
    expect(cleanContent("a\n\n<br />\n\n<br />\n\nb\n")).toBe("a\n\n\n\nb\n");
  });

  it("keeps an inline <br> the user wrote inside a paragraph", () => {
    // The editor writes its own line breaks as newlines, never as <br />.
    expect(cleanContent("foo<br />bar\n")).toBe("foo<br />bar\n");
  });

  it("drops a trailing solo <br /> at doc end (trailing collapse)", () => {
    expect(cleanContent("a\n\n<br />")).toBe("a\n");
  });
});
