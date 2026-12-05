import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import type { WorkspaceInfo, WorktreeListing } from "../../shared/protocol.ts";
import { WorkspaceBranchCache } from "./worktreeBranches.ts";

test("inventory preserves named branches and publishes null for omitted branches in the same checkout set (#1156)", () => {
  const entryKind = fc.constantFrom("named", "omitted-detached", "omitted-unknown");
  fc.assert(fc.property(fc.array(entryKind, { maxLength: 20 }), (otherKinds) => {
    const kinds = ["omitted-unknown", ...otherKinds];
    const workspaces: WorkspaceInfo[] = kinds.map((_, index) => ({
      workspace_id: `w${index}`, active_tab_id: `w${index}:t1`, label: `Workspace ${index}`, number: index + 1,
      tab_count: 1, pane_count: 1, focused: false, agent_status: "idle",
      worktree: { checkout_path: `/repo/w${index}`, is_linked_worktree: true, repo_key: "repo", repo_name: "repo", repo_root: "/repo" },
    }));
    const cache = new WorkspaceBranchCache();
    cache.reconcile(workspaces);
    const wire = {
      source: { repo_key: "repo", repo_name: "repo", repo_root: "/repo", source_checkout_path: "/repo", source_workspace_id: "root" },
      worktrees: kinds.map((kind, index) => ({
        open_workspace_id: `w${index}`, path: `/repo/w${index}`, label: `Checkout ${index}`,
        is_linked_worktree: true, is_bare: false, is_detached: kind === "omitted-detached", is_prunable: false,
        ...(kind === "named" ? { branch: `feature/${index}` } : {}),
      })).reverse(),
    };
    const inventory: WorktreeListing = JSON.parse(JSON.stringify(wire));
    expect(cache.applyListing("repo", inventory, cache.generation)).toBe(true);
    expect([...cache.branchesFor(workspaces)]).toEqual(kinds.map((kind, index) => [`w${index}`, {
      checkoutPath: `/repo/w${index}`, branch: kind === "named" ? `feature/${index}` : null,
      isDetached: kind === "omitted-detached",
    }]));
  }));
});
