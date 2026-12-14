import { describe, expect, it } from "bun:test";
import { attributeBatchFailure, isBatchSafeFile, isBatchSafeSource, planUnitBatches, unitBatchSize } from "./unit-batch.ts";

describe("unit test batch safety and planning", () => {
  it("classifies pure tests as batch-safe and isolates process-global or child-spawning tests", () => {
    expect(isBatchSafeSource('import { expect, it } from "bun:test"; it("ok", () => expect(1).toBe(1));')).toBe(true);
    expect(isBatchSafeSource('mock.module("./foo.ts", () => ({}));')).toBe(false);
    expect(isBatchSafeSource("process.chdir('/tmp');")).toBe(false);
    expect(isBatchSafeSource('process.env["FOO"] = "bar";')).toBe(false);
    expect(isBatchSafeSource("delete process.env.FOO;")).toBe(false);
    expect(isBatchSafeSource('Bun.spawn(["echo", "hi"]);')).toBe(false);
    expect(isBatchSafeSource("process.kill(0, 'SIGTERM');")).toBe(false);
    expect(isBatchSafeSource("globalThis.window = mockWin;")).toBe(false);
    expect(isBatchSafeSource('spyOn(herdr, "herdrRpc");')).toBe(false);
    expect(isBatchSafeSource("Bun.serve({ port: 0, fetch: () => new Response() });")).toBe(false);
    expect(isBatchSafeSource('import { Window } from "happy-dom";')).toBe(false);
    expect(isBatchSafeFile("apps/host/foo.test.ts")).toBe(true);
    expect(isBatchSafeFile("apps/host/foo.live.test.ts")).toBe(false);
    expect(isBatchSafeFile("apps/web/foo.test.tsx")).toBe(false);
  });

  it("isolates slow and unsafe files while batching fast pure files under count and second caps", () => {
    const files = ["a/one.test.ts", "a/two.test.ts", "a/three.test.ts", "b/slow.test.ts", "b/mock.test.ts"];
    const timings = { "a/one.test.ts": 0.4, "a/two.test.ts": 0.4, "a/three.test.ts": 0.4, "b/slow.test.ts": 5.0, "b/mock.test.ts": 0.2 };
    const sources: Record<string, string> = {
      "a/one.test.ts": "expect(1).toBe(1);",
      "a/two.test.ts": "expect(2).toBe(2);",
      "a/three.test.ts": "expect(3).toBe(3);",
      "b/slow.test.ts": "expect(4).toBe(4);",
      "b/mock.test.ts": 'mock.module("./x", () => ({}));',
    };
    const plan = planUnitBatches(files, timings, {
      maxBatchSize: 2,
      maxFileSeconds: 2.0,
      maxBatchSeconds: 4.0,
      readSource: (file) => sources[file]!,
      size: () => 100,
    });
    expect(plan.queue[0]).toEqual(["b/slow.test.ts"]);
    expect(plan.isolatedCount).toBe(3); // slow, mock, plus trailing solo a/two.test.ts
    expect(plan.batchCount).toBe(1);
    expect(plan.batchedFileCount).toBe(2);
    expect(plan.queue.flat().sort()).toEqual([...files].sort());
  });

  it("disables batching when maxBatchSize is 1", () => {
    const files = ["a.test.ts", "b.test.ts"];
    const plan = planUnitBatches(files, { "a.test.ts": 0.1, "b.test.ts": 0.2 }, { maxBatchSize: 1, size: () => 10 });
    expect(plan.queue).toEqual([["b.test.ts"], ["a.test.ts"]]);
    expect(plan.batchCount).toBe(0);
    expect(plan.isolatedCount).toBe(2);
  });

  it("validates UNIT_BATCH_SIZE values", () => {
    expect(unitBatchSize(undefined)).toBeGreaterThan(1);
    expect(unitBatchSize("1")).toBe(1);
    expect(unitBatchSize("16")).toBe(16);
    expect(() => unitBatchSize("0")).toThrow();
    expect(() => unitBatchSize("abc")).toThrow();
  });

  it("attributes failing files in both plain and GitHub Actions grouped batch output", () => {
    const gha = [
      "bun test v1.4.4",
      "",
      "::group::scripts/fine.test.ts:",
      "(pass) passes [0.04ms]",
      "",
      "::endgroup::",
      "",
      "::group::scripts/flaky.test.ts:",
      "(fail) grp > races [0.07ms]",
      "error: expect(received).toBe(expected)",
      "",
      "::endgroup::",
      "",
      " 1 pass",
      " 1 fail",
      "Ran 2 tests across 2 files. [12.00ms]",
    ].join("\n");
    const attributed = attributeBatchFailure(["scripts/fine.test.ts", "scripts/flaky.test.ts"], gha);
    expect(attributed).not.toBeNull();
    expect([...attributed!.keys()]).toEqual(["scripts/flaky.test.ts"]);
    expect(attributed!.get("scripts/flaky.test.ts")).toContain("(fail) grp > races [0.07ms]");

    const plain = [
      "./scripts/a.test.ts:",
      "(pass) ok [0.01ms]",
      "",
      "./scripts/b.test.ts:",
      "(fail) broken > first [0.02ms]",
      "(fail) broken > second [0.03ms]",
      "",
      " 1 pass",
      " 2 fail",
      "Ran 3 tests across 2 files. [8.00ms]",
    ].join("\n");
    const attributedPlain = attributeBatchFailure(["scripts/a.test.ts", "scripts/b.test.ts"], plain);
    expect(attributedPlain).not.toBeNull();
    expect([...attributedPlain!.keys()]).toEqual(["scripts/b.test.ts"]);
  });

  it("returns null so caller falls back to solo runs on crashes, missing files, or unhandled errors", () => {
    const missingFile = [
      "scripts/a.test.ts:",
      "(fail) broken [0.01ms]",
      " 0 pass",
      " 1 fail",
    ].join("\n");
    expect(attributeBatchFailure(["scripts/a.test.ts", "scripts/b.test.ts"], missingFile)).toBeNull();

    const withUnhandledError = [
      "scripts/a.test.ts:",
      "(pass) ok [0.01ms]",
      "scripts/b.test.ts:",
      "(fail) broken [0.01ms]",
      " 1 pass",
      " 1 fail",
      " 1 error",
    ].join("\n");
    expect(attributeBatchFailure(["scripts/a.test.ts", "scripts/b.test.ts"], withUnhandledError)).toBeNull();
  });
});
