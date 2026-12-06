import { describe, it, expect } from "vitest";
import { coerceMatchArray, isValidSearchMatch } from "../searchGuards";

// V5: search_vault returning a non-array (error object, null, string) must not
// crash — it coerces to []. And per-item garbage is skipped.

describe("coerceMatchArray (V5)", () => {
  it("passes arrays through", () => {
    const a = [{ path: "a.md" }];
    expect(coerceMatchArray(a)).toBe(a);
  });
  it("coerces non-arrays to []", () => {
    expect(coerceMatchArray(null)).toEqual([]);
    expect(coerceMatchArray(undefined)).toEqual([]);
    expect(coerceMatchArray("oops")).toEqual([]);
    expect(coerceMatchArray({ error: "boom" })).toEqual([]);
    expect(coerceMatchArray(42)).toEqual([]);
  });
});

describe("isValidSearchMatch", () => {
  it("accepts an object with a string path", () => {
    expect(isValidSearchMatch({ path: "a.md", line_number: 1, line_text: "x", match_start: 0, match_end: 1 })).toBe(true);
  });
  it("rejects null / non-objects / missing path", () => {
    expect(isValidSearchMatch(null)).toBe(false);
    expect(isValidSearchMatch(undefined)).toBe(false);
    expect(isValidSearchMatch("a.md")).toBe(false);
    expect(isValidSearchMatch({})).toBe(false);
    expect(isValidSearchMatch({ path: 123 })).toBe(false);
  });
});
