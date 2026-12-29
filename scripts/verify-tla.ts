/**
 * Runs Ovis's formal verification suites using `tla-ts` (installed in isolation under
 * `.claude/tla-tools` so `@typescript/typescript6` never shadows root `typescript` 7's `tsc`):
 *
 * 1. TLA+ specifications (`ComposerLease.tla` and `PendingLease.tla`):
 *    - Executed in-process under Bun 1.5 via `tla`'s programmatic `parseModule` + `check` API
 *      (zero temp-directory copies, zero `TTrace` disk writes, structured `CheckResult`).
 *    - Every `*.cfg` is validated against its expected outcome:
 *      - main and `passing-*.cfg`: must complete with `status === "success"`
 *      - `broken-*.cfg` and `finding-*.cfg`: must violate the single invariant named in the cfg
 *    - Supports `--engine tlc` (official Java TLC via `TLA2TOOLS_JAR`) for `.tla` cross-checking.
 *
 * 2. TypeScript-native formal models (`formal/*.tla.ts`):
 *    - Executed across a small pool of persistent Node.js workers (`scripts/verify-tla-ts-worker.mjs`)
 *      using `tla`'s programmatic `compile()` + `check()` API so Node's `JS.tla` realm preparation is
 *      amortized across each worker's runs (`tla` rejects Bun's host realm during TypeScript
 *      compilation, and its JS.tla temporal checker is single-threaded per check). A worker takes
 *      the next run when it is free, so the runs need no order.
 *    - Fails hard if `tla-ts` skips ANY exported function (`notes.length > 0` or `called < functions`).
 *    - Every model runs again over its target as its `formal/<name>.model.json` breaks it, one site at a time in
 *      memory, and must then violate the rule the mutant names: a model that passes over broken code proves nothing.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { repo } from "./source-scan.ts";
import { loadTsModels, type TsModel, type TsMutant } from "./verify-tla-models.ts";
import { changedSince, touchedModels } from "./verify-tla-touched.ts";

export type TlaSuiteName = "composer" | "pending";
export type TlaEngine = "tla-ts" | "tlc";

export interface TlaSuite {
  readonly name: TlaSuiteName;
  readonly dir: string;
  readonly model: string;
  readonly mainConfig: string;
}

export const TLA_SUITES: Readonly<Record<TlaSuiteName, TlaSuite>> = {
  composer: {
    name: "composer",
    dir: ".claude/skills/verify-composer-lease",
    model: "ComposerLease.tla",
    mainConfig: "ComposerLease.cfg",
  },
  pending: {
    name: "pending",
    dir: ".claude/skills/verify-pending-lease",
    model: "PendingLease.tla",
    mainConfig: "PendingLease.cfg",
  },
};

export type ConfigExpectation =
  | { readonly kind: "pass"; readonly cfg: string }
  | { readonly kind: "violate"; readonly cfg: string; readonly invariant: string };

/** Part `index` of `total`, from 1. */
export interface Part { readonly index: number; readonly total: number }

export interface VerifyTlaOptions {
  readonly suites: readonly TlaSuiteName[];
  readonly tsModels: readonly TsModel[];
  /** the models that have larger bounds (`formal/bounds.ts`) search them */
  readonly full: boolean;
  /** of `tsModels`, only those that read a file changed since this commit (scripts/verify-tla-touched.ts) */
  readonly since?: string | undefined;
  /** of what the other options select, only this part's share of the configs and the runs (`partOf`) */
  readonly part?: Part | undefined;
  readonly engine: TlaEngine;
  readonly workers: number;
  readonly configFilter: string | null;
  readonly help: boolean;
}

export interface ConfigRunEvaluation {
  readonly ok: boolean;
  readonly summary: string;
  readonly generatedStates: number | null;
  readonly distinctStates: number | null;
}

export interface ApiCheckResult {
  readonly status: string;
  readonly violation?: { readonly name?: string | undefined } | undefined;
  readonly failure?: unknown;
  readonly generatedStates?: number | undefined;
  readonly distinctStates?: number | undefined;
  readonly depth?: number | undefined;
}

/** One request to a worker: a model as it is, or over one mutant of its target. */
export interface TsRun {
  readonly name: string;
  readonly file: string;
  readonly mutant?: TsMutant & Pick<TsModel, "target">;
}

export interface TsModelTraceStep {
  readonly step: number;
  readonly action: string;
  readonly label: string;
  readonly state: Readonly<Record<string, string>>;
}

