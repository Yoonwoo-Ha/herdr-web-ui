import { describe, expect, it } from "bun:test";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { predatesFinish, snapshotAfterStatus, snapshotAfterStatuses, type PaneStatusMessage } from "../../../../packages/protocol/pane-status.ts";
import { PaneStatusBuffer } from "./snapshot.ts";

function snapshotFixture(): SessionSnapshot {
  return {
    protocol: 22,
    version: "test",
    workspaces: [],
    tabs: [],
    layouts: [],
    panes: [
      { pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "t1", revision: 1, focused: true, agent_status: "working" },
      { pane_id: "w1:p2", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "t2", revision: 1, focused: false, agent_status: "idle" },
    ],
    agents: [
      { pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "t1", revision: 1, focused: true, agent_status: "working" },
    ],
  } as unknown as SessionSnapshot;
}

describe("snapshotAfterStatus", () => {
  it("accepts exactly the same finish counters before and after painting a burst", () => {
    const initial = snapshotFixture();
    initial.finish_epoch = "before";
    for (const pane of initial.panes) pane.finish_id = 4;
    const update = (pane_id: string, finish_epoch?: string, finish_id?: number): PaneStatusMessage =>
      ({ type: "pane-status", pane_id, agent_status: "blocked", finish_epoch, finish_id });
    const messages = [
      update("w1:p1", "before", 3), update("w1:p1", "before", 5), update("gone", "after", 0),
      update("w1:p2", "after", 2), update("w1:p1", "after", 1), update("w1:p2", "after", 1),
      update("w1:p2"), update("w1:p1", "before", 0),
    ];
    const buffer = new PaneStatusBuffer(initial);
    let painted = initial;
    for (const message of messages) {
      expect(buffer.add(message)).toBe(!predatesFinish(painted, message));
      painted = snapshotAfterStatus(painted, message);
    }
    expect(snapshotAfterStatuses(initial, buffer.messages)).toEqual(painted);
  });

  it("takes the server's change time from a frame that has one, and keeps it through frames that do not", () => {
    const current = snapshotFixture();
    const changed = snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "done", changed_at: 2_000 });
    expect(changed.panes[0]?.changed_at).toBe(2_000);
    // a frame that only carries a context names no time: the pane keeps the one it has
    const context = snapshotAfterStatus(changed, { type: "pane-status", pane_id: "w1:p1", agent_status: "done", context: { used: 5, window: 10 } });
    expect(context.panes[0]?.changed_at).toBe(2_000);
    expect(snapshotAfterStatus(context, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", changed_at: 3_000 }).panes[0]?.changed_at).toBe(3_000);
  });

  it("carries new finish IDs even when status is unchanged and invalidates other panes on epoch change", () => {
    const current = snapshotFixture();
    current.finish_epoch = "old";
    for (const pane of current.panes) { pane.agent_status = "done"; pane.finish_id = 1; }
    const next = snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "done", finish_id: 2, finish_epoch: "old" });
    expect(next.panes[0]?.finish_id).toBe(2);
    expect(next.panes[1]?.finish_id).toBe(1);
    const restarted = snapshotAfterStatus(next, { type: "pane-status", pane_id: "w1:p1", agent_status: "done", finish_id: 1, finish_epoch: "new" });
    expect(restarted.finish_epoch).toBe("new");
    expect(restarted.panes[0]?.finish_id).toBe(1);
    expect(restarted.panes[1]?.finish_id).toBeUndefined();
    const legacy = snapshotAfterStatus(restarted, { type: "pane-status", pane_id: "w1:p1", agent_status: "done" });
    expect(legacy.finish_epoch).toBeUndefined();
    expect(legacy.panes[0]?.finish_id).toBeUndefined();
  });

  it("updates the pane and its agent entry to the pushed status", () => {
    const current = snapshotFixture();
    const next = snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "blocked" });
    expect(next.panes.find((pane) => pane.pane_id === "w1:p1")?.agent_status).toBe("blocked");
    expect(next.agents.find((agent) => agent.pane_id === "w1:p1")?.agent_status).toBe("blocked");
    expect(next.panes.find((pane) => pane.pane_id === "w1:p2")).toBe(current.panes[1]);
  });

  it("carries a pane's background task count, and leaves it alone when a frame says nothing of it", () => {
    const current = snapshotFixture();
    const counted = snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", background_tasks: 2 });
    expect(counted.panes.find((pane) => pane.pane_id === "w1:p1")).toMatchObject({ agent_status: "working", background_tasks: 2 });
    // a frame of another source (herdr's own status event) has no count: the one known stays
    const done = snapshotAfterStatus(counted, { type: "pane-status", pane_id: "w1:p1", agent_status: "done" });
    expect(done.panes.find((pane) => pane.pane_id === "w1:p1")).toMatchObject({ agent_status: "done", background_tasks: 2 });
    expect(snapshotAfterStatus(done, { type: "pane-status", pane_id: "w1:p1", agent_status: "done", background_tasks: 2 })).toBe(done);
    const none = snapshotAfterStatus(done, { type: "pane-status", pane_id: "w1:p1", agent_status: "done", background_tasks: 0 });
    expect("background_tasks" in none.panes.find((pane) => pane.pane_id === "w1:p1")!).toBe(false);
  });

  it("carries a pane's plan, keeps it through frames that say nothing of it, and drops it on null", () => {
    const current = snapshotFixture();
    const planned = snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", plan: { done: 1, total: 3, current: "Building" } });
    expect(planned.panes.find((pane) => pane.pane_id === "w1:p1")).toMatchObject({ plan: { done: 1, total: 3, current: "Building" } });
    const counted = snapshotAfterStatus(planned, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", background_tasks: 2 });
    expect(counted.panes.find((pane) => pane.pane_id === "w1:p1")).toMatchObject({ background_tasks: 2, plan: { done: 1, total: 3 } });
    expect(snapshotAfterStatus(counted, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", plan: { done: 1, total: 3, current: "Building" } })).toBe(counted);
    const none = snapshotAfterStatus(counted, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", plan: null });
    expect("plan" in none.panes.find((pane) => pane.pane_id === "w1:p1")!).toBe(false);
  });

  it("carries a pane's context, keeps it through frames that say nothing of it, and drops it on null", () => {
    const current = snapshotFixture();
    const filled = snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", context: { used: 50_000, window: 200_000 } });
    expect(filled.panes.find((pane) => pane.pane_id === "w1:p1")).toMatchObject({ context: { used: 50_000, window: 200_000 } });
    expect(snapshotAfterStatus(filled, { type: "pane-status", pane_id: "w1:p1", agent_status: "working", context: { used: 50_000, window: 200_000 } })).toBe(filled);
    const kept = snapshotAfterStatus(filled, { type: "pane-status", pane_id: "w1:p1", agent_status: "idle" });
    expect(kept.panes.find((pane) => pane.pane_id === "w1:p1")).toMatchObject({ context: { used: 50_000, window: 200_000 } });
    const none = snapshotAfterStatus(kept, { type: "pane-status", pane_id: "w1:p1", agent_status: "idle", context: null });
    expect("context" in none.panes.find((pane) => pane.pane_id === "w1:p1")!).toBe(false);
  });

  it("returns the same snapshot object when the status already matches", () => {
    const current = snapshotFixture();
    expect(snapshotAfterStatus(current, { type: "pane-status", pane_id: "w1:p1", agent_status: "working" })).toBe(current);
  });

  it("returns the same snapshot object when the pane is unknown", () => {
    const current = snapshotFixture();
    expect(snapshotAfterStatus(current, { type: "pane-status", pane_id: "w9:p9", agent_status: "done" })).toBe(current);
  });
});
