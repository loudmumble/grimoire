/**
 * aiClient — unified multi-provider streaming completion client.
 * Supports: Ollama, OpenAI, Anthropic, xAI (Grok), OpenAI-compatible (LM Studio, Groq, etc.), llama.cpp
 */

export type ProviderType = "ollama" | "openai" | "anthropic" | "xai" | "openai-compatible" | "llamacpp";

export interface ProviderConfig {
  type: ProviderType;
  baseUrl: string;   // Ollama: http://localhost:11434 | OpenAI-compat: custom | openai/anthropic/xai: their official URL
  apiKey: string;    // optional for local providers (Ollama / llama.cpp), required for cloud providers
}

export interface ModelTuningOptions {
  /** Sampling temperature (0.0 – 2.0; clamped to 0.0 – 1.0 for Anthropic). */
  temperature?: number;
  /** Context window size in tokens (Ollama `num_ctx`). */
  contextWindow?: number;
  /** Maximum output tokens (`max_tokens` for OpenAI/Anthropic/xAI/llama.cpp, `num_predict` for Ollama). */
  maxTokens?: number;
  /** Nucleus sampling threshold (0.0 – 1.0). */
  topP?: number;
  /** Repeat penalty (Ollama/llama.cpp `repeat_penalty`) or frequency penalty (OpenAI/xAI `frequency_penalty`). */
  repeatPenalty?: number;
  /** Deterministic seed integer (supported by Ollama, OpenAI, xAI, llama.cpp). */
  seed?: number;
  /** Optional default system prompt prepended/merged for this AI role. */
  systemPrompt?: string;
  /** Ollama `keep_alive` duration (e.g. "5m", "30m", "0", "-1"). */
  keepAlive?: string;
}

export interface AIRoleConfig {
  provider: ProviderConfig;
  model: string;
  tuning?: ModelTuningOptions;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  error?: string;
}

// ─── Default provider URLs ────────────────────────────────────────────────────

export const PROVIDER_DEFAULTS: Record<ProviderType, { baseUrl: string; label: string }> = {
  ollama:              { baseUrl: "http://localhost:11434", label: "Ollama (local)" },
  openai:              { baseUrl: "https://api.openai.com", label: "OpenAI" },
  anthropic:           { baseUrl: "https://api.anthropic.com", label: "Anthropic" },
  xai:                 { baseUrl: "https://api.x.ai", label: "xAI (Grok)" },
  "openai-compatible": { baseUrl: "http://localhost:1234", label: "OpenAI-compatible" },
  llamacpp:            { baseUrl: "http://localhost:11435", label: "llama.cpp (Local)" },
};

// ─── Default model suggestions per provider ───────────────────────────────────

export const MODEL_SUGGESTIONS: Record<ProviderType, { inline: string[]; agent: string[]; embed: string[]; transcribe: string[] }> = {
  ollama: {
    inline: ["llama3.2", "llama3.2:1b", "mistral", "gemma3", "phi4-mini"],
    agent:  ["llama3.2", "qwen2.5:32b", "qwen2.5:72b", "mixtral", "llama3.3:70b", "deepseek-r1"],
    embed:  ["nomic-embed-text", "nomic-embed-text-v2-moe", "mxbai-embed-large"],
    transcribe: [],
  },
  openai: {
    inline: ["gpt-4o-mini", "gpt-3.5-turbo"],
    agent:  ["gpt-4o", "gpt-4o-mini", "o1-mini", "o3-mini"],
    embed:  ["text-embedding-3-small", "text-embedding-3-large"],
    transcribe: ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"],
  },
  anthropic: {
    inline: ["claude-haiku-4-5-20251001"],
    agent:  ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5-20251001"],
    embed:  [],
    transcribe: [],
  },
  xai: {
    inline: ["grok-3-mini", "grok-2-latest"],
    agent:  ["grok-3", "grok-3-mini", "grok-2-latest"],
    embed:  [],
    transcribe: [],
  },
  "openai-compatible": {
    inline: ["local-model"],
    agent:  ["local-model"],
    embed:  ["local-embed"],
    transcribe: ["whisper-1", "Systran/faster-whisper-large-v3", "base.en"],
  },
  llamacpp: {
    inline: ["local-model"],
    agent:  ["local-model"],
    embed:  ["local-embed"],
    transcribe: ["whisper-1"],
  },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function normalizeBaseUrl(baseUrl: string, fallback?: string): string {
  const raw = (baseUrl || "").trim() || (fallback || "").trim();
  return raw.replace(/\/+$/, "");
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    h === "0:0:0:0:0:0:0:1" ||
    /^127(?:\.\d{1,3}){3}$/.test(h)
  );
}

