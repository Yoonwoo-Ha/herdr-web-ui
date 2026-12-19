import { describe, expect, it } from "bun:test";
import { chmodSync, closeSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_LOCK_PORT, MAX_RUNS_LIMIT, applyHostLimits, maxRuns, slotPort, ticketPorts } from "./check.ts";

const script = fileURLToPath(new URL("./self-hosted-runner/run.sh", import.meta.url));
const jobStarted = fileURLToPath(new URL("./self-hosted-runner/job-started.sh", import.meta.url));
const hookHarness = fileURLToPath(new URL("./self-hosted-runner/hook-test-harness.sh", import.meta.url));

/**
 * Runs the hook on this host, for jobs it allows only, under a parent that can never pass its proof of the worker:
 * a copy of bash (on macOS a symlink to it) named not-the-worker. The hook may kill only its direct parent, and only
 * when that parent's executable is Runner.Worker: /proc/<pid>/exe and the name on Linux, the path ps prints on macOS,
 * all of which name this file. So a refusal nobody meant here blocks and kills nothing, and the test fails at its
 * 5 s timeout, which ends the parent spawnSync holds and nothing else. Every refusal the tests mean runs in
 * runHookIsolated.
 */
/** job-started.sh with the merge queue list it reads at `heads` and its launcher's policy file at `policy` (its seam line replaced), waiting `wait` seconds for a list. */
function hookWithQueueHeads(dir: string, heads: string, policy = join(dir, "no-policy"), wait = 0): string {
  const text = readFileSync(jobStarted, "utf8");
  const seam = "\nqueue_heads=/cache/queue-heads queue_wait=60 queue_policy=/etc/ovis-runner/merge-queue-guard\n";
  expect(text.split(seam).length).toBe(2);
  const hook = join(dir, "job-started-queue.sh");
  writeFileSync(hook, text.replace(seam, `\nqueue_heads='${heads}' queue_wait=${wait} queue_policy='${policy}'\n`));
  return hook;
}

