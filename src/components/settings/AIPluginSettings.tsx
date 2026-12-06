import { useState, useEffect, useCallback, useRef, useId } from "react";
import { invoke, listen } from "@/lib/bridge";
import {
  RefreshCw, Wifi, WifiOff, Loader2, Puzzle, Database, Plus, Trash2, Edit2,
  Wand2, X, Check, Pin, PinOff, Eye, EyeOff, SlidersHorizontal, ChevronDown, ChevronRight, RotateCcw,
} from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import type { AIRoleConfig, ModelTuningOptions, ProviderType } from "@/store";
import {
  PROVIDER_DEFAULTS, MODEL_SUGGESTIONS,
  anthropicSupportsSampling, fetchModels, testConnectionDetailed,
} from "@/lib/aiClient";
import { SettingRow, Toggle, SectionHeader } from "./shared";
import PluginSettingsForm from "./PluginSettingsForm";

type AIRole = "inline" | "agent" | "embed" | "transcribe";

const CONTEXT_PRESETS = [
  { label: "4K", value: 4096 },
  { label: "8K", value: 8192 },
  { label: "16K", value: 16384 },
  { label: "32K", value: 32768 },
  { label: "64K", value: 65536 },
  { label: "128K", value: 131072 },
];

const MAX_TOKEN_PRESETS = [1024, 2048, 4096, 8192, 16384];
const KEEP_ALIVE_PRESETS = ["0", "5m", "15m", "30m", "-1"];

type PenaltyKind = "repeat" | "frequency" | "none";

function getPenaltyKind(type: ProviderType): PenaltyKind {
  if (type === "ollama" || type === "llamacpp") return "repeat";
  if (type === "anthropic") return "none";
  return "frequency";
}

function isDesktopKeychainRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { electronAPI?: unknown }).electronAPI)
  );
}

function countActiveTuning(tuning?: ModelTuningOptions): number {
  if (!tuning) return 0;
  let count = 0;
  if (typeof tuning.temperature === "number" && Number.isFinite(tuning.temperature)) count++;
  if (typeof tuning.contextWindow === "number" && tuning.contextWindow > 0) count++;
  if (typeof tuning.maxTokens === "number" && tuning.maxTokens > 0) count++;
  if (typeof tuning.topP === "number" && Number.isFinite(tuning.topP)) count++;
  if (typeof tuning.repeatPenalty === "number" && Number.isFinite(tuning.repeatPenalty)) count++;
  if (typeof tuning.seed === "number" && Number.isFinite(tuning.seed)) count++;
  if (tuning.systemPrompt?.trim()) count++;
  if (tuning.keepAlive?.trim()) count++;
  return count;
}

function cleanTuning(next: ModelTuningOptions): ModelTuningOptions | undefined {
  const out: ModelTuningOptions = {};
  if (typeof next.temperature === "number" && Number.isFinite(next.temperature)) out.temperature = next.temperature;
  if (typeof next.contextWindow === "number" && Number.isFinite(next.contextWindow) && next.contextWindow > 0) {
    out.contextWindow = Math.round(next.contextWindow);
  }
  if (typeof next.maxTokens === "number" && Number.isFinite(next.maxTokens) && next.maxTokens > 0) {
    out.maxTokens = Math.round(next.maxTokens);
  }
  if (typeof next.topP === "number" && Number.isFinite(next.topP)) out.topP = next.topP;
  if (typeof next.repeatPenalty === "number" && Number.isFinite(next.repeatPenalty)) out.repeatPenalty = next.repeatPenalty;
  if (typeof next.seed === "number" && Number.isFinite(next.seed)) out.seed = Math.trunc(next.seed);
  if (next.systemPrompt !== undefined && next.systemPrompt !== "") out.systemPrompt = next.systemPrompt;
  if (next.keepAlive !== undefined && next.keepAlive !== "") out.keepAlive = next.keepAlive;
  return Object.keys(out).length > 0 ? out : undefined;
}

const inputStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  padding: "6px 10px",
  background: "var(--surface0, var(--overlay))",
  borderRadius: 6,
  fontSize: 12,
  color: "var(--text)",
  border: "1px solid var(--overlay0, var(--overlay))",
  boxSizing: "border-box",
};

const chipBtnStyle = (active: boolean): React.CSSProperties => ({
  padding: "2px 8px",
  borderRadius: 10,
  fontSize: 10,
  cursor: "pointer",
  fontFamily: "monospace",
  border: active ? "1px solid var(--lavender)" : "1px solid transparent",
  background: active
    ? "color-mix(in srgb, var(--lavender) 15%, var(--surface0, var(--overlay)))"
    : "var(--surface0, var(--overlay))",
  color: active ? "var(--text)" : "var(--subtext0, var(--muted))",
});

// ─── AI Role Config Panel ─────────────────────────────────────────────────────

