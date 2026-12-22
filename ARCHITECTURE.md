# Grimoire Architecture

Grimoire is a privacy-first, Obsidian-compatible knowledge base and Markdown editor designed for speed and offline-first workflows.

## Core Components

### 1. Hybrid App Shell (Electron + Capacitor)

- **Electron 45**: Primary desktop target using Chromium engine.
- **Capacitor**: Android shell wrapping the web app in a WebView.

### 2. Editor Stack

- **Milkdown 7** (ProseMirror-based) — WYSIWYG editing mode with live markdown rendering
- **CodeMirror 6** — Source mode with syntax highlighting and line numbers; also hosts Vim mode
- **marked + KaTeX + Mermaid** — Read mode rendering with math and diagram support

Content flows through three modes:
- **Edit mode**: Milkdown ProseMirror editor parses commonmark → ProseMirror doc → `markdownUpdated` callback → `cleanContent()` → store → disk
- **Source mode**: CodeMirror 6 raw text editor → `onChange` → store → disk (content written verbatim, no transformation)
- **Vim mode**: CodeMirror 6 with vim keybindings → same verbatim path as Source mode. It is a separate editor, not keybindings layered on Milkdown: turning it on swaps the WYSIWYG view for CodeMirror until it is turned off
- **Read mode**: `marked.parse()` renders content as HTML (no editing)

