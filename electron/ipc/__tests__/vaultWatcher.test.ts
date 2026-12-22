import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { watchVault, type VaultWatcher } from "../vaultWatcher";

// Real files and real events: CI runs this on Linux, macOS and Windows, which
// each report changes differently.
describe("watchVault", { timeout: 30_000 }, () => {
  let root: string;
  let vault: string;
  let watcher: VaultWatcher | null = null;
  let events: string[] = [];

  const at = (rel: string) => path.join(vault, rel);
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), text);
  };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const seen = (event: string) => vi.waitFor(() => expect(events).toContain(event), { timeout: 8000, interval: 50 });

  async function start(): Promise<VaultWatcher> {
    // macOS also reports changes made just before the watch started.
    if (process.platform === "darwin") await pause(1000);
    const w = watchVault(vault, {
      ignored: (rel) => rel.split(/[\\/]/).some((s) => s.startsWith(".") || s === "node_modules"),
      onEvent: (event, full) => { events.push(`${event} ${path.relative(vault, full).replace(/\\/g, "/")}`); },
    });
    watcher = w;
    await w.ready;
    await pause(200);
    events = [];
    return w;
  }

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-watch-")));
    vault = path.join(root, "vault");
    write("a.md", "a");
    write("sub/b.md", "b");
    write("sub/deep/c.md", "c");
    write("node_modules/x.md", "x");
    write(".git/index", "x");
  });
  afterEach(() => {
    watcher?.close();
    watcher = null;
    events = [];
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it("reports a changed note once, as a change", async () => {
    await start();
    write("sub/b.md", "b changed");
    await seen("change sub/b.md");
    await pause(900);
    expect(events).toEqual(["change sub/b.md"]);
  });

  it("reports a note saved by replacing the file as a change", async () => {
    await start();
    write("sub/.tmp-1", "new text");
    fs.renameSync(at("sub/.tmp-1"), at("sub/b.md"));
    await seen("change sub/b.md");
    await pause(300);
    expect(events).toEqual(["change sub/b.md"]);
    // And again: the watch must survive the replaced file.
    events = [];
    write("sub/b.md", "third version");
    await seen("change sub/b.md");
  });

  it("reports new and deleted notes", async () => {
    await start();
    write("sub/deep/new.md", "n");
    await seen("add sub/deep/new.md");
    fs.unlinkSync(at("a.md"));
    await seen("unlink a.md");
    fs.rmSync(at("sub"), { recursive: true });
    await seen("unlinkDir sub");
    await seen("unlink sub/deep/new.md");
    expect(events).not.toContain("change a.md");
  });

  it("waits until a file is fully written", async () => {
    await start();
    for (let i = 0; i < 8; i++) {
      fs.appendFileSync(at("big.md"), "x".repeat(1000));
      await pause(100);
    }
    expect(events).toEqual([]);
    await seen("add big.md");
  });

  it("follows new folders and everything in them", async () => {
    await start();
    write("fresh/one/n.md", "n");
    await seen("addDir fresh");
    await seen("add fresh/one/n.md");
    events = [];
    write("fresh/one/n.md", "changed");
    await seen("change fresh/one/n.md");
  });

  it("reports a renamed folder's notes at both ends", async () => {
    await start();
    fs.renameSync(at("sub"), at("moved"));
    await seen("unlinkDir sub");
    await seen("unlink sub/deep/c.md");
    await seen("add moved/deep/c.md");
    events = [];
    write("moved/deep/c.md", "changed");
    await seen("change moved/deep/c.md");
    expect(events.filter((e) => e.includes("sub/"))).toEqual([]);
  });

  it("handles a note replaced by a folder of the same name, and back", async () => {
    await start();
    fs.unlinkSync(at("a.md"));
    write("a.md/inner.md", "i");
    await seen("unlink a.md");
    await seen("add a.md/inner.md");
    fs.rmSync(at("a.md"), { recursive: true });
    fs.writeFileSync(at("a.md"), "file again");
    await seen("unlinkDir a.md");
    await seen("add a.md");
  });

  it("keeps watching a folder that was deleted and made again at once", async () => {
    await start();
    fs.rmSync(at("sub"), { recursive: true });
    write("sub/deep/c.md", "again");
    await pause(1500);
    events = [];
    write("sub/deep/c.md", "changed");
    await seen("change sub/deep/c.md");
  });

  it("follows a note that is replaced by a link", async (ctx) => {
    fs.writeFileSync(path.join(root, "single.md"), "s");
    await start();
    fs.unlinkSync(at("a.md"));
    try {
      fs.symlinkSync(path.join(root, "single.md"), at("a.md"));
    } catch {
      ctx.skip(); // Windows needs a privilege for this
    }
    await seen("change a.md");
    events = [];
    fs.writeFileSync(path.join(root, "single.md"), "changed");
    await seen("change a.md");
  });

  it("ignores skipped folders and stays quiet after close", async () => {
    const w = await start();
    write("node_modules/x.md", "y");
    write(".git/index", "y");
    write("sub/.hidden", "y");
    await pause(1000);
    expect(events).toEqual([]);
    w.close();
    write("a.md", "late");
    await pause(800);
    expect(events).toEqual([]);
  });

  it("sees changes behind linked folders and files, without looping", async (ctx) => {
    fs.mkdirSync(path.join(root, "outside"));
    fs.writeFileSync(path.join(root, "outside", "l.md"), "l");
    fs.writeFileSync(path.join(root, "single.md"), "s");
    try {
      fs.symlinkSync(path.join(root, "outside"), at("link"), "junction");
      fs.symlinkSync(vault, at("sub/loop"), "junction");
      fs.symlinkSync(path.join(root, "single.md"), at("single.md"));
    } catch {
      ctx.skip(); // Windows needs a privilege for this
    }
    await start();
    fs.writeFileSync(path.join(root, "outside", "l.md"), "changed");
    await seen("change link/l.md");
    fs.writeFileSync(path.join(root, "single.md"), "changed");
    await seen("change single.md");
  });

  it("opens far fewer watches than there are files", async () => {
    for (let i = 0; i < 300; i++) write(`many/n${i}.md`, "x");
    const w = await start();
    expect(w.watchCount()).toBeLessThanOrEqual(4); // the vault, sub, sub/deep, many
  });
});
