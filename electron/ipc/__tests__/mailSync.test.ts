import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { emailHtmlToMarkdown, extractEmailBody, parseMimeEmailBody, ingestEmailMessage } from "../mailSync";

describe("Mail IMAP Connector (Proton Mail Bridge & Gmail)", () => {
  let tmpVault: string;

  beforeEach(() => {
    tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-mail-"));
  });

  afterEach(() => {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  });

  it("strips dangerous script/iframe/data/javascript URIs and decodes numeric entities", () => {
    const html = `
      <html><head><style>body{color:red}</style></head>
      <body>
        <script>alert("xss")</script>
        <iframe src="https://evil.example"></iframe>
        <p>Hello <a href="https://grimoire.app">Grimoire</a>&#8217;s <a href=javascript:alert(1)>click</a> and <a href="data:text/html,boom">bad</a>!</p>
        <ul><li>Item 1</li><li>Item 2</li></ul>
      </body></html>
    `;
    const md = emailHtmlToMarkdown(html);
    expect(md).not.toContain("alert");
    expect(md).not.toContain("evil.example");
    expect(md).not.toContain("javascript:");
    expect(md).not.toContain("data:text/html");
    expect(md).toContain("[Grimoire](https://grimoire.app)\u2019s");
    expect(md).toContain("- Item 1");
    expect(md).toContain("- Item 2");
  });

  it("extracts plain text from multipart MIME email", () => {
    const raw = [
      'Content-Type: multipart/alternative; boundary="b123"',
      "",
      "--b123",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Plain text body here.",
      "--b123",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>HTML body here.</p>",
      "--b123--",
    ].join("\r\n");

    const { textBody } = extractEmailBody(raw);
    expect(textBody).toBe("Plain text body here.");
  });

  it("decodes base64, quoted-printable, and nested multipart/mixed + multipart/alternative via mailparser", async () => {
    const b64Plain = Buffer.from("Decoded base64 quarterly notes — café", "utf-8").toString("base64");
    const raw = [
      "From: Alice <alice@proton.me>",
      "To: Bob <bob@gmail.com>",
      "Subject: Nested MIME Test",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      b64Plain,
      "--inner",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "<p>HTML=20version</p>",
      "--inner--",
      "--outer--",
    ].join("\r\n");

    const parsed = await parseMimeEmailBody(raw);
    expect(parsed.textBody).toBe("Decoded base64 quarterly notes — café");
    expect(parsed.htmlBody).toContain("HTML version");
  });

  it("converts HTML-only emails via emailHtmlToMarkdown preserving labeled HTTPS links", async () => {
    const raw = [
      "From: Digest <digest@example.com>",
      "To: User <user@example.com>",
      "Subject: HTML Only",
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Read the <a href="https://grimoire.app/docs">Grimoire Docs</a> today.</p>',
    ].join("\r\n");

    const parsed = await parseMimeEmailBody(raw);
    expect(parsed.textBody).toContain("[Grimoire Docs](https://grimoire.app/docs)");
  });

  it("preserves both plain intro and complementary HTML body in multipart/mixed emails", async () => {
    const raw = [
      "From: Sender <sender@example.com>",
      "To: User <user@example.com>",
      "Subject: Mixed Complementary",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="mix1"',
      "",
      "--mix1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Intro note here.",
      "--mix1",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Main <a href="https://grimoire.app">HTML Body</a> content.</p>',
      "--mix1--",
    ].join("\r\n");

    const parsed = await parseMimeEmailBody(raw);
    expect(parsed.textBody).toContain("Intro note here.");
    expect(parsed.textBody).toContain("[HTML Body](https://grimoire.app)");
  });

  it("ingests email idempotently by Message-ID without duplicating notes", async () => {
    const msg = {
      messageId: "<msg-42@proton.me>",
      subject: "Quarterly Budget Approval",
      from: "CFO <cfo@example.com>",
      to: "me@proton.me",
      date: "2026-12-01T14:00:00Z",
      textBody: "Approved for Q4.",
    };

    const r1 = await ingestEmailMessage(tmpVault, msg, "protonmail", "Mail");
    expect(r1.created).toBe(true);
    const full = path.join(tmpVault, r1.relativePath);
    expect(fs.readFileSync(full, "utf-8")).toContain("Approved for Q4.");

    const r2 = await ingestEmailMessage(tmpVault, msg, "protonmail", "Mail");
    expect(r2.created).toBe(false);
    expect(r2.relativePath).toBe(r1.relativePath);
  });
});
