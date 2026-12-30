import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  app: { on: vi.fn() },
}));

import {
  acquireVaultLock,
  releaseVaultLock,
  lockPathFor,
  setLockDirForTests,
  setBootIdForTests,
} from "../vaultLock";

describe("vaultLock machine-local locking", () => {
  let tmpRoot: string;
  let lockDir: string;
  let vaultDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-vlock-"));
    lockDir = path.join(tmpRoot, "locks");
    vaultDir = path.join(tmpRoot, "vault");
    fs.mkdirSync(vaultDir, { recursive: true });
    setLockDirForTests(lockDir);
    setBootIdForTests("boot-current-1");
  });

  afterEach(() => {
    releaseVaultLock(vaultDir);
    setLockDirForTests(null);
    setBootIdForTests(undefined);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("stores lock files in machine-local lockDir and ignores legacy synced <vault>/.grimoire/.lock files", () => {
    // Simulate a .lock file synced from another device inside the vault
    const legacyDir = path.join(vaultDir, ".grimoire");
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyLock = path.join(legacyDir, ".lock");
    fs.writeFileSync(
      legacyLock,
      JSON.stringify({ pid: 4242, host: "other-laptop.local", startedAt: Date.now() }),
      "utf-8",
    );

    const res = acquireVaultLock(vaultDir);
    expect(res.ok).toBe(true);

    const lp = lockPathFor(vaultDir);
    expect(lp.startsWith(lockDir)).toBe(true);
    expect(fs.existsSync(lp)).toBe(true);
    // Does not delete/mutate the synced legacy file inside the vault
    expect(fs.existsSync(legacyLock)).toBe(true);

    releaseVaultLock(vaultDir);
    expect(fs.existsSync(lp)).toBe(false);
  });

  it("maps symlinked and canonical vault paths to the exact same lock file", () => {
    const symlinkVault = path.join(tmpRoot, "vault-link");
    fs.symlinkSync(
      vaultDir,
      symlinkVault,
      process.platform === "win32" ? "junction" : "dir",
    );

    expect(lockPathFor(symlinkVault)).toBe(lockPathFor(vaultDir));
    expect(acquireVaultLock(symlinkVault).ok).toBe(true);
    // Re-acquiring through canonical path in the same process succeeds as already held
    expect(acquireVaultLock(vaultDir).ok).toBe(true);
    releaseVaultLock(vaultDir);
    expect(fs.existsSync(lockPathFor(vaultDir))).toBe(false);
  });

  it("reclaims stale locks from a dead PID on the same host", () => {
    fs.mkdirSync(lockDir, { recursive: true });
    const lp = lockPathFor(vaultDir);
    fs.writeFileSync(
      lp,
      JSON.stringify({
        pid: 999_999_999,
        host: os.hostname(),
        startedAt: Date.now(),
        bootId: "boot-current-1",
        nonce: "dead-1",
      }),
      "utf-8",
    );

    const res = acquireVaultLock(vaultDir);
    expect(res.ok).toBe(true);
    expect(res.reclaimed).toBe(true);
  });

  it("reclaims stale locks from a previous boot even if the PID was recycled to a live process", () => {
    fs.mkdirSync(lockDir, { recursive: true });
    const lp = lockPathFor(vaultDir);
    // Use parent PID (guaranteed alive, distinct from process.pid)
    const liveOtherPid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : 1;
    fs.writeFileSync(
      lp,
      JSON.stringify({
        pid: liveOtherPid,
        host: os.hostname(),
        startedAt: Date.now(),
        bootId: "boot-previous-0",
        nonce: "preboot-1",
      }),
      "utf-8",
    );

    const res = acquireVaultLock(vaultDir);
    expect(res.ok).toBe(true);
    expect(res.reclaimed).toBe(true);
  });

  it("never reclaims a live same-host owner due to wall-clock steps when bootId matches", () => {
    fs.mkdirSync(lockDir, { recursive: true });
    const lp = lockPathFor(vaultDir);
    const liveOtherPid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : 1;
    // Simulate a huge forward wall-clock / NTP step (startedAt looks 1 year in the past)
    const ancientWallClock = Date.now() - 365 * 24 * 60 * 60 * 1000;
    fs.writeFileSync(
      lp,
      JSON.stringify({
        pid: liveOtherPid,
        host: os.hostname(),
        startedAt: ancientWallClock,
        bootId: "boot-current-1",
        nonce: "live-1",
      }),
      "utf-8",
    );

    const res = acquireVaultLock(vaultDir);
    expect(res.ok).toBe(false);
    expect(res.heldBy?.pid).toBe(liveOtherPid);
  });

  it("reclaims corrupt lock files cleanly", () => {
    fs.mkdirSync(lockDir, { recursive: true });
    const lp = lockPathFor(vaultDir);
    fs.writeFileSync(lp, "{not valid json", "utf-8");

    const res = acquireVaultLock(vaultDir);
    expect(res.ok).toBe(true);
    expect(res.reclaimed).toBe(true);
  });
});