/** True when `baseUrl` uses plain `http:` to a non-loopback host. */
export function isInsecureRemoteHttp(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Refuse to transmit an API key over plain HTTP to a non-loopback host.
 * Enforced before constructing authorization headers and before calling fetch.
 */
export function assertSafeKeyTransport(provider: ProviderConfig, baseUrl: string): void {
  if ((provider.apiKey || "").trim() && isInsecureRemoteHttp(baseUrl)) {
    throw new Error(
      "Refusing to send API key over insecure HTTP to a non-loopback host. Use HTTPS or a localhost URL.",
    );
  }
}

async function safeFetch(
  provider: ProviderConfig,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  assertSafeKeyTransport(provider, url);
  const hasKey = Boolean((provider.apiKey || "").trim());
  const res = await fetch(url, hasKey ? { ...init, redirect: "manual" } : init);
  if (hasKey && (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400))) {
    throw new Error("Refusing to follow HTTP redirect when sending API credentials.");
  }
  return res;
}

/**
 * Returns false for Anthropic models that reject temperature / top_p overrides
 * (such as `claude-opus-4-7` and Claude 5 family models like `claude-sonnet-5`).
 */
export function anthropicSupportsSampling(model: string): boolean {
  const m = (model || "").trim();
  if (!m) return true;
  if (/^claude-(?:sonnet|opus|haiku)-5(?:$|[-_.])/i.test(m)) return false;
  if (/^claude-opus-4-7(?:$|[-_.])/i.test(m)) return false;
  return true;
}

function usesMaxCompletionTokens(providerType: ProviderType, model: string): boolean {
  return providerType === "openai" && /^o\d(?:$|[-_.])/i.test((model || "").trim());
}

