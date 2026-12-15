import { expect, it } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutFactsOf, invalidateRepositoryCache, readGitDir, repositoryOf } from "./worktrees.ts";
import { testGitEnv } from "../../scripts/test-git.ts";

it("reads a repository through the git it is given, and names no path from this disk", async () => {
  const asked: string[][] = [];
  const run = async (cwd: string, args: string[]) => {
    asked.push([cwd, ...args]);
    if (args[0] === "rev-parse") return { ok: true, stdout: "/srv/lab/wt\n/srv/lab/.git\n/srv/lab/.git/worktrees/wt\n", stderr: "" };
    return { ok: true, stdout: "worktree /srv/lab\0HEAD abc\0branch refs/heads/main\0\0worktree /srv/lab/wt\0HEAD def\0branch refs/heads/fix\0\0", stderr: "" };
  };
  const repository = await repositoryOf("/srv/lab/wt/src", { run, real: (path) => path });
  expect(repository).toMatchObject({ repo_key: "/srv/lab/.git", repo_name: "lab", repo_root: "/srv/lab", checkout: "/srv/lab/wt", git_dir: "/srv/lab/.git/worktrees/wt" });
  expect(repository.checkouts.map((checkout) => checkout.path)).toEqual(["/srv/lab", "/srv/lab/wt"]);
  expect(asked.every(([cwd]) => cwd === "/srv/lab/wt/src")).toBe(true);
});

it("resolves gitdir directly from .git, computes checkoutFactsOf without worktree list, and invalidates repositoryOf cache on changes", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ovis-wt-unit-")));
  try {
    const repo = join(dir, "app");
    const linked = join(dir, "wt-a");
    const linked2 = join(dir, "wt-b");
    const runGit = (...args: string[]) => Bun.spawnSync(["git", ...args], { env: testGitEnv(), stdout: "pipe", stderr: "pipe" });
    expect(runGit("init", "-q", "-b", "main", repo).exitCode).toBe(0);
    writeFileSync(join(repo, "README.md"), "hello\n");
    expect(runGit("-C", repo, "add", ".").exitCode).toBe(0);
    expect(runGit("-C", repo, "commit", "-q", "-m", "init").exitCode).toBe(0);
    expect(runGit("-C", repo, "worktree", "add", "-q", "-b", "feat/a", linked).exitCode).toBe(0);

    expect(readGitDir(repo)).toBe(realpathSync(join(repo, ".git")));
    expect(readGitDir(linked)).toBe(realpathSync(join(repo, ".git", "worktrees", "wt-a")));
    expect(readGitDir(dir)).toBeNull();

    const mainFacts = await checkoutFactsOf(repo);
    expect(mainFacts.facts).toEqual({
      repo_key: realpathSync(join(repo, ".git")),
      repo_name: "app",
      repo_root: repo,
      checkout_path: repo,
      is_linked_worktree: false,
    });
    const linkedFacts = await checkoutFactsOf(linked);
    expect(linkedFacts.facts).toEqual({
      repo_key: realpathSync(join(repo, ".git")),
      repo_name: "app",
      repo_root: repo,
      checkout_path: linked,
      is_linked_worktree: true,
    });
    expect(readGitDir(linked)).toBe(linkedFacts.git_dir);

    // Cache hit returns the exact same cached object when nothing changed on disk.
    const first = await repositoryOf(repo);
    const second = await repositoryOf(repo);
    expect(second).toBe(first);

    // Explicit invalidation forces a fresh read.
    invalidateRepositoryCache(first.repo_key);
    const third = await repositoryOf(repo);
    expect(third).not.toBe(first);
    expect(third.checkouts.map((c) => c.path)).toEqual([repo, linked]);

    // Adding a worktree outside Ovis invalidates the cache via filesystem stamp.
    expect(runGit("-C", repo, "worktree", "add", "-q", "-b", "feat/b", linked2).exitCode).toBe(0);
    const fourth = await repositoryOf(repo);
    expect(fourth).not.toBe(third);
    expect(fourth.checkouts.map((c) => c.path)).toEqual([repo, linked, linked2]);
  } finally {
    invalidateRepositoryCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
