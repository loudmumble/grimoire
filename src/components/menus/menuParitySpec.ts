/**
 * Context-menu parity spec: what each menu MUST show and must NOT show.
 *
 * This is the checklist of Obsidian's menus as Grimoire implements them (see
 * docs/CONTEXT_MENU_PARITY.md). src/components/menus/__tests__ holds every
 * surface to it, so removing or misplacing an item fails the build instead of
 * silently regressing again.
 */
import type { NoteMenuSurface } from "./noteMenus";

export interface SurfaceSpec {
  /** Item ids that must be present (at any depth). */
  required: string[];
  /** Item ids that must never appear on this surface. */
  forbidden: string[];
}

/** Items that only work on desktop and must be hidden on Android/iOS. */
export const DESKTOP_ONLY_IDS = [
  "open.window",
  "file.show-in-explorer",
  "file.copy-abs-path",
  "link.open-window",
];

const NOTE_MENU_CORE = [
  "file.rename", "file.move", "file.bookmark", "file.merge", "file.add-property",
  "file.export-pdf", "file.find", "file.replace",
  "file.copy-path", "file.copy-url", "file.copy-vault-path", "file.copy-abs-path",
  "file.version-history", "file.linked-view",
  "file.linked-view.backlinks", "file.linked-view.outgoing", "file.linked-view.graph", "file.linked-view.outline",
  "file.reveal", "file.open-default-app", "file.show-in-explorer", "file.delete",
];

export const MENU_PARITY: Record<NoteMenuSurface, SurfaceSpec> = {
  explorer: {
    required: [
      "open.new-tab", "open.right", "open.window",
      "file.make-copy", "file.move", "file.bookmark", "file.merge",
      "file.export-pdf",
      "file.copy-path", "file.copy-url", "file.copy-vault-path", "file.copy-abs-path",
      "file.open-default-app", "file.show-in-explorer",
      "file.rename", "file.delete",
    ],
    forbidden: ["tab.close", "tab.pin", "view.read", "view.source", "file.find", "file.replace"],
  },
  tab: {
    required: [
      "tab.close", "tab.close-others", "tab.close-right", "tab.close-all", "tab.pin",
      "layout.split-right", "open.window", "view.read", "view.source",
      ...NOTE_MENU_CORE,
    ],
    forbidden: ["file.make-copy", "open.new-tab"],
  },
  more: {
    required: ["layout.split-right", "layout.preview", "open.window", "view.read", "view.source", "file.source-control", ...NOTE_MENU_CORE],
    forbidden: ["tab.close", "tab.close-others", "tab.close-all", "tab.pin", "file.make-copy"],
  },
  editor: {
    required: ["editor.export-pdf", "editor.file", ...NOTE_MENU_CORE],
    forbidden: ["tab.close", "tab.pin", "view.read", "view.source", "layout.split-right", "file.make-copy"],
  },
  reading: {
    required: ["reading.export-pdf", "reading.file", ...NOTE_MENU_CORE],
    forbidden: ["tab.close", "tab.pin", "view.read", "view.source", "layout.split-right", "file.make-copy"],
  },
};

/** Labels the editor menus (Edit, Source, Vim) must show, in Obsidian's words. */
export const EDITOR_MENU_LABELS = [
  "Add link", "Add external link", "Format", "Paragraph", "Insert",
  "Cut", "Copy", "Paste", "Paste as plain text", "Select all",
  "Export to PDF...", "File",
];

/** Labels the Reading mode menu must show. */
export const READING_MENU_LABELS = ["Copy", "Select all", "Export to PDF...", "File"];

/** Labels that must NOT appear in Reading mode (it can't be edited). */
export const READING_MENU_FORBIDDEN_LABELS = ["Cut", "Paste", "Paste as plain text", "Format", "Paragraph", "Insert", "Add link"];