export function buildAuthHeaders(provider: ProviderConfig): Record<string, string> {
  const key = (provider.apiKey || "").trim();
  if (provider.type === "anthropic") {
    return {
      ...(key ? { "x-api-key": key } : {}),
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
  }
  return key ? { Authorization: `Bearer ${key}` } : {};
}

export function applySystemPrompt(
  messages: ChatMessage[],
  customSystemPrompt?: string,
): ChatMessage[] {
  const trimmed = (customSystemPrompt || "").trim();
  if (!trimmed) return messages;

  const firstSystemIdx = messages.findIndex((m) => m.role === "system");
  if (firstSystemIdx === -1) {
    return [{ role: "system", content: trimmed }, ...messages];
  }
  const existing = messages[firstSystemIdx].content.trim();
  if (existing === trimmed) return messages;
  const merged = existing ? `${trimmed}\n\n${existing}` : trimmed;
  return messages.map((m, i) => (i === firstSystemIdx ? { ...m, content: merged } : m));
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function buildOllamaOptions(tuning?: ModelTuningOptions): Record<string, number> | undefined {
  if (!tuning) return undefined;
  const options: Record<string, number> = {};
  if (isFiniteNumber(tuning.temperature)) options.temperature = tuning.temperature;
  if (isFiniteNumber(tuning.contextWindow) && tuning.contextWindow > 0) {
    options.num_ctx = Math.round(tuning.contextWindow);
  }
  if (isFiniteNumber(tuning.maxTokens) && tuning.maxTokens > 0) {
    options.num_predict = Math.round(tuning.maxTokens);
  }
  if (isFiniteNumber(tuning.topP)) options.top_p = tuning.topP;
  if (isFiniteNumber(tuning.repeatPenalty)) options.repeat_penalty = tuning.repeatPenalty;
  if (isFiniteNumber(tuning.seed)) options.seed = Math.trunc(tuning.seed);
  return Object.keys(options).length > 0 ? options : undefined;
}

export function buildChatRequestBody(
  config: AIRoleConfig,
  messages: ChatMessage[],
  opts: { stream?: boolean; format?: "json" } = {},
): Record<string, unknown> {
  const { provider, model, tuning } = config;
  const stream = opts.stream ?? true;
  const mergedMessages = applySystemPrompt(messages, tuning?.systemPrompt);

  if (provider.type === "ollama") {
    const options = buildOllamaOptions(tuning);
    const keepAlive = tuning?.keepAlive?.trim();
    return {
      model,
      messages: mergedMessages,
      stream,
      ...(opts.format ? { format: opts.format } : {}),
      ...(options ? { options } : {}),
      ...(keepAlive ? { keep_alive: keepAlive } : {}),
    };
  }

  if (provider.type === "anthropic") {
    const systemMsg = mergedMessages
      .filter((m) => m.role === "system")
      .map((m) => m.content.trim())
      .filter(Boolean)
      .join("\n\n");
    const humanMsgs = mergedMessages.filter((m) => m.role !== "system");
    const maxTokens = isFiniteNumber(tuning?.maxTokens) && tuning.maxTokens > 0
      ? Math.round(tuning.maxTokens)
      : 4096;

    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens,
      stream,
      ...(systemMsg ? { system: systemMsg } : {}),
      messages: humanMsgs,
    };

    // Some Anthropic models reject sampling overrides altogether; for models that
    // support them, avoid sending both temperature and top_p simultaneously.
    if (anthropicSupportsSampling(model)) {
      if (isFiniteNumber(tuning?.temperature)) {
        body.temperature = Math.min(1, Math.max(0, tuning.temperature));
      } else if (isFiniteNumber(tuning?.topP)) {
        body.top_p = Math.min(1, Math.max(0, tuning.topP));
      }
    }
    return body;
  }

  // OpenAI, xAI, OpenAI-compatible, llama.cpp
  const body: Record<string, unknown> = {
    model,
    messages: mergedMessages,
    stream,
  };
  if (isFiniteNumber(tuning?.temperature)) body.temperature = tuning.temperature;
  if (isFiniteNumber(tuning?.maxTokens) && tuning.maxTokens > 0) {
    const rounded = Math.round(tuning.maxTokens);
    if (usesMaxCompletionTokens(provider.type, model)) {
      body.max_completion_tokens = rounded;
    } else {
      body.max_tokens = rounded;
    }
  }
  if (isFiniteNumber(tuning?.topP)) body.top_p = tuning.topP;
  if (isFiniteNumber(tuning?.repeatPenalty)) {
    if (provider.type === "llamacpp") {
      body.repeat_penalty = tuning.repeatPenalty;
    } else {
      body.frequency_penalty = tuning.repeatPenalty;
    }
  }
  if (isFiniteNumber(tuning?.seed)) body.seed = Math.trunc(tuning.seed);
  return body;
}

async function extractHttpError(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        if (typeof parsed.error === "string" && parsed.error) return `${res.status}: ${parsed.error}`;
        if (typeof parsed.error === "object" && parsed.error?.message) return `${res.status}: ${parsed.error.message}`;
        if (parsed.message) return `${res.status}: ${parsed.message}`;
      } catch {
        // Not JSON; fall through
      }
      const snippet = text.slice(0, 120).trim();
      if (snippet) return `${res.status}: ${snippet}`;
    }
  } catch {
    // Ignore body read error
  }
  return `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
}

// ─── Connection test ──────────────────────────────────────────────────────────

export async function testConnectionDetailed(config: AIRoleConfig): Promise<ConnectionTestResult> {
  const { provider } = config;
  const baseUrl = normalizeBaseUrl(provider.baseUrl, PROVIDER_DEFAULTS[provider.type].baseUrl);
  try {
    assertSafeKeyTransport(provider, baseUrl);
    const authHeaders = buildAuthHeaders(provider);
    if (provider.type === "ollama") {
      const res = await safeFetch(provider, `${baseUrl}/api/tags`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      return res.ok ? { ok: true } : { ok: false, error: await extractHttpError(res) };
    }
    if (provider.type === "openai" || provider.type === "xai" || provider.type === "openai-compatible") {
      const res = await safeFetch(provider, `${baseUrl}/v1/models`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      return res.ok ? { ok: true } : { ok: false, error: await extractHttpError(res) };
    }
    if (provider.type === "llamacpp") {
      let res = await safeFetch(provider, `${baseUrl}/v1/models`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      if (res.status === 404) {
        res = await safeFetch(provider, `${baseUrl}/models`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(4000),
        });
      }
      return res.ok ? { ok: true } : { ok: false, error: await extractHttpError(res) };
    }
    if (provider.type === "anthropic") {
      const res = await safeFetch(provider, `${baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: config.model || "claude-haiku-4-5-20251001",
          max_tokens: 1,
          messages: [{ role: "user", content: "hi" }],
        }),
        signal: AbortSignal.timeout(5000),
      });
      return res.ok ? { ok: true } : { ok: false, error: await extractHttpError(res) };
    }
    return { ok: false, error: `Unsupported provider: ${provider.type}` };
  } catch (err) {
    console.warn("AI connection test failed:", err);
    return { ok: false, error: err instanceof Error ? err.message : "Connection failed" };
  }
}

