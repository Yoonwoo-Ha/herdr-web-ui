import { describe, expect, it } from "bun:test";
import type { HerdrPane, SessionSnapshot } from "./protocol.ts";
import { alignStatusRows, isPaneStatusMessage, snapshotAfterStatus, snapshotAfterStatuses, type PaneStatusMessage } from "./pane-status.ts";

function fixture(): SessionSnapshot {
  const panes: HerdrPane[] = ["a", "b", "c"].map(id => ({
    pane_id: id, terminal_id: id, workspace_id: id === "c" ? "w2" : "w", tab_id: id === "c" ? "t2" : "t",
    agent: "codex", agent_status: "idle", finish_id: 0, focused: false, revision: 1,
  }));
  const tabs = ["t", "t2"].map((id, i) => ({
    tab_id: id, workspace_id: i ? "w2" : "w", agent_status: "idle", label: id, focused: false, number: 1, pane_count: i ? 1 : 2,
  }));
  return {
    protocol: 22, version: "test", panes, tabs, layouts: [], finish_epoch: "one",
    agents: panes.map(pane => ({ ...pane, state_change_seq: 42 })),
    workspaces: tabs.map(({ tab_id, ...row }) => ({ ...row, tab_count: 1, active_tab_id: tab_id, worktree: null })),
  };
}

const frame = (status: string, more: Partial<PaneStatusMessage> = {}): PaneStatusMessage =>
  ({ type: "pane-status", pane_id: "a", agent_status: status, finish_epoch: "one", finish_id: 0, ...more });

describe("pane status patches", () => {
  it("preserves unrelated rows, real counters and the original input", () => {
    const original = fixture();
    const before = structuredClone(original);
    const changed = snapshotAfterStatus(original, frame("blocked"));
    for (const rows of ["panes", "agents", "tabs", "workspaces"] as const) {
      expect(changed[rows][0]?.agent_status).toBe("blocked");
      expect(changed[rows].at(-1)).toBe(original[rows].at(-1));
    }
    expect(original).toEqual(before);
    expect(changed.agents[0]?.state_change_seq).toBe(42);
    expect(snapshotAfterStatus(changed, frame("blocked"))).toBe(changed);
    expect(alignStatusRows(changed)).toBe(changed);
  });

  it("produces the same result in a batch and one frame at a time", () => {
    const patches = [
      frame("working", { changed_at: 99, background_tasks: 3 }),
      frame("done", { pane_id: "b", finish_id: 2, background_wait: true }),
      frame("blocked", { plan: { done: 0, total: 2, current: null } }),
      frame("idle", { turn_failed: true, context: { used: 1, window: null } }),
      frame("working", { background_tasks: 0, plan: null, context: null }),
      frame("done", { finish_epoch: "two", finish_id: 1 }),
      frame("idle", { finish_epoch: undefined, finish_id: undefined }),
    ];
    for (const first of patches) for (const second of patches) for (const last of patches) {
      const initial = fixture();
      const batch = [first, second, last];
      expect(snapshotAfterStatuses(initial, batch)).toEqual(batch.reduce(snapshotAfterStatus, initial));
    }
  });

  it("keeps metadata on an unchanged word and drops previous question details as work resumes", () => {
    const initial = fixture();
    Object.assign(initial.panes[0]!, {
      agent_status: "blocked", agent_kind: "permission", agent_message: "Run?", agent_progress: 53,
      core_status_time: { state: "blocked", status_ms: 100 },
    });
    const still = snapshotAfterStatus(initial, frame("blocked", { changed_at: 110 }));
    expect(still.panes[0]).toMatchObject({ agent_message: "Run?", core_status_time: { status_ms: 100 } });
    const replaced = snapshotAfterStatus(still, frame("blocked", { core_status_time: { state: "blocked", status_ms: 200 } }));
    expect(replaced.panes[0]?.agent_message).toBeUndefined();
    expect(replaced.panes[0]?.agent_kind).toBeUndefined();
    expect(replaced.panes[0]?.core_status_time?.status_ms).toBe(200);
    expect(still.panes[0]?.agent_message).toBe("Run?");
    const resumed = snapshotAfterStatus(still, frame("working"));
    expect(resumed.panes[0]?.agent_kind).toBeUndefined();
    expect(resumed.panes[0]?.agent_message).toBeUndefined();
    expect(resumed.panes[0]?.core_status_time).toBeUndefined();
    const ended = snapshotAfterStatus(resumed, frame("done", { finish_id: 1 }));
    expect(ended.panes[0]?.agent_progress).toBeUndefined();
    expect(snapshotAfterStatus(ended, frame("blocked"))).toBe(ended);
    expect(snapshotAfterStatus(ended, frame("working", { finish_id: 1 })).panes[0]?.agent_status).toBe("working");
    expect(snapshotAfterStatus(ended, frame("idle", { finish_epoch: "new" })).panes[0]?.agent_status).toBe("idle");
    expect(snapshotAfterStatus(ended, frame("idle", { pane_id: "gone", finish_epoch: "old" }))).toBe(ended);
  });

  it("rejects malformed evidence but allows future words, extensions and explicit clears", () => {
    const valid = frame("future", { plan: null, context: null, background_tasks: 0 });
    expect(isPaneStatusMessage({ ...valid, extra: true })).toBe(true);
    expect(isPaneStatusMessage({ ...valid, replied_at: 1_796_217_040_000 })).toBe(true);
    for (const bad of [
      { pane_id: " " }, { agent_status: null }, { agent_status: "" }, { finish_id: -1 }, { changed_at: 0.1 }, { replied_at: 0.1 }, { replied_at: -1 }, { replied_at: "5" },
      { background_tasks: -2 }, { background_wait: "false" }, { turn_failed: "true" },
      { plan: { done: 1, total: 3, current: [] } }, { context: { used: "4", window: 5 } },
      { core_status_time: { state: "working", status_ms: -1 } },
    ]) expect(isPaneStatusMessage({ ...valid, ...bad })).toBe(false);
  });
});
