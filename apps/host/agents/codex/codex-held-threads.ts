/** The threads Codex processes of a store hold loaded, and what each of them ever said. */
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import nodePath, { join } from "node:path";
import { argvOf } from "../../platform/linux-process.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import { windowsFileUsers } from "../../platform/windows-restart-manager.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { codexAppServerSocket } from "../../herdr-core/codex-executable.ts";
import { localCodexCommand } from "../../herdr-core/codex-startup.ts";
import { windowsCodexArgv } from "./codex-resume-argv.ts";
import { record, string, questionReply, contentText, withoutMemoryCitations } from "./codex-transcript-parser.ts";
import { normalizeDisplay, CODEX_TOOL_CALL, saidText, entityForm, stringsIn, parseJson, deepStrings, shownMarkup, decoded } from "./codex-screen-match.ts";

/** A lock Codex takes for a thread it loads to write: `<thread>.lock` in `thread-writer-locks`. */
export const WRITER_LOCK = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/i;
export const HELD_THREAD_LIMIT = 32;
/** The flag macOS sets on an open file that took a lock (FHASLOCK, lsof's LCK). Codex gives a lock up by closing the file. */
const DARWIN_LOCKED = 0x4000;
/** `controlSocket`: on Windows, the holder was started as the server of its home's own control socket. */
export interface HeldThread { loadedAt: number; exec: boolean; pid: number; windowsStart?: bigint; controlSocket?: boolean; unverified?: true }

/**
 * Restart Manager lists the processes using any file in a batch without saying which file each uses.
 * Count every lock file for marker and name collisions, then query only the selected file.
 */
function windowsThreadLocks(folder: string): Map<string, HeldThread> {
  const held = new Map<string, HeldThread>();
  for (const name of readdirSync(folder)) {
    const id = WRITER_LOCK.exec(name)?.[1]?.toLowerCase();
    if (id === undefined) continue;
    try {
      const file = lstatSync(join(folder, name));
      if (file.isFile()) held.set(id, { loadedAt: file.ctimeMs, exec: false, pid: 0, unverified: true });
    } catch {}
  }
  return held;
}

/** Restart Manager reports FILETIME in 100 ns ticks since 1601. The process table uses Unix milliseconds. */
export const windowsHolderBirth = (started: bigint) => Number(started / 10_000n - 11_644_473_600_000n);

/** Return Codex only if it is the sole other process using the file. Restart Manager cannot prove lock ownership. */
export async function windowsThreadHolder(home: string, id: string, table: () => Promise<ProcessRow[]> = recentProcessTable): Promise<HeldThread | null> {
  const path = join(home, "thread-writer-locks", `${id}.lock`);
  try {
    const file = lstatSync(path);
    const users = windowsFileUsers([path])?.filter((user) => user.pid !== process.pid);
    if (!file.isFile() || users?.length !== 1) return null;
    const { pid, started } = users[0]!;
    const row = (await table()).find((entry) => entry.pid === pid);
    if (row?.started !== windowsHolderBirth(started)) return null;
    const argv = windowsCodexArgv(row);
    const command = argv && localCodexCommand(argv);
    return command === null ? null
      : { loadedAt: file.ctimeMs, exec: command === "exec", pid, windowsStart: started, controlSocket: codexAppServerSocket(argv!) === "unix://" };
  } catch { return null; }
}

/** Linux dev_t packs the low and high bits of each device number separately. */
export function linuxLockKey(file: { dev: bigint; ino: bigint }): string {
  const major = ((file.dev >> 8n) & 0xfffn) | ((file.dev >> 32n) & ~0xfffn);
  const minor = (file.dev & 0xffn) | ((file.dev >> 12n) & ~0xffn);
  return `${major}:${minor}:${file.ino}`;
}

/**
 * The ids of the threads a Codex process of this store has loaded right now, each with when it was
 * loaded. Codex creates and locks `thread-writer-locks/<thread>.lock` for each thread it loads to
 * write, keeps the lock while the thread stays loaded and removes the file when it unloads it
 * (codex-rs rust-v0.163.0, rollout/src/writer_lock.rs), so the file's change time is when it was
 * loaded (or earlier, for one a crash left behind); the shared app-server daemon holds it for every
 * TUI it serves, so the conversation a TUI shows is always among them. `exec` when only `codex
 * exec` runs hold it (execRun): exec runs its app server in its own process (exec/src/lib.rs).
 * On Linux a lock counts when the kernel's lock table (/proc/locks) has a write flock on the
 * file's inode by a process that has that very file open; on macOS, a file a process has open
 * there (lsof), and for a display lookup (`displayPid`) only one it took the lock of. Windows can read
 * neither: null, except for a display lookup, which gets the lock files unverified (windowsThreadLocks).
 * `among`: on macOS, look at these processes only. All of them take lsof about 45 ms, one takes 3.
 */
