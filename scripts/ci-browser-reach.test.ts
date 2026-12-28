import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { demoOnlyScripts, importClosure, serialBrowserScripts } from "./ci-browser-parallel.ts";
import { root, runScript } from "./shell-workflow-rules.ts";

type Job = { if?: string; needs?: string | string[]; steps?: { name?: string; run?: string; env?: Record<string, string> }[] };
const ci = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> };
const BROWSER = "needs.changes.outputs.code == 'true' && needs.changes.outputs.browser != 'false'";
const RELATED = "needs.changes.outputs.browser_parts != '[]'";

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
    ["the client", [["apps/web/src/App.tsx"]]],
    ["what the old page and the new one share", [["next/bridge/lib/transport.ts"], ["next/client/main.tsx", "next/bridge/lib/relay/channel.ts"]]],
    ["the server, alone or beside other paths", [["apps/host/index.ts"], ["packages/hc/connection.ts"], ["apps/host/relay/test-helpers.ts"], ["apps/host/index.ts", "apps/web/src/App.tsx"], ["apps/push-relay/worker.ts", "apps/host/platform/http.ts", "changelog.d/fix.md", "apps/host/platform/http.test.ts"]]],
    ["the wire contract", [["packages/protocol/protocol.ts"]]],
    ["a browser script", [["scripts/sidebar-filter-demo-regression.ts"]]],
    ["the demo", [["apps/web/site/demo/transport.ts"]]],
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
    ["a test file in a folder a browser script takes in whole", [["scripts/skill-menu-cases/codex-helper.test.ts"], ["apps/web/public/render.html/example.test.ts"], ["apps/web/public/demo-transport.js/smoke.test.ts"]]],
    ["a test file outside the folders unit tests live in", [[".env-cache.test.ts"], ["packages/protocol/copy.test.tsx"], ["apps/web/site/demo/transport.test.ts"]]],
    ["a folder's own name, which is no path inside it", [["apps/push-relay"]]],
    ["a name git quotes", [["\"docs/\\303\\251.md\""]]],
    ["one reaching path among others that do not", [["apps/push-relay/worker.ts", "changelog.d/fix.md", "apps/web/src/lib/api.ts"]]],
    ["no path at all", [[]]],
  ];
  it.each(KEPT)("keeps them for %s", (_, lists) => {
    for (const paths of lists) expect(reach(...paths)).toBe("browser=true\n");
  });

  it.each([
    ["the new Ovis but for what the old page shares with it", ["next/client/main.tsx", "next/bridge/pcs.ts"]],
    ["unit tests", ["next/bridge/lib/relay/channel.test.ts", "apps/host/relay/service.test.ts", "apps/web/src/components/Sidebar.test.tsx", "scripts/check.test.ts", "apps/host/integrations/pi-ask.test.ts"]],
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
    const result = spawnSync("bash", [join(root, "scripts/ci-browser-reach.sh")], { input: "apps/push-relay/worker.ts\napps/web/src/App.tsx", encoding: "utf8" });
    expect(result.stdout).toBe("browser=true\n");
  });

  const NAMED_NOT_READ: Record<string, string[]> = {
    "scripts/conventions.test.ts": ["scripts/demo-server.ts"],
    // the word, not the folder; the last copies the folder with the host, whose own tests load it
    "next/x": ["scripts/check.ts", "scripts/composer-draft-demo-regression.ts", "scripts/terminal-sync-output-regression.ts", "scripts/pwa-update-browser-qa.ts", "scripts/new-screens-regression.ts", "scripts/built-client.ts", /* it builds the shell with the new screens for scripts/relay-next-shell-qa.ts: as for the one below */ "scripts/relay-shell-qa-harness.ts"],
    // builds the new client for scripts/new-screens-regression.ts, which opens it from today's: a change to next/ alone is walked by next/ways, and by that script once a day (full-ci.yml)
    "next/client/x": ["scripts/built-client.ts"],
    "next/bridge/vite.config.ts": ["scripts/built-client.ts"],
  };

  it("reads a path a script names relative to its own folder, `../` included", () => {
    const named = namedPaths(["scripts/check/isolation.ts"]);
    for (const path of ["scripts/disposable-config.ts", "scripts/test-shell.ts", "scripts/check/process-groups.ts"]) expect(named.get(path), path).toEqual(new Set(["scripts/check/isolation.ts"]));
  });

  it("leaves out no path that a browser job's script names", () => {
    const lane = serialBrowserScripts();
    // a script that runs as parts (scripts/script-parts.ts): each part's entry file imports it
    const whole = lane.flatMap((entry) => [...readFileSync(join(root, entry), "utf8").matchAll(/import\("\.\/([\w.-]+\.ts)"\)/g)].map((match) => `scripts/${match[1]!}`));
    const sources = [...new Set([...lane, ...whole, "apps/web/vite.config.ts", "scripts/build-cache.ts", "scripts/built-client.ts", "scripts/ci-browser-parallel.ts", "scripts/ci-browser.sh", "scripts/demo-server.ts", "scripts/test-herdr.ts", "scripts/test-shell.ts", "scripts/ci-chromium.sh", "scripts/ci-ffmpeg.sh", "scripts/check.ts", "scripts/check/isolation.ts",
      // the parts scripts/ui-regression.ts and scripts/file-viewer-regression.ts run from files of their own
      "scripts/ui-composer-regression.ts", "scripts/ui-workspaces-regression.ts", "scripts/ui-parts-regression.ts",
      "scripts/file-viewer-reader-regression.ts", "scripts/file-viewer-panel-regression.ts", "scripts/file-viewer-transitions-regression.ts"])].filter((file) => existsSync(join(root, file)));
    expect(lane.length).toBeGreaterThan(100);
    const named = namedPaths(sources);
    for (const script of lane) (named.get(script) ?? named.set(script, new Set()).get(script)!).add("scripts/ci-browser.sh");
    expect(named.has("scripts/fixtures/file-preview.webm"), "a path built from parts is read too").toBe(true);
    const paths = [...named.keys()];
    const result = spawnSync("bash", ["-c", "while IFS= read -r path; do printf '%s\\n' \"$path\" | bash \"$0\" | grep -q browser=false && echo \"$path\"; done; true", join(root, "scripts/ci-browser-reach.sh")], { input: paths.map((path) => `${path}\n`).join(""), encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const leftOut = result.stdout.split("\n").filter((path) => path !== "");
    const unexplained = leftOut.flatMap((path) => [...named.get(path)!].filter((file) => !(NAMED_NOT_READ[path] ?? []).includes(file)).map((file) => `${path} (named in ${file})`));
    expect(unexplained, "A browser job's script names a path that scripts/ci-browser-reach.sh leaves out, so a pull request changing only that path would skip the job that reads it. Take the path out of the script's list, or, when that script only names it and never reads it, list the script under the path in NAMED_NOT_READ here.").toEqual([]);
    const stale = Object.entries(NAMED_NOT_READ).flatMap(([path, files]) => files.filter((file) => !leftOut.includes(path) || !named.get(path)!.has(file)).map((file) => `${path}: ${file}`));
    expect(stale, "These scripts no longer name these paths, or the paths are no longer left out: remove them from NAMED_NOT_READ.").toEqual([]);
  });
  it("leaves out, for a change to the server alone, no script that loads or names a file of the server", () => {
    const demoOnly = demoOnlyScripts(serialBrowserScripts());
    expect(demoOnly.length).toBeGreaterThan(50);
    for (const live of ["scripts/pane-mute-part1-demo-regression.ts", "scripts/agent-skill-menu-part1-demo-regression.ts", "scripts/boot-loading-demo-regression.ts", "scripts/core-kept-grid-demo-regression.ts"]) {
      expect(demoOnly).not.toContain(live);
    }
    const loaded = new Set(demoOnly.flatMap((script) => [...importClosure(root, script).files]));
    const hostFile = (path: string) => /^(?:server|apps\/(?:host|cli)|packages\/hc)\//.test(path);
    expect([...loaded].filter(hostFile), "A script left out for a server-only change loads a file of the server").toEqual([]);
    const named = namedPaths([...loaded].filter((file) => file.startsWith("scripts/")));
    expect([...named.keys()].filter(hostFile), "A script left out for a server-only change names a file of the server").toEqual([]);
  });
});

