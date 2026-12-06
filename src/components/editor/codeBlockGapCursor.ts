import { $prose } from "@milkdown/utils";
import { keymap } from "prosemirror-keymap";
import { GapCursor, gapCursor } from "@milkdown/prose/gapcursor";
import type { Command, EditorState } from "@milkdown/prose/state";

// The gap-cursor plugin AND the GapCursor class MUST come from the same module
// instance, or `selection instanceof GapCursor` in the plugin's renderer fails
// and the cursor we create is never drawn. So we use @milkdown/prose/gapcursor
// for both (not @milkdown/plugin-cursor, which bundles its own copy).
export const gapCursorBase = $prose(() => gapCursor());

// gapCursor() renders and manages gap cursors, but by DESIGN it never offers one
// between two adjacent textblocks — a normal caret can move straight from one
// into the other, so gapcursor defers. Two adjacent code blocks are exactly that
// case, which leaves no caret position "outside" the fences to start a line
// between them (you'd have to use Source mode). This keymap covers only that gap:
// at the very end/start of a code block whose sibling is another code block,
// ArrowDown/ArrowUp places the GapCursor between them. It's a pure selection — no
// document node is added, so the source file is untouched until the user types.

const isCode = (n: { type: { name: string } } | null | undefined) =>
  !!n && n.type.name === "code_block";

const gapDown: Command = (state: EditorState, dispatch) => {
  const { $head, empty } = state.selection;
  if (!empty || !isCode($head.parent)) return false;
  if ($head.parentOffset !== $head.parent.content.size) return false; // not at block end
  const $after = state.doc.resolve($head.after($head.depth));
  if (!isCode($after.nodeAfter)) return false;
  if (dispatch) dispatch(state.tr.setSelection(new GapCursor($after)).scrollIntoView());
  return true;
};

const gapUp: Command = (state: EditorState, dispatch) => {
  const { $head, empty } = state.selection;
  if (!empty || !isCode($head.parent)) return false;
  if ($head.parentOffset !== 0) return false; // not at block start
  const $before = state.doc.resolve($head.before($head.depth));
  if (!isCode($before.nodeBefore)) return false;
  if (dispatch) dispatch(state.tr.setSelection(new GapCursor($before)).scrollIntoView());
  return true;
};

// Returns false everywhere except that exact edge, so normal arrow movement is
// untouched. Paired with gapCursorBase (same module), which draws the cursor and
// handles typing/leaving it.
export const codeBlockGapCursorKeymap = $prose(() =>
  keymap({ ArrowDown: gapDown, ArrowUp: gapUp }),
);
