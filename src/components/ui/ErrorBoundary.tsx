import React from "react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("ErrorBoundary caught:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div style={{
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          height: "100vh", background: "var(--bg, #1e1e2e)", color: "var(--text, #cdd6f4)",
          fontFamily: "system-ui, sans-serif", padding: "2rem", textAlign: "center",
        }}>
          <h1 style={{ fontSize: "1.5rem", marginBottom: "1rem", color: "var(--red, #f38ba8)" }}>
            Something went wrong
          </h1>
          <p style={{ marginBottom: "1rem", color: "var(--subtext, #a6adc8)", maxWidth: 500 }}>
            Grimoire encountered an unexpected error. Your notes are safe on disk.
          </p>
          <pre style={{
            background: "var(--surface, #181825)", border: "1px solid var(--overlay, #313244)",
            borderRadius: 8, padding: "1rem", maxWidth: 600, overflow: "auto",
            fontSize: 12, color: "var(--peach, #fab387)", marginBottom: "1.5rem",
          }}>
            {this.state.error?.message}
          </pre>
          <button
            onClick={() => { this.setState({ hasError: false, error: null }); window.location.reload(); }}
            style={{
              background: "var(--mauve, #cba4f7)", color: "var(--bg, #1e1e2e)",
              border: "none", borderRadius: 6, padding: "8px 24px", fontSize: 14,
              cursor: "pointer", fontWeight: 600,
            }}
          >
            Reload Grimoire
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
