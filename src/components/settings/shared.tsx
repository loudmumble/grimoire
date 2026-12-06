import React from "react";

// ─── Toggle Switch ────────────────────────────────────────────────────────────

export function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!value)}
      style={{
        width: 36, height: 20, borderRadius: 10, flexShrink: 0,
        background: value ? "var(--green)" : "var(--overlay0, var(--overlay))",
        position: "relative", cursor: "pointer", transition: "background 0.15s",
        border: "none",
      }}
    >
      <span style={{
        position: "absolute", top: 2, left: value ? 18 : 2,
        width: 16, height: 16, borderRadius: "50%",
        background: "var(--bg)", transition: "left 0.15s",
      }} />
    </button>
  );
}

// ─── Setting Row (label left, control right) ─────────────────────────────────

export function SettingRow({
  label, description, children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "12px 0", borderBottom: "1px solid var(--overlay0, var(--overlay))",
      gap: 24,
    }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, color: "var(--text)", fontWeight: 500 }}>{label}</div>
        {description && (
          <div style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginTop: 2, lineHeight: 1.4 }}>
            {description}
          </div>
        )}
      </div>
      <div style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
        {children}
      </div>
    </div>
  );
}

// ─── Section Header ───────────────────────────────────────────────────────────

export function SectionHeader({ title }: { title: string }) {
  return (
    <h3 style={{
      fontSize: 14, fontWeight: 600, color: "var(--text)",
      marginTop: 24, marginBottom: 4, paddingBottom: 8,
    }}>
      {title}
    </h3>
  );
}

// ─── Dropdown ─────────────────────────────────────────────────────────────────

export function Dropdown<T extends string>({
  value, options, onChange, width = 180,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  width?: number;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      style={{
        width, padding: "5px 8px", borderRadius: 6, fontSize: 12,
        background: "var(--surface0, var(--overlay))", color: "var(--text)",
        border: "1px solid var(--overlay0, var(--overlay))", cursor: "pointer",
        appearance: "auto",
      }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

// ─── Number Input with +/- ────────────────────────────────────────────────────

export function NumberInput({
  value, onChange, min, max, step = 1, width = 100, suffix,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  width?: number;
  suffix?: string;
}) {
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      <button
        onClick={() => onChange(clamp(value - step))}
        style={numBtnStyle}
        disabled={value <= min}
      >-</button>
      <input
        type="number"
        value={value}
        onChange={(e) => {
          const n = parseFloat(e.target.value);
          if (!isNaN(n)) onChange(clamp(n));
        }}
        min={min}
        max={max}
        step={step}
        style={{
          width, padding: "5px 8px", borderRadius: 6, fontSize: 12,
          background: "var(--surface0, var(--overlay))", color: "var(--text)",
          border: "1px solid var(--overlay0, var(--overlay))", textAlign: "center",
        }}
      />
      {suffix && <span style={{ fontSize: 11, color: "var(--subtext0, var(--muted))" }}>{suffix}</span>}
      <button
        onClick={() => onChange(clamp(value + step))}
        style={numBtnStyle}
        disabled={value >= max}
      >+</button>
    </div>
  );
}

const numBtnStyle: React.CSSProperties = {
  width: 26, height: 26, borderRadius: 6, fontSize: 14, fontWeight: 600,
  background: "var(--surface0, var(--overlay))", color: "var(--text)",
  border: "1px solid var(--overlay0, var(--overlay))", cursor: "pointer",
  display: "flex", alignItems: "center", justifyContent: "center",
};

// ─── Text Input ───────────────────────────────────────────────────────────────

export function TextInput({
  value, onChange, placeholder, type = "text", width = 220,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: "text" | "password";
  width?: number;
}) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      autoComplete="off"
      style={{
        width, padding: "5px 10px", borderRadius: 6, fontSize: 12,
        background: "var(--surface0, var(--overlay))", color: "var(--text)",
        border: "1px solid var(--overlay0, var(--overlay))",
      }}
    />
  );
}
