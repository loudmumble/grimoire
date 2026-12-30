import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  createWebhookServer,
  scanIncomingInbox,
  writeDailyAppendPayload,
  type WebhookServerHandle,
} from "../webhookServer";
import { enqueueFileWrite } from "../fileWriteLock";
import { DEFAULT_VAULT_POLICY, evaluateNoteAccess } from "../../security/vaultPolicy";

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

  it("appends tasks to daily notes via /api/v1/ingest/daily and deduplicates retries", async () => {
    const post = () =>
      fetch(`http://127.0.0.1:${handle.port}/api/v1/ingest/daily`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "task",
          id: "zap-task-7",
          date: "2026-12-30",
          title: "Send invoice",
          url: "https://example.com/inv/7",
        }),
      });

    const r1 = await post();
    expect(r1.status).toBe(200);
    const b1 = await r1.json() as { ok: boolean; relativePath: string; created: boolean; skipped?: boolean };
    expect(b1.relativePath).toBe("daily/2026-12-30.md");
    expect(b1.created).toBe(true);
    expect(b1.skipped).toBe(false);

    const r2 = await post();
    const b2 = await r2.json() as { ok: boolean; skipped?: boolean };
    expect(b2.skipped).toBe(true);

    const dailyContent = fs.readFileSync(path.join(tmpVault, "daily/2026-12-30.md"), "utf-8");
    expect(dailyContent).toContain("## Tasks");
    expect(dailyContent.match(/Send invoice/g)?.length).toBe(1);
  });

  it("scans universal drop-inbox (.json notes, daily tasks, .txt clips) and quarantines malformed JSON", async () => {
    const inboxDir = path.join(tmpVault, "inbox/incoming");
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(
      path.join(inboxDir, "clip.json"),
      JSON.stringify({
        id: "clip-1",
        source: "zapier",
        folder: "Reading",
        title: "Local First Software",
        url: "https://example.com/local-first",
        content: "Great essay.",
        tags: "reading, tech",
      }),
    );
    fs.writeFileSync(
      path.join(inboxDir, "todo.json"),
      JSON.stringify({
        action: "task",
        id: "todo-1",
        date: "2026-12-30",
        title: "Buy coffee beans",
      }),
    );
    fs.writeFileSync(path.join(inboxDir, "Quick Thought.txt"), "Plain text note from Zapier Drive drop.");
    fs.writeFileSync(path.join(inboxDir, "broken.json"), "{not json");

    const res = await scanIncomingInbox(tmpVault, "inbox/incoming", "Inbox", "zapier");
    expect(res.processed).toBe(3);
    expect(res.failed).toBe(1);
    expect(res.malformed).toBe(1);
    expect(res.notes.some((n) => n.startsWith("Reading/"))).toBe(true);
    expect(res.notes).toContain("daily/2026-12-30.md");
    expect(res.notes.some((n) => n.includes("Quick Thought.md"))).toBe(true);
    expect(fs.existsSync(path.join(inboxDir, ".processed/clip.json"))).toBe(true);
    expect(fs.existsSync(path.join(inboxDir, ".processed/Quick Thought.txt"))).toBe(true);
    expect(fs.existsSync(path.join(inboxDir, ".failed/broken.json"))).toBe(true);
  });

  it("excludes daily notes containing externally ingested Slack entries under default MCP policy", async () => {
    const res = await writeDailyAppendPayload(
      tmpVault,
      {
        action: "daily",
        id: "slack-msg-42",
        date: "2026-12-30",
        source: "slack",
        title: "Customer alert",
        summary: "Escalation from #support",
        url: "https://slack.example.com/archives/C1/p42",
      },
      "webhook",
    );
    expect(res.relativePath).toBe("daily/2026-12-30.md");

    const diskContent = fs.readFileSync(path.join(tmpVault, res.relativePath), "utf-8");
    const defaultDecision = evaluateNoteAccess(res.relativePath, diskContent, DEFAULT_VAULT_POLICY);
    expect(defaultDecision.allowed).toBe(false);
    expect(defaultDecision.provenance.trust).toBe("external-ingested");
    expect(defaultDecision.provenance.source).toBe("slack");

    const optInDecision = evaluateNoteAccess(res.relativePath, diskContent, {
      ...DEFAULT_VAULT_POLICY,
      includeExternalIngested: true,
    });
    expect(optInDecision.allowed).toBe(true);

    // External marker takes precedence even if the note also has #consolidated / AI-generated provenance
    const consolidatedWithExternal = `---\nsource: ai-consolidated\ntags: [consolidated]\n---\n\n${diskContent}`;
    const precedenceDecision = evaluateNoteAccess(
      "consolidated/digest.md",
      consolidatedWithExternal,
      DEFAULT_VAULT_POLICY,
    );
    expect(precedenceDecision.allowed).toBe(false);
    expect(precedenceDecision.provenance.trust).toBe("external-ingested");
  });

  it("leaves valid inbox files pending on transient write errors instead of quarantining to .failed/", async () => {
    const inboxDir = path.join(tmpVault, "inbox/incoming");
    fs.mkdirSync(inboxDir, { recursive: true });
    // Create a file where the destination folder path is expected so mkdir/write fails transiently
    fs.writeFileSync(path.join(tmpVault, "BlockedTarget"), "not a directory", "utf-8");
    fs.writeFileSync(
      path.join(inboxDir, "valid.json"),
      JSON.stringify({ title: "Retry Me", folder: "BlockedTarget", content: "Valid payload" }),
    );
    fs.writeFileSync(path.join(inboxDir, "bad.json"), "{broken");

    const res = await scanIncomingInbox(tmpVault, "inbox/incoming", "Inbox", "zapier");
    expect(res.processed).toBe(0);
    expect(res.failed).toBe(2);
    expect(res.malformed).toBe(1);
    expect(fs.existsSync(path.join(inboxDir, ".failed/bad.json"))).toBe(true);
    expect(fs.existsSync(path.join(inboxDir, "valid.json"))).toBe(true);
    expect(fs.existsSync(path.join(inboxDir, ".failed/valid.json"))).toBe(false);

    // Once the destination blockage clears, a subsequent scan succeeds on the pending file
    fs.unlinkSync(path.join(tmpVault, "BlockedTarget"));
    const retry = await scanIncomingInbox(tmpVault, "inbox/incoming", "Inbox", "zapier");
    expect(retry.processed).toBe(1);
    expect(retry.failed).toBe(0);
    expect(fs.existsSync(path.join(inboxDir, ".processed/valid.json"))).toBe(true);
  });

  it("propagates non-ENOENT read errors on daily notes instead of overwriting them", async () => {
    // Make daily/2026-12-31.md a directory so readFile fails with EISDIR (non-ENOENT)
    const dirAsNote = path.join(tmpVault, "daily/2026-12-31.md");
    fs.mkdirSync(dirAsNote, { recursive: true });

    await expect(
      writeDailyAppendPayload(tmpVault, {
        action: "task",
        date: "2026-12-31",
        title: "Do not clobber",
      }),
    ).rejects.toThrow(/EISDIR/i);
    expect(fs.statSync(dirAsNote).isDirectory()).toBe(true);
  });

  it("serializes inbound daily append with competing per-file writes via enqueueFileWrite", async () => {
    const dailyPath = path.join(tmpVault, "daily/2026-12-29.md");
    fs.mkdirSync(path.dirname(dailyPath), { recursive: true });
    fs.writeFileSync(dailyPath, "# 2026-12-29\n\n## Tasks\n\n- [ ] Initial\n", "utf-8");

    // Simulate an in-flight editor save holding the shared per-file lock
    const editorSave = enqueueFileWrite(dailyPath, async () => {
      await new Promise((r) => setTimeout(r, 30));
      fs.writeFileSync(dailyPath, "# 2026-12-29\n\n## Tasks\n\n- [ ] Initial\n- [ ] Editor Edit\n", "utf-8");
    });

    const inboundAppend = writeDailyAppendPayload(tmpVault, {
      action: "task",
      id: "concurrent-1",
      date: "2026-12-29",
      title: "Inbound Task",
    });

    await Promise.all([editorSave, inboundAppend]);
    const finalText = fs.readFileSync(dailyPath, "utf-8");
    expect(finalText).toContain("- [ ] Editor Edit");
    expect(finalText).toContain("- [ ] Inbound Task");

    // Lexical path through a symlinked directory shares the same physical lock queue
    const linkDir = path.join(os.tmpdir(), `grimoire-vault-link-${Date.now()}`);
    fs.symlinkSync(tmpVault, linkDir, "dir");
    try {
      const order: string[] = [];
      const viaSymlink = enqueueFileWrite(path.join(linkDir, "daily/2026-12-28.md"), async () => {
        order.push("start-symlink");
        await new Promise((r) => setTimeout(r, 25));
        order.push("end-symlink");
      });
      const viaReal = enqueueFileWrite(path.join(tmpVault, "daily/2026-12-28.md"), async () => {
        order.push("start-real");
      });
      await Promise.all([viaSymlink, viaReal]);
      expect(order).toEqual(["start-symlink", "end-symlink", "start-real"]);
    } finally {
      fs.rmSync(linkDir, { recursive: true, force: true });
    }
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
