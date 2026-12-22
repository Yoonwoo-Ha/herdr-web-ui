import { describe, expect, it } from "bun:test";
import type { PaneLayoutRect, PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";
import {
  closeLayoutPane,
  moveLayoutPane,
  resizeLayout,
  setLayoutSplitRatio,
  splitLayout,
  swapLayoutPanes,
} from "./layoutTree.ts";

const AREA_1000: PaneLayoutRect = { x: 0, y: 0, width: 1000, height: 1000 };

function makeLayout(
  area: PaneLayoutRect,
  panes: { pane_id: string; rect: PaneLayoutRect; focused?: boolean }[],
  splits: PaneLayoutSnapshot["splits"] = [],
): PaneLayoutSnapshot {
  return {
    workspace_id: "w1",
    tab_id: "t1",
    focused_pane_id: panes[0]?.pane_id ?? "",
    zoomed: false,
    area,
    panes: panes.map((pane) => ({ pane_id: pane.pane_id, focused: pane.focused ?? false, rect: pane.rect })),
    splits,
  };
}

/** Nested 4-pane layout on 1000x1000 matching layout-doc.test.ts: p1 | (p2 / (p3 | p4)) */
function nestedLayout(withSplits = true): PaneLayoutSnapshot {
  return makeLayout(
    AREA_1000,
    [
      { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 500, height: 1000 } },
      { pane_id: "p2", rect: { x: 500, y: 0, width: 500, height: 500 } },
      { pane_id: "p3", rect: { x: 500, y: 500, width: 200, height: 500 } },
      { pane_id: "p4", rect: { x: 700, y: 500, width: 300, height: 500 } },
    ],
    withSplits
      ? [
        { id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 1000, height: 1000 } },
        { id: "split_1_1", direction: "down", ratio: 0.5, rect: { x: 500, y: 0, width: 500, height: 1000 } },
        { id: "split_2_11", direction: "right", ratio: 0.4, rect: { x: 500, y: 500, width: 500, height: 500 } },
      ]
      : [],
  );
}

describe("layoutTree split, close, and id stability", () => {
  it("splits panes with floor(extent/2)/extent ratio and produces stable split_n_path ids", () => {
    const layout = makeLayout(AREA_1000, [{ pane_id: "p1", focused: true, rect: AREA_1000 }]);
    expect(splitLayout(layout, "p1", { pane_id: "p2", focused: false, rect: AREA_1000 }, "right")).toBe(true);
    expect(splitLayout(layout, "p2", { pane_id: "p3", focused: false, rect: AREA_1000 }, "down")).toBe(true);
    expect(splitLayout(layout, "p3", { pane_id: "p4", focused: false, rect: AREA_1000 }, "right")).toBe(true);
    expect(layout.panes.map((pane) => [pane.pane_id, pane.rect])).toEqual([
      ["p1", { x: 0, y: 0, width: 500, height: 1000 }],
      ["p2", { x: 500, y: 0, width: 500, height: 500 }],
      ["p3", { x: 500, y: 500, width: 250, height: 500 }],
      ["p4", { x: 750, y: 500, width: 250, height: 500 }],
    ]);
    expect(layout.splits).toEqual([
      { id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 1000, height: 1000 } },
      { id: "split_1_1", direction: "down", ratio: 0.5, rect: { x: 500, y: 0, width: 500, height: 1000 } },
      { id: "split_2_11", direction: "right", ratio: 0.5, rect: { x: 500, y: 500, width: 500, height: 500 } },
    ]);
  });

  it("uses floor(extent/2)/extent on odd cell extents and refuses when extent < 2", () => {
    const oddArea = { x: 0, y: 0, width: 101, height: 41 };
    const layout = makeLayout(oddArea, [{ pane_id: "p1", focused: true, rect: oddArea }]);
    expect(splitLayout(layout, "p1", { pane_id: "p2", focused: false, rect: oddArea }, "right")).toBe(true);
    expect(layout.splits[0]!.ratio).toBe(50 / 101);
    expect(layout.panes.map((pane) => pane.rect)).toEqual([
      { x: 0, y: 0, width: 50, height: 41 },
      { x: 50, y: 0, width: 51, height: 41 },
    ]);

    const tiny = makeLayout({ x: 0, y: 0, width: 1, height: 10 }, [{ pane_id: "p1", rect: { x: 0, y: 0, width: 1, height: 10 } }]);
    expect(splitLayout(tiny, "p1", { pane_id: "p2", focused: false, rect: tiny.area }, "right")).toBe(false);
    expect(tiny.panes).toHaveLength(1);
    expect(splitLayout(layout, "missing", { pane_id: "p3", focused: false, rect: oddArea }, "right")).toBe(false);
  });

  it("rebuilds a tree from rectangles alone when splits are omitted", () => {
    const inferred = nestedLayout(false);
    closeLayoutPane(inferred, "p3");
    expect(inferred.panes.map((pane) => [pane.pane_id, pane.rect])).toEqual([
      ["p1", { x: 0, y: 0, width: 500, height: 1000 }],
      ["p2", { x: 500, y: 0, width: 500, height: 500 }],
      ["p4", { x: 500, y: 500, width: 500, height: 500 }],
    ]);
    expect(inferred.splits.map((split) => split.id)).toEqual(["split_0_root", "split_1_1"]);
  });

  it("closes the last pane cleanly and ignores unbuildable overlapping snapshots", () => {
    const single = makeLayout(AREA_1000, [{ pane_id: "p1", rect: AREA_1000 }]);
    closeLayoutPane(single, "p1");
    expect(single.panes).toEqual([]);

    const overlapping = makeLayout(AREA_1000, [
      { pane_id: "a", rect: { x: 0, y: 0, width: 600, height: 1000 } },
      { pane_id: "b", rect: { x: 400, y: 0, width: 600, height: 1000 } },
    ]);
    expect(splitLayout(overlapping, "a", { pane_id: "c", focused: false, rect: AREA_1000 }, "right")).toBe(false);
    expect(resizeLayout(overlapping, "a", "right", 0.1)).toBeNull();
  });
});

