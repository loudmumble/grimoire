import { ipcMain } from "electron";
import { execFile } from "child_process";
import { promisify } from "util";
import * as fs from "fs";
import * as path from "path";
import { assertAllowedVault, isAllowedPath } from "./pathRegistry";
import { hasParentSegment } from "./pathSafety";

const execFileAsync = promisify(execFile);

const SAFE_COMMIT_RE = /^(HEAD|[0-9a-fA-F]{4,40})$/;

function validateVault(vault: string) {
  if (!path.isAbsolute(vault)) throw new Error("Vault path must be absolute");
  assertAllowedVault(vault);
  if (!fs.existsSync(vault)) throw new Error(`Vault does not exist: ${vault}`);
}

function validateCommit(commit: string): string {
  const c = (commit || "").trim();
  if (!SAFE_COMMIT_RE.test(c)) {
    throw new Error("Invalid git commit reference");
  }
  return c;
}

function validateRelPath(vault: string, rel: string): string {
  if (!rel || hasParentSegment(rel)) throw new Error("Invalid relative path");
  const full = path.resolve(vault, rel);
  if (!isAllowedPath(full)) throw new Error("Path escapes vault root");
  return full;
}

async function git(vault: string, args: string[], safeConfig = true): Promise<string> {
  validateVault(vault);
  const safeFlags = safeConfig
    ? ["-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.hooksPath=/dev/null"]
    : [];
  try {
    const { stdout } = await execFileAsync("git", ["-C", vault, ...safeFlags, ...args], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 30000,
    });
    return stdout;
  } catch (err) {
    // execFile's message is just the command line. Git's own words (missing
    // user.name, nothing to commit, …) are what the user can act on.
    const { stderr, stdout } = err as { stderr?: string; stdout?: string };
    const reason = stderr?.trim() || stdout?.trim();
    throw reason ? new Error(reason) : err;
  }
}

