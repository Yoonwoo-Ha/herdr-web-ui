import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GITHUB_HOSTED_LABELS, parseWorkflow, root, type Job } from "./shell-workflow-rules.ts";
import { evaluateValue, type Contexts, type Value } from "./workflow-expression.ts";

// Every job names a GitHub-hosted label, but ci.yml's Linux tests, which take our own runners while GitHub is busy
// (scripts/ci-runner-route.sh, once a run). So CI_HOSTED_LIMIT 999, for which the route always answers GitHub's label,
// leaves our runners without a job. The fork guard comes first, so a fork's pull request gets ubuntu-24.04 whatever the
// route says; the runner refuses its code too, and that of a merge queue group holding one
// (scripts/self-hosted-runner/job-started.sh).
const FORK_GUARD = "github.event.pull_request && github.event.pull_request.head.repo.full_name != github.repository && 'ubuntu-24.04'";
const ROUTED = `\${{ inputs.hosted_only && 'ubuntu-24.04' || ${FORK_GUARD} || fromJSON(needs.changes.outputs.linux) }}`;
// the browser job asks for the permanent runners (ci-runner-route.sh's linux_browser)
const routed = (id: string): string => id === "browser" ? ROUTED.replace("outputs.linux)", "outputs.linux_browser)") : ROUTED;
const OURS_TOO = ["rust-pty-host", "herdr-core-live", "fast", "integration", "browser"];
// the short jobs that begin and end a run, and what our runners cannot do: Windows, macOS, and the hook kill tests' Docker
const ALWAYS_HOSTED = {
  changes: "ubuntu-24.04", "integration-browser": "ubuntu-24.04", verdict: "ubuntu-24.04",
  "windows-install": "windows-latest", "macos-session": "macos-15", "hook-kill-tests": "ubuntu-24.04",
};

const dir = join(root, ".github/workflows");
const names = readdirSync(dir).filter((name) => name.endsWith(".yml"));
const workflows = names.map((name) => ({ name, workflow: parseWorkflow(join(dir, name)) }));

describe("where jobs run", () => {
  type MatrixJob = Job & { strategy?: { matrix?: { include?: { os?: unknown }[] } } };
  const hosted = (job: MatrixJob): boolean => {
    if (job["runs-on"] !== "${{ matrix.os }}") return GITHUB_HOSTED_LABELS.includes(String(job["runs-on"]));
    const include = job.strategy?.matrix?.include ?? [];
    return include.length > 0 && include.every((entry) => GITHUB_HOSTED_LABELS.includes(String(entry.os)));
  };

  test("every job of every workflow names a GitHub-hosted label, but ci.yml's Linux tests", () => {
    const others = workflows.flatMap(({ name, workflow }) => Object.entries(workflow.jobs)
      .filter(([, job]) => job["runs-on"] !== undefined && !hosted(job)).map(([id, job]) => [`${name} ${id}`, job["runs-on"]]));
    expect(others).toEqual(OURS_TOO.map((id) => [`ci.yml ${id}`, routed(id)]));
  });

  test("ci.yml's other jobs stay hosted, written literally", () => {
    const jobs = workflows.find(({ name }) => name === "ci.yml")!.workflow.jobs;
    expect(Object.fromEntries(Object.entries(jobs).filter(([id]) => !OURS_TOO.includes(id)).map(([id, job]) => [id, job["runs-on"]]))).toEqual(ALWAYS_HOSTED);
  });

  test("CI_HOSTED_LIMIT and the runners' heartbeat are the only runner variables, read by the route alone", () => {
    const reads = names.flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n").filter((line) => /vars\.CI_/.test(line)).map((line) => `${name}: ${line.trim()}`));
    expect(reads).toEqual(["ci.yml: HOSTED_LIMIT: ${{ vars.CI_HOSTED_LIMIT || '48' }}", "ci.yml: RUNNERS_SEEN: ${{ vars.CI_RUNNERS_SEEN }}"]);
  });

  const OURS = '["self-hosted","ovis-linux"]';
  /** Where a Linux test job runs, for what the route says. */
  const run = (event: string, payload: Value, linux: string, inputs: Record<string, Value> = {}): Value =>
    evaluateValue(ROUTED, { github: { event_name: event, repository: "ovis-sh/ovis", event: payload }, vars: {}, needs: { changes: { outputs: { linux } } }, inputs } as Contexts);
  const HOSTED = "ubuntu-24.04";
  const from = (repo: Value): Value => ({ pull_request: { head: { repo } } });
  const EVENTS: [string, Value][] = [["pull_request", from({ full_name: "ovis-sh/ovis" })], ["merge_group", { merge_group: { head_sha: "a".repeat(40) } }], ["push", {}], ["workflow_dispatch", {}]];

  test("the route moves this repository's runs, never a fork's pull request nor a run with hosted_only", () => {
    for (const [event, payload] of EVENTS) {
      expect([event, run(event, payload, '"ubuntu-24.04"')]).toEqual([event, HOSTED]);
      expect([event, run(event, payload, OURS)]).toEqual([event, ["self-hosted", "ovis-linux"]]);
      expect([event, run(event, payload, OURS, { hosted_only: true })]).toEqual([event, HOSTED]);
    }
    // a fork, and a pull request whose head repository is gone
    for (const event of ["pull_request", "pull_request_target"]) {
      for (const repo of [{ full_name: "someone/ovis" }, null]) expect([event, run(event, from(repo), OURS)]).toEqual([event, HOSTED]);
    }
  });
});

