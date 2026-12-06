import { describe, it, expect, vi, afterEach } from "vitest";
import { transcribeAudio } from "../aiClient";
import type { AIRoleConfig } from "@/store";

function cfg(baseUrl: string): AIRoleConfig {
  return { provider: { type: "openai-compatible", baseUrl, apiKey: "" }, model: "whisper-1" };
}

// tiny base64 ("hi")
const B64 = "aGk=";

afterEach(() => vi.restoreAllMocks());

describe("transcribeAudio", () => {
  it("POSTs multipart to /v1/audio/transcriptions and returns the text", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ text: "hello world" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const text = await transcribeAudio(cfg("http://localhost:8000"), B64, "clip.mp3");
    expect(text).toBe("hello world");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/v1/audio/transcriptions");
    expect((init as RequestInit).method).toBe("POST");
    const body = (init as RequestInit).body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get("model")).toBe("whisper-1");
    expect(body.get("file")).toBeInstanceOf(Blob);
  });

  it("does not double up /v1 when the baseUrl already has it", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ text: "x" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await transcribeAudio(cfg("https://api.openai.com/v1"), B64, "a.wav");
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/audio/transcriptions");
  });

  it("sends Authorization when an apiKey is set", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ text: "x" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await transcribeAudio(
      { provider: { type: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-123" }, model: "whisper-1" },
      B64, "a.wav",
    );
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sk-123");
  });

  it("throws with detail on a non-ok response", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, _init?: RequestInit) => new Response("nope", { status: 500 })));
    await expect(transcribeAudio(cfg("http://localhost:8000"), B64, "a.wav")).rejects.toThrow(/500/);
  });
});
