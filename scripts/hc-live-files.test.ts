import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HC_RELEASE } from "../apps/host/herdr-core/install.ts";
import { TEST_HC_VERSION } from "../packages/hc/core.fake.ts";
import { suiteTestFiles, testFiles } from "./ci-test-timings.ts";
import { root } from "./shell-workflow-rules.ts";

/**
 * A test that needs a real hc reads it from OVIS_TEST_HC_BIN and skips without it, and only the herdr-core live
 * contract job (ci.yml) sets it: a file that job does not name never runs in CI, and stays green there however it
 * fails. Every such file is named in that job.
 */
const HC_BIN = "OVIS_TEST_HC_BIN";
const ciWorkflow = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");

/** The text of ci.yml's herdr-core-live job, from its key to the next job's, without its comments: a path named only in one runs nothing. */
function liveJob(workflow: string): string {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line === "  herdr-core-live:");
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && /^ {2}[\w-]+:\s*$/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).map((line) => line.replace(/(^|\s)#.*$/, "")).join("\n");
}

/** Each test file of `files` whose text reads OVIS_TEST_HC_BIN and that the live job does not name, sorted. */
function unnamedHcTests(files: ReadonlyMap<string, string>, workflow: string): string[] {
  const job = liveJob(workflow);
  return [...files].filter(([path, text]) => /\.test\.tsx?$/.test(path) && text.includes(HC_BIN) && !job.includes(`./${path}`))
    .map(([path]) => path).sort();
}

describe("the tests that need a real hc", () => {
  it("use the same release as the installer, generated types, fake and runner image", () => {
    const ci = Bun.YAML.parse(ciWorkflow) as { jobs: Record<string, { env: Record<string, string>; strategy?: unknown }> };
    const job = ci.jobs["herdr-core-live"]!;
    const schema = JSON.parse(readFileSync(join(root, "scripts", "hc-schema.json"), "utf8")) as { info: { version: string } };
    const image = readFileSync(join(root, "scripts", "self-hosted-runner", "Dockerfile"), "utf8");
    const version = HC_RELEASE.version;
    const sha = HC_RELEASE.targets["linux-x64"]!.sha256;
    expect(job.strategy).toBeUndefined();
    expect(job.env).toMatchObject({ HC_VERSION: version, HC_SHA256: sha });
    expect(schema.info.version).toBe(version);
    expect(TEST_HC_VERSION).toBe(version);
    expect(image.match(/^ARG HC_VERSION=(\S+)$/m)?.[1]).toBe(version);
    expect(image.match(/^ARG HC_SHA256=(\S+)$/m)?.[1]).toBe(sha);
  });

  it("are all named in CI's herdr-core live contract job", () => {
    const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.test.ts", "*.test.tsx"], { cwd: root });
    expect(listed.exitCode).toBe(0);
    const paths = listed.stdout.toString().split("\0").filter((path) => path !== "" && existsSync(join(root, path)));
    const files = new Map(paths.map((path) => [path, readFileSync(join(root, path), "utf8")] as const));
    const readers = [...files].filter(([, text]) => text.includes(HC_BIN));
    // this file names the variable too, and is no hc test: the rest are
    expect(readers.length).toBeGreaterThan(1);
    expect(unnamedHcTests(new Map(readers.filter(([path]) => path !== "scripts/hc-live-files.test.ts")), ciWorkflow)).toEqual([]);
  });

  it("have the new Ovis's integration tests beside them: the merge queue runs no Integration tests for a change to next/ alone", () => {
    const own = suiteTestFiles(testFiles(root), "integration", { timings: {} }).filter((path) => /^(apps\/web|packages\/(?:api|agents|wire)|scripts\/compare)\//.test(path));
    expect(own).toContain("scripts/compare/compare.contract.test.ts");
    expect(own).toContain("packages/api/talk.contract.test.ts");
    expect(own.filter((path) => !liveJob(ciWorkflow).includes(`./${path}`)), "Name these in ci.yml's herdr-core live contract job").toEqual([]);
  });

  it("names a file that reads the hc and is not in the live job, counting neither another job nor a comment", () => {
    const workflow = [
      "jobs:",
      "  herdr-core-live:",
      "    steps:",
      "      - run: bun test ./apps/host/listed.contract.test.ts",
      "      # bun test ./apps/host/commented.contract.test.ts",
      "  fast:",
      "    steps:",
      "      - run: bun test ./apps/host/elsewhere.contract.test.ts",
    ].join("\n");
    const files = new Map([
      ["apps/host/listed.contract.test.ts", `const bin = process.env["${HC_BIN}"];`],
      ["apps/host/elsewhere.contract.test.ts", `const bin = process.env["${HC_BIN}"];`],
      ["apps/host/commented.contract.test.ts", `const bin = process.env["${HC_BIN}"];`],
      ["apps/host/missing.live.test.ts", `const bin = process.env["${HC_BIN}"];`],
      ["apps/host/plain.test.ts", "const bin = null;"],
      ["apps/host/helper.ts", `const bin = process.env["${HC_BIN}"];`],
    ]);
    expect(unnamedHcTests(files, workflow)).toEqual(["apps/host/commented.contract.test.ts", "apps/host/elsewhere.contract.test.ts", "apps/host/missing.live.test.ts"]);
  });
});
