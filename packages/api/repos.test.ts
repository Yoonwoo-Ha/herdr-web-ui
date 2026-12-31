import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workspace } from "../wire/v1.ts";
import { repositoriesIn, Repos } from "./repos.ts";
import { baseOf, standsAt } from "./worktrees.ts";

function made(): { root: string; git: (folder: string, ...args: string[]) => void; [Symbol.dispose](): void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "repos-")));
  const git = (folder: string, ...args: string[]): void => {
    const { exitCode, stderr } = Bun.spawnSync(["git", "-C", join(root, folder), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    if (exitCode !== 0) throw new Error(String(stderr));
  };
  return { root, git, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) };
}
const workspace = (id: string, folder: string, more: Partial<Workspace> = {}): Workspace => ({ kind: "workspace", id, name: id, panes: [], tabs: [], folder, ...more });
const told = (workspaces: Workspace[]) => workspaces.map(({ id, repo, branch }) => [id, repo, branch]);

it("knows a repository's worktrees, their branches as they change, and what is in none", async () => {
  using here = made();
  const { root, git } = here;
  for (const folder of ["shop/src", "plain"]) mkdirSync(join(root, folder), { recursive: true });
  git("shop", "init", "-q", "-b", "main");
  git("shop", "commit", "-q", "--allow-empty", "-m", "one");
  git("shop", "worktree", "add", "-q", "-b", "feat/retry", "../retry");
  const repos = new Repos(), id = join(root, "shop/.git");
  const all = [workspace("main", join(root, "shop/src")), workspace("retry", join(root, "retry")), workspace("plain", join(root, "plain"))];
  expect(told(await repos.place(all))).toEqual([["main", { id, linked: false }, "main"], ["retry", { id, linked: true }, "feat/retry"], ["plain", undefined, undefined]]);

  // the runtime knows from which one of several a worktree was made
  expect((await repos.place([{ ...all[0]!, repo: { id: "its own", linked: false } }, all[1]!])).map(({ repo }) => repo)).toEqual([{ id, linked: false, told: true }, { id, linked: true }]);
  // herdr deletes only a checkout that it opened itself, and says so
  const can = async (worktrees?: Workspace["worktrees"]) => (await repos.place(all.map((one) => ({ ...one, ...worktrees && { worktrees } })))).map(({ worktrees }) => worktrees);
  expect([await can("deletes"), await can("starts"), await can()]).toEqual([["starts", "deletes", "inside"], ["starts", undefined, "inside"], [undefined, undefined, undefined]]);
  // which works further down in it, and has all of it deleted
  mkdirSync(join(root, "retry/src"));
  expect(await repos.place([workspace("below", join(root, "retry/src"), { worktrees: "deletes" })])).toMatchObject([{ folder: join(root, "retry/src"), checkout: join(root, "retry") }]);
  await repos.place(all);

  git("retry", "checkout", "-q", "-b", "fix/other");
  git("shop", "checkout", "-q", "--detach");
  // a shell that went into a worktree is still a shell of the main checkout's workspace
  expect(told(await repos.place([workspace("main", join(root, "retry")), all[1]!, all[2]!]))).toEqual([["main", { id, linked: false }, undefined], ["retry", { id, linked: true }, "fix/other"], ["plain", undefined, undefined]]);
  expect((await repos.place(all)).map(({ detached }) => detached)).toEqual([true, undefined, undefined]);
  // a folder may become a repository later
  git("plain", "init", "-q", "-b", "main");
  expect(told(await repos.place([all[2]!]))).toEqual([["plain", { id: join(root, "plain/.git"), linked: false }, "main"]]);
});

it("finds the main checkouts up to two folders down, and none that lies in another one, is hidden or is a worktree", async () => {
  using here = made();
  const { root, git } = here;
  for (const folder of ["daily/app", "daily/app/inner", "daily/group/site", "daily/group/more/deep", "daily/.hidden", "daily/node_modules/lib", "daily/plain"]) {
    mkdirSync(join(root, folder), { recursive: true });
    if (!folder.endsWith("plain")) git(folder, "init", "-q", "-b", "main");
  }
  git("daily/app", "commit", "-q", "--allow-empty", "-m", "one");
  git("daily/app", "worktree", "add", "-q", "-b", "fix", "../app-fix");
  git("daily/group/site", "checkout", "-q", "-b", "next");
  expect(await repositoriesIn(join(root, "daily"))).toEqual([{ path: join(root, "daily/app"), branch: "main" }, { path: join(root, "daily/group/site"), branch: "next" }]);
  expect(await repositoriesIn(join(root, "daily/plain"))).toEqual([]);
  expect(await repositoriesIn(join(root, "gone"))).toEqual([]);
});

