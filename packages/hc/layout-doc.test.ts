import { describe, expect, it } from "bun:test";
import { AdapterError } from "./errors.ts";
import {
  clampRatio,
  foreignLayout,
  LAYOUT_AREA,
  type LayoutNode,
  leaves,
  neighbour,
  OVIS_LAYOUT_SCHEMA,
  type OvisLayout,
  parseOvisLayout,
  place,
  reconcile,
  resizeLeaf,
  setRatio,
  sideBySide,
  splitLeaf,
  swapLeaves,
} from "./layout-doc.ts";

const leaf = (id: string): LayoutNode => ({ leaf: id });
const right = (first: LayoutNode, second: LayoutNode, ratio = 0.5): LayoutNode => ({ split: "right", ratio, first, second });
const down = (first: LayoutNode, second: LayoutNode, ratio = 0.5): LayoutNode => ({ split: "down", ratio, first, second });

/** Nested 4-pane tree: p1 | (p2 / (p3 | p4)) */
const NESTED: LayoutNode = right(leaf("p1"), down(leaf("p2"), right(leaf("p3"), leaf("p4"), 0.4), 0.5), 0.5);

describe("layout-doc tree placement and ids", () => {
  it("places a single pane and nested splits on LAYOUT_AREA with stable split_n_path ids", () => {
    expect(place(leaf("p1"))).toEqual({
      panes: [{ pane_id: "p1", rect: LAYOUT_AREA }],
      splits: [],
    });

    const placed = place(NESTED);
    expect(placed.panes).toEqual([
      { pane_id: "p1", rect: { x: 0, y: 0, width: 500, height: 1000 } },
      { pane_id: "p2", rect: { x: 500, y: 0, width: 500, height: 500 } },
      { pane_id: "p3", rect: { x: 500, y: 500, width: 200, height: 500 } },
      { pane_id: "p4", rect: { x: 700, y: 500, width: 300, height: 500 } },
    ]);
    expect(placed.splits).toEqual([
      { id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 1000, height: 1000 } },
      { id: "split_1_1", direction: "down", ratio: 0.5, rect: { x: 500, y: 0, width: 500, height: 1000 } },
      { id: "split_2_11", direction: "right", ratio: 0.4, rect: { x: 500, y: 500, width: 500, height: 500 } },
    ]);
  });

  it("assigns pre-order split_n_path ids when both branches split", () => {
    const tree = right(down(leaf("a"), leaf("b"), 0.5), down(leaf("c"), leaf("d"), 0.5), 0.5);
    expect(place(tree).splits.map((split) => split.id)).toEqual(["split_0_root", "split_1_0", "split_2_1"]);
  });

  it("clamps child rects by subtree minimum sizes on tight custom areas", () => {
    const threeWide = right(right(leaf("a"), leaf("b"), 0.5), leaf("c"), 0.1);
    const placed = place(threeWide, { x: 10, y: 20, width: 5, height: 10 });
    expect(placed.panes).toEqual([
      { pane_id: "a", rect: { x: 10, y: 20, width: 1, height: 10 } },
      { pane_id: "b", rect: { x: 11, y: 20, width: 1, height: 10 } },
      { pane_id: "c", rect: { x: 12, y: 20, width: 3, height: 10 } },
    ]);
  });
});

