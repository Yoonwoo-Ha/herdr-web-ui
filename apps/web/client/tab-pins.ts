import { panesIn } from "../../../packages/wire/shape.ts";
import type { Pane, Tab, Workspace } from "../../../packages/wire/v1.ts";
import { machineOf } from "./groups.ts";
import type { PcView } from "./pc.ts";
import { paneOf, tabsOf } from "./pcs.ts";
import { all } from "./settings.ts";

/**
 * The pinned tabs, which both clients keep as one setting for all devices, with the PC of the page. A pin is kept by
 * the terminals the tab held then, one key for each: a tab gets another id in another workspace, and they do not. The
 * runtime knows nothing of it, nor does its order change.
 */
export const keysIn = (kept: Readonly<Record<string, unknown>>): string[] => { const keys = kept["pinnedTabs"]; return Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : []; };
export const startOf = (address: string): string => `${encodeURIComponent(machineOf(address))}|`;
/** By its tab, as in today's Ovis, where the PC is too old to say which terminal it is. */
const pinOf = (address: string, tab: string, { term }: Pane): string => term === undefined ? `${startOf(address)}${encodeURIComponent(tab)}|` : `${startOf(address)}|${encodeURIComponent(term)}`;
export const pinsOf = (pc: PcView, { id: tab, shape }: Tab): string[] => [...new Set(panesIn(shape).flatMap((id) => { const pane = paneOf(pc, id); return pane ? pinOf(pc.address, tab, pane) : []; }))];
/** Whether a pin that is made here is seen in today's Ovis too: that may know the terminals of a PC that says none of them here. */
export const mayPin = (pc: PcView, { shape }: Tab): boolean => panesIn(shape).some((id) => paneOf(pc, id)?.term !== undefined);

/** Pins whose terminal this page has had: of any other nobody can say here that it is gone, as another device may have pinned a tab this page has not heard of yet. */
export const met = new Set<string>();
export function isPinned(pc: PcView, tab: Tab, pinned = keysIn(all)): boolean {
  if (pinned.length === 0) return false;
  const own = pinsOf(pc, tab).filter((key) => pinned.includes(key));
  for (const key of own) met.add(key);
  return own.length > 0;
}
/** The tabs as they stand in the row: the pinned ones first, each half in the PC's own order (`tabsOf`), by which the tabs are counted and moved. */
export function rowOf(pc: PcView, workspace: Workspace): Tab[] {
  const tabs = tabsOf(pc, workspace), pinned = keysIn(all), those = new Set(tabs.filter((tab) => isPinned(pc, tab, pinned)));
  return those.size === 0 ? tabs : [...those, ...tabs.filter((tab) => !those.has(tab))];
}
