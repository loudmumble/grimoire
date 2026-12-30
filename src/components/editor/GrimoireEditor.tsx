import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import FindBar, { buildTextMap } from "./FindBar";
import AIFloatingToolbar from "./AIFloatingToolbar";
import { Milkdown, MilkdownProvider, useEditor, useInstance } from "@milkdown/react";
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, parserCtx, rootCtx, serializerCtx, remarkStringifyOptionsCtx } from "@milkdown/core";
import { $prose } from "@milkdown/utils";
import { commonmark, createCodeBlockInputRule, emphasisStarInputRule, hardbreakFilterNodes, insertHrInputRule, strongInputRule } from "@milkdown/preset-commonmark";
import { emphasisStarFixInputRule, strongStarFixInputRule, strongUnderscoreFixInputRule } from "./emphasisFix";
import { gfm, remarkGFMPlugin, strikethroughInputRule } from "@milkdown/preset-gfm";
import { strikethroughFixInputRule } from "./strikethroughFix";
import { history } from "@milkdown/plugin-history";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import { clipboard } from "@milkdown/plugin-clipboard";
import { trailing } from "@milkdown/plugin-trailing";
import type { EditorView } from "@milkdown/prose/view";
import { AllSelection, EditorState, Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { wrapIn, lift, toggleMark } from "prosemirror-commands";
import React from "react";
import { useStore, type Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { parseWikilinkTarget, resolveHeadingSection, resolveBlockById } from "@/lib/blockRefs";
import MarkdownPreview from "./MarkdownPreview";
const VimEditor = React.lazy(() => import("./VimEditor"));
const SourceEditor = React.lazy(() => import("./SourceEditor"));
import { wikilinkPlugin } from "./wikilinkPlugin";
import { buildLinkMenu, buildEditorFileItems, linkFromElement, type LinkAtPointer } from "@/components/menus/noteMenus";
import { isMobilePlatform } from "@/lib/noteActions";
import { isMarkdownFile } from "@/lib/fileTypes";
import { isVaultFileLink, openVaultFileLink } from "@/lib/vaultLinks";
import { makeImageEmbedPlugin } from "./imageEmbedPlugin";
import { makeWikilinkAutocompletePlugin } from "./wikilinkAutocomplete";
import { makeCalloutsPlugin } from "./calloutsPlugin";
import { makeNoteEmbedPlugin } from "./noteEmbedPlugin";
import { highlightPlugin } from "./highlightPlugin";
import { taskCheckboxPlugin } from "./taskCheckboxPlugin";
import { latexPlugins } from "./latexPlugin";
import { formatWrapPlugin } from "./formatWrapPlugin";
import { editableCodeBlockPlugin } from "./codeBlockPlugin";
import { listBackspacePlugin } from "./listBackspacePlugin";
import { remarkPreserveBlankLinesPlugin, grimoireFlowJoin } from "./blankLinePlugin";
import { horizontalRuleInputRule } from "./horizontalRule";
import { breakHandler, remarkTableBreaksPlugin } from "./tableBreaks";
import { makeClipboardImagePlugin } from "./clipboardImagePlugin";
import { navigationKeymapPlugin } from "./navigationKeymap";
import { codeBlockGapCursorKeymap, gapCursorBase } from "./codeBlockGapCursor";
import { codeBlockKeysPlugin, codeBlockPosAtSelection, focusCodeLanguage } from "./codeBlockKeys";
import ContextMenu, { MenuItemDef } from "@/components/ContextMenu";
import { buildSpellSuggestionItems, type SpellContext } from "@/lib/spellcheck";
import { buildEditorAISubmenu, type EditorAIAdapter } from "./editorAIActions";
import { useToast } from "@/components/ui/Toast";
import {
  Bold, Italic, Strikethrough, Highlighter, Code, Sigma, MessageSquareOff,
  RemoveFormatting, List, ListOrdered, ListChecks, Heading1, Heading2,
  Heading3, Heading4, Heading5, Heading6, Pilcrow, Quote, Minus, Code2,
  Table, ImageIcon, MessageSquare, Link, ExternalLink, Scissors, Copy,
  ClipboardPaste, ClipboardType, MousePointerClick, X, Wand2, PenLine,
  FileCode2, FilePlus2, Bookmark, Calendar, Clock, Trash2, Plus,
} from "lucide-react";
import "./milkdownTheme.css";

import {
  getActiveEditorView,
  setActiveEditorView,
  setActiveMarkdownGetter,
  registerMarkdownGetter,
  unregisterMarkdownGetter,
  registerEditorViewForNote,
  unregisterEditorViewForNote,
  getEditorViewForNote,
} from "./editorViewRef";
import { cleanContent } from "@/lib/cleanContent";
import { saveNoteViewport, getNoteViewport, isRenamedFrom, scheduleScrollRestore } from "@/lib/noteViewport";

// preset-commonmark's emphasis-star/strong input rules lack CommonMark flanking
// checks ("5 * 3 * 2" italicized " 3 ") — swap for strict versions.
const commonmarkFixed = commonmark.filter(
  (p) => p !== emphasisStarInputRule && p !== strongInputRule && p !== createCodeBlockInputRule && p !== insertHrInputRule
);
// preset-gfm's strikethrough input rule misfires on single/partial tildes —
// swap for the strict double-tilde rule.
const gfmFixed = gfm.filter((p) => p !== strikethroughInputRule);

/* ── Shared EditorView ref for ProseMirror operations ────────────────── */

// Re-export for external consumers
export { getActiveEditorView } from "./editorViewRef";

// Tracks real docChanged transactions on the current ProseMirror EditorState.
// Resets to 0 on every EditorState.create() when switching notes/tabs in-place,
// so any stale 200ms debounced markdownUpdated timer from the outgoing note is
// ignored and can never overwrite the incoming note.
const editRevisionKey = new PluginKey<number>("grimoire-edit-revision");
const editRevisionPlugin = $prose(
  () =>
    new Plugin<number>({
      key: editRevisionKey,
      state: {
        init: () => 0,
        apply: (tr, rev) => (tr.docChanged && tr.getMeta("addToHistory") !== false ? rev + 1 : rev),
      },
    }),
);

interface GrimoireEditorProps {
  noteId: string;
  content: string;
  onChange: (content: string) => void;
  externalVersion?: number;
  contentReady?: boolean;
}

// Includes the blank lines after the closing ---, which the markdown parser
// would otherwise drop from the file on the first edit.
const FM_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

function splitFrontmatter(content: string): { fm: string; body: string } {
  const m = content.match(FM_RE);
  return m ? { fm: m[0], body: content.slice(m[0].length) } : { fm: "", body: content };
}

/* ── Editor context menu helpers (ProseMirror API) ──────────────────── */

const ICON_SIZE = 14;

/** Replace the current selection with `text` via ProseMirror transaction. */
function pmReplaceSelection(text: string): void {
  const view = getActiveEditorView();
  if (!view) return;
  const { state } = view;
  const { from, to } = state.selection;
  const tr = state.tr.replaceWith(from, to, state.schema.text(text));
  view.dispatch(tr);
  view.focus();
}

/** Toggle a ProseMirror mark on the selection, with markdown text fallback. */
function wrapSelection(prefix: string, suffix?: string): void {
  const view = getActiveEditorView();
  if (!view) return;
  const { state } = view;

  // Inline math → real math_inline atom node when supported by schema
  if (prefix === "$" && !suffix && state.schema.nodes.math_inline) {
    const { from, to } = state.selection;
    const selected = state.doc.textBetween(from, to, " ").trim() || "x";
    const mathNode = state.schema.nodes.math_inline.create({ value: selected });
    view.dispatch(state.tr.replaceRangeWith(from, to, mathNode));
    view.focus();
    return;
  }

  const markMap: Record<string, string> = {
    "**": "strong",
    "*": "emphasis",
    "~~": "strike_through",
    "`": "inlineCode",
    "==": "highlight",
  };
  const markName = markMap[prefix];
  if (markName && state.schema.marks[markName] && !suffix) {
    const markType = state.schema.marks[markName];
    const { from, to } = state.selection;
    if (from === to) {
      // Collapsed cursor: toggle stored mark so subsequent typing uses the format
      toggleMark(markType)(state, view.dispatch);
      view.focus();
      return;
    }
    const hasMarkInRange = state.doc.rangeHasMark(from, to, markType);
    const tr = hasMarkInRange
      ? state.tr.removeMark(from, to, markType)
      : state.tr.addMark(from, to, markType.create());
    view.dispatch(tr);
    view.focus();
    return;
  }
  const { from, to } = state.selection;
  const selected = state.doc.textBetween(from, to, "\n");
  const open = prefix, close = suffix ?? prefix;
  // Toggle off if the selection is already wrapped with these markers.
  if (selected.startsWith(open) && selected.endsWith(close) && selected.length > open.length + close.length) {
    view.dispatch(state.tr.insertText(selected.slice(open.length, selected.length - close.length), from, to));
  } else {
    const tr = state.tr.insertText(open + selected + close, from, to);
    // Nothing selected: leave the caret between the markers, ready to type.
    if (from === to) tr.setSelection(TextSelection.create(tr.doc, from + open.length));
    view.dispatch(tr);
  }
  view.focus();
}

/** Collect all top-level block ranges that overlap the selection [from, to]. */
function getBlockRangesInRange(state: import("@milkdown/prose/state").EditorState, from: number, to: number): { from: number; to: number; node: import("@milkdown/prose/model").Node }[] {
  const ranges: { from: number; to: number; node: import("@milkdown/prose/model").Node }[] = [];
  const { doc } = state;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isBlock && !node.isAtom && node.type.spec.group !== "inline") {
      ranges.push({ from: pos, to: pos + node.nodeSize, node });
      return false;
    }
    return true;
  });
  return ranges;
}

/** Check if the selection is entirely inside a specific parent node type. */
function isInsideNodeType(state: import("@milkdown/prose/state").EditorState, nodeType: string): boolean {
  const { $from, $to } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === nodeType) {
      const parentEnd = $from.end(d);
      const parentStart = $from.start(d);
      if ($to.pos <= parentEnd && $to.pos >= parentStart) return true;
    }
  }
  return false;
}

/** Find the depth of the nearest ancestor of a given node type. */
function findAncestorDepth($pos: import("prosemirror-model").ResolvedPos, nodeType: string): number {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === nodeType) return d;
  }
  return -1;
}

/** Lift the selection out of any list (bullet, ordered, or task). Returns true if a lift occurred. */
function liftOutOfLists(view: import("@milkdown/prose/view").EditorView): boolean {
  const listItemType = view.state.schema.nodes.list_item;
  if (!listItemType) return false;

  let lifted = false;

  // Repeatedly lift until no longer inside a list — always dispatch through
  // view.dispatch so Milkdown's listener fires markdownUpdated and marks dirty.
  for (let i = 0; i < 10; i++) {
    const { $from } = view.state.selection;
    let inList = false;
    for (let d = $from.depth; d > 0; d--) {
      const parent = $from.node(d);
      if (parent.type.name === "bullet_list" || parent.type.name === "ordered_list") {
        inList = true;
        break;
      }
    }
    if (!inList) break;

    const cmd = liftListItem(listItemType);
    if (cmd(view.state, (tr) => {
      view.dispatch(tr);
      lifted = true;
    })) {
      continue;
    }
    break;
  }

  return lifted;
}