Mode switching remounts the editor component (key includes `editorMode` plus a per-note `externalVersions` counter that bumps when a note's file changes on disk while open). Blank lines are preserved across edits and mode switches: `blankLinePlugin` materializes extra blank lines as empty ProseMirror paragraphs on parse, and `cleanContent` collapses Milkdown's `<br />` empty-paragraph serialization back to a single blank line on save — a byte-stable round-trip.

### 3. Editor Content Pipeline

```
User types in Milkdown (WYSIWYG)
  → ProseMirror doc updates
  → serializer(doc) converts to markdown via remark-stringify
  → listener `markdownUpdated` fires
  → cleanContent() strips remark-stringify over-escapes, restores wikilinks
  → handleContentChange() → setNoteContent() (debounced 50ms)
  → store.noteContent Map updates
  → auto-save timer writes to disk

User types in Source / Vim mode
  → onChange fires with raw markdown text
  → handleContentChange() → setNoteContent() (debounced 50ms)
  → store.noteContent Map updates — content is NOT transformed
  → auto-save timer writes to disk verbatim
```

`cleanContent()` in `src/lib/cleanContent.ts` is called **only** from Milkdown's `markdownUpdated` callback. It normalizes remark-stringify output:
- Unescapes `\$`, `\[`, `\]`, `\(`, `\)`, `\!`, `\~`, `\=` everywhere (safe characters that remark over-escapes)
- Unescapes `\*`, `\_`, `\#`, `\-`, `\+` only mid-line (line-leading would create lists/headings)
- Skips content inside code spans and fences to avoid corrupting code
- Restores `![[` and `]]` wikilink brackets that remark escapes as `!\[\[` / `\]\]`
- Source/Vim mode bypasses this entirely — the file on disk is always exactly what the user typed

### 4. Formatting Shortcuts (formatWrapPlugin)

`src/components/editor/formatWrapPlugin.ts` intercepts `keydown` on non-empty selections (no modifier keys). Returns `true` to prevent the browser from replacing the selection with the typed character.

| Key | Action |
|-----|--------|
| `*` / `_` | Cycle: none → emphasis → strong → none |
| `~` | Toggle `strike_through` mark |
| `` ` `` | Toggle `inlineCode` mark; fences via ` ``` ` input rule |
| `=` (×2) | Wrap with `==text==` (first press preserves selection, second applies) |
| `$` | Wrap with `$text$` (inline math) |
| `%` | Wrap with `%%text%%` (comment) |

### 5. Code Block NodeView (codeBlockPlugin)

`src/components/editor/codeBlockPlugin.ts` replaces the default code block rendering with a two-layer layout: an `aria-hidden` hljs highlight layer overlaid by a transparent editable ProseMirror `contentDOM`. The header contains:
- An `<input type="text">` for inline language editing — `mousedown` and `keydown` events stop propagation so ProseMirror doesn't intercept typing; `blur` dispatches `setNodeMarkup` with the new language
- A copy button that calls `navigator.clipboard.writeText(currentText)` with a 1.5s check-mark animation

Mermaid and LaTeX blocks additionally show a live rendered preview below the fence (400ms debounced), kept in sync via the `update()` nodeview callback.

### 6. Rust Native Modules

Performance-critical operations are offloaded to Rust via NAPI-RS (desktop only):
- **Opening a vault**: the file list and every note's metadata (`vault_scan.rs`, `note_meta.rs`). `electron/ipc/vault.ts` and `noteMeta.ts` hold the same logic as a fallback; change both together. `src-rust/tests/note_meta_cases.json` is checked against both.
- **Full-Text Search**: Indexed search across thousands of markdown files
- **Semantic Search**: Ollama embeddings with SQLite vector store

Android uses TypeScript ports in `src/lib/bridge/mobileSearch.ts`, `mobileEmbeddings.ts`, and lazy-loaded `mobileGit.ts` (`isomorphic-git` over `@capacitor/filesystem`) — no Rust on mobile.

Outside changes are picked up by `electron/ipc/vaultWatcher.ts`: one watch per vault on macOS and Windows, one per folder on Linux.

### 5. State Management (Zustand)

Single persisted store in `src/store/index.ts`. Key state:
- `notes: Note[]` — all vault notes (loaded once, filtered client-side for hidden files/folders)
- `noteContent: Map<string, string>` — loaded note content (lazy, debounced writes, bounded 100-entry LRU eviction)
- `folders: string[]` — all vault folders (loaded once, filtered client-side)
- `showHiddenFolders` / `showHiddenFiles` — client-side filtering toggles (no server reload)
- `editorMode: EditorMode` — "edit" | "read" | "source"
- Persisted to JSON files in `~/.grimoire/` via Zustand `persist` with an async debounced file-backed storage (`src/lib/fileStorage.ts`, synchronous flush on unload); secondary windows read but never write it. API keys (AI providers, Grip sync) are stored separately via Electron `safeStorage` (`src/lib/secrets.ts` → `~/.grimoire/secrets.json`, `0o600`) and stripped from `config.json`.
- `noteMeta: Map<string, NoteMeta>` — tags, tasks, links, frontmatter for EVERY note, from the `scan_vault_meta` command; vault-wide panels (Tags, Tasks, Kanban, health, deterministic Dataview queries) read this because `notes[].content` is empty for notes not opened yet. Always read a note's text through `getLiveNoteContent` (`src/lib/liveContent.ts`)

### 6. Hidden Files/Folders Architecture

Hidden file/folder visibility is handled entirely client-side:
1. Vault always loads ALL files including hidden ones (`loadVault` passes `true, true` for hidden params)
2. Sidebar `visibleNotes`/`visibleFolders` are `useMemo`-filtered based on `showHiddenFiles`/`showHiddenFolders` store flags
3. Toggling these settings only updates the Zustand store → Sidebar re-renders with new filter → no editor reload
4. On the backend (`electron/ipc/vault.ts`), `SKIP_DIRS_ALWAYS` blocks system dirs (node_modules, .git, dist) regardless of settings; `SKIP_DIRS_HIDDEN` additionally blocks .grimoire, .venv, etc. when hidden folders are off
5. A `useEffect` refreshes the folder list from disk when toggling hidden settings, ensuring newly-visible directories appear

### 7. Excalidraw Integration

- Drawing creation via toolbar button inserts `![[drawing-<timestamp>]]` wikilink
- Wikilinks omit the `.excalidraw` extension (common convention)
- Both `![[drawing-xxx]]` and `![[drawing-xxx.excalidraw]]` patterns are recognized
- Read mode: `buildHtml()` replaces embeds with placeholder divs → `useEffect` mounts Excalidraw components via `createRoot`
- WYSIWYG mode: ProseMirror decoration plugin (`imageEmbedPlugin.ts`) renders clickable cards
- `ExcalidrawInlineRenderer` tries store lookup first, then filesystem fallback
- `forceSetNoteContent()` bypasses the 150ms debounce when plugins insert wikilinks, preventing race conditions

### 8. Knowledge Graph

Computes bidirectional links and visualizes vault relationships in real-time. Capped at configurable node limit (default 500) for performance.

### 9. Security model (desktop)

- Renderer runs with `contextIsolation`, no `nodeIntegration`, and a narrow preload.
- A build-time Content-Security-Policy (`vite.config.ts`) limits scripts to the app bundle plus `blob:` (vault plugins).
- Rendered and pasted HTML goes through DOMPurify (`src/lib/sanitize.ts`); iframes are only kept when they point at a vault file.
- Vault commands resolve paths with `resolve()` (no `..`, containment checked before anything is created). Commands that take an absolute path (`read_binary_file`, `write_absolute_file`, `copy_file_to_vault`, the `grimoire-asset://` protocol) only accept paths inside an opened vault or chosen in a file dialog / dropped on the window (`electron/ipc/pathRegistry.ts`).
- The Chromium sandbox switches stay on (`--no-sandbox` etc. in `electron/main.ts`) because AppImage/pacman installs can't ship the setuid sandbox helper; the measures above are what protect the renderer.

### 10. Vault consolidation

`src/lib/consolidate.ts` groups notes by tag (from `noteMeta`), sends each group to the agent model and writes `consolidated/<tag>.md` with front matter and a Sources list of `[[wikilinks]]`. It runs in the renderer, so desktop and Android behave the same.

## Design Goals
- **Obsidian Compatibility**: No proprietary formats. Just folders of Markdown files.
- **Performance**: Instant-on and near-zero latency typing.
- **Privacy**: No telemetry. No cloud sync by default.