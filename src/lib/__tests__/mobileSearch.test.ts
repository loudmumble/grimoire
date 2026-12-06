import { describe, it, expect } from "vitest";
import {
  fuzzyScore,
  MobileSearchIndex,
  type SearchFs,
  type SearchFileMeta,
} from "@/lib/bridge/mobileSearch";

/**
 * fuzzyScore is a faithful port of fuzzy_score in
 * src-rust/src/commands/search_index.rs. Expected values below are
 * hand-traced from the Rust algorithm: +10 per matched char, +15 when the
 * previous char also matched, +20 at a word boundary (start or after
 * ' / _ - . :'), +25 when the completed match started at position 0.
 */
describe("fuzzyScore (Rust parity)", () => {
  it("scores an exact prefix match", () => {
    // n(10+20) o(10+15) t(10+15) e(10+15) + prefix 25 = 130
    expect(fuzzyScore("note", "note5.md")).toBe(130);
  });

  it("is case-insensitive like the Rust ascii_lowercase", () => {
    expect(fuzzyScore("NOTE", "note5.md")).toBe(130);
    expect(fuzzyScore("note", "NOTE5.MD")).toBe(130);
  });

  it("rewards word-boundary jumps across separators", () => {
    // d(10+20) … n after '/'(10+20) + prefix 25 = 85
    expect(fuzzyScore("dn", "daily/note.md")).toBe(85);
  });

  it("returns null when chars don't appear in order", () => {
    expect(fuzzyScore("abc", "xyz")).toBeNull();
    expect(fuzzyScore("ba", "ab")).toBeNull();
  });

  it("returns 0 for an empty needle", () => {
    expect(fuzzyScore("", "anything")).toBe(0);
  });

  it("returns null when needle is longer than haystack", () => {
    expect(fuzzyScore("longneedle", "short")).toBeNull();
  });
});

function makeFs(files: Record<string, string>): SearchFs {
  const metas: SearchFileMeta[] = Object.keys(files).map((rel) => ({
    relative: rel,
    fullPath: `/vault/${rel}`,
    size: files[rel].length,
  }));
  return {
    listFiles: async () => metas,
    readFile: async (fullPath: string) => {
      const rel = fullPath.replace("/vault/", "");
      if (!(rel in files)) throw new Error("missing");
      return files[rel];
    },
  };
}

describe("MobileSearchIndex two-phase search", () => {
  it("ranks filename matches above content matches", async () => {
    const idx = new MobileSearchIndex(makeFs({
      "needle.md": "nothing relevant here",
      "other.md": "this line contains needle text",
    }));
    const results = await idx.search("/vault", "needle", false, 50);
    expect(results.length).toBeGreaterThanOrEqual(2);
    // Phase-1 filename hit (score ×3) sorts first
    expect(results[0].path).toBe("needle.md");
    expect(results[0].line_number).toBe(1);
    const contentHit = results.find((r) => r.path === "other.md");
    expect(contentHit).toBeDefined();
    expect(contentHit!.line_text).toContain("needle");
    expect(contentHit!.match_start).toBeGreaterThan(0);
  });

  it("does not duplicate files matched by both name and content", async () => {
    const idx = new MobileSearchIndex(makeFs({
      "needle.md": "needle appears in the content too",
    }));
    const results = await idx.search("/vault", "needle", false, 50);
    expect(results.filter((r) => r.path === "needle.md").length).toBe(1);
  });

  it("respects case sensitivity for content scans", async () => {
    const idx = new MobileSearchIndex(makeFs({
      "a.md": "only Needle capitalized",
    }));
    const insensitive = await idx.search("/vault", "needle", false, 50);
    expect(insensitive.some((r) => r.path === "a.md" && r.line_number === 1 && r.match_start > 0)).toBe(true);

    const idx2 = new MobileSearchIndex(makeFs({
      "b.md": "only Needle capitalized",
    }));
    const sensitive = await idx2.search("/vault", "needle", true, 50);
    expect(sensitive.filter((r) => r.match_start > 0).length).toBe(0);
  });

  it("returns empty for empty query", async () => {
    const idx = new MobileSearchIndex(makeFs({ "a.md": "content" }));
    expect(await idx.search("/vault", "", false, 50)).toEqual([]);
  });
});

// Regressions for P1-2 / P1-3 (same behaviour as the Rust engine).
describe("MobileSearchIndex — full-vault scan and regex", () => {
  it("searches past the first 200 files", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 450; i++) files[`n${String(i).padStart(3, "0")}.md`] = "filler text";
    files["zzz-last.md"] = "the hidden needle is here";
    const idx = new MobileSearchIndex(makeFs(files));
    const results = await idx.search("/vault", "hidden needle", false, 50);
    expect(results.some((r) => r.path === "zzz-last.md" && r.match_start === 4)).toBe(true);
  });

  it("returns content lines for files whose name also matches", async () => {
    const idx = new MobileSearchIndex(makeFs({
      "needle.md": "line one\nsecond needle line",
    }));
    const results = await idx.search("/vault", "needle", false, 50);
    expect(results.length).toBe(1);
    expect(results[0].line_number).toBe(2);
    expect(results[0].match_start).toBe(7);
  });

  it("matches a regex pattern per line with real offsets", async () => {
    const idx = new MobileSearchIndex(makeFs({
      "a.md": "nothing\nfoo then bar\nfoobar",
      "b.md": "no match",
    }));
    const results = await idx.search("/vault", "foo.*bar", false, 50, /foo.*bar/i);
    expect(results.map((r) => `${r.path}:${r.line_number}:${r.match_start}-${r.match_end}`).join(","))
      .toBe("a.md:2:0-12,a.md:3:0-6");
  });

  it("strips CR from CRLF lines", async () => {
    const idx = new MobileSearchIndex(makeFs({ "a.md": "first\r\nneedle here\r\n" }));
    const results = await idx.search("/vault", "here", false, 50);
    expect(results[0].line_text).toBe("needle here");
  });
});
