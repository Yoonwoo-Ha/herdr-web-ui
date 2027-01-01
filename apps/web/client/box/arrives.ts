import { type RefObject, useLayoutEffect } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { isOver } from "../go.ts";
import type { PcView } from "../pc.ts";
import { paneOf, panesOf, showsPages, workspacesOf } from "../pcs.ts";
import { countOf } from "../run.ts";
import { bringPage } from "./with-open.ts";

/** Of a pane: when its agent began to use the last page that is known of, and when it handed one over last. 0 for none. */
export interface Met { page: number; handed: number }
export const metOf = ({ page, handed }: Pick<Pane, "page" | "handed">): Met => ({ page: page?.driven ? page.at : 0, handed: handed?.at ?? 0 });
/** What is known after `now`, and whether an agent began something there since `before`. What was there as it came to be known is no news, nor is one from before the last that is known. */
export function meet(before: Met | undefined, now: Met): { met: Met; isNews: boolean } {
  if (!before) return { met: now, isNews: false };
  return { met: { page: Math.max(before.page, now.page), handed: Math.max(before.handed, now.handed) }, isNews: now.page > before.page || now.handed > before.handed };
}

/**
 * What is known of the pages that agents use, for as long as this window is in sight and has room for one: each PC as it was as that began, or as it was
 * first told of since, by its address and its run; and what has been met of each pane since.
 */
export interface Known { pcs: Map<string, PcView>; panes: Map<string, Met> }

/**
 * Brings the page in the browser of a PC beside its pane, as the agent there begins to use one or hands one over: once for each, so that it
 * stays away where they close it. Beside a pane in `sight`, of the tab in front, it comes at once, but waits while something lies over that, as
 * the settings do. In any other tab, of whichever PC, it is there once somebody opens that. It stands only where there is room for it; elsewhere
 * the chat tells of the page, as it does of what began while nobody saw this window.
 */
export function Arrives({ pcs, pc, sight, covered, known }: { pcs: readonly PcView[]; pc: PcView; sight: readonly string[]; covered: boolean; known: RefObject<Known | undefined> }): null {
  useLayoutEffect(() => {
    const { pcs: before, panes } = known.current!;
    for (const on of pcs) {
      // what is kept of a PC from the last visit says nothing of what is there now
      if (on.connection !== "live") continue;
      const run = `${on.address}|${countOf(on)}`, then = before.get(run);
      for (const workspace of workspacesOf(on)) for (const pane of panesOf(on, workspace)) {
        const place = `${run}|${pane.id}`, was = then && paneOf(then, pane.id), isHere = on === pc && sight.includes(pane.id);
        const { met, isNews } = meet(panes.get(place) ?? (was && metOf(was)), metOf(pane));
        if (isNews && !document.hidden && showsPages(on)) {
          if (isHere && (covered || isOver())) continue;
          bringPage(`${on.address}|${workspace.id}`, pane.id, isHere);
        }
        panes.set(place, met);
      }
    }
  });
  return null;
}
