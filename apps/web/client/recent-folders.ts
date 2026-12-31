import type { Workspace } from "../../../packages/wire/v1.ts";
import { bare } from "./box/first.ts";
import { machineOf } from "./groups.ts";
import type { PcView } from "./pc.ts";
import { panesOf, workspacesOf } from "./pcs.ts";
import { remember } from "./remember.ts";
import { saved } from "./settings.ts";
import { viewed } from "./workspaces.ts";

const looked = (pc: PcView, panes: readonly string[]): number => { const seen = viewed(), at = seen.findIndex((key) => panes.some((pane) => key === `${pc.address}|${pane}`)); return at < 0 ? seen.length : at; };
/** Where a workspace works, or the terminal in it that was looked at last; "" where neither says so. */
export const workFolder = (pc: PcView, workspace: Workspace): string => workspace.folder ?? panesOf(pc, workspace).sort((a, b) => looked(pc, [a.id]) - looked(pc, [b.id]))[0]?.folder ?? "";

/** Where today's client keeps the folders of a PC that work was begun in on this device, the last one first. */
const foldersOf = (pc: PcView): string => `ovis:recent-directories:${machineOf(pc.address)}`;
const begunIn = (pc: PcView): string[] => { const kept = saved(foldersOf(pc)); return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []; };
export function rememberFolder(pc: PcView, folder: string): void {
  if (/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(folder)) remember(foldersOf(pc), JSON.stringify([folder, ...begunIn(pc).filter((one) => one !== folder)]));
}
/** A folder nobody begins new work in: a worktree herdr made, or one that is only there for a while. */
const PASSING = /[\\/]\.herdr[\\/]worktrees(?:[\\/]|$)|^(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)(?:\/|$)|[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)/i;
/** The same for every way to write one folder: Windows takes either slash, and small letters for large ones. */
const same = (folder: string): string => bare(/^(?:[a-z]:|[\\/]{2})/i.test(folder) ? folder.replace(/\\/g, "/").toLowerCase() : folder);

const isTree = ({ repo }: Workspace): boolean => repo?.linked === true;
/** The folders of these workspaces, the one that was looked at last first. */
const inOrder = (pc: PcView, those: readonly Workspace[]): string[] => those.map((one) => ({ folder: workFolder(pc, one), rank: looked(pc, one.panes) })).sort((a, b) => a.rank - b.rank).flatMap(({ folder }) => folder ? [folder] : []);
/** The projects that are open on a PC, and then those that work was begun in before. Of an open one its PC says whether it is a worktree, and of the others only where they lie says that they are a part of one. */
export function recent(pc: PcView): string[] {
  const all = workspacesOf(pc), trees = all.filter(isTree).flatMap(({ checkout, folder }) => { const tree = checkout ?? folder; return tree ? [`${same(tree)}/`] : []; });
  // each stands where it comes first. This is made again with each letter that somebody writes, and there may be thousands
  const found = new Map<string, string>(), add = (folder: string, at = same(folder)): void => { if (!found.has(at) && !PASSING.test(folder)) found.set(at, folder); };
  for (const folder of inOrder(pc, all.filter((one) => !isTree(one)))) add(folder);
  for (const folder of begunIn(pc)) { const at = same(folder); if (!trees.some((tree) => `${at}/`.startsWith(tree))) add(folder, at); }
  return [...found.values()];
}
/** Where new work begins that is told no folder: where somebody looked last, also in a worktree. */
export const usualFolder = (pc: PcView): string => inOrder(pc, workspacesOf(pc))[0] ?? recent(pc)[0] ?? "~";
