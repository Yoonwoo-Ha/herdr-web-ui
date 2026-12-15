import { describe, expect, it } from "bun:test";
import type { HerdrTab, PaneInfo } from "../../../../packages/protocol/protocol.ts";
import { indexPaneCountByTab, indexPanesByWorkspace, indexTabsByWorkspace } from "./sidebarIndex.ts";

const pane = (id: string, ws: string, tab: string): PaneInfo => ({
  pane_id: id,
  workspace_id: ws,
  tab_id: tab,
  terminal_id: `${id}:term`,
  revision: 1,
  focused: false,
  agent_status: "idle",
});

const tab = (id: string, ws: string, number: number): HerdrTab => ({
  tab_id: id,
  workspace_id: ws,
  label: "",
  number,
  pane_count: 1,
  focused: false,
  agent_status: "idle",
});

describe("sidebarIndex", () => {
  it("groups panes and tabs by workspace and counts panes per tab in a single pass", () => {
    const panes = [pane("p1", "w1", "t1"), pane("p2", "w1", "t1"), pane("p3", "w2", "t2")];
    const tabs = [tab("t1", "w1", 1), tab("t2", "w2", 1), tab("t3", "w1", 2)];

    const panesByWs = indexPanesByWorkspace(panes);
    expect(panesByWs.get("w1")?.map((p) => p.pane_id)).toEqual(["p1", "p2"]);
    expect(panesByWs.get("w2")?.map((p) => p.pane_id)).toEqual(["p3"]);

    const tabsByWs = indexTabsByWorkspace(tabs);
    expect(tabsByWs.get("w1")?.map((t) => t.tab_id)).toEqual(["t1", "t3"]);
    expect(tabsByWs.get("w2")?.map((t) => t.tab_id)).toEqual(["t2"]);

    const counts = indexPaneCountByTab(panes);
    expect(counts.get("t1")).toBe(2);
    expect(counts.get("t2")).toBe(1);
  });
});