describe("ci.yml's hosted_only input", () => {
  type CiStep = { uses?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> };
  type CiJob = Job & { steps?: CiStep[] };
  const ci = workflows.find(({ name }) => name === "ci.yml")!.workflow as unknown as { on: Record<string, { inputs?: Record<string, { type?: string; default?: unknown }> } | null>; jobs: Record<string, CiJob> };
  const setupCi = Bun.YAML.parse(readFileSync(join(root, ".github/actions/setup-ci/action.yml"), "utf8")) as { inputs: { cache: { default: string } } };
  const ownRuns: Contexts[] = [];
  for (const [workflow, event, ref, pullRequest] of [
    ["CI", "push", "refs/heads/main", null], ["CI", "push", "refs/heads/topic", null], ["CI", "workflow_dispatch", "refs/heads/topic", null],
    ["CI", "pull_request", "refs/pull/1/merge", "ovis-sh/ovis"], ["CI", "pull_request", "refs/pull/1/merge", "someone/fork"],
    ["Release", "workflow_dispatch", "refs/heads/main", null], ["Relay deploy", "push", "refs/heads/main", null], ["Website", "workflow_run", "refs/heads/main", null],
  ] as const) {
    for (const inputs of [{}, { hosted_only: false }, { hosted_only: null }]) {
      for (const [environment, draft] of [["self-hosted", "false"], ["github-hosted", "false"], ["github-hosted", "true"]]) {
        const github = { workflow, event_name: event, ref, repository: "ovis-sh/ovis", event: pullRequest === null ? {} : { pull_request: { draft: draft === "true", head: { repo: { full_name: pullRequest } } } } };
        ownRuns.push({ github, vars: {}, inputs, needs: { changes: { outputs: { draft, code: "true", linux: '["self-hosted","ovis-linux"]', linux_browser: '["self-hosted","self-hosted-ovis-dedicated"]' } } }, runner: { environment, os: "Linux" } } as Contexts);
      }
    }
  }
  const called = (context: Contexts): Contexts => ({ ...context, inputs: { hosted_only: true } });

  test("every job runs GitHub-hosted when called with hosted_only: true", () => {
    for (const [id, job] of Object.entries(ci.jobs)) {
      for (const context of ownRuns) expect(GITHUB_HOSTED_LABELS, id).toContain(evaluateValue(job["runs-on"], called(context)) as string);
    }
  });

  test("every job restores the caches it restored before in ci.yml's own runs, and none when called with hosted_only: true", () => {
    for (const [id, job] of Object.entries(ci.jobs)) {
      for (const step of job.steps ?? []) {
        // Detect changes' Bun, whose scripts need no package: no cache in any run (scripts/ci-verdict.test.ts)
        if (step.uses === "./.github/actions/setup-ci" && id !== "changes") {
          const mode = /^\$\{\{ inputs\.hosted_only && 'none' \|\| '(save|restore)' \}\}$/.exec(String(step.with?.cache));
          expect(mode, `${id}: setup-ci's cache`).not.toBeNull();
          expect([id, mode![1]]).toEqual([id, id === "herdr-core-live" || id === "hook-kill-tests" ? "restore" : setupCi.inputs.cache.default]);
          for (const context of ownRuns) expect(evaluateValue(step.with!.cache, context)).toBe(mode![1]!);
          for (const context of ownRuns) expect(evaluateValue(step.with!.cache, called(context))).toBe("none");
        }
        if (step.uses?.startsWith("actions/cache")) {
          const condition = /^(.+) && !inputs\.hosted_only$/.exec(step.if ?? "");
          expect(condition, `${id}: ${step.uses} skipped under hosted_only`).not.toBeNull();
          expect([id, condition![1]]).toEqual([id, "needs.changes.outputs.draft != 'true' && runner.environment != 'self-hosted'"]);
          for (const context of ownRuns) expect(evaluateValue(step.if, context, true)).toBe(evaluateValue(condition![1], context, true));
          for (const context of ownRuns) expect(evaluateValue(step.if, called(context), true)).toBe(false);
        }
      }
    }
  });

  test("is read exactly where reviewed: each runner that may be ours, the route, each setup-ci cache, and each cache step's condition", () => {
    const reads: string[] = [];
    const scan = (value: unknown, path: string[]): void => {
      if (typeof value === "string") {
        if (/hosted_only/.test(value)) reads.push(`${path.join(".")}: ${value}`);
      } else if (Array.isArray(value)) {
        value.forEach((entry: { id?: string; name?: string; uses?: string } | null, index) => scan(entry, [...path, entry?.id ?? entry?.name ?? entry?.uses?.replace(/@.*/, "") ?? String(index)]));
      } else if (typeof value === "object" && value !== null) {
        for (const [key, entry] of Object.entries(value)) scan(entry, [...path, key]);
      }
    };
    for (const [key, value] of Object.entries(ci)) if (key !== "on") scan(value, [key]);
    const cache = (id: string, mode: string): string => `jobs.${id}.steps../.github/actions/setup-ci.with.cache: \${{ inputs.hosted_only && 'none' || '${mode}' }}`;
    const PLAYWRIGHT = "Cache Playwright browser.if: needs.changes.outputs.draft != 'true' && runner.environment != 'self-hosted' && !inputs.hosted_only";
    expect(reads.sort()).toEqual([
      ...OURS_TOO.map((id) => `jobs.${id}.runs-on: ${routed(id)}`),
      "jobs.changes.steps.route.env.HOSTED_ONLY: ${{ inputs.hosted_only }}",
      ...["windows-install", "macos-session", "rust-pty-host", "fast", "integration", "browser"].map((id) => cache(id, "save")),
      ...["herdr-core-live", "hook-kill-tests"].map((id) => cache(id, "restore")),
      "jobs.herdr-core-live.steps.hc-cache.if: needs.changes.outputs.draft != 'true' && runner.environment != 'self-hosted' && !inputs.hosted_only",
      `jobs.browser.steps.${PLAYWRIGHT}`,
    ].sort());
  });

  test("is a boolean that only the daily run, pages.yml and the Release's validation pass, as true", () => {
    expect(ci.on["workflow_call"]!.inputs!["hosted_only"]).toMatchObject({ type: "boolean", default: false });
    const passed = workflows.flatMap(({ name, workflow }) => Object.entries(workflow.jobs).filter(([, job]) => job.uses === "./.github/workflows/ci.yml").map(([id, job]) => [name, id, (job as { with?: Record<string, unknown> }).with?.["hosted_only"]]));
    expect(passed.sort()).toEqual([["full-ci.yml", "ci", true], ["pages.yml", "validate", true], ["relay-deploy.yml", "validate", undefined], ["release-validate.yml", "ci", true]]);
  });
});