export interface TsModelWorkerResult {
  readonly name: string;
  readonly status: string;
  readonly distinctStates: number | null;
  readonly generatedStates: number | null;
  readonly depth: number | null;
  readonly compileMs: number;
  readonly checkMs: number;
  readonly notes: readonly string[];
  readonly exportCounts: { readonly called: number; readonly functions: number; readonly calledOnLiterals?: number } | null;
  readonly violation: {
    readonly name: string | null;
    readonly loopStart: number | null;
    readonly trace: readonly TsModelTraceStep[];
  } | null;
  readonly failure: string | null;
  /** the worker's memory after this run, in bytes */
  readonly heapUsed: number;
}

export interface TsModelEvaluation {
  readonly ok: boolean;
  readonly summary: string;
  readonly detail: string | null;
}

const CFG_DIRECTIVES = new Set([
  "SPECIFICATION",
  "INIT",
  "NEXT",
  "CONSTANT",
  "CONSTANTS",
  "INVARIANT",
  "INVARIANTS",
  "PROPERTY",
  "PROPERTIES",
  "CONSTRAINT",
  "CONSTRAINTS",
  "ACTION_CONSTRAINT",
  "ACTION_CONSTRAINTS",
  "SYMMETRY",
  "VIEW",
  "ALIAS",
  "POSTCONDITION",
  "CHECK_DEADLOCK",
  "TERMINAL",
]);

/** Extracts every invariant name listed under INVARIANT / INVARIANTS in a TLC .cfg file. */
export function parseCfgInvariants(content: string): string[] {
  const invariants: string[] = [];
  let inInvariants = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\\\*.*$/, "").trim();
    if (!line) continue;
    const tokens = line.split(/\s+/);
    const first = tokens[0]!;
    if (first === "INVARIANT" || first === "INVARIANTS") {
      inInvariants = true;
      for (const name of tokens.slice(1)) invariants.push(name);
      continue;
    }
    if (CFG_DIRECTIVES.has(first)) {
      inInvariants = false;
      continue;
    }
    if (inInvariants) {
      for (const name of tokens) invariants.push(name);
    }
  }
  return invariants;
}

/** Classifies a .cfg file into its expected TLC outcome based on Ovis's naming convention. */
export function classifyConfig(
  cfgName: string,
  mainConfig: string,
  invariants: readonly string[],
): ConfigExpectation {
  if (cfgName === mainConfig || cfgName.startsWith("passing-")) {
    return { kind: "pass", cfg: cfgName };
  }
  if (cfgName.startsWith("broken-") || cfgName.startsWith("finding-")) {
    if (invariants.length !== 1) {
      throw new Error(
        `${cfgName} must name exactly one invariant, found ${invariants.length} (${invariants.join(", ") || "none"}).`,
      );
    }
    return { kind: "violate", cfg: cfgName, invariant: invariants[0]! };
  }
  throw new Error(
    `Unrecognized TLA+ config name "${cfgName}": expected ${mainConfig}, passing-*.cfg, broken-*.cfg, or finding-*.cfg.`,
  );
}

/** Parses state counts and verifies TLC/tla-ts CLI output against a config's expected outcome. */
export function evaluateRunOutput(
  expectation: ConfigExpectation,
  exitCode: number | null,
  output: string,
  signal: string | null = null,
): ConfigRunEvaluation {
  const counts = output.match(/(\d[\d,]*)\s+states generated,\s+(\d[\d,]*)\s+distinct states found/);
  const generatedStates = counts ? Number(counts[1]!.replaceAll(",", "")) : null;
  const distinctStates = counts ? Number(counts[2]!.replaceAll(",", "")) : null;

  if (signal !== null || exitCode === null) {
    return {
      ok: false,
      summary: `FAIL (terminated by signal ${signal ?? "unknown"})`,
      generatedStates,
      distinctStates,
    };
  }

  if (expectation.kind === "pass") {
    const noError = output.includes("Model checking completed. No error has been found.");
    const ok = exitCode === 0 && noError;
    const summary = ok
      ? `PASS (${distinctStates !== null ? `${distinctStates.toLocaleString("en-US")} distinct states` : "no error"})`
      : `FAIL (expected pass, exit=${exitCode}${noError ? "" : ", missing completion message"})`;
    return { ok, summary, generatedStates, distinctStates };
  }

  const name = expectation.invariant;
  const violated =
    output.includes(`Invariant ${name} is violated.`) ||
    output.includes(`Invariant ${name} is violated by the initial state:`);
  const ok = exitCode !== 0 && violated;
  const summary = ok
    ? `PASS (violated ${name} as expected)`
    : `FAIL (expected violation of ${name}, exit=${exitCode})`;
  return { ok, summary, generatedStates, distinctStates };
}

