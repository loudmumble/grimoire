# Context menu parity

Grimoire's context menus follow Obsidian's. This page is the human-readable
checklist; the enforced version is
[`src/components/menus/menuParitySpec.ts`](../src/components/menus/menuParitySpec.ts),
which the unit tests (`src/components/menus/__tests__/noteMenus.test.ts`) and
the e2e test (`e2e/context-menu-parity.mjs`) hold every menu to.

## How the menus are built

All note menus come from one place, so a fix or a new item reaches every menu
at once:

| Piece | File |
| --- | --- |
| Menu definitions (item order, labels, ids) | `src/components/menus/noteMenus.tsx` |
| What each action does | `src/lib/noteActions.ts` |
| Must-show / must-not-show list per menu | `src/components/menus/menuParitySpec.ts` |
| Separator tidying, hidden items | `src/components/menus/menuModel.ts` |

Before this, the file explorer, tab bar, the ⋮ note menu and the editor menus
each had their own copy of these actions. The copies drifted (for example the
⋮ menu moved files without updating links), which is how features kept
regressing.

## Menus

**File explorer, right-click a file:** Open in new tab, Open to the right,
Open in new window · Make a copy, Move file to, Bookmark, Merge entire file
with · Export to PDF · Copy path (Grimoire URL, path from vault folder,
system path) · Open in default app, Show in system explorer · Git: Stage,
Unstage, Add to .gitignore · Rename, Delete.

**File explorer, right-click a folder:** New folder, New note, New canvas ·
Make a copy, Move folder to, Search in folder · Git items · Copy path, Show in
system explorer · Rename, Delete.

**Tab:** Close, Close others, Close tabs to the right, Close all · Pin/Unpin ·
then the note menu below.

**Note menu (⋮ button, and the tab menu after the tab items):** Editing view /
Reading view / Source mode (the current one is hidden) · Split right, Open
preview side by side, Open in new window · Rename, Move file to, Bookmark,
Merge entire file with, Add file property · Export to PDF · Find, Replace ·
Copy path · Open version history, Open source control, Open linked view
(backlinks, outgoing links, local graph, outline, file properties) · Reveal file
in navigation, Open in default app, Show in system explorer · Delete file.

**Editor (Edit, Source and Vim modes):** spelling suggestions · link items ·
AI Agent · Table (inside a table) · Change code language (inside a code block,
Edit mode) · Add link, Add external link, Add embed ·
Format, Paragraph, Insert · Cut, Copy, Paste, Paste as plain text · Select all ·
File (the note menu, which holds Export to PDF).

**Reading mode:** link items · Copy, Select all · Switch to Edit mode · File
(the note menu, which holds Export to PDF). Never Cut, Paste or formatting.

**Link items (right-click a link in any mode):** a wikilink to an existing note
offers Open link, Open in new tab, Open to the right, Open in new window, Copy
link; a wikilink to a missing note offers Create note and Copy link; a web
link offers Open link and Copy URL.

## Rules the tests enforce

- Every required item is present on its menu; forbidden ones are absent.
- No duplicate ids, no duplicate labels at one level, no stray separators.
- Delete is marked destructive. On desktop it moves to the trash and the
  prompt says so; on Android it is permanent and the prompt says so.
- Export to PDF is enabled for Markdown notes and disabled for other files.
- Desktop-only items (Open in new window, Show in system explorer, Copy system
  path) are hidden on Android.
- In Vim mode, Find and Replace are hidden (Vim has its own `/` search).
- A locked (read-only) note offers nothing that rewrites its content (Merge,
  Add file property), and those actions refuse a locked note.
- Creating files from a menu (New canvas, Create note from a link) never
  replaces a file that already exists on disk.
