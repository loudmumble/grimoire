/**
 * Email Connector (Proton Mail Bridge + Gmail IMAP + any standard IMAP server).
 *
 * Uses `imapflow` in Electron's main process:
 *   - Proton Mail Bridge: `127.0.0.1:1143`, STARTTLS (allows localhost self-signed Bridge cert)
 *   - Gmail IMAP: `imap.gmail.com:993`, TLS with App Password
 *
 * Security invariants:
 *   - Passwords stored only in OS keychain (`safeStorage`)
 *   - Strict HTML sanitization before Markdown conversion (strips <script>, <style>, <iframe>, event handlers)
 *   - Idempotent ingestion by RFC 5322 `Message-ID`
 */

import { ipcMain } from "electron";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { assertAllowedVault } from "./pathRegistry";
import { writeIngestedPayload } from "./webhookServer";

export interface ImapConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  allowSelfSignedLocalhost?: boolean;
}

export interface ParsedEmailMessage {
  messageId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  textBody: string;
  htmlBody?: string;
}

/**
 * Safely convert raw email HTML into clean Markdown while neutralizing
 * `<script>`, `<style>`, `<iframe>`, `javascript:`/`data:`/`vbscript:` URIs,
 * and inline HTML event handlers.
 */
export function emailHtmlToMarkdown(html: string): string {
  if (!html) return "";
  let s = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object\b[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*>/gi, "")
    .replace(/<head\b[\s\S]*?<\/head>/gi, "");

  // Convert links <a href=...>text</a> -> [text](url) (strictly http/https/mailto only)
  s = s.replace(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, dq: string | undefined, sq: string | undefined, uq: string | undefined, inner: string) => {
      const href = (dq ?? sq ?? uq ?? "").trim();
      const cleanText = inner.replace(/<[^>]+>/g, "").trim();
      const safeHref = /^(?:https?|mailto):/i.test(href) ? href : "";
      return safeHref ? `[${cleanText || safeHref}](${safeHref})` : cleanText;
    },
  );

  // Structural tags to Markdown
  s = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr|h[1-6])>/gi, "\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, "");

  // Decode named and numeric HTML entities
  s = s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    });

  return s
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Full RFC 5322 / MIME parser (via `mailparser`) supporting `base64`,
 * `quoted-printable`, international charsets, and nested `multipart/mixed` +
 * `multipart/alternative` messages from Gmail and Proton Mail Bridge.
 */
export async function parseMimeEmailBody(
  rawSource: Buffer | string,
): Promise<{ textBody: string; htmlBody?: string }> {
  try {
    const parsed = await simpleParser(rawSource, { skipHtmlToText: true });
    const html = typeof parsed.html === "string" ? parsed.html : undefined;
    const plain = typeof parsed.text === "string" ? parsed.text.trim() : "";
    const htmlMd = html ? emailHtmlToMarkdown(html) : "";

    const rawHeaderStr = (typeof rawSource === "string" ? rawSource : rawSource.toString("utf-8", 0, 2048));
    const isMixed = /content-type:\s*multipart\/mixed/i.test(rawHeaderStr);
    const isAlternative = /content-type:\s*multipart\/alternative/i.test(rawHeaderStr);

    let text = "";
    if (plain && htmlMd && isMixed && !isAlternative) {
      // Complementary parts in multipart/mixed (e.g. plain intro + HTML body): preserve both
      text = htmlMd.includes(plain) ? htmlMd : `${plain}\n\n${htmlMd}`;
    } else if (plain) {
      text = plain;
    } else if (htmlMd) {
      text = htmlMd;
    }
    return { textBody: text, htmlBody: html };
  } catch {
    return extractEmailBody(typeof rawSource === "string" ? rawSource : rawSource.toString("utf-8"));
  }
}

/** Lightweight synchronous fallback extractor for plain/single-level MIME messages. */
export function extractEmailBody(rawSource: string): { textBody: string; htmlBody?: string } {
  const sepIdx = rawSource.search(/\r?\n\r?\n/);
  if (sepIdx < 0) return { textBody: rawSource.trim() };
  const headers = rawSource.slice(0, sepIdx);
  const body = rawSource.slice(sepIdx).replace(/^\r?\n\r?\n/, "");

  const boundaryMatch = headers.match(/boundary=["']?([^"';\r\n]+)["']?/i);
  if (!boundaryMatch) {
    const isHtml = /content-type:\s*text\/html/i.test(headers);
    return isHtml ? { textBody: emailHtmlToMarkdown(body), htmlBody: body } : { textBody: body.trim() };
  }

  const boundary = boundaryMatch[1];
  const parts = body.split(`--${boundary}`);
  let plain = "";
  let html = "";

  for (const part of parts) {
    if (!part.trim() || part.trim() === "--") continue;
    const pSep = part.search(/\r?\n\r?\n/);
    if (pSep < 0) continue;
    const pHeaders = part.slice(0, pSep);
    const pBody = part.slice(pSep).replace(/^\r?\n\r?\n/, "").trim();
    if (/content-type:\s*text\/plain/i.test(pHeaders) && !plain) {
      plain = pBody;
    } else if (/content-type:\s*text\/html/i.test(pHeaders) && !html) {
      html = pBody;
    }
  }

  if (plain) return { textBody: plain, htmlBody: html || undefined };
  if (html) return { textBody: emailHtmlToMarkdown(html), htmlBody: html };
  return { textBody: body.trim() };
}

