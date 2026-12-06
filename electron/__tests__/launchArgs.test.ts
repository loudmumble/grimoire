import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { parseLaunchTarget } from "../launchArgs";

describe("parseLaunchTarget", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grim-launch-"));
  const vault = path.join(tmp, "V");
  fs.mkdirSync(path.join(vault, ".grimoire"), { recursive: true });
  fs.mkdirSync(path.join(vault, "sub"));
  fs.writeFileSync(path.join(vault, "sub", "n.md"), "x");
  const loose = path.join(tmp, "loose");
  fs.mkdirSync(loose);
  fs.writeFileSync(path.join(loose, "a.md"), "");

  it("opens a note inside its vault (nearest .grimoire folder)", () => {
    expect(parseLaunchTarget(["--no-sandbox", path.join(vault, "sub", "n.md")], "/"))
      .toEqual({ vault, name: "V", noteId: "sub/n.md" });
  });

  it("opens a folder as a vault, resolving relative paths", () => {
    expect(parseLaunchTarget(["sub"], vault)).toEqual({ vault: path.join(vault, "sub"), name: "sub" });
  });

  it("falls back to the note's folder and accepts file:// URLs", () => {
    expect(parseLaunchTarget(["file://" + path.join(loose, "a.md")], "/"))
      .toEqual({ vault: loose, name: "loose", noteId: "a.md" });
  });

  it("ignores flags and missing paths", () => {
    expect(parseLaunchTarget(["-x", "/definitely/not/here"], "/")).toBeNull();
  });
});
