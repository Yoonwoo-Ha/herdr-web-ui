import { remember } from "../remember.ts";
import { boxesOf, KEPT, KEPT_SHOWN, type Open, put, SHOWN, written } from "./open.ts";

/** So many workspaces have their boxes kept. */
const MOST = 50;
/**
 * Changes the boxes of a `workspace`, or with `SHOWN` what is only shown. `other`: nobody asked for it here, and where another window has
 * written that workspace down otherwise since, what stands there is kept and changed so.
 */
export function change(workspace: string, how: (all: readonly Open[]) => readonly Open[], other?: (all: readonly Open[]) => readonly Open[]): void {
  const before = boxesOf(workspace), after = how(before);
  if (after === before) return;
  // another tab may have written those of other workspaces since
  const isShown = workspace === SHOWN, key = isShown ? KEPT_SHOWN : KEPT, kept = written(key), there = kept.get(workspace);
  // one that is not written down may have made room for others: what this window has is all that is left of it
  const keeps = other && there && JSON.stringify(there) !== JSON.stringify(before) ? other(there) : after;
  kept.delete(workspace);
  // that nothing is shown is said too, or what an older page showed would come again
  if (isShown || keeps.length > 0) kept.set(workspace, keeps);
  // those beside what is shown are an older page's own, which keeps no more than so many itself
  remember(key, JSON.stringify(isShown ? [...kept] : [...kept].slice(-MOST)));
  if (isShown) try { sessionStorage.setItem(key, JSON.stringify([[SHOWN, after]])); } catch { /* until the page is loaded again */ }
  put(workspace, after);
}
