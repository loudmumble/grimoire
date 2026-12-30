/**
 * Shared network & filesystem security guards for Electron main-process connectors
 * and loopback HTTP servers.
 */

import dns from "dns";
import fs from "fs";
import http from "http";
import https from "https";
import net from "net";
import path from "path";
import { Readable } from "stream";
import zlib from "zlib";

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const MAX_REDIRECTS = 5;
const CREDENTIAL_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

/**
 * Returns true only if the HTTP `Host` header targets loopback (`127.0.0.1`,
 * `localhost`, or `[::1]`, with optional port). Defends loopback HTTP servers
 * against browser DNS-rebinding attacks.
 */
export function isAllowedLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true; // non-browser HTTP clients may omit Host
  return LOOPBACK_HOST_RE.test(hostHeader.trim());
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/**
 * Parse a valid IPv6 literal into eight 16-bit numeric groups.
 * Handles `::` compression and trailing dotted-quad IPv4-mapped forms.
 */
function parseIpv6Groups(raw: string): number[] | null {
  const ip = raw.split("%")[0].toLowerCase();
  if (!ip) return null;

  let working = ip;
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.includes(".")) {
    const v4Part = working.slice(lastColon + 1);
    const m = v4Part.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (octets.some((o) => o > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];

  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

function isPrivateIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);
  if (!g) return true; // fail closed on unparseable IPv6

  // :: (unspecified) and ::1 (loopback)
  const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (allZeroPrefix && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;

  // ::ffff:0:0/96 (IPv4-mapped IPv6) — check embedded IPv4 address
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const a = (g[6] >> 8) & 0xff;
    const b = g[6] & 0xff;
    return isPrivateIpv4Octets(a, b);
  }

  // fc00::/7 (Unique Local Addresses)
  if ((g[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-Local Unicast: fe80..febf)
  if ((g[0] & 0xffc0) === 0xfe80) return true;

  // ff00::/8 (Multicast)
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Check whether an IPv4/IPv6 literal or hostname points to a private, loopback,
 * link-local, or cloud-metadata address (SSRF defense).
 */
export function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }

  const ipVer = net.isIP(h.split("%")[0]);
  if (ipVer === 4) {
    const octets = h.split(".").map(Number);
    return isPrivateIpv4Octets(octets[0], octets[1]);
  }
  if (ipVer === 6) {
    return isPrivateIpv6(h);
  }

  return false;
}

export interface ExternalUrlOptions {
  /** Allow `http://` and localhost (ONLY for automated tests with local mock servers). */
  allowLocalHttp?: boolean;
}

/**
 * Validate that an external connector URL uses HTTPS and does not target
 * localhost, private LAN subnets, or cloud metadata endpoints (SSRF defense).
 */
export function assertSafeExternalUrl(rawUrl: string, opts: ExternalUrlOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL format");
  }

  const proto = parsed.protocol.toLowerCase();
  if (opts.allowLocalHttp) {
    if (proto !== "https:" && proto !== "http:") {
      throw new Error("URL must use https:// or http://");
    }
    return parsed;
  }

  if (proto !== "https:") {
    throw new Error("External connector URL must use https://");
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error(`Blocked private/loopback host: ${parsed.hostname}`);
  }
  return parsed;
}

/**
 * Resolve DNS for `hostname`, reject if ANY returned IP is private/loopback/link-local,
 * and return the first validated IP + address family for pinned outbound connections.
 */
