import { describe, it, expect } from "vitest";
import { parseSAProvidersRegistry } from "../saLlmProviders";

describe("parseSAProvidersRegistry", () => {
  it("maps enabled SA llm-providers.json entries onto Grimoire ProviderConfig", () => {
    const raw = JSON.stringify({
      defaultProvider: "ollama-local",
      providers: [
        {
          id: "ollama-local",
          name: "Local Ollama",
          baseUrl: "http://127.0.0.1:11434/",
          enabled: true,
          defaultModel: "qwen2.5:32b",
        },
        {
          id: "anthropic-cloud",
          name: "Anthropic",
          baseUrl: "https://api.anthropic.com",
          enabled: true,
          apiKeyEnv: "ANTHROPIC_API_KEY",
        },
        {
          id: "disabled-one",
          name: "Disabled",
          baseUrl: "https://api.openai.com",
          enabled: false,
        },
      ],
    });
    const parsed = parseSAProvidersRegistry(raw, (k) => (k === "ANTHROPIC_API_KEY" ? "sk-ant-test" : ""));
    expect(parsed).toHaveLength(2);
    expect(parsed[0].id).toBe("ollama-local");
    expect(parsed[0].isDefault).toBe(true);
    expect(parsed[0].config).toEqual({ type: "ollama", baseUrl: "http://127.0.0.1:11434", apiKey: "" });
    expect(parsed[1].config).toEqual({ type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-test" });
  });

  it("fails closed on malformed JSON and invalid provider entries", () => {
    expect(parseSAProvidersRegistry("{bad json")).toEqual([]);
    expect(
      parseSAProvidersRegistry(
        JSON.stringify({
          providers: [
            { id: "", baseUrl: "ftp://bad", enabled: true },
            { id: "empty-host", baseUrl: "http://", enabled: true },
            { id: "empty-https", baseUrl: "https://   ", enabled: true },
            { id: "bad-scheme", baseUrl: "ftp://127.0.0.1:11434", enabled: true },
          ],
        })
      )
    ).toEqual([]);
  });

  it("normalizes surrounding whitespace on id and defaultProvider consistently", () => {
    const raw = JSON.stringify({
      defaultProvider: "  ollama-local  ",
      providers: [
        {
          id: " ollama-local ",
          name: " Local Ollama ",
          baseUrl: " http://127.0.0.1:11434/ ",
          enabled: true,
        },
      ],
    });
    const parsed = parseSAProvidersRegistry(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe("ollama-local");
    expect(parsed[0].name).toBe("Local Ollama");
    expect(parsed[0].isDefault).toBe(true);
    expect(parsed[0].config.baseUrl).toBe("http://127.0.0.1:11434");
  });
});
