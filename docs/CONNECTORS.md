# Grimoire Connectors & Agentic Tools Guide

The **Universal Drop-Inbox** (`inbox/incoming/`) is **enabled by default** so dropped `.json`/`.txt` files ingest automatically out of the box; all other connectors are **opt-in** (disabled by default) and configured in **Settings → Connectors & Agents**. Every token, password, and private feed URL is stored encrypted in your OS keychain (`safeStorage`) — never in plaintext `config.json`.

---

## 1. Plaud Integration (Routes A, B, and C)

### Route A — Direct Plaud.ai Sync
1. Log into `https://web.plaud.ai` in your browser.
2. Open DevTools Console (`F12` / `Cmd+Opt+I`) and run `localStorage.getItem("tokenstr")`.
3. Paste the token into **Settings → Connectors & Agents → Direct Plaud.ai Sync** and click **Test Connection** → **Sync Plaud Now**.
4. Recordings are written idempotently under `Plaud/` with speaker-diarized `[MM:SS]` transcripts, AI summaries, and highlights. Any notes you add below `<!-- grimoire-user-notes -->` are preserved on re-sync.

> *Note:* Plaud does not offer a public consumer API; Route A uses Plaud's web session API. For an officially supported pipeline, use Route B or Route C.

### Route B — Universal Zero-Tunnel Drop-Inbox & Webhook Server (Zapier / Make / n8n / `applaud` / Shortcuts)
- **Universal Auto-Watched Drop-Inbox (Zero-Tunnel, enabled OOB):** Drop `.json` or `.txt` files from Zapier / Make / n8n (via Google Drive, OneDrive, Dropbox, or Syncthing) into `inbox/incoming/`. Grimoire automatically ingests new files on arrival and on app startup (catching up on anything dropped while your laptop was asleep), archiving processed files to `.processed/` and malformed JSON to `.failed/`.
  - Supports standalone notes (`action: "note"`), Plaud transcripts, web clips (`url` + `content`), and Daily Note / task appends (`action: "daily"` or `action: "task"` with `tasks: [...]` or `title`).
- **Local Loopback Webhook Server:** Toggle **Enable Local Webhook Server** (`127.0.0.1:27125`), generate a Bearer token, and POST to:
  - `POST /api/v1/ingest/note` — create/update a Markdown note (or route `action: "daily" | "task"`)
  - `POST /api/v1/ingest/daily` — append a task or entry to today's Daily Note (`daily/YYYY-MM-DD.md`), idempotent by `id`
  - `POST /api/v1/ingest/plaud` — ingest a Plaud recording into `Plaud/`
- **Dedicated Plaud JSON Inbox:** Drop `.json` payloads into `inbox/plaud/` (also auto-watched).
- **Ready-to-Paste Recipes:** Open **Settings → Connectors & Agents** for 1-click copyable Zapier, Make/n8n, Cloud Drive Drop, and cURL/Shortcuts snippets.

### Outbound Sharing & Webhooks (Slack, Discord, Microsoft Teams, Zapier, Make, n8n)
1. Open **Settings → Connectors & Agents → Outbound Sharing & Webhooks**, enter a name (e.g., `#team-updates` or `Zapier → Todoist`), paste any HTTPS webhook URL, and click **Add & Test**.
2. Grimoire auto-detects the payload format (**Slack** Block Kit, **Discord** rich embeds, **Microsoft Teams** MessageCard, or flat **Zapier / Make / n8n** JSON), stores the URL encrypted in your OS keychain, and redacts API keys/tokens before sending by default.
3. Share any note or its open `- [ ]` action items in 1 click via right-click → **Send to Webhook**, the note menu (`⋮`), or Command Palette (`Ctrl+P` → `Send Note to ...` / `Send Open Tasks to ...`). Notes marked `#private` or `ai: false` prompt for confirmation before manual send and are never auto-sent.
4. *(Optional)* Set an opt-in `#tag` auto-trigger on a destination (e.g. `publish`) to automatically dispatch on save (deduplicated per content hash).

### Route C — Local Audio Watch-Folder Auto-Pipeline (100% Local)
1. Configure a local Whisper endpoint (e.g., `whisper.cpp` or `faster-whisper`) under **Settings → AI & Plugins → Transcribe**.
2. Drop exported `.mp3`/`.m4a`/`.wav`/`.ogg`/`.webm` recordings into `inbox/audio/`.
3. Enable **Local Audio Auto-Pipeline** and click **Process Audio Inbox** — Grimoire transcribes, optionally summarizes with your `agentAI` model, embeds `![[inbox/audio/...]]`, and tracks processed files in `.grimoire/audio-ingested.json`.

