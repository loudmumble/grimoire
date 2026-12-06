import React, { useEffect, useRef, useState, useCallback } from "react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { runGrimoireQuery, type QueryResultType } from "@/lib/query";

interface QueryBlockProps {
  query: string;
  lang: string;
  onNoteClick?: (noteId: string) => void;
}

// ─── SVG Charts ──────────────────────────────────────────────────────────────

function BarChart({ labels, datasets, title: _title }: Extract<QueryResultType, { type: "chart" }>) {
  const W = 480, H = 180, PX = 36, PY = 16;
  const data = datasets[0]?.data ?? [];
  const maxV = Math.max(...data, 1);
  const barW = Math.max(4, ((W - PX * 2) / Math.max(data.length, 1)) * 0.55);
  const slotW = (W - PX * 2) / Math.max(data.length, 1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", maxWidth: W, display: "block" }}>
      {data.map((v, i) => {
        const bh = Math.max(2, ((v / maxV) * (H - PY * 2 - 20)));
        const x = PX + i * slotW + (slotW - barW) / 2;
        const y = H - PY - 16 - bh;
        return (
          <g key={i}>
            <rect x={x} y={y} width={barW} height={bh} rx={2} fill="var(--mauve)" opacity={0.8} />
            <text x={x + barW / 2} y={H - PY - 2} textAnchor="middle" fontSize={9} fill="var(--muted)">{labels[i] ?? ""}</text>
            {bh > 12 && <text x={x + barW / 2} y={y - 3} textAnchor="middle" fontSize={8} fill="var(--subtext)">{v}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function LineChart({ labels, datasets }: Extract<QueryResultType, { type: "chart" }>) {
  const W = 480, H = 140, PX = 36, PY = 16;
  const data = datasets[0]?.data ?? [];
  const maxV = Math.max(...data, 1);
  const pts = data.map((v, i) => {
    const x = PX + (i / Math.max(data.length - 1, 1)) * (W - PX * 2);
    const y = PY + (1 - v / maxV) * (H - PY * 2);
    return `${x},${y}`;
  });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", maxWidth: W, display: "block" }}>
      <polyline points={pts.join(" ")} fill="none" stroke="var(--mauve)" strokeWidth={2} strokeLinejoin="round" />
      {data.map((_v, i) => {
        const [x, y] = (pts[i] ?? "0,0").split(",").map(Number);
        return (
          <g key={i}>
            <circle cx={x} cy={y} r={3} fill="var(--mauve)" />
            <text x={x} y={H - 2} textAnchor="middle" fontSize={9} fill="var(--muted)">{labels[i] ?? ""}</text>
          </g>
        );
      })}
    </svg>
  );
}

function PieChart({ labels, datasets }: Extract<QueryResultType, { type: "chart" }>) {
  const data = datasets[0]?.data ?? [];
  const total = data.reduce((s, v) => s + v, 0) || 1;
  const COLORS = ["var(--mauve)", "var(--blue)", "var(--green)", "var(--yellow)", "var(--peach)", "var(--teal)", "var(--lavender)"];
  const R = 60, CX = 80, CY = 75;
  let startAngle = -Math.PI / 2;
  const slices = data.map((v, i) => {
    const ratio = v / total;
    const isFullCircle = ratio >= 0.9999;
    const angle = ratio * Math.PI * 2;
    const x1 = CX + R * Math.cos(startAngle);
    const y1 = CY + R * Math.sin(startAngle);
    startAngle += angle;
    const x2 = CX + R * Math.cos(startAngle);
    const y2 = CY + R * Math.sin(startAngle);
    const large = angle > Math.PI ? 1 : 0;
    return {
      isFullCircle,
      path: `M${CX},${CY} L${x1},${y1} A${R},${R} 0 ${large} 1 ${x2},${y2} Z`,
      color: COLORS[i % COLORS.length],
      label: labels[i] ?? "",
      pct: Math.round(ratio * 100),
    };
  });
  return (
    <svg viewBox="0 0 240 150" style={{ width: "100%", maxWidth: 300, display: "block" }}>
      {slices.map((s, i) =>
        s.isFullCircle ? (
          <circle key={i} cx={CX} cy={CY} r={R} fill={s.color} opacity={0.85} />
        ) : (
          <path key={i} d={s.path} fill={s.color} opacity={0.85} />
        ),
      )}
      {slices.map((s, i) => (
        <g key={i}>
          <rect x={165} y={10 + i * 18} width={10} height={10} rx={2} fill={s.color} />
          <text x={180} y={20 + i * 18} fontSize={10} fill="var(--subtext)">{s.label} ({s.pct}%)</text>
        </g>
      ))}
    </svg>
  );
}

// ─── Result renderers ─────────────────────────────────────────────────────────

function ResultTable({ result, onNoteClick }: { result: Extract<QueryResultType, { type: "table" }>; onNoteClick?: (id: string) => void }) {
  const notes = useStore(useShallow((s) => s.notes));
  return (
    <div style={S.section}>
      <p style={S.resultTitle}>{result.title}</p>
      <div style={{ overflowX: "auto" }}>
        <table style={S.table}>
          <thead>
            <tr>{result.columns.map((c) => <th key={c} style={S.th}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {result.rows.map((row, i) => (
              <tr key={i} style={{ cursor: onNoteClick ? "pointer" : "default" }}>
                {row.map((cell, j) => (
                  <td key={j} style={S.td}
                    onClick={j === 0 && onNoteClick ? () => {
                      const note = notes.find(n => n.title === cell || n.id === cell);
                      if (note) onNoteClick(note.id);
                    } : undefined}
                  >{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ResultList({ result, onNoteClick }: { result: Extract<QueryResultType, { type: "list" }>; onNoteClick?: (id: string) => void }) {
  return (
    <div style={S.section}>
      <p style={S.resultTitle}>{result.title}</p>
      {result.items.map((item, i) => (
        <div key={i} style={{ ...S.listItem, cursor: item.noteId && onNoteClick ? "pointer" : "default" }}
          onClick={item.noteId && onNoteClick ? () => onNoteClick!(item.noteId!) : undefined}>
          <span style={{ color: "var(--mauve)", marginRight: 6 }}>→</span>
          <span style={{ flex: 1, color: "var(--text)" }}>{item.text}</span>
          {item.meta && <span style={{ fontSize: 11, color: "var(--muted)" }}>{item.meta}</span>}
        </div>
      ))}
    </div>
  );
}

function ResultStats({ result }: { result: Extract<QueryResultType, { type: "stats" }> }) {
  return (
    <div style={S.section}>
      <p style={S.resultTitle}>{result.title}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {result.items.map((item, i) => (
          <div key={i} style={S.statCard}>
            {item.icon && <span style={{ fontSize: 18 }}>{item.icon}</span>}
            <div style={{ fontSize: 20, fontWeight: 700, color: `var(--${item.color ?? "mauve"})` }}>{item.value}</div>
            <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{item.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ResultChart({ result }: { result: Extract<QueryResultType, { type: "chart" }> }) {
  return (
    <div style={S.section}>
      <p style={S.resultTitle}>{result.title}</p>
      {result.chartType === "bar" && <BarChart {...result} />}
      {result.chartType === "line" && <LineChart {...result} />}
      {result.chartType === "pie" && <PieChart {...result} />}
    </div>
  );
}

function ResultTimeline({ result, onNoteClick }: { result: Extract<QueryResultType, { type: "timeline" }>; onNoteClick?: (id: string) => void }) {
  return (
    <div style={S.section}>
      <p style={S.resultTitle}>{result.title}</p>
      <div style={{ position: "relative", paddingLeft: 20 }}>
        <div style={{ position: "absolute", left: 7, top: 0, bottom: 0, width: 1, background: "var(--overlay)" }} />
        {result.items.map((item, i) => (
          <div key={i} style={{ marginBottom: 12, position: "relative" }}>
            <div style={{ position: "absolute", left: -13, top: 4, width: 7, height: 7, borderRadius: "50%", background: "var(--mauve)" }} />
            <div style={{ fontSize: 10, color: "var(--muted)" }}>{item.date}</div>
            <div style={{ fontSize: 13, color: "var(--text)", cursor: item.noteId && onNoteClick ? "pointer" : "default" }}
              onClick={item.noteId && onNoteClick ? () => onNoteClick!(item.noteId!) : undefined}>
              {item.title}
            </div>
            {item.description && <div style={{ fontSize: 11, color: "var(--subtext)", marginTop: 1 }}>{item.description}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function ResultTask({ result, onNoteClick }: { result: Extract<QueryResultType, { type: "task" }>; onNoteClick?: (id: string) => void }) {
  return (
    <div style={S.section}>
      <p style={S.resultTitle}>{result.title}</p>
      {result.items.map((item, i) => (
        <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 6, cursor: item.noteId && onNoteClick ? "pointer" : "default" }}
          onClick={item.noteId && onNoteClick ? () => onNoteClick!(item.noteId!) : undefined}>
          <span style={{ color: item.done ? "var(--green)" : "var(--overlay)", fontSize: 14, marginTop: 1 }}>{item.done ? "✓" : "○"}</span>
          <span style={{ fontSize: 13, color: item.done ? "var(--muted)" : "var(--text)", textDecoration: item.done ? "line-through" : "none" }}>{item.text}</span>
        </div>
      ))}
    </div>
  );
}

// ─── Main QueryBlock component ────────────────────────────────────────────────

export default function QueryBlock({ query, lang, onNoteClick }: QueryBlockProps) {
  const { notes, agentAI } = useStore(useShallow((s) => ({ notes: s.notes, agentAI: s.agentAI })));
  const [result, setResult] = useState<QueryResultType | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  // Use refs so the run callback is stable — avoids infinite re-execution
  // when notes change during lazy loading
  const notesRef = useRef(notes);
  const agentAIRef = useRef(agentAI);
  useEffect(() => { notesRef.current = notes; }, [notes]);
  useEffect(() => { agentAIRef.current = agentAI; }, [agentAI]);

  const run = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setResult(null);
    const t0 = Date.now();
    try {
      const res = await runGrimoireQuery(query, notesRef.current, agentAIRef.current, ctrl.signal);
      setElapsed(Date.now() - t0);
      setResult(res);
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setResult({ type: "error", message: (e as Error).message });
      }
    } finally {
      if (abortRef.current === ctrl) {
        setRunning(false);
      }
    }
  }, [query]);

  // Run once on mount and when the query text changes
  useEffect(() => { run(); return () => abortRef.current?.abort(); }, [run]);

  return (
    <div style={S.block}>
      {/* Header */}
      <div style={S.header}>
        <span style={S.badge}>{lang === "ask" ? "💬 ask" : "🔮 gq"}</span>
        <code style={S.queryText}>{query.length > 80 ? query.slice(0, 80) + "…" : query}</code>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          {!running && elapsed > 0 && <span style={{ fontSize: 10, color: "var(--muted)" }}>{(elapsed / 1000).toFixed(1)}s</span>}
          <button style={S.refreshBtn} onClick={run} title="Refresh query" disabled={running}>
            {running ? "⏳" : "↻"}
          </button>
        </div>
      </div>

      {/* Result */}
      {running && (
        <div style={S.spinner}>
          <span style={{ animation: "spin 1s linear infinite", display: "inline-block", marginRight: 8 }}>⏳</span>
          Running query against {notes.length} notes…
        </div>
      )}

      {result && !running && (
        <>
          {result.type === "table"    && <ResultTable    result={result} onNoteClick={onNoteClick} />}
          {result.type === "list"     && <ResultList     result={result} onNoteClick={onNoteClick} />}
          {result.type === "stats"    && <ResultStats    result={result} />}
          {result.type === "chart"    && <ResultChart    result={result} />}
          {result.type === "timeline" && <ResultTimeline result={result} onNoteClick={onNoteClick} />}
          {result.type === "task"     && <ResultTask     result={result} onNoteClick={onNoteClick} />}
          {result.type === "summary"  && (
            <div style={S.section}>
              <p style={S.resultTitle}>{result.title}</p>
              <p style={{ fontSize: 13, color: "var(--text)", lineHeight: 1.7 }}>{result.text}</p>
            </div>
          )}
          {result.type === "error" && (
            <div style={{ padding: "10px 14px", color: "var(--red)", fontSize: 12, fontFamily: "monospace" }}>
              ⚠ {result.message}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  block: {
    background: "var(--surface)", border: "1px solid var(--overlay)",
    borderLeft: "3px solid var(--mauve)", borderRadius: "0 6px 6px 0",
    margin: "1em 0", overflow: "hidden",
  },
  header: {
    display: "flex", alignItems: "center", gap: 8,
    padding: "6px 10px", borderBottom: "1px solid var(--overlay)",
    background: "color-mix(in srgb, var(--mauve) 6%, var(--surface))",
  },
  badge: {
    fontSize: 10, fontWeight: 700, color: "var(--mauve)",
    background: "var(--overlay)", padding: "2px 6px", borderRadius: 4,
    flexShrink: 0,
  },
  queryText: {
    fontSize: 11, color: "var(--subtext)", fontFamily: "monospace",
    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
  },
  refreshBtn: {
    fontSize: 14, color: "var(--muted)", cursor: "pointer",
    background: "none", padding: "2px 4px", borderRadius: 4,
    lineHeight: 1,
  },
  spinner: {
    padding: "14px 14px", fontSize: 12, color: "var(--muted)",
    display: "flex", alignItems: "center",
  },
  section: { padding: "10px 14px" },
  resultTitle: {
    fontSize: 11, fontWeight: 600, color: "var(--mauve)",
    letterSpacing: "0.05em", textTransform: "uppercase", marginBottom: 8,
  },
  table: { width: "100%", borderCollapse: "collapse", fontSize: 12 },
  th: {
    textAlign: "left", padding: "4px 8px", fontSize: 10, fontWeight: 600,
    color: "var(--muted)", letterSpacing: "0.05em", textTransform: "uppercase",
    borderBottom: "1px solid var(--overlay)",
  },
  td: {
    padding: "5px 8px", color: "var(--text)", borderBottom: "1px solid var(--surface)",
    verticalAlign: "top",
  },
  listItem: {
    display: "flex", alignItems: "center", padding: "4px 0",
    borderBottom: "1px solid var(--surface)", fontSize: 13,
  },
  statCard: {
    background: "var(--overlay)", borderRadius: 6, padding: "10px 14px",
    textAlign: "center", minWidth: 90,
  },
};
