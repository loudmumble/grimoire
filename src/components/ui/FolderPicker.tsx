/**
 * FolderPicker — A fuzzy-finder modal for selecting destination folders.
 * 
 * Usage:
 *   import { openFolderPicker } from "@/components/ui/FolderPicker";
 *   const targetFolder = await openFolderPicker({
 *     title: "Move file to...",
 *     folders: ["docs", "projects/web", "archive/2024"],
 *     excludePaths: ["docs/private"], // optional: folders to exclude
 *   });
 *   if (targetFolder !== null) {
 *     // targetFolder is "" for root, or the folder path
 *   }
 */
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Folder, Search, FolderRoot } from "lucide-react";

export interface FolderPickerOptions {
  title?: string;
  folders: string[];
  excludePaths?: string[];
  currentPath?: string;
}

type FolderPickerRequest = {
  id: number;
  options: FolderPickerOptions;
  resolve: (value: string | null) => void;
};

let nextPickerId = 1;

let pushPicker: (req: FolderPickerRequest) => void = () => {
  console.warn("FolderPicker not mounted — falling back to null");
};

export function openFolderPicker(options: FolderPickerOptions): Promise<string | null> {
  return new Promise((resolve) => {
    pushPicker({ id: nextPickerId++, options, resolve });
  });
}

export default function FolderPickerHost() {
  const [queue, setQueue] = useState<FolderPickerRequest[]>([]);
  const current = queue[0] ?? null;

  useEffect(() => {
    pushPicker = (req) => setQueue((q) => [...q, req]);
    return () => {
      pushPicker = () => {
        /* component unmounted — no-op fallback */
      };
    };
  }, []);

  const dismiss = useCallback(() => {
    setQueue((q) => q.slice(1));
  }, []);

  if (!current) return null;

  return (
    <FolderPicker
      key={current.id}
      options={current.options}
      onSelect={(folder) => {
        current.resolve(folder);
        dismiss();
      }}
      onCancel={() => {
        current.resolve(null);
        dismiss();
      }}
    />
  );
}

function FolderPicker({
  options,
  onSelect,
  onCancel,
}: {
  options: FolderPickerOptions;
  onSelect: (folder: string) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const { title = "Move to folder...", folders, excludePaths = [], currentPath } = options;

  const allFolders = useMemo(() => {
    const excludeSet = new Set([...excludePaths, currentPath].filter(Boolean));
    const filtered = folders.filter((f) => f !== "" && !excludeSet.has(f));
    return ["", ...filtered];
  }, [folders, excludePaths, currentPath]);

  const filtered = useMemo(() => {
    if (!query.trim()) return allFolders;
    const q = query.toLowerCase();
    return allFolders.filter((f) => {
      const label = f || "/ root";
      return label.toLowerCase().includes(q);
    });
  }, [query, allFolders]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, filtered.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
      } else if (e.key === "Enter" && filtered[selected] !== undefined) {
        e.preventDefault();
        onSelect(filtered[selected]);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [filtered, selected, onSelect, onCancel]);

  const handleClick = (folder: string) => {
    onSelect(folder);
  };

  const handleMouseEnter = (idx: number) => {
    setSelected(idx);
  };

  return (
    <div style={styles.overlay} onClick={onCancel}>
      <div style={styles.picker} onClick={(e) => e.stopPropagation()}>
        <div style={styles.header}>
          <span style={styles.title}>{title}</span>
        </div>
        <div style={styles.searchRow}>
          <Search size={14} color="var(--muted)" />
          <input
            ref={inputRef}
            style={styles.input}
            placeholder="Type to filter folders..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span style={styles.esc}>ESC</span>
        </div>
        <div ref={listRef} style={styles.list}>
          {filtered.length === 0 && <div style={styles.empty}>No matching folders</div>}
          {filtered.map((folder, idx) => {
            const isRoot = folder === "";
            const label = isRoot ? "/ root" : folder;
            const Icon = isRoot ? FolderRoot : Folder;
            return (
              <div
                key={folder}
                data-idx={idx}
                style={{
                  ...styles.item,
                  ...(selected === idx ? styles.itemSelected : {}),
                }}
                onClick={() => handleClick(folder)}
                onMouseEnter={() => handleMouseEnter(idx)}
              >
                <Icon
                  size={14}
                  color={isRoot ? "var(--mauve)" : "var(--blue)"}
                />
                <span style={styles.itemLabel}>{label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.5)",
    zIndex: 100000,
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "center",
    paddingTop: 80,
  },
  picker: {
    width: 480,
    maxWidth: "calc(100vw - 32px)",
    maxHeight: 400,
    background: "var(--surface)",
    border: "1px solid var(--overlay)",
    borderRadius: 10,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
  },
  header: {
    padding: "12px 14px 8px",
    borderBottom: "1px solid var(--overlay)",
  },
  title: {
    fontSize: 13,
    fontWeight: 600,
    color: "var(--text)",
  },
  searchRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "10px 14px",
    borderBottom: "1px solid var(--overlay)",
  },
  input: {
    flex: 1,
    fontSize: 13,
    color: "var(--text)",
    background: "transparent",
    border: "none",
    outline: "none",
  },
  esc: {
    fontSize: 10,
    color: "var(--muted)",
    background: "var(--overlay)",
    padding: "2px 5px",
    borderRadius: 4,
  },
  list: {
    overflowY: "auto",
    padding: "4px 0",
    maxHeight: 320,
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    padding: "8px 14px",
    fontSize: 13,
    color: "var(--subtext)",
    cursor: "pointer",
  },
  itemSelected: {
    background: "var(--overlay)",
    color: "var(--text)",
  },
  itemLabel: {
    flex: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  empty: {
    padding: 16,
    textAlign: "center",
    color: "var(--muted)",
    fontSize: 12,
  },
};
