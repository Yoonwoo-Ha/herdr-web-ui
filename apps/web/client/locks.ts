import { useSyncExternalStore } from "react";
import { panesIn } from "../../../packages/wire/shape.ts";
import type { Change, LockChange, Pane, Pin } from "../../../packages/wire/v1.ts";
import { guardWith } from "./layout.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { ownOf, paneOf, pcOf, pinsIn, tabsOf, todays, workspacesOf } from "./pcs.ts";
import { refused } from "./refused.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

/**
 * An agent that somebody locked is closed from nowhere in Ovis, on no device. herdr itself or a script still can. The PC
 * on which it runs keeps that, tells everybody and refuses by itself, whichever way they came there (server/locks.ts).
 */
let pcs: readonly PcView[] = [];
/** What was locked or unlocked here, by address and pane, until its PC tells the same; and no longer than that takes, as somebody else may change it back. */
const settled = new Map<string, boolean>(), SETTLES_MS = 10_000, ASKS_MS = 15_000;
const changed = new Set<() => void>();
let times = 0;
function settle(key: string, on: boolean | undefined): void { if (on === undefined) settled.delete(key); else settled.set(key, on); times += 1; for (const tell of changed) tell(); }
/** Whoever draws a lock draws it anew once one was pressed here. */
export const useLocks = (): number => useSyncExternalStore((tell) => { changed.add(tell); return () => { changed.delete(tell); }; }, () => times);
const keyOf = (pc: PcView, pane: Pane): string => `${pc.address}|${pane.id}`;
export const followLocks = (now: readonly PcView[]): void => { pcs = now; };

export function isLocked(pc: PcView, pane: Pane): boolean {
  const key = keyOf(pc, pane), told = keepsLocks(pc) ? pane.locked === true : oldLock(pc, pane) !== undefined;
  if (settled.get(key) === told) settled.delete(key);
  return settled.get(key) ?? told;
}
/** Whether that PC keeps locks. An older one would end the agent all the same. */
export const keepsLocks = (pc: PcView): boolean => pcOf(pc)?.locks === true;
/** The pin of an agent that such an older one tells to be locked, as it is by today's Ovis: that keeps it with the settings. */
const oldLock = (pc: PcView, pane: Pane): Pin | undefined => pinsIn(pcs).find(({ on, kind, id, locked }) => locked && (on === pc || (pc.twin === true && on.server === pc.server)) && kind === "pane" && id === todays(pane));
async function letGo(on: PcView, pane: Pane, { pc, id }: Pin, isLast: () => boolean): Promise<string | null> {
  const key = `${pc ?? "local"}:${id}`, part = await import("./shared-edit.ts").catch(() => null), now = pcs.find(({ address }) => address === on.address);
  // it was locked again meanwhile
  if (!isLast()) return null;
  // it was updated meanwhile, and keeps the lock itself
  if (now && keepsLocks(now)) return ask(on, pane, false);
  return part === null ? t.notDone : part.editShared(ownOf(pcs), ["agentLocks", "lockedAgents"], ({ lockedAgents: all }) => Array.isArray(all) && all.includes(key) ? { lockedAgents: all.filter((one) => one !== key) } : null);
}

/** The locked agent that would end with one of these changes at the PC there. */
export function lockedBy(address: string, ...changes: readonly Change[]): Pane | undefined {
  const pc = pcs.find((one) => one.address === address);
  if (!pc) return undefined;
  const spaces = workspacesOf(pc), ends = changes.flatMap((what) => what.do === "close" ? [what.pane] : what.do === "close_tab" ? spaces.flatMap((one) => tabsOf(pc, one)).filter(({ id }) => id === what.tab).flatMap(({ shape }) => panesIn(shape))
    : what.do === "close_workspace" || what.do === "delete_worktree" ? spaces.find(({ id }) => id === what.workspace)?.panes ?? [] : []);
  return ends.flatMap((id) => paneOf(pc, id) ?? []).find((pane) => isLocked(pc, pane));
}
guardWith((address, wanted) => { const locked = lockedBy(address, wanted); return locked ? t.isLocked(locked.title) : null; });

/** How often each was asked for. */
const asked = new Map<string, number>();
/** Locks an agent for everybody, or lets go of it. Why that was not done, or null. */
export async function lock(pc: PcView, pane: Pane, on: boolean): Promise<string | null> {
  const key = keyOf(pc, pane), mine = (asked.get(key) ?? 0) + 1, old = on || keepsLocks(pc) ? undefined : oldLock(pc, pane);
  asked.set(key, mine);
  settle(key, on);
  const isLast = (): boolean => asked.get(key) === mine;
  /** Unless it was asked for again since. */
  const over = (): void => { if (isLast()) settle(key, undefined); };
  const why = await (old ? letGo(pc, pane, old, isLast) : ask(pc, pane, on));
  if (why !== null) over(); else setTimeout(over, SETTLES_MS);
  return why;
}
async function ask(pc: PcView, pane: Pane, on: boolean): Promise<string | null> {
  try {
    const answer = await fetch(`${pc.address}/v1/lock`, { method: "POST", body: JSON.stringify({ pane: pane.id, on } satisfies LockChange), signal: within(ASKS_MS) });
    return answer.ok ? null : `${t.notDone} ${(await refused(await answer.json())).message}`;
  } catch { return t.maybeDone; }
}
