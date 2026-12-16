import { dlopen, FFIType, ptr } from "bun:ffi";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

/**
 * What runs under a pane's shell on Windows. herdr's pane.process_info names only the shell
 * there, even while a program runs in it (live-verified, herdr 0.9.3: gjc.exe was a child of
 * the pane's powershell.exe and not in foreground_processes), because Windows has no
 * foreground process group to ask. It does give `shell_pid`, and the bridge runs on that
 * PC, so the process table answers instead.
 */
export interface ProcessRow {
  pid: number; parent: number; path: string | null; commandLine: string | null;
  /** when the process started, in ms since 1970: Windows hands a finished process's number to the next one */
  started?: number;
  /** `started` came from CIM (the PowerShell table), not the process's handle (process-owner.ts ProcessBirth source) */
  startedFromCim?: true;
}

/** The Microsoft C runtime treats backslashes literally in the program name and as escapes only before a quote in later arguments. */
export function windowsArgv(commandLine: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i < commandLine.length) {
    while (commandLine[i] === " " || commandLine[i] === "\t") i++;
    if (i === commandLine.length) break;
    let word = "";
    let quoted = false;
    while (i < commandLine.length) {
      const char = commandLine[i]!;
      if (!quoted && (char === " " || char === "\t")) break;
      i++;
      if (char === "\\" && words.length > 0) {
        const start = i - 1;
        while (commandLine[i] === "\\") i++;
        const count = i - start;
        if (commandLine[i] !== '"') {
          word += commandLine.slice(start, i);
          continue;
        }
        word += "\\".repeat(Math.floor(count / 2));
        if (count % 2 === 1) { word += '"'; i++; }
      } else if (char === '"') {
        if (words.length > 0 && quoted && commandLine[i] === '"') { word += '"'; i++; }
        else quoted = !quoted;
      } else word += char;
    }
    words.push(word);
  }
  return words;
}

/**
 * Windows keeps a process's parent number after that parent exits, and hands
 * the number on: a process that started before the one now holding its parent's number is not its
 * child (when both starts are known), and neither is anything below it.
 */
export function descendantProcesses(rows: readonly ProcessRow[], pid: number): { pid: number; argv: string[] }[] {
  const found: { pid: number; argv: string[] }[] = [];
  const seen = new Set<number>([pid]);
  const started = new Map(rows.map((row) => [row.pid, row.started]));
  let level = [pid];
  while (level.length > 0) {
    const next: number[] = [];
    for (const row of rows) {
      if (!level.includes(row.parent) || seen.has(row.pid)) continue;
      const parentStarted = started.get(row.parent);
      if (row.started !== undefined && parentStarted !== undefined && row.started < parentStarted) continue;
      seen.add(row.pid);
      next.push(row.pid);
      const argv = windowsArgv(row.commandLine ?? "");
      found.push({ pid: row.pid, argv: row.path ? [row.path, ...argv.slice(1)] : argv });
    }
    level = next;
  }
  return found;
}

export function descendantArgv(rows: readonly ProcessRow[], pid: number): string[][] {
  return descendantProcesses(rows, pid).map((entry) => entry.argv);
}

export function parseProcessTable(json: string): ProcessRow[] {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return []; }
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((entry) => {
    if (entry === null || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const pid = row["ProcessId"], parent = row["ParentProcessId"];
    if (typeof pid !== "number" || typeof parent !== "number") return [];
    const started = row["Started"];
    return [{
      pid, parent, path: typeof row["ExecutablePath"] === "string" ? row["ExecutablePath"] : null, commandLine: typeof row["CommandLine"] === "string" ? row["CommandLine"] : null,
      ...(typeof started === "number" ? { started, startedFromCim: true as const } : {}),
    }];
  });
}

