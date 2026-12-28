import { describe, expect, it, spyOn } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./source-scan.ts";
import { loadTsModels } from "./verify-tla-models.ts";
import {
  classifyConfig,
  evaluateApiRunResult,
  evaluateRunOutput,
  evaluateTsModelResult,
  evaluateTsMutantResult,
  loadSuiteExpectations,
  parseCfgInvariants,
  parseCliArgs,
  parseWorkerResult,
  partOf,
  resolveNodeBinary,
  runTsPool,
  runTsWorker,
  TLA_SUITES,
  TLA_TOOLS_DIR,
  tsRuns,
  type TsModelWorkerResult,
} from "./verify-tla.ts";

const MODELS = loadTsModels();
const names = (models: readonly { readonly name: string }[]): string[] => models.map(({ name }) => name);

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
      name: "typing-lease",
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
      heapUsed: 1,
    };
    expect(evaluateTsModelResult(base).ok).toBe(true);
    for (const incomplete of [
      { distinctStates: null }, { distinctStates: 0 }, { exportCounts: null },
      { exportCounts: { called: 0, functions: 0 } }, { exportCounts: { called: 11, functions: 10 } },
    ]) expect(evaluateTsModelResult({ ...base, ...incomplete }).ok).toBe(false);
    const line = JSON.stringify(base);
    expect(parseWorkerResult(line, "typing-lease")).toEqual(base);
    expect(() => parseWorkerResult(line, "output-deadlines")).toThrow(/Unexpected TLA worker result/);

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
      tsModels: MODELS,
      full: true,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["--fast"], 4)).toEqual({
      suites: ["composer"],
      tsModels: MODELS.filter(({ slow }) => !slow),
      full: false,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["--full"], 4)).toEqual({
      suites: ["composer", "pending"],
      tsModels: MODELS,
      full: true,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["ts"], 4)).toEqual({
      suites: [],
      tsModels: MODELS,
      full: false,
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["typing-lease", "relay-resume-policy", "typing-lease"], 4)).toEqual({
      suites: [],
      tsModels: ["typing-lease", "relay-resume-policy"].map((name) => MODELS.find((model) => model.name === name)!),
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
    expect(parseCliArgs(["card-waits", "--full"], 4)).toMatchObject({ suites: [], tsModels: [{ name: "card-waits" }], full: true });
    expect(parseCliArgs(["--fast", "--since", "abc123"], 4)).toMatchObject({ tsModels: MODELS, full: false, since: "abc123" });
    expect(parseCliArgs(["--fast", "--part", "2/3"], 4)).toMatchObject({ suites: ["composer"], part: { index: 2, total: 3 } });
    for (const part of ["", "2", "0/3", "4/3", "1/0", "1/3x", "9007199254740993/9007199254740992"]) expect(() => parseCliArgs(["--fast", "--part", part], 4)).toThrow(/--part must be "k\/n"/);
    expect(() => parseCliArgs(["--fast", "--since"], 4)).toThrow(/--since requires a commit/);
    expect(() => parseCliArgs(["--engine", "tlc", "ts"], 4)).toThrow(/checks \.tla specs only/);
    expect(() => parseCliArgs(["--engine", "bad"], 4)).toThrow(/--engine must be/);
    expect(() => parseCliArgs(["--workers", "0"], 4)).toThrow(/--workers must be/);
    expect(() => parseCliArgs(["unknown"], 4)).toThrow(/Unknown argument/);
  });

  it("deals every run to exactly one part, also those of a model added since", () => {
    const added = { name: "added-tomorrow", file: "formal/added-tomorrow.tla.ts", data: "", target: "x.ts", mutants: [1, 2, 3, 4].map((at) => ({ name: `m${at}`, before: "a", after: "b", breaks: "r" })) };
    for (const models of [MODELS, [...MODELS, added], [added]]) {
      const runs = tsRuns(models);
      for (const total of [1, 2, 3, 4, 7]) {
        const parts = Array.from({ length: total }, (_, at) => partOf(runs, { index: at + 1, total }));
        expect(parts.flat().map(({ name }) => name).sort()).toEqual(runs.map(({ name }) => name).sort());
        const sizes = parts.map(({ length }) => length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      }
      expect(partOf(runs, undefined)).toEqual(runs);
    }
  });

  it("checks each spec config, model and mutant in one of the parts it is run in", async () => {
    const model = MODELS.find(({ name }) => name === "output-deadlines")!;
    const outputs = await Promise.all([1, 2, 3].map(async (at) => {
      const child = Bun.spawn([process.execPath, "scripts/verify-tla.ts", "composer", model.name, "--part", `${at}/3`], { cwd: repo, stdout: "pipe", stderr: "inherit" });
      const output = await new Response(child.stdout).text();
      expect(await child.exited, output).toBe(0);
      return output;
    }));
    const checked = outputs.flatMap((output) => [...output.matchAll(/^ {2}(\S+) +PASS /gm)].map((match) => match[1]!));
    expect(checked.sort()).toEqual([...loadSuiteExpectations(TLA_SUITES.composer).map(({ cfg }) => cfg), ...tsRuns([model]).map(({ name }) => name)].sort());
  }, 120_000);

  it("fails before any model runs where it cannot tell what a pull request changed", () => {
    const run = (since: string) => spawnSync(process.execPath, ["scripts/verify-tla.ts", "--fast", "--since", since], { cwd: repo, encoding: "utf8" });
    const [none, unknown] = [run(""), run("f".repeat(40))];
    expect(none).toMatchObject({ status: 2, stdout: "", stderr: "--since requires a commit (in a pull request's CI run, RATCHET_BASE).\n" });
    expect(unknown).toMatchObject({ status: 2, stdout: "", stderr: expect.stringContaining(`git cannot tell what changed since ${"f".repeat(40)} (fatal: `) });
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

  it("finds each model by its two files, and refuses one without its data or a mutant, and data without a model", () => withTempDir("ovis-tla-models-", (root) => {
    const put = (file: string, text: string): void => writeFileSync(join(root, "formal", file), text);
    const mutant = { name: "never-counts", before: "+= 1", after: "+= 0", breaks: "counts" };
    mkdirSync(join(root, "formal"));
    expect(() => loadTsModels(root)).toThrow("formal/ has no model");
    for (const file of ["two.tla.ts", "one.tla.ts", "bounds.ts", "tsconfig.json"]) put(file, "");
    put("one.model.json", JSON.stringify({ target: "app/one.ts", mutants: [mutant] }));
    expect(() => loadTsModels(root)).toThrow(/^formal\/two\.tla\.ts needs formal\/two\.model\.json .*no such file/);
    put("two.model.json", '{ "target": "app/two.ts", ');
    expect(() => loadTsModels(root)).toThrow(/^formal\/two\.tla\.ts needs formal\/two\.model\.json .*JSON/);
    for (const none of [{}, { mutants: [] }]) {
      put("two.model.json", JSON.stringify({ target: "app/two.ts", ...none }));
      expect(() => loadTsModels(root)).toThrow("formal/two.model.json lists no mutant: add a break of app/two.ts");
    }
    put("two.model.json", JSON.stringify({ target: "app/two.ts", slow: true, mutants: [mutant] }));
    const models = loadTsModels(root);
    expect(models).toEqual([
      { name: "one", file: "formal/one.tla.ts", data: "formal/one.model.json", target: "app/one.ts", mutants: [mutant] },
      { name: "two", file: "formal/two.tla.ts", data: "formal/two.model.json", target: "app/two.ts", slow: true, mutants: [mutant] },
    ]);
    expect(tsRuns(models)).toEqual([
      { name: "one", file: "formal/one.tla.ts" },
      { name: "two", file: "formal/two.tla.ts" },
      { name: "one::never-counts", file: "formal/one.tla.ts", mutant: { ...mutant, target: "app/one.ts" } },
      { name: "two::never-counts", file: "formal/two.tla.ts", mutant: { ...mutant, target: "app/two.ts" } },
    ]);
    put("three.model.json", "{}");
    expect(() => loadTsModels(root)).toThrow("formal/three.model.json has no model");
  }));

  it("lists for every model mutants whose text occurs once in its target, and rules the model has", () => {
    for (const { data, file, target, mutants } of MODELS) {
      const written = JSON.parse(readFileSync(join(repo, data), "utf8")) as Record<string, unknown>;
      expect(Object.keys(written).filter((key) => !["target", "slow", "mutants"].includes(key)), data).toEqual([]);
      expect([undefined, true], data).toContain(written["slow"] as true | undefined);
      expect(new Set(names(mutants)).size, data).toBe(mutants.length);
      for (const { name, before, after, breaks } of mutants) {
        expect(readFileSync(join(repo, target), "utf8").split(before).length - 1, `${data}: ${name}`).toBe(1);
        expect(after, `${data}: ${name}`).not.toBe(before);
        expect(readFileSync(join(repo, file), "utf8"), `${data}: ${name}`).toContain(`export const ${breaks} =`);
      }
    }
  });

  it("accepts a mutant only when the model violates the rule it names", () => {
    const result: TsModelWorkerResult = {
      name: "typing-lease::waiter-skips-the-fence",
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
      heapUsed: 1,
    };
    expect(evaluateTsMutantResult(result, "noExclusionViolation").ok).toBe(true);
    expect(evaluateTsMutantResult(result, "anotherRule").ok).toBe(false);
    expect(evaluateTsMutantResult({ ...result, status: "success", violation: null }, "noExclusionViolation").ok).toBe(false);
    const failed = evaluateTsMutantResult({ ...result, status: "compile-error", violation: null, failure: "no such file" }, "noExclusionViolation");
    expect(failed.ok).toBe(false);
    expect(failed.summary).toContain("compile-error: no such file");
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

  describe("the pool of workers", () => {
    /** Runs `runs` in a pool of stand-in workers: `answer` is what one does with the run in `run`, and `log` keeps what they did. */
    const pool = (runs: readonly string[], size: number, answer: string, look = async (ok: Promise<boolean>, log: () => string) => ({ ok: await ok, log: log() })) => withTempDir("ovis-tla-worker-", async (scratch) => {
      const [worker, log] = [join(scratch, "worker.mjs"), join(scratch, "log")];
      writeFileSync(log, "");
      writeFileSync(worker, `import { appendFileSync, closeSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = (text) => appendFileSync(${JSON.stringify(log)}, text + " ");
const said = () => readFileSync(${JSON.stringify(log)}, "utf8").split(" ");
const PASS = { status: "success", distinctStates: 1, generatedStates: 1, depth: 1, compileMs: 1, checkMs: 1, notes: [], exportCounts: { functions: 1, called: 1 }, violation: null, failure: null, heapUsed: 1 };
const tell = (more) => process.stdout.write(JSON.stringify({ name: run.name, ...PASS, ...more }) + "\\n");
let run;
log("start");
for await (const line of createInterface({ input: process.stdin })) {
  run = JSON.parse(line);
  log(run.name);
  ${answer}
}
log("end");`);
      return look(runTsPool(runs.map((name) => ({ name, file: `formal/${name}.tla.ts` })), size, [resolveNodeBinary(), worker]), () => readFileSync(log, "utf8").trim());
    });

    it("gives a free worker the next run while another is still busy", async () => {
      const { ok, log } = await pool(["long", "a", "b", "c"], 2, `if (run.name === "long") while (!said().includes("c")) await new Promise((r) => setTimeout(r, 5));
  tell();`);
      expect(ok).toBe(true);
      expect(log.split(" ").sort()).toEqual(["a", "b", "c", "end", "end", "long", "start", "start"]);
    });

    it("goes on in a new worker where one's memory is full", async () => {
      expect(await pool(["a", "b", "c"], 1, `tell({ heapUsed: run.name === "b" ? 3 * 1024 ** 3 : 1 });`)).toEqual({ ok: true, log: "start a b end start c end" });
    });

    it("goes on after a run that failed, and then fails", async () => {
      expect(await pool(["a", "b"], 1, `tell(run.name === "a" ? { status: "deadlock" } : {});`)).toEqual({ ok: false, log: "start a b end" });
    });

    it("starts no worker once another one failed, not even where one had just ended to make room", async () => {
      // "full" ends its worker for its memory, and that worker lives on until the failure of "broken" sweeps it
      const answer = `if (run.name === "full") { process.on("SIGTERM", () => { log("swept"); process.exit(0); }); setInterval(() => {}, 1000); tell({ heapUsed: 3 * 1024 ** 3 }); continue; }
  while (!said().includes("end")) await new Promise((r) => setTimeout(r, 5));
  process.exit(5);`;
      const spawn = spyOn(Bun, "spawn");
      try {
        const { log } = await pool(["full", "broken", "next"], 2, answer, async (ok, read) => {
          await expect(ok).rejects.toThrow("exited with code 5 at broken");
          return { ok: false, log: read() };
        });
        expect(log.split(" ").sort()).toEqual(["broken", "end", "full", "start", "start", "swept"]);
        expect(spawn).toHaveBeenCalledTimes(2);
      } finally {
        spawn.mockRestore();
      }
    });

    it("says where a worker ended and why", async () => {
      await expect(pool(["a", "b"], 1, `if (run.name === "b") { process.stdout.write('{"name":"b'); console.error("out of memory"); process.exit(134); }
  tell();`)).rejects.toThrow(/exited with code 134 at b:\nout of memory/);
      await expect(pool(["a"], 1, `tell(); process.exitCode = 3;`)).rejects.toThrow("exited with code 3 at its end");
      await expect(pool(["a", "b"], 2, `if (run.name === "a") process.exit(5);`)).rejects.toThrow("exited with code 5 at a");
      await expect(pool(["a", "b"], 1, `tell(); process.exit(6);`)).rejects.toThrow("exited with code 6 at b");
      // it reads no more before it answers, so that the next run always meets a broken pipe
      await expect(pool(["a", "b"], 1, `closeSync(0); console.error("out of memory"); tell(); process.exit(7);`)).rejects.toThrow(/exited with code 7 at b:\nout of memory/);
      await expect(pool(["a"], 1, `tell({ name: "z" });`)).rejects.toThrow("Unexpected TLA worker result for z, expected a");
    });
  });

  it("catches planted invariant violations and rejects skipped exports in .tla.ts models", () => withTempDir("ovis-tla-negative-", async (scratch) => {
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

    const [violatedResult, skippedResult] = await runTsWorker([violatedFile, skippedFile], 1);
    expect(violatedResult).toBeDefined();
    expect(violatedResult!.status).toBe("invariant-violation");
    expect(violatedResult!.violation?.name).toBe("plantedInvariant");
    expect(evaluateTsModelResult(violatedResult!).ok).toBe(false);

    expect(skippedResult).toBeDefined();
    expect(skippedResult!.status).toBe("skipped-exports");
    expect(evaluateTsModelResult(skippedResult!).ok).toBe(false);
  }), 120_000);
});
