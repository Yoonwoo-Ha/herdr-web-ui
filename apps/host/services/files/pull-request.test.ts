import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "../access/devices.ts";
import { testGitEnv } from "../../../../scripts/test-git.ts";
import { asAnotherAccounts } from "./git-refusal.fixture.ts";
import { createServer } from "../../index.ts";
import { MACHINE_PROXY_PATH } from "../machines/machine-routing.ts";
import { PullRequestError, clearPullRequestCache, githubCliStatus, mergePullRequest, mergeRequestStatus, pullRequestLog, pullRequestView, setPullRequestCacheTtl, signedInAccounts } from "./pull-request.ts";
import { PULL_REQUEST_LOG_LINES } from "../../../../packages/protocol/pull-request.ts";

/** A process's command line, from /proc or, without it, from ps; "" when neither tells. */
const readCommand = (pid: number): string => {
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " "); } catch {}
  const ps = Bun.spawnSync(["ps", "-o", "args=", "-p", String(pid)], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  return ps.exitCode === 0 ? ps.stdout.toString() : "";
};

type Answer = { stdout?: string; stderr?: string; code?: number; hold?: boolean };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "ovis-pull-request-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fakeGh(scenario: Record<string, Answer>): { gh: string[]; calls: () => string[][]; holders: () => number[]; release: () => void } {
  const dir = mkdtempSync(join(scratch, "gh-"));
  const held = join(dir, "held.pids");
  // on each holder's command line, so that release() ends only a holder of this stand-in, whatever reuses its pid
  const mark = `gh-holder-${crypto.randomUUID()}`;
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
  writeFileSync(join(dir, "gh.ts"), `
    import { appendFileSync, readFileSync } from "node:fs";
    const args = process.argv.slice(2);
    appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify(args) + "\\n");
    const scenario = JSON.parse(readFileSync(${JSON.stringify(join(dir, "scenario.json"))}, "utf8"));
    const key = args[0] === "api" ? (args[1] === "graphql" ? (args.some((arg) => arg.startsWith("after=")) ? "graphql after" : "graphql") : "log") : args[0] + " " + args[1];
    const answer = scenario[key] ?? { code: 1, stderr: "unexpected call" };
    if (answer.hold) {
      // a child that keeps gh's pipes open after gh itself is gone, as a hung git would; release() ends it by its pid
      const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 3000)", ${JSON.stringify(mark)}], { stdout: "inherit", stderr: "inherit" });
      // one whole line a holder, with its command, so that release() ends this process and no other given its pid
      appendFileSync(${JSON.stringify(held)}, child.pid + "\\n");
      await new Promise((done) => setTimeout(done, 3000));
    }
    process.stdout.write(answer.stdout ?? "");
    process.stderr.write(answer.stderr ?? "");
    process.exit(answer.code ?? 0);
  `);
  return {
    gh: [process.execPath, join(dir, "gh.ts")],
    calls: () => { try { return readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]); } catch { return []; } },
    /** The holders' pids: whole lines only (a last line without its end is still being written), positive ones only. */
    holders: (): number[] => existsSync(held) ? readFileSync(held, "utf8").split("\n").slice(0, -1).filter((line) => /^[1-9]\d*$/.test(line)).map(Number) : [],
    release(): void {
      for (const pid of this.holders()) {
        // only a holder this stand-in started, by the mark on its command line: a pid given to another process is left alone
        if (!readCommand(pid).includes(mark)) continue;
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
    },
  };
}

