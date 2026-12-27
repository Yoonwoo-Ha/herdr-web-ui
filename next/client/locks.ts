import { panesIn } from "../protocol/shape.ts";
import type { Change, Pane, Pin } from "../protocol/v1.ts";
import { guardWith } from "./layout.ts";
import type { PcView } from "./pc.ts";
import { paneOf, pinsIn, tabsOf, todays, workspacesOf } from "./pcs.ts";
import { editShared } from "./shared-edit.ts";
import { t } from "./words.ts";

/**
 * A pinned agent that somebody locked is closed from nowhere in Ovis, on no device (apps/web/src/lib/paneLocks.ts). herdr
 * itself or a script still can. The PC of the page keeps the locks of its own agents, tells them with its pins and refuses
 * by itself; one of another PC has none, as whoever opens that one by itself would end it all the same.
 */
let pcs: readonly PcView[] = [];
/** What is locked or unlocked here, by its pin, from the press on until the pins tell the same; and no longer than that takes, as somebody else may change it back. */
const settled = new Map<string, boolean>(), SETTLES_MS = 10_000;
/** How often each was asked for. */
const asked = new Map<string, number>();
const keyOf = ({ pc, id }: Pin): string => `${pc ?? "local"}:${id}`;
export function followLocks(now: readonly PcView[]): void {
  pcs = now;
  for (const pin of pinsIn(pcs)) if (pin.kind === "pane" && settled.get(keyOf(pin)) === (pin.locked === true)) settled.delete(keyOf(pin));
}

/** The pin with its lock as it is from the press on. */
export const asSettled = <P extends Pin>(pin: P): P => ({ ...pin, locked: settled.get(keyOf(pin)) ?? pin.locked });
export const pinOf = (pc: PcView, pane: Pane): (Pin & { on: PcView }) | undefined => {
  // one PC may be there twice, by an address of its own and behind another
  const pin = pinsIn(pcs).find(({ on, kind, id }) => (on.address === pc.address || (pc.twin === true && on.server === pc.server)) && kind === "pane" && id === todays(pane));
  return pin && asSettled(pin);
};
export const isLocked = (pc: PcView, pane: Pane): boolean => pinOf(pc, pane)?.locked === true;

/** The locked agent that would end with one of these changes at the PC there. */
export function lockedBy(address: string, ...changes: readonly Change[]): Pane | undefined {
  const pc = pcs.find((one) => one.address === address);
  if (!pc) return undefined;
  const spaces = workspacesOf(pc), ends = changes.flatMap((what) => what.do === "close" ? [what.pane] : what.do === "close_tab" ? spaces.flatMap((one) => tabsOf(pc, one)).filter(({ id }) => id === what.tab).flatMap(({ shape }) => panesIn(shape))
    : what.do === "close_workspace" || what.do === "delete_worktree" ? spaces.find(({ id }) => id === what.workspace)?.panes ?? [] : []);
  return ends.flatMap((id) => paneOf(pc, id) ?? []).find((pane) => isLocked(pc, pane));
}
guardWith((address, wanted) => { const locked = lockedBy(address, wanted); return locked ? t.isLocked(locked.title) : null; });

/** Locks a pinned agent for all devices, or lets go of it. Why that was not done, or null. */
export async function lock(own: PcView, pin: Pin, on: boolean): Promise<string | null> {
  const key = keyOf(pin);
  const mine = asked.get(key) ?? 0;
  asked.set(key, mine + 1);
  settled.set(key, on);
  /** Unless it was asked for again since. */
  const over = (): void => { if (asked.get(key) === mine + 1) settled.delete(key); };
  const why = await editShared(own, ["agentLocks", "lockedAgents"], (kept) => {
    const locks = Array.isArray(kept["lockedAgents"]) ? kept["lockedAgents"].filter((one) => typeof one === "string") : [];
    return locks.includes(key) === on ? null : on && kept["agentLocks"] !== true ? false : { lockedAgents: on ? [...locks, key] : locks.filter((one) => one !== key) };
  });
  if (why !== null) over(); else setTimeout(over, SETTLES_MS);
  return why;
}
