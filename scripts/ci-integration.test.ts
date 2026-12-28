import { describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { root, runScript } from "./shell-workflow-rules.ts";
import { evaluateValue } from "./workflow-expression.ts";

type Job = { if?: string; needs?: string | string[]; outputs?: Record<string, string>; steps?: { id?: string; name?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: boolean }[] };
const ci = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> };

describe("the check that a pull request needs of them", () => {
  it("waits for both, and the browser scripts run for any change of code", () => {
    expect(ci.jobs["browser"]!.if).toBe("needs.changes.outputs.code == 'true'");
    expect(ci.jobs["integration-browser"]!.needs).toEqual(["changes", "integration", "browser"]);
  });

  const verdict = async (env: Record<string, string>): Promise<number> => {
    const check = ci.jobs["integration-browser"]!.steps!.find((step) => step.name === "Check results")!;
    return (await runScript(check.run!, tmpdir(), { CODE: "true", DRAFT: "false", INTEGRATION: "", INTEGRATION_RESULT: "success", BROWSER_RESULT: "success", ...env })).code;
  };

  it("asks the integration tests to be skipped when they were left to the merge queue, and to pass in any other run", async () => {
    expect(await verdict({})).toBe(0);
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped" })).toBe(0);
    for (const result of ["success", "failure", "cancelled", ""]) expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: result }), result).toBe(1);
    for (const result of ["skipped", "failure", "cancelled", ""]) expect(await verdict({ INTEGRATION_RESULT: result }), result).toBe(1);
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped", DRAFT: "true" })).toBe(1);
  });

  it("asks the browser scripts to pass, whatever became of the integration tests, but where only documentation changed", async () => {
    for (const result of ["skipped", "failure", "cancelled", ""]) {
      expect(await verdict({ BROWSER_RESULT: result }), result).toBe(1);
      expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped", BROWSER_RESULT: result }), result).toBe(1);
    }
    expect(await verdict({ CODE: "false", INTEGRATION_RESULT: "skipped", BROWSER_RESULT: "skipped" })).toBe(0);
  });
});

describe("the integration tests of a pull request", () => {
  const queue = ci.jobs["changes"]!.steps!.find(({ id }) => id === "queue")!;

  it("runs the integration tests unless Detect changes left them to the merge queue", () => {
    const { if: condition } = ci.jobs["integration"]!;
    const runs = (outputs: Record<string, string>) => evaluateValue(condition, { needs: { changes: { outputs } } }, true);
    for (const outputs of [{ code: "true" }, { code: "true", integration: "" }]) expect(runs(outputs)).toBe(true);
    for (const outputs of [{ code: "true", integration: "false" }, { code: "false" }, {}]) expect(runs(outputs)).toBe(false);
    expect(ci.jobs["changes"]!.outputs!["integration"]).toBe("${{ steps.filter.outputs.integration || steps.queue.outputs.integration }}");
  });

  it("leaves them out only in CI's own run of a pull request that the merge queue has not let go", () => withTempDir("ci-related-", async (dir) => {
    const git = (...args: string[]): void => {
      const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir } });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    const commit = (path: string): void => {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), "");
      git("add", path);
      git("commit", "-q", "-m", path);
    };
    git("init", "-q", "-b", "main");
    commit("base.ts");
    git("switch", "-q", "-c", "topic");
    commit("apps/one.ts");
    commit("apps/two.ts");
    git("switch", "-q", "main");
    commit("another-pull-request.ts");
    git("merge", "-q", "--no-ff", "-m", "the run's merge commit", "topic");
    // a gh that counts the times the queue let a pull request go, #12 alone once,
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin/gh"), `#!/bin/sh
[ -z "$GH_DOWN" ] || exit 1
case "$*" in
  *"owner=o "*"name=r "*"number=1 "*REMOVED_FROM_MERGE_QUEUE_EVENT*) echo 0;;
  *"owner=o "*"name=r "*"number=12 "*REMOVED_FROM_MERGE_QUEUE_EVENT*) echo 1;;
esac
`, { mode: 0o755 });
    const output = join(dir, "output");
    const own = { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: "pull_request", GITHUB_WORKFLOW: "CI", NUMBER: "1", REPOSITORY: "o/r" };
    const said = async (env: Record<string, string>): Promise<[number, string]> => {
      writeFileSync(output, "");
      const { code } = await runScript(queue.run!, dir, { ...own, ...env });
      return [code, readFileSync(output, "utf8")];
    };
    const LEFT = "integration=false\n";
    expect(await said({})).toEqual([0, LEFT]);
    // the merge queue, main, a run by hand, a Release's call of this workflow
    for (const other of [{ GITHUB_EVENT_NAME: "merge_group" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }, { GITHUB_WORKFLOW: "Release" }]) expect(await said(other)).toEqual([0, ""]);
    // let go by the queue before, and an answer that says neither
    for (const number of ["12", "13"]) expect(await said({ NUMBER: number })).toEqual([0, ""]);
    // a failure leaves nothing out, and does not fail the job
    expect(queue["continue-on-error"]).toBe(true);
    expect(await said({ GH_DOWN: "1" })).toEqual([1, ""]);
    git("commit", "-q", "--allow-empty", "-m", "no merge commit");
    expect(await said({})).toEqual([0, LEFT]);
  }));
});