async function resolveAndValidateHost(
  hostname: string,
  allowLocalHttp: boolean,
): Promise<{ address: string; family: 4 | 6 }> {
  const bare = hostname.replace(/^\[|\]$/g, "");
  const ipVer = net.isIP(bare);
  if (ipVer === 4 || ipVer === 6) {
    if (!allowLocalHttp && isPrivateOrLocalHostname(bare)) {
      throw new Error(`Blocked private/loopback host: ${bare}`);
    }
    return { address: bare, family: ipVer };
  }

  const records = await dns.promises.lookup(bare, { all: true });
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for ${bare}`);
  }
  for (const rec of records) {
    if (!allowLocalHttp && isPrivateOrLocalHostname(rec.address)) {
      throw new Error(`Blocked private/loopback resolved IP (${rec.address}) for ${bare}`);
    }
  }
  const chosen = records[0];
  return { address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

function stripSensitiveHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!CREDENTIAL_HEADERS.has(k.toLowerCase())) {
      out[k] = v;
    }
  }
  return out;
}

function decodeContentStream(res: http.IncomingMessage, encodingHeader: string | undefined): Readable {
  const enc = (encodingHeader || "").trim().toLowerCase();
  if (!enc || enc === "identity") return res;
  if (enc === "gzip" || enc === "x-gzip") {
    const gunzip = zlib.createGunzip();
    res.pipe(gunzip);
    return gunzip;
  }
  if (enc === "deflate") {
    const inflate = zlib.createInflate();
    res.pipe(inflate);
    return inflate;
  }
  if (enc === "br") {
    const brotli = zlib.createBrotliDecompress();
    res.pipe(brotli);
    return brotli;
  }
  return res;
}

function pinnedNodeRequest(
  targetUrl: URL,
  pinned: { address: string; family: 4 | 6 },
  init: { method?: string; headers?: Record<string, string>; body?: string | Buffer; signal?: AbortSignal },
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === "https:";
    const mod = isHttps ? https : http;
    const bodyBuf = init.body !== undefined
      ? (Buffer.isBuffer(init.body) ? init.body : Buffer.from(init.body, "utf-8"))
      : undefined;
    const reqHeaders: Record<string, string> = { ...(init.headers ?? {}) };
    if (bodyBuf !== undefined && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-length")) {
      reqHeaders["Content-Length"] = String(bodyBuf.byteLength);
    }
    const req = mod.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: init.method ?? "GET",
        headers: reqHeaders,
        signal: init.signal,
        servername: isHttps && net.isIP(targetUrl.hostname) === 0 ? targetUrl.hostname : undefined,
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && (opts as { all?: boolean }).all) {
            (cb as unknown as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [
              { address: pinned.address, family: pinned.family },
            ]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        try {
          const status = res.statusCode ?? 500;
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) headers.append(k, item);
            } else if (v !== undefined) {
              headers.set(k, v);
            }
          }

          // Fetch spec null-body statuses: 101, 204, 205, 304
          const isNullBody = status === 101 || status === 204 || status === 205 || status === 304;
          let body: ReadableStream<Uint8Array> | null = null;
          if (isNullBody) {
            res.resume();
          } else {
            const rawEnc = typeof res.headers["content-encoding"] === "string"
              ? res.headers["content-encoding"]
              : undefined;
            const decoded = decodeContentStream(res, rawEnc);
            if (decoded !== res) {
              headers.delete("content-encoding");
              headers.delete("content-length");
            }
            body = Readable.toWeb(decoded) as unknown as ReadableStream<Uint8Array>;
          }

          resolve(new Response(body, { status, statusText: res.statusMessage ?? "", headers }));
        } catch (err) {
          res.destroy();
          reject(err);
        }
      },
    );
    req.on("error", reject);
    if (bodyBuf !== undefined) {
      req.end(bodyBuf);
    } else {
      req.end();
    }
  });
}

/**
 * Hardened outbound HTTP(S) fetch for external connectors (Calendar ICS, Plaud,
 * and Outbound Webhooks):
 *   1. Validates URL scheme and hostname via `assertSafeExternalUrl`.
 *   2. Resolves DNS and rejects private/loopback/link-local IPs, then pins the
 *      socket connection to the validated IP (preventing DNS rebinding / TOCTOU).
 *   3. Decodes gzip/deflate/br HTTP content streams transparently.
 *   4. Disables automatic redirects, manually validates every redirect hop, and
 *      permanently strips Authorization/Cookie headers on any cross-origin redirect.
 */
export async function safeExternalFetch(
  rawUrl: string,
  init: { method?: string; headers?: Record<string, string>; body?: string | Buffer; signal?: AbortSignal } = {},
  opts: { allowLocalHttp?: boolean; fetchFn?: typeof fetch } = {},
): Promise<Response> {
  const allowLocalHttp = Boolean(opts.allowLocalHttp);
  const useCustomFetch = Boolean(opts.fetchFn && opts.fetchFn !== fetch);
  let currentUrl = assertSafeExternalUrl(rawUrl, { allowLocalHttp });
  let currentHeaders = init.headers ? { ...init.headers } : undefined;
  let currentMethod = init.method ?? "GET";
  let currentBody = init.body;
  let credentialsStripped = false;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const hopInit = {
      ...init,
      method: currentMethod,
      body: currentBody,
      headers: credentialsStripped ? stripSensitiveHeaders(currentHeaders) : currentHeaders,
    };

    let res: Response;
    if (useCustomFetch && opts.fetchFn) {
      res = await opts.fetchFn(currentUrl.toString(), {
        method: hopInit.method,
        headers: hopInit.headers,
        body: hopInit.body !== undefined
          ? (Buffer.isBuffer(hopInit.body) ? new Uint8Array(hopInit.body) : hopInit.body)
          : undefined,
        signal: hopInit.signal,
        redirect: "manual",
      });
    } else {
      const pinned = await resolveAndValidateHost(currentUrl.hostname, allowLocalHttp);
      res = await pinnedNodeRequest(currentUrl, pinned, hopInit);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.("location");
      if (!location) return res;
      if (hop === MAX_REDIRECTS) {
        throw new Error(`Too many redirects (max ${MAX_REDIRECTS})`);
      }
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore cancel errors
      }
      const nextUrlStr = new URL(location, currentUrl).toString();
      const nextUrl = assertSafeExternalUrl(nextUrlStr, { allowLocalHttp });
      // Permanently strip credentials (Authorization/Cookie) on any origin change
      if (nextUrl.origin !== currentUrl.origin) {
        credentialsStripped = true;
        currentHeaders = stripSensitiveHeaders(currentHeaders);
      }
      // RFC 9110: 303 (and 301/302 for POST) switch to GET without body
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod.toUpperCase() === "POST")) {
        currentMethod = "GET";
        currentBody = undefined;
      }
      currentUrl = nextUrl;
      continue;
    }

    return res;
  }

  throw new Error(`Too many redirects (max ${MAX_REDIRECTS})`);
}

export function canonicalizeNearestExisting(targetPath: string): string {
  let probe = path.resolve(targetPath);
  const suffixParts: string[] = [];
  while (true) {
    if (fs.existsSync(probe)) {
      const real = fs.realpathSync(probe);
      return suffixParts.length > 0 ? path.join(real, ...suffixParts.reverse()) : real;
    }
    const parent = path.dirname(probe);
    if (parent === probe) return path.resolve(targetPath);
    suffixParts.push(path.basename(probe));
    probe = parent;
  }
}

/**
 * Resolve `relPath` inside `vaultRoot` and verify via `fs.realpathSync` that
 * neither the target nor any existing ancestor directory (nor any dangling
 * symlink target) escapes the canonical vault root.
 */
export function resolveCanonicalVaultPath(vaultRoot: string, relPath: string): string {
  const resolvedRoot = path.resolve(vaultRoot);
  const canonicalRoot = fs.existsSync(resolvedRoot) ? fs.realpathSync(resolvedRoot) : resolvedRoot;

  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const full = path.resolve(resolvedRoot, cleaned);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
    throw new Error("Path traversal blocked: path escapes vault root");
  }

  const canonicalFull = canonicalizeNearestExisting(full);
  if (canonicalFull !== canonicalRoot && !canonicalFull.startsWith(canonicalRoot + path.sep)) {
    throw new Error("Symlink escape blocked: path resolves outside vault root");
  }

  try {
    const lstat = fs.lstatSync(full);
    if (lstat.isSymbolicLink()) {
      const rawLink = fs.readlinkSync(full);
      const linkDirReal = canonicalizeNearestExisting(path.dirname(full));
      const resolvedTarget = path.isAbsolute(rawLink)
        ? canonicalizeNearestExisting(rawLink)
        : canonicalizeNearestExisting(path.resolve(linkDirReal, rawLink));
      if (resolvedTarget !== canonicalRoot && !resolvedTarget.startsWith(canonicalRoot + path.sep)) {
        throw new Error("Symlink escape blocked: symlink points outside vault root");
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Symlink escape blocked")) {
      throw err;
    }
  }

  return full;
}
