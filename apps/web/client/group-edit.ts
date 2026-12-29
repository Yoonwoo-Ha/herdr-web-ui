import type { Pane } from "../../../packages/wire/v1.ts";
import { FOLDED, foldedGroups, type Groups, groupsIn, keyIn, machineOf, NOT_REGROUPED, REGROUPED, unread } from "./groups.ts";
import type { PcView } from "./pc.ts";
import { pcOf, todays } from "./pcs.ts";
import { remember } from "./remember.ts";
import { all, fields, notifySettings, saved } from "./settings.ts";
import { editShared } from "./shared-edit.ts";

/** As many, and as long, as today's Ovis reads. */
export const MOST_GROUPS = 12, MOST_LETTERS = 32;
const MOST_AGENTS = 300;
export const asName = (text: string): string => text.trim().slice(0, MOST_LETTERS);

/** Changes the groups at the PC that keeps them, `own`: `to` makes the new ones from those it has now (`editShared`). */
export const edit = (own: PcView, to: (now: Groups) => Partial<Groups> | null | false): Promise<string | null> => editShared(own, ["agentNamedGroups", "agentGroupNames", "agentGroupOf"], (kept) => {
  const next = to(groupsIn(kept));
  return next && { agentGroupNames: next.names, agentGroupOf: next.of };
});

/** Of a pane that this page knew and that is no more: whoever gets its id is not in its group. A PC that does not answer cannot say so. */
function isGone(pcs: readonly PcView[], key: string): boolean {
  const at = key.indexOf(":"), pc = pcs.find(({ address, twin }) => !twin && machineOf(address) === key.slice(0, at));
  return pc?.connection === "live" && pcOf(pc)?.problem === null && ![...pc.entities.values()].some((one) => one.kind === "pane" && todays(one) === key.slice(at + 1));
}

/** All that are, as this page knows the groups and the panes at one moment: who comes later and is put into a group is not among them. */
export const goneIn = (pcs: readonly PcView[]): readonly string[] => Object.keys(fields(all["agentGroupOf"])).filter((one) => isGone(pcs, one));

/** Puts the agent in `pane` into a group, or out of all with null, and takes out who is `gone`. The list says why where that was not done: whoever asked for it may look at something else by then. */
export async function assign(gone: readonly string[], own: PcView, pc: PcView, pane: Pick<Pane, "id" | "own">, name: string | null): Promise<boolean> {
  const key = keyIn(pc.address, pane.own ?? pane.id);
  const why = await edit(own, ({ names, of }) => {
    if (name === null ? !(key in of) : of[key] === name) return null;
    if (name !== null && !names.includes(name)) return false;
    const kept = Object.entries(of).filter(([one]) => one !== key && !gone.includes(one));
    return name === null ? { of: Object.fromEntries(kept) } : kept.length < MOST_AGENTS ? { of: Object.fromEntries([...kept, [key, name]]) } : false;
  });
  if (why !== null) unread.why = `${name === null ? "" : `${name}: `}${why}`;
  dispatchEvent(why === null ? new CustomEvent(REGROUPED, { detail: name }) : new Event(NOT_REGROUPED));
  return why === null;
}

export const add = (own: PcView, name: string): Promise<string | null> => edit(own, ({ names }) => names.includes(name) ? null : names.length >= MOST_GROUPS ? false : { names: [...names, name] });
/** Moves one before the one above it, or behind the one below. */
export const move = (own: PcView, name: string, by: 1 | -1): Promise<string | null> => edit(own, ({ names }) => {
  const at = names.indexOf(name), other = names[at + by];
  return at < 0 ? false : other === undefined ? null : { names: names.map((one) => one === name ? other : one === other ? name : one) };
});
/** The group that work in a folder was begun in last on this device, by `<PC>\n<folder>`. */
const BY_FOLDER = "ovis:agent-group-by-folder", MOST_FOLDERS = 100;
const byFolder = (): [string, string][] => Object.entries(fields(saved(BY_FOLDER))).filter((one): one is [string, string] => typeof one[1] === "string");
const placeOf = (address: string, folder: string): string => `${machineOf(address)}\n${folder.trim().replace(/[\\/]+$/, "")}`;
export function groupIn(address: string, folder: string, names: readonly string[]): string | null {
  const name = byFolder().find(([place]) => place === placeOf(address, folder))?.[1];
  return folder.trim() !== "" && name !== undefined && names.includes(name) ? name : null;
}
export function keepGroup(address: string, folder: string, name: string | null): void {
  const place = placeOf(address, folder);
  if (folder.trim() !== "") remember(BY_FOLDER, JSON.stringify(Object.fromEntries([...byFolder().filter(([one]) => one !== place), ...name === null ? [] : [[place, name]]].slice(-MOST_FOLDERS))));
}

/** Another name for one, whose agents stay in it; with null it goes, and its agents stand with those in none. */
export async function rename(own: PcView, from: string, to: string | null): Promise<string | null> {
  let done = false;
  const renamed = <T,>(all: readonly T[], nameOf: (one: T) => string, as: (one: T, name: string) => T): T[] => all.flatMap((one) => nameOf(one) !== from ? [one] : to === null ? [] : [as(one, to)]);
  const pairs = (all: [string, string][]): Record<string, string> => Object.fromEntries(renamed(all, ([, name]) => name, ([key], name) => [key, name]));
  const names = (all: readonly string[]): string[] => renamed(all, (name) => name, (_, name) => name);
  const why = await edit(own, (now) => {
    done = now.names.includes(from) && (to === null || !now.names.includes(to));
    // another device may have done the same
    return done ? { names: names(now.names), of: pairs(Object.entries(now.of)) } : now.names.includes(from) || (to !== null && !now.names.includes(to)) ? false : null;
  });
  if (why !== null || !done) return why;
  remember(FOLDED, JSON.stringify(names(foldedGroups())));
  remember(BY_FOLDER, JSON.stringify(pairs(byFolder())));
  notifySettings();
  return null;
}
