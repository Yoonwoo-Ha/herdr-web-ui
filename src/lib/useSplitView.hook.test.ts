import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import type { SplitState } from "./split.ts";
import { selectionHere, useSplitLayout } from "./useSplitView.ts";

describe("useSplitLayout", () => {
  let page: Page;
  let written: (SplitState | null)[];
  let notes: unknown[];
  let layout: ReturnType<typeof useSplitLayout>;
  const splitShownRef = { current: false };
  const split: SplitState = {
    root: { dir: "row", ratio: 0.5, first: { slot: "a" }, second: { slot: "b" } },
    panes: { b: { machineId: "local", paneId: "w1:p2" } },
    active: "a",
  };

  beforeEach(() => {
    page = openPage();
    written = [];
    notes = [];
    splitShownRef.current = false;
  });

  afterEach(async () => { await page.close(); });

  const nothing = (): void => {};
  function Probe({ wideScreen, threadDrawn }: { wideScreen: boolean; threadDrawn: boolean }) {
    layout = useSplitLayout({
      machines: [], split, wideScreen, selectedPaneId: "w1:p1", selectedPane: null, selectedMachineId: "local", splitShownRef,
      health: null, machineRosterLoaded: false, endSplit: nothing, otherRecheck: { current: false }, otherRosterTick: 0,
      setSplit: (next) => { written.push(next); }, soloSlot: "a", setConnected: nothing, setConnectedBefore: nothing,
      setSelectedMachineId: nothing, setSelectedPaneId: nothing, setAutoSelected: nothing, setOutputStopped: nothing, setHeaderNote: (note) => { notes.push(typeof note === "function" ? note("pane-closed") : note); },
      splitRef: { current: split }, selectPane: nothing, paneAreaRef: { current: null }, gridDrop: null, gridDropRef: { current: null },
      clearDropPreview: nothing, tabDrag: null, showGridDrop: nothing, hideDropTarget: nothing, setPaneDragging: nothing,
      movingPanes: { current: new Set() }, draggedPaneRef: { current: null }, markSwap: nothing, markMove: nothing,
      swapPanes: nothing, movePanes: nothing, arrangeRefused: () => false, followPaneMove: nothing, threadDrawn,
    });
    return null;
  }
  const draw = async (props: { wideScreen: boolean; threadDrawn: boolean }): Promise<void> => {
    await page.render(createElement(Probe, props));
  };

  it("tells the alerts the split is on the screen only while both halves are drawn, not under a thread drawn alone", async () => {
    await draw({ wideScreen: true, threadDrawn: false });
    expect(layout.splitOn).toBe(true);
    expect(splitShownRef.current).toBe(true);
    await draw({ wideScreen: true, threadDrawn: true });
    expect(splitShownRef.current).toBe(false);
    await draw({ wideScreen: true, threadDrawn: false });
    expect(splitShownRef.current).toBe(true);
  });

  it("makes the slot that holds a picked pane the active one on a narrow window that keeps the split, as on a wide one", async () => {
    for (const wideScreen of [true, false]) {
      written = [];
      await draw({ wideScreen, threadDrawn: false });
      await act(async () => { layout.activateSlotOf({ machineId: "local", paneId: "w1:p2" }); });
      expect(written).toEqual([{ ...split, panes: { a: { machineId: "local", paneId: "w1:p1" } }, active: "b" }]);
    }
  });

  it("takes an earlier link's note away when another slot's pane is picked", async () => {
    await draw({ wideScreen: true, threadDrawn: false });
    await act(async () => { layout.activateSlot("b"); });
    expect(notes).toEqual([null]);
  });
});

describe("selectionHere", () => {
  const [desk, laptop, nas] = ["d", "e", "f"].map((digit) => digit.repeat(32)) as [string, string, string];

  it("names a pane kept on another PC's page of the hosted app as this page names that PC", () => {
    // Desk's own pane, kept on Desk's page, is Desk's row on Laptop's page
    expect(selectionHere({ machine_id: "local", pane_id: "w1:p1", page: desk }, laptop)).toEqual({ machine_id: `shell-pc-${desk}`, pane_id: "w1:p1", page: laptop });
    // Laptop's pane, kept on Desk's page as Laptop's row there, is Laptop's own pane on Laptop's page
    expect(selectionHere({ machine_id: `shell-pc-${laptop}`, pane_id: "w2:p1", page: desk }, laptop)).toEqual({ machine_id: "local", pane_id: "w2:p1", page: laptop });
    expect(selectionHere({ machine_id: `shell-pc-${nas}`, pane_id: null, page: desk }, laptop)?.machine_id).toBe(`shell-pc-${nas}`);
  });

  it("restores nothing for a PC only that page's own server listed, and leaves a page's own selection and a PC's own page alone", () => {
    expect(selectionHere({ machine_id: "ssh-lab", pane_id: "w1:p1", page: desk }, laptop)).toBeNull();
    const own = { machine_id: "ssh-lab", pane_id: "w1:p1", page: laptop };
    expect(selectionHere(own, laptop)).toBe(own);
    const before = { machine_id: "local", pane_id: "w1:p1" };
    expect(selectionHere(before, laptop)).toBe(before);
    expect(selectionHere({ machine_id: "local", pane_id: "w1:p1", page: desk }, null)?.machine_id).toBe("local");
  });
});