it("follows a link to the repository its folder is in", async () => {
  using here = made();
  const { root, git } = here;
  mkdirSync(join(root, "shop/src"), { recursive: true });
  git("shop", "init", "-q", "-b", "main");
  symlinkSync(join(root, "shop/src"), join(root, "link"), "junction");
  expect(told(await new Repos().place([workspace("link", join(root, "link"))]))).toEqual([["link", { id: join(root, "shop/.git"), linked: false }, "main"]]);
});

it("takes the runtime's word where git's files say nothing", async () => {
  using here = made();
  const { root } = here, repo = { id: "/gone/.git", linked: true };
  mkdirSync(join(root, "odd"));
  writeFileSync(join(root, "odd/.git"), "gitdir: //elsewhere/share\n");
  expect(told(await new Repos().place([workspace("gone", join(root, "gone"), { repo }), workspace("odd", join(root, "odd"))]))).toEqual([["gone", { ...repo, told: true }, undefined], ["odd", undefined, undefined]]);
});

it("begins a branch at the pull request its base names, and not at another branch of that name", async () => {
  using here = made();
  const { root, git } = here, commit = (folder: string, of: string): string => Bun.spawnSync(["git", "-C", join(root, folder), "rev-parse", of]).stdout.toString().trim();
  mkdirSync(join(root, "forge"));
  git("forge", "init", "-q", "-b", "main");
  git("forge", "commit", "-q", "--allow-empty", "-m", "one");
  git("forge", "clone", "-q", ".", "../shop");
  git("forge", "commit", "-q", "--allow-empty", "-m", "theirs");
  git("forge", "update-ref", "refs/pull/42/head", "HEAD");
  const pulled = commit("forge", "HEAD"), shop = join(root, "shop"), of = (branch: string, base = "refs/pull/42/head") => baseOf(shop, branch, base).catch((error: Error) => error.message);
  expect(await of("fix/cart")).toBe(pulled);
  expect(await of("fix/cart", "v1.2")).toBe("v1.2");
  expect(await of("fix/cart", "refs/pull/7/head")).toMatch(/couldn't find remote ref/);
  // one that is only behind comes along, as with gh: it has nothing of its own
  git("shop", "branch", "behind", "main");
  expect([await of("behind"), commit("shop", "behind")]).toEqual([pulled, pulled]);
  // one with more on top is that branch too, and keeps it
  git("shop", "checkout", "-q", "-b", "ahead", pulled);
  git("shop", "commit", "-q", "--allow-empty", "-m", "more");
  const more = commit("shop", "ahead");
  expect([await of("ahead"), commit("shop", "ahead")]).toEqual([pulled, more]);
  const stands = () => standsAt(shop, "refs/pull/42/head").then(() => "it does", (error: Error) => error.message);
  expect(await stands()).toBe("it does");
  // where it is checked out nothing is moved from under its files
  git("shop", "checkout", "-q", "main");
  const old = commit("shop", "main");
  expect([await of("main"), commit("shop", "main"), await stands()]).toEqual([pulled, old, "it does"]);
  git("shop", "commit", "-q", "--allow-empty", "-m", "mine");
  expect([await of("main"), await stands()]).toEqual(Array(2).fill("There is already another branch called main here"));
});

it("begins several pull requests at once, each at its own commit, and leaves no ref of them", async () => {
  using here = made();
  const { root, git } = here, shop = join(root, "shop"), said = (folder: string, ...args: string[]): string => Bun.spawnSync(["git", "-C", join(root, folder), ...args]).stdout.toString().trim();
  mkdirSync(join(root, "forge"));
  git("forge", "init", "-q", "-b", "main");
  git("forge", "commit", "-q", "--allow-empty", "-m", "one");
  git("forge", "clone", "-q", ".", "../shop");
  const numbers = Array.from({ length: 12 }, (_, at) => at + 1);
  for (const number of numbers) { git("forge", "commit", "-q", "--allow-empty", "-m", `pull ${number}`); git("forge", "update-ref", `refs/pull/${number}/head`, "HEAD"); }
  const wanted = numbers.map((number) => said("forge", "rev-parse", `refs/pull/${number}/head`));
  // whoever else fetches reads that
  writeFileSync(join(shop, ".git/FETCH_HEAD"), "another's");
  expect(await Promise.all(numbers.map((number) => baseOf(shop, `fix/${number}`, `refs/pull/${number}/head`)))).toEqual(wanted);
  expect(readFileSync(join(shop, ".git/FETCH_HEAD"), "utf8")).toBe("another's");
  expect(said("shop", "for-each-ref", "--format=%(refname)").split("\n").sort()).toEqual(["refs/heads/main", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
}, 20_000);
