import { $prose } from "@milkdown/utils";
import { PluginKey, type Command } from "@milkdown/prose/state";
import { AllSelection, TextSelection } from "@milkdown/prose/state";
import { keymap } from "prosemirror-keymap";
import { sinkListItem, liftListItem } from "prosemirror-schema-list";
import { goToNextCell, isInTable } from "prosemirror-tables";

import { useStore } from "@/store";

/* ProseMirror's baseKeymap only binds Enter/Delete/Backspace/Mod-a.
 * Home, End, Ctrl+Home, Ctrl+End, Ctrl+Shift+Home, Ctrl+Shift+End
 * are silently swallowed in the WYSIWYG editor without explicit bindings.
 * This plugin provides those navigation shortcuts, plus Tab/Shift-Tab
 * for inserting/outdenting indentation in note content. */

const NAV_KEY = new PluginKey("grimoire-navigation-keymap");

const cursorDocStart: Command = (state, dispatch) => {
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, 0, 0)).scrollIntoView());
  return true;
};

const cursorDocEnd: Command = (state, dispatch) => {
  const end = state.doc.content.size;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, end, end)).scrollIntoView());
  return true;
};

const selectDocStart: Command = (state, dispatch) => {
  const { anchor } = state.selection;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, 0, anchor)).scrollIntoView());
  return true;
};

const selectDocEnd: Command = (state, dispatch) => {
  const { anchor } = state.selection;
  const end = state.doc.content.size;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, anchor, end)).scrollIntoView());
  return true;
};

const selectAllDoc: Command = (state, dispatch) => {
  dispatch?.(state.tr.setSelection(new AllSelection(state.doc)).scrollIntoView());
  return true;
};

/* A code block is a SINGLE textblock whose text contains literal "\n"
 * characters, so the "line start/end" of the cursor is delimited by those
 * newlines — not by the textblock boundary. For ordinary paragraphs (which
 * never contain "\n") these helpers collapse to the textblock boundary, so
 * the behavior is identical to the old code there. Without this, Home/End
 * inside a code block jumped to the top/bottom of the whole block. */
function lineStartPos(state: import("@milkdown/prose/state").EditorState): number {
  const $head = state.doc.resolve(state.selection.head);
  const blockStart = $head.pos - $head.parentOffset;
  const before = $head.parent.textContent.slice(0, $head.parentOffset);
  const nl = before.lastIndexOf("\n");
  return blockStart + nl + 1; // nl === -1 → blockStart
}

function lineEndPos(state: import("@milkdown/prose/state").EditorState): number {
  const $head = state.doc.resolve(state.selection.head);
  const blockStart = $head.pos - $head.parentOffset;
  const after = $head.parent.textContent.slice($head.parentOffset);
  const nl = after.indexOf("\n");
  return nl === -1 ? blockStart + $head.parent.content.size : $head.pos + nl;
}

const cursorLineStart: Command = (state, dispatch) => {
  const lineStart = lineStartPos(state);
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, lineStart)).scrollIntoView());
  return true;
};

const cursorLineEnd: Command = (state, dispatch) => {
  const lineEnd = lineEndPos(state);
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, lineEnd)).scrollIntoView());
  return true;
};

const selectLineStart: Command = (state, dispatch) => {
  const { anchor } = state.selection;
  const lineStart = lineStartPos(state);
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, anchor, lineStart)).scrollIntoView());
  return true;
};

const selectLineEnd: Command = (state, dispatch) => {
  const { anchor } = state.selection;
  const lineEnd = lineEndPos(state);
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, anchor, lineEnd)).scrollIntoView());
  return true;
};

function getTabSize(): number {
  try {
    return useStore.getState().tabSize || 4;
  } catch {
    return 4;
  }
}

/** Tab in the last cell of a table: add a row and go to its first cell. */
const addRowAtTableEnd: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const { $from } = state.selection;
  let depth = $from.depth;
  while (depth > 0 && $from.node(depth).type.name !== "table") depth--;
  const table = $from.node(depth);
  const { table_row: rowType, table_cell: cellType, paragraph } = state.schema.nodes;
  const lastRow = table.lastChild;
  if (depth === 0 || !lastRow || !rowType || !cellType) return false;
  const cells = Array.from({ length: lastRow.childCount }, (_, i) =>
    cellType.create({ alignment: lastRow.child(i).attrs.alignment ?? null }, paragraph.create()));
  const at = $from.after(depth) - 1;
  const tr = state.tr.insert(at, rowType.create(null, cells));
  dispatch?.(tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1))).scrollIntoView());
  return true;
};

/** Start positions of the code lines the selection touches, or null outside a code block. */
function codeLineStarts(state: import("@milkdown/prose/state").EditorState): number[] | null {
  const { $from, $to } = state.selection;
  if ($from.parent.type.name !== "code_block" || !$from.sameParent($to)) return null;
  const text = $from.parent.textContent;
  const starts = [text.lastIndexOf("\n", $from.parentOffset - 1) + 1];
  if ($from.parentOffset === 0) starts[0] = 0;
  for (let i = text.indexOf("\n", $from.parentOffset); i >= 0 && i + 1 < $to.parentOffset; i = text.indexOf("\n", i + 1)) {
    starts.push(i + 1);
  }
  return starts.map((s) => $from.start() + s);
}

