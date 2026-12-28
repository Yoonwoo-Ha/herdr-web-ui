import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { serialBrowserScripts } from "./ci-browser-parallel.ts";
import { root, runScript } from "./shell-workflow-rules.ts";
import { evaluateValue } from "./workflow-expression.ts";

type Job = { if?: string; needs?: string | string[]; outputs?: Record<string, string>; steps?: { id?: string; name?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: boolean }[] };
const ci = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> };
const BROWSER = "needs.changes.outputs.code == 'true' && needs.changes.outputs.browser != 'false'";

function reach(...paths: string[]): string {
  const result = spawnSync("bash", [join(root, "scripts/ci-browser-reach.sh")], { input: paths.map((path) => `${path}\n`).join(""), encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

/** Every existing path the files name in a string literal, or build from literal parts in join() or resolve(), with the files naming it. */
function namedPaths(sources: string[]): Map<string, Set<string>> {
  const named = new Map<string, Set<string>>();
  const name = (literal: string, file: string): void => {
    const path = literal.replace(/^(\.\.?\/)+/, "").replace(/^\//, "").replace(/\/$/, "");
    // a literal that starts with ./ or ../ is also read from the naming file's own folder, as an import is
    const relative = /^\.\.?\//.test(literal) ? [`${dirname(file)}/${literal.replace(/\/$/, "")}`] : [];
    for (const candidate of [...new Set([path, `${dirname(file)}/${path}`, ...relative].map((written) => posix.normalize(written)))]) {
      if (path === "" || candidate === "." || candidate.startsWith("..") || !existsSync(join(root, candidate))) continue;
      const key = statSync(join(root, candidate)).isDirectory() ? `${candidate}/x` : candidate;
      (named.get(key) ?? named.set(key, new Set()).get(key)!).add(file);
    }
  };
  const LITERAL = /["'`]([A-Za-z0-9_.@/-]{1,120})["'`]/g;
  for (const file of sources) {
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(LITERAL)) name(match[1]!, file);
    for (const call of text.matchAll(/\b(?:join|resolve)\(/g)) {
      let depth = 1;
      let end = call.index + call[0].length;
      for (; depth > 0 && end < text.length; end++) depth += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
      const parts = [...text.slice(call.index + call[0].length, end - 1).matchAll(LITERAL)].map((match) => match[1]!);
      for (let from = 0; from < parts.length; from++) for (let to = from + 2; to <= parts.length; to++) name(parts.slice(from, to).join("/"), file);
    }
  }
  return named;
}

describe("a pull request's reach into the browser jobs", () => {
  const KEPT: [string, string[][]][] = [
    ["the client", [["next/client/main.tsx"], ["next/bridge/pcs.ts"], ["next/server/list.ts"], ["apps/web/public/sw.js"]]],
    ["the server, alone or beside other paths", [["apps/host/index.ts"], ["packages/hc/connection.ts"], ["apps/host/relay/test-helpers.ts"], ["apps/host/index.ts", "next/client/main.tsx"], ["apps/push-relay/worker.ts", "apps/host/platform/http.ts", "changelog.d/fix.md", "apps/host/platform/http.test.ts"]]],
    ["the wire contract", [["packages/protocol/protocol.ts"]]],
    ["a browser script", [["scripts/new-screens-regression.ts"]]],
    ["the relay", [["apps/relay/worker.ts"]]],
    ["the PTY host", [["crates/pty-sidecar/src/main.rs"]]],
    ["a dependency", [["bun.lock"]]],
    ["ci.yml itself", [[".github/workflows/ci.yml"]]],
    ["the action its jobs set up with", [[".github/actions/setup-ci/action.yml"]]],
    ["this script", [["scripts/ci-browser-reach.sh"]]],
    ["a server fixture, a test file among them", [["apps/host/fixtures/prompt.txt"], ["apps/host/fixtures/case.test.ts"], ["apps/host/index.ts", "apps/host/fixtures/prompt.txt"]]],
    ["the server beside the wire contract or a folder the list does not name", [["packages/protocol/protocol.ts", "apps/host/index.ts"], ["apps/host/index.ts", "plugins/new/index.ts"]]],
    ["the release summaries the server reads for its update notes", [["release-summaries.json"]]],
    ["a docs page a browser script reads its example from, beside a unit test", [["docs/themes.md", "apps/host/services/access/access.test.ts"]]],
    ["the notices the client build bundles", [["THIRD_PARTY_NOTICES.md", "apps/host/services/access/access.test.ts"]]],
    ["the worker folder a browser script copies", [["apps/telemetry/worker.ts"]]],
    ["the attributes that decide how every script is checked out", [[".gitattributes"]]],
    ["a folder the list does not name", [["plugins/new/index.ts"]]],
    ["a test file in a folder a browser script takes in whole", [["apps/web/public/render.html/example.test.ts"], ["apps/web/public/demo-transport.js/smoke.test.ts"]]],
    ["a test file outside the folders unit tests live in", [[".env-cache.test.ts"], ["packages/protocol/copy.test.tsx"]]],
    ["a folder's own name, which is no path inside it", [["apps/push-relay"]]],
    ["a name git quotes", [["\"docs/\\303\\251.md\""]]],
    ["one reaching path among others that do not", [["apps/push-relay/worker.ts", "changelog.d/fix.md", "next/client/way.ts"]]],
    ["no path at all", [[]]],
  ];
  it.each(KEPT)("keeps them for %s", (_, lists) => {
    for (const paths of lists) expect(reach(...paths)).toBe("browser=true\n");
  });

  it.each([
    ["what the client's own ways alone walk", ["next/ways/ways.ts", "next/ways/server.ts"]],
    ["unit tests", ["next/bridge/lib/relay/channel.test.ts", "apps/host/relay/service.test.ts", "next/client/way.test.ts", "scripts/check.test.ts", "apps/host/integrations/pi-ask.test.ts"]],
    ["the push worker and the site", ["apps/push-relay/worker.ts", "ovis-site/index.html"]],
    ["the phone apps' own folders", ["apps/mobile/android/app/build.gradle", "apps/mobile/ios/App/Info.plist", "apps/mobile/store/listing.json"]],
    ["the installers", ["install.sh", "install.ps1"]],
    ["the runner launcher", ["scripts/self-hosted-runner/run.sh"]],
    ["another workflow", [".github/workflows/beta.yml", ".github/workflows/windows-install.yml"]],
    ["a changelog fragment beside a unit test", ["changelog.d/fix.md", "apps/host/store.test.ts"]],
  ])("leaves them out for %s", (_, paths) => {
    expect(reach(...paths)).toBe("browser=false\n");
  });

  it("reads a last line that has no newline", () => {
    const result = spawnSync("bash", [join(root, "scripts/ci-browser-reach.sh")], { input: "apps/push-relay/worker.ts\nnext/client/main.tsx", encoding: "utf8" });
    expect(result.stdout).toBe("browser=true\n");
  });

  const NAMED_NOT_READ: Record<string, string[]> = {};

  it("reads a path a script names relative to its own folder, `../` included", () => {
    const named = namedPaths(["scripts/check/isolation.ts"]);
    for (const path of ["scripts/disposable-config.ts", "scripts/test-shell.ts", "scripts/check/process-groups.ts"]) expect(named.get(path), path).toEqual(new Set(["scripts/check/isolation.ts"]));
  });

  it("leaves out no path that a browser job's script names", () => {
    const lane = serialBrowserScripts();
    const sources = [...new Set([...lane, "next/bridge/vite.config.ts", "scripts/build-cache.ts", "scripts/built-client.ts", "scripts/ci-browser-parallel.ts", "scripts/ci-browser.sh", "scripts/demo-server.ts", "scripts/test-herdr.ts", "scripts/test-shell.ts", "scripts/ci-chromium.sh", "scripts/ci-ffmpeg.sh", "scripts/check.ts", "scripts/check/isolation.ts",])].filter((file) => existsSync(join(root, file)));
    expect(lane.length).toBeGreaterThan(3);
    const named = namedPaths(sources);
    for (const script of lane) (named.get(script) ?? named.set(script, new Set()).get(script)!).add("scripts/ci-browser.sh");
    const paths = [...named.keys()];
    const result = spawnSync("bash", ["-c", "while IFS= read -r path; do printf '%s\\n' \"$path\" | bash \"$0\" | grep -q browser=false && echo \"$path\"; done; true", join(root, "scripts/ci-browser-reach.sh")], { input: paths.map((path) => `${path}\n`).join(""), encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const leftOut = result.stdout.split("\n").filter((path) => path !== "");
    const unexplained = leftOut.flatMap((path) => [...named.get(path)!].filter((file) => !(NAMED_NOT_READ[path] ?? []).includes(file)).map((file) => `${path} (named in ${file})`));
    expect(unexplained, "A browser job's script names a path that scripts/ci-browser-reach.sh leaves out, so a pull request changing only that path would skip the job that reads it. Take the path out of the script's list, or, when that script only names it and never reads it, list the script under the path in NAMED_NOT_READ here.").toEqual([]);
    const stale = Object.entries(NAMED_NOT_READ).flatMap(([path, files]) => files.filter((file) => !leftOut.includes(path) || !named.get(path)!.has(file)).map((file) => `${path}: ${file}`));
    expect(stale, "These scripts no longer name these paths, or the paths are no longer left out: remove them from NAMED_NOT_READ.").toEqual([]);
  });
});

describe("ci.yml and the browser jobs a change cannot reach", () => {
  it("skips only the two browser jobs, and only by the change's reach", () => {
    expect(ci.jobs["browser-main"]!.if).toBe(BROWSER);
    expect(ci.jobs["browser-other"]!.if).toBe(BROWSER);
    expect(Object.entries(ci.jobs).filter(([, job]) => (job.if ?? "").includes("outputs.browser")).map(([id]) => id)).toEqual(["browser-main", "browser-other"]);
    expect(ci.jobs["integration-browser"]!.needs).toEqual(["changes", "integration", "browser-main", "browser-other"]);
  });

  const verdict = async (env: Record<string, string>): Promise<number> => {
    const check = ci.jobs["integration-browser"]!.steps!.find((step) => step.name === "Check results")!;
    return (await runScript(check.run!, tmpdir(), { CODE: "true", DRAFT: "false", BROWSER: "true", INTEGRATION: "", INTEGRATION_RESULT: "success", BROWSER_MAIN_RESULT: "success", BROWSER_OTHER_RESULT: "success", ...env })).code;
  };
  const SKIPPED = { BROWSER_MAIN_RESULT: "skipped", BROWSER_OTHER_RESULT: "skipped" };

  it("passes the required check on skipped browser jobs only when the change cannot reach them", async () => {
    expect(await verdict({})).toBe(0);
    expect(await verdict({ BROWSER: "false", ...SKIPPED })).toBe(0);
    expect(await verdict({ BROWSER: "true", ...SKIPPED })).toBe(1);
    expect(await verdict({ BROWSER: "", ...SKIPPED })).toBe(1);
    expect(await verdict({ BROWSER: "False", ...SKIPPED })).toBe(1);
  });

  it("asks the integration tests to be skipped when they were left to the merge queue, and to pass in any other run", async () => {
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped" })).toBe(0);
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped", BROWSER: "false", ...SKIPPED })).toBe(0);
    for (const result of ["success", "failure", "cancelled", ""]) expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: result }), result).toBe(1);
    for (const result of ["skipped", "failure", "cancelled", ""]) expect(await verdict({ INTEGRATION_RESULT: result }), result).toBe(1);
    // the browser jobs still count, and a draft is still not green
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped", BROWSER_MAIN_RESULT: "failure" })).toBe(1);
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped", BROWSER_OTHER_RESULT: "cancelled" })).toBe(1);
    expect(await verdict({ INTEGRATION: "false", INTEGRATION_RESULT: "skipped", DRAFT: "true" })).toBe(1);
  });

  it("fails it when a browser job that was to be skipped ended any other way, or the integration tests did not pass", async () => {
    expect(await verdict({ BROWSER: "false", BROWSER_MAIN_RESULT: "failure", BROWSER_OTHER_RESULT: "skipped" })).toBe(1);
    expect(await verdict({ BROWSER: "false", BROWSER_MAIN_RESULT: "skipped", BROWSER_OTHER_RESULT: "cancelled" })).toBe(1);
    expect(await verdict({ BROWSER: "false", BROWSER_MAIN_RESULT: "success", BROWSER_OTHER_RESULT: "skipped" })).toBe(1);
    expect(await verdict({ BROWSER: "false", ...SKIPPED, INTEGRATION_RESULT: "failure" })).toBe(1);
    expect(await verdict({ BROWSER: "false", ...SKIPPED, INTEGRATION_RESULT: "skipped" })).toBe(1);
    expect(await verdict({ BROWSER: "false", ...SKIPPED, DRAFT: "true" })).toBe(1);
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