export async function ingestEmailMessage(
  vaultPath: string,
  msg: ParsedEmailMessage,
  providerLabel: string,
  targetFolder = "Mail",
) {
  const bodyText = msg.textBody || (msg.htmlBody ? emailHtmlToMarkdown(msg.htmlBody) : "");
  const headerBlock = [
    `**From:** ${msg.from}`,
    msg.to ? `**To:** ${msg.to}` : "",
    `**Date:** ${msg.date}`,
    "",
    "---",
    "",
    bodyText,
  ]
    .filter((l, idx) => l !== "" || idx >= 3)
    .join("\n");

  return writeIngestedPayload(
    vaultPath,
    {
      id: `mail-${msg.messageId.replace(/[<>]/g, "")}`,
      title: msg.subject || "(No Subject)",
      source: providerLabel,
      folder: targetFolder,
      createdAt: msg.date,
      tags: ["email", providerLabel.toLowerCase()],
      content: headerBlock,
    },
    providerLabel,
    targetFolder,
  );
}

function makeImapClient(cfg: ImapConfig): ImapFlow {
  const isLocalhost = cfg.host === "127.0.0.1" || cfg.host === "localhost";
  return new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.password },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    // Proton Mail Bridge uses a self-signed certificate on 127.0.0.1:1143
    tls: isLocalhost && cfg.allowSelfSignedLocalhost !== false
      ? { rejectUnauthorized: false }
      : undefined,
  });
}

export function registerMailHandlers() {
  ipcMain.handle("mail:test-connection", async (_event, args: ImapConfig) => {
    const client = makeImapClient(args);
    let connected = false;
    try {
      await client.connect();
      connected = true;
      const boxes = await client.list();
      return { ok: true, mailboxes: boxes.map((b) => b.path) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (connected) {
        await client.logout().catch(() => { /* ignore disconnect error */ });
      }
    }
  });

  ipcMain.handle("mail:sync-folder", async (_event, args: ImapConfig & {
    vault: string;
    mailbox: string;
    targetFolder?: string;
    limit?: number;
    providerLabel?: string;
  }) => {
    assertAllowedVault(args.vault);
    const client = makeImapClient(args);
    const limit = Math.max(1, Math.min(200, Number(args.limit) || 25));
    const providerLabel = args.providerLabel || (args.host === "127.0.0.1" ? "protonmail" : "gmail");
    const targetFolder = args.targetFolder || "Mail";

    let created = 0;
    let updated = 0;
    const notes: string[] = [];

    await client.connect();
    try {
      const lock = await client.getMailboxLock(args.mailbox || "INBOX");
      try {
        const total = client.mailbox && typeof client.mailbox === "object" ? client.mailbox.exists : 0;
        if (total === 0) return { synced: 0, created: 0, updated: 0, notes: [] };
        const startSeq = Math.max(1, total - limit + 1);
        for await (const msg of client.fetch(`${startSeq}:*`, { envelope: true, source: true })) {
          const env = msg.envelope;
          const { textBody, htmlBody } = msg.source
            ? await parseMimeEmailBody(msg.source)
            : { textBody: "", htmlBody: undefined };
          const from = env?.from?.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ") || "Unknown";
          const to = env?.to?.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ") || "";
          const date = env?.date ? new Date(env.date).toISOString() : new Date().toISOString();
          const messageId = env?.messageId || `uid-${msg.uid}`;

          const res = await ingestEmailMessage(
            args.vault,
            {
              messageId,
              subject: env?.subject || "(No Subject)",
              from,
              to,
              date,
              textBody,
              htmlBody,
            },
            providerLabel,
            targetFolder,
          );
          if (res.created) created++;
          else updated++;
          notes.push(res.relativePath);
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => { /* ignore */ });
    }

    return { synced: created + updated, created, updated, notes };
  });
}
