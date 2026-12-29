/**
 * secretRedactor.ts — Secret masking and exfiltration pattern detection
 * (ported from loudmumble/vibe's secret-redactor.ts & security/mcp-defense.ts).
 *
 * Pure TypeScript (zero Node/Electron imports) so renderer, Electron main,
 * MCP stdio server, and mobile all share the exact same redaction engine.
 */

export interface RedactOptions {
  /** Force redaction even when global redaction is toggled off. */
  force?: boolean;
  /** Additional literal secret values (e.g. configured provider API keys) to mask. */
  extraSecrets?: readonly string[];
}

interface SecretPattern {
  name: string;
  regex: RegExp;
  replace: (...args: string[]) => string;
}

const SECRET_PATTERNS: readonly SecretPattern[] = [
  // PEM private key blocks (multi-line)
  {
    name: "pem_private_key",
    regex: /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g,
    replace: (_m, kind) => `-----BEGIN ${kind}-----\n[REDACTED]\n-----END ${kind}-----`,
  },
  // Anthropic keys (sk-ant-...)
  {
    name: "anthropic_key",
    regex: /\bsk-ant-(?:api\d+-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: () => "sk-ant-***[REDACTED]",
  },
  // OpenAI project/service/legacy keys (sk-proj-..., sk-svcacct-..., sk-...)
  {
    name: "openai_key",
    regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{24,}\b/g,
    replace: (m) => `${m.slice(0, m.startsWith("sk-proj-") ? 8 : 3)}***[REDACTED]`,
  },
  // xAI keys (xai-...)
  {
    name: "xai_key",
    regex: /\bxai-[A-Za-z0-9_-]{24,}\b/g,
    replace: () => "xai-***[REDACTED]",
  },
  // GitHub tokens (classic + fine-grained)
  {
    name: "github_token",
    regex: /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
    replace: (m) => `${m.slice(0, m.startsWith("github_pat_") ? 11 : 4)}***[REDACTED]`,
  },
  // AWS access key IDs
  {
    name: "aws_access_key",
    regex: /\b((?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16})\b/g,
    replace: (m) => `${m.slice(0, 4)}***[REDACTED]`,
  },
  // Google API keys
  {
    name: "google_api_key",
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replace: () => "AIza***[REDACTED]",
  },
  // Slack tokens
  {
    name: "slack_token",
    regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
    replace: (m) => `${m.slice(0, 5)}***[REDACTED]`,
  },
  // Stripe live/test secret keys
  {
    name: "stripe_key",
    regex: /\b(sk|rk)_(live|test)_[0-9A-Za-z]{20,}\b/g,
    replace: (_m, prefix, env) => `${prefix}_${env}_***[REDACTED]`,
  },
  // Hugging Face tokens
  {
    name: "hf_token",
    regex: /\bhf_[A-Za-z0-9]{24,}\b/g,
    replace: () => "hf_***[REDACTED]",
  },
  // OpenRouter keys
  {
    name: "openrouter_key",
    regex: /\bsk-or-v1-[0-9a-fA-F]{32,}\b/g,
    replace: () => "sk-or-v1-***[REDACTED]",
  },
  // JWTs
  {
    name: "jwt_token",
    regex: /\bey[A-Za-z0-9_-]{20,}\.ey[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g,
    replace: () => "eyJ***[REDACTED_JWT]",
  },
  // Database / service connection strings with embedded password
  {
    name: "connection_string",
    regex: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|ftp|sftp):\/\/[^:/\s@]+:)([^@\s]+)(@[^\s'"]+)/gi,
    replace: (_m, prefix, _pass, suffix) => `${prefix}***[REDACTED]${suffix}`,
  },
  // Authorization: Bearer / Basic / Token headers
  {
    name: "auth_header",
    regex: /((?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token)\s+)([A-Za-z0-9._~+/=-]+)/gi,
    replace: (_m, prefix) => `${prefix}***[REDACTED]`,
  },
  // Explicit quoted env / JSON secret assignments
  {
    name: "env_secret_assignment_quoted",
    regex: /((?:^|(?<=[\s{,([;?&]))["']?(?!(?:max|min|bos|eos|pad|unk|cls|sep|mask|stop)[_-]?tokens?["']?\s*[:=])[A-Za-z0-9_-]*?(?:api[_-]?key|secret[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|password|passwd|secret|token)["']?\s*[:=]\s*)(?:"((?:\\.|[^"\\]){8,})"|'((?:\\.|[^'\\]){8,})')/gi,
    replace: (_m, prefix, dqVal) => {
      const q = dqVal !== undefined ? '"' : "'";
      return `${prefix}${q}***[REDACTED]${q}`;
    },
  },
  // Explicit unquoted env secret assignments
  {
    name: "env_secret_assignment",
    regex: /((?:^|(?<=[\s{,([;?&]))["']?(?!(?:max|min|bos|eos|pad|unk|cls|sep|mask|stop)[_-]?tokens?["']?\s*[:=])[A-Za-z0-9_-]*?(?:api[_-]?key|secret[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|password|passwd|secret|token)["']?\s*[:=]\s*)([^\s"'`,}]{8,})/gi,
    replace: (_m, prefix) => `${prefix}***[REDACTED]`,
  },
];

const MIN_HINT_SECRET_LENGTH = 16;

const SENSITIVE_OBJECT_KEY_RE =
  /(?:^|[_-])(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|authorization|proxy[_-]?authorization|credential|private[_-]?key|access[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|auth[_-]?token|cookie)$/i;

let globalRedactionEnabled = true;
const registeredRuntimeSecrets = new Set<string>();
let cachedSortedRuntimeSecrets: Array<[string, string]> = [];

function formatLiteralMask(secret: string): string {
  const hint = secret.length >= MIN_HINT_SECRET_LENGTH ? secret.slice(0, 4) : "";
  return `${hint}***[REDACTED]`;
}

function rebuildRuntimeSecretCache(): void {
  cachedSortedRuntimeSecrets = [...registeredRuntimeSecrets]
    .sort((a, b) => b.length - a.length)
    .map((s) => [s, formatLiteralMask(s)]);
}

export function setSecretRedactionEnabled(enabled: boolean): void {
  globalRedactionEnabled = Boolean(enabled);
}

export function isSecretRedactionEnabled(): boolean {
  return globalRedactionEnabled;
}

/**
 * Register live runtime secret strings (e.g. configured provider API keys,
 * Agent Bridge bearer token) so exact occurrences are always masked.
 * Ignores short strings (< 12 chars) to prevent false positives.
 */
export function setRuntimeSecretValues(secrets: Iterable<string | null | undefined>): void {
  registeredRuntimeSecrets.clear();
  addRuntimeSecretValues(secrets);
}

export function addRuntimeSecretValues(secrets: Iterable<string | null | undefined>): void {
  let changed = false;
  for (const s of secrets) {
    if (typeof s === "string") {
      const trimmed = s.trim();
      if (trimmed.length >= 12 && !registeredRuntimeSecrets.has(trimmed)) {
        registeredRuntimeSecrets.add(trimmed);
        changed = true;
      }
    }
  }
  if (changed || cachedSortedRuntimeSecrets.length !== registeredRuntimeSecrets.size) {
    rebuildRuntimeSecretCache();
  }
}

function maskOpaqueSecret(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return val;
  if (/^(?:.{4})?\*\*\*\[REDACTED\]$/.test(trimmed)) return val;
  const hint = trimmed.length >= MIN_HINT_SECRET_LENGTH ? trimmed.slice(0, 4) : "";
  return `${hint}***[REDACTED]`;
}

/**
 * Redact known secret patterns and registered runtime secrets from `text`.
 * Idempotent.
 */
export function redactSecrets(text: string, options: RedactOptions = {}): string {
  if (!text || typeof text !== "string") return text;
  if (!options.force && !globalRedactionEnabled) return text;

  let out = text;

  if (!options.extraSecrets || options.extraSecrets.length === 0) {
    for (let i = 0; i < cachedSortedRuntimeSecrets.length; i++) {
      const [secret, masked] = cachedSortedRuntimeSecrets[i];
      if (out.includes(secret)) {
        out = out.split(secret).join(masked);
      }
    }
  } else {
    const literals = new Set<string>(registeredRuntimeSecrets);
    for (const s of options.extraSecrets) {
      if (typeof s === "string" && s.trim().length >= 12) {
        literals.add(s.trim());
      }
    }
    if (literals.size > 0) {
      const sorted = [...literals].sort((a, b) => b.length - a.length);
      for (const secret of sorted) {
        if (out.includes(secret)) {
          out = out.split(secret).join(formatLiteralMask(secret));
        }
      }
    }
  }

  for (const pat of SECRET_PATTERNS) {
    pat.regex.lastIndex = 0;
    out = out.replace(pat.regex, pat.replace);
  }

  return out;
}

/**
 * Recursively redact strings inside a plain object/array without mutating input.
 */
export function redactSecretsInValue<T>(value: T, options: RedactOptions = {}): T {
  if (!options.force && !globalRedactionEnabled) return value;
  if (typeof value === "string") {
    return redactSecrets(value, options) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretsInValue(item, options)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_OBJECT_KEY_RE.test(k)) {
        if (typeof v === "string") {
          copy[k] = maskOpaqueSecret(v);
        } else if (Array.isArray(v)) {
          copy[k] = v.map((item) =>
            typeof item === "string" ? maskOpaqueSecret(item) : redactSecretsInValue(item, options),
          );
        } else {
          copy[k] = redactSecretsInValue(v, options);
        }
      } else {
        copy[k] = redactSecretsInValue(v, options);
      }
    }
    return copy as T;
  }
  return value;
}

/**
 * Detect genuine large base64 payloads while ignoring Unix filesystem paths
 * and URL path tails (ported from loudmumble/vibe's MCPDefense).
 */
export function hasLargeBase64Blob(text: string): boolean {
  const base64Re = /(?:^|[\s"'=:])([a-zA-Z0-9+/]{100,}={0,2})(?=[\s"']|$)/g;
  let match: RegExpExecArray | null;
  while ((match = base64Re.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate.startsWith("/")) continue;
    const slashSegments = candidate.split("/");
    if (slashSegments.length >= 4 && slashSegments.every((seg) => seg.length > 0 && seg.length <= 40)) {
      continue;
    }
    const prefixWindow = text.slice(Math.max(0, match.index - 16), match.index + 2);
    if (/https?:\/\//i.test(prefixWindow)) continue;
    return true;
  }
  return false;
}

/**
 * Detect potential secret / exfiltration patterns in a payload without mutating it.
 */
export function detectExfilPatterns(data: unknown): string[] {
  const text = typeof data === "string" ? data : JSON.stringify(data ?? "");
  if (!text) return [];
  const detections: string[] = [];

  if (hasLargeBase64Blob(text)) {
    detections.push("large_base64_blob");
  }

  for (const pat of SECRET_PATTERNS) {
    pat.regex.lastIndex = 0;
    if (pat.regex.test(text)) {
      detections.push(pat.name);
    }
  }

  return detections;
}
