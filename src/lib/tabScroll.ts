export const TAB_MIN_WIDTH = 80;
export const TAB_MAX_WIDTH = 160;

export interface TabScrollMetricsInput {
  wrapperWidth: number;
  scrollLeft: number;
  scrollClientWidth: number;
  scrollWidth: number;
  visibleTabCount: number;
  stacked: boolean;
}

export interface TabScrollMetrics {
  tabWidth: number | null;
  hasOverflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

/**
 * Computes tab sizing and horizontal scroll button state for the tab bar.
 *
 * Overflow is evaluated against `wrapperWidth` (the container width outside
 * the scroll buttons) rather than `scrollClientWidth` so mounting/unmounting
 * the scroll buttons can never cause layout oscillation when tabs sit near
 * the boundary width.
 */
export function computeTabScrollState(input: TabScrollMetricsInput): TabScrollMetrics {
  const {
    wrapperWidth,
    scrollLeft,
    scrollClientWidth,
    scrollWidth,
    visibleTabCount,
    stacked,
  } = input;

  if (visibleTabCount <= 0) {
    return {
      tabWidth: null,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    };
  }

  if (stacked) {
    return {
      tabWidth: null,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    };
  }

  const safeWrapperWidth = Math.max(0, wrapperWidth);
  const idealWidth = safeWrapperWidth > 0 ? safeWrapperWidth / visibleTabCount : TAB_MAX_WIDTH;
  const tabWidth = Math.min(TAB_MAX_WIDTH, Math.max(TAB_MIN_WIDTH, idealWidth));

  const minTotalWidth = visibleTabCount * TAB_MIN_WIDTH;
  const hasOverflow =
    safeWrapperWidth > 0 &&
    (minTotalWidth > safeWrapperWidth + 1 || scrollWidth > safeWrapperWidth + 1);

  if (!hasOverflow) {
    return {
      tabWidth,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    };
  }

  const effectiveScrollWidth = Math.max(scrollWidth, minTotalWidth);
  const effectiveClientWidth = scrollClientWidth > 0 ? scrollClientWidth : safeWrapperWidth;
  const canScrollLeft = scrollLeft > 1;
  const canScrollRight = scrollLeft + effectiveClientWidth < effectiveScrollWidth - 1;

  return {
    tabWidth,
    hasOverflow: true,
    canScrollLeft,
    canScrollRight,
  };
}

export function computeScrollStep(clientWidth: number): number {
  return Math.max(160, Math.round(clientWidth * 0.6));
}

export interface ScrollableElement {
  scrollLeft: number;
  clientWidth: number;
  scrollBy?: (options: ScrollToOptions) => void;
}

export function scrollTabStrip(el: ScrollableElement, direction: "left" | "right"): number {
  const step = computeScrollStep(el.clientWidth);
  const delta = direction === "left" ? -step : step;
  if (typeof el.scrollBy === "function") {
    el.scrollBy({ left: delta, behavior: "smooth" });
  } else {
    el.scrollLeft = Math.max(0, el.scrollLeft + delta);
  }
  return delta;
}
