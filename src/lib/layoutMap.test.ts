import { describe, expect, it } from "bun:test";
import type { PaneLayoutSnapshot } from "../../shared/protocol.ts";
import { layoutCells, zoomMode, zoomedPaneId } from "./layoutMap.ts";

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const tab = (panes: { id: string; rect: ReturnType<typeof rect>; focused?: boolean }[], zoomed = false, area = rect(0, 0, 120, 40)): PaneLayoutSnapshot => ({
  workspace_id: "w1", tab_id: "w1:t1", zoomed, area,
  focused_pane_id: panes.find((pane) => pane.focused)?.id ?? panes[0]!.id,
  panes: panes.map((pane) => ({ pane_id: pane.id, focused: pane.focused === true, rect: pane.rect })),
  splits: [],
});

const columns = tab([{ id: "p1", rect: rect(0, 0, 60, 40), focused: true }, { id: "p2", rect: rect(60, 0, 60, 40) }]);
const grid = tab([
  { id: "p1", rect: rect(0, 0, 48, 40) },
  { id: "p2", rect: rect(48, 0, 43, 20), focused: true },
  { id: "p4", rect: rect(48, 20, 43, 20) },
  { id: "p3", rect: rect(91, 0, 29, 40) },
]);

describe("layoutCells", () => {
  it("scales every pane's rect to percent of the area, in reading order", () => {
    expect(layoutCells(columns)).toEqual([
      { paneId: "p1", focused: true, left: 0, top: 0, width: 50, height: 100 },
      { paneId: "p2", focused: false, left: 50, top: 0, width: 50, height: 100 },
    ]);
    expect(layoutCells(grid).map((cell) => cell.paneId)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(layoutCells(grid).find((cell) => cell.paneId === "p4")).toEqual({ paneId: "p4", focused: false, left: 40, top: 50, width: 43 / 120 * 100, height: 50 });
  });

  it("measures from the area's own origin", () => {
    const offset = tab([{ id: "p1", rect: rect(2, 1, 50, 20) }, { id: "p2", rect: rect(52, 1, 50, 20) }], false, rect(2, 1, 100, 20));
    expect(layoutCells(offset)).toEqual([
      { paneId: "p1", focused: false, left: 0, top: 0, width: 50, height: 100 },
      { paneId: "p2", focused: false, left: 50, top: 0, width: 50, height: 100 },
    ]);
  });

  it("survives an empty area", () => {
    expect(layoutCells(tab([{ id: "p1", rect: rect(0, 0, 0, 0) }], false, rect(0, 0, 0, 0)))).toEqual([{ paneId: "p1", focused: false, left: 0, top: 0, width: 0, height: 0 }]);
  });
});

describe("zoomedPaneId", () => {
  it("names the focused pane while the tab is zoomed, and nothing otherwise", () => {
    expect(zoomedPaneId(columns)).toBeNull();
    expect(zoomedPaneId({ ...columns, zoomed: true })).toBe("p1");
  });
});

describe("zoomMode", () => {
  it("unzooms only the pane the tab shows alone, and shows any other pane alone with an explicit on", () => {
    // herdr focuses the pane before it reads the mode: a toggle on p2 of a tab zoomed on p1
    // would unzoom the tab, so p2 is zoomed `on`, and only p1 sends `off`
    const zoomedOnP1 = tab([{ id: "p1", rect: rect(0, 0, 60, 40), focused: true }, { id: "p2", rect: rect(60, 0, 60, 40) }], true);
    expect(zoomMode(zoomedOnP1, "p1")).toBe("off");
    expect(zoomMode(zoomedOnP1, "p2")).toBe("on");
    expect(zoomMode(columns, "p1")).toBe("on");
    expect(zoomMode(columns, "p2")).toBe("on");
  });
});
