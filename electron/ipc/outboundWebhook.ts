/**
 * Outbound Webhook Dispatcher (Grimoire -> Slack / Discord / Microsoft Teams /
 * Zapier / Make / n8n / Custom HTTPS Webhooks).
 *
 * Runs in Electron's main process so:
 *   - Webhook URLs (often containing embedded secrets) and Authorization
 *     headers never touch browser CORS or renderer localStorage.
 *   - Every request goes through `safeExternalFetch` (HTTPS-only, SSRF block
 *     on localhost/LAN/cloud-metadata IPs, safe redirects, 15s timeout).
 *   - Secret redaction (`redactSecrets`) runs before transmission by default.
 */

import { ipcMain } from "electron";
import { safeExternalFetch } from "./urlGuard";
import {
  buildOutboundWebhookPayload,
  extractNoteShareData,
  type OutboundPayloadMode,
  type OutboundWebhookFormat,
  type ResolvedOutboundFormat,
} from "./automationPayloads";

export interface OutboundWebhookSendOptions {
  url: string;
  format?: OutboundWebhookFormat;
  mode?: OutboundPayloadMode;
  title: string;
  notePath: string;
  content: string;
  vaultName?: string;
  authHeader?: string;
  redactSecrets?: boolean;
  /** Test-only override for local mock HTTP servers. Never accepted over IPC. */
  allowLocalHttp?: boolean;
  fetchFn?: typeof fetch;
}

export interface OutboundWebhookSendResult {
  ok: boolean;
  status: number;
  format: ResolvedOutboundFormat;
  redactedCount: number;
  responseSnippet?: string;
  error?: string;
}

export async function sendOutboundWebhook(
  opts: OutboundWebhookSendOptions,
): Promise<OutboundWebhookSendResult> {
  const url = (opts.url ?? "").trim();
  if (!url) {
    throw new Error("Webhook URL is required");
  }

  const data = extractNoteShareData(opts.content ?? "", opts.title ?? "", opts.notePath ?? "");
  const payload = buildOutboundWebhookPayload({
    url,
    format: opts.format ?? "auto",
    mode: opts.mode ?? "summary",
    data,
    vaultName: opts.vaultName ?? "",
    redact: opts.redactSecrets !== false,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    Accept: "application/json, text/plain, */*",
    "User-Agent": "Grimoire-Webhook/1.0",
  };
  const auth = (opts.authHeader ?? "").trim();
  if (auth) {
    headers.Authorization = auth;
  }

  const res = await safeExternalFetch(
    url,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload.body),
      signal: AbortSignal.timeout(15_000),
    },
    {
      allowLocalHttp: Boolean(opts.allowLocalHttp),
      fetchFn: opts.fetchFn,
    },
  );

  let snippet = "";
  try {
    snippet = (await res.text()).trim().slice(0, 200);
  } catch {
    // ignore unreadable response body
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      format: payload.format,
      redactedCount: payload.redactedCount,
      responseSnippet: snippet || undefined,
      error: `HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`,
    };
  }

  return {
    ok: true,
    status: res.status,
    format: payload.format,
    redactedCount: payload.redactedCount,
    responseSnippet: snippet || undefined,
  };
}

export function registerOutboundWebhookHandlers() {
  ipcMain.handle(
    "webhook:send-outbound",
    async (
      _event,
      args: {
        url: string;
        format?: OutboundWebhookFormat;
        mode?: OutboundPayloadMode;
        title: string;
        notePath: string;
        content: string;
        vaultName?: string;
        authHeader?: string;
        redactSecrets?: boolean;
      },
    ): Promise<OutboundWebhookSendResult> => {
      return sendOutboundWebhook({
        url: args.url,
        format: args.format,
        mode: args.mode,
        title: args.title,
        notePath: args.notePath,
        content: args.content,
        vaultName: args.vaultName,
        authHeader: args.authHeader,
        redactSecrets: args.redactSecrets,
        // Never allowLocalHttp from renderer IPC
        allowLocalHttp: false,
      });
    },
  );
}
