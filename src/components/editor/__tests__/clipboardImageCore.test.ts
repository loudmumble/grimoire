import { describe, it, expect } from "vitest";
import {
  extractImageBlob,
  hasImageType,
  generateFilename,
} from "../clipboardImageCore";

/**
 * Locks the clipboard image-paste extraction contract.
 *
 * This subsystem oscillated through 8+ "restore to working state" commits
 * because nothing pinned its behavior. These tests are that pin: the
 * three-tier lookup (DataTransferItemList → files → text/html data-URL)
 * must keep working. If a future refactor breaks paste, `make test` fails
 * here instead of a user discovering it weeks later.
 */

// Minimal DataTransfer-shaped mock — extractImageBlob only touches
// .items, .files, and .getData(), so we don't need a real DataTransfer.
function makeDataTransfer(opts: {
  items?: Array<{ type: string; file: File | null }>;
  files?: File[];
  html?: string;
}): DataTransfer {
  const items = opts.items ?? [];
  const files = opts.files ?? [];
  return {
    items: items.map((i) => ({
      type: i.type,
      getAsFile: () => i.file,
    })),
    files,
    getData: (fmt: string) => (fmt === "text/html" ? (opts.html ?? "") : ""),
  } as unknown as DataTransfer;
}

const PNG = "image/png";

describe("extractImageBlob — tier 1: DataTransferItemList (Chromium normal paste)", () => {
  it("returns the file for an image/* item", () => {
    const f = new File([new Uint8Array([1, 2, 3])], "a.png", { type: PNG });
    const blob = extractImageBlob(makeDataTransfer({ items: [{ type: PNG, file: f }] }));
    expect(blob).toBe(f);
  });

  it("ignores non-image items", () => {
    const blob = extractImageBlob(
      makeDataTransfer({ items: [{ type: "text/plain", file: null }] }),
    );
    expect(blob).toBeNull();
  });

  it("falls through when getAsFile() returns null (the screenshot case)", () => {
    // This is exactly why the plugin needs navigator.clipboard.read():
    // an image item whose getAsFile() yields null must NOT crash and must
    // fall through to the next tier (here, nothing → null).
    const blob = extractImageBlob(makeDataTransfer({ items: [{ type: PNG, file: null }] }));
    expect(blob).toBeNull();
  });
});

describe("extractImageBlob — tier 2: files (WebKit/Linux fallback)", () => {
  it("returns the first image file", () => {
    const f = new File([new Uint8Array([9])], "b.jpg", { type: "image/jpeg" });
    const blob = extractImageBlob(makeDataTransfer({ files: [f] }));
    expect(blob).toBe(f);
  });

  it("ignores non-image files", () => {
    const f = new File(["hi"], "b.txt", { type: "text/plain" });
    const blob = extractImageBlob(makeDataTransfer({ files: [f] }));
    expect(blob).toBeNull();
  });
});

describe("extractImageBlob — tier 3: text/html data-URL (rich paste)", () => {
  it("decodes a base64 <img src=data:...> into a File", () => {
    // 1x1 transparent PNG
    const b64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const html = `<img src="data:image/png;base64,${b64}">`;
    const blob = extractImageBlob(makeDataTransfer({ html }));
    expect(blob).toBeInstanceOf(File);
    expect(blob?.type).toBe(PNG);
    expect((blob as File).name).toBe("pasted_image_from_html.png");
  });

  it("returns null for html without an embedded image", () => {
    const blob = extractImageBlob(makeDataTransfer({ html: "<p>just text</p>" }));
    expect(blob).toBeNull();
  });
});

describe("extractImageBlob — empty clipboard", () => {
  it("returns null when nothing is present", () => {
    expect(extractImageBlob(makeDataTransfer({}))).toBeNull();
  });
});

describe("hasImageType", () => {
  it("is true when an image item exists (even if getAsFile would be null)", () => {
    expect(hasImageType(makeDataTransfer({ items: [{ type: PNG, file: null }] }))).toBe(true);
  });
  it("is false for non-image items", () => {
    expect(hasImageType(makeDataTransfer({ items: [{ type: "text/plain", file: null }] }))).toBe(
      false,
    );
  });
});

describe("generateFilename", () => {
  it("produces a 'Pasted image <timestamp>.png' name", () => {
    expect(generateFilename()).toMatch(/^Pasted image \d{14}\.png$/);
  });
});
