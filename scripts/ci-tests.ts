/**
 * In a parallel unit run, off Windows, each file runs in a process group of its own: a test that signals its own group
 * (kill(0), kill(-pgid)) ends only its file, which then fails by that signal, instead of the whole run, which `bun run
 * check` runs in one group and which would otherwise end with no failure named. What a file leaves running is ended
 * with it. A unit run without `sh` (native Windows) and the integration files share this runner's group.
 *
 * In a merge queue run, a file that failed (or printed no result) runs once more, alone, after every file has run: one
 * that passes then is a flake, recorded and not failed (scripts/queue-flakes.ts). Anywhere else a failed file fails the
 * run. A unit run without `sh` runs every file in one bun process, and none again.
 */
import { availableParallelism } from "node:os";
import { probeRustHost, RUST_HOST_FIX, rustSidecarPath } from "../server/pty/host.ts";
import { readTestTimings, testFiles, testQueue } from "./ci-test-timings.ts";
import { install, PTY_HOST } from "./pty-sidecar.ts";
import { retryAlone, type FileRun } from "./queue-flakes.ts";

const suite = process.argv[2];
if (suite !== "unit" && suite !== "integration") throw new Error("Usage: bun scripts/ci-tests.ts unit|integration");
const kind: "unit" | "integration" = suite;
const files = testFiles(process.cwd());
// The legacy updater suite mixes Git-only cases with real bridge restart/rollback cases.
const needsHerdr = (file: string) => file.endsWith(".contract.test.ts") || file === "server/updater.test.ts" || file.startsWith("server/herdr/") || file.startsWith("server/pty/");
const selected = files.filter((file) => needsHerdr(file) === (suite === "integration"));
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
const failures: { file: string; output: string }[] = [];
const unread: string[] = [];
const startedAt = Date.now();

/** Counts a file's first run. One that failed, or printed no count to read, is one of `failures`. */
function tally(file: string, { code, output }: FileRun): void {
  // bun colours its counts when anything in the environment asks for colour (FORCE_COLOR outranks NO_COLOR), and a
  // count line then reads `\e[0m\e[32m 13 pass\e[0m`, which the patterns below cannot match: every file came back
  // unreadable and the run failed with nothing having failed, so the colour is stripped here rather than trusted away.
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  const count = (word: keyof typeof totals) => Number(new RegExp(`^\\s*(\\d+) ${word}$`, "m").exec(plain)?.[1] ?? 0);
  for (const word of ["pass", "fail", "skip"] as const) totals[word] += count(word);
  const readable = /^\s*\d+ pass$/m.test(plain) || /^\s*\d+ fail$/m.test(plain);
  if (!readable) unread.push(file);
  if (code !== 0 || !readable) failures.push({ file, output });
}

async function finish(summary: string, rerun: (file: string) => Promise<FileRun>): Promise<number> {
  const { failed } = await retryAlone(kind, failures, rerun);
  console.log(`\n${summary}`);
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
  const effectiveWorkers = Math.min(workers, selected.length);

  if (!Bun.which("sh")) {
    const child = Bun.spawn([process.execPath, "test", ...selected.map((file) => `./${file}`)], {
      env: { ...process.env, HERDR_TEST_MODE: suite },
      windowsHide: true, stdin: "inherit", stdout: "inherit", stderr: "inherit",
    });
    process.exit(await child.exited);
  }

  console.log(`Running with ${effectiveWorkers} parallel workers`);
  // Longest first (scripts/ci-test-timings.json): a long file started last would run on alone.
  const queue = testQueue(selected, readTestTimings(), (file) => Bun.file(file).size);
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

  async function runFile(file: string, label: string): Promise<FileRun> {
    const fileStartedAt = Date.now();
    const child = Bun.spawn(["sh", "-c", 'exec "$@" 2>&1', "sh", process.execPath, "test", "--timeout", "60000", `./${file}`], {
      env: { ...process.env, HERDR_TEST_MODE: suite! },
      // Windows (Git's sh on PATH) has no process groups for the kills below to reach
      stdin: "ignore", stdout: "pipe", stderr: "inherit", detached: process.platform !== "win32",
    });
    running.set(child.pid, child.exited);
    const read = new Response(child.stdout).text();
    const code = await child.exited;
    // what the file left in its group, which may still hold its output open
    let leftover = false;
    try { process.kill(-child.pid, "SIGKILL"); leftover = true; } catch {}
    running.delete(child.pid);
    const output = (await read) + (leftover ? "\nci-tests: ended processes the file left running" : "")
      + (child.signalCode ? `\nci-tests: the file's test process was ended by ${child.signalCode}` : "");
    console.log(`\n--- ${file} (${label}, ${((Date.now() - fileStartedAt) / 1000).toFixed(1)}s, exit ${code})\n${output.trimEnd()}`);
    return { code, output };
  }

  async function unitWork(workerId: number): Promise<void> {
    for (let file = queue.shift(); file; file = queue.shift()) tally(file, await runFile(file, `worker-${workerId}`));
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
const queue = testQueue(selected, readTestTimings(), (file) => Bun.file(file).size);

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
