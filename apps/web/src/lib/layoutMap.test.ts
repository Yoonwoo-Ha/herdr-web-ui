import { describe, expect, it } from "bun:test";
import type { PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";
import { besideCells, layoutCells, previewSplitLayout } from "./layoutMap.ts";

const nestedLayout: PaneLayoutSnapshot = {
  tab_id: "t1",
  workspace_id: "w1",
  focused_pane_id: "p1",
  zoomed: false,
  area: { x: 0, y: 0, width: 100, height: 40 },
  panes: [
    { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } },
    { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 20 } },
    { pane_id: "p3", focused: false, rect: { x: 50, y: 20, width: 50, height: 20 } },
  ],
  splits: [
    { id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } },
    { id: "split_1_right", direction: "down", ratio: 0.5, rect: { x: 50, y: 0, width: 50, height: 40 } },
  ],
};

describe("previewSplitLayout", () => {
  it("projects a horizontal split drag onto both direct and nested panes and nested splits", () => {
    const next = previewSplitLayout(nestedLayout, "split_0_root", 0.3);
    const cells = Object.fromEntries(layoutCells(next).map((cell) => [cell.paneId, cell]));
    expect(cells["p1"]!.left).toBeCloseTo(0, 5);
    expect(cells["p1"]!.width).toBeCloseTo(30, 5);
    expect(cells["p2"]!.left).toBeCloseTo(30, 5);
    expect(cells["p2"]!.width).toBeCloseTo(70, 5);
    expect(cells["p3"]!.left).toBeCloseTo(30, 5);
    expect(cells["p3"]!.width).toBeCloseTo(70, 5);
    expect(next.splits[0]!.ratio).toBeCloseTo(0.3, 5);
    expect(next.splits[1]!.rect.x).toBeCloseTo(30, 5);
    expect(next.splits[1]!.rect.width).toBeCloseTo(70, 5);
  });

  it("clamps ratios to [0.1, 0.9] and leaves unrelated panes untouched on nested vertical drag", () => {
    const next = previewSplitLayout(nestedLayout, "split_1_right", 0.95);
    const cells = Object.fromEntries(layoutCells(next).map((cell) => [cell.paneId, cell]));
    expect(cells["p1"]!.height).toBeCloseTo(100, 5);
    expect(cells["p2"]!.height).toBeCloseTo(90, 5);
    expect(cells["p3"]!.top).toBeCloseTo(90, 5);
    expect(cells["p3"]!.height).toBeCloseTo(10, 5);
    expect(next.splits[1]!.ratio).toBeCloseTo(0.9, 5);
  });

  it("keeps integer-rounded pane seams flush across large ratio drags", () => {
    const rounded: PaneLayoutSnapshot = {
      tab_id: "t1",
      workspace_id: "w1",
      focused_pane_id: "p1",
      zoomed: false,
      area: { x: 0, y: 0, width: 1000, height: 40 },
      panes: [
        { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } },
        { pane_id: "p2", focused: false, rect: { x: 100, y: 0, width: 900, height: 40 } },
      ],
      splits: [
        { id: "split_0_root", direction: "right", ratio: 0.10049, rect: { x: 0, y: 0, width: 1000, height: 40 } },
      ],
    };
    const next = previewSplitLayout(rounded, "split_0_root", 0.9);
    const cells = Object.fromEntries(layoutCells(next).map((cell) => [cell.paneId, cell]));
    expect(cells["p1"]!.left + cells["p1"]!.width).toBeCloseTo(cells["p2"]!.left, 5);
    expect(cells["p2"]!.left + cells["p2"]!.width).toBeCloseTo(100, 5);
  });

  it("produces zero overlap or gap on rounded same-axis nested splits after a large parent preview", () => {
    // Reproduces hc's integer rounding: width=1000, parent 0.1 -> [0,100], same-axis child 0.334 -> [0,33] and [33,100].
    const nestedRounded: PaneLayoutSnapshot = {
      tab_id: "t1",
      workspace_id: "w1",
      focused_pane_id: "p1",
      zoomed: false,
      area: { x: 0, y: 0, width: 1000, height: 400 },
      panes: [
        { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 33, height: 400 } },
        { pane_id: "p2", focused: false, rect: { x: 33, y: 0, width: 67, height: 400 } },
        { pane_id: "p3", focused: false, rect: { x: 100, y: 0, width: 900, height: 400 } },
      ],
      splits: [
        { id: "split_0_root", direction: "right", ratio: 0.1, rect: { x: 0, y: 0, width: 1000, height: 400 } },
        { id: "split_1_0", direction: "right", ratio: 0.334, rect: { x: 0, y: 0, width: 100, height: 400 } },
      ],
    };
    const afterParent = previewSplitLayout(nestedRounded, "split_0_root", 0.9);
    const afterChild = previewSplitLayout(afterParent, "split_1_0", 0.5);
    const cells = layoutCells(afterChild);
    expect(cells.map((cell) => cell.paneId)).toEqual(["p1", "p2", "p3"]);
    expect(cells[0]!.left).toBeCloseTo(0, 5);
    expect(cells[0]!.left + cells[0]!.width).toBeCloseTo(45, 5);
    expect(cells[1]!.left).toBeCloseTo(cells[0]!.left + cells[0]!.width, 5);
    expect(cells[1]!.left + cells[1]!.width).toBeCloseTo(90, 5);
    expect(cells[2]!.left).toBeCloseTo(cells[1]!.left + cells[1]!.width, 5);
    expect(cells[2]!.left + cells[2]!.width).toBeCloseTo(100, 5);
  });
});

describe("besideCells", () => {
  it("cuts only the cell of a pane that has a document panel: the pane keeps its share and the panel takes the rest, to its right", () => {
    const whole = layoutCells(nestedLayout);
    const { cells, panels } = besideCells(whole, new Map([["p3", 0.4]]));
    const byPane = Object.fromEntries(cells.map((cell) => [cell.paneId, cell]));
    expect(byPane["p1"]).toBe(whole.find((cell) => cell.paneId === "p1")!);
    expect(byPane["p2"]).toBe(whole.find((cell) => cell.paneId === "p2")!);
    expect(byPane["p3"]).toMatchObject({ left: 50, top: 50, height: 50 });
    expect(byPane["p3"]!.width).toBeCloseTo(20, 5);
    expect(panels).toHaveLength(1);
    expect(panels[0]).toMatchObject({ paneId: "p3", top: 50, height: 50 });
    expect(panels[0]!.left).toBeCloseTo(70, 5);
    expect(panels[0]!.width).toBeCloseTo(30, 5);
  });

  it("leaves a tab with no panel as it was", () => {
    const whole = layoutCells(nestedLayout);
    expect(besideCells(whole, new Map())).toEqual({ cells: whole, panels: [] });
  });
});
