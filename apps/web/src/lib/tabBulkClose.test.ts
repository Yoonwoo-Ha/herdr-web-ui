import { describe, expect, it } from "bun:test";
import { bulkCloseTabs, offeredTabs, stillOffered, tabsToBulkClose } from "./tabBulkClose.ts";
import { tabPinKey } from "./tabPins.ts";

const row = ["t1", "t2", "t3", "t4"].map((tab_id) => ({ tab_id }));
const ids = (tabs: readonly { tab_id: string }[]): string[] => tabs.map((tab) => tab.tab_id);
const none = (): boolean => false;

describe("the tabs a bulk close takes", () => {
  it("takes every other tab of the row, on both sides of the tab", () => {
    expect(ids(bulkCloseTabs(row, "t2", "others", none))).toEqual(["t1", "t3", "t4"]);
    expect(ids(bulkCloseTabs(row, "t4", "others", none))).toEqual(["t1", "t2", "t3"]);
  });

  it("takes only the tabs drawn after the tab", () => {
    expect(ids(bulkCloseTabs(row, "t2", "right", none))).toEqual(["t3", "t4"]);
    expect(ids(bulkCloseTabs(row, "t1", "right", none))).toEqual(["t2", "t3", "t4"]);
    expect(ids(bulkCloseTabs(row, "t4", "right", none))).toEqual([]);
  });

  it("never takes a tab that is held back, wherever it stands", () => {
    const kept = (tab: { tab_id: string }): boolean => tab.tab_id === "t3";
    expect(ids(bulkCloseTabs(row, "t1", "others", kept))).toEqual(["t2", "t4"]);
    expect(ids(bulkCloseTabs(row, "t1", "right", kept))).toEqual(["t2", "t4"]);
    expect(ids(bulkCloseTabs(row, "t2", "right", () => true))).toEqual([]);
  });

  it("takes nothing for a tab the row does not hold", () => {
    expect(bulkCloseTabs(row, "gone", "others", none)).toEqual([]);
    expect(bulkCloseTabs(row, "gone", "right", none)).toEqual([]);
    expect(bulkCloseTabs([], "t1", "others", none)).toEqual([]);
  });

  it("never takes the tab itself, held back or not", () => {
    expect(ids(bulkCloseTabs(row, "t2", "others", (tab) => tab.tab_id === "t2"))).toEqual(["t1", "t3", "t4"]);
    expect(ids(bulkCloseTabs([{ tab_id: "only" }], "only", "others", none))).toEqual([]);
  });
});

describe("the tabs a bulk close was offered over", () => {
  const pane = (tab_id: string, terminal_id: string) => ({ tab_id, terminal_id });
  const panes = [pane("t1", "a"), pane("t2", "b"), pane("t2", "c"), pane("t3", "d")];
  const tabs = ["t1", "t2", "t3"].map((tab_id) => ({ tab_id }));
  const offer = offeredTabs(panes, [{ tab_id: "t2" }, { tab_id: "t3" }]);

  it("are the offered tabs that still hold the terminals they held, and no tab that came since", () => {
    expect(ids(stillOffered(offer, panes, tabs))).toEqual(["t2", "t3"]);
    expect(ids(stillOffered(offer, [...panes, pane("t4", "e")], [...tabs, { tab_id: "t4" }]))).toEqual(["t2", "t3"]);
    expect(ids(stillOffered(offer, panes, [{ tab_id: "t3" }, { tab_id: "t1" }]))).toEqual(["t3"]);
  });

  it("leave out a tab whose id another tab took, and one whose terminals changed", () => {
    expect(ids(stillOffered(offer, [pane("t1", "a"), pane("t2", "b"), pane("t2", "c"), pane("t3", "z")], tabs))).toEqual(["t2"]);
    expect(ids(stillOffered(offer, [pane("t1", "a"), pane("t2", "b"), pane("t3", "d")], tabs))).toEqual(["t3"]);
    expect(ids(stillOffered(offer, [...panes, pane("t3", "e")], tabs))).toEqual(["t2"]);
  });

  it("know a tab whatever order herdr lists its panes in", () => {
    expect(ids(stillOffered(offer, [pane("t2", "c"), pane("t3", "d"), pane("t2", "b")], tabs))).toEqual(["t2", "t3"]);
  });

  it("are none where nothing was offered", () => {
    expect(stillOffered([], panes, tabs)).toEqual([]);
    expect(stillOffered(offeredTabs(panes, []), panes, tabs)).toEqual([]);
  });
});

describe("the tabs a bulk close closes on a PC", () => {
  const tab = (tab_id: string, workspace_id: string, number: number) => ({ tab_id, workspace_id, number, label: "", pane_count: 1, focused: false, agent_status: "idle" });
  const pane = (tab_id: string, workspace_id: string) => ({ pane_id: `${tab_id}:p`, tab_id, workspace_id, terminal_id: `${tab_id}:term`, revision: 1, focused: false, agent_status: "idle" });
  const snapshot = {
    tabs: [tab("t1", "w1", 1), tab("t2", "w1", 2), tab("t3", "w1", 3), tab("t4", "w1", 4), tab("u1", "w2", 1)],
    panes: [pane("t1", "w1"), pane("t2", "w1"), pane("t3", "w1"), pane("t4", "w1"), pane("u1", "w2")],
  };
  const pinned = [tabPinKey("local", pane("t3", "w1"))];
  const locked = (paneId: string): boolean => paneId === "t4:p";
  const unlocked = (): boolean => false;

  it("takes only tabs of the tab's own workspace", () => {
    expect(ids(tabsToBulkClose(snapshot, "local", "t1", "others", [], unlocked))).toEqual(["t2", "t3", "t4"]);
    expect(ids(tabsToBulkClose(snapshot, "local", "u1", "others", [], unlocked))).toEqual([]);
  });

  it("leaves a pinned tab and a tab holding a locked agent open", () => {
    expect(ids(tabsToBulkClose(snapshot, "local", "t1", "others", pinned, locked))).toEqual(["t2"]);
    expect(ids(tabsToBulkClose(snapshot, "local", "t1", "right", pinned, locked))).toEqual(["t2"]);
  });

  it("counts to the right in the row as it is drawn, pinned tabs first", () => {
    expect(ids(tabsToBulkClose(snapshot, "local", "t3", "right", pinned, unlocked))).toEqual(["t1", "t2", "t4"]);
    expect(ids(tabsToBulkClose(snapshot, "local", "t4", "right", pinned, unlocked))).toEqual([]);
  });

  it("takes another PC's pin of a terminal of the same id for no pin here", () => {
    expect(ids(tabsToBulkClose(snapshot, "local", "t1", "others", [tabPinKey("desk", pane("t3", "w1"))], unlocked))).toEqual(["t2", "t3", "t4"]);
  });

  it("closes nothing for a tab the PC does not have", () => {
    expect(tabsToBulkClose(snapshot, "local", "gone", "others", [], unlocked)).toEqual([]);
  });
});