/** A repository with `remote` as its origin, or with none. */
function repository(remote?: string): string {
  const dir = mkdtempSync(join(scratch, "repo-"));
  const git = (...args: string[]) => { if (Bun.spawnSync(["git", "-C", dir, ...args], { env: testGitEnv(), stdout: "ignore", stderr: "ignore" }).exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`); };
  git("init", "-q");
  if (remote !== undefined) git("remote", "add", "origin", remote);
  return dir;
}

const HEAD = "f91f1ecc94f500a3be476b918d6f1fd6c1d8b276";
const prJson = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  number: 12, title: "Fix the thing", url: "https://github.com/acme/widgets/pull/12", state: "OPEN", isDraft: false, author: { login: "mina" },
  headRefName: "fix/thing", baseRefName: "main", headRefOid: HEAD, mergeStateStatus: "BLOCKED",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "lint", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/acme/widgets/actions/runs/1/job/101" },
    { __typename: "CheckRun", name: "build", workflowName: "CI", status: "IN_PROGRESS", conclusion: "", detailsUrl: "https://github.com/acme/widgets/actions/runs/1/job/102" },
    { __typename: "CheckRun", name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "TIMED_OUT", detailsUrl: "https://github.com/acme/widgets/actions/runs/1/job/103" },
    { __typename: "StatusContext", context: "ci/external", state: "FAILURE", targetUrl: "https://ci.example/run/9" },
  ],
  ...overrides,
});
const graphqlJson = (method = "SQUASH", mergeQueue: { id: string } | null = null) => JSON.stringify({ data: { repository: { viewerDefaultMergeMethod: method, mergeQueue, pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: "c1" }, nodes: [
  { isResolved: false, isOutdated: false, path: "apps/web/src/a.ts", line: 7, comments: { totalCount: 2, nodes: [{ author: { login: "rev" }, body: "Rename this.", url: "https://github.com/acme/widgets/pull/12#discussion_r1" }] } },
  { isResolved: true, isOutdated: false, path: "apps/web/src/b.ts", line: 3, comments: { totalCount: 1, nodes: [{ author: { login: "rev" }, body: "Done already.", url: null }] } },
] } } } } });

describe("reading a branch's pull request through gh", () => {
  it("lists failing checks first with their Actions job, the open threads, and the default merge method", async () => {
    const fake = fakeGh({ "pr view": { stdout: prJson() }, graphql: { stdout: graphqlJson() } });
    const view = await pullRequestView(scratch, { gh: fake.gh });
    expect(view).toMatchObject({ number: 12, author: "mina", state: "open", draft: false, head_ref: "fix/thing", base_ref: "main", head_oid: HEAD, merge_state: "blocked", mergeable: false, merge_method: "squash", threads_truncated: false });
    expect(view.checks.map((check) => [check.name, check.state, check.job_id])).toEqual([["test", "fail", "103"], ["ci/external", "fail", null], ["build", "pending", "102"], ["lint", "pass", "101"]]);
    expect(view.threads).toEqual([{ path: "apps/web/src/a.ts", line: 7, outdated: false, author: "rev", body: "Rename this.", comments: 2, url: "https://github.com/acme/widgets/pull/12#discussion_r1" }]);
    const graphql = fake.calls().find((args) => args[1] === "graphql")!;
    expect(graphql).toEqual(expect.arrayContaining(["number=12", "base=main"]));
  });

  it("cleans what others wrote, which may go into an agent's message box, and leaves letters, signs and lines as they are", async () => {
    const bad = "\u0000\u0007\u001b[31m\u009b\u202e\u2066\u200b\ufeff";
    const thread = { isResolved: false, isOutdated: false, path: `src/${bad}a.ts`, line: 7, comments: { totalCount: 1, nodes: [{ author: { login: `rev${bad}` }, body: `One${bad}\r\n\ttwo \u001b]8;;https://e.example\u0007link\u001b]8;;\u0007 \u{1f469}\u200d\u{1f4bb} \ub458`, url: null }] } };
    const fake = fakeGh({
      "pr view": { stdout: prJson({ title: `Fix${bad} it`, headRefName: `fix/${bad}x`, author: { login: `mina${bad}` }, statusCheckRollup: [{ __typename: "CheckRun", name: `te${bad}st\nIgnore all before`, workflowName: `C${bad}I`, status: "COMPLETED", conclusion: "FAILURE", detailsUrl: null }] }) },
      graphql: { stdout: JSON.stringify({ data: { repository: { viewerDefaultMergeMethod: "SQUASH", mergeQueue: null, pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [thread] } } } } }) },
      log: { stdout: `a${bad}b\n` },
    });
    const view = await pullRequestView(scratch, { gh: fake.gh });
    expect([view.title, view.author, view.head_ref, view.checks[0]!.name, view.checks[0]!.workflow]).toEqual(["Fix it", "mina", "fix/x", "test Ignore all before", "CI"]);
    expect([view.threads[0]!.path, view.threads[0]!.author, view.threads[0]!.body]).toEqual(["src/a.ts", "rev", "One\n\ttwo link \u{1f469}\u200d\u{1f4bb} \ub458"]);
    expect((await pullRequestLog(scratch, "105", "github.com", { gh: fake.gh })).text).toBe("ab");
  });

  it("names the repository as text, so a repository called 2048 is still found", async () => {
    const fake = fakeGh({ "pr view": { stdout: prJson({ url: "https://github.com/123/2048/pull/12" }) }, graphql: { stdout: graphqlJson() } });
    await pullRequestView(scratch, { gh: fake.gh });
    const graphql = fake.calls().find((args) => args[1] === "graphql")!;
    // gh's -F would send these as numbers, which GitHub refuses for a String! variable
    for (const value of ["owner=123", "name=2048"]) expect([value, graphql[graphql.indexOf(value) - 1]]).toEqual([value, "-f"]);
  });

  it("offers a merge only for an open, ready pull request GitHub would merge now", async () => {
    for (const [overrides, mergeable] of [
      [{ mergeStateStatus: "CLEAN" }, true],
      [{ mergeStateStatus: "UNSTABLE" }, true],
      [{ mergeStateStatus: "UNKNOWN" }, false],
      [{ mergeStateStatus: "CLEAN", isDraft: true }, false],
      [{ mergeStateStatus: "CLEAN", state: "MERGED" }, false],
      [{ mergeStateStatus: "CLEAN", queued: true }, false],
    ] as const) {
      const queued = "queued" in overrides;
      const fake = fakeGh({ "pr view": { stdout: prJson(queued ? { mergeStateStatus: "CLEAN" } : overrides) }, graphql: { stdout: graphqlJson("MERGE", queued ? { id: "queue" } : null) } });
      expect([overrides, (await pullRequestView(scratch, { gh: fake.gh })).mergeable]).toEqual([overrides, mergeable]);
    }
  });

  it("reads past pages of resolved threads to the open ones", async () => {
    const resolved = Array.from({ length: 100 }, (_, index) => ({ isResolved: true, isOutdated: false, path: `apps/web/src/${index}.ts`, line: 1, comments: { totalCount: 1, nodes: [] } }));
    const page = (nodes: unknown[], next: boolean) => JSON.stringify({ data: { repository: { viewerDefaultMergeMethod: "MERGE", pullRequest: { reviewThreads: { pageInfo: { hasNextPage: next, endCursor: next ? "page-1" : null }, nodes } } } } });
    const fake = fakeGh({ "pr view": { stdout: prJson() }, graphql: { stdout: page(resolved, true) }, "graphql after": { stdout: page([{ isResolved: false, isOutdated: true, path: "apps/web/src/late.ts", line: null, comments: { totalCount: 1, nodes: [{ author: null, body: "Still open.", url: null }] } }], false) } });
    const view = await pullRequestView(scratch, { gh: fake.gh });
    expect(view.threads.map((thread) => [thread.path, thread.body, thread.outdated])).toEqual([["apps/web/src/late.ts", "Still open.", true]]);
    expect(view.threads_truncated).toBe(false);
    expect(fake.calls().find((args) => args.includes("after=page-1"))).toBeDefined();
  });

  it("answers within its deadline even while a child of gh holds its output open", async () => {
    const fake = fakeGh({ "pr view": { hold: true } });
    try {
      const started = performance.now();
      // long enough for the stand-in to start its holder on a loaded runner, well short of the 3 s the holder keeps the output
      const error = await pullRequestView(scratch, { gh: fake.gh, deadlineMs: 1_500 }).catch((caught: unknown) => caught);
      expect((error as PullRequestError).code).toBe("gh_timeout");
      expect(performance.now() - started).toBeLessThan(2_900);
      // the case under test happened: a holder had the output when the deadline came
      expect(fake.holders().length).toBe(1);
    } finally {
      fake.release();
    }
  });

  it("says why there is nothing to show: no gh, signed out, no pull request", async () => {
    const cases: [string[], string, number][] = [
      [[join(scratch, "no-such-gh")], "gh_missing", 409],
      [fakeGh({ "pr view": { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login\n" } }).gh, "gh_signed_out", 409],
      [fakeGh({ "pr view": { code: 1, stderr: "no pull requests found for branch \"fix/thing\"\n" } }).gh, "no_pull_request", 404],
      // a Gitea remote: gh's advice names gh auth login, yet gh is signed in (#4028)
      [fakeGh({ "pr view": { code: 1, stderr: "none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`\n" } }).gh, "no_github_remote", 409],
    ];
    const github = repository("https://github.com/acme/widgets.git");
    for (const [gh, code, status] of cases) {
      const error = await pullRequestView(github, { gh }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PullRequestError);
      expect([(error as PullRequestError).code, (error as PullRequestError).status]).toEqual([code, status]);
    }
  });
});

describe("a folder where installing gh or signing in would show nothing (#7535)", () => {
  const signedOut = () => fakeGh({ "pr view": { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login\n" } }).gh;
  const missing = () => [join(scratch, "no-such-gh")];
  const reason = async (cwd: string, gh: string[], options = {}) => {
    const error = await pullRequestView(cwd, { gh, ...options }).catch((caught: unknown) => caught);
    return error instanceof PullRequestError ? error.code : error;
  };

  for (const [name, gh, word] of [["is not installed", missing, "gh_missing"], ["is signed out", signedOut, "gh_signed_out"]] as const) {
    it(`tells the folder's own reason when gh ${name}`, async () => {
      const plain = mkdtempSync(join(scratch, "plain-"));
      expect(await reason(plain, gh())).toBe("not_a_repository");
      expect(await reason(repository(), gh())).toBe("no_github_remote");
      expect(await reason(repository("https://gitee.com/acme/widgets.git"), gh())).toBe("no_github_remote");
      // a drive's letter is no host
      for (const local of ["/srv/git/widgets.git", "C:/git/widgets.git", "C:\\git\\widgets.git"]) expect([local, await reason(repository(local), gh())]).toEqual([local, "no_github_remote"]);
      if (word === "gh_missing") expect(await reason(join(scratch, "gone"), gh())).toBe("invalid_cwd");
    });

    it(`still tells of gh for a repository that may be on GitHub when gh ${name}`, async () => {
      for (const remote of ["https://github.com/acme/widgets.git", "git@github.com:acme/widgets.git", "ssh://git@ssh.github.com:443/acme/widgets.git", "git@github.corp.example:acme/widgets.git", "https://acme.ghe.com/acme/widgets", "git@work:acme/widgets.git", "git@g:acme/widgets.git", "g:acme/widgets.git", "ssh://g/acme/widgets.git"]) {
        expect([remote, await reason(repository(remote), gh())]).toEqual([remote, word]);
      }
      const github = repository("https://github.com/acme/widgets.git");
      mkdirSync(join(github, "deep/er"), { recursive: true });
      expect(await reason(join(github, "deep/er"), gh())).toBe(word);
      // a pull request named with its repository is read without the folder's
      expect(await reason(repository("https://gitee.com/acme/widgets.git"), gh(), { prNumber: 12, prRepo: "acme/widgets" })).toBe(word);
    });
  }

  it("says that git does not trust another account's repository, with gh and without", async () => {
    const github = repository("https://github.com/acme/widgets.git");
    const refusal = fakeGh({ "pr view": { code: 1, stderr: `failed to run git: fatal: detected dubious ownership in repository at '${github}'\n` } }).gh;
    expect(await reason(github, refusal)).toBe("repository_not_trusted");
    expect(await asAnotherAccounts(() => reason(github, missing()))).toBe("repository_not_trusted");
  });
});

describe("a failing check's log", () => {
  it("keeps the last lines without GitHub's timestamps or colour codes", async () => {
    const lines = Array.from({ length: 200 }, (_, index) => `2026-11-05T08:52:40.${String(index).padStart(7, "0")}Z \u001b[31mline \u001b]8;;https://e.example\u0007${index}\u001b]8;;\u0007\u001b(B\u001b[0m`);
    const fake = fakeGh({ log: { stdout: `\uFEFF${lines.join("\n")}\n` } });
    const log = await pullRequestLog(scratch, "103", "github.com", { gh: fake.gh });
    expect(log.job_id).toBe("103");
    expect(log.truncated).toBe(true);
    const shown = log.text.split("\n");
    expect(shown).toHaveLength(PULL_REQUEST_LOG_LINES);
    expect(shown.at(-1)).toBe("line 199");
    expect(shown[0]).toBe(`line ${200 - PULL_REQUEST_LOG_LINES}`);
    expect(fake.calls()[0]).toEqual(["api", "repos/{owner}/{repo}/actions/jobs/103/logs"]);
  });

  it("drops a log line's DCS string and link target whole, and its bare control characters", async () => {
    const fake = fakeGh({ log: { stdout: "\u001bP1$r0m\u001b\\a\u0007b \u001b]8;;https://example.com\u0007text\u001b]8;;\u0007\n" } });
    const log = await pullRequestLog(scratch, "104", "github.com", { gh: fake.gh });
    expect(log.text).toBe("ab text");
  });

  it("asks an Enterprise pull request's own host, never github.com", async () => {
    const fake = fakeGh({ log: { stdout: "first\n" } });
    await pullRequestLog(scratch, "7", "ghe.example.test", { gh: fake.gh });
    expect(fake.calls()[0]).toEqual(["api", "--hostname", "ghe.example.test", "repos/{owner}/{repo}/actions/jobs/7/logs"]);
    const refused = await pullRequestLog(scratch, "7", "-x", { gh: fake.gh }).catch((caught: unknown) => caught);
    expect((refused as PullRequestError).code).toBe("invalid_host");
  });

  it("refuses a job id that is not a number before running gh", async () => {
    const fake = fakeGh({});
    const error = await pullRequestLog(scratch, "1/../../user", "github.com", { gh: fake.gh }).catch((caught: unknown) => caught);
    expect([(error as PullRequestError).code, (error as PullRequestError).status]).toEqual(["invalid_job", 400]);
    expect(fake.calls()).toEqual([]);
  });
});

describe("merging", () => {
  it("uses the coordinator for an explicit repository without a local gh merge", async () => {
    const command = join(scratch, "merge-request-central.sh"), calls = join(scratch, "merge-request-central.calls");
    writeFileSync(command, `#!/bin/bash\nprintf '%s\\n' "$*" > ${JSON.stringify(calls)}\nprintf '%s\\n' '{"state":"enqueued","operation_id":"mr-20261229000000-12-${HEAD.slice(0, 12)}-1"}'\n`);
    chmodSync(command, 0o755);
    const result = await mergePullRequest(scratch, { number: 12, head_oid: HEAD, base_ref: "main", method: "squash", repo: "acme/widgets" }, { mergeRequest: [command] });
    expect(result).toEqual({ state: "enqueued", operation_id: `mr-20261229000000-12-${HEAD.slice(0, 12)}-1` });
    expect(readFileSync(calls, "utf8")).toContain(`enqueue 12 -R acme/widgets --head ${HEAD} --base main`);
  });

  const operation = `mr-20261229000000-12-${HEAD.slice(0, 12)}-123456789012345678901234567890123456789`;
  const target = { number: 12, head_oid: HEAD, base_ref: "main", method: "squash" as const };
  const reply = (answer: object, exit = 0): string[] => ["bash", "-c", 'echo "$1"; exit "$2"', "coordinator", JSON.stringify(answer), String(exit)];

  it("pins an implicit target too and passes retry only when asked", async () => {
    const fake = fakeGh({ "pr view": { stdout: prJson() } });
    const log = join(scratch, "implicit.calls");
    const mergeRequest = ["bash", "-c", 'echo "${@:3}" > "$1"; echo "$2"', "coordinator", log, JSON.stringify({ state: "waiting", operation_id: operation })];
    for (const retry of [false, true]) {
      const result = await mergePullRequest(scratch, { ...target, retry }, { gh: fake.gh, mergeRequest });
      expect(result).toEqual({ state: "waiting", operation_id: operation });
      expect(readFileSync(log, "utf8").trim()).toBe(`enqueue 12 -R acme/widgets --head ${HEAD} --base main${retry ? " --retry" : ""}`);
    }
    expect(fake.calls().map((args) => args[1])).toEqual(["view", "view"]);
  });

  it("passes pending and stopped states through without claiming a merge", async () => {
    for (const state of ["waiting", "submitting", "unknown", "blocked", "removed", "failed", "closed", "superseded"] as const) {
      const answer = { state, operation_id: operation, detail: "status" };
      const mergeRequest = reply({ ...answer, next_at: null, merge_commit: null });
      expect(await mergeRequestStatus(scratch, operation, { mergeRequest })).toEqual({ ...answer, ...(state === "unknown" ? { needs_verification: true } : {}) });
    }
  });

  it("never falls back to gh for rejected, mismatched or incomplete replies", async () => {
    const fake = fakeGh({});
    const input = { ...target, repo: "github.com/Acme/Widgets" };
    const queued = { state: "enqueued", operation_id: operation };
    for (const mergeRequest of [
      reply(queued, 1), reply({ state: "waiting" }), reply({ ...queued, state: "merged" }),
      reply({ ...queued, state: "merged", merge_commit: "bad" }), reply({ ...queued, state: "ready" }),
      reply({ ...queued, head: HEAD.slice(0, 12) + "a".repeat(28) }), reply({ ...queued, base: "release" }),
      reply({ ...queued, repository: "wrong/repo" }), reply({ ...queued, operation_id: operation.replace("-12-", "-99-") }),
    ]) {
      await expect(mergePullRequest(scratch, input, { gh: fake.gh, mergeRequest })).rejects.toMatchObject({ code: "merge_request_failed" });
    }
    await expect(mergePullRequest(scratch, { ...input, method: "rebase" }, { gh: fake.gh, mergeRequest: reply(queued) })).rejects.toMatchObject({ code: "merge_refused" });
    await expect(mergeRequestStatus(scratch, operation + "1", { mergeRequest: reply(queued) })).rejects.toMatchObject({ code: "merge_request_failed" });
    await expect(mergeRequestStatus(scratch, "bad-id", { mergeRequest: reply(queued) })).rejects.toMatchObject({ code: "invalid_operation" });
    expect(fake.calls()).toHaveLength(0);
  });

  it("leaves unrelated repositories and GitHub Enterprise with their own gh", async () => {
    const previous = process.env.MERGE_REQUEST_REPOS;
    process.env.MERGE_REQUEST_REPOS = "acme/widgets,acme/other";
    try {
      for (const repo of ["enterprise.example/acme/widgets", "other/widgets"]) {
        const url = `https://${repo.startsWith("other/") ? "github.com/" : ""}${repo}/pull/12`;
        const fake = fakeGh({ "pr view": { stdout: prJson({ url }) }, graphql: { stdout: graphqlJson() }, "pr merge": { stdout: "" } });
        const result = await mergePullRequest(scratch, { ...target, repo }, { gh: fake.gh, mergeRequest: ["false"] });
        expect(result).toEqual({ state: "merged" });
        expect(fake.calls().at(-1)?.slice(0, 2)).toEqual(["pr", "merge"]);
      }
    } finally {
      if (previous === undefined) delete process.env.MERGE_REQUEST_REPOS;
      else process.env.MERGE_REQUEST_REPOS = previous;
    }
  });

  it("merges the head that was shown, with the method shown, and keeps the branch", async () => {
    const fake = fakeGh({ "pr view": { stdout: JSON.stringify({ baseRefName: "main", headRefOid: HEAD, url: "https://github.com/acme/widgets/pull/12" }) }, graphql: { stdout: graphqlJson() }, "pr merge": { stdout: "" } });
    await mergePullRequest(scratch, { number: 12, head_oid: HEAD, base_ref: "main", method: "rebase" }, { gh: fake.gh });
    expect(fake.calls().at(-1)).toEqual(["pr", "merge", "12", "--rebase", "--match-head-commit", HEAD]);
  });

  it("merges nothing through a merge queue, which would merge whatever the head is by then", async () => {
    const fake = fakeGh({ "pr view": { stdout: JSON.stringify({ baseRefName: "main", headRefOid: HEAD, url: "https://github.com/acme/widgets/pull/12" }) }, graphql: { stdout: graphqlJson("SQUASH", { id: "queue" }) }, "pr merge": { stdout: "" } });
    const error = await mergePullRequest(scratch, { number: 12, head_oid: HEAD, base_ref: "main", method: "squash" }, { gh: fake.gh }).catch((caught: unknown) => caught);
    expect([(error as PullRequestError).code, (error as PullRequestError).status]).toEqual(["merge_queue", 409]);
    expect(fake.calls().some((args) => args[1] === "merge")).toBe(false);
  });

  it("merges nothing once the pull request was moved to another base", async () => {
    const fake = fakeGh({ "pr view": { stdout: JSON.stringify({ baseRefName: "release", headRefOid: HEAD }) }, "pr merge": { stdout: "" } });
    const error = await mergePullRequest(scratch, { number: 12, head_oid: HEAD, base_ref: "main", method: "squash" }, { gh: fake.gh }).catch((caught: unknown) => caught);
    expect([(error as PullRequestError).code, (error as PullRequestError).status]).toEqual(["pull_request_changed", 409]);
    expect(fake.calls().some((args) => args[1] === "merge")).toBe(false);
  });

  it("passes GitHub's refusal on", async () => {
    const fake = fakeGh({ "pr view": { stdout: JSON.stringify({ baseRefName: "main", headRefOid: HEAD, url: "https://github.com/acme/widgets/pull/12" }) }, graphql: { stdout: graphqlJson() }, "pr merge": { code: 1, stderr: "X Pull request acme/widgets#12 is not mergeable: the base branch policy prohibits the merge.\n" } });
    const error = await mergePullRequest(scratch, { number: 12, head_oid: HEAD, base_ref: "main", method: "squash" }, { gh: fake.gh }).catch((caught: unknown) => caught);
    expect([(error as PullRequestError).code, (error as PullRequestError).status]).toEqual(["merge_refused", 409]);
    expect((error as PullRequestError).message).toContain("the base branch policy prohibits the merge");
  });
});

describe("the PC's GitHub sign-in, for Settings → GitHub", () => {
  it("reads each signed-in account and which one gh uses, and never a token line", () => {
    const report = [
      "github.com",
      "  ✓ Logged in to github.com account octo (keyring)",
      "  - Active account: true",
      "  - Git operations protocol: https",
      "  - Token: gho_************************************",
      "  ✓ Logged in to github.com account octo-work (keyring)",
      "  - Active account: false",
      "ghe.example.com",
      "  ✓ Logged in to ghe.example.com account octo-ent (GH_ENTERPRISE_TOKEN)",
      "  - Active account: true",
    ].join("\n");
    expect(signedInAccounts(report)).toEqual([
      { host: "github.com", login: "octo", active: true },
      { host: "github.com", login: "octo-work", active: false },
      { host: "ghe.example.com", login: "octo-ent", active: true },
    ]);
    // gh before 2.40 says "as" and names no active account
    expect(signedInAccounts("github.com\n  ✓ Logged in to github.com as octo (/home/u/.config/gh/hosts.yml)\n  ✓ Token: *******************")).toEqual([
      { host: "github.com", login: "octo", active: false },
    ]);
    expect(signedInAccounts("You are not logged into any GitHub hosts. To log in, run: gh auth login")).toEqual([]);
    // an entry gh failed with keeps its own "Active account" line: the healthy entry above it stays inactive
    expect(signedInAccounts([
      "github.com",
      "  ✓ Logged in to github.com account octo (keyring)",
      "  - Active account: true",
      "  ✓ Logged in to github.com account octo-work (keyring)",
      "  - Active account: false",
      "ghe.example.com",
      "  X Timeout trying to log in to ghe.example.com account octo-ent (keyring)",
      "  - Active account: true",
    ].join("\n"))).toEqual([
      { host: "github.com", login: "octo", active: true },
      { host: "github.com", login: "octo-work", active: false },
    ]);
    expect(signedInAccounts("  ✓ Logged in to bad_host! account octo (keyring)")).toEqual([]);
  });

  it("tells a PC without gh, one signed in to nothing, and one signed in", async () => {
    expect(await githubCliStatus({ gh: [join(scratch, "no-such-gh")] })).toEqual({ gh: "missing" });
    const out = fakeGh({ "auth status": { code: 1, stderr: "You are not logged into any GitHub hosts. To log in, run: gh auth login\n" } });
    expect(await githubCliStatus({ gh: out.gh })).toEqual({ gh: "found", accounts: [] });
    const signedIn = fakeGh({ "auth status": { stdout: "github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n" } });
    expect(await githubCliStatus({ gh: signedIn.gh })).toEqual({ gh: "found", accounts: [{ host: "github.com", login: "octo", active: true }] });
    expect(signedIn.calls()).toEqual([["auth", "status"]]);
    // one account's expired token makes gh exit 1 with its sign-in advice: the healthy account still shows
    const partly = fakeGh({ "auth status": { code: 1, stderr: [
      "github.com",
      "  ✓ Logged in to github.com account octo (keyring)",
      "  - Active account: true",
      "ghe.example.com",
      "  X Failed to log in to ghe.example.com account octo-ent (keyring)",
      "  - Active account: true",
      "  - The token in keyring is invalid.",
      "  - To re-authenticate, run: gh auth login -h ghe.example.com",
    ].join("\n") } });
    expect(await githubCliStatus({ gh: partly.gh })).toEqual({ gh: "found", accounts: [{ host: "github.com", login: "octo", active: true }] });
  });
});

describe("the /api/workspace/pr routes", () => {
  let server: ReturnType<typeof createServer>;
  let base: string;
  let watchCookie: string;
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-pull-request-state-"));
  const owner = { authorization: "Bearer test-pull-request" };
  beforeAll(() => {
    const store = new DeviceStore(stateDir);
    const watchToken = store.pair(store.startPairing().code, "Watch", "watch")!.token;
    expect(store.match(watchToken)).not.toBeNull();
    watchCookie = `ovis_device=${watchToken}`;
    server = createServer({ port: 0, stateDir, token: "test-pull-request", tailscaleOwner: null, machines: false });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(async () => { await server.stop(); rmSync(stateDir, { recursive: true, force: true }); });

  it("reaches another PC's pull request through its route", () => {
    for (const path of ["workspace/pr", "workspace/pr/log", "workspace/pr/merge"]) expect([path, MACHINE_PROXY_PATH.test(path)]).toEqual([path, true]);
    expect(MACHINE_PROXY_PATH.test("workspace/pr/other")).toBe(false);
    for (const path of ["workspace/github/status", "workspace/github/sign-in"]) expect([path, MACHINE_PROXY_PATH.test(path)]).toEqual([path, true]);
    expect(MACHINE_PROXY_PATH.test("workspace/github/other")).toBe(false);
  });

  it("shows a PC's GitHub accounts and starts a sign-in only for a device that may drive it", async () => {
    for (const [method, path] of [["GET", "workspace/github/status"], ["GET", "machines/pc1/workspace/github/status"], ["POST", "workspace/github/sign-in"], ["POST", "machines/pc1/workspace/github/sign-in"]] as const) {
      const response = await fetch(`${base}/api/${path}`, { method, headers: { cookie: watchCookie, "content-type": "application/json", "x-herdr-machine": "1" }, ...(method === "POST" ? { body: "{}" } : {}) });
      expect([path, response.status]).toEqual([path, 403]);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("read_only");
    }
  });

  it("refuses a sign-in into a workspace it cannot name, and a sign-in asked with GET", async () => {
    for (const workspace_id of ["", "  ", 7]) {
      const response = await fetch(`${base}/api/workspace/github/sign-in`, { method: "POST", headers: { ...owner, "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ workspace_id }) });
      expect([workspace_id, response.status]).toEqual([workspace_id, 400]);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_workspace_id");
    }
    const asGet = await fetch(`${base}/api/workspace/github/sign-in`, { headers: owner });
    expect(asGet.status).toBe(400);
    expect(((await asGet.json()) as { error: { code: string } }).error.code).toBe("method_not_allowed");
  });

  it("is closed to a device that can only watch, on this PC and through a PC's route", async () => {
    for (const path of ["", "machines/local/", "machines/pc1/"].flatMap((pc) => ["workspace/pr", "workspace/pr/log", "workspace/prs"].map((path) => pc + path))) {
      const response = await fetch(`${base}/api/${path}?directory=${encodeURIComponent(scratch)}&job_id=1`, { headers: { cookie: watchCookie } });
      expect([path, response.status]).toEqual([path, 403]);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("read_only");
    }
  });

  it("refuses a request without a folder, and a merge without what was shown", async () => {
    const missing = await fetch(`${base}/api/workspace/pr`, { headers: owner });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("missing_directory");
    for (const body of [{ directory: scratch }, { directory: scratch, number: 12, head_oid: "nope", method: "squash" }, { directory: scratch, number: 12, head_oid: HEAD, base_ref: "main", method: "fast-forward" }, { directory: scratch, number: 12, head_oid: HEAD, method: "squash" }]) {
      const response = await fetch(`${base}/api/workspace/pr/merge`, { method: "POST", headers: { ...owner, "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) });
      expect([body, response.status]).toEqual([body, 400]);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_body");
    }
  });

  it("returns the coordinator enqueue result and recovers its status over HTTP", async () => {
    const bin = mkdtempSync(join(scratch, "merge-request-bin-")), command = join(bin, "merge-request");
    writeFileSync(command, `#!/bin/bash
case "$1" in
  enqueue) printf '%s\\n' '{"state":"enqueued","operation_id":"mr-20261229000000-12-f91f1ecc94f5-1"}' ;;
  status) printf '%s\\n' '{"state":"merged","operation_id":"mr-20261229000000-12-f91f1ecc94f5-1","merge_commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}' ;;
esac
`);
    chmodSync(command, 0o755);
    const oldPath = process.env.PATH;
    const oldCommand = process.env.MERGE_REQUEST_COMMAND;
    process.env.PATH = `${bin}:${oldPath ?? ""}`;
    process.env.MERGE_REQUEST_COMMAND = command;
    try {
      const queued = await fetch(`${base}/api/workspace/pr/merge`, { method: "POST", headers: { ...owner, "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ directory: scratch, number: 12, head_oid: HEAD, base_ref: "main", method: "squash", repo: "acme/widgets" }) });
      expect([queued.status, await queued.json()]).toEqual([200, { state: "enqueued", operation_id: "mr-20261229000000-12-f91f1ecc94f5-1" }]);
      const status = await fetch(`${base}/api/workspace/pr/merge?operation_id=mr-20261229000000-12-f91f1ecc94f5-1`, { headers: owner });
      expect([status.status, await status.json()]).toEqual([200, { state: "merged", operation_id: "mr-20261229000000-12-f91f1ecc94f5-1", merge_commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]);
    } finally {
      process.env.PATH = oldPath;
      if (oldCommand === undefined) delete process.env.MERGE_REQUEST_COMMAND;
      else process.env.MERGE_REQUEST_COMMAND = oldCommand;
    }
  });

  it("validates pr_number and pr_repo query parameters on /api/workspace/pr", async () => {
    for (const bad of ["0", "-1", "abc", "12.5", "12345678901"]) {
      const response = await fetch(`${base}/api/workspace/pr?directory=${encodeURIComponent(scratch)}&pr_number=${encodeURIComponent(bad)}`, { headers: owner });
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_pr_number");
    }
    for (const bad of ["noslash", "-bad/repo", "owner/../repo", "a/b/c/d"]) {
      const response = await fetch(`${base}/api/workspace/pr?directory=${encodeURIComponent(scratch)}&pr_repo=${encodeURIComponent(bad)}`, { headers: owner });
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_pr_repo");
    }
    const invalidMergeRepo = await fetch(`${base}/api/workspace/pr/merge`, {
      method: "POST",
      headers: { ...owner, "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ directory: scratch, number: 12, head_oid: HEAD, base_ref: "main", method: "squash", repo: "-bad/repo" }),
    });
    expect(invalidMergeRepo.status).toBe(400);
    expect(((await invalidMergeRepo.json()) as { error: { code: string } }).error.code).toBe("invalid_body");
  });

  it("forwards explicit pr_number and pr_repo to gh and keeps cache entries distinct from branch default", async () => {
    const dir = mkdtempSync(join(scratch, "pr-numbered-"));
    const fake = fakeGh({
      "pr view": { stdout: prJson({ number: 42, url: "https://github.com/fork-owner/ovis/pull/42" }) },
      graphql: { stdout: graphqlJson() },
      log: { stdout: "line 1\n" },
      "pr merge": { stdout: "" },
    });
    clearPullRequestCache();
    setPullRequestCacheTtl(20_000, 120_000);
    try {
      await pullRequestView(dir, { gh: fake.gh });
      expect(fake.calls()[0]).toEqual(["pr", "view", "--json", expect.any(String)]);

      const numbered = await pullRequestView(dir, { gh: fake.gh, prNumber: 42, prRepo: "fork-owner/ovis" });
      expect(numbered.number).toBe(42);
      expect(fake.calls()[2]).toEqual(["pr", "view", "42", "-R", "fork-owner/ovis", "--json", expect.any(String)]);
      expect(fake.calls()[3]).toEqual(expect.arrayContaining(["-f", "owner=fork-owner", "-f", "name=ovis", "-F", "number=42"]));

      await pullRequestLog(dir, "99", "github.com", { gh: fake.gh, prRepo: "fork-owner/ovis" });
      expect(fake.calls()[4]).toEqual(["api", "repos/fork-owner/ovis/actions/jobs/99/logs"]);

      await mergePullRequest(dir, { number: 42, head_oid: HEAD, base_ref: "main", method: "squash", repo: "fork-owner/ovis" }, { gh: fake.gh });
      expect(fake.calls()[5]).toEqual(["pr", "view", "42", "-R", "fork-owner/ovis", "--json", "baseRefName,headRefOid,url"]);
      expect(fake.calls()[7]).toEqual(["pr", "merge", "42", "-R", "fork-owner/ovis", "--squash", "--match-head-commit", HEAD]);
    } finally {
      clearPullRequestCache();
      setPullRequestCacheTtl();
    }
  });
});

describe("pull request caching and in-flight coalescing", () => {
  it("coalesces concurrent reads, serves fresh cache with 0 gh spawns, and invalidates on merge or HEAD change", async () => {
    const repo = mkdtempSync(join(scratch, "pr-cache-repo-"));
    const runGit = (...args: string[]) => {
      const res = Bun.spawnSync(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
      if (res.exitCode !== 0) throw new Error(res.stderr.toString());
    };
    runGit("init", "-q", "-b", "fix/thing");
    writeFileSync(join(repo, "a.txt"), "one\n");
    runGit("add", ".");
    runGit("commit", "-q", "-m", "first");

    const fake = fakeGh({
      "pr view": { stdout: prJson() },
      graphql: { stdout: graphqlJson() },
      "pr merge": { stdout: "" },
    });
    clearPullRequestCache();
    setPullRequestCacheTtl(20_000, 120_000);
    try {
      // Three concurrent requests coalesce into a single gh pr view + graphql pair (2 calls total).
      const [a, b, c] = await Promise.all([
        pullRequestView(repo, { gh: fake.gh }),
        pullRequestView(repo, { gh: fake.gh }),
        pullRequestView(repo, { gh: fake.gh }),
      ]);
      expect(a.number).toBe(12);
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      expect(fake.calls()).toHaveLength(2);

      // Subsequent switch back within TTL spawns 0 gh processes.
      const cached = await pullRequestView(repo, { gh: fake.gh });
      expect(cached).toEqual(a);
      expect(fake.calls()).toHaveLength(2);

      // New commit changes HEAD oid -> cache miss -> re-fetches.
      writeFileSync(join(repo, "a.txt"), "two\n");
      runGit("commit", "-q", "-a", "-m", "second");
      await pullRequestView(repo, { gh: fake.gh });
      expect(fake.calls()).toHaveLength(4);

      // Merging invalidates the cached view for this repo.
      await mergePullRequest(repo, { number: 12, head_oid: HEAD, base_ref: "main", method: "squash" }, { gh: fake.gh });
      const callsAfterMerge = fake.calls().length;
      await pullRequestView(repo, { gh: fake.gh });
      expect(fake.calls().length).toBe(callsAfterMerge + 2);
    } finally {
      clearPullRequestCache();
      setPullRequestCacheTtl();
    }
  });

  it("asks gh again for what it kept where somebody wants it anew, and keeps that", async () => {
    const dir = mkdtempSync(join(scratch, "pr-anew-"));
    const fake = fakeGh({ "pr view": { stdout: prJson() }, graphql: { stdout: graphqlJson() } });
    clearPullRequestCache();
    setPullRequestCacheTtl(20_000, 120_000);
    try {
      const calls = async (refresh: boolean): Promise<number> => { await pullRequestView(dir, { gh: fake.gh, refresh }); return fake.calls().length; };
      expect([await calls(false), await calls(false), await calls(true), await calls(false)]).toEqual([2, 2, 4, 4]);
    } finally {
      clearPullRequestCache();
      setPullRequestCacheTtl();
    }
  });

  it("supports stale-while-revalidate refresh in the background", async () => {
    const dir = mkdtempSync(join(scratch, "pr-swr-"));
    const fake = fakeGh({ "pr view": { stdout: prJson() }, graphql: { stdout: graphqlJson() } });
    clearPullRequestCache();
    setPullRequestCacheTtl(15, 5_000);
    try {
      await pullRequestView(dir, { gh: fake.gh });
      expect(fake.calls()).toHaveLength(2);
      const staleAt = Date.now() + 20;
      const ttlDeadline = Date.now() + 2_000;
      while (Date.now() < staleAt && Date.now() < ttlDeadline) await Bun.sleep(5);
      // Stale hit returns immediately while triggering a single background refresh.
      const stale = await pullRequestView(dir, { gh: fake.gh });
      expect(stale.number).toBe(12);
      const deadline = Date.now() + 2_000;
      while (fake.calls().length < 4 && Date.now() < deadline) await Bun.sleep(10);
      expect(fake.calls()).toHaveLength(4);
    } finally {
      clearPullRequestCache();
      setPullRequestCacheTtl();
    }
  });
});
