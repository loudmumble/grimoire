import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import {
  FileText, FolderOpen, Plus, Search, ChevronLeft,
  ChevronDown, ChevronRight, Tag, Hash, Folder,
  ExternalLink, Trash2, Pencil, FolderPlus, FolderInput,
  CheckSquare, Square, X as XIcon, FolderInput as MoveIcon,
  Copy, Bookmark, GitBranch, ClipboardCopy, FolderSearch,
  ArrowDownAZ, ArrowUpZA, ChevronsUpDown, ChevronsDownUp,
  File, FileCode, FileJson, FileImage, FileVideo, FileAudio,
  FileArchive, FileSpreadsheet, FileType, Presentation,
  StickyNote, Terminal, Braces, Globe, Database, Cog, Clock,
} from "lucide-react";
import { useStore, Note } from "@/store";
import { computeNoteHealth, HEALTH_COLORS, HEALTH_LABELS } from "@/lib/noteHealth";
import { useShallow } from "zustand/react/shallow";
import { deleteNoteFile, renameNoteFile, createFolder, writeNote, loadVault } from "@/lib/vault";
import { buildRenamedPath } from "@/lib/fileTypes";
import { sortNotes, type SortOrder } from "@/lib/sort";
import { getLiveNoteContent, renameNoteAndLinks } from "@/lib/liveContent";
import { parseFrontmatterProps, serialiseFrontmatterProps } from "@/lib/frontmatter";
import ContextMenu, { MenuItemDef } from "@/components/ContextMenu";
import { appPrompt, appConfirm, appAlert } from "@/components/ui/AppDialog";
import { openFolderPicker } from "@/components/ui/FolderPicker";
import { invoke, getBridge } from "@/lib/bridge";
import type { NoteMeta } from "@/lib/noteMeta";

const EMPTY_NOTE_META: ReadonlyMap<string, NoteMeta> = new Map();

