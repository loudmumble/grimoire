import { buildRenamedPath } from "@/lib/fileTypes";

const UNTITLED_FILENAME_RE = /^Untitled(?:-\d+)?\.md$/i;
const UNTITLED_TITLE_RE = /^Untitled(?:-\d+)?$/i;
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const H1_LINE_RE = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const UNTITLED_H1_RE = /^#[ \t]+Untitled(?:-\d+)?[ \t]*$/i;

const MAX_AUTO_TITLE_LENGTH = 120;

/**
 * True when a vault-relative path is a newly created markdown note whose
 * filename is still the default `Untitled.md` or `Untitled-N.md`.
 */
export function isUntitledNotePath(path: string): boolean {
  if (!path) return false;
  const lastSlash = path.lastIndexOf("/");
  const basename = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  return UNTITLED_FILENAME_RE.test(basename);
}

/**
 * Extracts a clean, filename-safe title from the first non-empty line after
 * optional YAML frontmatter if that line is a level-1 ATX heading (`# Title`).
 * Returns `null` if there is no H1 heading, if it is empty after sanitizing,
 * or if it is still `Untitled` / `Untitled-N`.
 */
export function extractTitleFromHeading(content: string): string | null {
  if (!content) return null;
  const withoutFm = content.replace(FRONTMATTER_RE, "");
  const lines = withoutFm.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0);
  if (!firstNonEmpty) return null;

  const match = firstNonEmpty.match(H1_LINE_RE);
  if (!match) return null;

  const cleaned = match[1]
    .replace(/[/\\]/g, "-")
    .replace(/[<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim()
    .slice(0, MAX_AUTO_TITLE_LENGTH)
    .trim();

  if (!cleaned || UNTITLED_TITLE_RE.test(cleaned)) return null;
  return cleaned;
}

/**
 * Computes a collision-safe renamed path (preserving folder and extension) and
 * corresponding display title. If `dir/Title.md` already exists, picks
 * `dir/Title 2.md`, `dir/Title 3.md`, etc.
 */
export function buildUniqueRenamedPath(
  currentPath: string,
  desiredTitle: string,
  existingPaths: Iterable<string>,
): { path: string; title: string } {
  const taken = new Set<string>();
  const currentLower = currentPath.toLowerCase();
  for (const p of existingPaths) {
    const lower = p.toLowerCase();
    if (lower !== currentLower) taken.add(lower);
  }

  let candidateTitle = desiredTitle.trim() || "Untitled";
  let candidatePath = buildRenamedPath(currentPath, candidateTitle);
  let suffix = 2;
  while (taken.has(candidatePath.toLowerCase())) {
    candidateTitle = `${desiredTitle.trim() || "Untitled"} ${suffix}`;
    candidatePath = buildRenamedPath(currentPath, candidateTitle);
    suffix++;
  }

  const basename = candidatePath.split("/").pop() ?? candidateTitle;
  const dot = basename.lastIndexOf(".");
  const finalTitle = dot > 0 ? basename.slice(0, dot) : basename;
  return { path: candidatePath, title: finalTitle };
}

/**
 * Replaces a default `# Untitled` (or `# Untitled-N`) first heading with
 * `# <newTitle>`, preserving optional YAML frontmatter, line endings, and body.
 * Returns `null` if the note's first heading is not a default Untitled heading
 * or already matches `newTitle`.
 */
export function replaceUntitledHeading(content: string, newTitle: string): string | null {
  const trimmedTitle = newTitle.trim();
  if (!trimmedTitle || UNTITLED_TITLE_RE.test(trimmedTitle)) return null;

  const fmMatch = content.match(FRONTMATTER_RE);
  const prefix = fmMatch ? fmMatch[0] : "";
  const rest = content.slice(prefix.length);

  // Preserve leading blank lines between frontmatter and the H1 line
  const leadingBlankMatch = rest.match(/^(?:[ \t]*\r?\n)*/);
  const leadingBlanks = leadingBlankMatch ? leadingBlankMatch[0] : "";
  const afterBlanks = rest.slice(leadingBlanks.length);

  const eolIdx = afterBlanks.search(/\r?\n/);
  const firstLine = eolIdx === -1 ? afterBlanks : afterBlanks.slice(0, eolIdx);
  const trailing = eolIdx === -1 ? "" : afterBlanks.slice(eolIdx);

  if (!UNTITLED_H1_RE.test(firstLine)) return null;

  return `${prefix}${leadingBlanks}# ${trimmedTitle}${trailing}`;
}

/**
 * Returns every ancestor folder path for a folder or file path so deeply nested
 * folders expand cleanly in the sidebar tree (without trailing slashes).
 *
 * Examples:
 * - `ancestorFolderPaths("a/b/")` -> `["a", "a/b"]`
 * - `ancestorFolderPaths("a/b/Untitled.md", true)` -> `["a", "a/b"]`
 * - `ancestorFolderPaths("")` -> `[]`
 */
export function ancestorFolderPaths(folderOrFilePath: string, isFile = false): string[] {
  const normalized = folderOrFilePath.replace(/^\/+|\/+$/g, "");
  if (!normalized) return [];
  const parts = normalized.split("/").filter(Boolean);
  const limit = isFile ? parts.length - 1 : parts.length;
  const result: string[] = [];
  for (let i = 1; i <= limit; i++) {
    result.push(parts.slice(0, i).join("/"));
  }
  return result;
}

/**
 * True when a note should bypass the active sidebar search filter so newly
 * created notes stay visible in the tree/list until their filename is set.
 */
export function shouldKeepNoteUnfiltered(
  note: { id: string; path: string },
  pendingRenameNoteId: string | null,
  activeNoteId: string | null,
): boolean {
  if (pendingRenameNoteId && note.id === pendingRenameNoteId) return true;
  if (activeNoteId && note.id === activeNoteId && isUntitledNotePath(note.path)) return true;
  return false;
}
