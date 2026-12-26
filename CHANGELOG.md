# Changelog

All notable changes to Grimoire are documented in this file.

## [Unreleased]

### Added
- **Context menus match Obsidian again.** Export to PDF is back in the file explorer, editor (Edit, Source and Vim) and Reading mode menus. Tabs gained Close others, Close tabs to the right, Close all and the full note menu. Right-clicking a wikilink or web link offers Open link, Open in new tab, Open to the right, Open in new window and Copy link (or Create note for a missing note). Folders gained New canvas.
- **Cloud sync with Google Drive and OneDrive** (Settings > Cloud Sync) on desktop, Android and iOS. Two-way, runs on open, on a timer and when you return to the app. When a note changes on two devices, both versions are kept, and notes with unsaved edits are never overwritten. Deletes go to the trash or recycle bin, and a sync that would delete much of the vault stops and asks first. Needs a free app registration under your own Google or Microsoft account (see docs/CLOUD_SYNC.md).
- **iCloud Drive vaults on Mac and Windows**: create a vault in iCloud Drive from Settings > Cloud Sync. On macOS, files iCloud has offloaded are downloaded when the vault opens.
- **Change code language** in the right-click menu of a code block.
- **Reading mode settings** (Settings > Editor > Reading mode): match the editor, or set Reading mode's own font size, line height and paragraph spacing.

