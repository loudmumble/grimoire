import { describe, it, expect } from "vitest";
import { pushNavigation } from "@/store";

// N3: navigation history must not duplicate consecutive entries, must truncate
// the forward branch when navigating after going back, and the index must
// always point at the current (last) entry — never drift out of bounds.

const start = { navigationHistory: [] as string[], navigationIndex: -1 };

function chain(ids: string[]) {
  let s = start;
  for (const id of ids) {
    const { history, index } = pushNavigation(s, id);
    s = { navigationHistory: history, navigationIndex: index };
  }
  return s;
}

describe("pushNavigation (N3)", () => {
  it("appends distinct notes and keeps index at the end", () => {
    const s = chain(["a", "b", "c"]);
    expect(s.navigationHistory).toEqual(["a", "b", "c"]);
    expect(s.navigationIndex).toBe(2);
  });

  it("does not duplicate a consecutive identical entry (and index stays put)", () => {
    const s = chain(["a", "a", "a"]);
    expect(s.navigationHistory).toEqual(["a"]);
    expect(s.navigationIndex).toBe(0);
  });

  it("allows the same note non-consecutively (a → b → a)", () => {
    const s = chain(["a", "b", "a"]);
    expect(s.navigationHistory).toEqual(["a", "b", "a"]);
    expect(s.navigationIndex).toBe(2);
  });

  it("truncates the forward branch when navigating after going back", () => {
    // history a,b,c with index back at b (1), then navigate to d → drops c
    const r = pushNavigation({ navigationHistory: ["a", "b", "c"], navigationIndex: 1 }, "d");
    expect(r.history).toEqual(["a", "b", "d"]);
    expect(r.index).toBe(2);
  });

  it("re-navigating to the current entry after going back is a no-op append", () => {
    // index at b (1); navigate to b again → no dup, history unchanged up to index
    const r = pushNavigation({ navigationHistory: ["a", "b", "c"], navigationIndex: 1 }, "b");
    expect(r.history).toEqual(["a", "b"]);
    expect(r.index).toBe(1);
  });

  it("index never drifts: it always equals history.length - 1", () => {
    for (const seq of [["a"], ["a", "b"], ["a", "a"], ["a", "b", "a", "c"]]) {
      const s = chain(seq);
      expect(s.navigationIndex).toBe(s.navigationHistory.length - 1);
    }
  });

  it("caps history at 200 and keeps the index valid", () => {
    const ids = Array.from({ length: 250 }, (_, i) => `n${i}`);
    const s = chain(ids);
    expect(s.navigationHistory.length).toBe(200);
    expect(s.navigationHistory[s.navigationHistory.length - 1]).toBe("n249");
    expect(s.navigationIndex).toBe(199);
  });
});
