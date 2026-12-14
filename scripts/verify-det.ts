/**
 * Second-level deterministic verification gate (`bun run test:det`).
 *
 * Runs fast, 100% deterministic, zero-live-LLM, zero-browser, zero-VM checks across four pillars:
 *   1. drivers    — Tier-1 harness (Codex, Claude Code, Pi, agy) selection, owner, branch & approval contracts
 *   2. invariants — Host SessionManager, PermissionManager, InputController/TypingLease, pending & approval invariants
 *   3. contracts  — Protocol wire types, SDK surface/sessions, FAP link types & CLI MCP contracts (+ freshness checks)
 *   4. wasm       — Ghostty WASM VT cell, engine pool, zstd, flow-control & renderer logic (no browser)
 *
 * Also supports `--changed [base]` to run only deterministic unit tests transitively impacted by the
 * current git diff via static import-graph analysis, batched into a minimal number of Bun invocations.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { importClosure, type FileImports } from "./ci-browser-parallel.ts";
import { readTestTimings, suiteTestFiles, testFiles } from "./ci-test-timings.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";
import { planUnitBatches } from "./unit-batch.ts";

export const DET_PILLARS = ["drivers", "invariants", "contracts", "wasm"] as const;
export type DetPillar = (typeof DET_PILLARS)[number];

const DEFAULT_MAX_FILE_SECONDS = 3.0;
const WORKSPACE_PACKAGE_ROOTS: Readonly<Record<string, string>> = {
  "@ovis/account": "packages/account",
  "@ovis/crypto": "packages/crypto",
  "@ovis/fap-link": "packages/fap-link",
  "@ovis/ghostty-wasm": "packages/ghostty-wasm",
  "@ovis/hc": "packages/hc",
  "@ovis/mux": "packages/mux",
  "@ovis/protocol": "packages/protocol",
  "@ovis/sdk": "packages/sdk",
};

const PILLAR_MATCHERS: Readonly<Record<DetPillar, RegExp>> = {
  drivers:
    /^apps\/host\/(?:agents\/(?:codex|claude|pi|agy)\/|core\/(?:agy-owner|claude-|pi-branch|codex-)|approvals\/(?:codex|claude|pi|hook-selection|hub))/,
  invariants:
    /^apps\/host\/(?:core\/(?:pending|composer|outcome-delivery|agent-input|session-manager|agent-controller)|services\/access\/|terminal\/(?:input-|typing-lease))/,
  contracts: /^(?:packages\/(?:protocol|sdk|fap-link)\/|apps\/cli\/mcp-server)/,
  wasm: /^(?:packages\/ghostty-wasm\/|apps\/web\/src\/lib\/ghostty\/)/,
};

export interface DetSelectionOptions {
  readonly timings: Readonly<Record<string, number>>;
  readonly maxFileSeconds?: number;
}

/** Selects fast deterministic unit files for one pillar (excluding slow outliers >= maxFileSeconds). */
export function selectPillarFiles(
  unitFiles: readonly string[],
  pillar: DetPillar,
  options: DetSelectionOptions,
): string[] {
  const matcher = PILLAR_MATCHERS[pillar];
  const limit = options.maxFileSeconds ?? DEFAULT_MAX_FILE_SECONDS;
  return unitFiles.filter((file) => {
    if (!matcher.test(file)) return false;
    const measured = options.timings[file];
    return measured === undefined || measured < limit;
  });
}

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

function resolveWorkspaceTarget(root: string, specifier: string): string | null {
  for (const [pkg, dir] of Object.entries(WORKSPACE_PACKAGE_ROOTS)) {
    if (specifier !== pkg && !specifier.startsWith(`${pkg}/`)) continue;
    const sub = specifier === pkg ? "index" : specifier.slice(pkg.length + 1);
    const base = join(root, dir, sub);
    const target = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find(isFile);
    if (target !== undefined) return relative(root, target);
  }
  return null;
}

/**
 * Returns every repository file imported directly or transitively by `entry`, including `@ovis/*`
 * workspace imports in addition to relative imports from `importClosure`.
 */