interface SidebarProps {
  onNewNote: () => void;
  onOpenVault: () => void;
  onOpenInNewWindow?: (noteId: string) => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Text-editable extensions that Grimoire can open natively in the editor. */
const EDITABLE_EXTENSIONS = new Set([
  "md", "txt", "markdown", "mdown", "mkdn", "mdwn", "org", "rst",
  "adoc", "asciidoc", "tex", "wiki", "mediawiki", "textile",
  "html", "htm", "xml", "json", "yaml", "yml", "toml", "ini", "cfg",
  "csv", "tsv", "log", "sh", "bash", "zsh", "fish", "py", "rb", "rs",
  "js", "ts", "jsx", "tsx", "css", "scss", "less", "go", "c", "cpp",
  "h", "hpp", "java", "kt", "swift", "r", "lua", "pl", "pm",
  "sql", "graphql", "proto", "excalidraw",
]);

/** Returns true if Grimoire can edit this file natively (text-based). */
function isEditableFile(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const basename = path.split("/").pop()?.toLowerCase() ?? "";
  return EDITABLE_EXTENSIONS.has(ext) || basename === "makefile" || basename === "dockerfile" || !ext;
}

/** Lightweight file-type icon based on extension. */
function getFileIcon(path: string, size = 11): React.ReactNode {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const basename = path.split("/").pop()?.toLowerCase() ?? "";
  const props = { size, style: { flexShrink: 0 } as React.CSSProperties };
  const c = (color: string) => ({ ...props, color });

  // Markdown / notes — teal to contrast against lavender folder icons
  if (["md", "markdown", "mdown", "mkdn", "mdwn"].includes(ext))
    return <StickyNote {...c("var(--teal)")} />;
  // Plain text / org / markup docs
  if (["txt", "org", "rst", "adoc", "asciidoc", "tex", "wiki", "mediawiki", "textile"].includes(ext))
    return <FileText {...c("var(--subtext)")} />;
  // Code files
  if (["js", "ts", "jsx", "tsx", "py", "rb", "rs", "go", "c", "cpp", "h", "hpp",
    "java", "kt", "swift", "lua", "pl", "pm", "r", "scala", "clj", "asm", "nasm", "mips"].includes(ext)
    || basename === "makefile" || basename === "dockerfile")
    return <FileCode {...c("var(--green)")} />;
  // Shell / terminal
  if (["sh", "bash", "zsh", "fish"].includes(ext))
    return <Terminal {...c("var(--green)")} />;
  // JSON
  if (ext === "json")
    return <FileJson {...c("var(--yellow)")} />;
  // Config / data
  if (["yaml", "yml", "toml", "ini", "cfg", "env"].includes(ext))
    return <Cog {...c("var(--subtext)")} />;
  // Web
  if (["html", "htm", "xml", "svg"].includes(ext))
    return <Globe {...c("var(--sapphire)")} />;
  // CSS
  if (["css", "scss", "less"].includes(ext))
    return <Braces {...c("var(--blue)")} />;
  // Images
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tiff", "avif"].includes(ext))
    return <FileImage {...c("var(--peach)")} />;
  // Video
  if (["mp4", "mkv", "avi", "mov", "webm", "flv"].includes(ext))
    return <FileVideo {...c("var(--mauve)")} />;
  // Audio
  if (["mp3", "wav", "ogg", "flac", "aac", "m4a", "wma"].includes(ext))
    return <FileAudio {...c("var(--pink)")} />;
  // Archives
  if (["zip", "tar", "gz", "bz2", "xz", "7z", "rar"].includes(ext))
    return <FileArchive {...c("var(--yellow)")} />;
  // Spreadsheet / CSV
  if (["csv", "tsv", "xls", "xlsx"].includes(ext))
    return <FileSpreadsheet {...c("var(--green)")} />;
  // SQL / DB
  if (["sql", "graphql", "proto", "db", "sqlite"].includes(ext))
    return <Database {...c("var(--sapphire)")} />;
  // PDF / docs
  if (["pdf", "doc", "docx", "odt"].includes(ext))
    return <FileType {...c("var(--red)")} />;
  // Presentations
  if (["ppt", "pptx", "odp"].includes(ext))
    return <Presentation {...c("var(--peach)")} />;
  // Log
  if (ext === "log")
    return <FileText {...c("var(--muted)")} />;
  // Default
  return <File {...c("var(--muted)")} />;
}

// removed titleToFilename - now imported from @/lib/vault

// ─── Folder tree ──────────────────────────────────────────────────────────────

interface FolderNode {
  name: string;
  path: string;
  children: FolderNode[];
  notes: Note[];
  totalNotes: number; // cached count including all descendants
}

interface FlatRow {
  type: "folder" | "note";
  depth: number;
  node?: FolderNode;
  note?: Note;
}

function flattenTreeForVirtual(tree: FolderNode, expandedFolders: string[]): FlatRow[] {
  const rows: FlatRow[] = [];
  function walk(node: FolderNode, depth: number) {
    if (node.name) {
      rows.push({ type: "folder", depth, node });
      if (!expandedFolders.includes(node.path)) return;
    }
    for (const child of node.children) {
      walk(child, node.name ? depth + 1 : depth);
    }
    for (const note of node.notes) {
      rows.push({ type: "note", depth: node.name ? depth + 1 : depth, note });
    }
  }
  walk(tree, 0);
  return rows;
}

function sortAndCount(node: FolderNode, order: SortOrder): number {
  node.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  node.notes = sortNotes(node.notes, order);
  let total = node.notes.length;
  for (const child of node.children) total += sortAndCount(child, order);
  node.totalNotes = total;
  return total;
}

function buildTree(notes: Note[], folders: string[], sortOrder: SortOrder = "name-asc"): FolderNode {
  const root: FolderNode = { name: "", path: "", children: [], notes: [], totalNotes: 0 };
  const folderMap = new Map<string, FolderNode>();
  folderMap.set("", root);

  // First, create all folders to ensure empty folders are included
  for (const folderPath of folders) {
    const parts = folderPath.split("/");
    let currentPath = "";
    for (let i = 0; i < parts.length; i++) {
      const segment = parts[i];
      const parentPath = currentPath;
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      
      if (!folderMap.has(currentPath)) {
        const newNode: FolderNode = { name: segment, path: currentPath, children: [], notes: [], totalNotes: 0 };
        folderMap.set(currentPath, newNode);
        const parent = folderMap.get(parentPath);
        if (parent) parent.children.push(newNode);
      }
    }
  }

  // Then, place notes in their folders
  for (const note of notes) {
    const lastSlash = note.path.lastIndexOf("/");
    const folderPath = lastSlash === -1 ? "" : note.path.slice(0, lastSlash);
    const node = folderMap.get(folderPath);
    if (node) {
      node.notes.push(note);
    } else {
      // Fallback for safety: if folder not in 'folders', create it on the fly
      const parts = folderPath.split("/");
      let curr = root;
      let p = "";
      for (const segment of parts) {
        if (!segment) continue;
        p = p ? `${p}/${segment}` : segment;
        let child = curr.children.find(c => c.name === segment);
        if (!child) {
          child = { name: segment, path: p, children: [], notes: [], totalNotes: 0 };
          curr.children.push(child);
          folderMap.set(p, child);
        }
        curr = child;
      }
      curr.notes.push(note);
    }
  }
  sortAndCount(root, sortOrder);
  return root;
}

const TREE_ROW_HEIGHT = 28;

const FolderHeaderRow = React.memo(function FolderHeaderRow({
  node, depth, vaultPath, dragIds, dragOverPath, setDragOverPath, onDropOnFolder,
  selectedIds, setDragIds, onToggleSelect, onNewNoteInFolder,
}: {
  node: FolderNode;
  depth: number;
  vaultPath: string | null;
  dragIds: Set<string>;
  dragOverPath: string | null;
  setDragOverPath: (path: string | null) => void;
  onDropOnFolder: (targetFolder: string) => void;
  selectedIds: Set<string>;
  setDragIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onNewNoteInFolder: (folderPath: string) => void;
}) {
  const expandedFolders = useStore(s => s.expandedFolders);
  const toggleFolderExpanded = useStore(s => s.toggleFolderExpanded);
  const open = expandedFolders.includes(node.path);
  const [hovered, setHovered] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const indent = depth * 16;
  const noteCount = node.totalNotes;

  const handleFolderContext = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY });
  }, []);

  const folderContextItems = useCallback((): MenuItemDef[] => {
    const folderPath = node.path;
    return [
      {
        label: "New folder",
        icon: <FolderPlus size={14} />,
        onClick: async () => {
          const name = await appPrompt("New folder name:");
          if (!name?.trim() || !vaultPath) return;
          const sanitized = name.trim().replace(/[/\\:*?"<>|]/g, "").trim();
          if (!sanitized) return;
          const fullFolderPath = folderPath ? `${folderPath}/${sanitized}` : sanitized;
          try {
            await createFolder(vaultPath, fullFolderPath);
            const { notes: loaded, folders } = await loadVault(vaultPath, useStore.getState().detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles);
            useStore.getState().setNotes(loaded);
            useStore.getState().setFolders(folders);
          } catch (err) {
            console.error("Failed to create folder:", err);
          }
        },
      },
      {
        label: "New note",
        icon: <FileText size={14} />,
        onClick: () => onNewNoteInFolder(folderPath),
      },
      { label: "", separator: true },
      {
        label: "Make a copy", icon: <Copy size={14} />, onClick: async () => {
          if (!vaultPath) return;
          try {
            await invoke<string>("copy_folder", { vault: vaultPath, path: node.path });
            const st = useStore.getState();
            const { notes: loaded, folders } = await loadVault(vaultPath, st.detectAllExtensions, st.showHiddenFolders, st.showHiddenFiles);
            st.setNotes(loaded);
            st.setFolders(folders);
          } catch (err) {
            appAlert(`Failed to copy folder: ${err}`);
          }
        },
      },
      {
        label: "Move folder to...", icon: <FolderInput size={14} />, onClick: async () => {
          const allFolders = useStore.getState().folders;
          const excludePaths = [node.path, ...allFolders.filter(f => f.startsWith(node.path + "/"))];
          const target = await openFolderPicker({
            title: `Move "${node.name}" to...`,
            folders: allFolders,
            excludePaths,
          });
          if (target === null || !vaultPath) return;
          const folderName = node.path.split("/").pop()!;
          const newPath = target ? `${target}/${folderName}` : folderName;
          invoke("rename_folder", { vault: vaultPath, oldPath: node.path, newPath })
            .then(async () => {
              const { notes: loaded, folders } = await loadVault(vaultPath, useStore.getState().detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles);
              useStore.getState().setNotes(loaded);
              useStore.getState().setFolders(folders);
            })
            .catch(err => appAlert(`Failed to move folder: ${err}`));
        }
      },
      {
        label: "Search in folder",
        icon: <FolderSearch size={14} />,
        onClick: () => {
          useStore.getState().setSearchQuery(`path:${folderPath}/`);
        },
      },
      { label: "", separator: true },
      {
        label: "Git: Stage",
        icon: <GitBranch size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("git_stage", { vault: vaultPath, filePath: folderPath }).catch(console.error);
        },
      },
      {
        label: "Git: Unstage",
        icon: <GitBranch size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("git_unstage", { vault: vaultPath, filePath: folderPath }).catch(console.error);
        },
      },
      {
        label: "Git: Add to .gitignore",
        icon: <GitBranch size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("git_add_to_gitignore", { vault: vaultPath, pattern: folderPath }).catch(console.error);
        },
      },
      { label: "", separator: true },
      {
        label: "Copy path",
        icon: <ClipboardCopy size={14} />,
        onClick: () => { navigator.clipboard.writeText(folderPath); },
      },
      {
        label: "Show in system explorer",
        icon: <ExternalLink size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("show_in_explorer", { path: vaultPath + "/" + folderPath }).catch(console.error);
        },
      },
      { label: "", separator: true },
      {
        label: "Rename...",
        icon: <Pencil size={14} />,
        onClick: async () => {
          if (!vaultPath || !folderPath) return;
          const currentName = folderPath.split("/").pop() || "";
          const newName = await appPrompt("Rename folder:", currentName);
          if (!newName?.trim() || newName.trim() === currentName) return;
          const sanitized = newName.trim().replace(/[/\\:*?"<>|]/g, "").trim();
          if (!sanitized) return;
          const parentPath = folderPath.includes("/") ? folderPath.split("/").slice(0, -1).join("/") : "";
          const newFolderPath = parentPath ? `${parentPath}/${sanitized}` : sanitized;
          invoke("rename_folder", { vault: vaultPath, oldPath: folderPath, newPath: newFolderPath })
            .then(async () => {
              const { notes: loaded, folders } = await loadVault(vaultPath, useStore.getState().detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles);
              useStore.getState().setNotes(loaded);
              useStore.getState().setFolders(folders);
            })
            .catch((err) => {
              appAlert(`Failed to rename folder: ${err}`);
            });
        },
      },
      {
        label: "Delete",
        icon: <Trash2 size={14} />,
        destructive: true,
        onClick: async () => {
          if (!vaultPath || !folderPath) return;
          if (!(await appConfirm(`Delete folder "${folderPath}"?\n\nThis will only work if the folder is empty.`))) return;
          invoke("delete_folder", { vault: vaultPath, path: folderPath })
            .then(async () => {
              const { notes: loaded, folders } = await loadVault(vaultPath, useStore.getState().detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles);
              useStore.getState().setNotes(loaded);
              useStore.getState().setFolders(folders);
              
            })
            .catch((err) => {
              appAlert(`${err}`);
            });
        },
      },
    ];
  }, [node.path, node.name, vaultPath, onNewNoteInFolder]);

  return (
    <>
      <div
        role="treeitem"
        aria-expanded={open}
        aria-level={depth}
        aria-label={node.name}
        style={{
          position: "relative",
          height: TREE_ROW_HEIGHT,
          background: dragOverPath === node.path ? "rgba(var(--accent-rgb), 0.15)" : selectedIds.has(node.path) ? "rgba(var(--accent-rgb), 0.13)" : undefined,
          borderRadius: 4,
        }}
        draggable
        onDragStart={(e) => {
          const ids = selectedIds.has(node.path) ? [...selectedIds] : [node.path];
          setDragIds(new Set(ids));
          e.dataTransfer.setData("text/plain", JSON.stringify(ids));
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (dragIds.size > 0) {
            e.preventDefault();
            setDragOverPath(node.path);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setDragOverPath(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (dragIds.size > 0) {
            onDropOnFolder(node.path);
          }
          setDragOverPath(null);
        }}
        onDragEnd={() => {
          setDragIds(new Set());
          setDragOverPath(null);
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onContextMenu={handleFolderContext}
        onClick={(e) => {
          if (onToggleSelect && (e.ctrlKey || e.metaKey || e.shiftKey)) {
            e.stopPropagation();
            onToggleSelect(node.path, e.shiftKey);
          }
        }}
      >
        {onToggleSelect && selectedIds.size > 0 && (
          <div
            style={{ position: "absolute", left: 6, top: "50%", transform: "translateY(-50%)", zIndex: 2 }}
            onClick={(e) => { e.stopPropagation(); onToggleSelect(node.path, e.shiftKey); }}
          >
            {selectedIds.has(node.path)
              ? <CheckSquare size={13} color="var(--mauve)" />
              : <Square size={13} color="var(--overlay)" />}
          </div>
        )}
        <button
          type="button"
          style={{ ...treeStyles.folder, paddingLeft: onToggleSelect && selectedIds.size > 0 ? 24 + indent : 8 + indent }}
          onClick={(e) => {
            if (onToggleSelect && (e.ctrlKey || e.metaKey || e.shiftKey)) return;
            toggleFolderExpanded(node.path);
          }}
          title={open ? "Collapse folder" : "Expand folder"}
        >
          {open ? <ChevronDown size={11} color="var(--subtle)" /> : <ChevronRight size={11} color="var(--subtle)" />}
          <Folder size={12} color={dragOverPath === node.path ? "var(--mauve)" : "var(--lavender)"} />
          <span style={treeStyles.folderName}>{node.name}</span>
          <span style={treeStyles.count}>{noteCount}</span>
        </button>
        {hovered && (
          <button
            style={treeStyles.folderAddBtn}
            title={`New note in ${node.name}`}
            onClick={(e) => { e.stopPropagation(); onNewNoteInFolder(node.path); }}
          >
            <Plus size={10} />
          </button>
        )}
      </div>
      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={folderContextItems()} onClose={() => setCtxMenu(null)} />
      )}
    </>
  );
});

