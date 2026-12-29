import { useSyncExternalStore } from "react";
import { placeNow } from "../go.ts";

/** The agents that somebody has picked in the list to close them together, by `address|pane`, in this window, each with the run of its PC then: in the next one that pane is another. */
let picks: ReadonlyMap<string, string | undefined> = new Map();
/** From which one a range goes. */
let anchor: string | undefined;
const changed = new Set<() => void>();
const subscribe = (tell: () => void): (() => void) => { changed.add(tell); return () => { changed.delete(tell); }; };
export const usePicks = (): ReadonlyMap<string, string | undefined> => useSyncExternalStore(subscribe, () => picks);
function set(next: typeof picks): void { picks = next; for (const tell of changed) tell(); }

export function drop(): void { anchor = undefined; if (picks.size > 0) set(new Map()); }
export function pick(key: string, run: string | undefined): void {
  anchor = key;
  const next = new Map(picks);
  if (!next.delete(key)) next.set(key, run);
  set(next);
}
/** All from the one picked last to this one, as they are `drawn`, that `can` be swept along. */
export function pickTo(key: string, drawn: readonly string[], can: (key: string) => boolean, runAt: (key: string) => string | undefined): void {
  const from = anchor === undefined ? -1 : drawn.indexOf(anchor), to = drawn.indexOf(key);
  if (from < 0 || to < 0 || from === to) return pick(key, runAt(key));
  set(new Map([...picks, ...drawn.slice(Math.min(from, to), Math.max(from, to) + 1).filter((one) => one === key || can(one)).map((one) => [one, runAt(one)] as const)]));
}
export const keep = (keys: readonly string[]): void => set(new Map([...picks].filter(([key]) => keys.includes(key))));

export const isPicked = (key: string): boolean => picks.has(key);
/** Somebody is at an agent that is only shown around the tab: the keys that close mean neither the pane nor what is picked. */
export const isBeside = (): boolean => placeNow() !== "" || document.activeElement?.closest("[data-box]")?.querySelector("[data-agent-box]") != null;

/** Asks whether all that are picked are to be closed, for the key that closes a pane; false where none is. */
export const asks: { now: (() => boolean) | undefined } = { now: undefined };
