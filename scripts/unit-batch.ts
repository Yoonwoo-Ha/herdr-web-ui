/**
 * Groups fast, side-effect-free unit test files into small batches for `bun test` so the runner
 * avoids paying per-file `sh` + `bun` + preload + `/proc` leftover-scan overhead on hundreds of
 * sub-second files. Slow files and files that mutate process-global state or spawn children stay
 * isolated one per process group; any batch that fails or leaves a child falls back to one-by-one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testQueue } from "./ci-test-timings.ts";

export const DEFAULT_UNIT_BATCH_SIZE = 24;
export const DEFAULT_MAX_BATCH_FILE_SECONDS = 2.0;
export const DEFAULT_MAX_BATCH_SECONDS = 4.0;
const UNTIMED_BATCH_ESTIMATE_SECONDS = 0.25;

/**
 * Constructs that can leak or interfere across files sharing one `bun test` process:
 * - `mock.module` and `spyOn` mutate process-global module exports or shared singletons.
 * - `process.chdir`, `process.exit`, `process.umask`, `process.kill(0|-...)`, and `process.env`
 *   mutations affect other files in the same process.
 * - Subprocess/worker/server launchers are isolated so leftover and port attribution stay exact.
 * - `happy-dom` / DOM globals and `setDefaultTimeout` / fake timers alter global runtime state.
 */
const BATCH_UNSAFE_FILE_PATTERN = /(?:\.live|\.contract)\.test\.[cm]?[jt]sx?$|\.test\.tsx$/;

const BATCH_UNSAFE_PATTERN = new RegExp(
  [
    String.raw`\bmock\.module\b`,
    String.raw`\bspyOn\b`,
    String.raw`\bprocess\.(?:chdir|exit|umask)\b`,
    String.raw`\bprocess\.kill\s*\(\s*(?:0|-)`,
    String.raw`\bprocess\.env(?:\[[^\]]+\]|\.[A-Za-z_$][\w$]*)\s*=`,
    String.raw`\bdelete\s+process\.env(?:\[|\.)`,
    String.raw`\b(?:Bun\.spawn|Bun\.spawnSync|Bun\.serve|createServer|spawnSync|execFile|execFileSync|execSync|child_process|worker_threads|setDefaultTimeout|setSystemTime|useFakeTimers)\b`,
    String.raw`\bnew\s+Worker\b`,
    String.raw`\b(?:globalThis|global)\s*(?:\[[^\]]+\]|\.[A-Za-z_$][\w$]*)\s*=`,
    String.raw`\bObject\.defineProperty\s*\(\s*(?:globalThis|global|process)\b`,
    String.raw`\b(?:happy-dom|GlobalRegistrator|registerHappyDom|dom-test-setup|testing-library|localStorage|sessionStorage)\b`,
    String.raw`\.test\.tsx["']`,
    String.raw`\bfetch\s*=`,
  ].join("|"),
);

export function isBatchSafeFile(file: string): boolean {
  return !BATCH_UNSAFE_FILE_PATTERN.test(file);
}

export function isBatchSafeSource(source: string): boolean {
  return !BATCH_UNSAFE_PATTERN.test(source);
}

export interface UnitBatchOptions {
  readonly cwd?: string;
  readonly maxBatchSize?: number;
  readonly maxFileSeconds?: number;
  readonly maxBatchSeconds?: number;
  readonly readSource?: (file: string) => string;
  readonly size?: (file: string) => number;
}

export interface UnitBatchPlan {
  /** Work units (each a 1-file isolated run or a multi-file fast batch), longest-estimated first. */
  readonly queue: string[][];
  readonly isolatedCount: number;
  readonly batchedFileCount: number;
  readonly batchCount: number;
}

export function unitBatchSize(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_UNIT_BATCH_SIZE;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`UNIT_BATCH_SIZE must be a positive integer, not "${value}"`);
  }
  return parsed;
}

/**
 * Splits `files` into isolated long/stateful files and bounded batches of fast pure files.
 * Setting `maxBatchSize <= 1` disables batching and preserves exact 1-file-per-entry `testQueue` order.
 */
