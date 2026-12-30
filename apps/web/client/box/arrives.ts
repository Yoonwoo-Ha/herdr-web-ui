import { type RefObject, useLayoutEffect } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { isOver } from "../go.ts";
import type { PcView } from "../pc.ts";
import { showsPages } from "../pcs.ts";
import { countOf } from "../run.ts";
import { bringPage } from "./with-open.ts";

/** Of the pane at `place`: when its agent began to use the last page that is known of, and when it handed one over last. 0 for none. */
export interface Met { place: string; page: number; handed: number }
export const metOf = (place: string, { page, handed }: Pick<Pane, "page" | "handed">): Met => ({ place, page: page?.driven ? page.at : 0, handed: handed?.at ?? 0 });
/** What is known after `now`, and whether an agent began something there since `before`. What was there as somebody came is no news, nor is one from before the last that is known. */
export function meet(before: Met | undefined, now: Met): { met: Met; isNews: boolean } {
  if (before?.place !== now.place) return { met: now, isNews: false };
  return { met: { place: now.place, page: Math.max(before.page, now.page), handed: Math.max(before.handed, now.handed) }, isNews: now.page > before.page || now.handed > before.handed };
}

/** The pane that somebody came to, as it was then or as its PC first told of it; and what is known of it since. */
export interface Came { key: string; pane: Pane | false | undefined; met?: Met }

/**
 * Brings the page in the browser of the PC beside the pane that somebody is at, in the workspace `home`, as its agent begins to use one there or
 * hands one over: once for each, so that it stays away where they close it. It stands only where there is room for that; elsewhere the chat tells
 * of the page, as it does where this tab is out of sight. While something lies over the pane, as the settings do, it waits.
 */
export function Arrives({ pc, pane, home, covered, met }: { pc: PcView; pane: Pane; home: string; covered: boolean; met: RefObject<Came | undefined> }): null {
  useLayoutEffect(() => {
    // what is kept of a PC from the last visit says nothing of what is there now
    const { current: came } = met, place = `${pc.address}|${pane.id}|${countOf(pc) ?? ""}`;
    if (pc.connection !== "live" || !came) return;
    const next = meet(came.met ?? metOf(place, came.pane || pane), metOf(place, pane)), comes = next.isNews && showsPages(pc);
    if (comes && (covered || isOver())) return;
    came.met = next.met;
    if (comes) bringPage(pc.address, home, pane.id);
  });
  return null;
}