function runJobStarted(eventName: string, payload: unknown, queueHeads?: string | null, policy?: string) {
  const tempDir = mkdtempSync(join(tmpdir(), "herdr-runner-hook-test-"));
  try {
    const eventPath = join(tempDir, "event.json");
    writeFileSync(eventPath, JSON.stringify(payload));
    const parent = join(tempDir, "not-the-worker");
    const bash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
    // macOS kills a copy of its signed /bin/bash at once
    if (process.platform === "darwin") symlinkSync(bash, parent);
    else {
      copyFileSync(bash, parent);
      chmodSync(parent, 0o755);
    }
    let hook = jobStarted;
    if (queueHeads !== undefined) {
      if (queueHeads !== null) writeFileSync(join(tempDir, "queue-heads"), queueHeads);
      if (policy !== undefined) writeFileSync(join(tempDir, "policy"), policy);
      hook = hookWithQueueHeads(tempDir, join(tempDir, "queue-heads"), join(tempDir, policy === undefined ? "no-policy" : "policy"));
    }
    const result = spawnSync(parent, ["-c", 'bash "$0"; echo "next step ran"', hook], {
      encoding: "utf8",
      timeout: 5_000,
      env: { PATH: process.env.PATH ?? "", GITHUB_EVENT_NAME: eventName, GITHUB_REPOSITORY: "ovis-sh/ovis", GITHUB_EVENT_PATH: eventPath },
    });
    expect(result.error).toBeUndefined();
    return result;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * How hook-test-harness.sh is started for each guard it checks itself. namespace: a PID namespace of its own
 * (--kill-child ends it with unshare). container: a container of an image that carries the marker
 * (hook-test.Dockerfile's), the harness made a child
 * subreaper first, so the orphans of its subtree come to it.
 */
const HARNESS_LAUNCH = {
  // The hook writes its refusal to PID 1's stderr by opening /proc/1/fd/2, which works for a pipe or a file but not for a
  // socket (ENXIO), and Bun's "pipe" is a socket: so PID 1 (the harness) gets a real pipe, which a cat started before
  // the namespace, outside it, copies to the stderr the test reads.
  namespace: () => ["bash", "-c", 'exec "$@" 2> >(exec cat >&2)', "bash",
    "unshare", "--user", "--map-root-user", "--pid", "--fork", "--mount-proc", "--kill-child", "bash", hookHarness, randomBytes(16).toString("hex")],
  container: () => ["python3", "-c", "import ctypes, os, sys\nif ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0: sys.exit(97)\nos.execv('/bin/bash', ['bash', *sys.argv[1:]])", hookHarness, "container"],
} as const;
type Isolation = keyof typeof HARNESS_LAUNCH;

/**
 * Where the hook's kill tests may run here: the first guard hook-test-harness.sh proves from inside, starting
 * nothing before it. Any failure (no unshare, a namespace refused, no marker) only moves to the next guard
 * or skips them, with every reason: never a reason to run them anywhere else.
 */
function probeIsolation(): { ok: true; mode: Isolation } | { ok: false; reason: string } {
  if (process.platform !== "linux") return { ok: false, reason: `no PID namespace or runner container on ${process.platform}` };
  const reasons: string[] = [];
  for (const mode of ["namespace", "container"] as const) {
    const tempDir = mkdtempSync(join(tmpdir(), "herdr-runner-hook-probe-"));
    try {
      const [command, ...args] = HARNESS_LAUNCH[mode]();
      const probe = spawnSync(command!, [...args, "probe"], { encoding: "utf8", timeout: 10_000, env: { PATH: process.env.PATH ?? "", HARNESS_DIR: tempDir } });
      if (probe.status === 0 && probe.stdout.trim() === "isolated") return { ok: true, mode };
      reasons.push(`${mode}: ${(probe.stderr || probe.error?.message || `exit ${probe.status}`).trim()}`);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
  return { ok: false, reason: reasons.join("; ") };
}

type HookParent = "worker" | "nested" | "renamed" | "posing" | "gone" | "leaves" | `named:${string}`;

/**
 * What answers the hook's ps where it finds no /proc, as on macOS: procps itself, or a stub that fails, prints
 * nothing, or names the parent like the worker but not quite.
 */
type HookPs = "procps" | "fails" | "silent" | "lookalike";

/**
 * Runs the hook under hook-test-harness.sh behind the guard `mode`, which reports what happened: the
 * parent's exit status (137: SIGKILL) or whether it still runs, whether the hook ended or blocks, whether the
 * step after it ran, whether the decoys (another Runner.Worker, a Runner.Worker2) live, and whether every process
 * above the harness still runs. `output` is what the hook wrote; `pidOne` what it wrote to PID 1's stderr (in a
 * namespace, the harness's own; in a container, the container's output, which the test cannot see); `logged` what it sent to
 * `logger` (the Mac's system log); `psCalls` every ps it ran.
 */
async function runHookIsolated(
  mode: Isolation,
  eventName: string,
  payload: unknown,
  event: { raw?: string; path?: "missing" | "directory" | "unset"; repository?: "unset"; closedOutput?: boolean; noJq?: boolean; parent?: HookParent; ps?: HookPs; queueHeads?: string | null } = {},
) {
  const tempDir = mkdtempSync(join(tmpdir(), "herdr-runner-hook-test-"));
  try {
    const eventFile = join(tempDir, "event.json");
    writeFileSync(eventFile, event.raw ?? JSON.stringify(payload));
    let eventPath: string | undefined = event.parent === "gone" ? join(tempDir, "event.fifo") : eventFile;
    if (event.path === "missing") eventPath = join(tempDir, "no-such-event.json");
    if (event.path === "directory") eventPath = tempDir;
    if (event.path === "unset") eventPath = undefined;
    const bin = join(tempDir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "logger"), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${tempDir}/logger.log'\n`, { mode: 0o755 });
    if (event.noJq) symlinkSync(spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim(), join(bin, "bash"));
    let hook = jobStarted;
    if (event.ps) {
      const answer = {
        procps: 'exec /bin/ps "$@"\n',
        fails: "exit 1\n",
        silent: "exit 0\n",
        lookalike: 'case "$*" in *comm=*) echo /x/bin/Runner.Worker2;; *) exec /bin/ps "$@";; esac\n',
      }[event.ps];
      writeFileSync(join(bin, "ps"), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${tempDir}/ps.log'\n${answer}`, { mode: 0o755 });
      const text = readFileSync(jobStarted, "utf8");
      const seam = "\nproc=/proc ps=/bin/ps\n";
      expect(text.split(seam).length).toBe(2);
      hook = join(tempDir, "job-started.sh");
      writeFileSync(hook, text.replace(seam, `\nproc='${tempDir}/no-proc' ps='${bin}/ps'\n`));
    }
    // the merge queue list the hook reads (null: none at all), and no wait for one
    if (event.queueHeads !== undefined) {
      if (event.queueHeads !== null) writeFileSync(join(tempDir, "queue-heads"), event.queueHeads);
      hook = hookWithQueueHeads(tempDir, join(tempDir, "queue-heads"));
    }
    const harness = Bun.spawn([...HARNESS_LAUNCH[mode](), event.parent ?? "worker", event.closedOutput ? "closed" : "open"], {
      env: {
        PATH: process.env.PATH ?? "",
        HARNESS_DIR: tempDir,
        HOOK: hook,
        HOOK_PATH: event.noJq ? bin : `${bin}${delimiter}${process.env.PATH ?? ""}`,
        GITHUB_EVENT_NAME: eventName,
        GITHUB_RUN_ID: "job-started-test",
        ...(event.repository === "unset" ? {} : { GITHUB_REPOSITORY: "ovis-sh/ovis" }),
        ...(eventPath === undefined ? {} : { GITHUB_EVENT_PATH: eventPath }),
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr, status] = await Promise.all([new Response(harness.stdout).text(), new Response(harness.stderr).text(), harness.exited]);
    const report = /^report (.*)$/m.exec(stdout)?.[1];
    if (status !== 0 || report === undefined) throw new Error(`hook-test-harness.sh exited ${status}: ${stdout}${stderr}`);
    const fields = new Map(report.split(" ").map((field) => [field.slice(0, field.indexOf("=")), field.slice(field.indexOf("=") + 1)]));
    const read = (name: string) => (existsSync(join(tempDir, name)) ? readFileSync(join(tempDir, name), "utf8") : "");
    return {
      parent: fields.get("parent"),
      hook: fields.get("hook"),
      nextStepRan: fields.get("next") === "ran",
      decoys: fields.get("decoys"),
      above: fields.get("above"),
      output: read("output"),
      pidOne: stderr,
      logged: read("logger.log"),
      psCalls: read("ps.log"),
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

type Peer = { name: string; labels: string; worker?: boolean; age?: number; repo?: string };

function runRunner(options: {
  count?: number;
  ghTokenExitCode?: number;
  dockerExitCode?: number;
  failedSlot?: number;
  envFile?: "present" | "missing" | "bare" | "secret" | "nul" | "twice" | "shards" | "offer" | "offer-refused" | "offer-zero";
  offer?: boolean;
  offerPause?: string;
  offerPoll?: string;
  offerDir?: string;
  psi?: { cpu?: string; memory?: string } | "absent";
  peers?: Peer[];
  grepReadError?: boolean;
  args?: string[];
  cacheHome?: string;
  stateHome?: string;
  gitFetchExitCode?: number;
  cacheBuildExitCode?: number;
  hang?: "fetch" | "ls-remote" | "build" | "image-build";
  /** The merge queue the fake gh answers with (GitHub's GraphQL answer, as JSON). */
  queueJson?: string;
  /** The tree of the default branch's scripts/self-hosted-runner the fake git names, the one the image was built from, and the build's exit code. */
  runnerTree?: string;
  imageTree?: string;
  imageBuildExitCode?: number;
  stubborn?: boolean | "helper";
  repo?: string;
  defaultBranch?: string;
  branches?: string[];
  slots?: "no-volume" | "fail" | "fail-later" | "started-elsewhere";
  networks?: "fail";
  network?: string;
  takenSubnets?: string[];
  routes?: string[];
  addrs?: string[];
  routeGet?: "none" | "table" | "until-retry" | "lost-after-rm";
  networkBlock?: string;
  selinux?: "on" | "chcon-fails";
  /** Slot 1's container an earlier launcher left running: the image it runs, GitHub's busy flag, a Runner.Worker in it. */
  heldSlot?: { image: string; busy: boolean; worker?: "always" | "after-delete" | "after-first-top"; refuseDelete?: boolean; deleteLost?: boolean; listFails?: boolean; unregistered?: boolean; inspectDown?: boolean; inspectOtherError?: boolean };
  /** Slot 1's name holds a stopped container at the slot's first look and a running new one after that. */
  takeover?: boolean;
  /** Each runner container runs a job until a signal reaches it. */
  runHold?: boolean;
  /** docker top lists a peer's Runner.Worker before well over 64 KiB of other processes, or fails. */
  topPadding?: boolean;
  topFails?: boolean;
  /** GitHub lists the runners only once a runner container has been started. */
  runnersAfterRun?: boolean;
  /** The repository's runners the fake gh lists; "<host>" in a name stands for this host's short name. */
  runners?: { id: number; name: string; busy: boolean }[];
} = {}) {
  const { tempDir, args, env, logPath, envFile } = prepareRunner(options);
  try {
    const result = spawnSync("bash", args, { encoding: "utf8", timeout: 10_000, env });
    expect(result.error).toBeUndefined();
    return { result, calls: existsSync(logPath) ? readFileSync(logPath, "utf8") : "", envFile };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

type RunnerOptions = NonNullable<Parameters<typeof runRunner>[0]>;

/**
 * A launcher left running, for what only shows while it waits: its stderr and its docker/gh calls
 * are read as they come, and the caller releases what holds it rather than waiting out a timer.
 */
function launchRunner(options: RunnerOptions) {
  const prepared = prepareRunner(options);
  const { tempDir, args, env, logPath } = prepared;
  const stdout = openSync(join(tempDir, "stdout"), "w");
  const stderr = openSync(join(tempDir, "stderr"), "w");
  // its own process group, so stop() reaches the slot loops too, and nothing else
  const child = spawn("bash", args, { env, stdio: ["ignore", stdout, stderr], detached: true });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  const calls = () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
  const stderrText = () => (existsSync(join(tempDir, "stderr")) ? readFileSync(join(tempDir, "stderr"), "utf8") : "");
  const until = async (pattern: RegExp, what: string, source: () => string = calls) => {
    const deadline = Date.now() + LOADED_BOUND_MS;
    while (!pattern.test(source()) && Date.now() < deadline) await Bun.sleep(25);
    if (!pattern.test(source())) throw new Error(`the launcher never ${what}:\ncalls: ${calls()}\nstderr: ${stderrText()}`);
    return source();
  };
  return {
    ...prepared,
    child,
    calls,
    stderr: stderrText,
    until,
    ended: () => Promise.race([exited, Bun.sleep(LOADED_BOUND_MS).then(() => "still running" as const)]),
    async stop() {
      // the whole group: its slot loops outlive a SIGKILL of the launcher alone (no EXIT trap runs) and would
      // poll the fixtures deleted below
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      await exited;
      closeSync(stdout);
      closeSync(stderr);
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

/** The hung stub (120 s) outlasts it, so a launcher that waits for the hang still ends late. */
const LOADED_BOUND_MS = 30_000;
const HUNG_RUN_MS = 3 * LOADED_BOUND_MS;
/** A stop "at once": under the 5 s after which run.sh's timeouts kill what ignored the stop. */
const STOP_AT_ONCE_MS = 4_000;

async function endsWithin(argv: string[], ms: number) {
  const proc = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
  const status = await Promise.race([proc.exited, Bun.sleep(ms).then(() => null)]);
  if (status === null) proc.kill("SIGKILL");
  await proc.exited;
  return status === 0;
}

async function runRunnerUntilHung(options: RunnerOptions & { hang: "fetch" | "ls-remote" | "build" | "image-build" }, signal: NodeJS.Signals | null, endMs = LOADED_BOUND_MS) {
  const { tempDir, args, env, logPath } = prepareRunner(options);
  const child = Bun.spawn(["bash", ...args], { env, stdout: "ignore", stderr: "pipe" });
  // read as it comes: a process left holding stderr must not hold the test past its bound
  const stderrText = new Response(child.stderr).text();
  let release: ReturnType<typeof Bun.spawn> | undefined;
  try {
    if (!await endsWithin(["head", "-c", "1", env.RUNNER_TEST_HUNG!], LOADED_BOUND_MS)) throw new Error("the stub never hung");
    if (!signal) release = Bun.spawn(["sh", "-c", 'echo go > "$0"', env.RUNNER_TEST_TOKEN_GATE!], { stdout: "ignore", stderr: "ignore" });
    if (signal) child.kill(signal);
    const ended = await Promise.race([child.exited, Bun.sleep(endMs).then(() => "still running" as const)]);
    const stuck = spawnSync("pgrep", ["-f", tempDir], { encoding: "utf8" }).stdout.trim();
    return { ended, stderr: await Promise.race([stderrText, Bun.sleep(LOADED_BOUND_MS).then(() => "")]), calls: existsSync(logPath) ? readFileSync(logPath, "utf8") : "", stuck, cacheHome: env.XDG_CACHE_HOME! };
  } finally {
    release?.kill("SIGKILL");
    child.kill("SIGKILL");
    spawnSync("pkill", ["-KILL", "-f", tempDir]);
    await child.exited;
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const fakeNetworks = `held_networks() {
  for file in "$RUNNER_TEST_LOG".network-*; do
    case "$file" in *.network-rm-*) continue ;; esac
    [ -e "$file" ] && printf '%s %s\\n' "\${file##*.network-}" "$(cat "$file")"
  done
  if [ -n "\${RUNNER_TEST_NETWORK:-}" ] && ! ls "$RUNNER_TEST_LOG".network-rm-*-1-net >/dev/null 2>&1; then
    set -- $RUNNER_TEST_NETWORK
    [ -n "\${2:-}" ] && printf 'from-before %s\\n' "$2"
  fi
  return 0
}
# "<first> <last>" of a.b.c.d/n, as numbers
cidr() {
  bits="\${1#*/}" old="$IFS"
  IFS=.
  set -- \${1%/*}
  IFS="$old"
  n=$(( ($1 << 24) + ($2 << 16) + ($3 << 8) + $4 )) size=$(( 1 << (32 - bits) ))
  echo "$(( n - n % size )) $(( n - n % size + size - 1 ))"
}
dotted() { echo "$(( $1 >> 24 & 255 )).$(( $1 >> 16 & 255 )).$(( $1 >> 8 & 255 )).$(( $1 & 255 ))"; }`;

function prepareRunner(options: RunnerOptions) {
  const tempDir = mkdtempSync(join(tmpdir(), "herdr-self-hosted-runner-test-"));
  const binDir = join(tempDir, "bin");
  const logPath = join(tempDir, "commands.log");
  const path = [binDir, process.env.PATH].filter(Boolean).join(delimiter);

  {
    mkdirSync(binDir);
    writeFileSync(join(binDir, "gh"), `#!/bin/sh
printf 'gh %s\\n' "$*" >> "$RUNNER_TEST_LOG"
case " $* " in
  *registration-token*)
    # a refresh set to hang hangs before any runner starts, however soon --cache-wait runs out: the
    # test opens this FIFO once it has seen the hang
    # With RUNNER_TEST_TOKEN_GATES, one FIFO for each request (gate.1, gate.2, ...): a second write to one
    # FIFO could reach it while the first request still holds it open, and be lost.
    if [ -n "\${RUNNER_TEST_TOKEN_GATE:-}" ]; then
      gate="$RUNNER_TEST_TOKEN_GATE"
      [ -z "\${RUNNER_TEST_TOKEN_GATES:-}" ] || gate="$gate.$(grep -c 'registration-token' "$RUNNER_TEST_LOG")"
      read -r go < "$gate"
    fi
    if [ "\${GH_TOKEN_EXIT_CODE:-0}" -ne 0 ]; then
      exit "$GH_TOKEN_EXIT_CODE"
    fi
    printf '%s\\n' mock-token
    ;;
  # the merge queue's entries (run.sh queue_heads_loop), and the repository's runners, through the --jq filter the
  # launcher gives, as gh applies it
  # GitHub refuses to remove a runner it has a job for (RUNNER_TEST_DELETE_REFUSED), with gh's exit status and message.
  # Once it removed the held slot's runner, that runner's listener ends and its container with it, unless a job runs in
  # it (RUNNER_TEST_SLOT_WORKER after-delete), which the test ends itself.
  # RUNNER_TEST_DELETE_LOST: GitHub removes it, but its answer is lost (a 502 from a proxy), and the runner is gone
  *" -X DELETE repos/"*"/actions/runners/"*)
    # the held slot's runner: its container's retiring record must be there before every removal asked
    case "$*" in *"/actions/runners/7")
      [ -e "\${XDG_STATE_HOME:-/nonexistent}/ovis-ci-runner/retiring/cid-held" ] || printf 'gh delete-without-record\n' >> "$RUNNER_TEST_LOG" ;;
    esac
    [ -z "\${RUNNER_TEST_DELETE_REFUSED:-}" ] || { echo 'gh: Bad request - Runner "x" is still running a job (HTTP 422)' >&2; exit 1; }
    [ -z "\${RUNNER_TEST_DELETE_LOST:-}" ] || { echo 'gh: HTTP 502: Bad Gateway (https://api.github.com/repos/owner/repo/actions/runners/7)' >&2; exit 1; }
    case "$*" in *"/actions/runners/7")
      [ "\${RUNNER_TEST_SLOT_WORKER:-}" = after-delete ] || rm -f "\${RUNNER_TEST_SLOT_HELD:-/nonexistent}" ;;
    esac
    ;;
  # one runner by its id: there, unless GitHub removed it (RUNNER_TEST_DELETE_LOST)
  *" repos/"*"/actions/runners/"[0-9]*" --jq .id "*)
    [ -z "\${RUNNER_TEST_DELETE_LOST:-}" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    echo 7 ;;
  *" graphql "*|*"/actions/runners --paginate "*)
    case " $* " in *" graphql "*) json="\${RUNNER_TEST_QUEUE_JSON:-}" ;; *) json="\${RUNNER_TEST_RUNNERS_JSON:-}"; [ -z "\${RUNNER_TEST_RUNNERS_FAIL:-}" ] || exit 1 ;; esac
    # RUNNER_TEST_RUNNERS_AFTER_RUN: the runners register only once a runner container has been started
    if [ -n "\${RUNNER_TEST_RUNNERS_AFTER_RUN:-}" ] && ! grep -Eq '^docker run (--cpuset-cpus [^ ]+ )?(--cgroup-parent [^ ]+ )?--rm -i ' "$RUNNER_TEST_LOG"; then json='{"runners":[]}'; fi
    [ -n "$json" ] || exit 0
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --jq ]; then printf '%s' "$json" | jq -r "$2"; exit; fi
      shift
    done
    ;;
esac
`);
    writeFileSync(join(binDir, "docker"), `#!/bin/sh
${fakeNetworks}
printf 'docker %s\\n' "$(printf '%s' "$*" | tr '\\n' ' ')" >> "$RUNNER_TEST_LOG"
for last; do :; done
case "$1" in
  # the label of the tree the image was built from: the last build's, else the one the test names
  image)
    case "$*" in *org.ovis.runner-tree*)
      tree="$(cat "$RUNNER_TEST_LOG.image-tree" 2>/dev/null || echo "\${RUNNER_TEST_IMAGE_TREE:-}")"
      # an image without the label (the tests that name no tree) is the tag itself, as their calls expect
      case "$*" in *.Id*) if [ -n "$tree" ]; then echo "sha256:image-of-$tree $tree"; else echo "herdr-ci-runner:local"; fi ;; *) echo "$tree" ;; esac ;;
    esac
    exit 0 ;;
  build)
    case "$*" in *org.ovis.runner-tree=*)
      cat > /dev/null
      if [ -n "\${RUNNER_TEST_HANG_IMAGE_BUILD:-}" ]; then
        [ -n "\${RUNNER_TEST_STUBBORN:-}" ] && trap '' TERM
        printf x > "$RUNNER_TEST_HUNG"; exec "$(dirname "$0")/hang-sleep" 120
      fi
      [ "\${RUNNER_TEST_IMAGE_BUILD_EXIT:-0}" = 0 ] || exit "$RUNNER_TEST_IMAGE_BUILD_EXIT"
      tree="\${*#*org.ovis.runner-tree=}"; echo "\${tree%% *}" > "$RUNNER_TEST_LOG.image-tree" ;;
    esac
    exit 0 ;;
  # the check slots: their volume, and the making of their files in the keeper (the launcher's own
  # first, then one before each runner)
  volume) [ "\${RUNNER_TEST_SLOTS:-}" = no-volume ] && exit 1; exit 0 ;;
  exec)
    # docker refuses a container that does not run
    [ -e "$RUNNER_TEST_LOG.keeper" ] || exit 1
    echo made >> "$RUNNER_TEST_LOG.slots"
    case "\${RUNNER_TEST_SLOTS:-}" in fail) exit 1 ;; fail-later) [ "$(wc -l < "$RUNNER_TEST_LOG.slots")" -gt 1 ] && exit 1 ;; esac
    exit 0 ;;
  # a slot's docker network: the one made, on the subnet it was made on, or slot 1's from the start
  # (RUNNER_TEST_NETWORK: its containers and subnet) until it is removed
  network)
    case "$2" in
      inspect)
        if [ -e "$RUNNER_TEST_LOG.network-$last" ]; then printf '0 %s\\n' "$(cat "$RUNNER_TEST_LOG.network-$last")"
        elif [ -n "\${RUNNER_TEST_NETWORK:-}" ] && [ "\${last%-1-net}" != "$last" ] && [ ! -e "$RUNNER_TEST_LOG.network-rm-$last" ]; then printf '%s\\n' "$RUNNER_TEST_NETWORK"
        else exit 1; fi ;;
      rm)
        # docker refuses to remove a network a container is on, and keeps it
        if [ ! -e "$RUNNER_TEST_LOG.network-$last" ] && [ -n "\${RUNNER_TEST_NETWORK:-}" ] && [ "\${last%-1-net}" != "$last" ] && [ ! -e "$RUNNER_TEST_LOG.network-rm-$last" ] && [ "\${RUNNER_TEST_NETWORK%% *}" != 0 ]; then
          echo "Error response from daemon: error while removing network: network $last has active endpoints" >&2; exit 1
        fi
        : > "$RUNNER_TEST_LOG.network-rm-$last"; rm -f "$RUNNER_TEST_LOG.network-$last" ;;
      create)
        [ "\${RUNNER_TEST_NETWORKS:-}" = fail ] && exit 1
        subnet="" prev=""
        for arg; do [ "$prev" = --subnet ] && subnet="$arg"; prev="$arg"; done
        # docker's refusal of a range another network of its overlaps: one it holds, or one the test hides
        set -- $(cidr "$subnet")
        low=$1 high=$2
        if held_networks | { while read -r _ other; do set -- $(cidr "$other"); [ "$1" -le "$high" ] && [ "$low" -le "$2" ] && exit 0; done; exit 1; }; then
          echo "Error response from daemon: invalid pool request: Pool overlaps with other one on this address space" >&2; exit 1
        fi
        case " \${RUNNER_TEST_TAKEN:-} " in *" $subnet "*) echo "Error response from daemon: invalid pool request: Pool overlaps with other one on this address space" >&2; exit 1 ;; esac
        printf '%s\\n' "$subnet" > "$RUNNER_TEST_LOG.network-$last" ;;
    esac
    exit 0 ;;
  container)
    [ "$2" = inspect ] || exit 1
    # the check slots' keeper: running once started. One that another slot's loop is starting holds
    # the name and runs only at the third look.
    case "$last" in *-check-slots)
      [ -e "$RUNNER_TEST_LOG.keeper" ] && { echo true; exit 0; }
      [ -e "$RUNNER_TEST_LOG.keeper-looks" ] || exit 1
      echo look >> "$RUNNER_TEST_LOG.keeper-looks"
      [ "$(wc -l < "$RUNNER_TEST_LOG.keeper-looks")" -ge 3 ] || { echo false; exit 0; }
      : > "$RUNNER_TEST_LOG.keeper"; echo true; exit 0 ;;
    esac
    # docker that does not answer (once RUNNER_TEST_INSPECT_DOWN exists): every look at a container's identity fails
    case "$*" in *"{{.Id}}"*)
      [ -n "\${RUNNER_TEST_INSPECT_DOWN:-}" ] && [ -e "$RUNNER_TEST_INSPECT_DOWN" ] && { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1; } ;;
    esac
    # the id (and state or image) of the slot's container an earlier launcher left (RUNNER_TEST_SLOT_HELD, its image in
    # RUNNER_TEST_SLOT_IMAGE). With RUNNER_TEST_TAKEOVER the slot's name holds a stopped container at the first look of
    # the slot and a running new one at every later look, as when a container takes the name in between.
    case "$*" in *"{{.Id}}"*)
      if [ -n "\${RUNNER_TEST_TAKEOVER:-}" ] && [ "\${last%-1}" != "$last" ]; then
        case "$*" in *"{{.State.Status}}"*)
          [ -e "$RUNNER_TEST_LOG.taken-over" ] && { echo "cid-new running"; exit 0; }
          : > "$RUNNER_TEST_LOG.taken-over"; echo "cid-held exited"; exit 0 ;;
        esac
      fi
      if [ -e "\${RUNNER_TEST_SLOT_HELD:-}" ] && [ "\${last%-1}" != "$last" ]; then
        case "$*" in
          # the file says true while it runs, false once it has exited
          *"{{.State.Status}}"*) if [ "$(cat "$RUNNER_TEST_SLOT_HELD")" = true ]; then echo "cid-held running"; else echo "cid-held exited"; fi; exit 0 ;;
          *"{{.Image}}"*) [ -n "\${RUNNER_TEST_SLOT_IMAGE:-}" ] && { echo "cid-held $RUNNER_TEST_SLOT_IMAGE"; exit 0; } ;;
          *) [ -n "\${RUNNER_TEST_SLOT_IMAGE:-}" ] && { echo cid-held; exit 0; } ;;
        esac
      fi
      # a runner container a test names in RUNNER_TEST_PEERS: running
      case "$*" in *"{{.State.Status}}"*)
        if [ -n "\${RUNNER_TEST_PEERS:-}" ] && [ -f "$RUNNER_TEST_PEERS" ] && awk -F'\t' -v n="$last" '$1 == n { found = 1 } END { exit !found }' "$RUNNER_TEST_PEERS"; then echo "cid-$last running"; exit 0; fi ;;
      esac
      echo "Error: No such object: $last" >&2; exit 1 ;;
    esac
    # a runner container a test names in RUNNER_TEST_PEERS: its environment, as docker prints it
    case "$*" in
      *Config.Env*)
        if [ -n "\${RUNNER_TEST_PEERS:-}" ] && [ -f "$RUNNER_TEST_PEERS" ]; then
          peer="$(awk -F'\t' -v n="$last" '$1 == n { print $2 }' "$RUNNER_TEST_PEERS")"
          repo="$(awk -F'\t' -v n="$last" '$1 == n { print $5 }' "$RUNNER_TEST_PEERS")"
          if [ -n "$peer" ]; then
            printf 'RUNNER_URL=https://github.com/%s\nRUNNER_NAME=%s\nRUNNER_LABELS=%s\n' "\${repo:-owner/repo}" "$last" "$peer"
            exit 0
          fi
        fi ;;
    esac
    # any other look at a runner container a test names in RUNNER_TEST_PEERS: it exists, running
    if [ -n "\${RUNNER_TEST_PEERS:-}" ] && [ -f "$RUNNER_TEST_PEERS" ] && awk -F'\t' -v n="$last" '$1 == n { found = 1 } END { exit !found }' "$RUNNER_TEST_PEERS"; then echo true; exit 0; fi
    # a slot's container an earlier launcher left running, while this file exists
    # (its State.Running is the file's content: true while it runs its job, false once it stopped)
    [ -n "\${RUNNER_TEST_SLOT_HELD:-}" ] && [ -e "$RUNNER_TEST_SLOT_HELD" ] && [ "$last" != cid-held ] && { cat "$RUNNER_TEST_SLOT_HELD"; exit 0; }
    # the held container by its id: there while it runs, unless docker fails the look with a "No such" error about
    # something else (RUNNER_TEST_INSPECT_OTHER_ERROR)
    [ "$last" = cid-held ] && [ -n "\${RUNNER_TEST_INSPECT_OTHER_ERROR:-}" ] && { echo "Error response from daemon: No such network: herdr-ci-x-1-net" >&2; exit 1; }
    [ "$last" = cid-held ] && [ -e "\${RUNNER_TEST_SLOT_HELD:-}" ] && { echo true; exit 0; }
    echo "Error: No such object: $last" >&2; exit 1 ;;
  # this host's runner containers as the offer gate lists them (RUNNER_TEST_PEERS: name, labels,
  # and 1 for one running a job): what docker ps --filter name=... --format {{.Names}} prints
  ps)
    [ -n "\${RUNNER_TEST_PEERS:-}" ] && [ -f "$RUNNER_TEST_PEERS" ] || exit 0
    awk -F'\t' 'NF > 0 { print $1 }' "$RUNNER_TEST_PEERS" ;;
  # a runner container's processes, as ps prints them in it: a job's Runner.Worker line with the
  # seconds it has run (RUNNER_TEST_PEERS: name, labels, 1 for a job, and how many seconds ago it started)
  top)
    # as docker does: ps options without a pid column are refused; with -eo pid,etimes,args, a header and
    # one line per process
    case " $* " in *" -eo "*pid*) ;; *" -eo "*) echo "Error response from daemon: Couldn't find PID field in ps output" >&2; exit 1 ;; esac
    # RUNNER_TEST_TOP_FAILS: docker cannot list the container's processes
    [ -z "\${RUNNER_TEST_TOP_FAILS:-}" ] || { echo "Error response from daemon: Container $2 is restarting, wait until the container is running" >&2; exit 1; }
    printf 'PID                 ELAPSED             COMMAND\n'
    printf '4170136             600                 tini -- /entrypoint.sh\n'
    printf '4173958             600                 /home/runner/actions-runner/bin/Runner.Listener run\n'
    # the slot's container an earlier launcher left running, with a job when RUNNER_TEST_SLOT_WORKER says so: always,
    # or one that shows up only once GitHub removed the runner's registration
    if [ -e "\${RUNNER_TEST_SLOT_HELD:-}" ] && [ "$2" = cid-held ]; then
      case "\${RUNNER_TEST_SLOT_WORKER:-}" in
        always) job=1 ;;
        after-delete) grep -qx 'gh api -X DELETE repos/owner/repo/actions/runners/7' "$RUNNER_TEST_LOG" && job=1 ;;
        # a job that starts right after the first look at the container's processes
        after-first-top) [ "$(grep -cx 'docker top cid-held -eo pid,etimes,args' "$RUNNER_TEST_LOG")" -ge 2 ] && job=1 ;;
      esac
      [ -z "\${job:-}" ] || printf '4181708             60                  /home/runner/actions-runner/bin/Runner.Worker spawnclient 151 154\n'
      exit 0
    fi
    [ -n "\${RUNNER_TEST_PEERS:-}" ] && [ -f "$RUNNER_TEST_PEERS" ] || exit 0
    if [ "$(awk -F'\t' -v n="$2" '$1 == n { print $3 }' "$RUNNER_TEST_PEERS")" = 1 ]; then
      age="$(awk -F'\t' -v n="$2" '$1 == n { print ($4 == "" ? 600 : $4) }' "$RUNNER_TEST_PEERS")"
      printf '4181708             %s                 /home/runner/actions-runner/bin/Runner.Worker spawnclient 151 154\n' "$age"
      # RUNNER_TEST_TOP_PADDING: the job's own processes after it, about 1.6 MB: far more than a pipe's 64 KiB and awk's
      # read buffer together hold, so a reader that stops at the first Runner.Worker line breaks the writer's pipe
      [ -z "\${RUNNER_TEST_TOP_PADDING:-}" ] || awk 'BEGIN { for (i = 0; i < 20000; i++) printf "%-20d%-20d/usr/bin/job-process-%d --with some --arguments of a job\\n", 5000000 + i, 4, i }'
    fi ;;
  # removing slot 1's own container (the launcher's other docker rm calls name the Bun cache build's)
  # removing or stopping slot 1's own container (the launcher's other docker rm calls name the Bun cache build's);
  # a stopped runner container is gone, as with --rm
  rm|stop)
    case "$last" in *-1|cid-held) [ -n "\${RUNNER_TEST_SLOT_HELD:-}" ] && rm -f "$RUNNER_TEST_SLOT_HELD" ;; esac; exit 0 ;;
  run)
    # docker's own refusal of a CPU list the host does not have
    case " $* " in *" --cpuset-cpus 0-500 "*) echo "docker: Requested CPUs are not available" >&2; exit 125 ;; esac
    case " $* " in *" --cgroup-parent missing "*) echo "docker: cgroup-parent for systemd cgroup should be a valid slice" >&2; exit 125 ;; esac
    # the launcher's check of its CPU list, and the check slots' keeper: neither reads a token
    case " $* " in
      *" --entrypoint true "*) exit 0 ;;
      # started-elsewhere: the name is taken by a keeper another slot's loop is starting
      *" -d "*) [ "\${RUNNER_TEST_SLOTS:-}" = started-elsewhere ] && { : > "$RUNNER_TEST_LOG.keeper-looks"; exit 125; }; : > "$RUNNER_TEST_LOG.keeper"; exit 0 ;;
    esac
    all=" $* "
    shift
    name=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --name ]; then
        name="$2"
        shift 2
      elif [ "$1" = -v ] && [ "\${2%:/cache/bun}" != "$2" ]; then
        touch "\${2%:/cache/bun}/package@1.0.0"
        shift 2
      else
        shift
      fi
    done
    # the Bun cache build (it filled the directory mounted at /cache/bun above) reads no token
    case "$name" in *-cache)
      if [ -n "\${RUNNER_TEST_HANG_BUILD:-}" ]; then
        [ -n "\${RUNNER_TEST_STUBBORN:-}" ] && trap '' TERM
        printf x > "$RUNNER_TEST_HUNG"; exec "$(dirname "$0")/hang-sleep" 120
      fi
      exit "\${DOCKER_CACHE_EXIT:-0}" ;;
    esac
    IFS= read -r token || exit 1
    # RUNNER_TEST_RUN_HOLD: the runner runs a job until a signal; the client passes a signal it gets on into the
    # container (docker's default) unless it was started with --sig-proxy=false
    if [ -n "\${RUNNER_TEST_RUN_HOLD:-}" ]; then
      case "$all" in
        *" --sig-proxy=false "*) trap 'exit 143' TERM INT ;;
        *) trap 'printf "docker run proxied a signal into %s\\n" "$name" >> "$RUNNER_TEST_LOG"; exit 143' TERM INT ;;
      esac
      printf 'docker run job running in %s\n' "$name" >> "$RUNNER_TEST_LOG"
      "$(dirname "$0")/hang-sleep" 120 &
      wait "$!"
      exit 0
    fi
    if [ "\${name##*-}" = "\${DOCKER_FAIL_SLOT:-}" ]; then
      exit "\${DOCKER_EXIT_CODE:-42}"
    fi
    exit 0
    ;;
  *) exit 0 ;;
esac
`);
    writeFileSync(join(binDir, "git"), `#!/bin/sh
printf 'git %s\\n' "$*" >> "$RUNNER_TEST_LOG"
dir=""
while :; do
  case "$1" in
    -C) dir="$2"; shift 2 ;;
    -c) shift 2 ;;
    *) break ;;
  esac
done
for last; do :; done
case "$1" in
  init) mkdir -p "$last/objects/pack" ;;
  config)
    shift
    [ "$1" = --add ] && shift
    if [ "$#" -ge 2 ]; then printf '%s\\n' "$2" >> "$dir/config.$1"; else head -n 1 "$dir/config.$1" 2>/dev/null; fi ;;
  fetch)
    if [ -n "\${RUNNER_TEST_HANG_FETCH:-}" ]; then
      if [ "\${RUNNER_TEST_STUBBORN:-}" = helper ]; then
        (trap '' TERM; exec "$(dirname "$0")/hang-sleep" 120) &
      elif [ -n "\${RUNNER_TEST_STUBBORN:-}" ]; then
        trap '' TERM
      fi
      printf x > "$RUNNER_TEST_HUNG"; exec "$(dirname "$0")/hang-sleep" 120
    fi
    exit "\${GIT_FETCH_EXIT:-0}" ;;
  ls-remote)
    [ -z "\${RUNNER_TEST_LSREMOTE_GATE:-}" ] || read -r go < "$RUNNER_TEST_LSREMOTE_GATE"
    if [ -n "\${RUNNER_TEST_HANG_LSREMOTE:-}" ]; then
      [ -n "\${RUNNER_TEST_STUBBORN:-}" ] && trap '' TERM
      printf x > "$RUNNER_TEST_HUNG"; exec "$(dirname "$0")/hang-sleep" 120
    fi
    case "$RUNNER_TEST_DEFAULT_BRANCH" in
      fail) exit 128 ;;
      '') ;;
      *) printf 'ref: refs/heads/%s\\tHEAD\\n' "$RUNNER_TEST_DEFAULT_BRANCH"
         if [ "$RUNNER_TEST_DEFAULT_BRANCH" = main ]; then printf '%s\\tHEAD\\n' ${commitSha}; else printf '%s\\tHEAD\\n' ${otherCommit}; fi ;;
    esac ;;
  archive) printf 'a tar of %s\\n' "$last" ;;
  # a new bare repository's HEAD names refs/heads/main (init.defaultBranch), as with real git
  symbolic-ref)
    if [ "$2" = -q ]; then cat "$dir/head" 2>/dev/null || echo refs/heads/main; else printf '%s\\n' "$last" > "$dir/head"; fi ;;
  rev-parse)
    rev="$last"
    case "$rev" in HEAD*) rev="$(cat "$dir/head" 2>/dev/null || echo refs/heads/main)\${rev#HEAD}" ;; esac
    for branch in $RUNNER_TEST_BRANCHES; do
      if [ "$branch" = main ]; then commit=${commitSha} lock=${lockBlob}; else commit=${otherCommit} lock=${otherLock}; fi
      case "$rev" in
        "refs/heads/$branch"|"refs/heads/$branch^{commit}") echo "$commit"; exit 0 ;;
        "refs/heads/$branch:bun.lock") echo "$lock"; exit 0 ;;
        "$commit^{commit}") echo "$commit"; exit 0 ;;
        "$commit:scripts/self-hosted-runner")
          [ -z "\${RUNNER_TEST_TREE_GATE:-}" ] || read -r go < "$RUNNER_TEST_TREE_GATE"
          [ -n "\${RUNNER_TEST_RUNNER_TREE:-}" ] || exit 1; echo "$RUNNER_TEST_RUNNER_TREE"; exit 0 ;;
      esac
    done
    exit 1 ;;
esac
exit 0
`);
    writeFileSync(join(binDir, "ip"), `#!/bin/sh
${fakeNetworks}
unrouted() { echo "RTNETLINK answers: Network is unreachable" >&2; exit 2; }
# the bridge of each network the fake docker holds: its route and local-table lines, or its address
bridges() {
  held_networks | while read -r name subnet; do
    set -- "$1" $(cidr "$subnet")
    dev="br-$(printf '%s' "$name" | cksum | cut -d' ' -f1)" gw="$(dotted $(( $2 + 1 )))" bc="$(dotted "$3")"
    if [ "$1" = route ]; then
      echo "$subnet dev $dev proto kernel scope link src $gw linkdown"
      echo "local $gw dev $dev table local proto kernel scope host src $gw"
      echo "broadcast $bc dev $dev table local proto kernel scope link src $gw linkdown"
    else
      echo "40: $dev    inet $gw/\${subnet#*/} brd $bc scope global $dev"
    fi
  done
}
case "$*" in
  *"route get"*)
    case "\${RUNNER_TEST_ROUTE_GET:-}" in
      none) unrouted ;;
      table) printf '%s\\n' "1.1.1.1 via 192.168.0.1 dev eth1 table 100 src 192.168.0.10 uid 1000" "    cache"; exit 0 ;;
      # the route comes up once the slot has waited to try again
      until-retry) grep -qx 'sleep 30' "$RUNNER_TEST_LOG" || unrouted ;;
      # the route goes once the launcher has removed a network
      lost-after-rm) grep -q '^docker network rm ' "$RUNNER_TEST_LOG" && unrouted ;;
    esac
    printf '%s\\n' "1.1.1.1 via 192.168.0.1 dev eth0 src 192.168.0.10 uid 1000" "    cache" ;;
  *route*)
    if [ "\${RUNNER_TEST_ROUTE_GET:-}" = table ]; then echo "default via 192.168.0.1 dev eth1 table 100 proto static"; else echo "default via 192.168.0.1 dev eth0 proto dhcp"; fi
    echo "192.168.0.0/24 dev eth0 proto kernel scope link src 192.168.0.10"
    [ -n "\${RUNNER_TEST_ROUTES:-}" ] && printf '%s\\n' "$RUNNER_TEST_ROUTES"
    bridges route ;;
  *addr*) printf '%s\\n' "2: eth0    inet 192.168.0.10/24 brd 192.168.0.255 scope global eth0"
    [ -n "\${RUNNER_TEST_ADDRS:-}" ] && printf '%s\\n' "$RUNNER_TEST_ADDRS"
    bridges addr ;;
esac
exit 0
`);
    chmodSync(join(binDir, "ip"), 0o755);
    const sleep = spawnSync("bash", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(binDir, "sleep"), `#!/bin/sh
if [ "$*" = 2 ]; then printf 'sleep 2\\n' >> "$RUNNER_TEST_LOG"; exit 0; fi
# a slot's first wait before it tries again, when a test asks for it
if [ -n "\${RUNNER_TEST_NO_BACKOFF:-}" ] && [ "$*" = 30 ]; then printf 'sleep 30\\n' >> "$RUNNER_TEST_LOG"; exit 0; fi
exec "${sleep}" "$@"
`);
    chmodSync(join(binDir, "sleep"), 0o755);
    // SELinux is off unless a test turns it on, whatever the host running the tests has
    writeFileSync(join(binDir, "selinuxenabled"), `#!/bin/sh
[ -n "\${RUNNER_TEST_SELINUX:-}" ]
`);
    // as SELinux does, refuses to relabel a file of another user (here: a file named "foreign")
    writeFileSync(join(binDir, "chcon"), `#!/bin/sh
printf 'chcon %s\\n' "$*" >> "$RUNNER_TEST_LOG"
[ "\${RUNNER_TEST_SELINUX:-}" != chcon-fails ] || exit 1
depth=0; [ "$1" = -R ] && depth=99
for arg; do case "$arg" in /*) [ -z "$(find "$arg" -maxdepth "$depth" -name foreign -print -quit)" ] || exit 1 ;; esac; done
`);
    chmodSync(join(binDir, "selinuxenabled"), 0o755);
    chmodSync(join(binDir, "chcon"), 0o755);
    chmodSync(join(binDir, "gh"), 0o755);
    chmodSync(join(binDir, "docker"), 0o755);
    chmodSync(join(binDir, "git"), 0o755);
    copyFileSync(sleep, join(binDir, "hang-sleep"));
    chmodSync(join(binDir, "hang-sleep"), 0o755);
    if (options.hang) spawnSync("mkfifo", [join(tempDir, "hung"), join(tempDir, "token-gate")]);
    const envFile = join(tempDir, "host.env");
    if (options.envFile === "present") writeFileSync(envFile, "# P620\n\nCHECK_HOST_MAX_RUNS=6\nCHECK_HOST_BROWSER_WORKERS=10\n");
    if (options.envFile === "bare") writeFileSync(envFile, "CHECK_HOST_MAX_RUNS=6\nGH_TOKEN\n");
    if (options.envFile === "secret") writeFileSync(envFile, "# P620\nCHECK_HOST_MAX_RUNS=6\nGH_TOKEN=ghp_synthetic_secret\n");
    if (options.envFile === "nul") writeFileSync(envFile, "CHECK_HOST_MAX_RUNS=6\nCHECK_HOST_TEST_SHARDS=6\u0000\n");
    if (options.envFile === "twice") writeFileSync(envFile, "CHECK_HOST_MAX_RUNS=3\nCHECK_HOST_TEST_SHARDS=6\nCHECK_HOST_MAX_RUNS=5\n");
    if (options.envFile === "shards") writeFileSync(envFile, "CHECK_HOST_TEST_SHARDS=6\n");
    if (options.envFile === "offer") writeFileSync(envFile, "CHECK_HOST_OFFER_CPU_PSI=10\nCHECK_HOST_OFFER_MEMORY_PSI=5\n");
    if (options.envFile === "offer-zero") writeFileSync(envFile, "CHECK_HOST_OFFER_CPU_PSI=00\nCHECK_HOST_OFFER_MEMORY_PSI=5\n");
    if (options.envFile === "offer-refused") writeFileSync(envFile, "CHECK_HOST_OFFER_CPU_PSI=10\nCHECK_HOST_OFFER_MEMORY_PSI=5.5\nCHECK_HOST_OFFER_DISK=1\n");
    if (options.grepReadError) {
      writeFileSync(join(binDir, "grep"), "#!/bin/sh\necho 'grep: read error' >&2\nexit 2\n");
      chmodSync(join(binDir, "grep"), 0o755);
    }

    const args = [
      script,
      "--repo",
      options.repo ?? "owner/repo",
      "--once",
      "--count",
      String(options.count ?? 1),
      ...(options.args ?? []),
      ...(options.offer ? ["--offer-when-room"] : []),
      ...(options.envFile ? ["--env-file", envFile] : []),
    ];
    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      PATH: path,
      RUNNER_TEST_LOG: logPath,
      RUNNER_TEST_HUNG: join(tempDir, "hung"),
      ...(options.hang ? { RUNNER_TEST_TOKEN_GATE: join(tempDir, "token-gate") } : {}),
      ...(options.hang === "fetch" ? { RUNNER_TEST_HANG_FETCH: "1" } : {}),
      ...(options.hang === "build" ? { RUNNER_TEST_HANG_BUILD: "1" } : {}),
      ...(options.hang === "image-build" ? { RUNNER_TEST_HANG_IMAGE_BUILD: "1" } : {}),
      ...(options.hang === "ls-remote" ? { RUNNER_TEST_HANG_LSREMOTE: "1" } : {}),
      ...(options.queueJson ? { RUNNER_TEST_QUEUE_JSON: options.queueJson } : {}),
      ...(options.runnerTree ? { RUNNER_TEST_RUNNER_TREE: options.runnerTree } : {}),
      ...(options.imageTree ? { RUNNER_TEST_IMAGE_TREE: options.imageTree } : {}),
      ...(options.imageBuildExitCode === undefined ? {} : { RUNNER_TEST_IMAGE_BUILD_EXIT: String(options.imageBuildExitCode) }),
      ...(options.stubborn ? { RUNNER_TEST_STUBBORN: options.stubborn === "helper" ? "helper" : "1" } : {}),
      ...(options.slots ? { RUNNER_TEST_SLOTS: options.slots } : {}),
      ...(options.networks ? { RUNNER_TEST_NETWORKS: options.networks } : {}),
      ...(options.network ? { RUNNER_TEST_NETWORK: options.network } : {}),
      ...(options.takenSubnets ? { RUNNER_TEST_TAKEN: options.takenSubnets.join(" ") } : {}),
      ...(options.routes ? { RUNNER_TEST_ROUTES: options.routes.join("\n") } : {}),
      ...(options.addrs ? { RUNNER_TEST_ADDRS: options.addrs.join("\n") } : {}),
      ...(options.routeGet ? { RUNNER_TEST_ROUTE_GET: options.routeGet } : {}),
      ...(options.networkBlock !== undefined ? { OVIS_CI_NETWORK_BLOCK: options.networkBlock } : {}),
      // never what the shell running the tests exports: SELinux is off unless a test turns it on
      RUNNER_TEST_SELINUX: options.selinux ?? "",
      RUNNER_TEST_DEFAULT_BRANCH: options.defaultBranch ?? "main",
      RUNNER_TEST_BRANCHES: (options.branches ?? ["main"]).join(" "),
      XDG_CACHE_HOME: options.cacheHome ?? join(tempDir, "cache"),
      XDG_STATE_HOME: options.stateHome ?? join(tempDir, "state"),
      GIT_FETCH_EXIT: String(options.gitFetchExitCode ?? 0),
      DOCKER_CACHE_EXIT: String(options.cacheBuildExitCode ?? 0),
      GH_TOKEN_EXIT_CODE: String(options.ghTokenExitCode ?? 0),
      DOCKER_EXIT_CODE: String(options.dockerExitCode ?? 42),
      DOCKER_FAIL_SLOT: String(options.failedSlot ?? ""),
      ...(options.offer || options.offerPause !== undefined || options.offerPoll !== undefined || options.offerDir !== undefined || options.psi !== undefined
        ? { OVIS_RUNNER_OFFER_DIR: options.offerDir ?? join(tempDir, "offer"), OVIS_RUNNER_OFFER_POLL: options.offerPoll ?? "1", OVIS_RUNNER_OFFER_PAUSE: options.offerPause ?? "0" }
        : {}),
      ...(options.psi === undefined ? {} : { OVIS_RUNNER_PSI_DIR: join(tempDir, "psi") }),
      ...(options.peers === undefined ? {} : { RUNNER_TEST_PEERS: join(tempDir, "peers") }),
    };
    if (options.psi !== undefined && options.psi !== "absent") {
      mkdirSync(join(tempDir, "psi"), { recursive: true });
      const psi = (avg10: string) => `some avg10=${avg10} avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
      for (const resource of ["cpu", "memory"] as const) {
        const value = options.psi[resource];
        if (value !== undefined) writeFileSync(join(tempDir, "psi", resource), psi(value));
      }
    }
    if (options.peers !== undefined) writePeers(join(tempDir, "peers"), options.peers);
    if (options.runners) {
      const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
      env.RUNNER_TEST_RUNNERS_JSON = JSON.stringify({ runners: options.runners.map((runner) => ({ ...runner, name: runner.name.replace("<host>", host) })) });
    }
    if (options.heldSlot) {
      const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
      writeFileSync(join(tempDir, "slot-held"), "true\n");
      env.RUNNER_TEST_SLOT_HELD = join(tempDir, "slot-held");
      env.RUNNER_TEST_SLOT_IMAGE = options.heldSlot.image;
      if (options.heldSlot.worker) env.RUNNER_TEST_SLOT_WORKER = options.heldSlot.worker;
      if (options.heldSlot.refuseDelete) env.RUNNER_TEST_DELETE_REFUSED = "1";
      if (options.heldSlot.listFails) env.RUNNER_TEST_RUNNERS_FAIL = "1";
      env.RUNNER_TEST_RUNNERS_JSON = JSON.stringify({ runners: options.heldSlot.unregistered ? [] : [{ id: 7, name: `herdr-ci-${host}-1`, busy: options.heldSlot.busy }] });
      if (options.heldSlot.inspectDown) env.RUNNER_TEST_INSPECT_DOWN = join(tempDir, "inspect-down");
      if (options.heldSlot.deleteLost) env.RUNNER_TEST_DELETE_LOST = "1";
      if (options.heldSlot.inspectOtherError) env.RUNNER_TEST_INSPECT_OTHER_ERROR = "1";
    }
    if (options.runHold) env.RUNNER_TEST_RUN_HOLD = "1";
    if (options.topPadding) env.RUNNER_TEST_TOP_PADDING = "1";
    if (options.topFails) env.RUNNER_TEST_TOP_FAILS = "1";
    if (options.runnersAfterRun) env.RUNNER_TEST_RUNNERS_AFTER_RUN = "1";
    if (options.takeover) {
      writeFileSync(join(tempDir, "slot-held"), "false\n");
      env.RUNNER_TEST_SLOT_HELD = join(tempDir, "slot-held");
      env.RUNNER_TEST_TAKEOVER = "1";
    }
    if (options.networkBlock === undefined) delete env.OVIS_CI_NETWORK_BLOCK;
    return { tempDir, args, env, logPath, envFile, peers: join(tempDir, "peers") };
  }
}

function writePeers(path: string, peers: Peer[]) {
  writeFileSync(path, peers.map((peer) => `${peer.name}\t${peer.labels}\t${peer.worker ? 1 : 0}\t${peer.age ?? ""}\t${peer.repo ?? "owner/repo"}\n`).join(""));
}

const runnerRun = /^docker run (?:--cpuset-cpus \S+ )?(?:--cgroup-parent \S+ )?--rm -i /;
const commitSha = "1".repeat(40);
const lockBlob = "2".repeat(40);
const otherCommit = "3".repeat(40);
const otherLock = "4".repeat(40);
const cacheBuild = /^docker run --rm --init --name herdr-ci-.+-cache /;

describe.skipIf(process.platform === "win32")("self-hosted runner launcher", () => {
  it("prints its header as --help, and no shell of its own", () => {
    const result = spawnSync("bash", [script, "--help"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("[--offer-when-room]");
    expect(result.stdout).not.toContain("set -euo pipefail");
  });

  it("runs without CPU or memory quotas by default", () => {
    const { result, calls } = runRunner();
    expect(result.status).toBe(0);
    const dockerRun = calls.split("\n").find((call) => runnerRun.test(call));
    expect(dockerRun).toBeDefined();
    expect(dockerRun).not.toContain("--cpus");
    expect(dockerRun).not.toContain("--memory");
    expect(dockerRun).toContain("--shm-size 2g");
  });

  it("puts each runner container's checkout and /tmp in RAM only when asked", () => {
    const tmpfsCalls = (args: string[]) => {
      const { result, calls } = runRunner({ count: 2, args });
      expect(result.status).toBe(0);
      return calls.split("\n").filter((call) => runnerRun.test(call));
    };
    for (const run of tmpfsCalls([])) expect(run).not.toContain("--tmpfs");
    const runs = tmpfsCalls(["--work-tmpfs", "16g"]);
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run).toContain("--tmpfs /w:rw,exec,nosuid,size=16g,uid=1001,gid=1001,mode=0755");
      expect(run).toContain("--tmpfs /tmp:rw,exec,nosuid,size=16g,mode=1777");
    }
    for (const size of ["16", "0g", "16t", "1,uid=0g", "123456g", "g"]) {
      expect(runRunner({ args: ["--work-tmpfs", size] }).result.status).toBe(2);
    }
  });

  it("turns core dumps off in every runner container, so a crash leaves no file in the checkout", () => {
    const { result, calls } = runRunner({ count: 2 });
    expect(result.status).toBe(0);
    const runs = calls.split("\n").filter((call) => runnerRun.test(call));
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run).toContain("--ulimit core=0:1 ");
  });

  it("hands a host env file to every runner container, never to the check slots' keeper", () => {
    const { result, calls, envFile } = runRunner({ count: 2, envFile: "present" });
    expect(result.status).toBe(0);
    const lines = calls.split("\n");
    const runners = lines.filter((call) => runnerRun.test(call));
    expect(runners).toHaveLength(2);
    // before the image: after it, docker would take it as the container's command
    for (const call of runners) expect(call).toContain(`--env-file ${envFile} herdr-ci-runner:local`);
    expect(lines.filter((call) => call.startsWith("docker run -d ")).every((call) => !call.includes("--env-file"))).toBe(true);
    expect(runRunner().calls).not.toContain("--env-file");
  });

  it("mounts the build cache read-only in every runner container, with only its own outbox to write", () => {
    const home = mkdtempSync(join(tmpdir(), "herdr-runner-build-cache-test-"));
    try {
      const stateHome = join(home, "state");
      const { result, calls } = runRunner({ count: 2, stateHome, args: ["--build-cache", join(home, "shm"), "--build-cache-writer", "devswha"] });
      expect(result.status).toBe(0);
      const root = join(home, "shm/owner/repo");
      const outboxes = join(stateHome, "ovis-ci-runner/build-outbox/owner/repo");
      const lines = calls.split("\n");
      const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
      const locks = `herdr-ci-${host}-build-cache-locks`;
      expect(lines).toContain(`docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=16m,mode=1777 ${locks}`);
      const runners = lines.filter((call) => runnerRun.test(call));
      expect(runners).toHaveLength(2);
      for (const call of runners) {
        const name = /--name (\S+)/.exec(call)![1]!;
        expect(call).toContain(`-v ${root}/entries:/build-cache:ro -v ${locks}:/build-cache-locks -v ${outboxes}/${name}:/build-cache-outbox `);
        expect(call).toContain("-e OVIS_BUILD_CACHE_DIR=/build-cache -e OVIS_BUILD_CACHE_LOCKS=/build-cache-locks -e OVIS_BUILD_CACHE_OUTBOX=/build-cache-outbox -e OVIS_BUILD_CACHE_WRITER=devswha ");
        // the cache itself is never mounted writable, nor anything under it
        expect(call).not.toMatch(/entries:\/build-cache(?!:ro)/);
        expect(call).not.toContain(`-v ${root}/used`);
      }
      expect(lines.filter((call) => call.startsWith("docker run -d ")).every((call) => !call.includes("build-cache"))).toBe(true);
      const mode = (path: string) => spawnSync("stat", ["-c", "%a", path], { encoding: "utf8" }).stdout.trim();
      const first = join(outboxes, `herdr-ci-${host}-1`);
      expect([mode(join(root, "entries")), mode(join(root, "used")), mode(first)]).toEqual(["755", "755", "1777"]);
      // what the launcher hands a runner for the cache, not the words: the temp directory's own name may hold them
      expect(runRunner().calls).not.toMatch(/:\/build-cache|OVIS_BUILD_CACHE_|build-cache-locks/);
      mkdirSync(join(first, "junk"), { recursive: true });
      writeFileSync(join(first, "junk/blob"), "x");
      mkdirSync(join(outboxes, ".taken", "left"), { recursive: true });
      const again = runRunner({ stateHome, args: ["--build-cache", join(home, "shm")] });
      expect(again.calls.split("\n").filter((call) => call.includes(`-v ${first}:/outbox `) && call.includes("--user 1001:1001"))).toHaveLength(1);
      expect(again.calls.split("\n").filter((call) => call.includes(`--cap-add DAC_OVERRIDE --user 0:0 -v ${outboxes}/.taken:/taken `)).length).toBeGreaterThanOrEqual(1);
      // an outbox that cannot be emptied (here: one this user may not write) still holds the earlier job's claim:
      // its runner starts without the build cache, so nothing reads that claim as the new job's
      writeFileSync(join(first, `${"a".repeat(64)}.claim`), "7 1\n");
      chmodSync(first, 0o555);
      try {
        const kept = runRunner({ stateHome, args: ["--build-cache", join(home, "shm")] });
        expect(kept.result.stderr).toContain("its build cache outbox could not be emptied: starting it without the build cache");
        const started = kept.calls.split("\n").filter((call) => call.includes(`--name herdr-ci-${host}-1 `));
        expect(started).toHaveLength(1);
        expect(started[0]).not.toMatch(/:\/build-cache|OVIS_BUILD_CACHE_|build-cache-locks/);
      } finally {
        chmodSync(first, 0o1777);
      }
      for (const mb of ["0", "00", "0000"]) expect(runRunner({ args: ["--build-cache", join(home, "shm"), "--build-cache-mb", mb] }).result.status).toBe(2);
      expect(runRunner({ args: ["--build-cache", join(home, "shm"), "--build-cache-writer", "a b"] }).result.status).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("labels the build cache and its outboxes for containers under SELinux, and runs without the cache when it cannot", () => {
    const home = mkdtempSync(join(tmpdir(), "herdr-runner-build-cache-selinux-test-"));
    try {
      const stateHome = join(home, "state");
      const args = ["--build-cache", join(home, "cache")];
      const outboxes = join(stateHome, "ovis-ci-runner/build-outbox/owner/repo");
      const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
      const slot = join(outboxes, `herdr-ci-${host}-1`);
      const runs = (calls: string) => calls.split("\n").filter((call) => runnerRun.test(call));

      const off = runRunner({ stateHome, args });
      expect(off.calls).not.toContain("chcon");
      expect(runs(off.calls)[0]).toContain(":/build-cache:ro ");

      // an earlier job's directory the launcher could not empty, holding a file this user may not relabel
      mkdirSync(join(slot, "left"), { recursive: true });
      writeFileSync(join(slot, "left/foreign"), "x");
      const on = runRunner({ stateHome, args, selinux: "on" });
      expect(on.result.status).toBe(0);
      const lines = on.calls.split("\n");
      const before = (call: string) => lines.indexOf(call) >= 0 && lines.indexOf(call) < lines.findIndex((line) => runnerRun.test(line));
      expect(before(`chcon -R -t container_file_t -l s0 ${join(home, "cache/owner/repo")}`)).toBe(true);
      expect(before(`chcon -t container_file_t -l s0 ${outboxes}`)).toBe(true);
      expect(before(`chcon -t container_file_t -l s0 ${slot}`)).toBe(true);
      expect(on.result.stderr).not.toContain("container_file_t for SELinux");
      expect(runs(on.calls)[0]).toContain(":/build-cache:ro ");

      const refused = runRunner({ stateHome, args, selinux: "chcon-fails" });
      expect(refused.result.status).toBe(0);
      expect(refused.result.stderr).toContain("container_file_t for SELinux: running without it");
      expect(runs(refused.calls)[0]).not.toMatch(/:\/build-cache|OVIS_BUILD_CACHE_/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("pins every container it starts to --cpuset-cpus, and none without it", () => {
    const { result, calls } = runRunner({ count: 2, args: ["--cpuset-cpus", "0-95"] });
    expect(result.status).toBe(0);
    const runs = calls.split("\n").filter((call) => call.startsWith("docker run "));
    expect(runs.filter((call) => call.startsWith("docker run --cpuset-cpus 0-95 -d "))).toHaveLength(1);
    expect(runs.filter((call) => runnerRun.test(call))).toHaveLength(2);
    for (const call of runs) expect(call).toContain("--cpuset-cpus 0-95 ");
    expect(runRunner().calls).not.toContain("--cpuset-cpus");
  });

  it("puts every container it starts under --cgroup-parent, after --cpuset-cpus, and none without it", () => {
    const { result, calls } = runRunner({ count: 2, args: ["--cgroup-parent", "ovis-ci.slice", "--cpuset-cpus", "0-95"] });
    expect(result.status).toBe(0);
    const runs = calls.split("\n").filter((call) => call.startsWith("docker run "));
    expect(runs.filter((call) => runnerRun.test(call))).toHaveLength(2);
    for (const call of runs) expect(call).toContain("--cpuset-cpus 0-95 --cgroup-parent ovis-ci.slice ");
    expect(runRunner().calls).not.toContain("--cgroup-parent");
    const built = runRunner({ args: ["--build", "--cgroup-parent", "ovis-ci.slice"] }).calls.split("\n").filter((call) => call.startsWith("docker build "));
    expect(built).toHaveLength(1);
    expect(built[0]).toStartWith("docker build --cgroup-parent ovis-ci.slice -t ");
    expect(runRunner({ args: ["--build"] }).calls).not.toContain("--cgroup-parent");
  });

  it("refuses a cgroup parent docker cannot use before starting anything", () => {
    const { result, calls } = runRunner({ count: 2, args: ["--cgroup-parent", "missing"] });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--cgroup-parent missing");
    expect(calls).not.toContain("registration-token");
    expect(calls.split("\n").filter((call) => runnerRun.test(call) || call.includes(" -d "))).toEqual([]);
  });

  it("refuses a CPU list docker cannot give before starting anything", () => {
    const { result, calls } = runRunner({ count: 2, args: ["--cpuset-cpus", "0-500"] });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--cpuset-cpus 0-500");
    expect(calls).not.toContain("registration-token");
    expect(calls.split("\n").filter((call) => runnerRun.test(call) || call.includes(" -d "))).toEqual([]);
  });

  it("starts a slot's runner only once the container an earlier launcher left in that slot has ended", async () => {
    const { tempDir, args, env, logPath } = prepareRunner({});
    const held = join(tempDir, "slot-held");
    writeFileSync(held, "true\n");
    const child = Bun.spawn(["bash", ...args], { env: { ...env, RUNNER_TEST_SLOT_HELD: held }, stdout: "ignore", stderr: "ignore" });
    try {
      const calls = () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
      const deadline = Date.now() + LOADED_BOUND_MS;
      while (!/docker container inspect .*herdr-ci-\S+-1/.test(calls()) && Date.now() < deadline) await Bun.sleep(25);
      expect(calls()).toMatch(/docker container inspect .*herdr-ci-\S+-1/);
      expect(calls()).not.toContain("registration-token");
      expect(calls().split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
      expect(calls()).not.toContain("sleep 2");
      rmSync(held);
      expect(await Promise.race([child.exited, Bun.sleep(LOADED_BOUND_MS).then(() => "still running")])).toBe(0);
      const lines = calls().split("\n");
      expect(lines.filter((call) => runnerRun.test(call))).toHaveLength(1);
      // the slot's own looks at the container it waits for (the launcher's look at its stop comes after its runner)
      expect(lines.indexOf("sleep 2")).toBeGreaterThan(lines.findLastIndex((call) => /^docker container inspect -f \{\{\.Id\}\} \{\{\.State\.Status\}\} herdr-ci-\S+-1$/.test(call)));
      expect(lines.indexOf("sleep 2")).toBeLessThan(lines.findIndex((call) => runnerRun.test(call)));
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, HUNG_RUN_MS);

  it("removes a stopped container left in a slot's name, instead of waiting on it forever", () => {
    const { tempDir, args, env, logPath } = prepareRunner({});
    try {
      const held = join(tempDir, "slot-held");
      writeFileSync(held, "false\n");
      const result = spawnSync("bash", args, { encoding: "utf8", timeout: LOADED_BOUND_MS, env: { ...env, RUNNER_TEST_SLOT_HELD: held } });
      expect(result.status).toBe(0);
      const calls = readFileSync(logPath, "utf8").split("\n");
      // by the id it saw stopped, and never forced: never by the slot's name
      expect(calls).toContain("docker rm cid-held");
      expect(calls.some((call) => /^docker rm\b.* herdr-ci-\S+-1$/.test(call))).toBe(false);
      expect(calls.filter((call) => runnerRun.test(call))).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  /**
   * The docker stop, kill and rm calls in a launcher source with a target that call may not name: one line each. Every
   * target is checked, up to a comment, a redirection or the next command, whatever else the line mentions.
   */
  function forbiddenDockerCalls(source: string): string[] {
    // the launcher's helpers (cache build, check slots' keeper, network), and for an unforced rm the container the slot
    // saw exited, by its id; no kill at all
    const allowed: Record<string, string[]> = {
      stop: ['"$CACHE_CONTAINER"', '"$SLOTS"', '"${PREFIX}net"'],
      "rm -f": ['"$CACHE_CONTAINER"', '"$SLOTS"'],
      rm: ['"$SLOTS"', '"${held%% *}"'],
      kill: [],
    };
    const forbidden: string[] = [];
    for (const line of source.split("\n").map((raw) => raw.trim())) {
      if (line.startsWith("#")) continue;
      for (const match of line.matchAll(/\bdocker +(stop|kill|rm)\b(.*)/g)) {
        let call = match[1]!;
        const targets: string[] = [];
        const tokens = match[2]!.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
        for (let index = 0; index < tokens.length; index++) {
          const token = tokens[index]!;
          if (/^(#|\d?>|&|\||;)/.test(token)) break;
          if (["-t", "--time", "-s", "--signal"].includes(token)) index++;
          else if (token === "-f" || token === "--force") call = `${call} -f`;
          else if (!token.startsWith("-")) targets.push(token);
        }
        if (targets.length === 0 || targets.some((target) => !allowed[call]!.includes(target))) forbidden.push(line);
      }
    }
    return forbidden;
  }

  it("stops, kills and force-removes no runner container anywhere: only its helpers (cache build, check slots' keeper, network)", () => {
    expect(forbiddenDockerCalls(readFileSync(script, "utf8"))).toEqual([]);
  });

  it("refuses a docker stop, kill or rm of a runner even on a line that names a helper", () => {
    for (const line of [
      'docker stop "$runner" # check-slots',
      'docker stop -t 30 "$runner" >/dev/null 2>&1 || true # never "$SLOTS"',
      'docker rm -f "$SLOTS" "$runner" >/dev/null 2>&1 || true',
      'docker kill "$CACHE_CONTAINER"',
      'docker rm -f "${held%% *}"',
    ]) expect(forbiddenDockerCalls(`  ${line}\n`)).toEqual([line]);
  });

  it("removes only the stopped container it looked at, never a new one that took the slot's name in between", async () => {
    const launched = launchRunner({ takeover: true });
    try {
      const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
      // the slot's removal, then its next look at the name, which a running container holds now
      const calls = await launched.until(/^docker rm (-f )?(cid-held|herdr-ci-\S+-1)\n[\s\S]*docker container inspect -f \{\{\.Id\}\} \{\{\.State\.Status\}\} herdr-ci-\S+-1\n/m, "removed the stopped container and looked again");
      const lines = calls.split("\n");
      expect(lines).toContain("docker rm cid-held");
      expect(lines.some((call) => /^docker (rm|stop|kill)\b.* (herdr-ci-\S+-1|cid-new)$/.test(call))).toBe(false);
      // it waits for the new one, and starts no runner over it
      expect(lines.filter((call) => runnerRun.test(call))).toEqual([]);
      expect(lines.filter((call) => call === `docker container inspect -f {{.Id}} {{.State.Status}} herdr-ci-${host}-1`).length).toBeGreaterThanOrEqual(2);
    } finally {
      await launched.stop();
    }
  }, HUNG_RUN_MS);

  it("leaves a runner container with a job running when its launcher's whole process group gets SIGTERM", async () => {
    const launched = launchRunner({ args: ["--no-cache"], runHold: true });
    try {
      await launched.until(/^docker run job running in /m, "started a runner that runs a job");
      process.kill(-launched.child.pid!, "SIGTERM");
      expect(await launched.ended()).not.toBe("still running");
      expect(launched.calls()).not.toContain("docker run proxied a signal");
      expect(launched.calls().split("\n").find((call) => runnerRun.test(call))).toContain(" --sig-proxy=false ");
    } finally {
      await launched.stop();
    }
  }, HUNG_RUN_MS);

  it("keeps at its stop the registration of a slot's runner that registered after the stop looked at the slot", () => {
    const { result, calls } = runRunner({ count: 1, args: ["--no-cache"], runnersAfterRun: true, runners: [{ id: 7, name: "herdr-ci-<host>-1", busy: false }] });
    expect(result.status).toBe(0);
    expect(calls.split("\n").filter((call) => call.startsWith("gh api -X DELETE "))).toEqual([]);
  });

  it("removes the registrations of its own slots that hold no container at its start, before any runner of its own, never those of a launcher copy on this host", () => {
    // slots 10 and 12 are not this launcher's at --count 2: one started with a higher count may still run there
    const { result, calls } = runRunner({
      count: 2,
      args: ["--no-cache"],
      runners: [
        { id: 7, name: "herdr-ci-<host>-1", busy: false },
        { id: 8, name: "herdr-ci-<host>-2", busy: false },
        { id: 13, name: "herdr-ci-<host>-10", busy: false },
        { id: 14, name: "herdr-ci-<host>-12", busy: false },
        { id: 9, name: "herdr-ci-<host>-main-1", busy: false },
        { id: 10, name: "herdr-ci-<host>-pr-3", busy: false },
        { id: 11, name: "herdr-ci-<host>-check-slots", busy: false },
        { id: 12, name: "herdr-ci-other-1", busy: false },
      ],
    });
    expect(result.status).toBe(0);
    const lines = calls.split("\n");
    expect(lines.filter((call) => call.startsWith("gh api -X DELETE "))).toEqual([
      "gh api -X DELETE repos/owner/repo/actions/runners/7",
      "gh api -X DELETE repos/owner/repo/actions/runners/8",
    ]);
    expect(lines.findLastIndex((call) => call.startsWith("gh api -X DELETE "))).toBeLessThan(lines.findIndex((call) => runnerRun.test(call)));
  });

  it("refuses a host env file it cannot read before starting anything", () => {
    const { result, calls } = runRunner({ envFile: "missing" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--env-file");
    expect(calls).not.toContain("docker run");
  });

  it("refuses a host env file line that would copy the launcher's own environment into the jobs", () => {
    const { result, calls } = runRunner({ envFile: "bare" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("refused line(s): 2\n");
    expect(calls).not.toContain("docker run");
  });

  it("names a refused line by its number only, never its value", () => {
    const { result, calls } = runRunner({ envFile: "secret" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("refused line(s): 3\n");
    expect(result.stderr).not.toContain("ghp_synthetic_secret");
    expect(result.stderr).not.toContain("GH_TOKEN");
    expect(calls).not.toContain("docker run");
  });

  it("refuses a NUL byte in the host env file and names its line", () => {
    const { result, calls } = runRunner({ envFile: "nul" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("refused line(s): 2\n");
    expect(calls).not.toContain("docker run");
  });

  it("checks a host env file named - as that file, never the launcher's stdin", () => {
    const cwd = mkdtempSync(join(tmpdir(), "herdr-runner-dash-"));
    try {
      writeFileSync(join(cwd, "-"), "GH_TOKEN\n");
      // stubs first on PATH: a launcher that wrongly went on must never reach the real gh or docker
      const bin = join(cwd, "bin");
      mkdirSync(bin);
      for (const tool of ["gh", "docker"]) {
        writeFileSync(join(bin, tool), "#!/bin/sh\nexit 1\n");
        chmodSync(join(bin, tool), 0o755);
      }
      const result = spawnSync("bash", [script, "--repo", "owner/repo", "--once", "--env-file", "-"], {
        cwd, encoding: "utf8", timeout: 10_000, input: "",
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("refused line(s): 1\n");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("refuses to start when it cannot read the host env file to check it", () => {
    const { result, calls } = runRunner({ envFile: "present", grepReadError: true });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("could not read");
    expect(calls).not.toContain("docker run");
  });

  it("propagates a one-shot Docker failure status", () => {
    const { result } = runRunner({ dockerExitCode: 42, failedSlot: 1 });
    expect(result.status).toBe(42);
  });

  it("returns failure when registration-token retrieval fails", () => {
    const { result, calls } = runRunner({ ghTokenExitCode: 1 });
    expect(result.status).toBe(1);
    expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
  });

  it("gives every slot a docker network of its own, on its own /28 of the block, never the host's or another container's, and removes them at its stop", () => {
    const { result, calls } = runRunner({ count: 2 });
    expect(result.status).toBe(0);
    const lines = calls.split("\n");
    const runners = lines.map((call, index) => ({ call, index })).filter(({ call }) => runnerRun.test(call));
    expect(runners).toHaveLength(2);
    const networks = runners.map(({ call, index }) => {
      const network = `${call.match(/--name (\S+)/)![1]!}-net`;
      // its own, and no other: not the host's, not another container's namespace
      expect(call.match(/--network \S+/g)).toEqual([`--network ${network}`]);
      const slot = Number(network.match(/-(\d+)-net$/)![1]);
      const made = lines.indexOf(`docker network create --driver bridge --subnet 10.213.0.${16 * (slot - 1)}/28 ${network}`);
      expect(made).toBeGreaterThanOrEqual(0);
      expect(made).toBeLessThan(index);
      return network;
    });
    expect(new Set(networks).size).toBe(2);
    // the launcher's look at each slot's container at its stop, before it stops what it identified
    const lastStop = Math.max(...lines.map((call, index) => (/^docker container inspect -f \{\{\.Id\}\} herdr-ci-\S+-\d+$/.test(call) ? index : -1)));
    expect(lastStop).toBeGreaterThan(0);
    for (const network of networks) expect(lines.indexOf(`docker network rm ${network}`)).toBeGreaterThan(lastStop);
  });

  const subnetsAsked = (calls: string, slot?: number) => calls.split("\n").flatMap((call) => (slot === undefined || call.endsWith(`-${slot}-net`) ? /^docker network create .*--subnet (\S+) /.exec(call)?.[1] ?? [] : []));
  const networkChanges = (calls: string) => {
    const lines = calls.split("\n");
    const runner = lines.findIndex((call) => runnerRun.test(call));
    expect(runner).toBeGreaterThanOrEqual(0);
    return lines.slice(0, runner).filter((call) => /^docker network (rm|create) /.test(call)).map((call) => call.replace(/ herdr-ci-\S+-net$/, ""));
  };
  const changesBeforeStop = (calls: string) => {
    const lines = calls.split("\n");
    const lastStop = Math.max(...lines.map((call, index) => (/^docker container inspect -f \{\{\.Id\}\} herdr-ci-\S+-\d+$/.test(call) ? index : -1)));
    expect(lastStop).toBeGreaterThan(0);
    return lines.slice(0, lastStop).filter((call) => /^docker network (rm|create) /.test(call));
  };

  async function runUntilToken(options: RunnerOptions, tokens = 1) {
    const { tempDir, args, env, logPath } = prepareRunner({ ...options, args: ["--no-cache", ...(options.args ?? [])] });
    const gate = join(tempDir, "token-gate");
    spawnSync("mkfifo", Array.from({ length: tokens + 1 }, (_, index) => `${gate}.${index + 1}`));
    const child = spawn("bash", args.filter((arg) => arg !== "--once"), { env: { ...env, RUNNER_TEST_TOKEN_GATE: gate, RUNNER_TEST_TOKEN_GATES: "1", RUNNER_TEST_NO_BACKOFF: "1" }, detached: true, stdio: "ignore" });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      const reached = await endsWithin(["sh", "-c", 'i=1; while [ "$i" -le "$1" ]; do echo go > "$0.$i"; i=$((i + 1)); done', gate, String(tokens)], LOADED_BOUND_MS);
      return { reached, calls: readFileSync(logPath, "utf8") };
    } finally {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      await exited;
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  it("puts no slot's network on a range the host routes or has an address in, a VPN's two halves of the internet aside", () => {
    const { result, calls } = runRunner({
      routes: ["0.0.0.0/1 via 10.8.0.1 dev tun0", "128.0.0.0/1 via 10.8.0.1 dev tun0", "10.213.0.0/28 dev br-a proto kernel scope link src 10.213.0.1 linkdown", "unreachable 10.213.0.32/27"],
      addrs: ["9: br-b    inet 10.213.0.20/30 brd 10.213.0.23 scope global br-b"],
    });
    expect(result.status).toBe(0);
    expect(subnetsAsked(calls)).toEqual(["10.213.0.64/28"]);
    expect(calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
  });

  it("counts the host's own address on a point-to-point link, which has no network of its own", () => {
    for (const host of [{ addrs: ["7: tun0    inet 10.213.0.6 peer 10.213.0.5/32 scope global tun0"] }, { routes: ["local 10.213.0.6 dev tun0 table local proto kernel scope host src 10.213.0.6"] }]) {
      const { result, calls } = runRunner(host);
      expect(result.status).toBe(0);
      expect(subnetsAsked(calls)).toEqual(["10.213.0.16/28"]);
    }
  });

  const fourQuarters = ["0.0.0.0/2", "64.0.0.0/2", "128.0.0.0/2", "192.0.0.0/2"].map((route) => `${route} dev tun0 scope link`);

  it("takes a route broader than /8 for a default, not a network, and counts /8 and narrower", () => {
    for (const routes of [["10.0.0.0/7 via 10.8.0.1 dev tun0"], ["0.0.0.0/1 via 10.8.0.1 dev tun0"], fourQuarters]) {
      const { result, calls } = runRunner({ routes });
      expect(result.status).toBe(0);
      expect(subnetsAsked(calls)).toEqual(["10.213.0.0/28"]);
    }
    const lan = runRunner({ routes: [...fourQuarters, "10.213.0.0/28 dev eth1 proto kernel scope link src 10.213.0.2"] });
    expect(lan.result.status).toBe(0);
    expect(subnetsAsked(lan.calls)).toEqual(["10.213.0.16/28"]);
  });

  it("makes no network where a /8 route covers the whole block, and names the variable for another block", () => {
    for (const routes of [["10.0.0.0/8 via 10.8.0.1 dev tun0"], [...fourQuarters, "10.0.0.0/8 via 10.8.0.1 dev tun0"]]) {
      const { result, calls } = runRunner({ routes });
      expect(result.status).toBe(1);
      expect(subnetsAsked(calls)).toEqual([]);
      expect(result.stderr).toMatch(/\[herdr-ci-\S+-1\] .*OVIS_CI_NETWORK_BLOCK.*; retrying in 30s/);
      expect(calls).not.toContain("registration-token");
      const other = runRunner({ routes, networkBlock: "172.16.0.0/16" });
      expect(other.result.status).toBe(0);
      expect(subnetsAsked(other.calls)).toEqual(["172.16.0.0/28"]);
    }
  });

  it("goes on from the block's start for a slot whose own /28 and every one after it are taken", () => {
    const { result, calls } = runRunner({ count: 2, networkBlock: "10.213.0.0/24", network: "0 10.213.0.32/28", routes: ["10.213.0.16/28 dev eth1", "10.213.0.48/28 dev eth1", "10.213.0.64/26 dev eth1", "10.213.0.128/25 dev eth1"] });
    expect(result.status).toBe(0);
    expect(subnetsAsked(calls, 1)).toEqual([]);
    expect(subnetsAsked(calls, 2)).toEqual(["10.213.0.0/28"]);
  });

  it("tries the next range when docker refuses one another of its networks overlaps", () => {
    const { result, calls } = runRunner({ takenSubnets: ["10.213.0.0/28", "10.213.0.16/28"] });
    expect(result.status).toBe(0);
    expect(subnetsAsked(calls)).toEqual(["10.213.0.0/28", "10.213.0.16/28", "10.213.0.32/28"]);
    expect(calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
  });

  it("goes on after sixteen refusals, on its next try, from the range where it stopped", async () => {
    const taken = Array.from({ length: 16 }, (_, index) => `10.213.0.${16 * index}/28`);
    const { reached, calls } = await runUntilToken({ takenSubnets: taken });
    expect(reached).toBe(true);
    const lines = calls.split("\n");
    const retry = lines.indexOf("sleep 30");
    expect(retry).toBeGreaterThanOrEqual(0);
    expect(subnetsAsked(lines.slice(0, retry).join("\n"))).toEqual(taken);
    expect(subnetsAsked(lines.slice(retry).join("\n"))).toEqual(["10.213.1.0/28"]);
  }, HUNG_RUN_MS);

  it("removes and makes no network while the kernel has no route to the internet, by its own answer", async () => {
    // none, as at boot before the LAN is up (an unreachable, prohibit or blackhole route fails the lookup the same way): a network from before the block stays too
    const none = runRunner({ routeGet: "none", network: "0 172.18.0.0/16" });
    expect(none.result.status).toBe(1);
    expect(none.result.stderr).toMatch(/\[herdr-ci-\S+-1\] this host has no default route yet.*; retrying in 30s/);
    expect(changesBeforeStop(none.calls)).toEqual([]);
    expect(none.calls).not.toContain("registration-token");
    const table = runRunner({ routeGet: "table" });
    expect(table.result.status).toBe(0);
    expect(subnetsAsked(table.calls)).toEqual(["10.213.0.0/28"]);
    const lost = runRunner({ routeGet: "lost-after-rm", network: "0 172.18.0.0/16" });
    expect(lost.result.status).toBe(1);
    expect(lost.result.stderr).toMatch(/\[herdr-ci-\S+-1\] this host has no default route yet.*; retrying in 30s/);
    expect(changesBeforeStop(lost.calls).map((call) => call.replace(/ herdr-ci-\S+-net$/, ""))).toEqual(["docker network rm"]);
    const later = await runUntilToken({ routeGet: "until-retry" });
    expect(later.reached).toBe(true);
    const lines = later.calls.split("\n");
    const retry = lines.indexOf("sleep 30");
    expect(retry).toBeGreaterThanOrEqual(0);
    expect(subnetsAsked(lines.slice(0, retry).join("\n"))).toEqual([]);
    expect(subnetsAsked(lines.slice(retry).join("\n"))).toEqual(["10.213.0.0/28"]);
  }, HUNG_RUN_MS);

  it("keeps a slot's network whose only range is a /28 of the block, across the slot's starts, and makes any other again when no container is on it", async () => {
    expect(networkChanges(runRunner({ network: "0 10.213.0.48/28" }).calls)).toEqual([]);
    const twice = await runUntilToken({}, 2);
    expect(twice.reached).toBe(true);
    expect(twice.calls.split("\n").filter((call) => call.includes("registration-token")).length).toBeGreaterThanOrEqual(2);
    expect(subnetsAsked(twice.calls)).toEqual(["10.213.0.0/28"]);
    expect(twice.calls).not.toContain("docker network rm");
    for (const network of [
      "0 172.18.0.0/16",
      "0 10.213.0.0/24",
      "0 10.213.0.48/28 10.213.0.64/28",
      "0",
    ]) {
      const { result, calls } = runRunner({ network });
      expect(result.status).toBe(0);
      expect(networkChanges(calls)).toEqual(["docker network rm", "docker network create --driver bridge --subnet 10.213.0.0/28"]);
      expect(calls.split("\n").find((call) => runnerRun.test(call))).toMatch(/ --network herdr-ci-\S+-1-net /);
    }
  }, HUNG_RUN_MS);

  it("leaves a slot's network it would make again that a container is on, and starts no runner in its slot", () => {
    for (const network of ["1 192.168.0.0/20", "1 10.213.0.0/24", "1"]) {
      const { tempDir, args, env, logPath } = prepareRunner({ network });
      try {
        const result = spawnSync("bash", args, { encoding: "utf8", timeout: 10_000, env });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/\[herdr-ci-\S+-1\] .*herdr-ci-\S+-1-net \(\S.*; retrying in 30s/);
        const calls = readFileSync(logPath, "utf8");
        expect(calls).not.toContain("docker network create");
        // the launcher's stop alone asks docker to remove it, and docker keeps it while a container is on it
        expect(changesBeforeStop(calls)).toEqual([]);
        expect(calls).toMatch(/^docker network rm herdr-ci-\S+-1-net$/m);
        expect(readdirSync(tempDir).filter((file) => file.includes(".network-rm-"))).toEqual([]);
        expect(calls).not.toContain("registration-token");
        expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  });

  it("refuses a block for the runner networks outside 10.0.0.0/8 and 172.16.0.0/16, or that is no network address, before starting anything", () => {
    for (const block of ["192.168.100.0/24", "192.168.0.0/16", "8.8.0.0/16", "100.64.0.0/16", "172.17.0.0/16", "172.30.0.0/24", "172.16.0.0/12", "10.213.0.1/16", "10.213.0.0/28", "10.213.0.0", "010.213.0.0/16"]) {
      const { result, calls } = runRunner({ networkBlock: block });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`OVIS_CI_NETWORK_BLOCK=${block} `);
      expect(calls).toBe("");
    }
    for (const [block, subnet] of [["10.77.0.0/24", "10.77.0.0/28"], ["172.16.0.0/16", "172.16.0.0/28"], ["172.16.5.0/24", "172.16.5.0/28"]]) {
      const { result, calls } = runRunner({ networkBlock: block });
      expect(result.status).toBe(0);
      expect(subnetsAsked(calls)).toEqual([subnet]);
    }
  });

  it("starts no runner, and asks for no token, in a slot whose network cannot be made", () => {
    const { result, calls } = runRunner({ networks: "fail" });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\[herdr-ci-\S+-1\] could not make the docker network herdr-ci-\S+-1-net; retrying in 30s/);
    const tried = subnetsAsked(calls);
    expect(tried.length).toBeGreaterThan(1);
    expect(tried.length).toBeLessThanOrEqual(16);
    expect(new Set(tried).size).toBe(tried.length);
    expect(calls).not.toContain("registration-token");
    expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
  });

  it("keeps check.ts's slots as lock files in a volume every runner mounts, made by a keeper with no network and no capability, and stops it last", () => {
    const { result, calls } = runRunner({ count: 2 });
    expect(result.status).toBe(0);
    const lines = calls.split("\n");
    const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
    const slots = `herdr-ci-${host}-check-slots`;
    // RAM, small, and root's directory: a job cannot remove or replace a file in it
    const volume = lines.indexOf(`docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=1m,mode=0755,uid=0,gid=0 ${slots}`);
    expect(volume).toBeGreaterThanOrEqual(0);
    const keepers = lines.map((call, index) => ({ call, index })).filter(({ call }) => call.startsWith("docker run -d "));
    expect(keepers.map(({ call }) => call)).toEqual([`docker run -d --rm --name ${slots} --network none --security-opt no-new-privileges --cap-drop ALL --user 0:0 -v ${slots}:/check-slots --entrypoint sleep herdr-ci-runner:local infinity`]);
    const removed = lines.indexOf(`docker rm ${slots}`);
    expect(removed).toBeGreaterThan(volume);
    expect(removed).toBeLessThan(keepers[0]!.index);
    // every slot, the admission port, the desk and the tickets: the last slot is the highest port
    const last = Math.max(ticketPorts(DEFAULT_LOCK_PORT, MAX_RUNS_LIMIT, MAX_RUNS_LIMIT).at(-1)!, slotPort(DEFAULT_LOCK_PORT, MAX_RUNS_LIMIT - 1));
    const ports = Array.from({ length: last - DEFAULT_LOCK_PORT + 1 }, (_, index) => DEFAULT_LOCK_PORT + index);
    const made = lines.map((call, index) => ({ call, index })).filter(({ call }) => call.startsWith(`docker exec ${slots} sh -c `));
    for (const { call } of made) {
      // in RAM (docker makes a plain volume on disk for a container that names one that is not there), and root's alone
      expect(call).toContain('cd /check-slots && [ "$(stat -c %u:%a .)" = 0:755 ] && [ "$(stat -f -c %T .)" = tmpfs ] || exit 1');
      expect(call).toContain('for file; do : >> "$file" || exit 1; done; chmod 0666 "$@"');
      expect(call.endsWith(` sh ${ports.join(" ")}`)).toBe(true);
    }
    expect(made).toHaveLength(3);
    expect(made[0]!.index).toBeGreaterThan(keepers[0]!.index);
    expect(made[0]!.index).toBeLessThan(lines.findIndex((call) => call.includes("registration-token")));
    const runners = lines.map((call, index) => ({ call, index })).filter(({ call }) => runnerRun.test(call));
    expect(runners).toHaveLength(2);
    for (const { call } of runners) {
      expect(call).toContain(` -v ${slots}:/check-slots `);
      expect(call).toContain(" -e CHECK_SLOTS_DIR=/check-slots ");
    }
    expect(Math.max(...made.map(({ index }) => index))).toBeLessThan(Math.max(...runners.map(({ index }) => index)));
    const stopped = lines.indexOf(`docker stop -t 5 ${slots}`);
    expect(stopped).toBeGreaterThan(Math.max(...lines.map((call, index) => (/^docker (stop -t 30|network rm) /.test(call) ? index : -1))));
    expect(lines.indexOf(`docker stop -t 5 herdr-ci-${host}-net`)).toBeGreaterThan(stopped);
  });

  it("starts nothing when the check slots cannot be set up, and no runner once their files cannot be made", () => {
    for (const slots of ["no-volume", "fail"] as const) {
      const { result, calls } = runRunner({ count: 2, slots });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("cannot set up the check slots");
      expect(calls).not.toContain("registration-token");
      expect(calls).not.toMatch(/docker network (inspect|create)/);
      expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
      expect(calls.split("\n").filter((call) => call.startsWith("docker run -d "))).toHaveLength(slots === "no-volume" ? 0 : 1);
      expect(calls).toMatch(/docker rm -f herdr-ci-\S+-check-slots\n/);
    }
    const { result, calls } = runRunner({ slots: "fail-later" });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\[herdr-ci-\S+-1\] could not make the check slots in herdr-ci-\S+-check-slots; retrying in 30s/);
    expect(calls).not.toContain("registration-token");
    expect(calls).not.toMatch(/docker network (inspect|create)/);
    expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
  });

  it("makes the check slots' files in the keeper another slot's loop started in the same moment, once it runs", () => {
    // This launcher's own start fails on the name, and the keeper that holds it does not run yet at the first two
    // looks: docker refuses to make the files in it until it does.
    const { result, calls } = runRunner({ slots: "started-elsewhere" });
    expect(result.status).toBe(0);
    const lines = calls.split("\n");
    const looks = lines.map((call, index) => (/^docker container inspect .*-check-slots$/.test(call) ? index : -1)).filter((index) => index >= 0);
    const made = lines.findIndex((call) => call.startsWith("docker exec "));
    expect(looks.filter((index) => index < made)).toHaveLength(4);
    expect(lines.filter((call) => call.startsWith("docker exec "))).toHaveLength(2);
    expect(lines.filter((call) => call.startsWith("docker run -d "))).toHaveLength(1);
    expect(lines.filter((call) => runnerRun.test(call))).toHaveLength(1);
  });

  it("names the host's run limit for a check.ts that takes its slots in the volume, and leaves one from before a limit it stops on", () => {
    const limits = (envFile?: "present" | "twice" | "shards") => {
      const { result, calls } = runRunner(envFile ? { envFile } : {});
      expect(result.status).toBe(0);
      const call = calls.split("\n").find((line) => runnerRun.test(line))!;
      return { call, limit: / -e CHECK_SLOTS_MAX_RUNS=(\S+) /.exec(call)?.[1], sentence: / -e CHECK_HOST_MAX_RUNS=(.+?) (?:-e CHECK_SLOTS_MAX_RUNS=|--env-file |herdr-ci-runner:local$)/.exec(call)?.[1] };
    };
    // the file's CHECK_HOST_MAX_RUNS, the last one as docker itself takes a file's
    expect(limits("present").limit).toBe("6");
    expect(limits("twice").limit).toBe("5");
    expect(limits("shards").call).not.toContain("CHECK_SLOTS_MAX_RUNS");
    expect(limits().call).not.toContain("CHECK_SLOTS_MAX_RUNS");
    for (const { call, sentence } of [limits("present"), limits()]) {
      // on the command line, where it outranks the file's own line
      expect(sentence).toBeDefined();
      expect(sentence).toContain("/check-slots");
      expect(call).toContain(" -e CHECK_SLOTS_DIR=/check-slots ");
      const before: Record<string, string | undefined> = { CHECK_MAX_RUNS: "6", CHECK_HOST_MAX_RUNS: sentence };
      applyHostLimits(before);
      expect(() => maxRuns(before, 32)).toThrow(`not "${sentence}"`);
    }
  });

  it("waits two seconds before every container of a slot, the first after its start included", () => {
    const { result, calls } = runRunner();
    expect(result.status).toBe(0);
    const lines = calls.split("\n");
    const waits = lines.map((call, index) => (call === "sleep 2" ? index : -1)).filter((index) => index >= 0);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(lines.findLastIndex((call) => /^docker container inspect -f \{\{\.Id\}\} \{\{\.State\.Status\}\} herdr-ci-\S+-1$/.test(call)));
    const first = Math.min(
      lines.findLastIndex((call) => call.startsWith("docker exec ")),
      lines.findIndex((call) => call.startsWith("docker network ")),
      lines.findIndex((call) => call.includes("registration-token")),
      lines.findIndex((call) => runnerRun.test(call)),
    );
    expect(first).toBeGreaterThanOrEqual(0);
    expect(waits[0]).toBeLessThan(first);
    const two = runRunner({ count: 2 });
    expect(two.result.status).toBe(0);
    expect(two.calls.split("\n").filter((call) => call === "sleep 2")).toHaveLength(2);
    expect(two.calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(2);
  });

  it("registers the reserved slots with their own labels and every other slot with --labels", () => {
    const labelsBySlot = (args: string[], count = 3) => {
      const { result, calls } = runRunner({ count, args });
      expect(result.status).toBe(0);
      return Object.fromEntries(calls.split("\n").filter((call) => runnerRun.test(call))
        .map((call) => [call.match(/--name herdr-ci-.+-(\d+) /)![1], call.match(/-e RUNNER_LABELS=(\S+) /)![1]]));
    };
    expect(labelsBySlot([])).toEqual({ 1: "self-hosted-ovis", 2: "self-hosted-ovis", 3: "self-hosted-ovis" });
    expect(labelsBySlot(["--reserved", "2"])).toEqual({ 1: "self-hosted-ovis-main", 2: "self-hosted-ovis-main", 3: "self-hosted-ovis" });
    expect(labelsBySlot(["--reserved", "1", "--reserved-labels", "main-only", "--labels", "pr-only"]))
      .toEqual({ 1: "main-only", 2: "pr-only", 3: "pr-only" });
    expect(labelsBySlot(["--reserved", "2"], 2)).toEqual({ 1: "self-hosted-ovis-main", 2: "self-hosted-ovis-main" });
  });

  it("refuses a --reserved it cannot honour before starting anything", () => {
    // 2^64 wraps to 0 in shell arithmetic
    for (const reserved of ["x", "-1", "1.5", "4", "18446744073709551616"]) {
      const { result, calls } = runRunner({ count: 3, args: ["--reserved", reserved] });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("--reserved");
      expect(calls).toBe("");
    }
  });

  describe("the runner image", () => {
    const tree = "a".repeat(40);
    const old = "b".repeat(40);
    const token = (calls: string) => calls.split("\n").some((call) => call.includes("registration-token"));
    const built = (calls: string) => calls.split("\n").filter((call) => call.startsWith("docker build ") && call.includes("org.ovis.runner-tree="));

    it.skipIf(process.platform !== "linux")("is built again from the default branch's scripts/self-hosted-runner when it was built from another tree, before the first runner", () => {
      const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
      try {
        const { result, calls } = runRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: old });
        expect(result.status).toBe(0);
        expect(built(calls)).toEqual([`docker build -q --label org.ovis.runner-tree=${tree} -t herdr-ci-runner:local -`]);
        const lines = calls.split("\n");
        expect(lines.findIndex((call) => call.startsWith("docker build -q --label"))).toBeLessThan(lines.findIndex((call) => runnerRun.test(call)));
        expect(lines).toContain(`git -C ${join(cacheHome, "ovis-ci-runner/owner/repo/git/repo.git")} archive --format=tar ${tree}`);
        expect(token(calls)).toBe(true);
        // the container starts from the image checked, by its id, not from the tag a later build may move
        expect(calls.split("\n").find((call) => runnerRun.test(call))).toEndWith(` sha256:image-of-${tree}`);
      } finally {
        rmSync(cacheHome, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform !== "linux")("starts no runner while its build from the default branch fails, and says why", () => {
      const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
      try {
        const { result, calls } = runRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: old, imageBuildExitCode: 1 });
        expect(result.status).not.toBe(0);
        expect(built(calls)).toHaveLength(1);
        expect(token(calls)).toBe(false);
        expect(calls.split("\n").some((call) => runnerRun.test(call))).toBe(false);
        expect(result.stderr).toContain("the runner image is not built from the default branch's scripts/self-hosted-runner yet");
      } finally {
        rmSync(cacheHome, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform !== "linux")("starts no runner on the fallback's image once a refresh has had GitHub's answer, even with its token in hand", async () => {
      // --cache-wait runs out before GitHub answers, so the fallback lets the slot ask for a token; while that is held, the
      // refresh gets its answer and is held reading the tree: the slot then has a token, a fallback tree and an answer
      const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
      const { tempDir, args, env, logPath } = prepareRunner({ cacheHome, runnerTree: tree, imageTree: old, args: ["--cache-wait", "1"] });
      const gates = { token: join(tempDir, "token-gate"), lsRemote: join(tempDir, "ls-remote-gate"), tree: join(tempDir, "tree-gate") };
      spawnSync("mkfifo", Object.values(gates));
      const child = spawn("bash", args, { env: { ...env, TMPDIR: tempDir, RUNNER_TEST_TOKEN_GATE: gates.token, RUNNER_TEST_LSREMOTE_GATE: gates.lsRemote, RUNNER_TEST_TREE_GATE: gates.tree }, detached: true, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      const until = (condition: string) => endsWithin(["sh", "-c", `until ${condition}; do sleep 0.05; done`], LOADED_BOUND_MS);
      try {
        expect(await until(`grep -q registration-token '${logPath}'`)).toBe(true);
        expect(await endsWithin(["sh", "-c", 'echo go > "$0"', gates.lsRemote], LOADED_BOUND_MS)).toBe(true);
        expect(await until(`ls '${tempDir}'/ovis-ci-runner.*/runner-tree-answered >/dev/null 2>&1 && grep -q ':scripts/self-hosted-runner' '${logPath}'`)).toBe(true);
        expect(await endsWithin(["sh", "-c", 'echo go > "$0"', gates.token], LOADED_BOUND_MS)).toBe(true);
        expect(await Promise.race([exited, Bun.sleep(LOADED_BOUND_MS).then(() => "still running" as const)])).toBe(1);
        expect(readFileSync(logPath, "utf8").split("\n").some((call) => runnerRun.test(call))).toBe(false);
        expect(stderr).toContain("changed while this slot got ready");
      } finally {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
        await exited;
        rmSync(tempDir, { recursive: true, force: true });
        rmSync(cacheHome, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform !== "linux")("is left as it is when it was built from the default branch's tree, or when that tree cannot be read", () => {
      for (const options of [{ runnerTree: tree, imageTree: tree }, {}]) {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        try {
          const { result, calls } = runRunner({ count: 1, cacheHome, ...options });
          expect(result.status).toBe(0);
          expect(built(calls)).toEqual([]);
          expect(token(calls)).toBe(true);
        } finally {
          rmSync(cacheHome, { recursive: true, force: true });
        }
      }
    });

    describe("a runner an earlier launcher left waiting on an image of another tree", () => {
      const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
      // a docker stop, kill or forced removal of the held container, by its id or by the slot's name
      const ended = (lines: string[]) => lines.filter((call) => new RegExp(`^docker (stop|kill|rm -f)\\b.* (cid-held|herdr-ci-${host}-1)$`).test(call));
      const asked = (calls: string) => calls.includes("gh api repos/owner/repo/actions/runners --paginate ");
      // the first one is the swap's; the launcher's own at its end comes after its runner
      const deregistered = "gh api -X DELETE repos/owner/repo/actions/runners/7";
      const slotLook = new RegExp(`docker container inspect -f \\{\\{\\.Id\\}\\} \\{\\{\\.State\\.Status\\}\\} herdr-ci-${host}-1\\n`);

      it.skipIf(process.platform !== "linux")("loses its registration once it is idle, ends on its own, and its slot starts the next runner on the default branch's image", () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        try {
          const { result, calls } = runRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot: { image: `sha256:image-of-${old}`, busy: false } });
          expect(result.status).toBe(0);
          expect(result.stderr).toContain(`herdr-ci-${host}-1 is idle on another image (sha256:image-of-${old})`);
          const lines = calls.split("\n");
          const runner = lines.findIndex((call) => runnerRun.test(call));
          // idle, then GitHub removes the registration (it refuses for a runner with a job), then the listener ends
          expect(lines.indexOf("docker top cid-held -eo pid,etimes,args")).toBeLessThan(lines.indexOf(deregistered));
          expect(lines.indexOf(deregistered)).toBeLessThan(runner);
          expect(ended(lines.slice(0, runner))).toEqual([]);
          expect(calls).not.toMatch(/^docker (stop|kill)\b.* cid-held$/m);
          expect(lines.filter((call) => runnerRun.test(call))).toHaveLength(1);
          expect(lines[runner]).toEndWith(` sha256:image-of-${tree}`);
          expect(calls).not.toContain("/labels");
        } finally {
          rmSync(cacheHome, { recursive: true, force: true });
        }
      });

      it.skipIf(process.platform !== "linux")("is never stopped once its registration is gone and a job runs in it, not even by the launcher's stop, and its slot starts the next runner once it ends", async () => {
        const heldSlot = { image: `sha256:image-of-${old}`, busy: false, worker: "after-delete" } as const;
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const waiting = launchRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot });
        try {
          const calls = await waiting.until(slotLook, "looked at the held slot");
          expect(calls.split("\n").includes(deregistered)).toBe(true);
          expect(waiting.stderr()).toContain("waits for it to end on its own");
          expect(ended(calls.split("\n"))).toEqual([]);
          expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
          // its job ends, and the container with it: the slot starts the next runner, on the new image
          rmSync(waiting.env.RUNNER_TEST_SLOT_HELD!);
          const after = await waiting.until(/^docker run (?:--cpuset-cpus \S+ )?(?:--cgroup-parent \S+ )?--rm -i .*$/m, "started the next runner");
          const lines = after.split("\n");
          expect(ended(lines.slice(0, lines.findIndex((call) => runnerRun.test(call))))).toEqual([]);
          expect(lines.find((call) => runnerRun.test(call))).toEndWith(` sha256:image-of-${tree}`);
        } finally {
          await waiting.stop();
        }
        // the launcher stopped while it waits: its cleanup leaves that container running too
        const stopping = launchRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot });
        try {
          await stopping.until(slotLook, "looked at the held slot");
          stopping.child.kill("SIGTERM");
          expect(await stopping.ended()).not.toBe("still running");
          expect(stopping.calls()).toContain("docker stop -t 5 herdr-ci-");
          expect(ended(stopping.calls().split("\n"))).toEqual([]);
        } finally {
          await stopping.stop();
          rmSync(cacheHome, { recursive: true, force: true });
        }
      }, HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("stays retiring when GitHub's answer to the removal is lost, and the launcher's stop leaves it running", async () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const launched = launchRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot: { image: `sha256:image-of-${old}`, busy: false, deleteLost: true } });
        try {
          await launched.until(slotLook, "looked at the held slot");
          expect(launched.calls().split("\n")).toContain(deregistered);
          expect(launched.stderr()).toContain(`herdr-ci-${host}-1: no clear answer from GitHub to the removal of its registration`);
          launched.child.kill("SIGTERM");
          expect(await launched.ended()).not.toBe("still running");
          expect(launched.calls()).toContain("docker stop -t 5 herdr-ci-");
          expect(ended(launched.calls().split("\n"))).toEqual([]);
        } finally {
          await launched.stop();
          rmSync(cacheHome, { recursive: true, force: true });
        }
      }, HUNG_RUN_MS);

      // the launcher's stop (SIGTERM, cleanup) while the slot waits for its container
      async function stopWhileWaiting(heldSlot: NonNullable<RunnerOptions["heldSlot"]>, image = `sha256:image-of-${old}`) {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const stateHome = mkdtempSync(join(tmpdir(), "herdr-runner-state-"));
        const launched = launchRunner({ count: 1, cacheHome, stateHome, runnerTree: tree, imageTree: tree, heldSlot: { ...heldSlot, image } });
        try {
          await launched.until(slotLook, "looked at the held slot");
          launched.child.kill("SIGTERM");
          expect(await launched.ended()).not.toBe("still running");
          expect(launched.calls()).toContain("docker stop -t 5 herdr-ci-");
          return { calls: launched.calls(), stderr: launched.stderr(), recordKept: existsSync(join(stateHome, "ovis-ci-runner/retiring/cid-held")) };
        } finally {
          await launched.stop();
          rmSync(cacheHome, { recursive: true, force: true });
          rmSync(stateHome, { recursive: true, force: true });
        }
      }

      it.skipIf(process.platform !== "linux")("is left running at the launcher's stop when GitHub refused its removal and a job runs in it", async () => {
        const { calls, stderr } = await stopWhileWaiting({ image: "", busy: false, refuseDelete: true, worker: "after-delete" });
        expect(calls.split("\n")).toContain(deregistered);
        expect(ended(calls.split("\n"))).toEqual([]);
        expect(stderr).toContain(`herdr-ci-${host}-1: GitHub kept its registration (a job of its)`);
      }, HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("is left running, registration and all, at the launcher's stop when GitHub's runners cannot be read", async () => {
        const { calls, stderr } = await stopWhileWaiting({ image: "", busy: false, listFails: true }, `sha256:image-of-${tree}`);
        expect(ended(calls.split("\n"))).toEqual([]);
        expect(calls.split("\n")).not.toContain(deregistered);
        expect(stderr).toContain(`[herdr-ci-${host}-1] its registration could not be read, or it has none yet: leaving it as it is`);
      }, HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("is never stopped at the launcher's stop, even when a job starts after the last look at it: it is retired, its record written before the removal", async () => {
        const { calls, recordKept } = await stopWhileWaiting({ image: "", busy: false, worker: "after-first-top" }, `sha256:image-of-${tree}`);
        const lines = calls.split("\n");
        expect(ended(lines)).toEqual([]);
        expect(lines).toContain(deregistered);
        expect(lines).not.toContain("gh delete-without-record");
        expect(recordKept).toBe(true);
      }, HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("is left running at the launcher's stop when docker cannot say which container holds the slot", async () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const launched = launchRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot: { image: `sha256:image-of-${old}`, busy: false, worker: "after-delete", inspectDown: true } });
        try {
          await launched.until(slotLook, "looked at the held slot");
          expect(launched.calls().split("\n")).toContain(deregistered);
          // from here on every look at a container's identity fails, as with a docker daemon that does not answer
          writeFileSync(launched.env.RUNNER_TEST_INSPECT_DOWN!, "");
          launched.child.kill("SIGTERM");
          expect(await launched.ended()).not.toBe("still running");
          expect(launched.calls()).toContain("docker stop -t 5 herdr-ci-");
          expect(ended(launched.calls().split("\n"))).toEqual([]);
          expect(launched.stderr()).toContain(`[herdr-ci-${host}-1] could not tell which container holds this slot`);
        } finally {
          await launched.stop();
          rmSync(cacheHome, { recursive: true, force: true });
        }
      }, HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("stays retiring across launchers: none of them stops it while its job runs", async () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const stateHome = mkdtempSync(join(tmpdir(), "herdr-runner-state-"));
        try {
          // the first launcher removes its registration; a job starts in it
          for (const heldSlot of [
            { image: `sha256:image-of-${old}`, busy: false, worker: "after-delete" },
            // every later one finds it running that job, with no registration left on GitHub
            { image: `sha256:image-of-${old}`, busy: false, worker: "always", unregistered: true },
            { image: `sha256:image-of-${old}`, busy: false, worker: "always", unregistered: true },
          ] as const) {
            const launched = launchRunner({ count: 1, cacheHome, stateHome, runnerTree: tree, imageTree: tree, heldSlot });
            try {
              await launched.until(slotLook, "looked at the held slot");
              launched.child.kill("SIGTERM");
              expect(await launched.ended()).not.toBe("still running");
              expect(launched.calls()).toContain("docker stop -t 5 herdr-ci-");
              expect(ended(launched.calls().split("\n"))).toEqual([]);
            } finally {
              await launched.stop();
            }
          }
        } finally {
          rmSync(cacheHome, { recursive: true, force: true });
          rmSync(stateHome, { recursive: true, force: true });
        }
      }, 3 * HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("stays retiring when docker's look at it fails with a 'No such' error about something else, and the launcher's stop leaves it running", async () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const stateHome = mkdtempSync(join(tmpdir(), "herdr-runner-state-"));
        const record = join(stateHome, "ovis-ci-runner/retiring/cid-held");
        mkdirSync(join(stateHome, "ovis-ci-runner/retiring"), { recursive: true });
        writeFileSync(record, `${Math.floor(Date.now() / 1000)}\n`);
        const launched = launchRunner({ count: 1, cacheHome, stateHome, runnerTree: tree, imageTree: tree, heldSlot: { image: `sha256:image-of-${old}`, busy: false, worker: "always", unregistered: true, inspectOtherError: true } });
        try {
          // the refresh looked at the recorded container, and its slot then at the slot
          const calls = await launched.until(slotLook, "looked at the held slot");
          expect(calls).toContain("docker container inspect -f {{.State.Status}} cid-held");
          expect(existsSync(record)).toBe(true);
          launched.child.kill("SIGTERM");
          expect(await launched.ended()).not.toBe("still running");
          expect(launched.calls()).toContain("docker stop -t 5 herdr-ci-");
          expect(ended(launched.calls().split("\n"))).toEqual([]);
        } finally {
          await launched.stop();
          rmSync(cacheHome, { recursive: true, force: true });
          rmSync(stateHome, { recursive: true, force: true });
        }
      }, HUNG_RUN_MS);

      it.skipIf(process.platform !== "linux")("is still said to run 30 minutes after its registration went when a later launcher finds it", async () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const stateHome = mkdtempSync(join(tmpdir(), "herdr-runner-state-"));
        // the record an earlier launcher left: when GitHub removed the registration, 31 minutes ago
        mkdirSync(join(stateHome, "ovis-ci-runner/retiring"), { recursive: true });
        writeFileSync(join(stateHome, "ovis-ci-runner/retiring/cid-held"), `${Math.floor(Date.now() / 1000) - 31 * 60}\n`);
        const launched = launchRunner({ count: 1, cacheHome, stateHome, runnerTree: tree, imageTree: tree, heldSlot: { image: `sha256:image-of-${old}`, busy: false, worker: "always", unregistered: true } });
        try {
          await launched.until(new RegExp(`herdr-ci-${host}-1 still runs 31 minutes after GitHub removed its registration`), "warned", launched.stderr);
          expect(ended(launched.calls().split("\n"))).toEqual([]);
        } finally {
          await launched.stop();
          rmSync(cacheHome, { recursive: true, force: true });
          rmSync(stateHome, { recursive: true, force: true });
        }
      }, HUNG_RUN_MS);

      for (const [what, heldSlot, asksToDeregister] of [
        ["GitHub says it is busy", { image: `sha256:image-of-${old}`, busy: true }, false],
        ["a Runner.Worker runs in it", { image: `sha256:image-of-${old}`, busy: false, worker: "always" }, false],
        ["its runners cannot be read", { image: `sha256:image-of-${old}`, busy: false, listFails: true }, false],
        // the race: idle at the look, a job assigned after it; GitHub then refuses to remove the registration
        ["it took a job after it was seen idle", { image: `sha256:image-of-${old}`, busy: false, refuseDelete: true }, true],
      ] as const) {
        it.skipIf(process.platform !== "linux")(`keeps running when ${what}, and its slot starts nothing`, async () => {
          const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
          const launched = launchRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot });
          try {
            // the slot's own look at the container comes after the refresh that would have stopped it
            const calls = await launched.until(slotLook, "looked at the held slot");
            expect(asked(calls)).toBe(true);
            expect(calls.split("\n").includes(deregistered)).toBe(asksToDeregister);
            expect(calls).not.toContain("/labels");
            expect(ended(calls.split("\n"))).toEqual([]);
            expect(calls.split("\n").filter((call) => runnerRun.test(call))).toEqual([]);
          } finally {
            await launched.stop();
            rmSync(cacheHome, { recursive: true, force: true });
          }
        });
      }

      it.skipIf(process.platform !== "linux")("is not looked at when it runs the default branch's image already", async () => {
        const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
        const launched = launchRunner({ count: 1, cacheHome, runnerTree: tree, imageTree: tree, heldSlot: { image: `sha256:image-of-${tree}`, busy: false } });
        try {
          const calls = await launched.until(slotLook, "looked at the held slot");
          expect(calls).toContain(`docker container inspect -f {{.Id}} {{.Image}} herdr-ci-${host}-1`);
          expect(asked(calls)).toBe(false);
          expect(ended(calls.split("\n"))).toEqual([]);
        } finally {
          await launched.stop();
          rmSync(cacheHome, { recursive: true, force: true });
        }
      });
    });
  });

  it.skipIf(process.platform !== "linux")("lists the merge queue's heads up to the first entry from another repository before the first runner", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    let position = 0;
    const entry = (oid: string | null, cross: boolean | null, at?: number) => ({ position: at ?? ++position, headCommit: oid === null ? null : { oid }, pullRequest: { isCrossRepository: cross } });
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((x) => x.repeat(40));
    try {
      for (const [entries, heads] of [
        [[entry(a, false, 1), entry(null, false, 2), entry(c, false, 3), entry(d, true, 4), entry(e, false, 5)], [a, c]],
        // a pull request that does not say where it comes from counts as another repository's
        [[entry(a, false, 1), entry(b, null, 2), entry(c, false, 3)], [a]],
        // by position, whatever order they come in; and only from the first on without a gap or a repeat
        [[entry(c, false, 3), entry(a, false, 1), entry(b, false, 2)], [a, b, c]],
        [[entry(a, false, 1), entry(c, false, 3)], [a]],
        [[entry(b, false, 2), entry(c, false, 3)], []],
        // two entries at one position: which came first is unknown, so the list stops before it, whatever order they came in
        [[entry(a, false, 1), entry(b, false, 1), entry(c, false, 2)], []],
        [[entry(a, false, 1), entry(b, false, 2), entry(c, true, 2), entry(d, false, 3)], [a]],
        [[entry(c, true, 2), entry(b, false, 2), entry(a, false, 1)], [a]],
        [[], []],
      ] as const) {
        const queueJson = JSON.stringify({ data: { repository: { mergeQueue: { entries: { nodes: entries } } } } });
        const { result, calls } = runRunner({ count: 1, cacheHome, queueJson });
        expect(result.status).toBe(0);
        const lines = calls.split("\n");
        expect(lines.findIndex((call) => call.startsWith("gh api graphql "))).toBeLessThan(lines.findIndex((call) => runnerRun.test(call)));
        const [when, ...listed] = readFileSync(join(cacheHome, "ovis-ci-runner/owner/repo/queue-heads"), "utf8").trimEnd().split("\n");
        expect(Math.abs(Number(when) - Date.now() / 1000)).toBeLessThan(60);
        expect(listed.filter(Boolean)).toEqual([...heads]);
      }
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("refreshes the host caches before the first runner and hands them to every runner read-only", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      const { result, calls } = runRunner({ count: 2, cacheHome });
      expect(result.status).toBe(0);
      const lines = calls.split("\n");
      const cacheDir = join(cacheHome, "ovis-ci-runner/owner/repo");
      const mirror = join(cacheDir, "git/repo.git");
      const setup = lines.find((call) => call.includes(" config remote.origin.url "))!.match(/^git -C (\S+) /)![1]!;
      expect(setup).toStartWith(join(cacheDir, "git/.new-"));
      expect(lines).toContain(`git -C ${setup} config remote.origin.url https://github.com/owner/repo.git`);
      // a job reads the mirror's objects in place: git never collects one on its own
      for (const setting of ["gc.pruneExpire never", "gc.auto 0", "maintenance.auto false", "fetch.unpackLimit 1"]) expect(lines).toContain(`git -C ${setup} config ${setting}`);
      expect(existsSync(join(mirror, "objects"))).toBe(true);
      expect(existsSync(setup)).toBe(false);
      expect(lines.filter((call) => call.includes("remote.origin.fetch")).map((call) => call.split(" ").at(-1)))
        .toEqual(["+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"]);
      const fetched = lines.findIndex((call) => call.startsWith(`git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 -C ${mirror} fetch `));
      const runners = lines.map((call, index) => ({ call, index })).filter(({ call }) => runnerRun.test(call));
      expect(runners).toHaveLength(2);
      for (const { call, index } of runners) {
        expect(index).toBeGreaterThan(fetched);
        expect(fetched).toBeGreaterThanOrEqual(0);
        expect(call).toContain(`-v ${cacheDir}:/cache:ro `);
        expect(call).toContain("-e GIT_ALTERNATE_OBJECT_DIRECTORIES=/cache/git/repo.git/objects ");
        // no other mount of the host's: the check slots are a docker volume
        expect(call.match(/-v \S+/g)).toEqual([expect.stringMatching(/^-v herdr-ci-\S+-check-slots:\/check-slots$/), `-v ${cacheDir}:/cache:ro`]);
        expect(call).toContain("--security-opt no-new-privileges --cap-drop ALL --pids-limit 8192 ");
        expect(call).toEndWith(" herdr-ci-runner:local");
      }
      expect(readlinkSync(join(cacheDir, "bun/current"))).toBe(lockBlob);
      expect(readdirSync(join(cacheDir, "bun", lockBlob))).toEqual(["package@1.0.0"]);
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("builds the Bun cache from the default branch's lockfile only, hardened, read-only to it and without package scripts", () => {
    const { result, calls } = runRunner();
    expect(result.status).toBe(0);
    const builds = calls.split("\n").filter((call) => cacheBuild.test(call));
    expect(builds).toHaveLength(1);
    const build = builds[0]!;
    // --init: a PID 1 that passes the deadline's SIGTERM on to the build
    expect(build).toMatch(/^docker run --rm --init --name /);
    expect(build).toContain("--security-opt no-new-privileges --cap-drop ALL --pids-limit 8192 ");
    expect(build).toContain(`-e COMMIT=${commitSha} `);
    expect(build).toMatch(/-v \S+\/git\/repo\.git:\/cache\/git\/repo\.git:ro /);
    expect(build).toContain("bun install --frozen-lockfile --ignore-scripts");
    expect(build).not.toContain("--network");
    expect(build).not.toContain("docker.sock");
  });

  it.skipIf(process.platform !== "linux")("mounts no cache and touches no mirror with --no-cache", () => {
    const { result, calls } = runRunner({ args: ["--no-cache"] });
    expect(result.status).toBe(0);
    expect(calls).not.toContain("git ");
    expect(calls).not.toContain("/cache");
    expect(calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
  });

  it.skipIf(process.platform !== "linux")("still starts the runners when a refresh or a build fails, builds nothing after a failed refresh, and retries a failed build only after 30 minutes", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      const unfetched = runRunner({ cacheHome, gitFetchExitCode: 1 });
      expect(unfetched.result.status).toBe(0);
      expect(unfetched.result.stderr).toContain("[cache] could not refresh the git mirror");
      expect(unfetched.calls.split("\n").filter((call) => cacheBuild.test(call))).toEqual([]);
      expect(unfetched.calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
      const first = runRunner({ cacheHome, cacheBuildExitCode: 1 });
      expect(first.result.status).toBe(0);
      expect(first.result.stderr).toContain("[cache] could not build the Bun cache");
      expect(first.calls.split("\n").filter((call) => cacheBuild.test(call))).toHaveLength(1);
      expect(first.calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
      const bun = join(cacheHome, "ovis-ci-runner/owner/repo/bun");
      expect(readdirSync(bun)).toEqual([`.failed-${lockBlob}`]);
      const again = runRunner({ cacheHome });
      expect(again.result.status).toBe(0);
      expect(again.calls.split("\n").filter((call) => cacheBuild.test(call))).toEqual([]);
      const past = new Date(Date.now() - 31 * 60_000);
      utimesSync(join(bun, `.failed-${lockBlob}`), past, past);
      const later = runRunner({ cacheHome });
      expect(later.calls.split("\n").filter((call) => cacheBuild.test(call))).toHaveLength(1);
      expect(readdirSync(bun).sort()).toEqual([lockBlob, "current"]);
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("waits 30 minutes after a crashed Bun cache build as after any other failure", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      // the OOM killer or the pids limit ends the build with 137, a crash with 139
      for (const status of [137, 139]) {
        rmSync(join(cacheHome, "ovis-ci-runner"), { recursive: true, force: true });
        const { result } = runRunner({ cacheHome, cacheBuildExitCode: status });
        expect(result.status).toBe(0);
        expect(readdirSync(join(cacheHome, "ovis-ci-runner/owner/repo/bun"))).toEqual([`.failed-${lockBlob}`]);
      }
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("starts the runners after --cache-wait when the first refresh hangs, and leaves nothing of it running", async () => {
    for (const hang of ["fetch", "build"] as const) {
      const { ended, stderr, calls, stuck } = await runRunnerUntilHung({ hang, args: ["--cache-wait", "1"] }, null);
      expect(ended).toBe(0);
      expect(stderr).toContain("[cache] the caches are not ready after 1s");
      expect(calls).toContain("registration-token");
      expect(calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
      expect(stuck).toBe("");
    }
  }, 2 * HUNG_RUN_MS);

  it.skipIf(process.platform !== "linux")("stops at once on SIGTERM during the first refresh, and records no failure for a build it stopped", async () => {
    for (const hang of ["fetch", "build"] as const) {
      const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
      try {
        const { ended, calls, stuck } = await runRunnerUntilHung({ hang, cacheHome }, "SIGTERM", STOP_AT_ONCE_MS);
        expect(ended).toBe(143);
        expect(calls).not.toContain("registration-token");
        expect(stuck).toBe("");
        if (hang === "build") expect(readdirSync(join(cacheHome, "ovis-ci-runner/owner/repo/bun")).filter((name) => name.startsWith(".failed-"))).toEqual([]);
      } finally {
        rmSync(cacheHome, { recursive: true, force: true });
      }
    }
  }, 2 * HUNG_RUN_MS);

  it.skipIf(process.platform !== "linux")("keeps each repository's caches apart, and sets up again a mirror of anything else", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      const first = runRunner({ cacheHome });
      const second = runRunner({ cacheHome, repo: "other/repo" });
      expect(first.result.status).toBe(0);
      expect(second.result.status).toBe(0);
      const mount = (calls: string) => calls.split("\n").find((call) => runnerRun.test(call))!.match(/-v (\S+):\/cache:ro/)![1];
      expect(mount(first.calls)).toBe(join(cacheHome, "ovis-ci-runner/owner/repo"));
      expect(mount(second.calls)).toBe(join(cacheHome, "ovis-ci-runner/other/repo"));
      expect(second.calls).toContain("config remote.origin.url https://github.com/other/repo.git");
      // a mirror whose origin is another repository's is not reused
      const mirror = join(cacheHome, "ovis-ci-runner/owner/repo/git/repo.git");
      writeFileSync(join(mirror, "config.remote.origin.url"), "https://github.com/someone/else.git\n");
      const again = runRunner({ cacheHome });
      expect(again.result.stderr).toContain("does not mirror https://github.com/owner/repo.git");
      expect(readFileSync(join(mirror, "config.remote.origin.url"), "utf8")).toBe("https://github.com/owner/repo.git\n");
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("builds the Bun cache from the branch GitHub names as the default, not the mirror's initial HEAD", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      const { result, calls } = runRunner({ cacheHome, defaultBranch: "stable", branches: ["main", "stable"] });
      expect(result.status).toBe(0);
      expect(calls.split("\n").find((call) => cacheBuild.test(call))).toContain(`-e COMMIT=${otherCommit} `);
      expect(readlinkSync(join(cacheHome, "ovis-ci-runner/owner/repo/bun/current"))).toBe(otherLock);
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("builds no Bun cache when GitHub names no default branch the mirror holds", () => {
    for (const github of [{ defaultBranch: "fail" }, { defaultBranch: "" }, { defaultBranch: "stable", branches: ["main"] }]) {
      const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
      try {
        const { result, calls } = runRunner({ cacheHome, ...github });
        expect(result.status).toBe(0);
        expect(result.stderr).toContain("[cache] could not refresh the git mirror");
        expect(calls.split("\n").filter((call) => cacheBuild.test(call))).toEqual([]);
        expect(existsSync(join(cacheHome, "ovis-ci-runner/owner/repo/bun/current"))).toBe(false);
        expect(calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
      } finally {
        rmSync(cacheHome, { recursive: true, force: true });
      }
    }
  });

  it.skipIf(process.platform !== "linux")("outlives no git or Bun cache build that ignores SIGTERM, and removes the build container last", async () => {
    for (const [hang, stubborn] of [["fetch", true], ["fetch", "helper"], ["ls-remote", true], ["build", true], ["image-build", true]] as const) {
      const tree = hang === "image-build" ? { runnerTree: "a".repeat(40), imageTree: "b".repeat(40) } : {};
      const { ended, calls, stuck } = await runRunnerUntilHung({ hang, stubborn, ...tree }, "SIGTERM");
      expect(ended).toBe(143);
      expect(stuck).toBe("");
      if (hang === "build") {
        const cacheCalls = calls.split("\n").filter((call) => /^docker \S+ .*herdr-ci-.+-cache\b/.test(call));
        expect(cacheCalls.at(-1)).toMatch(/^docker rm -f herdr-ci-.+-cache$/);
      }
    }
  }, 5 * HUNG_RUN_MS);

  it.skipIf(process.platform !== "linux")("starts the runners without caches when the cache directory or the repository name cannot hold them", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      writeFileSync(join(cacheHome, "ovis-ci-runner"), "not a directory");
      for (const run of [runRunner({ cacheHome }), runRunner({ repo: "owner/../escape" })]) {
        expect(run.result.status).toBe(0);
        expect(run.result.stderr).toContain("[cache]");
        expect(run.calls).not.toContain("/cache:ro");
        expect(run.calls.split("\n").filter((call) => runnerRun.test(call))).toHaveLength(1);
      }
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("keeps a replaced Bun cache for an hour after it was replaced, then removes it", () => {
    const cacheHome = mkdtempSync(join(tmpdir(), "herdr-runner-cache-"));
    try {
      const bun = join(cacheHome, "ovis-ci-runner/owner/repo/bun");
      const hoursAgo = new Date(Date.now() - 2 * 3_600_000);
      for (const version of ["replaced-earlier", "replaced-now"]) {
        mkdirSync(join(bun, version), { recursive: true });
        utimesSync(join(bun, version), hoursAgo, hoursAgo);
      }
      spawnSync("ln", ["-s", "replaced-now", join(bun, "current")]);
      const { result } = runRunner({ cacheHome });
      expect(result.status).toBe(0);
      expect(readlinkSync(join(bun, "current"))).toBe(lockBlob);
      expect(readdirSync(bun).sort()).toEqual([lockBlob, "current", "replaced-now"]);
    } finally {
      rmSync(cacheHome, { recursive: true, force: true });
    }
  });

  describe("the offer gate", () => {
    const host = spawnSync("hostname", ["-s"], { encoding: "utf8" }).stdout.trim();
    const runnerRuns = (calls: string) => calls.split("\n").filter((call) => runnerRun.test(call));
    const peer = (slot: number, labels = "self-hosted-ovis", worker = false, age?: number) => ({ name: `herdr-ci-${host}-${slot}`, labels, worker, age });
    /** A pool as the gate names it: the runner's repository URL and its labels. */
    const pool = (labels: string, repo = "owner/repo") => `https://github.com/${repo} ${labels}`;

    it("starts every slot at once without --offer-when-room, whatever this host runs and how loaded it is", () => {
      const { result, calls } = runRunner({ count: 2, psi: { cpu: "99.00", memory: "99.00" }, peers: [peer(9)] });
      expect(result.status).toBe(0);
      expect(runnerRuns(calls)).toHaveLength(2);
      expect(calls).not.toContain("docker top");
      expect(result.stderr).not.toContain("waiting for room");
    });

    it("holds a slot while a runner of its own pool on this host is idle, and starts it once that is offered a job", async () => {
      // pr-9 is another launcher copy's runner on this host: every launcher copy's runners count
      const copy = (worker = false) => ({ ...peer(9, "self-hosted-ovis", worker), name: `herdr-ci-${host}-pr-9` });
      const runner = launchRunner({ count: 1, offer: true, offerPause: undefined, peers: [copy()] });
      try {
        await runner.until(/waiting for room on this host: the runner herdr-ci-\S+-pr-9 of this pool is idle/, "saw the idle runner", runner.stderr);
        expect(runner.stderr()).toContain(`[herdr-ci-${host}-1] waiting for room on this host`);
        expect(runner.calls()).not.toContain("registration-token");
        expect(runnerRuns(runner.calls())).toEqual([]);
        // the idle runner takes a job: no runner of this pool is idle any more
        writePeers(runner.peers, [copy(true)]);
        expect(await runner.ended()).toBe(0);
        expect(runnerRuns(runner.calls())).toHaveLength(1);
        expect(runner.stderr()).toContain(`[herdr-ci-${host}-1] there is room on this host: starting a runner`);
        expect(runner.calls()).toContain("docker top herdr-ci-");
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("ignores an idle runner of another pool, and the check slots' keeper", () => {
      const { result, calls } = runRunner({ count: 1, offer: true, peers: [peer(9, "self-hosted-ovis-main"), { name: `herdr-ci-${host}-check-slots`, labels: "" }] });
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain("waiting for room");
      expect(runnerRuns(calls)).toHaveLength(1);
    });

    it("ignores an idle runner of another repository with the same labels: it never takes this repository's jobs", () => {
      const { result, calls } = runRunner({ count: 1, offer: true, peers: [{ ...peer(9), name: `herdr-ci-${host}-appb-9`, repo: "owner/app" }] });
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain("waiting for room");
      expect(runnerRuns(calls)).toHaveLength(1);
    });

    it("holds a slot while a job started on this host less than 30 s ago, whatever pool it belongs to", async () => {
      // a runner of the other pool has just taken a job: its pressure shows up late, so the offer waits
      const runner = launchRunner({ count: 1, offer: true, offerPause: "30", peers: [peer(9, "self-hosted-ovis-main", true, 5)] });
      try {
        await runner.until(/waiting for room on this host: a job started on this host \d+s ago, less than 30s/, "saw the young job", runner.stderr);
        expect(runner.calls()).not.toContain("registration-token");
        writePeers(runner.peers, [peer(9, "self-hosted-ovis-main", true, 3600)]);
        expect(await runner.ended()).toBe(0);
        expect(runnerRuns(runner.calls())).toHaveLength(1);
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("holds a slot for a young job also when the container's process list is longer than a pipe holds", async () => {
      const runner = launchRunner({ count: 1, offer: true, offerPause: "30", topPadding: true, peers: [peer(9, "self-hosted-ovis-main", true, 5)] });
      try {
        await runner.until(/waiting for room on this host: a job started on this host \d+s ago, less than 30s/, "saw the young job", runner.stderr);
        expect(runnerRuns(runner.calls())).toEqual([]);
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("holds a slot while a container's processes cannot be read: it may run a job", async () => {
      const runner = launchRunner({ count: 1, offer: true, offerPause: "30", topFails: true, peers: [peer(9, "self-hosted-ovis-main")] });
      try {
        await runner.until(/waiting for room on this host: the processes of herdr-ci-\S+-9 cannot be read, so it may run a job/, "held for the unreadable container", runner.stderr);
        expect(runner.calls()).not.toContain("registration-token");
        expect(runnerRuns(runner.calls())).toEqual([]);
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("holds a slot while this host's CPU or memory pressure is over its threshold, and starts it when both are under", async () => {
      const runner = launchRunner({
        count: 1, offer: true, offerPause: undefined, envFile: "offer",
        psi: { cpu: "50.00", memory: "1.00" },
      });
      try {
        await runner.until(/waiting for room on this host: CPU pressure is 50\.00% \(this host's limit is under 10%\)/, "saw the CPU pressure", runner.stderr);
        expect(runner.calls()).not.toContain("registration-token");
        writeFileSync(join(runner.tempDir, "psi", "cpu"), "some avg10=9.99 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
        writeFileSync(join(runner.tempDir, "psi", "memory"), "some avg10=4.99 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
        expect(await runner.ended()).toBe(0);
        expect(runnerRuns(runner.calls())).toHaveLength(1);
        // the memory threshold is the other half: over it, the slot waits again for that reason
        const memory = launchRunner({ count: 1, offer: true, offerPause: undefined, envFile: "offer", psi: { cpu: "0.00", memory: "5.01" } });
        try {
          await memory.until(/waiting for room on this host: memory pressure is 5\.01% \(this host's limit is under 5%\)/, "saw the memory pressure", memory.stderr);
          expect(memory.calls()).not.toContain("registration-token");
        } finally {
          await memory.stop();
        }
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("holds a slot for 30 s after this host started a runner container, and starts it once that is over", async () => {
      const offerDir = mkdtempSync(join(tmpdir(), "herdr-runner-offer-state-"));
      try {
        const stamp = join(offerDir, `offer-${host}.started`);
        // a start in the future (a clock that went back) counts as now, so the hold lasts however slow this run is
        writeFileSync(stamp, `${Math.floor(Date.now() / 1000) + 3600}\n`);
        const runner = launchRunner({ count: 1, offer: true, offerPause: "30", offerDir });
        try {
          await runner.until(/waiting for room on this host: this host started a runner \d+s ago, less than 30s/, "saw the recent start", runner.stderr);
          expect(runner.calls()).not.toContain("registration-token");
          writeFileSync(stamp, `${Math.floor(Date.now() / 1000) - 3600}\n`);
          expect(await runner.ended()).toBe(0);
          expect(runnerRuns(runner.calls())).toHaveLength(1);
        } finally {
          await runner.stop();
        }
      } finally {
        rmSync(offerDir, { recursive: true, force: true });
      }
    }, HUNG_RUN_MS);

    it("holds a slot while another slot of its pool has claimed room and not started its container yet", async () => {
      const offerDir = mkdtempSync(join(tmpdir(), "herdr-runner-offer-state-"));
      try {
        const claim = join(offerDir, `offer-${host}.claim.herdr-ci-${host}-pr-7`);
        writeFileSync(claim, `${pool("self-hosted-ovis")}\n`);
        writeFileSync(join(offerDir, `offer-${host}.claim.herdr-ci-${host}-pr-8`), `${pool("self-hosted-ovis-main")}\n`);
        writeFileSync(join(offerDir, `offer-${host}.claim.herdr-ci-${host}-pr-6`), `${pool("self-hosted-ovis", "owner/app")}\n`);
        const stale = join(offerDir, `offer-${host}.claim.herdr-ci-${host}-pr-9`);
        writeFileSync(stale, `${pool("self-hosted-ovis")}\n`);
        utimesSync(stale, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
        const runner = launchRunner({ count: 1, offer: true, offerPause: undefined, offerDir, peers: [] });
        try {
          await runner.until(/waiting for room on this host: the slot herdr-ci-\S+-pr-7 of this pool is starting its runner/, "saw the claim", runner.stderr);
          expect(runner.calls()).not.toContain("registration-token");
          // pr-7's container shows up: its claim goes, and the slot no longer waits for it
          writePeers(runner.peers, [{ ...peer(7, "self-hosted-ovis", true), name: `herdr-ci-${host}-pr-7` }]);
          expect(await runner.ended()).toBe(0);
          expect(existsSync(claim)).toBe(false);
          expect(existsSync(stale)).toBe(false);
          expect(runnerRuns(runner.calls())).toHaveLength(1);
          expect(existsSync(join(offerDir, `offer-${host}.claim.herdr-ci-${host}-1`))).toBe(false);
        } finally {
          await runner.stop();
        }
      } finally {
        rmSync(offerDir, { recursive: true, force: true });
      }
    }, HUNG_RUN_MS);

    it("does not start a runner while the gate cannot write its state", async () => {
      const offerDir = mkdtempSync(join(tmpdir(), "herdr-runner-offer-state-"));
      try {
        writeFileSync(join(offerDir, `offer-${host}.lock`), "");
        chmodSync(offerDir, 0o555);
        const runner = launchRunner({ count: 1, offer: true, offerPause: undefined, offerDir, peers: [] });
        try {
          await runner.until(/waiting for room on this host: the gate cannot write its state/, "saw the write fail", runner.stderr);
          expect(runner.calls()).not.toContain("registration-token");
          chmodSync(offerDir, 0o755);
          expect(await runner.ended()).toBe(0);
          expect(runnerRuns(runner.calls())).toHaveLength(1);
        } finally {
          await runner.stop();
        }
      } finally {
        chmodSync(offerDir, 0o755);
        rmSync(offerDir, { recursive: true, force: true });
      }
    }, HUNG_RUN_MS);

    it("refuses a pressure threshold of 0, under which no pressure ever is", () => {
      const { result, calls } = runRunner({ count: 1, offer: true, envFile: "offer-zero" });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("CHECK_HOST_OFFER_CPU_PSI must be 1 or more");
      expect(calls).not.toContain("registration-token");
    });

    it("starts a reserved slot at once, with the gate on and an idle runner of the pull request pool waiting", async () => {
      const runner = launchRunner({ count: 2, args: ["--reserved", "1"], offer: true, offerPause: undefined, peers: [peer(9)] });
      try {
        await runner.until(/\[herdr-ci-\S+-2\] waiting for room on this host/, "saw the pull request slot wait", runner.stderr);
        // the reserved slot is not gated: it starts while the other waits
        await runner.until(/--name herdr-ci-\S+-1 /, "started the reserved slot", runner.calls);
        const started = runnerRuns(runner.calls());
        expect(started).toHaveLength(1);
        expect(started[0]).toContain(`--name herdr-ci-${host}-1 `);
        expect(started[0]).toContain("-e RUNNER_LABELS=self-hosted-ovis-main ");
        expect(runner.stderr()).not.toContain(`[herdr-ci-${host}-1] waiting for room`);
        writePeers(runner.peers, []);
        expect(await runner.ended()).toBe(0);
        expect(runnerRuns(runner.calls())).toHaveLength(2);
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("fetches a slot's registration token only after the gate passes", async () => {
      const runner = launchRunner({ count: 1, offer: true, offerPause: undefined, peers: [peer(9)] });
      try {
        await runner.until(/waiting for room on this host/, "saw the gate hold the slot", runner.stderr);
        expect(runner.calls()).not.toContain("registration-token");
        expect(runner.calls()).not.toMatch(/docker network (create|inspect)/);
        writePeers(runner.peers, []);
        expect(await runner.ended()).toBe(0);
        const lines = runner.calls().split("\n");
        expect(lines.filter((call) => call.includes("registration-token"))).toHaveLength(1);
        expect(lines.indexOf("docker ps --filter name=herdr-ci-" + host + "- --format {{.Names}}")).toBeGreaterThanOrEqual(0);
        expect(lines.findIndex((call) => call.includes("registration-token"))).toBeGreaterThan(lines.lastIndexOf("docker ps --filter name=herdr-ci-" + host + "- --format {{.Names}}"));
        expect(runnerRuns(runner.calls())).toHaveLength(1);
      } finally {
        await runner.stop();
      }
    }, HUNG_RUN_MS);

    it("skips the pressure condition where the kernel has no /proc/pressure, and says so once", () => {
      const { result, calls } = runRunner({ count: 1, offer: true, envFile: "offer", psi: "absent" });
      expect(result.status).toBe(0);
      expect(result.stderr).toContain("[offer] PSI is off on this host");
      expect(result.stderr.split("[offer] PSI is off on this host")).toHaveLength(2);
      expect(runnerRuns(calls)).toHaveLength(1);
    });

    it("takes the two offer thresholds in the host env file and still refuses any other CHECK_HOST name", () => {
      const { result, calls } = runRunner({ envFile: "offer" });
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain("refused line");
      expect(runnerRuns(calls)).toHaveLength(1);
      const refused = runRunner({ envFile: "offer-refused" });
      expect(refused.result.status).toBe(2);
      expect(refused.result.stderr).toContain("refused line(s): 2,3\n");
      expect(refused.result.stderr).not.toContain("CHECK_HOST_OFFER_DISK");
      expect(refused.calls).not.toContain("docker run");
    });

    it("needs a whole poll interval and a lock file it can use before it will gate anything", () => {
      // an empty variable is the default, as for every other setting here: only a named, wrong value is refused
      for (const poll of ["0", "x"] as const) {
        const { result, calls } = runRunner({ offer: true, offerPoll: poll });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain("OVIS_RUNNER_OFFER_POLL");
        expect(calls).toBe("");
      }
      const { result } = runRunner({ offer: true, offerDir: "/proc/1/nope" });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("OVIS_RUNNER_OFFER_DIR");
    });
  });

  it("propagates a failed slot's status when multiple one-shot slots run", () => {
    for (const failedSlot of [1, 2]) {
      const { result } = runRunner({ count: 2, dockerExitCode: 42, failedSlot });
      expect(result.status).toBe(42);
    }
  });
});

// The hook as the runner runs it. Only a job it allows runs on the host: every refusal may kill, so every test that
// can reach one runs isolated (runHookIsolated: a PID namespace of its own or a container of an image that carries the
// marker, hook-test.Dockerfile's), or not at all.
describe.skipIf(process.platform === "win32")("self-hosted runner job-started hook", () => {
  it("runs a job from this repository", () => {
    // without jq the hook would refuse (and, under runJobStarted's parent, block): fail before it starts
    expect(Bun.which("jq")).not.toBeNull();
    for (const [event, payload] of [
      ["push", { ref: "refs/heads/main" }],
      ["workflow_dispatch", { inputs: {} }],
      ["schedule", { schedule: "0 3 * * *" }],
      ["pull_request", { pull_request: { head: { repo: { full_name: "ovis-sh/ovis" } } } }],
      ["pull_request_review", { pull_request: { head: { repo: { full_name: "ovis-sh/ovis" } } } }],
      ["workflow_run", { workflow_run: { head_repository: { full_name: "ovis-sh/ovis" } } }],
      ["issue_comment", { issue: { number: 1 }, comment: { id: 2 } }],
    ] as const) {
      const result = runJobStarted(event, payload);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("next step ran");
    }
  });

  it("runs a merge queue group its host's launcher listed in the last minute", () => {
    const group = "a".repeat(40);
    const now = Math.floor(Date.now() / 1000);
    for (const listed of [`${now}\n${group}\n`, `${now - 50}\n${"b".repeat(40)}\n${group}\n`]) {
      const result = runJobStarted("merge_group", { merge_group: { head_sha: group } }, listed);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("next step ran");
    }
  });

  it("runs a merge queue group with no list where its launcher's policy file says the cloud VMs rely on pr-merge", () => {
    const result = runJobStarted("merge_group", { merge_group: { head_sha: "a".repeat(40) } }, null, "pr-merge\n");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("next step ran");
  });
});

const isolation = probeIsolation();
if (!isolation.ok) console.warn(`job-started hook kill tests skipped, as they run only in a PID namespace of their own or a container of an image that carries the marker (hook-test.Dockerfile): ${isolation.reason}`);

// The runner image is Linux, where the hook proves its parent through /proc; the Mac runner (README "Mac runner")
// runs the same file, which asks ps there: the copies with { ps } run that path here, on Linux.
describe.skipIf(!isolation.ok)("self-hosted runner job-started hook, isolated", () => {
  const mode = isolation.ok ? isolation.mode : "namespace";
  const runHook = (eventName: string, payload: unknown, event?: Parameters<typeof runHookIsolated>[3]) => runHookIsolated(mode, eventName, payload, event);
  const fork = { pull_request: { head: { repo: { full_name: "someone/ovis" } } } };
  type Run = Awaited<ReturnType<typeof runHookIsolated>>;

  function expectKilled(run: Run, output: "said" | "closed" = "said") {
    // a failing hook alone would let `if: always()` steps run: the worker itself is killed
    expect(run.parent).toBe("137");
    expect(run.nextStepRan).toBe(false);
    expect(run.decoys).toBe("alive");
    expect(run.above).toBe("alive");
    if (output === "said") {
      expect(run.output).toContain("::error::");
      // Linux writes it to PID 1's output (a container's), never to logger
      if (mode === "namespace") expect(run.pidOne).toContain("[job-started] ");
      expect(run.logged).toBe("");
    }
  }

  function expectBlocked(run: Run) {
    expect(run.hook).toBe("blocked");
    expect(run.parent).toBe("running");
    expect(run.nextStepRan).toBe(false);
    expect(run.decoys).toBe("alive");
    expect(run.above).toBe("alive");
    expect(run.output).toContain("::error::");
  }

  it("refuses a job carrying another repository's code before it runs", async () => {
    const named = (fullName: unknown) => ({ pull_request: { head: { repo: { full_name: fullName } } } });
    for (const [event, payload] of [
      ["pull_request", fork],
      ["pull_request_target", fork],
      ["pull_request_review", fork],
      ["pull_request_review_comment", fork],
      ["pull_request", { pull_request: { head: { repo: null } } }],
      ["workflow_run", { workflow_run: { head_repository: { full_name: "someone/ovis" } } }],
      ["workflow_run", { workflow_run: { head_repository: null } }],
      // only this repository's name, exactly: no other case, space, look-alike letter or character
      ["pull_request", named("Ovis-sh/Ovis")],
      ["pull_request", named("ovis-sh/ovis ")],
      ["pull_request", named("ovis-sh/\u043evis")],
      ["pull_request", named("ovis-sh/ovis\u200b")],
      ["pull_request", named("ovis-sh/ovis\n")],
      ["pull_request", named(12345)],
      ["pull_request", named({ name: "ovis-sh/ovis" })],
    ] as const) {
      expectKilled(await runHook(event, payload));
    }
  }, 60_000);

  it("refuses a merge queue group its launcher did not list in the last minute, with no list, or behind a fork", async () => {
    const group = "a".repeat(40);
    const now = Math.floor(Date.now() / 1000);
    for (const [payload, queueHeads] of [
      [{ merge_group: { head_sha: group } }, `${now}\n${"b".repeat(40)}\n`],
      // the launcher stops listing at the first entry from another repository: a group behind it is not listed
      [{ merge_group: { head_sha: group } }, `${now}\n`],
      [{ merge_group: { head_sha: group } }, `${now - 120}\n${group}\n`],
      // a list from the future (a clock set back since) is not one of the last minute
      [{ merge_group: { head_sha: group } }, `${now + 300}\n${group}\n`],
      [{ merge_group: { head_sha: group } }, `not a time\n${group}\n`],
      [{ merge_group: { head_sha: group } }, null],
      [{ merge_group: { head_sha: "abc" } }, `${now}\nabc\n`],
      [{ merge_group: {} }, `${now}\n${group}\n`],
      [{ merge_group: { head_sha: `${group}\n` } }, `${now}\n${group}\n`],
    ] as const) {
      expectKilled(await runHook("merge_group", payload, { queueHeads }));
    }
  }, 60_000);

  it("refuses a job it cannot check: fails closed on an unreadable or broken event", async () => {
    const forkless = { ref: "refs/heads/main" };
    for (const event of [
      { path: "missing" },
      { path: "directory" },
      { path: "unset" },
      { raw: "" },
      { raw: '{"pull_request": {"head":' },
      { raw: "not json" },
      { raw: "[]" },
      { raw: '"ovis-sh/ovis"' },
      { raw: '{"pull_request": "someone/ovis"}' },
      { raw: `${JSON.stringify(fork)}\n${JSON.stringify(forkless)}` },
      { repository: "unset" },
      { noJq: true },
      { path: "missing", closedOutput: true },
      { path: "unset", closedOutput: true },
      { repository: "unset", closedOutput: true },
    ] as const) {
      expectKilled(await runHook("push", forkless, event), "closedOutput" in event ? "closed" : "said");
    }
  }, 60_000);

  it("refuses an event that must name its head repository and does not, never taking it for this one's", async () => {
    for (const [event, payload] of [
      ["pull_request", {}],
      ["pull_request", { pull_request: {} }],
      ["pull_request", { action: "opened", number: 1 }],
      ["pull_request_target", {}],
      ["pull_request_review", {}],
      ["pull_request_review_comment", {}],
      ["workflow_run", {}],
      ["workflow_run", { workflow_run: {} }],
      ["issue_comment", {}],
      ["issue_comment", { comment: { id: 2 } }],
      ["", { ref: "refs/heads/main" }],
    ] as const) {
      expectKilled(await runHook(event, payload));
    }
  }, 60_000);

  it("proves its parent the worker through ps where there is no /proc, as on the Mac", async () => {
    const run = await runHook("pull_request", fork, { ps: "procps" });
    expect(run.parent).toBe("137");
    expect(run.nextStepRan).toBe(false);
    expect(run.decoys).toBe("alive");
    expect(run.above).toBe("alive");
    expect(run.output).toContain("::error::");
    expect(run.psCalls).not.toBe("");
    expect(run.logged).toContain("-t ovis-runner-guard");
  }, 60_000);

  it("blocks and kills nothing when its parent is not proven to be the worker", async () => {
    const runs = await Promise.all(
      (
        [
          // a live parent that is not the worker, as when a user's systemd manager adopted an earlier version of the hook
          { parent: "named:systemd" },
          { parent: "named:Runner.Worker2" },
          { parent: "named:Runner.Worke" },
          // the worker is an ancestor, not the parent: never walked to
          { parent: "nested" },
          // a name is not an executable: both must be Runner.Worker
          { parent: "renamed" },
          { parent: "posing" },
          { ps: "fails" },
          { ps: "silent" },
          { ps: "lookalike" },
        ] as const
      ).map((event) => runHook("pull_request", fork, event)),
    );
    for (const run of runs) expectBlocked(run);
  }, 60_000);

  function expectEndedAfterBlock(run: Run) {
    expect(run.output).toContain("this hook blocks (pid ");
    expect(run.hook).toBe("ended");
    expect(run.parent).toBe("0");
    expect(run.nextStepRan).toBe(false);
    expect(run.decoys).toBe("alive");
    expect(run.above).toBe("alive");
  }

  it("kills nothing when its parent ends before the refusal, whatever adopted it, and ends", async () => {
    expectEndedAfterBlock(await runHook("pull_request", fork, { parent: "gone" }));
  }, 60_000);

  it("ends a block once the parent it started under is gone, killing nothing", async () => {
    expectEndedAfterBlock(await runHook("pull_request", fork, { parent: "leaves" }));
  }, 60_000);
});

describe.skipIf(process.platform === "win32")("build cache promotion", () => {
  const promoteScript = fileURLToPath(new URL("./self-hosted-runner/build-cache-promote.sh", import.meta.url));
  const key = "a".repeat(64);
  const slot = "herdr-ci-host-3";

  function promote(github: { event?: string; branch?: string; headRepo?: string; actor?: string; author?: string; prSha?: string; runner?: string; status?: string; fail?: boolean; runnerId?: number; jobStarted?: number; registered?: number | null; container?: "none" | "created" | "stopped" | "younger" | "changes"; older?: "claim" | "tar"; linked?: "marker" | "claim" | "tar" } = {}, build: "files" | "link" | "sealed" = "files", writer = "devswha", junkSlot: false | "claim" | "tar" = false, used = false, claim = "7 1\n", extraClaims = 0, ownManifest = false, later: string[] = [], slotHeldOffUntilNow = false, thenGithub?: typeof github) {
    const dir = mkdtempSync(join(tmpdir(), "herdr-build-cache-promote-test-"));
    try {
      const bin = join(dir, "bin");
      const root = join(dir, "root");
      const outboxes = join(dir, "outboxes");
      const outbox = join(outboxes, slot);
      for (const path of [bin, join(root, "entries"), outbox]) mkdirSync(path, { recursive: true });
      const dist = join(dir, "dist");
      mkdirSync(join(dist, "assets"), { recursive: true });
      writeFileSync(join(dist, "index.html"), "<p>");
      writeFileSync(join(dist, "assets/a.js"), "a");
      if (build === "link") symlinkSync("/etc/hostname", join(dist, "leak"));
      if (ownManifest) writeFileSync(join(dist, ".manifest"), "the app's own");
      if (build === "sealed") chmodSync(join(dist, "assets"), 0o555);
      spawnSync("tar", ["-cf", join(outbox, `${key}.tar`), "-C", dist, "."]);
      if (build === "sealed") {
        writeFileSync(join(dir, "secret"), "s");
        spawnSync("tar", ["--mode=0000", "-rf", join(outbox, `${key}.tar`), "-C", dir, "./secret"]);
        chmodSync(join(dist, "assets"), 0o755);
      }
      writeFileSync(join(outbox, `${key}.claim`), claim);
      // more claims in the same outbox: a job flooding the launcher's GitHub quota
      for (let i = 0; i < extraClaims; i++) {
        const other = String(i).padStart(64, "e");
        spawnSync("tar", ["-cf", join(outbox, `${other}.tar`), "-C", dist, "."]);
        writeFileSync(join(outbox, `${other}.claim`), "7 1\n");
      }
      if (junkSlot === "claim") mkdirSync(join(outboxes, "herdr-ci-host-1", `${"b".repeat(64)}.claim`), { recursive: true });
      if (junkSlot === "tar") {
        const junk = join(outboxes, "herdr-ci-host-1", `${"b".repeat(64)}.tar`);
        mkdirSync(join(junk, "x"), { recursive: true });
        writeFileSync(join(junk, "x", "f"), "");
        chmodSync(join(junk, "x"), 0o000);
        writeFileSync(join(outboxes, "herdr-ci-host-1", `${"b".repeat(64)}.claim`), "7 1\n");
      }
      if (used) {
        mkdirSync(join(root, "entries", "3", "c".repeat(64)), { recursive: true });
        writeFileSync(join(outbox, `used-${"c".repeat(64)}`), "");
        symlinkSync("/etc/hostname", join(outbox, `used-${"d".repeat(64)}`));
      }
      const sha = "5".repeat(40);
      const answer = (github: NonNullable<Parameters<typeof promote>[0]>) => {
      if (github.fail) writeFileSync(join(dir, "fail"), ""); else rmSync(join(dir, "fail"), { force: true });
      let started = Date.UTC(2026, 10, 10, 12, 0, 0) + 123;
      if (github.container === "younger") started = Date.now() + 3_600_000;
      if (github.linked === "marker") for (const [index, file] of [`${key}.claim`, `${key}.tar`].entries()) linkSync(join(outbox, file), join(outbox, `used-${String(index + 1).repeat(64)}`));
      else if (github.linked) linkSync(join(outbox, `${key}.${github.linked}`), join(outbox, "spare"));
      if (github.linked === "marker") {
        started = Math.ceil(statSync(join(outbox, `${key}.claim`)).ctimeMs) + 20;
        // the pass comes after that start: the system's time for a file is only as fine as its clock's tick
        while (Date.now() < started + 20);
      }
      // as `docker container inspect -f '{{.Id}} {{.State.Running}} {{.State.StartedAt}}'` prints it
      if (github.container === "none") rmSync(join(dir, "container"), { force: true });
      else if (github.container === "created") writeFileSync(join(dir, "container"), "c1 false 0001-01-01T00:00:00Z\n");
      else writeFileSync(join(dir, "container"), `c1 ${github.container !== "stopped"} ${new Date(started).toISOString()}\n`);
      if (github.container === "changes") writeFileSync(join(dir, "next-container"), `c2 true ${new Date(started + 30_000).toISOString()}\n`); else rmSync(join(dir, "next-container"), { force: true });
      if (github.older) writeFileSync(join(dir, "older"), `${github.older} ${((started - 1) / 1000).toFixed(3)}\n`); else rmSync(join(dir, "older"), { force: true });
      const registered = github.registered === undefined ? 31 : github.registered;
      const jobStarted = new Date(Math.floor(started / 1000) * 1000 + (github.jobStarted ?? 10) * 1000).toISOString().replace(/\.\d+Z$/, "Z");
      const answers: Record<string, unknown> = {
        jobs: { jobs: [{ runner_name: github.runner ?? slot, status: github.status ?? "in_progress", runner_id: github.runnerId ?? 31, started_at: jobStarted }] },
        runners: { runners: [{ name: "herdr-ci-host-9", id: 9 }, ...(registered === null ? [] : [{ name: slot, id: registered }])] },
        run: { event: github.event ?? "pull_request", head_branch: github.branch ?? "feature", head_sha: sha, head_repository: { full_name: github.headRepo ?? "owner/repo" }, triggering_actor: { login: github.actor ?? "devswha" }, pull_requests: [{ number: 5 }] },
        pull: { user: { login: github.author ?? "devswha" }, head: { sha: github.prSha ?? sha } },
      };
      for (const [name, value] of Object.entries(answers)) writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
      };
      answer(github);
      writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$2" >> "\${0%/bin/gh}/gh.log"
# GitHub failing for a moment
[ -e "\${0%/bin/gh}/fail" ] && exit 1
case "$2" in
  repos/owner/repo/actions/runs/7/attempts/[12]/jobs*)
    cat "\${0%/bin/gh}/jobs.json"
    # the slot's job ended and its next container started while GitHub answered
    if [ -e "\${0%/bin/gh}/next-container" ]; then mv "\${0%/bin/gh}/next-container" "\${0%/bin/gh}/container"; fi ;;
  repos/owner/repo/actions/runners) cat "\${0%/bin/gh}/runners.json" ;;
  repos/owner/repo/actions/runs/7) cat "\${0%/bin/gh}/run.json" ;;
  repos/owner/repo/pulls/5) cat "\${0%/bin/gh}/pull.json" ;;
  repos/owner/repo) echo main ;;
  # as GitHub answers for a run or pull request that does not exist
  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
esac
`);
      chmodSync(join(bin, "gh"), 0o755);
      writeFileSync(join(bin, "docker"), `#!/bin/sh
[ "$1 $2" = "container inspect" ] && [ -f "\${0%/bin/docker}/container" ] || { echo "Error: No such container" >&2; exit 1; }
cat "\${0%/bin/docker}/container"
`);
      chmodSync(join(bin, "docker"), 0o755);
      writeFileSync(join(bin, "stat"), `#!/bin/sh
if [ "$1 $2" = "-c %.3Z" ] && [ -f "\${0%/bin/stat}/older" ]; then
  read -r which at < "\${0%/bin/stat}/older"
  case "$3" in *."$which") echo "$at"; exit 0 ;; esac
fi
PATH="\${PATH#*:}" exec stat "$@"
`);
      chmodSync(join(bin, "stat"), 0o755);
      const pass = () => spawnSync("bash", [promoteScript, "owner/repo", root, outboxes, writer, "2048", ...(junkSlot ? ["herdr-ci-host-1"] : []), slot], { encoding: "utf8", env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) } });
      const result = pass();
      const callsBefore: number[] = [];
      later.forEach((again, i) => {
        const other = String(i).padStart(64, "f");
        spawnSync("tar", ["-cf", join(outbox, `${other}.tar`), "-C", dist, "."]);
        writeFileSync(join(outbox, `${other}.claim`), again);
        callsBefore.push(existsSync(join(dir, "gh.log")) ? readFileSync(join(dir, "gh.log"), "utf8").split("\n").filter(Boolean).length : 0);
        if (thenGithub) answer(thenGithub);
        if (slotHeldOffUntilNow) {
          const old = new Date(Date.now() - 20 * 60_000);
          for (const name of readdirSync(join(outboxes, ".refused")).filter((name) => name.startsWith("slot-"))) utimesSync(join(outboxes, ".refused", name), old, old);
        }
        pass();
      });
      const entry = join(root, "entries", "7", key);
      const runs = readdirSync(join(root, "entries"));
      return {
        status: result.status,
        stderr: result.stderr,
        outbox: readdirSync(outbox),
        runs,
        entries: runs.flatMap((run) => readdirSync(join(root, "entries", run)).map((name) => `${run}/${name}`)),
        manifest: existsSync(join(entry, ".manifest")) ? readFileSync(join(entry, ".manifest"), "utf8") : null,
        used: existsSync(join(root, "used")) ? readdirSync(join(root, "used")) : [],
        ghCalls: existsSync(join(dir, "gh.log")) ? readFileSync(join(dir, "gh.log"), "utf8").split("\n").filter(Boolean) : [],
        callsBefore,
      };
    } finally {
      spawnSync("chmod", ["-R", "u+rwX", dir]);
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

  it("takes in the build of a pull request the writer opened and pushed, with the manifest readers check", () => {
    const run = promote();
    expect(run.status).toBe(0);
    expect(run.entries).toEqual([`7/${key}`]);
    expect(run.manifest).toBe(`${sha("a")}  ./assets/a.js\n${sha("<p>")}  ./index.html\n`);
    expect(run.outbox).toEqual([`judged-${key}`]);
  });

  it("goes on to the other slots past a slot whose outbox holds a directory named like a claim", () => {
    const run = promote({}, "files", "devswha", "claim");
    expect(run.status).toBe(0);
    expect(run.entries).toEqual([`7/${key}`]);
  });

  it("goes on taking in trusted builds past a tar this user cannot delete", () => {
    const run = promote({}, "files", "devswha", "tar");
    expect(run.status).toBe(0);
    expect(run.entries).toEqual([`7/${key}`]);
  });

  it("stamps an entry's use from a restore's marker in the host's own directory, and drops the marker", () => {
    const run = promote({}, "files", "devswha", false, true);
    expect(run.used).toEqual(["c".repeat(64)]);
    expect(run.outbox).toEqual([`judged-${key}`]);
  });

  it("judges one claim per outbox per pass, and deletes the rest unread", () => {
    const run = promote({}, "files", "devswha", false, false, "7 1\n", 5);
    expect(run.entries).toHaveLength(1);
    expect(run.ghCalls.filter((call) => call.includes("/jobs"))).toHaveLength(1);
    expect(run.outbox.filter((name) => !name.startsWith("judged-"))).toEqual([]);
    expect(run.outbox).toHaveLength(6);
  });

  it("asks GitHub about a refused run once: its claims after that are refused without a call", () => {
    const run = promote({ author: "someone" }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n", "7 1\n", "7 1\n"]);
    expect(run.runs).toEqual([]);
    expect(run.callsBefore[0]).toBeGreaterThan(0);
    expect(run.ghCalls).toHaveLength(run.callsBefore[0]!);
    expect(run.outbox.filter((name) => !name.startsWith("judged-"))).toEqual([]);
  });

  it("holds off a slot whose claim was refused, whatever run its next claims name", () => {
    const run = promote({ author: "someone" }, "files", "devswha", false, false, "7 1\n", 0, false, ["8 1\n", "9 1\n", "7 2\n"]);
    expect(run.runs).toEqual([]);
    expect(run.ghCalls).toHaveLength(run.callsBefore[0]!);
  });

  it("remembers a refused run for longer than it holds off its slot", () => {
    const same = promote({ author: "someone" }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"], true);
    expect(same.ghCalls).toHaveLength(same.callsBefore[0]!);
    const other = promote({ author: "someone" }, "files", "devswha", false, false, "7 1\n", 0, false, ["8 1\n"], true);
    expect(other.ghCalls.length).toBeGreaterThan(other.callsBefore[0]!);
  });

  it("never lets a claim from another slot refuse a trusted run's own claims", () => {
    const run = promote({ runner: "herdr-ci-host-9" }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"], true, { runner: slot });
    expect(run.entries).toHaveLength(1);
  });

  it("holds off a slot whose claims name runs that do not exist", () => {
    const run = promote({}, "files", "devswha", false, false, "99999991 1\n", 0, false, ["99999992 1\n", "99999993 1\n", "99999994 1\n"]);
    expect(run.callsBefore[0]).toBe(1);
    expect(run.ghCalls).toHaveLength(1);
  });

  it("refuses a stale run of the writer's pull request without holding off its slot", () => {
    const run = promote({ prSha: "6".repeat(40) }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 2\n"], false, {});
    expect(run.entries).toHaveLength(1);
  });

  it("remembers no refusal when GitHub failed to answer", () => {
    const run = promote({ fail: true }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"], false, {});
    expect(run.entries).toHaveLength(1);
  });

  it("goes on asking about trusted runs: only refusals are remembered", () => {
    const run = promote({}, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"]);
    expect(run.entries).toHaveLength(2);
    expect(run.ghCalls.length).toBeGreaterThan(run.callsBefore[0]!);
  });

  it("refuses a build holding a file named like the manifest", () => {
    expect(promote({}, "files", "devswha", false, false, "7 1\n", 0, true).runs).toEqual([]);
  });

  it("takes in the build of a push to the default branch", () => {
    expect(promote({ event: "push", branch: "main", actor: "someone" }).entries).toEqual([`7/${key}`]);
  });

  it("never takes in a build from a job it cannot trust, and deletes it", () => {
    const refused = [
      promote({ author: "someone" }),
      promote({ actor: "someone" }),
      promote({ prSha: "6".repeat(40) }),
      promote({ headRepo: "fork/repo" }),
      promote({ runner: "herdr-ci-host-4" }),
      promote({ status: "completed" }),
      promote({ event: "push", branch: "other" }),
      promote({ event: "workflow_dispatch" }),
      promote({}, "files", ""),
      promote({}, "link"),
      promote({}, "files", "devswha", false, false, `7 1${" ".repeat(100)}\n`),
    ];
    for (const run of refused) {
      expect(run.status).toBe(0);
      expect(run.runs).toEqual([]);
      expect(run.outbox).toEqual([`judged-${key}`]);
    }
  });

  it("takes in a build only while the container whose job wrote its claim is still the slot's", () => {
    const moved = promote({ container: "changes" }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"], false, {});
    expect(moved.stderr).toContain("the container that built it is no longer the slot's");
    expect(moved.callsBefore[0]).toBeGreaterThan(0);
    expect(moved.entries).toEqual([`7/${"0".padStart(64, "f")}`]);
    // a slot without a running container: nothing GitHub says could be about the claim's job, so it is not asked
    for (const container of ["none", "created", "stopped"] as const) {
      const none = promote({ container });
      expect(none.status).toBe(0);
      expect(none.runs).toEqual([]);
      expect(none.ghCalls).toEqual([]);
      expect(none.outbox).toEqual([`judged-${key}`]);
    }
  });

  it("refuses a build an earlier job left in the outbox, which the slot's container did not write", () => {
    const left = promote({ container: "younger" }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"], false, {});
    expect(left.stderr).toContain("written before the slot's container started");
    expect(left.callsBefore[0]).toBe(0);
    expect(left.entries).toEqual([`7/${"0".padStart(64, "f")}`]);
    expect(left.outbox.sort()).toEqual([`judged-${"0".padStart(64, "f")}`, `judged-${key}`].sort());
    for (const older of ["claim", "tar"] as const) {
      const one = promote({ older });
      expect(one.stderr).toContain("written before the slot's container started");
      expect(one.runs).toEqual([]);
      expect(one.ghCalls).toEqual([]);
    }
  });

  it("is not told a leftover is new by a second name of it: removing one changes the file's time", () => {
    // the earlier job gave its claim and its build a second name each, as restore markers, which the promoter removes
    const marked = promote({ linked: "marker" });
    expect(marked.status).toBe(0);
    expect(marked.runs).toEqual([]);
    expect(marked.ghCalls).toEqual([]);
    expect(marked.outbox).toEqual([`judged-${key}`]);
    // and a claim or a build with a second name is not taken at all, whenever it was written
    for (const linked of ["claim", "tar"] as const) {
      const spare = promote({ linked });
      expect(spare.runs).toEqual([]);
      expect(spare.ghCalls).toEqual([]);
      expect(spare.outbox.sort()).toEqual([`judged-${key}`, "spare"]);
    }
  });

  it("refuses a claim naming the run of a killed container's job, which GitHub still lists as running on the runner the next container took over", () => {
    // the container before was killed 13.5 minutes ago with its job running; this one registered over its
    // runner and kept the id (config.sh --replace), so the name, the status and the runner all fit
    const dead = promote({ jobStarted: -810 }, "files", "devswha", false, false, "7 1\n", 0, false, ["8 1\n"]);
    expect(dead.stderr).toContain("started before the slot's container did");
    expect(dead.runs).toEqual([]);
    expect(dead.callsBefore[0]).toBe(1);
    expect(dead.ghCalls).toHaveLength(1);
    // to the second: run.sh waits two before a slot's next container, so a job even one second older than
    // this container is the one before's, and one that started in the container's own second is its own
    expect(promote({ jobStarted: -2 }).runs).toEqual([]);
    expect(promote({ jobStarted: -1 }).runs).toEqual([]);
    expect(promote({ jobStarted: 0 }).entries).toEqual([`7/${key}`]);
  });

  it("refuses a claim naming a run whose job under the slot's name is on another runner than the one registered now", () => {
    const stale = promote({ runnerId: 30 }, "files", "devswha", false, false, "7 1\n", 0, false, ["8 1\n"]);
    expect(stale.runs).toEqual([]);
    expect(stale.callsBefore[0]).toBe(2);
    expect(stale.ghCalls).toHaveLength(2);
    const ended = promote({ registered: null }, "files", "devswha", false, false, "7 1\n", 0, false, ["7 1\n"], false, {});
    expect(ended.stderr).toContain("no runner is registered as");
    expect(ended.entries).toEqual([`7/${"0".padStart(64, "f")}`]);
  });

  it("leaves nothing in the cache of a refused build whose directories cannot be emptied as they are", () => {
    const run = promote({}, "sealed");
    expect(run.status).toBe(0);
    expect(run.runs).toEqual([]);
    expect(run.outbox).toEqual([`judged-${key}`]);
  });
});

// Linux only: the supervisor reads the script it runs from /proc
describe.skipIf(process.platform !== "linux")("cloud VM runner refresh", () => {
  const vmRunner = fileURLToPath(new URL("./self-hosted-runner/vm-runner.sh", import.meta.url));
  const which = (name: string) => spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  const realGit = which("git"), realReadlink = which("readlink"), realSleep = which("sleep"), realTimeout = which("timeout"), realBun = process.execPath;
  const OLD = "a".repeat(40);
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync(realGit, ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
    expect(result.status).toBe(0);
    return result.stdout.trim();
  };
  const fake = (lines: string[]) => ["#!/bin/bash", ...lines, ""].join("\n");
  // sudo runs docker, starts the hook proxy, runs the reading commands for real and the writing ones too but only on
  // paths in the test's own directory (the hook root, OVIS_VM_HOOK_ROOT) or /proc, root's install options left out; it
  // only records the rest
  // (the loop filesystem, iptables, where a refresh may try to replace the script through the refresh lock, as one
  // does). docker records its calls and keeps each image in a file, its org.ovis.runner-tree label and the build that
  // made it, which is its id, so a rebuild under the same tag gets another id and a tag the same one; its containers'
  // users of an image are the ids listed in the file users; its job container records whether the refresh lock was
  // held when it was created, or never answers, as can its rm; the bun it installs is the real one. timeout gives a
  // create or an rm two seconds. git is the real one, which can move main once ls-remote answered; readlink can replace
  // the script just after bash opened it; sleep waits out the script's own sub-second polls, and otherwise records
  // whether the refresh lock was held and ends the supervisor that called it, so a supervisor run ends at its first wait.
  const SUDO = fake([
    '[ "$1" = -n ] && shift',
    '[ "$1" = docker ] && exec "$@"',
    'echo "sudo $*" >> "$FAKE_DIR/calls"',
    'if [ "$1" = iptables ] && [ -e "$FAKE_DIR/swap-on-firewall" ]; then',
    '  if flock -n "$HOME/.ovis-ci/refresh.lock" mv -f "$FAKE_DIR/swap-on-firewall" "$HOME/vm-runner.sh"; then echo "refresh replaced the script" >> "$FAKE_DIR/calls"',
    '  else rm "$FAKE_DIR/swap-on-firewall"; echo "refresh waited" >> "$FAKE_DIR/calls"; fi',
    'fi',
    // no firewall rule is there yet: a check (-C) finds none, so each is added once
    '[ "$1 $2" = "iptables -C" ] && exit 1',
    // the hook proxy outlives the run by design: it lets go of the run's lock (fd 19), which every other process holds
    '[ "$1" = setsid ] && exec "$@" 19>&-',
    'case "$1" in cat | tr | test | find | mkdir | install | rm | mv | kill | chmod) ;; *) exit 0 ;; esac',
    'args=(); skip=0',
    'for a in "$@"; do',
    '  if (( skip )); then skip=0; continue; fi',
    '  [ "$1" = install ] && { [ "$a" = -o ] || [ "$a" = -g ]; } && { skip=1; continue; }',
    '  case "$1:$a" in cat:* | tr:* | test:* | find:* | *:"$FAKE_DIR"/* | *:/proc/*) ;; *:/*) echo "sudo refused $a" >> "$FAKE_DIR/calls"; exit 0 ;; esac',
    '  args+=("$a")',
    'done',
    'exec "${args[@]}"',
  ]);
  const DOCKER = fake([
    // a listener's start that answers only once the supervisor that ran it has ended (its lock let go), as on a loaded host;
    // a lock never let go fails the start, unrecorded
    'if [ "$1" = start ] && [ -e "$FAKE_DIR/late-start" ]; then flock -w 10 "$HOME/.ovis-ci/supervise.lock" true || exit 1; fi',
    'echo "$*" >> "$FAKE_DIR/calls"',
    'img() { echo "$FAKE_DIR/images/${1//[:\\/]/_}"; }',
    'case "$1" in',
    '  wait) [ -e "$FAKE_DIR/swap-on-wait" ] && mv -f "$FAKE_DIR/swap-on-wait" "$HOME/vm-runner.sh"; exit 0 ;;',
    '  image) [ "$3" = -f ] && { fmt=$4; shift 4; } || { fmt=; shift 2; }; rc=0',
    '    for tag; do f=$(img "$tag"); if [ ! -f "$f" ] || grep -qsx "$tag" "$FAKE_DIR/uninspectable" || { [[ $fmt == *"{{.Id}}"* ]] && [ -e "$FAKE_DIR/no-ids" ]; }; then rc=1',
    '      elif [[ $fmt == *"{{.Id}}"* ]]; then echo "sha256:img-$(sed -n 2p "$f")"; elif [ -n "$fmt" ]; then sed -n 1p "$f"; else echo "[{}]"; fi; done',
    '    exit $rc ;;',
    '  images) if [ "$2" = -q ]; then [ -f "$(img "$3")" ] && echo "img-$(sed -n 2p "$(img "$3")")"',
    '    elif [[ $* == *"{{.Tag}}"* ]]; then ls "$FAKE_DIR/images" | sed -n "s/^${@: -1}_//p"; else ls "$FAKE_DIR/images" | sed "s/_/:/"; fi ;;',
    '  build) shift; label=; tag=; file=',
    '    while [ $# -gt 0 ]; do case "$1" in --label) label=${2#org.ovis.runner-tree=}; shift ;; -t) tag=$2; shift ;; -f) file=$2; shift ;; esac; shift; done',
    '    [[ $file == *hook-test* && -e $FAKE_DIR/fail-hook ]] && exit 1',
    '    n=$(( $(cat "$FAKE_DIR/builds" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE_DIR/builds"',
    '    printf "%s\\nbuild%s\\n" "$label" "$n" > "$(img "$tag")" ;;',
    '  tag) [ -e "$FAKE_DIR/hang-tag" ] && exec "$REAL_SLEEP" 25; [ -e "$FAKE_DIR/fail-tag" ] && exit 1; cp "$(img "$2")" "$(img "$3")" ;;',
    '  rm) [ -e "$FAKE_DIR/hang-rm" ] && [ "$2" = ovis-vm-job ] && exec "$REAL_SLEEP" 25 ;;',
    '  rmi) shift; for tag; do rm -f "$(img "$tag")"; done ;;',
    '  ps) all="$*"; [[ $all == *ancestor=* ]] && grep -qx "${all##*ancestor=}" "$FAKE_DIR/users" 2>/dev/null && echo c0ffee ;;',
    '  container) echo "Error response from daemon: No such container: ovis-vm-job" >&2; exit 1 ;;',
    '  create) [ -e "$FAKE_DIR/hang-create" ] && exec "$REAL_SLEEP" 25',
    '    flock -n "$HOME/.ovis-ci/refresh.lock" true && echo "listener with the lock free" >> "$FAKE_DIR/calls" || echo "listener with the lock held" >> "$FAKE_DIR/calls" ;;',
    '  run) case "$*" in',
    '      *"--entrypoint awk"*) echo 192.0.2.53 ;;',
    '      *ovis-hook-test*) [ -e "$FAKE_DIR/fail-bun" ] && exit 1; [ -e "$FAKE_DIR/hang-bun" ] && exec "$REAL_SLEEP" 25',
    '        out=; prev=; for a; do [ "$prev" = -v ] && [[ $a == *:/out ]] && out=${a%:/out}; prev=$a; done',
    '        [ -n "$out" ] && ln -sf "$REAL_BUN" "$out/bun" ;;',
    '    esac ;;',
    'esac',
    'exit 0',
  ]);
  const GIT = fake([
    '"$REAL_GIT" "$@"; rc=$?',
    'if [ "$1" = ls-remote ] && [ -e "$FAKE_DIR/move-after-ls-remote" ]; then',
    '  rm "$FAKE_DIR/move-after-ls-remote"; "$REAL_GIT" -C "$FAKE_DIR/work" push -q "$FAKE_DIR/main.git" moved:main 2>/dev/null',
    'fi',
    'exit $rc',
  ]);
  // curl answers the public API, recording the URL: the commit's ci.yml push runs (workflow run 7, check suite 99) and
  // that suite's `CI verdict` check runs. A passed verdict unless the file verdict says failure, pending, none (no run
  // yet) or rate-limited (an error answer); runs.json or checks.json, when there, is the answer as written (@SHA@ is
  // the commit asked about)
  const CURL = fake([
    String.raw`url=${"$"}{@: -1}; echo "curl $url" >> "$FAKE_DIR/calls"`,
    String.raw`case $url in *head_sha=*) sha=${"$"}{url##*head_sha=}; sha=${"$"}{sha%%&*}; echo "$sha" > "$FAKE_DIR/sha"; kind=runs ;; *) sha=$(cat "$FAKE_DIR/sha"); kind=checks ;; esac`,
    String.raw`state=$(cat "$FAKE_DIR/verdict" 2>/dev/null || echo success)`,
    String.raw`[ "$state" = rate-limited ] && { echo "curl: (22) The requested URL returned error: 403" >&2; exit 22; }`,
    String.raw`[ -f "$FAKE_DIR/$kind.json" ] && exec sed "s/@SHA@/$sha/g" "$FAKE_DIR/$kind.json"`,
    String.raw`status=completed conclusion="\"$state\""; [ "$state" = pending ] && status=in_progress conclusion=null`,
    String.raw`if [ "$kind" = runs ]; then`,
    String.raw`  [ "$state" = none ] && { echo '{"total_count":0,"workflow_runs":[]}'; exit 0; }`,
    String.raw`  printf '{"total_count":1,"workflow_runs":[{"id":7,"path":".github/workflows/ci.yml","event":"push","head_branch":"main","head_sha":"%s","status":"%s","conclusion":%s,"run_attempt":1,"check_suite_id":99}]}\n' "$sha" "$status" "$conclusion"`,
    String.raw`else`,
    String.raw`  printf '{"total_count":1,"check_runs":[{"name":"CI verdict","head_sha":"%s","status":"%s","conclusion":%s,"app":{"id":15368,"slug":"github-actions"},"check_suite":{"id":99}}]}\n' "$sha" "$status" "$conclusion"`,
    String.raw`fi`,
  ]);
  const READLINK = fake(['[ -e "$FAKE_DIR/swap-on-readlink" ] && mv -f "$FAKE_DIR/swap-on-readlink" "$HOME/vm-runner.sh"', 'exec "$REAL_READLINK" "$@"']);
  const TIMEOUT = fake(['case "$*" in *" docker create "* | *" docker rm "* | *" docker tag "* | *" docker run "*/out/bun*) shift; set -- 2 "$@" ;; esac', 'exec "$REAL_TIMEOUT" "$@"']);
  const SLEEP = fake([
    'case "$1" in 0.*) exec "$REAL_SLEEP" "$1" ;; esac',
    'flock -n "$HOME/.ovis-ci/refresh.lock" true && echo "slept with the refresh lock free" >> "$FAKE_DIR/calls" || echo "slept with the refresh lock held" >> "$FAKE_DIR/calls"',
    "kill -TERM $PPID",
  ]);

  // A VM in a temp dir: ~/vm-runner.sh is this vm-runner.sh, and github's ovis repository is, through git's insteadOf, a
  // local bare repository whose main holds the same copy. gen: a complete generation of an older tree, or of main's.
  function vm(options: { gen?: "old" | "current"; ciOnly?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "ovis-vm-runner-refresh-"));
    const home = join(dir, "home"), bin = join(dir, "bin"), work = join(dir, "work"), folder = join(work, "scripts/self-hosted-runner");
    // root: where the hook test's root-owned paths go (no /opt/ovis-hook-proxy yet, as on a VM that never held one)
    const root = join(dir, "root"), opt = join(root, "opt/ovis-hook-proxy");
    for (const path of [join(home, ".ovis-ci"), bin, folder, join(dir, "images"), join(home, "ovis-remote"), join(root, "var/lib"), join(root, "run")]) mkdirSync(path, { recursive: true });
    copyFileSync(vmRunner, join(home, "vm-runner.sh"));
    copyFileSync(vmRunner, join(folder, "vm-runner.sh"));
    for (const file of ["Dockerfile", "hook-test.Dockerfile"]) writeFileSync(join(folder, file), "main\n");
    // the proxy, as far as the supervisor can tell: it listens on its socket until it is ended
    writeFileSync(join(folder, "hook-docker-proxy.ts"), 'require("node:net").createServer().listen(process.argv[process.argv.indexOf("--listen") + 1]);\n');
    if (options.ciOnly) writeFileSync(join(home, "ovis-remote/ci-only"), "");
    git(dir, "init", "-q", "-b", "main", work);
    git(work, "add", "-A");
    git(work, "commit", "-qm", "main");
    git(dir, "clone", "-q", "--bare", work, join(dir, "main.git"));
    git(join(dir, "main.git"), "config", "uploadpack.allowFilter", "true");
    git(join(dir, "main.git"), "config", "uploadpack.allowAnySHA1InWant", "true");
    const tree = (commit = "main") => git(join(dir, "main.git"), "rev-parse", `${commit}:scripts/self-hosted-runner`);
    const head = () => git(join(dir, "main.git"), "rev-parse", "main");
    // a commit on branch, pushed to the bare repository under the same name
    const commit = (file: string, text: string, branch = "main") => {
      git(work, "checkout", "-q", "-B", branch, "main");
      writeFileSync(join(folder, file), text);
      git(work, "commit", "-qam", branch);
      git(work, "push", "-q", join(dir, "main.git"), `${branch}:${branch}`);
      git(work, "checkout", "-q", "main");
    };
    const imageFile = (tag: string) => join(dir, "images", tag.replace(/[:/]/g, "_"));
    // a complete generation of tree t, id <t>-1, as a refresh (or an earlier version's setup, herdr-ci-runner:local)
    // leaves it
    const publish = (t: string) => {
      writeFileSync(imageFile(`herdr-ci-runner:gen-${t}-1`), `${t}\npublished-runner\n`);
      writeFileSync(imageFile("herdr-ci-runner:local"), `${t}\npublished-runner\n`);
      if (options.ciOnly) {
        writeFileSync(imageFile(`ovis-hook-test:gen-${t}-1`), "\npublished-hook\n");
        mkdirSync(join(opt, `gen-${t}-1`), { recursive: true });
        copyFileSync(join(folder, "hook-docker-proxy.ts"), join(opt, `gen-${t}-1/hook-docker-proxy.ts`));
        symlinkSync(realBun, join(opt, `gen-${t}-1/bun`));
      }
      writeFileSync(join(home, ".ovis-ci/generation"), `${t}-1\n`);
    };
    if (options.gen) publish(options.gen === "old" ? OLD : tree());
    for (const [name, text] of Object.entries({ sudo: SUDO, docker: DOCKER, git: GIT, curl: CURL, readlink: READLINK, timeout: TIMEOUT, sleep: SLEEP })) {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    }
    const calls = join(dir, "calls");
    const text = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim() : "");
    // inline: bash reads the script from -c, so there is no file it runs from
    const run = (args: string[], { source = join(dir, "main.git"), inline = false } = {}) => {
      const script = join(home, "vm-runner.sh");
      const argv = inline ? ["-c", readFileSync(script, "utf8"), script, ...args] : [script, ...args];
      // the run holds a lock on fd 19 that each process it starts inherits; the calls are read once the last of them
      // (a listener's start in the background of a supervisor its first wait ended, say) has ended and let it go
      const lock = join(dir, "run.lock");
      const result = spawnSync("bash", ["-c", 'exec 19>"$0" && flock 19 && exec bash "$@"', lock, ...argv], {
        encoding: "utf8",
        timeout: 30_000,
        env: {
          PATH: [bin, process.env.PATH].join(delimiter), HOME: home, TMPDIR: dir, FAKE_DIR: dir,
          REAL_GIT: realGit, REAL_READLINK: realReadlink, REAL_SLEEP: realSleep, REAL_TIMEOUT: realTimeout, REAL_BUN: realBun, OVIS_VM_HOOK_ROOT: root,
          GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${source}.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/ovis-sh/ovis.git",
        },
      });
      expect(spawnSync("flock", ["-w", "20", lock, "true"]).status).toBe(0);
      const all = (existsSync(calls) ? readFileSync(calls, "utf8").split("\n") : []).filter(Boolean);
      writeFileSync(calls, "");
      return {
        status: result.status,
        all,
        calls: all.filter((line) => !/^(info|wait|image inspect|images|ps|container)\b/.test(line)),
        log: text(join(home, ".ovis-ci/runner.log")),
        generation: text(join(home, ".ovis-ci/generation")),
      };
    };
    const refresh = (source?: string) => run(["refresh"], { source });
    const generation = () => text(join(home, ".ovis-ci/generation"));
    const image = (tag: string) => (existsSync(imageFile(tag)) ? readFileSync(imageFile(tag), "utf8") : undefined);
    const label = (tag: string) => image(tag)?.split("\n")[0];
    // the id the fake daemon gives an image
    const idOf = (tag: string) => `sha256:img-${image(tag)?.split("\n")[1]}`;
    // main's vm-runner.sh with a first line that, as supervise, records that it runs and whether it got the refresh lock
    // with it (it must not), and ends
    const marked = () => {
      const [shebang, ...rest] = readFileSync(vmRunner, "utf8").split("\n");
      const line = '[ "${1:-}" = supervise ] && { flock -n "$HOME/.ovis-ci/refresh.lock" true && echo free > "$HOME/new-copy-supervises" || echo held > "$HOME/new-copy-supervises"; exit 0; }';
      return [shebang, line, ...rest].join("\n");
    };
    // the hook proxy a supervisor started, ended if it still runs
    const endProxy = () => {
      const pid = Number(text(join(root, "run/ovis-hook-docker/proxy.pid")));
      if (pid) try { process.kill(pid); } catch { /* already ended */ }
    };
    // ~/.ovis-ci/applied.tsv, one row of fields per applied generation
    const applied = () => text(join(home, ".ovis-ci/applied.tsv")).split("\n").filter(Boolean).map((row) => row.split("\t"));
    const pin = (content: string) => writeFileSync(join(home, ".ovis-runner-pin"), content);
    const verdict = (state: string) => writeFileSync(join(dir, "verdict"), state);
    // the API's answer as written, or the fake's own again (undefined); and the verdict the VM cached
    const answer = (kind: "runs" | "checks", body?: string) => (body === undefined ? rmSync(join(dir, `${kind}.json`), { force: true }) : writeFileSync(join(dir, `${kind}.json`), body));
    const cached = () => text(join(home, ".ovis-ci/main-verdict"));
    return { dir, home, root, opt, tree, head, commit, publish, run, refresh, generation, image, label, idOf, marked, applied, pin, verdict, answer, cached, cleanup: () => { endProxy(); rmSync(dir, { recursive: true, force: true }); } };
  }
  const builds = (calls: string[]) => calls.filter((call) => call.startsWith("build "));
  const verdictCalls = (calls: string[]) => calls.filter((call) => call.startsWith("curl "));
  // the two calls of a verdict: the commit's ci.yml push runs on main, then the CI verdict runs of the newest one's suite
  const verdictLookup = (sha: string) => [
    `curl https://api.github.com/repos/ovis-sh/ovis/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&per_page=100`,
    "curl https://api.github.com/repos/ovis-sh/ovis/check-suites/99/check-runs?check_name=CI%20verdict&filter=latest&per_page=100",
  ];
  // an answer like the fake's own passed one, with these fields changed (undefined drops one) or another total
  const runsJson = (run: Record<string, unknown> = {}, total = 1) =>
    JSON.stringify({ total_count: total, workflow_runs: [{ id: 7, path: ".github/workflows/ci.yml", event: "push", head_branch: "main", head_sha: "@SHA@", status: "completed", conclusion: "success", run_attempt: 1, check_suite_id: 99, ...run }] });
  const checksJson = (check: Record<string, unknown> = {}, total = 1) =>
    JSON.stringify({ total_count: total, check_runs: [{ name: "CI verdict", head_sha: "@SHA@", status: "completed", conclusion: "success", app: { id: 15368, slug: "github-actions" }, check_suite: { id: 99 }, ...check }] });
  // each answer leaves the VM on its old generation with the verdict cached as unreadable (or as said)
  const refusesEach = (v: ReturnType<typeof vm>, answers: ["runs" | "checks", string][], said = "unreadable") => {
    for (const [kind, body] of answers) {
      rmSync(join(v.home, ".ovis-ci/main-verdict"), { force: true });
      v.answer("runs");
      v.answer("checks");
      v.answer(kind, body);
      const run = v.refresh();
      expect({ body, status: run.status, builds: builds(run.calls), generation: run.generation, cached: v.cached() })
        .toEqual({ body, status: 0, builds: [], generation: `${OLD}-1`, cached: `${v.head()} ${said}` });
    }
  };
  const treeOf = (generation: string) => generation.replace(/-\d+$/, "");

  it("builds nothing while a job holds the VM", () => {
    const v = vm({ gen: "old" });
    try {
      writeFileSync(join(v.home, ".ovis-ci/busy"), "");
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(run.calls).toEqual([]);
      expect(run.generation).toBe(`${OLD}-1`);
    } finally {
      v.cleanup();
    }
  });

  it("does nothing when main's tree is the complete generation", () => {
    const v = vm({ gen: "current" });
    try {
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(run.calls).toEqual([]);
      expect(run.log).toBe("");
    } finally {
      v.cleanup();
    }
  });

  it("builds main's new tree as the next listener's generation without stopping the one that waits", () => {
    const v = vm({ gen: "old" });
    try {
      writeFileSync(join(v.home, ".ovis-ci/job.out"), "Listening for Jobs\n");
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(run.calls.filter((call) => /\b(rm|stop|kill)\b/.test(call))).toEqual([]);
      expect(builds(run.calls)).toEqual([expect.stringContaining(`--label org.ovis.runner-tree=${v.tree()} -t herdr-ci-runner:gen-${run.generation} `)]);
      expect(treeOf(run.generation)).toBe(v.tree());
      expect(v.label(`herdr-ci-runner:gen-${run.generation}`)).toBe(v.tree());
      expect(v.refresh().calls).toEqual([]);
    } finally {
      v.cleanup();
    }
  });

  it("builds the commit ls-remote named, though main moved since and the default branch is another", () => {
    const v = vm({ gen: "old" });
    try {
      v.commit("vm-runner.sh", "#!/bin/bash\necho other branch\n", "other");
      git(join(v.dir, "main.git"), "symbolic-ref", "HEAD", "refs/heads/other");
      v.commit("Dockerfile", "moved\n", "moved");
      writeFileSync(join(v.dir, "move-after-ls-remote"), "");
      const named = v.tree();
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(v.tree()).not.toBe(named);
      expect(treeOf(run.generation)).toBe(named);
      expect(v.label(`herdr-ci-runner:gen-${run.generation}`)).toBe(named);
      expect(readFileSync(join(v.home, "vm-runner.sh"), "utf8")).toBe(readFileSync(vmRunner, "utf8"));
    } finally {
      v.cleanup();
    }
  });

  it("applies main's commit only when its CI verdict passed, and logs it in applied.tsv", () => {
    const v = vm({ gen: "old" });
    try {
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(verdictCalls(run.calls)).toEqual(verdictLookup(v.head()));
      expect(treeOf(run.generation)).toBe(v.tree());
      expect(v.applied()).toEqual([[expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/), v.head(), v.tree(), run.generation]]);
      // up to date: no second call
      expect(verdictCalls(v.refresh().calls)).toEqual([]);
    } finally {
      v.cleanup();
    }
  });

  it("does not apply main's commit whose CI verdict failed", () => {
    const v = vm({ gen: "old" });
    try {
      v.verdict("failure");
      const run = v.refresh();
      expect(run.status).toBe(0);
      // the push run failed: its suite is not asked
      expect(verdictCalls(run.calls)).toEqual(verdictLookup(v.head()).slice(0, 1));
      expect(builds(run.calls)).toEqual([]);
      expect(run.generation).toBe(`${OLD}-1`);
      expect(run.log).toContain(`main ${v.head().slice(0, 9)}'s CI verdict is failed`);
      expect(v.applied()).toEqual([]);
    } finally {
      v.cleanup();
    }
  });

  it("refuses a CI verdict that another app or another workflow's run reported", () => {
    const v = vm({ gen: "old" });
    try {
      refusesEach(v, [
        ["checks", checksJson({ app: { id: 1, slug: "imitator" } })],
        ["checks", checksJson({ app: { id: 15368, slug: "imitator" } })],
        ["checks", checksJson({ check_suite: { id: 5 } })],
        ["runs", runsJson({ path: ".github/workflows/other.yml" })],
        ["runs", runsJson({ event: "merge_group" })],
        ["runs", runsJson({ head_branch: "other" })],
      ]);
    } finally {
      v.cleanup();
    }
  });

  it("applies nothing from a push run that is not completed with success, whatever verdict its suite shows", () => {
    const v = vm({ gen: "old" });
    try {
      // re-running after an earlier success, whose passed verdict is still listed
      refusesEach(v, [["runs", runsJson({ status: "in_progress", conclusion: null, run_attempt: 2 })]], "pending");
      // cancelled (or superseded) with an old passed verdict
      refusesEach(v, [["runs", runsJson({ conclusion: "cancelled" })]], "failed");
    } finally {
      v.cleanup();
    }
  });

  it("treats a partial or malformed answer as unreadable, never as a pass", () => {
    const v = vm({ gen: "old" });
    try {
      refusesEach(v, [
        ["checks", checksJson({}, 2)],
        ["runs", runsJson({}, 101)],
        ["checks", checksJson({ conclusion: undefined })],
        ["checks", checksJson({ status: undefined })],
        ["checks", checksJson({ app: undefined })],
        ["checks", checksJson({ head_sha: OLD })],
        ["runs", runsJson({ head_sha: OLD })],
        ["runs", runsJson({ check_suite_id: undefined })],
        ["runs", runsJson({ status: "" })],
        ["runs", runsJson({ conclusion: undefined })],
        ["checks", checksJson({ status: "" })],
        ["checks", checksJson({ status: "done" })],
        ["checks", '{"total_count":1,"check_runs":[{"name":"CI verdict","status":"completed","conclusion":"success"'],
      ]);
    } finally {
      v.cleanup();
    }
  });

  it("waits for a pending or unreadable CI verdict, asking again only after ten minutes, then applies it once green", () => {
    const v = vm({ gen: "old" });
    try {
      for (const [state, said] of [["pending", "pending"], ["none", "pending"], ["rate-limited", "unreadable"]]) {
        rmSync(join(v.home, ".ovis-ci/main-verdict"), { force: true });
        v.verdict(state);
        const run = v.refresh();
        expect(run.status).toBe(0);
        expect(builds(run.calls)).toEqual([]);
        expect(run.generation).toBe(`${OLD}-1`);
        expect(run.log).toContain(`CI verdict is ${said}`);
      }
      // the same answer within ten minutes: no call, and nothing logged again
      const before = readFileSync(join(v.home, ".ovis-ci/runner.log"), "utf8");
      v.verdict("success");
      const quiet = v.refresh();
      expect(verdictCalls(quiet.calls)).toEqual([]);
      expect(quiet.log).toBe(before.trim());
      expect(quiet.generation).toBe(`${OLD}-1`);
      const past = new Date(Date.now() - 11 * 60_000);
      utimesSync(join(v.home, ".ovis-ci/main-verdict"), past, past);
      const green = v.refresh();
      expect(verdictCalls(green.calls)).toEqual(verdictLookup(v.head()));
      expect(treeOf(green.generation)).toBe(v.tree());
      expect(v.applied().map((row) => row[1])).toEqual([v.head()]);
    } finally {
      v.cleanup();
    }
  });

  it("builds the pinned commit even when main moved, without asking for main's verdict", () => {
    const v = vm({ gen: "old" });
    try {
      v.commit("Dockerfile", "pinned\n");
      const pinned = v.head(), pinnedTree = v.tree();
      v.commit("Dockerfile", "moved\n");
      v.verdict("failure");
      v.pin(`${pinned}\n`);
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(verdictCalls(run.calls)).toEqual([]);
      expect(v.tree()).not.toBe(pinnedTree);
      expect(treeOf(run.generation)).toBe(pinnedTree);
      expect(v.tree(pinned)).toBe(pinnedTree);
      expect(v.applied().map((row) => row.slice(1))).toEqual([[pinned, pinnedTree, run.generation]]);
      expect(builds(v.refresh().calls)).toEqual([]);
    } finally {
      v.cleanup();
    }
  });

  it("keeps this script when the pinned commit's copy does not know the pin, and builds the rest of that commit", () => {
    const v = vm({ gen: "old" });
    try {
      v.commit("vm-runner.sh", "#!/bin/bash\necho a copy that follows main\n");
      const pinned = v.head(), pinnedTree = v.tree();
      v.commit("Dockerfile", "moved\n");
      v.pin(`${pinned}\n`);
      const script = readFileSync(join(v.home, "vm-runner.sh"), "utf8");
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(readFileSync(join(v.home, "vm-runner.sh"), "utf8")).toBe(script);
      expect(treeOf(run.generation)).toBe(pinnedTree);
      expect(run.log).toContain("does not know the pin");
      expect(builds(v.refresh().calls)).toEqual([]);
    } finally {
      v.cleanup();
    }
  });

  it("pauses on a pin file that is anything but one sha with at most one newline", () => {
    const v = vm({ gen: "old" });
    try {
      v.commit("Dockerfile", "pinned\n");
      const pinned = v.head();
      for (const content of [`${pinned.slice(0, 20)}\n${pinned.slice(20)}\n`, `${pinned} \n`, `${pinned}\n\n`, `\n${pinned}`, ` ${pinned}`, `${pinned}\r\n`]) {
        v.pin(content);
        const run = v.refresh();
        expect({ content, status: run.status, builds: builds(run.calls), generation: run.generation }).toEqual({ content, status: 0, builds: [], generation: `${OLD}-1` });
      }
      v.pin(pinned);
      expect(treeOf(v.refresh().generation)).toBe(v.tree(pinned));
    } finally {
      v.cleanup();
    }
  });

  it("publishes no generation whose applied.tsv line could not be written", () => {
    const v = vm({ gen: "old" });
    try {
      mkdirSync(join(v.home, ".ovis-ci/applied.tsv"));
      const run = v.refresh();
      expect(run.status).toBe(1);
      expect(run.generation).toBe(`${OLD}-1`);
      expect(run.log).toContain("could not be logged");
    } finally {
      v.cleanup();
    }
  });

  it("pauses every refresh while the pin file holds no commit, logging why once", () => {
    const v = vm({ gen: "old" });
    try {
      v.pin("");
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(run.calls).toEqual([]);
      expect(run.generation).toBe(`${OLD}-1`);
      expect(run.log).toContain(".ovis-runner-pin holds no commit");
      expect(v.refresh().log).toBe(run.log);
    } finally {
      v.cleanup();
    }
  });

  it("resumes following main's green commits once the pin file is removed", () => {
    const v = vm({ gen: "old" });
    try {
      v.pin("");
      expect(builds(v.refresh().calls)).toEqual([]);
      rmSync(join(v.home, ".ovis-runner-pin"));
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(verdictCalls(run.calls)).toEqual(verdictLookup(v.head()));
      expect(treeOf(run.generation)).toBe(v.tree());
    } finally {
      v.cleanup();
    }
  });

  it("logs a failed read of main and builds nothing", () => {
    const v = vm({ gen: "old" });
    try {
      const run = v.refresh(join(v.dir, "gone"));
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.generation).toBe(`${OLD}-1`);
      expect(run.log).toContain("refresh: could not read main");
    } finally {
      v.cleanup();
    }
  });

  it("keeps the previous generation when a CI-only VM's hook step fails, and finishes it on a later check", () => {
    const v = vm({ gen: "old", ciOnly: true });
    try {
      writeFileSync(join(v.dir, "fail-hook"), "");
      const failed = v.refresh();
      expect(failed.status).toBe(1);
      expect(failed.generation).toBe(`${OLD}-1`);
      // tried again once the 30 minutes have passed, then complete
      rmSync(join(v.dir, "fail-hook"));
      const past = new Date(Date.now() - 31 * 60_000);
      utimesSync(join(v.home, ".ovis-ci/refresh-failed"), past, past);
      const retried = v.refresh();
      expect(retried.status).toBe(0);
      expect(builds(retried.calls)).toHaveLength(2);
      expect(v.image(`ovis-hook-test:gen-${retried.generation}`)).toBeDefined();
      expect(treeOf(retried.generation)).toBe(v.tree());
    } finally {
      v.cleanup();
    }
  });

  it("leaves a generation's parts as they were when a forced rebuild of it fails", () => {
    const v = vm({ ciOnly: true });
    try {
      expect(v.refresh().status).toBe(0);
      const live = v.generation();
      const parts = () => [v.image(`herdr-ci-runner:gen-${live}`), v.image(`ovis-hook-test:gen-${live}`)];
      const before = parts();
      writeFileSync(join(v.dir, "fail-hook"), "");
      const forced = v.run(["refresh", "force"]);
      expect(forced.status).toBe(1);
      expect(builds(forced.calls)).not.toEqual([]);
      expect(forced.generation).toBe(live);
      expect(parts()).toEqual(before);
    } finally {
      v.cleanup();
    }
  });

  it("starts a listener on one generation for every part when the update failed after its runner part", () => {
    const v = vm({ gen: "old", ciOnly: true });
    try {
      writeFileSync(join(v.dir, "fail-bun"), "");
      writeFileSync(join(v.dir, "late-start"), "");
      const run = v.run(["supervise"]);
      const fresh = v.tree();
      // the runner part of main's tree was built, the rest failed: the generation is still the old one
      expect(builds(run.all)).toContainEqual(expect.stringContaining(` -t herdr-ci-runner:gen-${fresh}-`));
      expect(run.generation).toBe(`${OLD}-1`);
      // and the listener takes both its parts from it, by id
      expect(run.all).toContain(`image inspect -f {{.Id}} herdr-ci-runner:gen-${OLD}-1`);
      expect(run.all).toContain(`image inspect -f {{.Id}} ovis-hook-test:gen-${OLD}-1`);
      const proxy = run.all.find((call) => call.startsWith("sudo setsid "));
      expect(proxy).toContain(`${v.opt}/gen-${OLD}-1/bun`);
      expect(proxy).toContain("sha256:img-published-hook");
      // the proxy answered, and the listener was created on the old generation's runner image, then started
      const create = run.all.find((call) => call.startsWith("create "));
      expect(create).toContain(" sha256:img-published-runner -c ");
      expect(create).toContain(`HOOK_DOCKER_HOST=unix://${v.root}/run/ovis-hook-docker/docker.sock`);
      expect(run.all).toContain("start -a ovis-vm-job");
    } finally {
      v.cleanup();
    }
  });

  it("rebuilds a CI-only VM's generation whose hook image is gone, rather than calling it current", () => {
    const v = vm({ gen: "current", ciOnly: true });
    try {
      rmSync(join(v.dir, "images", `ovis-hook-test_gen-${v.tree()}-1`));
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(builds(run.calls)).toHaveLength(2);
      expect(run.generation).not.toBe(`${v.tree()}-1`);
      expect(v.image(`ovis-hook-test:gen-${run.generation}`)).toBeDefined();
    } finally {
      v.cleanup();
    }
  });

  it("names herdr-ci-runner:local on a later refresh when the build could not", () => {
    const v = vm({ gen: "old" });
    try {
      writeFileSync(join(v.dir, "fail-tag"), "");
      const built = v.refresh();
      expect(builds(built.calls)).toHaveLength(1);
      expect(treeOf(built.generation)).toBe(v.tree());
      expect(built.log).toContain("could not be named herdr-ci-runner:local");
      expect(v.label("herdr-ci-runner:local")).toBe(OLD);
      rmSync(join(v.dir, "fail-tag"));
      const repaired = v.refresh();
      expect(repaired.status).toBe(0);
      expect(builds(repaired.calls)).toEqual([]);
      expect(repaired.calls).toContain(`tag herdr-ci-runner:gen-${built.generation} herdr-ci-runner:local`);
      expect(v.idOf("herdr-ci-runner:local")).toBe(v.idOf(`herdr-ci-runner:gen-${built.generation}`));
    } finally {
      v.cleanup();
    }
  });

  it("removes only the older generations nothing uses, by image id and proxy path", () => {
    const v = vm();
    const gens: string[] = [];
    let proxy: ReturnType<typeof Bun.spawn> | undefined;
    try {
      for (const text of ["a", "b", "d", "c"]) {
        v.commit("Dockerfile", `${text}\n`);
        expect(v.refresh().status).toBe(0);
        gens.push(v.generation());
      }
      const [byContainer, byProxy, unused, live] = gens;
      // a container (created, running or stopped) of the first one's runner image, and a proxy run from the second's
      writeFileSync(join(v.dir, "users"), `${v.idOf(`herdr-ci-runner:gen-${byContainer}`)}\n`);
      proxy = Bun.spawn(["bash", "-c", `exec -a ${v.opt}/gen-${byProxy}/bun ${realSleep} 60`], { stdout: "ignore", stderr: "ignore" });
      const run = v.run(["supervise"]);
      expect(run.generation).toBe(live);
      const removed = run.all.filter((call) => call.startsWith("rmi ") || /^sudo (rm|find) /.test(call)).join("\n");
      expect(removed).toContain(`herdr-ci-runner:gen-${unused}`);
      expect(removed).not.toContain(byContainer);
      expect(removed).not.toContain(byProxy);
      expect(removed).not.toContain("-exec rm");
      expect(v.image(`herdr-ci-runner:gen-${byContainer}`)).toBeDefined();
      expect(v.image(`herdr-ci-runner:gen-${byProxy}`)).toBeDefined();
    } finally {
      proxy?.kill();
      v.cleanup();
    }
  });

  it("lets the refresh lock go when naming the new generation herdr-ci-runner:local does not answer", () => {
    const v = vm({ gen: "old" });
    try {
      writeFileSync(join(v.dir, "hang-tag"), "");
      const run = v.refresh();
      expect(run.status).toBe(1);
      expect(treeOf(run.generation)).toBe(v.tree());
      expect(run.log).toContain("could not be named herdr-ci-runner:local");
    } finally {
      v.cleanup();
    }
  }, 20_000);

  it("lets the refresh lock go and keeps the previous generation when copying the hook test's bun does not answer", () => {
    const v = vm({ gen: "old", ciOnly: true });
    try {
      writeFileSync(join(v.dir, "hang-bun"), "");
      const run = v.refresh();
      expect(run.status).toBe(1);
      expect(run.generation).toBe(`${OLD}-1`);
      expect(run.log).toContain("hook test's image, proxy or bun");
    } finally {
      v.cleanup();
    }
  }, 20_000);

  it("reports, rather than trusts, an alias check whose image ids cannot be read", () => {
    const v = vm({ gen: "current" });
    try {
      rmSync(join(v.dir, "images/herdr-ci-runner_local"));
      writeFileSync(join(v.dir, "no-ids"), "");
      const unread = v.refresh();
      expect(unread.status).toBe(1);
      expect(unread.log).toContain("could not read the image id of generation");
      expect(v.image("herdr-ci-runner:local")).toBeUndefined();
      rmSync(join(v.dir, "no-ids"));
      const repaired = v.refresh();
      expect(repaired.status).toBe(0);
      expect(repaired.calls).toContain(`tag herdr-ci-runner:gen-${v.tree()}-1 herdr-ci-runner:local`);
      expect(v.idOf("herdr-ci-runner:local")).toBe(v.idOf(`herdr-ci-runner:gen-${v.tree()}-1`));
    } finally {
      v.cleanup();
    }
  });

  it("keeps an older generation whose listed image cannot be inspected", () => {
    const v = vm();
    try {
      const gens: string[] = [];
      for (const text of ["a", "b", "c"]) {
        v.commit("Dockerfile", `${text}\n`);
        expect(v.refresh().status).toBe(0);
        gens.push(v.generation());
      }
      const [uninspectable, unused, live] = gens;
      writeFileSync(join(v.dir, "uninspectable"), `herdr-ci-runner:gen-${uninspectable}\n`);
      const run = v.run(["supervise"]);
      expect(run.generation).toBe(live);
      const removed = run.all.filter((call) => call.startsWith("rmi ")).join("\n");
      expect(removed).toContain(`herdr-ci-runner:gen-${unused}`);
      expect(removed).not.toContain(uninspectable);
    } finally {
      v.cleanup();
    }
  });

  it("lets the refresh lock go when removing the last job container does not answer", () => {
    const v = vm({ gen: "current" });
    try {
      writeFileSync(join(v.dir, "hang-rm"), "");
      const run = v.run(["supervise"]);
      expect(run.log).toContain("removing the last job container ran out of time");
      expect(run.all).toContain("slept with the refresh lock free");
      expect(run.all.filter((call) => call.startsWith("create "))).toEqual([]);
    } finally {
      v.cleanup();
    }
  }, 20_000);

  it("lets the refresh lock go when the listener's container is not created in time", () => {
    const v = vm({ gen: "current" });
    try {
      writeFileSync(join(v.dir, "hang-create"), "");
      const run = v.run(["supervise"]);
      expect(run.log).toContain("could not be created in time");
      expect(run.all).toContain("slept with the refresh lock free");
    } finally {
      v.cleanup();
    }
  }, 20_000);

  it("swaps in main's vm-runner.sh and runs it to build", () => {
    const v = vm({ gen: "current" });
    try {
      const newer = readFileSync(vmRunner, "utf8") + "# a newer copy\n";
      v.commit("vm-runner.sh", newer);
      const run = v.refresh();
      expect(run.status).toBe(0);
      expect(readFileSync(join(v.home, "vm-runner.sh"), "utf8")).toBe(newer);
      expect(existsSync(join(v.home, "vm-runner.sh.new"))).toBe(false);
      expect(builds(run.calls)).toHaveLength(1);
      expect(treeOf(run.generation)).toBe(v.tree());
    } finally {
      v.cleanup();
    }
  });

  it("has a supervisor whose file a manual refresh replaced run the new copy before its next listener", () => {
    const v = vm();
    try {
      v.commit("vm-runner.sh", v.marked());
      v.publish(v.tree());
      // the refresh replaces the file while this supervisor waits out a container
      writeFileSync(join(v.dir, "swap-on-wait"), v.marked(), { mode: 0o755 });
      const run = v.run(["supervise"]);
      // the new copy runs, and without the refresh lock
      expect(readFileSync(join(v.home, "new-copy-supervises"), "utf8").trim()).toBe("free");
      expect(run.status).toBe(0);
      expect(builds(run.calls)).toEqual([]);
    } finally {
      v.cleanup();
    }
  });

  it("has a refresh that comes while the supervisor starts a listener wait until that listener started", () => {
    const v = vm({ gen: "current" });
    try {
      writeFileSync(join(v.dir, "swap-on-firewall"), v.marked(), { mode: 0o755 });
      const run = v.run(["supervise"]);
      expect(run.all).toContain("refresh waited");
      expect(run.all).not.toContain("refresh replaced the script");
      expect(run.all).toContain("listener with the lock held");
      expect(run.all).toContainEqual(expect.stringContaining(" sha256:img-published-runner -c "));
    } finally {
      v.cleanup();
    }
  });

  it("has a supervisor whose file was replaced while it started run the new copy", () => {
    const v = vm();
    try {
      v.commit("vm-runner.sh", v.marked());
      v.publish(v.tree());
      // replaced after bash opened this copy and before the script read its own path
      writeFileSync(join(v.dir, "swap-on-readlink"), v.marked(), { mode: 0o755 });
      const run = v.run(["supervise"]);
      expect(existsSync(join(v.home, "new-copy-supervises"))).toBe(true);
      expect(run.status).toBe(0);
    } finally {
      v.cleanup();
    }
  });

  it("does not supervise when the script bash runs cannot be read", () => {
    const v = vm({ gen: "current" });
    try {
      const run = v.run(["supervise"], { inline: true });
      expect(run.status).toBe(1);
      expect(run.log).toContain("cannot read the script bash runs");
      expect(run.all.filter((call) => call.startsWith("create "))).toEqual([]);
    } finally {
      v.cleanup();
    }
  });
});

describe("self-hosted runner image", () => {
  // Self-hosted jobs never download a browser (scripts/ci-chromium.sh): the lockfile's playwright-core finds its
  // Chromium only if the image installed that version's.
  it("carries the Chromium of the lockfile's playwright-core", () => {
    const dockerfile = readFileSync(fileURLToPath(new URL("./self-hosted-runner/Dockerfile", import.meta.url)), "utf8");
    const lock = readFileSync(fileURLToPath(new URL("../bun.lock", import.meta.url)), "utf8");
    const imageVersions = dockerfile.match(/^ARG PLAYWRIGHT_VERSIONS="([^"]+)"$/m)?.[1].split(" ");
    const lockVersion = lock.match(/"playwright-core": \["playwright-core@([^"]+)"/)?.[1];
    expect(lockVersion).toBeDefined();
    expect(imageVersions).toContain(lockVersion);
  });

  // Self-hosted jobs never download Bun either (scripts/ci-preinstalled-tools.sh): setup-ci's bun-version is the
  // image's own Bun or one of the others it carries, each pinned by the checksum of its release archive.
  it("carries the Bun setup-ci asks for", () => {
    const dockerfile = readFileSync(fileURLToPath(new URL("./self-hosted-runner/Dockerfile", import.meta.url)), "utf8");
    const setupCi = readFileSync(fileURLToPath(new URL("../.github/actions/setup-ci/action.yml", import.meta.url)), "utf8");
    const own = dockerfile.match(/^ARG BUN_VERSION=(\S+)$/m)?.[1];
    const more = dockerfile.match(/^ARG BUN_MORE_VERSIONS="([^"]*)"$/m)?.[1].split(" ").filter(Boolean);
    const asked = setupCi.match(/bun-version:\n(?: {4}.*\n)*? {4}default: '([^']+)'/)?.[1];
    expect(own).toBeDefined();
    expect(more).toBeDefined();
    for (const pin of more!) expect(pin).toMatch(/^\d+\.\d+\.\d+:[0-9a-f]{64}$/);
    expect(more!.map((pin) => pin.split(":")[0])).not.toContain(own);
    expect(asked).toBeDefined();
    expect([own, ...more!.map((pin) => pin.split(":")[0])]).toContain(asked);
  });

  // a bash script, with POSIX executables for its fake Bun, as on the Linux runners it serves
  describe.skipIf(process.platform === "win32")("ci-preinstalled-tools.sh's Bun", () => {
    const script = fileURLToPath(new URL("./ci-preinstalled-tools.sh", import.meta.url));
    const fakeBun = (dir: string, version: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "bun"), `#!/bin/sh\necho ${version}\n`);
      chmodSync(join(dir, "bun"), 0o755);
    };
    const run = (expected: string, more: Record<string, string>) => {
      const root = mkdtempSync(join(tmpdir(), "ci-tools-"));
      try {
        fakeBun(join(root, "bin"), "1.4.4");
        for (const [folder, version] of Object.entries(more)) fakeBun(join(root, "more", folder), version);
        const githubPath = join(root, "github-path");
        writeFileSync(githubPath, "");
        const result = spawnSync("bash", [script], {
          encoding: "utf8",
          env: { PATH: `${join(root, "bin")}${delimiter}/usr/bin${delimiter}/bin`, RUNNER_OS: "Linux", RUNNER_ARCH: "X64", EXPECTED_BUN_VERSION: expected, CI_MORE_BUN_DIR: join(root, "more"), GITHUB_PATH: githubPath },
        });
        return { status: result.status, stderr: result.stderr, path: readFileSync(githubPath, "utf8").replaceAll(root, "<root>") };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };

    it("takes the image's own Bun as it is", () => {
      expect(run("1.4.4", { "1.4.5": "1.4.5" })).toEqual({ status: 0, stderr: "", path: "" });
    });

    it("puts another Bun the image carries first on PATH", () => {
      expect(run("1.4.5", { "1.4.5": "1.4.5" })).toEqual({ status: 0, stderr: "", path: "<root>/more/1.4.5\n" });
    });

    it("refuses a Bun the image does not carry, or one that says another version", () => {
      for (const more of [{}, { "1.4.5": "1.4.6" }]) {
        const result = run("1.4.5", more);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("The runner image must provide Bun 1.4.5.");
        expect(result.path).toBe("");
      }
    });
  });
});