const normalizeRepoPath = (file: string): string => file.replace(/\\/g, "/").replace(/^\.\//, "");

export function extendedImportClosure(
  root: string,
  entry: string,
  relCache: Map<string, FileImports>,
  wsCache: Map<string, string[]>,
): { files: Set<string>; unresolved: boolean } {
  const visited = new Set<string>();
  const queue = [normalizeRepoPath(entry)];
  let unresolved = false;
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const { files: relFiles, unresolved: relUnresolved } = importClosure(root, file, relCache);
    if (relUnresolved) unresolved = true;
    for (const rawRel of relFiles) {
      const rel = normalizeRepoPath(rawRel);
      if (!visited.has(rel)) queue.push(rel);
      let wsTargets = wsCache.get(rel);
      if (wsTargets === undefined) {
        wsTargets = [];
        try {
          const text = readFileSync(join(root, rel), "utf8");
          const loader = /\.[jt]sx$/.test(rel) ? "tsx" : "ts";
          const scanned = new Bun.Transpiler({ loader }).scanImports(text);
          for (const imp of scanned) {
            const resolved = resolveWorkspaceTarget(root, imp.path);
            if (resolved !== null) wsTargets.push(normalizeRepoPath(resolved));
          }
        } catch {
          // Ignore non-TS or unreadable files; relative closure already handled what it could.
        }
        wsCache.set(rel, wsTargets);
      }
      for (const target of wsTargets) {
        if (!visited.has(target)) queue.push(target);
      }
    }
  }
  return { files: visited, unresolved };
}

/** Selects deterministic unit test files that are in `changedFiles` or transitively import any of them. */
export function selectChangedUnitTests(
  root: string,
  unitFiles: readonly string[],
  changedFiles: readonly string[],
  options: DetSelectionOptions,
): string[] {
  const normalizedChanged = new Set(
    changedFiles.map(normalizeRepoPath).filter(Boolean),
  );
  if (normalizedChanged.size === 0) return [];
  const limit = options.maxFileSeconds ?? DEFAULT_MAX_FILE_SECONDS;
  const relCache = new Map<string, FileImports>();
  const wsCache = new Map<string, string[]>();
  const selected: string[] = [];

  for (const testFile of unitFiles) {
    const measured = options.timings[testFile];
    if (measured !== undefined && measured >= limit) continue;
    const normalizedTest = normalizeRepoPath(testFile);
    if (normalizedChanged.has(normalizedTest)) {
      selected.push(testFile);
      continue;
    }
    const closure = extendedImportClosure(root, normalizedTest, relCache, wsCache);
    if (closure.unresolved) {
      selected.push(testFile);
      continue;
    }
    for (const dep of closure.files) {
      if (normalizedChanged.has(normalizeRepoPath(dep))) {
        selected.push(testFile);
        break;
      }
    }
  }
  return selected;
}

function gitChangedFiles(root: string, base?: string): string[] {
  const runGit = (args: string[]): string[] => {
    const out = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
    if (out.exitCode !== 0) {
      const detail = out.stderr.toString().trim() || `exit ${out.exitCode}`;
      throw new Error(`git ${args.join(" ")} failed: ${detail}`);
    }
    return out.stdout.toString().split("\n").map((line) => line.trim()).filter(Boolean);
  };
  if (base) {
    return [
      ...new Set([
        ...runGit(["diff", "--name-only", `${base}...HEAD`]),
        ...runGit(["diff", "--cached", "--name-only"]),
        ...runGit(["diff", "--name-only"]),
      ]),
    ];
  }
  return [
    ...new Set([
      ...runGit(["diff", "--name-only"]),
      ...runGit(["diff", "--cached", "--name-only"]),
      ...runGit(["ls-files", "--others", "--exclude-standard"]),
    ]),
  ];
}

interface ParsedCounts {
  readonly pass: number;
  readonly fail: number;
  readonly skip: number;
  readonly readable: boolean;
}

function parseBunCounts(output: string): ParsedCounts {
  const plain = Bun.stripANSI(output);
  const count = (word: "pass" | "fail" | "skip"): number =>
    Number(new RegExp(`^\\s*(\\d+) ${word}$`, "m").exec(plain)?.[1] ?? 0);
  const readable = /^\s*\d+ pass$/m.test(plain) || /^\s*\d+ fail$/m.test(plain);
  return { pass: count("pass"), fail: count("fail"), skip: count("skip"), readable };
}

interface BatchExecResult {
  readonly exitCode: number;
  readonly output: string;
  readonly counts: ParsedCounts;
  readonly durationMs: number;
}

