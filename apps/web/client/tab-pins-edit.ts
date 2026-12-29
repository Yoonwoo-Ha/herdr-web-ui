import type { Tab } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { tabsOf, workspacesOf } from "./pcs.ts";
import { editShared } from "./shared-edit.ts";
import { keysIn, met, pinsOf, startOf } from "./tab-pins.ts";

/** As many as today's Ovis reads. */
export const MOST_PINS = 100;

/** The pins once a tab with the pins `own` is pinned, or no more. Those of `there`, the PC it is on, go along that this page has met, `known`, and that are of none of its terminals now, `live`. */
export function pinsWith(pins: readonly string[], own: readonly string[], on: boolean, there: string, live: ReadonlySet<string>, known: ReadonlySet<string> = met): string[] {
  const others = pins.filter((key) => !own.includes(key) && (!key.startsWith(there) || live.has(key) || !known.has(key)));
  if (!on) return others;
  const next = [...others, ...own];
  // where there are too many, one that nobody there answers to goes before a tab that is still pinned
  const spare = new Set(next.filter((key) => key.startsWith(there) && !live.has(key)).slice(0, Math.max(0, next.length - MOST_PINS)));
  return next.filter((key) => !spare.has(key)).slice(-MOST_PINS);
}

/** Pins a tab of `pc`, or takes its pin away, at the PC that keeps the pins, `own`. Answers why it was not done, or null once it was. */
export function pinTab(own: PcView, pc: PcView, tab: Tab, on: boolean): Promise<string | null> {
  const its = pinsOf(pc, tab), live = new Set(workspacesOf(pc).flatMap((workspace) => tabsOf(pc, workspace)).flatMap((one) => pinsOf(pc, one))), known = new Set(met);
  return editShared(own, ["pinnedTabs"], (kept) => {
    const pins = keysIn(kept);
    return pins.some((key) => its.includes(key)) === on ? null : { pinnedTabs: pinsWith(pins, its, on, startOf(pc.address), live, known) };
  });
}

/** Those of a tab that was closed here. */
export const forget = (own: PcView, gone: readonly string[]): Promise<string | null> => editShared(own, ["pinnedTabs"], (kept) => {
  const pins = keysIn(kept), left = pins.filter((key) => !gone.includes(key));
  return left.length === pins.length ? null : { pinnedTabs: left };
});