/** Evaluates a structured in-process `tla` `check()` result against a config's expected outcome. */
export function evaluateApiRunResult(
  expectation: ConfigExpectation,
  result: ApiCheckResult,
): ConfigRunEvaluation {
  const generatedStates = typeof result.generatedStates === "number" ? result.generatedStates : null;
  const distinctStates = typeof result.distinctStates === "number" ? result.distinctStates : null;

  if (expectation.kind === "pass") {
    const ok = result.status === "success";
    const summary = ok
      ? `PASS (${distinctStates !== null ? `${distinctStates.toLocaleString("en-US")} distinct states` : "no error"})`
      : `FAIL (expected pass, got ${result.status}${result.violation?.name ? ` [${result.violation.name}]` : ""})`;
    return { ok, summary, generatedStates, distinctStates };
  }

  const name = expectation.invariant;
  const violated = result.status === "invariant-violation" && result.violation?.name === name;
  const summary = violated
    ? `PASS (violated ${name} as expected)`
    : `FAIL (expected invariant-violation ${name}, got ${result.status}${result.violation?.name ? ` [${result.violation.name}]` : ""})`;
  return { ok: violated, summary, generatedStates, distinctStates };
}

/** Evaluates a TypeScript-native `.tla.ts` worker result, strictly rejecting any skipped export. */
export function evaluateTsModelResult(result: TsModelWorkerResult): TsModelEvaluation {
  const skipped =
    result.status === "skipped-exports" ||
    result.notes.length > 0 ||
    (result.exportCounts !== null && result.exportCounts.called < result.exportCounts.functions);

  if (skipped) {
    const counts = result.exportCounts
      ? `${result.exportCounts.called}/${result.exportCounts.functions} exports checked`
      : "exports skipped";
    return {
      ok: false,
      summary: `FAIL (skipped exports: ${counts})`,
      detail: [...result.notes, ...(result.failure ? [result.failure] : [])].join("\n") || null,
    };
  }

  if (result.status === "success") {
    const counts = result.exportCounts;
    if (!counts || !Number.isSafeInteger(counts.functions) || counts.functions < 1 || counts.called !== counts.functions ||
        result.distinctStates === null || !Number.isSafeInteger(result.distinctStates) || result.distinctStates < 1) {
      return { ok: false, summary: "FAIL (missing or invalid export or state counts)", detail: result.name };
    }
    const states = `${result.distinctStates.toLocaleString("en-US")} distinct states${result.depth !== null ? `, depth ${result.depth}` : ""}`;
    return { ok: true, summary: `PASS (${states})`, detail: null };
  }

  const violationName = result.violation?.name;
  const reason = violationName
    ? `${result.status}: ${violationName}`
    : result.failure
      ? `${result.status}: ${result.failure}`
      : result.status;
  const traceLines = (result.violation?.trace ?? []).map((step) => {
    const vars = Object.entries(step.state)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    return `  State ${step.step}: <${step.action}>${vars ? ` ${vars}` : ""}`;
  });
  const detailParts = [
    ...(result.failure ? [result.failure] : []),
    ...traceLines,
  ];
  return {
    ok: false,
    summary: `FAIL (${reason})`,
    detail: detailParts.length > 0 ? detailParts.join("\n") : null,
  };
}

/** A mutant's run holds when the model violates the one rule the mutant names; a pass, another rule or an error does not. */
export function evaluateTsMutantResult(result: TsModelWorkerResult, breaks: string): TsModelEvaluation {
  if (result.violation?.name === breaks) return { ok: true, summary: `PASS (violated ${breaks} as expected)`, detail: null };
  const got = result.violation?.name ?? result.failure;
  return { ok: false, summary: `FAIL (expected a violation of ${breaks}, got ${result.status}${got ? `: ${got}` : ""})`, detail: null };
}