export async function heldThreadIds(home: string, displayPid?: number, among?: readonly number[]): Promise<Map<string, HeldThread> | null> {
  const windows = process.platform === "win32" && displayPid !== undefined;
  if (process.platform !== "linux" && process.platform !== "darwin" && !windows) return null;
  let folder: string;
  try { folder = realpathSync(join(home, "thread-writer-locks")); } catch { return new Map(); }
  if (windows) return windowsThreadLocks(folder);
  const held = new Map<string, HeldThread>();
  const hold = (id: string, loadedAt: number, exec: boolean, pid: string) => held.set(id, { loadedAt, exec: exec && (held.get(id)?.exec ?? true), pid: Number(pid) });
  if (process.platform === "darwin") {
    // no -b here (openRollouts has it): +d must stat the folder, which -b forbids (lsof 4.91)
    const child = Bun.spawn(["/usr/sbin/lsof", "-nPw", ...(among ? ["-a", "-p", among.join(",")] : []), "+fg", "-FGn", "+d", folder],
      { stdout: "pipe", stderr: "ignore" });
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill(); }, 3000);
    const holders: { id: string; born: number; pid: string }[] = [];
    try {
      const text = await new Response(child.stdout).text();
      // lsof exits 1 when no process has a file open there; a list cut short leaves a thread out
      if (await child.exited > 1 || killed) return null;
      let pid = "", locked = false;
      for (const line of text.split("\n")) {
        if (line.startsWith("p")) pid = line.slice(1);
        if (line.startsWith("f")) locked = false;
        if (line.startsWith("G")) locked = (Number(line.slice(1).split(";")[0]) & DARWIN_LOCKED) !== 0;
        const id = line.startsWith("n") && nodePath.dirname(line.slice(1)) === folder ? WRITER_LOCK.exec(nodePath.basename(line))?.[1] : undefined;
        // Codex also opens the lock of a thread it only looks at
        if (id === undefined || displayPid !== undefined && !locked) continue;
        let born = 0;
        try { born = statSync(line.slice(1)).ctimeMs; } catch {}
        holders.push({ id: id.toLowerCase(), born, pid });
      }
    } finally { clearTimeout(timer); }
    const runs = await execRuns(holders.map((holder) => holder.pid));
    for (const { id, born, pid } of holders) {
      const other = held.get(id);
      hold(id, born, runs.has(pid), pid);
      if (displayPid !== undefined && other && (other.unverified || other.pid !== Number(pid))) held.get(id)!.unverified = true;
    }
    return held;
  }
  const named = new Map<string, string>();
  const born = new Map<string, number>();
  for (const name of readdirSync(folder)) {
    if (!WRITER_LOCK.test(name)) continue;
    try {
      const file = (displayPid === undefined ? statSync : lstatSync)(join(folder, name), { bigint: true });
      if (displayPid !== undefined && (!file.isFile() || file.nlink !== 1n)) continue;
      named.set(displayPid === undefined ? file.ino.toString() : linuxLockKey(file), name);
      born.set(name, Number(file.ctimeMs));
    } catch {}
  }
  if (named.size === 0) return held;
  // the kernel hands /proc/locks out a page at a time, and a lock any process takes or drops between
  // two pages moves the lines after it: one read may leave a held lock out (or show one twice). So a
  // lock file no read has shown held is looked for in two more reads before it counts as nobody's
  const unseen = () => [...named.values()].some((name) => !held.has(name.slice(0, -".lock".length).toLowerCase()));
  for (let read = 0; read < 3 && unseen(); read++) {
    let table: string;
    try { table = readFileSync("/proc/locks", "utf8"); } catch { return null; }
    // the lock files each holder has open, listed again for each read: a holder may have opened
    // another since the last one. Inode numbers are only unique within a file system
    const openBy = new Map<string, Set<string>>();
    for (const line of table.split("\n")) {
      // a held write flock: one a process waits for reads "N: -> FLOCK ..."
      const lock = /^\d+:\s+FLOCK\s+\S+\s+WRITE\s+(\d+)\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s/.exec(line);
      if (!lock) continue;
      const key = displayPid === undefined ? lock[4]! : `${BigInt("0x" + lock[2])}:${BigInt("0x" + lock[3])}:${lock[4]}`;
      const name = named.get(key);
      if (name === undefined) continue;
      const id = name.slice(0, -".lock".length).toLowerCase();
      // With -c, Codex can hold the lock in the TUI itself and hide its descriptors.
      // Only an explicit display lookup has already verified this foreground PID and store.
      if (Number(lock[1]) === displayPid) {
        hold(id, born.get(name) ?? 0, false, lock[1]!);
        continue;
      }
      let names = openBy.get(lock[1]!);
      if (names === undefined) {
        names = new Set();
        openBy.set(lock[1]!, names);
        try {
          for (const descriptor of readdirSync(`/proc/${lock[1]}/fd`)) {
            try {
              const target = readlinkSync(`/proc/${lock[1]}/fd/${descriptor}`);
              if (nodePath.dirname(target) === folder) names.add(nodePath.basename(target));
            } catch {}
          }
        } catch (error) {
          // gone, and its lock with it; another user's process: what it holds cannot be told, and a
          // thread left out could be the one a pane shows
          const code = (error as NodeJS.ErrnoException).code;
          if (displayPid !== undefined && code === "EACCES") {
            // Count hidden peers for marker and name collisions, but never select them.
            openBy.delete(lock[1]!);
            held.set(id, { loadedAt: born.get(name) ?? 0, exec: false, pid: Number(lock[1]), unverified: true });
            continue;
          }
          if (code !== "ENOENT") return null;
        }
      }
      if (names.has(name)) hold(id, born.get(name) ?? 0, execRun(argvOf(Number(lock[1])) ?? []), lock[1]!);
    }
  }
  return held;
}

