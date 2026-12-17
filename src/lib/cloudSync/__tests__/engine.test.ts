import { describe, it, expect, beforeEach } from "vitest";
import { runSync, emptyState, isSyncablePath, MassDeleteError } from "../engine";
import { fromUtf8, utf8 } from "../bytes";
import type { LocalEntry, LocalFs, RemoteEntry, RemoteProvider, SyncState } from "../types";
import { RemoteChangedError } from "../types";

// ─── In-memory fakes ────────────────────────────────────────────────────────

class MemLocal implements LocalFs {
  files = new Map<string, { bytes: Uint8Array; mtime: number }>();
  trashed: string[] = [];
  clock = 1000;
  /** Hook run right after a read — simulates an autosave racing the sync. */
  afterStat?: (path: string) => void;

  put(path: string, text: string) {
    this.files.set(path, { bytes: utf8(text), mtime: ++this.clock });
  }
  text(path: string) {
    const f = this.files.get(path);
    return f ? fromUtf8(f.bytes) : undefined;
  }
  async list() {
    return new Map([...this.files].map(([p, f]) => [p, { size: f.bytes.length, mtime: f.mtime }]));
  }
  async stat(path: string): Promise<LocalEntry | null> {
    this.afterStat?.(path);
    const f = this.files.get(path);
    return f ? { size: f.bytes.length, mtime: f.mtime } : null;
  }
  async read(path: string) {
    const f = this.files.get(path);
    if (!f) throw new Error(`ENOENT ${path}`);
    return f.bytes;
  }
  async write(path: string, bytes: Uint8Array) {
    const mtime = ++this.clock;
    this.files.set(path, { bytes, mtime });
    return { size: bytes.length, mtime };
  }
  async trash(path: string) {
    this.files.delete(path);
    this.trashed.push(path);
  }
}

class MemRemote implements RemoteProvider {
  readonly id = "gdrive" as const;
  files = new Map<string, { bytes: Uint8Array; id: string; rev: number }>();
  binned: string[] = [];
  uploads = 0;
  nextId = 1;
  failUpload?: (path: string) => Error | null;

  put(path: string, text: string) {
    const cur = this.files.get(path);
    this.files.set(path, { bytes: utf8(text), id: cur?.id ?? `id${this.nextId++}`, rev: (cur?.rev ?? 0) + 1 });
  }
  text(path: string) {
    const f = this.files.get(path);
    return f ? fromUtf8(f.bytes) : undefined;
  }
  private entry(f: { bytes: Uint8Array; id: string; rev: number }): RemoteEntry {
    return { id: f.id, rev: `r${f.rev}`, size: f.bytes.length };
  }
  async list() {
    return new Map([...this.files].map(([p, f]) => [p, this.entry(f)]));
  }
  async download(path: string) {
    const f = this.files.get(path);
    if (!f) throw new Error(`404 ${path}`);
    return f.bytes;
  }
  async upload(path: string, bytes: Uint8Array, existing?: RemoteEntry) {
    const err = this.failUpload?.(path);
    if (err) throw err;
    this.uploads++;
    const cur = this.files.get(path);
    if (existing && cur && `r${cur.rev}` !== existing.rev) throw new RemoteChangedError(path);
    const f = { bytes, id: cur?.id ?? `id${this.nextId++}`, rev: (cur?.rev ?? 0) + 1 };
    this.files.set(path, f);
    return this.entry(f);
  }
  async remove(path: string) {
    this.files.delete(path);
    this.binned.push(path);
  }
}

const NOW = new Date(2026, 11, 17, 9, 30, 5);

