/**
 * Cross-platform (Linux, macOS, Windows) bounded parallel `bun test` runner for CI jobs that list
 * independent test files. Buffers each file's output so logs do not interleave, reports per-file
 * timings, prints full output on failure, and exits non-zero when any file fails.
 *
 * Usage: bun scripts/ci-parallel-test.ts [--workers N] <test-file>...
 */

export interface ParallelTestResult {
  readonly file: string;
  readonly code: number;
  readonly seconds: number;
  readonly output: string;
}

export interface RunOptions {
  readonly workers: number;
  readonly command?: (file: string) => string[];
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
}

export function parseParallelArgs(argv: readonly string[]): { workers: number; files: string[] } {
  let workers = 4;
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--workers") {
      const raw = argv[++i];
      if (!raw || !/^[1-9]\d*$/.test(raw)) throw new Error(`--workers must be a positive integer, got: ${raw ?? ""}`);
      workers = Number(raw);
    } else if (arg.startsWith("--workers=")) {
      const raw = arg.slice("--workers=".length);
      if (!/^[1-9]\d*$/.test(raw)) throw new Error(`--workers must be a positive integer, got: ${raw}`);
      workers = Number(raw);
    } else if (arg === "--") {
      files.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      files.push(arg);
    }
  }
  if (files.length === 0) throw new Error("Usage: bun scripts/ci-parallel-test.ts [--workers N] <test-file>...");
  return { workers, files };
}

/**
 * Each test may take a minute, as in scripts/ci-tests.ts. Bun's own 5 s is too short for a busy Windows runner, where a
 * test that only reads and writes a few small files has once taken 5.6 s.
 */
export const testCommand = (file: string): string[] => [process.execPath, "test", "--timeout", "60000", file];

export async function runParallelTests(files: readonly string[], options: RunOptions): Promise<ParallelTestResult[]> {
  const command = options.command ?? testCommand;
  const concurrency = Math.max(1, Math.min(options.workers, files.length));
  const results = new Array<ParallelTestResult>(files.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = next++;
      if (index >= files.length) return;
      const file = files[index]!;
      const started = Date.now();
      try {
        const child = Bun.spawn(command(file), {
          ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
          env: options.env ?? process.env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        const output = [stdout, stderr].filter(Boolean).join(stdout && stderr && !stdout.endsWith("\n") ? "\n" : "");
        results[index] = { file, code, seconds: (Date.now() - started) / 1000, output };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results[index] = { file, code: 1, seconds: (Date.now() - started) / 1000, output: `${message}\n` };
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

if (import.meta.main) {
  const { workers, files } = parseParallelArgs(process.argv.slice(2));
  const started = Date.now();
  const results = await runParallelTests(files, { workers });
  const failed: ParallelTestResult[] = [];
  for (const result of results) {
    const label = result.code === 0 ? "PASS" : "FAIL";
    console.log(`${label} ${result.file} (${result.seconds.toFixed(1)}s)`);
    if (result.code !== 0) {
      failed.push(result);
      console.log(`::group::FAILED ${result.file} (exit ${result.code})`);
      if (result.output) process.stdout.write(result.output.endsWith("\n") ? result.output : `${result.output}\n`);
      console.log("::endgroup::");
    }
  }
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`Parallel test summary: ${results.length - failed.length}/${results.length} passed in ${elapsed}s (${workers} workers)`);
  if (failed.length > 0) {
    console.error(`Failed files: ${failed.map((r) => r.file).join(", ")}`);
    process.exit(1);
  }
}
