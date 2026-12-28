import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pages = readFileSync(new URL("../.github/workflows/pages.yml", import.meta.url), "utf8");
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");

function indentedSection(source: string, parent: string, name: string, indent: number): string {
  const lines = source.split("\n");
  const parentLine = lines.indexOf(`${" ".repeat(indent - 2)}${parent}:`);
  if (parentLine < 0) throw new Error(`Missing ${parent} section`);
  const prefix = " ".repeat(indent);
  const start = lines.indexOf(`${prefix}${name}:`, parentLine + 1);
  if (start < 0) throw new Error(`Missing ${name} in ${parent}`);
  let end = start + 1;
  for (; end < lines.length; end++) {
    if (new RegExp(`^${prefix}[^\\s#][^:]*:`).test(lines[end] ?? "")) break;
  }
  return lines.slice(start, end).join("\n");
}

const pageJob = (name: string): string => indentedSection(pages, "jobs", name, 2);
const ciJob = (name: string): string => indentedSection(ci, "jobs", name, 2);

describe("Pages deployment gate", () => {
  it("runs reusable CI only for a manual main dispatch, alongside the site build", () => {
    const validate = pageJob("validate");
    const build = pageJob("build");
    const deploy = pageJob("deploy");
    expect(validate).toContain("uses: ./.github/workflows/ci.yml");
    expect(validate).toContain("if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
    expect(build).not.toContain("needs:");
    expect(deploy).toMatch(/needs:\s*\[validate, build, current\]/);
  });

  it("only runs on main, pins checkout to the triggering SHA, and serializes without canceling deployments", () => {
    expect(pages).toMatch(/workflow_dispatch:\n/);
    for (const name of ["validate", "build", "deploy"]) {
      expect(pageJob(name)).toContain("github.ref == 'refs/heads/main'");
    }
    expect(pages).toMatch(/^  group: pages$/m);
    expect(pages).toContain("cancel-in-progress: false");
    expect(ci).toMatch(/group: validation-/);
    expect(pageJob("validate")).toContain("permissions:\n      contents: read");
    for (const name of ["windows-install", "fast", "integration", "browser"]) {
      expect(ciJob(name)).toContain("ref: ${{ github.sha }}");
    }
  });

  for (const [name, pattern] of [
    ["CI workflow completion", /workflow_run:\n\s+workflows: \[CI\]/],
    ["completed runs only", /workflow_run:\n\s+workflows: \[CI\]\n\s+types: \[completed\]/],
    ["main runs only", /workflow_run:\n\s+workflows: \[CI\]\n\s+types: \[completed\]\n\s+branches: \[main\]/],
  ] as const) {
    it(`triggers on ${name}`, () => {
      expect(pages).toMatch(pattern);
    });
  }

  it("does not trigger another Website run directly on push", () => {
    expect(pages).not.toMatch(/^  push:/m);
  });

  for (const job of ["build", "deploy"]) {
    for (const condition of [
      "github.event_name == 'workflow_dispatch' ||",
      "(github.event_name == 'workflow_run' &&",
      "github.event.workflow_run.conclusion == 'success' &&",
      "github.event.workflow_run.event == 'push' &&",
      "github.event.workflow_run.head_repository.full_name == github.repository))",
    ]) {
      it(`gates ${job} on ${condition}`, () => {
        expect(pageJob(job)).toContain(condition);
      });
    }
  }

  for (const condition of [
    "always() &&",
    "needs.build.result == 'success' &&",
    "(needs.validate.result == 'success' ||",
    "(needs.validate.result == 'skipped' &&",
    "github.event_name == 'workflow_run' &&\n      github.event.workflow_run.conclusion == 'success')) &&",
  ]) {
    it(`requires deployment dependency result ${condition}`, () => {
      expect(pageJob("deploy")).toContain(condition);
    });
  }

  for (const [job, field] of [
    ["build", "ref"],
    ["deploy", "EXPECTED_SHA"],
    ["deploy", "VALIDATED_SHA"],
    ["deploy", "DEPLOYED_SHA"],
  ]) {
    it(`uses the completed CI head SHA for ${field}`, () => {
      expect(pageJob(job)).toContain(`${field}: \${{ github.event.workflow_run.head_sha || github.sha }}`);
    });
  }

  it("records the checked-out commit rather than workflow_run's default-branch SHA", () => {
    expect(pageJob("build")).toContain('echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"');
  });

  it("fails closed on a current-main API error and refuses an outdated build before deployment", () => {
    const deploy = pageJob("deploy");
    expect(deploy).toContain("contents: read");
    expect(deploy).toContain("pages: write");
    expect(deploy).toContain("id-token: write");
    expect(deploy).toContain("set -euo pipefail");
    expect(deploy).toContain('gh api "repos/${GITHUB_REPOSITORY}/commits/main" --jq \'.sha\'');
    expect(deploy).toContain('if [[ "$latest_sha" != "$EXPECTED_SHA" ]]');
    expect(deploy.indexOf("Verify deployment SHA is current")).toBeLessThan(deploy.indexOf("actions/deploy-pages@"));
  });

  it("skips the deploy job, not the run, when main moved on while it built", () => {
    type Job = { if?: string; needs?: string[]; environment?: unknown; permissions?: Record<string, string>; outputs?: Record<string, string>; "continue-on-error"?: unknown; steps?: { "continue-on-error"?: unknown }[] };
    const { jobs } = Bun.YAML.parse(pages) as { jobs: Record<string, Job> };
    const { current, deploy, build } = jobs as Record<"current" | "deploy" | "build", Job>;
    expect(current.environment).toBeUndefined();
    expect(current.permissions).toEqual({ contents: "read" });
    expect(current.needs).toEqual(["validate", "build"]);
    expect(current.outputs?.stale).toBe("${{ steps.current.outputs.stale }}");
    expect(deploy.needs).toEqual(["validate", "build", "current"]);
    expect(deploy.if).toContain("needs.current.result == 'success' && needs.current.outputs.stale == 'false'");
    expect(deploy.environment).toBeDefined();
    expect(current.if).toContain("needs.build.result == 'success'");
    expect(deploy.if).toContain("needs.build.result == 'success'");
    expect(build["continue-on-error"]).toBeUndefined();
    expect(build.steps?.some((step) => step["continue-on-error"] !== undefined)).toBe(false);
  });

  it("summarizes the validated, built, and deployed source SHAs", () => {
    const deploy = pageJob("deploy");
    expect(deploy).toContain("Validated SHA:");
    expect(deploy).toContain("Built SHA:");
    expect(deploy).toContain("Deployed SHA:");
    expect(deploy).toContain("${{ needs.build.outputs.sha }}");
  });

  it("keeps reports and nested verification evidence for CI jobs on success or failure", () => {
    expect(ciJob("fast")).toContain("CHECK_DIR: ${{ github.workspace }}/.ci");
    expect(ciJob("integration")).toContain("CHECK_DIR: ${{ github.workspace }}/.ci");
    const fast = ciJob("fast");
    expect(fast).toContain(".ci/report.json");
    expect(fast).toContain("if: always()");
    expect(fast).toContain(".ci/**/*.log");
    expect(fast).toContain(".ci/browser-evidence/**/*.png");
    expect(fast).toContain(".ci/browser-evidence/**/*.json");
    expect(fast).toContain(".ci/browser-evidence/**/*.zip");
    const integration = ciJob("integration");
    expect(integration).toContain(".ci/report.json");
    expect(integration).toContain("if: always()");
    expect(integration).toContain(".ci/**/*.log");
    expect(integration).toContain(".ci/config/herdr/sessions/*/test-server.log");
    const main = ciJob("browser");
    expect(main).toContain("if: always()");
    expect(main).toContain(".ci/**/*.log");
    expect(main).toContain(".ci/browser-evidence/**/*.png");
    expect(main).toContain(".ci/browser-evidence/**/*.json");
    expect(main).toContain(".ci/browser-evidence/**/*.zip");
  });
});

describe("The lanes on a real herdr", () => {
  const env = (job: string, name: string) => job.match(new RegExp(`^\\s+${name}: (.+)$`, "m"))?.[1];

  it("run under a shared check slot that they wait for", () => {
    expect(ciJob("integration")).toContain("run: bun run check integration");
    expect(ciJob("browser")).toContain("run: bun run check run -- bash scripts/ci-browser.sh");
    for (const name of ["integration", "browser"]) {
      const job = ciJob(name);
      expect(env(job, "CHECK_MAX_RUNS")).toMatch(/^[1-8]$/);
      const wait = Number(env(job, "CHECK_WAIT_SECONDS"));
      const timeout = Number(job.match(/^    timeout-minutes: (\d+)$/m)?.[1]);
      expect(wait).toBeGreaterThan(0);
      expect(timeout * 60).toBeGreaterThanOrEqual(wait + 600);
    }
  });

  it("build what only the browser scripts read without the slow compression, and no other job's build", () => {
    expect(env(ciJob("browser"), "OVIS_BUILD_COMPRESSION")).toBe("fast");
    expect(ci.match(/OVIS_BUILD_COMPRESSION:/g)).toHaveLength(1);
  });

  it("use existing isolated worker controls without increasing hosted integration concurrency", () => {
    expect(env(ciJob("integration"), "INTEGRATION_SHARD")).toBe("${{ matrix.shard }}/${{ strategy.job-total }}");
    expect(env(ciJob("integration"), "HERDR_TEST_SHARDS")).toBe("${{ runner.environment == 'self-hosted' && '4' || '1' }}");
  });
});

const guardShell = (job: string): string => {
  const guard = pageJob(job).match(/        run: \|\n([\s\S]*?)(?=\n      -|\n  [a-z-]+:|$)/)?.[1]
    ?.split("\n").map((line) => line.replace(/^          /, "")).join("\n");
  if (!guard) throw new Error(`Missing SHA guard shell in ${job}`);
  return guard;
};

describe.skipIf(process.platform === "win32")("Pages SHA guard execution", () => {
  const sha = "a".repeat(40);
  const newer = "b".repeat(40);

  for (const scenario of [
    { job: "current", name: "current: passes the validated build at main's head", built: sha, latest: sha, api: "0", code: 0, stale: "false" },
    { job: "current", name: "current: ends a run main has moved past without failing it, with a notice that promises nothing", built: sha, latest: newer, api: "0", code: 0, stale: "true" },
    { job: "current", name: "current: rejects an artifact from another commit", built: newer, latest: sha, api: "0", code: 1, stale: null },
    { job: "current", name: "current: fails closed when GitHub denies the lookup", built: sha, latest: sha, api: "1", code: 1, stale: null },
    { job: "current", name: "current: rejects a malformed API response", built: sha, latest: "null", api: "0", code: 1, stale: null },
    { job: "deploy", name: "deploy: accepts the validated build at current main", built: sha, latest: sha, api: "0", code: 0, stale: null },
    { job: "deploy", name: "deploy: refuses a commit main moved past after the current job", built: sha, latest: newer, api: "0", code: 1, stale: null },
    { job: "deploy", name: "deploy: rejects an artifact from another commit", built: newer, latest: sha, api: "0", code: 1, stale: null },
    { job: "deploy", name: "deploy: fails closed when GitHub denies the lookup", built: sha, latest: sha, api: "1", code: 1, stale: null },
  ]) {
    it(scenario.name, () => {
      const guard = guardShell(scenario.job);
      const root = mkdtempSync(join(tmpdir(), "pages-guard-"));
      try {
        writeFileSync(join(root, "gh"), '#!/usr/bin/env bash\nif [[ "$CASE_API" != 0 ]]; then exit "$CASE_API"; fi\nprintf "%s\\n" "$CASE_LATEST"\n', { mode: 0o700 });
        const output = join(root, "github-output");
        writeFileSync(output, "");
        const result = spawnSync("bash", ["-c", guard], {
          encoding: "utf8",
          timeout: 5_000,
          env: {
            PATH: `${root}:${process.env.PATH}`,
            GITHUB_REPOSITORY: "fixture/repository",
            EXPECTED_SHA: sha,
            BUILT_SHA: scenario.built,
            CASE_API: scenario.api,
            CASE_LATEST: scenario.latest,
            GITHUB_OUTPUT: output,
          },
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(scenario.code);
        const written = readFileSync(output, "utf8").match(/^stale=(.*)$/m)?.[1] ?? null;
        expect(written).toBe(scenario.stale);
        const notice = result.stdout.split("\n").find((line) => line.startsWith("::notice title=Deployment skipped::"));
        expect(notice !== undefined).toBe(scenario.stale === "true");
        if (notice) expect(notice).toBe(`::notice title=Deployment skipped::This run built ${sha}, and main is now ${newer}, so it deploys nothing.`);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
