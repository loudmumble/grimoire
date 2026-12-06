#!/usr/bin/env node
/**
 * Standalone stdio MCP server entrypoint for Claude Code, Claude Desktop,
 * Antigravity, Cursor, and any stdio MCP client.
 *
 * Usage:
 *   node scripts/grimoire-mcp.mjs --vault /path/to/your/vault [--allow-write]
 *
 * Defaults to READ-ONLY unless `--allow-write` is explicitly passed.
 */

import readline from "readline";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { handleMcpRequest } = require("../electron-dist/mcp/grimoireMcp.js");

const args = process.argv.slice(2);
let vaultPath = process.env.GRIMOIRE_VAULT || "";
let allowWrite = process.env.GRIMOIRE_MCP_ALLOW_WRITE === "1";

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--vault" && args[i + 1]) {
    vaultPath = args[++i];
  } else if (args[i] === "--allow-write") {
    allowWrite = true;
  }
}

if (!vaultPath) {
  process.stderr.write("Error: --vault <path> (or GRIMOIRE_VAULT env var) is required.\n");
  process.exit(1);
}

const resolvedVault = path.resolve(vaultPath);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    const resp = await handleMcpRequest({ vaultPath: resolvedVault, allowWrite }, req);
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
