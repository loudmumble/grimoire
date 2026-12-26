import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createRequire } from "module";
import cases from "../../../src-rust/tests/note_meta_cases.json";
import { extractNoteMeta } from "../noteMeta";

type Handler = (event: unknown, args: Record<string, unknown>) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, unknown>());
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, fn: unknown) => handlers.set(channel, fn), on: () => undefined },
  BrowserWindow: class {},
  app: { getPath: () => os.tmpdir() },
}));

import { allowRoot } from "../pathRegistry";
import { registerVaultHandlers, setRustBridgeForTests } from "../vault";

const call = (channel: string, args: Record<string, unknown>) => (handlers.get(channel) as Handler)({}, args);

interface Entry { path: string; modified: number; size: number; is_dir?: boolean }

// The same expected values are checked against the Rust port by `cargo test`.
describe("note metadata cases shared with the Rust port", () => {
  it.each(cases.map((c, i) => [i, c] as const))("case %i", (_i, c) => {
    expect(extractNoteMeta(c.content)).toEqual(c.meta);
  });
});

describe("reading a whole vault", () => {
  let root: string;
  let vault: string;
  let canLink = true;

  const write = (rel: string, text: string, time?: number) => {
    const full = path.join(vault, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
    if (time !== undefined) fs.utimesSync(full, time, time);
  };

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-scan-"));
    vault = path.join(root, "vault");
    write("new.md", "---\ntags: [a]\n---\nHi #b", 1_700_000_300);
    write("old.MD", "- [ ] task", 1_700_000_100.5);
    write("page.html", "<p>", 1_700_000_200);
    write("pic.png", "x", 1_700_000_250);
    write("no-extension", "x", 1_700_000_050);
    write(".hidden.md", "#h", 1_700_000_040);
    write("Ünïcode/😀 note.md", "[[new]]", 1_700_000_030);
    write(".obsidian/app.md", "x", 1_700_000_020);
    write(".private/deep.md", "x", 1_700_000_010);
    write("Node_Modules/pkg.md", "x");
    write("section/.git/config", "x");
    write("section/kept.md", "x", 1_700_000_005);
    write("section/a-tie.md", "x", 1_700_000_005);
    write("tie.md", "x", 1_700_000_005);
    write("a/b/repo/.git/config", "x");
    write("a/b/repo/skipped.md", "x");
    write("1/2/3/4/5/6/7/8/9/10/11/12/last.md", "x", 1_700_000_004);
    write("1/2/3/4/5/6/7/8/9/10/11/12/13/too-deep.md", "x");
    fs.mkdirSync(path.join(vault, "empty"));
    fs.mkdirSync(path.join(root, "outside"));
    fs.writeFileSync(path.join(root, "outside", "linked.md"), "#linked");
    fs.utimesSync(path.join(root, "outside", "linked.md"), 1_700_000_003, 1_700_000_003);
    try {
      fs.symlinkSync(path.join(root, "outside"), path.join(vault, "link"));
      fs.symlinkSync(vault, path.join(vault, "loop"));
      fs.symlinkSync(path.join(root, "gone"), path.join(vault, "dangling.md"));
    } catch {
      canLink = false; // Windows needs a privilege for this
    }
    allowRoot(vault);
    registerVaultHandlers();
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const VARIANTS = [
    {},
    { detectAllExtensions: true },
    { detectAllExtensions: true, showHiddenFolders: true },
    { showHiddenFiles: true },
  ];
  const readAll = async () => {
    const lists: Entry[][] = [];
    for (const v of VARIANTS) lists.push((await call("list_vault_files", { path: vault, ...v })) as Entry[]);
    const meta = (await call("scan_vault_meta", { vault })) as [string, unknown][];
    return { lists, meta };
  };

  const rustModule = path.resolve(__dirname, "../../../grimoire_rust.node");
  it.skipIf(!fs.existsSync(rustModule) && !process.env.REQUIRE_RUST)("gives the same result from Rust and TypeScript", async () => {
    const rust = createRequire(import.meta.url)(rustModule) as Record<string, unknown>;
    // Without these the handlers would quietly use TypeScript for both runs.
    expect(rust.rustListVaultFiles).toBeTypeOf("function");
    expect(rust.rustScanVaultMeta).toBeTypeOf("function");
    setRustBridgeForTests(rust);
    const fromRust = await readAll();
    setRustBridgeForTests(null);
    expect(fromRust).toEqual(await readAll());
  });

  it("lists the right files", async () => {
    setRustBridgeForTests(null);
    const fallback = await readAll();

    const files = (list: Entry[]) => list.filter((e) => !e.is_dir).map((e) => e.path);
    const linked = canLink ? ["link/linked.md"] : [];
    const deep = "1/2/3/4/5/6/7/8/9/10/11/12/last.md";
    expect(files(fallback.lists[0])).toEqual([
      "new.md", "page.html", "old.MD", "Ünïcode/😀 note.md", "section/a-tie.md", "section/kept.md", "tie.md", deep, ...linked,
    ]);
    expect(files(fallback.lists[1])).toEqual([
      "new.md", "pic.png", "page.html", "old.MD", "no-extension", "Ünïcode/😀 note.md", "section/a-tie.md", "section/kept.md", "tie.md", deep, ...linked,
    ]);
    expect(files(fallback.lists[2])).toContain(".private/deep.md");
    expect(files(fallback.lists[3])).toContain(".hidden.md");
    expect(fallback.lists[0].find((e) => e.path === "old.MD")).toMatchObject({ modified: 1_700_000_100_500, size: 10 });
    expect(fallback.lists[0].filter((e) => e.is_dir).map((e) => e.path)).toEqual(expect.arrayContaining(["empty", "a/b"]));
    expect(fallback.meta.map(([p]) => p).sort()).toEqual(
      ["new.md", "old.MD", "Ünïcode/😀 note.md", "section/a-tie.md", "section/kept.md", "tie.md", deep, ...linked].sort(),
    );
  });
});