export async function testConnection(config: AIRoleConfig): Promise<boolean> {
  const result = await testConnectionDetailed(config);
  return result.ok;
}

// ─── Model list fetch ─────────────────────────────────────────────────────────

export async function fetchModels(provider: ProviderConfig): Promise<string[]> {
  const baseUrl = normalizeBaseUrl(provider.baseUrl, PROVIDER_DEFAULTS[provider.type].baseUrl);
  try {
    assertSafeKeyTransport(provider, baseUrl);
    const authHeaders = buildAuthHeaders(provider);
    if (provider.type === "ollama") {
      const res = await safeFetch(provider, `${baseUrl}/api/tags`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { models?: { name: string }[] };
      return (data.models ?? []).map((m) => m.name).sort();
    }
    if (provider.type === "openai" || provider.type === "xai" || provider.type === "openai-compatible") {
      const res = await safeFetch(provider, `${baseUrl}/v1/models`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { data?: { id: string }[] };
      return (data.data ?? []).map((m) => m.id).sort();
    }
    if (provider.type === "anthropic") {
      if (!provider.apiKey.trim()) return [];
      const res = await safeFetch(provider, `${baseUrl}/v1/models`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { data?: { id: string }[] };
      return (data.data ?? []).map((m) => m.id).sort();
    }
    if (provider.type === "llamacpp") {
      let res = await safeFetch(provider, `${baseUrl}/v1/models`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) {
        res = await safeFetch(provider, `${baseUrl}/models`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(4000),
        });
      }
      if (!res.ok) return [];
      const data = (await res.json()) as { data?: { id: string }[] };
      return (data.data ?? []).map((m) => m.id).sort();
    }
    return [];
  } catch (err) {
    console.warn("Failed to fetch AI models:", err);
    return [];
  }
}

// ─── Unified streaming completion ─────────────────────────────────────────────

export async function* streamChat(
  config: AIRoleConfig,
  messages: ChatMessage[],
  signal?: AbortSignal
): AsyncGenerator<string> {
  const { type } = config.provider;

  if (type === "ollama") {
    yield* streamOllama(config, messages, signal);
  } else if (type === "llamacpp") {
    yield* streamOpenAICompat(config, messages, signal, "llama.cpp");
  } else if (type === "openai" || type === "xai" || type === "openai-compatible") {
    const label = type === "xai" ? "xAI" : "OpenAI";
    yield* streamOpenAICompat(config, messages, signal, label);
  } else if (type === "anthropic") {
    yield* streamAnthropic(config, messages, signal);
  }
}

// ─── SSE framing helper (handles both LF and CRLF across read boundaries) ────

function createSseSplitter() {
  let buf = "";
  let pendingCR = false;

  const append = (chunk: string): string[] => {
    let text = pendingCR ? `\r${chunk}` : chunk;
    pendingCR = false;
    if (text.endsWith("\r")) {
      pendingCR = true;
      text = text.slice(0, -1);
    }
    buf += text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const events = buf.split("\n\n");
    buf = events.pop() ?? "";
    return events;
  };

  const flush = (finalChunk = ""): string[] => {
    const text = pendingCR ? `\r${finalChunk}` : finalChunk;
    pendingCR = false;
    buf += text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const out = buf.trim() ? buf.split("\n\n") : [];
    buf = "";
    return out;
  };

  return { append, flush };
}

function* extractOpenAIDeltas(events: string[]): Generator<string> {
  for (const event of events) {
    const dataLines: string[] = [];
    for (const rawLine of event.split("\n")) {
      if (rawLine.startsWith("data:")) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const d = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
      const chunk = d.choices?.[0]?.delta?.content;
      if (chunk) yield chunk;
    } catch (err) {
      console.debug("Stream parse (partial chunk):", err);
    }
  }
}

// ─── Ollama streaming ─────────────────────────────────────────────────────────

async function* streamOllama(
  config: AIRoleConfig,
  messages: ChatMessage[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const baseUrl = normalizeBaseUrl(config.provider.baseUrl, PROVIDER_DEFAULTS.ollama.baseUrl);
  assertSafeKeyTransport(config.provider, baseUrl);
  const body = buildChatRequestBody(config, messages, { stream: true });
  const res = await safeFetch(config.provider, `${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(config.provider),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`Ollama error ${res.status}: ${res.statusText}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? ""; // keep incomplete line for next iteration
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const d = JSON.parse(line) as { message?: { content: string }; done?: boolean };
        if (d.message?.content) yield d.message.content;
        if (d.done) return;
      } catch (err) { console.debug("Ollama stream parse (partial chunk):", err); }
    }
  }
  // Flush remaining buffer
  buf += dec.decode();
  if (buf.trim()) {
    try {
      const d = JSON.parse(buf) as { message?: { content: string } };
      if (d.message?.content) yield d.message.content;
    } catch (err) { console.debug("Ollama stream flush:", err); }
  }
}

// ─── OpenAI / xAI / OpenAI-compatible / llama.cpp streaming ──────────────────

async function* streamOpenAICompat(
  config: AIRoleConfig,
  messages: ChatMessage[],
  signal: AbortSignal | undefined,
  providerLabel: string,
): AsyncGenerator<string> {
  const baseUrl = normalizeBaseUrl(config.provider.baseUrl, PROVIDER_DEFAULTS[config.provider.type].baseUrl);
  assertSafeKeyTransport(config.provider, baseUrl);
  const body = buildChatRequestBody(config, messages, { stream: true });
  const res = await safeFetch(config.provider, `${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(config.provider),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`${providerLabel} error ${res.status}: ${res.statusText}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const sse = createSseSplitter();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    yield* extractOpenAIDeltas(sse.append(dec.decode(value, { stream: true })));
  }
  // Flush remaining buffer after stream EOF
  yield* extractOpenAIDeltas(sse.flush(dec.decode()));
}

// ─── Anthropic streaming ──────────────────────────────────────────────────────

async function* streamAnthropic(
  config: AIRoleConfig,
  messages: ChatMessage[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const baseUrl = normalizeBaseUrl(config.provider.baseUrl, PROVIDER_DEFAULTS.anthropic.baseUrl);
  assertSafeKeyTransport(config.provider, baseUrl);
  const body = buildChatRequestBody(config, messages, { stream: true });

  const res = await safeFetch(config.provider, `${baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(config.provider),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`Anthropic error ${res.status}: ${res.statusText}`);

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const sse = createSseSplitter();

  function* parseEvents(events: string[]): Generator<string> {
    for (const part of events) {
      const lines = part.split("\n");
      const eventLine = lines.find((l) => l.startsWith("event:"));
      const dataLine = lines.find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      const eventType = eventLine?.slice(6).trim();
      if (eventType === "content_block_delta") {
        try {
          const d = JSON.parse(dataLine.slice(5).trim()) as {
            delta?: { type?: string; text?: string };
          };
          if (d.delta?.type === "text_delta" && d.delta.text) yield d.delta.text;
        } catch (err) { console.debug("Stream parse (partial chunk):", err); }
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    yield* parseEvents(sse.append(dec.decode(value, { stream: true })));
  }
  // Flush remaining buffer after stream EOF
  yield* parseEvents(sse.flush(dec.decode()));
}

// ─── Non-streaming completion (for structured JSON output like GrimoireQuery) ──

export async function completeJSON(
  config: AIRoleConfig,
  messages: ChatMessage[],
  signal?: AbortSignal
): Promise<string> {
  const { provider } = config;

  if (provider.type === "ollama") {
    const baseUrl = normalizeBaseUrl(provider.baseUrl, PROVIDER_DEFAULTS.ollama.baseUrl);
    assertSafeKeyTransport(provider, baseUrl);
    const body = buildChatRequestBody(config, messages, { stream: false, format: "json" });
    const res = await safeFetch(provider, `${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...buildAuthHeaders(provider),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw new Error(`Ollama error ${res.status}`);
    const data = (await res.json()) as { message?: { content: string } };
    return data.message?.content ?? "";
  }

  // For non-Ollama providers, use streaming and collect
  let text = "";
  for await (const chunk of streamChat(config, messages, signal)) {
    text += chunk;
  }
  return text;
}

// ─── Embedding ────────────────────────────────────────────────────────────────

export async function getEmbedding(config: AIRoleConfig, text: string): Promise<number[]> {
  const { provider, model, tuning } = config;
  const { type } = provider;
  const baseUrl = normalizeBaseUrl(provider.baseUrl, PROVIDER_DEFAULTS[type].baseUrl);
  assertSafeKeyTransport(provider, baseUrl);
  const authHeaders = buildAuthHeaders(provider);

  if (type === "ollama") {
    const options =
      isFiniteNumber(tuning?.contextWindow) && tuning.contextWindow > 0
        ? { num_ctx: Math.round(tuning.contextWindow) }
        : undefined;
    const keepAlive = tuning?.keepAlive?.trim();
    const res = await safeFetch(provider, `${baseUrl}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        model,
        input: text,
        ...(options ? { options } : {}),
        ...(keepAlive ? { keep_alive: keepAlive } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Ollama embed error ${res.status}`);
    const data = (await res.json()) as { embeddings?: number[][] };
    return data.embeddings?.[0] ?? [];
  }

  if (type === "openai" || type === "xai" || type === "openai-compatible") {
    const res = await safeFetch(provider, `${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
      },
      body: JSON.stringify({ model, input: text }),
    });
    if (!res.ok) throw new Error(`OpenAI embed error ${res.status}`);
    const data = (await res.json()) as { data?: { embedding: number[] }[] };
    return data.data?.[0]?.embedding ?? [];
  }

  if (type === "llamacpp") {
    // Try OpenAI-compatible /v1/embeddings first (with "input" field)
    let res = await safeFetch(provider, `${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ model: model || "default", input: text }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      // Fallback: /embedding with "content" field
      res = await safeFetch(provider, `${baseUrl}/embedding`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({ model: model || "default", content: text }),
        signal: AbortSignal.timeout(30000),
      });
    }
    if (!res.ok) throw new Error(`llama.cpp embed error ${res.status}`);
    const data = (await res.json()) as { embeddings?: number[][]; data?: { embedding: number[] }[] };
    return data.embeddings?.[0] ?? data.data?.[0]?.embedding ?? [];
  }

  throw new Error(`Provider ${type} does not support embeddings`);
}

/**
 * Transcribe audio via an OpenAI-compatible /audio/transcriptions endpoint.
 * Works with OpenAI (whisper-1) AND local servers that speak the same API
 * (whisper.cpp server mode, faster-whisper-server, etc.) — keeping
 * transcription local-first, consistent with the rest of the AI stack.
 */
function inferAudioMime(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
  switch (ext) {
    case ".wav": return "audio/wav";
    case ".m4a":
    case ".mp4": return "audio/mp4";
    case ".ogg": return "audio/ogg";
    case ".flac": return "audio/flac";
    case ".aac": return "audio/aac";
    case ".webm": return "audio/webm";
    case ".mp3":
    default: return "audio/mpeg";
  }
}

export async function transcribeAudio(
  config: AIRoleConfig,
  base64: string,
  filename: string,
  mimeType?: string,
): Promise<string> {
  const { provider, model } = config;
  const baseUrl = normalizeBaseUrl(provider.baseUrl, PROVIDER_DEFAULTS[provider.type].baseUrl);
  assertSafeKeyTransport(provider, baseUrl);

  // base64 → Blob (renderer is Chromium, so Blob/FormData/fetch are available).
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType ?? inferAudioMime(filename) }), filename);
  form.append("model", model || "whisper-1");

  const url = baseUrl.includes("/v1")
    ? `${baseUrl}/audio/transcriptions`
    : `${baseUrl}/v1/audio/transcriptions`;
  const headers = buildAuthHeaders(provider);

  const res = await safeFetch(provider, url, { method: "POST", headers, body: form });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`Transcription failed (${res.status}): ${detail}`);
  }
  const data = (await res.json()) as { text?: string };
  return data.text ?? "";
}
