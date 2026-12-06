import { useEffect, useState } from "react";
import { convertFileSrc } from "@/lib/bridge";
import { useStore } from "@/store";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif", "tiff"]);

export function isImageFile(filename: string): boolean {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.has(ext);
}

export default function ImageViewer({ noteId }: { noteId: string }) {
  const [error, setError] = useState<string | null>(null);
  const vaultPath = useStore((s) => s.vaultPath);

  useEffect(() => {
    setError(null);
  }, [noteId]);

  const fullPath = vaultPath ? `${vaultPath}/${noteId}` : noteId;
  const src = window.electronAPI ? convertFileSrc(fullPath) : fullPath;
  const filename = noteId.split("/").pop() ?? noteId;

  if (error) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "var(--muted)", gap: 8, padding: 40 }}>
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
        <div style={{ fontSize: 13 }}>Unable to load image</div>
        <div style={{ fontSize: 11, color: "var(--subtext0)" }}>{error}</div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", overflowY: "auto", overflowX: "clip", background: "var(--mantle)", padding: 24, gap: 12 }}>
      <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>{filename}</div>
      <img
        src={src}
        alt={filename}
        onError={() => setError(`Could not load ${filename}`)}
        style={{
          maxWidth: "100%",
          maxHeight: "calc(100vh - 120px)",
          objectFit: "contain",
          borderRadius: 6,
          boxShadow: "0 2px 12px rgba(0,0,0,0.3)",
        }}
      />
    </div>
  );
}