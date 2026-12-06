import { describe, it, expect } from "vitest";
import { hasParentSegment } from "../pathSafety";

// Regression for P0-5: names that merely CONTAIN ".." must be allowed.
describe("hasParentSegment", () => {
  it("allows file names that contain dots", () => {
    expect(hasParentSegment("Wait... what.md")).toBe(false);
    expect(hasParentSegment("To be continued....md")).toBe(false);
    expect(hasParentSegment("notes/v1..v2 diff.md")).toBe(false);
    expect(hasParentSegment("..hidden-ish.md")).toBe(false);
  });

  it("rejects real parent-directory segments", () => {
    expect(hasParentSegment("../secret.md")).toBe(true);
    expect(hasParentSegment("notes/../../etc/passwd")).toBe(true);
    expect(hasParentSegment("notes\\..\\x.md")).toBe(true);
    expect(hasParentSegment("..")).toBe(true);
  });
});
