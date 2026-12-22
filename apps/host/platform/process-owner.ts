/**
 * Who owns a startup lock or a bridge descriptor, proved by the owner's birth rather than its PID:
 * a crashed owner's PID can belong to an unrelated process later, and that process must neither
 * block a restart nor be signalled (only signal 0 ever probes it). A birth is the kernel's own
 * start record, read the same way every time; elapsed-time estimates are never compared.
 * Everything here is synchronous, so it can run inside the owner guard (apps/host/platform/owner-guard.ts).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { windowsProcessStarted } from "./windows-processes.ts";

/**
 * `source` (Windows only) says which reading gave `value`: the process's own handle, or CIM, whose local-time conversion
 * can be an hour off the handle's for a process started in the hour repeated as daylight saving time ends. A Windows
 * birth without one was recorded through CIM by a version before #6529.
 */
export interface ProcessBirth { platform: string; value: string; source?: "handle" | "cim" }
/** `generation` is fresh for every acquisition, so a later owner with the same PID is never mistaken for this one. */
export interface OwnerRecord { pid: number; generation: string; birth?: ProcessBirth }
export type BirthReading = { state: "absent" } | { state: "identified"; birth: ProcessBirth } | { state: "unknown" };

/** Field 22 of /proc/<pid>/stat (start time in clock ticks after boot), counted after the last ") " because the command name may hold one. */
function linuxStartTicks(stat: string): string | null {
  const end = stat.lastIndexOf(") ");
  if (end < 0) return null;
  const ticks = stat.slice(end + 2).split(" ")[19];
  return ticks !== undefined && /^\d+$/.test(ticks) ? ticks : null;
}

/** `ps -o lstart=` under LC_ALL=C and TZ=UTC, e.g. "Wed Oct 21 17:41:40 2026". */
export function parseLstart(text: string): string | null {
  const value = text.trim().replace(/\s+/g, " ");
  return /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(value) ? value : null;
}

/** Signal 0 sends nothing: ESRCH proves the PID free, EPERM means someone else's process runs there. */
export function probeProcess(pid: number): "absent" | "running" | "denied" {
  try {
    process.kill(pid, 0);
    return "running";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ESRCH" ? "absent" : code === "EPERM" ? "denied" : "running";
  }
}

/**
 * The creation time CIM gives `pid`, in ms, as every version before #6529 recorded a Windows birth: null when none is
 * read. CIM has it also for a process this user cannot open (a SYSTEM, elevated or other session's process), which
 * Get-Process StartTime throws for unless it runs elevated.
 */
