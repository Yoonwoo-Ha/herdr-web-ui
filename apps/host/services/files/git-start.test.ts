import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testGitEnv } from "../../../../scripts/test-git.ts";
import { asAnotherAccounts } from "./git-refusal.fixture.ts";
import { cloneRefusal, cloneRepository, listOpenPullRequests, normalizeRemoteKey, parseGitTarget, type OpenWorkspaceContext } from "./git-start.ts";

describe("parseGitTarget", () => {
  it("parses GitHub shorthand owner/repo", () => {
    expect(parseGitTarget("ovis-sh/herdr")).toEqual({
      kind: "repo",
      host: "github",
      host_name: "GitHub",
      repo: "ovis-sh/herdr",
      repo_name: "herdr",
      remote_key: "github.com/ovis-sh/herdr",
      clone_url: "https://github.com/ovis-sh/herdr.git",
      ssh_url: "git@github.com:ovis-sh/herdr.git",
    });
  });

  it("parses GitHub PR and Issue URLs", () => {
    expect(parseGitTarget("https://github.com/ovis-sh/ovis/pull/6727/files")).toMatchObject({
      kind: "pr",
      host: "github",
      repo: "ovis-sh/ovis",
      number: 6727,
      fetch_ref: "refs/pull/6727/head",
    });
    expect(parseGitTarget("https://github.com/ovis-sh/ovis/issues/585#issuecomment-123")).toMatchObject({
      kind: "issue",
      host: "github",
      repo: "ovis-sh/ovis",
      number: 585,
    });
  });

  it("parses GitLab MR and Issue URLs including nested groups", () => {
    expect(parseGitTarget("https://gitlab.com/acme/core/payments/-/merge_requests/142")).toMatchObject({
      kind: "pr",
      host: "gitlab",
      repo: "acme/core/payments",
      repo_name: "payments",
      number: 142,
      fetch_ref: "refs/merge-requests/142/head",
    });
    expect(parseGitTarget("https://gitlab.com/acme/payments/-/issues/19")).toMatchObject({
      kind: "issue",
      host: "gitlab",
      repo: "acme/payments",
      number: 19,
    });
  });

  it("parses SSH and HTTPS repo URLs and rejects invalid or credentialed URLs", () => {
    expect(parseGitTarget("git@github.com:ovis-sh/ovis.git")).toMatchObject({
      kind: "repo",
      remote_key: "github.com/ovis-sh/ovis",
    });
    expect(parseGitTarget("https://user:pass@github.com/ovis-sh/ovis.git")).toBeNull();
    expect(parseGitTarget("not a valid url!!!")).toBeNull();
  });

  it("normalizes SSH and HTTPS remotes identically", () => {
    expect(normalizeRemoteKey("git@github.com:Ovis-SH/Ovis.git")).toBe("github.com/ovis-sh/ovis");
    expect(normalizeRemoteKey("https://github.com/ovis-sh/ovis.git")).toBe("github.com/ovis-sh/ovis");
    expect(normalizeRemoteKey("ssh://git@github.com/ovis-sh/ovis")).toBe("github.com/ovis-sh/ovis");
  });
});

describe("a clone that git refuses", () => {
  it("tells why, and not that it began", () => {
    const refusal = (...lines: string[]) => { const { code, message } = cloneRefusal(["Cloning into '/home/me/shop'...", ...lines, ""].join("\n")); return [code, message]; };
    expect(refusal("fatal: could not read Username for 'https://github.com': terminal prompts disabled")).toEqual(["clone_denied", "There is no such repository, or git on this PC may not read it. (fatal: could not read Username for 'https://github.com': terminal prompts disabled)"]);
    expect(refusal("remote: Repository not found.", "fatal: repository 'https://github.com/acme/none/' not found")[0]).toBe("clone_denied");
    expect(refusal("error: 5 bytes of body are still expected", "fatal: early EOF")).toEqual(["clone_failed", "fatal: early EOF"]);
  });
});

