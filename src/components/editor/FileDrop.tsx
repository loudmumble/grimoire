import React, { useState, useRef, useCallback } from "react";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";

interface FileDropProps {
  noteId: string;
  onInsert: (markdown: string) => void;
  children: React.ReactNode;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);

function isImageFile(filename: string): boolean {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.has(ext);
}

/**
 * Wraps the editor in a drag-drop zone.
 * When a file is dropped:
 *   1. The file is copied to `<vault>/<note-folder>/assets/`
 *   2. A markdown image or link is inserted at cursor (via onInsert callback)
 */
export default function FileDrop({ noteId, onInsert, readOnly = false, children }: FileDropProps & { readOnly?: boolean }) {
  const { vaultPath, notes, defaultAttachmentFolder } = useStore(useShallow((s) => ({
    vaultPath: s.vaultPath,
    notes: s.notes,
    defaultAttachmentFolder: s.defaultAttachmentFolder,
  })));
  const [dragging, setDragging] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const dragCounter = useRef(0);

  const getAssetFolder = useCallback(() => {
    const configured = (defaultAttachmentFolder || "").trim().replace(/^\/+|\/+$/g, "");
    if (configured) return configured;
    const note = notes.find((n) => n.id === noteId);
    if (!note) return "attachments";
    const folder = note.path.includes("/")
      ? note.path.split("/").slice(0, -1).join("/")
      : "";
    return folder ? `${folder}/assets` : "attachments";
  }, [defaultAttachmentFolder, noteId, notes]);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current += 1;
    if (e.dataTransfer.types.includes("Files")) {
      setDragging(true);
    }
  }, [readOnly]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setDragging(false);
    }
  }, [readOnly]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  }, [readOnly]);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current = 0;
    setDragging(false);
    setErrorMsg(null);

    if (!vaultPath) {
      setErrorMsg("No vault open.");
      return;
    }

    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;

    setDropping(true);
    const assetFolder = getAssetFolder();
    const insertLines: string[] = [];

    for (const file of files) {
      const filename = file.name;
      const destRelative = `${assetFolder}/${filename}`;

      // Native path of the dropped file. Electron 32+ removed File.path, so ask
      // the preload (webUtils.getPathForFile); older shells still have .path.
      const filePath = window.electronAPI?.getPathForFile?.(file)
        || (file as File & { path?: string }).path;
      if (!filePath) {
        setErrorMsg(`Cannot determine path for "${filename}". Drag from a file manager.`);
        continue;
      }

      try {
        const savedRelative = await invoke<string>("copy_file_to_vault", {
          src: filePath,
          vault: vaultPath,
          destRelative,
        });

        // Link targets are URLs: these characters would be read as something else.
        const url = savedRelative.replace(/[%#?<>]/g, encodeURIComponent);
        // A path with spaces or brackets only parses as a link inside <…>.
        const target = /[\s()]/.test(url) ? `<${url}>` : url;
        const label = filename.replace(/[[\]]/g, "\\$&");
        insertLines.push(`${isImageFile(filename) ? "!" : ""}[${label}](${target})`);
      } catch (err) {
        setErrorMsg(`Failed to copy "${filename}": ${String(err)}`);
      }
    }

    setDropping(false);
    if (insertLines.length > 0) {
      onInsert(insertLines.join("\n") + "\n");
    }
  }, [readOnly, vaultPath, getAssetFolder, onInsert]);

  return (
    <div
      style={{ position: "relative", height: "100%", width: "100%" }}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {children}

      {/* Drop overlay */}
      {dragging && (
        <div style={{
          position: "absolute", inset: 0, zIndex: 50,
          background: "rgba(30,30,46,0.82)",
          border: "2px dashed var(--mauve)",
          borderRadius: 8,
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10,
          pointerEvents: "none",
        }}>
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--mauve)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="12" y1="18" x2="12" y2="12" />
            <line x1="9" y1="15" x2="15" y2="15" />
          </svg>
          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--mauve)" }}>Drop to attach file</span>
          <span style={{ fontSize: 11, color: "var(--subtext)" }}>File will be copied to note assets folder</span>
        </div>
      )}

      {/* Dropping spinner */}
      {dropping && (
        <div style={{
          position: "absolute", inset: 0, zIndex: 50,
          background: "rgba(30,30,46,0.7)",
          display: "flex", alignItems: "center", justifyContent: "center",
          pointerEvents: "none",
        }}>
          <span style={{ fontSize: 13, color: "var(--mauve)" }}>Copying…</span>
        </div>
      )}

      {/* Error toast */}
      {errorMsg && (
        <div
          style={{
            position: "absolute", bottom: 12, left: "50%", transform: "translateX(-50%)",
            background: "var(--red)", color: "var(--bg)", fontSize: 12, fontWeight: 600,
            padding: "6px 14px", borderRadius: 8, zIndex: 60, maxWidth: 300, textAlign: "center",
            cursor: "pointer",
          }}
          onClick={() => setErrorMsg(null)}
        >
          {errorMsg}
        </div>
      )}
    </div>
  );
}