---

## 2. Calendars & Email (Proton & Gmail)

### Proton Calendar & Google Calendar (Private ICS Feeds)
1. **Proton Calendar:** Settings → Calendars → *Share via link* (`.ics`).
2. **Google Calendar:** Settings → *Integrate calendar* → *Secret address in iCal format* (`.ics`).
3. Paste either or both URLs into **Settings → Connectors & Agents → Calendars** and click **Sync Calendars**.
4. Click **Meeting Note** on any upcoming event to scaffold a pre-filled Markdown note (attendees, meeting URL, agenda, action items).

### Proton Mail Bridge & Gmail (IMAP)
- **Proton Mail:** Install and sign into [Proton Mail Bridge](https://proton.me/mail/bridge), then click the **Proton Bridge** preset (`127.0.0.1:1143`, STARTTLS), enter your Bridge username & Bridge password, and choose the mailbox/folder (e.g., `Grimoire` or `INBOX`) to sync into `Mail/`.
- **Gmail:** Enable IMAP and generate a Google App Password, click the **Gmail IMAP** preset (`imap.gmail.com:993`, TLS), and sync your chosen label into `Mail/`.

---

## 3. Agentic Tools (Claude Code, Claude Desktop, Antigravity & Grokbot)

### Security Defaults & Prompt-Injection Defense
Every MCP & Agent Bridge response enforces defense-in-depth by default:
- **Randomized-nonce XML encapsulation:** Returned note bodies, search snippets, tasks, RAG chunks, and daily notes are wrapped in per-call randomized `<grimoire_note_data_*>` tags with an explicit untrusted-data preamble and MCP `initialize` server instructions.
- **Stealth-channel stripping (read-only projection):** Invisible Unicode tag blocks (`U+E0000–U+E007F`), BiDi overrides, zero-width characters, HTML comments (`<!-- ... -->`), hidden HTML/CSS blocks, and long hidden link titles are stripped before reaching the LLM — without modifying files on disk.
- **Secret redaction:** API keys, PEM private keys, Bearer headers, DB connection strings, and runtime secrets are masked before leaving Grimoire.
- **Deterministic vault scoping:** Notes with frontmatter `ai: false` or tags `#no-ai` / `#private` are always excluded. Externally ingested connector notes (`Mail/`, `Plaud/`, `Inbox/`, or frontmatter `source:`) are excluded from MCP by default unless explicitly opted in (`--include-ingested` or **Settings → Connectors & Agents → Include External Connector Notes**).
- **Read-only by default + sandboxed writes:** Passing `--allow-write` (or enabling **Allow Agent Writes**) restricts `write_note` and `append_to_note` to `Agent-Drafts/` (plus `daily/` for `create_daily_note`) unless `--write-folder <dir>` or `--allow-unrestricted-writes` is explicitly set.
- **Hybrid Note RAG (`rag_search`):** Exposes chunked SQLite FTS5 BM25 + semantic vector RRF search so external agents retrieve only targeted, sanitized chunks instead of dumping full notes.

### Stdio MCP Server (Claude Code, Claude Desktop, Antigravity)
First build Electron main process once (`npm run build:electron`), then use the one-click copy buttons in **Settings → Connectors & Agents → Agentic Tools Bridge**:

- **Claude Code:**
  ```bash
  claude mcp add grimoire -- node scripts/grimoire-mcp.mjs --vault "/path/to/your/vault"
  ```
- **Claude Desktop / Antigravity:** Paste the copied `mcpServers` JSON snippet.
- **Optional flags:** `--allow-write`, `--write-folder <dir>`, `--allow-unrestricted-writes`, `--include-ingested`, `--allow-folder <dir>`, `--exclude-folder <dir>`, `--no-redact`, `--raw`.

### Loopback HTTP MCP & OpenAPI 3.1 Bridge (Grokbot & Custom Agents)
1. Toggle **Enable Local Agent Bridge** (`127.0.0.1:27126`, Bearer token auth).
2. Point Grokbot / OpenAI Actions / n8n at:
   - OpenAPI 3.1 Schema: `http://127.0.0.1:27126/openapi.json`
   - Streamable HTTP MCP: `http://127.0.0.1:27126/mcp`
   - REST Tools: `POST http://127.0.0.1:27126/api/v1/tools/<toolName>`
3. To use **Grok** directly inside Grimoire's AI Assistant & Inline Toolbar, select **xAI (Grok)** under **Settings → AI & Plugins** and enter your xAI API key.
