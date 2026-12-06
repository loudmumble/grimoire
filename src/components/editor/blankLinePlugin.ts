/**
 * Blank-line preservation + tight-list serialization.
 *
 * WHY: CommonMark parsing discards blank-line runs — they exist only as line
 * gaps between block positions. Milkdown therefore collapsed every extra
 * blank line the moment a note was edited (one keystroke anywhere rewrote the
 * whole file), and blank lines typed in Edit mode (empty paragraphs)
 * serialized to unstable newline runs that vanished on the next reopen.
 * Obsidian preserves this spacing; Grimoire's contract is parity.
 *
 * Parse side (`remarkPreserveBlankLinesPlugin`): a remark transformer that
 * runs on the freshly parsed mdast, while node positions still describe the
 * source text. For each pair of adjacent top-level blocks separated by more
 * than one blank line, it inserts one empty paragraph per EXTRA blank line.
 * Empty paragraphs render as visible blank lines in ProseMirror, so Edit
 * mode now displays the note's real spacing. Transformers only run during
 * parse (`processor.run`), never during `stringify`, so this cannot affect
 * serialization of other constructs.
 *
 * Serialize side: milkdown's preserve-empty-line mode (active in this
 * preset) serializes an empty ProseMirror paragraph as a paragraph whose
 * only child is the html node "<br />", so the saved markdown contains a
 * line holding just "<br />" between two blank lines. cleanContent removes
 * that solo line together with its newline, leaving exactly one extra blank
 * line per empty paragraph — the inverse of the parse-side mapping, so the
 * round-trip is byte-stable. (Converting "<br />" to "\n" instead — the old
 * generic rule — left one newline too many, and the gap grew on every
 * parse→save cycle.)
 *
 * `grimoireFlowJoin` (wired into remarkStringifyOptionsCtx in
 * GrimoireEditor) additionally emits a single newline after a bare empty
 * paragraph (no children, or only empty text) for the doc-end case where
 * preserve-empty-line is bypassed.
 *
 * The same join also fixes list spacing: milkdown's bullet_list/list_item
 * parseMarkdown store `spread` as the STRING "true"/"false" (upstream type
 * bug). mdast-util-to-markdown's default join only honours boolean spread,
 * and the truthy string "false" fell through to the loose-list default —
 * every tight list gained blank lines between its items on save. The join
 * coerces string spread to its intended meaning, and treats list_item's
 * schema-default `spread: true` (boolean — what freshly typed or
 * Tab-indented items carry) as tight, matching Obsidian.
 */
import { $remark } from "@milkdown/utils";
import type { Node as MdastNode, Parent as MdastParent } from "unist";
import type { Join } from "mdast-util-to-markdown";

/** One empty paragraph per extra blank line between adjacent root blocks. */
export function materializeBlankLines(tree: MdastNode): void {
  const root = tree as MdastParent;
  if (!Array.isArray(root.children)) return;
  for (let i = 0; i < root.children.length - 1; i++) {
    const cur = root.children[i];
    const next = root.children[i + 1];
    const endLine = cur.position?.end.line;
    const startLine = next.position?.start.line;
    if (endLine === undefined || startLine === undefined) continue;
    // One blank line is the normal block separator; each line beyond that
    // is user-intended spacing.
    const extra = startLine - endLine - 2;
    if (extra > 0) {
      const empties = Array.from({ length: extra }, () => ({
        type: "paragraph",
        children: [],
      } as MdastNode));
      root.children.splice(i + 1, 0, ...empties);
      i += extra;
    }
  }
}

export const remarkPreserveBlankLinesPlugin = $remark(
  "remarkPreserveBlankLines",
  () => () => materializeBlankLines
);

function isEmptyParagraph(node: MdastNode): boolean {
  if (node.type !== "paragraph") return false;
  const children = (node as MdastParent).children;
  if (!children || children.length === 0) return true;
  // Milkdown serializes an empty ProseMirror paragraph as a paragraph whose
  // only child is an empty text node — still a blank line in the output.
  return children.every(
    (c) => c.type === "text" && !(c as MdastNode & { value?: string }).value
  );
}

export const grimoireFlowJoin: Join = (left, right, parent) => {
  // Materialized blank line: default '\n\n' before it + single '\n' after it
  // serializes one empty paragraph as exactly one extra blank line.
  if (isEmptyParagraph(left)) return 0;

  if ("spread" in parent) {
    // Adjacent paragraphs inside an item must keep their blank-line
    // separator or they merge into one paragraph on reparse — defer to the
    // default join's paragraph exception.
    if (left.type === "paragraph" && right.type === "paragraph") return undefined;
    // Widen: the runtime value is a string for parsed lists (upstream bug),
    // even though mdast types declare boolean.
    const spread: boolean | string | null | undefined = parent.spread;
    if (typeof spread === "string") return spread === "true" ? 1 : 0;
    if (parent.type === "listItem" && spread === true) return 0;
  }
  return undefined;
};
