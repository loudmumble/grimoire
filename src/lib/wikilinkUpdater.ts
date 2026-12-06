import type { Note } from "@/store";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Scan all notes for wikilinks referencing the old title/path and return
 * updated content for each affected note.
 */
export function updateWikilinks(
  notes: Note[],
  oldTitle: string,
  oldPath: string,
  newTitle: string,
  newPath: string,
): { noteId: string; newContent: string }[] {
  const results: { noteId: string; newContent: string }[] = [];
  const oldPathNoExt = oldPath.replace(/\.md$/, "");
  const newPathNoExt = newPath.replace(/\.md$/, "");

  // Build patterns for all possible wikilink references
  const refs = new Set<string>();
  refs.add(oldTitle);
  if (oldPathNoExt !== oldTitle) refs.add(oldPathNoExt);
  // Also match the filename without folder path
  const oldFilename = oldPathNoExt.split("/").pop();
  if (oldFilename && oldFilename !== oldTitle) refs.add(oldFilename);

  // Build a single regex matching any of the old references. Link targets
  // resolve case-insensitively (as in Obsidian), and a link may carry a
  // heading (#Heading) or block (^id) suffix before an optional |alias — all
  // of these must be rewritten, or the rename leaves broken links (P0-4).
  const alts = [...refs].sort((a, b) => b.length - a.length).map(escapeRegex).join("|");
  const pattern = new RegExp(
    `\\[\\[(${alts})([#^][^\\]|]*)?(?:\\|([^\\]]+))?\\]\\]`,
    "gi"
  );
  const same = (a: string, b: string | undefined) => b !== undefined && a.toLowerCase() === b.toLowerCase();

  for (const note of notes) {
    // Don't update the renamed note itself
    if (note.path === oldPath || note.id === oldPath) continue;
    pattern.lastIndex = 0; // reset before test
    if (!pattern.test(note.content)) continue;

    pattern.lastIndex = 0; // reset before replace
    const newContent = note.content.replace(pattern, (_match, ref: string, suffix: string | undefined, alias: string | undefined) => {
      // Determine what the new reference should be
      let newRef: string;
      if (same(ref, oldTitle)) {
        newRef = newTitle;
      } else if (same(ref, oldPathNoExt)) {
        newRef = newPathNoExt;
      } else {
        // Filename match — use new title
        newRef = newTitle;
      }
      const tail = suffix ?? "";
      return alias ? `[[${newRef}${tail}|${alias}]]` : `[[${newRef}${tail}]]`;
    });

    if (newContent !== note.content) {
      results.push({ noteId: note.id, newContent });
    }
  }

  return results;
}
