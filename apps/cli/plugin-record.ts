/**
 * The server a start recorded (server.pid and server.owner): whether that pid is still it, and the lifecycle turn a start
 * or stop takes before it changes the record.
 */
import { acquireOwnerDirectory, guardPath, type OwnerLease } from "../host/platform/owner-guard.ts";
import { parseBirth, readProcessBirth, recordedBirthMatch } from "../host/platform/process-owner.ts";
import { writeStateDocument } from "../host/platform/state-document.ts";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { uptime } from "node:os";
import { LIFECYCLE_LOCK, OWNER_FILE, PID_FILE, pidIn } from "./plugin-context.ts";

const LIFECYCLE_BUSY = "another start or stop of Ovis is running";

/** longer than a start holds the lock (its port wait and its readiness wait, 20 s each) or a stop does */
const LIFECYCLE_WAIT_MS = 60_000;

export function recordedPid(): number | null {
  return pidIn(PID_FILE);
}

export function provedServer(): number | null {
  const pid = recordedPid();
  // an exited server its parent has not reaped yet still answers signal 0, with its birth
  if (pid === null || liveProcess(pid) === false) return null;
  return recordedServer(pid) === "ours" ? pid : null;
}

export function recordedServer(pid: number): "ours" | "replaced" | "unrecorded" {
  let owner = null as { pid?: unknown; birth?: unknown; birth_unknown?: unknown } | null;
  let recordedAt = 0;
  try {
    owner = JSON.parse(readFileSync(OWNER_FILE, "utf8")) as typeof owner;
    recordedAt = statSync(OWNER_FILE).mtimeMs;
  } catch {}
  if (owner?.pid !== pid) return "unrecorded";
  const now = readProcessBirth(pid);
  if (now.state === "absent") return "replaced";
  // a recorded birth alone decides (Linux's carries the boot id): the wall clock can step forward
  // (NTP on a PC without a clock of its own, a resumed VM) and make a live server look older than this boot
  const birth = parseBirth(owner.birth);
  if (birth !== null && birth.platform === process.platform) return recordedBirthMatch(pid, birth, now) === "other" ? "replaced" : "ours";
  if (owner.birth_unknown !== true) return "unrecorded";
  return birthlessReplaced(recordedAt, now.state === "identified" && startedAfter(now.birth.value, recordedAt)) ? "replaced" : "ours";
}

/** A record start wrote without a birth names another process now: it is from before this boot, or that process started after it. */
export function birthlessReplaced(recordedAt: number, startedAfterRecord: boolean): boolean {
  return recordedAt < Date.now() - uptime() * 1000 - 1000 || startedAfterRecord;
}

/**
 * Whether the recorded pid is positively the server start recorded: the owner record names this pid and its birth (the
 * start time, with the boot id on Linux), and the live process has that same birth now. A bare pid file (a 0.5.9 record
 * after a reboot), a record without a birth, or a birth that cannot be read now proves nothing, so `stop` signals none of them.
 */
export function provenServer(pid: number): boolean {
  try {
    const owner = JSON.parse(readFileSync(OWNER_FILE, "utf8")) as { pid?: unknown; birth?: unknown };
    const birth = parseBirth(owner.birth);
    if (owner.pid !== pid || birth === null || birth.platform !== process.platform) return false;
    return recordedBirthMatch(pid, birth) === "same";
  } catch { return false; }
}

/**
 * Whether the live process start recorded, by its pid and birth, is the server of `url`: a loopback address on the port
 * recorded with it. The record is this account's own file, so another account's program on that port is never taken for it.
 */
export function provedServerAt(url: string): boolean {
  const pid = recordedPid();
  if (pid === null || liveProcess(pid) === false || !provenServer(pid)) return false;
  try {
    const { hostname, port, protocol } = new URL(url);
    if (hostname !== "[::1]" && hostname !== "localhost" && !/^127\.\d+\.\d+\.\d+$/.test(hostname)) return false;
    return (JSON.parse(readFileSync(OWNER_FILE, "utf8")) as { port?: unknown }).port === Number(port || (protocol === "https:" ? 443 : 80));
  } catch { return false; }
}

function startedAfter(birth: string, time: number): boolean {
  if (process.platform === "win32") return Number(birth) > time;
  if (process.platform === "darwin") {
    // `ps -o lstart` under TZ=UTC, to the second: "Wed Oct 21 17:41:40 2026"
    const [, month, day, clock, year] = birth.split(" ");
    return Date.parse(`${month} ${day} ${year} ${clock} UTC`) > time + 1000;
  }
  return false; // Linux: ticks after boot; a reused pid within one boot needs the pid space to wrap
}

export async function takeTurn(): Promise<OwnerLease | string> {
  // the lock reports a guard it cannot open as a start in progress: a state dir this user cannot
  // write would then be waited on for a minute, and its message would name a lock nobody holds
  try { closeSync(openSync(guardPath(LIFECYCLE_LOCK), "a", 0o600)); }
  catch (error) { return `${guardPath(LIFECYCLE_LOCK)} could not be opened: ${(error as Error).message}`; }
  const deadline = Date.now() + LIFECYCLE_WAIT_MS;
  let said = false;
  for (;;) {
    try {
      // never blocked on the lock's native guard: a holder stopped while it holds it would outlast the deadline
      return acquireOwnerDirectory(LIFECYCLE_LOCK, { running: LIFECYCLE_BUSY, starting: LIFECYCLE_BUSY }, {}, { wait: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith(LIFECYCLE_BUSY)) return message;
      if (Date.now() >= deadline) return `${message} and did not finish within ${LIFECYCLE_WAIT_MS / 1000}s; if none is running, remove ${LIFECYCLE_LOCK}`;
      if (!said) process.stdout.write(`${message}; waiting for it to finish\n`);
      said = true;
    }
    await Bun.sleep(250);
  }
}

/** Written whole or not at all, and flushed before it replaces the old one: a reader never finds half a record, nor an empty one after a power cut. */
export function writeRecord(file: string, text: string): void {
  writeStateDocument(file, text, false);
}

export function forgetServer(pid: number): void {
  try { if (Number(readFileSync(PID_FILE, "utf8").trim()) === pid) rmSync(PID_FILE, { force: true }); } catch {}
  try { if ((JSON.parse(readFileSync(OWNER_FILE, "utf8")) as { pid?: unknown }).pid === pid) rmSync(OWNER_FILE, { force: true }); } catch {}
}

/**
 * Whether a process (a pid) or process group (a negative pgid) has a member that has not exited,
 * from /proc: a zombie, exited but not yet reaped by its parent, still answers `kill(pid, 0)`.
 * null without /proc (macOS), where signal 0 is all there is.
 */
export function liveProcess(target: number): boolean | null {
  if (!existsSync("/proc/self/stat")) return null;
  // "<pid> (<comm>) <state> <ppid> <pgrp> ...": comm may hold spaces and parens
  const stat = (pid: string): { state: string; group: number } | null => {
    try {
      const fields = readFileSync(`/proc/${pid}/stat`, "utf8");
      const [state, , group] = fields.slice(fields.lastIndexOf(")") + 2).split(" ");
      return { state: state!, group: Number(group) };
    } catch {
      return null;
    }
  };
  if (target > 0) {
    const own = stat(String(target));
    return own !== null && own.state !== "Z";
  }
  return readdirSync("/proc").some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    const member = stat(pid);
    return member !== null && member.group === -target && member.state !== "Z";
  });
}
