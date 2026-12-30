import { describe, it, expect } from "vitest";
import {
  detectWebhookFormat,
  extractSafeHostHint,
  extractNoteShareData,
  buildOutboundWebhookPayload,
  normalizeInboundPayload,
  buildDailyAppendBlock,
  appendBlockToDailyNote,
  buildAutomationRecipes,
} from "@/lib/connectors/automationPayloads";

describe("detectWebhookFormat & extractSafeHostHint", () => {
  it("auto-detects Slack, Discord, Teams, Zapier/Make, and generic URLs", () => {
    expect(detectWebhookFormat("https://hooks.slack.com/services/T000/B000/XXXX")).toBe("slack");
    expect(detectWebhookFormat("https://discord.com/api/webhooks/123456/abcdef")).toBe("discord");
    expect(detectWebhookFormat("https://contoso.webhook.office.com/webhookb2/abc")).toBe("teams");
    expect(detectWebhookFormat("https://hooks.zapier.com/hooks/catch/123/abc/")).toBe("zapier");
    expect(detectWebhookFormat("https://hook.us1.make.com/abcdef123456")).toBe("zapier");
    expect(detectWebhookFormat("https://n8n.example.com/webhook/grimoire")).toBe("generic");
  });

  it("extracts only the hostname without leaking secret path tokens", () => {
    expect(extractSafeHostHint("https://hooks.slack.com/services/T00/B00/SECRET_TOKEN")).toBe("hooks.slack.com");
    expect(extractSafeHostHint("not-a-url")).toBe("");
  });
});

describe("extractNoteShareData", () => {
  it("parses frontmatter, inline tags, ## Summary, tasks, and privacy flags", () => {
    const md = [
      "---",
      "title: Sprint Sync",
      "tags: [work, planning]",
      "---",
      "",
      "# Sprint Sync",
      "",
      "## Summary",
      "",
      "Aligned on Q3 roadmap #roadmap.",
      "",
      "## Action Items",
      "",
      "- [ ] Send deck to Alice",
      "- [x] Book room",
      "- [ ] Update Jira ticket",
      "",
    ].join("\n");

    const data = extractNoteShareData(md, "Sprint Sync", "Meetings/Sprint Sync.md");
    expect(data.folder).toBe("Meetings");
    expect(data.tags).toEqual(expect.arrayContaining(["work", "planning", "roadmap"]));
    expect(data.summary).toBe("Aligned on Q3 roadmap #roadmap.");
    expect(data.openTasks).toEqual(["Send deck to Alice", "Update Jira ticket"]);
    expect(data.completedTasks).toEqual(["Book room"]);
    expect(data.isPrivate).toBe(false);
  });

  it("flags notes with #private or ai: false as private", () => {
    expect(extractNoteShareData("# Secret\n\n#private", "Secret", "Secret.md").isPrivate).toBe(true);
    expect(extractNoteShareData("---\nai: false\n---\n\n# Local", "Local", "Local.md").isPrivate).toBe(true);
  });
});

