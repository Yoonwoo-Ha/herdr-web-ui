/**
 * In a parallel unit run, off Windows, each file runs in a process group of its own: a test that signals its own group
 * (kill(0), kill(-pgid)) ends only its file, which then fails by that signal, instead of the whole run, which `bun run
 * check` runs in one group and which would otherwise end with no failure named. What a file leaves running once its
 * tests end (in its group, or on Linux started with its RUN_TOKEN, as a detached child is) is ended, and fails the file,
 * named by pid and command (scripts/test-leftovers.ts). A unit run without `sh` (native Windows) and the integration
 * files share this runner's group.
 *
 * In a merge queue run, a file that failed (or printed no result) runs once more, alone, after every file has run: one
 * that passes then is a flake, recorded and not failed (scripts/queue-flakes.ts). Anywhere else a failed file fails the
 * run. A unit run without `sh` runs every file in one bun process, and none again.
 */
import { randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { probeRustHost, RUST_HOST_FIX, rustSidecarPath } from "../apps/host/pty/host.ts";
import { readTestTimings, suiteTestFiles, testFiles, testQueue } from "./ci-test-timings.ts";
import { install, PTY_HOST } from "./pty-sidecar.ts";
import { retryAlone, type FileRun } from "./queue-flakes.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";
import { reportResources, resourceClock, type Resources } from "./runner-resources.ts";
import { collectOutput, endLeftovers, fileExit, leftoverReport, RUN_TOKEN } from "./test-leftovers.ts";
import { attributeBatchFailure, planUnitBatches, unitBatchSize } from "./unit-batch.ts";

const suite = process.argv[2];
if (suite !== "unit" && suite !== "integration") throw new Error("Usage: bun scripts/ci-tests.ts unit|integration");
refuseHeavyHere(`bun scripts/ci-tests.ts ${suite}`);
const kind: "unit" | "integration" = suite;
// from the runner's start, its setup included: what the tests ran under (scripts/runner-resources.ts)
const clock = resourceClock();
const timings = readTestTimings();
// CI splits each suite into parts by the files' seconds: INTEGRATION_SHARD, UNIT_SHARD ("k/n"). The part is this
// runner's alone: a test that starts check.ts or this script again must not inherit it
const shard = process.env[suite === "integration" ? "INTEGRATION_SHARD" : "UNIT_SHARD"]?.trim();
delete process.env["INTEGRATION_SHARD"];
delete process.env["UNIT_SHARD"];
const selected = suiteTestFiles(testFiles(process.cwd()), suite, { timings, shard });
if (!selected.length) throw new Error(`No ${suite} tests found`);
const herdr = process.env["OVIS_HERDR_BIN"] || "herdr";
if (suite === "integration" && !Bun.which(herdr)) {
  throw new Error("Integration tests require herdr on PATH (or OVIS_HERDR_BIN)");
}
if (suite === "integration" && process.env["HERDR_TEST_LIVE"] === "1") {
  throw new Error("CI integration tests must use an isolated herdr session");
}
// Both suites start terminals on the Rust PTY host. A checkout without one (a fresh clone or worktree) gets the release's
// for its crate sources first, unless OVIS_PTY_SIDECAR_BIN names the host to use; a run that still has none stops here,
// instead of failing those tests one by one.
if (process.platform !== "win32" && !probeRustHost(rustSidecarPath()).ok) {
  if (!process.env["OVIS_PTY_SIDECAR_BIN"]) console.log(`Ovis: ${(await install({ part: PTY_HOST })).message}`);
  const verdict = probeRustHost(rustSidecarPath());
  if (!verdict.ok) throw new Error(`The ${suite} tests need the Rust PTY host, and none runs here (${rustSidecarPath()}: ${verdict.reason}); to fix it, ${RUST_HOST_FIX}`);
}
console.log(`${suite}: ${selected.length} test files`);

const totals = { pass: 0, fail: 0, skip: 0 };
const failures: { file: string; output: string; resources: Resources }[] = [];
const unread: string[] = [];
const startedAt = Date.now();

function addTotals(output: string): boolean {
  // bun colours its counts when anything in the environment asks for colour (FORCE_COLOR outranks NO_COLOR), and a
  // count line then reads `\e[0m\e[32m 13 pass\e[0m`, which the patterns below cannot match: every file came back
  // unreadable and the run failed with nothing having failed, so the colour is stripped here rather than trusted away.
  const plain = Bun.stripANSI(output);
  // Read the last count line so fixture output inside a batch cannot shadow bun test's final summary.
  const count = (word: keyof typeof totals) => {
    const matches = [...plain.matchAll(new RegExp(`^\\s*(\\d+) ${word}$`, "gm"))];
    return Number(matches.at(-1)?.[1] ?? 0);
  };
  for (const word of ["pass", "fail", "skip"] as const) totals[word] += count(word);
  return /^\s*\d+ pass$/m.test(plain) || /^\s*\d+ fail$/m.test(plain);
}

/** Counts a file's first run. One that failed, or printed no count to read, is one of `failures`. */
function tally(file: string, { code, output }: FileRun): void {
  const readable = addTotals(output);
  if (!readable) unread.push(file);
  if (code !== 0 || !readable) failures.push({ file, output, resources: clock.since() });
}

async function finish(summary: string, rerun: (file: string) => Promise<FileRun>): Promise<number> {
  const { failed } = await retryAlone(kind, failures, rerun);
  console.log(`\n${summary}`);
  reportResources(kind, clock.since());
  for (const file of failed) console.log(`${unread.includes(file) ? "NO RESULT" : "FAILED"} ${file}`);
  return failed.length ? 1 : 0;
}

if (suite === "unit") {
  const requestedWorkers = Number(process.env["UNIT_TEST_WORKERS"]);
  const isCI = !!process.env["CI"];
  const defaultWorkers = isCI ? 4 : Math.min(Math.floor(availableParallelism() / 2), 8);
  const workers = requestedWorkers >= 1 ? Math.floor(requestedWorkers) : defaultWorkers;
  // Each worker, one included, merges a file's stdout and stderr through `sh`; without one (native
  // Windows), the files run serially in one bun process instead.
  const requestedBatchSize = unitBatchSize(process.env["UNIT_BATCH_SIZE"]);
  delete process.env["UNIT_BATCH_SIZE"];
  const batchPlan = planUnitBatches(selected, timings, {
    maxBatchSize: requestedBatchSize,
    size: (file) => Bun.file(file).size,
  });
  const effectiveWorkers = Math.min(workers, batchPlan.queue.length);

  if (!Bun.which("sh")) {
    const child = Bun.spawn([process.execPath, "test", ...selected.map((file) => `./${file}`)], {
      env: { ...process.env, HERDR_TEST_MODE: suite },
      windowsHide: true, stdin: "inherit", stdout: "inherit", stderr: "inherit",
    });
    const code = await child.exited;
    reportResources(kind, clock.since());
    process.exit(code);
  }

  console.log(
    `Running with ${effectiveWorkers} parallel workers (${batchPlan.queue.length} jobs: ${batchPlan.isolatedCount} isolated, ${batchPlan.batchCount} batches covering ${batchPlan.batchedFileCount} fast files)`,
  );
  // Longest first (scripts/ci-test-timings.json): a long file or batch started last would run on alone.
  const queue = [...batchPlan.queue];
  // The files' groups are not this process's: a Ctrl+C, or check.ts ending its step, reaches only
  // this one, and check.ts cannot reach them either.
  const running = new Map<number, Promise<number>>();
  let stopping = false;
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      queue.length = 0;
      const groups = [...running];
      for (const [group] of groups) try { process.kill(-group, signal); } catch {}
      let grace: ReturnType<typeof setTimeout> | undefined;
      void Promise.race([
        Promise.all(groups.map(([, exited]) => exited)),
        new Promise((resolve) => { grace = setTimeout(resolve, 5_000); }),
      ]).then(() => {
        clearTimeout(grace);
        for (const [group] of groups) try { process.kill(-group, "SIGKILL"); } catch {}
        process.exit(code);
      });
    });
  }

  // the group's leader: the tests in the background of its group (their stdin from nowhere, their stderr with their
  // output), their exit on its own stderr once they end, then its stdout closed and nothing more until its stdin closes
  const ANCHOR = '"$@" </dev/null 2>&1 & tests=$!; trap \'kill -TERM "$tests" 2>/dev/null\' TERM INT HUP; wait "$tests"; code=$?; exec 1>&-; echo "$code" >&2; read -r _; exit "$code"';
  /** The tests' exit, as the anchor says it on its stderr; the anchor's own exit if it ended without saying. */
  async function anchoredExit(stderr: ReadableStream<Uint8Array>, exited: Promise<number>): Promise<number> {
    const reader = stderr.getReader();
    let said = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      said += new TextDecoder().decode(value);
      const line = /^(\d+)\n/.exec(said);
      if (line) { reader.releaseLock(); return Number(line[1]); }
    }
    return exited;
  }

  // what the file left may hold its output open past every kill: the read stops this long after the leftovers are ended
  const OUTPUT_LIMIT_MS = 10_000;
  async function runFiles(
    files: readonly string[],
    label: string,
    logFull: boolean,
  ): Promise<FileRun & { clean: boolean; cleanEnv: boolean; elapsed: string }> {
    const fileStartedAt = Date.now();
    const token = randomUUID();
    const windows = process.platform === "win32";
    // Windows (Git's sh on PATH) has no process groups: its sh is the test process. Elsewhere sh leads the group and
    // anchors it (ANCHOR): it runs the tests, says their exit on stderr, and stays until this runner has searched the
    // group and closes its stdin, so that no other process can be given the group's number meanwhile
    const child = Bun.spawn(
      ["sh", "-c", windows ? 'exec "$@" 2>&1' : ANCHOR, "sh", process.execPath, "test", "--timeout", "60000", ...files.map((file) => `./${file}`)],
      {
        env: { ...process.env, HERDR_TEST_MODE: suite!, [RUN_TOKEN]: token },
        stdin: windows ? "ignore" : "pipe", stdout: "pipe", stderr: windows ? "inherit" : "pipe", detached: !windows,
      },
    );
    running.set(child.pid, child.exited);
    const read = collectOutput(child.stdout);
    const exit = windows ? await child.exited : await anchoredExit(child.stderr as ReadableStream<Uint8Array>, child.exited);
    const { left, unknown } = windows ? { left: [], unknown: false } : await endLeftovers(child.pid, token, undefined, undefined, [process.pid, child.pid]);
    if (!windows) { await (child.stdin as import("bun").FileSink).end(); await child.exited; }
    running.delete(child.pid);
    const { text, complete } = await read.within(OUTPUT_LIMIT_MS);
    const code = fileExit(exit, left, unknown, complete);
    const output = text + (left.length > 0 ? `\n${leftoverReport(left)}` : "")
      + (unknown ? "\nci-tests: the processes the file may have left could not be listed" : "")
      + (complete ? "" : `\nci-tests: the file's output was still held open ${OUTPUT_LIMIT_MS / 1000}s after its tests ended, by something it started that this runner did not find; the rest of it was not read`)
      + (windows ? (child.signalCode ? `\nci-tests: the file's test process was ended by ${child.signalCode}` : "") : exit > 128 ? `\nci-tests: the file's test process was ended by signal ${exit - 128}` : "");
    const plain = Bun.stripANSI(output);
    const readable = /^\s*\d+ pass$/m.test(plain) || /^\s*\d+ fail$/m.test(plain);
    const cleanEnv = readable && left.length === 0 && !unknown && complete;
    const clean = code === 0 && cleanEnv;
    const elapsed = ((Date.now() - fileStartedAt) / 1000).toFixed(1);
    if (logFull) {
      const heading = files.length === 1 ? files[0]! : `batch:${files.length}`;
      console.log(`\n--- ${heading} (${label}, ${elapsed}s, exit ${code})\n${output.trimEnd()}`);
    } else if (clean) {
      console.log(`\n--- batch:${files.length} (${label}, ${elapsed}s, exit 0)`);
    }
    return { code, output, clean, cleanEnv, elapsed };
  }

  const runFile = (file: string, label: string): Promise<FileRun> => runFiles([file], label, true);

  async function runBatch(batch: readonly string[], label: string): Promise<void> {
    if (batch.length === 1) {
      const file = batch[0]!;
      tally(file, await runFile(file, label));
      return;
    }
    const result = await runFiles(batch, label, false);
    if (result.clean) {
      tally(`batch:${batch.length}`, result);
      return;
    }
    // When every file in the batch ran cleanly with no leftover processes and Bun attributed
    // every failure to its exact file section, record those files directly as first-run failures
    // so retryAlone() preserves flake detection instead of masking flakes via an eager re-run.
    const attributed = result.cleanEnv ? attributeBatchFailure(batch, result.output) : null;
    if (attributed !== null) {
      console.log(`\n--- batch:${batch.length} (${label}, ${result.elapsed}s, exit ${result.code})\n${result.output.trimEnd()}`);
      addTotals(result.output);
      const resources = clock.since();
      for (const [file, section] of attributed) failures.push({ file, output: section, resources });
      return;
    }
    // Leftovers, crashes, or ambiguous output fall back to solo runs for exact attribution.
    console.log(`\n--- batch:${batch.length} (${label}) fallback: re-running ${batch.length} files individually`);
    for (const file of batch) {
      if (stopping) return;
      tally(file, await runFile(file, `${label}:solo`));
    }
  }

  async function unitWork(workerId: number): Promise<void> {
    for (let batch = queue.shift(); batch; batch = queue.shift()) await runBatch(batch, `worker-${workerId}`);
  }

  await Promise.all(Array.from({ length: effectiveWorkers }, (_, i) => unitWork(i)));
  // a signal's handler ends the run: no file starts again in a group it did not see
  if (stopping) await new Promise<never>(() => {});
  const summary = `unit: ${totals.pass} pass, ${totals.fail} fail, ${totals.skip} skip in ${selected.length} files, ${effectiveWorkers} at a time, ${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  process.exit(await finish(summary, (file) => runFile(file, "run again alone")));
}

const requested = Number(process.env["HERDR_TEST_SHARDS"]);
const shards = Math.min(selected.length, requested >= 1 ? Math.floor(requested) : Math.min(4, availableParallelism()));
const baseSession = process.env["HERDR_TEST_SESSION"] || "ovis-test";
// Always `<session>-<n>`, also for one worker: the plain session belongs to the browser scripts,
// which run beside this suite in CI (scripts/ci-lanes.ts) and must never share a herdr with it.
const sessions = Array.from({ length: shards }, (_, index) => `${baseSession}-${index + 1}`);
// Longest first (scripts/ci-test-timings.json): a long file started last would run on alone.
const queue = testQueue(selected, timings, (file) => Bun.file(file).size);

async function runIntegrationFile(file: string, session: string, label: string): Promise<FileRun> {
  const fileStartedAt = Date.now();
  // Live process/pane probes can poll for 10s; Bun's 5s default would cut them off early.
  const child = Bun.spawn(["sh", "-c", 'exec "$@" 2>&1', "sh", process.execPath, "test", "--timeout", "15000", `./${file}`], {
    env: { ...process.env, HERDR_TEST_MODE: suite!, HERDR_TEST_SESSION: session },
    stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  console.log(`\n--- ${file} (${label}, ${((Date.now() - fileStartedAt) / 1000).toFixed(1)}s, exit ${code})\n${output.trimEnd()}`);
  return { code, output };
}

async function work(session: string): Promise<void> {
  for (let file = queue.shift(); file; file = queue.shift()) tally(file, await runIntegrationFile(file, session, session));
}

await Promise.all(sessions.map(work));
const summary = `integration: ${totals.pass} pass, ${totals.fail} fail, ${totals.skip} skip in ${selected.length} files, ${shards} at a time, ${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
// a file run again uses the first session, which nothing else uses by then
const code = await finish(summary, (file) => runIntegrationFile(file, sessions[0]!, `${sessions[0]}, run again alone`));
await Promise.all(sessions.map((session) => Bun.spawn([herdr, "--session", session, "server", "stop"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited));
process.exit(code);
