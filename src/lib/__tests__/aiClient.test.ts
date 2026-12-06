import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  normalizeBaseUrl,
  isInsecureRemoteHttp,
  anthropicSupportsSampling,
  buildAuthHeaders,
  applySystemPrompt,
  buildOllamaOptions,
  buildChatRequestBody,
  testConnection,
  testConnectionDetailed,
  fetchModels,
  streamChat,
  completeJSON,
  getEmbedding,
  transcribeAudio,
  type AIRoleConfig,
  type ChatMessage,
} from "../aiClient";

function makeStreamResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, { status });
}

describe("aiClient helpers", () => {
  it("normalizes base URLs by trimming whitespace and trailing slashes", () => {
    expect(normalizeBaseUrl("http://localhost:11434///")).toBe("http://localhost:11434");
    expect(normalizeBaseUrl("  https://api.x.ai/  ")).toBe("https://api.x.ai");
    expect(normalizeBaseUrl("", "https://api.openai.com/")).toBe("https://api.openai.com");
  });

  it("builds auth headers for all providers including local providers with optional API key", () => {
    expect(buildAuthHeaders({ type: "ollama", baseUrl: "", apiKey: "" })).toEqual({});
    expect(buildAuthHeaders({ type: "ollama", baseUrl: "", apiKey: "  local-secret  " })).toEqual({
      Authorization: "Bearer local-secret",
    });
    expect(buildAuthHeaders({ type: "llamacpp", baseUrl: "", apiKey: "llama-key" })).toEqual({
      Authorization: "Bearer llama-key",
    });
    expect(buildAuthHeaders({ type: "xai", baseUrl: "", apiKey: "xai-123" })).toEqual({
      Authorization: "Bearer xai-123",
    });
    expect(buildAuthHeaders({ type: "anthropic", baseUrl: "", apiKey: "sk-ant-123" })).toEqual({
      "x-api-key": "sk-ant-123",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    });
  });

  it("prepends or merges custom system prompts without duplication", () => {
    const userOnly: ChatMessage[] = [{ role: "user", content: "Hello" }];
    expect(applySystemPrompt(userOnly, "Be concise.")).toEqual([
      { role: "system", content: "Be concise." },
      { role: "user", content: "Hello" },
    ]);

    const withSystem: ChatMessage[] = [
      { role: "system", content: "Note context." },
      { role: "user", content: "Summarize" },
    ];
    expect(applySystemPrompt(withSystem, "Be concise.")).toEqual([
      { role: "system", content: "Be concise.\n\nNote context." },
      { role: "user", content: "Summarize" },
    ]);

    expect(applySystemPrompt(withSystem, "Note context.")).toEqual(withSystem);
    expect(applySystemPrompt(userOnly, "   ")).toBe(userOnly);
  });

  it("builds Ollama options only for defined finite tuning fields", () => {
    expect(buildOllamaOptions(undefined)).toBeUndefined();
    expect(buildOllamaOptions({})).toBeUndefined();
    expect(
      buildOllamaOptions({
        temperature: 0.4,
        contextWindow: 32768,
        maxTokens: 2048,
        topP: 0.9,
        repeatPenalty: 1.15,
        seed: 42.9,
      }),
    ).toEqual({
      temperature: 0.4,
      num_ctx: 32768,
      num_predict: 2048,
      top_p: 0.9,
      repeat_penalty: 1.15,
      seed: 42,
    });
  });
});