describe("ci.yml and the browser jobs a change cannot reach", () => {
  it("skips only the two browser jobs, and only by the change's reach or, for the other scripts, when none relates to it", () => {
    expect(ci.jobs["browser-main"]!.if).toBe(BROWSER);
    expect(ci.jobs["browser-other"]!.if).toBe(`${BROWSER} && ${RELATED}`);
    expect(Object.entries(ci.jobs).filter(([, job]) => (job.if ?? "").includes("outputs.browser")).map(([id]) => id)).toEqual(["browser-main", "browser-other"]);
    expect(ci.jobs["integration-browser"]!.needs).toEqual(["changes", "integration", "browser-main", "browser-other"]);
  });

  const verdict = async (env: Record<string, string>): Promise<number> => {
    const check = ci.jobs["integration-browser"]!.steps!.find((step) => step.name === "Check results")!;
    return (await runScript(check.run!, tmpdir(), { CODE: "true", DRAFT: "false", BROWSER: "true", BROWSER_PARTS: "", INTEGRATION: "", INTEGRATION_RESULT: "success", BROWSER_MAIN_RESULT: "success", BROWSER_OTHER_RESULT: "success", ...env })).code;
  };
  const SKIPPED = { BROWSER_MAIN_RESULT: "skipped", BROWSER_OTHER_RESULT: "skipped" };

  it("passes the required check on skipped browser jobs only when the change cannot reach them", async () => {
    expect(await verdict({})).toBe(0);
    expect(await verdict({ BROWSER: "false", ...SKIPPED })).toBe(0);
    expect(await verdict({ BROWSER: "true", ...SKIPPED })).toBe(1);
    expect(await verdict({ BROWSER: "", ...SKIPPED })).toBe(1);
    expect(await verdict({ BROWSER: "False", ...SKIPPED })).toBe(1);
  });

  it("asks the other scripts' job to pass when some relate to the change, and to be skipped when none does", async () => {
    expect(await verdict({ BROWSER_PARTS: "[1,2]" })).toBe(0);
    expect(await verdict({ BROWSER_PARTS: "[]", BROWSER_OTHER_RESULT: "skipped" })).toBe(0);
    for (const result of ["success", "failure", "cancelled"]) expect(await verdict({ BROWSER_PARTS: "[]", BROWSER_OTHER_RESULT: result })).toBe(1);
    for (const result of ["skipped", "failure", "cancelled"]) expect(await verdict({ BROWSER_PARTS: "[1,2]", BROWSER_OTHER_RESULT: result })).toBe(1);
    // the UI suites run whatever relates to the change
    for (const result of ["skipped", "failure", "cancelled"]) expect(await verdict({ BROWSER_PARTS: "[]", BROWSER_OTHER_RESULT: "skipped", BROWSER_MAIN_RESULT: result })).toBe(1);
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
