import { afterEach, describe, expect, it } from "bun:test";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { adjacentAgent, adjacentTabPane, agentStepOrder, clearAgentStep, drawnAgentList, numberedTabPane, publishAgentRows, stepAgent, syncAgentStep, zoomedAway, type AgentTarget, type DrawnAgentList } from "./adjacentTarget.ts";
import { sidebarPinKey } from "./sidebarPins.ts";

const a: AgentTarget = { machineId: "local", paneId: "w1-1" };
const b: AgentTarget = { machineId: "local", paneId: "w2-1" };
const c: AgentTarget = { machineId: "remote", paneId: "w1-1" };
const d: AgentTarget = { machineId: "remote", paneId: "w2-1" };

afterEach(() => { clearAgentStep(); });

describe("adjacentAgent", () => {
  it("steps forward and back through the order, round at both ends", () => {
    const order = [a, b, c];
    expect(adjacentAgent(order, a, 1)).toEqual(b);
    expect(adjacentAgent(order, b, 1)).toEqual(c);
    expect(adjacentAgent(order, c, 1)).toEqual(a);
    expect(adjacentAgent(order, a, -1)).toEqual(c);
    expect(adjacentAgent(order, c, -1)).toEqual(b);
  });

  it("tells two PCs' panes of the same ID apart", () => {
    expect(adjacentAgent([a, c], { machineId: "remote", paneId: "w1-1" }, 1)).toEqual(a);
    expect(adjacentAgent([a, c], { machineId: "local", paneId: "w1-1" }, 1)).toEqual(c);
  });

  it("goes to the first or the last from a pane that is no row, or from none", () => {
    const shell = { machineId: "local", paneId: "w1-2" };
    expect(adjacentAgent([a, b, c], shell, 1)).toEqual(a);
    expect(adjacentAgent([a, b, c], shell, -1)).toEqual(c);
    expect(adjacentAgent([a, b, c], null, 1)).toEqual(a);
    expect(adjacentAgent([a], shell, 1)).toEqual(a);
  });

  it("goes nowhere with no agent, or from the only one", () => {
    expect(adjacentAgent([], a, 1)).toBeNull();
    expect(adjacentAgent([], null, -1)).toBeNull();
    expect(adjacentAgent([a], a, 1)).toBeNull();
  });
});

describe("drawn agent list", () => {
  it("reads the published list when asked, and nothing once that list unmounts", () => {
    let list: DrawnAgentList | null = { visible: [a], all: [a] };
    const unpublish = publishAgentRows(() => list);
    expect(drawnAgentList()).toEqual({ visible: [a], all: [a] });
    list = { visible: [b, a], all: [b, a] };
    expect(drawnAgentList()).toEqual({ visible: [b, a], all: [b, a] });
    unpublish();
    expect(drawnAgentList()).toBeNull();
  });

  it("keeps a newer list when an older one unmounts after it mounted", () => {
    const older = publishAgentRows(() => ({ visible: [a], all: [a] }));
    const newer = publishAgentRows(() => ({ visible: [b], all: [b] }));
    older();
    expect(drawnAgentList()).toEqual({ visible: [b], all: [b] });
    newer();
    expect(drawnAgentList()).toBeNull();
  });
});

