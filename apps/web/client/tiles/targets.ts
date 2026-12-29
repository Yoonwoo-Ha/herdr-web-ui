import { isBeside, panesIn } from "../../../../packages/wire/shape.ts";
import type { Change, Edge, Pane, Pc, Shape, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { paneOf, tabsOf, workspacesOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { nameOf } from "../workspaces.ts";
import { words } from "./move-words.ts";

/** A program that is held by its own head: one pane, or `all` of its tab. */
export interface Held { pc: PcView; workspace: Workspace; tab: Tab; pane: Pane; all: boolean }
/** Where it is let go of: at a side of a pane or on its middle, on a tab, between two tabs of a workspace, or on a row of the list. */
export type Where = { on: "pane"; pane: string; at: Edge | "middle" } | { on: "tab"; tab: string } | { on: "between"; workspace: string; before: string | null } | { on: "row"; address: string; workspace: string };
/** What the way back asks, but for the tab the pane is in by then, which is known only once the PC tells of it. */
export type Back = { do: "put"; pane: string; beside: string; side: Edge; share: number; in: string } | { do: "own_tab"; pane: string; all?: true; workspace: string; before: string | null } | { do: "swap"; pane: string; with: string };
/** What letting go there does for everybody who looks at that PC, in words, with what else there is to know. `back`: null where it cannot be made exactly as it was. */
export interface Move { asks: Change; says: string; also: readonly string[]; back: Back | null }

/** Whether the tabs of a PC are Ovis's to arrange, and it knows how to put a pane at any side. */
export const puts = (pc: PcView): boolean => (pc.entities.get("pc") as Pc | undefined)?.puts === true && pc.connection === "live" && pc.watch === false;
export const tabWith = (pc: PcView, pane: string): { workspace: Workspace; tab: Tab } | undefined => {
  for (const workspace of workspacesOf(pc)) for (const tab of tabsOf(pc, workspace)) if (panesIn(tab.shape).includes(pane)) return { workspace, tab };
  return undefined;
};

/** The one pane that a pane shares a split with, and how it stands to that; null where that is more than one. */
export function neighbour(shape: Shape, pane: string): { beside: string; side: Edge; share: number } | null {
  if ("pane" in shape) return null;
  const { split, share, first, second } = shape, across = split === "right";
  if ("pane" in first && first.pane === pane) return "pane" in second ? { beside: second.pane, side: across ? "left" : "up", share } : null;
  if ("pane" in second && second.pane === pane) return "pane" in first ? { beside: first.pane, side: across ? "right" : "down", share: 1 - share } : null;
  return neighbour(first, pane) ?? neighbour(second, pane);
}

/**
 * What becomes of what is `held` if it is let go of there: a move for everybody, why it cannot be (`not`), or null where
 * nothing would come of it. No line of it ends a program. One table for the mouse, the light and the tests.
 */
export function drop({ pc, workspace, tab, pane, all }: Held, where: Where): Move | { not: string } | null {
  if (where.on === "row" && where.address !== pc.address) return { not: words.staysOnPc };
  if (tab.fixed) return { not: words.fixed };
  const whole = all || "pane" in tab.shape, several = !("pane" in tab.shape), run = runOf(pc), { id } = pane, order = tabsOf(pc, workspace);
  const seen = { pane: id, ...all && several && { all: true as const }, from: tab.id, ...run !== undefined && { run } };
  // as it was: a tab of its own at its place, or at its side of the one pane it shared a split with
  const beside = whole ? null : neighbour(tab.shape, id);
  const back: Back | null = whole ? workspace.loose ? null : { do: "own_tab", pane: id, ...all && several && { all: true }, workspace: workspace.id, before: order[order.findIndex((one) => one.id === tab.id) + 1]?.id ?? null } : beside && { do: "put", pane: id, ...beside, in: tab.id };
  /** Its workspace has nothing else, and goes with it: there is no way back into that. */
  const empties = (to: string): string[] => whole && order.length === 1 && to !== workspace.id && !workspace.loose ? [words.empties(nameOf(workspace))] : [];

  if (where.on === "pane" || where.on === "tab") {
    const to = where.on === "tab" ? tabsOf(pc, workspace).find((one) => one.id === where.tab) : undefined, target = where.on === "tab" ? to && { workspace, tab: to } : tabWith(pc, where.pane);
    if (!target || whole && target.tab.id === tab.id || where.on === "tab" && target.tab.id === tab.id) return null;
    if (target.tab.fixed) return { not: words.fixed };
    const at = where.on === "pane" ? where.pane : target.tab.alone ?? panesIn(target.tab.shape)[0]!, other = paneOf(pc, at), side = where.on === "pane" ? where.at : "right";
    if (!other || at === id) return null;
    if (side === "middle") return target.tab.id === tab.id ? { asks: { do: "swap", pane: id, with: at }, says: words.trades(other.title), also: [words.everywhere], back: { do: "swap", pane: id, with: at } } : null;
    if (target.tab.id === tab.id && isBeside(tab.shape, [id], at, side)) return null;
    // a tab of several that has joined another one is not told apart from it any more
    return { asks: { do: "put", ...seen, beside: at, side, in: target.tab.id }, says: where.on === "tab" ? words.into(other.title) : words.at[side](other.title), also: [words.everywhere, ...empties(target.workspace.id)], back: whole && (several || empties(target.workspace.id).length > 0) ? null : back };
  }

  const to = workspacesOf(pc).find((one) => one.id === where.workspace);
  if (!to || whole && to.id === workspace.id && where.on === "row") return null;
  // what is in no workspace has no tabs that anybody arranges: one terminal goes there by itself
  if (to.loose) return where.on === "row" && !workspace.loose && !(all && several) ? { asks: { do: "to_workspace", pane: id, workspace: to.id }, says: words.ownTabIn(nameOf(to)), also: empties(to.id), back: empties(to.id).length > 0 ? null : back } : null;
  const before = where.on === "between" ? where.before : null, isHere = to.id === workspace.id;
  if (whole && isHere) return null;
  // whoever moves an agent to another worktree may think that it works there from now on
  const folder = to.folder, stays = isHere || folder === undefined || pane.folder === folder || pane.folder.startsWith(`${folder}/`) ? [] : [words.keepsIn(pane.folder.split("/").findLast(Boolean) ?? pane.folder)];
  return { asks: { do: "own_tab", ...seen, workspace: to.id, before }, says: isHere ? words.ownTab : words.ownTabIn(nameOf(to)), also: [...stays, ...empties(to.id)], back: empties(to.id).length > 0 ? null : back };
}
