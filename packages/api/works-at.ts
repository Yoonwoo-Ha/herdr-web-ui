import { realpath } from "node:fs/promises";
import type { Workspace } from "../wire/v1.ts";
import { checkoutOf } from "./repos.ts";
import { folderName, type Found, OfWorkspaces } from "./runtime.ts";
import { isIn } from "./worktrees.ts";

/** A folder that answers slower, on a disk that is gone say, must not hold up the list. */
const LIMIT_MS = 500;

/**
 * Where a terminal works that has left the folder it began in: the checkout it is in now, or its folder outside of any. null
 * while it is still about the same: below that folder, or anywhere in that repository.
 */
async function wentTo(began: string, now: string): Promise<string | null> {
  const [from, to] = await Promise.all([began, now].map((folder) => realpath(folder).catch(() => null)));
  // one that is gone says nothing of where the work goes on
  if (!to) return null;
  const [own, other] = await Promise.all([checkoutOf(began), checkoutOf(now)]);
  if (own && own.repo.id === other?.repo.id) return null;
  // a repository inside another one belongs to that; inside a folder that is in none, as the home folder, it is a work of its own
  if (isIn(from ?? began, to) && (own || !other)) return null;
  return other?.top ?? to;
}

type Went = typeof wentTo;
/** The one place that all of them have gone to: the others are there too, or about the same as there. */
async function together(went: Went, began: string, folders: readonly string[]): Promise<string | null> {
  const all = await Promise.all(folders.map((now) => went(began, now)));
  if (all.includes(null)) return null;
  for (const to of new Set(all as string[])) {
    const isApart = await Promise.all(all.map(async (other) => other !== to && await went(to, other!) !== null));
    if (!isApart.includes(true)) return to;
  }
  return null;
}

interface Known {
  to: string | null;
  /** Where it began, and where its terminals are, when it was looked at last. */
  now?: string | undefined;
  /** Nothing else is asked before this has answered, and nobody waits again for what was late once. */
  asking?: { of: string; done: Promise<void>; isLate: boolean } | undefined;
}

/**
 * herdr-core tells for good the folder that a terminal was started in, and a shell may have gone to another project since. Once
 * all terminals of a workspace have gone to the same one, the workspace works there, and is called so unless somebody named it.
 */
export class WorksAt {
  #known = new OfWorkspaces<Known>();

  constructor(private readonly went: Went = wentTo) {}

  /** `unnamed`: those that are only called as their folder. */
  async of(workspaces: readonly Workspace[], panes: readonly Found[], unnamed: ReadonlySet<string>): Promise<Workspace[]> {
    const all = this.#known.all(workspaces, panes, () => ({ to: null })), at = new Map(panes.map(({ id, folder }) => [id, folder]));
    const late = Promise.withResolvers<"late">(), timer = setTimeout(late.resolve, LIMIT_MS, "late");
    await Promise.all(workspaces.map(async ({ folder, repo, panes }, i) => {
      const known = all[i]!, folders = [...new Set(panes.map((pane) => at.get(pane)!))];
      // one that was opened on a checkout stays with that. Mostly somebody is still where it began, and no disk is asked
      if (!folder || repo || folders.includes(folder)) { Object.assign(known, { to: null, now: undefined }); return; }
      const now = known.now = JSON.stringify([folder, ...folders]);
      const answers = async (asking: Known["asking"]): Promise<void> => { if (asking && !asking.isLate && await Promise.race([asking.done, late.promise]) === "late") asking.isLate = true; };
      if (known.asking?.of !== now) await answers(known.asking);
      known.asking ??= {
        // they may have gone on by the time it is known
        of: now, isLate: false, done: together(this.went, folder, folders).then((to) => { if (known.now === now) known.to = to; }, () => {}).then(() => { known.asking = undefined; }),
      };
      if (known.asking.of === now) await answers(known.asking);
    }));
    clearTimeout(timer);
    return workspaces.map((workspace, i) => {
      const folder = all[i]!.to ?? workspace.folder;
      return { ...workspace, ...folder && { folder, ...unnamed.has(workspace.id) && { name: folderName(folder) } } };
    });
  }
}
