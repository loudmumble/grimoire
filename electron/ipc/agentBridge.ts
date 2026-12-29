/**
 * Local Loopback Agent Bridge HTTP Server (`127.0.0.1:<port>`).
 *
 * Exposes:
 *   - `POST /mcp` — MCP JSON-RPC 2.0 over Streamable HTTP (Claude / Antigravity / Grokbot)
 *   - `GET /openapi.json` — OpenAPI 3.1 tool schema (Grokbot / OpenAI Actions / n8n)
 *   - `POST /api/v1/tools/:toolName` — Direct REST tool invocation
 *
 * Strictly bound to `127.0.0.1`, authenticated via timing-safe Bearer token,
 * and read-only by default unless `allowWrite: true` is explicitly toggled on.
 */

import http from "http";
import crypto from "crypto";
import { BrowserWindow, ipcMain } from "electron";
import { assertAllowedVault } from "./pathRegistry";
import { isAllowedLoopbackHost } from "./urlGuard";
import {
  handleMcpRequest,
  executeMcpTool,
  buildAgentOpenApiSchema,
  type JsonRpcRequest,
  type McpEngineOptions,
} from "../mcp/grimoireMcp";
import { addRuntimeSecretValues, type VaultAiPolicy } from "../security";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface AgentBridgeActivityEvent {
  connector: "agent-bridge";
  status: "ok" | "error";
  summary: string;
  vaultPath: string;
  notePath?: string;
}

export interface AgentBridgeConfig {
  vaultPath: string;
  port: number;
  bearerToken: string;
  allowWrite: boolean;
  policy?: VaultAiPolicy;
  encapsulateOutput?: boolean;
  redactSecrets?: boolean;
  ollamaUrl?: string;
  embedModel?: string;
  onActivity?: (ev: AgentBridgeActivityEvent) => void;
}

export interface AgentBridgeHandle {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJson(req: http.IncomingMessage): Promise<{ status: number; data?: unknown; error?: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on("data", (c: Buffer) => {
      if (aborted) return;
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        req.pause();
        resolve({ status: 413, error: "Payload too large" });
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        resolve({ status: 200, data: raw ? JSON.parse(raw) : {} });
      } catch {
        resolve({ status: 400, error: "Invalid JSON" });
      }
    });
    req.on("error", () => {
      if (!aborted) resolve({ status: 400, error: "Stream error" });
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  const closeAfter = status === 413;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(closeAfter ? { Connection: "close" } : {}),
  });
  res.end(JSON.stringify(payload), () => {
    if (closeAfter) {
      res.socket?.destroy();
    }
  });
}

function buildMcpOptions(config: AgentBridgeConfig): McpEngineOptions {
  return {
    vaultPath: config.vaultPath,
    allowWrite: config.allowWrite,
    policy: config.policy,
    encapsulateOutput: config.encapsulateOutput ?? true,
    redactSecrets: config.redactSecrets ?? true,
    ollamaUrl: config.ollamaUrl,
    embedModel: config.embedModel,
    onSecurityWarning: (ev) => {
      const details = [
        ...(ev.warnings.length > 0 ? [`stealth: ${ev.warnings.join(", ")}`] : []),
        ...(ev.exfilDetections && ev.exfilDetections.length > 0 ? [`secrets: ${ev.exfilDetections.join(", ")}`] : []),
      ].join("; ");
      config.onActivity?.({
        connector: "agent-bridge",
        status: "error",
        summary: `Security guard scrubbed ${ev.notePath} during ${ev.tool} (${details})`,
        vaultPath: config.vaultPath,
        notePath: ev.notePath,
      });
    },
  };
}

