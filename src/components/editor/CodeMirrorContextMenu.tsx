import React, { useEffect, useState, useCallback } from "react";
import type { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import ContextMenu, { type MenuItemDef } from "@/components/ContextMenu";
import { buildSpellSuggestionItems, type SpellContext } from "@/lib/spellcheck";
import { buildEditorAISubmenu, type EditorAIAdapter } from "./editorAIActions";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { useToast } from "@/components/ui/Toast";
import { buildLinkMenu, buildEditorFileItems, type LinkAtPointer } from "@/components/menus/noteMenus";
import { isMobilePlatform } from "@/lib/noteActions";
import { linkAtOffset } from "@/lib/linkAtOffset";
import {
  Bold, Italic, Strikethrough, Highlighter, Code, Sigma, MessageSquareOff,
  RemoveFormatting, List, ListOrdered, ListChecks, Heading1, Heading2, Heading3,
  Heading4, Heading5, Heading6, Pilcrow, Quote, Minus, Code2, Table,
  ImageIcon, MessageSquare, Link, ExternalLink, FileCode2, FilePlus2,
  Bookmark, Calendar, Clock, Scissors, Copy, ClipboardPaste, ClipboardType,
  MousePointerClick, Wand2,
} from "lucide-react";

const ICON_SIZE = 14;

export interface CmContextMenuState {
  x: number;
  y: number;
  spell: SpellContext | null;
  link: LinkAtPointer | null;
}

/** The wikilink or URL under the pointer in the CodeMirror document. */
function linkAtCoords(view: EditorView | null, x: number, y: number): LinkAtPointer | null {
  if (!view) return null;
  const pos = view.posAtCoords({ x, y });
  if (pos == null) return null;
  const line = view.state.doc.lineAt(pos);
  return linkAtOffset(line.text, pos - line.from);
}

export function wrapCmSelection(view: EditorView, open: string, close = open): void {
  const { from, to } = view.state.selection.main;
  const sel = view.state.sliceDoc(from, to);
  if (sel.startsWith(open) && sel.endsWith(close) && sel.length >= open.length + close.length) {
    const unwrapped = sel.slice(open.length, sel.length - close.length);
    view.dispatch({
      changes: { from, to, insert: unwrapped },
      selection: EditorSelection.range(from, from + unwrapped.length),
    });
  } else if (
    from >= open.length &&
    to + close.length <= view.state.doc.length &&
    view.state.sliceDoc(from - open.length, from) === open &&
    view.state.sliceDoc(to, to + close.length) === close
  ) {
    view.dispatch({
      changes: { from: from - open.length, to: to + close.length, insert: sel },
      selection: EditorSelection.range(from - open.length, from - open.length + sel.length),
    });
  } else {
    const wrapped = `${open}${sel}${close}`;
    view.dispatch({
      changes: { from, to, insert: wrapped },
      selection: sel
        ? EditorSelection.range(from + open.length, from + open.length + sel.length)
        : EditorSelection.cursor(from + open.length),
    });
  }
  view.focus();
}

const EXISTING_BLOCK_PREFIX_RE = /^(?:#{1,6}\s+|-\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s+)/;

function prefixCmLines(view: EditorView, prefix: string): void {
  const { from, to } = view.state.selection.main;
  const startLine = view.state.doc.lineAt(from);
  const endLine = view.state.doc.lineAt(to);
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let ln = startLine.number; ln <= endLine.number; ln++) {
    const line = view.state.doc.line(ln);
    if (!prefix) {
      // Body: strip any heading/list/quote prefix
      const existing = line.text.match(EXISTING_BLOCK_PREFIX_RE);
      if (existing) {
        changes.push({ from: line.from, to: line.from + existing[0].length, insert: "" });
      }
      continue;
    }
    if (line.text.startsWith(prefix)) {
      changes.push({ from: line.from, to: line.from + prefix.length, insert: "" });
    } else {
      const existing = line.text.match(EXISTING_BLOCK_PREFIX_RE);
      if (existing) {
        changes.push({ from: line.from, to: line.from + existing[0].length, insert: prefix });
      } else {
        changes.push({ from: line.from, to: line.from, insert: prefix });
      }
    }
  }
  if (changes.length > 0) view.dispatch({ changes });
  view.focus();
}

function clearCmFormatting(view: EditorView): void {
  const { from, to } = view.state.selection.main;
  if (from === to) {
    prefixCmLines(view, "");
    return;
  }
  const sel = view.state.sliceDoc(from, to);
  const cleaned = sel
    .replace(/(\*\*|__|~~|==|%%)(.*?)\1/g, "$2")
    .replace(/([*_`$])(.*?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(?:-\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s+)/gm, "");
  view.dispatch({
    changes: { from, to, insert: cleaned },
    selection: EditorSelection.range(from, from + cleaned.length),
  });
  view.focus();
}

function insertCmText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + text.length),
  });
  view.focus();
}

/** Insert [^n] after the selection and its definition at the end of the note. */
function insertCmFootnote(view: EditorView): void {
  const text = view.state.doc.toString();
  let n = 1;
  while (text.includes(`[^${n}]`)) n++;
  const at = view.state.selection.main.to;
  const end = text.trimEnd().length;
  const ref = `[^${n}]`;
  const def = `\n\n[^${n}]: `;
  view.dispatch({
    changes: at >= end
      ? { from: at, to: text.length, insert: `${ref}${def}` }
      : [{ from: at, insert: ref }, { from: end, to: text.length, insert: def }],
    selection: EditorSelection.cursor(Math.max(at, end) + ref.length + def.length),
    scrollIntoView: true,
  });
  view.focus();
}

function currentDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function currentTimeStr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function getParagraphAtPos(view: EditorView, pos: number): string {
  const doc = view.state.doc;
  const curLine = doc.lineAt(pos);
  if (!curLine.text.trim()) return "";
  let startLine = curLine.number;
  while (startLine > 1 && doc.line(startLine - 1).text.trim() !== "") {
    startLine--;
  }
  let endLine = curLine.number;
  while (endLine < doc.lines && doc.line(endLine + 1).text.trim() !== "") {
    endLine++;
  }
  const from = doc.line(startLine).from;
  const to = doc.line(endLine).to;
  return doc.sliceString(from, to).trim();
}

/** `vim`: the menu belongs to the Vim editor, whose own / search replaces Find. */
export function useCodeMirrorContextMenu(viewRef: React.RefObject<EditorView | null>, noteId?: string, opts?: { vim?: boolean }) {
  const [ctxMenu, setCtxMenu] = useState<CmContextMenuState | null>(null);

  const onContextMenu = useCallback((e: React.MouseEvent) => {
    // Do NOT preventDefault — Electron's webContents "context-menu" event
    // provides spellcheck suggestions via IPC a tick later.
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, spell: null, link: linkAtCoords(viewRef.current, e.clientX, e.clientY) });
  }, [viewRef]);

  useEffect(() => {
    const unsub = window.electronAPI?.on("editor:spellcheck-context", (...args: unknown[]) => {
      const data = args[0] as SpellContext | undefined;
      if (!data || !data.misspelledWord) return;
      setCtxMenu((prev) => (prev ? { ...prev, spell: data } : prev));
    });
    return () => { unsub?.(); };
  }, []);

  const close = useCallback(() => setCtxMenu(null), []);

  const menuElement = ctxMenu ? (
    <CodeMirrorContextMenuOverlay
      ctxMenu={ctxMenu}
      viewRef={viewRef}
      noteId={noteId}
      vim={Boolean(opts?.vim)}
      onClose={close}
    />
  ) : null;

  return { onContextMenu, menuElement };
}

function CodeMirrorContextMenuOverlay({
  ctxMenu,
  viewRef,
  noteId,
  vim,
  onClose,
}: {
  ctxMenu: CmContextMenuState;
  viewRef: React.RefObject<EditorView | null>;
  noteId?: string;
  vim: boolean;
  onClose: () => void;
}) {
  const { aiPromptPresets, inlineAI, notes, activeNoteId, starredNoteIds, editorMode, readOnlyNoteIds } = useStore(useShallow((s) => ({
    aiPromptPresets: s.aiPromptPresets,
    inlineAI: s.inlineAI,
    notes: s.notes,
    activeNoteId: s.activeTabId ?? s.activeNoteId,
    starredNoteIds: s.starredNoteIds,
    editorMode: s.editorMode,
    readOnlyNoteIds: s.readOnlyNoteIds,
  })));
  const { addToast, removeToast } = useToast();

  const view = viewRef.current;
  const sel = view?.state.selection.main;
  const hasSelection = Boolean(sel && sel.from !== sel.to);
  const resolvedNoteId = noteId ?? activeNoteId;
  const targetNote = notes.find((n) => n.id === resolvedNoteId);

  const cmAIAdapter: EditorAIAdapter = {
    capture: () => {
      const v = viewRef.current;
      if (!v) return null;
      const { from, to } = v.state.selection.main;
      const doc = v.state.doc;
      const isSel = from !== to;
      const selectionText = isSel ? v.state.sliceDoc(from, to) : "";
      const fallbackText = isSel ? selectionText : (getParagraphAtPos(v, from) || doc.toString());
      return {
        hasSelection: isSel,
        selectionText,
        fallbackText,
        apply: (result, mode) => {
          if (viewRef.current !== v || v.state.doc !== doc) return false;
          if (mode === "append-after") {
            const insertAt = isSel ? to : v.state.doc.lineAt(to).to;
            const sep = insertAt > 0 && v.state.sliceDoc(insertAt - 1, insertAt) !== "\n" ? "\n\n" : "\n";
            v.dispatch({
              changes: { from: insertAt, to: insertAt, insert: `${sep}${result}` },
              selection: EditorSelection.cursor(insertAt + sep.length + result.length),
            });
          } else {
            v.dispatch({
              changes: { from, to, insert: result },
              selection: EditorSelection.cursor(from + result.length),
            });
          }
          v.focus();
          return true;
        },
      };
    },
  };

  const aiSubmenu = buildEditorAISubmenu(cmAIAdapter, {
    presets: aiPromptPresets,
    inlineAI,
    noteTitle: targetNote?.title,
    noteContent: view?.state.doc.toString() ?? targetNote?.content,
    noteFilename: targetNote?.path.split("/").pop(),
    addToast,
    removeToast,
  });

  const pasteBoundPlainText = () => {
    const v = viewRef.current;
    if (!v) return;
    const capturedDoc = v.state.doc;
    const { from, to } = v.state.selection.main;
    void navigator.clipboard.readText().then((text) => {
      if (!text || viewRef.current !== v || v.state.doc !== capturedDoc) return;
      v.dispatch({
        changes: { from, to, insert: text },
        selection: EditorSelection.cursor(from + text.length),
      });
      v.focus();
    }).catch(() => { /* ignore */ });
  };

  const spellItems = buildSpellSuggestionItems(ctxMenu.spell);
  const mobile = isMobilePlatform();
  const linkItems = buildLinkMenu(ctxMenu.link, notes, mobile);
  const fileItems = targetNote
    ? buildEditorFileItems({
        surface: "editor",
        note: targetNote,
        mobile,
        starred: starredNoteIds.includes(targetNote.id),
        editorMode,
        // The editor that owns the menu decides: Source mode, and Edit mode on a
        // very large note, both use SourceEditor even with Vim on.
        vimActive: vim,
        locked: readOnlyNoteIds.includes(targetNote.id),
      })
    : [];
  const baseItems: MenuItemDef[] = [
    ...linkItems,
    {
      label: "AI Agent",
      icon: <Wand2 size={ICON_SIZE} />,
      submenu: aiSubmenu,
    },
    { separator: true, label: "" },
    {
      label: "Add link",
      icon: <Link size={ICON_SIZE} />,
      shortcut: "Ctrl+K",
      onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "[[", "]]"); },
    },
    {
      label: "Add external link",
      icon: <ExternalLink size={ICON_SIZE} />,
      onClick: () => {
        const v = viewRef.current;
        if (!v) return;
        const { from, to } = v.state.selection.main;
        const text = v.state.sliceDoc(from, to) || "link";
        const md = `[${text}](https://)`;
        v.dispatch({
          changes: { from, to, insert: md },
          selection: EditorSelection.cursor(from + md.length - 1),
        });
        v.focus();
      },
    },
    {
      label: "Add embed",
      icon: <FileCode2 size={ICON_SIZE} />,
      onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "![[", "]]"); },
    },
    { separator: true, label: "" },
    {
      label: "Format",
      submenu: [
        { label: "Bold", icon: <Bold size={ICON_SIZE} />, shortcut: "Ctrl+B", onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "**"); } },
        { label: "Italic", icon: <Italic size={ICON_SIZE} />, shortcut: "Ctrl+I", onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "*"); } },
        { label: "Strikethrough", icon: <Strikethrough size={ICON_SIZE} />, onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "~~"); } },
        { label: "Highlight", icon: <Highlighter size={ICON_SIZE} />, onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "=="); } },
        { separator: true, label: "" },
        { label: "Code", icon: <Code size={ICON_SIZE} />, onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "`"); } },
        { label: "Math", icon: <Sigma size={ICON_SIZE} />, onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "$"); } },
        { label: "Comment", icon: <MessageSquareOff size={ICON_SIZE} />, onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "%%"); } },
        { separator: true, label: "" },
        { label: "Clear formatting", icon: <RemoveFormatting size={ICON_SIZE} />, onClick: () => { if (viewRef.current) clearCmFormatting(viewRef.current); } },
      ],
    },
    {
      label: "Paragraph",
      submenu: [
        { label: "Bullet list", icon: <List size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "- "); } },
        { label: "Numbered list", icon: <ListOrdered size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "1. "); } },
        { label: "Task list", icon: <ListChecks size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "- [ ] "); } },
        { separator: true, label: "" },
        { label: "Heading 1", icon: <Heading1 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "# "); } },
        { label: "Heading 2", icon: <Heading2 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "## "); } },
        { label: "Heading 3", icon: <Heading3 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "### "); } },
        { label: "Heading 4", icon: <Heading4 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "#### "); } },
        { label: "Heading 5", icon: <Heading5 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "##### "); } },
        { label: "Heading 6", icon: <Heading6 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "###### "); } },
        { separator: true, label: "" },
        { label: "Body", icon: <Pilcrow size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, ""); } },
        { label: "Quote", icon: <Quote size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "> "); } },
      ],
    },
    {
      label: "Insert",
      submenu: [
        { label: "Footnote", icon: <Bookmark size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmFootnote(viewRef.current); } },
        { label: "Template…", icon: <FilePlus2 size={ICON_SIZE} />, onClick: () => window.dispatchEvent(new CustomEvent("grimoire:insert-template", { detail: { noteId: resolvedNoteId } })) },
        { label: "Table", icon: <Table size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n| Column 1 | Column 2 |\n| --- | --- |\n| | |\n"); } },
        { label: "Callout", icon: <MessageSquare size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n> [!info] Note\n> \n"); } },
        { label: "Horizontal rule", icon: <Minus size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n---\n"); } },
        { label: "Code block", icon: <Code2 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n```\n\n```\n"); } },
        { label: "Math block", icon: <Sigma size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n$$\n\n$$\n"); } },
        { label: "Image", icon: <ImageIcon size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "![alt](url)"); } },
        { label: "Embed", icon: <FileCode2 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "![[", "]]"); } },
        { separator: true, label: "" },
        { label: "Current date", icon: <Calendar size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, currentDateStr()); } },
        { label: "Current time", icon: <Clock size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, currentTimeStr()); } },
      ],
    },
    { separator: true, label: "" },
    {
      label: "Cut",
      icon: <Scissors size={ICON_SIZE} />,
      shortcut: "Ctrl+X",
      disabled: !hasSelection,
      onClick: () => {
        const v = viewRef.current;
        if (!v) return;
        const { from, to } = v.state.selection.main;
        if (from === to) return;
        const capturedDoc = v.state.doc;
        const text = v.state.sliceDoc(from, to);
        void navigator.clipboard.writeText(text).then(() => {
          if (viewRef.current !== v || v.state.doc !== capturedDoc) return;
          v.dispatch({ changes: { from, to, insert: "" } });
          v.focus();
        }).catch(() => { /* clipboard write failed — retain selection */ });
      },
    },
    {
      label: "Copy",
      icon: <Copy size={ICON_SIZE} />,
      shortcut: "Ctrl+C",
      disabled: !hasSelection,
      onClick: () => {
        const v = viewRef.current;
        if (!v) return;
        const { from, to } = v.state.selection.main;
        if (from === to) return;
        navigator.clipboard.writeText(v.state.sliceDoc(from, to)).catch(() => { /* ignore */ });
      },
    },
    {
      label: "Paste",
      icon: <ClipboardPaste size={ICON_SIZE} />,
      shortcut: "Ctrl+V",
      onClick: pasteBoundPlainText,
    },
    {
      label: "Paste as plain text",
      icon: <ClipboardType size={ICON_SIZE} />,
      shortcut: "Ctrl+Shift+V",
      onClick: pasteBoundPlainText,
    },
    {
      label: "Select all",
      icon: <MousePointerClick size={ICON_SIZE} />,
      shortcut: "Ctrl+A",
      onClick: () => {
        const v = viewRef.current;
        if (!v) return;
        v.dispatch({ selection: EditorSelection.range(0, v.state.doc.length) });
        v.focus();
      },
    },
    ...fileItems,
  ];

  const items = spellItems.length
    ? [...spellItems, { separator: true, label: "" }, ...baseItems]
    : baseItems;

  return <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={items} onClose={onClose} />;
}