/** Ctrl+K: turn the selection into a [[link]], or start one at the caret. */
const insertWikilink: Command = (state, dispatch) => {
  const { from, to, $from, $to } = state.selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock || $from.parent.type.spec.code) return false;
  const text = state.doc.textBetween(from, to);
  const tr = state.tr.insertText(`[[${text}]]`, from, to);
  dispatch?.(tr.setSelection(TextSelection.create(tr.doc, text ? from + text.length + 4 : from + 2)));
  return true;
};

/** Tab in a code block: spaces at the caret, or one more indent on each selected line. */
export const indentCode: Command = (state, dispatch) => {
  const lines = codeLineStarts(state);
  if (!lines) return false;
  const spaces = " ".repeat(getTabSize());
  let tr = state.tr;
  if (state.selection.empty) tr = tr.insertText(spaces);
  else for (const at of lines.reverse()) tr = tr.insertText(spaces, at);
  dispatch?.(tr);
  return true;
};

/** Shift+Tab in a code block: one indent less on each selected line. */
export const outdentCode: Command = (state, dispatch) => {
  const lines = codeLineStarts(state);
  if (!lines) return false;
  const indent = new RegExp(`^(?:\\t| {1,${getTabSize()}})`);
  let tr = state.tr;
  for (const at of lines.reverse()) {
    const n = (indent.exec(state.doc.textBetween(at, state.selection.$from.end()))?.[0] ?? "").length;
    if (n > 0) tr = tr.delete(at, at + n);
  }
  if (tr.docChanged) dispatch?.(tr);
  return true; // never let Shift+Tab leave the editor from inside code
};

const insertTab: Command = (state, dispatch) => {
  // In a table cell: advance to the next cell.
  if (goToNextCell(1)(state, dispatch)) return true;
  if (addRowAtTableEnd(state, dispatch)) return true;
  // In a list item: sink it (increase nesting) instead of inserting spaces.
  const listItemType = state.schema.nodes.list_item;
  if (listItemType && sinkListItem(listItemType)(state, dispatch)) return true;

  const tabSize = getTabSize();
  const spaces = " ".repeat(tabSize);
  const { from, to } = state.selection;
  if (from !== to) {
    const { doc } = state;
    let tr = state.tr;
    const linePositions = new Map<number, { from: number; to: number }>();
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) {
        const lineStart = pos + 1;
        const lineEnd = pos + node.nodeSize - 1;
        if (lineStart >= from || lineEnd <= to || (lineStart <= from && lineEnd >= to)) {
          linePositions.set(lineStart, { from: lineStart, to: lineEnd });
        }
      }
      return true;
    });
    const sortedLines = [...linePositions.values()].sort((a, b) => a.from - b.from);
    let offset = 0;
    for (const line of sortedLines) {
      tr = tr.insert(line.from + offset, state.schema.text(spaces));
      offset += tabSize;
    }
    dispatch?.(tr);
    return true;
  }
  dispatch?.(state.tr.insertText(spaces, from));
  return true;
};

const outdentTab: Command = (state, dispatch) => {
  // In a table cell: go to the previous cell.
  if (goToNextCell(-1)(state, dispatch)) return true;
  // In a list item: lift it (decrease nesting) instead of removing spaces.
  const listItemType = state.schema.nodes.list_item;
  if (listItemType && liftListItem(listItemType)(state, dispatch)) return true;

  const tabSize = getTabSize();
  const { from, to } = state.selection;
  const { doc } = state;

  const fromLine = doc.resolve(from);
  const toLine = doc.resolve(to);
  const lineStarts: number[] = [];
  doc.nodesBetween(fromLine.start(), toLine.end(), (node, pos) => {
    if (node.isTextblock) {
      lineStarts.push(pos + 1);
      return false;
    }
    return true;
  });

  if (lineStarts.length === 0) {
    lineStarts.push(fromLine.start());
  }

  let tr = state.tr;
  let totalRemoved = 0;
  for (const rawStart of lineStarts) {
    const start = rawStart - totalRemoved;
    let count = 0;
    for (let j = 0; j < tabSize && start + j < doc.content.size; j++) {
      if (doc.textBetween(start + j, start + j + 1) === " ") {
        count++;
      } else {
        break;
      }
    }
    if (count > 0) {
      tr = tr.delete(start, start + count);
      totalRemoved += count;
    }
  }

  if (tr.docChanged) {
    dispatch?.(tr);
    return true;
  }
  return false;
};

export const navigationKeymapPlugin = $prose(() => keymap({
  "Mod-Home": cursorDocStart,
  "Mod-End": cursorDocEnd,
  "Mod-Shift-Home": selectDocStart,
  "Mod-Shift-End": selectDocEnd,
  "Mod-a": selectAllDoc,
  "Mod-k": insertWikilink,
  Home: cursorLineStart,
  End: cursorLineEnd,
  "Shift-Home": selectLineStart,
  "Shift-End": selectLineEnd,
  Tab: insertTab,
  "Shift-Tab": outdentTab,
}));

export { NAV_KEY };