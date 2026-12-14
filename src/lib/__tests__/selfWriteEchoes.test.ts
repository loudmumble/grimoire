import { describe, it, expect } from "vitest";
import { dropSelfWriteEchoes } from "@/lib/selfWriteEchoes";

describe("dropSelfWriteEchoes", () => {
  it("keeps external changes that arrive right after one of our saves", () => {
    const recent = new Map([["Welcome.md", 1000]]);
    const out = dropSelfWriteEchoes(
      [{ event: "change", path: "Welcome.md" }, { event: "add", path: "refs/Linker.md" }],
      recent, 1500,
    );
    expect(out).toEqual([{ event: "add", path: "refs/Linker.md" }]);
  });

  it("NEGATIVE: drops the echo of our own save", () => {
    const out = dropSelfWriteEchoes([{ event: "change", path: "a.md" }], new Map([["a.md", 1000]]), 2000);
    expect(out).toEqual([]);
  });

  it("NEGATIVE: does not treat an old save as an echo", () => {
    const recent = new Map([["a.md", 1000]]);
    expect(dropSelfWriteEchoes([{ event: "change", path: "a.md" }], recent, 5000)).toHaveLength(1);
    expect(recent.size).toBe(0);
  });

  it("normalises Windows separators", () => {
    expect(dropSelfWriteEchoes([{ event: "change", path: "d\\a.md" }], new Map([["d/a.md", 0]]), 10)).toEqual([]);
  });

  it("a batch with no detail is skipped only inside the echo window", () => {
    expect(dropSelfWriteEchoes([], new Map([["a.md", 0]]), 10)).toBeNull();
    expect(dropSelfWriteEchoes(undefined, new Map(), 10)).toEqual([]);
  });
});