async function execBunTest(cwd: string, files: readonly string[]): Promise<BatchExecResult> {
  const startedAt = Date.now();
  const child = Bun.spawn(
    [process.execPath, "test", "--timeout", "15000", ...files.map((file) => `./${file}`)],
    {
      cwd,
      env: { ...process.env, HERDR_TEST_MODE: "unit" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = `${stdout}${stderr}`;
  return { exitCode, output, counts: parseBunCounts(output), durationMs: Date.now() - startedAt };
}

interface PillarRunResult {
  readonly name: string;
  readonly files: number;
  readonly batches: number;
  readonly pass: number;
  readonly fail: number;
  readonly skip: number;
  readonly durationMs: number;
  readonly failedFiles: string[];
  readonly failureOutput: string[];
}

async function runPillar(
  cwd: string,
  name: string,
  files: readonly string[],
  timings: Readonly<Record<string, number>>,
  workers: number,
  batchSize: number,
): Promise<PillarRunResult> {
  const startedAt = Date.now();
  if (files.length === 0) {
    return { name, files: 0, batches: 0, pass: 0, fail: 0, skip: 0, durationMs: 0, failedFiles: [], failureOutput: [] };
  }
  const plan = planUnitBatches(files, timings, { cwd, maxBatchSize: batchSize, maxFileSeconds: DEFAULT_MAX_FILE_SECONDS, maxBatchSeconds: 6.0 });
  const queue = [...plan.queue];
  let pass = 0;
  let fail = 0;
  let skip = 0;
  const failedFiles: string[] = [];
  const failureOutput: string[] = [];

  const worker = async (): Promise<void> => {
    for (let batch = queue.shift(); batch !== undefined; batch = queue.shift()) {
      const result = await execBunTest(cwd, batch);
      if (result.exitCode === 0 && result.counts.readable) {
        pass += result.counts.pass;
        fail += result.counts.fail;
        skip += result.counts.skip;
        continue;
      }
      if (batch.length === 1) {
        pass += result.counts.pass;
        fail += Math.max(result.counts.fail, 1);
        skip += result.counts.skip;
        failedFiles.push(batch[0]!);
        failureOutput.push(`--- ${batch[0]} (exit ${result.exitCode})\n${result.output.trimEnd()}`);
        continue;
      }
      // Batch failed: bisect by re-running each file solo for exact failure attribution.
      for (const file of batch) {
        const solo = await execBunTest(cwd, [file]);
        pass += solo.counts.pass;
        skip += solo.counts.skip;
        if (solo.exitCode === 0 && solo.counts.readable) continue;
        fail += Math.max(solo.counts.fail, 1);
        failedFiles.push(file);
        failureOutput.push(`--- ${file} (solo fallback, exit ${solo.exitCode})\n${solo.output.trimEnd()}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, () => worker()));
  return {
    name,
    files: files.length,
    batches: plan.queue.length,
    pass,
    fail,
    skip,
    durationMs: Date.now() - startedAt,
    failedFiles,
    failureOutput,
  };
}

async function runFreshnessCheck(cwd: string, script: string): Promise<{ ok: boolean; durationMs: number; output: string }> {
  const startedAt = Date.now();
  const child = Bun.spawn([process.execPath, "run", script, "--check"], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { ok: exitCode === 0, durationMs: Date.now() - startedAt, output: `${stdout}${stderr}` };
}

export interface ParsedArgs {
  readonly pillars: DetPillar[];
  readonly changed: boolean;
  readonly base?: string;
  readonly listOnly: boolean;
  readonly json: boolean;
  readonly freshness: boolean;
  readonly batchSize: number;
  readonly workers: number;
}

export function parseDetArgs(argv: readonly string[]): ParsedArgs {
  let pillars: DetPillar[] = [...DET_PILLARS];
  let changed = false;
  let base: string | undefined;
  let listOnly = false;
  let json = false;
  let freshness = true;
  let batchSize = 32;
  let workers = Math.max(2, Math.min(availableParallelism(), 8));

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--only") {
      const value = argv[++i];
      if (!value) throw new Error("--only requires a comma-separated list of pillars: drivers,invariants,contracts,wasm");
      const names = value.split(",").map((s) => s.trim()).filter(Boolean);
      const invalid = names.filter((n) => !(DET_PILLARS as readonly string[]).includes(n));
      if (invalid.length > 0) throw new Error(`Unknown pillar(s): ${invalid.join(", ")} (expected ${DET_PILLARS.join(", ")})`);
      pillars = names as DetPillar[];
    } else if (arg === "--changed") {
      changed = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        base = next;
        i++;
      }
    } else if (arg === "--list") {
      listOnly = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--no-fresh") {
      freshness = false;
    } else if (arg === "--batch-size") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) throw new Error("--batch-size must be a positive integer");
      batchSize = value;
    } else if (arg === "--workers") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) throw new Error("--workers must be a positive integer");
      workers = value;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun run test:det [--only drivers,invariants,contracts,wasm] [--changed [base]] [--list] [--json] [--no-fresh] [--batch-size N] [--workers N]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return {
    pillars,
    changed,
    ...(base !== undefined ? { base } : {}),
    listOnly,
    json,
    freshness,
    batchSize,
    workers,
  };
}

async function main(): Promise<void> {
  const args = parseDetArgs(process.argv.slice(2));
  const cwd = resolve(dirname(import.meta.path), "..");
  const timings = readTestTimings();
  const unitFiles = suiteTestFiles(testFiles(cwd), "unit", { timings });

  const groups: { name: string; files: string[] }[] = [];
  if (args.changed) {
    const changed = gitChangedFiles(cwd, args.base);
    const affected = selectChangedUnitTests(cwd, unitFiles, changed, { timings });
    groups.push({ name: "changed", files: affected });
  } else {
    const seen = new Set<string>();
    for (const pillar of args.pillars) {
      const files = selectPillarFiles(unitFiles, pillar, { timings }).filter((file) => {
        if (seen.has(file)) return false;
        seen.add(file);
        return true;
      });
      groups.push({ name: pillar, files });
    }
  }

  if (args.listOnly) {
    if (args.json) {
      console.log(JSON.stringify({ mode: args.changed ? "changed" : "pillars", groups }, null, 2));
    } else {
      for (const group of groups) {
        console.log(`${group.name}: ${group.files.length} files`);
        for (const file of group.files) console.log(`  ${file}`);
      }
    }
    return;
  }

  refuseHeavyHere("bun run test:det");
  const totalStartedAt = Date.now();
  const perGroupWorkers = Math.max(1, Math.floor(args.workers / Math.max(1, groups.length)));

  const freshnessPromise =
    args.freshness && !args.changed && args.pillars.includes("contracts")
      ? Promise.all([runFreshnessCheck(cwd, "generate:types"), runFreshnessCheck(cwd, "generate:themes")])
      : Promise.resolve(null);

  const [pillarResults, freshnessResults] = await Promise.all([
    Promise.all(groups.map((group) => runPillar(cwd, group.name, group.files, timings, perGroupWorkers, args.batchSize))),
    freshnessPromise,
  ]);

  const wallMs = Date.now() - totalStartedAt;
  const totalFiles = pillarResults.reduce((s, r) => s + r.files, 0);
  const totalPass = pillarResults.reduce((s, r) => s + r.pass, 0);
  const totalFail = pillarResults.reduce((s, r) => s + r.fail, 0);
  const totalSkip = pillarResults.reduce((s, r) => s + r.skip, 0);
  const freshnessFailed = freshnessResults ? freshnessResults.some((r) => !r.ok) : false;

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          mode: args.changed ? "changed" : "pillars",
          wallMs,
          totalFiles,
          pass: totalPass,
          fail: totalFail,
          skip: totalSkip,
          freshness: freshnessResults
            ? {
                typesOk: freshnessResults[0].ok,
                typesMs: freshnessResults[0].durationMs,
                themesOk: freshnessResults[1].ok,
                themesMs: freshnessResults[1].durationMs,
              }
            : null,
          pillars: pillarResults.map(({ failureOutput: _out, ...rest }) => rest),
        },
        null,
        2,
      ),
    );
  } else {
    for (const r of pillarResults) {
      for (const msg of r.failureOutput) console.error(msg);
      console.log(
        `det[${r.name}]: ${r.pass} pass, ${r.fail} fail, ${r.skip} skip (${r.files} files in ${r.batches} batches, ${(r.durationMs / 1000).toFixed(2)}s)`,
      );
    }
    if (freshnessResults) {
      const [types, themes] = freshnessResults;
      if (!types.ok) console.error(types.output);
      if (!themes.ok) console.error(themes.output);
      console.log(
        `det[freshness]: types=${types.ok ? "ok" : "FAIL"} (${(types.durationMs / 1000).toFixed(2)}s), themes=${themes.ok ? "ok" : "FAIL"} (${(themes.durationMs / 1000).toFixed(2)}s)`,
      );
    }
    console.log(
      `det total: ${totalPass} pass, ${totalFail} fail, ${totalSkip} skip across ${totalFiles} files in ${(wallMs / 1000).toFixed(2)}s`,
    );
  }

  if (totalFail > 0 || freshnessFailed) process.exit(1);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
