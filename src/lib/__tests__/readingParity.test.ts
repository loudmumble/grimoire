import { describe, it, expect } from "vitest";
import { computeReadingVars, EDITOR_PARAGRAPH_SPACING_EM } from "@/lib/readingStyle";
import { materializeReadingBlankLines, READING_BLANK_LINE_HTML } from "@/lib/readingBlankLines";
import { readFileSync } from "node:fs";
import path from "node:path";

const base = {
  editorFontSize: 16,
  lineHeight: 1.6,
  readingMatchEditor: true,
  readingFontSize: 20,
  readingLineHeight: 2.2,
  readingParagraphSpacing: 1,
};

describe("computeReadingVars", () => {
  it("mirrors the editor when 'match editor' is on", () => {
    expect(computeReadingVars(base)).toEqual({
      "--reading-font-size": "16px",
      "--reading-line-height": "1.6",
      "--reading-paragraph-spacing": `${EDITOR_PARAGRAPH_SPACING_EM}em`,
    });
  });

  it("uses the reading values when 'match editor' is off", () => {
    expect(computeReadingVars({ ...base, readingMatchEditor: false })).toEqual({
      "--reading-font-size": "20px",
      "--reading-line-height": "2.2",
      "--reading-paragraph-spacing": "1em",
    });
  });

  it("NEGATIVE: reading values are ignored while 'match editor' is on", () => {
    const a = computeReadingVars(base);
    const b = computeReadingVars({ ...base, readingFontSize: 30, readingLineHeight: 3, readingParagraphSpacing: 2 });
    expect(b).toEqual(a);
  });

  it("the editor paragraph spacing constant matches the editor stylesheet", () => {
    const css = readFileSync(path.resolve(__dirname, "../../components/editor/milkdownTheme.css"), "utf8");
    const m = css.match(/\.grimoire-prose p \{\s*margin:\s*([\d.]+)em 0;/);
    expect(m?.[1]).toBe(String(EDITOR_PARAGRAPH_SPACING_EM));
  });
});

describe("reading view stylesheet", () => {
  const css = readFileSync(path.resolve(__dirname, "../../components/editor/milkdownTheme.css"), "utf8");

  it("NEGATIVE: rendered reading HTML does not use pre-wrap (it doubled block gaps)", () => {
    const rule = css.match(/\.grimoire-reading-view \.grimoire-prose \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/white-space:\s*normal/);
  });

  it("the editor honours readable line length (max-width is not a bare 100%)", () => {
    const rule = css.match(/\.milkdown \.editor \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/max-width:\s*min\(100%,\s*var\(--readable-max-width/);
  });
});

describe("materializeReadingBlankLines", () => {
  const blanks = (s: string) => s.split(READING_BLANK_LINE_HTML).length - 1;

  it("adds one empty paragraph per EXTRA blank line between top-level blocks", () => {
    expect(blanks(materializeReadingBlankLines("a\n\n\nb"))).toBe(1);
    expect(blanks(materializeReadingBlankLines("a\n\n\n\nb"))).toBe(2);
  });

  it("NEGATIVE: leaves a single blank line alone", () => {
    expect(materializeReadingBlankLines("a\n\nb")).toBe("a\n\nb");
  });

  it("NEGATIVE: does not touch leading or trailing blank runs", () => {
    expect(materializeReadingBlankLines("\n\n\na\n\n\n")).toBe("\n\n\na\n\n\n");
  });

  it("NEGATIVE: does not split lists (gaps inside a list)", () => {
    expect(blanks(materializeReadingBlankLines("- a\n\n\n- b"))).toBe(0);
    expect(blanks(materializeReadingBlankLines("1. a\n\n\n\n2. b"))).toBe(0);
    expect(blanks(materializeReadingBlankLines("- a\n\n\n  continued"))).toBe(0);
  });

  it("keeps extra gaps before and after a list, like the editor", () => {
    expect(blanks(materializeReadingBlankLines("intro\n\n\n- item"))).toBe(1);
    expect(blanks(materializeReadingBlankLines("- item\n\n\n\nafter"))).toBe(2);
  });

  it("NEGATIVE: never inserts markup inside raw HTML blocks", () => {
    for (const md of ["<pre>\na\n\n\nb\n</pre>", "<!--\na\n\n\nb\n-->", "<script>\nx\n\n\ny\n</script>", "<style>\nx\n\n\ny\n</style>", "<textarea>\nx\n\n\ny\n</textarea>"]) {
      expect(materializeReadingBlankLines(md), md).toBe(md);
    }
  });

  it("treats the short comments <!--> and <!---> as complete", () => {
    expect(blanks(materializeReadingBlankLines("<!-->\n\n\na\n\n\nb"))).toBe(2);
    expect(blanks(materializeReadingBlankLines("<!--->\n\n\na\n\n\nb"))).toBe(2);
  });

  it("still handles gaps after a raw HTML block ends", () => {
    expect(blanks(materializeReadingBlankLines("<pre>\na\n</pre>\n\n\nafter"))).toBe(1);
  });

  it("treats whitespace-only lines as blank", () => {
    expect(blanks(materializeReadingBlankLines("a\n  \n\t\nb"))).toBe(1);
  });
});
