import { describe, it, expect } from "vitest";
import { isCustomViewerFile, buildRenamedPath } from "../fileTypes";

describe("isCustomViewerFile", () => {
  it("recognizes excalidraw, canvas, pdf, and image files case-insensitively", () => {
    expect(isCustomViewerFile("sketch.excalidraw")).toBe(true);
    expect(isCustomViewerFile("Drawings/Sketch.EXCALIDRAW")).toBe(true);
    expect(isCustomViewerFile("boards/plan.canvas")).toBe(true);
    expect(isCustomViewerFile("papers/report.PDF")).toBe(true);
    expect(isCustomViewerFile("assets/photo.png")).toBe(true);
    expect(isCustomViewerFile("assets/photo.WEBP")).toBe(true);
  });

  it("returns false for markdown and plain text notes", () => {
    expect(isCustomViewerFile("notes/idea.md")).toBe(false);
    expect(isCustomViewerFile("README.txt")).toBe(false);
  });
});

describe("buildRenamedPath", () => {
  it("preserves non-markdown extensions when renaming custom viewer files", () => {
    expect(buildRenamedPath("drawings/old.excalidraw", "architecture")).toBe("drawings/architecture.excalidraw");
    expect(buildRenamedPath("boards/mindmap.canvas", "roadmap")).toBe("boards/roadmap.canvas");
    expect(buildRenamedPath("docs/spec.pdf", "v2-spec")).toBe("docs/v2-spec.pdf");
    expect(buildRenamedPath("assets/img.png", "diagram")).toBe("assets/diagram.png");
  });

  it("does not double-append extension if newTitle already includes it", () => {
    expect(buildRenamedPath("drawings/old.excalidraw", "new.excalidraw")).toBe("drawings/new.excalidraw");
    expect(buildRenamedPath("notes/a.md", "b.md")).toBe("notes/b.md");
  });

  it("defaults to .md for extensionless files and sanitizes slashes", () => {
    expect(buildRenamedPath("folder/untitled", "My / Note")).toBe("folder/My - Note.md");
    expect(buildRenamedPath("root.md", "Renamed")).toBe("Renamed.md");
  });
});