function RolePanel({
  label,
  roleKey,
  draft,
  onChange,
}: {
  label: string;
  roleKey: AIRole;
  draft: AIRoleConfig;
  onChange: (cfg: AIRoleConfig) => void;
}) {
  const uid = useId();
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [connStatus, setConnStatus] = useState<"idle" | "testing" | "ok" | "fail">("idle");
  const [connError, setConnError] = useState<string>("");
  const [showApiKeyText, setShowApiKeyText] = useState(false);
  const [showTuning, setShowTuning] = useState(() => countActiveTuning(draft.tuning) > 0);

  // Request-sequence refs prevent stale async responses from overwriting newer state.
  const testReqIdRef = useRef(0);
  const fetchReqIdRef = useRef(0);

  const providerType = draft.provider.type;
  const isOllama = providerType === "ollama";
  const isAnthropic = providerType === "anthropic";
  const isXai = providerType === "xai";
  const isLlamaCpp = providerType === "llamacpp";
  const isLocalProvider = isOllama || isLlamaCpp || providerType === "openai-compatible";
  const suggestions = MODEL_SUGGESTIONS[providerType]?.[roleKey] ?? [];
  const tuning = draft.tuning ?? {};
  const activeTuningCount = countActiveTuning(draft.tuning);
  const hasDesktopKeychain = isDesktopKeychainRuntime();

  // Invalidate any in-flight model fetch and clear stale models when provider credentials/endpoint change.
  useEffect(() => {
    fetchReqIdRef.current += 1;
    setFetchingModels(false);
    setFetchedModels([]);
  }, [draft.provider.type, draft.provider.baseUrl, draft.provider.apiKey]);

  // Invalidate any in-flight connection test when provider config or model changes.
  useEffect(() => {
    testReqIdRef.current += 1;
    setConnStatus("idle");
    setConnError("");
  }, [draft.provider.type, draft.provider.baseUrl, draft.provider.apiKey, draft.model]);

  const updateTuning = useCallback((patch: Partial<ModelTuningOptions>) => {
    const merged: ModelTuningOptions = { ...draft.tuning, ...patch };
    onChange({ ...draft, tuning: cleanTuning(merged) });
  }, [draft, onChange]);

  const setProvider = useCallback((type: ProviderType) => {
    const isSwitchingProvider = type !== draft.provider.type;
    // Invalidate pending async requests immediately on provider selection.
    testReqIdRef.current += 1;
    fetchReqIdRef.current += 1;

    // Clear repeatPenalty when switching between providers with incompatible penalty semantics.
    let nextTuning = draft.tuning;
    if (isSwitchingProvider && draft.tuning?.repeatPenalty !== undefined) {
      if (getPenaltyKind(draft.provider.type) !== getPenaltyKind(type)) {
        const rest = { ...draft.tuning };
        delete rest.repeatPenalty;
        nextTuning = cleanTuning(rest);
      }
    }

    onChange({
      ...draft,
      provider: {
        type,
        baseUrl: PROVIDER_DEFAULTS[type].baseUrl,
        apiKey: isSwitchingProvider ? "" : draft.provider.apiKey,
      },
      model: MODEL_SUGGESTIONS[type]?.[roleKey]?.[0] ?? "",
      tuning: nextTuning,
    });
    setFetchedModels([]);
    setFetchingModels(false);
    setConnStatus("idle");
    setConnError("");
  }, [draft, onChange, roleKey]);

  async function handleFetchModels() {
    const reqId = ++fetchReqIdRef.current;
    const providerSnapshot = { ...draft.provider };
    setFetchingModels(true);
    try {
      const models = await fetchModels(providerSnapshot);
      if (reqId !== fetchReqIdRef.current) return;
      setFetchedModels(models);
    } finally {
      if (reqId === fetchReqIdRef.current) {
        setFetchingModels(false);
      }
    }
  }

  async function handleTestConnection() {
    const reqId = ++testReqIdRef.current;
    const configSnapshot: AIRoleConfig = {
      ...draft,
      provider: { ...draft.provider },
    };
    setConnStatus("testing");
    setConnError("");
    const result = await testConnectionDetailed(configSnapshot);
    if (reqId !== testReqIdRef.current) return;
    setConnStatus(result.ok ? "ok" : "fail");
    if (!result.ok && result.error) setConnError(result.error);
  }

  // Embed indexing runs in the backend using only baseUrl + model; hide controls that indexing does not honor.
  const isEmbedRole = roleKey === "embed";
  const showApiKeyField = !isEmbedRole;
  const showTuningSection = roleKey === "inline" || roleKey === "agent";
  const isChatRole = roleKey === "inline" || roleKey === "agent";

  const canFetchModels =
    isOllama ||
    providerType === "openai" ||
    isXai ||
    providerType === "openai-compatible" ||
    isLlamaCpp ||
    (isAnthropic && Boolean(draft.provider.apiKey.trim()));
  const modelList = fetchedModels.length > 0 ? fetchedModels : suggestions;

  const apiKeyPlaceholder = isAnthropic
    ? "sk-ant-..."
    : isXai
      ? "xai-..."
      : providerType === "openai"
        ? "sk-..."
        : "Optional bearer token or API key...";

  const tempMax = isAnthropic ? 1 : 2;
  const isRepeatPenaltyMode = getPenaltyKind(providerType) === "repeat";
  const samplingDisabled = isAnthropic && !anthropicSupportsSampling(draft.model);

  const baseUrlId = `${uid}-base-url`;
  const apiKeyId = `${uid}-api-key`;
  const modelId = `${uid}-model`;
  const tempId = `${uid}-temperature`;
  const ctxId = `${uid}-context-window`;
  const maxTokensId = `${uid}-max-tokens`;
  const topPId = `${uid}-top-p`;
  const penaltyId = `${uid}-penalty`;
  const seedId = `${uid}-seed`;
  const keepAliveId = `${uid}-keep-alive`;
  const systemPromptId = `${uid}-system-prompt`;

  return (
    <div style={{ marginBottom: 8 }}>
      <h4 style={{ fontSize: 12, fontWeight: 600, color: "var(--subtext0, var(--muted))", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 12 }}>
        {label}
      </h4>

      {/* Provider selector */}
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 6 }}>Provider</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(["ollama", "openai", "anthropic", "xai", "openai-compatible", "llamacpp"] as ProviderType[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setProvider(p)}
              style={{
                padding: "4px 10px", fontSize: 11, borderRadius: 5, cursor: "pointer",
                background: providerType === p
                  ? "color-mix(in srgb, var(--accent, var(--mauve)) 20%, var(--surface0, var(--overlay)))"
                  : "var(--surface0, var(--overlay))",
                color: providerType === p ? "var(--text)" : "var(--subtext0, var(--muted))",
                border: providerType === p ? "1px solid var(--accent, var(--mauve))" : "1px solid transparent",
              }}
            >
              {PROVIDER_DEFAULTS[p].label}
            </button>
          ))}
        </div>
      </div>

      {/* Base URL */}
      <div style={{ marginBottom: 10 }}>
        <label htmlFor={baseUrlId} style={{ display: "block", fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 4 }}>
          Base URL
        </label>
        <input
          id={baseUrlId}
          style={inputStyle}
          value={draft.provider.baseUrl}
          onChange={(e) =>
            onChange({ ...draft, provider: { ...draft.provider, baseUrl: e.target.value } })
          }
          placeholder={PROVIDER_DEFAULTS[providerType].baseUrl}
        />
      </div>

      {/* API Key (shown for roles that transmit credentials) */}
      {showApiKeyField && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
            <label htmlFor={apiKeyId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
              {isLocalProvider ? "API Key (optional)" : "API Key"}
            </label>
            <span style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", opacity: 0.8 }}>
              {hasDesktopKeychain ? "Stored in OS keychain" : "Stored in local browser storage"}
            </span>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              id={apiKeyId}
              style={{ ...inputStyle, flex: 1 }}
              type={showApiKeyText ? "text" : "password"}
              value={draft.provider.apiKey}
              onChange={(e) =>
                onChange({ ...draft, provider: { ...draft.provider, apiKey: e.target.value } })
              }
              placeholder={apiKeyPlaceholder}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={() => setShowApiKeyText((v) => !v)}
              style={{
                padding: "6px 8px", borderRadius: 6,
                background: "var(--surface0, var(--overlay))",
                color: "var(--subtext0, var(--muted))", cursor: "pointer",
                display: "flex", alignItems: "center", flexShrink: 0,
                border: "1px solid var(--overlay0, var(--overlay))",
              }}
              title={showApiKeyText ? "Hide API key" : "Show API key"}
              aria-label={showApiKeyText ? "Hide API key" : "Show API key"}
            >
              {showApiKeyText ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
            {draft.provider.apiKey && (
              <button
                type="button"
                onClick={() =>
                  onChange({ ...draft, provider: { ...draft.provider, apiKey: "" } })
                }
                style={{
                  padding: "6px 8px", borderRadius: 6,
                  background: "var(--surface0, var(--overlay))",
                  color: "var(--subtext0, var(--muted))", cursor: "pointer",
                  display: "flex", alignItems: "center", flexShrink: 0,
                  border: "1px solid var(--overlay0, var(--overlay))",
                }}
                title="Clear API key"
                aria-label="Clear API key"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Model */}
      <div style={{ marginBottom: 10 }}>
        <label htmlFor={modelId} style={{ display: "block", fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 4 }}>
          Model
        </label>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            id={modelId}
            style={{ ...inputStyle, flex: 1 }}
            value={draft.model}
            onChange={(e) => onChange({ ...draft, model: e.target.value })}
            placeholder={suggestions[0] ?? "model-name"}
          />
          {canFetchModels && (
            <button
              type="button"
              style={{
                padding: "6px 10px", borderRadius: 6,
                background: "var(--surface0, var(--overlay))",
                color: "var(--subtext0, var(--muted))", cursor: "pointer",
                display: "flex", alignItems: "center", flexShrink: 0,
                border: "1px solid var(--overlay0, var(--overlay))",
              }}
              onClick={handleFetchModels}
              disabled={fetchingModels}
              title="Fetch available models from provider"
              aria-label="Fetch available models from provider"
            >
              {fetchingModels
                ? <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} />
                : <RefreshCw size={12} />}
            </button>
          )}
        </div>

        {/* Model chips */}
        {modelList.length > 0 && (
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>
            {modelList.slice(0, 12).map((m) => (
              <button
                key={m}
                type="button"
                style={chipBtnStyle(draft.model === m)}
                onClick={() => onChange({ ...draft, model: m })}
              >
                {m}
              </button>
            ))}
          </div>
        )}
        {roleKey === "embed" && isAnthropic && (
          <p style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginTop: 5, lineHeight: 1.4 }}>
            Anthropic does not provide an embedding API. Use Ollama or OpenAI for semantic search.
          </p>
        )}
      </div>

      {/* Model Parameters / Tuning */}
      {showTuningSection && (
        <div
          style={{
            marginBottom: 12,
            borderRadius: 6,
            border: "1px solid var(--overlay0, var(--overlay))",
            background: "color-mix(in srgb, var(--surface0, var(--overlay)) 45%, transparent)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 10px" }}>
            <button
              type="button"
              aria-expanded={showTuning}
              onClick={() => setShowTuning((v) => !v)}
              style={{
                display: "flex", alignItems: "center", gap: 6, flex: 1,
                background: "transparent", border: "none", padding: 0, cursor: "pointer",
                color: "var(--text)", fontSize: 11, fontWeight: 500, textAlign: "left",
              }}
            >
              {showTuning ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <SlidersHorizontal size={12} color="var(--accent, var(--mauve))" />
              <span>Model Parameters</span>
              {activeTuningCount > 0 && (
                <span style={{
                  fontSize: 10, padding: "1px 6px", borderRadius: 8,
                  background: "color-mix(in srgb, var(--accent, var(--mauve)) 20%, transparent)",
                  color: "var(--accent, var(--mauve))",
                }}>
                  {activeTuningCount} set
                </span>
              )}
            </button>
            {activeTuningCount > 0 && (
              <button
                type="button"
                onClick={() => onChange({ ...draft, tuning: undefined })}
                style={{
                  display: "flex", alignItems: "center", gap: 4,
                  background: "transparent", border: "none", cursor: "pointer",
                  color: "var(--subtext0, var(--muted))", fontSize: 10, padding: "2px 4px",
                }}
                title="Reset all model parameters to provider defaults"
              >
                <RotateCcw size={10} /> Reset
              </button>
            )}
          </div>

          {showTuning && (
            <div style={{ padding: "4px 10px 10px", display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--overlay0, var(--overlay))" }}>
              {/* Temperature (chat roles) */}
              {isChatRole && (
                <div style={{ opacity: samplingDisabled ? 0.55 : 1 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <label htmlFor={tempId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                      Temperature {isAnthropic ? "(0.0 – 1.0)" : "(0.0 – 2.0)"}
                    </label>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        id={tempId}
                        type="number"
                        min={0}
                        max={tempMax}
                        step={0.05}
                        disabled={samplingDisabled}
                        value={tuning.temperature ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === "") {
                            updateTuning({ temperature: undefined });
                          } else {
                            const n = Number(raw);
                            if (Number.isFinite(n)) {
                              updateTuning({ temperature: Math.min(tempMax, Math.max(0, n)) });
                            }
                          }
                        }}
                        placeholder="Default"
                        style={{ ...inputStyle, width: 72, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                      />
                      {tuning.temperature !== undefined && !samplingDisabled && (
                        <button
                          type="button"
                          onClick={() => updateTuning({ temperature: undefined })}
                          style={iconBtnStyle}
                          title="Use provider default"
                          aria-label="Reset temperature to default"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Temperature"
                    min={0}
                    max={tempMax}
                    step={0.05}
                    disabled={samplingDisabled}
                    value={tuning.temperature ?? 0.7}
                    onChange={(e) => updateTuning({ temperature: Number(e.target.value) })}
                    style={{ width: "100%", accentColor: "var(--accent, var(--mauve))" }}
                  />
                  {samplingDisabled && (
                    <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 2 }}>
                      This model does not accept temperature or top-p overrides.
                    </div>
                  )}
                </div>
              )}

              {/* Context Window (num_ctx) */}
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <label htmlFor={ctxId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                    Context Window (tokens)
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <input
                      id={ctxId}
                      type="number"
                      min={512}
                      max={1048576}
                      step={1024}
                      value={tuning.contextWindow ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === "") {
                          updateTuning({ contextWindow: undefined });
                        } else {
                          const n = Number(raw);
                          if (Number.isFinite(n) && n > 0) updateTuning({ contextWindow: Math.round(n) });
                        }
                      }}
                      placeholder="Default"
                      style={{ ...inputStyle, width: 88, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                    />
                    {tuning.contextWindow !== undefined && (
                      <button
                        type="button"
                        onClick={() => updateTuning({ contextWindow: undefined })}
                        style={iconBtnStyle}
                        title="Use provider default"
                        aria-label="Reset context window to default"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {CONTEXT_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      style={chipBtnStyle(tuning.contextWindow === preset.value)}
                      onClick={() => updateTuning({ contextWindow: preset.value })}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                {!isOllama && (
                  <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 4, opacity: 0.85 }}>
                    Sent as <code style={{ fontFamily: "monospace" }}>num_ctx</code> on Ollama; cloud providers use the model&apos;s built-in context window.
                  </div>
                )}
              </div>

              {/* Max Output Tokens (chat roles) */}
              {isChatRole && (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <label htmlFor={maxTokensId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                      Max Output Tokens
                    </label>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        id={maxTokensId}
                        type="number"
                        min={64}
                        max={262144}
                        step={256}
                        value={tuning.maxTokens ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === "") {
                            updateTuning({ maxTokens: undefined });
                          } else {
                            const n = Number(raw);
                            if (Number.isFinite(n) && n > 0) updateTuning({ maxTokens: Math.round(n) });
                          }
                        }}
                        placeholder={isAnthropic ? "4096" : "Default"}
                        style={{ ...inputStyle, width: 88, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                      />
                      {tuning.maxTokens !== undefined && (
                        <button
                          type="button"
                          onClick={() => updateTuning({ maxTokens: undefined })}
                          style={iconBtnStyle}
                          title="Use provider default"
                          aria-label="Reset max output tokens to default"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {MAX_TOKEN_PRESETS.map((val) => (
                      <button
                        key={val}
                        type="button"
                        style={chipBtnStyle(tuning.maxTokens === val)}
                        onClick={() => updateTuning({ maxTokens: val })}
                      >
                        {val}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Top P (chat roles) */}
              {isChatRole && (
                <div style={{ opacity: samplingDisabled ? 0.55 : 1 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <label htmlFor={topPId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                      Top P (0.0 – 1.0)
                    </label>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        id={topPId}
                        type="number"
                        min={0}
                        max={1}
                        step={0.05}
                        disabled={samplingDisabled}
                        value={tuning.topP ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === "") {
                            updateTuning({ topP: undefined });
                          } else {
                            const n = Number(raw);
                            if (Number.isFinite(n)) updateTuning({ topP: Math.min(1, Math.max(0, n)) });
                          }
                        }}
                        placeholder="Default"
                        style={{ ...inputStyle, width: 72, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                      />
                      {tuning.topP !== undefined && !samplingDisabled && (
                        <button
                          type="button"
                          onClick={() => updateTuning({ topP: undefined })}
                          style={iconBtnStyle}
                          title="Use provider default"
                          aria-label="Reset Top P to default"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Top P"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={samplingDisabled}
                    value={tuning.topP ?? 0.9}
                    onChange={(e) => updateTuning({ topP: Number(e.target.value) })}
                    style={{ width: "100%", accentColor: "var(--accent, var(--mauve))" }}
                  />
                  {isAnthropic && !samplingDisabled && tuning.temperature !== undefined && tuning.topP !== undefined && (
                    <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 2, opacity: 0.85 }}>
                      Anthropic accepts either Temperature or Top P; Temperature takes precedence.
                    </div>
                  )}
                </div>
              )}

              {/* Repeat / Frequency Penalty (non-Anthropic chat roles) */}
              {isChatRole && !isAnthropic && (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <label htmlFor={penaltyId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                      {isRepeatPenaltyMode ? "Repeat Penalty (0.5 – 2.0)" : "Frequency Penalty (-2.0 – 2.0)"}
                    </label>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        id={penaltyId}
                        type="number"
                        min={isRepeatPenaltyMode ? 0.5 : -2}
                        max={2}
                        step={0.05}
                        value={tuning.repeatPenalty ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === "") {
                            updateTuning({ repeatPenalty: undefined });
                          } else {
                            const n = Number(raw);
                            if (Number.isFinite(n)) {
                              const min = isRepeatPenaltyMode ? 0.5 : -2;
                              updateTuning({ repeatPenalty: Math.min(2, Math.max(min, n)) });
                            }
                          }
                        }}
                        placeholder="Default"
                        style={{ ...inputStyle, width: 72, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                      />
                      {tuning.repeatPenalty !== undefined && (
                        <button
                          type="button"
                          onClick={() => updateTuning({ repeatPenalty: undefined })}
                          style={iconBtnStyle}
                          title="Use provider default"
                          aria-label={isRepeatPenaltyMode ? "Reset repeat penalty to default" : "Reset frequency penalty to default"}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label={isRepeatPenaltyMode ? "Repeat Penalty" : "Frequency Penalty"}
                    min={isRepeatPenaltyMode ? 0.5 : -2}
                    max={2}
                    step={0.05}
                    value={tuning.repeatPenalty ?? (isRepeatPenaltyMode ? 1.1 : 0)}
                    onChange={(e) => updateTuning({ repeatPenalty: Number(e.target.value) })}
                    style={{ width: "100%", accentColor: "var(--accent, var(--mauve))" }}
                  />
                </div>
              )}

              {/* Seed (non-Anthropic chat roles) */}
              {isChatRole && !isAnthropic && (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <label htmlFor={seedId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                    Seed (reproducible output)
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <input
                      id={seedId}
                      type="number"
                      step={1}
                      value={tuning.seed ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === "") {
                          updateTuning({ seed: undefined });
                        } else {
                          const n = Number(raw);
                          if (Number.isFinite(n)) updateTuning({ seed: Math.trunc(n) });
                        }
                      }}
                      placeholder="Random"
                      style={{ ...inputStyle, width: 110, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                    />
                    {tuning.seed !== undefined && (
                      <button
                        type="button"
                        onClick={() => updateTuning({ seed: undefined })}
                        style={iconBtnStyle}
                        title="Use random seed"
                        aria-label="Clear seed"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Keep Alive (Ollama only) */}
              {isOllama && (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <label htmlFor={keepAliveId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                      Keep Alive (Ollama)
                    </label>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        id={keepAliveId}
                        type="text"
                        value={tuning.keepAlive ?? ""}
                        onChange={(e) => updateTuning({ keepAlive: e.target.value || undefined })}
                        placeholder="5m"
                        style={{ ...inputStyle, width: 80, padding: "3px 6px", fontSize: 11, textAlign: "right" }}
                      />
                      {tuning.keepAlive && (
                        <button
                          type="button"
                          onClick={() => updateTuning({ keepAlive: undefined })}
                          style={iconBtnStyle}
                          title="Use Ollama default (5m)"
                          aria-label="Reset keep alive to default"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {KEEP_ALIVE_PRESETS.map((val) => (
                      <button
                        key={val}
                        type="button"
                        style={chipBtnStyle(tuning.keepAlive === val)}
                        onClick={() => updateTuning({ keepAlive: val })}
                      >
                        {val === "-1" ? "Forever (-1)" : val === "0" ? "Unload (0)" : val}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Custom System Prompt (chat roles) */}
              {isChatRole && (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                    <label htmlFor={systemPromptId} style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
                      System Prompt (optional)
                    </label>
                    {tuning.systemPrompt && (
                      <button
                        type="button"
                        onClick={() => updateTuning({ systemPrompt: undefined })}
                        style={iconBtnStyle}
                        title="Clear custom system prompt"
                        aria-label="Clear custom system prompt"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                  <textarea
                    id={systemPromptId}
                    rows={3}
                    value={tuning.systemPrompt ?? ""}
                    onChange={(e) => updateTuning({ systemPrompt: e.target.value || undefined })}
                    placeholder="Optional instructions prepended to every request for this role..."
                    style={{
                      ...inputStyle,
                      resize: "vertical",
                      fontFamily: "inherit",
                      lineHeight: 1.4,
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Test connection */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <button
          type="button"
          style={{
            padding: "5px 12px", borderRadius: 6, fontSize: 11, cursor: "pointer",
            background: "var(--surface0, var(--overlay))", color: "var(--subtext0, var(--muted))",
            display: "flex", alignItems: "center", gap: 4, border: "none",
          }}
          onClick={handleTestConnection}
          disabled={connStatus === "testing"}
        >
          {connStatus === "testing"
            ? <><Loader2 size={11} style={{ animation: "spin 1s linear infinite" }} /> Testing...</>
            : "Test Connection"
          }
        </button>
        {connStatus === "ok" && (
          <span style={{ fontSize: 11, color: "var(--green)", display: "flex", alignItems: "center", gap: 3 }}>
            <Wifi size={11} /> Connected
          </span>
        )}
        {connStatus === "fail" && (
          <span
            style={{ fontSize: 11, color: "var(--red)", display: "flex", alignItems: "center", gap: 4, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            title={connError || "Unreachable"}
          >
            <WifiOff size={11} style={{ flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {connError || "Unreachable"}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}

// ─── Main AI & Plugins Panel ──────────────────────────────────────────────────

export default function AIPluginSettings() {
  const {
    inlineAI, agentAI, embedAI, transcribeAI,
    setInlineAI, setAgentAI, setEmbedAI, setTranscribeAI,
    enableSmartConnections, setEnableSmartConnections,
    enableAIAssistant, setEnableAIAssistant,
    aiToolSummarize, setAIToolSummarize, aiToolExpand, setAIToolExpand,
    aiToolRewrite, setAIToolRewrite, aiToolTags, setAIToolTags,
    vaultPath,
    loadedPlugins,
    disabledPlugins, togglePlugin,
    aiPromptPresets, addAIPromptPreset, updateAIPromptPreset, removeAIPromptPreset,
    autoIndexEmbeddings, setAutoIndexEmbeddings,
    allowLegacyDomPlugins, setAllowLegacyDomPlugins,
  } = useStore(useShallow((s) => ({
    inlineAI: s.inlineAI, agentAI: s.agentAI, embedAI: s.embedAI, transcribeAI: s.transcribeAI,
    setInlineAI: s.setInlineAI, setAgentAI: s.setAgentAI, setEmbedAI: s.setEmbedAI, setTranscribeAI: s.setTranscribeAI,
    enableSmartConnections: s.enableSmartConnections, setEnableSmartConnections: s.setEnableSmartConnections,
    enableAIAssistant: s.enableAIAssistant, setEnableAIAssistant: s.setEnableAIAssistant,
    aiToolSummarize: s.aiToolSummarize, setAIToolSummarize: s.setAIToolSummarize,
    aiToolExpand: s.aiToolExpand, setAIToolExpand: s.setAIToolExpand,
    aiToolRewrite: s.aiToolRewrite, setAIToolRewrite: s.setAIToolRewrite,
    aiToolTags: s.aiToolTags, setAIToolTags: s.setAIToolTags,
    vaultPath: s.vaultPath,
    loadedPlugins: s.loadedPlugins,
    disabledPlugins: s.disabledPlugins, togglePlugin: s.togglePlugin,
    aiPromptPresets: s.aiPromptPresets, addAIPromptPreset: s.addAIPromptPreset,
    updateAIPromptPreset: s.updateAIPromptPreset, removeAIPromptPreset: s.removeAIPromptPreset,
    autoIndexEmbeddings: s.autoIndexEmbeddings, setAutoIndexEmbeddings: s.setAutoIndexEmbeddings,
    allowLegacyDomPlugins: s.allowLegacyDomPlugins, setAllowLegacyDomPlugins: s.setAllowLegacyDomPlugins,
  })));

  const [aiRole, setAiRole] = useState<AIRole>("inline");
  const [indexing, setIndexing] = useState(false);
  const [indexProgress, setIndexProgress] = useState("");
  const [indexStats, setIndexStats] = useState<{ indexed: number; total: number } | null>(null);
  const [editingPreset, setEditingPreset] = useState<{ id: string; name: string; prompt: string } | null>(null);
  const [newPreset, setNewPreset] = useState({ name: "", prompt: "" });
  const [showNewPreset, setShowNewPreset] = useState(false);
  const [expandedPluginId, setExpandedPluginId] = useState<string | null>(null);

  // Fetch index stats on mount and when vault changes
  useEffect(() => {
    if (!vaultPath) return;
    invoke<{ indexed: number; total: number }>("get_index_stats", { vault: vaultPath })
      .then(setIndexStats)
      .catch((err) => console.warn("get_index_stats failed:", err));
  }, [vaultPath]);

  // Listen for index progress events while indexing
  useEffect(() => {
    if (!indexing) return;
    let mounted = true;
    const unlisten = listen<{ indexed: number; skipped: number; total: number; current_path: string }>(
      "index://progress",
      (event) => {
        if (!mounted) return;
        const { indexed, skipped, total, current_path } = event.payload;
        const done = indexed + skipped;
        const name = current_path ? current_path.split("/").pop() ?? "" : "";
        setIndexProgress(`${done}/${total}${name ? ` \u2014 ${name}` : ""}`);
      },
    );
    return () => { mounted = false; unlisten.then((fn) => fn()); };
  }, [indexing]);

  const handleIndexVault = useCallback(async () => {
    if (!vaultPath || indexing) return;
    setIndexing(true);
    setIndexProgress("Starting...");
    try {
      const embedUrl = embedAI.provider.baseUrl;
      const embedModel = embedAI.model;
      await invoke<number>("index_vault", { vault: vaultPath, ollamaUrl: embedUrl, embedModel });
      setIndexProgress("");
      const stats = await invoke<{ indexed: number; total: number }>("get_index_stats", { vault: vaultPath });
      setIndexStats(stats);
    } catch (err) {
      console.error("index_vault failed:", err);
    } finally {
      setIndexing(false);
    }
  }, [vaultPath, embedAI, indexing]);

  const currentRoleDraft = aiRole === "inline" ? inlineAI : aiRole === "agent" ? agentAI : aiRole === "transcribe" ? transcribeAI : embedAI;
  const currentRoleSet = aiRole === "inline" ? setInlineAI : aiRole === "agent" ? setAgentAI : aiRole === "transcribe" ? setTranscribeAI : setEmbedAI;

  return (
    <div>
      <SectionHeader title="AI Configuration" />

      {/* Role sub-tabs */}
      <div style={{ display: "flex", gap: 4, marginBottom: 12 }}>
        {(["inline", "agent", "embed", "transcribe"] as AIRole[]).map((r) => (
          <button
            key={r}
            style={{
              padding: "5px 12px", fontSize: 11, borderRadius: 6, cursor: "pointer",
              border: "none",
              background: aiRole === r
                ? "color-mix(in srgb, var(--accent, var(--mauve)) 20%, var(--surface0, var(--overlay)))"
                : "var(--surface0, var(--overlay))",
              color: aiRole === r ? "var(--text)" : "var(--subtext0, var(--muted))",
            }}
            onClick={() => setAiRole(r)}
          >
            {r === "inline" ? "Inline" : r === "agent" ? "Agentic" : r === "transcribe" ? "Transcribe" : "Embed"}
          </button>
        ))}
      </div>

      {/* Role description */}
      <p style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 14, lineHeight: 1.5 }}>
        {aiRole === "inline" && "Used for the AI chat panel, quick actions (summarize, expand, rewrite), and inline suggestions. Prioritise speed."}
        {aiRole === "agent" && "Used for GrimoireQuery blocks and vault consolidation. Prioritise reasoning capability and context window size."}
        {aiRole === "embed" && "Used for semantic search and vault indexing. Currently Ollama-only \u2014 embeddings are computed by the Rust backend."}
        {aiRole === "transcribe" && "Used for 'Transcribe Audio to Note'. Point this at an OpenAI-compatible /audio/transcriptions endpoint (e.g. a local whisper.cpp / faster-whisper server, or OpenAI)."}
      </p>

      <RolePanel
        key={aiRole}
        label={aiRole === "inline" ? "Inline AI" : aiRole === "agent" ? "Agentic AI" : aiRole === "transcribe" ? "Transcription AI" : "Embedding AI"}
        roleKey={aiRole}
        draft={currentRoleDraft}
        onChange={currentRoleSet}
      />

      {/* Tool permissions removed — vaultWrite/webSearch toggles were stored but never enforced.
         Store fields kept intact to avoid breaking persistence. */}

      <SectionHeader title="AI Prompt Presets" />
      <p style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 12, lineHeight: 1.5 }}>
        Create custom prompt templates for the AI Assistant, floating toolbar, and context menu.
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
        {aiPromptPresets.map((preset) => (
          <div key={preset.id} style={{
            display: "flex", alignItems: "center", gap: 8, padding: "8px 10px",
            background: "var(--surface0, var(--overlay))", borderRadius: 6,
          }}>
            <Wand2 size={13} color="var(--accent, var(--mauve))" />
            {editingPreset?.id === preset.id ? (
              <>
                <input
                  style={{ flex: "0 0 100px", padding: "4px 8px", background: "var(--bg)", borderRadius: 4, fontSize: 11, color: "var(--text)", border: "1px solid var(--overlay)" }}
                  value={editingPreset.name}
                  onChange={(e) => setEditingPreset({ ...editingPreset, name: e.target.value })}
                  placeholder="Name"
                />
                <input
                  style={{ flex: 1, padding: "4px 8px", background: "var(--bg)", borderRadius: 4, fontSize: 11, color: "var(--text)", border: "1px solid var(--overlay)" }}
                  value={editingPreset.prompt}
                  onChange={(e) => setEditingPreset({ ...editingPreset, prompt: e.target.value })}
                  placeholder="Prompt template..."
                />
                <button onClick={() => { updateAIPromptPreset(preset.id, editingPreset); setEditingPreset(null); }} style={iconBtnStyle} title="Save">
                  <Check size={12} color="var(--green)" />
                </button>
                <button onClick={() => setEditingPreset(null)} style={iconBtnStyle} title="Cancel">
                  <X size={12} />
                </button>
              </>
            ) : (
              <>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: "var(--text)", fontWeight: 500 }}>
                    {preset.pinned ? "📌 " : ""}{preset.name}
                  </div>
                  <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {preset.prompt.slice(0, 60)}...
                  </div>
                </div>
                <button
                  onClick={() => updateAIPromptPreset(preset.id, { pinned: !preset.pinned })}
                  style={iconBtnStyle}
                  title={preset.pinned ? "Unpin from toolbar" : "Pin to toolbar"}
                >
                  {preset.pinned ? <PinOff size={12} color="var(--mauve)" /> : <Pin size={12} />}
                </button>
                <button onClick={() => setEditingPreset({ ...preset })} style={iconBtnStyle} title="Edit">
                  <Edit2 size={12} />
                </button>
                <button onClick={() => removeAIPromptPreset(preset.id)} style={iconBtnStyle} title="Delete">
                  <Trash2 size={12} color="var(--red)" />
                </button>
              </>
            )}
          </div>
        ))}
      </div>

      {/* Add new preset */}
      {showNewPreset ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "10px", background: "var(--surface0, var(--overlay))", borderRadius: 6, marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              style={{ flex: "0 0 100px", padding: "5px 8px", background: "var(--bg)", borderRadius: 4, fontSize: 11, color: "var(--text)", border: "1px solid var(--overlay)" }}
              value={newPreset.name}
              onChange={(e) => setNewPreset({ ...newPreset, name: e.target.value })}
              placeholder="Preset name"
            />
            <input
              style={{ flex: 1, padding: "5px 8px", background: "var(--bg)", borderRadius: 4, fontSize: 11, color: "var(--text)", border: "1px solid var(--overlay)" }}
              value={newPreset.prompt}
              onChange={(e) => setNewPreset({ ...newPreset, prompt: e.target.value })}
              placeholder="Prompt template (selected text will be appended)..."
            />
          </div>
          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
            <button
              onClick={() => { setShowNewPreset(false); setNewPreset({ name: "", prompt: "" }); }}
              style={{ padding: "4px 10px", fontSize: 11, borderRadius: 4, background: "var(--surface0, var(--overlay))", color: "var(--muted)", border: "none", cursor: "pointer" }}
            >
              Cancel
            </button>
            <button
              onClick={() => {
                if (newPreset.name.trim() && newPreset.prompt.trim()) {
                  addAIPromptPreset({ id: `preset-${Date.now()}`, name: newPreset.name.trim(), prompt: newPreset.prompt.trim() });
                  setNewPreset({ name: "", prompt: "" });
                  setShowNewPreset(false);
                }
              }}
              style={{ padding: "4px 10px", fontSize: 11, borderRadius: 4, background: "var(--mauve)", color: "var(--bg)", border: "none", cursor: "pointer" }}
              disabled={!newPreset.name.trim() || !newPreset.prompt.trim()}
            >
              Add Preset
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setShowNewPreset(true)}
          style={{
            display: "flex", alignItems: "center", gap: 4, padding: "6px 12px",
            background: "var(--surface0, var(--overlay))", borderRadius: 6,
            color: "var(--subtext0, var(--muted))", border: "none", cursor: "pointer", fontSize: 11,
            marginBottom: 12,
          }}
        >
          <Plus size={12} /> Add Preset
        </button>
      )}

      {/* Plugin toggles */}
      <SectionHeader title="AI Features" />

      <SettingRow label="Enable Smart Connections" description="AI-powered related note suggestions">
        <Toggle value={enableSmartConnections} onChange={setEnableSmartConnections} />
      </SettingRow>

      <SettingRow label="Enable AI Assistant" description="Chat about the current note in the right sidebar">
        <Toggle value={enableAIAssistant} onChange={setEnableAIAssistant} />
      </SettingRow>

      <SectionHeader title="Selection Toolbar" />
      <SettingRow label="Summarize" description="Show Summarize when text is selected">
        <Toggle value={aiToolSummarize} onChange={setAIToolSummarize} />
      </SettingRow>
      <SettingRow label="Expand" description="Show Expand when text is selected">
        <Toggle value={aiToolExpand} onChange={setAIToolExpand} />
      </SettingRow>
      <SettingRow label="Rewrite" description="Show Rewrite when text is selected">
        <Toggle value={aiToolRewrite} onChange={setAIToolRewrite} />
      </SettingRow>
      <SettingRow label="Suggest tags" description="Show Tags: adds suggested #tags after the selection">
        <Toggle value={aiToolTags} onChange={setAIToolTags} />
      </SettingRow>

      {/* Vault Index */}
      <div style={{ padding: "8px 0", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            style={{
              padding: "5px 12px", borderRadius: 6, fontSize: 11, cursor: "pointer",
              background: "var(--surface0, var(--overlay))", color: "var(--subtext0, var(--muted))",
              display: "flex", alignItems: "center", gap: 5, border: "none",
              opacity: (!enableSmartConnections || !vaultPath) ? 0.5 : 1,
            }}
            onClick={handleIndexVault}
            disabled={!enableSmartConnections || !vaultPath || indexing}
          >
            {indexing
              ? <><Loader2 size={11} style={{ animation: "spin 1s linear infinite" }} /> Indexing...</>
              : <><Database size={11} /> Index Vault</>
            }
          </button>
          {indexStats && (
            <span style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>
              {indexStats.indexed}/{indexStats.total} notes indexed
            </span>
          )}
        </div>
        {indexing && indexProgress && (
          <div style={{ fontSize: 10, color: "var(--mauve)", paddingLeft: 2 }}>{indexProgress}</div>
        )}
        <SettingRow
          label="Auto-index on save"
          description="Automatically re-embed a note in the background 5 seconds after saving (opt-in)."
        >
          <Toggle value={autoIndexEmbeddings} onChange={setAutoIndexEmbeddings} />
        </SettingRow>
      </div>

      {/* Loaded plugins */}
      <SectionHeader title="Loaded Plugins" />

      <SettingRow
        label="Allow legacy DOM vault plugins"
        description="Off by default: vault plugins run inside a permission-gated WebWorker sandbox. Enable only for trusted legacy plugins requiring direct DOM access."
      >
        <Toggle value={allowLegacyDomPlugins} onChange={setAllowLegacyDomPlugins} />
      </SettingRow>

      {loadedPlugins.filter((p) => p.source === "vault").length === 0 ? (
        <p style={{ fontSize: 12, color: "var(--subtext0, var(--muted))", textAlign: "center", padding: "20px 0" }}>
          No vault plugins loaded. Drop <code style={{ fontFamily: "monospace", background: "var(--bg)", padding: "1px 4px", borderRadius: 3 }}>.js</code> files into{" "}
          <code style={{ fontFamily: "monospace", background: "var(--bg)", padding: "1px 4px", borderRadius: 3 }}>.grimoire/plugins/</code> in your vault.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {loadedPlugins.filter((p) => p.source === "vault").map((p) => {
            const hasSettings = Boolean(p.settingsSchema && p.settingsSchema.length > 0);
            const isExpanded = expandedPluginId === p.id;
            return (
              <div key={p.id} style={{
                background: "var(--surface0, var(--overlay))", borderRadius: 6,
                border: "1px solid var(--overlay0, transparent)", overflow: "hidden",
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px" }}>
                  <Puzzle size={13} color="var(--accent, var(--mauve))" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div>
                      <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 500 }}>{p.name}</span>
                      <span style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginLeft: 8 }}>v{p.version}</span>
                    </div>
                    {p.permissions && p.permissions.length > 0 && (
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                        {p.permissions.map((perm) => (
                          <span key={perm} style={{
                            fontSize: 9, padding: "1px 5px", borderRadius: 3,
                            background: "var(--bg)", color: "var(--subtext0, var(--muted))",
                            fontFamily: "monospace",
                          }}>
                            {perm}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {hasSettings && (
                    <button
                      type="button"
                      onClick={() => setExpandedPluginId(isExpanded ? null : p.id)}
                      style={{
                        display: "flex", alignItems: "center", gap: 4,
                        padding: "4px 8px", borderRadius: 5, fontSize: 11, cursor: "pointer",
                        background: isExpanded
                          ? "color-mix(in srgb, var(--accent, var(--mauve)) 20%, var(--bg))"
                          : "var(--bg)",
                        color: isExpanded ? "var(--text)" : "var(--subtext0, var(--muted))",
                        border: "1px solid var(--overlay0, var(--overlay))",
                      }}
                      title="Configure plugin settings"
                    >
                      <SlidersHorizontal size={11} /> Settings
                    </button>
                  )}
                  <span style={{
                    fontSize: 9, color: "var(--green)",
                    background: "var(--bg)", padding: "2px 6px", borderRadius: 3,
                    textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600,
                  }}>
                    vault
                  </span>
                  <Toggle value={!disabledPlugins.includes(p.id)} onChange={() => togglePlugin(p.id)} />
                </div>
                {hasSettings && isExpanded && p.settingsSchema && (
                  <PluginSettingsForm pluginId={p.id} schema={p.settingsSchema} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const iconBtnStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  cursor: "pointer",
  padding: "4px",
  borderRadius: 4,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "var(--subtext0, var(--muted))",
};
