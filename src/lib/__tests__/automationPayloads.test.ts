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

  it("flags notes with #private, YAML block-list private tag, or ai: false with inline comments as private", () => {
    expect(extractNoteShareData("# Secret\n\n#private", "Secret", "Secret.md").isPrivate).toBe(true);
    expect(extractNoteShareData("---\nai: false # keep local\n---\n\n# Local", "Local", "Local.md").isPrivate).toBe(true);
    expect(
      extractNoteShareData("---\ntags:\n  - work\n  - private # sensitive\n---\n\n# Note", "Note", "Note.md").isPrivate,
    ).toBe(true);
    expect(
      extractNoteShareData("---\nprivate: true # flag\n---\n\n# Note", "Note", "Note.md").isPrivate,
    ).toBe(true);
  });

  it("extracts multiline ## Summary across paragraphs and preserves Markdown link destinations in plainText", () => {
    const md = [
      "# Launch Notes",
      "",
      "## Summary",
      "",
      "First summary paragraph with [docs](https://example.com/docs).",
      "",
      "Second summary paragraph.",
      "",
      "## Details",
      "",
      "Full body prose that should not appear in summary.",
    ].join("\n");

    const data = extractNoteShareData(md, "Launch Notes", "Projects/Launch Notes.md");
    expect(data.summary).toBe(
      "First summary paragraph with [docs](https://example.com/docs).\n\nSecond summary paragraph.",
    );
    expect(data.plainText).toContain("docs (https://example.com/docs)");

    const withBareCr = "# Intro\rwith bare cr\n\n## Summary\n\nFound after bare CR.\n\n## Next\n\nTail";
    expect(extractNoteShareData(withBareCr, "Intro", "Intro.md").summary).toBe("Found after bare CR.");
  });
});

describe("buildOutboundWebhookPayload", () => {
  const sample = extractNoteShareData(
    "# Release Plan\n\n## Summary\n\nReady to ship with key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456.\n\n## Notes\n\nSecret unrelated prose body.\n\n- [ ] Notify Slack\n- [x] Already finished\n- [ ] Tag v1.3\n",
    "Release Plan",
    "Projects/Release Plan.md",
  );

  it("formats Slack Block Kit and redacts secrets across content and metadata by default", () => {
    const sensitiveMeta = extractNoteShareData(
      "---\ntags: [ghp_1234567890abcdef1234567890abcdef1234, release]\n---\n\n# Release Plan\n\n## Summary\n\nReady to ship with key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456.\n",
      "Release Plan",
      "ghp_1234567890abcdef1234567890abcdef1234/Release Plan.md",
    );
    const res = buildOutboundWebhookPayload({
      url: "https://hooks.slack.com/services/T1/B1/SECRET",
      format: "auto",
      mode: "summary",
      data: sensitiveMeta,
      vaultName: "Vault ghp_1234567890abcdef1234567890abcdef1234",
    });
    expect(res.format).toBe("slack");
    expect(res.redactedCount).toBeGreaterThan(0);
    const json = JSON.stringify(res.body);
    expect(json).not.toContain("ABCDEFGHIJKLMNOPQRSTUVWXYZ123456");
    expect(json).not.toContain("1234567890abcdef1234567890abcdef1234");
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

  it("enforces strict mode slicing in Zapier/generic JSON for tasks and summary modes", () => {
    const tasksPayload = buildOutboundWebhookPayload({
      url: "https://hooks.zapier.com/hooks/catch/1/2/",
      format: "auto",
      mode: "tasks",
      data: sample,
      vaultName: "WorkVault",
    });
    expect(tasksPayload.format).toBe("zapier");
    expect(tasksPayload.body.event).toBe("grimoire.tasks.shared");
    expect(tasksPayload.body.task_count).toBe(2);
    expect(tasksPayload.body.tasks).toEqual(["Notify Slack", "Tag v1.3"]);
    expect(tasksPayload.body.open_tasks_markdown).toBe("- [ ] Notify Slack\n- [ ] Tag v1.3");
    expect(tasksPayload.body.summary).toBeUndefined();
    expect(tasksPayload.body.plain_text).toBeUndefined();
    expect(tasksPayload.body.frontmatter).toBeUndefined();
    expect(tasksPayload.body.completed_tasks).toBeUndefined();
    expect(JSON.stringify(tasksPayload.body)).not.toContain("Secret unrelated prose body");
    expect(JSON.stringify(tasksPayload.body)).not.toContain("Already finished");

    const summaryPayload = buildOutboundWebhookPayload({
      url: "https://hooks.zapier.com/hooks/catch/1/2/",
      format: "auto",
      mode: "summary",
      data: sample,
      vaultName: "WorkVault",
    });
    expect(summaryPayload.body.frontmatter).toBeUndefined();
    expect(summaryPayload.body.completed_tasks).toBeUndefined();
    expect(String(summaryPayload.body.plain_text)).not.toContain("Secret unrelated prose body");
  });
});

describe("normalizeInboundPayload & daily append helpers", () => {
  it("normalizes Zapier/Shortcuts field aliases and preserves both summary and url", () => {
    const norm = normalizeInboundPayload({
      action: "daily",
      external_id: "clip-99",
      subject: "Quarterly Review",
      link: "https://example.com/review/99",
      summary: "Key takeaways from Q4 review.",
      tags: "slack, urgent",
    });
    expect(norm.action).toBe("daily");
    expect(norm.id).toBe("clip-99");
    expect(norm.title).toBe("Quarterly Review");
    expect(norm.url).toBe("https://example.com/review/99");
    expect(norm.summary).toBe("Key takeaways from Q4 review.");
    expect(norm.tags).toEqual(["slack", "urgent"]);

    const { block } = buildDailyAppendBlock(norm, "slack");
    expect(block).toContain("[Quarterly Review](https://example.com/review/99)");
    expect(block).toContain("Key takeaways from Q4 review.");
    expect(block).toContain("<!-- grimoire-external-source:slack -->");
  });

  it("inserts tasks under real ## Tasks ignoring headings inside fenced code blocks and deduplicates retries", () => {
    const payload = normalizeInboundPayload({
      action: "task",
      id: "slack-123",
      title: "Review PR #17",
      url: "https://github.com/org/repo/pull/17",
    });
    const { heading, block, dedupeMarker } = buildDailyAppendBlock(payload);
    expect(heading).toBe("Tasks");
    expect(block).toContain("- [ ] Review PR #17 (https://github.com/org/repo/pull/17)");

    const initial = [
      "# 2026-12-30",
      "",
      "## Journal",
      "",
      "```markdown",
      "## Tasks",
      "- [ ] Example inside code fence",
      "```",
      "",
      "## Tasks",
      "",
      "- [ ] Existing task",
      "",
      "## Notes",
      "",
    ].join("\n");
    const first = appendBlockToDailyNote(initial, "2026-12-30", heading, block, dedupeMarker);
    expect(first.skipped).toBe(false);
    expect(first.content).toContain("```markdown\n## Tasks\n- [ ] Example inside code fence\n```");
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
    expect(recipes.find((r) => r.id === "plaud-zapier")?.subtitle).toContain("HTTP POST");
  });
});