/**
 * Which of these processes are `codex exec` runs (execRun), on macOS: `ps` joins the arguments with
 * spaces, so a binary whose path holds one is not taken for one.
 */
async function execRuns(pids: readonly string[]): Promise<Set<string>> {
  const runs = new Set<string>();
  const listed = [...new Set(pids)].filter((pid) => /^\d+$/.test(pid));
  if (listed.length === 0) return runs;
  const child = Bun.spawn(["/bin/ps", "-ww", "-o", "pid=,command=", "-p", listed.join(",")], { stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), 3000);
  try {
    const text = await new Response(child.stdout).text();
    await child.exited;
    for (const line of text.split("\n")) {
      const [pid, ...argv] = line.trim().split(/\s+/);
      if (pid !== undefined && execRun(argv)) runs.add(pid);
    }
  } catch {}
  finally { clearTimeout(timer); }
  return runs;
}

/**
 * A `codex exec` run's process, which shows an answer only once it has written it: `exec` (or its
 * alias `e`) the first argument of Codex's binary, the only process that holds its locks. Not the
 * thread's `source`: the picker resumes an exec run's thread in a TUI too
 * (`--include-non-interactive`), and its row still says exec.
 */
const execRun = (argv: readonly string[]) => argv[1] === "exec" || argv[1] === "e";

/**
 * The record types a rollout keeps what it said in (messages, tool calls, reasoning, completed items)
 * and its turns in, as Codex writes them, looked for before a line is parsed.
 */
const SAID_RECORDS = ['"type":"message"', '"type":"user_message"', '"type":"agent_message"', '"type":"item_completed"',
  '_call"', '"type":"reasoning"', '"type":"agent_reasoning', '"type":"task_started"', '"type":"task_complete"',
  '"type":"turn_started"', '"type":"turn_complete"', '"type":"turn_aborted"']
  .map((marker) => Buffer.from(marker));
interface SaidScan {
  ino: number;
  offset: number;
  said: { end: number; at: number }[];
  text: string;
  running: boolean;
  abortedAt: number;
}
const saidScans = new Map<string, SaidScan>();

export function tailSaid(text: string): string {
  return text.split("\n").flatMap((line) => deepStrings(parseJson(line)).flatMap(saidText)).join("");
}