describe("stepAgent", () => {
  it("keeps stepping through finished agents even when viewing each one moves it to the end", () => {
    // Default Waiting-first + folded resting: W1=a, D1=b, D2=c, D3=d
    let visible: AgentTarget[] = [a, b, c, d];
    const read = (): DrawnAgentList => ({ visible, all: visible });

    const first = stepAgent(read(), () => [], a, 1);
    expect(first).toEqual(b);
    syncAgentStep(first);
    // Viewing D1 marks it idle, moving it to the bottom (kept visible while selected)
    visible = [a, c, d, b];

    const second = stepAgent(read(), () => [], b, 1);
    expect(second).toEqual(c);
    syncAgentStep(second);
    // D1 is now hidden under +n ready; D2 moves to the bottom while selected
    visible = [a, d, c];

    const third = stepAgent(read(), () => [], c, 1);
    expect(third).toEqual(d);
    syncAgentStep(third);
    visible = [a, d];

    // Wraps cleanly back to W1 after visiting every finished agent
    expect(stepAgent(read(), () => [], d, 1)).toEqual(a);
  });

  it("resets the tour when selection moves outside stepping", () => {
    let visible: AgentTarget[] = [a, b, c, d];
    const read = (): DrawnAgentList => ({ visible, all: visible });
    expect(stepAgent(read(), () => [], a, 1)).toEqual(b);
    syncAgentStep(b);
    visible = [a, c, d, b];
    // User clicks another pane and returns to b: fresh order applies
    syncAgentStep(a);
    syncAgentStep(b);
    expect(stepAgent(read(), () => [], b, 1)).toEqual(a);
  });

  it("steps to the adjacent visible row when the current pane sits inside a folded group", () => {
    const list: DrawnAgentList = { visible: [a, d], all: [a, b, c, d] };
    expect(stepAgent(list, () => [a, b, c, d], b, 1)).toEqual(d);
    clearAgentStep();
    expect(stepAgent(list, () => [a, b, c, d], c, -1)).toEqual(a);
  });

  it("does not fall back to hidden agents when the open list has every group folded", () => {
    const list: DrawnAgentList = { visible: [], all: [a, b] };
    expect(stepAgent(list, () => [a, b], a, 1)).toBeNull();
    expect(stepAgent(list, () => [a, b], null, 1)).toBeNull();
  });

  it("uses the fallback when no list is shown (null)", () => {
    expect(stepAgent(null, () => [a, b], a, 1)).toEqual(b);
  });

  it("absorbs newly visible rows into the active tour in both directions", () => {
    let visible: AgentTarget[] = [a, b];
    const read = (): DrawnAgentList => ({ visible, all: visible });
    expect(stepAgent(read(), () => [], a, 1)).toEqual(b);
    syncAgentStep(b);
    // New blocked agent c appears at the top of visible
    visible = [c, a, b];
    expect(stepAgent(read(), () => [], b, 1)).toEqual(c);
    syncAgentStep(c);
    expect(stepAgent(read(), () => [], c, 1)).toEqual(a);
    syncAgentStep(a);
    // Backward from a now reaches c at the top
    expect(stepAgent(read(), () => [], a, -1)).toEqual(c);
  });

  it("steps to a newly visible row instead of returning null when the prior tour peers disappeared", () => {
    let visible: AgentTarget[] = [a, b];
    const read = (): DrawnAgentList => ({ visible, all: visible });
    expect(stepAgent(read(), () => [], a, 1)).toEqual(b);
    syncAgentStep(b);
    // Prior peer a disappeared while fresh row c appeared
    visible = [c, b];
    expect(stepAgent(read(), () => [], b, 1)).toEqual(c);
  });

  it("resets the tour when switching between drawn list and fallback", () => {
    const list: DrawnAgentList = { visible: [b, a, c], all: [b, a, c] };
    expect(stepAgent(list, () => [a, b, c], b, 1)).toEqual(a);
    syncAgentStep(a);
    // List folds (null): fallback [a, b, c] steps a -> b, whereas keeping list order [b, a, c] would step a -> c
    expect(stepAgent(null, () => [a, b, c], a, 1)).toEqual(b);
  });

  it("follows fresh fallback order immediately when pins change without an Agents list", () => {
    let fallback: AgentTarget[] = [a, b, c];
    expect(stepAgent(null, () => fallback, a, 1)).toEqual(b);
    syncAgentStep(b);
    // Pinning b in Workspaces-only puts b first: Next should step to a, not retain stale [a, b, c]
    fallback = [b, a, c];
    expect(stepAgent(null, () => fallback, b, 1)).toEqual(a);
  });
});

function machine(id: string, state: Machine["state"], panes: { pane_id: string; workspace_id: string; agent?: string }[]): Machine {
  const workspaces = [...new Set(panes.map((pane) => pane.workspace_id))].map((workspace_id) => ({ workspace_id, label: workspace_id }));
  const snapshot = { workspaces, tabs: [], panes: panes.map((pane) => ({ tab_id: `${pane.workspace_id}:t`, ...pane })), agents: [] };
  return { id, name: id, state, snapshot } as unknown as Machine;
}

