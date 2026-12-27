import type { Workspace } from "../protocol/v1.ts";
import { remember } from "./remember.ts";
import { saved } from "./settings.ts";
import { t } from "./words.ts";

/** A row of the list with the ones under it: a repository's main checkout and its worktrees, or a workspace that stands by itself. */
export interface Branch { workspace: Workspace; under: Workspace[] }

/**
 * A worktree hangs under a workspace on its repository's main checkout: of several the nearest one before it, else the
 * first. Where none is open it stands by itself, in its own place.
 */
export function treeOf(workspaces: readonly Workspace[]): Branch[] {
  const parents = workspaces.map(({ repo }, at) => {
    if (!repo?.linked) return undefined;
    const all = workspaces.flatMap((other, i) => other.repo?.id === repo.id && !other.repo.linked ? [i] : []);
    // another workspace may merely stand in the same folder as one that worktrees were made from
    const mains = all.filter((i) => workspaces[i]!.repo!.told || !all.some((other) => workspaces[other]!.repo!.told && workspaces[other]!.folder === workspaces[i]!.folder));
    return mains.filter((i) => i < at).pop() ?? mains[0];
  });
  return workspaces.flatMap((workspace, at) => parents[at] === undefined ? [{ workspace, under: workspaces.filter((_, i) => parents[i] === at) }] : []);
}

/** The pinned ones first, in the order of `pins`: a workspace with its worktrees, a worktree by itself. */
export function pinnedFirst(branches: readonly Branch[], pins: readonly string[]): Branch[] {
  const isPinned = ({ id }: Workspace): boolean => pins.includes(id), place = ({ workspace }: Branch): number => isPinned(workspace) ? pins.indexOf(workspace.id) : pins.length;
  return [
    ...branches.map(({ workspace, under }) => ({ workspace, under: under.filter((other) => !isPinned(other)) })),
    ...branches.flatMap(({ under }) => under.filter(isPinned)).map((workspace) => ({ workspace, under: [] })),
  ].sort((a, b) => place(a) - place(b));
}

/** A worktree's name without what was added to make it unlike others, `worktree-brave-valley-7fc6`: only where both ends are there, for any other name is somebody's own. */
export const nameOf = ({ name, repo }: Workspace): string => (repo?.linked && /^worktree-(.+)-[0-9a-f]{4}$/.exec(name)?.[1]) || name;

const KIND = /^(?:feat|feature|fix|bugfix|hotfix|chore|docs|refactor|perf|test|tests|ci|build|style|release)\//;
const dashed = (text: string): string => text.replaceAll("/", "-").toLowerCase();

/** What its checkout is on, in words where that is no branch. */
export const onOf = ({ branch, detached }: Workspace): string | undefined => branch ?? (detached && t.detached);

/** The branch as a row says it after the name; null for the usual one, and where it only says the name again. */
export function branchNote(workspace: Workspace): string | null {
  const { name, branch } = workspace, short = branch?.replace(KIND, "") || branch;
  return !branch || !short || branch === "main" || branch === "master" || dashed(branch) === dashed(name) || dashed(short) === dashed(nameOf(workspace)) ? null : short;
}

/** The panes that were open on this device, as `address|pane`, the last one first: a workspace opens where one was. */
const VIEWED = "ovis:next-viewed";
export const viewed = (): string[] => { const kept = saved(VIEWED); return Array.isArray(kept) ? kept.filter((key) => typeof key === "string") : []; };
export const view = (key: string): void => remember(VIEWED, JSON.stringify([key, ...viewed().filter((other) => other !== key)].slice(0, 200)));
/** Which of these panes of a PC was open last; the first where none was. */
export const lastOf = (address: string, panes: readonly string[], keys = viewed()): string | undefined =>
  keys.find((key) => panes.some((pane) => key === `${address}|${pane}`))?.slice(address.length + 1) ?? panes[0];

/** Whether the PC of `all` closes a workspace whose worktrees stay open. herdr keeps the last one of a repository's own folder while it knows of any (`keepsWorktrees` in server/herdr.ts). */
export function closesAlone({ id, repo }: Workspace, all: readonly Workspace[], runtime: string | undefined): boolean {
  if (runtime === "herdr-core" || !repo?.told) return true;
  const others = all.flatMap((one) => one.id !== id && one.repo?.told && one.repo.id === repo.id ? [one.repo] : []);
  return others.length === 0 || others.some(({ linked }) => !linked);
}