const FlatFolderTree = React.memo(function FlatFolderTree({
  tree,
  expandedFolders,
  activeNoteId,
  noteItemProps,
  onNewNoteInFolder,
  vaultPath,
  dragIds,
  dragOverPath,
  setDragOverPath,
  onDropOnFolder,
  selectedIds,
  setDragIds,
  onToggleSelect,
  setLastClickedId,
}: {
  tree: FolderNode;
  expandedFolders: string[];
  activeNoteId: string | null;
  noteItemProps: (note: Note) => React.ComponentProps<typeof NoteItem>;
  onNewNoteInFolder: (folderPath: string) => void;
  vaultPath: string | null;
  dragIds: Set<string>;
  dragOverPath: string | null;
  setDragOverPath: (path: string | null) => void;
  onDropOnFolder: (targetFolder: string) => void;
  selectedIds: Set<string>;
  setDragIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  setLastClickedId?: (id: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(600);
  const dragYRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const rows = useMemo(() => flattenTreeForVirtual(tree, expandedFolders), [tree, expandedFolders]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setContainerHeight(entry.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const SCROLL_ZONE = 50;
    const SCROLL_SPEED = 8;

    const tick = () => {
      const target = containerRef.current;
      const y = dragYRef.current;
      if (!target || y === null) {
        scrollRafRef.current = null;
        return;
      }
      const rect = target.getBoundingClientRect();
      const distFromTop = y - rect.top;
      const distFromBottom = rect.bottom - y;

      if (distFromTop < SCROLL_ZONE && distFromTop > 0) {
        const intensity = 1 - distFromTop / SCROLL_ZONE;
        target.scrollTop -= SCROLL_SPEED * intensity;
      } else if (distFromBottom < SCROLL_ZONE && distFromBottom > 0) {
        const intensity = 1 - distFromBottom / SCROLL_ZONE;
        target.scrollTop += SCROLL_SPEED * intensity;
      }
      scrollRafRef.current = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (scrollRafRef.current === null && dragYRef.current !== null) {
        scrollRafRef.current = requestAnimationFrame(tick);
      }
    };
    const stopLoop = () => {
      dragYRef.current = null;
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };

    el.addEventListener("dragover", startLoop);
    el.addEventListener("drop", stopLoop);
    window.addEventListener("dragend", stopLoop);
    return () => {
      el.removeEventListener("dragover", startLoop);
      el.removeEventListener("drop", stopLoop);
      window.removeEventListener("dragend", stopLoop);
      stopLoop();
    };
  }, []);

  const totalHeight = rows.length * TREE_ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / TREE_ROW_HEIGHT) - 3);
  const visibleCount = Math.ceil(containerHeight / TREE_ROW_HEIGHT) + 6;
  const endIdx = Math.min(rows.length, startIdx + visibleCount);
  const visibleRows = rows.slice(startIdx, endIdx);

  return (
    <div
      ref={containerRef}
      style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "clip" }}
      onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      onDragOver={(e) => {
        dragYRef.current = e.clientY;
        if (dragIds.size > 0) {
          e.preventDefault();
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        dragYRef.current = null;
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragYRef.current = null;
        if (dragIds.size > 0) {
          onDropOnFolder("");
        }
        setDragOverPath(null);
      }}
      onDragEnd={() => {
        dragYRef.current = null;
      }}
    >
      <div style={{ height: totalHeight, position: "relative" }}>
        <div style={{ position: "absolute", top: startIdx * TREE_ROW_HEIGHT, width: "100%" }}>
          {visibleRows.map((row) => {
            if (row.type === "folder" && row.node) {
              return (
                <FolderHeaderRow
                  key={row.node.path}
                  node={row.node}
                  depth={row.depth}
                  vaultPath={vaultPath}
                  dragIds={dragIds}
                  dragOverPath={dragOverPath}
                  setDragOverPath={setDragOverPath}
                  onDropOnFolder={onDropOnFolder}
                  selectedIds={selectedIds}
                  setDragIds={setDragIds}
                  onToggleSelect={onToggleSelect}
                  onNewNoteInFolder={onNewNoteInFolder}
                />
              );
            }
            if (row.type === "note" && row.note) {
              const indent = row.depth * 16 + 12;
              return (
                <div
                  key={row.note.id}
                  role="treeitem"
                  aria-level={row.depth}
                  aria-label={row.note.title || "Untitled"}
                  style={{ paddingLeft: indent, height: TREE_ROW_HEIGHT }}
                  draggable
                  onDragStart={(e) => {
                    const ids = selectedIds.has(row.note!.id) ? [...selectedIds] : [row.note!.id];
                    setDragIds(new Set(ids));
                    e.dataTransfer.setData("text/plain", JSON.stringify(ids));
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => {
                    if (dragIds.size > 0 && !dragIds.has(row.note!.id)) {
                      e.preventDefault();
                      setDragOverPath(row.note!.path);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                    if (dragOverPath === row.note!.path) setDragOverPath(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragIds.size > 0 && !dragIds.has(row.note!.id)) {
                      const noteFolder = row.note!.path.split("/").slice(0, -1).join("/");
                      onDropOnFolder(noteFolder);
                    }
                    setDragOverPath(null);
                  }}
                  onDragEnd={() => {
                    setDragIds(new Set());
                    setDragOverPath(null);
                  }}
                >
                  <NoteItem
                    {...noteItemProps(row.note)}
                    active={row.note.id === activeNoteId}
                    selected={selectedIds.has(row.note.id)}
                    selectable={!!onToggleSelect}
                    onToggleSelect={onToggleSelect}
                    draggableId={row.note.id}
                    dragIds={dragIds}
                    setDragIds={setDragIds}
                    setLastClickedId={setLastClickedId}
                  />
                </div>
              );
            }
            return null;
          })}
        </div>
      </div>
    </div>
  );
});

const FolderTree = React.memo(function FolderTree({
  node, depth, activeNoteId, noteItemProps, onNewNoteInFolder, vaultPath,
  dragIds, dragOverPath, setDragOverPath, onDropOnFolder, selectedIds, setDragIds,
  onToggleSelect, lastClickedId, setLastClickedId,
}: {
  node: FolderNode;
  depth: number;
  activeNoteId: string | null;
  noteItemProps: (note: Note) => React.ComponentProps<typeof NoteItem>;
  onNewNoteInFolder: (folderPath: string) => void;
  vaultPath: string | null;
  dragIds: Set<string>;
  dragOverPath: string | null;
  setDragOverPath: (path: string | null) => void;
  onDropOnFolder: (targetFolder: string) => void;
  selectedIds: Set<string>;
  setDragIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  lastClickedId?: string | null;
  setLastClickedId?: (id: string | null) => void;
}) {
  const expandedFolders = useStore(s => s.expandedFolders);
  const open = !node.name || expandedFolders.includes(node.path);
  const indent = depth * 16;

  return (
    <div
      role={depth === 0 && !node.name ? "tree" : "group"}
      onDragOver={(e) => {
        if (dragIds.size > 0) {
          e.preventDefault();
          e.stopPropagation();
          if (!node.name) setDragOverPath("root");
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        if (!node.name) setDragOverPath(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (dragIds.size > 0) {
          onDropOnFolder(node.name ? node.path : "");
        }
        setDragOverPath(null);
      }}
    >
      {node.name && (
        <FolderHeaderRow
          node={node}
          depth={depth}
          vaultPath={vaultPath}
          dragIds={dragIds}
          dragOverPath={dragOverPath}
          setDragOverPath={setDragOverPath}
          onDropOnFolder={onDropOnFolder}
          selectedIds={selectedIds}
          setDragIds={setDragIds}
          onToggleSelect={onToggleSelect}
          onNewNoteInFolder={onNewNoteInFolder}
        />
      )}
      {(open || !node.name) && (
        <>
          {node.children.map((child) => (
            <FolderTree
              key={child.path}
              node={child}
              depth={depth + (node.name ? 1 : 0)}
              activeNoteId={activeNoteId}
              noteItemProps={noteItemProps}
              onNewNoteInFolder={onNewNoteInFolder}
              vaultPath={vaultPath}
              dragIds={dragIds}
              dragOverPath={dragOverPath}
              setDragOverPath={setDragOverPath}
              onDropOnFolder={onDropOnFolder}
              selectedIds={selectedIds}
              setDragIds={setDragIds}
              onToggleSelect={onToggleSelect}
              lastClickedId={lastClickedId}
              setLastClickedId={setLastClickedId}
            />
          ))}
          {node.notes.map((note) => (
            <div
              key={note.id}
              role="treeitem"
              aria-level={depth + (node.name ? 1 : 0)}
              aria-label={note.title || "Untitled"}
              style={{ paddingLeft: indent + (node.name ? 12 : 0) }}
              draggable
              onDragStart={(e) => {
                const ids = selectedIds.has(note.id) ? [...selectedIds] : [note.id];
                setDragIds(new Set(ids));
                e.dataTransfer.setData("text/plain", JSON.stringify(ids));
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (dragIds.size > 0 && !dragIds.has(note.id)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOverPath(note.path);
                }
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                if (dragOverPath === note.path) setDragOverPath(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (dragIds.size > 0 && !dragIds.has(note.id)) {
                  const noteFolder = note.path.split("/").slice(0, -1).join("/");
                  onDropOnFolder(noteFolder);
                }
                setDragOverPath(null);
              }}
              onDragEnd={() => {
                setDragIds(new Set());
                setDragOverPath(null);
              }}
            >
              <NoteItem
                {...noteItemProps(note)}
                active={note.id === activeNoteId}
                selected={selectedIds.has(note.id)}
                selectable={!!onToggleSelect}
                onToggleSelect={onToggleSelect}
                draggableId={note.id}
                dragIds={dragIds}
                setDragIds={setDragIds}
                setLastClickedId={setLastClickedId}
              />
            </div>
          ))}
        </>
      )}
    </div>
  );
});

// ─── NoteItem ─────────────────────────────────────────────────────────────────

const NoteItem = React.memo(function NoteItem({
  note, active, unsaved, onClick, onRename, onDelete, onMove, folders,
  selectable, selected, onToggleSelect,
  vaultPath, isStarred, onToggleStar, onOpenTab, onMakeCopy, onOpenInNewWindow,
  draggableId, dragIds, setDragIds,
  autoRename, onRenameCommitted,
  selectionCount,
}: {
  note: Note; active: boolean; unsaved: boolean;
  onClick: (e: React.MouseEvent) => void;
  onRename?: (note: Note, newTitle: string) => void;
  onDelete?: (note: Note) => void;
  onMove?: (note: Note, targetFolder: string) => void;
  folders?: string[];
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  vaultPath: string | null;
  isStarred: boolean;
  onToggleStar: (id: string) => void;
  onOpenTab: (id: string) => void;
  onMakeCopy: (note: Note) => void;
  onOpenInNewWindow?: (noteId: string) => void;
  draggableId?: string;
  dragIds?: Set<string>;
  setDragIds?: React.Dispatch<React.SetStateAction<Set<string>>>;
  setLastClickedId?: (id: string | null) => void;
  autoRename?: boolean;
  onRenameCommitted?: () => void;
  selectionCount?: number;
}) {
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(note.title || "Untitled");
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [hovered, setHovered] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const showNoteHealth = useStore((s) => s.showNoteHealth);
  const meta = useStore((s) => (showNoteHealth ? s.noteMeta.get(note.id) : undefined));
  const health = showNoteHealth && note.path.toLowerCase().endsWith(".md") ? computeNoteHealth(note, meta) : null;

  // Auto-enter rename mode for newly created notes
  useEffect(() => {
    if (autoRename && !renaming) {
      setRenameDraft(note.title);
      setRenaming(true);
    }
  }, [autoRename, note.title, renaming]);

  useEffect(() => {
    if (renaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  function commitRename() {
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== note.title) {
      onRename?.(note, trimmed);
    }
    setRenaming(false);
    onRenameCommitted?.();
  }

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY });
  }, []);

  const buildContextItems = useCallback((): MenuItemDef[] => {
    return [
      {
        label: "Open in new tab",
        icon: <FileText size={14} />,
        onClick: () => onOpenTab(note.id),
      },
      // Opens the note in the read-only reference pane beside the editor.
      { label: "Open to the right", icon: <FileText size={14} />, onClick: () => useStore.getState().setSplitNoteId(note.id) },
      { label: "Open in new window", icon: <ExternalLink size={14} />, disabled: !onOpenInNewWindow, onClick: () => onOpenInNewWindow?.(note.id) },
      { label: "", separator: true },
      {
        label: "Make a copy",
        icon: <Copy size={14} />,
        onClick: () => onMakeCopy(note),
      },
      {
        label: "Move file to...",
        icon: <FolderInput size={14} />,
        onClick: async () => {
          const target = await openFolderPicker({
            title: `Move "${note.title}" to...`,
            folders: folders ?? [],
            currentPath: note.path.includes("/") ? note.path.substring(0, note.path.lastIndexOf("/")) : "",
          });
          if (target !== null) {
            onMove?.(note, target);
          }
        },
      },
      {
        label: isStarred ? "Unbookmark" : "Bookmark",
        icon: <Bookmark size={14} />,
        onClick: () => onToggleStar(note.id),
      },
      { label: "", separator: true },
      {
        label: "Git: Stage",
        icon: <GitBranch size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("git_stage", { vault: vaultPath, filePath: note.path }).catch(console.error);
        },
      },
      {
        label: "Git: Unstage",
        icon: <GitBranch size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("git_unstage", { vault: vaultPath, filePath: note.path }).catch(console.error);
        },
      },
      {
        label: "Git: Add to .gitignore",
        icon: <GitBranch size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("git_add_to_gitignore", { vault: vaultPath, pattern: note.path }).catch(console.error);
        },
      },
      { label: "", separator: true },
      {
        label: "Copy path",
        icon: <ClipboardCopy size={14} />,
        onClick: () => { navigator.clipboard.writeText(note.path); },
      },
      {
        label: "Show in system explorer",
        icon: <ExternalLink size={14} />,
        onClick: () => {
          if (!vaultPath) return;
          invoke("show_in_explorer", { path: vaultPath + "/" + note.path }).catch(console.error);
        },
      },
      { label: "", separator: true },
      {
        label: "Rename...",
        icon: <Pencil size={14} />,
        onClick: () => {
          setRenameDraft(note.title || "Untitled");
          setRenaming(true);
        },
      },
      {
        label: "Delete",
        icon: <Trash2 size={14} />,
        destructive: true,
        onClick: async () => {
          if (await appConfirm(`Delete "${note.title}"?`)) {
            onDelete?.(note);
          }
        },
      },
    ];
  }, [note, folders, isStarred, vaultPath, onMove, onOpenTab, onMakeCopy, onToggleStar, onDelete, onOpenInNewWindow]);

  if (renaming) {
    return (
      <div style={{ ...styles.noteItem, padding: "5px 10px" }} onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          style={styles.renameInput}
          value={renameDraft}
          onChange={(e) => setRenameDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          onBlur={commitRename}
        />
      </div>
    );
  }

  return (
    <>
      <div
        data-note-id={note.id}
        style={{ ...styles.noteItem, ...(active ? styles.noteItemActive : {}), ...(selected ? { background: "rgba(var(--accent-rgb), 0.13)" } : {}), position: "relative", cursor: "default" }}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) {
            onToggleSelect?.(note.id, e.shiftKey);
          } else {
            onClick(e);
          }
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onContextMenu={handleContextMenu}
        onDragStart={(e) => {
          if (draggableId) {
            const ids = (selected && dragIds && dragIds.size > 0) ? [...dragIds] : [note.id];
            setDragIds?.(new Set(ids));
            e.dataTransfer.setData("text/plain", JSON.stringify(ids));
            e.dataTransfer.effectAllowed = "move";
          }
        }}
        onDragEnd={() => {
          setDragIds?.(new Set());
        }}
      >
        {(selectionCount ?? 0) > 0 || (selectable && hovered) ? (
          <div
            style={{ position: "absolute", left: 6, top: "50%", transform: "translateY(-50%)", zIndex: 2 }}
            onClick={(e) => { e.stopPropagation(); onToggleSelect?.(note.id, e.shiftKey); }}
          >
            {selected
              ? <CheckSquare size={13} color="var(--mauve)" />
              : <Square size={13} color="var(--overlay)" />}
          </div>
        ) : null}
        <div style={styles.noteTitle}>
          {getFileIcon(note.path)}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, fontSize: 13, lineHeight: 1.3, fontWeight: 400, paddingLeft: ((selectionCount ?? 0) > 0 || hovered) ? 18 : 0 }}>
            {note.title || "Untitled"}
          </span>
          {unsaved && <span style={styles.dot} title="Unsaved changes" />}
          {health && (
            <span
              title={`${HEALTH_LABELS[health.level]} (${health.score}/100)`}
              style={{ width: 6, height: 6, borderRadius: "50%", background: HEALTH_COLORS[health.level], flexShrink: 0, opacity: 0.8 }}
            />
          )}
        </div>
      </div>
      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={buildContextItems()} onClose={() => setCtxMenu(null)} />
      )}
    </>
  );
});

