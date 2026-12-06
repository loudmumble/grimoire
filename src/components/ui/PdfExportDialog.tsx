import React, { useState, useEffect, useRef, useCallback } from "react";
import { FileDown, X } from "lucide-react";

export interface PdfExportSettings {
  pageSize: "A3" | "A4" | "A5" | "Legal" | "Letter" | "Tabloid" | "Ledger";
  landscape: boolean;
  marginType: "default" | "none" | "printableArea" | "custom";
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  scale: number;
  includeTitle: boolean;
}

export const DEFAULT_PDF_SETTINGS: PdfExportSettings = {
  pageSize: "A4",
  landscape: false,
  marginType: "default",
  marginTop: 36,
  marginBottom: 36,
  marginLeft: 36,
  marginRight: 36,
  scale: 100,
  includeTitle: true,
};

const PAGE_SIZES: { value: PdfExportSettings["pageSize"]; label: string }[] = [
  { value: "A3", label: "A3 (11.7 × 16.5 in)" },
  { value: "A4", label: "A4 (8.3 × 11.7 in)" },
  { value: "A5", label: "A5 (5.8 × 8.3 in)" },
  { value: "Legal", label: "Legal (8.5 × 14 in)" },
  { value: "Letter", label: "Letter (8.5 × 11 in)" },
  { value: "Tabloid", label: "Tabloid (11 × 17 in)" },
  { value: "Ledger", label: "Ledger (17 × 11 in)" },
];

interface PdfExportDialogProps {
  noteTitle: string;
  onExport: (settings: PdfExportSettings, filePath: string) => Promise<void>;
  onClose: () => void;
}

