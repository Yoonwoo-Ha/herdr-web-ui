import { useEffect, useRef, useState } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";

/** So long an agent that went from its work straight to rest stands as at work still: it may only pause between two steps, and its row is not to leave its place and come back each time. */
export const PAUSE_MS = 15_000;

/** An agent as it was told last, and as the list has it. `until`: its pause is over then. `goesOn`: it works again after one, and since before that. */
export interface Stood { told: Pane; shown: Pane; until?: number; goesOn?: boolean }

const works = ({ status, background }: Pane): boolean => status === "working" && !background;

/** How the list has `pane` at `now`, where it `was` like this before. What needs somebody, has finished or has failed is shown at once, and so is what its jobs do that go on without it. */
export function standing(was: Stood | undefined, pane: Pane, now: number): Stood {
  // another program in it, or another terminal by the same name, goes on with nothing
  const before = was && was.told.agent?.id === pane.agent?.id && was.told.term === pane.term ? was : undefined, isPaused = before?.until !== undefined && now < before.until;
  if (before && works(pane) && (isPaused || (before.goesOn && works(before.told)))) return { told: pane, shown: { ...pane, since: before.shown.since }, goesOn: true };
  if (before && pane.status === "idle" && !pane.failed && !pane.backgroundCount && (isPaused || works(before.told))) {
    // one that rests for longer than that already has been away from here meanwhile. And no pause takes longer for a clock that somebody has set back
    const until = Math.min(before.until ?? (pane.since ?? now) + PAUSE_MS, now + PAUSE_MS);
    if (now < until) return { told: pane, shown: { ...pane, status: "working", since: before.shown.since }, until };
  }
  return { told: pane, shown: pane };
}

/** Every pane as the list has it, by `address|pane`. */
export type Standing = ReadonlyMap<string, Stood>;
/** For the list and for its marks alike, also while neither is there. The page is drawn again as the first pause is over. */
export function useStanding(pcs: readonly PcView[]): Standing {
  const before = useRef<Standing>(new Map()), [, again] = useState(0), now = Date.now();
  const all = new Map(pcs.flatMap(({ address, entities }) => [...entities.values()].flatMap((one) => { const key = `${address}|${one.kind === "pane" && one.id}`; return one.kind === "pane" ? [[key, standing(before.current.get(key), one, now)] as const] : []; })));
  before.current = all;
  const end = Math.min(...[...all.values()].map(({ until = Infinity }) => until));
  // a timer may come a moment before its time, or long before it by a clock that was set back: then another one follows
  useEffect(() => { const timer = end < Infinity ? setTimeout(() => again((times) => times + 1), end - Date.now() + 50) : undefined; return () => clearTimeout(timer); });
  return all;
}
