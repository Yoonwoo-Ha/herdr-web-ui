import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { AgentKind, SlashCommand, WorktreeListing } from "../../../../packages/protocol/protocol.ts";
import {
  clearDialogCache,
  fetchAgentCommandsCached,
  fetchAgentKindsCached,
  fetchHomeDirCached,
  fetchWorktreeListingCached,
  invalidateAgentKinds,
  invalidateWorktreeListing,
  peekAgentCommands,
  peekAgentKinds,
  peekHomeDir,
  peekWorktreeListing,
  prefetchAgentKinds,
  recordWorktreeListing,
} from "./dialogCache.ts";

const listing = (repoKey: string, workspaceId: string): WorktreeListing => ({
  source: { repo_key: repoKey, repo_name: repoKey, repo_root: `/${repoKey}`, source_checkout_path: `/${repoKey}`, source_workspace_id: workspaceId },
  worktrees: [
    { path: `/${repoKey}`, branch: "main", label: repoKey, is_linked_worktree: false, is_bare: false, is_detached: false, is_prunable: false, open_workspace_id: workspaceId },
  ],
});

describe("dialogCache", () => {
  beforeEach(() => clearDialogCache());
  afterEach(() => clearDialogCache());

  it("caches agent kinds per machine, dedupes in-flight prefetches, and supports invalidation", async () => {
    let calls = 0;
    let resolveFetch!: (value: AgentKind[]) => void;
    const fetcher = () => {
      calls += 1;
      return new Promise<AgentKind[]>((resolve) => { resolveFetch = resolve; });
    };

    prefetchAgentKinds("local", fetcher);
    const second = fetchAgentKindsCached("local", fetcher);
    expect(calls).toBe(1);
    resolveFetch([{ kind: "codex", label: "Codex", installed: true }]);
    expect(await second).toEqual([{ kind: "codex", label: "Codex", installed: true }]);
    expect(peekAgentKinds("local")).toEqual([{ kind: "codex", label: "Codex", installed: true }]);
    expect(peekAgentKinds("remote")).toBeNull();

    // Cached hit within freshMs avoids another network call.
    const third = await fetchAgentKindsCached("local", fetcher);
    expect(calls).toBe(1);
    expect(third).toHaveLength(1);

    invalidateAgentKinds("local");
    expect(peekAgentKinds("local")).toBeNull();
  });

  it("caches home dir and agent commands per (machine, agent, cwd)", async () => {
    let homeCalls = 0;
    const home = await fetchHomeDirCached("local", async () => { homeCalls += 1; return { home: "/home/dev" }; });
    expect(home).toBe("/home/dev");
    expect(peekHomeDir("local")).toBe("/home/dev");
    expect(await fetchHomeDirCached("local", async () => { homeCalls += 1; return { home: "/other" }; })).toBe("/home/dev");
    expect(homeCalls).toBe(1);

    const cmds: SlashCommand[] = [{ name: "review", description: "Review", source: "skill" }];
    const fetched = await fetchAgentCommandsCached("local", "claude", "/repo", async () => cmds);
    expect(fetched).toEqual(cmds);
    expect(peekAgentCommands("local", "claude", "/repo")).toEqual(cmds);
    expect(peekAgentCommands("local", "claude", "/other")).toBeNull();
  });

  it("shares WorktreeListing by workspaceId and repoKey and scopes invalidation to one repo", async () => {
    const repoA = listing("repo-a", "wa");
    const repoB = listing("repo-b", "wb");
    recordWorktreeListing("local", "wa", repoA, "life-1");
    recordWorktreeListing("local", "wb", repoB, "life-1");

    expect(peekWorktreeListing("local", "wa", { lifetime: "life-1" })).toEqual(repoA);
    expect(peekWorktreeListing("local", "wa-child", { repoKey: "repo-a", lifetime: "life-1" })).toEqual(repoA);
    // Different herdr lifetime does not return stale listing.
    expect(peekWorktreeListing("local", "wa", { lifetime: "life-2" })).toBeNull();

    // Scoped invalidation of repo-a leaves repo-b warm!
    invalidateWorktreeListing("local", { repoKey: "repo-a" });
    expect(peekWorktreeListing("local", "wa", { repoKey: "repo-a" })).toBeNull();
    expect(peekWorktreeListing("local", "wb", { repoKey: "repo-b" })).toEqual(repoB);

    let listCalls = 0;
    const reused = await fetchWorktreeListingCached("local", "wb", async () => { listCalls += 1; return repoB; }, { repoKey: "repo-b" });
    expect(reused).toEqual(repoB);
    expect(listCalls).toBe(0);
  });
});
