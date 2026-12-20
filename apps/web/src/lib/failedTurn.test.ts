import { describe, expect, it } from "bun:test";

import { agentGroup, rollupStatus } from "../../../../packages/protocol/attention.ts";
import { paneAfterStatus, snapshotAfterStatus } from "../../../../packages/protocol/pane-status.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

import { filterPanesByStatus, statusCounts } from "./paletteSearch.ts";
import { shownStatus } from "./sidebarOrder.ts";
import { paneStatus } from "./status.ts";

const pane = (fields: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term", revision: 1, focused: false, agent_status: "idle", agent: "claude", ...fields });
const snapshot = (panes: HerdrPane[]): SessionSnapshot => ({ protocol: 22, version: "test", workspaces: [], tabs: [], layouts: [], agents: [], panes });

describe("a turn that failed", () => {
  it("is its own state for a pane at rest, and no state for one that works, asks or waits on background work", () => {
    expect(paneStatus(pane({ turn_failed: true }))).toBe("failed");
    expect(shownStatus(pane({ turn_failed: true }), null)).toBe("failed");
    expect(paneStatus(pane({ agent_status: "working", turn_failed: true }))).toBe("working");
    expect(shownStatus(pane({ agent_status: "blocked", turn_failed: true }), null)).toBe("blocked");
    expect(paneStatus(pane({ turn_failed: true, background_wait: true }))).toBe("waiting");
    expect(paneStatus(pane())).toBe("idle");
  });

  it("stands right after an agent that asks when several panes share one mark, and files with the ones that need the reader", () => {
    expect(rollupStatus(["working", "done", "failed"])).toBe("failed");
    expect(rollupStatus(["failed", "blocked"])).toBe("blocked");
    expect(agentGroup("failed")).toBe("blocked");
    const roster = [pane({ pane_id: "a", turn_failed: true }), pane({ pane_id: "b" })];
    expect(filterPanesByStatus(roster, "blocked").map((shown) => shown.pane_id)).toEqual(["a"]);
    expect(statusCounts(roster)).toMatchObject({ all: 2, blocked: 1, idle: 1 });
  });

  it("comes and goes with the status frames that say it, in this PC's roster and a relayed one's", () => {
    const failed = snapshotAfterStatus(snapshot([pane()]), { type: "pane-status", pane_id: "p1", agent_status: "idle", turn_failed: true });
    expect(failed.panes[0]!.turn_failed).toBe(true);
    expect(snapshotAfterStatus(failed, { type: "pane-status", pane_id: "p1", agent_status: "idle", turn_failed: true })).toBe(failed);
    expect(snapshotAfterStatus(failed, { type: "pane-status", pane_id: "p1", agent_status: "working" }).panes[0]!.turn_failed).toBeUndefined();
    const relayed = paneAfterStatus(pane(), { type: "pane-status", pane_id: "p1", agent_status: "idle", turn_failed: true });
    expect(relayed.turn_failed).toBe(true);
    expect(paneAfterStatus(relayed, { type: "pane-status", pane_id: "p1", agent_status: "working" }).turn_failed).toBeUndefined();
  });
});
