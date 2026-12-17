import { describe, expect, it } from "bun:test";
import { TAB_MIN_WIDTH, TAB_MORE_WIDTH, TAB_PINNED_WIDTH, tabsInRow } from "./tabOverflow.ts";

describe("the tabs the header row has room for", () => {
  const add = 40;

  it("keeps the open tab and the first others that fit, as before pinned tabs", () => {
    const room = add + TAB_MORE_WIDTH + 4 * TAB_MIN_WIDTH;
    expect(tabsInRow(10, 0, room, add)).toEqual([0, 1, 2, 3]);
    expect(tabsInRow(10, 7, room, add)).toEqual([0, 1, 2, 7]);
    expect(tabsInRow(10, 7, room, add, TAB_MIN_WIDTH, 9)).toEqual([0, 1, 7, 9]);
    expect(tabsInRow(3, 1, add + 3 * TAB_MIN_WIDTH, add)).toEqual([0, 1, 2]);
  });

  it("counts a pinned tab at its own narrow width", () => {
    const room = add + 3 * TAB_PINNED_WIDTH + 2 * TAB_MIN_WIDTH;
    expect(tabsInRow(5, 4, room, add, TAB_MIN_WIDTH, -1, 0, 3)).toEqual([0, 1, 2, 3, 4]);
    expect(tabsInRow(5, 4, room, add)).not.toEqual([0, 1, 2, 3, 4]);
  });

  it("fills what is left after the pinned tabs with full tabs", () => {
    const room = add + TAB_MORE_WIDTH + TAB_MIN_WIDTH + 3 * TAB_PINNED_WIDTH + 2 * TAB_MIN_WIDTH;
    expect(tabsInRow(10, 5, room, add, TAB_MIN_WIDTH, -1, 0, 3)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("counts a pinned tab whose name is being edited at a full tab's width", () => {
    const spareIfCountedNarrow = TAB_MIN_WIDTH - TAB_PINNED_WIDTH;
    const room = add + TAB_MORE_WIDTH + 2 * TAB_MIN_WIDTH + TAB_PINNED_WIDTH + spareIfCountedNarrow;
    expect(tabsInRow(6, 5, room, add, TAB_MIN_WIDTH, 1, 0, 2)).toEqual([0, 1, 5]);
  });

  it("counts the gap beside every tab it keeps", () => {
    const gap = 3;
    const room = add + TAB_MORE_WIDTH + gap + (TAB_MIN_WIDTH + gap) + 2 * (TAB_PINNED_WIDTH + gap);
    expect(tabsInRow(6, 5, room, add, TAB_MIN_WIDTH, -1, gap, 2)).toEqual([0, 1, 5]);
    expect(tabsInRow(6, 5, room - 1, add, TAB_MIN_WIDTH, -1, gap, 2)).toEqual([0, 5]);
  });
});
