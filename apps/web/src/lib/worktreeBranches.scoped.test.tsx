import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { SessionSnapshot, WorkspaceInfo, WorktreeListing, WorktreeOpened } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { MachineContext } from "./machineContext.tsx";
import { clearDialogCache, recordWorktreeListing } from "./dialogCache.ts";
import { useWorktreeBranches } from "./useWorktreeBranches.ts";
import type { WorkspaceBranch } from "./worktreeBranches.ts";

function repoWorkspace(id: string, repoKey: string, path: string, linked = false): WorkspaceInfo {
  return {
    workspace_id: id,
    label: id,
    active_tab_id: `${id}:t1`,
    number: 1,
    tab_count: 1,
    pane_count: 1,
    focused: false,
    agent_status: "idle",
    worktree: { repo_key: repoKey, repo_name: repoKey, repo_root: `/${repoKey}`, checkout_path: path, is_linked_worktree: linked },
  };
}

function unmarkedWorkspace(id: string): WorkspaceInfo {
  return {
    workspace_id: id,
    label: id,
    active_tab_id: `${id}:t1`,
    number: 1,
    tab_count: 1,
    pane_count: 1,
    focused: false,
    agent_status: "idle",
    worktree: null,
  };
}

function snap(workspaces: WorkspaceInfo[]): SessionSnapshot {
  return { protocol: 22, version: "test", herdr_lifetime: "life-1", workspaces, tabs: [], panes: [], agents: [], layouts: [] };
}

function listingFor(repoKey: string, entries: Array<{ id: string | null; path: string; branch: string }>): WorktreeListing {
  return {
    source: { repo_key: repoKey, repo_name: repoKey, repo_root: `/${repoKey}`, source_checkout_path: `/${repoKey}`, source_workspace_id: entries[0]?.id ?? null },
    worktrees: entries.map((item) => ({
      path: item.path,
      branch: item.branch,
      label: item.branch,
      is_linked_worktree: item.path !== `/${repoKey}`,
      is_bare: false,
      is_detached: false,
      is_prunable: false,
      open_workspace_id: item.id,
    })),
  };
}

describe("useWorktreeBranches targeted refresh and cache sharing", () => {
  let page: Page;
  let inventoryQueries: string[][] = [];
  let branchesOut: ReadonlyMap<string, WorkspaceBranch> = new Map();
  let rememberOpenedFn: (opened: WorktreeOpened, repoKey?: string) => void = () => {};

  beforeEach(() => {
    clearDialogCache();
    page = openPage("http://ovis.test/");
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    inventoryQueries = [];
    branchesOut = new Map();
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "http://ovis.test/");
      if (url.pathname.endsWith("/worktree/inventory")) {
        const ids = url.searchParams.getAll("workspace_id");
        inventoryQueries.push(ids);
        return Response.json({
          entries: ids.map((id) => {
            if (id === "repo-a-main") return { workspace_id: id, listing: listingFor("repo-a", [{ id: "repo-a-main", path: "/repo-a", branch: "main" }, { id: "repo-a-wt", path: "/repo-a/wt", branch: "feat/a" }]) };
            if (id === "repo-b-main") return { workspace_id: id, listing: listingFor("repo-b", [{ id: "repo-b-main", path: "/repo-b", branch: "develop" }]) };
            return { workspace_id: id, listing: listingFor(id, [{ id, path: `/${id}`, branch: "main" }]) };
          }),
        });
      }
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    clearDialogCache();
    await page.close();
  });

  function Probe({ snapshot, unmarked }: { snapshot: SessionSnapshot; unmarked?: ReadonlySet<string> }) {
    const res = useWorktreeBranches(snapshot, true, false, unmarked);
    branchesOut = res.branches;
    rememberOpenedFn = (repoKey) => res.rememberOpened(repoKey);
    return null;
  }

  const settle = async () => {
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
  };

  it("refreshes only the affected repoKey on worktree open/close instead of re-polling all repos", async () => {
    const initial = snap([
      repoWorkspace("repo-a-main", "repo-a", "/repo-a"),
      repoWorkspace("repo-b-main", "repo-b", "/repo-b"),
    ]);
    await page.render(<MachineContext.Provider value="local"><Probe snapshot={initial} /></MachineContext.Provider>);
    await settle();
    expect(inventoryQueries).toHaveLength(1);
    expect([...inventoryQueries[0]!].sort()).toEqual(["repo-a-main", "repo-b-main"]);
    expect(branchesOut.get("repo-a-main")?.branch).toBe("main");
    expect(branchesOut.get("repo-b-main")?.branch).toBe("develop");

    // Open a new worktree in repo-a only: repo-b must NOT be re-polled.
    const afterOpen = snap([
      repoWorkspace("repo-a-main", "repo-a", "/repo-a"),
      repoWorkspace("repo-a-wt", "repo-a", "/repo-a/wt", true),
      repoWorkspace("repo-b-main", "repo-b", "/repo-b"),
    ]);
    await act(async () => {
      rememberOpenedFn({ workspace_id: "repo-a-wt", pane_id: "p-wt", already_open: false, path: "/repo-a/wt", branch: "feat/a" }, "repo-a");
    });
    await page.render(<MachineContext.Provider value="local"><Probe snapshot={afterOpen} /></MachineContext.Provider>);
    await settle();

    // Every query after initial poll should only touch repo-a-main, never repo-b-main.
    const followUps = inventoryQueries.slice(1);
    expect(followUps.length).toBeGreaterThanOrEqual(1);
    for (const ids of followUps) {
      expect(ids).toEqual(["repo-a-main"]);
    }
    expect(branchesOut.get("repo-a-wt")?.branch).toBe("feat/a");
    expect(branchesOut.get("repo-b-main")?.branch).toBe("develop");
  });

  it("reuses WorktreeListing already cached by useRepositoryWorkspaces without double-polling unmarked workspaces", async () => {
    const u1 = unmarkedWorkspace("plain-1");
    recordWorktreeListing("local", "plain-1", listingFor("plain-repo", [{ id: null, path: "/plain-repo", branch: "feature/cached" }]), "life-1");

    await page.render(<MachineContext.Provider value="local"><Probe snapshot={snap([u1])} unmarked={new Set(["plain-1"])} /></MachineContext.Provider>);
    await settle();

    // Reused directly from dialogCache -> zero inventory HTTP calls!
    expect(inventoryQueries).toHaveLength(0);
    expect(branchesOut.get("plain-1")?.branch).toBe("feature/cached");
  });
});
