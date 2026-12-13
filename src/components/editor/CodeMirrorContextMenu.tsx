import React, { useEffect, useState, useCallback } from "react";
import type { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import ContextMenu, { type MenuItemDef } from "@/components/ContextMenu";
import { buildSpellSuggestionItems, type SpellContext } from "@/lib/spellcheck";
import {
  Bold, Italic, Strikethrough, Highlighter, Code, Sigma,
  List, ListOrdered, ListChecks, Heading1, Heading2, Heading3, Quote,
  Minus, Code2, Table, MessageSquare, Link,
  Scissors, Copy, ClipboardPaste, MousePointerClick,
} from "lucide-react";

const ICON_SIZE = 14;

export interface CmContextMenuState {
  x: number;
  y: number;
  spell: SpellContext | null;
}

function wrapCmSelection(view: EditorView, open: string, close = open): void {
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
  view.dispatch({ changes });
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

export function useCodeMirrorContextMenu(viewRef: React.RefObject<EditorView | null>) {
  const [ctxMenu, setCtxMenu] = useState<CmContextMenuState | null>(null);

  const onContextMenu = useCallback((e: React.MouseEvent) => {
    // Do NOT preventDefault — Electron's webContents "context-menu" event
    // provides spellcheck suggestions via IPC a tick later.
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, spell: null });
  }, []);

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
      onClose={close}
    />
  ) : null;

  return { onContextMenu, menuElement };
}

function CodeMirrorContextMenuOverlay({
  ctxMenu,
  viewRef,
  onClose,
}: {
  ctxMenu: CmContextMenuState;
  viewRef: React.RefObject<EditorView | null>;
  onClose: () => void;
}) {
  const view = viewRef.current;
  const sel = view?.state.selection.main;
  const hasSelection = Boolean(sel && sel.from !== sel.to);

  const spellItems = buildSpellSuggestionItems(ctxMenu.spell);
  const baseItems: MenuItemDef[] = [
    {
      label: "Add link",
      icon: <Link size={ICON_SIZE} />,
      shortcut: "Ctrl+K",
      onClick: () => { if (viewRef.current) wrapCmSelection(viewRef.current, "[[", "]]"); },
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
        { separator: true, label: "" },
        { label: "Quote", icon: <Quote size={ICON_SIZE} />, onClick: () => { if (viewRef.current) prefixCmLines(viewRef.current, "> "); } },
      ],
    },
    {
      label: "Insert",
      submenu: [
        { label: "Horizontal rule", icon: <Minus size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n---\n"); } },
        { label: "Code block", icon: <Code2 size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n```\n\n```\n"); } },
        { label: "Table", icon: <Table size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n| Column 1 | Column 2 |\n| --- | --- |\n| | |\n"); } },
        { label: "Callout", icon: <MessageSquare size={ICON_SIZE} />, onClick: () => { if (viewRef.current) insertCmText(viewRef.current, "\n> [!info] Note\n> \n"); } },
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
      onClick: () => {
        navigator.clipboard.readText().then((text) => {
          const v = viewRef.current;
          if (!v || !text) return;
          insertCmText(v, text);
        }).catch(() => { /* ignore */ });
      },
    },
    { separator: true, label: "" },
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
  ];

  const items = spellItems.length
    ? [...spellItems, { separator: true, label: "" }, ...baseItems]
    : baseItems;

  return <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={items} onClose={onClose} />;
}