describe("layout-doc tree edits", () => {
  it("splitLeaf removes the reconciled leaf and halves the target at ratio 0.5", () => {
    const withOrphan = right(leaf("p1"), leaf("p2"), 0.5);
    const split = splitLeaf(withOrphan, "p1", "p2", "down");
    expect(split).toEqual(down(leaf("p1"), leaf("p2"), 0.5));

    const nestedWithOrphan = right(right(leaf("p1"), leaf("p2"), 0.3), leaf("p3"), 0.67);
    expect(splitLeaf(nestedWithOrphan, "p2", "p3", "right")).toEqual(
      right(leaf("p1"), right(leaf("p2"), leaf("p3"), 0.5), 0.3),
    );
  });

  it("splitLeaf throws conflict if made does not share the tab, and returns null if target is missing", () => {
    expect(() => splitLeaf(leaf("p1"), "p1", "missing", "right")).toThrow(AdapterError);
    expect(splitLeaf(right(leaf("p1"), leaf("p2")), "missing", "p2", "right")).toBeNull();
    expect(splitLeaf(leaf("p1"), "p1", "p1", "right")).toBeNull();
  });

  it("swapLeaves exchanges two leaves while keeping ratios and structure", () => {
    const swapped = swapLeaves(NESTED, "p1", "p3");
    expect(leaves(swapped)).toEqual(["p3", "p2", "p1", "p4"]);
    expect(place(swapped).panes.map((pane) => [pane.pane_id, pane.rect])).toEqual([
      ["p3", { x: 0, y: 0, width: 500, height: 1000 }],
      ["p2", { x: 500, y: 0, width: 500, height: 500 }],
      ["p1", { x: 500, y: 500, width: 200, height: 500 }],
      ["p4", { x: 700, y: 500, width: 300, height: 500 }],
    ]);
  });

  it("setRatio updates the split at path, clamps to 0.1..0.9, and returns null when no split exists", () => {
    const atRoot = setRatio(NESTED, [], 0.25);
    expect(atRoot && "ratio" in atRoot ? atRoot.ratio : null).toBe(0.25);

    const atInner = setRatio(NESTED, [true, true], 0.99);
    expect(atInner).toEqual(right(leaf("p1"), down(leaf("p2"), right(leaf("p3"), leaf("p4"), 0.9), 0.5), 0.5));

    const clampedLow = setRatio(NESTED, [true], 0.01);
    expect(clampedLow).toEqual(right(leaf("p1"), down(leaf("p2"), right(leaf("p3"), leaf("p4"), 0.4), 0.1), 0.5));

    expect(setRatio(NESTED, [false], 0.5)).toBeNull();
    expect(setRatio(NESTED, [true, true, false], 0.5)).toBeNull();
    expect(setRatio(leaf("p1"), [], 0.5)).toBeNull();
  });

  it("resizeLeaf moves the split beside the pane, falls back to the opposite side, caps amount at 0.5, and clamps only to 0.1..0.9", () => {
    // p1 stands on the first side of root (right); growing right adds 0.2 -> 0.7
    const grown = resizeLeaf(NESTED, "p1", "right", 0.2);
    expect(grown && "ratio" in grown ? grown.ratio : null).toBeCloseTo(0.7, 10);

    // p1 has no border on its left; falls back to opposite (right -> root) and subtracts 0.1 -> 0.4
    const shrunk = resizeLeaf(NESTED, "p1", "left", 0.1);
    expect(shrunk && "ratio" in shrunk ? shrunk.ratio : null).toBeCloseTo(0.4, 10);

    // p3 stands on the left edge of root's second child (x=500) AND first side of inner right split (p3|p4)
    // resizing right moves the inner p3|p4 split (0.4 -> 0.55)
    const innerRight = resizeLeaf(NESTED, "p3", "right", 0.15);
    expect(innerRight).toEqual(right(leaf("p1"), down(leaf("p2"), right(leaf("p3"), leaf("p4"), 0.55), 0.5), 0.5));

    // resizing p3 left moves the root split whose second side starts at x=500 (0.5 -> 0.35)
    const outerLeft = resizeLeaf(NESTED, "p3", "left", 0.15);
    expect(outerLeft && "ratio" in outerLeft ? outerLeft.ratio : null).toBeCloseTo(0.35, 10);

    // p4 has no right border -> falls back to opposite (left -> inner p3|p4 split) and adds 0.1 -> 0.5
    const p4Right = resizeLeaf(NESTED, "p4", "right", 0.1);
    expect(p4Right).toEqual(right(leaf("p1"), down(leaf("p2"), right(leaf("p3"), leaf("p4"), 0.5), 0.5), 0.5));

    // amount > 0.5 is capped at 0.5: 0.2 + 0.5 = 0.7 (not 0.9)
    const capped = resizeLeaf(right(leaf("a"), leaf("b"), 0.2), "a", "right", 0.8);
    expect(capped && "ratio" in capped ? capped.ratio : null).toBeCloseTo(0.7, 10);

    // already at bound or no border on that axis or missing pane -> null
    expect(resizeLeaf(right(leaf("a"), leaf("b"), 0.9), "a", "right", 0.1)).toBeNull();
    expect(resizeLeaf(right(leaf("a"), leaf("b"), 0.1), "a", "left", 0.1)).toBeNull();
    expect(resizeLeaf(right(leaf("a"), leaf("b"), 0.5), "a", "up", 0.1)).toBeNull();
    expect(resizeLeaf(leaf("a"), "a", "right", 0.1)).toBeNull();
    expect(resizeLeaf(NESTED, "missing", "right", 0.1)).toBeNull();
  });

  it("neighbour picks the touching pane with the greatest overlap", () => {
    expect(neighbour(NESTED, "p1", "right")).toBe("p2");
    expect(neighbour(NESTED, "p2", "down")).toBe("p4");
    expect(neighbour(NESTED, "p3", "up")).toBe("p2");
    expect(neighbour(NESTED, "p3", "left")).toBe("p1");
    expect(neighbour(NESTED, "p4", "right")).toBeNull();
    expect(neighbour(NESTED, "missing", "left")).toBeNull();
  });
});

