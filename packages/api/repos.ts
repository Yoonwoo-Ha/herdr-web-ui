import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Workspace } from "../wire/v1.ts";
import { type Found, OfWorkspaces } from "./runtime.ts";

/** A checkout as git's own files tell it: `top` is its own folder, and `git` that of its HEAD, which the file `.git` in it may have `named`. `head`: what that says, null once it is gone. They are read in less than a millisecond, and git need not be started. */
export interface Checkout { top: string; git: string; named: string | null; head: string | null; repo: NonNullable<Workspace["repo"]> }

/** How they are read, here or on another machine: the checkout that a folder is in; the same one `again`, null where it is gone, or something else stands in its folder; and how long that holds. */
export interface Reads { look(folder: string): Promise<Checkout | null>; again(checkout: Checkout): Promise<Checkout | null>; readonly holdsMs: number }
const HERE: Reads = {
  look: checkoutOf, holdsMs: 0,
  async again(checkout) {
    const { top, git, named } = checkout, head = named === null || await namedIn(top) === named ? await firstLine(join(git, "HEAD")) : null;
    return head === null ? null : { ...checkout, head };
  },
};

/** What is known of a workspace: its checkout, and by which folder that was read. `asked`: the one that was looked at last, where that may have failed. */
interface Known { checkout: Checkout | null; by?: string; asked?: string; next: number; /** Nothing is asked again before it has answered. */ reading?: Promise<void> | undefined }
/** The folder that a checkout is looked for in, which may be the one that the runtime has told of itself. */
const placeOf = ({ folder, repo }: Workspace): string | undefined => folder && `${repo ? "told" : "seen"} ${folder}`;

/** A folder that answers slower, on a disk that is gone say, must not hold up the list. One that could not be read is asked again so soon. */
const LIMIT_MS = 500, AGAIN_MS = 2_000;

/** Which repository each workspace is in, and on which branch. */
export class Repos {
  #known = new OfWorkspaces<Known>();
  #unread: ReadonlySet<string> = new Set();

  constructor(private readonly reads: Reads = HERE) {}

  /** The workspaces that were placed where they were before, as the folder that they work in now could not be read yet. */
  get unread(): ReadonlySet<string> { return this.#unread; }

  /** `panes`: those of the runtime, by whose terminals it is seen whether an id is another workspace's by now. */
  async place(workspaces: readonly Workspace[], panes: readonly Pick<Found, "id" | "term" | "made">[] = []): Promise<Workspace[]> {
    const all = this.#known.all(workspaces, panes, () => ({ checkout: null, next: 0 })), now = Date.now();
    for (const [at, known] of all.entries()) {
      const workspace = workspaces[at]!, by = placeOf(workspace);
      // what could not be read stays as it was
      if (by && (by !== known.asked || known.next <= now)) known.reading ??= this.#read(known, workspace, by).catch(() => {}).finally(() => { known.reading = undefined; });
    }
    const late = Promise.withResolvers<void>(), timer = setTimeout(late.resolve, LIMIT_MS);
    await Promise.race([Promise.all(all.flatMap(({ reading }) => reading ?? [])), late.promise]);
    clearTimeout(timer);
    // where nothing was ever found the runtime's own word is told, and that is of now
    this.#unread = new Set(workspaces.filter((workspace, at) => placeOf(workspace) !== all[at]!.by && !(workspace.repo && !all[at]!.checkout)).map(({ id }) => id));
    // git's word comes before the runtime's, so that one repository has one id
    return workspaces.map(({ worktrees, ...workspace }, at) => {
      const own = all[at]!.checkout, found = own?.repo, repo = workspace.repo ? { ...found ?? workspace.repo, told: true as const } : found, checkout = workspace.checkout ?? own?.top;
      // the runtime said the most it does there
      const isRead = all[at]!.by !== undefined && !this.#unread.has(workspace.id), can = !worktrees ? {} : !repo ? isRead ? { worktrees: "inside" as const } : {} : !repo.linked ? { worktrees: "starts" as const } : worktrees === "deletes" && checkout ? { worktrees, checkout } : {};
      const branch = branchIn(own?.head ?? "");
      return { ...workspace, repo, branch: branch ?? undefined, ...branch === null && { detached: true as const }, ...can };
    });
  }

  async #read(known: Known, { folder = "", repo: told }: Workspace, by: string): Promise<void> {
    const { reads } = this, { checkout: before } = known, isOther = by !== known.by;
    Object.assign(known, { asked: by, next: Date.now() + Math.min(AGAIN_MS, reads.holdsMs) });
    const still = before && await reads.again(before);
    // one that is in none may be made one, and what was one may be gone
    const found = isOther || !still ? await reads.look(folder) : null;
    // a shell that goes elsewhere moves no row of anybody's list, unless that is in another repository: one closes with all that hang together there
    known.checkout = found && (!still || told || found.repo.id !== still.repo.id) ? found : still ?? (before && { ...before, head: null });
    Object.assign(known, { by, next: Date.now() + reads.holdsMs });
  }
}

