import { useCallback, useEffect, useRef } from "react";

interface ResizeHandleProps {
  /** "left" = resize a panel to the left of this handle; "right" = panel to the right */
  side: "left" | "right";
  onResize: (delta: number) => void;
  onResizeEnd?: () => void;
}

export default function ResizeHandle({ side, onResize, onResizeEnd }: ResizeHandleProps) {
  const startX = useRef(0);
  const dragging = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  // Store callbacks in refs so drag handlers always use latest versions
  const onResizeRef = useRef(onResize);
  const onResizeEndRef = useRef(onResizeEnd);
  onResizeRef.current = onResize;
  onResizeEndRef.current = onResizeEnd;

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const startDrag = useCallback(
    (clientX: number) => {
      cleanupRef.current?.();
      startX.current = clientX;
      dragging.current = true;

      const handleMouseMove = (ev: MouseEvent) => {
        if (!dragging.current) return;
        const delta = ev.clientX - startX.current;
        startX.current = ev.clientX;
        onResizeRef.current(side === "left" ? delta : -delta);
      };

      const handleTouchMove = (ev: TouchEvent) => {
        if (!dragging.current || !ev.touches[0]) return;
        const delta = ev.touches[0].clientX - startX.current;
        startX.current = ev.touches[0].clientX;
        onResizeRef.current(side === "left" ? delta : -delta);
      };

      const cleanup = () => {
        dragging.current = false;
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", cleanup);
        document.removeEventListener("touchmove", handleTouchMove);
        document.removeEventListener("touchend", cleanup);
        document.removeEventListener("touchcancel", cleanup);
        if (cleanupRef.current === cleanup) cleanupRef.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        onResizeEndRef.current?.();
      };

      cleanupRef.current = cleanup;
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", cleanup);
      document.addEventListener("touchmove", handleTouchMove, { passive: true });
      document.addEventListener("touchend", cleanup);
      document.addEventListener("touchcancel", cleanup);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    },
    [side]
  );

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      startDrag(e.clientX);
    },
    [startDrag]
  );

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches[0]) startDrag(e.touches[0].clientX);
    },
    [startDrag]
  );

  return (
    <div
      onMouseDown={onMouseDown}
      onTouchStart={onTouchStart}
      className="grimoire-resize-handle"
      style={{
        width: 4,
        cursor: "col-resize",
        flexShrink: 0,
        background: "transparent",
        position: "relative",
        zIndex: 10,
      }}
    >
      {/* Hover indicator line */}
      <div
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 1,
          width: 2,
          background: "var(--mauve)",
          opacity: 0,
          transition: "opacity 0.15s",
          borderRadius: 1,
        }}
        className="resize-handle-indicator"
      />
      <style>{`
        div:hover > .resize-handle-indicator { opacity: 0.5 !important; }
      `}</style>
    </div>
  );
}