export default function PdfExportDialog({ noteTitle, onExport, onClose }: PdfExportDialogProps) {
  const [settings, setSettings] = useState<PdfExportSettings>(() => {
    try {
      const saved = localStorage.getItem("grimoire-pdf-settings");
      if (saved) return { ...DEFAULT_PDF_SETTINGS, ...JSON.parse(saved) };
    } catch { /* invalid JSON in localStorage */ }
    return DEFAULT_PDF_SETTINGS;
  });
  const [exporting, setExporting] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const exportBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    exportBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const update = useCallback(<K extends keyof PdfExportSettings>(key: K, value: PdfExportSettings[K]) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      try { localStorage.setItem("grimoire-pdf-settings", JSON.stringify(next)); } catch { /* quota exceeded */ }
      return next;
    });
  }, []);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { save } = await import("@/lib/bridge");
      const filePath = await save({
        title: "Export as PDF",
        defaultPath: noteTitle.replace(/[/\\:*?"<>|]/g, "-") + ".pdf",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });

      if (!filePath) {
        setExporting(false);
        return;
      }

      await onExport(settings, filePath);
      onClose();
    } catch (err) {
      console.error("PDF export error:", err);
      const { appAlert } = await import("./AppDialog");
      await appAlert(`PDF export failed: ${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const isCustomMargin = settings.marginType === "custom";

  return (
    <div style={overlayStyle} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} style={dialogStyle}>
        <div style={headerStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FileDown size={16} style={{ color: "var(--mauve)" }} />
            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>Export to PDF</span>
          </div>
          <button onClick={onClose} style={closeBtnStyle} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div style={bodyStyle}>
          <div style={fieldStyle}>
            <label style={labelStyle}>Note title</label>
            <div style={{ ...valueStyle, color: "var(--mauve)", fontWeight: 600 }}>{noteTitle}</div>
          </div>

          <div style={rowStyle}>
            <div style={{ ...fieldStyle, flex: 1 }}>
              <label style={labelStyle}>Page size</label>
              <select
                style={selectStyle}
                value={settings.pageSize}
                onChange={(e) => update("pageSize", e.target.value as PdfExportSettings["pageSize"])}
              >
                {PAGE_SIZES.map((ps) => (
                  <option key={ps.value} value={ps.value}>{ps.label}</option>
                ))}
              </select>
            </div>
            <div style={{ ...fieldStyle, flex: 1 }}>
              <label style={labelStyle}>Orientation</label>
              <div style={toggleRowStyle}>
                <button
                  style={!settings.landscape ? toggleActiveStyle : toggleInactiveStyle}
                  onClick={() => update("landscape", false)}
                >
                  Portrait
                </button>
                <button
                  style={settings.landscape ? toggleActiveStyle : toggleInactiveStyle}
                  onClick={() => update("landscape", true)}
                >
                  Landscape
                </button>
              </div>
            </div>
          </div>

          <div style={fieldStyle}>
            <label style={labelStyle}>Margins</label>
            <select
              style={selectStyle}
              value={settings.marginType}
              onChange={(e) => update("marginType", e.target.value as PdfExportSettings["marginType"])}
            >
              <option value="default">Default</option>
              <option value="none">None</option>
              <option value="printableArea">Minimum</option>
              <option value="custom">Custom</option>
            </select>
          </div>

          {isCustomMargin && (
            <div style={rowStyle}>
              {(["marginTop", "marginBottom", "marginLeft", "marginRight"] as const).map((key) => (
                <div key={key} style={{ ...fieldStyle, flex: 1 }}>
                  <label style={labelStyle}>
                    {key === "marginTop" ? "Top" : key === "marginBottom" ? "Bottom" : key === "marginLeft" ? "Left" : "Right"}
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <input
                      type="number"
                      min={0}
                      max={200}
                      style={numberInputStyle}
                      value={settings[key]}
                      onChange={(e) => update(key, Math.max(0, Math.min(200, parseInt(e.target.value) || 0)))}
                    />
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>px</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={fieldStyle}>
            <label style={labelStyle}>Scale</label>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <input
                type="range"
                min={25}
                max={200}
                step={5}
                style={{ flex: 1, accentColor: "var(--mauve)" }}
                value={settings.scale}
                onChange={(e) => update("scale", parseInt(e.target.value))}
              />
              <span style={{ ...valueStyle, minWidth: 40, textAlign: "right" }}>{settings.scale}%</span>
            </div>
          </div>

          <div style={fieldStyle}>
            <label style={{ ...labelStyle, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={settings.includeTitle}
                onChange={(e) => update("includeTitle", e.target.checked)}
                style={{ accentColor: "var(--mauve)" }}
              />
              Include note title as heading
            </label>
          </div>
        </div>

        <div style={footerStyle}>
          <button style={btnSecondary} onClick={onClose}>Cancel</button>
          <button ref={exportBtnRef} style={btnPrimary} onClick={handleExport} disabled={exporting}>
            {exporting ? "Exporting..." : "Export"}
          </button>
        </div>
      </div>
    </div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.5)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 99999,
};

const dialogStyle: React.CSSProperties = {
  background: "var(--surface, #1e1e2e)",
  border: "1px solid var(--overlay, #45475a)",
  borderRadius: 8,
  width: 420,
  maxWidth: "calc(100vw - 32px)",
  maxHeight: "calc(100vh - 80px)",
  overflowY: "auto",
  boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
};

const headerStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "12px 16px",
  borderBottom: "1px solid var(--overlay, #45475a)",
};

const closeBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 24,
  height: 24,
  borderRadius: 4,
  border: "none",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  padding: 0,
};

const bodyStyle: React.CSSProperties = {
  padding: "12px 16px",
  display: "flex",
  flexDirection: "column",
  gap: 12,
};

const footerStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 8,
  padding: "10px 16px",
  borderTop: "1px solid var(--overlay, #45475a)",
};

const fieldStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

const rowStyle: React.CSSProperties = {
  display: "flex",
  gap: 12,
};

const labelStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 500,
  color: "var(--subtext, #a6adc8)",
  textTransform: "uppercase",
  letterSpacing: 0.5,
};

const valueStyle: React.CSSProperties = {
  fontSize: 13,
  color: "var(--text, #cdd6f4)",
};

const selectStyle: React.CSSProperties = {
  padding: "6px 10px",
  fontSize: 13,
  background: "var(--bg, #11111b)",
  color: "var(--text, #cdd6f4)",
  border: "1px solid var(--overlay, #45475a)",
  borderRadius: 4,
  outline: "none",
  cursor: "pointer",
};

const toggleRowStyle: React.CSSProperties = {
  display: "flex",
  gap: 4,
  background: "var(--bg, #11111b)",
  borderRadius: 4,
  padding: 2,
  border: "1px solid var(--overlay, #45475a)",
};

const toggleBaseStyle: React.CSSProperties = {
  flex: 1,
  padding: "4px 10px",
  fontSize: 12,
  fontWeight: 500,
  borderRadius: 3,
  border: "none",
  cursor: "pointer",
  transition: "background 0.1s, color 0.1s",
};

const toggleActiveStyle: React.CSSProperties = {
  ...toggleBaseStyle,
  background: "var(--mauve, #cba6f7)",
  color: "var(--crust, #11111b)",
};

const toggleInactiveStyle: React.CSSProperties = {
  ...toggleBaseStyle,
  background: "transparent",
  color: "var(--muted)",
};

const numberInputStyle: React.CSSProperties = {
  width: "100%",
  padding: "4px 8px",
  fontSize: 13,
  background: "var(--bg, #11111b)",
  color: "var(--text, #cdd6f4)",
  border: "1px solid var(--overlay, #45475a)",
  borderRadius: 4,
  outline: "none",
};

const btnBase: React.CSSProperties = {
  padding: "6px 16px",
  fontSize: 12,
  fontWeight: 500,
  borderRadius: 4,
  border: "none",
  cursor: "pointer",
};

const btnPrimary: React.CSSProperties = {
  ...btnBase,
  background: "var(--mauve, #cba6f7)",
  color: "var(--crust, #11111b)",
};

const btnSecondary: React.CSSProperties = {
  ...btnBase,
  background: "var(--overlay, #45475a)",
  color: "var(--text, #cdd6f4)",
};
