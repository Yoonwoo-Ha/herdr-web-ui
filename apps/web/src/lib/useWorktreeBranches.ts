import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionSnapshot, WorkspaceInfo, WorktreeListing, WorktreeOpened } from "../../../../packages/protocol/protocol.ts";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { useMachineApi, useMachineId } from "./machineContext.tsx";
import { publishBranches } from "./paneBranch.ts";
import { usePageVisible } from "./visibility.ts";
import { inventoryReads, normalizeCheckoutPath, WorkspaceBranchCache, worktreeRepositories, worktreeWorkspaceSignature, type WorkspaceBranch, type WorktreeRepository } from "./worktreeBranches.ts";
import { invalidateWorktreeListing, peekWorktreeListing, recordWorktreeListing } from "./dialogCache.ts";

const BRANCH_POLL_MS = 30_000;
const NONE: ReadonlySet<string> = new Set();

function repoSignatures(workspaces: readonly WorkspaceInfo[]): Map<string, string> {
  const byRepo = new Map<string, Array<[string, string]>>();
  for (const workspace of workspaces) {
    if (!workspace.worktree) continue;
    const key = workspace.worktree.repo_key;
    let list = byRepo.get(key);
    if (!list) byRepo.set(key, list = []);
    list.push([workspace.workspace_id, normalizeCheckoutPath(workspace.worktree.checkout_path)]);
  }
  const result = new Map<string, string>();
  for (const [repoKey, items] of byRepo) {
    items.sort(([a], [b]) => a.localeCompare(b));
    result.set(repoKey, JSON.stringify(items));
  }
  return result;
}

