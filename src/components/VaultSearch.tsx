import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { Search, X, FileText, ChevronDown, ChevronRight, ArrowDownAZ, List, Filter, Sparkles } from "lucide-react";
import { useStore, Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { parseSearchQuery, matchesQuery } from "@/lib/searchParser";
import { coerceMatchArray, isValidSearchMatch } from "@/lib/searchGuards";
import { invoke } from "@/lib/bridge";

interface SemanticHit {
  path: string;
  score: number;
}

interface RustSearchMatch {
  path: string;
  line_number: number;
  line_text: string;
  match_start: number;
  match_end: number;
}

interface SearchMatch {
  note: Note;
  lineNumber: number;
  lineText: string;
  matchStart: number;
  matchEnd: number;
}

type SortMode = "matches" | "alpha" | "modified" | "created";
type SearchMode = "content" | "file" | "tag" | "path";

export default function VaultSearch({ onClose }: { onClose: () => void }) {
  const {
    notes, openNoteRespectingSetting,
    vaultSearchCollapsed, setVaultSearchCollapsed,
    vaultSearchCaseSensitive, setVaultSearchCaseSensitive,
    vaultSearchUseRegex, setVaultSearchUseRegex,
    vaultSearchSortBy, setVaultSearchSortBy,
    excludeAttachmentsFromSearch, defaultAttachmentFolder,
  } = useStore(useShallow((s) => ({
    notes: s.notes, openNoteRespectingSetting: s.openNoteRespectingSetting,
    vaultSearchCollapsed: s.vaultSearchCollapsed, setVaultSearchCollapsed: s.setVaultSearchCollapsed,
    vaultSearchCaseSensitive: s.vaultSearchCaseSensitive, setVaultSearchCaseSensitive: s.setVaultSearchCaseSensitive,
    vaultSearchUseRegex: s.vaultSearchUseRegex, setVaultSearchUseRegex: s.setVaultSearchUseRegex,
    vaultSearchSortBy: s.vaultSearchSortBy, setVaultSearchSortBy: s.setVaultSearchSortBy,
    excludeAttachmentsFromSearch: s.excludeAttachmentsFromSearch, defaultAttachmentFolder: s.defaultAttachmentFolder,
  })));
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchMode, setSearchMode] = useState<SearchMode>("content");
  const [hybridMode, setHybridMode] = useState(false);
  const [expandedNotes, setExpandedNotes] = useState<Set<string>>(new Set());
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [showModeMenu, setShowModeMenu] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 500);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const [results, setResults] = useState<SearchMatch[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [searchTop, setSearchTop] = useState(28);
  const [searchVersion, setSearchVersion] = useState(0);
  const resultsRef = useRef<HTMLDivElement>(null);
  const searchingRef = useRef(false);
  const pendingSearchRef = useRef(false);
  const notesRef = useRef(notes);
  const mountedRef = useRef(true);

  useEffect(() => { notesRef.current = notes; }, [notes]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; searchingRef.current = false; };
  }, []);

  // Position search panel below frontmatter frame.
  // The panel is position:fixed, so `top` must be a stable viewport coordinate.
  // `.grimoire-prose` is the scrolled reading-mode content — its getBoundingClientRect().top
  // goes negative once scrolled, which would push this fixed panel off-screen (the panel
  // appeared to "disappear" right after opening in reading mode). Clamp to the title-bar
  // height (28) so the panel is always visible regardless of scroll position.
  useEffect(() => {
    const prose = document.querySelector(".grimoire-prose") as HTMLElement | null;
    if (prose) {
      setSearchTop(Math.max(28, prose.getBoundingClientRect().top));
    } else {
      const fm = document.querySelector("[class*='Frontmatter']") as HTMLElement | null;
      if (fm) setSearchTop(Math.max(28, fm.getBoundingClientRect().bottom));
    }
  }, []);

  useEffect(() => {
    if (!debouncedQuery || debouncedQuery.length < 2) {
      setResults([]);
      return;
    }
    pendingSearchRef.current = searchingRef.current; // true if about to bail, false if proceeding
    if (searchingRef.current) return;
    const parsed = searchMode === "file"
      ? { raw: debouncedQuery, textQuery: "", fileFilter: debouncedQuery, contentFilter: undefined, tagFilter: undefined, pathFilter: undefined }
      : searchMode === "tag"
      ? { raw: debouncedQuery, textQuery: "", tagFilter: debouncedQuery, contentFilter: undefined, fileFilter: undefined, pathFilter: undefined }
      : searchMode === "path"
      ? { raw: debouncedQuery, textQuery: "", pathFilter: debouncedQuery, contentFilter: undefined, fileFilter: undefined, tagFilter: undefined }
      : parseSearchQuery(debouncedQuery);
    const textQ = parsed.textQuery;
    if (!textQ && !parsed.fileFilter && !parsed.contentFilter && !parsed.tagFilter && !parsed.pathFilter) {
      setResults([]);
      return;
    }

    let cancelled = false;

    let regexMatcher: RegExp | null = null;
    if (vaultSearchUseRegex && textQ) {
      try {
        regexMatcher = new RegExp(textQ, vaultSearchCaseSensitive ? "" : "i");
      } catch {
        // Invalid regex — fall back to literal search
      }
    }

    const vaultPath = useStore.getState().vaultPath;

    // `content:` is matched on disk by the backend too — notes[].content is ""
    // for lazily loaded notes, so the old client-side check matched nothing.
    const backendQuery = textQ || parsed.contentFilter || "";
    const regexToBackend = !!regexMatcher && !!textQ;

    if (backendQuery && vaultPath) {
      searchingRef.current = true;
      const currentNotes = notesRef.current;
      const mainSearch = invoke<RustSearchMatch[]>("search_vault", {
        vault: vaultPath,
        query: backendQuery,
        caseSensitive: vaultSearchCaseSensitive,
        maxResults: 300,
        // Regex is evaluated by the backend; it used to receive the pattern as
        // a literal string and return nothing to filter (P1-3).
        regex: regexToBackend,
      });
      // Text query AND content: filter → keep only files that also contain it.
      const contentSearch = textQ && parsed.contentFilter
        ? invoke<RustSearchMatch[]>("search_vault", {
            vault: vaultPath,
            query: parsed.contentFilter,
            caseSensitive: vaultSearchCaseSensitive,
            maxResults: 5000,
          })
        : null;
      const st = useStore.getState();
      const semanticPromise: Promise<SemanticHit[]> = hybridMode
        ? invoke<SemanticHit[]>("semantic_search", {
            vault: vaultPath,
            query: backendQuery,
            ollamaUrl: st.embedAI.provider.baseUrl,
            embedModel: st.embedAI.model,
            topK: 20,
          }).catch(() => [])
        : Promise.resolve([]);
      const searchPromise = Promise.all([mainSearch, contentSearch, semanticPromise]).then(([main, content, semHits]) => {
        const filtered = !content
          ? coerceMatchArray<RustSearchMatch>(main)
          : (() => {
              const paths = new Set(coerceMatchArray<RustSearchMatch>(content).map((m) => m.path));
              return coerceMatchArray<RustSearchMatch>(main).filter((m) => paths.has(m.path));
            })();
        return { keyword: filtered, semantic: Array.isArray(semHits) ? semHits : [] };
      });
      const timeoutPromise = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Search timed out")), 15000));
      Promise.race([searchPromise, timeoutPromise]).then(({ keyword: rustMatches, semantic: semHits }) => {
        if (cancelled || !mountedRef.current) {
          searchingRef.current = false;
          return;
        }
        // V5: a non-array/malformed IPC response must not crash — coerce to [].
        const safeMatches = coerceMatchArray<RustSearchMatch>(rustMatches);
        const noteMap = new Map<string, Note>();
        for (const n of currentNotes) noteMap.set(n.path, n);

        const matches: SearchMatch[] = [];
        const keywordRank = new Map<string, number>();
        for (const rm of safeMatches) {
          if (!isValidSearchMatch(rm)) continue;
          const note = noteMap.get(rm.path);
          if (!note) continue;

          if (excludeAttachmentsFromSearch) {
            const folder = defaultAttachmentFolder || "attachments";
            if (note.path.startsWith(folder + "/") || note.path === folder) continue;
          }

          if (parsed.fileFilter) {
            const filter = vaultSearchCaseSensitive ? parsed.fileFilter : parsed.fileFilter.toLowerCase();
            const title = vaultSearchCaseSensitive ? note.title : note.title.toLowerCase();
            const filename = (note.path.split("/").pop() ?? "");
            const fn2 = vaultSearchCaseSensitive ? filename : filename.toLowerCase();
            if (!title.includes(filter) && !fn2.includes(filter)) continue;
          }
          if (parsed.tagFilter) {
            const tag = vaultSearchCaseSensitive ? parsed.tagFilter : parsed.tagFilter.toLowerCase();
            if (!note.tags.some((t) => (vaultSearchCaseSensitive ? t : t.toLowerCase()).includes(tag))) continue;
          }
          if (parsed.pathFilter) {
            const pf = vaultSearchCaseSensitive ? parsed.pathFilter : parsed.pathFilter.toLowerCase();
            const np = vaultSearchCaseSensitive ? note.path : note.path.toLowerCase();
            if (!np.startsWith(pf)) continue;
          }

          if (!keywordRank.has(note.path)) keywordRank.set(note.path, keywordRank.size + 1);
          matches.push({
            note,
            lineNumber: rm.line_number,
            lineText: rm.line_text,
            matchStart: rm.match_start,
            matchEnd: rm.match_end,
          });
        }

        // Reciprocal Rank Fusion (RRF) when hybridMode is enabled
        if (hybridMode && semHits.length > 0) {
          const rrfScores = new Map<string, number>();
          for (const [p, rank] of keywordRank.entries()) {
            rrfScores.set(p, (rrfScores.get(p) ?? 0) + 1 / (60 + rank));
          }
          const attachFolder = defaultAttachmentFolder || "attachments";
          semHits.forEach((hit, idx) => {
            if (!hit?.path) return;
            const note = noteMap.get(hit.path);
            if (!note) return;
            if (excludeAttachmentsFromSearch && (note.path.startsWith(attachFolder + "/") || note.path === attachFolder)) {
              return;
            }
            if (parsed.fileFilter) {
              const needle = vaultSearchCaseSensitive ? parsed.fileFilter : parsed.fileFilter.toLowerCase();
              const hay = vaultSearchCaseSensitive ? note.title : note.title.toLowerCase();
              if (!hay.includes(needle)) return;
            }
            if (parsed.pathFilter) {
              const needle = vaultSearchCaseSensitive ? parsed.pathFilter : parsed.pathFilter.toLowerCase();
              const hay = vaultSearchCaseSensitive ? note.path : note.path.toLowerCase();
              if (!hay.includes(needle)) return;
            }
            if (parsed.tagFilter) {
              const needle = parsed.tagFilter.replace(/^#/, "").toLowerCase();
              const metaTags = useStore.getState().noteMeta.get(note.id)?.tags ?? [];
              const hasTag = note.tags.some((t) => t.toLowerCase() === needle) || metaTags.some((t) => t.toLowerCase() === needle);
              if (!hasTag) return;
            }
            rrfScores.set(hit.path, (rrfScores.get(hit.path) ?? 0) + 1 / (60 + idx + 1));
            if (!keywordRank.has(hit.path)) {
              matches.push({
                note,
                lineNumber: 1,
                lineText: `[Semantic match · ${Math.round((hit.score ?? 0) * 100)}%] ${note.title}`,
                matchStart: 0,
                matchEnd: 0,
              });
            }
          });
          matches.sort((a, b) => (rrfScores.get(b.note.path) ?? 0) - (rrfScores.get(a.note.path) ?? 0));
        }

        if (mountedRef.current) setResults(matches);
        searchingRef.current = false;
        if (mountedRef.current && pendingSearchRef.current) {
          pendingSearchRef.current = false;
          setSearchVersion(v => v + 1);
        }
      }).catch((err) => {
        if (!cancelled && mountedRef.current) {
          console.warn("Search failed:", err);
          setResults([]);
        }
        searchingRef.current = false;
        if (mountedRef.current && pendingSearchRef.current) {
          pendingSearchRef.current = false;
          setSearchVersion(v => v + 1);
        }
      });
    } else {
      let filteredNotes = notesRef.current.filter((n) => matchesQuery(n, parsed, vaultSearchCaseSensitive));
      if (excludeAttachmentsFromSearch) {
        const folder = defaultAttachmentFolder || "attachments";
        filteredNotes = filteredNotes.filter((n) => !n.path.startsWith(folder + "/") && n.path !== folder);
      }
      const matches: SearchMatch[] = [];
      for (const note of filteredNotes) {
        matches.push({
          note,
          lineNumber: 1,
          lineText: note.title,
          matchStart: 0,
          matchEnd: 0,
        });
        if (matches.length >= 500) break;
      }
      setResults(matches);
    }

    return () => { cancelled = true; };
  }, [debouncedQuery, searchMode, hybridMode, vaultSearchCaseSensitive, vaultSearchUseRegex, excludeAttachmentsFromSearch, defaultAttachmentFolder, searchVersion]);

  // Group results by note
  const grouped = useMemo(() => {
    const map = new Map<string, SearchMatch[]>();
    for (const m of results) {
      const arr = map.get(m.note.id) || [];
      arr.push(m);
      map.set(m.note.id, arr);
    }
    return map;
  }, [results]);

  // Sort grouped entries — preserve RRF fused order when hybridMode is active
  // and the user has the default "matches" relevance sort selected.
  const sortedGroups = useMemo(() => {
    const entries = [...grouped.entries()];
    switch (vaultSearchSortBy) {
      case "alpha": return entries.sort((a, b) => a[1][0].note.title.localeCompare(b[1][0].note.title));
      case "matches": return hybridMode ? entries : entries.sort((a, b) => b[1].length - a[1].length);
      case "modified": return entries.sort((a, b) => b[1][0].note.updatedAt - a[1][0].note.updatedAt);
      case "created": return entries.sort((a, b) => b[1][0].note.createdAt - a[1][0].note.createdAt);
      default: return entries;
    }
  }, [grouped, vaultSearchSortBy, hybridMode]);

  // Precompute flat start offset per visible group and flat match array matching
  // the exact rendered buttons (respecting 20-group cap, collapsed state, and condensed view).
  const { groupStartOffsets, flatMatches } = useMemo(() => {
    const offsets = new Map<string, number>();
    const flat: SearchMatch[] = [];
    for (const [id, groupMatches] of sortedGroups.slice(0, 20)) {
      if (vaultSearchCollapsed) {
        offsets.set(id, flat.length);
        flat.push(groupMatches[0]);
      } else if (expandedNotes.has(id)) {
        offsets.set(id, flat.length);
        for (const m of groupMatches) flat.push(m);
      }
    }
    return { groupStartOffsets: offsets, flatMatches: flat };
  }, [sortedGroups, vaultSearchCollapsed, expandedNotes]);

  // Reset selection & expansion on new results
  useEffect(() => {
    setSelectedIndex(-1);
    setExpandedNotes(new Set(grouped.keys()));
  }, [grouped]);

  const toggleExpand = useCallback((noteId: string) => {
    setExpandedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId);
      else next.add(noteId);
      return next;
    });
  }, []);

  const handleMatchClick = useCallback((noteId: string, line?: number) => {
    openNoteRespectingSetting(noteId, line);
  }, [openNoteRespectingSetting]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (flatMatches.length === 0) return;
      setSelectedIndex(prev => Math.min(prev + 1, flatMatches.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flatMatches.length === 0) return;
      setSelectedIndex(prev => Math.max(prev - 1, 0));
    } else if (e.key === "Enter" && selectedIndex >= 0 && selectedIndex < flatMatches.length) {
      const match = flatMatches[selectedIndex];
      handleMatchClick(match.note.id, match.lineNumber);
    }
  }, [flatMatches, selectedIndex, handleMatchClick]);

  useEffect(() => {
    if (selectedIndex < 0 || !resultsRef.current) return;
    const buttons = resultsRef.current.querySelectorAll('button[data-match]');
    if (buttons[selectedIndex]) {
      buttons[selectedIndex].scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  const uniqueNotes = grouped.size;
  const totalMatches = results.length;

  const SORT_LABELS: Record<SortMode, string> = {
    matches: "Match count",
    alpha: "Alphabetical",
    modified: "Modified date",
    created: "Created date",
  };

  return (
    <div className="grimoire-vault-search" style={{ ...containerStyle, top: searchTop }}>
      {/* Header */}
      <div style={headerStyle}>
        <Search size={13} color="var(--mauve)" />
        <span style={{ fontSize: 11, fontWeight: 600, color: "var(--subtext)", flex: 1 }}>
          Search in Vault
        </span>
        <button onClick={onClose} style={closeBtnStyle}>
          <X size={12} />
        </button>
      </div>

      {/* Search input */}
      <div style={inputRowStyle}>
        <div style={{ position: "relative" }}>
          <button
            onClick={() => setShowModeMenu(!showModeMenu)}
            style={{ display: "flex", alignItems: "center", gap: 3, padding: "3px 6px", borderRadius: 3, cursor: "pointer", background: "var(--overlay)", color: "var(--mauve)", border: "none", fontSize: 10, fontWeight: 600 }}
            title="Search mode"
          >
            <Filter size={10} />
            <span>{searchMode === "content" ? "All" : searchMode === "file" ? "File" : searchMode === "tag" ? "Tag" : "Path"}</span>
            <ChevronDown size={9} />
          </button>
          {showModeMenu && (
            <div style={{ position: "absolute", top: "100%", left: 0, zIndex: 110, background: "var(--surface)", border: "1px solid var(--overlay)", borderRadius: 6, padding: 4, minWidth: 100, boxShadow: "0 4px 12px rgba(0,0,0,0.3)" }}>
              {(["content", "file", "tag", "path"] as SearchMode[]).map((mode) => (
                <button
                  key={mode}
                  style={{ display: "block", width: "100%", textAlign: "left", padding: "4px 8px", fontSize: 10, cursor: "pointer", background: searchMode === mode ? "var(--overlay)" : "transparent", color: "var(--text)", borderRadius: 3, border: "none" }}
                  onClick={() => { setSearchMode(mode); setShowModeMenu(false); }}
                >
                  {mode === "content" ? "All content" : mode === "file" ? "File name" : mode === "tag" ? "Tag" : "Path"}
                </button>
              ))}
            </div>
          )}
        </div>
        <input
          ref={inputRef}
          style={inputStyle}
          placeholder={searchMode === "content" ? "Search..." : searchMode === "file" ? "File name..." : searchMode === "tag" ? "Tag..." : "Path..."}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <button
          onClick={() => setVaultSearchCaseSensitive(!vaultSearchCaseSensitive)}
          title="Case sensitive"
          style={{ ...toggleBtnStyle, background: vaultSearchCaseSensitive ? "var(--overlay)" : "transparent", color: vaultSearchCaseSensitive ? "var(--mauve)" : "var(--muted)" }}
        >
          Aa
        </button>
        <button
          onClick={() => setVaultSearchUseRegex(!vaultSearchUseRegex)}
          title="Use regex"
          style={{ ...toggleBtnStyle, background: vaultSearchUseRegex ? "var(--overlay)" : "transparent", color: vaultSearchUseRegex ? "var(--mauve)" : "var(--muted)" }}
        >
          .*
        </button>
        <button
          onClick={() => setHybridMode(!hybridMode)}
          title={hybridMode ? "Hybrid search (Keyword + Semantic) ON" : "Enable Hybrid search (Keyword + Semantic)"}
          style={{ ...toggleBtnStyle, background: hybridMode ? "var(--overlay)" : "transparent", color: hybridMode ? "var(--mauve)" : "var(--muted)" }}
        >
          <Sparkles size={11} />
        </button>
        <button
          onClick={() => setVaultSearchCollapsed(!vaultSearchCollapsed)}
          title={vaultSearchCollapsed ? "Expanded view" : "Condensed view"}
          style={{ ...toggleBtnStyle, background: vaultSearchCollapsed ? "var(--overlay)" : "transparent", color: vaultSearchCollapsed ? "var(--mauve)" : "var(--muted)" }}
        >
          <List size={11} />
        </button>
      </div>

      {/* Results count + sort */}
      {query.length >= 2 && (
        <div style={{ ...countStyle, display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ flex: 1, display: "flex", alignItems: "center", gap: 4 }}>
            {totalMatches === 0
              ? "No results"
              : `${totalMatches}${totalMatches >= 500 ? "+" : ""} match${totalMatches !== 1 ? "es" : ""} in ${uniqueNotes} note${uniqueNotes !== 1 ? "s" : ""}`}
          </span>
          <div style={{ position: "relative" }}>
            <button
              onClick={() => setShowSortMenu(!showSortMenu)}
              style={{ ...toggleBtnStyle, fontSize: 9, display: "flex", alignItems: "center", gap: 3, color: "var(--muted)" }}
              title="Sort results"
            >
              <ArrowDownAZ size={10} /> {SORT_LABELS[vaultSearchSortBy as SortMode]}
            </button>
            {showSortMenu && (
              <div style={sortMenuStyle}>
                {(Object.entries(SORT_LABELS) as [SortMode, string][]).map(([key, label]) => (
                  <button
                    key={key}
                    style={{ display: "block", width: "100%", textAlign: "left", padding: "4px 8px", fontSize: 10, cursor: "pointer", background: vaultSearchSortBy === key ? "var(--overlay)" : "transparent", color: "var(--text)", borderRadius: 3 }}
                    onClick={() => { setVaultSearchSortBy(key); setShowSortMenu(false); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Results list */}
      <div style={resultsStyle} ref={resultsRef}>
        {sortedGroups.slice(0, 20).map(([noteId, matches]) => {
          const note = matches[0].note;
          const expanded = expandedNotes.has(noteId);
          return (
            <div key={noteId}>
              <button
                data-match={vaultSearchCollapsed ? "" : undefined}
                style={{
                  ...noteHeaderStyle,
                  background: vaultSearchCollapsed && groupStartOffsets.get(noteId) === selectedIndex ? "var(--overlay)" : noteHeaderStyle.background,
                }}
                onClick={() => vaultSearchCollapsed ? handleMatchClick(noteId) : toggleExpand(noteId)}
              >
                {!vaultSearchCollapsed && (expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />)}
                <FileText size={11} color="var(--lavender)" />
                <span style={noteTitleStyle}>{note.title}</span>
                <span style={matchCountStyle}>{matches.length}</span>
              </button>
              {!vaultSearchCollapsed && expanded &&
                matches.map((m, i) => {
                  const flatIndex = (groupStartOffsets.get(noteId) ?? 0) + i;
                  return (
                    <button
                      key={i}
                      data-match
                      style={{
                        ...matchLineStyle,
                        background: flatIndex === selectedIndex ? "var(--overlay)" : "transparent",
                      }}
                      onClick={() => handleMatchClick(noteId, m.lineNumber)}
                      title={`Line ${m.lineNumber}`}
                    >
                      <span style={lineNumStyle}>{m.lineNumber}</span>
                      <span style={lineTextStyle}>
                        {m.lineText.slice(Math.max(0, m.matchStart - 30), m.matchStart)}
                        <mark style={highlightStyle}>
                          {m.lineText.slice(m.matchStart, m.matchEnd)}
                        </mark>
                        {m.lineText.slice(m.matchEnd, m.matchEnd + 60)}
                      </span>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>

      {/* Operator hints */}
      {query.length === 0 && (
        <div style={{ padding: "12px 10px", fontSize: 10, color: "var(--muted)", lineHeight: 1.8 }}>
          <div style={{ fontWeight: 600, marginBottom: 4, color: "var(--subtext)" }}>Search operators:</div>
          <div><code style={{ color: "var(--mauve)" }}>file:"name"</code> — search filenames</div>
          <div><code style={{ color: "var(--mauve)" }}>content:"text"</code> — search content only</div>
          <div><code style={{ color: "var(--mauve)" }}>tag:"name"</code> — filter by tag</div>
          <div><code style={{ color: "var(--mauve)" }}>path:folder/</code> — filter by path</div>
          <div style={{ marginTop: 4, color: "var(--subtle)" }}>Combine operators: <code>tag:"journal" content:"meeting"</code></div>
        </div>
      )}
    </div>
  );
}

// ─── Styles ─────────────────────────────────────────────────────────────────

const containerStyle: React.CSSProperties = {
  position: "fixed",
  top: 28,
  right: 0,
  width: 380,
  maxHeight: "calc(100vh - 52px)",
  background: "var(--surface)",
  borderLeft: "1px solid var(--overlay)",
  borderBottom: "1px solid var(--overlay)",
  display: "flex",
  flexDirection: "column",
  zIndex: 100,
  boxShadow: "0 4px 24px rgba(0,0,0,0.3)",
};

const headerStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "8px 10px",
  borderBottom: "1px solid var(--overlay)",
  flexShrink: 0,
};

const closeBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 20,
  height: 20,
  borderRadius: 4,
  cursor: "pointer",
  color: "var(--muted)",
};

const inputRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "6px 10px",
  borderBottom: "1px solid var(--overlay)",
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  padding: "5px 8px",
  borderRadius: 4,
  background: "var(--overlay)",
  fontSize: 12,
  color: "var(--text)",
  border: "1px solid transparent",
  outline: "none",
};

const toggleBtnStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  padding: "3px 6px",
  borderRadius: 3,
  cursor: "pointer",
  fontFamily: "monospace",
  border: "none",
  display: "flex",
  alignItems: "center",
};

const countStyle: React.CSSProperties = {
  fontSize: 10,
  color: "var(--muted)",
  padding: "4px 10px",
  borderBottom: "1px solid var(--overlay)",
  flexShrink: 0,
};

const resultsStyle: React.CSSProperties = {
  flex: 1,
  overflowY: "auto",
};

const noteHeaderStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 5,
  width: "100%",
  padding: "5px 8px",
  textAlign: "left",
  cursor: "pointer",
  background: "var(--mantle)",
  borderBottom: "1px solid var(--overlay)",
  fontSize: 11,
  color: "var(--text)",
  border: "none",
};

const noteTitleStyle: React.CSSProperties = {
  flex: 1,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontWeight: 500,
};

const matchCountStyle: React.CSSProperties = {
  fontSize: 9,
  color: "var(--muted)",
  background: "var(--overlay)",
  padding: "1px 5px",
  borderRadius: 8,
  flexShrink: 0,
};

const matchLineStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 6,
  width: "100%",
  padding: "4px 8px 4px 24px",
  textAlign: "left",
  cursor: "pointer",
  borderBottom: "1px solid var(--overlay)",
  fontSize: 11,
  border: "none",
  background: "transparent",
};

const lineNumStyle: React.CSSProperties = {
  fontSize: 9,
  color: "var(--muted)",
  fontFamily: "monospace",
  flexShrink: 0,
  minWidth: 24,
  textAlign: "right",
  marginTop: 1,
};

const lineTextStyle: React.CSSProperties = {
  color: "var(--subtext)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  minWidth: 0,
};

const highlightStyle: React.CSSProperties = {
  background: "rgba(249, 226, 175, 0.3)",
  color: "var(--yellow)",
  padding: "0 1px",
  borderRadius: 2,
};

const sortMenuStyle: React.CSSProperties = {
  position: "absolute",
  top: "100%",
  right: 0,
  zIndex: 110,
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 6,
  padding: 4,
  minWidth: 130,
  boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
};