/** Parses CLI arguments for `bun scripts/verify-tla.ts`. */
export function parseCliArgs(
  argv: readonly string[],
  defaultWorkers: number = Math.min(8, Math.max(1, availableParallelism())),
): VerifyTlaOptions {
  const models = loadTsModels();
  const suites: TlaSuiteName[] = [];
  const tsModels: TsModel[] = [];
  let explicitSelection = false;
  let explicitTs = false;
  let full = false;
  let fast = false;
  let since: string | undefined;
  let part: Part | undefined;
  let engine: TlaEngine = "tla-ts";
  let workers = defaultWorkers;
  let configFilter: string | null = null;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--fast") {
      explicitSelection = true;
      explicitTs = true;
      suites.push("composer");
      fast = true;
      continue;
    }
    if (arg === "--full") {
      full = true;
      continue;
    }
    if (arg === "all") {
      full = true;
      explicitSelection = true;
      explicitTs = true;
      suites.push("composer", "pending");
      tsModels.push(...models);
      continue;
    }
    if (arg === "composer" || arg === "pending") {
      explicitSelection = true;
      suites.push(arg);
      continue;
    }
    if (arg === "ts") {
      explicitSelection = true;
      explicitTs = true;
      tsModels.push(...models);
      continue;
    }
    const named = models.find(({ name }) => name === arg);
    if (named) {
      explicitSelection = true;
      explicitTs = true;
      tsModels.push(named);
      continue;
    }
    if (arg === "--engine") {
      const value = argv[++i];
      if (value !== "tla-ts" && value !== "tlc") {
        throw new Error(`--engine must be "tla-ts" or "tlc", got "${value ?? ""}".`);
      }
      engine = value;
      continue;
    }
    if (arg === "--workers") {
      const value = argv[++i];
      if (!value || !/^[1-9]\d*$/.test(value)) {
        throw new Error(`--workers must be a positive integer, got "${value ?? ""}".`);
      }
      workers = Number(value);
      continue;
    }
    if (arg === "--since") {
      since = argv[++i];
      if (!since) throw new Error("--since requires a commit (in a pull request's CI run, RATCHET_BASE).");
      continue;
    }
    if (arg === "--part") {
      const value = argv[++i] ?? "";
      const [index, total] = (/^(\d+)\/(\d+)$/.exec(value)?.slice(1) ?? []).map(Number);
      if (!index || !total || index > total || !Number.isSafeInteger(total)) throw new Error(`--part must be "k/n" with 1 <= k <= n, got "${value}".`);
      part = { index, total };
      continue;
    }
    if (arg === "--config") {
      const value = argv[++i];
      if (!value) throw new Error("--config requires a .cfg file name.");
      configFilter = value;
      continue;
    }
    throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
  }

  // a pull request's changes may need a slow model too; touchedModels leaves the others out
  if (fast) tsModels.push(...(since === undefined ? models.filter(({ slow }) => !slow) : models));

  const finalSuites = explicitSelection
    ? ([...new Set(suites)] as TlaSuiteName[])
    : (["composer", "pending"] as const);
  const finalTsModels = explicitSelection
    ? [...new Set(tsModels)]
    : engine === "tlc"
      ? []
      : models;

  if (engine === "tlc" && explicitTs && finalTsModels.length > 0) {
    throw new Error(`--engine tlc (Java TLC) checks .tla specs only, not TypeScript formal/*.tla.ts models.`);
  }

  return { suites: finalSuites, tsModels: finalTsModels, full: full || !explicitSelection, since, part, engine, workers, configFilter, help };
}

const usage = (): string => [
  "Usage: bun run verify:tla [--fast | --full | all | composer | pending | ts | <model>...] [--since <commit>] [--part <k/n>] [--workers <n>] [--engine tla-ts|tlc] [--config <file.cfg>]",
  "",
  "Runs Ovis's TLA+ specifications and TypeScript-native formal/*.tla.ts models.",
  "  --fast    ComposerLease.tla (13 configs) + the formal/*.tla.ts models under about 15 s, at their smaller bounds, and",
  "            their mutants",
  "  --full    ComposerLease.tla + PendingLease.tla (8.9M states) + all formal/*.tla.ts models at their larger bounds and",
  "            their mutants (default). With `ts` or a model named, the larger bounds of just those",
  "  ts        All formal/*.tla.ts models and their mutants across persistent Node workers",
  `  <model>   One or more of: ${loadTsModels().map(({ name }) => name).join(", ")}`,
  "  --since   Of those models, with --fast the slow ones too, only the ones that read a file changed since the commit; all",
  "            but the slow ones where a changed file may affect them all",
  "  --part    Of the configs, models and mutants, only every n-th, from the k-th on: the parts 1/n to n/n check each once",
  "",
  "A mutant is one break of a model's target, listed in the model's formal/<name>.model.json; the model must violate the rule it names.",
].join("\n");

/** Lists and classifies every .cfg in a TLA+ suite directory, main config first. */
export function loadSuiteExpectations(suite: TlaSuite): ConfigExpectation[] {
  const dir = join(repo, suite.dir);
  const cfgs = readdirSync(dir)
    .filter((name) => name.endsWith(".cfg"))
    .sort((a, b) => {
      if (a === suite.mainConfig) return -1;
      if (b === suite.mainConfig) return 1;
      return a.localeCompare(b);
    });
  if (cfgs.length === 0) throw new Error(`No .cfg files found in ${suite.dir}.`);
  return cfgs.map((cfg) => {
    const content = readFileSync(join(dir, cfg), "utf8");
    return classifyConfig(cfg, suite.mainConfig, parseCfgInvariants(content));
  });
}

/** The models, and then each one's mutants. */
export function tsRuns(models: readonly TsModel[]): TsRun[] {
  return [
    ...models.map(({ name, file }) => ({ name, file })),
    ...models.flatMap(({ name, file, target, mutants }) => mutants.map((mutant) => ({ name: `${name}::${mutant.name}`, file, mutant: { ...mutant, target } }))),
  ];
}