// ─── Virtual scroll for large note lists ──────────────────────────────────────

const ITEM_HEIGHT = 28; // approximate px height per NoteItem

function VirtualNoteList({ notes, renderNote }: { notes: Note[]; renderNote: (note: Note) => React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(600);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setContainerHeight(entry.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // For small lists, skip virtualization but still provide a scroll container
  // so vaults with 18–50 notes are not clipped by the parent overflow:hidden.
  if (notes.length <= 50) {
    return (
      <div style={{ height: "100%", overflowY: "auto", overflowX: "clip" }}>
        {notes.map(renderNote)}
      </div>
    );
  }

  const totalHeight = notes.length * ITEM_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - 5);
  const visibleCount = Math.ceil(containerHeight / ITEM_HEIGHT) + 10;
  const endIdx = Math.min(notes.length, startIdx + visibleCount);
  const visibleNotes = notes.slice(startIdx, endIdx);

  return (
    <div
      ref={containerRef}
      style={{ height: "100%", overflowY: "auto", overflowX: "clip" }}
      onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
    >
      <div style={{ height: totalHeight, position: "relative" }}>
        <div style={{ position: "absolute", top: startIdx * ITEM_HEIGHT, width: "100%" }}>
          {visibleNotes.map(renderNote)}
        </div>
      </div>
    </div>
  );
}

// ─── Main Sidebar ─────────────────────────────────────────────────────────────

// ─── Quick toolbar ───────────────────────────────────────────────────────────

const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: "name-asc", label: "Name A→Z" },
  { value: "name-desc", label: "Name Z→A" },
  { value: "modified-newest", label: "Modified (newest)" },
  { value: "modified-oldest", label: "Modified (oldest)" },
  { value: "created-newest", label: "Created (newest)" },
];