describe("buildChatRequestBody", () => {
  const baseMessages: ChatMessage[] = [{ role: "user", content: "Hi" }];

  it("maps Ollama tuning options and keep_alive", () => {
    const cfg: AIRoleConfig = {
      provider: { type: "ollama", baseUrl: "http://localhost:11434", apiKey: "" },
      model: "llama3.2",
      tuning: {
        temperature: 0.3,
        contextWindow: 16384,
        maxTokens: 1024,
        topP: 0.85,
        repeatPenalty: 1.1,
        seed: 7,
        keepAlive: "30m",
        systemPrompt: "Always answer in bullet points.",
      },
    };
    const body = buildChatRequestBody(cfg, baseMessages, { stream: false, format: "json" });
    expect(body).toEqual({
      model: "llama3.2",
      messages: [
        { role: "system", content: "Always answer in bullet points." },
        { role: "user", content: "Hi" },
      ],
      stream: false,
      format: "json",
      options: {
        temperature: 0.3,
        num_ctx: 16384,
        num_predict: 1024,
        top_p: 0.85,
        repeat_penalty: 1.1,
        seed: 7,
      },
      keep_alive: "30m",
    });
  });

  it("maps OpenAI and xAI tuning options with frequency_penalty", () => {
    const cfg: AIRoleConfig = {
      provider: { type: "xai", baseUrl: "https://api.x.ai", apiKey: "xai-key" },
      model: "grok-3",
      tuning: {
        temperature: 0.8,
        maxTokens: 4096,
        topP: 0.95,
        repeatPenalty: 0.2,
        seed: 99,
      },
    };
    const body = buildChatRequestBody(cfg, baseMessages);
    expect(body).toEqual({
      model: "grok-3",
      messages: baseMessages,
      stream: true,
      temperature: 0.8,
      max_tokens: 4096,
      top_p: 0.95,
      frequency_penalty: 0.2,
      seed: 99,
    });
  });

  it("maps llama.cpp repeatPenalty to repeat_penalty", () => {
    const cfg: AIRoleConfig = {
      provider: { type: "llamacpp", baseUrl: "http://localhost:11435", apiKey: "" },
      model: "local-model",
      tuning: {
        temperature: 0.5,
        maxTokens: 2048,
        repeatPenalty: 1.2,
      },
    };
    const body = buildChatRequestBody(cfg, baseMessages);
    expect(body.repeat_penalty).toBe(1.2);
    expect(body.frequency_penalty).toBeUndefined();
    expect(body.temperature).toBe(0.5);
    expect(body.max_tokens).toBe(2048);
  });

  it("clamps Anthropic temperature to [0, 1], omits conflicting top_p, and merges system prompt", () => {
    const cfg: AIRoleConfig = {
      provider: { type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-1" },
      model: "claude-sonnet-4-6",
      tuning: {
        temperature: 1.7,
        topP: 0.9,
        maxTokens: 8192,
        systemPrompt: "Global rule.",
      },
    };
    const body = buildChatRequestBody(cfg, [
      { role: "system", content: "Task rule." },
      { role: "user", content: "Go" },
    ]);
    expect(body).toEqual({
      model: "claude-sonnet-4-6",
      max_tokens: 8192,
      stream: true,
      system: "Global rule.\n\nTask rule.",
      messages: [{ role: "user", content: "Go" }],
      temperature: 1,
    });
    expect(body.top_p).toBeUndefined();

    // When temperature is unset, top_p is sent instead
    const topPBody = buildChatRequestBody(
      { ...cfg, tuning: { topP: 0.8 } },
      baseMessages,
    );
    expect(topPBody.top_p).toBe(0.8);
    expect(topPBody.temperature).toBeUndefined();
    expect(topPBody.max_tokens).toBe(4096);
  });
});

describe("aiClient network calls", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("supports xAI in testConnection, fetchModels, and streamChat", async () => {
    const cfg: AIRoleConfig = {
      provider: { type: "xai", baseUrl: "https://api.x.ai/", apiKey: "xai-secret" },
      model: "grok-3",
      tuning: { temperature: 0.6, maxTokens: 1024 },
    };

    // testConnection
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    expect(await testConnection(cfg)).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.x.ai/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer xai-secret" },
      }),
    );

    // fetchModels
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: "grok-3" }, { id: "grok-2-latest" }] }), { status: 200 }),
    );
    expect(await fetchModels(cfg.provider)).toEqual(["grok-2-latest", "grok-3"]);

    // streamChat
    fetchMock.mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Grok"}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    let out = "";
    for await (const chunk of streamChat(cfg, [{ role: "user", content: "Hi" }])) {
      out += chunk;
    }
    expect(out).toBe("Hello Grok");
    const [, init] = fetchMock.mock.calls[2];
    expect(fetchMock.mock.calls[2][0]).toBe("https://api.x.ai/v1/chat/completions");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer xai-secret",
    });
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "grok-3",
      temperature: 0.6,
      max_tokens: 1024,
      stream: true,
    });
  });

  it("returns detailed HTTP error messages from testConnectionDetailed", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 }),
    );
    const res = await testConnectionDetailed({
      provider: { type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "bad-key" },
      model: "claude-haiku-4-5-20251001",
    });
    expect(res).toEqual({ ok: false, error: "401: Invalid API key" });
  });

  it("sends API key and tuning options for Ollama over HTTPS in streamChat, completeJSON, and getEmbedding", async () => {
    const cfg: AIRoleConfig = {
      provider: { type: "ollama", baseUrl: "https://ollama.local:11434/", apiKey: "proxy-token" },
      model: "llama3.2",
      tuning: { temperature: 0.2, contextWindow: 32768, keepAlive: "15m" },
    };

    // streamChat
    fetchMock.mockResolvedValueOnce(
      makeStreamResponse([
        '{"message":{"content":"Hi"},"done":false}\n',
        '{"message":{"content":"!"},"done":true}\n',
      ]),
    );
    let streamed = "";
    for await (const c of streamChat(cfg, [{ role: "user", content: "Yo" }])) streamed += c;
    expect(streamed).toBe("Hi!");
    expect(fetchMock.mock.calls[0][0]).toBe("https://ollama.local:11434/api/chat");
    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer proxy-token",
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({
      options: { temperature: 0.2, num_ctx: 32768 },
      keep_alive: "15m",
    });

    // completeJSON
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: { content: '{"ok":true}' } }), { status: 200 }),
    );
    expect(await completeJSON(cfg, [{ role: "user", content: "JSON" }])).toBe('{"ok":true}');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toMatchObject({
      stream: false,
      format: "json",
      options: { temperature: 0.2, num_ctx: 32768 },
      keep_alive: "15m",
    });

    // getEmbedding
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ embeddings: [[0.1, 0.2, 0.3]] }), { status: 200 }),
    );
    expect(await getEmbedding(cfg, "hello")).toEqual([0.1, 0.2, 0.3]);
    expect(fetchMock.mock.calls[2][1].headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer proxy-token",
    });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body as string)).toEqual({
      model: "llama3.2",
      input: "hello",
      options: { num_ctx: 32768 },
      keep_alive: "15m",
    });
  });

  it("uses max_completion_tokens for OpenAI o-series models and max_tokens for others", () => {
    const msgs: ChatMessage[] = [{ role: "user", content: "hi" }];
    const o3Body = buildChatRequestBody(
      {
        provider: { type: "openai", baseUrl: "https://api.openai.com", apiKey: "sk-1" },
        model: "o3-mini",
        tuning: { maxTokens: 2048 },
      },
      msgs,
    );
    expect(o3Body.max_completion_tokens).toBe(2048);
    expect(o3Body.max_tokens).toBeUndefined();

    const gptBody = buildChatRequestBody(
      {
        provider: { type: "openai", baseUrl: "https://api.openai.com", apiKey: "sk-1" },
        model: "gpt-4o",
        tuning: { maxTokens: 2048 },
      },
      msgs,
    );
    expect(gptBody.max_tokens).toBe(2048);
    expect(gptBody.max_completion_tokens).toBeUndefined();

    const compatBody = buildChatRequestBody(
      {
        provider: { type: "openai-compatible", baseUrl: "http://localhost:1234", apiKey: "" },
        model: "o3-mini",
        tuning: { maxTokens: 2048 },
      },
      msgs,
    );
    expect(compatBody.max_tokens).toBe(2048);
  });

  it("omits temperature and top_p for Anthropic models that reject sampling overrides", () => {
    expect(anthropicSupportsSampling("claude-sonnet-5")).toBe(false);
    expect(anthropicSupportsSampling("claude-sonnet-4-6")).toBe(true);

    const body = buildChatRequestBody(
      {
        provider: { type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-1" },
        model: "claude-sonnet-5",
        tuning: { temperature: 0.7, topP: 0.9, maxTokens: 2048 },
      },
      [{ role: "user", content: "Hi" }],
    );
    expect(body.temperature).toBeUndefined();
    expect(body.top_p).toBeUndefined();
    expect(body.max_tokens).toBe(2048);
  });

  it("preserves two SSE deltas across read boundaries with both LF and CRLF framing through EOF", async () => {
    const cfg: AIRoleConfig = {
      provider: { type: "openai-compatible", baseUrl: "http://localhost:1234", apiKey: "" },
      model: "local-model",
    };

    // LF framing split across chunk boundary, second delta flushed at EOF without trailing blank line
    fetchMock.mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"choices":[{"delta":{"content":"First"}}]}\n',
        '\ndata: {"choices":[{"delta":{"content":" Second"}}]}',
      ]),
    );
    const lfChunks: string[] = [];
    for await (const c of streamChat(cfg, [{ role: "user", content: "hi" }])) lfChunks.push(c);
    expect(lfChunks).toEqual(["First", " Second"]);

    // CRLF framing split mid-\r\n across chunk boundary, second delta flushed at EOF
    fetchMock.mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"choices":[{"delta":{"content":"Alpha"}}]}\r\n\r',
        '\ndata: {"choices":[{"delta":{"content":" Beta"}}]}\r\n',
      ]),
    );
    const crlfChunks: string[] = [];
    for await (const c of streamChat(cfg, [{ role: "user", content: "hi" }])) crlfChunks.push(c);
    expect(crlfChunks).toEqual(["Alpha", " Beta"]);
  });

  it("refuses to send an API key over plain HTTP to non-loopback hosts across all request paths", async () => {
    expect(isInsecureRemoteHttp("http://192.168.1.50:11434")).toBe(true);
    expect(isInsecureRemoteHttp("http://ollama.local:11434")).toBe(true);
    expect(isInsecureRemoteHttp("http://localhost:11434")).toBe(false);
    expect(isInsecureRemoteHttp("http://127.0.0.1:11434")).toBe(false);
    expect(isInsecureRemoteHttp("http://[::1]:11434")).toBe(false);
    expect(isInsecureRemoteHttp("https://ollama.local:11434")).toBe(false);

    const insecureOllama: AIRoleConfig = {
      provider: { type: "ollama", baseUrl: "http://192.168.1.50:11434", apiKey: "secret-key" },
      model: "llama3.2",
    };
    const insecureLlama: AIRoleConfig = {
      provider: { type: "llamacpp", baseUrl: "http://10.0.0.5:11435", apiKey: "secret-key" },
      model: "local-model",
    };

    const connRes = await testConnectionDetailed(insecureOllama);
    expect(connRes.ok).toBe(false);
    expect(connRes.error).toMatch(/insecure HTTP/i);

    expect(await fetchModels(insecureLlama.provider)).toEqual([]);

    await expect(async () => {
      for await (const _c of streamChat(insecureOllama, [{ role: "user", content: "hi" }])) {
        // should reject before yielding
      }
    }).rejects.toThrow(/insecure HTTP/i);

    await expect(completeJSON(insecureOllama, [{ role: "user", content: "hi" }])).rejects.toThrow(/insecure HTTP/i);
    await expect(getEmbedding(insecureLlama, "hello")).rejects.toThrow(/insecure HTTP/i);
    await expect(transcribeAudio(insecureLlama, "aGk=", "clip.mp3")).rejects.toThrow(/insecure HTTP/i);

    // Crucial: fetch must never have been invoked with the key
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back from /v1/models to /models for llama.cpp fetchModels and forwards API key", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "qwen.gguf" }] }), { status: 200 }),
      );

    const models = await fetchModels({
      type: "llamacpp",
      baseUrl: "http://localhost:11435/",
      apiKey: "llama-secret",
    });
    expect(models).toEqual(["qwen.gguf"]);
    expect(fetchMock.mock.calls[0][0]).toBe("http://localhost:11435/v1/models");
    expect(fetchMock.mock.calls[1][0]).toBe("http://localhost:11435/models");
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ Authorization: "Bearer llama-secret" });
  });

  it("fetches Anthropic models when API key is provided and skips when empty", async () => {
    expect(await fetchModels({ type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "" })).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: "claude-sonnet-4-6" }, { id: "claude-haiku-4-5-20251001" }] }), { status: 200 }),
    );
    const models = await fetchModels({
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-valid",
    });
    expect(models).toEqual(["claude-haiku-4-5-20251001", "claude-sonnet-4-6"]);
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ "x-api-key": "sk-ant-valid" });
  });

  it("omits temperature and top_p for claude-opus-4-7 while preserving them for claude-sonnet-4-6", () => {
    const opusCfg: AIRoleConfig = {
      provider: { type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-1" },
      model: "claude-opus-4-7",
      tuning: { temperature: 0.4, topP: 0.85, maxTokens: 2048 },
    };
    const opusBody = buildChatRequestBody(opusCfg, [{ role: "user", content: "Hello" }]);
    expect(opusBody.temperature).toBeUndefined();
    expect(opusBody.top_p).toBeUndefined();
    expect(opusBody.max_tokens).toBe(2048);

    const sonnetBody = buildChatRequestBody(
      { ...opusCfg, model: "claude-sonnet-4-6" },
      [{ role: "user", content: "Hello" }],
    );
    expect(sonnetBody.temperature).toBe(0.4);
  });

  it("disables redirect following and refuses 3xx redirects when sending API credentials", async () => {
    const cfg: AIRoleConfig = {
      provider: { type: "openai", baseUrl: "https://api.openai.com", apiKey: "sk-secret" },
      model: "gpt-4o",
    };
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: "http://evil.example/steal" } }),
    );
    const res = await testConnectionDetailed(cfg);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/redirect/i);
    expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
  });
});
