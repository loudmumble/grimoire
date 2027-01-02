# Grimoire

A local-first, markdown knowledge base built with Electron, React, and Milkdown. All notes are stored as plain `.md` files on disk — no cloud account, no proprietary database. Optional sync with your own Grip server.

![Grimoire](public/grimoire-main.png)

## Features

### Editor
- **Three editing modes** — WYSIWYG (Milkdown), Source (CodeMirror 6 with syntax highlighting), and Read (rendered preview)
- **Vim mode** — vim keybindings in a CodeMirror editor; while Vim mode is on it replaces the WYSIWYG view (Read mode and read-only notes are unaffected)
- **Split preview** — side-by-side editor + rendered preview (`Ctrl+E`)
- **Find in note** — `Ctrl+F` opens an inline find bar in all modes (WYSIWYG, Source, Read)
- **Wikilinks** — `[[note-name]]` with inline autocomplete and click-to-navigate
- **Note embeds** — `![[note-name]]` renders inline preview of linked notes
- **Image embeds** — vault-relative image rendering with fallback paths
- **Excalidraw drawings** — embed `.excalidraw` drawings inline with `![[drawing-name]]` or `![[drawing-name.excalidraw]]`; renders in both edit and read modes with full drawing/editing support; configurable save location (vault root, same folder, or specific folder)
- **Callout blocks** — Info, Warning, Error, Success, Bug, Note admonitions
- **Highlight marks** — `==highlighted text==`
- **KaTeX math** — `$inline$` and `$$block$$` LaTeX rendering
- **Mermaid diagrams** — ` ```mermaid ` code blocks render as interactive diagrams with live preview in edit mode
- **Link hover preview** — floating popup when hovering over `[[wikilinks]]`
- **Context menu** — right-click for formatting, paragraphs, insert operations
- **Advanced tables** — GFM table support with proper styling
- **Frontmatter editor** — structured YAML metadata editing
- **Properties editor** — typed frontmatter UI (text, number, date, list, checkbox) layered over YAML
- **Split reference pane & dual-pane editing** — open a second note beside the current one for reference, or edit both panes live
- **Grimoire Query & Dataview blocks** — ` ```table `, ` ```list `, ` ```tasks `, and ` ```dataview ` blocks execute deterministically locally over frontmatter/tags/tasks (`FROM`, `WHERE`, `SORT`, `LIMIT`), alongside AI-powered ` ```ask ` / ` ```grimoire-query ` blocks
- **Blank line preservation** — extra blank lines survive edit round-trips and mode switches without collapsing

### Navigation & Organization
- **Folder tree sidebar** — browse vault, create/rename/delete files and folders, drag-drop; empty folders are visible; hidden files/folders can be toggled on/off
- **Tab bar** — multi-tab editing with pinning and stacking
- **Forward/back navigation** — browser-style history through visited notes
- **Command palette** (`Ctrl+P`) — fuzzy search across all commands and notes
- **Vault-wide search** (`Ctrl+Shift+F`) — full-text search with regex, case sensitivity, grouped results, and **Hybrid (Keyword + Semantic RRF)** search toggle
- **Bulk operations** — multi-select notes for batch delete, tag, or move
- **Vaults** — create a new vault or open an existing folder from the welcome screen; recent vaults are remembered
- **Bookmarks** — right-click any note to add to quick-access bookmarks
- **Folder actions** — new note/folder, make a copy (whole folder, all file types), move, rename, delete, search in folder
- **Rename with link updates** — renaming a note rewrites every `[[link]]` to it across the vault, including `[[Note#heading]]`, `[[Note^block]]` and `[[Note|alias]]` forms
- **Multi-window** — open notes in separate windows (same vault; the main window owns settings)
- **Open from the file manager** — `grimoire path/to/note.md` or "Open with Grimoire" opens the note's vault and the note; a folder opens as a vault

### Right Sidebar (10 panels)
- **Outline** — auto-generated heading tree, click to scroll
- **Smart Connections** — semantically similar notes (Ollama embeddings, keyword TF-IDF fallback); can be switched off in Settings
- **AI Link Suggest** — AI-powered link recommendations (keyword + LLM phase)
- **Backlinks** — all notes linking to the current note (including `[[folder/Note]]` links), plus unlinked mentions
- **Outgoing Links** — all wikilinks in the current note with word counts
- **AI Assistant** — streaming chat with quick actions (Summarize, Tags, Expand, Rewrite); can be switched off in Settings
- **Calendar** — month grid with daily note indicators
- **Tasks** — vault-wide task extraction with todo/done/all filters (covers every note, not just opened ones)
- **Tags** — tag browser with counts, filter, and expandable note lists
- **Git** — status, log, diff, commit, stage/unstage, and "Initialise repository" (desktop `git` CLI and Android on-device `isomorphic-git`)

### AI Integration
- **Multi-provider support** — Ollama, OpenAI, Anthropic, LM Studio, Groq, llama.cpp (API keys encrypted via OS keychain `safeStorage` on desktop)
- **Streaming completions** — real-time token streaming for all providers
- **Chat with your vault (local RAG)** — ask questions across your own notes and get answers with inline citations, retrieved locally from on-device embeddings
- **Voice-to-Note & Audio transcription** — Whisper-compatible transcription into the current note (desktop audio file picker, plus Android built-in `MediaRecorder` microphone capture & audio file picker). Runs on-device when pointed at a local Whisper server
- **Semantic & Hybrid search** — Ollama embeddings with SQLite vector store (Rust backend), opt-in auto-indexing on save, and Hybrid RRF search
- **Vault consolidation** — command palette → "AI: Consolidate Vault by Tag": groups notes by tag and has the agent model write one overview per tag to `consolidated/<tag>.md`, citing its sources as `[[wikilinks]]`. Source notes are never changed; overviews are excluded from later runs and from the semantic index
- **Selection toolbar & shortcuts** — Summarize / Expand / Rewrite / Suggest tags on selected text across WYSIWYG, Source, and Vim modes; `Ctrl+Shift+A` opens an interactive searchable presets picker
- **Per-role configuration** — separate models for inline, agent, and embedding roles
- **AI prompt presets** — save and reuse custom prompts

### Sync & Connectors
- **Grip sync & Conflict Merge UI** — optional: connect to your own Grip server (Settings → General → Grip Sync) and the vault reloads when files are pushed from another device. When external edits collide with unsaved local changes, Grimoire preserves both and offers an interactive side-by-side **Conflict Merge** modal (Keep Mine / Take Theirs / Keep Both).
- **Cloud sync** — two-way sync with Google Drive or OneDrive on desktop, Android and iOS, plus iCloud Drive vaults on Mac and Windows; conflicting edits keep both versions (see [docs/CLOUD_SYNC.md](docs/CLOUD_SYNC.md)).
- **Plaud (Routes A, B & C)** — direct Plaud.ai sync, official Zapier/Make/n8n loopback webhook & JSON inbox, and local Whisper audio watch-folder auto-pipeline (see [docs/CONNECTORS.md](docs/CONNECTORS.md)).
- **Proton & Gmail / Calendars** — private `.ics` calendar sync (Proton Calendar & Google Calendar with 1-click Meeting Notes + automatic Plaud transcript linking) and IMAP ingestion (Proton Mail Bridge & Gmail IMAP).
- **Agentic Tools Bridge (MCP + OpenAPI 3.1)** — built-in stdio MCP server (`scripts/grimoire-mcp.mjs`) for **Claude Code**, **Claude Desktop**, and **Antigravity**, loopback HTTP MCP + OpenAPI 3.1 bridge for **Grokbot** & custom agents (read-only by default), and native **xAI (Grok)** provider support.
- **Android Share-Sheet** — share links or text from any Android app directly into today's Daily Note.

### Customization
- **13 themes** — Catppuccin Mocha/Latte, Dracula, Nord, Sweet Dark, Glass, Wasp, Rose Pine, Tokyo Night, Gruvbox Dark/Light, Everforest Dark, Solarized Light
- **Editor settings** — font family/size, tab size, line height, word wrap, readable line length, line numbers
- **Appearance** — accent colors, interface font size, compact mode
- **Files & Links** — new note location, wikilink format, auto-update links, detect all extensions, show/hide hidden files and folders, default attachment folder, exclude attachments from search
- **Excalidraw settings** — default save location for new drawings (vault root, same folder, or specific folder)
- **Customizable hotkeys** — rebind 10+ keyboard shortcuts
- **Resizable sidebars** — drag-resize both left and right panels
- **Responsive layout** — auto-collapses sidebars on narrow windows

### Special Features
- **Per-note version history** — browse and restore previous versions of any note (git-backed), with a side-by-side preview before restoring
- **Unlinked mentions** — detect plain-text occurrences of a note's title across the vault and convert them to `[[wikilinks]]` in one click
- **Dynamic templates** — Templater-style template engine with variables and an Insert Template command
- **Daily notes** — smart creation with task carry-forward from previous day
- **Note health score** — colored dot per note in the sidebar and Home dashboard (stub/orphan/decent/healthy); toggle in Settings → Appearance
- **6 note templates** — Blank, Meeting Notes, Project, Research, Zettel, Journal
- **Privacy Glasses** — blur/mask sensitive content with configurable reveal mode
- **Read-only mode** — lock notes to prevent accidental edits
- **Graph view** — interactive force-directed note graph with zoom and drag (capped at configurable node limit)
- **Kanban board** — notes as cards in columns by their frontmatter `status:`; dragging a card rewrites that note's `status`
- **Git integration** — full git workflow (commit, stage, status, diff, log) on desktop and Android
- **Export** — HTML, Markdown, PDF (with page size and margin options)
- **Sandboxed plugin system** — third-party vault plugins run by default in a permission-gated WebWorker sandbox (`notes:read`, `notes:write`, `editor`, `ui`, `network`) with SHA-256 trust pinning and an opt-in Settings toggle for legacy DOM plugins

### Files & Links Settings
- **Detect all file extensions** — show non-markdown files (images, PDFs, etc.) in the sidebar
- **Show hidden folders** — toggle visibility of dot-prefixed folders (`.grimoire`, `.venv`, etc.) in the folder tree; system folders like `node_modules` and `.git` remain hidden
- **Show hidden files** — toggle visibility of dot-prefixed files (`.env`, `.gitignore`, etc.) in the file list
- **Wikilink format** — choose between `[[Title]]` and `[[Title|Alias]]`
- **Auto-update internal links** — automatically rename wikilinks when a note is renamed
- **Default attachment folder** — configure where pasted/dropped files are saved
- **Exclude attachments from search** — skip the attachment folder in vault-wide search for better performance

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Shell | Electron 45 (desktop), Capacitor 8 (Android) |
| Frontend | React 18 + TypeScript + Vite 6 |
| Editor | Milkdown 7 (ProseMirror) + CodeMirror 6 (Vim mode + Source mode) |
| State | Zustand (persisted via `~/.grimoire/`) |
| Markdown | marked + KaTeX + Mermaid |
| Icons | lucide-react |
| Native Modules | Rust compiled to NAPI (.node) for vault indexing, full-text search and semantic search (git runs the `git` CLI) |
| File I/O | Electron IPC bridge (`electron/preload.ts`); Capacitor Filesystem on Android |

---

## Installation

### Pre-built Binaries

Download from the [GitHub Releases](https://github.com/loudmumble/grimoire/releases) page (replace `<version>` with the release, e.g. `1.2.2`):

| Platform | Installer | Portable |
|----------|-----------|----------|
| **Linux** | `grimoire_<version>_amd64.deb` | `Grimoire-<version>.AppImage` |
| **Windows** | `Grimoire Setup <version>.exe` | `Grimoire-Portable-<version>.exe` |
| **macOS** (Apple Silicon + Intel) | `Grimoire-<version>-arm64.dmg` / `Grimoire-<version>.dmg` | `.zip` of the same |
| **Android** | `app-debug.apk` | — |
| **iOS** | `Grimoire-iOS-unsigned-<version>.ipa` (sideload) | `Grimoire-iOS-Simulator-<version>.zip` |

All builds are **unsigned**:

- **Windows:** SmartScreen shows "Windows protected your PC". Click *More info → Run anyway*.
- **macOS:** the app is ad-hoc signed but not notarized, so Gatekeeper blocks the first launch. Open it once, then go to *System Settings → Privacy & Security* and click *Open Anyway*, or run `xattr -dr com.apple.quarantine /Applications/Grimoire.app`.
- **iOS:** Apple only installs signed apps on a device. Re-sign the `.ipa` with your own Apple ID using [AltStore](https://altstore.io), Sideloadly, or Xcode (a free Apple ID's signature expires after 7 days). The Simulator `.zip` runs as-is: unzip and drag `App.app` onto a booted iOS Simulator. Vaults live in the app's Documents folder, visible in the Files app under *On My iPhone → Grimoire*. Features match Android (including on-device Git, version history and audio transcription), except sharing into Grimoire from other apps, which is Android-only for now; multi-window is desktop-only.

### Arch Linux / Manjaro / EndeavourOS (recommended)

```bash
makepkg -si
```

Builds the app from this checkout and installs it to `/usr/lib/grimoire` with a `grimoire` launcher and a desktop entry. Run `grimoire` from anywhere after install, or right-click a `.md` file → Open with Grimoire. Uninstall: `sudo pacman -R grimoire`

### Debian / Ubuntu / Kali / Mint / Pop!_OS

```bash
./install.sh
```

The script installs build dependencies, builds, packages and (optionally) installs system-wide.

### Any Linux: install from a source build

```bash
make install-system   # builds, then installs the self-contained app to /usr/local/lib/grimoire
make uninstall
```

### Manual Build

**Prerequisites:** Node.js 22.12+ and npm (Electron 45, Vitest 5), Rust 1.77.2+ with cargo, Python 3 and a C toolchain (for native modules), system SQLite. `git` on the PATH for the Git features.

```bash
npm install       # not `npm ci` after changing dependencies
make build-all    # Builds frontend + Rust NAPI + Electron
make package      # Linux AppImage + deb
make package-win  # Windows NSIS + portable (cross-compile from Linux/macOS)
rustup target add aarch64-apple-darwin x86_64-apple-darwin   # once, for the macOS build below
MAC_UNIVERSAL=1 make package-mac  # macOS DMG + zip for both chips (requires macOS)
npm run cap:build:ios && npm run cap:open:ios   # iOS: build web bundle, sync, open in Xcode (requires macOS)
```

---

## Android

An installable APK is available on the [GitHub Releases](https://github.com/loudmumble/grimoire/releases) page. The Android app (beta) runs the same interface and features from the same code, except multi-window and opening files from the file manager, which are desktop only. See [ANDROID.md](ANDROID.md) for build instructions and the full list.

```bash
./setup-android.sh                                        # one-time SDK/NDK/keystore setup
GRIMOIRE_KEYSTORE_PASSWORD=... make package-android       # signed release APK
```

---

## Development

```bash
make install        # npm install
make dev-electron   # Electron dev mode with hot-reload
make build-all      # Build everything (frontend + Rust + Electron)
make package        # Build and package Electron (AppImage + deb)
make test           # vitest run (unit tests, incl. electron/**/__tests__)
make test-e2e       # build, then Playwright click-through of the real app (xvfb-run if installed)
make lint           # eslint, zero warnings allowed
cd src-rust && cargo test   # Rust unit tests
make clean          # rm -rf node_modules dist release electron-dist src-rust/target
```

---

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+P` | Command palette |
| `Ctrl+N` | New note |
| `Ctrl+S` | Force save |
| `Ctrl+D` | Daily note |
| `Ctrl+E` | Toggle split preview |
| `Ctrl+F` | Find in note |
| `Ctrl+\` | Toggle sidebar |
| `Ctrl+Shift+F` | Vault-wide search |
| `Ctrl+G` | Graph view |
| `Ctrl+W` | Close current note |
| `Ctrl+Q` | Quit |
| `Ctrl+Shift+P` | GrimoireQuery: toggle preview |
| `Ctrl+Shift+S` / `E` / `R` | AI: summarize / expand / rewrite selection |
| `Ctrl+Shift+A` | AI: presets menu |

All of these can be rebound in Settings → Hotkeys. Plugin commands can declare their own shortcuts.

---

## Plugin System

Drop a `.js` file into `<vault>/.grimoire/plugins/` and it will be loaded on vault open.

Plugins and notes run inside the app's security limits: rendered note HTML is sanitized, iframes are only allowed for PDFs in the vault, and images or files are only served from inside the open vault (an absolute path like `![](/home/me/pic.png)` outside the vault won't display — put the file in the vault instead).

Plugin API includes: note CRUD, editor manipulation (`getSelection`, `insertText`, `wrapSelection`), command/view/status bar/ribbon icon registration, markdown post-processing hooks, event subscriptions (`note:open`, `note:change`, `note:save`, `vault:load`), per-plugin settings, and toast notifications.

See `src/plugins/` for built-in examples. External plugins access the API via `window.__grimoire.createAPI("my-plugin")`.

---

## License

AGPL-3.0-or-later

---

### Commercial Licensing, Audits & Advisory
Maintained by **loudmumble LLC** ([loudmumble.com](https://loudmumble.com)).  
Available for agentic AI & MCP security audits, sovereign local-first AI isolation pilots, custom security tooling, and commercial licensing inquiries: **dev@loudmumble.com**.
