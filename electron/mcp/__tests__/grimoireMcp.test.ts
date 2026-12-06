import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { handleMcpRequest } from "../grimoireMcp";
import { createAgentBridgeServer, type AgentBridgeHandle } from "../../ipc/agentBridge";

describe("Grimoire MCP Server & Loopback Agent Bridge evals", () => {
  let tmpVault: string;
  let roBridge: AgentBridgeHandle;
  let rwBridge: AgentBridgeHandle;
  const TOKEN = "mcp-agent-token-0123456789abcdef";

  beforeEach(async () => {
    tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-mcp-"));
    fs.mkdirSync(path.join(tmpVault, "Projects"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpVault, "Projects/alpha.md"),
      "# Alpha\n\nLinks to [[Architecture]].\n- [ ] Ship MCP server\n- [x] Design roadmap\n",
      "utf-8",
    );
    fs.writeFileSync(
      path.join(tmpVault, "Architecture.md"),
      "# Architecture\n\nCore Grimoire notes.\n",
      "utf-8",
    );

    roBridge = await createAgentBridgeServer({
      vaultPath: tmpVault,
      port: 0,
      bearerToken: TOKEN,
      allowWrite: false,
    });
    rwBridge = await createAgentBridgeServer({
      vaultPath: tmpVault,
      port: 0,
      bearerToken: TOKEN,
      allowWrite: true,
    });
  });

  afterEach(async () => {
    await roBridge.close();
    await rwBridge.close();
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  it("handles MCP JSON-RPC initialize, tools/list, search_notes, get_backlinks, and get_tasks", async () => {
    const init = await handleMcpRequest({ vaultPath: tmpVault, allowWrite: false }, { id: 1, method: "initialize" });
    expect(init?.result).toMatchObject({ protocolVersion: "2024-11-05" });

    const tools = await handleMcpRequest({ vaultPath: tmpVault, allowWrite: false }, { id: 2, method: "tools/list" });
    expect((tools?.result as { tools: unknown[] }).tools.length).toBeGreaterThanOrEqual(8);

    const search = await handleMcpRequest(
      { vaultPath: tmpVault, allowWrite: false },
      { id: 3, method: "tools/call", params: { name: "search_notes", arguments: { query: "MCP server" } } },
    );
    const searchText = (search?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(searchText).toContain("Projects/alpha.md");

    const backlinks = await handleMcpRequest(
      { vaultPath: tmpVault, allowWrite: false },
      { id: 4, method: "tools/call", params: { name: "get_backlinks", arguments: { noteTitle: "Architecture" } } },
    );
    const blText = (backlinks?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(blText).toContain("Projects/alpha.md");

    const tasks = await handleMcpRequest(
      { vaultPath: tmpVault, allowWrite: false },
      { id: 5, method: "tools/call", params: { name: "get_tasks", arguments: { done: false } } },
    );
    const tasksText = (tasks?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(tasksText).toContain("Ship MCP server");
    expect(tasksText).not.toContain("Design roadmap");
  });

  it("blocks writes in default read-only mode and blocks path traversal in both modes", async () => {
    const roWrite = await handleMcpRequest(
      { vaultPath: tmpVault, allowWrite: false },
      { id: 10, method: "tools/call", params: { name: "write_note", arguments: { path: "new.md", content: "hi" } } },
    );
    expect(roWrite?.error?.message).toContain("read-only");

    const traversal = await handleMcpRequest(
      { vaultPath: tmpVault, allowWrite: true },
      { id: 11, method: "tools/call", params: { name: "read_note", arguments: { path: "../../etc/passwd" } } },
    );
    expect(traversal?.error?.message).toContain("Path traversal blocked");
  });

  it("exposes authenticated /openapi.json, /mcp, and /api/v1/tools/* over loopback HTTP", async () => {
    const unauth = await fetch(`http://127.0.0.1:${roBridge.port}/openapi.json`);
    expect(unauth.status).toBe(401);

    const specRes = await fetch(`http://127.0.0.1:${roBridge.port}/openapi.json`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(specRes.status).toBe(200);
    const spec = await specRes.json() as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/api/v1/tools/search_notes"]).toBeDefined();

    // Read-only bridge rejects write_note with HTTP 403
    const denied = await fetch(`http://127.0.0.1:${roBridge.port}/api/v1/tools/write_note`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path: "agent.md", content: "# Agent" }),
    });
    expect(denied.status).toBe(403);

    // Opt-in read-write bridge writes atomically
    const allowed = await fetch(`http://127.0.0.1:${rwBridge.port}/api/v1/tools/write_note`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path: "agent.md", content: "# Created by Grokbot" }),
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("cache-control")).toBe("no-store");
    expect(allowed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fs.readFileSync(path.join(tmpVault, "agent.md"), "utf-8")).toBe("# Created by Grokbot");

    // Malformed percent-encoding in tool name returns 400 (never crashes server)
    const badUri = await fetch(`http://127.0.0.1:${roBridge.port}/api/v1/tools/%E0%A4%A`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(badUri.status).toBe(400);
  });

  it("blocks symlink-escape reads and writes outside the vault root", async () => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-outside-"));
    const secretFile = path.join(outsideDir, "secret.md");
    fs.writeFileSync(secretFile, "TOP_SECRET", "utf-8");
    fs.symlinkSync(secretFile, path.join(tmpVault, "escape.md"));

    try {
      const readRes = await handleMcpRequest(
        { vaultPath: tmpVault, allowWrite: false },
        { id: 20, method: "tools/call", params: { name: "read_note", arguments: { path: "escape.md" } } },
      );
      expect(readRes?.error?.message).toContain("Symlink escape blocked");

      const writeRes = await handleMcpRequest(
        { vaultPath: tmpVault, allowWrite: true },
        { id: 21, method: "tools/call", params: { name: "write_note", arguments: { path: "escape.md", content: "pwned" } } },
      );
      expect(writeRes?.error?.message).toContain("Symlink escape blocked");
      expect(fs.readFileSync(secretFile, "utf-8")).toBe("TOP_SECRET");
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("blocks reading .grimoire/ internal files, handles null JSON-RPC payloads, and serializes concurrent appends", async () => {
    fs.mkdirSync(path.join(tmpVault, ".grimoire"), { recursive: true });
    fs.writeFileSync(path.join(tmpVault, ".grimoire/config.json"), '{"secret":true}', "utf-8");

    const internalRead = await handleMcpRequest(
      { vaultPath: tmpVault, allowWrite: false },
      { id: 30, method: "tools/call", params: { name: "read_note", arguments: { path: ".grimoire/config.json" } } },
    );
    expect(internalRead?.error?.message).toMatch(/forbidden/i);

    const nullRes = await fetch(`http://127.0.0.1:${roBridge.port}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: "null",
    });
    expect(nullRes.status).toBe(400);

    // Concurrent append_to_note calls must not drop either entry
    await Promise.all([
      handleMcpRequest(
        { vaultPath: tmpVault, allowWrite: true },
        { id: 31, method: "tools/call", params: { name: "append_to_note", arguments: { path: "Log.md", text: "Entry A" } } },
      ),
      handleMcpRequest(
        { vaultPath: tmpVault, allowWrite: true },
        { id: 32, method: "tools/call", params: { name: "append_to_note", arguments: { path: "Log.md", text: "Entry B" } } },
      ),
    ]);
    const finalLog = fs.readFileSync(path.join(tmpVault, "Log.md"), "utf-8");
    expect(finalLog).toContain("Entry A");
    expect(finalLog).toContain("Entry B");
  });
});
