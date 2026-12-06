import { createContext, useContext, useState, useCallback, useRef } from "react";

interface Toast {
  id: number;
  message: string;
  type: "success" | "error" | "info" | "loading";
}

interface ToastContextValue {
  toasts: Toast[];
  addToast: (message: string, type?: Toast["type"], duration?: number) => number;
  removeToast: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const counterRef = useRef(0);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback((message: string, type: Toast["type"] = "info", duration = 3000) => {
    const id = ++counterRef.current;
    setToasts((prev) => [...prev, { id, message, type }]);
    if (type !== "loading" && duration > 0) {
      setTimeout(() => removeToast(id), duration);
    }
    return id;
  }, [removeToast]);

  return (
    <ToastContext.Provider value={{ toasts, addToast, removeToast }}>
      {children}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

function ToastContainer({ toasts, onRemove }: { toasts: Toast[]; onRemove: (id: number) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div style={containerStyle}>
      {toasts.map((t) => (
        <div key={t.id} style={{ ...toastStyle, ...typeStyle[t.type] }}>
          <span>{t.message}</span>
          {t.type !== "loading" && (
            <button onClick={() => onRemove(t.id)} style={closeBtnStyle}>
              ×
            </button>
          )}
          {t.type === "loading" && (
            <span style={{ marginLeft: 8, animation: "spin 1s linear infinite" }}>⏳</span>
          )}
        </div>
      ))}
    </div>
  );
}

const containerStyle: React.CSSProperties = {
  position: "fixed",
  bottom: 16,
  right: 16,
  zIndex: 9999,
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const toastStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  padding: "8px 12px",
  borderRadius: 6,
  fontSize: 13,
  fontWeight: 500,
  boxShadow: "0 4px 12px rgba(0,0,0,0.2)",
  minWidth: 200,
  maxWidth: 400,
};

const typeStyle: Record<Toast["type"], React.CSSProperties> = {
  success: { background: "#3b82f6", color: "#fff" },
  error: { background: "#ef4444", color: "#fff" },
  info: { background: "var(--surface, #2a2a2a)", color: "var(--text, #e0e0e0)", border: "1px solid var(--overlay, #444)" },
  loading: { background: "var(--surface, #2a2a2a)", color: "var(--text, #e0e0e0)", border: "1px solid var(--overlay, #444)" },
};

const closeBtnStyle: React.CSSProperties = {
  marginLeft: 8,
  background: "transparent",
  border: "none",
  color: "inherit",
  cursor: "pointer",
  fontSize: 16,
  padding: "0 4px",
};
