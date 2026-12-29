import type { Pane } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { paneOf, todays } from "./pcs.ts";
import { oldName } from "./remember.ts";
import { all, fields, saved } from "./settings.ts";
import { isOwn } from "./way.ts";

/** The groups that somebody gave names, in their order, and by the key of an agent the one it was put in. Both clients go by the same ones, which the PC of the page keeps for all devices. */
export interface Groups { names: readonly string[]; of: Readonly<Record<string, string>> }
export const groupsIn = (kept: Readonly<Record<string, unknown>>): Groups => {
  const names = kept["agentGroupNames"], text = (one: unknown): one is string => typeof one === "string";
  return { names: Array.isArray(names) ? names.filter(text) : [], of: Object.fromEntries(Object.entries(fields(kept["agentGroupOf"])).filter((one): one is [string, string] => text(one[1]))) };
};
/** null where nobody splits the agents into any. */
export function groupsNow(): Groups | null {
  const groups = all["agentNamedGroups"] === true ? groupsIn(all) : null;
  return groups && groups.names.length > 0 ? groups : null;
}

/** What today's Ovis calls the PC at `address`, on the page of which PC it ever is. */
export const machineOf = (address: string): string => isOwn(address) ? "local" : oldName(address);
/** What an agent is kept by in the groups. */
export const keyIn = (address: string, pane: string): string => `${machineOf(address)}:${pane}`;

/** The group an agent stands in: its own, else that of the one which started it. */
export function groupNameOf({ names, of }: Groups, pc: PcView, pane: Pane): string | null {
  const passed = new Set<Pane>();
  for (let up: Pane | undefined = pane; up && !passed.has(up); up = up.parent === undefined ? undefined : paneOf(pc, up.parent)) {
    const name = of[keyIn(pc.address, todays(up))];
    if (name !== undefined && names.includes(name)) return name;
    passed.add(up);
  }
  return null;
}

/** Those that are folded away on this device, "" the agents in none of them. */
export const FOLDED = "ovis:agent-group-folds";
export const foldedGroups = (): readonly string[] => { const kept = saved(FOLDED); return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []; };
/** Somebody put an agent into a group here, whose name is in `detail`, or null out of all: they want to see it go. */
export const REGROUPED = "ovis:regrouped", /** `unread` says why not. */ NOT_REGROUPED = "ovis:not-regrouped";
/** Kept until the list says it: that may be folded away. */
export const unread: { why: string | null } = { why: null };