/** `unmarked`: git workspaces herdr has not marked as a repository's (no `worktree`), read one by one. */
/** `watching`: this device may only watch, and the PC refuses it the listing (#2250): nothing is asked. */
export function useWorktreeBranches(snapshot: SessionSnapshot | null, online: boolean, roster = false, unmarked: ReadonlySet<string> = NONE, watching = false, onNotCheckout?: (workspaceId: string) => void): {
  branches: ReadonlyMap<string, WorkspaceBranch>;
  rememberOpened(opened: WorktreeOpened, repoKey?: string): void;
} {
  const machineId = useMachineId();
  const { listWorktrees, readWorktreeInventory } = useMachineApi();
  const visible = usePageVisible();
  // `refused`: the PC answered that this device may only watch (#2250): it is not asked again until the
  // device's role changes, which starts over (a device signed in to drive reads branches again).
  // `oneByOne`: the PC's bridge is from before GET /api/worktree/inventory, so each workspace is asked alone (#2661).
  const owner = useMemo(() => ({
    cache: new WorkspaceBranchCache(),
    pending: null as Promise<void> | null,
    refused: watching,
    oneByOne: false,
    turn: 0,
    polledRepos: new Map<string, string>(),
    polledUnmarked: new Set<string>(),
    dirtyRepos: new Set<string>(),
    fullPollNeeded: true,
  }), [machineId, watching]);
  const [published, publish] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const workspaces = snapshot?.workspaces ?? [];
  const lifetime = snapshot?.herdr_lifetime;
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const signature = worktreeWorkspaceSignature(workspaces);
  const unmarkedKey = [...unmarked].sort().join("\n");

  useEffect(() => {
    owner.cache.reconcile(workspaces);
    const repositories = worktreeRepositories(workspaces);
    const unmarkedIds = unmarkedKey === "" ? [] : unmarkedKey.split("\n");
    if (!online || !visible || owner.refused || (repositories.length === 0 && unmarkedIds.length === 0)) {
      if (!visible) owner.fullPollNeeded = true;
      if (!online || owner.refused) {
        owner.cache.invalidate();
        owner.polledRepos.clear();
        owner.polledUnmarked.clear();
        owner.dirtyRepos.clear();
        owner.fullPollNeeded = true;
      }
      if (!online) owner.oneByOne = false;
      return;
    }

    const perRepo = repoSignatures(workspaces);
    for (const repoKey of [...owner.polledRepos.keys()]) {
      if (!perRepo.has(repoKey)) {
        owner.polledRepos.delete(repoKey);
        owner.dirtyRepos.delete(repoKey);
      }
    }
    const liveUnmarked = new Set(unmarkedIds);
    for (const id of [...owner.polledUnmarked]) {
      if (!liveUnmarked.has(id)) owner.polledUnmarked.delete(id);
    }

    // Seed any newly discovered unmarked workspaces from the shared WorktreeListing cache
    // (already scanned by useRepositoryWorkspaces) so we never double-poll them.
    let seededChanged = false;
    const generationNow = owner.cache.generation;
    const neededUnmarked: string[] = [];
    for (const id of unmarkedIds) {
      if (owner.polledUnmarked.has(id)) continue;
      const cached = peekWorktreeListing(machineId, id, { lifetime, maxAgeMs: BRANCH_POLL_MS });
      if (cached) {
        seededChanged = owner.cache.applyUnmarked(id, cached, generationNow) || seededChanged;
        owner.polledUnmarked.add(id);
      } else {
        neededUnmarked.push(id);
      }
    }
    if (seededChanged) publish((value) => value + 1);

    // Only poll repos that are new, changed, or explicitly marked dirty for targeted refresh.
    const neededRepos: WorktreeRepository[] = owner.fullPollNeeded
      ? repositories
      : repositories.filter((repo) =>
          owner.dirtyRepos.has(repo.repoKey) || owner.polledRepos.get(repo.repoKey) !== perRepo.get(repo.repoKey),
        );

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll(targetRepos: readonly WorktreeRepository[], targetUnmarked: readonly string[]): Promise<void> {
      if (owner.pending) await owner.pending;
      if (stopped || owner.refused) return;
      if (targetRepos.length === 0 && targetUnmarked.length === 0) {
        timer = setTimeout(() => void poll(repositories, unmarkedIds), BRANCH_POLL_MS);
        return;
      }
      const generation = owner.cache.generation;
      const cycle = (async () => {
        let changed = false;
        const answered = new Map<string, WorktreeListing | ApiError>();
        let unanswered = false;
        const asked = [...targetRepos.map((repository) => repository.workspaceId), ...targetUnmarked];
        const start = owner.turn++ % asked.length;
        for (const read of owner.oneByOne ? [] : inventoryReads([...asked.slice(start), ...asked.slice(0, start)])) {
          if (stopped || owner.refused || generation !== owner.cache.generation) return;
          try {
            const inventory = await readWorktreeInventory(read);
            for (const entry of inventory.entries) {
              if ("listing" in entry) {
                recordWorktreeListing(machineId, entry.workspace_id, entry.listing, lifetime);
                answered.set(entry.workspace_id, entry.listing);
              } else {
                answered.set(entry.workspace_id, new ApiError("worktree/list", entry.error.status, entry.error.message, entry.error.code));
              }
            }
          } catch (error) {
            if (routeMissing(error)) { if (!stopped) owner.oneByOne = true; break; }
            if (error instanceof ApiError && error.code === "read_only") { owner.refused = true; return; }
            unanswered = true;
            break;
          }
        }
        const listingOf = async (workspaceId: string): Promise<WorktreeListing | null> => {
          const answer = answered.get(workspaceId);
          if (answer instanceof ApiError) throw answer;
          if (answer) return answer;
          if (unanswered) return null;
          const fetched = await listWorktrees(workspaceId);
          recordWorktreeListing(machineId, workspaceId, fetched, lifetime);
          return fetched;
        };
        for (const repository of targetRepos) {
          if (stopped || owner.refused || generation !== owner.cache.generation) break;
          try {
            const listing = await listingOf(repository.workspaceId);
            if (listing && !stopped) {
              changed = owner.cache.applyListing(repository.repoKey, listing, generation) || changed;
              const sig = perRepo.get(repository.repoKey);
              if (sig !== undefined) owner.polledRepos.set(repository.repoKey, sig);
              owner.dirtyRepos.delete(repository.repoKey);
            }
          } catch (error) {
            if (error instanceof ApiError && error.code === "read_only") owner.refused = true;
          }
        }
        for (const workspaceId of targetUnmarked) {
          if (stopped || owner.refused || generation !== owner.cache.generation) break;
          try {
            const listing = await listingOf(workspaceId);
            if (listing && !stopped) {
              changed = owner.cache.applyUnmarked(workspaceId, listing, generation) || changed;
              owner.polledUnmarked.add(workspaceId);
            }
          } catch (error) {
            if (error instanceof ApiError && error.code === "read_only") { owner.refused = true; break; }
            // a refusal (4xx) says it is no checkout now; a failure to ask keeps the last known branch
            if (!stopped && error instanceof ApiError && error.status < 500) {
              changed = owner.cache.forgetUnmarked(workspaceId, generation) || changed;
              // only this cycle's git refusal says so: herdr's dropped connections are 404s too (apps/host/platform/http.ts)
              if (generation === owner.cache.generation && error.code === "not_git_worktree") onNotCheckout?.(workspaceId);
            }
          }
        }
        if (!stopped && !unanswered && generation === owner.cache.generation) owner.fullPollNeeded = false;
        if (!stopped && changed) publish((value) => value + 1);
      })();
      owner.pending = cycle;
      await cycle;
      if (owner.pending === cycle) owner.pending = null;
      if (!stopped && !owner.refused) timer = setTimeout(() => void poll(repositories, unmarkedIds), BRANCH_POLL_MS);
    }

    void poll(neededRepos, neededUnmarked);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [owner, machineId, lifetime, listWorktrees, readWorktreeInventory, signature, unmarkedKey, online, visible, refresh, onNotCheckout]);

  const rememberOpened = useCallback((opened: WorktreeOpened, repoKeyHint?: string): void => {
    owner.cache.rememberOpened(opened);
    const repoKey = repoKeyHint
      ?? workspacesRef.current.find((workspace) => workspace.workspace_id === opened.workspace_id)?.worktree?.repo_key
      ?? peekWorktreeListing(machineId, opened.workspace_id)?.source?.repo_key;
    invalidateWorktreeListing(machineId, { workspaceId: opened.workspace_id, repoKey });
    if (repoKey) {
      owner.dirtyRepos.add(repoKey);
    } else {
      owner.fullPollNeeded = true;
    }
    publish((value) => value + 1);
    setRefresh((value) => value + 1);
  }, [owner, machineId]);

  const branches = useMemo(() => owner.cache.branchesFor(workspaces, unmarked), [owner, workspaces, unmarked, published]);
  useEffect(() => { if (roster) publishBranches(machineId, branches); }, [roster, machineId, branches]);
  useEffect(() => roster ? () => publishBranches(machineId, null) : undefined, [roster, machineId]);

  return { branches, rememberOpened };
}
