/**
 * Runs Ovis's TLA+ verification suites (`ComposerLease.tla` and `PendingLease.tla`)
 * without requiring a Java/TLC install by defaulting to `tla-ts` (installed in isolation
 * under `.claude/tla-tools` so `@typescript/typescript6` never shadows root `typescript` 7),
 * while still supporting `--engine tlc` (official Java TLC via `TLA2TOOLS_JAR`) for
 * cross-checking.
 *
 * Each suite is copied to an isolated temporary directory so TLC metadata files never
 * dirty the checkout. Every `*.cfg` is validated against its expected outcome:
 *   - main and `passing-*.cfg`: must exhaust with "Model checking completed. No error has been found."
 *   - `broken-*.cfg` and `finding-*.cfg`: must exit non-zero and violate the single invariant named in the cfg.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { repo } from "./source-scan.ts";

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

export interface VerifyTlaOptions {
  readonly suites: readonly TlaSuiteName[];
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

/** Parses state counts and verifies TLC/tla-ts output against a config's expected outcome. */
export function evaluateRunOutput(
  expectation: ConfigExpectation,
  exitCode: number | null,
  output: string,
  signal: NodeJS.Signals | null = null,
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

/** Parses CLI arguments for `bun scripts/verify-tla.ts`. */
export function parseCliArgs(
  argv: readonly string[],
  defaultWorkers: number = Math.min(8, Math.max(1, availableParallelism())),
): VerifyTlaOptions {
  const suites: TlaSuiteName[] = [];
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
    if (arg === "all") {
      suites.push("composer", "pending");
      continue;
    }
    if (arg === "composer" || arg === "pending") {
      suites.push(arg);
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
    if (arg === "--config") {
      const value = argv[++i];
      if (!value) throw new Error("--config requires a .cfg file name.");
      configFilter = value;
      continue;
    }
    throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
  }

  const deduped = suites.length > 0 ? [...new Set(suites)] : (["composer", "pending"] as const);
  return { suites: deduped, engine, workers, configFilter, help };
}

const USAGE = [
  "Usage: bun run verify:tla [composer | pending | all] [--workers <n>] [--engine tla-ts|tlc] [--config <file.cfg>]",
  "",
  "Runs Ovis's TLA+ specifications and verifies every passing, broken, and finding config.",
  "Defaults to tla-ts (no Java required). Use --engine tlc with TLA2TOOLS_JAR to cross-check against Java TLC.",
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

export const TLA_TOOLS_DIR = ".claude/tla-tools";

function ensureTlaTsCli(): string {
  const toolsDir = join(repo, TLA_TOOLS_DIR);
  const cliPath = join(toolsDir, "node_modules", "tla", "dist", "cli.js");
  if (existsSync(cliPath)) return cliPath;
  console.log(`Installing pinned tla-ts into ${TLA_TOOLS_DIR}...`);
  const install = spawnSync(process.execPath, ["install", "--frozen-lockfile"], {
    cwd: toolsDir,
    stdio: "inherit",
  });
  if (install.error) throw install.error;
  if (install.status !== 0 || !existsSync(cliPath)) {
    throw new Error(`Failed to install tla-ts in ${TLA_TOOLS_DIR} (exit=${install.status ?? 1}).`);
  }
  return cliPath;
}

function runConfig(
  suite: TlaSuite,
  workDir: string,
  expectation: ConfigExpectation,
  options: VerifyTlaOptions,
  tlaTsCliPath: string | null,
): { exitCode: number | null; signal: NodeJS.Signals | null; output: string; elapsedMs: number } {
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

  let cmd: string;
  let args: string[];
  if (options.engine === "tla-ts") {
    if (!tlaTsCliPath) throw new Error("tla-ts CLI path was not resolved.");
    cmd = process.execPath;
    args = [tlaTsCliPath, ...tlcArgs];
  } else {
    const jar = process.env["TLA2TOOLS_JAR"];
    if (!jar) {
      throw new Error("--engine tlc requires TLA2TOOLS_JAR to point to tla2tools.jar.");
    }
    cmd = "java";
    args = [`-Djava.io.tmpdir=${workDir}`, "-cp", resolve(jar), "tlc2.TLC", ...tlcArgs];
  }

  const startedAt = performance.now();
  const result = spawnSync(cmd, args, {
    cwd: workDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsedMs = performance.now() - startedAt;
  if (result.error) throw result.error;
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { exitCode: result.status, signal: result.signal, output, elapsedMs };
}

function runSuite(suite: TlaSuite, options: VerifyTlaOptions, tlaTsCliPath: string | null): boolean {
  let expectations = loadSuiteExpectations(suite);
  if (options.configFilter) {
    expectations = expectations.filter((entry) => entry.cfg === options.configFilter);
    if (expectations.length === 0) {
      throw new Error(`Config "${options.configFilter}" not found in ${suite.dir}.`);
    }
  }

  const workDir = mkdtempSync(join(tmpdir(), `ovis-tla-${suite.name}-`));
  let allOk = true;
  try {
    cpSync(join(repo, suite.dir), workDir, { recursive: true });
    console.log(
      `\n[${suite.name}] ${suite.model} (${expectations.length} configs, engine=${options.engine}, workers=${options.workers})`,
    );
    for (const expectation of expectations) {
      const { exitCode, signal, output, elapsedMs } = runConfig(suite, workDir, expectation, options, tlaTsCliPath);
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

if (import.meta.main) {
  let options: VerifyTlaOptions;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const tlaTsCliPath = options.engine === "tla-ts" ? ensureTlaTsCli() : null;
  const startedAt = performance.now();
  let allOk = true;
  for (const name of options.suites) {
    if (!runSuite(TLA_SUITES[name], options, tlaTsCliPath)) allOk = false;
  }
  const totalSecs = ((performance.now() - startedAt) / 1000).toFixed(2);
  console.log(`\nTLA+ verification ${allOk ? "passed" : "FAILED"} in ${totalSecs}s.`);
  process.exit(allOk ? 0 : 1);
}