/** Lift the selection out of a blockquote. */
function liftOutOfBlockquote(view: import("@milkdown/prose/view").EditorView): boolean {
  if (!isInsideNodeType(view.state, "blockquote")) return false;

  let lifted = false;
  for (let i = 0; i < 5; i++) {
    if (!isInsideNodeType(view.state, "blockquote")) break;
    let didLift = false;
    lift(view.state, (tr) => {
      view.dispatch(tr);
      lifted = true;
      didLift = true;
    });
    if (!didLift) break;
  }
  return lifted;
}

/** Set all blocks in the selection to paragraph type. */
function setAllBlocksToParagraph(view: import("@milkdown/prose/view").EditorView): void {
  const { state } = view;
  const { schema } = state;
  if (!schema.nodes.paragraph) return;

  let tr = state.tr;
  const blocks = getBlockRangesInRange(state, state.selection.from, state.selection.to);

  for (const block of blocks) {
    if (block.node.type.name !== "paragraph" && block.node.type.isTextblock) {
      tr = tr.setBlockType(block.from + 1, block.from + 1, schema.nodes.paragraph!);
    }
  }

  if (tr.docChanged) view.dispatch(tr);
}

function applyParagraphFormat(format: string): void {
  const view = getActiveEditorView();
  if (!view) return;
  const { state } = view;
  const { schema } = state;

  const headingMatch = format.match(/^(#{1,6})$/);

  if (headingMatch && schema.nodes.heading) {
    const level = headingMatch[1].length;
    liftOutOfLists(view);
    liftOutOfBlockquote(view);

    const currentState = view.state;
    let tr = currentState.tr;
    const blocks = getBlockRangesInRange(currentState, currentState.selection.from, currentState.selection.to);
    for (const block of blocks) {
      if (block.node.type.isTextblock) {
        tr = tr.setBlockType(block.from + 1, block.from + 1, schema.nodes.heading!, { level });
      }
    }
    if (tr.docChanged) view.dispatch(tr);
    view.focus();
    return;
  }

  if (format === "") {
    liftOutOfLists(view);
    liftOutOfBlockquote(view);
    setAllBlocksToParagraph(view);
    view.focus();
    return;
  }

  if (format === "- " || format === "* " || format === "+ ") {
    const bulletListType = schema.nodes.bullet_list;
    const listItemType = schema.nodes.list_item;
    if (!bulletListType || !listItemType) return;

    if (isInsideNodeType(view.state, "bullet_list")) {
      liftOutOfLists(view);
    } else {
      liftOutOfLists(view);
      liftOutOfBlockquote(view);
      wrapInList(bulletListType)(view.state, view.dispatch);
    }
    view.focus();
    return;
  }

  if (format === "1. ") {
    const orderedListType = schema.nodes.ordered_list;
    const listItemType = schema.nodes.list_item;
    if (!orderedListType || !listItemType) return;

    if (isInsideNodeType(view.state, "ordered_list")) {
      liftOutOfLists(view);
    } else {
      liftOutOfLists(view);
      liftOutOfBlockquote(view);
      wrapInList(orderedListType)(view.state, view.dispatch);
    }
    view.focus();
    return;
  }

  if (format === "- [ ] ") {
    const bulletListType = schema.nodes.bullet_list;
    const listItemType = schema.nodes.list_item;
    if (!bulletListType || !listItemType) return;

    if (isInsideNodeType(view.state, "bullet_list") && isInsideNodeType(view.state, "list_item")) {
      const { $from } = view.state.selection;
      const listItemDepth = findAncestorDepth($from, "list_item");
      if (listItemDepth > 0) {
        const listItemNode = $from.node(listItemDepth);
        // Milkdown GFM uses checked: null for ordinary bullet items and
        // checked: true|false for task items.
        if (listItemNode.attrs.checked != null) {
          liftOutOfLists(view);
          view.focus();
          return;
        }
        // Already an ordinary bullet item → convert innermost/leaf list_item(s) in-place
        const { from, to } = view.state.selection;
        let tr = view.state.tr;
        if (from === to) {
          const itemPos = $from.before(listItemDepth);
          tr = tr.setNodeMarkup(itemPos, undefined, { ...listItemNode.attrs, checked: false });
        } else {
          // Single-pass O(n) leaf list_item detection (nodesBetween visits in pre-order)
          const stack: Array<{ pos: number; end: number; attrs: Record<string, unknown>; isLeaf: boolean }> = [];
          const allItems: Array<{ pos: number; end: number; attrs: Record<string, unknown>; isLeaf: boolean }> = [];
          view.state.doc.nodesBetween(from, to, (node, pos) => {
            if (node.type.name === "list_item") {
              const end = pos + node.nodeSize;
              while (stack.length > 0 && pos >= stack[stack.length - 1].end) {
                stack.pop();
              }
              if (stack.length > 0) {
                stack[stack.length - 1].isLeaf = false;
              }
              const entry = { pos, end, attrs: node.attrs as Record<string, unknown>, isLeaf: true };
              stack.push(entry);
              allItems.push(entry);
            }
            return true;
          });
          for (const item of allItems) {
            if (item.isLeaf) {
              tr = tr.setNodeMarkup(item.pos, undefined, { ...item.attrs, checked: false });
            }
          }
        }
        if (tr.docChanged) view.dispatch(tr);
        view.focus();
        return;
      }
    }

    liftOutOfLists(view);
    liftOutOfBlockquote(view);

    // Milkdown GFM uses bullet_list with checked: false on list_item for task lists
    wrapInList(bulletListType)(view.state, (tr) => {
      let modifiedTr = tr;
      const { from, to } = tr.selection;
      tr.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name === "list_item") {
          modifiedTr = modifiedTr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: false });
          return false;
        }
        // Descend into bullet_list / container nodes to reach list_item
        return true;
      });
      view.dispatch(modifiedTr);
    });
    view.focus();
    return;
  }

  if (format === "> ") {
    const blockquoteType = schema.nodes.blockquote;
    if (!blockquoteType) return;

    if (isInsideNodeType(view.state, "blockquote")) {
      liftOutOfBlockquote(view);
    } else {
      liftOutOfLists(view);
      wrapIn(blockquoteType)(view.state, view.dispatch);
    }
    view.focus();
    return;
  }

  view.focus();
}

/** Insert a block node after the current block (or replacing selection) and focus. */
function insertBlockNode(
  buildNode: (schema: import("@milkdown/prose/model").Schema) => import("@milkdown/prose/model").Node | null,
  focusInside = false,
): void {
  const view = getActiveEditorView();
  if (!view) return;
  const { state } = view;
  const node = buildNode(state.schema);
  if (!node) return;
  const { $to } = state.selection;
  // Insert after the current top-level block so ProseMirror schema constraints are always satisfied
  const insertPos = $to.depth >= 1 ? $to.after(1) : state.doc.content.size;
  let tr = state.tr.insert(insertPos, node);
  if (focusInside) {
    const innerPos = Math.min(insertPos + 1, tr.doc.content.size);
    try {
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(innerPos)));
    } catch { /* fallback to default selection */ }
  } else if (state.schema.nodes.paragraph) {
    const afterPos = insertPos + node.nodeSize;
    if (afterPos >= tr.doc.content.size) {
      tr = tr.insert(afterPos, state.schema.nodes.paragraph.create());
    }
    try {
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(afterPos + 1, tr.doc.content.size))));
    } catch { /* fallback */ }
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function insertHorizontalRule(): void {
  insertBlockNode((schema) => schema.nodes.hr?.create() ?? null);
}

function insertCodeBlock(): void {
  insertBlockNode((schema) => schema.nodes.code_block?.create({ language: "" }) ?? null, true);
}

function insertTable(): void {
  insertBlockNode((schema) => {
    const { table, table_header_row, table_header, table_row, table_cell, paragraph } = schema.nodes;
    if (!table || !table_header_row || !table_header || !table_row || !table_cell || !paragraph) return null;
    const h1 = table_header.create({ alignment: null }, paragraph.create(null, schema.text("Column 1")));
    const h2 = table_header.create({ alignment: null }, paragraph.create(null, schema.text("Column 2")));
    const c1 = table_cell.create({ alignment: null }, paragraph.create());
    const c2 = table_cell.create({ alignment: null }, paragraph.create());
    return table.create(null, [
      table_header_row.create(null, [h1, h2]),
      table_row.create(null, [c1, c2]),
    ]);
  }, true);
}

function insertImage(): void {
  const view = getActiveEditorView();
  if (!view) return;
  const { state } = view;
  const imageType = state.schema.nodes.image;
  if (!imageType) {
    pmReplaceSelection("![alt](url)");
    return;
  }
  const { from, to } = state.selection;
  const alt = state.doc.textBetween(from, to, " ").trim() || "image";
  view.dispatch(state.tr.replaceRangeWith(from, to, imageType.create({ src: "", alt })));
  view.focus();
}

function insertCallout(): void {
  insertBlockNode((schema) => {
    const { blockquote, paragraph } = schema.nodes;
    if (!blockquote || !paragraph) return null;
    return blockquote.create(null, [
      paragraph.create(null, schema.text("[!info] Note")),
      paragraph.create(null, schema.text("Details...")),
    ]);
  }, true);
}

/* ── Menu item builders ──────────────────────────────────────────────── */

function buildFormatSubmenu(): MenuItemDef[] {
  return [
    { label: "Bold", icon: <Bold size={ICON_SIZE} />, shortcut: "Ctrl+B", onClick: () => wrapSelection("**") },
    { label: "Italic", icon: <Italic size={ICON_SIZE} />, shortcut: "Ctrl+I", onClick: () => wrapSelection("*") },
    { label: "Strikethrough", icon: <Strikethrough size={ICON_SIZE} />, onClick: () => wrapSelection("~~") },
    { label: "Highlight", icon: <Highlighter size={ICON_SIZE} />, onClick: () => wrapSelection("==") },
    { separator: true, label: "" },
    { label: "Code", icon: <Code size={ICON_SIZE} />, onClick: () => wrapSelection("`") },
    { label: "Math", icon: <Sigma size={ICON_SIZE} />, onClick: () => wrapSelection("$") },
    { label: "Comment", icon: <MessageSquareOff size={ICON_SIZE} />, onClick: () => wrapSelection("%%") },
    { separator: true, label: "" },
    { label: "Clear formatting", icon: <RemoveFormatting size={ICON_SIZE} />, onClick: () => {
      const view = getActiveEditorView();
      if (!view) return;
      const { state } = view;
      const { from, to } = state.selection;

      const allMarkTypes = Object.values(state.schema.marks);
      let tr = state.tr;
      for (const markType of allMarkTypes) {
        tr = tr.removeMark(from, to, markType);
      }
      if (tr.docChanged) view.dispatch(tr);

      liftOutOfLists(view);
      liftOutOfBlockquote(view);
      setAllBlocksToParagraph(view);
      view.focus();
    }},
  ];
}

