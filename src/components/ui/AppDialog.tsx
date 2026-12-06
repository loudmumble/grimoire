/**
 * In-app replacement for window.prompt/confirm/alert.
 * WebKitGTK on Wayland suppresses native browser dialogs, so these
 * are required for all user-facing prompts on Linux.
 *
 * Usage:
 *   import { appPrompt, appConfirm, appAlert } from "@/components/ui/AppDialog";
 *   const name = await appPrompt("Enter name:", "default");
 *   const ok = await appConfirm("Delete this?");
 *   await appAlert("Done!");
 */
import React, { useState, useEffect, useRef, useCallback } from "react";

// --- Public API (promise-based, callable from anywhere) ---

type DialogRequest =
  | { id: number; type: "prompt"; message: string; defaultValue: string; resolve: (value: string | null) => void }
  | { id: number; type: "confirm"; message: string; resolve: (value: boolean) => void }
  | { id: number; type: "alert"; message: string; resolve: () => void };

let nextDialogId = 1;

let pushDialog: (req: DialogRequest) => void = () => {
  console.warn("AppDialog not mounted — falling back to native dialog");
};

export function appPrompt(message: string, defaultValue = ""): Promise<string | null> {
  return new Promise((resolve) => {
    pushDialog({ id: nextDialogId++, type: "prompt", message, defaultValue, resolve });
  });
}

export function appConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    pushDialog({ id: nextDialogId++, type: "confirm", message, resolve });
  });
}

export function appAlert(message: string): Promise<void> {
  return new Promise((resolve) => {
    pushDialog({ id: nextDialogId++, type: "alert", message, resolve });
  });
}

// --- Dialog Component (mount once in App.tsx) ---

export default function AppDialogHost() {
  const [queue, setQueue] = useState<DialogRequest[]>([]);
  const current = queue[0] ?? null;

  useEffect(() => {
    pushDialog = (req) => setQueue((q) => [...q, req]);
    return () => { pushDialog = () => { /* component unmounted — no-op fallback */ }; };
  }, []);

  const dismiss = useCallback(() => {
    setQueue((q) => q.slice(1));
  }, []);

  if (!current) return null;

  return (
    <div style={overlayStyle} onMouseDown={(e) => e.target === e.currentTarget && handleCancel()}>
      {current.type === "prompt" && (
        <PromptDialog
          key={current.id}
          message={current.message}
          defaultValue={current.defaultValue}
          onSubmit={(val) => { current.resolve(val); dismiss(); }}
          onCancel={() => { current.resolve(null); dismiss(); }}
        />
      )}
      {current.type === "confirm" && (
        <ConfirmDialog
          key={current.id}
          message={current.message}
          onConfirm={() => { current.resolve(true); dismiss(); }}
          onCancel={() => { current.resolve(false); dismiss(); }}
        />
      )}
      {current.type === "alert" && (
        <AlertDialog
          key={current.id}
          message={current.message}
          onOk={() => { (current.resolve as () => void)(); dismiss(); }}
        />
      )}
    </div>
  );
}

function handleCancel() {
  // clicking overlay does nothing — user must use buttons
}

// --- Individual dialog types ---

function PromptDialog({ message, defaultValue, onSubmit, onCancel }: {
  message: string; defaultValue: string;
  onSubmit: (value: string) => void; onCancel: () => void;
}) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onCancel(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onCancel]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); onSubmit(value); }
    if (e.key === "Escape") { e.preventDefault(); onCancel(); }
  };

  return (
    <div style={dialogStyle}>
      <div style={messageStyle}>{message}</div>
      <input
        ref={inputRef}
        className="app-dialog-input"
        style={inputStyle}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div style={buttonRow}>
        <button type="button" style={btnSecondary} onClick={onCancel}>Cancel</button>
        <button type="button" style={btnPrimary} onClick={() => onSubmit(value)}>OK</button>
      </div>
    </div>
  );
}

function ConfirmDialog({ message, onConfirm, onCancel }: {
  message: string; onConfirm: () => void; onCancel: () => void;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { btnRef.current?.focus(); }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onCancel(); }
      if (e.key === "Enter") {
        // Respect focused button (e.g., if user tabbed to Cancel, let native click fire)
        if (document.activeElement?.tagName === "BUTTON") return;
        e.preventDefault();
        onConfirm();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onConfirm, onCancel]);

  return (
    <div style={dialogStyle}>
      <div style={messageStyle}>{message}</div>
      <div style={buttonRow}>
        <button type="button" style={btnSecondary} onClick={onCancel}>Cancel</button>
        <button type="button" ref={btnRef} style={btnDanger} onClick={onConfirm}>Confirm</button>
      </div>
    </div>
  );
}

function AlertDialog({ message, onOk }: { message: string; onOk: () => void }) {
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { btnRef.current?.focus(); }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); onOk(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onOk]);

  return (
    <div style={dialogStyle}>
      <div style={messageStyle}>{message}</div>
      <div style={buttonRow}>
        <button ref={btnRef} style={btnPrimary} onClick={onOk}>OK</button>
      </div>
    </div>
  );
}

// --- Styles ---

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
  padding: "16px 20px",
  minWidth: 320,
  maxWidth: 480,
  boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
};

const messageStyle: React.CSSProperties = {
  color: "var(--text, #cdd6f4)",
  fontSize: 13,
  lineHeight: 1.5,
  marginBottom: 12,
  whiteSpace: "pre-wrap",
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "6px 10px",
  fontSize: 13,
  background: "var(--bg, #11111b)",
  color: "var(--text, #cdd6f4)",
  border: "1px solid var(--overlay, #45475a)",
  borderRadius: 4,
  outline: "none",
  marginBottom: 12,
  boxSizing: "border-box",
};

const buttonRow: React.CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 8,
};

const btnBase: React.CSSProperties = {
  padding: "5px 14px",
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

const btnDanger: React.CSSProperties = {
  ...btnBase,
  background: "var(--red, #f38ba8)",
  color: "var(--crust, #11111b)",
};
