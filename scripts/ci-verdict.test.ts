import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// ci.yml's CI verdict: the one required check. Its decision step runs here with each needed job's result planted.
type Step = { id?: string; name?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string>; "continue-on-error"?: boolean; "timeout-minutes"?: number };
type Job = { name?: string; needs?: string[]; if?: string; uses?: string; permissions?: Record<string, string>; outputs?: Record<string, string>; strategy?: { matrix?: { shard?: string[] } }; steps?: Step[] };
const root = fileURLToPath(new URL("../", import.meta.url));
const ci = Bun.YAML.parse(readFileSync(`${root}.github/workflows/ci.yml`, "utf8")) as { jobs: Record<string, Job> };
const verdict = ci.jobs["verdict"]!;
const decide = verdict.steps!.find((step) => step.name === "Check the needed jobs")!;
const titleStep = verdict.steps!.find((step) => step.name === "Check the pull request's current title and description")!;

const PASSED = { CHANGES_RESULT: "success", CODE: "true", FAST_RESULT: "success", FAST_PARTS: "true", INTEGRATION_BROWSER_RESULT: "success", WINDOWS_RESULT: "success", HOOK_RESULT: "success", COVERED: "" };
// the run as the runner names it: a push to main unless a case says otherwise
const PUSH = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_SHA: "a".repeat(40), GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r" };
function decided(results: Partial<typeof PASSED> & Partial<typeof PUSH>): { status: number | null; output: string } {
  const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", decide.run!], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...PUSH, ...PASSED, ...results } });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

// the decision and title steps run in bash, as on the runner: a Windows unit run without bash skips them
describe.skipIf(process.platform === "win32")("CI verdict", () => {
  it("needs every job the old required checks covered, runs whatever became of them, and reads them by result", () => {
    expect(verdict.name).toBe("CI verdict");
    expect([...verdict.needs!].sort()).toEqual(["changes", "fast", "hook-kill-tests", "integration-browser", "windows-install"]);
    expect(verdict.if).toBe("always()");
    expect(decide.env).toEqual({
      CHANGES_RESULT: "${{ needs.changes.result }}",
      CODE: "${{ needs.changes.outputs.code }}",
      FAST_RESULT: "${{ needs.fast.result }}",
      FAST_PARTS: "${{ needs.fast.outputs.passed_1 == 'true' && needs.fast.outputs.passed_2 == 'true' && needs.fast.outputs.passed_3 == 'true' }}",
      INTEGRATION_BROWSER_RESULT: "${{ needs.integration-browser.result }}",
      WINDOWS_RESULT: "${{ needs.windows-install.result }}",
      HOOK_RESULT: "${{ needs.hook-kill-tests.result }}",
      COVERED: "${{ needs.changes.outputs.covered }}",
    });
    // the hook kill tests run in ci.yml itself under the check's old name, always GitHub-hosted
    expect([ci.jobs["hook-kill-tests"]!.name, (ci.jobs["hook-kill-tests"] as { "runs-on"?: string })["runs-on"]]).toEqual(["Hook kill tests (container)", "ubuntu-24.04"]);
    expect(ci.jobs["windows-install"]!.if).toBe("needs.changes.outputs.code == 'true'");
  });

  it("needs every Fast checks part to say it passed, so a part dropped from the matrix or never run is a no", () => {
    const fast = ci.jobs["fast"]!;
    const shards = fast.strategy!.matrix!.shard!;
    expect(shards).toEqual(["1/3", "2/3", "3/3"]);
    const keys = shards.map((shard) => `passed_${shard.split("/")[0]}`);
    // each part writes its own shard's output, and the job hands every one of them on
    expect(fast.outputs).toEqual(Object.fromEntries(keys.map((key) => [key, `\${{ steps.passed.outputs.${key} }}`])));
    const say = fast.steps!.find((step) => step.id === "passed")!;
    expect([say.if, say.env, say.run]).toEqual([undefined, { SHARD: "${{ matrix.shard }}" }, 'echo "passed_${SHARD%%/*}=true" >> "$GITHUB_OUTPUT"']);
    // after every check step: only the upload of the logs, which runs whatever happened, follows it
    expect(fast.steps!.slice(fast.steps!.indexOf(say) + 1).map((step) => step.if)).toEqual(["always()"]);
    for (const shard of shards) {
      const output = join(mkdtempSync(join(tmpdir(), "ci-fast-part-")), "output");
      writeFileSync(output, "");
      expect(spawnSync("bash", ["-e", "-c", say.run!], { env: { PATH: process.env.PATH ?? "", SHARD: shard, GITHUB_OUTPUT: output } }).status).toBe(0);
      expect(readFileSync(output, "utf8")).toBe(`passed_${shard.split("/")[0]}=true\n`);
      rmSync(join(output, ".."), { recursive: true, force: true });
    }
    // every key required, none left out
    expect(decide.env!["FAST_PARTS"]).toBe(`\${{ ${keys.map((key) => `needs.fast.outputs.${key} == 'true'`).join(" && ")} }}`);
    // a green aggregate with a part's output missing or false still fails
    for (const parts of ["false", ""]) {
      const { status, output } = decided({ FAST_PARTS: parts });
      expect([parts, status]).toEqual([parts, 1]);
      expect(output).toContain("Fast checks (success, every part said it passed: false)");
    }
  });

  it("passes when every needed job passed, and when Native Windows install was skipped because no code changed", () => {
    expect(decided({}).status).toBe(0);
    expect(decided({ CODE: "false", WINDOWS_RESULT: "skipped" }).status).toBe(0);
  });

  it("fails on any needed job that failed or was cancelled, and on a skip Detect changes did not make", () => {
    for (const [name, value] of [["CHANGES_RESULT", "failure"], ["FAST_RESULT", "failure"], ["FAST_RESULT", "cancelled"], ["FAST_RESULT", "skipped"], ["INTEGRATION_BROWSER_RESULT", "failure"], ["INTEGRATION_BROWSER_RESULT", "cancelled"], ["HOOK_RESULT", "failure"], ["HOOK_RESULT", "skipped"], ["WINDOWS_RESULT", "failure"], ["WINDOWS_RESULT", "cancelled"], ["WINDOWS_RESULT", "skipped"]] as const) {
      const { status, output } = decided({ [name]: value });
      expect([name, value, status]).toEqual([name, value, 1]);
      expect(output).toContain("not passed:");
    }
    // no code changed, yet the Windows install ran and failed: still a failure
    expect(decided({ CODE: "false", WINDOWS_RESULT: "failure" }).status).toBe(1);
    // Detect changes failed: no output says no code changed, so a skipped Windows install fails too
    expect(decided({ CHANGES_RESULT: "failure", CODE: "", WINDOWS_RESULT: "skipped" }).status).toBe(1);
  });

  it("passes a push to main whose commit a merge queue run passed, naming that run, and only with Detect changes passed", () => {
    const skipped = { CODE: "false", FAST_RESULT: "skipped", INTEGRATION_BROWSER_RESULT: "success", WINDOWS_RESULT: "skipped", HOOK_RESULT: "skipped" };
    const covered = decided({ ...skipped, COVERED: "48600000001" });
    expect(covered.status).toBe(0);
    expect(covered.output).toContain("passed merge queue run");
    expect(covered.output).toContain("/actions/runs/48600000001");
    expect(decided({ ...skipped, COVERED: "48600000001", CHANGES_RESULT: "failure" }).status).toBe(1);
    expect(decided(skipped).status).toBe(1);
    // covered counts only in a push to main, whatever Detect changes put there
    for (const other of [{ GITHUB_EVENT_NAME: "merge_group", GITHUB_REF: "refs/heads/gh-readonly-queue/main/pr-1-x" }, { GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge" }, { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/topic" }]) {
      expect(decided({ ...skipped, COVERED: "48600000001", ...other }).status).toBe(1);
    }
  });

  it("runs ci-queue-covered.ts only in ci.yml's own run of a push to main, decided before it", () => {
    const steps = ci.jobs["changes"]!.steps!;
    const step = steps.find((candidate) => candidate.id === "covered")!;
    // GitHub's image has no Bun, and without one the step covers nothing: every push to main would run all of CI again
    expect(steps[steps.indexOf(step) - 1]).toEqual({ if: "steps.ratchet.outputs.base != ''", "continue-on-error": true, "timeout-minutes": 1, uses: "./.github/actions/setup-ci", with: { cache: "none" } });
    const dir = mkdtempSync(join(tmpdir(), "ci-covered-"));
    try {
      // a bun that records each start and always answers a run: only the step's own gate keeps it from counting
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "bin", "bun"), `#!/bin/sh\necho ran >> '${join(dir, "ran")}'\necho run=42\n`, { mode: 0o755 });
      // the lookup is bounded: a bun that never answers covers nothing (the step's timeout cuts it off)
      expect(step.run).toContain("timeout -k 5 90 bun scripts/ci-queue-covered.ts");
      const own = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "o/r", GITHUB_WORKFLOW_REF: "o/r/.github/workflows/ci.yml@refs/heads/main" };
      const output = join(dir, "output");
      const covered = (env: Record<string, string>): string => {
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-e", "-c", step.run!], { encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, GITHUB_OUTPUT: output, ...env } });
        expect(result.status).toBe(0);
        return readFileSync(output, "utf8");
      };
      expect(covered(own)).toBe("run=42\n");
      for (const other of [{ GITHUB_EVENT_NAME: "merge_group" }, { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_REF: "refs/heads/topic" }, { GITHUB_WORKFLOW_REF: "o/r/.github/workflows/release-validate.yml@refs/heads/main" }]) {
        expect(covered({ ...own, ...other })).toBe("");
      }
      expect(readFileSync(join(dir, "ran"), "utf8").trim().split("\n")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds the public hook image with an empty Docker config on GitHub's runner", () => {
    const build = ci.jobs["hook-kill-tests"]!.steps!.find((step) => step.name === "Build the hook test image (not the runner image)")!;
    const dir = mkdtempSync(join(tmpdir(), "ci-hook-build-"));
    try {
      const config = join(dir, ".docker");
      mkdirSync(config);
      writeFileSync(join(config, "config.json"), "{}");
      writeFileSync(join(dir, "docker"), '#!/bin/sh\necho "$DOCKER_CONFIG" > "$RUNNER_TEMP/$1"\n', { mode: 0o755 });
      const result = spawnSync("bash", ["-e", "-c", build.run!], {
        env: { PATH: `${dir}:${process.env.PATH ?? ""}`, RUNNER_TEMP: dir, DOCKER_CONFIG: config },
      });
      expect(result.status).toBe(0);
      const used = readFileSync(join(dir, "build"), "utf8").trim();
      expect(readdirSync(used)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the title whenever the run has a pull request: a pull request's from its payload, a rerun's and the merge queue's from the API", () => {
    expect(titleStep.if).toBe("needs.changes.outputs.pull != ''");
    expect(titleStep.run).toBe('node scripts/pr-title-check.mjs --pull "$PULL"');
    expect(titleStep.env).toEqual({ PULL: "${{ needs.changes.outputs.pull }}", GH_TOKEN: "${{ github.token }}" });
    expect(verdict.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    const pullStep = ci.jobs["changes"]!.steps!.find((step) => step.run?.includes("gh-readonly-queue"))!;
    const number = (env: Record<string, string>): string => {
      const out = `${process.env.TMPDIR ?? "/tmp"}/verdict-pull-${process.pid}-${Math.random()}`;
      spawnSync("bash", ["-e", "-c", pullStep.run!], { env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: out, ...env } });
      try { return readFileSync(out, "utf8").trim(); } catch { return ""; }
    };
    expect(number({ NUMBER: "5951", GITHUB_REF: "refs/pull/5951/merge" })).toBe("number=5951");
    expect(number({ NUMBER: "", GITHUB_REF: "refs/heads/gh-readonly-queue/main/pr-5902-0123abcdef" })).toBe("number=5902");
    expect(number({ NUMBER: "", GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "push" })).toBe("");
    // a merge queue run whose ref names no pull request fails Detect changes, so CI verdict cannot pass unchecked
    const out = `${process.env.TMPDIR ?? "/tmp"}/verdict-pull-bad-${process.pid}`;
    const bad = spawnSync("bash", ["-e", "-c", pullStep.run!], { env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: out, NUMBER: "", GITHUB_REF: "refs/heads/gh-readonly-queue/main/odd", GITHUB_EVENT_NAME: "merge_group" } });
    expect(bad.status).toBe(1);
  });

  it("is given pull-requests: read by every workflow that calls ci.yml, so the call is not refused", () => {
    const dir = `${root}.github/workflows`;
    const callers = readdirSync(dir).filter((name) => name.endsWith(".yml")).flatMap((name) => {
      const workflow = Bun.YAML.parse(readFileSync(`${dir}/${name}`, "utf8")) as { jobs: Record<string, Job> };
      return Object.entries(workflow.jobs).filter(([, job]) => job.uses === "./.github/workflows/ci.yml" || job.uses === "./.github/workflows/release-validate.yml").map(([id, job]) => [name, id, job.permissions?.["pull-requests"]]);
    });
    expect(callers.length).toBeGreaterThanOrEqual(4);
    for (const caller of callers) expect(caller).toEqual([caller[0], caller[1], "read"]);
  });

  // a fake GraphQL endpoint: `answer` gives each request's response, in order (the last one repeats)
  const graphql = (answers: Array<() => Response>) => {
    let calls = 0;
    const server = Bun.serve({ port: 0, fetch: async (request) => {
      if (new URL(request.url).pathname !== "/graphql" || request.method !== "POST") return new Response("no", { status: 404 });
      const { variables } = (await request.json()) as { variables: { owner: string; name: string; number: number } };
      if (variables.owner !== "ovis-sh" || variables.name !== "ovis") return new Response("wrong repository", { status: 400 });
      return answers[Math.min(calls++, answers.length - 1)]!();
    } });
    const run = (number = "7", env: Record<string, string> = {}) => Bun.spawn(["node", `${root}scripts/pr-title-check.mjs`, "--pull", number], {
      env: { PATH: process.env.PATH ?? "", GITHUB_GRAPHQL_URL: `http://127.0.0.1:${server.port}/graphql`, GITHUB_REPOSITORY: "ovis-sh/ovis", PR_TITLE_RETRY_MS: "1", ...env },
      stdout: "pipe", stderr: "pipe",
    });
    return { server, run, calls: () => calls };
  };
  const pull = (title: string, state = "OPEN", number = 7) => () => Response.json({ data: { repository: { pullRequest: { title, body: "Opened by Dori lane test.", state, number } } } });
  const limited = () => new Response("rate limited", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "1000", "x-ratelimit-resource": "graphql" } });

  it("fails a title edited after the pull request's CI when the run decides, and passes a good one", async () => {
    let title = "fix(chat): keep the finished turn finished after Send";
    let state = "OPEN";
    const { server, run } = graphql([() => pull(title, state)()]);
    try {
      expect(await run().exited).toBe(0);
      title = "Fix the chat";
      expect(await run().exited).toBe(1);
      title = "fix(chat): 끝난 턴 유지";
      expect(await run().exited).toBe(1);
      // a good title on a closed pull request is no title of a queued run
      title = "fix(chat): keep the finished turn finished after Send";
      state = "CLOSED";
      expect(await run().exited).toBe(1);
      state = "OPEN";
      expect(await run().exited).toBe(0);
    } finally {
      await server.stop(true);
    }
    // a pull request GitHub does not know, or another number answered, is no title either
    const missing = graphql([() => Response.json({ data: { repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", message: "no pull request" }] })]);
    try { expect(await missing.run("8").exited).toBe(1); } finally { await missing.server.stop(true); }
    const other = graphql([pull("fix(chat): keep the finished turn finished after Send", "OPEN", 9)]);
    try { expect(await other.run().exited).toBe(1); } finally { await other.server.stop(true); }
  });

  it("asks again after a rate limit, a server error or a GraphQL rate limit, logs the limit, and fails closed when it never clears", async () => {
    const good = pull("fix(chat): keep the finished turn finished after Send");
    const recovers = graphql([limited, () => new Response("busy", { status: 502 }), () => Response.json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] }), good]);
    try {
      const child = recovers.run();
      expect(await child.exited).toBe(0);
      expect(recovers.calls()).toBe(4);
      const out = await new Response(child.stdout).text();
      expect(out).toContain("try 1: HTTP 403, rate limit limit=1000 remaining=0");
      expect(out).toContain("resource=graphql");
    } finally {
      await recovers.server.stop(true);
    }
    // four tries, then the check fails rather than passing unchecked
    const never = graphql([limited]);
    try {
      const child = never.run();
      expect(await child.exited).toBe(1);
      expect(never.calls()).toBe(4);
      expect(await new Response(child.stdout).text()).toContain("could not be read (HTTP 403)");
    } finally {
      await never.server.stop(true);
    }
    // a server that sends its headers and part of a body, then nothing: each try ends at its bound and is asked again, then the check fails
    // The test ends each bound itself, once that try has its headers. The clock's 200 ms also ran while node started and
    // this process was busy, and could end a try before the server saw it
    const bound = `data:text/javascript,${encodeURIComponent(`
      let end;
      AbortSignal.timeout = (ms) => { console.log("bound " + ms); const control = new AbortController(); end = () => control.abort(new DOMException("timed out", "TimeoutError")); return control.signal; };
      const ask = globalThis.fetch;
      globalThis.fetch = async (...request) => { const answer = await ask(...request); setImmediate(end); return answer; };
    `)}`;
    let hung = 0;
    const silent = Bun.serve({ port: 0, fetch: () => { hung++; return new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode('{"data":')) }), { headers: { "content-type": "application/json" } }); } });
    try {
      const child = Bun.spawn(["node", "--import", bound, `${root}scripts/pr-title-check.mjs`, "--pull", "7"], {
        env: { PATH: process.env.PATH ?? "", GITHUB_GRAPHQL_URL: `http://127.0.0.1:${silent.port}/graphql`, GITHUB_REPOSITORY: "ovis-sh/ovis", PR_TITLE_RETRY_MS: "1", PR_TITLE_TRY_MS: "200" },
        stdout: "pipe", stderr: "pipe",
      });
      expect(await child.exited).toBe(1);
      expect(hung).toBe(4);
      const out = await new Response(child.stdout).text();
      expect(out.match(/^bound 200$/gm)).toHaveLength(4);
      expect(out).toContain("could not be read (no whole answer)");
    } finally {
      await silent.stop(true);
    }
    // a refusal that is no rate limit is not asked again
    const refused = graphql([() => new Response("bad credentials", { status: 401 })]);
    try {
      expect(await refused.run().exited).toBe(1);
      expect(refused.calls()).toBe(1);
    } finally {
      await refused.server.stop(true);
    }
  });

  it("checks a pull request run's title from its event payload, asking no API", () => {
    const dir = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/verdict-title-`);
    try {
      const event = `${dir}/event.json`;
      const check = (title: string, number = 7, eventName = "pull_request") => {
        writeFileSync(event, JSON.stringify({ pull_request: { number, title, body: "Opened by Dori lane test." } }));
        // the GraphQL endpoint points nowhere: an API call would fail the check
        return spawnSync("node", [`${root}scripts/pr-title-check.mjs`, "--pull", "7"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: "ovis-sh/ovis", GITHUB_GRAPHQL_URL: "http://127.0.0.1:9/graphql", PR_TITLE_RETRY_MS: "1", PR_TITLE_TRY_MS: "200" } });
      };
      expect(check("fix(chat): keep the finished turn finished after Send").status).toBe(0);
      expect(check("Fix the chat").status).toBe(1);
      // another pull request's payload, or a merge queue run, asks the API, which here cannot answer: closed
      const other = check("fix(chat): keep the finished turn finished after Send", 8);
      expect([other.status, other.stdout.includes("could not be read")]).toEqual([1, true]);
      const queued = check("fix(chat): keep the finished turn finished after Send", 7, "merge_group");
      expect([queued.status, queued.stdout.includes("could not be read")]).toEqual([1, true]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a rerun's title from the API, since its event payload keeps the title of the first attempt", async () => {
    const good = "fix(chat): keep the finished turn finished after Send";
    const dir = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/verdict-rerun-`);
    const event = `${dir}/event.json`;
    const check = async (attempt: string, inPayload: string, now: string) => {
      writeFileSync(event, JSON.stringify({ pull_request: { number: 7, title: inPayload, body: "" } }));
      const { server, run, calls } = graphql([pull(now)]);
      try {
        const status = await run("7", { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, GITHUB_RUN_ATTEMPT: attempt }).exited;
        return { status, calls: calls() };
      } finally {
        await server.stop(true);
      }
    };
    try {
      expect(await check("2", "Fix the chat", good)).toEqual({ status: 0, calls: 1 });
      expect(await check("3", good, "Fix the chat")).toEqual({ status: 1, calls: 1 });
      // the first attempt still reads its payload alone
      expect(await check("1", good, "Fix the chat")).toEqual({ status: 0, calls: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
