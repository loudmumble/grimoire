import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { allowRoot, allowFile, isAllowedPath, _resetPathRegistry } from "../pathRegistry";

describe("pathRegistry", () => {
  let tmp: string;
  beforeEach(() => {
    _resetPathRegistry();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grim-reg-"));
  });

  it("allows files inside a registered vault root only", () => {
    const vault = path.join(tmp, "vault");
    fs.mkdirSync(vault);
    expect(allowRoot(vault)).toBe(true);
    expect(isAllowedPath(path.join(vault, "a.md"))).toBe(true);
    expect(isAllowedPath(path.join(vault, "sub", "img.png"))).toBe(true);
    expect(isAllowedPath(path.join(tmp, "vault-other", "a.md"))).toBe(false);
    expect(isAllowedPath("/etc/passwd")).toBe(false);
  });

  it("allows an individually granted file", () => {
    const f = path.join(tmp, "audio.mp3");
    fs.writeFileSync(f, "x");
    expect(isAllowedPath(f)).toBe(false);
    allowFile(f);
    expect(isAllowedPath(f)).toBe(true);
    expect(isAllowedPath(path.join(tmp, "other.mp3"))).toBe(false);
  });

  it("refuses the filesystem root and the home folder as vault roots", () => {
    expect(allowRoot(path.parse(tmp).root)).toBe(false);
    expect(allowRoot(os.homedir())).toBe(false);
    expect(isAllowedPath(path.join(os.homedir(), ".ssh", "id_rsa"))).toBe(false);
  });

  it("rejects relative paths", () => {
    expect(allowRoot("vault")).toBe(false);
    expect(isAllowedPath("vault/a.md")).toBe(false);
  });

  it("rejects symlinks inside the vault that point outside the vault root", () => {
    const vault = path.join(tmp, "v");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(vault);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    fs.symlinkSync(outside, path.join(vault, "link"));
    allowRoot(vault);
    expect(isAllowedPath(path.join(vault, "link", "secret.txt"))).toBe(false);
    expect(isAllowedPath(path.join(outside, "secret.txt"))).toBe(false);
    expect(isAllowedPath(path.join(vault, "..", "outside", "secret.txt"))).toBe(false);
  });

  it("allows symlinks inside the vault that point to targets inside the vault", () => {
    const vault = path.join(tmp, "v2");
    const inner = path.join(vault, "assets");
    fs.mkdirSync(inner, { recursive: true });
    fs.writeFileSync(path.join(inner, "ok.png"), "x");
    fs.symlinkSync(inner, path.join(vault, "link"));
    allowRoot(vault);
    expect(isAllowedPath(path.join(vault, "link", "ok.png"))).toBe(true);
  });
});
