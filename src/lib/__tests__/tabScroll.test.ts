import { describe, it, expect, vi } from "vitest";
import {
  TAB_MIN_WIDTH,
  TAB_MAX_WIDTH,
  computeTabScrollState,
  computeScrollStep,
  scrollTabStrip,
} from "../tabScroll";

describe("computeTabScrollState", () => {
  it("returns no overflow and null tabWidth when there are no visible tabs", () => {
    expect(
      computeTabScrollState({
        wrapperWidth: 600,
        scrollLeft: 0,
        scrollClientWidth: 600,
        scrollWidth: 0,
        visibleTabCount: 0,
        stacked: false,
      }),
    ).toEqual({
      tabWidth: null,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    });
  });

  it("disables horizontal scrolling when tab stacking is enabled", () => {
    expect(
      computeTabScrollState({
        wrapperWidth: 300,
        scrollLeft: 50,
        scrollClientWidth: 300,
        scrollWidth: 900,
        visibleTabCount: 10,
        stacked: true,
      }),
    ).toEqual({
      tabWidth: null,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    });
  });

  it("clamps tabWidth to TAB_MAX_WIDTH and hides scroll buttons when few tabs fit", () => {
    expect(
      computeTabScrollState({
        wrapperWidth: 600,
        scrollLeft: 0,
        scrollClientWidth: 600,
        scrollWidth: 320,
        visibleTabCount: 2,
        stacked: false,
      }),
    ).toEqual({
      tabWidth: TAB_MAX_WIDTH,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    });
  });

  it("avoids oscillation when closing a tab brings total min width back inside wrapperWidth", () => {
    // 5 tabs * 80px = 400px fits inside wrapperWidth=400px, even though
    // scrollClientWidth is temporarily 352px while scroll buttons are mounted.
    expect(
      computeTabScrollState({
        wrapperWidth: 400,
        scrollLeft: 0,
        scrollClientWidth: 352,
        scrollWidth: 400,
        visibleTabCount: 5,
        stacked: false,
      }),
    ).toEqual({
      tabWidth: TAB_MIN_WIDTH,
      hasOverflow: false,
      canScrollLeft: false,
      canScrollRight: false,
    });
  });

  it("enables only right scroll at scrollLeft=0 when tabs overflow", () => {
    expect(
      computeTabScrollState({
        wrapperWidth: 400,
        scrollLeft: 0,
        scrollClientWidth: 352,
        scrollWidth: 640,
        visibleTabCount: 8,
        stacked: false,
      }),
    ).toEqual({
      tabWidth: TAB_MIN_WIDTH,
      hasOverflow: true,
      canScrollLeft: false,
      canScrollRight: true,
    });
  });

  it("enables both left and right scroll in the middle of an overflowing strip", () => {
    expect(
      computeTabScrollState({
        wrapperWidth: 400,
        scrollLeft: 120,
        scrollClientWidth: 352,
        scrollWidth: 640,
        visibleTabCount: 8,
        stacked: false,
      }),
    ).toEqual({
      tabWidth: TAB_MIN_WIDTH,
      hasOverflow: true,
      canScrollLeft: true,
      canScrollRight: true,
    });
  });

  it("enables only left scroll at the far right end", () => {
    expect(
      computeTabScrollState({
        wrapperWidth: 400,
        scrollLeft: 288,
        scrollClientWidth: 352,
        scrollWidth: 640,
        visibleTabCount: 8,
        stacked: false,
      }),
    ).toEqual({
      tabWidth: TAB_MIN_WIDTH,
      hasOverflow: true,
      canScrollLeft: true,
      canScrollRight: false,
    });
  });
});

describe("scrollTabStrip", () => {
  it("uses smooth scrollBy with proportional step when available", () => {
    const scrollBy = vi.fn();
    const el = { scrollLeft: 0, clientWidth: 400, scrollBy };

    expect(computeScrollStep(400)).toBe(240);
    expect(scrollTabStrip(el, "right")).toBe(240);
    expect(scrollBy).toHaveBeenCalledWith({ left: 240, behavior: "smooth" });

    expect(scrollTabStrip(el, "left")).toBe(-240);
    expect(scrollBy).toHaveBeenCalledWith({ left: -240, behavior: "smooth" });
  });

  it("falls back to mutating scrollLeft and clamps to 0 when scrollBy is absent", () => {
    const el = { scrollLeft: 100, clientWidth: 200 };
    expect(scrollTabStrip(el, "right")).toBe(160);
    expect(el.scrollLeft).toBe(260);

    expect(scrollTabStrip(el, "left")).toBe(-160);
    expect(el.scrollLeft).toBe(100);

    expect(scrollTabStrip(el, "left")).toBe(-160);
    expect(el.scrollLeft).toBe(0);
  });
});