/** What a completed item holds of its output, which a screen shows below an indented "\u2514 " if at all. */
const ITEM_OUTPUTS = new Set(["aggregated_output", "formatted_output", "output", "result", "stdout", "stderr", "model_context"]);

function lineForms(value: unknown): string[] {
  return lineTexts(value).flatMap((text) => [...new Set([text, withoutMemoryCitations(text), questionReply(text) ?? "", decoded(text), shownMarkup(text)])]);
}

function lineTexts(value: unknown): string[] {
  const entry = record(value);
  const payload = record(entry.payload);
  const texts: string[] = [];
  if (entry.type === "event_msg" && (payload.type === "user_message" || payload.type === "agent_message")) {
    texts.push(contentText(payload.message), ...stringsIn(payload.message));
  } else if (entry.type === "event_msg" && payload.type === "item_completed" && ["UserMessage", "AgentMessage"].includes(string(record(payload.item).type))) {
    texts.push(...stringsIn(payload.item));
  } else if (entry.type === "event_msg" && payload.type === "item_completed") {
    // any other completed item, as a screen shows it above its output: a command as it ran (code
    // mode keeps it only here), a search, a patch, arguments
    texts.push(...deepStrings(Object.entries(record(payload.item)).filter(([key]) => !ITEM_OUTPUTS.has(key))));
  } else if (entry.type === "response_item" && payload.type === "message" && (payload.role === "user" || payload.role === "assistant")) {
    texts.push(contentText(payload.content), ...stringsIn(payload.content));
  } else if (entry.type === "response_item" && typeof payload.type === "string" && payload.type.endsWith("_call")) {
    texts.push(...deepStrings(payload));
  } else if (entry.type === "response_item" && payload.type === "reasoning") {
    texts.push(...deepStrings([payload.summary, payload.content]));
  } else if (entry.type === "event_msg" && (payload.type === "agent_reasoning" || payload.type === "agent_reasoning_raw_content")) {
    texts.push(...deepStrings(payload.text));
  }
  return texts;
}

/**
 * A rollout's turns after one of its lines: Codex writes `task_started` when a turn begins and
 * `task_complete` when it ends (with an `error` when it failed), or `turn_aborted` when it is
 * interrupted. An answer it streams is written only once it is complete: one an interrupted or
 * failed turn streamed never is, though a screen keeps what it showed of it (codex-rs
 * rust-v0.163.0, core/src/tasks/mod.rs; tui chatwidget/streaming.rs).
 */
function turnAfter(scan: SaidScan, value: unknown): void {
  const entry = record(value);
  const payload = record(entry.payload);
  if (entry.type !== "event_msg") return;
  if (payload.type === "task_started" || payload.type === "turn_started") scan.running = true;
  else if (payload.type === "task_complete" || payload.type === "turn_complete" || payload.type === "turn_aborted") {
    scan.running = false;
    if (payload.type !== "turn_aborted" && (payload.error === undefined || payload.error === null)) return;
    const at = Date.parse(string(entry.timestamp));
    scan.abortedAt = Math.max(scan.abortedAt, Number.isNaN(at) ? Infinity : at);
  }
}

const saidQueue = new Map<string, Promise<void>>();

export async function scanSaid(path: string, upTo = Infinity): Promise<SaidScan> {
  const before = saidQueue.get(path);
  let done!: () => void;
  const mine = new Promise<void>((resolve) => { done = resolve; });
  saidQueue.set(path, mine);
  try {
    await before;
    return await readSaid(path, upTo);
  } finally {
    done();
    if (saidQueue.get(path) === mine) saidQueue.delete(path);
  }
}

