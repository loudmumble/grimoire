import type { ProviderConfig, ProviderType } from "./aiClient";

export interface SAProviderEntry {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  defaultModel?: string;
  apiKeyEnv?: string;
}

export interface SAProviderRegistry {
  providers: SAProviderEntry[];
  defaultProvider?: string;
}

function inferProviderType(entry: SAProviderEntry): ProviderType {
  const id = (entry.id || "").toLowerCase();
  const url = (entry.baseUrl || "").toLowerCase();
  if (id.includes("ollama") || url.includes(":11434")) return "ollama";
  if (id.includes("anthropic") || url.includes("anthropic.com")) return "anthropic";
  if (id.includes("xai") || id.includes("grok") || url.includes("api.x.ai")) return "xai";
  if (id.includes("openai") && !id.includes("compat") && url.includes("api.openai.com")) return "openai";
  if (id.includes("llama")) return "llamacpp";
  return "openai-compatible";
}

/**
 * Parses a Structured Anarchy `llm-providers.json` registry document and returns
 * enabled providers mapped to Grimoire's `ProviderConfig` shape.
 * Invalid entries or malformed JSON fail closed with an empty list.
 */
export function parseSAProvidersRegistry(
  rawJson: string,
  envLookup: (name: string) => string = () => ""
): Array<{ id: string; name: string; defaultModel?: string; isDefault: boolean; config: ProviderConfig }> {
  let doc: SAProviderRegistry;
  try {
    doc = JSON.parse(rawJson) as SAProviderRegistry;
  } catch {
    return [];
  }
  if (!doc || !Array.isArray(doc.providers)) {
    return [];
  }
  const out: Array<{ id: string; name: string; defaultModel?: string; isDefault: boolean; config: ProviderConfig }> = [];
  for (const p of doc.providers) {
    if (!p || typeof p !== "object") continue;
    if (p.enabled !== true) continue;
    if (typeof p.id !== "string" || !p.id.trim()) continue;
    if (typeof p.baseUrl !== "string" || !/^https?:\/\//i.test(p.baseUrl.trim())) continue;
    const apiKey = p.apiKeyEnv && typeof p.apiKeyEnv === "string" ? envLookup(p.apiKeyEnv) || "" : "";
    out.push({
      id: p.id.trim(),
      name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : p.id.trim(),
      defaultModel: typeof p.defaultModel === "string" ? p.defaultModel.trim() : undefined,
      isDefault: doc.defaultProvider === p.id,
      config: {
        type: inferProviderType(p),
        baseUrl: p.baseUrl.trim().replace(/\/+$/, ""),
        apiKey,
      },
    });
  }
  return out;
}
