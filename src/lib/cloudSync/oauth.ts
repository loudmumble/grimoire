/**
 * OAuth 2.0 for the cloud providers, using the device authorization grant
 * (RFC 8628): the app shows a short code, the user approves it in any browser
 * (on this device or their phone), and the app polls for tokens.
 *
 * One flow for desktop, Android and iOS — no redirect URIs, custom URL schemes
 * or loopback servers to register — and it works for both providers:
 *   - Google: "TVs and Limited Input devices" OAuth client; the device flow
 *     permits the drive.file scope (files this app created).
 *   - Microsoft: any app registration with "Allow public client flows" on;
 *     Files.ReadWrite.AppFolder keeps access to the app's own folder.
 */

import { parseJson } from "./bytes";
import type { CloudProviderId, HttpFn, HttpResponse } from "./types";
import { HttpError } from "./types";

export interface OAuthClientConfig {
  clientId: string;
  /** Google only — device-flow clients are issued a (non-confidential) secret. */
  clientSecret?: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** ms since epoch */
  expiresAt: number;
}

export interface DeviceCodeChallenge {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  /** Seconds between polls. */
  interval: number;
  /** ms since epoch after which the code is dead. */
  expiresAt: number;
}

interface Endpoints {
  device: string;
  token: string;
  scope: string;
}

export const ENDPOINTS: Record<CloudProviderId, Endpoints> = {
  gdrive: {
    device: "https://oauth2.googleapis.com/device/code",
    token: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/drive.file",
  },
  onedrive: {
    device: "https://login.microsoftonline.com/common/oauth2/v2.0/devicecode",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "Files.ReadWrite.AppFolder offline_access",
  },
};

function form(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`)
    .join("&");
}

async function postForm(http: HttpFn, url: string, params: Record<string, string | undefined>): Promise<HttpResponse> {
  return http({
    method: "POST",
    url,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form(params),
  });
}

interface OAuthErrorBody {
  error?: string;
  error_description?: string;
}

function oauthError(res: HttpResponse, what: string): Error {
  let detail = "";
  try {
    const b = parseJson<OAuthErrorBody>(res.body);
    detail = b.error_description || b.error || "";
  } catch { /* not JSON */ }
  return new HttpError(res.status, `${what} failed (${res.status})${detail ? `: ${detail}` : ""}`);
}

export async function startDeviceFlow(
  http: HttpFn,
  provider: CloudProviderId,
  client: OAuthClientConfig,
): Promise<DeviceCodeChallenge> {
  if (!client.clientId) throw new Error("Enter a client ID first");
  const ep = ENDPOINTS[provider];
  const res = await postForm(http, ep.device, { client_id: client.clientId, scope: ep.scope });
  if (res.status !== 200) throw oauthError(res, "Starting sign-in");
  const b = parseJson<{
    device_code: string;
    user_code: string;
    verification_url?: string;
    verification_uri?: string;
    interval?: number;
    expires_in: number;
  }>(res.body);
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUrl: b.verification_url ?? b.verification_uri ?? "",
    interval: b.interval ?? 5,
    expiresAt: Date.now() + b.expires_in * 1000,
  };
}

interface TokenBody {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

function toTokens(b: TokenBody, previousRefresh = ""): OAuthTokens {
  return {
    accessToken: b.access_token,
    // Google omits refresh_token on refresh; Microsoft rotates it.
    refreshToken: b.refresh_token ?? previousRefresh,
    expiresAt: Date.now() + b.expires_in * 1000,
  };
}

export type PollResult =
  | { status: "pending"; interval: number }
  | { status: "done"; tokens: OAuthTokens };

/** One poll of the token endpoint. Callers wait `interval` seconds between polls. */
export async function pollDeviceFlow(
  http: HttpFn,
  provider: CloudProviderId,
  client: OAuthClientConfig,
  challenge: DeviceCodeChallenge,
): Promise<PollResult> {
  if (Date.now() > challenge.expiresAt) throw new Error("The sign-in code expired. Start again.");
  const res = await postForm(http, ENDPOINTS[provider].token, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    client_id: client.clientId,
    client_secret: client.clientSecret,
    device_code: challenge.deviceCode,
  });
  if (res.status === 200) {
    const b = parseJson<TokenBody>(res.body);
    if (!b.refresh_token) throw new Error("The provider didn't return a refresh token");
    return { status: "done", tokens: toTokens(b) };
  }
  let err = "";
  try { err = parseJson<OAuthErrorBody>(res.body).error ?? ""; } catch { /* ignore */ }
  if (err === "authorization_pending") return { status: "pending", interval: challenge.interval };
  if (err === "slow_down") return { status: "pending", interval: challenge.interval + 5 };
  if (err === "access_denied" || err === "authorization_declined") throw new Error("Sign-in was declined");
  if (err === "expired_token") throw new Error("The sign-in code expired. Start again.");
  throw oauthError(res, "Sign-in");
}

/** Poll until approved, declined, expired or aborted. */
export async function waitForDeviceFlow(
  http: HttpFn,
  provider: CloudProviderId,
  client: OAuthClientConfig,
  challenge: DeviceCodeChallenge,
  signal?: AbortSignal,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<OAuthTokens> {
  let interval = challenge.interval;
  for (;;) {
    await sleep(interval * 1000);
    if (signal?.aborted) throw new Error("Sign-in cancelled");
    const r = await pollDeviceFlow(http, provider, client, { ...challenge, interval });
    if (r.status === "done") return r.tokens;
    interval = r.interval;
  }
}

export async function refreshTokens(
  http: HttpFn,
  provider: CloudProviderId,
  client: OAuthClientConfig,
  refreshToken: string,
): Promise<OAuthTokens> {
  const res = await postForm(http, ENDPOINTS[provider].token, {
    grant_type: "refresh_token",
    client_id: client.clientId,
    client_secret: client.clientSecret,
    refresh_token: refreshToken,
    scope: provider === "onedrive" ? ENDPOINTS.onedrive.scope : undefined,
  });
  if (res.status !== 200) {
    const e = oauthError(res, "Refreshing the sign-in");
    if (res.status === 400 || res.status === 401) {
      e.message += ". Sign in to the provider again in Settings → Cloud sync.";
    }
    throw e;
  }
  return toTokens(parseJson<TokenBody>(res.body), refreshToken);
}

/**
 * Hands out a valid access token, refreshing a minute before expiry and
 * persisting rotated refresh tokens via `onRotate`.
 */
export class TokenSource {
  private tokens: OAuthTokens;
  private inflight: Promise<string> | null = null;

  constructor(
    private http: HttpFn,
    private provider: CloudProviderId,
    private client: OAuthClientConfig,
    refreshToken: string,
    private onRotate: (refreshToken: string) => void | Promise<void>,
  ) {
    this.tokens = { accessToken: "", refreshToken, expiresAt: 0 };
  }

  async get(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.tokens.accessToken && Date.now() < this.tokens.expiresAt - 60_000) {
      return this.tokens.accessToken;
    }
    if (!this.inflight) {
      this.inflight = (async () => {
        const prevRefresh = this.tokens.refreshToken;
        this.tokens = await refreshTokens(this.http, this.provider, this.client, prevRefresh);
        if (this.tokens.refreshToken !== prevRefresh) await this.onRotate(this.tokens.refreshToken);
        return this.tokens.accessToken;
      })().finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }
}
