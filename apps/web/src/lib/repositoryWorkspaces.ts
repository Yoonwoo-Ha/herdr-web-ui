/**
 * Which workspaces a worktree can start from, as the sidebar's row menu and the palette offer New
 * worktree and Open worktree…: a repository's main checkout. herdr marks only a workspace it opened
 * as a worktree. One made on a repository's folder has no `worktree`, and it is where the first
 * worktree starts: each is asked once whether git answers for it, in reads of up to 64 workspaces
 * (GET /api/worktree/inventory, one read at a time), so a PC of hundreds of workspaces is asked a
 * dozen times, not once per workspace (#5570); a PC from before that route is asked one workspace at a
 * time, a few at once. A refusal (4xx) is an answer and is kept; a failure to ask is not, so that
 * workspace keeps what was known of it and is asked again when the set changes (its order is no
 * change) or the PC comes back. The answers are per PC and shared by every reader of that PC (the
 * sidebar, the palette, App), so each asks git once and all offer the same items. They are one
 * herdr's: a snapshot of another reads none of them, and a PC away and back with the same herdr keeps
 * them, so a reconnect asks only what failed.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import type { SessionSnapshot, WorkspaceInfo, WorktreeInventory, WorktreeListing } from "../../../../packages/protocol/protocol.ts";
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { inventoryReads } from "./worktreeBranches.ts";
import { recordWorktreeListing } from "./dialogCache.ts";

const answers = new Map<string, Map<string, boolean>>();
const asking = new Map<string, Promise<void>>();
const rounds = new Map<string, number>();
const listeners = new Set<() => void>();
/** the herdr each PC's answers came from (the snapshot's `herdr_lifetime`): another may give a workspace id to another folder */
const lifetimes = new Map<string, string | undefined>();
/** herdr's connection failing mid-call, which the bridge answers as a 404 (apps/host/platform/http.ts): no refusal, so asked again */
const NOT_ANSWERED = new Set(["closed", "socket_error", "bad_frame", "cancelled"]);
const readers = new Map<string, number>();
const unanswered = new Map<string, { asked: string; ids: Set<string> }>();
/** PCs whose bridge is from before GET /api/worktree/inventory (#2661): asked one workspace at a time, as long as their answers are kept */
const oneByOne = new Set<string>();
/** how many one-workspace questions such a PC is asked at once */
const ONE_BY_ONE_AT_ONCE = 4;
/** how often each PC was away and back with its answers kept: a question from before is asked again, and its failure is no failure now */
const aways = new Map<string, number>();
const NONE: ReadonlySet<string> = new Set();

interface Asker {
  listWorktrees(workspace: string): Promise<unknown>;
  readWorktreeInventory(workspaces: readonly string[]): Promise<WorktreeInventory>;
}

