import { useState, useEffect, useCallback, useRef } from "react";
import { RotateCcw, Search } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import type { HotkeyBinding } from "@/store";
import { SectionHeader } from "./shared";

function formatKeyCombo(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");
  parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return parts.join("+");
}

interface ConflictInfo {
  hotkeyId: string;
  label: string;
}

function findConflict(
  combo: string,
  editingId: string,
  hotkeys: HotkeyBinding[],
): ConflictInfo | null {
  const match = hotkeys.find(
    (h) => h.id !== editingId && h.binding === combo,
  );
  if (!match) return null;
  return { hotkeyId: match.id, label: match.label };
}

export default function HotkeySettings() {
  const { hotkeys, setHotkeys, resetHotkey } = useStore(useShallow((s) => ({ hotkeys: s.hotkeys, setHotkeys: s.setHotkeys, resetHotkey: s.resetHotkey })));
  const [filter, setFilter] = useState("");

  // Recording state
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [pendingCombo, setPendingCombo] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);

  // Ref so the keydown handler always sees latest hotkeys without re-registering
  const hotkeysRef = useRef(hotkeys);
  hotkeysRef.current = hotkeys;

  const cancelRecording = useCallback(() => {
    setRecordingId(null);
    setPendingCombo(null);
    setConflict(null);
  }, []);

  const applyBinding = useCallback(
    (id: string, combo: string, conflictWith: ConflictInfo | null) => {
      const updated = hotkeysRef.current.map((h) => {
        if (h.id === id) return { ...h, binding: combo };
        // Clear the conflicting binding if the user chose to overwrite
        if (conflictWith && h.id === conflictWith.hotkeyId)
          return { ...h, binding: "" };
        return h;
      });
      setHotkeys(updated);
      cancelRecording();
    },
    [setHotkeys, cancelRecording],
  );

  // Global keydown handler while recording
  useEffect(() => {
    if (!recordingId) return;

    function handleKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();

      // Escape cancels
      if (e.key === "Escape") {
        cancelRecording();
        return;
      }

      // If a pending combo exists and user presses Enter, confirm it
      if (e.key === "Enter" && pendingCombo && recordingId) {
        applyBinding(recordingId, pendingCombo, conflict);
        return;
      }

      const combo = formatKeyCombo(e);
      if (!combo) return; // bare modifier press — wait for more

      const found = findConflict(combo, recordingId ?? "", hotkeysRef.current);
      if (found) {
        setPendingCombo(combo);
        setConflict(found);
      } else {
        // No conflict — apply immediately
        applyBinding(recordingId ?? "", combo, null);
      }
    }

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [recordingId, pendingCombo, conflict, cancelRecording, applyBinding]);

  const filtered = hotkeys.filter(
    (h) =>
      h.label.toLowerCase().includes(filter.toLowerCase()) ||
      h.binding.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div>
      <SectionHeader title="Hotkeys" />

      {/* Search filter */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 12px",
          borderRadius: 6,
          marginBottom: 16,
          background: "var(--surface0, var(--overlay))",
          border: "1px solid var(--overlay0, var(--overlay))",
        }}
      >
        <Search size={14} color="var(--subtext0, var(--muted))" />
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter hotkeys..."
          style={{
            flex: 1,
            fontSize: 12,
            color: "var(--text)",
            background: "transparent",
            border: "none",
            outline: "none",
          }}
        />
      </div>

      {/* Hotkey rows */}
      <div style={{ display: "flex", flexDirection: "column" }}>
        {filtered.map((hotkey) => {
          const isRecording = recordingId === hotkey.id;
          const hasConflict = isRecording && conflict !== null;

          return (
            <div key={hotkey.id}>
              <div
                onClick={() => {
                  if (!isRecording) {
                    cancelRecording();
                    setRecordingId(hotkey.id);
                  }
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 8px",
                  borderBottom: "1px solid var(--overlay0, var(--overlay))",
                  borderRadius: isRecording ? 6 : 0,
                  cursor: "pointer",
                  transition: "background 0.15s, border-color 0.15s",
                  background: isRecording
                    ? "color-mix(in srgb, var(--mauve) 12%, transparent)"
                    : "transparent",
                  outline: isRecording
                    ? "1.5px solid var(--mauve)"
                    : "none",
                  animation: isRecording ? "hotkey-pulse 1.5s ease-in-out infinite" : "none",
                }}
              >
                <span
                  style={{ fontSize: 13, color: "var(--text)", flex: 1 }}
                >
                  {hotkey.label}
                </span>

                <div
                  style={{ display: "flex", alignItems: "center", gap: 8 }}
                >
                  {isRecording && !pendingCombo ? (
                    <span
                      style={{
                        fontSize: 11,
                        fontFamily: "monospace",
                        color: "var(--mauve)",
                        background:
                          "color-mix(in srgb, var(--mauve) 8%, var(--surface0, var(--overlay)))",
                        padding: "3px 8px",
                        borderRadius: 4,
                        whiteSpace: "nowrap",
                      }}
                    >
                      Press a key combination...
                    </span>
                  ) : isRecording && pendingCombo ? (
                    <span
                      style={{
                        fontSize: 11,
                        fontFamily: "monospace",
                        color: "var(--mauve)",
                        background:
                          "color-mix(in srgb, var(--mauve) 8%, var(--surface0, var(--overlay)))",
                        padding: "3px 8px",
                        borderRadius: 4,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {pendingCombo}
                    </span>
                  ) : (
                    <span
                      style={{
                        fontSize: 11,
                        fontFamily: "monospace",
                        color: "var(--lavender)",
                        background: "var(--surface0, var(--overlay))",
                        padding: "3px 8px",
                        borderRadius: 4,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {hotkey.binding || "Unset"}
                    </span>
                  )}

                  {hotkey.binding !== hotkey.defaultBinding && !isRecording && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        resetHotkey(hotkey.id);
                      }}
                      title="Reset to default"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 24,
                        height: 24,
                        borderRadius: 4,
                        cursor: "pointer",
                        background: "var(--surface0, var(--overlay))",
                        color: "var(--subtext0, var(--muted))",
                        border: "none",
                      }}
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}

                  {isRecording && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        cancelRecording();
                      }}
                      title="Cancel"
                      style={{
                        fontSize: 10,
                        padding: "2px 8px",
                        borderRadius: 4,
                        cursor: "pointer",
                        background: "var(--surface0, var(--overlay))",
                        color: "var(--subtext0, var(--muted))",
                        border: "1px solid var(--overlay0, var(--overlay))",
                      }}
                    >
                      Esc
                    </button>
                  )}
                </div>
              </div>

              {/* Conflict warning */}
              {hasConflict && conflict && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "6px 8px",
                    fontSize: 11,
                    color: "var(--peach)",
                    background:
                      "color-mix(in srgb, var(--peach) 8%, transparent)",
                    borderRadius: "0 0 6px 6px",
                    marginTop: -1,
                  }}
                >
                  <span>
                    Already used by:{" "}
                    <strong>{conflict.label}</strong>. Press{" "}
                    <strong>Enter</strong> to overwrite, <strong>Escape</strong>{" "}
                    to cancel.
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {filtered.length === 0 && (
        <p
          style={{
            fontSize: 12,
            color: "var(--subtext0, var(--muted))",
            textAlign: "center",
            padding: "20px 0",
          }}
        >
          No hotkeys match your filter.
        </p>
      )}

      {/* Pulse animation for recording state */}
      <style>{`
        @keyframes hotkey-pulse {
          0%, 100% { outline-color: var(--mauve); }
          50% { outline-color: color-mix(in srgb, var(--mauve) 40%, transparent); }
        }
      `}</style>
    </div>
  );
}
