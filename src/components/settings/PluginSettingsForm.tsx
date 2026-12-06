import { useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, X } from "lucide-react";
import type { PluginSettingField } from "@/store";
import {
  getPluginSettingValue,
  setPluginSettingValue,
  getPluginSecretValue,
  setPluginSecretValue,
} from "@/lib/plugins";
import { Toggle } from "./shared";

const fieldInputStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  padding: "5px 8px",
  background: "var(--bg)",
  borderRadius: 5,
  fontSize: 12,
  color: "var(--text)",
  border: "1px solid var(--overlay0, var(--overlay))",
  boxSizing: "border-box",
};

const smallIconBtnStyle: React.CSSProperties = {
  padding: "5px 7px",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--subtext0, var(--muted))",
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  flexShrink: 0,
  border: "1px solid var(--overlay0, var(--overlay))",
};

export default function PluginSettingsForm({
  pluginId,
  schema,
}: {
  pluginId: string;
  schema: PluginSettingField[];
}) {
  const [values, setValues] = useState<Record<string, string | number | boolean>>(() => {
    const init: Record<string, string | number | boolean> = {};
    for (const field of schema) {
      if (field.type === "secret") {
        init[field.key] = "";
      } else {
        const fallback =
          field.defaultValue !== undefined
            ? field.defaultValue
            : field.type === "boolean"
              ? false
              : field.type === "number"
                ? 0
                : "";
        init[field.key] = getPluginSettingValue(pluginId, field.key, fallback);
      }
    }
    return init;
  });
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  // Hydrate secret fields asynchronously from OS keychain
  useEffect(() => {
    const secretFields = schema.filter((f) => f.type === "secret");
    if (secretFields.length === 0) return;
    let cancelled = false;
    void Promise.all(
      secretFields.map(async (f) => {
        const val = await getPluginSecretValue(pluginId, f.key);
        return [f.key, val] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      setValues((prev) => {
        const next = { ...prev };
        for (const [k, v] of entries) next[k] = v;
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [pluginId, schema]);

  function handleChange(field: PluginSettingField, nextVal: string | number | boolean) {
    setValues((prev) => ({ ...prev, [field.key]: nextVal }));
    if (field.type === "secret") {
      void setPluginSecretValue(pluginId, field.key, String(nextVal));
    } else {
      setPluginSettingValue(pluginId, field.key, nextVal);
    }
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: "10px 12px",
        borderTop: "1px solid var(--overlay0, var(--overlay))",
      }}
    >
      {schema.map((field) => {
        const val = values[field.key];
        if (field.type === "boolean") {
          return (
            <div key={field.key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, color: "var(--text)" }}>{field.label}</div>
                {field.description && (
                  <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 2 }}>{field.description}</div>
                )}
              </div>
              <Toggle value={Boolean(val)} onChange={(v) => handleChange(field, v)} />
            </div>
          );
        }

        if (field.type === "secret") {
          const isShown = Boolean(revealed[field.key]);
          const strVal = String(val ?? "");
          return (
            <div key={field.key}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                <span style={{ fontSize: 11, color: "var(--text)" }}>{field.label}</span>
                <span style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", display: "flex", alignItems: "center", gap: 3 }}>
                  <KeyRound size={10} /> OS keychain
                </span>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  style={{ ...fieldInputStyle, flex: 1 }}
                  type={isShown ? "text" : "password"}
                  value={strVal}
                  onChange={(e) => handleChange(field, e.target.value)}
                  placeholder={field.placeholder ?? "Enter secret..."}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  style={smallIconBtnStyle}
                  onClick={() => setRevealed((r) => ({ ...r, [field.key]: !r[field.key] }))}
                  title={isShown ? "Hide secret" : "Show secret"}
                  aria-label={isShown ? "Hide secret" : "Show secret"}
                >
                  {isShown ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {strVal && (
                  <button
                    type="button"
                    style={smallIconBtnStyle}
                    onClick={() => handleChange(field, "")}
                    title="Clear secret"
                    aria-label="Clear secret"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              {field.description && (
                <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 3 }}>{field.description}</div>
              )}
            </div>
          );
        }

        if (field.type === "select" && field.options?.length) {
          return (
            <div key={field.key}>
              <div style={{ fontSize: 11, color: "var(--text)", marginBottom: 4 }}>{field.label}</div>
              <select
                style={fieldInputStyle}
                value={String(val ?? "")}
                onChange={(e) => handleChange(field, e.target.value)}
              >
                {field.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              {field.description && (
                <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 3 }}>{field.description}</div>
              )}
            </div>
          );
        }

        if (field.type === "number") {
          return (
            <div key={field.key}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--text)" }}>{field.label}</div>
                  {field.description && (
                    <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 2 }}>{field.description}</div>
                  )}
                </div>
                <input
                  type="number"
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  value={typeof val === "number" ? val : ""}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) handleChange(field, n);
                  }}
                  placeholder={field.placeholder}
                  style={{ ...fieldInputStyle, width: 110, textAlign: "right" }}
                />
              </div>
            </div>
          );
        }

        return (
          <div key={field.key}>
            <div style={{ fontSize: 11, color: "var(--text)", marginBottom: 4 }}>{field.label}</div>
            <input
              type="text"
              style={fieldInputStyle}
              value={String(val ?? "")}
              onChange={(e) => handleChange(field, e.target.value)}
              placeholder={field.placeholder}
            />
            {field.description && (
              <div style={{ fontSize: 10, color: "var(--subtext0, var(--muted))", marginTop: 3 }}>{field.description}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