describe("layout-doc document parsing and reconciliation", () => {
  it("parses valid documents, clamps ratios, drops invalid branches, and flags foreign layouts", () => {
    expect(clampRatio(-1)).toBe(0.1);
    expect(clampRatio(2)).toBe(0.9);
    expect(foreignLayout(null)).toBe(false);
    expect(foreignLayout(undefined)).toBe(false);
    expect(foreignLayout({ schema: 2, workspaces: [] })).toBe(true);

    const parsed = parseOvisLayout({
      schema: OVIS_LAYOUT_SCHEMA,
      workspaces: [{
        id: "w1",
        collapsed: true,
        tabs: [{
          id: "t1",
          zoomed: "p1",
          passthrough: ["p1", "", 42],
          root: { split: "right", ratio: 0.01, first: { leaf: "p1" }, second: { leaf: "p2" } },
        }],
      }],
    });
    expect(parsed).toEqual({
      schema: OVIS_LAYOUT_SCHEMA,
      workspaces: [{
        id: "w1",
        collapsed: true,
        tabs: [{
          id: "t1",
          zoomed: "p1",
          passthrough: ["p1"],
          root: { split: "right", ratio: 0.1, first: { leaf: "p1" }, second: { leaf: "p2" } },
        }],
      }],
    });
  });

  it("reconciles pruned panes, orphans, sideBySide, zoom, and passthrough across tabs", () => {
    expect(sideBySide(["a", "b", "c"])).toEqual({
      split: "right",
      ratio: 1 / 3,
      first: leaf("a"),
      second: { split: "right", ratio: 0.5, first: leaf("b"), second: leaf("c") },
    });

    const doc: OvisLayout = {
      schema: OVIS_LAYOUT_SCHEMA,
      workspaces: [{
        id: "w1",
        collapsed: true,
        tabs: [
          { id: "t1", root: right(leaf("p1"), leaf("p2")), zoomed: "p2", passthrough: ["p2"] },
        ],
      }],
    };
    const next = reconcile(doc, [{
      id: "w1",
      tabs: [
        { id: "t1", panes: ["p1", "p3"] },
        { id: "t2", panes: ["p2"] },
      ],
    }]);
    expect(next).toEqual({
      schema: OVIS_LAYOUT_SCHEMA,
      workspaces: [{
        id: "w1",
        collapsed: true,
        tabs: [
          { id: "t1", root: right(leaf("p1"), leaf("p3"), 0.5), zoomed: null },
          { id: "t2", root: leaf("p2"), zoomed: null, passthrough: ["p2"] },
        ],
      }],
    });
  });
});
