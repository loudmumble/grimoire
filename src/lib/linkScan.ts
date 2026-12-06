/**
 * Pure matchers for backlinks and unlinked mentions, shared by the Electron
 * IPC handlers and the Capacitor bridge so both platforms give the same
 * answers. electron/ipc/linkScan.ts is an identical copy (the Electron build
 * can't import from src/).
 */

export interface LinkHit {
  path: string;
  snippet: string;
}

/** Strip a trailing .md and any folder prefix: "Folder/Note.md" → "note". */
function linkTargetName(target: string): string {
  const t = target.trim().replace(/\\/g, "/").replace(/\.md$/i, "");
  return t.slice(t.lastIndexOf("/") + 1).toLowerCase();
}

/**
 * Index of the first wikilink in `content` that points at the note titled
 * `title` (or at `notePath`, its vault-relative path), else -1. Matches
 * [[Title]], [[Title|alias]], [[Title#heading]], [[Title^block]],
 * [[folder/Title]] and ![[Title]] embeds, case-insensitively.
 */
export function findBacklinkIndex(content: string, title: string, notePath?: string): number {
  const want = title.trim().toLowerCase();
  if (!want) return -1;
  const wantPath = notePath ? notePath.replace(/\\/g, "/").replace(/\.md$/i, "").toLowerCase() : "";
  const linkRe = /\[\[([^\]|#^]+)(?:[#|^][^\]]*)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(content)) !== null) {
    const raw = m[1].trim().replace(/\\/g, "/").replace(/\.md$/i, "").toLowerCase();
    if (raw === want || (wantPath && raw === wantPath)) return m.index;
    // [[folder/Note]] — a path link whose last segment is the title.
    if (raw.includes("/") && linkTargetName(raw) === want) {
      // When we know the note's own path, a path link must actually lead to it.
      if (!wantPath || wantPath.endsWith("/" + raw) || wantPath === raw) return m.index;
    }
  }
  return -1;
}

/**
 * Index of the first plain-text mention of `title` that is NOT already
 * inside a wikilink or code, else -1. Titles shorter than 3 characters are
 * ignored (too noisy).
 */
export function findUnlinkedMentionIndex(content: string, title: string): number {
  const t = title.trim();
  if (t.length < 3) return -1;
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentionRe = new RegExp(`(?<![\\w/#])(${esc})(?![\\w])`, "i");
  const masked = content
    .replace(/```[\s\S]*?```/g, (x) => " ".repeat(x.length))
    .replace(/`[^`\n]*`/g, (x) => " ".repeat(x.length))
    .replace(/\[\[[^\]]+\]\]/g, (x) => " ".repeat(x.length));
  const m = mentionRe.exec(masked);
  return m ? m.index : -1;
}

/** One-line context around `idx`, about 40 chars either side. */
export function snippetAround(content: string, idx: number, len: number): string {
  const start = Math.max(0, idx - 40);
  return (start > 0 ? "…" : "") +
    content.slice(start, idx + len + 40).replace(/\n+/g, " ").trim() + "…";
}
