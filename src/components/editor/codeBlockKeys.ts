import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import type { Node as PmNode, ResolvedPos } from "@milkdown/prose/model";
import { indentCode, outdentCode } from "./navigationKeymap";

/** Class of the language field in the code block header (see codeBlockPlugin). */
export const CODE_LANG_CLASS = "grimoire-custom-codeblock-lang";

const isCode = (n: PmNode | null | undefined): boolean => !!n && n.type.name === "code_block";

/** Position of the code block holding the selection, or null. */
export function codeBlockPosAtSelection(state: EditorState): number | null {
  const { $from, $to } = state.selection;
  return isCode($from.parent) && $from.sameParent($to) ? $from.before() : null;
}

/** Put the caret in a code block's language field. False if it isn't on screen. */
export function focusCodeLanguage(view: EditorView, blockPos: number): boolean {
  const dom = view.nodeDOM(blockPos);
  const input = dom instanceof HTMLElement ? dom.querySelector<HTMLInputElement>(`.${CODE_LANG_CLASS}`) : null;
  if (!input) return false;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  return true;
}

/** Turn an empty code block back into an ordinary paragraph. */
export function dissolveEmptyCodeBlock(view: EditorView, blockPos: number): boolean {
  const { state } = view;
  const node = state.doc.nodeAt(blockPos);
  if (!node || !isCode(node) || node.content.size > 0) return false;
  const tr = state.tr.setNodeMarkup(blockPos, state.schema.nodes.paragraph, {});
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, blockPos + 1)).scrollIntoView());
  view.focus();
  return true;
}

function moveCaret(view: EditorView, pos: number, dropEmpty: PmNode | null, dropAt: number): void {
  let tr = view.state.tr;
  if (dropEmpty) tr = tr.delete(dropAt, dropAt + dropEmpty.nodeSize);
  tr = tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(pos)));
  view.dispatch(tr.scrollIntoView());
}

/** The block is alone in its parent, so deleting it would leave an invalid parent. */
const removable = ($pos: ResolvedPos) => $pos.parent.content.size === 0 && $pos.node(-1).childCount > 1;

function handleBackspace(view: EditorView, $from: ResolvedPos): boolean {
  if ($from.parentOffset !== 0) return false;
  if (isCode($from.parent)) {
    const pos = $from.before();
    // The character "before" the code is the fence line, so step onto it
    // instead of joining the code into the previous block.
    if (!dissolveEmptyCodeBlock(view, pos)) focusCodeLanguage(view, pos);
    return true;
  }
  if ($from.depth < 1) return false;
  const before = $from.before();
  const prev = view.state.doc.resolve(before).nodeBefore;
  if (!isCode(prev)) return false;
  // Text after a fence is never pulled into the code; the caret moves there.
  moveCaret(view, before - 1, removable($from) ? $from.parent : null, before);
  return true;
}

function handleDelete(view: EditorView, $from: ResolvedPos): boolean {
  if ($from.parentOffset !== $from.parent.content.size || $from.depth < 1) return false;
  const after = $from.after();
  const next = view.state.doc.resolve(after).nodeAfter;
  if (isCode($from.parent)) {
    // Never merge what follows into the code; only clear an empty line.
    if (next?.isTextblock && next.content.size === 0 && !isCode(next)
      && after + next.nodeSize < view.state.doc.content.size) {
      view.dispatch(view.state.tr.delete(after, after + next.nodeSize));
    }
    return true;
  }
  if (!isCode(next)) return false;
  moveCaret(view, after + 1, removable($from) ? $from.parent : null, $from.before());
  return true;
}

/**
 * Backspace/Delete at the edges of a code block, and Tab inside one.
 *
 * ProseMirror's defaults join neighbouring textblocks, which for a code block
 * destroyed it: Backspace at its first character poured the code into the
 * paragraph above as ordinary text and dropped the language. In Obsidian that
 * keystroke lands on the ``` line, so here it moves to the language field.
 */
export const codeBlockKeysPlugin = $prose(
  () =>
    new Plugin({
      key: new PluginKey("grimoire-codeblock-keys"),
      props: {
        handleKeyDown(view, event) {
          // Before the list keys: in a list item those would move the item instead.
          if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
            return (event.shiftKey ? outdentCode : indentCode)(view.state, view.dispatch);
          }
          if (event.key !== "Backspace" && event.key !== "Delete") return false;
          const { selection } = view.state;
          if (!(selection instanceof TextSelection) || !selection.empty) return false;
          return event.key === "Backspace"
            ? handleBackspace(view, selection.$from)
            : handleDelete(view, selection.$from);
        },
      },
    }),
);
