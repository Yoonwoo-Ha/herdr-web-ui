import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testGitEnv } from "../../../../scripts/test-git.ts";
import { asAnotherAccounts } from "./git-refusal.fixture.ts";
import { listOpenPullRequests, normalizeRemoteKey, parseGitTarget, type OpenWorkspaceContext } from "./git-start.ts";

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
});
