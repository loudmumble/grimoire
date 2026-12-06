import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createWebhookServer, type WebhookServerHandle } from "../webhookServer";

describe("Loopback Webhook Server integration evals", () => {
  let tmpVault: string;
  let handle: WebhookServerHandle;
  const TOKEN = "test-secret-token-1234567890abcdef";

  beforeEach(async () => {
    tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-webhook-"));
    handle = await createWebhookServer({
      vaultPath: tmpVault,
      port: 0, // ephemeral port on 127.0.0.1
      bearerToken: TOKEN,
      defaultPlaudFolder: "Plaud",
    });
  });

  afterEach(async () => {
    await handle.close();
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  it("rejects unauthorized requests with HTTP 401", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/v1/health`);
    expect(res.status).toBe(401);

    const bad = await fetch(`http://127.0.0.1:${handle.port}/api/v1/health`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(bad.status).toBe(401);
  });

  it("responds 200 to authenticated health checks", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/v1/health`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it("ingests a Plaud/Zapier payload, blocks path traversal in folder, and preserves user notes on re-delivery", async () => {
    const res1 = await fetch(`http://127.0.0.1:${handle.port}/api/v1/ingest/plaud`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: "plaud-eval-42",
        title: "Design Review",
        folder: "../../Plaud/Meetings",
        createdAt: "2026-12-01T12:00:00Z",
        summary: "Initial summary",
        transcript: "Speaker 1: Hello world",
        tags: ["design"],
      }),
    });
    expect(res1.status).toBe(200);
    const data1 = await res1.json() as { ok: boolean; relativePath: string; created: boolean };
    expect(data1.ok).toBe(true);
    expect(data1.created).toBe(true);
    expect(data1.relativePath).toBe("Plaud/Meetings/2026-12-01 - Design Review.md");

    const diskPath = path.join(tmpVault, data1.relativePath);
    expect(fs.existsSync(diskPath)).toBe(true);

    // Simulate user appending personal notes below marker
    fs.appendFileSync(diskPath, "\nRemember to follow up with team.\n", "utf-8");

    // Re-deliver same external_id with updated summary
    const res2 = await fetch(`http://127.0.0.1:${handle.port}/api/v1/ingest/plaud`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: "plaud-eval-42",
        title: "Design Review",
        folder: "../../Plaud/Meetings",
        createdAt: "2026-12-01T12:00:00Z",
        summary: "Updated AI summary",
        transcript: "Speaker 1: Hello world",
      }),
    });
    expect(res2.status).toBe(200);
    const data2 = await res2.json() as { ok: boolean; relativePath: string; created: boolean };
    expect(data2.created).toBe(false);
    expect(data2.relativePath).toBe(data1.relativePath);

    const updated = fs.readFileSync(diskPath, "utf-8");
    expect(updated).toContain("Updated AI summary");
    expect(updated).toContain("Remember to follow up with team.");
  });

  it("rejects malformed JSON with HTTP 400", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/v1/ingest/note`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: "{not valid json",
    });
    expect(res.status).toBe(400);
  });
});
