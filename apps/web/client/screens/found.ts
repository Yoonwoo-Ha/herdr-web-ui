import type { Pane, Workspace } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { tabOf, workspacesOf } from "../pcs.ts";
import { type Branch, onOf, treeOf } from "../workspaces.ts";
import type { Place } from "./rows.tsx";

const pullsOf = ({ pulls = [] }: Workspace): string[] => pulls.map(({ number, title }) => `#${number} ${title}`);

/** What the list has of `word`, in small letters, and of all there is while that is "". `last`: the panes somebody was in, as `address|pane`, the last one first. */
export function foundIn(pcs: readonly PcView[], word: string, panesOf: (pc: PcView, workspace: Workspace) => readonly Pane[], last: readonly string[]) {
  const has = (...texts: readonly (string | false | null | undefined)[]): boolean => texts.some((text) => text && text.toLowerCase().includes(word));
  const branchesOf = (pc: PcView): Branch[] => treeOf(workspacesOf(pc).filter((workspace) => panesOf(pc, workspace).length > 0));
  /** A workspace that is found by its own name or branch brings its worktrees along, and their agents. */
  const along = new Set(word ? pcs.flatMap(branchesOf).filter(({ workspace }) => has(workspace.name, onOf(workspace), ...pullsOf(workspace))).flatMap(({ under }) => under) : []);
  /** What somebody may call it by: its own name, and that of its tab. */
  const namesOf = ({ pc, pane }: Place) => [pane.title, tabOf(pc, pane)?.name];
  const fits = (place: Place): boolean => { const { pc, workspace, pane } = place; return !word || along.has(workspace) || has(...namesOf(place), pane.topic, pane.folder.split(/[\\/]/).at(-1), pane.agent?.name, workspace.name, onOf(workspace), ...pullsOf(workspace), pc.name); };
  const allOf = (pc: PcView, workspace: Workspace): Place[] => panesOf(pc, workspace).map((pane) => ({ pc, workspace, pane })), placesOf = (pc: PcView, workspace: Workspace): Place[] => allOf(pc, workspace).filter(fits);
  /** Terminals have rows only while somebody looks for one by its name. */
  const isRow = (place: Place): boolean => place.pane.agent !== null || (word !== "" && has(...namesOf(place)));
  const places = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => placesOf(pc, workspace)));
  // agents come before terminals
  const everyone = places.filter(isRow).sort((a, b) => Number(!a.pane.agent) - Number(!b.pane.agent));
  /** Where one was last among these, else what stands in front there. */
  const lastOf = (those: readonly Place[]): Place | undefined => {
    const key = ({ pc, pane }: Place): string => `${pc.address}|${pane.id}`, keys = those.map(key), before = last.find((one) => keys.includes(one));
    return those.find((each) => key(each) === before) ?? those.find(({ workspace, pane }) => pane.id === workspace.front) ?? those[0];
  };
  return {
    branchesOf, allOf, placesOf, lastOf, isRow, /** Those with a row of their own. */ everyone,
    /** What the row of a workspace opens: of the panes for which it was found one, where it does not merely stand over a worktree that was. */ opens: (pc: PcView, workspace: Workspace): Place => lastOf(placesOf(pc, workspace)) ?? lastOf(allOf(pc, workspace))!,
    /** What Enter opens: who wrote all of a name means that one. */ first: (): Place | undefined => everyone.find((place) => namesOf(place).some((name) => name?.toLowerCase() === word)) ?? everyone[0] ?? places[0],
  };
}