describe("agentStepOrder", () => {
  const local = machine("local", "connected", [
    { pane_id: "p1", workspace_id: "w1", agent: "claude" },
    { pane_id: "p2", workspace_id: "w1" },
    { pane_id: "p3", workspace_id: "w2", agent: "codex" },
  ]);
  const remote = machine("remote", "connected", [{ pane_id: "p1", workspace_id: "w9", agent: "gjc" }]);
  const away = machine("away", "error", [{ pane_id: "p1", workspace_id: "w1", agent: "claude" }]);

  it("lists agents alone, in herdr's order across the PCs that answer", () => {
    expect(agentStepOrder([local, remote, away], [])).toEqual([
      { machineId: "local", paneId: "p1" },
      { machineId: "local", paneId: "p3" },
      { machineId: "remote", paneId: "p1" },
    ]);
  });

  it("puts pinned agents first, in the order pinned", () => {
    expect(agentStepOrder([local, remote], [sidebarPinKey("remote", "p1"), sidebarPinKey("local", "p3")])).toEqual([
      { machineId: "remote", paneId: "p1" },
      { machineId: "local", paneId: "p3" },
      { machineId: "local", paneId: "p1" },
    ]);
  });

  it("is empty with no agent anywhere", () => {
    expect(agentStepOrder([machine("local", "connected", [{ pane_id: "p2", workspace_id: "w1" }])], [])).toEqual([]);
  });
});

describe("Next tab and a tab's number", () => {
  const ids = ["t1", "t2", "t3"];
  const roster: Pick<SessionSnapshot, "workspaces" | "tabs" | "panes" | "layouts"> = {
    workspaces: [], layouts: [],
    tabs: ids.map((id, index) => ({ tab_id: id, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: false, agent_status: "idle" })),
    panes: ids.map((id) => ({ pane_id: `${id}:p`, workspace_id: "w1", tab_id: id, terminal_id: `${id}:term`, revision: 1, focused: false, agent_status: "idle" })),
  };
  const neverViewed = (): undefined => undefined;

  it("go by herdr's order where no tab is pinned", () => {
    const none: ReadonlySet<string> = new Set();
    expect(adjacentTabPane(roster, "t1:p", 1, neverViewed, none)).toBe("t2:p");
    expect(adjacentTabPane(roster, "t1:p", -1, neverViewed, none)).toBe("t3:p");
    expect(numberedTabPane(roster, "t1:p", 1, neverViewed, none)).toBe("t1:p");
  });

  it("go by the row as it is drawn, pinned tabs first", () => {
    const pinned: ReadonlySet<string> = new Set(["t2"]);
    expect(adjacentTabPane(roster, "t1:p", 1, neverViewed, pinned)).toBe("t3:p");
    expect(adjacentTabPane(roster, "t1:p", -1, neverViewed, pinned)).toBe("t2:p");
    expect(adjacentTabPane(roster, "t3:p", 1, neverViewed, pinned)).toBe("t2:p");
    expect(numberedTabPane(roster, "t1:p", 1, neverViewed, pinned)).toBe("t2:p");
    expect(numberedTabPane(roster, "t1:p", 2, neverViewed, pinned)).toBe("t1:p");
  });
});

describe("zoomedAway", () => {
  // a and b share a tab, c sits in another: zooming that tab onto a means picking b lands on a
  const zoomed = (on: string | null, zoom = true): Machine => {
    const roster = machine("local", "connected", [
      { pane_id: "a", workspace_id: "w1", agent: "claude" },
      { pane_id: "b", workspace_id: "w1", agent: "codex" },
      { pane_id: "c", workspace_id: "w2", agent: "gjc" },
    ]);
    const layouts = on === null ? [] : [{ tab_id: "w1:t", workspace_id: "w1", zoomed: zoom, focused_pane_id: on, panes: [], splits: [] }];
    return { ...roster, snapshot: { ...roster.snapshot, layouts } } as unknown as Machine;
  };
  const at = (paneId: string): AgentTarget => ({ machineId: "local", paneId });

  it("marks a pane hidden behind its tab's zoom on another pane", () => {
    const machines = [zoomed("a")];
    expect(zoomedAway(machines, at("b"))).toBe(true);
    expect(zoomedAway(machines, at("a"))).toBe(false);
    expect(zoomedAway(machines, at("c"))).toBe(false);
  });

  it("leaves every pane reachable without a zoom, or with the zoomed pane gone", () => {
    expect(zoomedAway([zoomed(null)], at("b"))).toBe(false);
    expect(zoomedAway([zoomed("a", false)], at("b"))).toBe(false);
    expect(zoomedAway([zoomed("gone")], at("b"))).toBe(false);
    expect(zoomedAway([zoomed("a")], { machineId: "remote", paneId: "b" })).toBe(false);
  });

  it("lets Next reach the agent after a zoomed-away one instead of bouncing back", () => {
    const machines = [zoomed("a")];
    const visible = [at("a"), at("b"), at("c")].filter((target) => !zoomedAway(machines, target));
    expect(stepAgent({ visible, all: [at("a"), at("b"), at("c")] }, () => [], at("a"), 1)).toEqual(at("c"));
  });
});
