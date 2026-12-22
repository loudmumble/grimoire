import { describe, it, expect } from "vitest";
import { decodeLinkPath, isVaultFileLink, resolveVaultPath } from "../vaultLinks";

describe("vault links", () => {
  it("decodes URL-style paths and leaves a literal percent sign", () => {
    expect(decodeLinkPath("a/my%20picture%20(1).png")).toBe("a/my picture (1).png");
    expect(decodeLinkPath("50% off.png")).toBe("50% off.png");
  });

  it("tells files from web addresses and headings", () => {
    expect(isVaultFileLink("attachments/a.pdf")).toBe(true);
    expect(isVaultFileLink("../a note.md")).toBe(true);
    for (const href of ["", "#heading", "https://x.y", "mailto:a@b.c", "//host/x", "javascript:alert(1)"]) {
      expect(isVaultFileLink(href)).toBe(false);
    }
  });

  it("resolves relative paths without leaving the vault", () => {
    expect(resolveVaultPath("a/b", "../c.md")).toBe("a/c.md");
    expect(resolveVaultPath("a", "/c.md")).toBe("c.md");
    expect(resolveVaultPath("a", "../../etc/passwd")).toBeNull();
  });
});
