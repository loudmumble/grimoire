import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { invoke, listen, getBridge } from "@/lib/bridge";
import {
  List, Sparkles, Link2, ArrowLeft, ExternalLink, Bot, CalendarDays,
  ChevronLeft, ChevronRight, Clipboard, Check, Loader2, Send,
  Zap, Maximize2, Pencil, RefreshCw, CheckSquare, GitBranch, Hash, Database,
  Wand2, MessageSquareText, ChevronDown, Search, Navigation, ChevronsUpDown, ChevronsDownUp, type LucideIcon,
  Library, FileText,
} from "lucide-react";
import { useStore, Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { streamChat, type ChatMessage } from "@/lib/aiClient";
import { buildVaultRagMessages, buildActiveNoteRagMessages, type RagSource } from "@/lib/ragPrompt";
import {
  buildUntrustedDataSystemRule,
  createPromptBoundary,
  encapsulateUntrustedData,
  parseNoteProvenance,
  stripRemoteMarkdownImages,
  type NoteTrustTier,
} from "@/lib/security";
import { linkifyMentions } from "@/lib/unlinkedMentions";
import { writeNote } from "@/lib/vault";
import { extractNoteMeta } from "@/lib/noteMeta";
import { useSettledNoteContent, useNoteMeta, getLiveNoteContent, applyNoteContentChange } from "@/lib/liveContent";
import { toggleNoteTask, collectCarryForwardTasks } from "@/lib/taskToggle";

// ─── Tab registry ─────────────────────────────────────────────────────────────

type PanelTab = "outline" | "connections" | "ai-links" | "backlinks" | "outgoing" | "ai" | "calendar" | "tasks" | "git" | "tags";

const ALL_TABS: { id: PanelTab; Icon: LucideIcon; label: string; accent: string }[] = [
  { id: "outline",     Icon: List,          label: "Outline",           accent: "var(--lavender)" },
  { id: "connections", Icon: Sparkles,       label: "Smart Connections", accent: "var(--mauve)"    },
  { id: "ai-links",    Icon: Link2,          label: "AI Link Suggest",   accent: "var(--teal)"     },
  { id: "backlinks",   Icon: ArrowLeft,      label: "Backlinks",         accent: "var(--lavender)" },
  { id: "outgoing",    Icon: ExternalLink,   label: "Outgoing Links",    accent: "var(--blue)"     },
  { id: "ai",          Icon: Bot,            label: "AI Assistant",      accent: "var(--mauve)"    },
  { id: "calendar",    Icon: CalendarDays,   label: "Calendar",          accent: "var(--yellow)"   },
  { id: "tasks",       Icon: CheckSquare,    label: "Tasks",             accent: "var(--green)"    },
  { id: "tags",        Icon: Hash,           label: "Tags",              accent: "var(--pink)"     },
  { id: "git",         Icon: GitBranch,      label: "Git",               accent: "var(--peach)"    },
];

// No git binary on Android — vault sync happens externally (Syncthing/Grip
// app on the same folder), so the Git panel is desktop-only.
const getVisibleTabs = (isMobile: boolean) =>
  isMobile ? ALL_TABS.filter((t) => t.id !== "git") : ALL_TABS;

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ─── Shared micro-styles ──────────────────────────────────────────────────────

const shared: Record<string, React.CSSProperties> = {
  empty:      { padding: "20px 12px", fontSize: 11, color: "var(--muted)", textAlign: "center", lineHeight: 1.6 },
  item:       { display: "flex", alignItems: "flex-start", gap: 7, width: "100%", padding: "7px 10px", textAlign: "left", cursor: "pointer", borderBottom: "1px solid var(--overlay)" },
  title:      { fontSize: 12, color: "var(--lavender)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  snippet:    { fontSize: 10, color: "var(--muted)", lineHeight: 1.4 },
  inner:      { display: "flex", flexDirection: "column", gap: 3, minWidth: 0 },
  chip:       { display: "flex", alignItems: "center", gap: 4, padding: "3px 8px", borderRadius: 12, background: "var(--overlay)", fontSize: 11, color: "var(--subtext)", cursor: "pointer" },
};

// ─── Outline panel ────────────────────────────────────────────────────────────

function OutlinePanel({ activeNote }: { activeNote: Note }) {
  const rawContent = activeNote.content;
  
  const [search, setSearch] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [collapsedIndices, setCollapsedIndices] = useState<Set<number>>(new Set());
  const { outlineAutoScroll, setOutlineAutoScroll } = useStore(useShallow(s => ({
    outlineAutoScroll: s.outlineAutoScroll,
    setOutlineAutoScroll: s.setOutlineAutoScroll
  })));
  const [activeHeadingIndex, setActiveHeadingIndex] = useState(-1);

  const headings = useMemo(() => {
    const out: { level: number; text: string; index: number; hasChildren: boolean }[] = [];
    const body = rawContent.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
    const lines = body.split("\n");
    let idx = 0;
    let inCodeBlock = false;
    let fenceChar = "";
    let fenceLen = 0;
    for (const line of lines) {
      const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!inCodeBlock) {
          inCodeBlock = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().slice(marker.length).trim() === "") {
          inCodeBlock = false;
        }
        continue;
      }
      if (inCodeBlock) continue;
      const m = line.match(/^(#{1,6})\s+(.+)/);
      if (m) {
        out.push({ level: m[1].length, text: m[2].trim(), index: idx, hasChildren: false });
        idx++;
      }
    }
    for (let i = 0; i < out.length; i++) {
      if (i + 1 < out.length && out[i+1].level > out[i].level) {
        out[i].hasChildren = true;
      }
    }
    return out;
  }, [rawContent]);

  // Handle collapsing logic
  const visibleHeadings = useMemo(() => {
    if (search) {
      const q = search.toLowerCase();
      return headings.filter(h => h.text.toLowerCase().includes(q));
    }
    const visible = [];
    let activeCollapseLevel = -1;
    for (const h of headings) {
      if (activeCollapseLevel !== -1 && h.level > activeCollapseLevel) {
        continue;
      }
      if (activeCollapseLevel !== -1 && h.level <= activeCollapseLevel) {
        activeCollapseLevel = -1; // reset
      }
      visible.push(h);
      if (activeCollapseLevel === -1 && collapsedIndices.has(h.index)) {
        activeCollapseLevel = h.level;
      }
    }
    return visible;
  }, [headings, collapsedIndices, search]);

  const toggleCollapse = (e: React.MouseEvent, index: number) => {
    e.stopPropagation();
    setCollapsedIndices(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleCollapseAll = () => {
    if (collapsedIndices.size > 0) {
      setCollapsedIndices(new Set()); // Expand All
    } else {
      // Collapse All
      const toCollapse = new Set<number>();
      for (const h of headings) {
        if (h.hasChildren) toCollapse.add(h.index);
      }
      setCollapsedIndices(toCollapse);
    }
  };

  function scrollTo(index: number, text: string) {
    // 1. WYSIWYG Milkdown headings (by index)
    const proseHeadings = document.querySelectorAll(".grimoire-prose h1, .grimoire-prose h2, .grimoire-prose h3, .grimoire-prose h4, .grimoire-prose h5, .grimoire-prose h6");
    if (proseHeadings[index]) {
      (proseHeadings[index] as HTMLElement).scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    // 2. Read mode headings (by index)
    const readHeadings = document.querySelectorAll(".grimoire-reader-mode h1, .grimoire-reader-mode h2, .grimoire-reader-mode h3, .grimoire-reader-mode h4, .grimoire-reader-mode h5, .grimoire-reader-mode h6");
    if (readHeadings[index]) {
      (readHeadings[index] as HTMLElement).scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    // 3. Source / Vim CodeMirror heading lines
    const cmLines = document.querySelectorAll(".cm-content .cm-line");
    let headingIdx = 0;
    let firstTextMatch: HTMLElement | null = null;
    for (const el of cmLines) {
      const raw = el.textContent ?? "";
      if (/^#{1,6}\s+/.test(raw)) {
        const cleaned = raw.replace(/^#+\s*/, "").trim();
        if (headingIdx === index) {
          (el as HTMLElement).scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        if (!firstTextMatch && cleaned === text) firstTextMatch = el as HTMLElement;
        headingIdx++;
      }
    }
    if (firstTextMatch) {
      firstTextMatch.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // Auto-scroll scroll-spy
  useEffect(() => {
    if (!outlineAutoScroll) {
      setActiveHeadingIndex(-1);
      return;
    }
    const interval = setInterval(() => {
      const headingEls = document.querySelectorAll(".grimoire-prose h1, .grimoire-prose h2, .grimoire-prose h3, .grimoire-prose h4, .grimoire-prose h5, .grimoire-prose h6, .cm-content .cm-line, .grimoire-reader-mode h1, .grimoire-reader-mode h2, .grimoire-reader-mode h3, .grimoire-reader-mode h4, .grimoire-reader-mode h5, .grimoire-reader-mode h6");
      let currentIdx = -1;
      let headingCount = 0;
      for (const el of Array.from(headingEls)) {
        // Filter out CodeMirror lines that aren't headings
        if (el.classList.contains("cm-line") && !el.textContent?.match(/^#{1,6}\s+/)) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        // If the heading is within the top 150px or scrolled past, it's the active one
        if (rect.top <= 150) {
          currentIdx = headingCount;
        }
        headingCount++;
      }
      setActiveHeadingIndex(currentIdx);
    }, 200);
    return () => clearInterval(interval);
  }, [outlineAutoScroll]);

  // Sync scroll of outline panel itself
  useEffect(() => {
    if (outlineAutoScroll && activeHeadingIndex !== -1) {
      const el = document.getElementById(`outline-item-${activeHeadingIndex}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }, [outlineAutoScroll, activeHeadingIndex]);

  // Auto-follow: expand sections as they're read
  useEffect(() => {
    if (!outlineAutoScroll || activeHeadingIndex === -1) return;
    const activeLevel = headings[activeHeadingIndex]?.level;
    if (!activeLevel) return;

    // Find ancestors
    const ancestorsToUncollapse = new Set<number>();
    let currentLevel = activeLevel;
    for (let i = activeHeadingIndex - 1; i >= 0; i--) {
      if (headings[i].level < currentLevel) {
        ancestorsToUncollapse.add(headings[i].index);
        currentLevel = headings[i].level;
      }
    }

    if (ancestorsToUncollapse.size > 0) {
      setCollapsedIndices(prev => {
        const next = new Set(prev);
        let changed = false;
        for (const idx of ancestorsToUncollapse) {
          if (next.has(idx)) {
            next.delete(idx);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [outlineAutoScroll, activeHeadingIndex, headings]);

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--overlay)", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button
            title="Search Outline"
            style={{ ...shared.chip, border: "none", padding: "4px", background: showSearch ? "var(--mauve)" : "var(--overlay)", color: showSearch ? "var(--bg)" : "var(--muted)" }}
            onClick={() => { setShowSearch(!showSearch); if (showSearch) setSearch(""); }}
          >
            <Search size={10} />
          </button>
          
          <button
            title="Auto-follow current section"
            style={{ ...shared.chip, border: "none", padding: "4px", background: outlineAutoScroll ? "var(--mauve)" : "var(--overlay)", color: outlineAutoScroll ? "var(--bg)" : "var(--muted)" }}
            onClick={() => setOutlineAutoScroll(!outlineAutoScroll)}
          >
            <Navigation size={10} />
          </button>

          <button
            title={collapsedIndices.size > 0 ? "Expand All" : "Collapse All"}
            style={{ ...shared.chip, border: "none", padding: "4px", background: "var(--overlay)", color: "var(--muted)", marginLeft: "auto" }}
            onClick={toggleCollapseAll}
          >
            {collapsedIndices.size > 0 ? <ChevronsUpDown size={10} /> : <ChevronsDownUp size={10} />}
          </button>
        </div>
        
        {showSearch && (
          <div style={{ display: "flex", alignItems: "center", background: "var(--overlay)", borderRadius: 6, padding: "0 6px" }}>
            <Search size={10} color="var(--muted)" />
            <input
              autoFocus
              style={{ flex: 1, border: "none", outline: "none", background: "transparent", color: "var(--text)", fontSize: 11, padding: "4px 6px" }}
              placeholder="Search outline..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        )}
      </div>
      
      <div style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
        {headings.length === 0 ? (
          <p style={shared.empty}>No headings in this note.</p>
        ) : visibleHeadings.length === 0 ? (
          <p style={shared.empty}>No matches for "{search}".</p>
        ) : (
          visibleHeadings.map((h) => {
            const isCollapsed = collapsedIndices.has(h.index);
            const isActive = outlineAutoScroll && activeHeadingIndex === h.index;
            return (
              <div
                id={`outline-item-${h.index}`}
                key={h.index}
                role="button"
                tabIndex={0}
                title={h.text}
                style={{
                  display: "flex", alignItems: "center", gap: 4, width: "100%",
                  padding: "4px 8px", paddingLeft: 4 + (h.level - 1) * 12,
                  textAlign: "left", cursor: "pointer", border: "none",
                  background: isActive ? "var(--overlay)" : "transparent",
                  borderLeft: isActive ? "2px solid var(--mauve)" : "2px solid transparent",
                  boxSizing: "border-box",
                }}
                onClick={() => scrollTo(h.index, h.text)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    scrollTo(h.index, h.text);
                  }
                }}
              >
                <button
                  type="button"
                  style={{ width: 12, height: 12, padding: 0, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: h.hasChildren ? "pointer" : "default", opacity: h.hasChildren && !search ? 1 : 0 }}
                  onClick={h.hasChildren && !search ? (e) => toggleCollapse(e, h.index) : undefined}
                  tabIndex={h.hasChildren && !search ? 0 : -1}
                  aria-label={isCollapsed ? "Expand section" : "Collapse section"}
                >
                  {isCollapsed ? <ChevronRight size={10} color="var(--subtle)" /> : <ChevronDown size={10} color="var(--subtle)" />}
                </button>
                <span style={{ fontSize: 11, color: isActive ? "var(--mauve)" : "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, fontWeight: isActive ? 600 : 400 }}>
                  {h.text}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ─── Smart Connections panel ──────────────────────────────────────────────────

// Memoized result list to avoid re-renders when parent state changes
const ConnectionResultList = React.memo(function ConnectionResultList({
  results, openNoteRespectingSetting,
}: {
  results: { note: Note; snippet: string }[];
  openNoteRespectingSetting: (id: string) => void;
}) {
  return (
    <>
      {results.map(({ note, snippet }) => (
        <button key={note.id} style={shared.item} onClick={() => openNoteRespectingSetting(note.id)} title={note.title}>
          <Sparkles size={10} color="var(--mauve)" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={shared.inner}>
            <span style={shared.title}>{note.title}</span>
            <span style={shared.snippet}>{snippet}</span>
          </div>
        </button>
      ))}
    </>
  );
});

function ConnectionsPanel({ activeNote }: { activeNote: Note }) {
  const { notes, vaultPath, embedAI, openNoteRespectingSetting, rightSidebarTab } = useStore(useShallow((s) => ({ notes: s.notes, vaultPath: s.vaultPath, embedAI: s.embedAI, openNoteRespectingSetting: s.openNoteRespectingSetting, rightSidebarTab: s.rightSidebarTab })));
  const embedModel = embedAI.model;
  const embedUrl = embedAI.provider.baseUrl;
  const [results, setResults] = useState<{ note: Note; snippet: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [indexProgress, setIndexProgress] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const abortRef = useRef<AbortController>();
  const lastNoteIdRef = useRef<string>("");
  const isVisible = rightSidebarTab === "connections";

  // Use refs to avoid recreating find() on every content change
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const activeNoteRef = useRef(activeNote);
  activeNoteRef.current = activeNote;

  const find = useCallback(async () => {
    if (!vaultPath || document.hidden) return;
    // Cancel any in-flight search
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const note = activeNoteRef.current;
    setLoading(true);
    try {
      const raw = await invoke<{ path: string; title: string; score: number; snippet: string }[]>(
        "semantic_search",
        { vault: vaultPath, ollamaUrl: embedUrl, embedModel, query: note.title + "\n\n" + (useStore.getState().noteContent.get(note.id) ?? note.content).slice(0, 500), k: 8 }
      );
      // Check if we were aborted while waiting (a newer call replaced our controller)
      if (ctrl.signal.aborted) return;
      const currentNotes = notesRef.current;
      const mapped = raw
        .filter(r => r.path !== note.path && r.path !== note.id)
        .slice(0, 6)
        .map(r => {
          const n = currentNotes.find(n => n.path === r.path || n.id === r.path);
          return n ? { note: n, snippet: r.snippet } : null;
        })
        .filter((x): x is { note: Note; snippet: string } => x !== null);
      setResults(mapped);
      setFallback(false);
      setError(null);
    } catch (err: unknown) {
      const errMsg = String(err);
      console.warn("Semantic search failed:", err);
      setError(errMsg);
      if (ctrl.signal.aborted) return;
      // Fallback: keyword-based similarity (runs in requestIdleCallback to avoid blocking UI)
      const computeFallback = () => {
        const currentNotes = notesRef.current;
        const currentNote = activeNoteRef.current;
        const tokenize = (s: string) =>
          s.toLowerCase().replace(/[^\w\s]/g, " ").split(/\s+/).filter(w => w.length > 4);
        const st = useStore.getState();
        const aText = st.noteContent.get(currentNote.id) ?? currentNote.content;
        const aWords = new Set(tokenize(aText + " " + currentNote.title));
        if (aWords.size === 0) { setLoading(false); return; }
        const scored = currentNotes
          .filter(n => n.id !== currentNote.id)
          .map(n => {
            // Loaded notes: full text. Others: metadata snippet + tags + title
            // (notes[].content is "" for lazily loaded notes — P1-1).
            const meta = st.noteMeta.get(n.id);
            const text = st.noteContent.get(n.id) ?? (meta ? meta.snippet + " " + meta.tags.join(" ") : "");
            const bWords = tokenize(text + " " + n.title);
            const sharedCount = bWords.filter(w => aWords.has(w)).length;
            const score = sharedCount / Math.sqrt(aWords.size * bWords.length || 1);
            const snippet = (text || n.title).slice(0, 100).replace(/\n+/g, " ").trim() + "\u2026";
            return { note: n, score, snippet };
          })
          .filter(x => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 6)
          .map(({ note, snippet }) => ({ note, snippet }));
        setResults(scored);
        setFallback(true);
        setLoading(false);
      };
      if (typeof requestIdleCallback === "function") {
        requestIdleCallback(computeFallback);
        return;
      } else {
        computeFallback();
        return;
      }
    }
    setLoading(false);
  }, [vaultPath, embedUrl, embedModel]);

  const startIndexing = useCallback(async () => {
    if (!vaultPath || indexing) return;
    setIndexing(true);
    setIndexProgress("Starting...");
    try {
      await invoke<number>("index_vault", { vault: vaultPath, ollamaUrl: embedUrl, embedModel });
      setIndexProgress("");
      setError(null);
      lastNoteIdRef.current = "";
      find();
    } catch (err: unknown) {
      console.error("index_vault failed:", err);
      setError(String(err));
    } finally {
      setIndexing(false);
    }
  }, [vaultPath, embedUrl, embedModel, indexing, find]);

  // Listen for index progress events while indexing is active
  useEffect(() => {
    if (!indexing) return;
    const unlisten = listen<{ indexed: number; skipped: number; total: number; current_path: string }>(
      "index://progress",
      (event) => {
        const { indexed, skipped, total, current_path } = event.payload;
        const done = indexed + skipped;
        const name = current_path ? current_path.split(/[/\\]/).pop() ?? "" : "";
        setIndexProgress(`${done}/${total}${name ? ` — ${name}` : ""}`);
      },
    );
    return () => { unlisten.then((fn) => fn()); };
  }, [indexing]);

  // Trigger search when note changes (by ID only) or panel becomes visible
  // Content changes don't re-trigger — only note switches do
  useEffect(() => {
    if (!isVisible || document.hidden) return;
    // Only re-search when switching to a different note
    if (lastNoteIdRef.current === activeNote.id) return;
    lastNoteIdRef.current = activeNote.id;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(find, 600);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [activeNote.id, find, isVisible]);

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      {fallback && (
        <div style={{ padding: "4px 8px", fontSize: 9, color: "var(--muted)", background: "var(--overlay)", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {error ? <span style={{ color: "var(--red)" }}>{error}</span> : "keyword fallback \u00b7 vault not indexed"}
            <button style={{ ...shared.chip, padding: "1px 6px", fontSize: 9 }} onClick={startIndexing} disabled={indexing}>{indexing ? "Indexing..." : "Index now"}</button>
          </div>
          {error && (
            <div style={{ fontSize: 8, color: "var(--red)", marginTop: 2 }}>
              Make sure Ollama is running with <code style={{ background: "var(--surface)", padding: "0 3px" }}>nomic-embed-text</code> model pulled
            </div>
          )}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", padding: "4px 8px", gap: 6 }}>
        <span style={{ fontSize: 9, color: "var(--muted)", flex: 1 }}>{results.length} similar note{results.length !== 1 ? "s" : ""}</span>
        <button style={{ ...shared.chip, padding: "2px 6px" }} onClick={startIndexing} disabled={indexing} title="Index Vault">
          {indexing
            ? <Loader2 size={9} color="var(--mauve)" style={{ animation: "spin 1s linear infinite" }} />
            : <Database size={9} color="var(--muted)" />}
        </button>
        <button style={{ ...shared.chip, padding: "2px 6px" }} onClick={find} title="Refresh">
          {loading
            ? <Loader2 size={9} color="var(--mauve)" style={{ animation: "spin 1s linear infinite" }} />
            : <RefreshCw size={9} color="var(--muted)" />}
        </button>
      </div>
      {indexing && indexProgress && <div style={{ padding: "2px 8px", fontSize: 9, color: "var(--mauve)", background: "var(--overlay)", textAlign: "center" }}>{indexProgress}</div>}
      <div style={{ flex: 1, overflowY: "auto" }}>
        {loading && results.length === 0 ? (
          <div style={{ ...shared.empty, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            <Loader2 size={12} color="var(--mauve)" style={{ animation: "spin 1s linear infinite" }} />
            Searching...
          </div>
        ) : results.length === 0 ? (
          <p style={shared.empty}>No similar notes found.</p>
        ) : (
          <ConnectionResultList results={results} openNoteRespectingSetting={openNoteRespectingSetting} />
        )}
      </div>
    </div>
  );
}

// ─── AI Link Suggestions panel ────────────────────────────────────────────────

function AILinksPanel({ activeNote }: { activeNote: Note }) {
  const { notes, inlineAI } = useStore(useShallow((s) => ({ notes: s.notes, inlineAI: s.inlineAI })));
  const [kwMatches, setKwMatches] = useState<Note[]>([]);
  const [aiSuggestions, setAiSuggestions] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const existing = new Set(
      [...activeNote.content.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map(m => m[1].trim().toLowerCase())
    );
    const lower = activeNote.content.toLowerCase();
    const found = notes
      .filter(n => n.id !== activeNote.id)
      .filter(n => {
        const t = n.title.toLowerCase();
        if (existing.has(t) || t.length < 3) return false;
        return new RegExp("\\b" + escapeRe(t) + "\\b").test(lower);
      })
      .sort((a, b) => b.title.length - a.title.length)
      .slice(0, 12);
    setKwMatches(found);
  }, [activeNote.id, activeNote.content, notes]);

  useEffect(() => {
    setAiSuggestions([]);
  }, [activeNote.id]);

  async function askAI() {
    setLoading(true);
    setAiSuggestions([]);
    const existingSet = new Set(
      [...activeNote.content.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map(m => m[1].trim().toLowerCase())
    );
    const candidates = notes
      .filter(n => n.id !== activeNote.id && !existingSet.has(n.title.toLowerCase()))
      .map(n => n.title)
      .slice(0, 60);
    if (!candidates.length) { setLoading(false); return; }

    const boundary = createPromptBoundary("grimoire_link_suggest");
    const prov = parseNoteProvenance(activeNote.path, activeNote.content);
    const encNote = encapsulateUntrustedData(
      activeNote.content,
      boundary,
      { path: activeNote.path, title: activeNote.title, trust: prov.trust, source: prov.source },
      { sanitize: true, redact: true, maxChars: 900 },
    );
    const encCandidates = encapsulateUntrustedData(
      candidates.map((t) => "- " + t).join("\n"),
      boundary,
      { kind: "candidate-titles", source: "vault" },
      { sanitize: true, redact: false },
    );

    const prompt =
      "Given the enclosed note, suggest which existing candidate notes it should link to. Return ONLY a JSON array of exact candidate titles.\n\n" +
      encNote.wrapped +
      "\n\nCandidate notes:\n" +
      encCandidates.wrapped +
      '\n\nReply with only a JSON array, e.g.: ["Title A", "Title B"]';

    const candidateByLower = new Map(candidates.map((t) => [t.toLowerCase(), t]));
    try {
      let full = "";
      const stream = streamChat(inlineAI, [
        {
          role: "system",
          content:
            "Respond only with a valid JSON array of strings chosen strictly from the candidate titles list. No other text.\n\n" +
            buildUntrustedDataSystemRule(boundary),
        },
        { role: "user", content: prompt },
      ]);
      for await (const chunk of stream) full += chunk;
      const m = full.match(/\[[\s\S]*?\]/);
      if (m) {
        const arr = JSON.parse(m[0]);
        if (Array.isArray(arr)) {
          const validated = arr
            .filter((x): x is string => typeof x === "string")
            .map((t) => candidateByLower.get(t.trim().toLowerCase()))
            .filter((t): t is string => Boolean(t));
          setAiSuggestions([...new Set(validated)]);
        }
      }
    } catch (err) { console.warn("AI link suggestion unavailable:", err); }
    setLoading(false);
  }

  async function copyLink(title: string) {
    await navigator.clipboard.writeText("[[" + title + "]]");
    setCopied(title);
    setTimeout(() => setCopied(null), 2000);
  }

  const allTitles = [...new Set([...kwMatches.map(n => n.title), ...aiSuggestions])];

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div style={{ padding: "4px 8px", borderBottom: "1px solid var(--overlay)", display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ fontSize: 9, color: "var(--muted)", flex: 1 }}>{kwMatches.length} keyword match{kwMatches.length !== 1 ? "es" : ""}</span>
        <button style={shared.chip} onClick={askAI} disabled={loading} title="Ask AI for suggestions">
          {loading ? <Loader2 size={9} style={{ animation: "spin 1s linear infinite" }} /> : <Sparkles size={9} />}
          AI suggest
        </button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
        {allTitles.length === 0 ? (
          <p style={shared.empty}>No keyword matches found.<br />Try "AI suggest" above.</p>
        ) : (
          allTitles.map(title => {
            const isAI = aiSuggestions.includes(title);
            return (
              <button key={title} style={{ ...shared.item, alignItems: "center" }} onClick={() => copyLink(title)} title={"Copy [[" + title + "]]"}>
                <Link2 size={10} color={isAI ? "var(--mauve)" : "var(--teal)"} style={{ flexShrink: 0 }} />
                <span style={{ flex: 1, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {title}
                </span>
                {isAI && <span style={{ fontSize: 8, color: "var(--mauve)", background: "rgba(var(--accent-rgb), 0.12)", padding: "1px 4px", borderRadius: 4, flexShrink: 0 }}>AI</span>}
                {copied === title
                  ? <Check size={10} color="var(--green)" style={{ flexShrink: 0 }} />
                  : <Clipboard size={10} color="var(--muted)" style={{ flexShrink: 0 }} />}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

// ─── Backlinks panel ──────────────────────────────────────────────────────────

function BacklinksPanel({ activeNote }: { activeNote: Note }) {
  const { notes, vaultPath, openNoteRespectingSetting } = useStore(useShallow((s) => ({
    notes: s.notes,
    vaultPath: s.vaultPath,
    openNoteRespectingSetting: s.openNoteRespectingSetting,
  })));
  // Backlinks (notes linking here) AND unlinked mentions are both computed by
  // backend filesystem scans because note content is lazy-loaded — notes[].content
  // is empty for never-opened notes, so an in-renderer scan would miss them.
  // Both re-run on refreshKey (bumped after linkify so a new link moves a note
  // from unlinked → backlinks immediately).
  const [backlinks, setBacklinks] = useState<{ note: Note; snippet: string }[]>([]);
  const [unlinked, setUnlinked] = useState<{ note: Note; snippet: string }[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  const mapHits = useCallback((raw: { path: string; snippet: string }[]) =>
    raw
      .map((r) => { const n = notes.find((nn) => nn.path === r.path || nn.id === r.path); return n ? { note: n, snippet: r.snippet } : null; })
      .filter((x): x is { note: Note; snippet: string } => x !== null),
  [notes]);

  useEffect(() => {
    if (!vaultPath) { setBacklinks([]); return; }
    let cancelled = false;
    invoke<{ path: string; snippet: string }[]>("find_backlinks", {
      vault: vaultPath, title: activeNote.title, excludePath: activeNote.path, maxResults: 1000,
    })
      .then((raw) => { if (!cancelled) setBacklinks(mapHits(raw)); })
      .catch(() => { if (!cancelled) setBacklinks([]); });
    return () => { cancelled = true; };
  }, [vaultPath, activeNote.title, activeNote.path, mapHits, refreshKey]);

  useEffect(() => {
    if (!vaultPath || activeNote.title.trim().length < 3) { setUnlinked([]); return; }
    let cancelled = false;
    invoke<{ path: string; snippet: string }[]>("find_unlinked_mentions", {
      vault: vaultPath, title: activeNote.title, excludePath: activeNote.path, maxResults: 200,
    })
      .then((raw) => { if (!cancelled) setUnlinked(mapHits(raw)); })
      .catch(() => { if (!cancelled) setUnlinked([]); });
    return () => { cancelled = true; };
  }, [vaultPath, activeNote.title, activeNote.path, mapHits, refreshKey]);

  const linkNote = useCallback(async (n: Note) => {
    if (!vaultPath) return;
    // Live text: in-memory (incl. unsaved edits) when loaded, else disk. Reading
    // disk for an open note dropped its unsaved edits; on a read failure,
    // write nothing rather than linkify an empty string.
    let content: string;
    try { content = await getLiveNoteContent(vaultPath, n); } catch (err) { console.error(err); return; }
    const updated = linkifyMentions(content, activeNote.title);
    if (updated === content) return;
    try { await writeNote(vaultPath, n.path, updated); } catch (err) { console.error(err); return; }
    applyNoteContentChange(n.id, updated); // remounts the editor if this note is open
    useStore.getState().markSaved(n.id);
  }, [vaultPath, activeNote.title]);

  const linkAll = useCallback(async () => {
    for (const { note } of unlinked) await linkNote(note);
    setRefreshKey((k) => k + 1);
  }, [unlinked, linkNote]);

  return (
    <div style={{ flex: 1, overflowY: "auto" }}>
      {backlinks.length === 0 ? (
        <p style={shared.empty}>No notes link here.</p>
      ) : (
        backlinks.map(({ note, snippet }) => (
          <button key={note.id} style={shared.item} onClick={() => openNoteRespectingSetting(note.id)} title={note.title}>
            <ArrowLeft size={10} color="var(--lavender)" style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={shared.inner}>
              <span style={shared.title}>{note.title}</span>
              <span style={shared.snippet}>{snippet}</span>
            </div>
          </button>
        ))
      )}

      {unlinked.length > 0 && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 8px 4px", borderTop: "1px solid var(--overlay)", marginTop: 6 }}>
            <span style={{ flex: 1, fontSize: 9, fontWeight: 600, textTransform: "uppercase", color: "var(--muted)" }}>
              Unlinked mentions ({unlinked.length})
            </span>
            <button style={{ ...shared.chip, fontSize: 9 }} onClick={linkAll} title="Convert all mentions to links">
              <Link2 size={9} /> Link all
            </button>
          </div>
          {unlinked.map(({ note, snippet }) => (
            <div key={note.id} style={{ ...shared.item, cursor: "default" }}>
              <Link2 size={10} color="var(--peach)" style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={shared.inner}>
                <button
                  onClick={() => openNoteRespectingSetting(note.id)}
                  style={{ background: "none", border: "none", padding: 0, textAlign: "left", cursor: "pointer", color: "var(--text)" }}
                  title={`Open ${note.title}`}
                >
                  <span style={shared.title}>{note.title}</span>
                </button>
                <span style={shared.snippet}>{snippet}</span>
              </div>
              <button
                style={{ ...shared.chip, fontSize: 9, alignSelf: "center", flexShrink: 0 }}
                onClick={async () => { await linkNote(note); setRefreshKey((k) => k + 1); }}
                title={`Link "${activeNote.title}" in this note`}
              >
                Link
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// ─── Outgoing links panel ─────────────────────────────────────────────────────

function OutgoingPanel({ activeNote }: { activeNote: Note }) {
  const { notes, openNoteRespectingSetting } = useStore(useShallow((s) => ({ notes: s.notes, openNoteRespectingSetting: s.openNoteRespectingSetting })));

  const links = useMemo(() => {
    const titleMap = new Map(notes.map(n => [n.title.toLowerCase(), n]));
    const out: { note: Note; alias?: string }[] = [];
    const seen = new Set<string>();
    const re = /\[\[([^\]#|]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(activeNote.content)) !== null) {
      const t = m[1].trim().toLowerCase();
      if (seen.has(t)) continue;
      seen.add(t);
      const target = titleMap.get(t);
      if (target) out.push({ note: target, alias: m[2]?.trim() });
    }
    return out;
  }, [activeNote.content, notes]);

  return (
    <div style={{ flex: 1, overflowY: "auto" }}>
      {links.length === 0 ? (
        <p style={shared.empty}>No outgoing links in this note.</p>
      ) : (
        links.map(({ note, alias }) => (
          <button key={note.id} style={{ ...shared.item, alignItems: "center" }} onClick={() => openNoteRespectingSetting(note.id)} title={note.title}>
            <ExternalLink size={10} color="var(--blue)" style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {alias ? alias + " \u2192 " : ""}{note.title}
            </span>
            <span style={{ fontSize: 9, color: "var(--muted)", flexShrink: 0 }}>{note.wordCount}w</span>
          </button>
        ))
      )}
    </div>
  );
}

// ─── Mini AI chat panel ───────────────────────────────────────────────────────

interface Msg { role: "user" | "assistant"; content: string }

function AIChatPanel({ activeNote }: { activeNote: Note }) {
  const {
    inlineAI, getNoteContent, aiPromptPresets, notes, vaultPath, embedAI, openNoteRespectingSetting,
    aiToolSummarize, aiToolExpand, aiToolRewrite, aiToolTags,
  } = useStore(useShallow((s) => ({
    inlineAI: s.inlineAI,
    getNoteContent: s.getNoteContent,
    aiPromptPresets: s.aiPromptPresets,
    notes: s.notes,
    vaultPath: s.vaultPath,
    embedAI: s.embedAI,
    openNoteRespectingSetting: s.openNoteRespectingSetting,
    aiToolSummarize: s.aiToolSummarize,
    aiToolExpand: s.aiToolExpand,
    aiToolRewrite: s.aiToolRewrite,
    aiToolTags: s.aiToolTags,
  })));
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPresets, setShowPresets] = useState(false);
  const presetsRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setSources([]);
    setBusy(false);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [activeNote.id]);

  useEffect(() => {
    if (!showPresets) return;
    const handleOutside = (e: MouseEvent) => {
      if (presetsRef.current && !presetsRef.current.contains(e.target as Node)) {
        setShowPresets(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowPresets(false);
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [showPresets]);
  // "Whole vault" mode runs retrieval-augmented generation (RAG): the question
  // is embedded, the top matching notes are pulled from the semantic index, and
  // their text is injected as grounding context so the model answers FROM the
  // user's own notes and cites them. Off = chat about the current note only.
  const [vaultMode, setVaultMode] = useState(false);
  const [sources, setSources] = useState<Note[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  // Builds strictly separated `system` (instructions only) + `user` context
  // (nonce-encapsulated note/RAG chunks) for a turn. In vault mode it prefers
  // hybrid chunked RAG (`hybrid_rag_search`, falling back to `semantic_search`)
  // and returns the matched notes as clickable source chips.
  const buildActiveNoteContext = useCallback(() => {
    const noteContent = getNoteContent(activeNote.id);
    return buildActiveNoteRagMessages({
      title: activeNote.title,
      path: activeNote.path,
      content: noteContent || activeNote.content || "",
      maxChars: 12_000,
    });
  }, [getNoteContent, activeNote]);

  const buildContext = useCallback(async (
    query: string,
    useVault: boolean,
  ): Promise<{ system: string; contextMessage: string | null; sources: Note[] }> => {
    if (!useVault || !vaultPath) {
      const ctx = buildActiveNoteContext();
      return { system: ctx.system, contextMessage: ctx.contextMessage, sources: [] };
    }
    try {
      interface HybridChunkHit {
        path: string;
        title: string;
        score: number;
        snippet: string;
        headingPath?: string;
        chunkText?: string;
        trust?: NoteTrustTier;
        source?: string;
      }

      let raw: HybridChunkHit[];
      try {
        raw = await invoke<HybridChunkHit[]>(
          "hybrid_rag_search",
          {
            vault: vaultPath,
            ollamaUrl: embedAI.provider.baseUrl,
            embedModel: embedAI.model,
            query,
            topK: 8,
          },
        );
      } catch {
        raw = await invoke<HybridChunkHit[]>(
          "semantic_search",
          { vault: vaultPath, ollamaUrl: embedAI.provider.baseUrl, embedModel: embedAI.model, query, topK: 6 },
        );
      }

      const usedByPath = new Map<string, Note>();
      const ragSources: RagSource[] = [];
      for (const r of raw.slice(0, 8)) {
        const n = notes.find((nn) => nn.path === r.path || nn.id === r.path);
        if (n && !usedByPath.has(n.path)) usedByPath.set(n.path, n);
        const chunkBody = r.chunkText?.trim()
          ? r.chunkText
          : n
            ? (await getLiveNoteContent(vaultPath, n).catch(() => r.snippet ?? "")).slice(0, 1400)
            : (r.snippet ?? "");
        if (!chunkBody.trim()) continue;
        ragSources.push({
          title: n?.title ?? r.title,
          path: n?.path ?? r.path,
          heading: r.headingPath,
          content: chunkBody,
          trust: r.trust,
          source: r.source,
        });
      }
      const rag = buildVaultRagMessages(ragSources);
      return { system: rag.system, contextMessage: rag.contextMessage, sources: [...usedByPath.values()] };
    } catch (e) {
      const fallback = buildActiveNoteContext();
      return {
        system: `${fallback.system}\n\n(Note: whole-vault search was unavailable: ${String(e)})`,
        contextMessage: fallback.contextMessage,
        sources: [],
      };
    }
  }, [vaultPath, embedAI, notes, buildActiveNoteContext]);

  async function send(text: string, useVault: boolean = vaultMode) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    const isCustomInstruction = trimmed.startsWith(">");
    const effectivePrompt = isCustomInstruction ? trimmed.slice(1).trim() : trimmed;
    if (!effectivePrompt) return;

    const ctrl = new AbortController();
    abortRef.current?.abort();
    abortRef.current = ctrl;

    const hist: Msg[] = [...messages, { role: "user", content: trimmed }];
    setMessages(hist);
    setInput("");
    setBusy(true);
    const ai: Msg = { role: "assistant", content: "" };
    setMessages([...hist, ai]);
    let renderTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const { system: baseSystem, contextMessage, sources: used } = await buildContext(effectivePrompt, useVault);
      if (ctrl.signal.aborted) return;
      setSources(used);
      const system = isCustomInstruction
        ? `${baseSystem}\n\nFollow the user's custom instruction precisely when analyzing or transforming the note.`
        : baseSystem;
      const requestMessages: Msg[] = isCustomInstruction
        ? [...messages, { role: "user", content: effectivePrompt }]
        : hist;
      const chatPayload: ChatMessage[] = [
        { role: "system", content: system },
        ...(contextMessage ? [{ role: "user" as const, content: contextMessage }] : []),
        ...requestMessages,
      ];
      const stream = streamChat(inlineAI, chatPayload, ctrl.signal);
      // Batch streaming updates — render at most every 80ms to reduce re-renders
      let needsRender = false;
      for await (const chunk of stream) {
        if (ctrl.signal.aborted) break;
        ai.content += chunk;
        needsRender = true;
        if (!renderTimer) {
          renderTimer = setTimeout(() => {
            if (needsRender && !ctrl.signal.aborted) {
              setMessages([...hist, { ...ai, content: stripRemoteMarkdownImages(ai.content) }]);
              needsRender = false;
            }
            renderTimer = null;
          }, 80);
        }
      }
      // Final flush
      if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
      ai.content = stripRemoteMarkdownImages(ai.content);
      if (!ctrl.signal.aborted) setMessages([...hist, { ...ai }]);
    } catch (e) {
      if (renderTimer) { clearTimeout(renderTimer); }
      if (!ctrl.signal.aborted) {
        setMessages([...hist, { role: "assistant", content: "Error: " + String(e) }]);
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  }

  async function regenerate() {
    if (busy || messages.length < 2) return;
    const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
    if (!lastUserMsg) return;
    const lastUserIdx = messages.lastIndexOf(lastUserMsg);
    const hist = messages.slice(0, lastUserIdx);

    const ctrl = new AbortController();
    abortRef.current?.abort();
    abortRef.current = ctrl;

    setMessages(hist);
    setBusy(true);
    const ai: Msg = { role: "assistant", content: "" };
    setMessages([...hist, { role: "user", content: lastUserMsg.content }, ai]);
    let renderTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const isCustomInstruction = lastUserMsg.content.trim().startsWith(">");
      const effectivePrompt = isCustomInstruction ? lastUserMsg.content.trim().slice(1).trim() : lastUserMsg.content;
      const { system: baseSystem, contextMessage, sources: used } = await buildContext(effectivePrompt, vaultMode);
      if (ctrl.signal.aborted) return;
      setSources(used);
      const system = isCustomInstruction
        ? `${baseSystem}\n\nFollow the user's custom instruction precisely when analyzing or transforming the note.`
        : baseSystem;
      const chatPayload: ChatMessage[] = [
        { role: "system", content: system },
        ...(contextMessage ? [{ role: "user" as const, content: contextMessage }] : []),
        ...hist,
        { role: "user", content: effectivePrompt },
      ];
      const stream = streamChat(inlineAI, chatPayload, ctrl.signal);
      let needsRender = false;
      for await (const chunk of stream) {
        if (ctrl.signal.aborted) break;
        ai.content += chunk;
        needsRender = true;
        if (!renderTimer) {
          renderTimer = setTimeout(() => {
            if (needsRender && !ctrl.signal.aborted) {
              setMessages([...hist, { role: "user", content: lastUserMsg.content }, { ...ai, content: stripRemoteMarkdownImages(ai.content) }]);
              needsRender = false;
            }
            renderTimer = null;
          }, 80);
        }
      }
      if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
      ai.content = stripRemoteMarkdownImages(ai.content);
      if (!ctrl.signal.aborted) setMessages([...hist, { role: "user", content: lastUserMsg.content }, { ...ai }]);
    } catch (e) {
      if (renderTimer) { clearTimeout(renderTimer); }
      if (!ctrl.signal.aborted) {
        setMessages([...hist, { role: "user", content: lastUserMsg.content }, { role: "assistant", content: "Error: " + String(e) }]);
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  }

  const QUICK: { key: "summarize" | "tags" | "expand" | "rewrite"; enabled: boolean; icon: React.ReactNode; label: string; prompt: string; title: string }[] = [
    { key: "summarize", enabled: aiToolSummarize, icon: <Zap size={9} />,      label: "Summarize", prompt: "Summarize this note in 3 bullet points.", title: "Summarize this note" },
    { key: "tags",      enabled: aiToolTags,      icon: <RefreshCw size={9} />, label: "Tags",      prompt: "Suggest 5 relevant tags (lowercase, no #). Return as a comma-separated list.", title: "Suggest tags for this note" },
    { key: "expand",    enabled: aiToolExpand,    icon: <Maximize2 size={9} />, label: "Expand",    prompt: "Suggest 3 directions to expand this note further.", title: "Suggest ways to expand this note" },
    { key: "rewrite",   enabled: aiToolRewrite,   icon: <Pencil size={9} />,    label: "Rewrite",   prompt: "Rewrite the first paragraph to be clearer and more concise.", title: "Rewrite the first paragraph" },
  ];

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div style={{ display: "flex", gap: 4, padding: "6px 8px", flexWrap: "wrap", borderBottom: "1px solid var(--overlay)", alignItems: "center" }}>
        {/* Scope toggle: this note vs whole-vault RAG */}
        <button
          style={{
            ...shared.chip, fontSize: 10,
            background: vaultMode ? "var(--mauve)" : "var(--overlay)",
            color: vaultMode ? "var(--bg)" : "var(--text)",
          }}
          onClick={() => setVaultMode((v) => !v)}
          disabled={busy}
          title={vaultMode ? "Answering from your whole vault (semantic search). Click for this-note only." : "Answering from this note only. Click to search your whole vault."}
        >
          {vaultMode ? <Library size={9} /> : <FileText size={9} />} {vaultMode ? "Whole vault" : "This note"}
        </button>
        {QUICK.filter((q) => q.enabled).map(q => (
          <button key={q.key} style={{ ...shared.chip, fontSize: 10 }} onClick={() => send(q.prompt, false)} disabled={busy} title={q.title}>
            {q.icon} {q.label}
          </button>
        ))}
        {aiPromptPresets.length > 0 && (
          <div ref={presetsRef} style={{ position: "relative" }}>
            <button
              style={{ ...shared.chip, fontSize: 10 }}
              onClick={() => setShowPresets(!showPresets)}
              disabled={busy}
              title="AI Presets"
            >
              <Wand2 size={9} /> Presets <ChevronDown size={8} />
            </button>
            {showPresets && (
              <div style={{
                position: "absolute", top: "100%", left: 0, marginTop: 2,
                background: "var(--surface)", border: "1px solid var(--overlay)",
                borderRadius: 6, boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
                zIndex: 100, minWidth: 150, overflow: "hidden",
              }}>
                {aiPromptPresets.map((preset) => (
                  <button
                    key={preset.id}
                    onClick={() => { send(preset.prompt); setShowPresets(false); }}
                    style={{
                      display: "block", width: "100%", padding: "6px 10px",
                      textAlign: "left", fontSize: 11, color: "var(--text)",
                      background: "transparent", border: "none", cursor: "pointer",
                    }}
                    title={preset.prompt.slice(0, 50) + "..."}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button
          style={{ ...shared.chip, fontSize: 10 }}
          onClick={() => { setInput(input || "> "); }}
          disabled={busy}
          title="Type custom prompt (use > prefix for custom instructions)"
        >
          <MessageSquareText size={9} /> Custom
        </button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: "6px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
        {messages.length === 0 && (
          <p style={shared.empty}>
            {vaultMode
              ? "Ask a question and I'll answer from your whole vault, citing the notes I used."
              : "Ask anything about this note, or use quick actions above."}
          </p>
        )}
        {vaultMode && sources.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, paddingBottom: 2 }}>
            <span style={{ fontSize: 9, color: "var(--muted)", alignSelf: "center", textTransform: "uppercase", fontWeight: 600 }}>Sources:</span>
            {sources.map((n) => (
              <button
                key={n.id}
                style={{ ...shared.chip, fontSize: 10 }}
                onClick={() => openNoteRespectingSetting(n.id)}
                title={`Open ${n.title}`}
              >
                <FileText size={9} /> {n.title}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} style={{
            borderRadius: 8, padding: "7px 9px", maxWidth: "96%",
            background: m.role === "user" ? "var(--overlay)" : "rgba(var(--accent-rgb), 0.07)",
            alignSelf: m.role === "user" ? "flex-end" : "flex-start",
          }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 3 }}>
              <span style={{ fontSize: 9, fontWeight: 600, color: "var(--muted)", textTransform: "uppercase" }}>
                {m.role === "user" ? "You" : "AI"}
              </span>
              {m.role === "assistant" && i === messages.length - 1 && !busy && messages.length >= 2 && (
                <button
                  onClick={regenerate}
                  style={{ background: "none", border: "none", cursor: "pointer", padding: 2, display: "flex", alignItems: "center", color: "var(--muted)", fontSize: 9 }}
                  title="Regenerate response"
                >
                  <RefreshCw size={10} /> Regenerate
                </button>
              )}
            </div>
            <p style={{ fontSize: 11, color: "var(--text)", whiteSpace: "pre-wrap", lineHeight: 1.5, margin: 0 }}>
              {m.content || (busy && i === messages.length - 1 ? "\u258c" : "")}
            </p>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      <form
        style={{ display: "flex", gap: 6, padding: "6px 8px", borderTop: "1px solid var(--overlay)" }}
        onSubmit={e => { e.preventDefault(); send(input); }}
      >
        <input
          style={{ flex: 1, padding: "5px 8px", borderRadius: 6, background: "var(--overlay)", fontSize: 11, color: "var(--text)", border: "none", outline: "none" }}
          placeholder={vaultMode ? "Ask your whole vault\u2026" : "Ask about this note\u2026"}
          value={input}
          onChange={e => setInput(e.target.value)}
          disabled={busy}
        />
        <button
          type="submit"
          style={{ display: "flex", alignItems: "center", padding: "5px 9px", borderRadius: 6, background: "var(--mauve)", color: "var(--bg)", cursor: "pointer" }}
          disabled={busy || !input.trim()}
          title="Send message"
        >
          <Send size={12} />
        </button>
      </form>
    </div>
  );
}

// ─── Calendar panel ───────────────────────────────────────────────────────────

const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const DAY_ABBR = ["Su","Mo","Tu","We","Th","Fr","Sa"];

function CalendarPanel({ activeNote }: { activeNote: Note | null }) {
  const { notes, openNoteRespectingSetting } = useStore(useShallow((s) => ({ notes: s.notes, openNoteRespectingSetting: s.openNoteRespectingSetting })));
  const today = new Date();
  const [view, setView] = useState({ year: today.getFullYear(), month: today.getMonth() });

  const dailySet = useMemo(() => {
    const s = new Set<string>();
    for (const n of notes) {
      const m = n.path.match(/^daily\/(\d{4}-\d{2}-\d{2})\.md$/);
      if (m) s.add(m[1]);
    }
    return s;
  }, [notes]);

  const todayStr = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
  const activeDate = activeNote?.path.match(/^daily\/(\d{4}-\d{2}-\d{2})\.md$/)?.[1] ?? null;

  const firstDay = new Date(view.year, view.month, 1).getDay();
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();

  const cells: (string | null)[] = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(view.year + "-" + String(view.month + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0"));
  }

  async function navigateDay(dateStr: string) {
    const existing = notes.find(n => n.path === "daily/" + dateStr + ".md" || n.id === "daily/" + dateStr + ".md");
    if (existing) {
      openNoteRespectingSetting(existing.id);
    } else {
      const id = "daily/" + dateStr + ".md";
      const title = dateStr;
      const vp = useStore.getState().vaultPath;
      const carryTasks = vp ? await collectCarryForwardTasks(vp, dateStr) : [];
      const carrySection = carryTasks.length > 0
        ? `## Carried Forward\n\n${carryTasks.join("\n")}\n\n`
        : "";
      const content = `# ${dateStr}\n\n${carrySection}## Journal\n\n## Tasks\n\n- [ ] \n\n## Notes\n\n`;
      const now = Date.now();
      const newNote: Note = { id, title, content, path: id, wordCount: 0, createdAt: now, updatedAt: now, tags: ["daily"] };
      if (vp) {
        await writeNote(vp, id, content).catch(console.error);
        if (useStore.getState().vaultPath !== vp) return;
      }
      useStore.getState().addNote(newNote);
      openNoteRespectingSetting(id);
    }
  }

  const prevMonth = () => setView(v => { const d = new Date(v.year, v.month - 1, 1); return { year: d.getFullYear(), month: d.getMonth() }; });
  const nextMonth = () => setView(v => { const d = new Date(v.year, v.month + 1, 1); return { year: d.getFullYear(), month: d.getMonth() }; });
  const goToday   = () => setView({ year: today.getFullYear(), month: today.getMonth() });

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "8px 10px" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 8, gap: 4 }}>
        <button style={{ display: "flex", alignItems: "center", padding: "2px 5px", borderRadius: 4, cursor: "pointer", color: "var(--subtle)" }} onClick={prevMonth} title="Previous month">
          <ChevronLeft size={13} />
        </button>
        <button style={{ flex: 1, fontSize: 12, fontWeight: 600, color: "var(--text)", cursor: "pointer", textAlign: "center" }} onClick={goToday} title="Go to today">
          {MONTH_NAMES[view.month]} {view.year}
        </button>
        <button style={{ display: "flex", alignItems: "center", padding: "2px 5px", borderRadius: 4, cursor: "pointer", color: "var(--subtle)" }} onClick={nextMonth} title="Next month">
          <ChevronRight size={13} />
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 1, marginBottom: 4 }}>
        {DAY_ABBR.map(d => (
          <span key={d} style={{ fontSize: 9, color: "var(--muted)", textAlign: "center", fontWeight: 600, padding: "2px 0" }}>{d}</span>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 1 }}>
        {cells.map((dateStr, i) => {
          if (!dateStr) return <div key={"e" + i} style={{ aspectRatio: "1" }} />;
          const day = Number(dateStr.split("-")[2]);
          const has = dailySet.has(dateStr);
          const isToday = dateStr === todayStr;
          const isActive = dateStr === activeDate;
          return (
            <button
              key={dateStr}
              title={has ? "Open " + dateStr : dateStr}
              style={{
                aspectRatio: "1",
                borderRadius: 4,
                fontSize: 10,
                fontWeight: isToday || has ? 600 : 400,
                cursor: "pointer",
                display: "flex", alignItems: "center", justifyContent: "center",
                color: isToday ? "var(--bg)" : has ? "var(--text)" : "var(--subtle)",
                background: isToday ? "var(--accent)" : isActive ? "var(--overlay)" : has ? "rgba(166,227,161,0.18)" : "transparent",
                outline: isActive && !isToday ? "1px solid var(--overlay)" : "none",
              }}
              onClick={() => void navigateDay(dateStr)}
            >
              {day}
            </button>
          );
        })}
      </div>

      <div style={{ marginTop: 10, display: "flex", gap: 10, fontSize: 9, color: "var(--muted)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: "rgba(166,227,161,0.3)", display: "inline-block" }} />
          has note
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--accent)", display: "inline-block" }} />
          today
        </div>
      </div>
    </div>
  );
}

// ─── Tasks panel ─────────────────────────────────────────────────────────────

function TasksPanel({ activeNote }: { activeNote: Note | null }) {
  const { notes, noteContent, navigateToNote, tasksAutoFollow, setTasksAutoFollow, readOnlyNoteIds } = useStore(useShallow((s) => ({
    notes: s.notes,
    noteContent: s.noteContent,
    navigateToNote: s.navigateToNote,
    tasksAutoFollow: s.tasksAutoFollow,
    setTasksAutoFollow: s.setTasksAutoFollow,
    readOnlyNoteIds: s.readOnlyNoteIds,
  })));
  const [filter, setFilter] = useState<"all" | "incomplete" | "complete">("incomplete");

  const noteMeta = useNoteMeta();
  const allTasks = useMemo(() => {
    const tasks: { text: string; done: boolean; line: number; noteId: string; noteTitle: string }[] = [];
    const sourceNotes = tasksAutoFollow && activeNote ? notes.filter(n => n.id === activeNote.id) : notes;
    for (const note of sourceNotes) {
      // Prefer live content for the active note and any loaded open tabs;
      // fall back to vault-scan noteMeta for unloaded notes.
      const liveText = activeNote && note.id === activeNote.id
        ? activeNote.content
        : noteContent.get(note.id);
      const noteTasks = liveText !== undefined
        ? extractNoteMeta(liveText).tasks
        : noteMeta.get(note.id)?.tasks ?? [];
      for (const t of noteTasks) {
        tasks.push({ done: t.done, text: t.text, line: t.line, noteId: note.id, noteTitle: note.title });
      }
    }
    return tasks;
  }, [notes, noteContent, noteMeta, tasksAutoFollow, activeNote]);

  const { incomplete, complete } = useMemo(() => {
    let inc = 0, comp = 0;
    for (const t of allTasks) { if (t.done) comp++; else inc++; }
    return { incomplete: inc, complete: comp };
  }, [allTasks]);

  const filtered = filter === "all" ? allTasks
    : filter === "incomplete" ? allTasks.filter(t => !t.done)
    : allTasks.filter(t => t.done);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* Filter bar */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, padding: "8px 10px", borderBottom: "1px solid var(--overlay)" }}>
        <div style={{ display: "flex", gap: 4, width: "100%", marginBottom: 6 }}>
          {(["incomplete", "complete", "all"] as const).map(f => (
            <button key={f}
              style={{ fontSize: 10, padding: "2px 8px", borderRadius: 10, cursor: "pointer",
                background: filter === f ? "var(--green)" : "var(--overlay)",
                color: filter === f ? "var(--bg)" : "var(--muted)", fontWeight: filter === f ? 600 : 400 }}
              onClick={() => setFilter(f)}>
              {f === "incomplete" ? `Todo (${incomplete})` : f === "complete" ? `Done (${complete})` : `All (${allTasks.length})`}
            </button>
          ))}
        </div>
        <button
          title="Follow current note"
          style={{ ...shared.chip, border: "none", padding: "4px", background: tasksAutoFollow ? "var(--accent)" : "var(--overlay)", color: tasksAutoFollow ? "var(--bg)" : "var(--muted)" }}
          onClick={() => setTasksAutoFollow(!tasksAutoFollow)}
        >
          <Navigation size={10} style={{ marginRight: 4 }} />
          <span style={{ fontSize: 9 }}>Follow note</span>
        </button>
      </div>
      {/* Task list */}
      <div style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
        {filtered.length === 0 ? (
          <p style={{ padding: "20px 12px", fontSize: 11, color: "var(--muted)", textAlign: "center" }}>
            {filter === "incomplete" ? "No incomplete tasks!" : "No tasks found."}
          </p>
        ) : (
          filtered.map((task, i) => {
            const locked = readOnlyNoteIds.includes(task.noteId);
            return (
              <div
                key={`${task.noteId}:${task.line}:${i}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 6,
                  width: "100%",
                  padding: "6px 10px",
                  borderBottom: "1px solid var(--overlay)",
                  background: task.noteId === activeNote?.id ? "var(--surface)" : "transparent",
                }}
              >
                <button
                  type="button"
                  disabled={locked}
                  title={locked ? "Note is read-only" : task.done ? "Mark incomplete" : "Mark complete"}
                  aria-label={task.done ? `Mark "${task.text}" incomplete` : `Mark "${task.text}" complete`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleNoteTask(task.noteId, {
                      line: task.line + 1,
                      expectedText: task.text,
                      expectedDone: task.done,
                    });
                  }}
                  style={{
                    color: task.done ? "var(--green)" : "var(--muted)",
                    fontSize: 14,
                    lineHeight: 1,
                    flexShrink: 0,
                    marginTop: 1,
                    padding: "1px 3px",
                    borderRadius: 3,
                    cursor: locked ? "default" : "pointer",
                    opacity: locked ? 0.5 : 1,
                  }}
                >
                  {task.done ? "✓" : "○"}
                </button>
                <button
                  type="button"
                  style={{ minWidth: 0, flex: 1, textAlign: "left", cursor: "pointer" }}
                  onClick={() => navigateToNote(task.noteId, task.line + 1)}
                >
                  <div style={{ fontSize: 12, color: task.done ? "var(--muted)" : "var(--text)",
                    textDecoration: task.done ? "line-through" : "none",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {task.text}
                  </div>
                  <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 2,
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {task.noteTitle}
                  </div>
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ─── Tags panel ──────────────────────────────────────────────────────────────

function TagsPanel() {
  const { notes, openNoteRespectingSetting } = useStore(useShallow((s) => ({ notes: s.notes, openNoteRespectingSetting: s.openNoteRespectingSetting })));
  const noteMeta = useNoteMeta();
  const [filter, setFilter] = useState("");
  const [expandedTag, setExpandedTag] = useState<string | null>(null);

  const tagMap = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const note of notes) {
      // Frontmatter + inline #tags from the vault-scan metadata (P1-1).
      const allTags = new Set<string>(note.tags);
      for (const t of noteMeta.get(note.id)?.tags ?? []) allTags.add(t);
      for (const tag of allTags) {
        const arr = map.get(tag) ?? [];
        arr.push(note);
        map.set(tag, arr);
      }
    }
    return new Map([...map.entries()].sort((a, b) => b[1].length - a[1].length));
  }, [notes, noteMeta]);

  const filtered = filter
    ? [...tagMap.entries()].filter(([tag]) => tag.toLowerCase().includes(filter.toLowerCase()))
    : [...tagMap.entries()];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--overlay)" }}>
        <input
          style={{ width: "100%", padding: "4px 8px", borderRadius: 4, background: "var(--overlay)", fontSize: 11, color: "var(--text)", border: "none", outline: "none" }}
          placeholder="Filter tags..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div style={{ fontSize: 9, color: "var(--muted)", padding: "4px 10px", borderBottom: "1px solid var(--overlay)" }}>
        {tagMap.size} tag{tagMap.size !== 1 ? "s" : ""} across {notes.length} notes
      </div>
      <div style={{ flex: 1, overflowY: "auto" }}>
        {filtered.length === 0 ? (
          <p style={shared.empty}>No tags found.</p>
        ) : (
          filtered.map(([tag, tagNotes]) => (
            <div key={tag}>
              <button
                style={{ ...shared.item, alignItems: "center", background: expandedTag === tag ? "var(--overlay)" : "transparent" }}
                onClick={() => setExpandedTag(expandedTag === tag ? null : tag)}
              >
                <Hash size={10} color="var(--pink)" style={{ flexShrink: 0 }} />
                <span style={{ flex: 1, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {tag}
                </span>
                <span style={{ fontSize: 9, color: "var(--muted)", background: "var(--surface0)", padding: "1px 5px", borderRadius: 8, flexShrink: 0 }}>
                  {tagNotes.length}
                </span>
              </button>
              {expandedTag === tag && (
                <div style={{ paddingLeft: 20, borderBottom: "1px solid var(--overlay)" }}>
                  {tagNotes.map((note) => (
                    <button
                      key={note.id}
                      style={{ display: "flex", alignItems: "center", gap: 5, width: "100%", padding: "4px 8px", textAlign: "left", cursor: "pointer", fontSize: 11, color: "var(--lavender)" }}
                      onClick={() => openNoteRespectingSetting(note.id)}
                    >
                      {note.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ─── Git panel ────────────────────────────────────────────────────────────────

interface GitStatusData {
  branch: string;
  changes: { status: string; path: string; staged?: boolean }[];
  is_git_repo: boolean;
  /** Set when the git binary itself could not be run. */
  git_missing?: boolean;
}

interface GitCommitData {
  hash: string;
  short_hash: string;
  author: string;
  date: string;
  message: string;
}

/** Git's own message, without Electron's "Error invoking remote method" wrapper. */
function gitErrorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/^(?:Error: )*Error invoking remote method '[^']+': (?:Error: )*/, "");
}

function GitPanel() {
  const vaultPath = useStore(useShallow((s) => s.vaultPath));
  const [status, setStatus] = useState<GitStatusData | null>(null);
  const [log, setLog] = useState<GitCommitData[]>([]);
  const [diff, setDiff] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [stagingBusy, setStagingBusy] = useState(false);
  const [commitResult, setCommitResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [showDiff, setShowDiff] = useState(false);

  const refresh = useCallback(async () => {
    if (!vaultPath) return;
    setLoading(true);
    try {
      const [s, l] = await Promise.all([
        invoke<GitStatusData>("git_status", { vault: vaultPath }),
        invoke<GitCommitData[]>("git_log", { vault: vaultPath }),
      ]);
      setStatus(s);
      setLog(l);
    } catch {
      setStatus({ branch: "", changes: [], is_git_repo: false });
    } finally {
      setLoading(false);
    }
  }, [vaultPath]);

  useEffect(() => { refresh(); }, [refresh]);

  async function loadDiff(filePath: string, staged?: boolean) {
    if (!vaultPath) return;
    setSelectedFile(filePath);
    setShowDiff(true);
    try {
      const d = await invoke<string>("git_diff", { vault: vaultPath, filePath, cached: Boolean(staged) });
      setDiff(d);
    } catch (e) {
      setDiff(String(e));
    }
  }

  async function doCommit() {
    if (!vaultPath || !commitMsg.trim() || committing || stagingBusy) return;
    setCommitting(true);
    setCommitResult(null);
    try {
      // Read live Git index state at commit time; only stage "." if nothing is staged.
      const freshStatus = await invoke<GitStatusData>("git_status", { vault: vaultPath });
      const hasStaged = Boolean(freshStatus?.changes.some((c) => c.staged));
      if (!hasStaged) {
        await invoke("git_stage", { vault: vaultPath, filePath: "." });
      }
      const out = await invoke<string>("git_commit", { vault: vaultPath, message: commitMsg.trim() });
      setCommitResult({ ok: true, msg: out });
      setCommitMsg("");
      await refresh();
    } catch (e) {
      setCommitResult({ ok: false, msg: gitErrorText(e) });
    } finally {
      setCommitting(false);
    }
  }

  if (!vaultPath) {
    return <p style={shared.empty}>No vault open.</p>;
  }

  if (loading && !status) {
    return <p style={shared.empty}>Loading git status…</p>;
  }

  if (status && !status.is_git_repo) {
    return (
      <div style={{ padding: "16px 12px", display: "flex", flexDirection: "column", gap: 12 }}>
        <p style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.6 }}>
          {status.git_missing
            ? "Git isn't installed (or isn't on your PATH), so version control is unavailable."
            : "This vault is not a git repository."}
        </p>
        <code style={{ fontSize: 10, color: "var(--lavender)", background: "var(--overlay)", padding: "6px 8px", borderRadius: 4, wordBreak: "break-all" }}>
          {vaultPath}
        </code>
        {!status.git_missing && (
          <button
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, padding: "6px 10px", borderRadius: 5, background: "var(--peach)", color: "var(--bg)", cursor: "pointer", fontSize: 11, fontWeight: 600 }}
            onClick={async () => {
              try {
                await invoke("git_init", { vault: vaultPath });
                await refresh();
              } catch (e) {
                setCommitResult({ ok: false, msg: gitErrorText(e) });
              }
            }}
          >
            <GitBranch size={12} /> Initialise repository
          </button>
        )}
        {commitResult && !commitResult.ok && (
          <div style={{ fontSize: 10, color: "var(--red)", wordBreak: "break-word" }}>{commitResult.msg}</div>
        )}
      </div>
    );
  }

  if (showDiff && selectedFile) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: "1px solid var(--overlay)", flexShrink: 0 }}>
          <button
            style={{ fontSize: 10, color: "var(--muted)", cursor: "pointer", padding: "2px 6px", background: "var(--overlay)", borderRadius: 4 }}
            onClick={() => setShowDiff(false)}
          >
            ← Back
          </button>
          <span style={{ fontSize: 10, color: "var(--subtext)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
            {selectedFile}
          </span>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "8px 10px" }}>
          <pre style={{ fontSize: 9, color: "var(--text)", lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-all", margin: 0, fontFamily: "monospace" }}>
            {diff || "(empty diff)"}
          </pre>
        </div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, overflowY: "auto" }}>
      {/* Branch + refresh */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: "1px solid var(--overlay)", flexShrink: 0 }}>
        <GitBranch size={10} color="var(--peach)" />
        <span style={{ fontSize: 11, color: "var(--text)", fontWeight: 600, flex: 1 }}>{status?.branch || "—"}</span>
        <button
          style={{ display: "flex", alignItems: "center", padding: "2px 6px", borderRadius: 4, cursor: "pointer", color: "var(--muted)", background: "var(--overlay)", fontSize: 10 }}
          onClick={refresh}
          title="Refresh"
        >
          <RefreshCw size={10} color={loading ? "var(--mauve)" : "var(--muted)"} />
        </button>
      </div>

      {/* Uncommitted changes */}
      <div style={{ padding: "6px 0", borderBottom: "1px solid var(--overlay)", flexShrink: 0 }}>
        <div style={{ padding: "2px 10px 4px", fontSize: 9, fontWeight: 600, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
          Changes ({status?.changes.length ?? 0})
        </div>
        {status?.changes.length === 0 ? (
          <p style={{ padding: "4px 10px", fontSize: 11, color: "var(--muted)" }}>Working tree clean</p>
        ) : (
          status?.changes.map((c, i) => (
            <div
              key={i}
              style={{ display: "flex", alignItems: "center", gap: 4, width: "100%", padding: "3px 10px" }}
            >
              <button
                style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0, textAlign: "left", cursor: "pointer", background: "transparent", border: "none", padding: 0 }}
                onClick={() => loadDiff(c.path, c.staged)}
                title={`View diff: ${c.path}`}
              >
                <span style={{
                  fontSize: 9, fontWeight: 700, fontFamily: "monospace", flexShrink: 0, width: 12,
                  color: c.status === "M" ? "var(--yellow)" : c.status === "A" ? "var(--green)" : c.status === "D" ? "var(--red)" : "var(--muted)"
                }}>
                  {c.status}
                </span>
                <span style={{ fontSize: 11, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
                  {c.path}
                </span>
              </button>
              <button
                style={{
                  fontSize: 9, padding: "1px 5px", borderRadius: 3, cursor: stagingBusy || committing ? "default" : "pointer", flexShrink: 0,
                  border: "1px solid var(--overlay)", background: "transparent",
                  color: c.staged ? "var(--green)" : "var(--muted)",
                  opacity: stagingBusy || committing ? 0.5 : 1,
                }}
                disabled={stagingBusy || committing}
                title={c.staged ? `Unstage ${c.path}` : `Stage ${c.path}`}
                onClick={async () => {
                  if (!vaultPath || stagingBusy || committing) return;
                  setStagingBusy(true);
                  try {
                    await invoke(c.staged ? "git_unstage" : "git_stage", { vault: vaultPath, filePath: c.path });
                    await refresh();
                  } catch (err) {
                    setCommitResult({ ok: false, msg: gitErrorText(err) });
                  } finally {
                    setStagingBusy(false);
                  }
                }}
              >
                {c.staged ? "unstage" : "stage"}
              </button>
            </div>
          ))
        )}
      </div>

      {/* Commit form */}
      {(status?.changes.length ?? 0) > 0 && (
        <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--overlay)", flexShrink: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea
            style={{ width: "100%", fontSize: 11, color: "var(--text)", background: "var(--overlay)", border: "1px solid var(--muted)", borderRadius: 4, padding: "5px 7px", resize: "vertical", minHeight: 48, outline: "none", fontFamily: "inherit", boxSizing: "border-box" }}
            placeholder="Commit message…"
            value={commitMsg}
            onChange={e => setCommitMsg(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) doCommit(); }}
          />
          <button
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, padding: "5px 10px", borderRadius: 5, background: commitMsg.trim() && !stagingBusy ? "var(--peach)" : "var(--overlay)", color: commitMsg.trim() && !stagingBusy ? "var(--bg)" : "var(--muted)", cursor: commitMsg.trim() && !stagingBusy && !committing ? "pointer" : "default", fontSize: 11, fontWeight: 600, transition: "background 0.15s" }}
            disabled={!commitMsg.trim() || committing || stagingBusy}
            onClick={doCommit}
            title="Commit changes"
          >
            {committing ? <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} /> : <Send size={12} />}
            {committing ? "Committing…" : status?.changes.some((c) => c.staged) ? "Commit Staged" : "Commit All"}
          </button>
          {commitResult && (
            <div style={{ fontSize: 10, color: commitResult.ok ? "var(--green)" : "var(--red)", lineHeight: 1.4, wordBreak: "break-word", whiteSpace: "pre-wrap" }}>
              {commitResult.msg}
            </div>
          )}
        </div>
      )}

      {/* Recent log */}
      <div style={{ flex: 1, overflowY: "auto" }}>
        <div style={{ padding: "6px 10px 2px", fontSize: 9, fontWeight: 600, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
          Recent commits
        </div>
        {log.length === 0 ? (
          <p style={{ padding: "4px 10px", fontSize: 11, color: "var(--muted)" }}>No commits yet</p>
        ) : (
          log.map(c => (
            <div key={c.hash} style={{ padding: "5px 10px", borderBottom: "1px solid var(--overlay)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                <code style={{ fontSize: 9, color: "var(--peach)", fontFamily: "monospace", flexShrink: 0 }}>{c.short_hash}</code>
                <span style={{ fontSize: 10, color: "var(--muted)", flexShrink: 0 }}>{c.date}</span>
              </div>
              <div style={{ fontSize: 11, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={c.message}>
                {c.message}
              </div>
              <div style={{ fontSize: 9, color: "var(--muted)", marginTop: 1 }}>{c.author}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ─── Root RightSidebar component ──────────────────────────────────────────────

export default function RightSidebar({ activeNote: activeNoteProp }: { activeNote: Note | null }) {
  const { rightSidebarTab, setRightSidebarTab, rightSidebarWidth, enableAIAssistant, enableSmartConnections, pluginViews } = useStore(useShallow((s) => ({
    rightSidebarTab: s.rightSidebarTab,
    setRightSidebarTab: s.setRightSidebarTab,
    rightSidebarWidth: s.rightSidebarWidth,
    enableAIAssistant: s.enableAIAssistant,
    enableSmartConnections: s.enableSmartConnections,
    pluginViews: s.pluginViews,
  })));
  const isOpen = !!rightSidebarTab;
  // notes[].content is "" for notes loaded from disk; give every panel the
  // note's LIVE text (settled ~400ms after typing stops) instead (P1-1).
  // Short-circuit when the sidebar is closed so typing doesn't re-render it.
  const liveText = useSettledNoteContent(isOpen ? activeNoteProp?.id : undefined);
  const activeNote = useMemo(
    () => (isOpen && activeNoteProp ? { ...activeNoteProp, content: liveText } : null),
    [isOpen, activeNoteProp, liveText],
  );
  const isMobile = getBridge().isMobile;
  const visibleTabs = useMemo(() => getVisibleTabs(isMobile), [isMobile]);

  const activeTab = visibleTabs.find((t) => t.id === rightSidebarTab);

  if (!isOpen) return null;

  const activePluginView = pluginViews.find((v) => v.id === rightSidebarTab);
  const isVaultWideTab =
    rightSidebarTab === "tags" ||
    rightSidebarTab === "git" ||
    rightSidebarTab === "calendar" ||
    rightSidebarTab === "tasks" ||
    !!activePluginView;

  return (
    <div className="grimoire-right-sidebar" style={{
      display: "flex", flexDirection: "column",
      width: isMobile ? "100%" : rightSidebarWidth,
      minWidth: isMobile ? 0 : 200,
      flexShrink: 0,
      borderLeft: isMobile ? "none" : "1px solid var(--overlay)",
      background: "var(--surface)",
      height: "100%",
    }}>

      {/* Horizontal scrollable tab bar */}
      <div style={{
        display: "flex", alignItems: "center", gap: 1, padding: "4px 6px",
        borderBottom: "1px solid var(--overlay)", flexShrink: 0,
        overflowX: "auto", overflowY: "hidden",
      }}>
        {visibleTabs.map(({ id, Icon, label, accent }) => (
          <button
            type="button"
            key={id}
            title={label}
            style={{
              width: 22, height: 22,
              display: "flex", alignItems: "center", justifyContent: "center",
              borderRadius: 4, cursor: "pointer", border: "none", padding: 0, flexShrink: 0,
              background: rightSidebarTab === id ? "var(--overlay)" : "transparent",
              color: rightSidebarTab === id ? accent : "var(--subtle)",
              transition: "background 0.1s, color 0.1s",
            }}
            onClick={() => setRightSidebarTab(rightSidebarTab === id ? null : id)}
          >
            <Icon size={12} />
          </button>
        ))}

        {/* Plugin Views */}
        {pluginViews.map((view) => (
          <button
            type="button"
            key={view.id}
            title={view.title}
            style={{
              width: 22, height: 22,
              display: "flex", alignItems: "center", justifyContent: "center",
              borderRadius: 4, cursor: "pointer", border: "none", padding: 0, flexShrink: 0,
              background: rightSidebarTab === view.id ? "var(--overlay)" : "transparent",
              color: rightSidebarTab === view.id ? "var(--mauve)" : "var(--subtle)",
              transition: "background 0.1s, color 0.1s",
            }}
            onClick={() => setRightSidebarTab(rightSidebarTab === view.id ? null : view.id)}
          >
            <Database size={12} />
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button
          type="button"
          title="Hide sidebar"
          style={{ width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 4, cursor: "pointer", color: "var(--muted)", border: "none", padding: 0, flexShrink: 0, background: "transparent" }}
          onClick={() => setRightSidebarTab(null)}
        >
          <ChevronRight size={14} />
        </button>
      </div>

      {/* Panel title + content */}
      <>
          <div style={{
            padding: "5px 10px",
            fontSize: 11,
            fontWeight: 600,
            color: activeTab?.accent ?? "var(--subtext)",
            borderBottom: "1px solid var(--overlay)",
            flexShrink: 0,
          }}>
            {activeTab?.label ?? activePluginView?.title ?? "Panel"}
          </div>

          <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden", overflowX: "clip" }}>
            {activeNote && rightSidebarTab === "outline"     && <OutlinePanel     activeNote={activeNote} />}
            {activeNote && rightSidebarTab === "connections" && (enableSmartConnections ? <ConnectionsPanel activeNote={activeNote} /> : <p style={shared.empty}>Smart Connections is turned off. Enable it in Settings &gt; AI &amp; Plugins.</p>)}
            {activeNote && rightSidebarTab === "ai-links"    && <AILinksPanel     activeNote={activeNote} />}
            {activeNote && rightSidebarTab === "backlinks"   && <BacklinksPanel   activeNote={activeNote} />}
            {activeNote && rightSidebarTab === "outgoing"    && <OutgoingPanel    activeNote={activeNote} />}
            {activeNote && rightSidebarTab === "ai"          && (enableAIAssistant ? <AIChatPanel activeNote={activeNote} /> : <p style={shared.empty}>AI Assistant is disabled. Enable it in Settings &gt; AI &amp; Plugins.</p>)}
            {rightSidebarTab === "calendar"                  && <CalendarPanel    activeNote={activeNote} />}
            {rightSidebarTab === "tasks"                     && <TasksPanel       activeNote={activeNote} />}
            {rightSidebarTab === "tags"                      && <TagsPanel />}
            {!isMobile && rightSidebarTab === "git"          && <GitPanel />}

            {/* Render Plugin View if active */}
            {activePluginView && (
              <div style={{ flex: 1, overflowY: "auto", overflowX: "clip" }}>{activePluginView.render()}</div>
            )}
            {!activeNote && !isVaultWideTab && <p style={shared.empty}>Open a note to see panel content.</p>}
          </div>
        </>
    </div>
  );
}
