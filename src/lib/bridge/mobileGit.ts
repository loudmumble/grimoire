/**
 * On-device Git engine for Android / Capacitor powered by `isomorphic-git`
 * over `@capacitor/filesystem`.
 *
 * Lazy-imported by `capacitor.ts` only when a `git_*` command is invoked so
 * desktop Electron bundles pay zero bytes.
 */

import git from "isomorphic-git";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";

const VAULT_DIR = Directory.ExternalStorage;

function normalizePath(p: string): string {
  return p.replace(/^\/+/, "").replace(/\/+/g, "/");
}

function makeEnoent(p: string): NodeJS.ErrnoException {
  const err = new Error(`ENOENT: no such file or directory, '${p}'`) as NodeJS.ErrnoException;
  err.code = "ENOENT";
  return err;
}

function makeEexist(p: string): NodeJS.ErrnoException {
  const err = new Error(`EEXIST: file already exists, '${p}'`) as NodeJS.ErrnoException;
  err.code = "EEXIST";
  return err;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Minimal Node `fs.promises`-compatible adapter backed by `@capacitor/filesystem`
 * for `isomorphic-git`.
 */
function createCapacitorGitFs() {
  const promises = {
    async readFile(filepath: string, options?: string | { encoding?: string }) {
      const path = normalizePath(filepath);
      const enc = typeof options === "string" ? options : options?.encoding;
      try {
        if (enc === "utf8" || enc === "utf-8") {
          const res = await Filesystem.readFile({ path, directory: VAULT_DIR, encoding: Encoding.UTF8 });
          return typeof res.data === "string" ? res.data : await res.data.text();
        }
        const res = await Filesystem.readFile({ path, directory: VAULT_DIR });
        const b64 = typeof res.data === "string" ? res.data : "";
        return base64ToUint8(b64);
      } catch {
        throw makeEnoent(filepath);
      }
    },

    async writeFile(filepath: string, data: Uint8Array | string, options?: string | { encoding?: string }) {
      const path = normalizePath(filepath);
      const enc = typeof options === "string" ? options : options?.encoding;
      if (typeof data === "string" || enc === "utf8" || enc === "utf-8") {
        await Filesystem.writeFile({
          path,
          directory: VAULT_DIR,
          data: typeof data === "string" ? data : new TextDecoder().decode(data),
          encoding: Encoding.UTF8,
          recursive: true,
        });
      } else {
        await Filesystem.writeFile({
          path,
          directory: VAULT_DIR,
          data: uint8ToBase64(data),
          recursive: true,
        });
      }
    },

    async unlink(filepath: string) {
      const path = normalizePath(filepath);
      try {
        await Filesystem.deleteFile({ path, directory: VAULT_DIR });
      } catch {
        throw makeEnoent(filepath);
      }
    },

    async readdir(filepath: string) {
      const path = normalizePath(filepath);
      try {
        const res = await Filesystem.readdir({ path, directory: VAULT_DIR });
        return res.files.map((f) => f.name);
      } catch {
        throw makeEnoent(filepath);
      }
    },

    async mkdir(filepath: string) {
      const path = normalizePath(filepath);
      try {
        await Filesystem.mkdir({ path, directory: VAULT_DIR, recursive: true });
      } catch (err) {
        const msg = String(err);
        if (msg.includes("exist")) throw makeEexist(filepath);
        throw err;
      }
    },

    async rmdir(filepath: string) {
      const path = normalizePath(filepath);
      try {
        await Filesystem.rmdir({ path, directory: VAULT_DIR, recursive: true });
      } catch {
        throw makeEnoent(filepath);
      }
    },

    async stat(filepath: string) {
      const path = normalizePath(filepath);
      try {
        const s = await Filesystem.stat({ path, directory: VAULT_DIR });
        const isDir = s.type === "directory";
        const mtimeMs = s.mtime ?? Date.now();
        return {
          type: isDir ? "dir" : "file",
          mode: isDir ? 0o40755 : 0o100644,
          size: s.size ?? 0,
          ino: 0,
          mtimeMs,
          ctimeMs: s.ctime ?? mtimeMs,
          uid: 1,
          gid: 1,
          dev: 1,
          isFile: () => !isDir,
          isDirectory: () => isDir,
          isSymbolicLink: () => false,
        };
      } catch {
        throw makeEnoent(filepath);
      }
    },

    async lstat(filepath: string) {
      return promises.stat(filepath);
    },

    async readlink() {
      throw makeEnoent("symlink");
    },

    async symlink() {
      throw new Error("Symlinks not supported on Android storage");
    },
  };

  return { promises };
}

const fs = createCapacitorGitFs();

function vaultDir(vault: string): string {
  return "/" + normalizePath(vault);
}

async function isGitRepo(dir: string): Promise<boolean> {
  try {
    await fs.promises.stat(`${dir}/.git`);
    return true;
  } catch {
    return false;
  }
}

export async function handleMobileGit(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const vault = String(args.vault ?? "");
  const dir = vaultDir(vault);

  switch (cmd) {
    case "git_init": {
      await git.init({ fs, dir, defaultBranch: "main" });
      return "Initialized empty Git repository";
    }

    case "git_status": {
      if (!(await isGitRepo(dir))) {
        return { branch: "", changes: [], is_git_repo: false };
      }
      let branch = "main";
      try {
        branch = (await git.currentBranch({ fs, dir })) || "main";
      } catch {
        // empty repo
      }
      const matrix = await git.statusMatrix({ fs, dir });
      const changes: Array<{ path: string; status: string; staged: boolean }> = [];
      for (const [filepath, head, workdir, stage] of matrix) {
        if (head === 1 && workdir === 1 && stage === 1) continue;
        if (head === 0 && workdir === 2 && stage === 0) {
          changes.push({ path: filepath, status: "untracked", staged: false });
        } else if (head === 0 && stage === 2) {
          changes.push({ path: filepath, status: "added", staged: true });
        } else if (workdir === 0) {
          changes.push({ path: filepath, status: "deleted", staged: stage === 0 });
        } else if (head === 1 && workdir === 2) {
          changes.push({ path: filepath, status: "modified", staged: stage === 2 });
        } else if (stage !== head) {
          changes.push({ path: filepath, status: "modified", staged: true });
        }
      }
      return { branch, changes, is_git_repo: true };
    }

    case "git_stage": {
      const filePath = String(args.filePath ?? ".");
      if (filePath === "." || filePath === "*") {
        const matrix = await git.statusMatrix({ fs, dir });
        for (const [filepath, head, workdir, stage] of matrix) {
          if (head === 1 && workdir === 1 && stage === 1) continue;
          if (workdir === 0) {
            await git.remove({ fs, dir, filepath });
          } else {
            await git.add({ fs, dir, filepath });
          }
        }
      } else {
        await git.add({ fs, dir, filepath: normalizePath(filePath) });
      }
      return undefined;
    }

    case "git_unstage": {
      const filePath = normalizePath(String(args.filePath ?? ""));
      if (!filePath) return undefined;
      await git.resetIndex({ fs, dir, filepath: filePath });
      return undefined;
    }

    case "git_commit": {
      const message = String(args.message ?? "").trim() || "Update notes";
      const sha = await git.commit({
        fs,
        dir,
        message,
        author: { name: "Grimoire", email: "grimoire@local" },
      });
      return sha;
    }

    case "git_log": {
      if (!(await isGitRepo(dir))) return [];
      const maxCount = Number(args.maxCount ?? 30);
      try {
        const commits = await git.log({ fs, dir, depth: maxCount });
        return commits.map((c) => ({
          hash: c.oid,
          short_hash: c.oid.slice(0, 7),
          message: c.commit.message.trim(),
          author: c.commit.author.name,
          email: c.commit.author.email,
          timestamp: c.commit.author.timestamp,
          date: new Date(c.commit.author.timestamp * 1000).toISOString(),
        }));
      } catch {
        return [];
      }
    }

    case "git_file_log": {
      if (!(await isGitRepo(dir))) return [];
      const filePath = normalizePath(String(args.filePath ?? ""));
      const maxCount = Number(args.maxCount ?? 20);
      try {
        const commits = await git.log({ fs, dir, filepath: filePath, depth: maxCount });
        return commits.map((c) => ({
          hash: c.oid,
          short_hash: c.oid.slice(0, 7),
          message: c.commit.message.trim(),
          author: c.commit.author.name,
          email: c.commit.author.email,
          timestamp: c.commit.author.timestamp,
          date: new Date(c.commit.author.timestamp * 1000).toISOString(),
        }));
      } catch {
        return [];
      }
    }

    case "git_show_file": {
      const filePath = normalizePath(String(args.filePath ?? ""));
      const commit = String(args.commit ?? "HEAD");
      const oid = commit === "HEAD" ? await git.resolveRef({ fs, dir, ref: "HEAD" }) : commit;
      const { blob } = await git.readBlob({ fs, dir, oid, filepath: filePath });
      return new TextDecoder().decode(blob);
    }

    case "git_diff": {
      const filePath = args.filePath ? normalizePath(String(args.filePath)) : "";
      if (!filePath) return "";
      let oldText = "";
      try {
        const oid = await git.resolveRef({ fs, dir, ref: "HEAD" });
        const { blob } = await git.readBlob({ fs, dir, oid, filepath: filePath });
        oldText = new TextDecoder().decode(blob);
      } catch {
        // untracked / initial file
      }
      let newText = "";
      try {
        newText = String(await fs.promises.readFile(`${dir}/${filePath}`, "utf8"));
      } catch {
        // deleted
      }
      const oldLines = oldText.split(/\r?\n/);
      const newLines = newText.split(/\r?\n/);
      const out: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
      const max = Math.max(oldLines.length, newLines.length);
      for (let i = 0; i < max; i++) {
        const a = oldLines[i];
        const b = newLines[i];
        if (a === b) {
          if (a !== undefined) out.push(` ${a}`);
        } else {
          if (a !== undefined) out.push(`-${a}`);
          if (b !== undefined) out.push(`+${b}`);
        }
      }
      return out.join("\n");
    }

    case "git_commit_file_diff": {
      const filePath = normalizePath(String(args.filePath ?? ""));
      const commit = String(args.commit ?? "HEAD");
      try {
        const oid = commit === "HEAD" ? await git.resolveRef({ fs, dir, ref: "HEAD" }) : commit;
        const { blob } = await git.readBlob({ fs, dir, oid, filepath: filePath });
        const text = new TextDecoder().decode(blob);
        return text.split(/\r?\n/).map((l) => `+${l}`).join("\n");
      } catch {
        return "";
      }
    }

    case "git_add_to_gitignore": {
      const pattern = String(args.pattern ?? "").trim();
      if (!pattern) return undefined;
      const ignorePath = `${dir}/.gitignore`;
      let existing = "";
      try {
        existing = String(await fs.promises.readFile(ignorePath, "utf8"));
      } catch {
        // create new .gitignore
      }
      if (!existing.split(/\r?\n/).includes(pattern)) {
        const next = existing ? `${existing.trimEnd()}\n${pattern}\n` : `${pattern}\n`;
        await fs.promises.writeFile(ignorePath, next, "utf8");
      }
      return undefined;
    }

    default:
      return undefined;
  }
}