describe("a clone", () => {
  it("does not call a folder of this PC that may not be written a repository without rights", () => {
    const code = (line: string) => cloneRefusal(`Cloning into '/srv/shop'...\n${line}\n`).code;
    expect(code("fatal: could not create work tree dir '/srv/shop': Permission denied")).toBe("clone_failed");
    expect(code("error: unable to create file a.ts: Permission denied")).toBe("clone_failed");
    expect(code("git@github.com: Permission denied (publickey).")).toBe("clone_denied");
  });

  it("runs once for a folder, and one that fails takes away only what it made", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-clone-"))), forge = join(root, "forge"), goes = join(root, "goes"), target = join(root, "work/shop"), before = process.env["GIT_CONFIG_GLOBAL"];
    try {
      const git = (...args: string[]): void => { if (Bun.spawnSync(["git", "-C", forge, ...args], { env: testGitEnv() }).exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`); };
      mkdirSync(forge);
      git("init", "-q", "-b", "main");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
      // it answers once `goes` is there, and has only acme/shop
      writeFileSync(join(root, "ssh"), `#!/bin/sh\nfor last; do :; done\nwhile [ ! -e '${goes}' ]; do sleep 0.05; done\ncase "$last" in *acme/shop*) exec git upload-pack '${forge}';; esac\necho 'ERROR: Repository not found.' >&2; exit 1\n`, { mode: 0o755 });
      writeFileSync(join(root, "gitconfig"), `[core]\n\tsshCommand = ${join(root, "ssh")}\n[url "git@forge.test:"]\n\tinsteadOf = https://forge.test/\n`);
      process.env["GIT_CONFIG_GLOBAL"] = join(root, "gitconfig");
      const clone = (repo: string, target_dir: string) => cloneRepository({ clone_url: `https://forge.test/acme/${repo}.git`, ssh_url: null, target_dir }).then(({ path }) => path, (error: { code: string }) => error.code);
      const first = clone("shop", target);
      const deadline = Date.now() + 10_000;
      while (!existsSync(target)) { if (Date.now() > deadline) throw new Error("the clone did not begin"); await Bun.sleep(5); }
      // the same folder by another name too
      symlinkSync(join(root, "work"), join(root, "link"));
      expect(await Promise.race([Promise.all([clone("shop", target), clone("none", target), clone("shop", join(root, "link/shop"))]), Bun.sleep(5_000)])).toEqual(["clone_running", "clone_running", "clone_running"]);
      // git empties the folder of a clone that fails, with all that lies in it
      expect(await Promise.race([Promise.all([clone("shop", join(target, "inner")), clone("shop", join(root, "work"))]), Bun.sleep(5_000)])).toEqual(["clone_running", "clone_running"]);
      writeFileSync(goes, "");
      expect(await first).toBe(target);
      expect(existsSync(join(target, ".git/HEAD"))).toBe(true);
      expect(await clone("shop", target)).toBe(target);
      // of one that failed nothing is left, and what was there before stays
      // over SSH git gets it all and then can't write its files, and keeps what it has: the other way begins without that
      writeFileSync(join(forge, ".gitattributes"), "*.txt filter=once\n");
      writeFileSync(join(forge, "a.txt"), "a\n");
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "two");
      writeFileSync(join(root, "gitconfig"), `[core]\n\tsshCommand = ${join(root, "ssh")}\n[url "git@forge.test:"]\n\tinsteadOf = https://forge.test/\n[filter "once"]\n\trequired\n\tsmudge = "[ -e '${join(root, "tried")}' ] && cat || { touch '${join(root, "tried")}'; exit 1; }"\n`);
      expect(await cloneRepository({ clone_url: "https://forge.test/acme/shop.git", ssh_url: "git@forge.test:acme/shop.git", target_dir: join(root, "work/twice") }).then(({ cloned_via }) => cloned_via, (error: Error) => error.message)).toBe("https");
      expect([existsSync(join(root, "tried")), existsSync(join(root, "work/twice/a.txt"))]).toEqual([true, true]);
      expect([await clone("none", join(root, "work/none")), existsSync(join(root, "work/none")), await clone("none", target), existsSync(join(target, ".git/HEAD"))]).toEqual(["clone_denied", false, "target_exists", true]);
    } finally {
      if (before === undefined) delete process.env["GIT_CONFIG_GLOBAL"]; else process.env["GIT_CONFIG_GLOBAL"] = before;
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("open pull requests on a PC without gh (#7535)", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "ovis-overview-")));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const workspace = (remote?: string): OpenWorkspaceContext => {
    const cwd = mkdtempSync(join(scratch, "ws-"));
    const git = (...args: string[]) => { if (Bun.spawnSync(["git", "-C", cwd, ...args], { env: testGitEnv(), stdout: "ignore", stderr: "ignore" }).exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`); };
    if (remote !== undefined) { git("init", "-q"); git("remote", "add", "origin", remote); }
    return { workspace_id: cwd, label: "ws", cwd, pane_id: null, is_linked_worktree: false };
  };
  const warning = async (...workspaces: OpenWorkspaceContext[]) => (await listOpenPullRequests(workspaces, true, null)).cli_warning?.code ?? null;

  it("asks for gh only when a workspace is a GitHub repository", async () => {
    const plain = workspace(), gitee = workspace("https://gitee.com/acme/widgets.git");
    expect(await warning()).toBeNull();
    expect(await warning(plain, gitee)).toBeNull();
    expect(await warning(plain, gitee, workspace("git@github.com:acme/widgets.git"))).toBe("gh_missing");
    // a pull request an agent spoke of is on GitHub whatever its workspace is
    expect(await warning({ ...plain, session_prs: [{ repo: "acme/widgets", number: 3 }] })).toBe("gh_missing");
  });

  it("leads nobody to an address of gh that is none of the web", async () => {
    const gh = join(scratch, "gh"), row = (number: number, url: string) => ({ number, url, title: "One", headRefName: "fix", baseRefName: "main", state: "OPEN", isDraft: false });
    writeFileSync(gh, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify([row(1, "javascript:alert(1)"), row(2, "https://github.com/acme/linked/pull/2")])}\nEOF\n`, { mode: 0o755 });
    const { items } = await listOpenPullRequests([workspace("https://github.com/acme/linked.git")], true, gh);
    expect(items.map(({ url }) => url).sort()).toEqual(["https://github.com/acme/linked/pull/1", "https://github.com/acme/linked/pull/2"]);
  });

  it("names a repository that git does not trust instead of finding none", async () => {
    const mine = workspace("https://github.com/acme/widgets.git");
    const read = await asAnotherAccounts(() => listOpenPullRequests([mine], true, null));
    expect(read.cli_warning?.code).toBe("repository_not_trusted");
    expect(read.cli_warning?.message).toContain(mine.cwd);
  });

  it("names the repository to trust, not the folder in it that the workspace is in", async () => {
    const mine = workspace("https://github.com/acme/widgets.git");
    const inside = join(mine.cwd, "it's (deep)/er");
    mkdirSync(inside, { recursive: true });
    const read = await asAnotherAccounts(() => listOpenPullRequests([{ ...mine, cwd: inside }], true, null));
    // trusting the folder inside would leave git refusing it
    expect(read.cli_warning?.message).toContain(`(${mine.cwd})`);
  });

  it("says that git is missing where there is none", async () => {
    const read = Bun.spawnSync([process.execPath, "-e", `const { listOpenPullRequests } = await import(${JSON.stringify(join(import.meta.dir, "git-start.ts"))}); console.log(JSON.stringify((await listOpenPullRequests([${JSON.stringify(workspace())}])).cli_warning));`],
      { env: { ...process.env, PATH: scratch }, stdout: "pipe", stderr: "pipe" });
    expect(JSON.parse(read.stdout.toString())).toEqual({ code: "git_unavailable", message: "git is not installed on this PC." });
  });

  it("says so too at an address, and before anything is made for a clone", async () => {
    const target = join(scratch, "no-git/web");
    const run = Bun.spawnSync([process.execPath, "-e", `const { resolveGitTarget, cloneRepository } = await import(${JSON.stringify(join(import.meta.dir, "git-start.ts"))});
      const why = ({ code, status }) => [code, status];
      console.log(JSON.stringify([await resolveGitTarget("acme/web", []).catch(why), await cloneRepository({ clone_url: "https://github.com/acme/web.git", target_dir: ${JSON.stringify(target)} }).catch(why)]));`],
    { env: { ...process.env, PATH: scratch }, stdout: "pipe", stderr: "pipe" });
    expect(JSON.parse(run.stdout.toString())).toEqual([["git_unavailable", 409], ["git_unavailable", 409]]);
    expect(existsSync(join(target, ".."))).toBe(false);
  });
});