export function planUnitBatches(
  files: readonly string[],
  timings: Readonly<Record<string, number>>,
  options: UnitBatchOptions = {},
): UnitBatchPlan {
  const cwd = options.cwd ?? process.cwd();
  const maxBatchSize = options.maxBatchSize ?? DEFAULT_UNIT_BATCH_SIZE;
  const maxFileSeconds = options.maxFileSeconds ?? DEFAULT_MAX_BATCH_FILE_SECONDS;
  const maxBatchSeconds = options.maxBatchSeconds ?? DEFAULT_MAX_BATCH_SECONDS;
  const size = options.size ?? ((file: string) => Bun.file(join(cwd, file)).size);
  const readSource = options.readSource ?? ((file: string) => readFileSync(join(cwd, file), "utf8"));

  const ordered = testQueue(files, timings, size);
  if (maxBatchSize <= 1) {
    return {
      queue: ordered.map((file) => [file]),
      isolatedCount: ordered.length,
      batchedFileCount: 0,
      batchCount: 0,
    };
  }

  const isolated: { files: string[]; weight: number }[] = [];
  const batchable: { file: string; est: number }[] = [];

  for (const file of ordered) {
    const measured = timings[file];
    const tooSlow = measured !== undefined && measured >= maxFileSeconds;
    let safe = !tooSlow && isBatchSafeFile(file);
    if (safe) {
      try {
        safe = isBatchSafeSource(readSource(file));
      } catch {
        safe = false;
      }
    }
    if (!safe) {
      isolated.push({ files: [file], weight: measured ?? maxFileSeconds });
    } else {
      batchable.push({ file, est: measured ?? UNTIMED_BATCH_ESTIMATE_SECONDS });
    }
  }

  // Group batchable files into chunks bounded by both file count and estimated seconds.
  // Keep sibling files in the same directory together to maximize Bun's module cache reuse.
  batchable.sort((a, b) => a.file.localeCompare(b.file));
  const batches: { files: string[]; weight: number }[] = [];
  let currentFiles: string[] = [];
  let currentSeconds = 0;

  const flush = (): void => {
    if (currentFiles.length === 0) return;
    batches.push({ files: currentFiles, weight: currentSeconds });
    currentFiles = [];
    currentSeconds = 0;
  };

  for (const item of batchable) {
    if (
      currentFiles.length >= maxBatchSize ||
      (currentFiles.length > 0 && currentSeconds + item.est > maxBatchSeconds)
    ) {
      flush();
    }
    currentFiles.push(item.file);
    currentSeconds += item.est;
  }
  flush();

  const combined = [...isolated, ...batches].sort((a, b) => b.weight - a.weight);
  const multiBatches = batches.filter((entry) => entry.files.length > 1);
  const soloBatches = batches.length - multiBatches.length;

  return {
    queue: combined.map((entry) => entry.files),
    isolatedCount: isolated.length + soloBatches,
    batchedFileCount: multiBatches.reduce((sum, entry) => sum + entry.files.length, 0),
    batchCount: multiBatches.length,
  };
}

/**
 * Normalizes a Bun test file-section header line (`scripts/foo.test.ts:` or
 * `::group::scripts/foo.test.ts:`) to a repo-relative POSIX path matching `batch`.
 */
function batchHeaderFile(line: string, batchSet: ReadonlySet<string>): string | null {
  const trimmed = line.trim();
  const unwrapped = trimmed.startsWith("::group::") ? trimmed.slice("::group::".length) : trimmed;
  if (!unwrapped.endsWith(":")) return null;
  const normalized = unwrapped.slice(0, -1).replaceAll("\\", "/").replace(/^\.\//, "");
  return batchSet.has(normalized) ? normalized : null;
}

/**
 * Attributes test failures in a multi-file `bun test` batch back to the exact failing files
 * without re-running them first, preserving first-attempt failure visibility for flake detection.
 *
 * Returns a map of `file -> section output` only when every file in `batch` printed its section
 * and the sum of per-section `(fail)` lines matches Bun's summary fail count. Returns `null`
 * whenever output is incomplete, crashed, or ambiguous so the caller falls back to solo runs.
 */
export function attributeBatchFailure(
  batch: readonly string[],
  output: string,
): Map<string, string> | null {
  const plain = Bun.stripANSI(output);
  const errorMatches = [...plain.matchAll(/^\s*(\d+) errors?$/gm)];
  if (Number(errorMatches.at(-1)?.[1] ?? 0) > 0) return null;
  const failMatches = [...plain.matchAll(/^\s*(\d+) fail$/gm)];
  const failCount = Number(failMatches.at(-1)?.[1] ?? 0);
  if (failCount <= 0) return null;

  const batchSet = new Set(batch.map((file) => file.replaceAll("\\", "/").replace(/^\.\//, "")));
  const sections = new Map<string, string[]>();
  let current: string | null = null;

  for (const rawLine of plain.split(/\r?\n/)) {
    const header = batchHeaderFile(rawLine, batchSet);
    if (header !== null) {
      current = header;
      if (!sections.has(current)) sections.set(current, []);
      sections.get(current)!.push(rawLine);
      continue;
    }
    if (current === null) continue;
    const trimmed = rawLine.trim();
    if (trimmed === "::endgroup::" || /^Ran \d+ tests? across \d+ files?\./.test(trimmed)) {
      current = null;
      continue;
    }
    sections.get(current)!.push(rawLine);
  }

  if (sections.size !== batchSet.size) return null;

  const failed = new Map<string, string>();
  let attributedFails = 0;
  for (const [file, lines] of sections) {
    const sectionText = lines.join("\n");
    const sectionFails = [...sectionText.matchAll(/^\(fail\) /gm)].length;
    if (sectionFails > 0) {
      attributedFails += sectionFails;
      failed.set(file, sectionText);
    }
  }

  if (failed.size === 0 || attributedFails !== failCount) return null;
  return failed;
}
