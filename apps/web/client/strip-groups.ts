import type { Pane, Workspace } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { isGraph, panesOf, pinsIn, shownOf, workspacesOf } from "./pcs.ts";
import { pinnedFirst, treeOf } from "./workspaces.ts";

/** One pane in a project of the folded strip, with the workspace or worktree it stands in. */
export interface StripItem { workspace: Workspace; pane: Pane; key: string }
/** A project of the folded strip: a workspace and its worktrees, with the panes they hold. */
export interface StripProject { workspace: Workspace; under: readonly Workspace[]; items: readonly StripItem[] }
/** A PC's projects in the folded strip, in the order of the open list. */
export interface StripPc { pc: PcView; projects: readonly StripProject[] }

/**
 * Every shown PC's panes grouped by project (a workspace with its worktrees, pinned first),
 * matching the order and grouping of the open list. One with the graph of the OmO before it is there only for
 * who is in it (`chosen`), as the tabs count it only for them.
 */
export function stripPcs(pcs: readonly PcView[], chosen?: string): StripPc[] {
  const pins = pinsIn(pcs);
  return shownOf(pcs).flatMap((pc) => {
    const pinned = pins.flatMap(({ on, kind, id }) => on === pc && kind === "workspace" ? [id] : []);
    const listed = workspacesOf(pc).filter((workspace) => panesOf(pc, workspace).length > 0);
    const projects = pinnedFirst(treeOf(listed), pinned).map(({ workspace, under }): StripProject => ({
      workspace, under, items: [workspace, ...under].flatMap((one) => panesOf(pc, one).map((pane) => ({ workspace: one, pane, key: `${pc.address}|${pane.id}` })).filter(({ pane, key }, at) => !at || !isGraph(pane) || key === chosen)),
    }));
    return projects.length > 0 ? [{ pc, projects }] : [];
  });
}
