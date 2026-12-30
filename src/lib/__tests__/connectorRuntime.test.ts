import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import http from "http";
import { SingleFlightLock, assertDistinctConnectorPorts, enqueueMeetingWrite } from "../connectors/connectorRuntime";
import { createDefaultAudioInboxDeps } from "../connectors/audioInbox";
import { createWebhookServer, type WebhookServerHandle } from "../../../electron/ipc/webhookServer";
import { createAgentBridgeServer, type AgentBridgeHandle } from "../../../electron/ipc/agentBridge";
import { isPrivateOrLocalHostname } from "../../../electron/ipc/urlGuard";

vi.mock("@/lib/bridge", () => ({
  invoke: vi.fn(),
  getBridge: () => ({ platform: "web" }),
}));

import { invoke } from "@/lib/bridge";

function rawHttpRequest(port: number, reqPath: string, headers: Record<string, string>): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: reqPath, method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf-8"),
            headers: res.headers,
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Connector Runtime, Security & Full-Stack Coexistence Evals", () => {
  let tmpVault: string;
  let webhook: WebhookServerHandle | null = null;
  let bridge: AgentBridgeHandle | null = null;

  beforeEach(() => {
    tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-coexist-"));
    fs.writeFileSync(path.join(tmpVault, "welcome.md"), "# Welcome\n", "utf-8");
  });

  afterEach(async () => {
    if (webhook) await webhook.close();
    if (bridge) await bridge.close();
    webhook = null;
    bridge = null;
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  it("SingleFlightLock prevents overlapping concurrent sync runs", async () => {
    const lock = new SingleFlightLock();
    let executions = 0;

    const p1 = lock.run(async () => {
      executions++;
      await new Promise((r) => setTimeout(r, 30));
      return "first";
    });
    const p2 = lock.run(async () => {
      executions++;
      return "second";
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe("first");
    expect(r2).toBeNull();
    expect(executions).toBe(1);
    expect(lock.isRunning()).toBe(false);

    // Subsequent run after release succeeds
    const r3 = await lock.run(async () => "third");
    expect(r3).toBe("third");
  });

  it("SingleFlightLock.runCoalesced runs one trailing follow-up using the latest request settings", async () => {
    const lock = new SingleFlightLock();
    const seen: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const p1 = lock.runCoalesced(async () => {
      seen.push("vaultA:inbox1");
      await firstGate;
    });

    // Arrive while active with stale settings, then newer settings
    const p2 = lock.runCoalesced(async () => {
      seen.push("vaultA:inbox2");
    });
    const p3 = lock.runCoalesced(async () => {
      seen.push("vaultB:inbox3");
    });

    expect(await p2).toBe(false);
    expect(await p3).toBe(false);

    releaseFirst();
    expect(await p1).toBe(true);
    expect(seen).toEqual(["vaultA:inbox1", "vaultB:inbox3"]);
  });

  it("assertDistinctConnectorPorts catches port collisions only when both servers are enabled", () => {
    expect(() => assertDistinctConnectorPorts(true, 27125, true, 27125)).toThrow(/Port conflict/);
    expect(() => assertDistinctConnectorPorts(true, 27125, true, 27126)).not.toThrow();
    expect(() => assertDistinctConnectorPorts(true, 27125, false, 27125)).not.toThrow();
  });

  it("audioInbox default deps passes exact list_vault_files IPC contract ({ path, detectAllExtensions }) and filters directories", async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockResolvedValueOnce([
      { path: "inbox/audio", is_dir: true },
      { path: "inbox/audio/call.m4a", size: 1024, modified: 100 },
    ]);

    const deps = createDefaultAudioInboxDeps();
    const files = await deps.listVaultFiles("/vault/demo");

    expect(mockInvoke).toHaveBeenCalledWith("list_vault_files", {
      path: "/vault/demo",
      detectAllExtensions: true,
      showHiddenFolders: false,
      showHiddenFiles: false,
    });
    expect(files).toEqual([{ path: "inbox/audio/call.m4a", size: 1024, modified: 100 }]);
  });

  it("runs Webhook Server and Agent Bridge simultaneously without conflict, blocks DNS rebinding, and emits activity", async () => {
    const webhookEvents: string[] = [];
    const bridgeEvents: string[] = [];
    const whToken = "webhook-secret-token-123456";
    const abToken = "agent-bridge-secret-123456";

    webhook = await createWebhookServer({
      vaultPath: tmpVault,
      port: 0,
      bearerToken: whToken,
      onActivity: (ev) => webhookEvents.push(`${ev.connector}:${ev.status}:${ev.notePath ?? ""}`),
    });
    bridge = await createAgentBridgeServer({
      vaultPath: tmpVault,
      port: 0,
      bearerToken: abToken,
      allowWrite: false,
      onActivity: (ev) => bridgeEvents.push(`${ev.connector}:${ev.status}:${ev.summary}`),
    });

    expect(webhook.port).not.toBe(bridge.port);

    // DNS rebinding Host header rejected on BOTH servers with 403
    const rebindWh = await rawHttpRequest(webhook.port, "/api/v1/health", {
      Host: "evil.attacker.com",
      Authorization: `Bearer ${whToken}`,
    });
    expect(rebindWh.status).toBe(403);

    const rebindAb = await rawHttpRequest(bridge.port, "/openapi.json", {
      Host: "evil.attacker.com",
      Authorization: `Bearer ${abToken}`,
    });
    expect(rebindAb.status).toBe(403);

    // Concurrent webhook ingest + MCP read operate cleanly together
    const [whRes, abRes] = await Promise.all([
      fetch(`http://127.0.0.1:${webhook.port}/api/v1/ingest/plaud`, {
        method: "POST",
        headers: { Authorization: `Bearer ${whToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "rec-99", title: "Live Coexistence Call", summary: "All green" }),
      }),
      fetch(`http://127.0.0.1:${bridge.port}/api/v1/tools/list_notes`, {
        method: "POST",
        headers: { Authorization: `Bearer ${abToken}`, "Content-Type": "application/json" },
        body: "{}",
      }),
    ]);

    expect(whRes.status).toBe(200);
    expect(whRes.headers.get("cache-control")).toBe("no-store");
    expect(abRes.status).toBe(200);
    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0]).toContain("plaud:ok:Plaud/");
    expect(bridgeEvents).toHaveLength(1);
    expect(bridgeEvents[0]).toContain("agent-bridge:ok:REST tool list_notes");
  });

  it("SingleFlightLock.runCoalesced drains pending trigger arriving mid-run", async () => {
    const lock = new SingleFlightLock();
    let runs = 0;

    const p1 = lock.runCoalesced(async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 20));
    });
    // Trigger twice while first run is in flight -> should coalesce into 1 follow-up run
    const p2 = lock.runCoalesced(async () => { runs++; });
    const p3 = lock.runCoalesced(async () => { runs++; });

    await Promise.all([p1, p2, p3]);
    expect(runs).toBe(2);
    expect(lock.isRunning()).toBe(false);
  });

  it("enqueueMeetingWrite serializes writes to the same meeting path while keeping distinct meetings independent", async () => {
    const order: string[] = [];
    const a1 = enqueueMeetingWrite("/vault", "Meetings/A.md", async () => {
      order.push("a1-start");
      await new Promise((r) => setTimeout(r, 25));
      order.push("a1-end");
    });
    const a2 = enqueueMeetingWrite("/vault", "Meetings/A.md", async () => {
      order.push("a2-start");
      order.push("a2-end");
    });
    const b1 = enqueueMeetingWrite("/vault", "Meetings/B.md", async () => {
      order.push("b1");
    });

    await Promise.all([a1, a2, b1]);
    expect(order.indexOf("a1-end")).toBeLessThan(order.indexOf("a2-start"));
    expect(order.indexOf("b1")).toBeLessThan(order.indexOf("a1-end"));
  });

  it("classifies IPv6 literals numerically without false-blocking public fc*/fd* hostnames", () => {
    expect(isPrivateOrLocalHostname("fcdn.example.com")).toBe(false);
    expect(isPrivateOrLocalHostname("fdic.gov")).toBe(false);
    expect(isPrivateOrLocalHostname("fe90::1")).toBe(true); // fe80::/10 link-local
    expect(isPrivateOrLocalHostname("fc00::1")).toBe(true); // fc00::/7 ULA
    expect(isPrivateOrLocalHostname("::ffff:7f00:1")).toBe(true); // hex IPv4-mapped 127.0.0.1
    expect(isPrivateOrLocalHostname("::ffff:169.254.169.254")).toBe(true); // metadata
    expect(isPrivateOrLocalHostname("2606:4700:4700::1111")).toBe(false); // public Cloudflare IPv6
  });

  it("safeExternalFetch strips Authorization header permanently on cross-origin redirects", async () => {
    const { safeExternalFetch } = await import("../../../electron/ipc/urlGuard");
    const seenHeaders: Array<Record<string, string> | undefined> = [];

    const mockFetch: typeof fetch = async (url, init) => {
      seenHeaders.push(init?.headers as Record<string, string> | undefined);
      if (String(url).startsWith("https://api.plaud.ai/")) {
        return new Response(null, { status: 302, headers: { location: "https://cdn.other.example/file" } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const res = await safeExternalFetch(
      "https://api.plaud.ai/file/1",
      { headers: { Authorization: "Bearer super-secret-token", Accept: "application/json" } },
      { fetchFn: mockFetch },
    );
    expect(res.status).toBe(200);
    expect(seenHeaders[0]?.Authorization).toBe("Bearer super-secret-token");
    expect(seenHeaders[1]?.Authorization).toBeUndefined();
    expect(seenHeaders[1]?.Accept).toBe("application/json");
  });

  it("safeExternalFetch decodes gzip responses and handles HTTP 205 without throwing", async () => {
    const { safeExternalFetch } = await import("../../../electron/ipc/urlGuard");
    const zlib = await import("zlib");
    const gzipped = zlib.gzipSync(Buffer.from("BEGIN:VCALENDAR\r\nEND:VCALENDAR", "utf-8"));

    const srv = http.createServer((req, res) => {
      if (req.url === "/gzip") {
        res.writeHead(200, { "Content-Encoding": "gzip", "Content-Type": "text/calendar" });
        res.end(gzipped);
      } else {
        res.writeHead(205);
        res.end();
      }
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;

    try {
      const gzRes = await safeExternalFetch(`http://127.0.0.1:${port}/gzip`, {}, { allowLocalHttp: true });
      expect(gzRes.status).toBe(200);
      expect(await gzRes.text()).toContain("BEGIN:VCALENDAR");

      const r205 = await safeExternalFetch(`http://127.0.0.1:${port}/reset`, {}, { allowLocalHttp: true });
      expect(r205.status).toBe(205);
      expect(r205.body).toBeNull();
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
