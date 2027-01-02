import { mkdir, realpath, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Change, Workspace, Worktree } from "../wire/v1.ts";
import { Refusal } from "./ask.ts";
import { checkoutOf } from "./repos.ts";
import { folderName, type Found, type Reading } from "./runtime.ts";

/** herdr-core knows no worktrees: git makes, lists and deletes them here, as herdr does it itself, at the same places and with the same names. */

/** What git printed; where it refused, its own words. `most`: as long as it may take, where nothing is half done by its end. */
async function git(folder: string, args: readonly string[], most?: number): Promise<string> {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  const run = Bun.spawn(["git", "-C", folder, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", ...most && { timeout: most, killSignal: "SIGKILL" } });
  const [out, fault] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  if (run.exitCode !== 0) throw new Refusal(fault.trim() || "Git did not answer in time");
  return out;
}

type Checkout = Omit<Worktree, "open">;
/** `id`: git's own folder, which all checkouts of one repository share. The first of `all` is its own. */
interface Repository { id: string; root: string; all: Checkout[] }

const LISTS_MS = 10_000;
async function repositoryOf(folder: string): Promise<Repository> {
  const own = await checkoutOf(folder);
  if (!own) throw new Error(`${folder} is in no Git repository`);
  const list = (...how: string[]): Promise<string> => git(folder, ["worktree", "list", "--porcelain", ...how], LISTS_MS);
  // git before 2.36 knows no -z, and then no path has a line break
  const [text, end] = await list("-z").then((text) => [text, "\0"] as const, async (error: unknown) => {
    if (!/unknown switch/.test(String(error))) throw error;
    return [await list(), "\n"] as const;
  });
  const all = (await Promise.all(text.split(end + end).map(async (block): Promise<Checkout[]> => {
    const lines = block.split(end), of = (name: string): string | undefined => lines.find((line) => line === name || line.startsWith(`${name} `))?.slice(name.length + 1), path = of("worktree");
    // where a folder was moved and a link left in its place, git still tells the old one
    return path ? [{ path: await real(path), branch: of("branch")?.replace(/^refs\/heads\//, "") ?? null, ...of("detached") !== undefined && { detached: true as const }, ...of("prunable") !== undefined && { gone: true as const } }] : [];
  }))).flat();
  return { id: own.repo.id, root: all[0]!.path, all };
}

const real = async (path: string): Promise<string> => realpath(path).catch(() => path);
export const isIn = (folder: string, path: string): boolean => { const below = relative(folder, path); return below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below); };

/** By the path of a checkout, the workspace that is in it, the first of several. A repository of its own that lies inside is none of it. */
async function shownIn({ id, all }: Repository, workspaces: readonly Workspace[]): Promise<Map<string, Workspace>> {
  const found = await Promise.all(workspaces.map(async (workspace): Promise<[string, Workspace][]> => {
    if (!workspace.folder || (await checkoutOf(workspace.folder))?.repo.id !== id) return [];
    const folder = await real(workspace.folder), [path] = all.map(({ path }) => path).filter((path) => isIn(path, folder)).sort((a, b) => b.length - a.length);
    return path ? [[path, workspace]] : [];
  }));
  return new Map(found.flat().reverse());
}

const folderOf = ({ folder, name }: Workspace): string => {
  if (!folder) throw new Error(`${name} has no folder`);
  return folder;
};

export async function worktreesOf(workspace: Workspace, workspaces: readonly Workspace[]): Promise<Worktree[]> {
  const repository = await repositoryOf(folderOf(workspace)), shown = await shownIn(repository, workspaces);
  return repository.all.map((one) => { const open = shown.get(one.path)?.id; return { ...one, ...open !== undefined && { open } }; });
}

/** A branch as a folder and a workspace are called after it. */
const calledAfter = (branch: string): string => branch.replaceAll("/", "-");
/** What a new workspace on a checkout is called, and the word its terminals carry, which today's Ovis reads too. */
export interface Opens { folder: string; name: string; label: string; /** The word for the workspace it was made from, where that is on the main checkout: the new one stands under it. */ main?: string }
async function opens({ id, root }: Repository, folder: string, name: string): Promise<Opens> {
  const own = await checkoutOf(folder), found = own && await stat(own.git).catch(() => null);
  return { folder, name, label: JSON.stringify({ repo_key: id, repo_name: folderName(root), repo_root: root, checkout_path: folder, is_linked_worktree: folder !== root, git_id: found && `${found.dev}:${found.ino}:${found.birthtimeMs}` }) };
}

/** The word also says where a workspace works, so none that works in a folder below gets it. */
const under = async (repository: Repository, { folder }: Workspace, made: Opens): Promise<Opens> =>
  folder && await real(folder) === repository.root ? { ...made, main: (await opens(repository, repository.root, made.name)).label } : made;

/** How GitHub and GitLab call what somebody asks to be pulled. No clone has these by itself. */
export const PULLED = /^refs\/(?:pull|merge-requests)\/\d{1,10}\/head$/, ASKS_MS = 15_000, FETCH_MS = 40_000;
/** The commit that the forge has under such a name, brought here. No ref is made for it, not even for a moment: another fetch in the same repository would trip over that. And FETCH_HEAD is that of whichever fetch ended last, and others read it. */
async function pulled(folder: string, base: string): Promise<string> {
  const said = await git(folder, ["ls-remote", "origin", base], ASKS_MS), named = said.split("\n").map((line) => line.split("\t")).find(([, name]) => name === base)?.[0];
  await git(folder, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", base], FETCH_MS);
  const commit = named && await commitOf(folder, named);
  if (!commit) throw new Refusal("The pull request was changed just now. Start again");
  return commit;
}
/** Whether what is at `own` is only behind that commit. One that is neither that nor ahead of it is about something else, and is refused. */
async function isBehind(folder: string, own: string, commit: string, branch: string): Promise<boolean> {
  const within = (one: string, other: string): Promise<boolean> => git(folder, ["merge-base", "--is-ancestor", one, other], LISTS_MS).then(() => true, () => false);
  if (await within(commit, own)) return false;
  if (await within(own, commit)) return true;
  throw new Refusal(`There is already another branch called ${branch} here`);
}
const noFolder = (): Refusal => new Refusal("Ovis does not know the folder of this workspace yet. Start again in a moment");
const commitOf = (folder: string, name: string): Promise<string | null> => git(folder, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`], LISTS_MS).then((one) => one.trim(), () => null);

/** The commit a new branch is to begin at, fetched where `base` names a pull request; any other base is for git to know. A branch that is here already and only behind is brought up to it, as gh does it. */
export async function baseOf(folder: string | undefined, branch: string, base: string): Promise<string> {
  if (!PULLED.test(base)) return base;
  if (!folder) throw noFolder();
  const commit = await pulled(folder, base), own = await commitOf(folder, `refs/heads/${branch}`);
  // git moves none that is checked out, and then says itself where that is
  if (own && await isBehind(folder, own, commit, branch)) await git(folder, ["branch", "--quiet", "--force", "--", branch, commit], LISTS_MS).catch((error: Error) => { if (!/worktree|checked out|current branch/.test(error.message)) throw error; });
  return commit;
}
/** Refuses where the checkout in `folder` is not of the pull request that `base` names, but only of a branch called the same. */
export async function standsAt(folder: string | undefined, base: string): Promise<void> {
  if (!PULLED.test(base)) return;
  if (!folder) throw noFolder();
  const commit = await pulled(folder, base), own = await commitOf(folder, "HEAD");
  if (own) await isBehind(folder, own, commit, (await git(folder, ["rev-parse", "--abbrev-ref", "HEAD"], LISTS_MS)).trim());
}

/** Makes a checkout of a new branch, or of one that is there. */
export async function add(workspace: Workspace, { branch, base, name }: Extract<Change, { do: "new_worktree" }>): Promise<Opens> {
  const repository = await repositoryOf(folderOf(workspace)), { root } = repository, path = join(process.env["HOME"] || homedir(), ".herdr", "worktrees", folderName(root), calledAfter(branch));
  const there = await git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], LISTS_MS).then(() => true, () => false);
  // newer git would begin a branch without a commit
  if (!there && !base) await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], LISTS_MS).catch(() => { throw new Refusal("fatal: invalid reference: HEAD"); });
  await mkdir(dirname(path), { recursive: true });
  await git(root, ["worktree", "add", ...there ? ["--", path, branch] : ["-b", branch, "--", path, ...base ? [base] : []]]);
  return await under(repository, workspace, await opens(repository, await real(path), name ?? calledAfter(branch)));
}

/** The checkout at `path` as a workspace is opened on it, or the one that is on it by now. */
export async function open(workspace: Workspace, path: string, workspaces: readonly Workspace[]): Promise<Opens | Workspace> {
  const repository = await repositoryOf(folderOf(workspace)), found = repository.all.find((one) => one.path === path);
  if (!found || found.gone) throw new Error(`There is no worktree at ${path}`);
  return (await shownIn(repository, workspaces)).get(path) ?? await under(repository, workspace, await opens(repository, path, found.branch === null ? folderName(path) : calledAfter(found.branch)));
}

/** What tells who is where: the screens have it from their runtime, and the route of the SDK from herdr. */
interface Where {
  workspaces: readonly Pick<Workspace, "id" | "name" | "panes" | "folder">[];
  panes: readonly (Pick<Found, "id" | "folder" | "given" | "titled" | "shellIn"> & { agent: { name: string } | null })[];
}
/** Refuses where somebody in another workspace is in the checkout of this one, as an agent that was moved there: they would be left in a folder that is gone. */
export async function leavesNobody(workspace: string, checkout: string, { workspaces, panes }: Where): Promise<void> {
  const folder = await real(checkout), holds = async (at: string | undefined): Promise<boolean> => !!at && isIn(folder, await real(at));
  const inside = (await Promise.all(panes.map(async (pane) => await holds(pane.folder) || await holds(pane.shellIn) ? [pane] : []))).flat();
  const others = await Promise.all(workspaces.filter(({ id }) => id !== workspace).map(async (one) => {
    const there = inside.filter(({ id }) => one.panes.includes(id)), agents = there.flatMap(({ agent, given, titled }) => agent ? [given ?? titled ?? agent.name] : []);
    return there.length > 0 || await holds(one.folder) ? [agents.length > 0 ? `${one.name} (${agents.join(", ")})` : one.name] : [];
  }));
  if (others.flat().length > 0) throw new Error(`${folder} is also open in ${others.flat().join(", ")}. Close that first`);
}

/**
 * Deletes the checkout of a workspace, but for `force` none with changes that are saved nowhere else. It is moved aside in
 * one step and is deleted there, as by today's Ovis: git would stop halfway where a program still writes into it. `look`
 * tells what is open just before that, and `close` comes then.
 */
export async function remove(workspace: Workspace, { folder, force }: Extract<Change, { do: "delete_worktree" }>, look: () => Promise<Pick<Reading, "workspaces" | "panes">>, close: () => Promise<void>): Promise<void> {
  const { id, all } = await repositoryOf(folderOf(workspace)), at = all.findIndex(({ path }) => path === folder), own = await checkoutOf(folder);
  if (at < 1 || !own || !isIn(folder, await real(folderOf(workspace)))) throw new Error(`${workspace.name} is not on a worktree at ${folder} any more`);
  const within = all.find(({ path, gone }) => path !== folder && !gone && isIn(folder, path));
  if (within) throw new Error(`Another worktree is inside it, at ${within.path}. Delete that first`);
  const there = (name: string): Promise<boolean> => stat(join(own.git, name)).then(() => true, () => false);
  if (await there("locked") || dirname(own.git) !== join(id, "worktrees")) throw new Error(`Git keeps the worktree at ${folder} locked`);
  if (!force) {
    if (await git(folder, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"])) throw new Refusal(`'${folder}' contains modified or untracked files`);
    // what was committed in a submodule may be kept only there
    if (await there("modules") || /^160000 /m.test(await git(folder, ["ls-files", "--stage"]))) throw new Error(`There are Git submodules in ${folder}, and what was committed in them may be nowhere else`);
  }
  await leavesNobody(workspace.id, folder, await look());
  await close();
  const trash = `.ovis-trash-${process.pid}-${crypto.randomUUID()}`, aside = join(dirname(folder), trash), forgotten = join(id, trash);
  await rename(folder, aside);
  // what git knows of it, in one step too: half of it would be a broken checkout. Git itself would refuse where a program has made the folder again by now
  try { await rename(own.git, forgotten); } catch (error) {
    await rename(aside, folder).catch(() => { throw new Error(`Git still lists the worktree. Its files are at ${aside}`, { cause: error }); });
    throw error;
  }
  for (const gone of [aside, forgotten]) void rm(gone, { recursive: true, force: true }).catch(() => {});
}
