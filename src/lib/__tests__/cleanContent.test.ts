import { describe, it, expect } from "vitest";
import { cleanContent } from "../cleanContent";

describe("cleanContent", () => {
  it("preserves generics, #include, JSX, and <br> inside fenced code blocks", () => {
    const input = [
      "# Code",
      "",
      "```ts",
      "const m: Map<string, number> = new Map();",
      "const el = <div className=\"a\"><br /></div>;",
      "```",
      "",
      "```cpp",
      "#include <iostream>",
      "```",
      "",
    ].join("\n");
    expect(cleanContent(input)).toBe(input);
  });

  it("preserves inline code spans containing angle brackets and backslashes", () => {
    const input = "Use `Array<string>` and `\\*literal\\*` and `<div>`.\n";
    expect(cleanContent(input)).toBe(input);
  });

  it("preserves prose comparisons with < and >", () => {
    const input = "When a < b && c > d the loop stops.\n";
    expect(cleanContent(input)).toBe(input);
  });

  it("keeps HTML the user wrote", () => {
    const input = "H<sub>2</sub>O <u>under</u> <span style=\"color:red\">red</span> <mark>m</mark>\n\n<div align=\"center\">hi</div>\n";
    expect(cleanContent(input)).toBe(input);
  });

  it("keeps <br> inside table cells and drops only the empty-paragraph marker", () => {
    expect(cleanContent("| a | b |\n| - | - |\n| x<br>y | <br /> |\n\n<br />\n\nend\n"))
      .toBe("| a | b |\n| --- | --- |\n| x<br>y |  |\n\n\nend\n");
  });

  it("does not eat comparisons that look like tags", () => {
    expect(cleanContent("a\\<b && c>d x < y\n")).toBe("a<b && c>d x < y\n");
    expect(cleanContent("literal \\<b>tag\\</b>\n")).toBe("literal \\<b>tag\\</b>\n");
  });

  it("never touches math", () => {
    const input = "inline $a \\! c \\_ d$ end\n\n$$\n\\{x\\_1 \\! y\\}  \n$$\n";
    expect(cleanContent(input)).toBe(input);
  });

  it("never touches frontmatter", () => {
    const input = "---\ntitle: \"\\* <b>x</b>\"\nre: '\\[x\\]'\n---\n\nX\n";
    expect(cleanContent(input)).toBe(input);
  });

  it("protects long, tilde and nested fences, including trailing spaces", () => {
    const input = "````md\n```js\na \\* b <br> c   \n```\n\\[x\\] <b>k</b>\n````\n\n~~~\nraw \\_ x\n~~~\n\n- item\n\n  ```js\n  a \\_ b  \n  ```\n";
    expect(cleanContent(input)).toBe(input);
  });

  it("keeps an escape only where removing it would create formatting", () => {
    expect(cleanContent("literal \\*stars\\* and \\_under\\_ \\~\\~s\\~\\~\n")).toBe("literal \\*stars\\* and \\_under\\_ \\~\\~s\\~\\~\n");
    expect(cleanContent("5 \\* 3 \\* 2 snake\\_case\\_name 2\\*3 \\~5\n")).toBe("5 * 3 * 2 snake_case_name 2*3 ~5\n");
    expect(cleanContent("**b** and \\*c\n")).toBe("**b** and *c\n");
  });

  it("unescapes a line-leading #tag but not a heading or list", () => {
    expect(cleanContent("\\#tag one\n\n\\# not heading\n\n\\- not list\n\n\\-5 deg\n"))
      .toBe("#tag one\n\n\\# not heading\n\n\\- not list\n\n-5 deg\n");
  });

  it("writes bare URLs and ampersands the way they were typed", () => {
    expect(cleanContent("see <https://x.com/a_b> and [q](https://x.com?a=1\\&b=2) AT\\&T \\&amp;\n"))
      .toBe("see https://x.com/a_b and [q](https://x.com?a=1&b=2) AT&T \\&amp;\n");
  });

  it("restores escaped wikilinks outside code blocks without mutating code blocks", () => {
    const input = "See \\[\\[My Note\\]\\] and !\\[\\[pic.png\\]\\]\n\n```md\n\\[\\[stay escaped\\]\\]\n```\n";
    expect(cleanContent(input)).toBe("See [[My Note]] and ![[pic.png]]\n\n```md\n\\[\\[stay escaped\\]\\]\n```\n");
  });

  it("keeps escapes that stop a list item's text from becoming a list or heading", () => {
    for (const text of ["- \\# x\n", "- \\- x\n", "- \\+ x\n", "- \\* x\n", "1. \\# x\n", "- [ ] \\# x\n", "> - \\# x\n"]) {
      expect(cleanContent(text)).toBe(text);
    }
    expect(cleanContent("- \\#tag\n- a \\# b\n")).toBe("- #tag\n- a # b\n");
  });

  it("turns hand-typed links and definitions into Markdown, but not a link into an image", () => {
    expect(cleanContent("\\[x]\\(https\\://e.com)\n")).toBe("[x](https://e.com)\n");
    expect(cleanContent("\\[^1]\\: note\n")).toBe("[^1]: note\n");
    expect(cleanContent("wow\\![x](y)\n")).toBe("wow\\![x](y)\n");
    expect(cleanContent("hi\\! \\![[pic]]\n")).toBe("hi! ![[pic]]\n");
  });

  it("stays fast on a line of many list markers", () => {
    const lead = "-  ".repeat(5000);
    const start = performance.now();
    expect(cleanContent(`${lead}x \\# y\n`)).toBe(`${lead}x # y\n`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("leaves dashes in front of text alone", () => {
    expect(cleanContent("\\--- foo\n")).toBe("--- foo\n");
  });
});