function buildParagraphSubmenu(): MenuItemDef[] {
  return [
    { label: "Bullet list", icon: <List size={ICON_SIZE} />, onClick: () => applyParagraphFormat("- ") },
    { label: "Numbered list", icon: <ListOrdered size={ICON_SIZE} />, onClick: () => applyParagraphFormat("1. ") },
    { label: "Task list", icon: <ListChecks size={ICON_SIZE} />, onClick: () => applyParagraphFormat("- [ ] ") },
    { separator: true, label: "" },
    { label: "Heading 1", icon: <Heading1 size={ICON_SIZE} />, onClick: () => applyParagraphFormat("#") },
    { label: "Heading 2", icon: <Heading2 size={ICON_SIZE} />, onClick: () => applyParagraphFormat("##") },
    { label: "Heading 3", icon: <Heading3 size={ICON_SIZE} />, onClick: () => applyParagraphFormat("###") },
    { label: "Heading 4", icon: <Heading4 size={ICON_SIZE} />, onClick: () => applyParagraphFormat("####") },
    { label: "Heading 5", icon: <Heading5 size={ICON_SIZE} />, onClick: () => applyParagraphFormat("#####") },
    { label: "Heading 6", icon: <Heading6 size={ICON_SIZE} />, onClick: () => applyParagraphFormat("######") },
    { separator: true, label: "" },
    { label: "Body", icon: <Pilcrow size={ICON_SIZE} />, onClick: () => applyParagraphFormat("") },
    { label: "Quote", icon: <Quote size={ICON_SIZE} />, onClick: () => applyParagraphFormat("> ") },
  ];
}

function currentDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function currentTimeStr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function insertMathBlock(): void {
  const view = getActiveEditorView();
  if (!view) return;
  // A $$ block is a "latex" code block in this editor (see latexPlugin).
  insertBlockNode((schema) => schema.nodes.code_block?.create({ language: "latex" }) ?? null, true);
}

/** Insert [^n] at the end of the selection and its definition at the end of the note. */
function insertFootnote(): void {
  const view = getActiveEditorView();
  if (!view) return;
  const { state } = view;
  const { footnote_reference: ref, footnote_definition: def, paragraph } = state.schema.nodes;
  if (!ref || !def || !paragraph) return;
  const used = new Set<string>();
  state.doc.descendants((n) => {
    if (n.type === ref || n.type === def) used.add(String(n.attrs.label));
  });
  let n = 1;
  while (used.has(String(n))) n++;
  const label = String(n);
  let tr = state.tr.insert(state.selection.to, ref.create({ label }));
  // The `trailing` plugin keeps an empty paragraph last; the note goes above it.
  const last = tr.doc.lastChild;
  const at = tr.doc.content.size - (last?.type === paragraph && last.content.size === 0 ? last.nodeSize : 0);
  tr = tr.insert(at, def.create({ label }, paragraph.create()));
  tr = tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2)));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function buildInsertSubmenu(noteId: string): MenuItemDef[] {
  return [
    { label: "Footnote", icon: <Bookmark size={ICON_SIZE} />, onClick: insertFootnote },
    { label: "Template…", icon: <FilePlus2 size={ICON_SIZE} />, onClick: () => window.dispatchEvent(new CustomEvent("grimoire:insert-template", { detail: { noteId } })) },
    { label: "Table", icon: <Table size={ICON_SIZE} />, onClick: insertTable },
    { label: "Callout", icon: <MessageSquare size={ICON_SIZE} />, onClick: insertCallout },
    { label: "Horizontal rule", icon: <Minus size={ICON_SIZE} />, onClick: insertHorizontalRule },
    { label: "Code block", icon: <Code2 size={ICON_SIZE} />, onClick: insertCodeBlock },
    { label: "Math block", icon: <Sigma size={ICON_SIZE} />, onClick: insertMathBlock },
    { label: "Image", icon: <ImageIcon size={ICON_SIZE} />, onClick: insertImage },
    { label: "Embed", icon: <FileCode2 size={ICON_SIZE} />, onClick: () => wrapSelection("![[", "]]") },
    { separator: true, label: "" },
    { label: "Current date", icon: <Calendar size={ICON_SIZE} />, onClick: () => pmReplaceSelection(currentDateStr()) },
    { label: "Current time", icon: <Clock size={ICON_SIZE} />, onClick: () => pmReplaceSelection(currentTimeStr()) },
  ];
}

function buildTableSubmenu(): MenuItemDef[] | null {
  const view = getActiveEditorView();
  if (!view) return null;
  const { $from } = view.state.selection;
  const tableDepth = findAncestorDepth($from, "table");
  if (tableDepth < 0) return null;

  const findRowAndCol = () => {
    const v = getActiveEditorView();
    if (!v) return null;
    const { $from: f } = v.state.selection;
    const tDepth = findAncestorDepth(f, "table");
    if (tDepth < 0) return null;
    const tablePos = f.before(tDepth);
    const tableNode = f.node(tDepth);
    const rowIdx = f.index(tDepth);
    const rowDepth = tDepth + 1;
    const colIdx = rowDepth < f.depth ? f.index(rowDepth) : 0;
    return { view: v, tablePos, tableNode, rowIdx, colIdx };
  };

  const replaceTable = (
    mutateRows: (rows: import("@milkdown/prose/model").Node[], rowIdx: number, colIdx: number, schema: import("@milkdown/prose/model").Schema) => import("@milkdown/prose/model").Node[] | null,
  ) => {
    const ctx = findRowAndCol();
    if (!ctx) return;
    const { view: v, tablePos, tableNode, rowIdx, colIdx } = ctx;
    const rows: import("@milkdown/prose/model").Node[] = [];
    tableNode.forEach((child) => rows.push(child));
    const nextRows = mutateRows(rows, rowIdx, colIdx, v.state.schema);
    if (nextRows === null) {
      v.dispatch(v.state.tr.delete(tablePos, tablePos + tableNode.nodeSize));
      v.focus();
      return;
    }
    const nextTable = tableNode.type.create(tableNode.attrs, nextRows);
    v.dispatch(v.state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable));
    v.focus();
  };

  const makeEmptyRow = (colCount: number, schema: import("@milkdown/prose/model").Schema) => {
    const { table_row, table_cell, paragraph } = schema.nodes;
    if (!table_row || !table_cell || !paragraph) return null;
    const cells = Array.from({ length: Math.max(1, colCount) }, () => table_cell.create(null, paragraph.create()));
    return table_row.create(null, cells);
  };

  return [
    {
      label: "Add row above",
      icon: <Plus size={ICON_SIZE} />,
      onClick: () => replaceTable((rows, rowIdx, _colIdx, schema) => {
        const colCount = rows[0]?.childCount ?? 2;
        const newRow = makeEmptyRow(colCount, schema);
        if (!newRow) return rows;
        const insertIdx = Math.max(1, rowIdx);
        return [...rows.slice(0, insertIdx), newRow, ...rows.slice(insertIdx)];
      }),
    },
    {
      label: "Add row below",
      icon: <Plus size={ICON_SIZE} />,
      onClick: () => replaceTable((rows, rowIdx, _colIdx, schema) => {
        const colCount = rows[0]?.childCount ?? 2;
        const newRow = makeEmptyRow(colCount, schema);
        if (!newRow) return rows;
        const insertIdx = rowIdx + 1;
        return [...rows.slice(0, insertIdx), newRow, ...rows.slice(insertIdx)];
      }),
    },
    {
      label: "Add column before",
      icon: <Plus size={ICON_SIZE} />,
      onClick: () => replaceTable((rows, _rowIdx, colIdx, schema) => {
        const { table_header, table_cell, paragraph } = schema.nodes;
        if (!table_header || !table_cell || !paragraph) return rows;
        return rows.map((row, r) => {
          const cells: import("@milkdown/prose/model").Node[] = [];
          row.forEach((c) => cells.push(c));
          const newCell = (r === 0 ? table_header : table_cell).create({ alignment: null }, paragraph.create());
          cells.splice(colIdx, 0, newCell);
          return row.type.create(row.attrs, cells);
        });
      }),
    },
    {
      label: "Add column after",
      icon: <Plus size={ICON_SIZE} />,
      onClick: () => replaceTable((rows, _rowIdx, colIdx, schema) => {
        const { table_header, table_cell, paragraph } = schema.nodes;
        if (!table_header || !table_cell || !paragraph) return rows;
        return rows.map((row, r) => {
          const cells: import("@milkdown/prose/model").Node[] = [];
          row.forEach((c) => cells.push(c));
          const newCell = (r === 0 ? table_header : table_cell).create({ alignment: null }, paragraph.create());
          cells.splice(colIdx + 1, 0, newCell);
          return row.type.create(row.attrs, cells);
        });
      }),
    },
    { separator: true, label: "" },
    {
      label: "Delete row",
      icon: <Trash2 size={ICON_SIZE} />,
      onClick: () => replaceTable((rows, rowIdx, _colIdx, schema) => {
        // Milkdown GFM tables require 1 table_header_row + at least 1 table_row.
        if (rows.length <= 2) return null;
        if (rowIdx === 0) {
          const { table_header_row, table_header } = schema.nodes;
          if (!table_header_row || !table_header) return null;
          const promotedCells: import("@milkdown/prose/model").Node[] = [];
          rows[1].forEach((c) => promotedCells.push(table_header.create(c.attrs, c.content)));
          return [table_header_row.create(rows[0].attrs, promotedCells), ...rows.slice(2)];
        }
        return rows.filter((_, i) => i !== rowIdx);
      }),
    },
    {
      label: "Delete column",
      icon: <Trash2 size={ICON_SIZE} />,
      onClick: () => replaceTable((rows, _rowIdx, colIdx) => {
        if ((rows[0]?.childCount ?? 0) <= 1) return null;
        return rows.map((row) => {
          const cells: import("@milkdown/prose/model").Node[] = [];
          row.forEach((c, _off, i) => { if (i !== colIdx) cells.push(c); });
          return row.type.create(row.attrs, cells);
        });
      }),
    },
    {
      label: "Delete table",
      icon: <Trash2 size={ICON_SIZE} />,
      destructive: true,
      onClick: () => replaceTable(() => null),
    },
  ];
}