describe("layoutTree move, swap, ratio, and resize", () => {
  it("moveLayoutPane moves a pane beside another and rolls back if the target has no room", () => {
    const layout = nestedLayout();
    expect(moveLayoutPane(layout, "p4", "p1", "down")).toBe(true);
    expect(layout.panes.map((pane) => [pane.pane_id, pane.rect])).toEqual([
      ["p1", { x: 0, y: 0, width: 500, height: 500 }],
      ["p2", { x: 500, y: 0, width: 500, height: 500 }],
      ["p3", { x: 500, y: 500, width: 500, height: 500 }],
      ["p4", { x: 0, y: 500, width: 500, height: 500 }],
    ]);
    expect(moveLayoutPane(layout, "p1", "p1", "right")).toBe(false);

    // 2 columns total: closing p1 leaves p2 with width 2, height 1 -> cannot split down (height < 2)
    const narrow = makeLayout(
      { x: 0, y: 0, width: 2, height: 1 },
      [
        { pane_id: "p1", rect: { x: 0, y: 0, width: 1, height: 1 } },
        { pane_id: "p2", rect: { x: 1, y: 0, width: 1, height: 1 } },
      ],
      [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 2, height: 1 } }],
    );
    const before = structuredClone(narrow);
    expect(moveLayoutPane(narrow, "p1", "p2", "down")).toBe(false);
    expect(narrow).toEqual(before);
  });

  it("swapLayoutPanes swaps leaf rectangles while preserving layout.panes order, and ignores missing panes", () => {
    const layout = nestedLayout();
    swapLayoutPanes(layout, "p1", "p3");
    expect(layout.panes.map((pane) => [pane.pane_id, pane.rect])).toEqual([
      ["p1", { x: 500, y: 500, width: 200, height: 500 }],
      ["p2", { x: 500, y: 0, width: 500, height: 500 }],
      ["p3", { x: 0, y: 0, width: 500, height: 1000 }],
      ["p4", { x: 700, y: 500, width: 300, height: 500 }],
    ]);

    const before = structuredClone(layout);
    swapLayoutPanes(layout, "p1", "missing");
    expect(layout).toEqual(before);
  });

  it("setLayoutSplitRatio sets nested ratios, clamps to 0.1..0.9, and rejects leaf or non-finite inputs", () => {
    const layout = nestedLayout();
    expect(setLayoutSplitRatio(layout, [], 0.25)).toBe(true);
    expect(layout.splits[0]!.ratio).toBe(0.25);
    expect(layout.panes[0]!.rect).toEqual({ x: 0, y: 0, width: 250, height: 1000 });

    expect(setLayoutSplitRatio(layout, [true, true], 0.99)).toBe(true);
    expect(layout.splits[2]!.ratio).toBe(0.9);

    expect(setLayoutSplitRatio(layout, [true], 0.01)).toBe(true);
    expect(layout.splits[1]!.ratio).toBe(0.1);

    expect(setLayoutSplitRatio(layout, [false], 0.5)).toBe(false);
    expect(setLayoutSplitRatio(layout, [true, true, false], 0.5)).toBe(false);
    expect(setLayoutSplitRatio(layout, [], Number.NaN)).toBe(false);
    expect(setLayoutSplitRatio(layout, [], Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("resizeLayout matches layout-doc on 1000x1000 nested splits", () => {
    const grown = nestedLayout();
    const grownPanes = resizeLayout(grown, "p1", "right", 0.2);
    expect(grownPanes?.[0]!.rect).toEqual({ x: 0, y: 0, width: 700, height: 1000 });
    expect(grown.splits[0]!.ratio).toBeCloseTo(0.7, 10);

    const shrunk = nestedLayout();
    const shrunkPanes = resizeLayout(shrunk, "p1", "left", 0.1);
    expect(shrunkPanes?.[0]!.rect).toEqual({ x: 0, y: 0, width: 400, height: 1000 });
    expect(shrunk.splits[0]!.ratio).toBeCloseTo(0.4, 10);

    const inner = nestedLayout();
    const innerPanes = resizeLayout(inner, "p3", "right", 0.15);
    expect(innerPanes?.[2]!.rect).toEqual({ x: 500, y: 500, width: 275, height: 500 });
    expect(inner.splits[2]!.ratio).toBeCloseTo(0.55, 10);

    const outer = nestedLayout();
    const outerPanes = resizeLayout(outer, "p3", "left", 0.15);
    expect(outerPanes?.[0]!.rect).toEqual({ x: 0, y: 0, width: 350, height: 1000 });
    expect(outer.splits[0]!.ratio).toBeCloseTo(0.35, 10);

    const p4Right = nestedLayout();
    const p4Panes = resizeLayout(p4Right, "p4", "right", 0.1);
    expect(p4Panes?.[2]!.rect).toEqual({ x: 500, y: 500, width: 250, height: 500 });
    expect(p4Right.splits[2]!.ratio).toBeCloseTo(0.5, 10);

    // amount > 0.5 capped at 0.5
    const two = makeLayout(
      AREA_1000,
      [
        { pane_id: "a", rect: { x: 0, y: 0, width: 200, height: 1000 } },
        { pane_id: "b", rect: { x: 200, y: 0, width: 800, height: 1000 } },
      ],
      [{ id: "split_0_root", direction: "right", ratio: 0.2, rect: AREA_1000 }],
    );
    const capped = resizeLayout(two, "a", "right", 0.8);
    expect(capped?.[0]!.rect.width).toBe(700);
    expect(two.splits[0]!.ratio).toBeCloseTo(0.7, 10);

    // unchanged / no border on axis / missing pane
    expect(resizeLayout(makeLayout(AREA_1000, [{ pane_id: "a", rect: AREA_1000 }]), "a", "right", 0.1)).toBeNull();
    expect(resizeLayout(two, "a", "up", 0.1)).toBeNull();
    expect(resizeLayout(two, "missing", "right", 0.1)).toBeNull();
  });

  it("resizeLayout clamps ratio by subtree minimum cell sizes", () => {
    // 5 columns wide: (a | b) | c -> minimum(first)=2, minimum(second)=1 -> low=0.4, high=0.8
    const tight = makeLayout(
      { x: 0, y: 0, width: 5, height: 10 },
      [
        { pane_id: "a", rect: { x: 0, y: 0, width: 2, height: 10 } },
        { pane_id: "b", rect: { x: 2, y: 0, width: 1, height: 10 } },
        { pane_id: "c", rect: { x: 3, y: 0, width: 2, height: 10 } },
      ],
      [
        { id: "split_0_root", direction: "right", ratio: 0.6, rect: { x: 0, y: 0, width: 5, height: 10 } },
        { id: "split_1_0", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 3, height: 10 } },
      ],
    );
    const shrunk = resizeLayout(tight, "c", "left", 0.5);
    expect(shrunk).not.toBeNull();
    expect(tight.splits[0]!.ratio).toBeCloseTo(0.4, 10);
    expect(shrunk!.map((pane) => pane.rect.width)).toEqual([1, 1, 3]);
    // shrinking further is clamped at low=0.4 and returns null
    tight.panes = shrunk!;
    expect(resizeLayout(tight, "c", "left", 0.1)).toBeNull();
  });
});
