import { describe, it, expect, beforeEach, afterEach } from "vitest";
import http from "http";
import { sendOutboundWebhook } from "../outboundWebhook";

describe("Outbound Webhook Dispatcher", () => {
  let server: http.Server;
  let port: number;
  let received: Array<{
    method?: string;
    url?: string;
    headers: http.IncomingHttpHeaders;
    body: Record<string, unknown>;
  }>;
  let nextStatus = 200;
  let nextBody = "ok";

  beforeEach(async () => {
    received = [];
    nextStatus = 200;
    nextBody = "ok";
    await new Promise<void>((resolve) => {
      server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          received.push({
            method: req.method,
            url: req.url,
            headers: req.headers,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
          });
          res.writeHead(nextStatus, { "Content-Type": "text/plain" });
          res.end(nextBody);
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        port = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("posts formatted Slack Block Kit JSON, forwards auth header, and redacts secrets", async () => {
    const res = await sendOutboundWebhook({
      url: `http://127.0.0.1:${port}/slack`,
      format: "slack",
      mode: "summary",
      title: "Ops Update",
      notePath: "Ops/Ops Update.md",
      content: "# Ops Update\n\n## Summary\n\nRotated token ghp_1234567890abcdef1234567890abcdef1234.\n",
      vaultName: "TeamVault",
      authHeader: "Bearer custom-secret",
      allowLocalHttp: true,
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.format).toBe("slack");
    expect(res.redactedCount).toBe(1);
    expect(received).toHaveLength(1);
    expect(received[0].headers.authorization).toBe("Bearer custom-secret");
    const serialized = JSON.stringify(received[0].body);
    expect(serialized).not.toContain("1234567890abcdef1234567890abcdef1234");
    expect(serialized).toContain("[REDACTED]");
  });

  it("posts flat Zapier JSON with open tasks when mode is tasks", async () => {
    const res = await sendOutboundWebhook({
      url: `http://127.0.0.1:${port}/zapier`,
      format: "zapier",
      mode: "tasks",
      title: "Standup",
      notePath: "Meetings/Standup.md",
      content: "# Standup\n\n- [ ] Ship feature\n- [x] Done item\n- [ ] Write docs\n",
      vaultName: "Work",
      allowLocalHttp: true,
    });

    expect(res.ok).toBe(true);
    expect(received[0].body.event).toBe("grimoire.tasks.shared");
    expect(received[0].body.tasks).toEqual(["Ship feature", "Write docs"]);
    expect(received[0].body.task_count).toBe(2);
  });

  it("surfaces HTTP 4xx/5xx responses cleanly without throwing", async () => {
    nextStatus = 400;
    nextBody = "invalid_payload";
    const res = await sendOutboundWebhook({
      url: `http://127.0.0.1:${port}/fail`,
      format: "generic",
      mode: "full",
      title: "Test",
      notePath: "Test.md",
      content: "# Test\n",
      allowLocalHttp: true,
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
    expect(res.error).toContain("400");
    expect(res.error).toContain("invalid_payload");
  });

  it("blocks non-HTTPS and private/metadata SSRF targets when allowLocalHttp is false", async () => {
    await expect(
      sendOutboundWebhook({
        url: "http://hooks.zapier.com/hooks/catch/1/2/",
        title: "Test",
        notePath: "Test.md",
        content: "# Test",
      }),
    ).rejects.toThrow(/https/i);

    await expect(
      sendOutboundWebhook({
        url: "https://127.0.0.1/hook",
        title: "Test",
        notePath: "Test.md",
        content: "# Test",
      }),
    ).rejects.toThrow(/private|loopback/i);

    await expect(
      sendOutboundWebhook({
        url: "https://169.254.169.254/latest/meta-data/",
        title: "Test",
        notePath: "Test.md",
        content: "# Test",
      }),
    ).rejects.toThrow(/private|loopback/i);
  });

  it("bounds response snippet reading for oversized success and error bodies", async () => {
    nextStatus = 200;
    nextBody = "  " + "A".repeat(64 * 1024);
    const okRes = await sendOutboundWebhook({
      url: `http://127.0.0.1:${port}/big-ok`,
      format: "generic",
      mode: "full",
      title: "Big OK",
      notePath: "Big.md",
      content: "# Big",
      allowLocalHttp: true,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.responseSnippet?.length).toBe(200);

    nextStatus = 502;
    nextBody = "  " + "E".repeat(64 * 1024);
    const errRes = await sendOutboundWebhook({
      url: `http://127.0.0.1:${port}/big-err`,
      format: "generic",
      mode: "full",
      title: "Big Err",
      notePath: "Big.md",
      content: "# Big",
      allowLocalHttp: true,
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.responseSnippet?.length).toBe(200);
    expect(errRes.error).toContain("HTTP 502:");
  });

  it("stops reading at the 4 KiB budget and cancels the response stream before EOF for both ok and error responses", async () => {
    const runCase = async (status: number) => {
      let bytesProduced = 0;
      let cancelled = false;
      const totalChunks = 64; // 64 KiB total if fully consumed
      let sentChunks = 0;

      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sentChunks >= totalChunks) {
            controller.close();
            return;
          }
          sentChunks++;
          const chunk = new Uint8Array(1024).fill(status === 200 ? 65 : 69);
          bytesProduced += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      });

      const res = await sendOutboundWebhook({
        url: `http://127.0.0.1:${port}/stream`,
        format: "generic",
        mode: "full",
        title: "Stream Test",
        notePath: "Stream.md",
        content: "# Stream",
        allowLocalHttp: true,
        fetchFn: async () => new Response(stream, { status }),
      });

      expect(res.ok).toBe(status >= 200 && status < 300);
      expect(res.responseSnippet?.length).toBe(200);
      expect(cancelled).toBe(true);
      // ReadableStream queues 1 initial chunk on construction + reads up to 4 KiB budget, well short of 64 KiB EOF
      expect(bytesProduced).toBeLessThanOrEqual(8192);
      expect(sentChunks).toBeLessThan(totalChunks);
    };

    await runCase(200);
    await runCase(500);
  });
});