function told(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function answersOf(machineId: string): Map<string, boolean> {
  let known = answers.get(machineId);
  if (!known) answers.set(machineId, known = new Map());
  return known;
}

function answersFrom(machineId: string, lifetime: string | undefined): ReadonlyMap<string, boolean> | undefined {
  return lifetimes.get(machineId) === lifetime ? answers.get(machineId) : undefined;
}

export function worktreesStartHere(machineId: string, workspace: WorkspaceInfo, lifetime: string | undefined): boolean {
  if (workspace.worktree) return !workspace.worktree.is_linked_worktree;
  return answersFrom(machineId, lifetime)?.get(workspace.workspace_id) === true;
}

function dropAnswers(machineId: string): void {
  answers.delete(machineId);
  unanswered.delete(machineId);
  oneByOne.delete(machineId);
  rounds.set(machineId, (rounds.get(machineId) ?? 0) + 1);
}

/** Asks git about the PC's workspaces `ids`, none of them twice at once. */
function ask(machineId: string, ids: readonly string[], api: Asker): void {
  const round = rounds.get(machineId) ?? 0;
  const away = aways.get(machineId) ?? 0;
  const keyOf = (id: string): string => `${machineId}\n${round}\n${away}\n${id}`;
  const fresh = ids.filter((id) => !asking.has(keyOf(id)));
  if (fresh.length === 0) return;
  const current = (): boolean => (rounds.get(machineId) ?? 0) === round;
  const unasked = (left: readonly string[]): void => {
    if (current() && (aways.get(machineId) ?? 0) === away) for (const id of left) unanswered.get(machineId)?.ids.add(id);
  };
  const answered = (id: string, refusal?: unknown): void => {
    if (!current()) return;
    if (refusal === undefined) answersOf(machineId).set(id, true);
    else if (refusal instanceof ApiError && refusal.status < 500 && !NOT_ANSWERED.has(refusal.code ?? "")) answersOf(machineId).set(id, false);
    else unasked([id]);
  };
  const question = (async (): Promise<void> => {
    let left = fresh;
    if (!oneByOne.has(machineId)) {
      for (const read of inventoryReads(fresh)) {
        if (!current()) return;
        let inventory: WorktreeInventory;
        try { inventory = await api.readWorktreeInventory(read); }
        catch (error) {
          if (!routeMissing(error)) { unasked(left); return; }
          if (current()) oneByOne.add(machineId);
          break;
        }
        const entries = new Map(inventory.entries.map((entry) => [entry.workspace_id, entry]));
        for (const id of read) {
          const entry = entries.get(id);
          if (!entry) unasked([id]);
          else if ("listing" in entry) {
            recordWorktreeListing(machineId, id, entry.listing, lifetimes.get(machineId));
            answered(id);
          } else {
            answered(id, new ApiError("worktree/list", entry.error.status, entry.error.message, entry.error.code));
          }
        }
        told();
        left = left.slice(read.length);
      }
      if (!oneByOne.has(machineId)) return;
    }
    const queue = [...left];
    await Promise.all(Array.from({ length: Math.min(ONE_BY_ONE_AT_ONCE, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined && current(); id = queue.shift()) {
        try {
          const listing = await api.listWorktrees(id);
          if (listing && typeof listing === "object" && "worktrees" in listing && "source" in listing) {
            recordWorktreeListing(machineId, id, listing as WorktreeListing, lifetimes.get(machineId));
          }
          answered(id);
        } catch (error) {
          answered(id, error);
        }
        told();
      }
    }));
  })();
  for (const id of fresh) asking.set(keyOf(id), question);
  void question.finally(() => { for (const id of fresh) if (asking.get(keyOf(id)) === question) asking.delete(keyOf(id)); });
}

/**
 * The PC's unmarked workspaces git answered for, asked while the PC is online and offers worktrees
 * to this device (a watching device is refused the listing, #2250; a PC the Herdr app lays out has
 * none). `notCheckout` keeps a later refusal (a folder that stopped being a checkout, #2726).
 */
export function useRepositoryWorkspaces({ machineId, snapshot, online, watching, offered, listWorktrees, readWorktreeInventory }: {
  machineId: string;
  snapshot: SessionSnapshot | null | undefined;
  online: boolean;
  watching: boolean;
  offered: boolean;
  listWorktrees: Asker["listWorktrees"];
  readWorktreeInventory: Asker["readWorktreeInventory"];
}): { repositoryWorkspaces: ReadonlySet<string>; notCheckout: (workspaceId: string) => void } {
  const unmarked = [...new Set((snapshot?.workspaces ?? []).filter((workspace) => !workspace.worktree).map((workspace) => workspace.workspace_id))].sort().join("\n");
  const asked = !online || unmarked === "" || watching || !offered ? null : unmarked;
  const lifetime = snapshot?.herdr_lifetime;
  const shown = useRef(NONE);
  const read = useCallback((): ReadonlySet<string> => {
    const known = answersFrom(machineId, lifetime);
    const next = asked === null || !known ? [] : asked.split("\n").filter((id) => known.get(id) === true);
    if (next.length !== shown.current.size || !next.every((id) => shown.current.has(id))) shown.current = new Set(next);
    return shown.current;
  }, [machineId, asked, lifetime]);
  const repositoryWorkspaces = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    readers.set(machineId, (readers.get(machineId) ?? 0) + 1);
    return () => {
      const left = (readers.get(machineId) ?? 1) - 1;
      if (left > 0) { readers.set(machineId, left); return; }
      readers.delete(machineId);
      lifetimes.delete(machineId);
      dropAnswers(machineId);
    };
  }, [machineId]);
  useEffect(() => {
    if (asked === null) {
      // away with the same herdr: its answers stay, and what failed or was still out is asked again when it is back;
      // else start over
      if (!online && offered && !watching && lifetime !== undefined && lifetimes.get(machineId) === lifetime) {
        aways.set(machineId, (aways.get(machineId) ?? 0) + 1);
        unanswered.delete(machineId);
      } else {
        dropAnswers(machineId);
      }
      told();
      return;
    }
    if (lifetimes.has(machineId) && lifetimes.get(machineId) !== lifetime) dropAnswers(machineId);
    lifetimes.set(machineId, lifetime);
    const known = answersOf(machineId);
    const ids = asked.split("\n");
    const listed = new Set(ids);
    for (const id of [...known.keys()]) if (!listed.has(id)) known.delete(id);
    let record = unanswered.get(machineId);
    if (record?.asked !== asked) unanswered.set(machineId, record = { asked, ids: new Set() });
    const failed = record.ids;
    told();
    ask(machineId, ids.filter((id) => !known.has(id) && !failed.has(id)), { listWorktrees, readWorktreeInventory });
  }, [machineId, asked, lifetime, listWorktrees, readWorktreeInventory]);
  const notCheckout = useCallback((workspaceId: string) => {
    answersOf(machineId).set(workspaceId, false);
    told();
  }, [machineId]);
  return { repositoryWorkspaces, notCheckout };
}