function createProseMirrorAIAdapter(containerRef: React.RefObject<HTMLDivElement | null>): EditorAIAdapter {
  return {
    capture: () => {
      const view = getActiveEditorView();
      if (!view) return null;
      if (containerRef.current && !containerRef.current.contains(view.dom)) return null;
      const { from, to, $from } = view.state.selection;
      const hasSelection = from !== to;
      const selectionText = hasSelection ? view.state.doc.textBetween(from, to, " ", " ") : "";
      const currentBlockText = $from.parent.textContent.trim();
      const fallbackText = currentBlockText || view.state.doc.textBetween(0, view.state.doc.content.size, "\n", "\n");
      const capturedDoc = view.state.doc;
      return {
        hasSelection,
        selectionText,
        fallbackText,
        apply: (result, mode) => {
          if (getActiveEditorView() !== view) return false;
          if (containerRef.current && !containerRef.current.contains(view.dom)) return false;
          if (view.state.doc !== capturedDoc) return false;
          const size = view.state.doc.content.size;
          if (from < 0 || to > size || from > to) return false;
          if (mode === "append-after") {
            const insertPos = hasSelection ? to : Math.min($from.end(), size);
            view.dispatch(view.state.tr.insertText(` ${result}`, insertPos, insertPos));
          } else if (hasSelection) {
            view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.text(result)));
          } else {
            view.dispatch(view.state.tr.insertText(result, from, from));
          }
          view.focus();
          return true;
        },
      };
    },
  };
}

function buildReadContextMenuItems(
  linkItems: MenuItemDef[],
  selectedText: string,
  containerEl: HTMLElement | null,
  canSwitchToEdit: boolean,
  onSwitchToEdit: (() => void) | undefined,
  fileItems: MenuItemDef[],
): MenuItemDef[] {
  const items: MenuItemDef[] = [...linkItems];
  items.push(
    {
      label: "Copy",
      icon: <Copy size={ICON_SIZE} />,
      shortcut: "Ctrl+C",
      disabled: !selectedText,
      onClick: () => {
        if (!selectedText) return;
        navigator.clipboard.writeText(selectedText).catch((err) => console.warn("Clipboard write failed:", err));
      },
    },
    {
      label: "Select all",
      icon: <MousePointerClick size={ICON_SIZE} />,
      shortcut: "Ctrl+A",
      onClick: () => {
        if (!containerEl) return;
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        range.selectNodeContents(containerEl);
        sel.removeAllRanges();
        sel.addRange(range);
      },
    },
  );
  if (canSwitchToEdit && onSwitchToEdit) {
    items.push(
      { separator: true, label: "" },
      { id: "reading.switch-to-edit", label: "Switch to Edit mode", icon: <PenLine size={ICON_SIZE} />, onClick: onSwitchToEdit },
    );
  }
  return [...items, ...fileItems];
}

function buildEditorContextMenuItems(
  noteId: string,
  containerRef: React.RefObject<HTMLDivElement | null>,
  linkItems: MenuItemDef[],
  aiSubmenu: MenuItemDef[] | undefined,
  vaultPathRef: React.MutableRefObject<string | null>,
  attachmentFolderRef: React.MutableRefObject<string>,
  fileItems: MenuItemDef[],
): MenuItemDef[] {
  const activeView = getActiveEditorView();
  const hasSelection = Boolean(activeView && activeView.state.selection.from !== activeView.state.selection.to);
  const tableSubmenu = buildTableSubmenu();

  const aiItems: MenuItemDef[] = aiSubmenu && aiSubmenu.length > 0
    ? [{ label: "AI Agent", icon: <Wand2 size={ICON_SIZE} />, submenu: aiSubmenu }, { separator: true, label: "" }]
    : [];
  const tableItems: MenuItemDef[] = tableSubmenu
    ? [{ label: "Table", icon: <Table size={ICON_SIZE} />, submenu: tableSubmenu }, { separator: true, label: "" }]
    : [];
  const codePos = activeView ? codeBlockPosAtSelection(activeView.state) : null;
  const codeItems: MenuItemDef[] = activeView && codePos !== null
    ? [
        {
          id: "code.change-language", label: "Change code language", icon: <Code2 size={ICON_SIZE} />,
          // After the menu has closed, or closing it would take the focus back.
          onClick: () => { setTimeout(() => focusCodeLanguage(activeView, codePos), 0); },
        },
        { separator: true, label: "" },
      ]
    : [];
  return [
    ...linkItems,
    ...codeItems,
    ...aiItems,
    {
      label: "Add link", icon: <Link size={ICON_SIZE} />, shortcut: "Ctrl+K",
      onClick: () => {
        wrapSelection("[[", "]]");
      },
    },
    {
      label: "Add external link", icon: <ExternalLink size={ICON_SIZE} />,
      onClick: () => {
        const view = getActiveEditorView();
        if (!view) return;
        const { state } = view;
        const { from, to } = state.selection;
        const linkMark = state.schema.marks.link;
        if (linkMark) {
          const mark = linkMark.create({ href: "https://" });
          if (from === to) {
            const textNode = state.schema.text("link", [mark]);
            view.dispatch(state.tr.replaceRangeWith(from, to, textNode));
          } else {
            view.dispatch(state.tr.addMark(from, to, mark));
          }
          view.focus();
          return;
        }
        const text = state.doc.textBetween(from, to, "\n") || "text";
        pmReplaceSelection(`[${text}](https://)`);
      },
    },
    {
      label: "Add embed", icon: <FileCode2 size={ICON_SIZE} />,
      onClick: () => {
        wrapSelection("![[", "]]");
      },
    },
    { separator: true, label: "" },
    ...tableItems,
    { label: "Format", submenu: buildFormatSubmenu() },
    { separator: true, label: "" },
    { label: "Paragraph", submenu: buildParagraphSubmenu() },
    { separator: true, label: "" },
    { label: "Insert", submenu: buildInsertSubmenu(noteId) },
    { separator: true, label: "" },
    {
      label: "Cut", icon: <Scissors size={ICON_SIZE} />, shortcut: "Ctrl+X", disabled: !hasSelection,
      onClick: () => {
        const view = getActiveEditorView();
        if (!view) return;
        const { from, to } = view.state.selection;
        if (from === to) return;
        const capturedDoc = view.state.doc;
        const text = view.state.doc.textBetween(from, to, "\n");
        void navigator.clipboard.writeText(text).then(() => {
          if (getActiveEditorView() !== view || view.state.doc !== capturedDoc) return;
          view.dispatch(view.state.tr.delete(from, to));
          view.focus();
        }).catch((err) => console.warn("Clipboard write failed:", err));
      },
    },
    {
      label: "Copy", icon: <Copy size={ICON_SIZE} />, shortcut: "Ctrl+C", disabled: !hasSelection,
      onClick: () => {
        const view = getActiveEditorView();
        if (!view) return;
        const { from, to } = view.state.selection;
        if (from === to) return;
        const text = view.state.doc.textBetween(from, to, "\n");
        navigator.clipboard.writeText(text).catch((err) => console.warn("Clipboard write failed:", err));
      },
    },
    {
      label: "Paste", icon: <ClipboardPaste size={ICON_SIZE} />, shortcut: "Ctrl+V",
      onClick: async () => {
        const view = getActiveEditorView();
        if (!view) return;
        // Try clipboard API with HTML support (execCommand("paste") is broken on WebKitGTK/Wayland)
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            // Check for image first
            const imageType = item.types.find((t) => t.startsWith("image/"));
            if (imageType) {
              const blob = await item.getType(imageType);
              // Create a File from the Blob if it's not already one (handleImageFile expects File)
              const file = new File([blob], `pasted_image.${imageType.split("/")[1]}`, { type: imageType });
              const { handleImageFile } = await import("./clipboardImagePlugin");
              handleImageFile(view, file, { vaultPath: vaultPathRef, attachmentFolder: attachmentFolderRef });
              return;
            }

            if (item.types.includes("text/html")) {
              const blob = await item.getType("text/html");
              const html = await blob.text();
              const { parseSanitizedHtml } = await import("../../lib/sanitize");
              const wrapper = parseSanitizedHtml(html);
              const { DOMParser: PmDOMParser } = await import("prosemirror-model");
              const parser = PmDOMParser.fromSchema(view.state.schema);
              const slice = parser.parseSlice(wrapper);
              const { from, to } = view.state.selection;
              view.dispatch(view.state.tr.replaceRange(from, to, slice));
              view.focus();
              return;
            }
          }
          // No HTML — fall through to plain text
          const text = await navigator.clipboard.readText();
          pmReplaceSelection(text);
        } catch {
          // Final fallback: plain text read
          navigator.clipboard.readText().then((text) => {
            pmReplaceSelection(text);
          }).catch((err) => {
            console.warn("Clipboard read failed:", err);
          });
        }
      },
    },
    {
      label: "Paste as plain text", icon: <ClipboardType size={ICON_SIZE} />, shortcut: "Ctrl+Shift+V",
      onClick: () => {
        const view = getActiveEditorView();
        if (!view) return;
        if (containerRef.current && !containerRef.current.contains(view.dom)) return;
        const capturedDoc = view.state.doc;
        const { from, to } = view.state.selection;
        void navigator.clipboard.readText().then((text) => {
          if (!text) return;
          if (getActiveEditorView() !== view) return;
          if (containerRef.current && !containerRef.current.contains(view.dom)) return;
          if (view.state.doc !== capturedDoc) return;
          view.dispatch(view.state.tr.insertText(text, from, to));
          view.focus();
        }).catch((err) => {
          console.warn("Clipboard read failed:", err);
        });
      },
    },
    { separator: true, label: "" },
    {
      label: "Select all", icon: <MousePointerClick size={ICON_SIZE} />, shortcut: "Ctrl+A",
      onClick: () => {
        const view = getActiveEditorView();
        if (!view) return;
        const tr = view.state.tr.setSelection(new AllSelection(view.state.doc));
        view.dispatch(tr);
        view.focus();
      },
    },
    ...fileItems,
  ];
}

/* ── Inner Milkdown editor component ─────────────────────────────────── */

interface InnerProps {
  body: string;
  noteId: string;
  externalVersion: number;
  contentReady: boolean;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  fmRef: React.MutableRefObject<string>;
  onChangeRef: React.MutableRefObject<(content: string) => void>;
  vaultPathRef: React.MutableRefObject<string | null>;
  notesRef: React.MutableRefObject<Note[]>;
  autocompleteEnabledRef: React.MutableRefObject<boolean>;
  calloutsEnabledRef: React.MutableRefObject<boolean>;
  noteEmbedsEnabledRef: React.MutableRefObject<boolean>;
  spellCheckRef: React.MutableRefObject<boolean>;
  attachmentFolderRef: React.MutableRefObject<string>;
  mediaAutoplayRef: React.MutableRefObject<boolean>;
  wikilinkFormatRef: React.MutableRefObject<string>;
  noteFolderRef: React.MutableRefObject<string>;
  /** When true (source/reading mode), clears activeEditorView so callers
   *  know the editor is not interactive. History/state are preserved
   *  so switching back to edit mode restores undo history and cursor. */
  isHidden: boolean;
}

