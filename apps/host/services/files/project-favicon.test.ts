import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fsp from "node:fs/promises";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clearProjectFaviconCache, findProjectFavicon, setProjectFaviconCacheTtl } from "./project-favicon.ts";
import { testGitEnv } from "../../../../scripts/test-git.ts";

const tempRoots: string[] = [];
function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempRoots.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const env = { ...testGitEnv() };
  delete env["GIT_DIR"];
  delete env["GIT_WORK_TREE"];
  delete env["GIT_INDEX_FILE"];
  const res = Bun.spawnSync(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-C", cwd, ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
}

afterEach(() => {
  clearProjectFaviconCache();
  setProjectFaviconCacheTtl();
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("findProjectFavicon", () => {
  it("picks the highest-priority image candidate in parallel and caches by root", async () => {
    const root = tempDir("ovis-favicon-");
    mkdirSync(join(root, "public"), { recursive: true });
    mkdirSync(join(root, "assets"), { recursive: true });
    writeFileSync(join(root, "assets", "logo.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(root, "public", "favicon.svg"), "<svg/>");

    const statSpy = spyOn(fsp, "stat");
    try {
      const first = await findProjectFavicon(root);
      expect(first).toMatchObject({ path: join(root, "public", "favicon.svg"), name: "favicon.svg", kind: "image" });
      const callsAfterFirst = statSpy.mock.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Repeat call is served from cache with 0 fs stat calls.
      const second = await findProjectFavicon(root);
      expect(second).toEqual(first);
      expect(statSpy.mock.calls.length).toBe(callsAfterFirst);
    } finally {
      statSpy.mockRestore();
    }
  });

  it("shares favicon discovery across worktrees of the same git repository", async () => {
    const base = tempDir("ovis-favicon-wt-");
    const repo = join(base, "repo");
    const wt = join(base, "wt-feature");
    mkdirSync(join(repo, "public"), { recursive: true });
    writeFileSync(join(repo, "public", "favicon.svg"), "<svg/>");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "worktree", "add", "-q", "-b", "feature", wt);

    const statSpy = spyOn(fsp, "stat");
    try {
      const mainIcon = await findProjectFavicon(repo);
      expect(mainIcon?.path).toBe(join(repo, "public", "favicon.svg"));
      const callsAfterMain = statSpy.mock.calls.length;

      // Second worktree uses the shared hint to bound its scan to [0..hintIdx] while preserving priority.
      const wtIcon = await findProjectFavicon(wt);
      expect(wtIcon?.path).toBe(join(wt, "public", "favicon.svg"));
      expect(statSpy.mock.calls.length - callsAfterMain).toBeLessThan(10);
    } finally {
      statSpy.mockRestore();
    }
  });

  it("does not treat a sibling worktree's negative result or lower-priority icon as authoritative", async () => {
    const base = tempDir("ovis-favicon-none-");
    const repo = join(base, "repo");
    const wt = join(base, "wt-own");
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "README.md"), "# none\n");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "worktree", "add", "-q", "-b", "feature-icon", wt);
    writeFileSync(join(wt, "favicon.svg"), "<svg/>");

    expect(await findProjectFavicon(repo)).toBeNull();
    // Sibling worktree with its own favicon still finds it despite main checkout having none.
    const wtIcon = await findProjectFavicon(wt);
    expect(wtIcon?.path).toBe(join(wt, "favicon.svg"));
  });

  it("returns null for relative paths and respects TTL expiration", async () => {
    expect(await findProjectFavicon("relative/path")).toBeNull();
    const root = tempDir("ovis-favicon-ttl-");
    setProjectFaviconCacheTtl(15);
    expect(await findProjectFavicon(root)).toBeNull();
    writeFileSync(join(root, "favicon.svg"), "<svg/>");
    const deadline = Date.now() + 2_000;
    let found = await findProjectFavicon(root);
    while (!found && Date.now() < deadline) {
      await Bun.sleep(5);
      found = await findProjectFavicon(root);
    }
    expect(found?.name).toBe("favicon.svg");
  });
});