const TABLE_SCRIPT = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, ExecutablePath, CommandLine, @{n='Started';e={([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}} | ConvertTo-Json -Compress";

/** What the process table is read from: kernel32 and ntdll on a Windows PC, a stand-in in tests. */
export interface WindowsProcessApi {
  /** every process's number and its parent's (Toolhelp32), or null when the snapshot fails or ends early */
  list(): { pid: number; parent: number }[] | null;
  /** null when this user cannot open the process */
  open(pid: number): WindowsProcessHandle | null;
}

export interface WindowsProcessHandle {
  started(): number | undefined;
  /** the parent this process records, which the list's can differ from when the number was handed on since */
  parent(): number | undefined;
  path(): string | null;
  commandLine(): string | null;
  close(): void;
}

interface KnownProcess { started: number; parent: number | undefined; path: string | null; commandLine: string | null }

const knownProcesses = new Map<number, KnownProcess>();

/**
 * The process table without WMI (#5555): a full `Win32_Process` query with command lines took ~1.3 s of WmiPrvSE per
 * read. A process's parent, path and command line never change, so they are read once per number and start time (one
 * that could not be read is tried again next time); a number Windows handed on to a new process starts again. Every
 * detail of a row comes from the one handle, so a number handed on between the list and the open never mixes two
 * processes.
 */
export function nativeProcessRows(api: WindowsProcessApi, known = knownProcesses): ProcessRow[] | null {
  const listed = api.list();
  if (listed === null || listed.length === 0) return null;
  const rows = listed.map(({ pid, parent }): ProcessRow => {
    const handle = api.open(pid);
    if (handle === null) {
      known.delete(pid);
      return { pid, parent, path: null, commandLine: null };
    }
    try {
      const started = handle.started();
      if (started === undefined) {
        known.delete(pid);
        return { pid, parent: handle.parent() ?? parent, path: handle.path(), commandLine: handle.commandLine() };
      }
      let details = known.get(pid);
      if (details?.started !== started) {
        details = { started, parent: handle.parent(), path: handle.path(), commandLine: handle.commandLine() };
        known.set(pid, details);
      } else {
        details.parent ??= handle.parent();
        details.path ??= handle.path();
        details.commandLine ??= handle.commandLine();
      }
      return { pid, parent: details.parent ?? parent, path: details.path, commandLine: details.commandLine, started };
    } finally { handle.close(); }
  });
  const listedPids = new Set(listed.map((entry) => entry.pid));
  for (const pid of known.keys()) if (!listedPids.has(pid)) known.delete(pid);
  return rows;
}

let kernelProcessApi: WindowsProcessApi | null | undefined;

function windowsProcessApi(): WindowsProcessApi | null {
  if (kernelProcessApi !== undefined) return kernelProcessApi;
  if (process.platform !== "win32") return kernelProcessApi = null;
  const system32 = join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32");
  const kernel = dlopen(join(system32, "kernel32.dll"), {
    CreateToolhelp32Snapshot: { args: [FFIType.u32, FFIType.u32], returns: FFIType.i64 },
    Process32FirstW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
    Process32NextW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.i64 },
    GetProcessTimes: { args: [FFIType.i64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    QueryFullProcessImageNameW: { args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
  }).symbols;
  const nt = dlopen(join(system32, "ntdll.dll"), {
    NtQueryInformationProcess: { args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
  // PROCESSENTRY32W on 64-bit Windows: dwSize at 0, th32ProcessID at 8, th32ParentProcessID at 32
  const entry = Buffer.alloc(568);
  entry.writeUInt32LE(entry.length, 0);
  const times = Buffer.alloc(32);
  // PROCESS_BASIC_INFORMATION on 64-bit Windows: InheritedFromUniqueProcessId at 40
  const basic = Buffer.alloc(48);
  const image = Buffer.alloc(32_768 * 2);
  const imageLength = Buffer.alloc(4);
  // a UNICODE_STRING (16 bytes) and then the longest command line Windows allows, 32767 UTF-16 units
  const line = Buffer.alloc(16 + 65_536);
  const lineAddress = BigInt(ptr(line));
  return kernelProcessApi = {
    list: () => {
      // TH32CS_SNAPPROCESS; INVALID_HANDLE_VALUE is -1
      const snapshot = kernel.CreateToolhelp32Snapshot(0x2, 0);
      if (snapshot === -1n || snapshot === 0n) return null;
      try {
        const found: { pid: number; parent: number }[] = [];
        for (let more = kernel.Process32FirstW(snapshot, entry) !== 0; more; more = kernel.Process32NextW(snapshot, entry) !== 0) {
          found.push({ pid: entry.readUInt32LE(8), parent: entry.readUInt32LE(32) });
        }
        // ERROR_NO_MORE_FILES: the walk reached the end; any other failure leaves a partial list
        return kernel.GetLastError() === 18 ? found : null;
      } finally { kernel.CloseHandle(snapshot); }
    },
    open: (pid) => {
      // PROCESS_QUERY_LIMITED_INFORMATION, which an elevated process of this user grants too
      const handle = kernel.OpenProcess(0x1000, 0, pid);
      if (handle === 0n) return null;
      return {
        started: () => kernel.GetProcessTimes(handle, times, times.subarray(8), times.subarray(16), times.subarray(24)) !== 0
          ? Number(times.readBigUInt64LE(0) / 10_000n - FILETIME_EPOCH_MS) : undefined,
        // ProcessBasicInformation
        parent: () => nt.NtQueryInformationProcess(handle, 0, basic, basic.length, null) >= 0 ? Number(basic.readBigUInt64LE(40)) : undefined,
        path: () => {
          imageLength.writeUInt32LE(image.length / 2, 0);
          return kernel.QueryFullProcessImageNameW(handle, 0, image, imageLength) !== 0 ? image.toString("utf16le", 0, imageLength.readUInt32LE(0) * 2) : null;
        },
        commandLine: () => {
          // ProcessCommandLineInformation (Windows 8.1 and later); a negative NTSTATUS is a failure
          if (nt.NtQueryInformationProcess(handle, 60, line, line.length, null) < 0) return null;
          const start = Number(line.readBigUInt64LE(8) - lineAddress), length = line.readUInt16LE(0);
          return start >= 16 && start + length <= line.length ? line.toString("utf16le", start, start + length) : null;
        },
        close: () => { kernel.CloseHandle(handle); },
      };
    },
  };
}

/** When `pid` started, in ms since 1970, through its own handle as the table reads it: undefined when this user cannot open it. */
export function windowsProcessStarted(pid: number, api: WindowsProcessApi | null = windowsProcessApi()): number | undefined {
  const handle = api?.open(pid) ?? null;
  if (handle === null) return undefined;
  try { return handle.started(); } finally { handle.close(); }
}

/** The native read when there is one, else (or when it fails) PowerShell's; `command` replaces both. */
export async function tryWindowsProcessTable(timeoutMs = 10_000, command?: string[]): Promise<ProcessRow[] | null> {
  if (command === undefined) {
    try {
      const api = windowsProcessApi();
      const rows = api && nativeProcessRows(api);
      if (rows) return rows;
    } catch {}
  }
  try {
    const probe = Bun.spawn(command ?? ["powershell", "-NoProfile", "-NonInteractive", "-Command", TABLE_SCRIPT], { windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: timeoutMs, killSignal: "SIGKILL" });
    const [code, out] = await Promise.all([probe.exited, new Response(probe.stdout).text()]);
    if (code !== 0 || out.trim().length === 0) return null;
    let value: unknown;
    try { value = JSON.parse(out); } catch { return null; }
    const entries = Array.isArray(value) ? value : [value];
    const valid = entries.every((entry) => entry !== null && typeof entry === "object" && typeof (entry as Record<string, unknown>).ProcessId === "number" && typeof (entry as Record<string, unknown>).ParentProcessId === "number");
    return valid ? parseProcessTable(out) : null;
  } catch { return null; }
}

export async function windowsProcessTable(timeoutMs = 10_000, command?: string[]): Promise<ProcessRow[]> {
  return await tryWindowsProcessTable(timeoutMs, command) ?? [];
}

/** 1601-01-01, where a Windows FILETIME counts from, in Unix ms. */
const FILETIME_EPOCH_MS = 11_644_473_600_000n;

/**
 * `taskkill /t /f` on `pid`. Given `started` (the creation time in ms a process table read gave, which the caller
 * verified), only through a handle to the process held until taskkill returns, whose own creation time must be that one:
 * Windows never hands a number on while a handle to its process is open, so a process that exited after the table was
 * read, its number since given to another, is never the one ended. A time that differs ends nothing and fails.
 */
export function terminateWindowsTree(pid: number, started?: number): { status: number | null; error: Error | undefined; stderr: string } {
  let release = (): void => {};
  if (started !== undefined) {
    const kernel = dlopen(join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "kernel32.dll"), {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
      GetProcessTimes: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    // PROCESS_QUERY_LIMITED_INFORMATION
    const handle = kernel.symbols.OpenProcess(0x1000, 0, pid);
    if (handle === null) {
      kernel.close();
      return { status: 1, error: undefined, stderr: `pid ${pid} could not be opened` };
    }
    release = () => { kernel.symbols.CloseHandle(handle); kernel.close(); };
    const times = Buffer.alloc(32);
    const read = kernel.symbols.GetProcessTimes(handle, times, times.subarray(8), times.subarray(16), times.subarray(24)) !== 0;
    if (!read) {
      release();
      return { status: 1, error: undefined, stderr: `the creation time of pid ${pid} could not be read, so nothing was ended` };
    }
    if (Number(times.readBigUInt64LE(0) / 10_000n - FILETIME_EPOCH_MS) !== started) {
      release();
      return { status: 1, error: undefined, stderr: `pid ${pid} is no longer the process that was checked, so nothing was ended` };
    }
  }
  try {
    const result = spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, encoding: "utf8" });
    return { status: result.status, error: result.error, stderr: result.stderr?.trim() ?? "" };
  } finally { release(); }
}

const SHARED_TABLE_RECENT_MS = 5_000;
let sharedReads = 0;
let sharedRecentFloor = 0;
let sharedRecent: { at: number; started: number; settled: boolean; rows: Promise<ProcessRow[] | null> } | null = null;
let sharedFresh: { started: number; rows: Promise<ProcessRow[] | null> } | null = null;

export function windowsTableWatermark(): number {
  return sharedReads;
}

export function forgetWindowsProcessTable(): void {
  sharedRecent = null;
  sharedFresh = null;
  sharedRecentFloor = 0;
}

export function recentWindowsProcessTable(
  read: () => Promise<ProcessRow[] | null>,
  now = Date.now(),
  shared = true,
): { rows: Promise<ProcessRow[] | null>; cached: boolean; started: number } {
  if (shared && sharedRecent && now - sharedRecent.at < SHARED_TABLE_RECENT_MS) {
    return { rows: sharedRecent.rows, cached: sharedRecent.settled, started: sharedRecent.started };
  }
  const entry = { at: now, started: ++sharedReads, settled: false, rows: Promise.resolve().then(read) };
  if (shared) {
    sharedRecent = entry;
    void entry.rows.then((rows) => {
      entry.settled = true;
      if (rows === null || rows.length === 0) {
        sharedRecentFloor = Math.max(sharedRecentFloor, entry.started);
        if (sharedRecent === entry) sharedRecent = null;
      }
    }, () => {
      sharedRecentFloor = Math.max(sharedRecentFloor, entry.started);
      if (sharedRecent === entry) sharedRecent = null;
    });
  }
  return { rows: entry.rows, cached: false, started: entry.started };
}

export function freshWindowsProcessTableEntry(
  read: () => Promise<ProcessRow[] | null>,
  after = -1,
  shared = true,
): { rows: Promise<ProcessRow[] | null>; started: number } {
  if (shared && sharedFresh && sharedFresh.started > after) return sharedFresh;
  const entry = { started: ++sharedReads, rows: Promise.resolve().then(read) };
  if (shared) {
    sharedFresh = entry;
    const clear = () => { if (sharedFresh === entry) sharedFresh = null; };
    void entry.rows.then((rows) => {
      clear();
      if (rows !== null && rows.length > 0) {
        if (entry.started >= sharedRecentFloor && (!sharedRecent || entry.started >= sharedRecent.started)) {
          sharedRecent = { at: Date.now(), started: entry.started, settled: true, rows: Promise.resolve(rows) };
        }
      } else {
        sharedRecentFloor = Math.max(sharedRecentFloor, entry.started);
        if (sharedRecent && entry.started >= sharedRecent.started) sharedRecent = null;
      }
    }, () => {
      clear();
      sharedRecentFloor = Math.max(sharedRecentFloor, entry.started);
    });
  }
  return entry;
}
