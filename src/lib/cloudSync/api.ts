/**
 * Authorized JSON/bytes requests with retry for the provider REST APIs:
 * 401 → refresh the access token once; 429/5xx → back off (Retry-After aware).
 */

import { fromUtf8, parseJson } from "./bytes";
import type { HttpFn, HttpRequest, HttpResponse } from "./types";
import { HttpError } from "./types";

export interface TokenProvider {
  get(forceRefresh?: boolean): Promise<string>;
}

export interface ApiClientOptions {
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class ApiClient {
  private maxRetries: number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private http: HttpFn, private tokens: TokenProvider, opts: ApiClientOptions = {}) {
    this.maxRetries = opts.maxRetries ?? 4;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Request without the Authorization header (pre-authenticated URLs). */
  async raw(req: HttpRequest): Promise<HttpResponse> {
    return this.withRetry(req, false);
  }

  async request(req: HttpRequest): Promise<HttpResponse> {
    return this.withRetry(req, true);
  }

  async json<T>(req: HttpRequest): Promise<T> {
    const res = await this.request({ ...req, headers: { Accept: "application/json", ...req.headers } });
    return parseJson<T>(res.body);
  }

  private async withRetry(req: HttpRequest, auth: boolean): Promise<HttpResponse> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const headers = { ...req.headers };
      if (auth) headers.Authorization = `Bearer ${await this.tokens.get()}`;
      const res = await this.http({ ...req, headers });
      if (res.status >= 200 && res.status < 300) return res;
      if (res.status === 401 && auth && !refreshed) {
        refreshed = true;
        await this.tokens.get(true);
        continue;
      }
      const retryable = res.status === 429 || res.status === 500 || res.status === 502 ||
        res.status === 503 || res.status === 504 ||
        // Drive signals rate limits as 403 with a rateLimitExceeded reason.
        (res.status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(fromUtf8(res.body)));
      if (retryable && attempt < this.maxRetries) {
        const after = Number(res.headers["retry-after"]);
        const wait = Number.isFinite(after) && after > 0
          ? Math.min(after, 120) * 1000
          : Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 500);
        await this.sleep(wait);
        continue;
      }
      throw toHttpError(req, res);
    }
  }
}

export function toHttpError(req: HttpRequest, res: HttpResponse): HttpError {
  let detail = "";
  const text = fromUtf8(res.body);
  try {
    const b = JSON.parse(text) as { error?: { message?: string } | string; error_description?: string };
    detail = typeof b.error === "string" ? (b.error_description ?? b.error) : (b.error?.message ?? "");
  } catch {
    detail = text.slice(0, 200);
  }
  const where = req.url.replace(/\?.*$/, "");
  return new HttpError(res.status, `${req.method} ${where} → ${res.status}${detail ? `: ${detail}` : ""}`, text);
}
