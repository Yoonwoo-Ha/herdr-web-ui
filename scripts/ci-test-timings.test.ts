import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lastAttemptArtifacts } from "./ci-browser-timings.ts";
import { CHECK_ARTIFACT, suiteTestFiles, testFiles } from "./ci-test-timings.ts";

const repo = join(import.meta.dir, "..");
// The desktop app's tests run in its own workflow (desktop-check.yml runs `bun test` in apps/desktop).
const DESKTOP = "apps/desktop/";

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("the unit and integration file list", () => {
  it("holds every tracked test file but the desktop app's, so a new or moved folder runs in CI", () => {
    const git = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.test.ts", "*.test.tsx"], { cwd: repo });
    expect(git.exitCode).toBe(0);
    const tracked = git.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file)));
    expect(tracked.length).toBeGreaterThan(1000);
    const listed = new Set(testFiles());
    expect(tracked.filter((file) => !file.startsWith(DESKTOP) && !listed.has(file)),
      "Add these files' folder to the roots of testFiles() in scripts/ci-test-timings.ts: CI's unit and integration runs read only those folders.").toEqual([]);
  });

  it("reads the workspace packages", () => {
    const root = mkdtempSync(join(tmpdir(), "ci-test-files-"));
    made.push(root);
    for (const file of ["packages/fap-link/link.test.ts", "packages/protocol/src/frames.test.tsx", "packages/fap-link/link.ts"]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    expect(testFiles(root)).toEqual(["packages/fap-link/link.test.ts", "packages/protocol/src/frames.test.tsx"]);
  });

  it("balances measured integration files across shards without mixing in unit tests", () => {
    const files = ["scripts/unit.test.ts", "tui/short.contract.test.ts", "tui/medium.contract.test.ts", "tui/long.contract.test.ts"];
    const timings = { "tui/short.contract.test.ts": 2, "tui/medium.contract.test.ts": 8, "tui/long.contract.test.ts": 10 };
    expect(suiteTestFiles(files, "integration", { timings, shard: "1/2" })).toEqual(["tui/long.contract.test.ts"]);
    expect(suiteTestFiles(files, "integration", { timings, shard: "2/2" })).toEqual(["tui/short.contract.test.ts", "tui/medium.contract.test.ts"]);
  });

  it("leaves the longest unit files to the shards without a build and keeps every shard populated", () => {
    const timings = { "long.test.ts": 100, "medium.test.ts": 70, "short.test.ts": 10 };
    const files = Object.keys(timings);
    const parts = [1, 2, 3].map((i) => suiteTestFiles(files, "unit", { timings, shard: `${i}/3` }));
    expect(parts[0]).toEqual(["short.test.ts"]);
    expect(parts.flat().sort()).toEqual(files.toSorted());
    expect(parts.every((part) => part.length > 0)).toBe(true);
    expect(suiteTestFiles(files, "unit", { timings })).toEqual(files);
  });

  it("deals the unit file that type-checks the whole checkout to a part other than the first, which runs typecheck and lint", () => {
    // short enough that the first part, the least loaded, would take it
    const timings = { "long.test.ts": 100, "medium.test.ts": 70, "scripts/typecheck.test.ts": 10 };
    const files = Object.keys(timings);
    expect([1, 2, 3].map((i) => suiteTestFiles(files, "unit", { timings, shard: `${i}/3` })))
      .toEqual([[], ["long.test.ts"], ["medium.test.ts", "scripts/typecheck.test.ts"]]);
    expect(suiteTestFiles(files, "unit", { timings, shard: "1/1" })).toEqual(files);
  });
});

it("refreshes file timings from every shard's latest attempt and from older unsharded runs", () => {
  expect(lastAttemptArtifacts([
    "check-fast-22-1", "integration-logs-22-1", "integration-logs-1-23-1",
    "integration-logs-1-23-2", "integration-logs-2-23-1", "browser-other-1-23-1",
  ], CHECK_ARTIFACT)).toEqual([
    "check-fast-22-1", "integration-logs-1-23-2", "integration-logs-2-23-1", "integration-logs-22-1",
  ]);
});