describe("cloud sync engine", () => {
  let local: MemLocal;
  let remote: MemRemote;
  let state: SyncState;

  const sync = async (extra: Partial<Parameters<typeof runSync>[0]> = {}) => {
    const r = await runSync({ local, remote, state, deviceId: "laptop", now: () => NOW, ...extra });
    state = r.state;
    return r.report;
  };

  beforeEach(() => {
    local = new MemLocal();
    remote = new MemRemote();
    state = emptyState("gdrive");
  });

  it("uploads a new local vault and downloads a new remote one", async () => {
    local.put("a.md", "A");
    local.put("img/p.png", "PNG");
    remote.put("b.md", "B");
    const r = await sync();
    expect(r.uploaded.sort()).toEqual(["a.md", "img/p.png"]);
    expect(r.downloaded).toEqual(["b.md"]);
    expect(remote.text("a.md")).toBe("A");
    expect(local.text("b.md")).toBe("B");
    expect(r.changedLocal).toEqual(["b.md"]);
  });

  it("is a no-op when nothing changed (no hashing re-upload)", async () => {
    local.put("a.md", "A");
    await sync();
    const uploads = remote.uploads;
    const r = await sync();
    expect(remote.uploads).toBe(uploads);
    expect(r.uploaded).toEqual([]);
    expect(r.downloaded).toEqual([]);
  });

  it("propagates edits in both directions", async () => {
    local.put("a.md", "A");
    remote.put("b.md", "B");
    await sync();
    local.put("a.md", "A2");
    remote.put("b.md", "B2");
    const r = await sync();
    expect(r.uploaded).toEqual(["a.md"]);
    expect(r.downloaded).toEqual(["b.md"]);
    expect(remote.text("a.md")).toBe("A2");
    expect(local.text("b.md")).toBe("B2");
  });

  it("touching a file without changing it doesn't upload", async () => {
    local.put("a.md", "A");
    await sync();
    local.put("a.md", "A"); // new mtime, same bytes
    const r = await sync();
    expect(r.uploaded).toEqual([]);
  });

  it("keeps both when the same note changed on both sides", async () => {
    local.put("n.md", "base");
    await sync();
    local.put("n.md", "mine");
    remote.put("n.md", "theirs");
    const r = await sync();
    expect(r.conflicts).toHaveLength(1);
    const c = r.conflicts[0];
    expect(c.reason).toBe("both-changed");
    expect(c.conflictPath).toBe("n.conflict-laptop-20261217T093005.md");
    expect(local.text("n.md")).toBe("mine");
    expect(local.text(c.conflictPath)).toBe("theirs");
    expect(remote.text("n.md")).toBe("mine");
    expect(remote.text(c.conflictPath)).toBe("theirs");
    // Settled: the next run does nothing.
    const again = await sync();
    expect(again.conflicts).toEqual([]);
    expect(again.uploaded).toEqual([]);
  });

  it("identical independent creations are not a conflict", async () => {
    local.put("same.md", "X");
    remote.put("same.md", "X");
    const r = await sync();
    expect(r.conflicts).toEqual([]);
    expect(r.uploaded).toEqual([]);
    expect(r.downloaded).toEqual([]);
  });

  it("first sync of two different vaults keeps both versions", async () => {
    local.put("Welcome.md", "laptop welcome");
    remote.put("Welcome.md", "phone welcome");
    const r = await sync();
    expect(r.conflicts[0].reason).toBe("both-created");
    expect(local.text("Welcome.md")).toBe("laptop welcome");
    expect(local.text(r.conflicts[0].conflictPath)).toBe("phone welcome");
  });

  it("follows deletes to the trash / recycle bin", async () => {
    local.put("gone-here.md", "1");
    local.put("gone-there.md", "2");
    local.put("keep.md", "3");
    await sync();
    local.files.delete("gone-here.md");
    remote.files.delete("gone-there.md");
    const r = await sync();
    expect(r.deletedRemote).toEqual(["gone-here.md"]);
    expect(remote.binned).toEqual(["gone-here.md"]);
    expect(r.deletedLocal).toEqual(["gone-there.md"]);
    expect(local.trashed).toEqual(["gone-there.md"]);
    expect(state.files["gone-here.md"]).toBeUndefined();
    expect(state.files["gone-there.md"]).toBeUndefined();
  });

  it("an edit beats a delete on the other side", async () => {
    local.put("x.md", "v1");
    local.put("y.md", "v1");
    await sync();
    remote.files.delete("x.md");
    local.put("x.md", "edited here");
    local.files.delete("y.md");
    remote.put("y.md", "edited there");
    const r = await sync();
    expect(remote.text("x.md")).toBe("edited here");
    expect(local.text("y.md")).toBe("edited there");
    expect(r.deletedLocal).toEqual([]);
    expect(r.deletedRemote).toEqual([]);
  });

  it("never overwrites a note with unsaved editor edits", async () => {
    local.put("open.md", "v1");
    await sync();
    remote.put("open.md", "remote v2");
    const r = await sync({ isDirty: (p) => p === "open.md" });
    expect(local.text("open.md")).toBe("v1");
    expect(r.conflicts[0]).toMatchObject({ path: "open.md", reason: "unsaved-edits" });
    expect(local.text(r.conflicts[0].conflictPath)).toBe("remote v2");
    // The editor then saves its edits; next run uploads them without a 2nd conflict.
    local.put("open.md", "my edits");
    const r2 = await sync();
    expect(r2.conflicts).toEqual([]);
    expect(r2.uploaded).toEqual(["open.md"]);
    expect(remote.text("open.md")).toBe("my edits");
  });

  it("diverts a download when the file changed during the sync (autosave race)", async () => {
    local.put("race.md", "v1");
    await sync();
    remote.put("race.md", "remote");
    let fired = false;
    local.afterStat = (p) => {
      if (p === "race.md" && !fired) { fired = true; local.put("race.md", "typed just now"); }
    };
    const r = await sync();
    expect(local.text("race.md")).toBe("typed just now");
    expect(r.conflicts[0].reason).toBe("edited-while-syncing");
    expect(local.text(r.conflicts[0].conflictPath)).toBe("remote");
  });

  it("stops before mass deletion unless allowed", async () => {
    for (let i = 0; i < 20; i++) local.put(`n${i}.md`, String(i));
    await sync();
    remote.files.clear(); // e.g. remote folder renamed or emptied
    await expect(sync()).rejects.toBeInstanceOf(MassDeleteError);
    expect(local.files.size).toBe(20);
    const r = await sync({ allowMassDelete: true });
    expect(r.deletedLocal).toHaveLength(20);
    expect(local.trashed).toHaveLength(20);
  });

  it("small deletions are fine without confirmation", async () => {
    for (let i = 0; i < 20; i++) local.put(`n${i}.md`, String(i));
    await sync();
    local.files.delete("n1.md");
    local.files.delete("n2.md");
    const r = await sync();
    expect(r.deletedRemote.sort()).toEqual(["n1.md", "n2.md"]);
  });

  it("a failed file is reported and retried next run", async () => {
    local.put("ok.md", "1");
    local.put("bad.md", "2");
    remote.failUpload = (p) => (p === "bad.md" ? new Error("boom") : null);
    const r = await sync();
    expect(r.errors).toEqual([{ path: "bad.md", message: "boom" }]);
    expect(state.files["bad.md"]).toBeUndefined();
    remote.failUpload = undefined;
    const r2 = await sync();
    expect(r2.uploaded).toEqual(["bad.md"]);
  });

  it("losing an upload race is retried as a merge next run", async () => {
    local.put("r.md", "v1");
    await sync();
    local.put("r.md", "local v2");
    // Remote changes between list and upload.
    const realUpload = remote.upload.bind(remote);
    remote.upload = async (p, b, e) => {
      if (p === "r.md" && e) remote.put("r.md", "remote v2");
      remote.upload = realUpload;
      return realUpload(p, b, e);
    };
    const r = await sync();
    expect(r.errors[0].path).toBe("r.md");
    const r2 = await sync();
    expect(r2.conflicts[0].path).toBe("r.md");
    expect(remote.text("r.md")).toBe("local v2");
    expect(local.text(r2.conflicts[0].conflictPath)).toBe("remote v2");
  });

  it("skips device-local and temp files", async () => {
    local.put(".grimoire/cloud-sync/gdrive-x.json", "{}");
    local.put(".git/HEAD", "ref");
    local.put("notes/.DS_Store", "x");
    local.put("notes/.grimoire-tmp-1-abc", "x");
    local.put("notes/.Big.pdf.icloud", "x");
    local.put(".obsidian/workspace.json", "{}");
    local.put(".obsidian/app.json", "{}");
    local.put("notes/real.md", "x");
    const r = await sync();
    expect(r.uploaded.sort()).toEqual([".obsidian/app.json", "notes/real.md"]);
  });
});

describe("isSyncablePath", () => {
  it("rejects traversal and absolute paths", () => {
    expect(isSyncablePath("../x.md")).toBe(false);
    expect(isSyncablePath("/etc/passwd")).toBe(false);
    expect(isSyncablePath("a//b.md")).toBe(false);
    expect(isSyncablePath("Wait... what.md")).toBe(true);
  });
});
