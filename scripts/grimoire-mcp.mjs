#!/usr/bin/env node
/**
 * Standalone stdio MCP server entrypoint for Claude Code, Claude Desktop,
 * Antigravity, Cursor, and any stdio MCP client.
 *
 * Usage:
 *   node scripts/grimoire-mcp.mjs --vault /path/to/your/vault [options]
 *
 * Security defaults:
 *   - Read-only unless `--allow-write` is explicitly passed.
 *   - Writes sandboxed to `Agent-Drafts/` (plus `daily/` for daily notes)
 *     unless `--write-folder <dir>` or `--allow-unrestricted-writes` is passed.
 *   - Externally ingested connector notes (`Mail/`, `Plaud/`, `Inbox/`, or
 *     frontmatter `source:`) excluded unless `--include-ingested` is passed.
 *   - `#no-ai`, `#private`, and `ai: false` notes always excluded.
 *   - Outputs wrapped in randomized-nonce XML tags with stealth-channel
 *     stripping and secret redaction enabled (`--raw` / `--no-redact` opt-out).
 */

import readline from "readline";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { handleMcpRequest } = require("../electron-dist/mcp/grimoireMcp.js");

const args = process.argv.slice(2);
let vaultPath = process.env.GRIMOIRE_VAULT || "";
let allowWrite = process.env.GRIMOIRE_MCP_ALLOW_WRITE === "1";
let includeExternalIngested = process.env.GRIMOIRE_MCP_INCLUDE_INGESTED === "1";
let writeSandboxFolder = process.env.GRIMOIRE_MCP_WRITE_FOLDER ?? "Agent-Drafts";
let encapsulateOutput = process.env.GRIMOIRE_MCP_RAW !== "1";
let redactSecrets = process.env.GRIMOIRE_MCP_NO_REDACT !== "1";
let ollamaUrl = process.env.GRIMOIRE_OLLAMA_URL || "";
let embedModel = process.env.GRIMOIRE_EMBED_MODEL || "";
const allowedFolders = [];
const excludedFolders = [];

for (let i = 0; i < args.length; i++) {
  const flag = args[i];
  if (flag === "--vault" && args[i + 1]) {
    vaultPath = args[++i];
  } else if (flag === "--allow-write") {
    allowWrite = true;
  } else if (flag === "--include-ingested") {
    includeExternalIngested = true;
  } else if (flag === "--write-folder" && args[i + 1]) {
    writeSandboxFolder = args[++i];
  } else if (flag === "--allow-unrestricted-writes") {
    writeSandboxFolder = null;
  } else if (flag === "--allow-folder" && args[i + 1]) {
    allowedFolders.push(args[++i]);
  } else if (flag === "--exclude-folder" && args[i + 1]) {
    excludedFolders.push(args[++i]);
  } else if (flag === "--raw") {
    encapsulateOutput = false;
  } else if (flag === "--no-redact") {
    redactSecrets = false;
  } else if (flag === "--ollama-url" && args[i + 1]) {
    ollamaUrl = args[++i];
  } else if (flag === "--embed-model" && args[i + 1]) {
    embedModel = args[++i];
  }
}

if (!vaultPath) {
  process.stderr.write("Error: --vault <path> (or GRIMOIRE_VAULT env var) is required.\n");
  process.exit(1);
}

const resolvedVault = path.resolve(vaultPath);
const mcpOptions = {
  vaultPath: resolvedVault,
  allowWrite,
  encapsulateOutput,
  redactSecrets,
  ollamaUrl: ollamaUrl || undefined,
  embedModel: embedModel || undefined,
  policy: {
    includeExternalIngested,
    writeSandboxFolder: writeSandboxFolder === "" ? null : writeSandboxFolder,
    ...(allowedFolders.length > 0 ? { allowedFolders } : {}),
    ...(excludedFolders.length > 0 ? { excludedFolders } : {}),
  },
  onSecurityWarning: (ev) => {
    const parts = [
      ...(ev.warnings.length > 0 ? [`stealth=[${ev.warnings.join(",")}]`] : []),
      ...(ev.exfilDetections?.length ? [`secrets=[${ev.exfilDetections.join(",")}]`] : []),
    ];
    process.stderr.write(`[grimoire-mcp][security] scrubbed ${ev.notePath} (${ev.tool}): ${parts.join(" ")}\n`);
  },
};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    const resp = await handleMcpRequest(mcpOptions, req);
    if (resp !== null) {
      process.stdout.write(JSON.stringify(resp) + "\n");
    }
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: err instanceof Error ? err.message : "Parse error" },
      }) + "\n",
    );
  }
});
