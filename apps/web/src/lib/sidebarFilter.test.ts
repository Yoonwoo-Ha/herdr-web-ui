import { describe, expect, it } from "bun:test";

import type { HerdrPane, SessionSnapshot, TabInfo, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { translate, type Translate } from "./i18n.ts";
import { filterSuggestions, paneLabels, sidebarFilter } from "./sidebarFilter.ts";

const t: Translate = (key, vars) => translate("en", key, vars);

const worktree = (linked: boolean): WorkspaceInfo["worktree"] =>
  ({ is_linked_worktree: linked, repo_key: "r", repo_name: "r", checkout_path: "/repo" }) as WorkspaceInfo["worktree"];

const workspace = (id: string, label = id, tree: WorkspaceInfo["worktree"] = null): WorkspaceInfo => ({
  workspace_id: id,
  label,
  active_tab_id: `${id}:t1`,
  number: 1,
  tab_count: 1,
  pane_count: 1,
  focused: false,
  agent_status: "idle",
  worktree: tree,
});

const tab = (workspaceId: string, id: string, label: string, number: number): TabInfo => ({
  tab_id: id,
  workspace_id: workspaceId,
  label,
  number,
  pane_count: 1,
  focused: false,
  agent_status: "idle",
});

const pane = (workspaceId: string, tabId: string, id: string, patch: Partial<HerdrPane> = {}): HerdrPane => ({
  pane_id: id,
  workspace_id: workspaceId,
  tab_id: tabId,
  terminal_id: `${id}:term`,
  revision: 1,
  focused: false,
  agent_status: "idle",
  ...patch,
});

function demoSnapshot(): SessionSnapshot {
  const api = { ...workspace("api", "checkout-api"), tab_count: 2, pane_count: 2 };
  const ops = workspace("ops", "sandbox");
  const root = workspace("root", "repo", worktree(false));
  const child = { ...workspace("child", "feat-branch", worktree(true)), tab_count: 2, pane_count: 2 };
  return {
    protocol: 22,
    version: "test",
    workspaces: [api, ops, root, child],
    layouts: [],
    agents: [],
    tabs: [
      tab("api", "api:t1", "1", 1),
      tab("api", "api:t2", "release", 2),
      tab("ops", "ops:t1", "ops-shell", 1),
      tab("root", "root:t1", "1", 1),
      tab("child", "child:t1", "1", 1),
      tab("child", "child:t2", "2", 2),
    ],
    panes: [
      pane("api", "api:t1", "api:claude", { agent: "claude", label: "Idempotent payments", cwd: "/work/secret-api" }),
      pane("api", "api:t2", "api:shell", { label: "Tag v1.4.0", cwd: "/work/secret-release" }),
      pane("api", "api:t1", "api:dag", { label: "DAG · session", terminal_title: "OmO DAG", agent_status: "idle" }),
      pane("ops", "ops:t1", "ops:shell", { label: "Deploy scripts", title: "bash", cwd: "/work/ops" }),
      pane("root", "root:t1", "root:claude", { agent: "claude", title: "Root agent" }),
      pane("child", "child:t1", "child:claude", { agent: "codex", title: "Child agent" }),
      pane("child", "child:t2", "child:shell", { title: "child-sh", cwd: "/work/child" }),
    ],
  };
}

describe("sidebarFilter", () => {
  it("extracts shown title and tab name for a non-agent shell pane (#5438)", () => {
    const workspaceTabs = [tab("api", "api:t1", "1", 1), tab("api", "api:t2", "release", 2)];
    const shell = pane("api", "api:t2", "api:shell", { label: "Tag v1.4.0", cwd: "/work/hidden-dir" });
    expect(paneLabels(shell, undefined, workspaceTabs, t)).toEqual(["Tag v1.4.0", "release"]);

    const numberedTabs = [tab("child", "child:t1", "1", 1), tab("child", "child:t2", "2", 2)];
    const numberedShell = pane("child", "child:t2", "child:shell", { title: "child-sh" });
    expect(paneLabels(numberedShell, undefined, numberedTabs, t)).toEqual(["child-sh", "Tab 2"]);

    const singleDefaultTab = [tab("solo", "solo:t1", "1", 1)];
    const untitled = pane("solo", "solo:t1", "solo:p1");
    expect(paneLabels(untitled, undefined, singleDefaultTab, t)).toEqual([]);
  });

  it("matches sibling shell rows by title and tab name when the workspace tree is on, while excluding shell-only workspaces and tree-off mode (#5438)", () => {
    const machines = [{ id: "local", name: "Desk", snapshot: demoSnapshot() }];
    const selection = { machineId: "local", paneId: "ops:shell" };

    // Tree off (default): shell rows are not shown on their own, so neither title nor tab name matches.
    const offTitle = sidebarFilter("Tag v1.4.0", machines, selection, t);
    expect(offTitle.matches).toBe(0);
    expect([...offTitle.machines.get("local")!.matchedPanes]).toEqual([]);

    const offTab = sidebarFilter("release", machines, selection, t);
    expect(offTab.matches).toBe(0);
    expect([...offTab.machines.get("local")!.matchedPanes]).toEqual([]);

    // Tree on: sibling shell rows in workspaces with agents match by title, custom tab name, and numbered tab name.
    const byTitle = sidebarFilter("Tag v1.4.0", machines, selection, t, new Map(), new Set(), true);
    expect(byTitle.matches).toBe(1);
    const localByTitle = byTitle.machines.get("local")!;
    expect([...localByTitle.matchedPanes]).toEqual(["api:shell"]);
    expect([...localByTitle.panes].sort()).toEqual(["api:shell", "ops:shell"]);
    expect([...localByTitle.revealedWorkspaces]).toEqual(["api"]);
    expect([...localByTitle.matchedWorkspaces]).toEqual([]);

    const byTab = sidebarFilter("release", machines, selection, t, new Map(), new Set(), true);
    expect(byTab.matches).toBe(1);
    expect([...byTab.machines.get("local")!.matchedPanes]).toEqual(["api:shell"]);

    // Linked worktree sibling shell reveals its worktree and keeps the repo head in the tree.
    const nestedByTab = sidebarFilter("Tab 2", machines, selection, t, new Map(), new Set(), true);
    expect(nestedByTab.matches).toBe(1);
    const localNested = nestedByTab.machines.get("local")!;
    expect([...localNested.matchedPanes]).toEqual(["child:shell"]);
    expect([...localNested.revealedWorkspaces]).toEqual(["child"]);
    expect(localNested.workspaces.has("child")).toBe(true);
    expect(localNested.workspaces.has("root")).toBe(true);

    // Shell-only workspace has no child row of its own even with the tree on: its shell title/tab stay unsearched.
    expect(sidebarFilter("Deploy scripts", machines, selection, t, new Map(), new Set(), true).matches).toBe(0);
    expect(sidebarFilter("ops-shell", machines, selection, t, new Map(), new Set(), true).matches).toBe(0);
    const byWorkspace = sidebarFilter("sandbox", machines, selection, t, new Map(), new Set(), true);
    expect(byWorkspace.matches).toBe(1);
    expect([...byWorkspace.machines.get("local")!.matchedWorkspaces]).toEqual(["ops"]);
    expect([...byWorkspace.machines.get("local")!.matchedPanes]).toEqual(["ops:shell"]);

    // DAG viewer panes and hidden working directories/pane ids stay excluded even with the tree on.
    expect(sidebarFilter("DAG · session", machines, selection, t, new Map(), new Set(), true).matches).toBe(0);
    expect(sidebarFilter("secret-release", machines, selection, t, new Map(), new Set(), true).matches).toBe(0);
    expect(sidebarFilter("api:shell", machines, selection, t, new Map(), new Set(), true).matches).toBe(0);
  });

  it("includes shown tree shell titles in filterSuggestions only when the workspace tree is on (#5438)", () => {
    const machines = [{ id: "local", name: "Desk", snapshot: demoSnapshot() }];

    const off = filterSuggestions(machines, new Map(), new Set(), false);
    expect(off).toContain("Idempotent payments");
    expect(off).not.toContain("Tag v1.4.0");
    expect(off).not.toContain("child-sh");
    expect(off).not.toContain("Deploy scripts");

    const on = filterSuggestions(machines, new Map(), new Set(), true);
    expect(on).toContain("Idempotent payments");
    expect(on).toContain("Tag v1.4.0");
    expect(on).toContain("child-sh");
    expect(on).not.toContain("Deploy scripts");
    expect(on).not.toContain("DAG · session");
  });

  it("matches and suggests learned first-message titles and custom single-pane tab names", () => {
    const snap = demoSnapshot();
    snap.tabs.push(tab("api", "api:t3", "3", 3), tab("api", "api:t4", "triage", 4));
    snap.panes.push(
      pane("api", "api:t1", "api:agy", { agent: "agy", title: "agy", terminal_title: "agy", cwd: "/work/api" }),
      pane("api", "api:t1", "api:agy2", { agent: "agy", title: "cd '/work/api' && agy --conversation ", terminal_title: "cd '/work/api' && agy --conversation ", cwd: "/work/api" }),
      pane("api", "api:t3", "api:gemini", { agent: "gemini", title: "\u25c7  Ready (api)", terminal_title: "\u25c7  Ready (api)", cwd: "/work/api" }),
      pane("api", "api:t4", "api:renamed", { agent: "agy", title: "agy", terminal_title: "agy", cwd: "/work/api" }),
    );
    const machines = [{ id: "local", name: "Desk", snapshot: snap }];
    const selection = { machineId: "local", paneId: "ops:shell" };
    const tabLabels = {
      "api:agy|api:agy:term": "Inspect auth middleware\u2026",
      "api:agy2|api:agy2:term": "Refactor billing flow\u2026",
      "api:gemini|api:gemini:term": "Audit Gemini prompt\u2026",
      "api:claude|api:claude:term": "Ignored for manual label",
    };

    const byLearned = sidebarFilter("Inspect auth", machines, selection, t, new Map(), new Set(), true, tabLabels);
    expect(byLearned.matches).toBe(1);
    expect([...byLearned.machines.get("local")!.matchedPanes]).toEqual(["api:agy"]);

    const byCommandLearned = sidebarFilter("Refactor billing", machines, selection, t, new Map(), new Set(), true, tabLabels);
    expect(byCommandLearned.matches).toBe(1);
    expect([...byCommandLearned.machines.get("local")!.matchedPanes]).toEqual(["api:agy2"]);

    const byGeminiLearned = sidebarFilter("Audit Gemini", machines, selection, t, new Map(), new Set(), true, tabLabels);
    expect(byGeminiLearned.matches).toBe(1);
    expect([...byGeminiLearned.machines.get("local")!.matchedPanes]).toEqual(["api:gemini"]);

    // Agent kind remains searchable alongside the learned title.
    const byKind = sidebarFilter("agy", machines, selection, t, new Map(), new Set(), true, tabLabels);
    expect([...byKind.machines.get("local")!.matchedPanes].sort()).toEqual(["api:agy", "api:agy2", "api:renamed"]);

    // Manual pane label is never overridden by learned labels.
    expect(sidebarFilter("Ignored for manual label", machines, selection, t, new Map(), new Set(), true, tabLabels).matches).toBe(0);

    const suggestions = filterSuggestions(machines, new Map(), new Set(), true, tabLabels);
    expect(suggestions).toContain("Inspect auth middleware\u2026");
    expect(suggestions).toContain("Refactor billing flow\u2026");
    expect(suggestions).toContain("Audit Gemini prompt\u2026");
    expect(suggestions).toContain("triage");
    expect(suggestions).not.toContain("cd '/work/api' && agy --conversation ");
  });
});
