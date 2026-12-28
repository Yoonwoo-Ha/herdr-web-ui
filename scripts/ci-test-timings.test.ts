import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CHECK_ARTIFACT, lastAttemptArtifacts, longestFirst, shardFiles, suiteTestFiles, testFiles } from "./ci-test-timings.ts";

const repo = join(import.meta.dir, "..");

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("the unit and integration file list", () => {
  it("holds every tracked test file, so a new or moved folder runs in CI", () => {
    const git = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.test.ts", "*.test.tsx"], { cwd: repo });
    expect(git.exitCode).toBe(0);
    const tracked = git.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file)));
    expect(tracked.length).toBeGreaterThan(1000);
    const listed = new Set(testFiles());
    expect(tracked.filter((file) => !listed.has(file)),
      "Add these files' folder to the roots of testFiles() in scripts/ci-test-timings.ts: CI's unit and integration runs read only those folders.").toEqual([]);
  });

  it("reads the workspace packages", () => {
    const root = mkdtempSync(join(tmpdir(), "ci-test-files-"));
    made.push(root);
    for (const file of ["packages/hc/connection.test.ts", "packages/protocol/src/frames.test.tsx", "packages/hc/connection.ts"]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    expect(testFiles(root)).toEqual(["packages/hc/connection.test.ts", "packages/protocol/src/frames.test.tsx"]);
  });

  it("balances measured integration files across shards without mixing in unit tests", () => {
    const files = ["scripts/unit.test.ts", "apps/cli/short.contract.test.ts", "apps/cli/medium.contract.test.ts", "apps/cli/long.contract.test.ts"];
    const timings = { "apps/cli/short.contract.test.ts": 2, "apps/cli/medium.contract.test.ts": 8, "apps/cli/long.contract.test.ts": 10 };
    expect(suiteTestFiles(files, "integration", { timings, shard: "1/2" })).toEqual(["apps/cli/long.contract.test.ts"]);
    expect(suiteTestFiles(files, "integration", { timings, shard: "2/2" })).toEqual(["apps/cli/short.contract.test.ts", "apps/cli/medium.contract.test.ts"]);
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

describe("the order and the shards", () => {
  it("starts the longest files first and keeps the listed order on a tie", () => {
    const timings = { "a.ts": 10, "b.ts": 300, "c.ts": 50, "d.ts": 50, "e.ts": 0 };
    expect(longestFirst(["e.ts", "a.ts", "d.ts", "b.ts", "c.ts"], timings)).toEqual(["b.ts", "d.ts", "c.ts", "a.ts", "e.ts"]);
    expect(longestFirst(["a.ts", "b.ts"], {})).toEqual(["a.ts", "b.ts"]);
  });

  it("starts a file the table does not hold before the longest one it does", () => {
    const timings = { "a.ts": 10, "b.ts": 300, "c.ts": 50 };
    expect(longestFirst(["a.ts", "new.ts", "c.ts", "b.ts"], timings)).toEqual(["new.ts", "b.ts", "c.ts", "a.ts"]);
    expect(longestFirst(["a.ts", "new-1.ts", "b.ts", "new-2.ts", "c.ts", "new-3.ts"], timings))
      .toEqual(["new-1.ts", "new-2.ts", "new-3.ts", "b.ts", "c.ts", "a.ts"]);
    expect(longestFirst(["a.ts", "odd.ts", "b.ts"], { ...timings, "odd.ts": Number.NaN })).toEqual(["odd.ts", "b.ts", "a.ts"]);
  });

  it("splits the files by estimated time into disjoint shards that together hold every file once", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
    const timings = { "a.ts": 200, "b.ts": 100, "c.ts": 100, "d.ts": 90, "e.ts": 10 };
    expect(shardFiles(files, timings, "1/2", { setting: "SHARD" })).toEqual(["a.ts", "d.ts"]);
    expect(shardFiles(files, timings, "2/2", { setting: "SHARD" })).toEqual(["b.ts", "c.ts", "e.ts"]);
  });

  it("counts a file the table does not hold as the median in a shard's load, and deals it out in that place", () => {
    const timings = { "a.ts": 300, "b.ts": 100, "c.ts": 20 };
    expect(shardFiles(["new.ts", "a.ts", "b.ts", "c.ts"], timings, "1/2", { setting: "SHARD" })).toEqual(["a.ts"]);
    expect(shardFiles(["new.ts", "a.ts", "b.ts", "c.ts"], timings, "2/2", { setting: "SHARD" })).toEqual(["new.ts", "b.ts", "c.ts"]);
    const even = { "a.ts": 100, "b.ts": 100, "c.ts": 100 };
    expect(shardFiles(["new-1.ts", "new-2.ts", "a.ts"], even, "1/2", { setting: "SHARD" })).toEqual(["new-1.ts", "a.ts"]);
    expect(shardFiles(["new-1.ts", "new-2.ts", "a.ts"], even, "2/2", { setting: "SHARD" })).toEqual(["new-2.ts"]);
  });

  it("deals the files out in turn without timings, and keeps every file without a shard", () => {
    expect(shardFiles(["a.ts", "b.ts", "c.ts"], {}, "2/2", { setting: "SHARD" })).toEqual(["b.ts"]);
    expect(shardFiles(["a.ts", "b.ts"], {}, "1/1", { setting: "SHARD" })).toEqual(["a.ts", "b.ts"]);
    expect(shardFiles(["a.ts", "b.ts"], {}, undefined, { setting: "SHARD" })).toEqual(["a.ts", "b.ts"]);
    expect(shardFiles(["a.ts", "b.ts"], {}, " ", { setting: "SHARD" })).toEqual(["a.ts", "b.ts"]);
  });

  it("refuses a shard that is not k/n with 1 <= k <= n", () => {
    for (const shard of ["0/2", "3/2", "1/0", "2", "a/b", "1/2/3"]) expect(() => shardFiles(["a.ts"], {}, shard, { setting: "SHARD" })).toThrow("SHARD");
  });
});

it("refreshes file timings from every shard's latest attempt and from older unsharded runs", () => {
  expect(lastAttemptArtifacts([
    "check-fast-22-1", "integration-logs-22-1", "integration-logs-1-23-1",
    "integration-logs-1-23-2", "integration-logs-2-23-1", "windows-logs-1-23-1",
  ], CHECK_ARTIFACT)).toEqual([
    "check-fast-22-1", "integration-logs-1-23-2", "integration-logs-2-23-1", "integration-logs-22-1",
  ]);
});
