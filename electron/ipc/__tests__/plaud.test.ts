import { describe, it, expect, beforeEach, afterEach } from "vitest";
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import {
  formatPlaudTranscript,
  testPlaudConnection,
  syncPlaudRecordings,
} from "../plaud";

describe("Direct Plaud Sync Engine (Route A) evals", () => {
  let tmpVault: string;
  let server: http.Server;
  let baseUrl: string;
  let mode: "ok" | "401" | "429" = "ok";
  let summaryVersion = "Initial Plaud AI summary";

  beforeEach(async () => {
    tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-plaud-"));
    mode = "ok";
    summaryVersion = "Initial Plaud AI summary";

    server = http.createServer((req, res) => {
      if (mode === "401" || req.headers.authorization !== "Bearer valid-plaud-token") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (mode === "429") {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "rate_limited" }));
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/file/simple/web") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data_file_total: 1,
            data_file_list: [
              {
                id: "rec-9001",
                filename: "Weekly Product Sync",
                start_time: new Date("2026-12-01T10:30:00Z").getTime(),
                duration: 1845000,
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/file/detail/rec-9001") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: {
              id: "rec-9001",
              title: "Weekly Product Sync",
              summary: summaryVersion,
              highlights: ["Approved Phase 2 direct Plaud sync"],
              trans_result: [
                { speaker: "Speaker 1", start_time: 12000, content: "Let's review the roadmap." },
                { speaker: "Speaker 2", start_time: 65000, content: "Phase 2 looks solid." },
              ],
            },
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  it("formats speaker-diarized transcript segments with timestamps", () => {
    const { transcript, speakers } = formatPlaudTranscript({
      id: "x",
      trans_result: [
        { speaker: "Alice", start_time: 75000, content: "Hello" },
        { speaker: "Bob", start_time: 125000, content: "Hi there" },
      ],
    });
    expect(speakers).toEqual(["Alice", "Bob"]);
    expect(transcript).toContain("[01:15] **Alice:** Hello");
    expect(transcript).toContain("[02:05] **Bob:** Hi there");
  });

  it("tests connection and surfaces 401/429 errors cleanly", async () => {
    const ok = await testPlaudConnection("valid-plaud-token", baseUrl, fetch, true);
    expect(ok).toEqual({ ok: true, count: 1 });

    mode = "401";
    const unauth = await testPlaudConnection("valid-plaud-token", baseUrl, fetch, true);
    expect(unauth.ok).toBe(false);
    expect(unauth.error).toContain("401");

    mode = "429";
    const limited = await testPlaudConnection("valid-plaud-token", baseUrl, fetch, true);
    expect(limited.ok).toBe(false);
    expect(limited.error).toContain("429");
  });

  it("blocks insecure http:// and private/metadata SSRF hosts by default", async () => {
    const httpRes = await testPlaudConnection("valid-plaud-token", "http://api.plaud.ai");
    expect(httpRes.ok).toBe(false);
    expect(httpRes.error).toContain("https://");

    const ssrfRes = await testPlaudConnection("valid-plaud-token", "https://169.254.169.254/latest");
    expect(ssrfRes.ok).toBe(false);
    expect(ssrfRes.error).toContain("Blocked private/loopback host");
  });

  it("syncs recordings idempotently and preserves user notes on re-sync", async () => {
    const run1 = await syncPlaudRecordings({
      vaultPath: tmpVault,
      token: "valid-plaud-token",
      targetFolder: "Plaud",
      apiBaseUrl: baseUrl,
      allowLocalHttp: true,
    });
    expect(run1.created).toBe(1);
    expect(run1.updated).toBe(0);
    expect(run1.errors).toEqual([]);

    const notePath = path.join(tmpVault, run1.notes[0]);
    const content1 = fs.readFileSync(notePath, "utf-8");
    expect(content1).toContain("Initial Plaud AI summary");
    expect(content1).toContain("[00:12] **Speaker 1:** Let's review the roadmap.");
    expect(content1).toContain("Approved Phase 2 direct Plaud sync");

    // User adds personal notes below the marker
    fs.appendFileSync(notePath, "\nUser follow-up: share with team.\n", "utf-8");

    // Plaud regenerates summary on backend; re-sync updates summary without losing user notes
    summaryVersion = "Refined Plaud AI summary v2";
    const run2 = await syncPlaudRecordings({
      vaultPath: tmpVault,
      token: "valid-plaud-token",
      targetFolder: "Plaud",
      apiBaseUrl: baseUrl,
      allowLocalHttp: true,
    });
    expect(run2.created).toBe(0);
    expect(run2.updated).toBe(1);

    const content2 = fs.readFileSync(notePath, "utf-8");
    expect(content2).toContain("Refined Plaud AI summary v2");
    expect(content2).toContain("User follow-up: share with team.");
  });
});