function selectUntitledHeading(view: EditorView): void {
  requestAnimationFrame(() => {
    try {
      const { doc } = view.state;
      const firstChild = doc.firstChild;
      if (firstChild && firstChild.type.name === "heading") {
        const from = 1;
        const to = from + firstChild.textContent.length;
        const tr = view.state.tr.setSelection(
          TextSelection.create(view.state.doc, from, to)
        );
        view.dispatch(tr);
        view.focus();
      }
    } catch { /* non-critical */ }
  });
}

function MilkdownEditor({
  body, noteId, externalVersion, contentReady, scrollContainerRef,
  fmRef, onChangeRef, vaultPathRef, notesRef,
  autocompleteEnabledRef, calloutsEnabledRef, noteEmbedsEnabledRef, spellCheckRef,
  attachmentFolderRef, mediaAutoplayRef, wikilinkFormatRef, noteFolderRef,
  isHidden,
}: InnerProps) {
  // True once the user actually edits this note's doc (keystroke/paste/drop/IME),
  // set immediately via the DOM "input" event — BEFORE Milkdown's 200ms
  // markdownUpdated debounce. Gates the on-demand serializer so a mere
  // view/mode-switch of an untouched note never serializes (which would rewrite
  // the file with Milkdown's reformatting, e.g. GFM table padding).
  const editedRef = useRef(false);
  const activeNoteIdRef = useRef<string>(contentReady ? noteId : "");
  const loadedDocKeyRef = useRef<string | null>(contentReady ? `${noteId}:${externalVersion}` : null);
  const suppressListenerRef = useRef(false);
  const isHiddenRef = useRef(isHidden);
  isHiddenRef.current = isHidden;

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const imageEmbedPlugin = useMemo(() => makeImageEmbedPlugin(vaultPathRef, mediaAutoplayRef, noteFolderRef), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const autocompletePlugin = useMemo(() => makeWikilinkAutocompletePlugin(notesRef, autocompleteEnabledRef, wikilinkFormatRef), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const calloutsPlugin = useMemo(() => makeCalloutsPlugin(calloutsEnabledRef), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const noteEmbedPlugin = useMemo(() => makeNoteEmbedPlugin(notesRef, noteEmbedsEnabledRef), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const clipboardImagePlugin = useMemo(() => makeClipboardImagePlugin({ vaultPath: vaultPathRef, attachmentFolder: attachmentFolderRef, activeNoteId: activeNoteIdRef }), []);

  useEditor((container) =>
    Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, container);
        ctx.set(defaultValueCtx, contentReady ? body : "");
        // Serialize with Obsidian-conventional markers so a round-trip
        // through Edit mode doesn't reformat the source (- bullets, * for
        // emphasis/strong, backtick fences).
        ctx.update(remarkStringifyOptionsCtx, (prev) => ({
          ...prev,
          bullet: "-" as const,
          listItemIndent: "one" as const,
          emphasis: "*" as const,
          strong: "*" as const,
          fence: "`" as const,
          fences: true,
          rule: "-" as const,
          handlers: { ...prev.handlers, break: breakHandler },
          // Preserve blank lines + keep tight lists tight (see blankLinePlugin).
          join: [...(prev.join ?? []), grimoireFlowJoin],
        }));
        // Don't re-pad table columns on every edit. This is an option of the GFM
        // plugin; set on remark-stringify it is silently ignored.
        ctx.set(remarkGFMPlugin.options.key, { tablePipeAlign: false });
        // Allow Shift+Enter in table cells; tableBreaks writes it as <br>.
        ctx.set(hardbreakFilterNodes.key, ["code_block"]);
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          // When spellcheck is off, also disable the mobile keyboard's autocorrect
          // and auto-capitalisation so it stops rewriting what you type.
          attributes: {
            class: "grimoire-prose",
            spellcheck: String(spellCheckRef.current),
            autocorrect: spellCheckRef.current ? "on" : "off",
            autocapitalize: spellCheckRef.current ? "sentences" : "off",
          },
        }));
        ctx.get(listenerCtx).markdownUpdated((listenerCtxArg, markdown) => {
          if (suppressListenerRef.current) return;
          // Ignore stale 200ms debounced timers from an outgoing note after an
          // in-place EditorState swap (editRevision resets to 0 on every swap).
          try {
            const view = listenerCtxArg.get(editorViewCtx);
            if ((editRevisionKey.getState(view.state) ?? 0) === 0) return;
          } catch {
            return;
          }
          const currentNoteId = activeNoteIdRef.current;
          if (!currentNoteId) return;
          // cleanContent only applies to Milkdown-serialized output (remark-stringify
          // over-escapes backslashes; Source/Vim modes must NOT run through this).
          editedRef.current = true; // backstop for the DOM "input" flag
          // Marks the note unsaved itself, but only if the text really differs:
          // this runs up to 200ms late, possibly after Ctrl+S has saved it.
          onChangeRef.current(cleanContent(fmRef.current + markdown));
        });
      })
      .use(commonmarkFixed)
      // Must run before plugins that replace nodes (e.g. latex block
      // conversion) so block positions still describe the source text.
      .use(remarkPreserveBlankLinesPlugin)
      .use(horizontalRuleInputRule)
      .use(emphasisStarFixInputRule)
      .use(strongStarFixInputRule)
      .use(strongUnderscoreFixInputRule)
      .use(gfmFixed)
      .use(remarkTableBreaksPlugin)
      .use(strikethroughFixInputRule)
      .use(history)
      .use(listener)
      .use(editRevisionPlugin)
      .use(clipboardImagePlugin) // Must be before clipboard to intercept image pastes
      .use(clipboard)
      .use(trailing)
      .use(wikilinkPlugin)
      .use(imageEmbedPlugin)
      .use(autocompletePlugin)
      .use(calloutsPlugin)
      .use(noteEmbedPlugin)
      .use(highlightPlugin)
      .use(taskCheckboxPlugin)
      .use(latexPlugins)
      .use(formatWrapPlugin)
      .use(codeBlockKeysPlugin) // before listBackspacePlugin: a fence can sit in a list item
      .use(listBackspacePlugin)
      .use(editableCodeBlockPlugin)
      .use(codeBlockGapCursorKeymap)
      .use(gapCursorBase)
      .use(navigationKeymapPlugin)
  );

  // Expose ProseMirror EditorView via useInstance for context menu + plugin API.
  // When isHidden (source/reading mode), the editor stays mounted but the ref
  // is cleared so callers know it is not currently the active editing surface.
  // The cleanup from the previous run clears the ref when isHidden becomes true;
  // the new run re-registers it when isHidden becomes false.
  const initialBodyRef = useRef(body);
  const [loading, getEditor] = useInstance();

  // In-place document swap across note/tab switches and external reloads.
  // Reuses the mounted Milkdown Editor & ProseMirror EditorView instead of
  // tearing down and reinitializing all plugins on every click, while
  // EditorState.create() creates a fresh undo/redo history and plugin state
  // so Ctrl+Z can never leak across notes.
  useLayoutEffect(() => {
    if (!contentReady) {
      activeNoteIdRef.current = "";
      return;
    }
    if (loading) return;
    const docKey = `${noteId}:${externalVersion}`;
    if (loadedDocKeyRef.current === docKey) {
      activeNoteIdRef.current = noteId;
      return;
    }
    const prevNoteId = activeNoteIdRef.current;
    if (
      prevNoteId &&
      prevNoteId !== noteId &&
      loadedDocKeyRef.current === `${prevNoteId}:${externalVersion}` &&
      isRenamedFrom(prevNoteId, noteId)
    ) {
      // In-place rename of the currently open note (e.g. auto-renaming
      // Untitled.md from its H1 heading on save): keep the live ProseMirror
      // document, cursor, selection, focus, and undo history intact.
      loadedDocKeyRef.current = docKey;
      activeNoteIdRef.current = noteId;
      return;
    }
    try {
      const editor = getEditor();
      const view = editor.ctx.get(editorViewCtx);
      if (prevNoteId && prevNoteId !== noteId) {
        const scrollEl = scrollContainerRef.current;
        saveNoteViewport(prevNoteId, {
          scrollTop: scrollEl ? scrollEl.scrollTop : 0,
          cursorPos: view.state.selection.from,
        });
      }
      const parser = editor.ctx.get(parserCtx);
      const doc = parser(body);
      if (!doc) {
        activeNoteIdRef.current = "";
        editedRef.current = false;
        return;
      }
      suppressListenerRef.current = true;
      try {
        const nextState = EditorState.create({
          schema: view.state.schema,
          doc,
          plugins: view.state.plugins,
        });
        view.updateState(nextState);
      } finally {
        suppressListenerRef.current = false;
      }
      loadedDocKeyRef.current = docKey;
      activeNoteIdRef.current = noteId;
      editedRef.current = false;
      if (scrollContainerRef.current && !getNoteViewport(noteId)) {
        scrollContainerRef.current.scrollTop = 0;
      }
      if (!isHiddenRef.current && body.startsWith("# Untitled")) {
        selectUntitledHeading(view);
      }
    } catch (err) {
      activeNoteIdRef.current = "";
      editedRef.current = false;
      console.warn("Could not swap Milkdown document in-place:", err);
    }
  }, [loading, getEditor, noteId, externalVersion, contentReady, body, scrollContainerRef]);

  useEffect(() => {
    const expectedDocKey = `${noteId}:${externalVersion}`;
    if (loading || isHidden || !contentReady || loadedDocKeyRef.current !== expectedDocKey) return;
    let capturedView: EditorView | null = null;
    let capturedFocusHandler: (() => void) | null = null;
    let capturedInputHandler: (() => void) | null = null;
    let capturedSerializer: (() => string | null) | null = null;
    try {
      const editor = getEditor();
      const view = editor.ctx.get(editorViewCtx);
      capturedView = view;
      const serializeNow = () => {
        const v = editor.ctx.get(editorViewCtx);
        return fmRef.current + editor.ctx.get(serializerCtx)(v.state.doc);
      };
      const makeActive = () => {
        setActiveEditorView(view);
        setActiveMarkdownGetter(serializeNow);
      };
      makeActive();
      // Which note the shared editor holds; the e2e suites wait for it.
      if (scrollContainerRef.current) scrollContainerRef.current.dataset.loadedNote = noteId;
      const gatedGetter = () => {
        const v = editor.ctx.get(editorViewCtx);
        const dirty = editedRef.current || (editRevisionKey.getState(v.state) ?? 0) > 0;
        return dirty ? serializeNow() : null;
      };
      registerMarkdownGetter(noteId, gatedGetter);
      registerEditorViewForNote(noteId, view);
      capturedSerializer = gatedGetter;
      const markEdited = () => { editedRef.current = true; };
      view.dom.addEventListener("input", markEdited);
      capturedInputHandler = markEdited;
      view.dom.addEventListener("focusin", makeActive);
      capturedFocusHandler = makeActive;

      // For new "Untitled" notes, select the title text once on initial mount.
      // Only that once: this effect also runs for every note opened later in
      // this editor, and used to select their headings (typing replaced them).
      if (!editedRef.current && initialBodyRef.current.startsWith("# Untitled") && loadedDocKeyRef.current === `${noteId}:${externalVersion}`) {
        selectUntitledHeading(view);
      }
      initialBodyRef.current = "";
    } catch (err) {
      console.warn("Could not capture EditorView:", err);
    }
    return () => {
      if (capturedView && capturedFocusHandler) {
        capturedView.dom.removeEventListener("focusin", capturedFocusHandler);
      }
      if (capturedView && capturedInputHandler) {
        capturedView.dom.removeEventListener("input", capturedInputHandler);
      }
      if (capturedSerializer) {
        unregisterMarkdownGetter(noteId, capturedSerializer);
      }
      if (capturedView) {
        unregisterEditorViewForNote(noteId, capturedView);
      }
      if (getActiveEditorView() === capturedView) {
        setActiveEditorView(null);
        setActiveMarkdownGetter(null);
      }
    };
  }, [loading, getEditor, fmRef, isHidden, noteId, contentReady, externalVersion, scrollContainerRef]);

  return <Milkdown />;
}

