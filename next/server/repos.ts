import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Workspace } from "../protocol/v1.ts";

/** A checkout as git's own files tell it: `top` is its own folder, and `git` that of its HEAD. They are read in less than a millisecond, and git need not be started. */
interface Checkout { top: string; git: string; repo: NonNullable<Workspace["repo"]> }

/** A folder that answers slower, on a disk that is gone say, must not hold up the list. */
const LIMIT_MS = 500;

/** Which repository each workspace is in, and on which branch. */
export class Repos {
  /** By workspace, its folder when it was first seen, and the checkout that is in: a shell that goes elsewhere moves no row of anybody's list. */
  #checkouts = new Map<string, { folder: string; checkout: Checkout | null }>();
  /** null: on none. */
  #branches = new Map<string, string | null | undefined>();
  /** The repositories that are known by now. */
  #repos = new Map<string, Workspace["repo"]>();
  /** What is being read: nothing is asked again before it has answered. */
  #reading = new Map<string, Promise<void>>();

  async place(workspaces: readonly Workspace[]): Promise<Workspace[]> {
    const ids = new Set(workspaces.map(({ id }) => id));
    for (const kept of [this.#checkouts, this.#branches, this.#repos]) for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id);
    for (const { id, folder } of workspaces) {
      if (folder && !this.#reading.has(id)) this.#reading.set(id, this.#read(id, folder).finally(() => { this.#reading.delete(id); }));
    }
    const late = Promise.withResolvers<void>(), timer = setTimeout(late.resolve, LIMIT_MS);
    await Promise.race([Promise.all(this.#reading.values()), late.promise]);
    clearTimeout(timer);
    // git's word comes before the runtime's, so that one repository has one id
    return workspaces.map(({ worktrees, ...workspace }) => {
      const found = this.#repos.get(workspace.id), repo = workspace.repo ? { ...found ?? workspace.repo, told: true as const } : found, checkout = workspace.checkout ?? this.#checkouts.get(workspace.id)?.checkout?.top;
      // the runtime said the most it does there
      const can = !worktrees || !repo ? {} : !repo.linked ? { worktrees: "starts" as const } : worktrees === "deletes" && checkout ? { worktrees, checkout } : {};
      const branch = this.#branches.get(workspace.id);
      return { ...workspace, repo, branch: branch ?? undefined, ...branch === null && { detached: true as const }, ...can };
    });
  }

  async #read(id: string, folder: string): Promise<void> {
    const looked = this.#checkouts.get(id) ?? { folder, checkout: null };
    this.#checkouts.set(id, looked);
    // one that is in none may be made one
    const checkout = looked.checkout ??= await checkoutOf(looked.folder), branch = checkout ? await branchOf(checkout.git) : undefined;
    // closed meanwhile
    if (this.#checkouts.get(id) !== looked) return;
    this.#repos.set(id, checkout?.repo);
    this.#branches.set(id, branch);
  }
}

/** The checkout `folder` is in, or null outside of any. */
export async function checkoutOf(folder: string): Promise<Checkout | null> {
  // a link into a repository is in that repository, as git sees it
  for (let top = await realpath(folder).catch(() => resolve(folder)); ; top = dirname(top)) {
    // a main checkout has git's folder there; a worktree and a submodule have a file that names it
    for (const git of [join(top, ".git"), await named(top)]) {
      if (!git || await firstLine(join(git, "HEAD")) === null) continue;
      const common = await firstLine(join(git, "commondir")), own = common === null ? git : resolve(git, common);
      return { top, git: await realpath(git).catch(() => git), repo: { id: await realpath(own).catch(() => own), linked: common !== null } };
    }
    if (top === dirname(top)) return null;
  }
}

/** Where a `.git` file leads. Not to another machine: Windows signs in to one that a path names, and the file may be a stranger's. */
async function named(top: string): Promise<string | null> {
  const path = /^gitdir: *(.+)$/.exec(await firstLine(join(top, ".git")) ?? "")?.[1];
  return path && !/^[\\/]{2}/.test(path) ? resolve(top, path) : null;
}

/** null while HEAD is at a commit of its own; undefined where the repository keeps its branches in another way (reftable), which only git reads. */
async function branchOf(git: string): Promise<string | null | undefined> {
  const head = await firstLine(join(git, "HEAD")) ?? "";
  return /^[0-9a-f]{40,64}$/.test(head) ? null : /^ref: *refs\/heads\/(?!\.invalid$)(.+)$/.exec(head)?.[1];
}

/** The first line of a small file, or null where there is none. */
async function firstLine(path: string): Promise<string | null> {
  try {
    const { size } = await stat(path).then((found) => found.isFile() ? found : { size: Infinity });
    return size > 4_096 ? null : (await readFile(path, "utf8")).split(/\r?\n/, 1)[0]!.trim();
  } catch { return null; }
}
