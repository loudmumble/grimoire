# Grimoire Connectors & Agentic Tools Guide

All connectors are **opt-in** (disabled by default) and configured in **Settings → Connectors & Agents**. Every token, password, and private feed URL is stored encrypted in your OS keychain (`safeStorage`) — never in plaintext `config.json`.

---

## 1. Plaud Integration (Routes A, B, and C)

### Route A — Direct Plaud.ai Sync
1. Log into `https://web.plaud.ai` in your browser.
2. Open DevTools Console (`F12` / `Cmd+Opt+I`) and run `localStorage.getItem("tokenstr")`.
3. Paste the token into **Settings → Connectors & Agents → Direct Plaud.ai Sync** and click **Test Connection** → **Sync Plaud Now**.
4. Recordings are written idempotently under `Plaud/` with speaker-diarized `[MM:SS]` transcripts, AI summaries, and highlights. Any notes you add below `<!-- grimoire-user-notes -->` are preserved on re-sync.

> *Note:* Plaud does not offer a public consumer API; Route A uses Plaud's web session API. For an officially supported pipeline, use Route B or Route C.

### Route B — Official Zapier / Make / n8n / `applaud` Webhook & JSON Inbox
- **Local Loopback Webhook Server:** Toggle **Enable Local Webhook Server** (`127.0.0.1:27125`), click **Generate** for a Bearer token, and click **Copy Zapier JSON** to configure Zapier's official Plaud trigger (*Transcript & Summary Ready*) or `applaud`.
- **Zero-Port JSON Inbox:** Drop `.json` payloads from Zapier/Drive/Syncthing into `inbox/plaud/` and click **Scan Now** (processed files are archived into `inbox/plaud/.processed/`).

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

### Stdio MCP Server (Claude Code, Claude Desktop, Antigravity)
First build Electron main process once (`npm run build:electron`), then use the one-click copy buttons in **Settings → Connectors & Agents → Agentic Tools Bridge**:

- **Claude Code:**
  ```bash
  claude mcp add grimoire -- node scripts/grimoire-mcp.mjs --vault "/path/to/your/vault"
  ```
- **Claude Desktop / Antigravity:** Paste the copied `mcpServers` JSON snippet.
- Pass `--allow-write` only if you want external agents to create/append notes (read-only by default).

### Loopback HTTP MCP & OpenAPI 3.1 Bridge (Grokbot & Custom Agents)
1. Toggle **Enable Local Agent Bridge** (`127.0.0.1:27126`, Bearer token auth).
2. Point Grokbot / OpenAI Actions / n8n at:
   - OpenAPI 3.1 Schema: `http://127.0.0.1:27126/openapi.json`
   - Streamable HTTP MCP: `http://127.0.0.1:27126/mcp`
   - REST Tools: `POST http://127.0.0.1:27126/api/v1/tools/<toolName>`
3. To use **Grok** directly inside Grimoire's AI Assistant & Inline Toolbar, select **xAI (Grok)** under **Settings → AI & Plugins** and enter your xAI API key.