/** The checkout `folder` is in, or null outside of any. */
export async function checkoutOf(folder: string): Promise<Checkout | null> {
  // a link into a repository is in that repository, as git sees it
  for (let top = await realpath(folder).catch(() => resolve(folder)); ; top = dirname(top)) {
    const found = await checkoutAt(top);
    if (found || top === dirname(top)) return found;
  }
}

/** The checkout whose own folder is `top`. */
async function checkoutAt(top: string): Promise<Checkout | null> {
  // a main checkout has git's folder there; a worktree and a submodule have a file that names it
  for (const named of [null, await namedIn(top)]) {
    const git = named ?? join(top, ".git"), head = await firstLine(join(git, "HEAD"));
    if (head === null) continue;
    const common = await firstLine(join(git, "commondir")), own = common === null ? git : resolve(git, common);
    return { top, git: await realpath(git).catch(() => git), named, head, repo: { id: await realpath(own).catch(() => own), linked: common !== null } };
  }
  return null;
}

/** So far down repositories are looked for, and in so many folders of each depth: somebody may have opened their home folder. */
const DEEP = 2, MOST_FOLDERS = 2_000;
/** The main checkouts inside a folder that is in no repository itself. What lies inside one of them is its own matter. */
export async function repositoriesIn(folder: string): Promise<{ path: string; branch: string | null }[]> {
  const found: { path: string; branch: string | null }[] = [];
  let level = [await realpath(folder).catch(() => resolve(folder))];
  for (let deep = 0; deep < DEEP; deep++) {
    const below = await Promise.all(level.map(async (at) => (await readdir(at, { withFileTypes: true }).catch(() => [])).flatMap((one) => one.isDirectory() && !one.name.startsWith(".") && one.name !== "node_modules" ? [join(at, one.name)] : [])));
    const looked = await Promise.all(below.flat().sort().slice(0, MOST_FOLDERS).map(async (path) => ({ path, own: await checkoutAt(path) })));
    found.push(...looked.flatMap(({ path, own }) => own && !own.repo.linked ? [{ path, branch: branchIn(own.head ?? "") ?? null }] : []));
    level = looked.flatMap(({ path, own }) => own ? [] : [path]);
  }
  return found;
}

/** Where a `.git` file leads. Not to another machine: Windows signs in to one that a path names, and the file may be a stranger's. */
async function namedIn(top: string): Promise<string | null> {
  const path = /^gitdir: *(.+)$/.exec(await firstLine(join(top, ".git")) ?? "")?.[1];
  return path && !/^[\\/]{2}/.test(path) ? resolve(top, path) : null;
}

/** null while HEAD is at a commit of its own; undefined where the repository keeps its branches in another way (reftable), which only git reads. */
const branchIn = (head: string): string | null | undefined => /^[0-9a-f]{40,64}$/.test(head) ? null : /^ref: *refs\/heads\/(?!\.invalid$)(.+)$/.exec(head)?.[1];

/** The first line of a small file, or null where there is none. */
async function firstLine(path: string): Promise<string | null> {
  try {
    const { size } = await stat(path).then((found) => found.isFile() ? found : { size: Infinity });
    return size > 4_096 ? null : (await readFile(path, "utf8")).split(/\r?\n/, 1)[0]!.trim();
  } catch { return null; }
}