/**
 * Every n-th of `items`, from the k-th on, or all where there is no part. Each item is in exactly one part, a new one with no
 * list to add it to. The mutants of a model stand beside each other and take about as long, so the parts' times come out alike.
 */
export function partOf<Item>(items: readonly Item[], part: Part | undefined): Item[] {
  return items.filter((_, at) => part === undefined || at % part.total === part.index - 1);
}

export const TLA_TOOLS_DIR = ".claude/tla-tools";

const INSTALL_LOCK_TIMEOUT_MS = 120_000;
const STALE_EMPTY_LOCK_MS = 5_000;
const syncSleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function readInstalledTlaVersion(toolsDir: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(toolsDir, "node_modules", "tla", "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

function readPinnedTlaVersion(toolsDir: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(toolsDir, "package.json"), "utf8")) as {
      dependencies?: Record<string, unknown>;
    };
    const version = pkg.dependencies?.["tla"];
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

export function ensureTlaTsInstalled(): { readonly indexPath: string; readonly cliPath: string } {
  const toolsDir = join(repo, TLA_TOOLS_DIR);
  const indexPath = join(toolsDir, "node_modules", "tla", "dist", "index.js");
  const cliPath = join(toolsDir, "node_modules", "tla", "dist", "cli.js");
  const stampPath = join(toolsDir, "node_modules", ".ovis-tla-install-stamp");
  const lockHash = createHash("sha256").update(readFileSync(join(toolsDir, "bun.lock"))).digest("hex");

  // Formal models import TLA's current API (`import { TLA } from "tla"`). Keep the
  // checker isolated from the root TypeScript installation, while making that
  // package name resolvable from model files and their temporary mutant copies.
  const linkTlaPackage = (): void => {
    const link = join(repo, "node_modules", "tla");
    const target = join(toolsDir, "node_modules", "tla");
    mkdirSync(join(repo, "node_modules"), { recursive: true });
    const pointsToTarget = (): boolean => {
      try {
        return realpathSync(link) === realpathSync(target);
      } catch {
        return false;
      }
    };
    if (pointsToTarget()) return;
    try {
      const existing = lstatSync(link);
      if (!existing.isSymbolicLink()) {
        throw new Error(`Cannot install isolated tla: ${link} already exists and is not a link to ${target}.`);
      }
      // A dangling or stale link is safe to replace. A real directory or file is
      // left untouched so a user's unrelated installation cannot be deleted.
      rmSync(link, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !pointsToTarget()) {
        throw new Error(`Cannot install isolated tla package link at ${link}.`, { cause: error });
      }
    }
  };

  const isReady = (): boolean => {
    if (!existsSync(indexPath) || !existsSync(cliPath) || !existsSync(stampPath)) return false;
    try {
      return readFileSync(stampPath, "utf8").trim() === lockHash;
    } catch {
      return false;
    }
  };

  if (isReady()) {
    linkTlaPackage();
    return { indexPath, cliPath };
  }

  // Serialize installation across concurrent processes (e.g., `check fast` running `verify:tla --fast`
  // alongside `scripts/verify-tla.test.ts` on a fresh checkout).
  const dirKey = createHash("sha256").update(realpathSync(toolsDir)).digest("hex").slice(0, 16);
  const lockPath = join(tmpdir(), `ovis-tla-install-${dirKey}.lock`);
  const reclaimPath = `${lockPath}.reclaim`;
  const owner = `${process.pid}:${randomBytes(8).toString("hex")}\n`;
  const deadline = Date.now() + INSTALL_LOCK_TIMEOUT_MS;
  const STALE_RECLAIM_MS = 5_000;
  let acquired = false;

  const isLockStale = (path: string, minAgeMs: number = 0): boolean => {
    const raw = readFileSync(path, "utf8");
    const ageMs = Date.now() - statSync(path).mtimeMs;
    if (ageMs < minAgeMs) return false;
    const pidPart = raw.trim().split(":")[0] ?? "";
    const holderPid = /^\d+$/.test(pidPart) ? Number(pidPart) : Number.NaN;
    return Number.isSafeInteger(holderPid) && holderPid > 0
      ? !pidExists(holderPid)
      : ageMs > STALE_EMPTY_LOCK_MS;
  };

  const unlinkIfOwned = (path: string, expectedOwner: string): void => {
    try {
      if (readFileSync(path, "utf8") === expectedOwner) {
        rmSync(path, { force: true });
      }
    } catch {
      /* already removed */
    }
  };

  // Ownership-safe stale-lock recovery: serialize retirement behind `reclaimPath`, re-verify
  // staleness while holding it, and create our live lock before releasing `reclaimPath` so a
  // second caller that saw the old stale lock can never unlink or displace a replacement live lock.
  const tryRecoverStaleLock = (): boolean => {
    try {
      writeFileSync(reclaimPath, owner, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      try {
        // Reclaim holds take <1ms; only clear an abandoned reclaim mutex once its owner is dead and old.
        if (isLockStale(reclaimPath, STALE_RECLAIM_MS)) {
          rmSync(reclaimPath, { force: true });
        }
      } catch {
        /* reclaimPath disappeared or unreadable */
      }
      return false;
    }
    try {
      let lockStale = false;
      try {
        lockStale = isLockStale(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          lockStale = true;
        } else {
          return false;
        }
      }
      if (!lockStale) return false;
      rmSync(lockPath, { force: true });
      try {
        writeFileSync(lockPath, owner, { flag: "wx", mode: 0o600 });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      }
    } finally {
      unlinkIfOwned(reclaimPath, owner);
    }
  };

  while (!acquired) {
    if (isReady()) {
      linkTlaPackage();
      return { indexPath, cliPath };
    }
    try {
      writeFileSync(lockPath, owner, { flag: "wx", mode: 0o600 });
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let retryNow = false;
      try {
        if (isLockStale(lockPath)) {
          if (tryRecoverStaleLock()) {
            acquired = true;
            break;
          }
          retryNow = true;
        }
      } catch (inspectError) {
        if ((inspectError as NodeJS.ErrnoException).code === "ENOENT") {
          retryNow = true;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for concurrent ${TLA_TOOLS_DIR} install lock (${lockPath}).`);
      }
      if (!retryNow) {
        Atomics.wait(syncSleepBuffer, 0, 0, 50);
      }
    }
  }

  try {
    if (isReady()) {
      linkTlaPackage();
      return { indexPath, cliPath };
    }
    // Reuse an unstamped matching pre-installed copy (initial bootstrap / offline image) without hitting the network.
    // If a stamp already exists with a different lockHash, transitive lockfile deps changed so re-run frozen install.
    const pinnedVersion = readPinnedTlaVersion(toolsDir);
    if (
      !existsSync(stampPath) &&
      existsSync(indexPath) &&
      existsSync(cliPath) &&
      pinnedVersion !== null &&
      readInstalledTlaVersion(toolsDir) === pinnedVersion
    ) {
      writeFileSync(stampPath, `${lockHash}\n`);
      linkTlaPackage();
      return { indexPath, cliPath };
    }
    console.log(`Installing pinned tla-ts into ${TLA_TOOLS_DIR}...`);
    const install = spawnSync(process.execPath, ["install", "--frozen-lockfile"], {
      cwd: toolsDir,
      stdio: "inherit",
    });
    if (install.error) throw install.error;
    if (install.status !== 0 || !existsSync(indexPath) || !existsSync(cliPath)) {
      throw new Error(`Failed to install tla-ts in ${TLA_TOOLS_DIR} (exit=${install.status ?? 1}).`);
    }
    writeFileSync(stampPath, `${lockHash}\n`);
    linkTlaPackage();
    return { indexPath, cliPath };
  } finally {
    unlinkIfOwned(lockPath, owner);
  }
}

interface TlaApiModule {
  parseModule(source: string): unknown;
  parseConfig(source: string): unknown;
  check(options: {
    source: unknown;
    config: unknown;
    loadModule?: (name: string) => string | undefined;
    workers?: number;
    onPrint?: (line: string) => void;
  }): Promise<ApiCheckResult>;
}

async function runSuiteInProcess(
  suite: TlaSuite,
  expectations: readonly ConfigExpectation[],
  options: VerifyTlaOptions,
  tlaIndexPath: string,
): Promise<boolean> {
  const tla = (await import(pathToFileURL(tlaIndexPath).href)) as TlaApiModule;
  const dir = join(repo, suite.dir);
  const parsedModel = tla.parseModule(readFileSync(join(dir, suite.model), "utf8"));
  const loadModule = (name: string): string | undefined => {
    const file = join(dir, name.endsWith(".tla") ? name : `${name}.tla`);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };

  console.log(
    `\n[${suite.name}] ${suite.model} (${expectations.length} configs, engine=tla-ts/api, workers=${options.workers})`,
  );
  let allOk = true;
  for (const expectation of expectations) {
    const startedAt = performance.now();
    const cfgText = readFileSync(join(dir, expectation.cfg), "utf8");
    const result = await tla.check({
      source: parsedModel,
      config: tla.parseConfig(cfgText),
      loadModule,
      workers: options.workers,
      onPrint: () => {},
    });
    const elapsedMs = performance.now() - startedAt;
    const evaluation = evaluateApiRunResult(expectation, result);
    const secs = (elapsedMs / 1000).toFixed(2);
    console.log(`  ${expectation.cfg.padEnd(36)} ${evaluation.summary} [${secs}s]`);
    if (!evaluation.ok) {
      allOk = false;
      if (result.failure !== undefined && result.failure !== null) {
        const msg = typeof result.failure === "string" ? result.failure : JSON.stringify(result.failure);
        console.error(`    failure: ${msg}`);
      }
    }
  }
  return allOk;
}

function runConfigViaTlc(
  suite: TlaSuite,
  workDir: string,
  expectation: ConfigExpectation,
  options: VerifyTlaOptions,
): { exitCode: number | null; signal: string | null; output: string; elapsedMs: number } {
  const jar = process.env["TLA2TOOLS_JAR"];
  if (!jar) {
    throw new Error("--engine tlc requires TLA2TOOLS_JAR to point to tla2tools.jar.");
  }
  const metaDir = `meta-${basename(expectation.cfg, ".cfg")}`;
  const tlcArgs = [
    "-workers",
    String(options.workers),
    "-config",
    expectation.cfg,
    "-metadir",
    metaDir,
    suite.model,
  ];

  const startedAt = performance.now();
  const result = spawnSync(
    "java",
    [`-Djava.io.tmpdir=${workDir}`, "-cp", resolve(jar), "tlc2.TLC", ...tlcArgs],
    {
      cwd: workDir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const elapsedMs = performance.now() - startedAt;
  if (result.error) throw result.error;
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { exitCode: result.status, signal: result.signal, output, elapsedMs };
}

function runSuiteViaTlc(
  suite: TlaSuite,
  expectations: readonly ConfigExpectation[],
  options: VerifyTlaOptions,
): boolean {
  const workDir = mkdtempSync(join(tmpdir(), `ovis-tla-${suite.name}-`));
  let allOk = true;
  try {
    cpSync(join(repo, suite.dir), workDir, { recursive: true });
    console.log(
      `\n[${suite.name}] ${suite.model} (${expectations.length} configs, engine=tlc, workers=${options.workers})`,
    );
    for (const expectation of expectations) {
      const { exitCode, signal, output, elapsedMs } = runConfigViaTlc(suite, workDir, expectation, options);
      const evaluation = evaluateRunOutput(expectation, exitCode, output, signal);
      const secs = (elapsedMs / 1000).toFixed(2);
      console.log(`  ${expectation.cfg.padEnd(36)} ${evaluation.summary} [${secs}s]`);
      if (!evaluation.ok) {
        allOk = false;
        const tail = output.trim().split(/\r?\n/).slice(-30).join("\n");
        console.error(`\n--- ${suite.name}/${expectation.cfg} output tail ---\n${tail}\n`);
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  return allOk;
}

export function resolveNodeBinary(): string {
  const nodeBin = process.env["OVIS_NODE_BIN"] || Bun.which("node");
  if (!nodeBin) {
    throw new Error(
      "Node.js is required on PATH to compile and check formal/*.tla.ts models (tla rejects Bun's host realm during TypeScript compilation).",
    );
  }
  return nodeBin;
}

const workerCommand = (tlaIndexPath: string, workers: number, full: boolean): string[] =>
  [resolveNodeBinary(), join(repo, "scripts", "verify-tla-ts-worker.mjs"), "--tla", tlaIndexPath, "--workers", String(workers), ...(full ? ["--full"] : [])];

/** The whole lines of `stream`; a last one that was cut short is no line. */
async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string, void> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    yield* lines;
  }
}

/** The worker answers each run by its name. A result must never stand in for another run's. */
export function parseWorkerResult(line: string, expected: string): TsModelWorkerResult {
  const result = JSON.parse(line) as TsModelWorkerResult;
  if (result.name !== expected) throw new Error(`Unexpected TLA worker result for ${result.name}, expected ${expected}`);
  return result;
}

/** A persistent Node.js process (`scripts/verify-tla-ts-worker.mjs`) that checks one run at a time. */
function startTsWorker(command: readonly string[]): { check(run: TsRun): Promise<TsModelWorkerResult>; end(): Promise<void>; kill(): void } {
  const proc = Bun.spawn([...command], { cwd: repo, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  // read from the start, so that a full pipe never stops the worker
  const stderr = new Response(proc.stderr).text();
  const lines = linesOf(proc.stdout);
  const exited = async (at: string, cause?: unknown): Promise<Error> => new Error(`verify-tla-ts-worker exited with code ${await proc.exited} at ${at}:\n${await stderr}`, { cause });
  return {
    async check(run) {
      try {
        await proc.stdin.write(`${JSON.stringify(run)}\n`);
        await proc.stdin.flush();
      } catch (error) {
        // it ended after its last answer: that the pipe is broken does not say why
        throw await exited(run.name, error);
      }
      const line = await lines.next();
      if (line.done) throw await exited(run.name);
      return parseWorkerResult(line.value, run.name);
    },
    async end() {
      await proc.stdin.end();
      if ((await proc.exited) !== 0) throw await exited("its end");
    },
    kill: () => proc.kill(),
  };
}

/** Checks `.tla.ts` files one after another in one worker. */
export async function runTsWorker(
  files: readonly string[],
  workers: number,
  tlaIndexPath: string = ensureTlaTsInstalled().indexPath,
): Promise<TsModelWorkerResult[]> {
  const worker = startTsWorker(workerCommand(tlaIndexPath, workers, false));
  try {
    const results: TsModelWorkerResult[] = [];
    for (const file of files) results.push(await worker.check({ name: file, file }));
    await worker.end();
    return results;
  } finally {
    worker.kill();
  }
}

/** `tla` keeps model state in a worker. Rotate after a large run so later models get a clean process. */
const MEMORY_FULL = 2 * 1024 ** 3;

/** Checks `runs` in `poolSize` workers and prints each result. A worker takes the next run when it is free. */
export async function runTsPool(runs: readonly TsRun[], poolSize: number, command: readonly string[]): Promise<boolean> {
  const queue = runs.values();
  const started = new Set<ReturnType<typeof startTsWorker>>();
  let failed = false;
  let allOk = true;
  const work = async (): Promise<void> => {
    let worker: ReturnType<typeof startTsWorker> | undefined;
    for (const run of queue) {
      // a worker started after another one failed would outlive the sweep below
      if (failed) return;
      if (!worker) started.add((worker = startTsWorker(command)));
      const result = await worker.check(run);
      const { ok, summary, detail } = run.mutant ? evaluateTsMutantResult(result, run.mutant.breaks) : evaluateTsModelResult(result);
      console.log(`  ${run.name.padEnd(56)} ${summary} [${((result.compileMs + result.checkMs) / 1000).toFixed(2)}s]`);
      if (detail) console.error(`${detail}\n`);
      allOk &&= ok;
      if (result.heapUsed > MEMORY_FULL) {
        await worker.end();
        worker = undefined;
      }
    }
    await worker?.end();
  };
  const working = Array.from({ length: poolSize }, work);
  try {
    await Promise.all(working);
    return allOk;
  } catch (error) {
    failed = true;
    for (const worker of started) worker.kill();
    await Promise.allSettled(working);
    throw error;
  }
}

async function runTsModels(models: readonly TsModel[], { workers, full, part }: VerifyTlaOptions, tlaIndexPath: string): Promise<boolean> {
  const all = tsRuns(models);
  const runs = partOf(all, part);
  const poolSize = Math.min(4, workers, runs.length);
  const label = poolSize === 1 ? "1 persistent Node worker" : `${poolSize} persistent Node workers`;
  console.log(`\n[ts] formal/*.tla.ts (${models.length} models${full ? " at their larger bounds" : ""}, ${all.length - models.length} mutants, ${label})${part ? `, part ${part.index} of ${part.total}: ${runs.length} of the ${all.length} runs` : ""}`);
  return runTsPool(runs, poolSize, workerCommand(tlaIndexPath, 1, full));
}

if (import.meta.main) {
  let options: VerifyTlaOptions;
  let tsModels: readonly TsModel[];
  try {
    options = parseCliArgs(process.argv.slice(2));
    tsModels = options.tsModels;
    if (options.since !== undefined && !options.help) {
      const touched = touchedModels(tsModels, changedSince(options.since));
      tsModels = touched.models;
      console.log(`[ts] since ${options.since}: ${touched.why}`);
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
  if (options.help) {
    console.log(usage());
    process.exit(0);
  }

  const tlaTools = options.engine === "tla-ts" ? ensureTlaTsInstalled() : null;
  const startedAt = performance.now();
  let allOk = true;

  for (const name of options.suites) {
    const suite = TLA_SUITES[name];
    let expectations = loadSuiteExpectations(suite);
    if (options.configFilter) {
      expectations = expectations.filter((entry) => entry.cfg === options.configFilter);
      if (expectations.length === 0) {
        console.error(`Config "${options.configFilter}" not found in ${suite.dir}.`);
        process.exit(2);
      }
    }
    expectations = partOf(expectations, options.part);
    const ok =
      options.engine === "tla-ts"
        ? await runSuiteInProcess(suite, expectations, options, tlaTools!.indexPath)
        : runSuiteViaTlc(suite, expectations, options);
    if (!ok) allOk = false;
  }

  if (tsModels.length > 0) {
    if (!(await runTsModels(tsModels, options, tlaTools!.indexPath))) allOk = false;
  }

  const totalSecs = ((performance.now() - startedAt) / 1000).toFixed(2);
  console.log(`\nTLA+ verification ${allOk ? "passed" : "FAILED"} in ${totalSecs}s.`);
  process.exit(allOk ? 0 : 1);
}