export function windowsCimBirth(pid: number): string | null {
  try {
    const ps = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command",
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue; if ($p -and $p.CreationDate) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }`],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000, windowsHide: true });
    const value = ps.exitCode === 0 ? ps.stdout.toString().trim() : "";
    return /^\d+$/.test(value) ? value : null;
  } catch { return null; }
}

function birthValue(pid: number): Pick<ProcessBirth, "value" | "source"> | null {
  try {
    if (process.platform === "linux") {
      const ticks = linuxStartTicks(readFileSync(`/proc/${pid}/stat`, "utf8"));
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return ticks && boot ? { value: `${boot}:${ticks}` } : null;
    }
    if (process.platform === "darwin") {
      const ps = Bun.spawnSync(["/bin/ps", "-o", "lstart=", "-p", String(pid)], {
        stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      });
      const value = ps.exitCode === 0 ? parseLstart(ps.stdout.toString()) : null;
      return value === null ? null : { value };
    }
    if (process.platform === "win32") {
      // the creation time Windows records for the process, through its handle as the process table and the stop read it
      // (windows-processes.ts). A PowerShell WMI query took seconds, and up to its 10 s limit on a busy PC, while the start,
      // the supervisor and the server each waited on one before Ovis could answer (#6529)
      let started: number | undefined;
      try { started = windowsProcessStarted(pid); } catch {}
      if (started !== undefined) return { value: String(started), source: "handle" };
      const cim = windowsCimBirth(pid);
      return cim === null ? null : { value: cim, source: "cim" };
    }
  } catch {}
  return null;
}

export function readProcessBirth(pid: number): BirthReading {
  if (probeProcess(pid) === "absent") return { state: "absent" };
  const found = birthValue(pid);
  if (found !== null) return { state: "identified", birth: { platform: process.platform, ...found } };
  return probeProcess(pid) === "absent" ? { state: "absent" } : { state: "unknown" };
}

let ownBirth: ProcessBirth | null | undefined;
export function newOwnerRecord(): OwnerRecord {
  if (ownBirth === undefined) {
    const reading = readProcessBirth(process.pid);
    ownBirth = reading.state === "identified" ? reading.birth : null;
  }
  return { pid: process.pid, generation: randomUUID(), ...(ownBirth ? { birth: ownBirth } : {}) };
}

/** The form each platform's birthValue writes; a recorded value of any other form cannot be compared. */
const BIRTH_FORMS: Record<string, (value: string) => boolean> = {
  linux: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:\d+$/.test(value),
  darwin: (value) => parseLstart(value) === value,
  win32: (value) => /^\d+$/.test(value),
};

export function parseBirth(birth: unknown): ProcessBirth | null {
  if (birth === null || typeof birth !== "object") return null;
  const { platform, value, source } = birth as Record<string, unknown>;
  if (typeof platform !== "string" || typeof value !== "string" || !Object.hasOwn(BIRTH_FORMS, platform)) return null;
  if (source !== undefined && !(platform === "win32" && (source === "handle" || source === "cim"))) return null;
  if (!BIRTH_FORMS[platform]!(value)) return null;
  return source === undefined ? { platform, value } : { platform, value, source };
}

export function parseOwnerRecord(text: string): OwnerRecord | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (value === null || typeof value !== "object") return null;
  const { pid, generation, birth } = value as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  if (typeof generation !== "string" || !generation || generation.length > 200) return null;
  if (birth === undefined) return { pid, generation };
  const parsed = parseBirth(birth);
  return parsed ? { pid, generation, birth: parsed } : null;
}

export type BirthMatch = "same" | "other" | "absent" | "unknown";

/**
 * Whether `pid` still runs the process whose birth was recorded: "other" only when that is proved, "unknown" when it
 * cannot be told. Only births of one source (ProcessBirth) are compared: CIM's local-time conversion can be an hour off
 * the handle's time for a process started in the hour repeated as daylight saving time ends (apps/cli/plugin-stop.ts).
 * A CIM birth (one recorded before #6529, or where the handle could not be read) read now through the handle is the
 * same process where the two are equal, as they are outside that hour (no PowerShell then, #6529); otherwise it is
 * checked against CIM's reading now, and one that cannot be read proves nothing. A handle birth read now only through CIM
 * (this user cannot open the process now) proves another process only when the two are more than an hour apart. No
 * difference in time is ever taken as the same process. `reading` is the birth read now, `legacy` CIM's reader (null
 * where there is none).
 */
export function recordedBirthMatch(pid: number, recorded: ProcessBirth, reading: BirthReading = readProcessBirth(pid),
  legacy: ((pid: number) => string | null) | null = process.platform === "win32" ? windowsCimBirth : null): BirthMatch {
  if (reading.state !== "identified") return reading.state;
  const was = birthSource(recorded), now = birthSource(reading.birth);
  if (was === now) return reading.birth.value === recorded.value ? "same" : "other";
  if (was === "handle") return Math.abs(Number(reading.birth.value) - Number(recorded.value)) <= HOUR_MS ? "unknown" : "other";
  if (reading.birth.value === recorded.value) return "same";
  if (legacy === null) return "other";
  const old = legacy(pid);
  return old === null ? "unknown" : old === recorded.value ? "same" : "other";
}

const HOUR_MS = 3_600_000;
const birthSource = (birth: ProcessBirth): string => birth.platform === "win32" ? birth.source ?? "cim" : birth.platform;

/**
 * Whether the recorded owner is proved gone: its PID is free, or a process of another birth runs
 * there (recordedBirthMatch). A matching birth, an unreadable one, a record without a birth (written by an older
 * version) and a malformed or foreign recorded birth all leave the owner live. A refused probe
 * (EPERM: another user's, a protected or another logon session's process) proves nothing by
 * itself, so the births decide then too: after a reboot or a forced shutdown such a process often
 * holds the old PID. `birth` is whatever was persisted: it is validated here, never trusted.
 */
export function ownerGone(owner: { pid: number; birth?: unknown }, match: typeof recordedBirthMatch = recordedBirthMatch): boolean {
  if (probeProcess(owner.pid) === "absent" || exitedUnreaped(owner.pid)) return true;
  const recorded = parseBirth(owner.birth);
  if (!recorded || recorded.platform !== process.platform) return false;
  const now = match(owner.pid, recorded);
  return now === "absent" || now === "other";
}

/** Linux: the process is in an uninterruptible sleep (state D), as while the kernel reads a page of it from disk. */
export function processInDeepSleep(pid: number): boolean {
  try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.startsWith("D "); }
  catch { return false; }
}

/**
 * Linux: the PID holds a process that has exited but whose parent has not reaped it yet (state Z).
 * It runs no code and holds nothing, whoever it was, yet it still answers signal 0 with its birth.
 */
export function exitedUnreaped(pid: number): boolean {
  if (process.platform !== "linux") return false;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[0] === "Z";
  } catch {
    return false;
  }
}

/**
 * A PID-only record from an older version: on Windows, a process that started after the record was
 * written is proved to be someone else (a forced shutdown skips cleanup and Windows hands the PID on).
 */
export function legacyOwnerReplaced(pid: number, recordedAt: number): boolean {
  if (process.platform !== "win32") return false;
  const reading = readProcessBirth(pid);
  return reading.state === "identified" && Number(reading.birth.value) > recordedAt;
}
