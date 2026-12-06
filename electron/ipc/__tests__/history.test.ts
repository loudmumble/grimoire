import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  captureSnapshot,
  listSnapshots,
  readSnapshot,
  restoreSnapshot,
  moveToTrash,
  listTrash,
  restoreTrashItem,
  emptyTrash,
} from "../history";

describe("Local File Recovery Snapshots & Vault Trash", () => {
  let tmpVault: string;

  beforeEach(() => {
    tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-history-"));
  });

  afterEach(() => {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  it("captures throttled snapshots, reads them, and restores reversibly", async () => {
    const noteRel = "Projects/roadmap.md";
    const noteFull = path.join(tmpVault, noteRel);
    fs.mkdirSync(path.dirname(noteFull), { recursive: true });
    fs.writeFileSync(noteFull, "# Version 2\nUpdated body", "utf-8");

    const t0 = Date.now() - 600_000;
    expect(await captureSnapshot(tmpVault, noteRel, "# Version 1\nOriginal body", { nowMs: t0 })).toBe(true);
    // Within 2-minute throttle window -> skipped
    expect(await captureSnapshot(tmpVault, noteRel, "# Version 1.5", { nowMs: t0 + 30_000 })).toBe(false);
    // Past 2-minute throttle window -> captured
    expect(await captureSnapshot(tmpVault, noteRel, "# Version 1.9", { nowMs: t0 + 180_000 })).toBe(true);

    const snaps = await listSnapshots(tmpVault, noteRel);
    expect(snaps).toHaveLength(2);
    expect(snaps[0].timestamp).toBe(t0 + 180_000);

    const v1Content = await readSnapshot(tmpVault, noteRel, snaps[1].id);
    expect(v1Content).toContain("Original body");

    await restoreSnapshot(tmpVault, noteRel, snaps[1].id);
    expect(fs.readFileSync(noteFull, "utf-8")).toBe("# Version 1\nOriginal body");
    // Restoring also snapshotted the pre-restore Version 2 state
    const snapsAfter = await listSnapshots(tmpVault, noteRel);
    expect(snapsAfter.length).toBeGreaterThanOrEqual(3);
  });

  it("soft-deletes to .trash/, lists, restores to original path, and empties trash", async () => {
    const rel = "Notes/important.md";
    const full = path.join(tmpVault, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "# Important\nDo not lose", "utf-8");

    const entry = await moveToTrash(tmpVault, rel);
    expect(fs.existsSync(full)).toBe(false);
    expect(entry.originalPath).toBe(rel);

    const items = await listTrash(tmpVault);
    expect(items).toHaveLength(1);
    expect(items[0].originalPath).toBe(rel);

    const restored = await restoreTrashItem(tmpVault, entry.id);
    expect(restored.restoredPath).toBe(rel);
    expect(fs.readFileSync(full, "utf-8")).toBe("# Important\nDo not lose");

    // Trash another file and empty trash
    await moveToTrash(tmpVault, rel);
    const emptied = await emptyTrash(tmpVault);
    expect(emptied.removed).toBe(1);
    expect(await listTrash(tmpVault)).toHaveLength(0);
  });

  it("blocks path traversal and invalid snapshot/trash IDs", async () => {
    await expect(readSnapshot(tmpVault, "a.md", "../evil.md")).rejects.toThrow(/Invalid snapshot id/);
    await expect(restoreTrashItem(tmpVault, "../../etc/passwd")).rejects.toThrow(/Invalid trash id/);
    await expect(moveToTrash(tmpVault, "../../etc/passwd")).rejects.toThrow(/Path traversal blocked/);
  });

  it("serializes concurrent restores for identical originalPath without overwriting either file", async () => {
    const rel = "Notes/dup.md";
    const full = path.join(tmpVault, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });

    fs.writeFileSync(full, "Version A", "utf-8");
    const t1 = await moveToTrash(tmpVault, rel);
    fs.writeFileSync(full, "Version B", "utf-8");
    const t2 = await moveToTrash(tmpVault, rel);

    const [r1, r2] = await Promise.all([
      restoreTrashItem(tmpVault, t1.id),
      restoreTrashItem(tmpVault, t2.id),
    ]);

    expect(r1.restoredPath).not.toBe(r2.restoredPath);
    const c1 = fs.readFileSync(path.join(tmpVault, r1.restoredPath), "utf-8");
    const c2 = fs.readFileSync(path.join(tmpVault, r2.restoredPath), "utf-8");
    expect(new Set([c1, c2])).toEqual(new Set(["Version A", "Version B"]));
  });
});
