/**
 * `ovis stop`, and how a stop tells this plugin's server from another process.
 */
import { parseBirth, recordedBirthMatch, type ProcessBirth } from "../host/platform/process-owner.ts";
import { ENTRIES, entryCommand } from "../host/platform/entries.ts";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { platform } from "node:os";
import { basename, join, sep } from "node:path";
import { descendantProcesses, terminateWindowsTree, windowsArgv, windowsProcessTable } from "../host/platform/windows-processes.ts";
import { followSavedPort, origin, OWNER_FILE, PID_FILE, REQUESTED_STATE_DIR, ROOT, settleStateDir } from "./plugin-context.ts";
import { birthlessReplaced, forgetServer, liveProcess, provenServer, recordedPid, recordedServer, takeTurn } from "./plugin-record.ts";
import { appOnPort, health } from "./plugin-server.ts";

/** the supervisor gives its bridge 6 s to exit before it kills it */
const STOP_TIMEOUT_MS = 15_000;

const KILL_WAIT_MS = 3_000;

export async function stopSpawned(child: ReturnType<typeof spawn>): Promise<boolean> {
  const pid = child.pid!;
  const windows = platform() === "win32";
  try {
    if (windows) stopDependencies.terminateTree(pid);
    else process.kill(-pid, "SIGKILL");
  } catch {}
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const gone = (): boolean => {
    if (!exited()) return false;
    if (windows) return true;
    try { process.kill(-pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
    return liveProcess(-pid) === false;
  };
  const deadline = Date.now() + KILL_WAIT_MS;
  while (!gone() && Date.now() < deadline) await Bun.sleep(50);
  return gone();
}

type StopDependencies = {
  readonly isWindows: boolean;
  readonly processTable: typeof windowsProcessTable;
  readonly isAlive: (pid: number) => boolean;
  /** `started`: the creation time the stop verified, which the process must still have when it is ended */
  readonly terminateTree: (pid: number, started?: number) => { status: number | null; error: Error | undefined; stderr: string };
};

export const stopDependencies: StopDependencies = {
  isWindows: platform() === "win32",
  processTable: windowsProcessTable,
  isAlive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  },
  terminateTree: terminateWindowsTree,
};

/**
 * Whether a process (its executable and argv) is this plugin's server in either of the forms it runs in: the form this
 * process would start, Bun running the plugin checkout's apps/host/managed.ts (from source, as before the compiled server),
 * or the checkout's installed ovis-server(.exe) running its managed entry (apps/cli/plugin-launch.ts). So a stop run by
 * one form finds the server the other started, as after herdr plugin update moved the plugin to the binary. The Rust
 * launcher (crates/ovis-launcher) counts in each of those forms too: it runs the launch-plan entry, as the form named
 * by what follows its own path.
 */
export function startedByThisPlugin(path: string, argv: string[], env: Record<string, string | undefined> = process.env): boolean {
  if (/^ovis-launcher(\.exe)?$/i.test(basename(path))) return argv.length >= 3 && startsEntry(argv[1]!, argv.slice(1), "launch-plan", env);
  return startsEntry(path, argv, "managed", env);
}

function startsEntry(path: string, argv: string[], name: "managed" | "launch-plan", env: Record<string, string | undefined>): boolean {
  const same = (left: string | undefined, right: string) => left?.toLowerCase() === right.toLowerCase();
  if (same(path, process.execPath) && same(argv[1], entryCommand(name, ROOT)[1])) return true;
  const checkout = env["OVIS_PLUGIN_CHECKOUT"] || env["HERDR_PLUGIN_ROOT"];
  if (!checkout) return false;
  if (/^bun(\.exe)?$/i.test(basename(path))) {
    const runs = (file: string) => same(argv[1], join(checkout, file));
    if (runs(ENTRIES[name]) || runs(`server/${name}.ts`)) return true;
    if (name === "managed") {
      if (argv.length === 2 && (runs("server/index.ts") || runs("apps/host/index.ts"))) return true;
      // The same plugin entry is also used for status, stop, pairing and installation.
      if (argv.length === 3 && argv[2] === "start"
        && ["scripts/plugin.ts", "scripts/plugin-launch.ts", "apps/cli/plugin.ts", "apps/cli/plugin-launch.ts"].some(runs)) return true;
    }
  }
  const installed = `${join(checkout, ".ovis", "server").toLowerCase()}${sep}`;
  return argv[1] === name && path.toLowerCase().startsWith(installed) && /^ovis-server(\.exe)?$/i.test(basename(path));
}

/**
 * Returns once the server is gone. It stops answering at once, but its supervisor holds the
 * checkout's lock until the bridge under it exits, and a `start` before then finds that lock,
 * gives up, and leaves nothing running.
 *
 * `ifDown` (Ovis for Windows' Start, which stops a recorded server its status read as down): a start
 * may hold the lifecycle turn while its server comes up, so the server is asked again once this stop
 * has the turn, and one that answers by then is left running.
 */
export async function stop(dependencies: StopDependencies = stopDependencies, { ifDown = false } = {}): Promise<number> {
  if (!existsSync(REQUESTED_STATE_DIR) && recordedPid() === null) {
    process.stdout.write("Ovis is not running\n");
    return 0;
  }
  mkdirSync(REQUESTED_STATE_DIR, { recursive: true });
  const turn = await takeTurn();
  if (typeof turn === "string") {
    process.stderr.write(`could not stop Ovis: ${turn}\n`);
    return 1;
  }
  try {
    settleStateDir();
    if (ifDown) {
      followSavedPort();
      // the bridge's own answer, as the full one needs herdr: with herdr down the server still runs, and answers again once herdr is back
      if (await health() || await appOnPort()) {
        process.stdout.write(`Ovis already running at ${origin}\n`);
        return 0;
      }
    }
    return await stopInTurn(dependencies);
  } finally {
    turn.release();
  }
}

/** Ovis for Windows' Start goes on to start after this line (exit 0); it reports every stop that exits nonzero. */
function pidReused(pid: number): number {
  forgetServer(pid);
  process.stdout.write(`Ovis is not running (pid ${pid} now belongs to another process)\n`);
  return 0;
}

/** The owner record start wrote for `pid` on Windows: its creation time, or that it has none, and when it was written. */
function recordedWindowsOwner(pid: number): { birth: ProcessBirth | null; birthless: boolean; recordedAt: number } | null {
  try {
    const owner = JSON.parse(readFileSync(OWNER_FILE, "utf8")) as { pid?: unknown; birth?: unknown; birth_unknown?: unknown };
    if (owner.pid !== pid) return null;
    const birth = parseBirth(owner.birth);
    return { birth: birth?.platform === "win32" ? birth : null, birthless: owner.birth_unknown === true, recordedAt: statSync(OWNER_FILE).mtimeMs };
  } catch { return null; }
}

async function stopInTurn(dependencies: StopDependencies): Promise<number> {
  const pid = recordedPid();
  if (pid === null) {
    rmSync(PID_FILE, { force: true });
    process.stdout.write("Ovis is not running\n");
    return 0;
  }
  let target = dependencies.isWindows ? pid : -pid;
  if (dependencies.isWindows) {
    // A stale PID can belong to another app, or a newer instance of this plugin.
    const recordedAt = statSync(PID_FILE).mtimeMs;
    const processes = await dependencies.processTable();
    const owner = processes.find(row => row.pid === pid);
    // The identity start recorded (the pid and the creation time Windows gives it) decides, whichever installation
    // folder runs this stop: herdr plugin update builds the new version in a new one while the old server runs on.
    const record = recordedWindowsOwner(pid);
    const birth = record?.birth ?? null;
    // the native table's time is the handle's, its PowerShell fallback's CIM's: recordedBirthMatch compares like with like
    const match = birth !== null && owner?.started !== undefined
      ? recordedBirthMatch(pid, birth, { state: "identified", birth: { platform: "win32", value: String(owner.started), source: owner.startedFromCim ? "cim" : "handle" } })
      : null;
    const identified = owner?.started !== undefined && (birth !== null
      ? match === "same"
      : owner.started <= recordedAt && startedByThisPlugin(owner.path ?? "", windowsArgv(owner.commandLine ?? "")));
    // what recordedServer calls replaced, where the start goes on: a creation time recorded and read that differ, or a
    // record without one that is from before this boot or older than the process that holds the pid. An unread table proves nothing
    const reused = birth !== null
      ? match === "other"
      : record?.birthless === true && owner?.started !== undefined && birthlessReplaced(record.recordedAt, owner.started > record.recordedAt);
    if (reused) return pidReused(pid);
    if (!owner || !identified
      || !existsSync(PID_FILE) || statSync(PID_FILE).mtimeMs !== recordedAt
      || Number(readFileSync(PID_FILE, "utf8").trim()) !== pid) {
      process.stderr.write("could not verify the recorded Ovis process; it was left running and its pid file was kept\n");
      return 1;
    }
    const tree = [owner, ...descendantProcesses(processes, pid).flatMap(({ pid: memberPid }) => {
      const member = processes.find(row => row.pid === memberPid);
      return member ? [member] : [];
    })];
    // Windows has no Unix process groups or graceful SIGTERM: include the supervisor and bridge.
    // a handle whose creation time is not the table's ends nothing and fails the stop, keeping the record: the table's time
    // (CIM, through local time, where the table came from its PowerShell fallback) can be an hour off the handle's around
    // the end of daylight saving time
    const killed = dependencies.terminateTree(pid, owner.started);
    if (killed.status !== 0 && recordedPid() !== null) {
      process.stderr.write(`could not stop Ovis: ${killed.error?.message ?? killed.stderr.trim()}\n`);
      return 1;
    }
    const deadline = Date.now() + 10_000;
    let exited = false;
    while (Date.now() < deadline) {
      // the process table (a PowerShell query, seconds on a busy PC) only tells a reused number from
      // a member still running: once every number is free, the tree is gone without asking it
      const alive = tree.filter(member => dependencies.isAlive(member.pid));
      if (alive.length === 0) { exited = true; break; }
      const currentProcesses = await dependencies.processTable(Math.max(1, deadline - Date.now()));
      const running = alive.some(member => {
        if (!dependencies.isAlive(member.pid)) return false;
        const current = currentProcesses.find(row => row.pid === member.pid);
        return !(member.started !== undefined && current?.started !== undefined && current.started !== member.started);
      });
      if (!running) { exited = true; break; }
      await Bun.sleep(50);
    }
    if (!exited) {
      process.stderr.write("could not confirm Ovis stopped; its pid file was kept\n");
      return 1;
    }
    // Never send another kill to a number Windows may have reassigned after taskkill.
    if (existsSync(PID_FILE) && statSync(PID_FILE).mtimeMs === recordedAt
      && Number(readFileSync(PID_FILE, "utf8").trim()) === pid) rmSync(PID_FILE);
    // install.ps1 reads a stdout line starting `stopped ` as "this stop stopped a server" (scripts/plugin-stop-identity.test.ts pins it)
    process.stdout.write(`stopped Ovis (pid ${pid})\n`);
    return 0;
  } else {
    // the recorded server is gone and its pid is someone else's now: nothing of ours to signal.
    if (recordedServer(pid) === "replaced") return pidReused(pid);
    if (!provenServer(pid)) {
      if ((liveProcess(pid) ?? dependencies.isAlive(pid)) === false) {
        forgetServer(pid);
        process.stdout.write("Ovis is not running\n");
        return 0;
      }
      process.stderr.write([
        `could not confirm that pid ${pid} is this Ovis server, so nothing was signalled and its pid file was kept.`,
        `If it is an older Ovis, quit it where it runs (its herdr plugin's stop, or the window it runs in), or restart this PC.`,
        `To stop it by hand, first check what it is with: ps -p ${pid} -o command=`,
        `and only if that shows Ovis: kill ${pid}`,
      ].join("\n") + "\n");
      return 1;
    }
    try {
      process.kill(target, "SIGTERM");
    } catch {
      target = pid;
      process.kill(pid, "SIGTERM");
    }
  }
  const running = (): boolean => {
    try {
      process.kill(target, 0);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
    // an exited server its parent has not reaped yet still answers signal 0
    return liveProcess(target) ?? true;
  };
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (running() && Date.now() < deadline) await Bun.sleep(100);
  const killed = running();
  // a lone process (no group of its own) that exited and whose pid another process took meanwhile is not ours to kill
  const handedOn = killed && target === pid && recordedServer(pid) === "replaced";
  if (killed && !handedOn) {
    try { process.kill(target, "SIGKILL"); } catch {}
    // SIGKILL only asks: the lock is free, and a start can follow, once the group is gone
    const killDeadline = Date.now() + KILL_WAIT_MS;
    while (running() && Date.now() < killDeadline) await Bun.sleep(100);
    if (running()) {
      process.stderr.write(`Ovis (pid ${pid}) is still running after SIGKILL; its pid file is kept\n`);
      return 1;
    }
  }
  forgetServer(pid);
  // install.ps1 reads a stdout line starting `stopped ` as "this stop stopped a server" (scripts/plugin-stop-identity.test.ts pins it)
  process.stdout.write(`stopped Ovis (pid ${pid})${killed && !handedOn ? `; it was still running after ${STOP_TIMEOUT_MS / 1000}s, so it was killed` : ""}\n`);
  return 0;
}