/* ── Main editor wrapper ─────────────────────────────────────────────── */

export default function GrimoireEditor({
  noteId,
  content,
  onChange,
  externalVersion = 0,
  contentReady = true,
}: GrimoireEditorProps) {
  const { addToast, removeToast } = useToast();
  const {
    showPreview, setShowPreview, notes, openNoteRespectingSetting, addNote, vaultPath, vimMode,
    linkAutocompleteEnabled, calloutsEnabled, noteEmbedsEnabled, spellCheck,
    editorMode, readOnlyNoteIds, defaultAttachmentFolder, mediaAutoplay,
    wikilinkFormat, aiPromptPresets, inlineAI,
  } = useStore(useShallow((s) => ({
    showPreview: s.showPreview, setShowPreview: s.setShowPreview,
    notes: s.notes, openNoteRespectingSetting: s.openNoteRespectingSetting, addNote: s.addNote,
    vaultPath: s.vaultPath, vimMode: s.vimMode,
    linkAutocompleteEnabled: s.linkAutocompleteEnabled, calloutsEnabled: s.calloutsEnabled,
    noteEmbedsEnabled: s.noteEmbedsEnabled, spellCheck: s.spellCheck,
    editorMode: s.editorMode, readOnlyNoteIds: s.readOnlyNoteIds,
    defaultAttachmentFolder: s.defaultAttachmentFolder, mediaAutoplay: s.mediaAutoplay,
    wikilinkFormat: s.wikilinkFormat, aiPromptPresets: s.aiPromptPresets, inlineAI: s.inlineAI,
  })));

  const isReadOnly = readOnlyNoteIds.includes(noteId) || editorMode === "read";
  const isLargeFile = content.length > 500_000;
  const isPlainText = !isMarkdownFile(noteId);
  const isSourceMode = (editorMode === "source" || isLargeFile || (isPlainText && !vimMode)) && !isReadOnly;

  const { fm, body } = useMemo(() => splitFrontmatter(content), [content]);
  // Reading view of a code or text file: the file as it is, not as Markdown.
  const readingBody = useMemo(() => {
    if (!isPlainText) return body;
    const longest = (content.match(/`{3,}/g) ?? []).reduce((max, run) => Math.max(max, run.length), 2);
    const fence = "`".repeat(longest + 1);
    const ext = noteId.split("/").pop()?.split(".").slice(1).pop() ?? "";
    return `${fence}${ext}\n${content}\n${fence}`;
  }, [isPlainText, body, content, noteId]);
  const fmRef = useRef(fm);
  const onChangeRef = useRef(onChange);
  const vaultPathRef = useRef(vaultPath);
  const notesRef = useRef(notes);
  const autocompleteEnabledRef = useRef(linkAutocompleteEnabled);
  const calloutsEnabledRef = useRef(calloutsEnabled);
  const noteEmbedsEnabledRef = useRef(noteEmbedsEnabled);
  const spellCheckRef = useRef(spellCheck);
  const attachmentFolderRef = useRef(defaultAttachmentFolder || "attachments");
  const mediaAutoplayRef = useRef(useStore.getState().mediaAutoplay);
  const wikilinkFormatRef = useRef(wikilinkFormat);
  const noteFolder = noteId.includes("/") ? noteId.substring(0, noteId.lastIndexOf("/")) : "";
  const noteFolderRef = useRef(noteFolder);
  // Keep refs synchronously current before MilkdownEditor's useLayoutEffect runs
  fmRef.current = fm;
  onChangeRef.current = onChange;
  noteFolderRef.current = noteFolder;

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    link: LinkAtPointer | null;
    spell: SpellContext | null;
    surface: "edit" | "read";
    selectedText: string;
    containerEl: HTMLElement | null;
  } | null>(null);
  const [showFindBar, setShowFindBar] = useState(false);
  const [findBarReplace, setFindBarReplace] = useState(false);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const readingContainerRef = useRef<HTMLDivElement>(null);
  const milkdownScrollRef = useRef<HTMLDivElement>(null);

  // Ctrl+F / Ctrl+H opens FindBar in every editor except the Vim editor (which
  // has its own / search). Vim only takes over Edit mode: with Vim on, Source and
  // Reading still use the FindBar, matching the menus' `vimActive` rule.
  // In source mode, searchKeymap is intentionally absent from SourceEditor so
  // this window listener is the sole Ctrl+F/H handler — no duplicate panels.
  const vimEditorActive = vimMode && !isReadOnly && !isSourceMode;
  useEffect(() => {
    if (vimEditorActive) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "f" || e.key === "h")) {
        e.preventDefault();
        setFindBarReplace(e.key === "h");
        setShowFindBar(true);
      }
    };
    const openHandler = (e: Event) => {
      const detail = (e as CustomEvent<{ replace?: boolean }>).detail;
      setFindBarReplace(Boolean(detail?.replace));
      setShowFindBar(true);
    };
    window.addEventListener("keydown", handler);
    window.addEventListener("grimoire:open-findbar", openHandler);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("grimoire:open-findbar", openHandler);
    };
  }, [vimEditorActive]);

  useEffect(() => { fmRef.current = fm; }, [fm]);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { vaultPathRef.current = vaultPath; }, [vaultPath]);
  useEffect(() => { notesRef.current = notes; }, [notes]);
  useEffect(() => { autocompleteEnabledRef.current = linkAutocompleteEnabled; }, [linkAutocompleteEnabled]);
  useEffect(() => { wikilinkFormatRef.current = wikilinkFormat; }, [wikilinkFormat]);
  useEffect(() => {
    calloutsEnabledRef.current = calloutsEnabled;
    const view = getActiveEditorView();
    if (view) view.dispatch(view.state.tr);
  }, [calloutsEnabled]);
  useEffect(() => {
    noteEmbedsEnabledRef.current = noteEmbedsEnabled;
    const view = getActiveEditorView();
    if (view) view.dispatch(view.state.tr);
  }, [noteEmbedsEnabled]);
  useEffect(() => {
    spellCheckRef.current = spellCheck;
    // Update ProseMirror contenteditable attribute in live editor. The editable
    // root carries BOTH classes (ProseMirror adds "ProseMirror"; we set
    // "grimoire-prose" via editorProps), so they are the SAME element — a
    // descendant selector (".grimoire-prose .ProseMirror") matched nothing and
    // the toggle silently never applied.
    const el = document.querySelector(".grimoire-prose.ProseMirror");
    if (el) el.setAttribute("spellcheck", String(spellCheck));
  }, [spellCheck]);
  useEffect(() => { attachmentFolderRef.current = defaultAttachmentFolder || "attachments"; }, [defaultAttachmentFolder]);
  useEffect(() => { noteFolderRef.current = noteId.includes("/") ? noteId.substring(0, noteId.lastIndexOf("/")) : ""; }, [noteId]);
  useEffect(() => { mediaAutoplayRef.current = mediaAutoplay; }, [mediaAutoplay]);

  // Scroll to line from vault search / heading / block link (retry until view is ready)
  const pendingScrollNoteId = useStore((s) => s.pendingScrollNoteId);
  const pendingScrollLine = useStore((s) => s.pendingScrollLine);
  useEffect(() => {
    // SourceEditor and VimEditor consume pendingScrollLine directly
    if (isSourceMode || (vimMode && !isReadOnly)) return;
    let cancelled = false;
    let retries = 0;
    function attemptScroll() {
      const { pendingScrollLine: line, pendingScrollNoteId: nid } = useStore.getState();
      if (cancelled || line == null || nid !== noteId) return;

      if (isReadOnly) {
        // Keep the jump until the note text has loaded (a new window or tab can
        // mount Reading mode first); this effect re-runs when `content` arrives.
        if (!content) return;
        const container = readingContainerRef.current;
        if (!container) {
          if (retries++ < 20) requestAnimationFrame(attemptScroll);
          return;
        }
        useStore.setState({ pendingScrollLine: null, pendingScrollNoteId: null });
        const lines = content.split(/\r?\n/);
        const targetText = (lines[Math.max(0, (line as number) - 1)] ?? "").replace(/^#+\s*/, "").replace(/\s+\^[A-Za-z0-9_-]+\s*$/, "").trim();
        if (targetText) {
          const headings = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li"));
          const found = headings.find((el) => (el.textContent ?? "").trim().toLowerCase().includes(targetText.toLowerCase()));
          if (found) {
            found.scrollIntoView({ behavior: "smooth", block: "start" });
            return;
          }
        }
        const ratio = Math.min(1, Math.max(0, ((line as number) - 1) / Math.max(1, lines.length)));
        container.scrollTo({ top: Math.round(ratio * Math.max(0, container.scrollHeight - container.clientHeight)), behavior: "smooth" });
        return;
      }

      // This editor's own view: with a split pane open, the globally active view
      // can be the OTHER pane, which must not consume (or scroll for) this jump.
      const view = getEditorViewForNote(noteId);
      if (!view) {
        // Editor not ready yet — retry on next frame
        if (retries++ < 20) requestAnimationFrame(attemptScroll);
        return;
      }
      // Adjust line number: search result uses raw file line numbers,
      // but ProseMirror document starts after frontmatter and collapses
      // blank lines between blocks into leaf textblocks.
      const fmLineCount = fm ? (fm.match(/\n/g)?.length ?? 0) : 0;
      const targetLine = (line as number) - fmLineCount;
      if (targetLine < 1) {
        useStore.setState({ pendingScrollLine: null, pendingScrollNoteId: null });
        return;
      }
      const { text, mapping } = buildTextMap(view.state.doc);
      if (text.length === 0) {
        if (retries++ < 20) {
          requestAnimationFrame(attemptScroll);
        } else {
          useStore.setState({ pendingScrollLine: null, pendingScrollNoteId: null });
        }
        return;
      }

      // Compute the corresponding 1-based non-blank block index for raw source line
      const bodyLines = body.split(/\r?\n/);
      const rawLineIdx = Math.min(targetLine - 1, Math.max(0, bodyLines.length - 1));
      let nonBlankCount = 0;
      for (let i = 0; i <= rawLineIdx && i < bodyLines.length; i++) {
        if (bodyLines[i].trim().length > 0) nonBlankCount++;
      }
      const mappedLine = Math.max(1, nonBlankCount);

      // Build start offsets for each line in `text`
      const lineStarts: number[] = [0];
      for (let i = 0; i < text.length; i++) {
        if (text[i] === "\n" && i + 1 < text.length) lineStarts.push(i + 1);
      }

      const rawTargetText = (bodyLines[rawLineIdx] ?? "")
        .replace(/^#+\s*/, "")
        .replace(/^(?:[ \t]*>[ \t]*)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, "")
        .replace(/\s+\^[A-Za-z0-9_-]+\s*$/, "")
        .trim()
        .toLowerCase();

      let pos = 0;
      if (mappedLine <= lineStarts.length) {
        pos = mapping[lineStarts[mappedLine - 1]] ?? 0;
      }
      // If text match finds an exact line, prefer it (handles multi-line paragraphs/tables)
      if (rawTargetText.length >= 2) {
        const textLines = text.split("\n");
        const exactIdx = textLines.findIndex((l) => l.trim().toLowerCase().includes(rawTargetText));
        if (exactIdx >= 0 && exactIdx < lineStarts.length) {
          pos = mapping[lineStarts[exactIdx]] ?? pos;
        }
      }

      useStore.setState({ pendingScrollLine: null, pendingScrollNoteId: null });
      if (pos > 0) {
        const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, pos, pos));
        tr.scrollIntoView();
        view.dispatch(tr);
        view.focus();
        // ProseMirror's scrollIntoView doesn't always reach this editor's own
        // scroller (seen in the split pane). Make sure the target is on screen.
        const scroller = milkdownScrollRef.current;
        if (scroller) {
          const box = scroller.getBoundingClientRect();
          const top = view.coordsAtPos(pos).top;
          if (top < box.top || top > box.bottom - 40) {
            scroller.scrollTop += top - box.top - 40;
          }
        }
      }
    }
    attemptScroll();
    return () => { cancelled = true; };
  }, [noteId, pendingScrollNoteId, pendingScrollLine, fm, body, isReadOnly, isSourceMode, vimMode, content]);

  // Save & restore scroll/cursor position for Live Preview (Milkdown)
  const isLivePreview = !vimMode && !isReadOnly && !isSourceMode;
  useEffect(() => {
    if (!isLivePreview) return;
    const el = milkdownScrollRef.current;
    if (!el) return;

    let lastScrollTop = el.scrollTop;
    const onScroll = () => {
      lastScrollTop = el.scrollTop;
      saveNoteViewport(noteId, { scrollTop: lastScrollTop });
    };
    el.addEventListener("scroll", onScroll, { passive: true });

    let cancelRestore: (() => void) | null = null;
    const { pendingScrollNoteId: pNoteId, pendingScrollLine: pLine } = useStore.getState();
    const hasPendingJump = pNoteId === noteId && pLine != null;
    const saved = !hasPendingJump ? getNoteViewport(noteId) : undefined;
    if (saved && (saved.scrollTop > 0 || saved.cursorPos !== undefined)) {
      cancelRestore = scheduleScrollRestore(el, {
        targetScrollTop: saved.scrollTop,
        isReady: () => Boolean(getActiveEditorView()),
        onReady: () => {
          const view = getActiveEditorView();
          if (view && saved.cursorPos !== undefined) {
            const clamped = Math.min(saved.cursorPos, view.state.doc.content.size);
            try {
              const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, clamped));
              view.dispatch(tr);
            } catch {
              // Ignore invalid selection positions if document changed externally
            }
          }
        },
      });
    }

    return () => {
      cancelRestore?.();
      el.removeEventListener("scroll", onScroll);
      const view = getActiveEditorView();
      const scrollTop = el.scrollTop > 0 ? el.scrollTop : lastScrollTop;
      saveNoteViewport(noteId, {
        scrollTop,
        cursorPos: view?.state.selection.from,
      });
    };
  }, [noteId, isLivePreview]);

  // Save & restore scroll position for Reading Mode
  useEffect(() => {
    if (!isReadOnly) return;
    const el = readingContainerRef.current;
    if (!el) return;

    let lastScrollTop = el.scrollTop;
    const onScroll = () => {
      lastScrollTop = el.scrollTop;
      saveNoteViewport(noteId, { scrollTop: lastScrollTop });
    };
    el.addEventListener("scroll", onScroll, { passive: true });

    let cancelRestore: (() => void) | null = null;
    const { pendingScrollNoteId: pNoteId, pendingScrollLine: pLine } = useStore.getState();
    const hasPendingJump = pNoteId === noteId && pLine != null;
    const saved = !hasPendingJump ? getNoteViewport(noteId) : undefined;
    if (saved && saved.scrollTop > 0) {
      cancelRestore = scheduleScrollRestore(el, {
        targetScrollTop: saved.scrollTop,
      });
    } else if (!hasPendingJump) {
      el.scrollTop = 0;
    }

    return () => {
      cancelRestore?.();
      el.removeEventListener("scroll", onScroll);
      const scrollTop = el.scrollTop > 0 ? el.scrollTop : lastScrollTop;
      saveNoteViewport(noteId, { scrollTop });
    };
  }, [noteId, isReadOnly]);

  // Mark unresolved wikilinks for styling (debounced to avoid DOM thrashing on every keystroke)
  useEffect(() => {
    const timer = setTimeout(() => {
      const container = document.querySelector(".grimoire-editor-wrapper");
      if (!container) return;
      const titleSet = new Set(notes.map((n) => n.title.toLowerCase()));
      const links = container.querySelectorAll(".grimoire-wikilink");
      links.forEach((el) => {
        const t = (el.getAttribute("data-target") ?? "").toLowerCase();
        if (t && !titleSet.has(t)) {
          el.setAttribute("data-unresolved", "true");
        } else {
          el.removeAttribute("data-unresolved");
        }
      });
    }, 1000); // 1s debounce — wikilink resolution is cosmetic, doesn't need to be instant
    return () => clearTimeout(timer);
  }, [notes, content]);

  const handleWikilinkClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const el = (e.target as HTMLElement).closest(".grimoire-wikilink") as HTMLElement | null;
      if (!el) return;
      const raw = el.getAttribute("data-raw-target") ?? el.getAttribute("data-target") ?? "";
      const parsed = parseWikilinkTarget(raw);
      const target = parsed.target;
      if (!target) {
        if (parsed.heading || parsed.blockId) {
          const st = useStore.getState();
          const live = st.noteContent.get(noteId) ?? content;
          const resolved = parsed.blockId
            ? resolveBlockById(live, parsed.blockId)
            : parsed.heading
              ? resolveHeadingSection(live, parsed.heading)
              : null;
          if (resolved?.line != null) {
            useStore.setState({ pendingScrollLine: resolved.line, pendingScrollNoteId: noteId });
          }
        }
        return;
      }

      const lower = target.toLowerCase();
      const withMd = lower.endsWith(".md") ? lower : `${lower}.md`;
      const note = notes.find(
        (n) =>
          n.title.toLowerCase() === lower ||
          n.path.toLowerCase() === lower ||
          n.path.toLowerCase() === withMd,
      );

      if (note) {
        if (parsed.page && note.path.toLowerCase().endsWith(".pdf")) {
          try {
            sessionStorage.setItem(`grimoire:pdf-page:${note.id}`, String(parsed.page));
          } catch {
            // ignore storage errors
          }
          openNoteRespectingSetting(note.id);
          return;
        }
        if (parsed.heading || parsed.blockId) {
          const st = useStore.getState();
          const jumpWithContent = (md: string) => {
            const resolved = parsed.blockId
              ? resolveBlockById(md, parsed.blockId)
              : parsed.heading
                ? resolveHeadingSection(md, parsed.heading)
                : null;
            st.navigateToNote(note.id, resolved?.line);
          };
          const live = st.noteContent.get(note.id) ?? note.content;
          if (live) {
            jumpWithContent(live);
          } else {
            void st.loadNoteContent(note.id).then(() => {
              const loaded = useStore.getState().noteContent.get(note.id) ?? "";
              jumpWithContent(loaded);
            });
          }
          return;
        }
        openNoteRespectingSetting(note.id);
      } else {
        // Create new note from wikilink — write to disk immediately
        const newId = target.replace(/[/\\?%*:|"<>]/g, "-") + ".md";
        const content = `# ${target}\n\n`;
        const now = Date.now();
        const newNote: import("@/store").Note = {
          id: newId,
          title: target,
          content,
          path: newId,
          wordCount: 0,
          createdAt: now,
          updatedAt: now,
          tags: [],
        };
        if (vaultPath) {
          import("@/lib/vault").then(({ writeNote }) =>
            writeNote(vaultPath, newId, content).catch(console.error)
          );
        }
        addNote(newNote);
        openNoteRespectingSetting(newNote.id);
      }
    },
    [notes, openNoteRespectingSetting, addNote, vaultPath, noteId, content]
  );

  const handleExternalLinkClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const el = (e.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
      if (!el) return;
      const href = el.getAttribute("href");
      if (!href) return;
      if (isVaultFileLink(href)) {
        e.preventDefault();
        e.stopPropagation();
        void openVaultFileLink(href, noteId);
        return;
      }
      if (!href.startsWith("http")) return;
      e.preventDefault();
      e.stopPropagation();
      window.open(href, "_blank");
    },
    [noteId]
  );

  const handleLinkClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      handleWikilinkClick(e);
      handleExternalLinkClick(e);
    },
    [handleWikilinkClick, handleExternalLinkClick]
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // NOTE: do NOT preventDefault — that suppresses Electron's webContents
      // "context-menu" event, which is the only source of spellcheck data.
      // Electron has no built-in context menu, so nothing native appears anyway;
      // spellcheck suggestions are merged in below via the IPC listener.
      e.stopPropagation();
      // The code language field has its own text and selection; Cut or Paste
      // from this menu would act on the note instead.
      if (e.target instanceof HTMLInputElement) return;
      // Every menu action works on the editor's selection, so make that the
      // place that was right-clicked. The browser moves its own caret there too,
      // but ProseMirror only hears of it after the menu has been built, so the
      // Table and code block items were missing and Insert went to the old caret.
      const view = getEditorViewForNote(noteId);
      if (view && view.dom.contains(e.target as Node)) {
        setActiveEditorView(view);
        const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
        const { from, to } = view.state.selection;
        if (at && (at.pos < from || at.pos > to || from === to)) {
          view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))));
        }
      }
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        link: linkFromElement(e.target as Element),
        spell: null,
        surface: "edit",
        selectedText: "",
        containerEl: e.currentTarget,
      });
    },
    [noteId]
  );

  const handleReadContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const selectedText = window.getSelection()?.toString() ?? "";
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        link: linkFromElement(e.target as Element),
        spell: null,
        surface: "read",
        selectedText,
        containerEl: e.currentTarget,
      });
    },
    []
  );

  // Merge spellcheck suggestions (from the main process) into an open editor
  // context menu. The right-click opens the menu synchronously; this IPC event
  // arrives a tick later with the misspelled word + dictionary suggestions.
  useEffect(() => {
    const unsub = window.electronAPI?.on("editor:spellcheck-context", (...args: unknown[]) => {
      const data = args[0] as SpellContext | undefined;
      if (!data || !data.misspelledWord) return;
      setCtxMenu((prev) => (prev && prev.surface === "edit" ? { ...prev, spell: data } : prev));
    });
    return () => { unsub?.(); };
  }, []);

  useEffect(() => {
    setCtxMenu(null);
  }, [noteId]);

  const closeCtxMenu = useCallback(() => {
    setCtxMenu(null);
  }, []);

  // Keep SourceEditor / VimEditor mounted across in-place renames (same
  // externalVersion) so cursor, focus, and undo history are preserved when
  // auto-renaming Untitled.md on save.
  const cmSessionRef = useRef({ noteId, externalVersion, session: 0 });
  if (cmSessionRef.current.noteId !== noteId || cmSessionRef.current.externalVersion !== externalVersion) {
    const sameDocRename =
      cmSessionRef.current.externalVersion === externalVersion &&
      isRenamedFrom(cmSessionRef.current.noteId, noteId);
    cmSessionRef.current = {
      noteId,
      externalVersion,
      session: sameDocRename ? cmSessionRef.current.session : cmSessionRef.current.session + 1,
    };
  }
  const cmEditorKey = `cm-${cmSessionRef.current.session}`;

  // Vim mode: completely separate editor — keep as early return. Locked notes
  // and Reading mode fall through to the read-only view below; Vim used to
  // ignore both, so typing in a locked note was silently discarded (P1-10).
  if (vimMode && !isReadOnly && !isSourceMode) {
    return <React.Suspense fallback={null}><VimEditor key={cmEditorKey} noteId={noteId} content={content} onChange={onChange} /></React.Suspense>;
  }

  // Unified return: reading, source, and edit modes share a single MilkdownProvider
  // so the Milkdown WYSIWYG editor stays mounted (display:none) while in reading/source
  // mode, preserving its undo history and cursor position across mode switches.
  const milkdownHidden = isReadOnly || isSourceMode;
  return (
    <MilkdownProvider>
      <div style={{ position: "relative", height: "100%", display: "flex", flexDirection: "column", overflow: "hidden", overflowX: "clip" }}>

        {/* ── Reading mode overlay ── */}
        {isReadOnly && (
          <>
            {showFindBar && (
              <FindBar
                onClose={() => { setShowFindBar(false); setFindBarReplace(false); }}
                mode="read"
                readingContainerRef={readingContainerRef}
                initialShowReplace={findBarReplace}
              />
            )}
            <div
              ref={readingContainerRef}
              className="grimoire-reader-mode"
              tabIndex={0}
              style={{ flex: 1, overflowY: "auto", overflowX: "clip", background: "var(--bg)", height: "100%", outline: "none" }}
              onClick={handleLinkClick}
              onContextMenu={handleReadContextMenu}
            >
              <MarkdownPreview noteId={noteId} content={readingBody} onWikilinkClick={openNoteRespectingSetting} />
            </div>
          </>
        )}

        {/* ── Source mode view ── */}
        {isSourceMode && (
          <div style={{ position: "relative", display: "flex", flexDirection: "column", flex: 1, height: "100%", overflow: "hidden", overflowX: "clip" }}>
            {isLargeFile && (
              <div style={{ position: "absolute", top: 4, right: 12, zIndex: 10, fontSize: 10, color: "var(--muted)", background: "var(--surface)", padding: "2px 8px", borderRadius: 4, border: "1px solid var(--overlay)" }}>
                Large file ({(content.length / 1024 / 1024).toFixed(1)} MB) — source mode for performance
              </div>
            )}
            {showFindBar && (
              <FindBar
                onClose={() => { setShowFindBar(false); setFindBarReplace(false); }}
                mode="source"
                content={content}
                initialShowReplace={findBarReplace}
              />
            )}
            <AIFloatingToolbar containerRef={editorContainerRef} />
            <div style={{ display: "flex", flex: 1, overflow: "hidden", overflowX: "clip" }}>
              <React.Suspense fallback={null}><SourceEditor key={cmEditorKey} noteId={noteId} content={content} onChange={onChange} /></React.Suspense>
              {showPreview && (
                <div style={{ flex: 1, minWidth: 0, position: "relative", display: "flex", flexDirection: "column", overflow: "hidden", borderLeft: "1px solid var(--overlay)" }}>
                  <button
                    type="button"
                    onClick={() => setShowPreview(false)}
                    style={{ position: "absolute", top: 8, right: 12, zIndex: 10, background: "var(--surface0, var(--surface))", border: "1px solid var(--overlay)", borderRadius: "4px", padding: "4px", cursor: "pointer", color: "var(--subtext0, var(--muted))", display: "flex", alignItems: "center", justifyContent: "center" }}
                    title="Close preview"
                  >
                    <X size={14} />
                  </button>
                  <div
                    style={{ flex: 1, overflowY: "auto", overflowX: "clip", background: "var(--bg)" }}
                    onContextMenu={handleReadContextMenu}
                  >
                    <MarkdownPreview noteId={noteId} content={readingBody} onWikilinkClick={openNoteRespectingSetting} />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── WYSIWYG edit mode — always mounted, hidden when not active ── */}
        <div
          ref={editorContainerRef}
          style={{ position: "relative", display: milkdownHidden ? "none" : "flex", flexDirection: "column", height: "100%", overflow: "hidden", overflowX: "clip", flex: 1 }}
        >
          {!milkdownHidden && !contentReady && (
            <div style={{ position: "absolute", inset: 0, zIndex: 5, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg)", color: "var(--muted)", fontSize: 13 }}>
              <div style={{ width: 16, height: 16, border: "2px solid var(--overlay)", borderTopColor: "var(--accent)", borderRadius: "50%", animation: "spin 0.8s linear infinite", marginRight: 8 }} />
              Loading note...
            </div>
          )}
          {!milkdownHidden && showFindBar && (
            <FindBar
              onClose={() => { setShowFindBar(false); setFindBarReplace(false); }}
              initialShowReplace={findBarReplace}
            />
          )}
          {!milkdownHidden && <AIFloatingToolbar containerRef={editorContainerRef} />}
          <div
            style={{ display: "flex", flex: 1, overflow: "hidden", overflowX: "clip" }}
            onClick={handleLinkClick}
          >
            <div
              ref={milkdownScrollRef}
              onContextMenu={handleContextMenu}
              style={{ flex: 1, minWidth: 0, overflowY: "auto", overflowX: "clip", background: "var(--bg)", borderRight: showPreview ? "1px solid var(--overlay)" : "none" }}
            >
              <MilkdownEditor
                body={body}
                noteId={noteId}
                externalVersion={externalVersion}
                contentReady={contentReady}
                scrollContainerRef={milkdownScrollRef}
                isHidden={milkdownHidden}
                fmRef={fmRef}
                onChangeRef={onChangeRef}
                vaultPathRef={vaultPathRef}
                notesRef={notesRef}
                autocompleteEnabledRef={autocompleteEnabledRef}
                calloutsEnabledRef={calloutsEnabledRef}
                noteEmbedsEnabledRef={noteEmbedsEnabledRef}
                spellCheckRef={spellCheckRef}
                attachmentFolderRef={attachmentFolderRef}
                mediaAutoplayRef={mediaAutoplayRef}
                wikilinkFormatRef={wikilinkFormatRef}
                noteFolderRef={noteFolderRef}
              />
            </div>
            {showPreview && !milkdownHidden && (
              <div style={{ flex: 1, minWidth: 0, position: "relative", display: "flex", flexDirection: "column", overflow: "hidden" }}>
                <button
                  type="button"
                  onClick={() => setShowPreview(false)}
                  style={{ position: "absolute", top: 8, right: 12, zIndex: 10, background: "var(--surface0, var(--surface))", border: "1px solid var(--overlay)", borderRadius: "4px", padding: "4px", cursor: "pointer", color: "var(--subtext0, var(--muted))", display: "flex", alignItems: "center", justifyContent: "center" }}
                  title="Close preview"
                >
                  <X size={14} />
                </button>
                <div
                  style={{ flex: 1, overflowY: "auto", overflowX: "clip", background: "var(--bg)" }}
                  onContextMenu={handleReadContextMenu}
                >
                  <MarkdownPreview noteId={noteId} content={readingBody} onWikilinkClick={openNoteRespectingSetting} />
                </div>
              </div>
            )}
          </div>
        </div>

        {ctxMenu && (
          <ContextMenu
            x={ctxMenu.x}
            y={ctxMenu.y}
            items={(() => {
              const currentNoteObj = notes.find((n) => n.id === noteId);
              const mobile = isMobilePlatform();
              const linkItems = buildLinkMenu(ctxMenu.link, notes, mobile);
              const fileItems = currentNoteObj
                ? buildEditorFileItems({
                    surface: ctxMenu.surface === "read" ? "reading" : "editor",
                    note: currentNoteObj,
                    mobile,
                    starred: useStore.getState().starredNoteIds.includes(noteId),
                    editorMode,
                    locked: readOnlyNoteIds.includes(noteId),
                  })
                : [];
              if (ctxMenu.surface === "read") {
                const isNoteLocked = readOnlyNoteIds.includes(noteId);
                return buildReadContextMenuItems(
                  linkItems,
                  ctxMenu.selectedText,
                  ctxMenu.containerEl,
                  editorMode === "read" && !isNoteLocked,
                  () => useStore.getState().setEditorMode("edit"),
                  fileItems,
                );
              }
              const spellItems = buildSpellSuggestionItems(ctxMenu.spell);
              const baseItems = buildEditorContextMenuItems(
                noteId,
                editorContainerRef,
                linkItems,
                buildEditorAISubmenu(createProseMirrorAIAdapter(editorContainerRef), {
                  presets: aiPromptPresets,
                  inlineAI,
                  noteTitle: currentNoteObj?.title,
                  noteContent: content,
                  noteFilename: currentNoteObj?.path.split("/").pop(),
                  addToast,
                  removeToast,
                }),
                vaultPathRef,
                attachmentFolderRef,
                fileItems,
              );
              return spellItems.length
                ? [...spellItems, { separator: true, label: "" }, ...baseItems]
                : baseItems;
            })()}
            onClose={closeCtxMenu}
          />
        )}
      </div>
    </MilkdownProvider>
  );
}
