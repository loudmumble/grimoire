import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

export interface LaunchTarget {
  vault: string;
  name: string;
  /** Vault-relative path of a note to open (note ids are relative paths). */
  noteId?: string;
}

const VAULT_MARKERS = [".grimoire", ".obsidian"];
const NOTE_EXTS = new Set([".md", ".markdown", ".txt", ".excalidraw", ".canvas", ".html", ".htm", ".pdf"]);

/** Nearest ancestor of `dir` that looks like a vault, else `dir` itself. */
function findVaultRoot(dir: string): string {
  const home = path.resolve(os.homedir());
  let cur = path.resolve(dir);
  for (;;) {
    if (VAULT_MARKERS.some((m) => {
      try { return fs.statSync(path.join(cur, m)).isDirectory(); } catch { return false; }
    })) return cur;
    const up = path.dirname(cur);
    if (up === cur || cur === home) break;
    cur = up;
  }
  return path.resolve(dir);
}

/**
 * What to open from the command line, e.g. the file manager's "Open with
 * Grimoire" (the .desktop entry passes paths via %F). A folder opens as a
 * vault; a note opens its vault (the nearest folder with .grimoire/ or
 * .obsidian/, else the note's own folder) and then the note. Flags and
 * anything that doesn't exist are ignored; the first usable path wins.
 */
export function parseLaunchTarget(args: string[], cwd: string): LaunchTarget | null {
  for (const arg of args) {
    if (!arg || arg.startsWith("-")) continue;
    let p = arg;
    if (p.startsWith("file://")) {
      try { p = fileURLToPath(p); } catch { continue; }
    }
    const full = path.resolve(cwd, p);
    let st: fs.Stats;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      return { vault: full, name: path.basename(full) || full };
    }
    if (st.isFile() && NOTE_EXTS.has(path.extname(full).toLowerCase())) {
      const vault = findVaultRoot(path.dirname(full));
      return {
        vault,
        name: path.basename(vault) || vault,
        noteId: path.relative(vault, full).split(path.sep).join("/"),
      };
    }
  }
  return null;
}