export function registerGitHandlers() {
  ipcMain.handle("git_status", async (_event, args: { vault: string }) => {
    try {
      const inside = (await git(args.vault, ["rev-parse", "--is-inside-work-tree"])).trim();
      if (inside !== "true") return { branch: "", changes: [], is_git_repo: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const gitMissing = /ENOENT/.test(msg);
      return { branch: "", changes: [], is_git_repo: false, git_missing: gitMissing };
    }
    const out = await git(args.vault, ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]);
    const parts = out.split("\0");
    let branch = "";
    const changes: { path: string; status: string; staged: boolean }[] = [];
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (!entry) continue;
      if (entry.startsWith("## ")) {
        const head = entry.slice(3);
        const m = head.match(/^No commits yet on (.+)$/);
        branch = m ? m[1] : head.split("...")[0].split(" ")[0];
        continue;
      }
      const x = entry[0];
      const y = entry[1];
      const file = entry.slice(3);
      if (x === "R" || x === "C") i++;
      if (x === "?" && y === "?") {
        changes.push({ path: file, status: "?", staged: false });
        continue;
      }
      const xy = `${x}${y}`;
      if (xy === "DD" || xy === "AU" || xy === "UD" || xy === "UA" || xy === "DU" || xy === "AA" || xy === "UU") {
        changes.push({ path: file, status: xy, staged: false });
        continue;
      }
      if (x !== " ") {
        changes.push({ path: file, status: x, staged: true });
      }
      if (y !== " ") {
        changes.push({ path: file, status: y, staged: false });
      }
    }
    return { branch, changes, is_git_repo: true };
  });

  ipcMain.handle("git_init", async (_event, args: { vault: string }) => {
    await git(args.vault, ["init"]);
    const gitignorePath = validateRelPath(args.vault, ".gitignore");
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf-8") : "";
    if (!existing.split("\n").includes(".grimoire/")) {
      fs.writeFileSync(gitignorePath, existing + (existing && !existing.endsWith("\n") ? "\n" : "") + ".grimoire/\n");
    }
  });

  ipcMain.handle("git_log", async (_event, args: { vault: string; maxCount?: number }) => {
    const max = Math.min(Math.max(Math.floor(args.maxCount ?? 50), 1), 1000);
    try {
      const sep = "\x1f";
      const out = await git(args.vault, [
        "log", `--max-count=${max}`,
        `--format=%H${sep}%h${sep}%an${sep}%ae${sep}%at${sep}%s`,
      ]);
      return out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [hash, short_hash, author, email, ts, message] = line.split(sep);
          const timestamp = parseInt(ts) * 1000;
          const d = new Date(timestamp);
          const pad = (n: number) => String(n).padStart(2, "0");
          const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
          return { hash, short_hash, author, email, timestamp, date, message };
        });
    } catch {
      return [];
    }
  });

  ipcMain.handle("git_diff", async (_event, args: { vault: string; filePath?: string; cached?: boolean }) => {
    if (!args.filePath) {
      try { return await git(args.vault, args.cached ? ["diff", "--cached"] : ["diff"]); } catch { return ""; }
    }
    const rel = args.filePath;
    if (hasParentSegment(rel)) throw new Error("Invalid file path");
    if (args.cached === true) {
      try {
        const d = await git(args.vault, ["diff", "--no-color", "--cached", "--", rel]);
        if (d) return d;
      } catch { /* ignore */ }
      return "";
    }
    if (args.cached === false) {
      try {
        const d = await git(args.vault, ["diff", "--no-color", "--", rel]);
        if (d) return d;
      } catch { /* ignore */ }
      try {
        const full = validateRelPath(args.vault, rel);
        const content = fs.readFileSync(full, "utf-8");
        return `new file: ${rel}\n` + content.split("\n").map((l) => "+" + l).join("\n");
      } catch {
        return "";
      }
    }
    try {
      const d = await git(args.vault, ["diff", "--no-color", "HEAD", "--", rel]);
      if (d) return d;
    } catch { /* no HEAD yet, or path unknown to git */ }
    try {
      const d = await git(args.vault, ["diff", "--no-color", "--cached", "--", rel]);
      if (d) return d;
    } catch { /* ignore */ }
    try {
      const full = validateRelPath(args.vault, rel);
      const content = fs.readFileSync(full, "utf-8");
      return `new file: ${rel}\n` + content.split("\n").map((l) => "+" + l).join("\n");
    } catch {
      return "";
    }
  });

  ipcMain.handle("git_commit", async (_event, args: { vault: string; message: string }) => {
    const out = await git(args.vault, ["commit", "-m", args.message], true);
    return out;
  });

  ipcMain.handle("git_stage", async (_event, args: { vault: string; filePath: string }) => {
    if (args.filePath !== "." && hasParentSegment(args.filePath)) throw new Error("Invalid file path");
    await git(args.vault, ["add", "--", args.filePath]);
  });

  ipcMain.handle("git_unstage", async (_event, args: { vault: string; filePath: string }) => {
    if (hasParentSegment(args.filePath)) throw new Error("Invalid file path");
    try {
      await git(args.vault, ["reset", "HEAD", "--", args.filePath]);
    } catch {
      // Initial repo with no HEAD commit yet
      await git(args.vault, ["rm", "--cached", "--", args.filePath]);
    }
  });

  ipcMain.handle("git_add_to_gitignore", async (_event, args: { vault: string; pattern: string }) => {
    validateVault(args.vault);
    const gitignorePath = validateRelPath(args.vault, ".gitignore");
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf-8") : "";
    if (!existing.split("\n").includes(args.pattern)) {
      fs.writeFileSync(gitignorePath, existing + (existing && !existing.endsWith("\n") ? "\n" : "") + args.pattern + "\n");
    }
  });

  ipcMain.handle("git_show_file", async (_event, args: { vault: string; filePath: string; commit: string }) => {
    const commit = validateCommit(args.commit);
    const rel = path.isAbsolute(args.filePath) ? path.relative(args.vault, args.filePath) : args.filePath;
    if (hasParentSegment(rel)) throw new Error("Invalid file path");
    const repoRel = rel.split(path.sep).join("/");
    return await git(args.vault, ["show", `${commit}:${repoRel}`, "--"]);
  });

  ipcMain.handle("git_commit_file_diff", async (_event, args: { vault: string; filePath: string; commit: string }) => {
    const commit = validateCommit(args.commit);
    const rel = path.isAbsolute(args.filePath) ? path.relative(args.vault, args.filePath) : args.filePath;
    if (hasParentSegment(rel)) throw new Error("Invalid file path");
    const repoRel = rel.split(path.sep).join("/");
    try {
      return await git(args.vault, ["show", "--format=", "--no-color", commit, "--", repoRel]);
    } catch {
      return "";
    }
  });

  ipcMain.handle("git_file_log", async (_event, args: { vault: string; filePath: string; maxCount?: number }) => {
    if (hasParentSegment(args.filePath)) throw new Error("Invalid file path");
    const max = Math.min(Math.max(Math.floor(args.maxCount ?? 20), 1), 500);
    try {
      const sep = "\x1f";
      const out = await git(args.vault, [
        "log", `--max-count=${max}`, "--follow",
        `--format=%H${sep}%an${sep}%ae${sep}%at${sep}%s`,
        "--", args.filePath,
      ]);
      return out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [hash, author, email, timestamp, message] = line.split(sep);
          return { hash, author, email, timestamp: parseInt(timestamp) * 1000, message };
        });
    } catch {
      return [];
    }
  });
}