async function readSaid(path: string, upTo: number): Promise<SaidScan> {
  const { ino, size: whole } = await stat(path);
  let scan = saidScans.get(path);
  if (scan === undefined || scan.ino !== ino || whole < scan.offset) scan = { ino, offset: 0, said: [], text: "", running: false, abortedAt: 0 };
  const size = Math.min(whole, upTo);
  saidScans.delete(path);
  saidScans.set(path, scan);
  if (size <= scan.offset) return keptWhole(path, scan);
  const fd = await open(path, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let pending: Buffer[] = [];
    let position = scan.offset;
    let lineStart = scan.offset;
    while (position < size) {
      const { bytesRead } = await fd.read(buffer, 0, Math.min(buffer.length, size - position), position);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      for (let newline = chunk.indexOf(10); newline >= 0; newline = chunk.indexOf(10, start)) {
        const line = pending.length === 0 ? chunk.subarray(start, newline) : Buffer.concat([...pending, chunk.subarray(start, newline)]);
        pending = [];
        const end = position + newline + 1;
        if (SAID_RECORDS.some((marker) => line.includes(marker))) {
          const entry = parseJson(line.toString("utf8"));
          const forms = lineForms(entry);
          const text = forms.flatMap((form) => {
            const pieces = saidText(form);
            return [...pieces, ...pieces.length > 1 ? [normalizeDisplay(form)] : [], entityForm(form)];
          }).join("");
          if (text !== "") {
            scan.text += text;
            scan.said.push({ end, at: scan.text.length });
            keptWhole(path, scan);
          }
          turnAfter(scan, entry);
        }
        lineStart = end;
        start = newline + 1;
      }
      if (start < bytesRead) pending.push(Buffer.from(chunk.subarray(start)));
      position += bytesRead;
    }
    scan.offset = lineStart;
  } finally { await fd.close(); }
  // the text kept, up to HISTORY_TEXT (twice the bytes one read of the loaded histories may take), so
  // the next poll reads none of them again; 32 loaded threads of 33 files each are far fewer files
  // than SAID_SCANS
  let kept = 0;
  for (const read of saidScans.values()) kept += read.text.length;
  for (const [oldest, read] of saidScans) {
    if (oldest === path || (saidScans.size <= SAID_SCANS && kept <= HISTORY_TEXT)) break;
    saidScans.delete(oldest);
    kept -= read.text.length;
  }
  return scan;
}

export let HISTORY_BYTES = 128 * 1024 * 1024;
let HISTORY_TEXT = 2 * HISTORY_BYTES;

export function limitCodexHistoryForTests(bytes = 128 * 1024 * 1024, text = 2 * bytes): void {
  HISTORY_BYTES = bytes;
  HISTORY_TEXT = text;
}

function keptWhole(path: string, scan: SaidScan): SaidScan {
  if (scan.text.length <= HISTORY_TEXT) return scan;
  saidScans.delete(path);
  throw new Error(`${path} keeps more text than is kept`);
}
const SAID_SCANS = 4096;

/**
 * Codex's live status row while a turn runs: its spinner, a headline (a summary of reasoning no
 * rollout holds yet), how long it has run and how to interrupt it (status_indicator_widget.rs),
 * then maybe " · " and a message; or all of it cut with "…" where the line is narrow.
 */
const STATUS_ROW = /^[\u2022\u25e6] (?:.* \((?:\d+h )?(?:\d+m )?\d+s(?: \u2022 .* to interrupt)?\)(?: \u00b7 .*)?|.*\u2026)$/;
const MODEL_CHANGE_ROW = /^\u2022 Model changed to [\w.-]+(?: [\w.-]+)?$/;

/**
 * What a Codex TUI's screen shows of its conversation since its last header, answers only: each
 * block a line starting with "•" begins, through the indented lines below it. A tool's call (CODEX_TOOL_CALL,
 * with the lines it wraps onto) is left out, as codexScreenParts leaves it: it may quote any conversation's
 * answer, and an answer that starts with the same word is taken for one. Prompts ("›", with their indented lines), the input box and the picker's rows are
 * left out: a pane may quote another conversation there before its own is loaded, or show the
 * picker with none. So are Codex's status row (STATUS_ROW) and what hangs below an indented "└ " (a
 * tool's output, which a rollout may keep only in part), "↳ " (a message queued to be sent, which
 * no rollout holds yet) or "answer: " / "note: " (what the user answered a question with).
 */
export function shownAnswers(screen: string): string {
  let kept: string[] = [];
  let answer = false;
  for (const line of screen.split("\n")) {
    if (line.includes("OpenAI Codex (v")) {
      kept = [];
      answer = false;
    } else if (/^\S/.test(line)) {
      const row = line.trimEnd();
      answer = line.startsWith("\u2022") && !STATUS_ROW.test(row) && !MODEL_CHANGE_ROW.test(row) && !CODEX_TOOL_CALL.test(line);
    }
    else if (/^\s+(?:[\u2514\u21b3](?:\s|$)|answer: |note: )/.test(line)) answer = false;
    if (answer) kept.push(line);
  }
  return kept.join("\n");
}