describe("buildOutboundWebhookPayload", () => {
  const sample = extractNoteShareData(
    "# Release Plan\n\n## Summary\n\nReady to ship with key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456.\n\n- [ ] Notify Slack\n- [ ] Tag v1.3\n",
    "Release Plan",
    "Projects/Release Plan.md",
  );

  it("formats Slack Block Kit and redacts secrets by default", () => {
    const res = buildOutboundWebhookPayload({
      url: "https://hooks.slack.com/services/T1/B1/SECRET",
      format: "auto",
      mode: "summary",
      data: sample,
      vaultName: "WorkVault",
    });
    expect(res.format).toBe("slack");
    expect(res.redactedCount).toBeGreaterThan(0);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain("ABCDEFGHIJKLMNOPQRSTUVWXYZ123456");
    expect(json).toContain("[REDACTED]");
    expect(Array.isArray(res.body.blocks)).toBe(true);
  });

  it("formats Discord rich embeds and Teams MessageCards", () => {
    const discord = buildOutboundWebhookPayload({
      url: "https://discord.com/api/webhooks/123/abc",
      format: "auto",
      mode: "tasks",
      data: sample,
      vaultName: "WorkVault",
    });
    expect(discord.format).toBe("discord");
    const embeds = discord.body.embeds as Array<{ title: string; description: string }>;
    expect(embeds[0].title).toContain("Action Items");
    expect(embeds[0].description).toContain("Notify Slack");

    const teams = buildOutboundWebhookPayload({
      url: "https://org.webhook.office.com/webhookb2/xyz",
      format: "auto",
      mode: "summary",
      data: sample,
      vaultName: "WorkVault",
    });
    expect(teams.format).toBe("teams");
    expect(teams.body["@type"]).toBe("MessageCard");
  });

  it("formats Zapier JSON with structured tasks and metadata", () => {
    const zapier = buildOutboundWebhookPayload({
      url: "https://hooks.zapier.com/hooks/catch/1/2/",
      format: "auto",
      mode: "tasks",
      data: sample,
      vaultName: "WorkVault",
    });
    expect(zapier.format).toBe("zapier");
    expect(zapier.body.event).toBe("grimoire.tasks.shared");
    expect(zapier.body.task_count).toBe(2);
    expect(zapier.body.tasks).toEqual(["Notify Slack", "Tag v1.3"]);
    expect(zapier.body.open_tasks_markdown).toBe("- [ ] Notify Slack\n- [ ] Tag v1.3");
  });
});

describe("normalizeInboundPayload & daily append helpers", () => {
  it("normalizes Zapier/Shortcuts field aliases and comma-separated tags", () => {
    const norm = normalizeInboundPayload({
      action: "task",
      message_id: "ignored",
      external_id: "msg-99",
      subject: "Reply to Bob",
      link: "https://example.com/thread/99",
      body: "Check contract terms",
      tags: "slack, urgent",
    });
    expect(norm.action).toBe("task");
    expect(norm.id).toBe("msg-99");
    expect(norm.title).toBe("Reply to Bob");
    expect(norm.url).toBe("https://example.com/thread/99");
    expect(norm.tags).toEqual(["slack", "urgent"]);
  });

  it("inserts tasks under ## Tasks in daily note and deduplicates retries", () => {
    const payload = normalizeInboundPayload({
      action: "task",
      id: "slack-123",
      title: "Review PR #17",
      url: "https://github.com/org/repo/pull/17",
    });
    const { heading, block, dedupeMarker } = buildDailyAppendBlock(payload);
    expect(heading).toBe("Tasks");
    expect(block).toContain("- [ ] Review PR #17 (https://github.com/org/repo/pull/17)");

    const initial = "# 2026-12-30\n\n## Journal\n\nGood morning.\n\n## Tasks\n\n- [ ] Existing task\n\n## Notes\n\n";
    const first = appendBlockToDailyNote(initial, "2026-12-30", heading, block, dedupeMarker);
    expect(first.skipped).toBe(false);
    expect(first.content).toContain("- [ ] Existing task\n- [ ] Review PR #17");
    expect(first.content).toContain("## Notes");

    // Retry with same external id is skipped cleanly
    const second = appendBlockToDailyNote(first.content, "2026-12-30", heading, block, dedupeMarker);
    expect(second.skipped).toBe(true);
    expect(second.content).toBe(first.content);
  });

  it("generates OOB recipes populated with live port, token, and folders", () => {
    const recipes = buildAutomationRecipes({
      port: 27125,
      token: "tok-abc",
      plaudFolder: "Plaud",
      incomingFolder: "inbox/incoming",
    });
    expect(recipes.length).toBeGreaterThanOrEqual(4);
    expect(recipes.find((r) => r.id === "cloud-drop")?.subtitle).toContain("inbox/incoming");
    expect(recipes.find((r) => r.id === "curl-daily")?.code).toContain("Bearer tok-abc");
  });
});
