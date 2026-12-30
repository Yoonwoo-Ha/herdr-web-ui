import { useLayoutEffect, useRef } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { showsPages } from "../pcs.ts";
import { countOf } from "../run.ts";

/** Of the pane at `place`: when its agent began to use the last page that is known of, and when it handed one over last. 0 for none. */
export interface Met { place: string; page: number; handed: number }
export const metOf = (place: string, { page, handed }: Pick<Pane, "page" | "handed">): Met => ({ place, page: page?.driven ? page.at : 0, handed: handed?.at ?? 0 });
/** What is known after `now`, and whether an agent began something there since `before`. What was there as somebody came is no news, nor is one from before the last that is known. */
export function meet(before: Met | undefined, now: Met): { met: Met; isNews: boolean } {
  if (before?.place !== now.place) return { met: now, isNews: false };
  return { met: { place: now.place, page: Math.max(before.page, now.page), handed: Math.max(before.handed, now.handed) }, isNews: now.page > before.page || now.handed > before.handed };
}

/**
 * `brings` the page in the browser of the PC beside the pane that somebody is at, as its agent begins to use one there or hands one over:
 * once for each, so that it stays away where they close it. `room`: this device has room for it beside that pane; without it the chat tells
 * of the page, as it does where this tab is out of sight: what somebody has opened in another one since would be written over. `brings` is null while something lies over the pane, as the settings do, or what draws the box is not here yet: then it waits.
 */
export function usePageArrives(pc: PcView | undefined, pane: Pane | undefined, room: boolean, brings: (() => void) | null): void {
  const met = useRef<Met>(undefined);
  useLayoutEffect(() => {
    // what is kept of a PC from the last visit says nothing of what is there now
    if (!pc || !pane || pc.connection !== "live") return;
    const next = meet(met.current, metOf(`${pc.address}|${pane.id}|${countOf(pc) ?? ""}`, pane)), comes = next.isNews && room && !document.hidden && showsPages(pc);
    if (comes && !brings) return;
    met.current = next.met;
    if (comes) brings!();
  });
}