### Fixed
- **Code blocks: the language can be changed again.** Click the language in the corner, or press Backspace at the very start of the code, to edit it. Backspace no longer merges the code into the paragraph above or drops its formatting. An empty block turns back into a paragraph. ` ```c++ `, `C#` and similar names work too.
- **Saving a note changed text you hadn't touched.** HTML, escapes, frontmatter spacing, table layout, math, line breaks in table cells and text after a code block's language are now written back as they were.
- **Code, JSON, CSV and text files lost their indentation** when edited, because they went through the Markdown editor. They now open as raw text, with highlighting.
- **Pictures, audio, video and PDFs were missing in Reading mode**, and pictures with `%20` in their path in every mode.
- **Links to files** (`[report](attachments/report.pdf)`) did nothing. They now open in Grimoire or in the default app. Dropped files with spaces in their name get a working link.
- **Canvases, PDFs and pictures** open in Grimoire from the sidebar instead of the default app, so a canvas can be reopened. Files Grimoire can't show are never opened as notes.
- **Drawings needed the internet** for their fonts and part of the editor. Everything now ships with the app.
- **Mermaid diagrams** showed empty boxes.
- **Editing:** the first line of a callout was hidden, `---` didn't make a divider, Shift+Enter and Tab misbehaved in tables, Backspace pulled items out of lists from the middle of the text, right-click acted on the old caret position, and Insert footnote produced a broken footnote.
- **Source and Vim modes:** Ctrl+B, Ctrl+I and Ctrl+K work in Source mode, and the command palette opens in Vim mode.
- **Quick Capture** lost the first letters typed, and its shortcut did nothing where system-wide shortcuts aren't available, such as Wayland.
- **The Bookmarks tab** was partly cut off at the sidebar's default width.
- **Opening a file in its default app** says so when it fails, instead of doing nothing.
- **Git panel** shows Git's own explanation when a commit fails.
- The unsaved dot stayed on after Ctrl+S, the status bar counted 0 words, and a link's hover preview stayed over the next note.
- **Reading mode looked different from Edit mode.** Rendered notes inherited the editor's `pre-wrap`, so every line break became an extra blank line and notes were about twice as tall. Reading mode now uses the editor's spacing, width and blank-line handling.
- **Readable line length** stopped limiting the editor's width. Fixed.
- **Menus disagreed with each other.** The ⋮ menu moved files without updating links, and delete prompts called a trash move permanent. All menus now share one definition.
- **External changes were dropped right after a save.** A file added or changed by sync, git or another editor within 3 seconds of any save never appeared. Only the echoes of our own saves are ignored now.
- **New Vault on the welcome screen did nothing.** It now asks for a name and a location and creates the vault with a Welcome note.
- **Data loss in features that rewrite notes.** Kanban status changes, Make a copy, export, link updates and other actions read `note.content`, which is empty for notes not opened this session, and could write an empty file. They now read the note's live text.
- **Vault-wide panels only saw opened notes.** Tags, Tasks, Kanban, note health and queries now use metadata scanned from every note on disk.
- **Renaming a note left links broken.** Link updates searched only 200 files and missed `[[Note#heading]]`, `[[Note^block]]` and differently-cased links. All files are checked now.
- **Vault search** stopped at 200 files and ignored the regex toggle on the backend; both fixed on desktop and Android.
- **Save failures were silent.** They now show an error, and quitting is cancelled if a note couldn't be saved.
- **Drag-and-drop of files into a note** stopped working on Electron 32+ (`File.path` was removed). Fixed.
- **Multiple windows:** a second window now opens the same vault, window controls act on the window you clicked, the vault lock and file watcher are shared correctly, and secondary windows no longer overwrite settings.
- **Plugins:** editor API calls now work in Source and Vim modes; `note:change`, `note:save` and `vault:load` events fire; ribbon icons appear; plugin command shortcuts work.
- **Semantic index:** re-indexing is incremental again (only deleted notes' embeddings are removed), the legacy Ollama `/api/embeddings` endpoint gets the right request, and index stats count only existing notes.
- **Git panel:** correct status for renamed/staged/untracked files, per-file diffs, an "Initialise repository" button, and a clear message when `git` isn't installed.
- **Backlinks** now include `[[folder/Note]]` links. Tag scans read whole files (not the first 64 KB) and handle Windows line endings. The folder picker respects "Show hidden folders".
- **Custom hotkeys** survive updates that add new shortcuts. PDF export honours custom margins.
- `make install-system` produced an install that couldn't start; it now installs the self-contained build.

### Added
- **Deterministic Dataview-style queries** — fenced ` ```table `, ` ```list `, ` ```tasks `, and ` ```dataview ` blocks execute locally over `noteMeta` with `FROM`, `WHERE`, `SORT`, `LIMIT`, and `COLUMNS` (zero LLM calls).
- **Hybrid Search (Keyword + Semantic RRF)** — toggle in Vault Search (`Ctrl+Shift+F`) fusing full-text results with semantic embeddings via Reciprocal Rank Fusion, plus opt-in background single-note auto-indexing on save (`index_note`).
- **Source & Vim mode AI parity + interactive `Ctrl+Shift+A` presets picker** — AI selection toolbar and keyboard shortcuts now operate in WYSIWYG, Source, and Vim modes with stale-range guards; `Ctrl+Shift+A` opens a searchable presets picker modal.
- **Interactive Sync Conflict Merge UI** — side-by-side diff modal with **Keep Mine**, **Take Theirs**, and **Keep Both** actions when external/Grip edits collide with unsaved local changes.
- **GitHub Actions CI/CD** — automated `.github/workflows/ci.yml` (lint, unit tests, builds, Rust clippy/test, headless Linux E2E) and tag-triggered `.github/workflows/release.yml` (Linux/macOS/Windows/Android + `SHA256SUMS.txt`).
- **AI: Consolidate Vault by Tag** — writes one overview note per tag to `consolidated/`, citing its sources.
- **Suggest tags** on the selection toolbar, and settings to switch each selection tool and the AI Assistant on or off.
- **Open from the file manager** — `grimoire note.md` / "Open with Grimoire" opens the note in its vault.
- **Folder "Make a copy"** and **"Open to the right"** (reference pane) in the sidebar menus.
- Note-health dots in the sidebar; Smart Connections setting now hides the panel.
- `make test-e2e` / `npm run test:e2e`: Playwright click-through test of the built app.

### Performance
- **Large vaults open faster on desktop.** On a 56,000-file test vault the file list appears in 1.7 seconds instead of 6, tags and tasks are ready after 2.7 seconds instead of 16, and the window no longer freezes for several seconds while names are sorted. The file listing and the note scan now run in Rust, with the TypeScript versions as a fallback.
- **Watching a vault for outside changes** takes one system watch per vault on macOS and Windows and one per folder on Linux, instead of one per file. A note added by sync or another program no longer freezes a large vault while the list reloads.
- **Lean `highlight.js` core** — replaced full 190-language bundle with `highlight.js/lib/core` + 31 common languages, shrinking the `highlight-js` chunk from ~970 kB to ~21 kB.
- **Async & debounced store persistence** — `fileStorage.ts` now persists via async `system:write-config` (300ms debounce) with a synchronous `beforeunload` flush instead of blocking the renderer on every state update.
- **Incremental file watcher deltas** — small external single-file edits refresh only affected notes instead of triggering a full vault rescan.
- **Async main-thread folder listing, lazy Rust search index warmup, bounded `noteContent` LRU cap (100 notes), and `MarkdownPreview` HTML LRU cache (30 entries).**

### Security
- **OS Keychain (`safeStorage`)** — AI provider API keys and Grip sync keys are encrypted via Electron's OS keychain (`~/.grimoire/secrets.json`, `0o600`) and stripped from `config.json` with automatic legacy migration.
- **Sandboxed Vault Plugin Runtime** — third-party vault plugins now run by default in an isolated WebWorker with a permission-gated RPC bridge (`notes:read`, `notes:write`, `editor`, `ui`, `network`), declared permissions shown in the trust banner, and an opt-in Settings toggle (off by default) for legacy DOM plugins.
- Pasted and inserted HTML is sanitized before it reaches the editor; iframes are only allowed for vault PDFs.
- Packaged builds ship a Content-Security-Policy.
- Commands that take an absolute path, and the `grimoire-asset://` protocol, only accept files inside the open vault or chosen in a dialog / dropped on the window. Images referenced by absolute paths outside the vault no longer load.
- Vault path checks run before any folder is created.

### Android
- **Share-Sheet capture (`ACTION_SEND`)** — share text or URLs from any Android app directly into today's Daily Note via `ShareTargetPlugin.kt`.
- **Voice-to-Note & Audio Transcription** — built-in `MediaRecorder` microphone capture and HTML5 audio file picker feeding Whisper transcription.
- **On-device Git (`isomorphic-git`)** — full Git panel, Version History, staging, diffs, and commits on Android (lazy-loaded on mobile only).
- Backlinks, unlinked mentions, folder copy and reading audio files now match desktop.

## [1.2.2] - 2026-06-26

### Fixed
- **Note data loss when switching Edit/Source/Reading modes, switching notes/tabs, or quitting right
  after typing.** Milkdown's `markdownUpdated` listener is debounced 200ms, so text typed within that
  window had not yet reached the store when the editor was torn down — it lived only in the live
  editor document and was discarded, after which auto-save wrote the older content back to disk.
  Grimoire now serializes the live document into the store before every teardown path (mode/note
  switch, window close, external sync), keyed per-note so a split-pane editor can never write its
  content into the wrong note. No edit made before a switch or quit is lost.

## [1.2.1] - 2026-06-25

### Fixed
- **Double-click math editing & Excalidraw name prompts on the desktop** — these used the browser
  `window.prompt`, which Electron suppresses (it returns null), so double-clicking inline math to edit
  it, and the Excalidraw drawing prompts, silently did nothing. Both now use Grimoire's in-app dialog
  and work again.
- **Semantic index corruption after shrinking a vault** (the "index 10k notes → consolidate to 5k →
  re-index breaks search" bug). When notes were deleted without editing the survivors (which then all
  hash as up-to-date), the deleted notes' embeddings lingered in `.grimoire/grimoire.db` and dominated
  semantic search (dead notes ranked high, real hits crowded out), while the index count still looked
  correct — hiding the cause. The index is now fully reset and rebuilt from the live notes on every
  **Index Vault** run.
- **AI provider URL fallback** — honor `SA_LLM_PROVIDERS` as an Ollama URL fallback.

### Android (beta)
- **Open an existing vault** — a new in-app folder browser lets you point Grimoire at a vault already
  present in shared storage (e.g. a Syncthing-synced folder) instead of only creating a fresh one, with
  a reachable vault switcher and recent-vault persistence.
- **Layout & input** — readable, scrollable settings tabs; the text-selection menu no longer covers the
  screen; autocorrect/auto-capitalisation disabled inside code blocks; full-width drawer/settings; and
  safe-area handling for the 3-button navigation bar.
- **Back button** now closes the open overlay (settings/drawer/picker) instead of exiting the app.
- **Build & signing** — release APKs are signed with the v2+v3 schemes; the Gradle build auto-selects a
  compatible JDK (avoids "Unsupported class file major version" on newer system JDKs); added GrapheneOS
  storage-access guidance and a note that vaults must live in shared storage, not an app's private
  sandbox (e.g. Termux's home).

## [1.2.0] - 2026-06-23

### Features
- **Per-note version history & time-travel restore** — browse every previous version of a note (backed by git) and restore any of them in one click, with a side-by-side preview before you commit.
- **Chat with your vault (local RAG)** — ask questions across your own notes and get answers with inline citations, retrieved locally from on-device embeddings — no cloud, no data leaving the machine.
- **Unlinked mentions** — Grimoire detects plain-text occurrences of a note's title elsewhere in the vault and lets you convert them to `[[wikilinks]]` with a single click.
- **Dynamic template engine** — Templater-style templates with variables and an "Insert Template" command/picker for structured note creation.
- **Local audio transcription** — Whisper-powered audio → note transcription that runs fully on-device.
- **Structured properties editor** — a typed frontmatter editing UI (text, number, date, list, checkbox) layered over YAML.
- **Split reference pane & true dual-pane editing** — open a second note beside the current one for reference, or edit both panes live.

### Bug Fixes
- **Source/Vim mode cursor jump / data loss** — Source and Vim modes no longer drop keystrokes or jump the caret mid-typing.
- **Caret between adjacent code blocks** — the caret can now land between two stacked code blocks (via a dedicated gap cursor) without forcing you into Source mode.
- **GFM task-list checkboxes** — interactive `- [ ]` / `- [x]` checkboxes render and toggle directly in the WYSIWYG editor.
- **Spellcheck** — underlines and right-click suggestions now work.
- **Screenshot / clipboard-image paste on Wayland** — image paste reads the system clipboard via `wl-paste`, fixing screenshot paste on Wayland desktops.
- **Backlinks for unopened notes** — backlinks now resolve via a backend scan, so they appear for notes you haven't opened this session.
- **Code block word-wrap & navigation** — code blocks respect the word-wrap setting; line-aware Home/End and triple-click selection restored.
- **Vault plugins load correctly** — third-party JS plugins now load, plus a new idempotent `upsertNote` plugin API.
- **Spurious `.conflict` files** — normal edits (own save-echoes) no longer create `.conflict` files; added a "Clean Up Conflict Files" action and keep-both conflict policy that never loses unsaved edits.
- **Semantic index count inflated after deletions** — `get_index_stats` was running `SELECT COUNT(*) FROM embeddings` which counted orphaned rows for deleted files, causing the indexed count to exceed total (e.g. 15000/10000). Stats now cross-reference against current on-disk files. `index_vault_core` also prunes orphaned rows after each index run.
- **Source/Vim mode content silently transformed** — `cleanContent()` was applied to all editor output including Source and Vim modes, stripping intentional backslash escapes typed by the user (e.g. `\*` → `*`). `cleanContent` now runs only inside Milkdown's `markdownUpdated` callback; Source and Vim modes write content to disk verbatim.
- **Table columns reflowed on every WYSIWYG edit** — remark-stringify's default `tableCellPadding:true` + `tablePipeAlign:true` caused table column widths to be normalized on every keystroke in edit mode. Both options are now set to `false`.

### Packaging
- Corrected the Debian install path and de-Tauri'd the `.desktop` entry; verified the Arch `PKGBUILD` builds clean.
- Declared the `wl-clipboard` dependency for Wayland screenshot paste.

## [1.1.1] - 2026-06-12

### Bug Fixes
- **Blank lines destroyed on edit** — a single keystroke anywhere in a note rewrote the file with every extra blank line collapsed (whole-doc serialization through CommonMark, which discards blank-line runs). A parse-side remark transformer (`blankLinePlugin`) now materializes each extra blank line as an empty paragraph (so Edit mode displays the note's real spacing), and `cleanContent` maps Milkdown's `<br />` empty-paragraph serialization back to exactly one blank line on disk — a byte-stable round-trip across keystrokes, mode switches, and reopen. Verified end-to-end on desktop; same bundle ships to Android.
- **Tight lists serialized loose** — editing any note rewrote `- a\n- b` as `- a\n\n- b` (and Tab-indented nested items gained blank lines). Milkdown stores list `spread` as the string `"false"`, which is truthy and bypassed remark-stringify's boolean tight-list check. A custom `join` (`grimoireFlowJoin`) coerces the string and treats freshly typed items as tight, matching Obsidian; genuinely loose lists (blank lines between items in the source) stay loose.
- **External changes clobbered by open notes** — when a note's file changed on disk while open (Grip sync from another device, git pull, another editor), neither the reading view nor the editor picked it up, and the next keystroke saved the stale document over the external edit. The vault watcher and Grip sync handlers now refresh the content of open, non-dirty notes whose files changed and remount the active editor with the fresh text. Notes with unsaved local edits keep local changes (last-writer-wins, unchanged); own save-echoes are filtered by content comparison so normal typing never triggers a remount or cursor jump.

## [1.1.0] - 2026-06-11

### Improvements
- **Inline code block language editing** — click the language label in the code block header to rename it; Enter or blur commits, Escape cancels; auto-sizes to content (no source mode required)
- **Click-to-copy code blocks** — hover-reveal copy button on code blocks in both edit mode and reading view; clipboard check animation on success; works on desktop and Android
- **Obsidian-parity backtick shortcut** — single `` ` `` on a selection toggles inline code; code fences are created via ` ``` ` + Enter input rule (no triple-tap required)
- **Highlight double-tap safety** — `=` no longer overwrites selected text; requires two consecutive `=` presses on the same selection to apply `==highlight==`, matching Obsidian's behavior
- **Bookmarks** — renamed from "Starred" throughout (tab label, context menu, empty state) for consistency
- **Live preview in code blocks** — Mermaid and LaTeX `language` code blocks show a rendered preview below the fence in edit mode, updated 400ms after the last keystroke

### Bug Fixes
- **Excalidraw "Note not found" ghost card** — `.excalidraw` embeds were matched by both `noteEmbedPlugin` (showing an error card) and `imageEmbedPlugin` simultaneously; `noteEmbedPlugin` now skips `.excalidraw` paths so only the drawing renderer fires
- **`\$` appearing in saved notes** — `cleanContent()` now unescapes `\$` (remark-stringify dollar sign escape) in addition to other safe characters, preventing currency symbols from being corrupted on save
- **Click-to-copy lost for unlabeled code blocks** — copy button was previously attached to the language span and invisible for fences with no language; it is now a dedicated always-visible button in the code block header
- **LaTeX currency false positive** — `$202` and similar digit-led dollar amounts no longer render as inline math; a post-processing plugin and input rule guard prevent remark-math from treating currency as LaTeX

### Mobile (Android)
- All editor fixes above apply automatically — the Capacitor WebView runs the same React bundle
- `navigator.clipboard.writeText` confirmed working in Capacitor 8 secure context for copy buttons
- Export via Share sheet and Grip WebSocket sync unaffected by editor changes

## [1.0.0] - 2026-05-29

### Features
- **Three editing modes** — WYSIWYG (Milkdown), Source (CodeMirror 6), and Read (rendered preview)
- **Vim mode** — toggleable vim keybindings in both WYSIWYG and source modes
- **Split preview** — side-by-side editor + rendered preview
- **Wikilinks** — `[[note-name]]` with inline autocomplete and click-to-navigate
- **Note embeds** — `![[note-name]]` renders inline preview of linked notes
- **Image embeds** — vault-relative image rendering with fallback paths
- **Excalidraw drawings** — embed `.excalidraw` drawings inline with full drawing/editing support
- **Callout blocks** — Info, Warning, Error, Success, Bug, Note admonitions
- **KaTeX math** — `$inline$` and `$$block$$` LaTeX rendering
- **Mermaid diagrams** — interactive diagram rendering in code blocks
- **Link hover preview** — floating popup when hovering over wikilinks
- **Advanced tables** — GFM table support with proper styling
- **Frontmatter editor** — structured YAML metadata editing
- **Folder tree sidebar** — browse vault, create/rename/delete files and folders, drag-drop
- **Tab bar** — multi-tab editing with pinning and stacking
- **Forward/back navigation** — browser-style history through visited notes
- **Command palette** — fuzzy search across all commands and notes
- **Vault-wide search** — full-text search with regex, case sensitivity, and grouped results
- **Bulk operations** — multi-select notes for batch delete, tag, or move
- **Bookmarks** — quick-access bookmarks (right-click any note → Bookmark)
- **Multi-window** — open notes in separate windows
- **10 right sidebar panels** — Outline, Smart Connections, AI Link Suggest, Backlinks, Outgoing Links, AI Assistant, Calendar, Tasks, Tags, Git
- **Multi-provider AI** — Ollama, OpenAI, Anthropic, LM Studio, Groq, llama.cpp with streaming completions
- **Semantic search** — Ollama embeddings with SQLite vector store (Rust backend)
- **Per-role AI configuration** — separate models for inline, agent, and embedding roles
- **AI prompt presets** — save and reuse custom prompts
- **8 themes** — Catppuccin Mocha/Latte, Dracula, Nord, Sweet Dark, Glass, Wasp, Rose Pine
- **Customizable hotkeys** — rebind 10+ keyboard shortcuts
- **Resizable sidebars** — drag-resize both left and right panels
- **Daily notes** — smart creation with task carry-forward from previous day
- **Note health score** — colored dot per note (stub/orphan/decent/healthy)
- **6 note templates** — Blank, Meeting Notes, Project, Research, Zettel, Journal
- **Privacy Glasses** — blur/mask sensitive content with configurable reveal mode
- **Read-only mode** — lock notes to prevent accidental edits
- **Graph view** — interactive force-directed note graph with zoom and drag
- **Kanban board** — task management from checklist items
- **Git integration** — full git workflow (commit, stage, status, diff, log)
- **Export** — HTML, Markdown, PDF (via print)
- **Plugin system** — full API with editor manipulation, note CRUD, events, markdown post-processing, toast notifications, and ribbon icon registration

### Technical
- **TypeScript strict mode** — full type safety across the codebase
- **ESLint configuration** — comprehensive linting with TypeScript and React rules
- **React ErrorBoundary** — graceful error handling for the entire application
- **Bundle optimization** — code splitting for excalidraw, milkdown, react, highlight-js, marked-dom
- **Rust NAPI backend** — semantic search, git operations, vault I/O
- **Electron 41** — cross-platform desktop application (Linux, macOS, Windows)
- **Capacitor** — Android support (in development)

### Known Behavior
When switching between Source and Edit/Read mode, multiple consecutive blank lines are collapsed to a single blank line. This is standard CommonMark behavior: blank lines are paragraph separators, not content. If you need intentional vertical spacing, use a thematic break (`---`) or insert an empty paragraph in edit mode.
