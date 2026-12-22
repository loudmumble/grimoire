import { describe, it, expect } from "vitest";
import { isAssetSchemeSrc, isVaultAssetSrc } from "../sanitize";

describe("isVaultAssetSrc", () => {
  it("allows vault PDF assets on grimoire-asset:// and localhost Capacitor", () => {
    expect(isVaultAssetSrc("grimoire-asset:///home/user/vault/doc.pdf")).toBe(true);
    expect(isVaultAssetSrc("grimoire-asset:///home/user/vault/doc.PDF#page=2")).toBe(true);
    expect(isVaultAssetSrc("https://localhost/_capacitor_file_/storage/emulated/0/vault/doc.pdf")).toBe(true);
  });

  it("blocks remote URLs containing /_capacitor_file_/ bypass", () => {
    expect(isVaultAssetSrc("https://evil.example/_capacitor_file_/payload.pdf")).toBe(false);
    expect(isVaultAssetSrc("https://evil.example/_capacitor_file_/payload.html")).toBe(false);
  });

  it("blocks non-PDF vault assets and path traversal", () => {
    expect(isVaultAssetSrc("grimoire-asset:///home/user/vault/page.html")).toBe(false);
    expect(isVaultAssetSrc("grimoire-asset:///home/user/vault/../secret.pdf")).toBe(false);
    expect(isVaultAssetSrc("javascript:alert(1)//.pdf")).toBe(false);
  });
});

// DOMPurify needs a DOM, so the full sanitizer is covered by e2e/views.mjs.
describe("isAssetSchemeSrc", () => {
  it("allows vault files on the asset scheme only", () => {
    expect(isAssetSchemeSrc("grimoire-asset:///v/a%20b.png")).toBe(true);
    expect(isAssetSchemeSrc("grimoire-asset:///v/../x.png")).toBe(false);
    expect(isAssetSchemeSrc("file:///etc/passwd")).toBe(false);
    expect(isAssetSchemeSrc("javascript:alert(1)//grimoire-asset://")).toBe(false);
  });
});
