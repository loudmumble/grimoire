/**
 * Touch gesture utilities for mobile.
 * Provides swipe detection and long-press handling.
 */

export interface SwipeEvent {
  direction: "left" | "right" | "up" | "down";
  deltaX: number;
  deltaY: number;
  velocity: number;
}

interface TouchState {
  startX: number;
  startY: number;
  startTime: number;
  currentX: number;
  currentY: number;
}

const SWIPE_THRESHOLD = 50; // Minimum distance in px
const SWIPE_VELOCITY = 0.3; // Minimum velocity in px/ms
const EDGE_ZONE = 24; // Edge swipe detection zone in px
const LONG_PRESS_MS = 500;

/**
 * Attach swipe detection to an element.
 * Returns a cleanup function.
 */
export function onSwipe(
  element: HTMLElement,
  callback: (e: SwipeEvent) => void,
): () => void {
  let touch: TouchState | null = null;

  const onStart = (e: TouchEvent) => {
    const t = e.touches[0];
    touch = {
      startX: t.clientX,
      startY: t.clientY,
      startTime: Date.now(),
      currentX: t.clientX,
      currentY: t.clientY,
    };
  };

  const onMove = (e: TouchEvent) => {
    if (!touch) return;
    const t = e.touches[0];
    touch.currentX = t.clientX;
    touch.currentY = t.clientY;
  };

  const onEnd = () => {
    if (!touch) return;
    const dx = touch.currentX - touch.startX;
    const dy = touch.currentY - touch.startY;
    const dt = Date.now() - touch.startTime;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    const velocity = Math.max(absDx, absDy) / dt;

    if (velocity >= SWIPE_VELOCITY && Math.max(absDx, absDy) >= SWIPE_THRESHOLD) {
      const direction: SwipeEvent["direction"] =
        absDx > absDy
          ? dx > 0 ? "right" : "left"
          : dy > 0 ? "down" : "up";

      callback({ direction, deltaX: dx, deltaY: dy, velocity });
    }
    touch = null;
  };

  element.addEventListener("touchstart", onStart, { passive: true });
  element.addEventListener("touchmove", onMove, { passive: true });
  element.addEventListener("touchend", onEnd, { passive: true });

  return () => {
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove);
    element.removeEventListener("touchend", onEnd);
  };
}

/**
 * Detect swipe from the left edge of the screen.
 * Returns cleanup function.
 */
export function onEdgeSwipe(
  direction: "left" | "right",
  callback: () => void,
): () => void {
  let touch: TouchState | null = null;

  const onStart = (e: TouchEvent) => {
    const t = e.touches[0];
    const isLeftEdge = direction === "right" && t.clientX < EDGE_ZONE;
    const isRightEdge = direction === "left" && t.clientX > window.innerWidth - EDGE_ZONE;

    if (isLeftEdge || isRightEdge) {
      touch = {
        startX: t.clientX,
        startY: t.clientY,
        startTime: Date.now(),
        currentX: t.clientX,
        currentY: t.clientY,
      };
    }
  };

  const onMove = (e: TouchEvent) => {
    if (!touch) return;
    const t = e.touches[0];
    touch.currentX = t.clientX;
    touch.currentY = t.clientY;
  };

  const onEnd = () => {
    if (!touch) return;
    const dx = touch.currentX - touch.startX;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(touch.currentY - touch.startY);

    // Must be mostly horizontal and exceed threshold
    if (absDx > SWIPE_THRESHOLD && absDx > absDy * 1.5) {
      if ((direction === "right" && dx > 0) || (direction === "left" && dx < 0)) {
        callback();
      }
    }
    touch = null;
  };

  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchmove", onMove, { passive: true });
  document.addEventListener("touchend", onEnd, { passive: true });

  return () => {
    document.removeEventListener("touchstart", onStart);
    document.removeEventListener("touchmove", onMove);
    document.removeEventListener("touchend", onEnd);
  };
}

/**
 * Global long-press → context menu bridge for mobile. On long-press,
 * dispatches a synthetic `contextmenu` MouseEvent at the touch point so every
 * existing React onContextMenu handler (sidebar notes/folders, tabs, kanban
 * cards, editor) works on touch without per-component wiring.
 *
 * Some Android WebViews already fire a native contextmenu on long-press —
 * those are deduped: if a native event arrived for this touch, the synthetic
 * dispatch is skipped.
 *
 * Returns a cleanup function.
 */
export function installLongPressContextMenu(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  let nativeFired = false;

  const onNativeContextMenu = () => { nativeFired = true; };

  const onStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    nativeFired = false;
    timer = setTimeout(() => {
      timer = null;
      if (nativeFired) return;
      const target = document.elementFromPoint(startX, startY);
      if (!target) return;
      target.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: startX,
        clientY: startY,
      }));
    }, LONG_PRESS_MS);
  };

  const cancel = () => {
    if (timer) { clearTimeout(timer); timer = null; }
  };

  const onMove = (e: TouchEvent) => {
    if (!timer) return;
    const t = e.touches[0];
    if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) cancel();
  };

  document.addEventListener("contextmenu", onNativeContextMenu, { capture: true });
  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchmove", onMove, { passive: true });
  document.addEventListener("touchend", cancel, { passive: true });
  document.addEventListener("touchcancel", cancel, { passive: true });

  return () => {
    cancel();
    document.removeEventListener("contextmenu", onNativeContextMenu, { capture: true });
    document.removeEventListener("touchstart", onStart);
    document.removeEventListener("touchmove", onMove);
    document.removeEventListener("touchend", cancel);
    document.removeEventListener("touchcancel", cancel);
  };
}

/**
 * Long-press detection. Calls callback with the touch coordinates.
 * Returns cleanup function.
 */
export function onLongPress(
  element: HTMLElement,
  callback: (x: number, y: number) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;

  const onStart = (e: TouchEvent) => {
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    timer = setTimeout(() => {
      callback(startX, startY);
      timer = null;
    }, LONG_PRESS_MS);
  };

  const onMove = (e: TouchEvent) => {
    if (!timer) return;
    const t = e.touches[0];
    // Cancel if finger moved too far
    if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const onEnd = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  element.addEventListener("touchstart", onStart, { passive: true });
  element.addEventListener("touchmove", onMove, { passive: true });
  element.addEventListener("touchend", onEnd, { passive: true });

  return () => {
    if (timer) clearTimeout(timer);
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove);
    element.removeEventListener("touchend", onEnd);
  };
}