function QuickToolbar({ onNewNote, onNewFolder }: { onNewNote: () => void; onNewFolder: () => void }) {
  const { sortOrder, setSortOrder, expandedFolders, setAllFoldersExpanded, folders, showHiddenFolders } = useStore(useShallow((s) => ({
    sortOrder: s.sortOrder, setSortOrder: s.setSortOrder,
    expandedFolders: s.expandedFolders, setAllFoldersExpanded: s.setAllFoldersExpanded,
    folders: s.folders,
    showHiddenFolders: s.showHiddenFolders,
  })));
  const [showSort, setShowSort] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showSort) return;
    function handleClickOutside(e: MouseEvent) {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) {
        setShowSort(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showSort]);

  const allFolderPaths = showHiddenFolders ? folders : folders.filter((f: string) => !f.split("/").some((s: string) => s.startsWith(".")));

  const allExpanded = allFolderPaths.length > 0 && allFolderPaths.every(p => expandedFolders.includes(p));

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "2px 8px", borderBottom: "1px solid var(--overlay)" }}>
      <button onClick={onNewNote} style={quickBtnStyle} title="New note"><Plus size={12} /></button>
      <button onClick={onNewFolder} style={quickBtnStyle} title="New folder"><FolderPlus size={12} /></button>
      <div ref={sortRef} style={{ position: "relative" }}>
        <button onClick={() => setShowSort(v => !v)} style={quickBtnStyle} title="Sort order">
          {sortOrder.startsWith("name")
            ? (sortOrder === "name-asc" ? <ArrowDownAZ size={12} /> : <ArrowUpZA size={12} />)
            : <Clock size={12} />}
        </button>
        {showSort && (
          <div style={{ position: "absolute", top: "100%", left: 0, zIndex: 100, background: "var(--surface)", border: "1px solid var(--overlay)", borderRadius: 6, padding: 4, minWidth: 150, boxShadow: "0 4px 12px rgba(0,0,0,0.3)" }}>
            {SORT_OPTIONS.map(o => (
              <button
                key={o.value}
                style={{ display: "block", width: "100%", textAlign: "left", padding: "4px 8px", fontSize: 11, cursor: "pointer", background: sortOrder === o.value ? "var(--overlay)" : "transparent", color: "var(--text)", borderRadius: 4 }}
                onClick={() => { setSortOrder(o.value); setShowSort(false); }}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        onClick={() => setAllFoldersExpanded(!allExpanded, allFolderPaths)}
        style={quickBtnStyle}
        title={allExpanded ? "Collapse all folders" : "Expand all folders"}
      >
        {allExpanded ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
      </button>
    </div>
  );
}

const quickBtnStyle: React.CSSProperties = {
  background: "none", border: "none", cursor: "pointer", padding: "4px 6px",
  color: "var(--muted)", borderRadius: 4, display: "flex", alignItems: "center",
};

const Sidebar = React.memo(function Sidebar({ onNewNote, onOpenVault, onOpenInNewWindow }: SidebarProps) {
  const {
    notes, activeNoteId, sidebarCollapsed, setSidebarCollapsed,
    sidebarWidth, vaultName, searchQuery, setSearchQuery,
    unsavedNoteIds,
    starredNoteIds, toggleStar,
    vaultPath, deleteNote, addNote,
    bulkDeleteNotes, bulkAddTag, bulkMoveNotes,
    openNoteRespectingSetting, openTab, activeTabId,
    openInNewWindowByDefault,
    sortOrder,
    ensureFoldersExpanded,
    sidebarView, setSidebarView,
    folders,
    pendingRenameNoteId,
    setPendingRenameNoteId,
    showHiddenFolders,
    showHiddenFiles,
    expandedFolders,
  } = useStore(useShallow((s) => ({
    notes: s.notes,
    folders: s.folders,
    activeNoteId: s.activeNoteId,
    sidebarCollapsed: s.sidebarCollapsed,
    setSidebarCollapsed: s.setSidebarCollapsed,
    sidebarWidth: s.sidebarWidth,
    vaultName: s.vaultName,
    searchQuery: s.searchQuery,
    setSearchQuery: s.setSearchQuery,
    unsavedNoteIds: s.unsavedNoteIds,
    starredNoteIds: s.starredNoteIds,
    toggleStar: s.toggleStar,
    vaultPath: s.vaultPath,
    deleteNote: s.deleteNote,
    renameNote: s.renameNote,
    addNote: s.addNote,
    bulkDeleteNotes: s.bulkDeleteNotes,
    bulkAddTag: s.bulkAddTag,
    bulkMoveNotes: s.bulkMoveNotes,
    openNoteRespectingSetting: s.openNoteRespectingSetting,
    openTab: s.openTab,
    activeTabId: s.activeTabId,
    openInNewWindowByDefault: s.openInNewWindowByDefault,
    sortOrder: s.sortOrder,
    ensureFoldersExpanded: s.ensureFoldersExpanded,
    sidebarView: s.sidebarView,
    setSidebarView: s.setSidebarView,
    pendingRenameNoteId: s.pendingRenameNoteId,
    setPendingRenameNoteId: s.setPendingRenameNoteId,
    showHiddenFolders: s.showHiddenFolders,
    showHiddenFiles: s.showHiddenFiles,
    expandedFolders: s.expandedFolders,
    toggleFolderExpanded: s.toggleFolderExpanded,
  })));

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [bulkTagMode, setBulkTagMode] = useState(false);
  const [bulkMoveMode, setBulkMoveMode] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [dragIds, setDragIds] = useState<Set<string>>(new Set());
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);

  function toggleSelect(id: string, shiftKey?: boolean) {
    if (shiftKey && lastClickedId) {
      const allIds = allSelectableIds;
      const lastIdx = allIds.indexOf(lastClickedId);
      const currentIdx = allIds.indexOf(id);
      if (lastIdx !== -1 && currentIdx !== -1) {
        const start = Math.min(lastIdx, currentIdx);
        const end = Math.max(lastIdx, currentIdx);
        const rangeIds = allIds.slice(start, end + 1);
        setSelectedIds(new Set([...selectedIds, ...rangeIds]));
      }
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
    }
    setLastClickedId(id);
  }

  function selectAll(notesToSelect: Note[]) {
    const noteIds = notesToSelect.map((n) => n.id);
    setSelectedIds(new Set(noteIds));
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setBulkTagMode(false);
    setBulkMoveMode(false);
    setConfirmBulkDelete(false);
    setBulkTagInput("");
  }

  async function handleBulkDelete() {
    if (!vaultPath) return;
    const ids = [...selectedIds];
    const noteIds = new Set(notes.map(n => n.id));
    const noteIdsToDelete = ids.filter(id => noteIds.has(id));
    const folderPathsToDelete = ids.filter(id => !noteIds.has(id));
    const toDelete = notes.filter((n) => noteIdsToDelete.includes(n.id));
    await Promise.all(toDelete.map((n) => deleteNoteFile(vaultPath, n.path).catch(console.error)));
    for (const folderPath of folderPathsToDelete) {
      await invoke("delete_folder", { vault: vaultPath, path: folderPath }).catch(console.error);
    }
    bulkDeleteNotes(noteIdsToDelete);
    if (folderPathsToDelete.length > 0) {
      const { notes: loaded, folders } = await loadVault(vaultPath, useStore.getState().detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles);
      useStore.getState().setNotes(loaded);
      useStore.getState().setFolders(folders);
      
    }
    clearSelection();
  }

  async function handleBulkMove(targetFolder: string) {
    if (!vaultPath) return;
    const ids = dragIds.size > 0 ? [...dragIds] : [...selectedIds];
    const noteIds = new Set(notes.map(n => n.id));
    const folderPaths = ids.filter(id => !noteIds.has(id));
    const noteIdsToMove = ids.filter(id => noteIds.has(id));
    const toMove = notes.filter((n) => noteIdsToMove.includes(n.id));
    const movedIds: string[] = [];
    for (const note of toMove) {
      const filename = note.path.split("/").pop()!;
      const newPath = targetFolder ? `${targetFolder}/${filename}` : filename;
      if (newPath !== note.path) {
        try {
          await renameNoteFile(vaultPath, note.path, newPath);
          movedIds.push(note.id);
        } catch (err) {
          console.error(`Failed to move ${note.path}:`, err);
        }
      }
    }
    for (const folderPath of folderPaths) {
      if (targetFolder === folderPath || targetFolder.startsWith(folderPath + "/")) continue;
      const folderName = folderPath.split("/").pop()!;
      const newPath = targetFolder ? `${targetFolder}/${folderName}` : folderName;
      if (newPath !== folderPath) {
        try {
          await invoke("rename_folder", { vault: vaultPath, oldPath: folderPath, newPath });
        } catch (err) {
          console.error(`Failed to move folder ${folderPath}:`, err);
        }
      }
    }
    if (movedIds.length > 0) bulkMoveNotes(movedIds, targetFolder);
    if (folderPaths.length > 0) {
      const { notes: loaded, folders } = await loadVault(vaultPath, useStore.getState().detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles);
      useStore.getState().setNotes(loaded);
      useStore.getState().setFolders(folders);
      
    }
    setDragIds(new Set());
    clearSelection();
  }

  async function handleBulkAddTag() {
    const tag = bulkTagInput.trim().replace(/^#/, "");
    if (!tag) return;
    const ids = [...selectedIds];
    bulkAddTag(ids, tag);
    clearSelection();

    if (!vaultPath) return;
    const st = useStore.getState();
    for (const id of ids) {
      const note = st.notes.find((n) => n.id === id);
      if (!note || !note.path.toLowerCase().endsWith(".md")) continue;
      try {
        const live = await getLiveNoteContent(vaultPath, note);
        const { props, body } = parseFrontmatterProps(live);
        const tagsEntry = props.find((p) => p.key === "tags");
        let changed = false;
        if (tagsEntry) {
          const arr = Array.isArray(tagsEntry.value)
            ? [...tagsEntry.value]
            : String(tagsEntry.value).split(",").map((t) => t.trim()).filter(Boolean);
          if (!arr.includes(tag)) {
            arr.push(tag);
            tagsEntry.type = "list";
            tagsEntry.value = arr;
            changed = true;
          }
        } else {
          props.push({ key: "tags", type: "list", value: [tag] });
          changed = true;
        }
        if (changed) {
          const next = serialiseFrontmatterProps(props, body);
          await writeNote(vaultPath, note.path, next);
          useStore.getState().forceSetNoteContent(id, next);
          useStore.getState().bumpExternalVersion(id);
        }
      } catch (err) {
        console.warn(`Bulk tag write failed for ${note.path}:`, err);
      }
    }
  }

  // Debounced search term for filtering (avoids lag on large vaults)
  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Auto-reveal active note in sidebar tree
  const effectiveRevealId = activeTabId ?? activeNoteId;
  useEffect(() => {
    if (!effectiveRevealId) return;
    // Compute parent folder paths for the active note
    const parts = effectiveRevealId.split("/");
    if (parts.length > 1) {
      const parentPaths: string[] = [];
      for (let i = 1; i < parts.length; i++) {
        parentPaths.push(parts.slice(0, i).join("/"));
      }
      ensureFoldersExpanded(parentPaths);
    }
    // Scroll into view after a brief delay to allow render
    const timer = setTimeout(() => {
      const el = document.querySelector(`[data-note-id="${CSS.escape(effectiveRevealId)}"]`);
      if (el) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [effectiveRevealId, ensureFoldersExpanded]);

  const view = sidebarView;
  const setView = setSidebarView;
  const useVirtualTree = view === "folders" && notes.length > 200;
  const [newFolderMode, setNewFolderMode] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const newFolderInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isTagSearch = debouncedSearch.trim().startsWith("#");
  const noteMeta = useStore((s) => (view === "tags" || isTagSearch ? s.noteMeta : EMPTY_NOTE_META));

  useEffect(() => {
    const handleFocusSearch = () => {
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 0);
    };
    window.addEventListener("grimoire:focus-sidebar-search", handleFocusSearch);
    return () => window.removeEventListener("grimoire:focus-sidebar-search", handleFocusSearch);
  }, []);

  const prevHiddenFolders = useRef(showHiddenFolders);
  const prevHiddenFiles = useRef(showHiddenFiles);
  const reloadSeq = useRef(0);

  useEffect(() => {
    if (prevHiddenFolders.current !== showHiddenFolders || prevHiddenFiles.current !== showHiddenFiles) {
      prevHiddenFolders.current = showHiddenFolders;
      prevHiddenFiles.current = showHiddenFiles;
      if (vaultPath) {
        const seq = ++reloadSeq.current;
        const capturedVp = vaultPath;
        loadVault(capturedVp, useStore.getState().detectAllExtensions, showHiddenFolders, showHiddenFiles)
          .then(({ notes: loaded, folders }) => {
            if (seq !== reloadSeq.current || useStore.getState().vaultPath !== capturedVp) return;
            useStore.getState().setNotes(loaded);
            useStore.getState().setFolders(folders);
          })
          .catch(console.error);
      }
    }
  }, [showHiddenFolders, showHiddenFiles, vaultPath]);

  const visibleNotes = useMemo(() =>
    notes.filter((n) => {
      const parts = n.path.split("/");
      const filename = parts[parts.length - 1] ?? "";
      if (!showHiddenFiles && filename.startsWith(".")) return false;
      if (!showHiddenFolders && parts.slice(0, -1).some((seg) => seg.startsWith("."))) return false;
      return true;
    }),
    [notes, showHiddenFiles, showHiddenFolders]
  );
  const visibleFolders = useMemo(() =>
    showHiddenFolders ? folders : folders.filter((f) => !f.split("/").some((s) => s.startsWith("."))),
    [folders, showHiddenFolders]
  );

  // Sidebar quicksearch: supports title/filename, path:<prefix>, and #<tag>.
  // Full-text vault search (with regex/operators) lives in Ctrl+Shift+F.
  const filtered = useMemo(() => {
    if (!debouncedSearch) return visibleNotes;
    const raw = debouncedSearch.trim().toLowerCase();
    if (!raw) return visibleNotes;
    if (raw.startsWith("path:")) {
      const prefix = raw.slice(5).trim();
      return visibleNotes.filter((n) => n.path.toLowerCase().startsWith(prefix) || n.path.toLowerCase().includes(prefix));
    }
    if (raw.startsWith("#")) {
      const tagNeedle = raw.slice(1).trim();
      return visibleNotes.filter((n) => {
        const metaTags = noteMeta.get(n.id)?.tags ?? [];
        return n.tags.some((t) => t.toLowerCase() === tagNeedle) || metaTags.some((t) => t.toLowerCase() === tagNeedle);
      });
    }
    return visibleNotes.filter((n) => {
      const filename = (n.path.split("/").pop() ?? "").toLowerCase();
      return n.title.toLowerCase().includes(raw) || filename.includes(raw);
    });
  }, [debouncedSearch, visibleNotes, noteMeta]);

  const sortedFiltered = useMemo(() => sortNotes(filtered, sortOrder), [filtered, sortOrder]);
  const starredNotes = useMemo(() => {
    const starredSet = new Set(starredNoteIds);
    return sortNotes(visibleNotes.filter((n) => starredSet.has(n.id)), sortOrder);
  }, [visibleNotes, starredNoteIds, sortOrder]);
  const { allTags, tagCounts } = useMemo(() => {
    if (view !== "tags") return { allTags: [] as string[], tagCounts: new Map<string, number>() };
    const counts = new Map<string, number>();
    for (const n of visibleNotes) {
      const seen = new Set<string>();
      for (const t of n.tags) seen.add(t);
      const mt = noteMeta.get(n.id)?.tags;
      if (mt) for (const t of mt) seen.add(t);
      for (const t of seen) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return { allTags: [...counts.keys()].sort(), tagCounts: counts };
  }, [view, visibleNotes, noteMeta]);
  const tree = useMemo(
    () => buildTree(debouncedSearch ? filtered : visibleNotes, debouncedSearch ? [] : visibleFolders, sortOrder),
    [debouncedSearch, filtered, visibleNotes, visibleFolders, sortOrder]
  );

  // Unique folder paths (non-root)
  const allFolders = visibleFolders;

  // All selectable IDs in UI display order (for shift-click range selection)
  const allSelectableIds = useMemo(() => {
    if (view === "notes") {
      return sortedFiltered.map(n => n.id);
    } else if (view === "folders") {
      const ids: string[] = [];
      function walk(node: FolderNode) {
        if (node.name) ids.push(node.path);
        for (const child of node.children) walk(child);
        for (const note of node.notes) ids.push(note.id);
      }
      walk(tree);
      return ids;
    } else {
      return visibleNotes.map(n => n.id);
    }
  }, [view, sortedFiltered, tree, visibleNotes]);

  async function handleDelete(note: Note) {
    if (!vaultPath) return;
    await deleteNoteFile(vaultPath, note.path).catch(console.error);
    deleteNote(note.id);
  }

  async function handleRename(note: Note, newTitle: string) {
    if (!vaultPath) return;
    const newPath = buildRenamedPath(note.path, newTitle);
    const collision = newPath !== note.path && notes.some((n) => n.id !== note.id && n.path.toLowerCase() === newPath.toLowerCase());
    if (collision) {
      await appAlert(`A file named "${newPath}" already exists.`);
      return;
    }
    try {
      const { failed } = await renameNoteAndLinks(vaultPath, note, newPath, newTitle);
      if (failed.length > 0) await appAlert(`Renamed, but links in ${failed.length} note(s) could not be updated:\n${failed.join("\n")}`);
    } catch (err) {
      console.error("Failed to rename note:", err);
      await appAlert(`Couldn't rename "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleMove(note: Note, targetFolder: string) {
    if (!vaultPath) return;
    const filename = note.path.split("/").pop()!;
    const newPath = targetFolder ? `${targetFolder}/${filename}` : filename;
    if (newPath === note.path) return;
    const collision = notes.some((n) => n.path.toLowerCase() === newPath.toLowerCase());
    if (collision) {
      await appAlert(`A file named "${newPath}" already exists.`);
      return;
    }
    try {
      const { failed } = await renameNoteAndLinks(vaultPath, note, newPath, note.title);
      if (failed.length > 0) await appAlert(`Moved, but links in ${failed.length} note(s) could not be updated:\n${failed.join("\n")}`);
    } catch (err) {
      console.error("Failed to move note:", err);
      await appAlert(`Couldn't move "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleNewNoteInFolder(folderPath: string) {
    if (!vaultPath) return;
    const now = Date.now();
    // Collision-safe Untitled naming
    let filename = "Untitled.md";
    let counter = 1;
    const prefix = folderPath ? `${folderPath}/` : "";
    const existingPaths = new Set(notes.map((n) => n.path));
    while (existingPaths.has(prefix + filename)) {
      counter++;
      filename = `Untitled-${counter}.md`;
    }
    const id = prefix + filename;
    const content = "# Untitled\n\n";
    const note: Note = { id, title: "Untitled", content, path: id, tags: [], createdAt: now, updatedAt: now, wordCount: 0 };
    await writeNote(vaultPath, id, content).catch(console.error);
    addNote(note);
    useStore.getState().ensureFoldersExpanded([folderPath]);
    setPendingRenameNoteId(id);
    openNoteRespectingSetting(id);
  }

  async function handleCreateFolder() {
    const name = newFolderName.trim().replace(/[/\\:*?"<>|]/g, "").trim();
    if (!name || !vaultPath) { setNewFolderMode(false); setNewFolderName(""); return; }
    try {
      await createFolder(vaultPath, name);
      const currentFolders = useStore.getState().folders;
      if (!currentFolders.includes(name)) {
        useStore.getState().setFolders([...currentFolders, name]);
      }
      useStore.getState().ensureFoldersExpanded([name]);
    } catch (err) {
      console.error("Failed to create folder:", err);
      await appAlert(`Couldn't create folder "${name}": ${err instanceof Error ? err.message : String(err)}`);
    }
    setNewFolderMode(false);
    setNewFolderName("");
  }

  async function handleMakeCopy(note: Note) {
    if (!vaultPath) return;
    const existingLower = new Set(notes.map((n) => n.path.toLowerCase()));
    let copyIndex = 1;
    let baseName = `${note.title || "Untitled"} (copy)`;
    let newPath = buildRenamedPath(note.path, baseName);
    while (existingLower.has(newPath.toLowerCase())) {
      copyIndex++;
      baseName = `${note.title || "Untitled"} (copy ${copyIndex})`;
      newPath = buildRenamedPath(note.path, baseName);
    }
    // Copy the note's REAL text (in-memory edits, else disk). notes[].content
    // is "" for notes loaded from disk, so copying it produced an empty file.
    let content: string;
    try {
      content = await getLiveNoteContent(vaultPath, note);
    } catch (err) {
      await appAlert(`Couldn't read "${note.title}" to copy it: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const now = Date.now();
    const newNote: Note = {
      id: newPath,
      title: baseName,
      content,
      path: newPath,
      tags: [...note.tags],
      createdAt: now,
      updatedAt: now,
      wordCount: content.trim().split(/\s+/).filter(Boolean).length,
    };
    try {
      await writeNote(vaultPath, newPath, content);
    } catch (err) {
      await appAlert(`Couldn't create the copy: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    addNote(newNote);
  }

  const effectiveActiveId = activeTabId ?? activeNoteId;
  const noteItemProps = (note: Note) => ({
    note, active: note.id === effectiveActiveId,
    autoRename: pendingRenameNoteId === note.id,
    onRenameCommitted: () => { if (pendingRenameNoteId === note.id) setPendingRenameNoteId(null); },
    unsaved: unsavedNoteIds.has(note.id),
    onClick: (e: React.MouseEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (selectedIds.size > 0 && !selectedIds.has(note.id)) {
          clearSelection();
        }
      }

      if (isEditableFile(note.path)) {
        if (openInNewWindowByDefault && onOpenInNewWindow) {
          onOpenInNewWindow(note.id);
        } else {
          openNoteRespectingSetting(note.id);
        }
      } else if (vaultPath) {
        invoke("open_in_default_app", { path: `${vaultPath}/${note.path}` }).catch(console.error);
      }
    },
    onRename: handleRename,
    onDelete: handleDelete,
    onMove: handleMove,
    folders: allFolders,
    selectable: true,
    selected: selectedIds.has(note.id),
    onToggleSelect: toggleSelect,
    vaultPath,
    isStarred: starredNoteIds.includes(note.id),
    onToggleStar: toggleStar,
    // Explicit "Open in new tab" context action must ALWAYS open a new tab,
    // regardless of the openNotesInNewTab setting (that setting governs plain
    // clicks). Wiring this to openNoteRespectingSetting made it reuse the
    // current tab when the setting was OFF — the opposite of what the menu says.
    onOpenTab: openTab,
    onMakeCopy: handleMakeCopy,
    onOpenInNewWindow,
    draggableId: note.id,
    setDragIds,
    selectionCount: selectedIds.size,
  });

  // sidebarCollapsed is a desktop concept — inside the mobile drawer the
  // sidebar must always render (App auto-collapses on narrow windows, which
  // would otherwise leave the drawer permanently empty on phones).
  const isMobile = getBridge().isMobile;
  if (sidebarCollapsed && !isMobile) {
    return null;
  }

  return (
    <div style={{ ...styles.sidebar, width: isMobile ? "100%" : sidebarWidth }} className="grimoire-sidebar">
      <div style={styles.header}>
        <span style={styles.vaultName}>{vaultName}</span>
        <div style={styles.headerActions}>
          <button onClick={onOpenVault} style={styles.iconBtn} title="Open vault"><FolderOpen size={14} /></button>
          <button onClick={onNewNote} style={styles.iconBtn} title="New note"><Plus size={14} /></button>
          <button onClick={() => setSidebarCollapsed(true)} style={styles.iconBtn} title="Collapse"><ChevronLeft size={14} /></button>
        </div>
      </div>

      <div style={styles.searchRow}>
        <Search size={12} color="var(--muted)" />
        <input
          ref={searchInputRef}
          style={styles.searchInput}
          placeholder="Search notes..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {searchQuery && <button type="button" onClick={() => setSearchQuery("")} style={styles.clearBtn} title="Clear search">✕</button>}
      </div>

      {/* Quick-toggle toolbar */}
      <QuickToolbar
        onNewNote={onNewNote}
        onNewFolder={() => {
          setView("folders");
          setNewFolderMode(true);
          setNewFolderName("");
          setTimeout(() => newFolderInputRef.current?.focus(), 0);
        }}
      />

      <div style={styles.tabs}>
        {(["folders", "notes", "tags", "starred"] as const).map((v) => (
          <button
            type="button"
            key={v}
            style={{ ...styles.tab, ...(view === v ? styles.tabActive : {}) }}
            onClick={() => setView(v)}
          >
            {v === "folders" && <><Folder size={12} /> Tree</>}
            {v === "notes" && <><FileText size={12} /> Recent</>}
            {v === "tags" && <><Hash size={12} /> Tags</>}
            {v === "starred" && (
              <>
                <Bookmark size={12} /> Bookmarks
                {starredNoteIds.length > 0 && <span style={styles.starBadge}>{starredNoteIds.length}</span>}
              </>
            )}
          </button>
        ))}
      </div>

      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div style={{ background: "rgba(var(--accent-rgb), 0.1)", borderBottom: "1px solid var(--overlay)", padding: "5px 8px", display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 600, color: "var(--mauve)", flex: 1 }}>
              {selectedIds.size} selected
            </span>
            <button
              type="button"
              style={{ ...styles.actionBtn, fontSize: 10, gap: 3, color: "var(--muted)", padding: "2px 6px", background: "var(--overlay)", borderRadius: 4 }}
              onClick={clearSelection}
              title="Clear selection"
            >
              <XIcon size={10} /> Clear
            </button>
          </div>
          {!confirmBulkDelete && !bulkTagMode && !bulkMoveMode && (
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              <button
                type="button"
                style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--red)", color: "var(--bg)", fontWeight: 600 }}
                onClick={() => setConfirmBulkDelete(true)}
              >
                <Trash2 size={9} style={{ display: "inline", marginRight: 3 }} />Delete
              </button>
              <button
                type="button"
                style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--overlay)", color: "var(--subtext)" }}
                onClick={() => setBulkTagMode(true)}
              >
                <Tag size={9} style={{ display: "inline", marginRight: 3 }} />Add Tag
              </button>
              <button
                type="button"
                style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--overlay)", color: "var(--subtext)" }}
                onClick={() => setBulkMoveMode(true)}
              >
                <MoveIcon size={9} style={{ display: "inline", marginRight: 3 }} />Move
              </button>
            </div>
          )}
          {confirmBulkDelete && (
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <span style={{ fontSize: 10, color: "var(--red)", flex: 1 }}>Delete {selectedIds.size} notes?</span>
              <button type="button" style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--red)", color: "var(--bg)", fontWeight: 600 }} onClick={handleBulkDelete}>Yes</button>
              <button type="button" style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--overlay)", color: "var(--subtext)" }} onClick={() => setConfirmBulkDelete(false)}>No</button>
            </div>
          )}
          {bulkTagMode && (
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <input
                autoFocus
                style={{ flex: 1, fontSize: 11, color: "var(--text)", background: "var(--overlay)", border: "1px solid var(--mauve)", borderRadius: 4, padding: "2px 6px", outline: "none" }}
                placeholder="tag name…"
                value={bulkTagInput}
                onChange={(e) => setBulkTagInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleBulkAddTag(); if (e.key === "Escape") setBulkTagMode(false); }}
              />
              <button type="button" style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--mauve)", color: "var(--bg)", fontWeight: 600 }} onClick={handleBulkAddTag}>Add</button>
              <button type="button" style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--overlay)", color: "var(--subtext)" }} onClick={() => setBulkTagMode(false)}>✕</button>
            </div>
          )}
          {bulkMoveMode && (
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 10, color: "var(--subtext)" }}>Move to folder:</span>
              <div style={{ display: "flex", flexDirection: "column", gap: 3, maxHeight: 200, overflowY: "auto" }}>
                <button
                  type="button"
                  style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--overlay)", color: "var(--subtext)", textAlign: "left" }}
                  onClick={() => handleBulkMove("")}
                >
                  / root
                </button>
                {allFolders.map((f) => (
                  <button
                    type="button"
                    key={f}
                    style={{ fontSize: 10, padding: "2px 7px", borderRadius: 4, cursor: "pointer", background: "var(--overlay)", color: "var(--subtext)", textAlign: "left" }}
                    onClick={() => handleBulkMove(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <button type="button" style={{ fontSize: 10, padding: "2px 5px", borderRadius: 4, cursor: "pointer", color: "var(--muted)" }} onClick={() => setBulkMoveMode(false)}>Cancel</button>
            </div>
          )}
        </div>
      )}

      <div
        style={{
          ...styles.list,
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflowY: useVirtualTree || (view === "notes" && sortedFiltered.length > 50) ? "hidden" : "auto",
        }}
        className="grimoire-sidebar-tree"
      >
        {view === "notes" ? (
          sortedFiltered.length === 0 ? (
            <p style={styles.empty}>{searchQuery ? "No matches." : "No notes yet."}</p>
          ) : (
            <>
              {/* Select-all row — appears on hover of the list or when something is selected */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 10px", borderBottom: "1px solid var(--overlay)", flexShrink: 0 }}>
                <button
                  type="button"
                  style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10, color: "var(--muted)", cursor: "pointer", padding: "1px 0" }}
                  onClick={() => selectedIds.size === sortedFiltered.length ? clearSelection() : selectAll(sortedFiltered)}
                  title={selectedIds.size === sortedFiltered.length ? "Deselect all" : "Select all"}
                >
                  {selectedIds.size === sortedFiltered.length && sortedFiltered.length > 0
                    ? <CheckSquare size={11} color="var(--mauve)" />
                    : <Square size={11} color="var(--overlay)" />}
                  {selectedIds.size > 0 ? `${selectedIds.size}/${sortedFiltered.length}` : "Select all"}
                </button>
              </div>
              <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                <VirtualNoteList notes={sortedFiltered} renderNote={(note) => <NoteItem key={note.id} {...noteItemProps(note)} />} />
              </div>
            </>
          )
        ) : view === "starred" ? (
          <div style={{ padding: "8px 0" }}>
            {starredNotes.length === 0 ? (
              <p style={styles.empty}>No bookmarks yet.<br />Right-click any note and choose Bookmark.</p>
            ) : (
              starredNotes.map((note) => <NoteItem key={note.id} {...noteItemProps(note)} />)
            )}
          </div>
        ) : view === "tags" ? (
          <div style={{ padding: "8px 0" }}>
            {allTags.map((tag) => (
              <button type="button" key={tag} style={styles.tagItem} onClick={() => { setSearchQuery(`#${tag}`); setView("notes"); }}>
                <Hash size={11} color="var(--mauve)" />
                <span>{tag}</span>
                <span style={styles.tagCount}>{tagCounts.get(tag) ?? 0}</span>
              </button>
            ))}
            {allTags.length === 0 && <p style={styles.empty}>No tags yet.</p>}
          </div>
        ) : (
          <>
            {/* New folder header */}
            <div style={styles.folderViewHeader}>
              <span style={styles.folderViewLabel}>Folders</span>
              <button
                style={styles.iconBtn}
                title="New folder"
                onClick={() => { setNewFolderMode(true); setNewFolderName(""); setTimeout(() => newFolderInputRef.current?.focus(), 0); }}
              >
                <FolderPlus size={12} />
              </button>
            </div>
            {newFolderMode && (
              <div style={styles.newFolderRow}>
                <FolderPlus size={11} color="var(--lavender)" />
                <input
                  ref={newFolderInputRef}
                  style={styles.newFolderInput}
                  placeholder="folder name…"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCreateFolder();
                    if (e.key === "Escape") { setNewFolderMode(false); setNewFolderName(""); }
                  }}
                  onBlur={() => { if (!newFolderName.trim()) { setNewFolderMode(false); setNewFolderName(""); } }}
                />
              </div>
            )}
            {(debouncedSearch ? filtered.length : visibleNotes.length) === 0 && visibleFolders.length === 0
              ? <p style={styles.empty}>{searchQuery ? "No matches." : "No notes yet."}</p>
              : useVirtualTree
                ? <FlatFolderTree
                    tree={tree}
                    expandedFolders={expandedFolders}
                    activeNoteId={effectiveActiveId}
                    noteItemProps={noteItemProps}
                    onNewNoteInFolder={handleNewNoteInFolder}
                    vaultPath={vaultPath}
                    dragIds={dragIds}
                    dragOverPath={dragOverPath}
                    setDragOverPath={setDragOverPath}
                    onDropOnFolder={handleBulkMove}
                    selectedIds={selectedIds}
                    setDragIds={setDragIds}
                    onToggleSelect={toggleSelect}
                    setLastClickedId={setLastClickedId}
                  />
                : <FolderTree
                    node={tree}
                    depth={0}
                    activeNoteId={effectiveActiveId}
                    noteItemProps={noteItemProps}
                    onNewNoteInFolder={handleNewNoteInFolder}
                    vaultPath={vaultPath}
                    dragIds={dragIds}
                    dragOverPath={dragOverPath}
                    setDragOverPath={setDragOverPath}
                    onDropOnFolder={handleBulkMove}
                    selectedIds={selectedIds}
                    setDragIds={setDragIds}
                    onToggleSelect={toggleSelect}
                    lastClickedId={lastClickedId}
                    setLastClickedId={setLastClickedId}
                  />
            }
          </>
        )}
      </div>

      <div style={styles.footer}>
        <span style={styles.vaultNameFooter} onClick={onOpenVault} title="Click to switch vault">{vaultName}</span>
        <span style={styles.noteCount}>{visibleNotes.length} notes</span>
      </div>
    </div>
  );
});

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  sidebar: { display: "flex", flexDirection: "column", background: "var(--surface)", borderRight: "1px solid var(--overlay)", height: "100%", flexShrink: 0, overflow: "hidden", overflowX: "clip" },
  collapsed: { display: "flex", flexDirection: "column", alignItems: "center", gap: 4, padding: "8px 4px", background: "var(--surface)", borderRight: "1px solid var(--overlay)", width: 36, flexShrink: 0 },
  header: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px 6px", gap: 4 },
  headerActions: { display: "flex", gap: 2 },
  vaultName: { fontSize: 12, fontWeight: 600, color: "var(--lavender)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  searchRow: { display: "flex", alignItems: "center", gap: 6, margin: "0 8px 6px", padding: "5px 8px", background: "var(--overlay)", borderRadius: 6 },
  searchInput: { flex: 1, fontSize: 12, color: "var(--text)" },
  clearBtn: { fontSize: 10, color: "var(--muted)", cursor: "pointer", padding: 0 },
  tabs: { display: "flex", borderBottom: "1px solid var(--overlay)", padding: "0 8px" },
  tab: { display: "flex", alignItems: "center", gap: 4, padding: "5px 7px", fontSize: 11, color: "var(--subtle)", cursor: "pointer", borderBottom: "2px solid transparent" },
  tabActive: { color: "var(--lavender)", borderBottomColor: "var(--lavender)" },
  list: { flex: 1, overflowY: "auto", padding: "4px 0", minHeight: 0 },

  noteItem: { display: "flex", flexDirection: "column", gap: 0, width: "100%", padding: "2px 8px", cursor: "pointer", transition: "background 0.1s", height: 28 },
  noteItemActive: { background: "var(--overlay)" },
  noteTitle: { display: "flex", alignItems: "center", gap: 4 },
  noteMeta: { fontSize: 10, color: "var(--muted)" },
  dot: { width: 6, height: 6, borderRadius: "50%", background: "var(--yellow)", flexShrink: 0 },
  actionBtn: { display: "flex", alignItems: "center", cursor: "pointer", padding: 2, borderRadius: 3, flexShrink: 0 },
  starBadge: { fontSize: 9, background: "var(--yellow)", color: "var(--bg)", padding: "1px 4px", borderRadius: 8, fontWeight: 700, marginLeft: 2 },

  renameInput: {
    width: "100%", fontSize: 12, color: "var(--text)",
    background: "var(--overlay)", borderRadius: 4, padding: "3px 6px",
    border: "1px solid var(--mauve)", outline: "none",
  },

  tagItem: { display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 12px", fontSize: 12, color: "var(--subtext)", cursor: "pointer" },
  tagCount: { marginLeft: "auto", fontSize: 10, color: "var(--muted)" },

  folderViewHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 10px 2px", borderBottom: "1px solid var(--overlay)" },
  folderViewLabel: { fontSize: 9, fontWeight: 600, letterSpacing: "0.08em", color: "var(--muted)", textTransform: "uppercase" as const },
  newFolderRow: { display: "flex", alignItems: "center", gap: 6, padding: "5px 10px", background: "var(--overlay)" },
  newFolderInput: { flex: 1, fontSize: 12, color: "var(--text)", background: "none", outline: "none", border: "none" },

  footer: { display: "flex", alignItems: "center", gap: 4, padding: "4px 10px", borderTop: "1px solid var(--overlay)", flexShrink: 0 },
  vaultNameFooter: { fontSize: 10, color: "var(--lavender)", fontWeight: 500, cursor: "pointer" },
  noteCount: { fontSize: 10, color: "var(--muted)", marginLeft: "auto" },
  iconBtn: { display: "flex", alignItems: "center", justifyContent: "center", padding: 4, borderRadius: 4, color: "var(--subtle)", cursor: "pointer" },
  collapseBtn: { display: "flex", alignItems: "center", justifyContent: "center", padding: 4, borderRadius: 4, color: "var(--subtle)", cursor: "pointer", marginBottom: 8 },
  empty: { padding: "16px 12px", fontSize: 12, color: "var(--muted)", textAlign: "center" },
};

const treeStyles: Record<string, React.CSSProperties> = {
  folder: { display: "flex", alignItems: "center", gap: 5, width: "100%", padding: "2px 8px", fontSize: 13, lineHeight: 1.3, color: "var(--subtext)", cursor: "default", textAlign: "left", fontWeight: 600 },
  folderName: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  count: { fontSize: 10, color: "var(--muted)", flexShrink: 0 },
  note: { display: "flex", alignItems: "center", gap: 5, width: "100%", padding: "2px 8px", fontSize: 13, lineHeight: 1.3, color: "var(--text)", cursor: "pointer", textAlign: "left", fontWeight: 400 },
  noteTitle: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  folderAddBtn: {
    position: "absolute" as const, right: 6, top: "50%", transform: "translateY(-50%)",
    display: "flex", alignItems: "center", justifyContent: "center",
    padding: 2, borderRadius: 3, color: "var(--subtle)", cursor: "pointer", zIndex: 1,
  },
};

export default Sidebar;
