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

  it("strips stray Milkdown wrapper tags and keeps <mark>", () => {
    const input = "Hello <span class=\"x\">world</span> and <mark>keep</mark>.\n";
    expect(cleanContent(input)).toBe("Hello world and <mark>keep</mark>.\n");
  });

  it("restores escaped wikilinks outside code blocks without mutating code blocks", () => {
    const input = "See \\[\\[My Note\\]\\] and !\\[\\[pic.png\\]\\]\n\n```md\n\\[\\[stay escaped\\]\\]\n```\n";
    expect(cleanContent(input)).toBe("See [[My Note]] and ![[pic.png]]\n\n```md\n\\[\\[stay escaped\\]\\]\n```\n");
  });
});
