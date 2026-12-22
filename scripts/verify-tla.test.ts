import { describe, expect, it } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./source-scan.ts";
import {
  ALL_TLA_TS_MODEL_NAMES,
  FAST_TLA_TS_MODEL_NAMES,
  classifyConfig,
  discoverTsModelFiles,
  evaluateApiRunResult,
  evaluateRunOutput,
  evaluateTsModelResult,
  evaluateTsMutantResult,
  loadSuiteExpectations,
  loadTsMutants,
  parseCfgInvariants,
  parseCliArgs,
  parseWorkerResult,
  partitionTsRuns,
  runTsWorker,
  TLA_SUITES,
  TLA_TOOLS_DIR,
  TLA_TS_MODELS,
  tsRuns,
  type TsModelWorkerResult,
} from "./verify-tla.ts";

describe("verify-tla helpers", () => {
  it("parses both inline and multiline INVARIANT / INVARIANTS blocks", () => {
    expect(
      parseCfgInvariants(`
        SPECIFICATION Spec
        CHECK_DEADLOCK FALSE
        INVARIANT SentAtMostOnce \\* inline comment
      `),
    ).toEqual(["SentAtMostOnce"]);

    expect(
      parseCfgInvariants(`
        SPECIFICATION Spec
        INVARIANTS SentAtMostOnce AckRemovesOnlySent
        CONSTANTS
          AllowExpiry = FALSE
      `),
    ).toEqual(["SentAtMostOnce", "AckRemovesOnlySent"]);

    expect(
      parseCfgInvariants(`
        SPECIFICATION Spec
        CONSTANTS
          Clients = {"a", "b"}
        INVARIANTS
          AcceptedQueueSurvivesClose
          NoTypingAfterLeaseLoss
        PROPERTY Liveness
      `),
    ).toEqual(["AcceptedQueueSurvivesClose", "NoTypingAfterLeaseLoss"]);
  });

  it("classifies passing, broken, and finding configs and rejects malformed ones", () => {
    expect(classifyConfig("ComposerLease.cfg", "ComposerLease.cfg", ["A", "B"])).toEqual({
      kind: "pass",
      cfg: "ComposerLease.cfg",
    });
    expect(classifyConfig("passing-marked.cfg", "ComposerLease.cfg", ["A"])).toEqual({
      kind: "pass",
      cfg: "passing-marked.cfg",
    });
    expect(classifyConfig("broken-lease.cfg", "ComposerLease.cfg", ["SentAtMostOnce"])).toEqual({
      kind: "violate",
      cfg: "broken-lease.cfg",
      invariant: "SentAtMostOnce",
    });
    expect(classifyConfig("finding-expired.cfg", "ComposerLease.cfg", ["SentAtMostOnce"])).toEqual({
      kind: "violate",
      cfg: "finding-expired.cfg",
      invariant: "SentAtMostOnce",
    });
    expect(() => classifyConfig("broken-two.cfg", "ComposerLease.cfg", ["A", "B"])).toThrow(
      /must name exactly one invariant/,
    );
    expect(() => classifyConfig("other.cfg", "ComposerLease.cfg", ["A"])).toThrow(
      /Unrecognized TLA\+ config name/,
    );
  });

  it("evaluates CLI pass and violation outputs accurately", () => {
    const passOk = evaluateRunOutput(
      { kind: "pass", cfg: "ComposerLease.cfg" },
      0,
      "Model checking completed. No error has been found.\n2456 states generated, 1030 distinct states found, 0 states left on queue.",
    );
    expect(passOk.ok).toBe(true);
    expect(passOk.generatedStates).toBe(2456);
    expect(passOk.distinctStates).toBe(1030);

    const passFail = evaluateRunOutput(
      { kind: "pass", cfg: "ComposerLease.cfg" },
      12,
      "Error: Invariant SentAtMostOnce is violated.",
    );
    expect(passFail.ok).toBe(false);

    const violateOk = evaluateRunOutput(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      12,
      "Error: Invariant SentAtMostOnce is violated.\n11 states generated, 7 distinct states found, 3 states left on queue.",
    );
    expect(violateOk.ok).toBe(true);

    const violateInitOk = evaluateRunOutput(
      { kind: "violate", cfg: "broken-init.cfg", invariant: "SentAtMostOnce" },
      12,
      "Error: Invariant SentAtMostOnce is violated by the initial state:",
    );
    expect(violateInitOk.ok).toBe(true);

    const violateSignalFail = evaluateRunOutput(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      null,
      "Error: Invariant SentAtMostOnce is violated.",
      "SIGKILL",
    );
    expect(violateSignalFail.ok).toBe(false);

    const violateWrongRule = evaluateRunOutput(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      12,
      "Error: Invariant MoveNeverDuplicates is violated.",
    );
    expect(violateWrongRule.ok).toBe(false);
  });

  it("evaluates structured in-process API results accurately", () => {
    const passOk = evaluateApiRunResult(
      { kind: "pass", cfg: "ComposerLease.cfg" },
      { status: "success", generatedStates: 2456, distinctStates: 1030 },
    );
    expect(passOk.ok).toBe(true);
    expect(passOk.distinctStates).toBe(1030);

    const passFail = evaluateApiRunResult(
      { kind: "pass", cfg: "ComposerLease.cfg" },
      { status: "invariant-violation", violation: { name: "SentAtMostOnce" } },
    );
    expect(passFail.ok).toBe(false);

    const violateOk = evaluateApiRunResult(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      { status: "invariant-violation", violation: { name: "SentAtMostOnce" }, distinctStates: 7 },
    );
    expect(violateOk.ok).toBe(true);

    const violateWrong = evaluateApiRunResult(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      { status: "invariant-violation", violation: { name: "MoveNeverDuplicates" } },
    );
    expect(violateWrong.ok).toBe(false);
  });

  it("evaluates TypeScript-native .tla.ts results and rejects any skipped export", () => {
    const base: TsModelWorkerResult = {
      file: "formal/typing-lease.tla.ts",
      status: "success",
      distinctStates: 352,
      generatedStates: 1909,
      depth: 10,
      compileMs: 100,
      checkMs: 500,
      notes: [],
      exportCounts: { called: 10, functions: 10 },
      violation: null,
      failure: null,
    };
    expect(evaluateTsModelResult(base).ok).toBe(true);
    for (const incomplete of [
      { distinctStates: null }, { distinctStates: 0 }, { exportCounts: null },
      { exportCounts: { called: 0, functions: 0 } }, { exportCounts: { called: 11, functions: 10 } },
    ]) expect(evaluateTsModelResult({ ...base, ...incomplete }).ok).toBe(false);
    const line = JSON.stringify(base);
    expect(parseWorkerResult(line, base.file)).toEqual(base);
    expect(() => parseWorkerResult(line, "formal/output-deadlines.tla.ts")).toThrow(/Unexpected TLA worker result/);
    expect(() => parseWorkerResult(line, undefined)).toThrow(/end of output/);

    expect(
      evaluateTsModelResult({
        ...base,
        exportCounts: { called: 9, functions: 10 },
      }).ok,
    ).toBe(false);

    expect(
      evaluateTsModelResult({
        ...base,
        notes: ["tla-ts calls no foo: it is async"],
      }).ok,
    ).toBe(false);

    expect(
      evaluateTsModelResult({
        ...base,
        status: "skipped-exports",
        failure: "One or more exported functions were skipped by tla-ts.",
      }).ok,
    ).toBe(false);

    const violated = evaluateTsModelResult({
      ...base,
      status: "invariant-violation",
      violation: {
        name: "noExclusionViolation",
        loopStart: null,
        trace: [{ step: 1, action: "<Initial predicate>", label: "", state: { count: "0" } }],
      },
    });
    expect(violated.ok).toBe(false);
    expect(violated.summary).toContain("noExclusionViolation");
    expect(violated.detail).toContain("State 1:");
  });

  it("parses CLI arguments across --fast, --full, ts, model names, and --engine tlc", () => {
    expect(parseCliArgs([], 4)).toEqual({
      suites: ["composer", "pending"],
      tsModels: ALL_TLA_TS_MODEL_NAMES,
      full: true,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(ALL_TLA_TS_MODEL_NAMES.filter((name) => !FAST_TLA_TS_MODEL_NAMES.includes(name))).toEqual(["account-list", "add-pc-wait", "relay-resume-table", "relay-resume-adapter", "leftover-bridges", "spare-channels", "status-collector", "hc-connection"]);
    expect(parseCliArgs(["--fast"], 4)).toEqual({
      suites: ["composer"],
      tsModels: FAST_TLA_TS_MODEL_NAMES,
      full: false,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["--full"], 4)).toEqual({
      suites: ["composer", "pending"],
      tsModels: ALL_TLA_TS_MODEL_NAMES,
      full: true,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["ts"], 4)).toEqual({
      suites: [],
      tsModels: ALL_TLA_TS_MODEL_NAMES,
      full: false,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["typing-lease", "relay-resume-policy"], 4)).toEqual({
      suites: [],
      tsModels: ["typing-lease", "relay-resume-policy"],
      full: false,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["composer", "--workers", "2", "--engine", "tlc", "--config", "broken-lease.cfg"], 4)).toEqual({
      suites: ["composer"],
      tsModels: [],
      full: false,
      engine: "tlc",
      workers: 2,
      configFilter: "broken-lease.cfg",
      help: false,
    });
    expect(parseCliArgs(["--engine", "tlc"], 4)).toEqual({
      suites: ["composer", "pending"],
      tsModels: [],
      full: true,
      engine: "tlc",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["card-waits", "--full"], 4)).toMatchObject({ suites: [], tsModels: ["card-waits"], full: true });
    expect(() => parseCliArgs(["--engine", "tlc", "ts"], 4)).toThrow(/checks \.tla specs only/);
    expect(() => parseCliArgs(["--engine", "bad"], 4)).toThrow(/--engine must be/);
    expect(() => parseCliArgs(["--workers", "0"], 4)).toThrow(/--workers must be/);
    expect(() => parseCliArgs(["unknown"], 4)).toThrow(/Unknown argument/);
  });

  it("loads and classifies every checked-in TLA+ config cleanly", () => {
    const composer = loadSuiteExpectations(TLA_SUITES.composer);
    expect(composer[0]).toEqual({ kind: "pass", cfg: "ComposerLease.cfg" });
    expect(composer.some((e) => e.kind === "violate" && e.cfg.startsWith("broken-"))).toBe(true);
    expect(composer.some((e) => e.kind === "violate" && e.cfg.startsWith("finding-"))).toBe(true);

    const pending = loadSuiteExpectations(TLA_SUITES.pending);
    expect(pending[0]).toEqual({ kind: "pass", cfg: "PendingLease.cfg" });
    expect(pending.filter((e) => e.kind === "violate").length).toBeGreaterThanOrEqual(10);
  });

  it("registers every formal/*.tla.ts model on disk and verifies target source files exist", () => {
    const onDisk = discoverTsModelFiles();
    const registered = Object.values(TLA_TS_MODELS)
      .map((model) => model.file)
      .sort();
    expect(onDisk).toEqual(registered);
    expect(onDisk.length).toBeGreaterThanOrEqual(9);
    for (const model of Object.values(TLA_TS_MODELS)) {
      expect(existsSync(join(repo, model.file))).toBe(true);
      expect(existsSync(join(repo, model.target))).toBe(true);
    }
  });

  it("lists for every model a mutant whose text occurs once in its target", () => {
    const mutants = loadTsMutants();
    expect(Object.keys(mutants).sort()).toEqual(discoverTsModelFiles());
    for (const [file, entries] of Object.entries(mutants)) {
      expect(entries.length, file).toBeGreaterThan(0);
      expect(new Set(entries.map((entry) => entry.name)).size, file).toBe(entries.length);
      for (const { name, target, before, after, breaks } of entries) {
        expect(readFileSync(join(repo, target), "utf8").split(before).length - 1, `${file}::${name}`).toBe(1);
        expect(after, `${file}::${name}`).not.toBe(before);
        expect(readFileSync(join(repo, file), "utf8"), `${file}::${name}`).toContain(`export const ${breaks} =`);
      }
    }
  });

  it("accepts a mutant only when the model violates the rule it names", () => {
    const result: TsModelWorkerResult = {
      file: "formal/typing-lease.tla.ts::waiter-skips-the-fence",
      status: "invariant-violation",
      distinctStates: 121,
      generatedStates: 300,
      depth: 5,
      compileMs: 100,
      checkMs: 500,
      notes: [],
      exportCounts: { called: 10, functions: 10 },
      violation: { name: "noExclusionViolation", loopStart: null, trace: [] },
      failure: null,
    };
    expect(evaluateTsMutantResult(result, "noExclusionViolation").ok).toBe(true);
    expect(evaluateTsMutantResult(result, "anotherRule").ok).toBe(false);
    expect(evaluateTsMutantResult({ ...result, status: "success", violation: null }, "noExclusionViolation").ok).toBe(false);
    const failed = evaluateTsMutantResult({ ...result, status: "compile-error", violation: null, failure: "no such file" }, "noExclusionViolation");
    expect(failed.ok).toBe(false);
    expect(failed.summary).toContain("compile-error: no such file");
  });

  it("partitions the models and their mutants in balanced snake order respecting worker count", () => {
    const mutants = loadTsMutants();
    const runs = tsRuns(ALL_TLA_TS_MODEL_NAMES, mutants);
    expect(runs.slice(0, ALL_TLA_TS_MODEL_NAMES.length).map((run) => run.name)).toEqual([...ALL_TLA_TS_MODEL_NAMES]);
    expect(runs.filter((run) => run.breaks !== undefined)).toHaveLength(Object.values(mutants).flat().length);
    expect(tsRuns(["typing-lease"], mutants).map((run) => run.file)).toEqual([
      "formal/typing-lease.tla.ts",
      "formal/typing-lease.tla.ts::waiter-skips-the-fence",
    ]);
    expect(() => tsRuns(["typing-lease"], {})).toThrow(/lists no mutant of formal\/typing-lease\.tla\.ts/);
    expect(() => tsRuns(["typing-lease"], { "formal/typing-lease.tla.ts": [] })).toThrow(/lists no mutant/);
    expect(partitionTsRuns(runs, 1)).toEqual([runs]);

    const four = partitionTsRuns(runs, 8, 4);
    expect(four).toHaveLength(4);
    expect(four.flat().map((run) => run.name).sort()).toEqual(runs.map((run) => run.name).sort());
    expect(Math.max(...four.map((shard) => shard.length))).toBeLessThanOrEqual(Math.ceil(runs.length / 4));
  });

  it("pins tla-ts in an isolated lockfile outside root node_modules", () => {
    const manifest = JSON.parse(readFileSync(join(repo, TLA_TOOLS_DIR, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const version = manifest.dependencies?.["tla"];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const lock = readFileSync(join(repo, TLA_TOOLS_DIR, "bun.lock"), "utf8");
    expect(lock).toContain(`"tla@${version}"`);
  });

  it("catches planted invariant violations and rejects skipped exports in .tla.ts models", () => withTempDir("ovis-tla-negative-", (scratch) => {
    const violatedFile = join(scratch, "planted-violation.tla.ts");
    writeFileSync(
      violatedFile,
      [
        "let level = 0;",
        "export const bump = () => { if (level < 3) level += 1; };",
        "export const plantedInvariant = () => level < 2;",
      ].join("\n"),
    );
    const skippedFile = join(scratch, "skipped-export.tla.ts");
    writeFileSync(
      skippedFile,
      [
        "let count = 0;",
        "export const bump = () => { if (count < 2) count += 1; };",
        "export function* ignoredGenerator() { count += 1; yield count; }",
        "export const ok = () => count <= 2;",
      ].join("\n"),
    );

    const [violatedResult, skippedResult] = runTsWorker([violatedFile, skippedFile], 1);
    expect(violatedResult).toBeDefined();
    expect(violatedResult!.status).toBe("invariant-violation");
    expect(violatedResult!.violation?.name).toBe("plantedInvariant");
    expect(evaluateTsModelResult(violatedResult!).ok).toBe(false);

    expect(skippedResult).toBeDefined();
    expect(skippedResult!.status).toBe("skipped-exports");
    expect(evaluateTsModelResult(skippedResult!).ok).toBe(false);
  }), 120_000);
});
