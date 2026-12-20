import { beforeEach, describe, expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, HerdrTab, HerdrWorkspace, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { OptimisticRosterStore } from "./optimisticRoster.ts";

function makeWorkspace(id: string, tabs = 1, panes = 1, worktree: HerdrWorkspace["worktree"] = null): HerdrWorkspace {
  return {
    workspace_id: id,
    label: id,
    active_tab_id: `${id}:t1`,
    number: 1,
    tab_count: tabs,
    pane_count: panes,
    focused: false,
    agent_status: "idle",
    worktree,
  };
}

function makeTab(id: string, workspaceId: string, number = 1, panes = 1): HerdrTab {
  return {
    tab_id: id,
    workspace_id: workspaceId,
    label: "",
    number,
    pane_count: panes,
    focused: false,
    agent_status: "idle",
  };
}

function makePane(id: string, workspaceId: string, tabId: string, terminalId = `${id}:term`): HerdrPane {
  return {
    pane_id: id,
    workspace_id: workspaceId,
    tab_id: tabId,
    terminal_id: terminalId,
    revision: 1,
    focused: false,
    agent_status: "idle",
  };
}

function makeSnapshot(): SessionSnapshot {
  return {
    protocol: 22,
    version: "test",
    focused_pane_id: "w1:p1",
    focused_tab_id: "w1:t1",
    focused_workspace_id: "w1",
    workspaces: [makeWorkspace("w1", 2, 2), makeWorkspace("w2", 1, 1)],
    tabs: [makeTab("w1:t1", "w1", 1, 1), makeTab("w1:t2", "w1", 2, 1), makeTab("w2:t1", "w2", 1, 1)],
    panes: [makePane("w1:p1", "w1", "w1:t1"), makePane("w1:p2", "w1", "w1:t2"), makePane("w2:p1", "w2", "w2:t1")],
    agents: [],
    layouts: [],
  };
}

function makeMachine(snapshot: SessionSnapshot): Machine {
  return { id: "local", name: "local", kind: "local", enabled: true, state: "connected", error: null, snapshot };
}

describe("OptimisticRosterStore", () => {
  let store: OptimisticRosterStore;

  beforeEach(() => {
    store = new OptimisticRosterStore();
  });

  it("tombstones a workspace immediately and rolls back cleanly on failure", () => {
    const base = makeSnapshot();
    const handle = store.tombstoneWorkspaces("local", ["w1"]);
    const hidden = store.applyToSnapshot("local", base);
    expect(hidden.workspaces.map((w) => w.workspace_id)).toEqual(["w2"]);
    expect(hidden.tabs.map((t) => t.tab_id)).toEqual(["w2:t1"]);
    expect(hidden.panes.map((p) => p.pane_id)).toEqual(["w2:p1"]);
    // Repeated applications return the identical WeakMap-cached reference.
    expect(store.applyToSnapshot("local", base)).toBe(hidden);
    expect(store.applyToSnapshot("local", hidden)).toBe(hidden);

    handle.rollback();
    expect(store.applyToSnapshot("local", base)).toBe(base);
  });

  it("cascades last-tab and last-pane tombstones to parent tab/workspace and cleans up after server reconciles", () => {
    const base = makeSnapshot();
    const handle = store.tombstoneTab("local", "w2:t1");
    const after = store.applyToSnapshot("local", base);
    expect(after.workspaces.map((w) => w.workspace_id)).toEqual(["w1"]);
    expect(after.tabs.map((t) => t.tab_id)).toEqual(["w1:t1", "w1:t2"]);
    expect(after.panes.map((p) => p.pane_id)).toEqual(["w1:p1", "w1:p2"]);

    handle.commit();
    // Server snapshot arrives without w2:t1 -> tombstone is reconciled and cleared.
    const serverNext: SessionSnapshot = {
      ...base,
      workspaces: [base.workspaces[0]!],
      tabs: base.tabs.slice(0, 2),
      panes: base.panes.slice(0, 2),
    };
    store.reconcileMachines([makeMachine(serverNext)]);
    expect(store.applyToSnapshot("local", serverNext)).toBe(serverNext);
  });

  it("injects provisional workspace, tab, and worktree records immediately and adopts real terminal_id seamlessly", () => {
    const base = makeSnapshot();
    store.injectProvisionalWorkspace("local", {
      workspaceId: "w3",
      paneId: "w3:p1",
      label: "feat",
      cwd: "/repo/feat",
      agent: "codex",
    });
    expect(store.isProvisionalPane("local", "w3:p1")).toBe(true);
    const projected = store.applyToSnapshot("local", base);
    expect(projected.workspaces.some((w) => w.workspace_id === "w3" && w.label === "feat")).toBe(true);
    expect(projected.panes.some((p) => p.pane_id === "w3:p1" && p.agent === "codex")).toBe(true);
    expect(projected.agents.some((a) => a.pane_id === "w3:p1" && a.agent === "codex")).toBe(true);

    // Before server snapshot: provisional pane has empty terminal_id -> stableTerminalId is null.
    expect(store.stableTerminalId("local", "w3:p1", "")).toBeNull();

    // Real server snapshot arrives with w3:p1 and terminal_id "real-term-1".
    const serverWithW3: SessionSnapshot = {
      ...base,
      workspaces: [...base.workspaces, makeWorkspace("w3")],
      tabs: [...base.tabs, makeTab("w3:t1", "w3")],
      panes: [...base.panes, makePane("w3:p1", "w3", "w3:t1", "real-term-1")],
    };
    store.reconcileMachines([makeMachine(serverWithW3)]);
    expect(store.isProvisionalPane("local", "w3:p1")).toBe(false);
    // Adopted first terminal_id stays null so PaneTerminal avoids a spurious reset/re-attach.
    expect(store.stableTerminalId("local", "w3:p1", "real-term-1")).toBeNull();
    // A subsequent terminal replacement (e.g. herdr restart) surfaces the new terminal_id.
    expect(store.stableTerminalId("local", "w3:p1", "real-term-2")).toBe("real-term-2");
  });

  it("keeps provisional agents unconfirmed across a workspace, tab and split until the first report", () => {
    const base = makeSnapshot();
    store.injectProvisionalWorkspace("local", { workspaceId: "w3", paneId: "new", label: "work", agent: "codex" });
    store.injectProvisionalTab("local", { workspaceId: "w1", paneId: "tab", agent: "claude" });
    store.injectProvisionalPane("local", { workspaceId: "w1", tabId: "w1:t1", paneId: "split", agent: "pi" });
    const projected = store.applyToSnapshot("local", base);
    for (const id of ["new", "tab", "split"]) {
      expect(projected.panes.find(p => p.pane_id === id)?.agent_status).toBe("unknown");
      expect(projected.agents.find(p => p.pane_id === id)?.agent_status).toBe("unknown");
    }
    expect(projected.workspaces.find(w => w.workspace_id === "w3")?.agent_status).toBe("unknown");
    const real = { ...base, panes: [...base.panes, { ...makePane("split", "w1", "w1:t1"), agent: "pi", agent_status: "blocked" }] };
    store.reconcileMachines([makeMachine(real)]);
    expect(store.applyToSnapshot("local", real).panes.find(p => p.pane_id === "split")?.agent_status).toBe("blocked");
  });

  it("injects provisional worktree inheriting repository metadata from source workspace", () => {
    const repoWorktree = { repo_key: "rk1", repo_name: "ovis", repo_root: "/repo", checkout_path: "/repo", is_linked_worktree: false };
    const mainWs = makeWorkspace("w1", 1, 1, repoWorktree);
    const base: SessionSnapshot = { ...makeSnapshot(), workspaces: [mainWs], tabs: [makeTab("w1:t1", "w1")], panes: [makePane("w1:p1", "w1", "w1:t1")] };
    store.injectProvisionalWorktree("local", mainWs, {
      workspace_id: "w-wt",
      pane_id: "w-wt:p1",
      already_open: false,
      path: "/repo-wt/feat-fast",
      branch: "feat/fast",
      agent_started: true,
    }, { agent: "claude" });
    const projected = store.applyToSnapshot("local", base);
    const wt = projected.workspaces.find((w) => w.workspace_id === "w-wt");
    expect(wt?.worktree).toEqual({
      repo_key: "rk1",
      repo_name: "ovis",
      repo_root: "/repo",
      checkout_path: "/repo-wt/feat-fast",
      is_linked_worktree: true,
    });
    expect(projected.panes.some((p) => p.pane_id === "w-wt:p1" && p.cwd === "/repo-wt/feat-fast")).toBe(true);
  });

  it("keeps terminalId stable when provisional pane transitions to real server terminal, and never flips an already-real terminal back to null", () => {
    const store = new OptimisticRosterStore();
    const base = makeSnapshot();

    // Case 1: HTTP returns before SSE -> provisional pane renders with terminal_id "".
    store.injectProvisionalTab("local", { workspaceId: "w1", paneId: "w1:p-fast", tabId: "w1:t-fast" });
    expect(store.stableTerminalId("local", "w1:p-fast", "")).toBeNull();
    const withRealFast: SessionSnapshot = {
      ...base,
      panes: [...base.panes, { pane_id: "w1:p-fast", workspace_id: "w1", tab_id: "w1:t-fast", terminal_id: "term-fast", revision: 1, focused: false, agent_status: "idle" }],
    };
    store.reconcileMachines([{ id: "local", name: "Local", state: "connected", snapshot: withRealFast } as never]);
    expect(store.stableTerminalId("local", "w1:p-fast", "term-fast")).toBeNull();
    expect(store.stableTerminalId("local", "w1:p-fast", "term-restarted")).toBe("term-restarted");

    // Case 2: SSE arrives before HTTP -> real pane already rendered with "term-race".
    store.injectProvisionalTab("local", { workspaceId: "w1", paneId: "w1:p-race", tabId: "w1:t-race" });
    expect(store.stableTerminalId("local", "w1:p-race", "term-race")).toBe("term-race");
    const withRealRace: SessionSnapshot = {
      ...base,
      panes: [...base.panes, { pane_id: "w1:p-race", workspace_id: "w1", tab_id: "w1:t-race", terminal_id: "term-race", revision: 1, focused: false, agent_status: "idle" }],
    };
    store.reconcileMachines([{ id: "local", name: "Local", state: "connected", snapshot: withRealRace } as never]);
    // Must stay "term-race" rather than flipping to null and forcing a detach/re-attach mid-typing.
    expect(store.stableTerminalId("local", "w1:p-race", "term-race")).toBe("term-race");
  });
});