export function createAgentBridgeServer(config: AgentBridgeConfig): Promise<AgentBridgeHandle> {
  if (config.bearerToken) {
    addRuntimeSecretValues([config.bearerToken]);
  }
  const mcpOpts = buildMcpOptions(config);

  return new Promise((resolve, reject) => {
    let boundPort = config.port;

    const server = http.createServer(async (req, res) => {
      if (!isAllowedLoopbackHost(req.headers.host)) {
        sendJson(res, 403, { ok: false, error: "Forbidden Host header" });
        return;
      }

      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token || !config.bearerToken || !safeTokenEqual(token, config.bearerToken)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(res, 400, { ok: false, error: "Malformed request URL" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/openapi.json") {
        sendJson(res, 200, buildAgentOpenApiSchema(boundPort));
        return;
      }

      if (req.method === "POST" && url.pathname === "/mcp") {
        const parsed = await readJson(req);
        if (parsed.status !== 200) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
          sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC request" } });
          return;
        }
        const rpcReq = parsed.data as JsonRpcRequest;
        const rpcResp = await handleMcpRequest(mcpOpts, rpcReq);
        if (rpcReq?.method === "tools/call") {
          const rawName = (rpcReq.params as { name?: unknown } | undefined)?.name;
          const toolName = typeof rawName === "string" && rawName.trim() ? rawName : "unknown";
          const isErr = Boolean(rpcResp?.error || (rpcResp?.result as { isError?: boolean } | undefined)?.isError);
          config.onActivity?.({
            connector: "agent-bridge",
            status: isErr ? "error" : "ok",
            summary: `MCP tool ${toolName}${isErr ? " failed" : " succeeded"}`,
            vaultPath: config.vaultPath,
          });
        }
        if (rpcResp === null) {
          res.writeHead(204, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          res.end();
        } else {
          sendJson(res, 200, rpcResp);
        }
        return;
      }

      if (req.method === "POST" && url.pathname.startsWith("/api/v1/tools/")) {
        let toolName: string;
        try {
          toolName = decodeURIComponent(url.pathname.slice("/api/v1/tools/".length));
        } catch {
          sendJson(res, 400, { ok: false, error: "Malformed tool name encoding" });
          return;
        }
        const parsed = await readJson(req);
        if (parsed.status !== 200) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        try {
          const result = await executeMcpTool(
            mcpOpts,
            toolName,
            (parsed.data && typeof parsed.data === "object" ? parsed.data : {}) as Record<string, unknown>,
          );
          const notePath =
            result && typeof result === "object" && "path" in result && typeof (result as { path?: unknown }).path === "string"
              ? (result as { path: string }).path
              : undefined;
          config.onActivity?.({
            connector: "agent-bridge",
            status: "ok",
            summary: `REST tool ${toolName}`,
            vaultPath: config.vaultPath,
            notePath,
          });
          sendJson(res, 200, { ok: true, result });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status =
            msg.includes("Write access is disabled") ||
            msg.includes("Access denied by vault AI policy") ||
            msg.includes("sandboxed to")
              ? 403
              : 400;
          config.onActivity?.({
            connector: "agent-bridge",
            status: "error",
            summary: `REST tool ${toolName}: ${msg}`,
            vaultPath: config.vaultPath,
          });
          sendJson(res, status, { ok: false, error: msg });
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    });

    server.on("error", reject);
    server.listen(config.port, "127.0.0.1", () => {
      const addr = server.address();
      boundPort = typeof addr === "object" && addr ? addr.port : config.port;
      resolve({
        server,
        port: boundPort,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

let activeBridge: AgentBridgeHandle | null = null;
let activeOwnerId: number | null = null;
let bridgeLifecycleGen = 0;
let bridgeLifecycleChain: Promise<unknown> = Promise.resolve();

function isWebContentsAlive(id: number): boolean {
  return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.webContents.id === id);
}

function serializeBridgeLifecycle<T>(fn: () => Promise<T>): Promise<T> {
  const next = bridgeLifecycleChain.then(fn, fn);
  bridgeLifecycleChain = next.catch(() => { /* keep chain alive */ });
  return next;
}

async function closeActiveBridge(preserveOwner = false): Promise<void> {
  if (activeBridge) {
    const h = activeBridge;
    activeBridge = null;
    if (!preserveOwner) activeOwnerId = null;
    await h.close();
  } else if (!preserveOwner) {
    activeOwnerId = null;
  }
}

export async function cleanupAgentBridge(): Promise<void> {
  const gen = ++bridgeLifecycleGen;
  await serializeBridgeLifecycle(async () => {
    if (gen !== bridgeLifecycleGen) return;
    await closeActiveBridge(false);
  });
}

function broadcastAgentActivity(ev: AgentBridgeActivityEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("connector:activity", ev);
    }
  }
}

export function registerAgentBridgeHandlers() {
  ipcMain.handle("agent-bridge:start", async (event, args: {
    vault: string;
    port: number;
    bearerToken: string;
    allowWrite: boolean;
    policy?: VaultAiPolicy;
    encapsulateOutput?: boolean;
    redactSecrets?: boolean;
    ollamaUrl?: string;
    embedModel?: string;
  }) => {
    assertAllowedVault(args.vault);
    if (!args.bearerToken || args.bearerToken.length < 16) {
      throw new Error("Agent Bridge bearer token must be at least 16 characters");
    }
    const senderId = event.sender.id;
    const port = Math.max(1024, Math.min(65535, Number(args.port) || 27126));

    return serializeBridgeLifecycle(async () => {
      if (event.sender.isDestroyed()) {
        return { running: Boolean(activeBridge), port: activeBridge?.port ?? null, host: "127.0.0.1" };
      }
      // Reject attempts by another window to replace a live window's Agent Bridge listener.
      if (activeOwnerId !== null && activeOwnerId !== senderId && isWebContentsAlive(activeOwnerId)) {
        throw new Error("Agent Bridge is already owned by another open Grimoire window.");
      }

      const gen = ++bridgeLifecycleGen;
      activeOwnerId = senderId;
      try {
        await closeActiveBridge(true);
        if (gen !== bridgeLifecycleGen || event.sender.isDestroyed()) {
          if (activeOwnerId === senderId && !activeBridge) activeOwnerId = null;
          return { running: Boolean(activeBridge), port: activeBridge?.port ?? null, host: "127.0.0.1" };
        }
        const handle = await createAgentBridgeServer({
          vaultPath: args.vault,
          port,
          bearerToken: args.bearerToken,
          allowWrite: Boolean(args.allowWrite),
          policy: args.policy,
          encapsulateOutput: args.encapsulateOutput ?? true,
          redactSecrets: args.redactSecrets ?? true,
          ollamaUrl: args.ollamaUrl,
          embedModel: args.embedModel,
          onActivity: broadcastAgentActivity,
        });
        if (gen !== bridgeLifecycleGen || event.sender.isDestroyed()) {
          await handle.close();
          if (activeOwnerId === senderId && !activeBridge) activeOwnerId = null;
          return { running: Boolean(activeBridge), port: activeBridge?.port ?? null, host: "127.0.0.1" };
        }
        activeBridge = handle;
        activeOwnerId = senderId;
        event.sender.once("destroyed", () => {
          if (activeOwnerId === senderId) {
            void cleanupAgentBridge();
          }
        });
        return { running: true, port: activeBridge.port, host: "127.0.0.1" };
      } catch (err) {
        if (activeOwnerId === senderId && !activeBridge) activeOwnerId = null;
        throw err;
      }
    });
  });

  ipcMain.handle("agent-bridge:stop", async (event) => {
    const senderId = event.sender.id;
    return serializeBridgeLifecycle(async () => {
      if (activeOwnerId !== null && activeOwnerId !== senderId && isWebContentsAlive(activeOwnerId)) {
        return { running: Boolean(activeBridge) };
      }
      const gen = ++bridgeLifecycleGen;
      if (gen !== bridgeLifecycleGen) return { running: Boolean(activeBridge) };
      await closeActiveBridge(false);
      return { running: false };
    });
  });

  ipcMain.handle("agent-bridge:status", async () => {
    return {
      running: Boolean(activeBridge),
      port: activeBridge?.port ?? null,
      host: "127.0.0.1",
    };
  });
}
