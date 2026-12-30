/**
 * The workers of a swarm of Antigravity. The record of the conversation that coordinates it only says that one was added or
 * killed. Beside it stands the roster of all, also of those that workers added, and how each stands its own record tells, by the
 * rule of Antigravity's own board (`swarm_board/main.mjs` in its plugin): one rests once its turn has ended with a reply, or
 * with a `swarm_wait` that was taken, unless a command of its own still runs. All is told from the files as they are now, so
 * that it does not matter who looked when. Both the pages and the host's list of tasks ask here.
 */
import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import type { Worker } from "../worker.ts";

type Json = Record<string, any>;

export interface Swarm {
  workers: Worker[];
  /** All that the records of those not killed hold was read, up to the end of a line. */
  complete: boolean;
}

/** What is known of a worker by its record up to the byte `end`. */
interface View {
  file: string; end: number; whole: boolean;
  /** Its turn has ended; or it met an error, after which it mostly tries again. */
  idle: boolean; failed: boolean;
  /** When it began what it does now, and the last that is told of it. */
  began: number | null; at: number | null;
  /** The newest calls, by the step their answers have, and how many have come. */
  calls: Map<number, Json>; answers: number; waited: boolean;
  /** Somebody stopped it in the midst of them, or refused what it asked for. */
  cut: boolean;
  /** A line since its newest calls could not be read. */
  torn: boolean;
  /** Its commands in the background. */
  runs: Set<string>;
}

const NOTHING: View = { file: "", end: 0, whole: false, idle: false, failed: false, began: null, at: null, calls: new Map(), answers: 0, waited: false, cut: false, torn: false, runs: new Set() };

const LOG = join(".system_generated", "logs", "transcript_full.jsonl"), ROSTER = join(".system_generated", "swarm", "members.json");
const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
/** So much is read at once for all workers of a swarm; what is left, the next time. Of a killed one only its end counts. */
const BUDGET = 16 * 1024 * 1024, AT_ONCE = BUDGET / 4, TAIL = 256 * 1024, SMALL = 1024 * 1024;
/** An error that stands last for so long has stopped it. */
const STOPPED_MS = 60_000;
/** Killed ones that ended longer ago are not told, nor more than this many. */
const RECENT_MS = 24 * 3_600_000, ENDED = 10;
/** So many records are followed at most. */
const FOLLOWED = 200;
const views = new Map<string, View>();
/** How one ended that was killed: that is read once. */
const ends = new Map<string, Worker>();

/** Reads a plain file that lies where it seems to, and not where a link leads. */
function reading<Result>(path: string, read: (fd: number, file: string, size: number, changed: number) => Result): Result | null {
  let fd: number;
  try {
    const folder = join(path, "..");
    if (realpathSync(folder) !== join(realpathSync(join(folder, "../../..")), basename(join(folder, "../..")), ".system_generated", basename(folder))) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  } catch { return null; }
  try {
    const stat = fstatSync(fd);
    return stat.isFile() ? read(fd, `${stat.dev}:${stat.ino}`, stat.size, stat.mtimeMs) : null;
  } catch { return null; } finally { closeSync(fd); }
}
function bytes(fd: number, from: number, to: number): Buffer {
  const all = Buffer.alloc(to - from);
  let got = 0;
  while (got < all.length) {
    const read = readSync(fd, all, got, all.length - got, from + got);
    if (read <= 0) break;
    got += read;
  }
  return all.subarray(0, got);
}

/** Who says a message of the system, and what. */
const MESSAGE = /\[Message\][ \t]+(?:timestamp=\S+[ \t]+)?sender=(\S+)[ \t]+(?:priority=\S+[ \t]+)?content=([^]*)/;
/** Takes out what somebody says has ended. */
function stop(runs: Set<string>, sender: string, words: string): void {
  if (sender === "system") { if (/^\[Notice\] All your (?:subagents and )?background tasks have been stopped/.test(words)) runs.clear(); }
  else if (!/^Background command is still running after \d+s\b/.test(words)) runs.delete(sender);
}

function take(view: View, line: string): void {
  let step: Json;
  try { step = Object(JSON.parse(line)) as Json; } catch { view.torn = true; return; }
  const { type, status, content, step_index: index } = step, at = Date.parse(step["created_at"]), words = typeof content === "string" ? content : "";
  // a card for the screen alone, which wakes nobody
  if (type === "SYSTEM_MESSAGE" && step["source"] === "SYSTEM_SDK" && status === "DONE" && !words && !step["error"] && !step["media"]?.length) return;
  if (type !== "PLANNER_RESPONSE" && type !== "GENERIC" && type !== "SYSTEM_MESSAGE" && type !== "USER_INPUT" && type !== "ERROR_MESSAGE") return;
  const rested = view.idle || view.at === null;
  view.failed = false;
  if (type === "PLANNER_RESPONSE") {
    const calls = Array.isArray(step["tool_calls"]) ? step["tool_calls"] as Json[] : [];
    view.calls = new Map(calls.map((call, i) => [index + 1 + i, call]));
    view.answers = 0;
    view.waited = view.cut = view.torn = false;
    view.idle = calls.length === 0 || status === "CANCELED";
    view.failed = status === "ERROR";
  } else if (type === "GENERIC") {
    const { name, args } = Object(view.calls.get(index)) as Json, waits = [...view.calls.values()].some((call) => call?.["name"] === "swarm_wait");
    view.answers += 1;
    if (name === "swarm_wait" && status === "DONE") view.waited = true;
    if (status === "CANCELED" || (status === "ERROR" && /: user denied permission\b/.test(String(step["error"])))) view.cut = true;
    view.idle = view.cut || waits && view.waited && view.answers >= view.calls.size;
    if (name === "run_command" && status === "RUNNING" && args?.["IsDaemon"] !== true) { const id = /background task with task id: (\S+)/.exec(words)?.[1]; if (id) view.runs.add(id); }
    if (name === "manage_task" && status === "DONE") {
      const ended = args?.["Action"] === "kill" ? String(args["TaskId"]) : /^Task: (\S+)\s+Status: (?!RUNNING)\w/m.exec(words)?.[1];
      // it may leave out whose task that is
      if (ended) for (const id of [...view.runs]) if (id === ended || id.endsWith(`/${ended}`)) view.runs.delete(id);
    }
  } else {
    view.idle = false;
    view.failed = type === "ERROR_MESSAGE";
    const [, sender, said] = type === "SYSTEM_MESSAGE" ? MESSAGE.exec(words) ?? [] : [];
    if (sender && said !== undefined) stop(view.runs, sender, said);
  }
  if (!Number.isFinite(at)) return;
  if (rested && !view.idle) view.began = at;
  view.began ??= at;
  view.at = Math.max(view.at ?? 0, at);
}

/** What the record tells by now; null where there is none. `left`: how much may still be read. */
function follow(path: string, left: { bytes: number }, killed: boolean, now: number): { view: View; changed: number } | null {
  return reading(path, (fd, file, size, changed) => {
    let view = views.get(path);
    // nobody asks how that one ended
    if (killed && now - changed > RECENT_MS) return { view: { ...NOTHING, file, end: size, whole: true, at: changed }, changed };
    const from = killed ? Math.max(0, size - TAIL) : 0;
    if (!view || view.file !== file || view.end > size) view = { ...NOTHING, file, end: from, calls: new Map(), runs: new Set() };
    // the one asked for last stands last
    views.delete(path);
    views.set(path, view);
    if (views.size > FOLLOWED) views.delete(views.keys().next().value!);
    while (view.end < size && left.bytes > 0) {
      const part = bytes(fd, view.end, Math.min(size, view.end + Math.min(left.bytes, AT_ONCE))), last = part.lastIndexOf(10) + 1;
      left.bytes -= part.length;
      // a line that is still being written is read again; one that is longer than all that is read at once is passed over
      if (last === 0 && part.length < AT_ONCE) break;
      if (last > 0) for (const line of part.toString("utf8", 0, last).split("\n")) if (line) take(view, line);
      if (last === 0) view.torn = true;
      view.end += last || part.length;
    }
    view.whole = view.end === size && !view.torn;
    return { view, changed };
  });
}

/** Whether a command goes on, also by what was written to a worker that rests and was not told yet. */
function goesOn({ runs }: View, folder: string): boolean {
  if (runs.size === 0) return false;
  const open = new Set(runs), messages = join(folder, ".system_generated", "messages");
  let waiting: string[] = [];
  try { waiting = readdirSync(join(messages, "undelivered")); } catch { /* nothing was held back */ }
  for (const id of waiting) if (/^[\w-]+$/.test(id)) {
    const told = reading(join(messages, `${id}.json`), (fd, _file, size) => size > SMALL ? null : JSON.parse(bytes(fd, 0, size).toString()) as Json);
    if (typeof told?.["sender"] === "string" && typeof told["content"] === "string") stop(open, told["sender"], told["content"]);
  }
  return open.size > 0;
}

/** By its record, which stands in the folder of the conversation. */
const folderOf = (record: string): string => join(record, "../../..");
interface Roster { members: [string, Json][]; changed: number; complete: boolean }
/** As each was read last: one that is being written cannot be read for a moment. */
const rosters = new Map<string, Roster>();
/** Everybody on the roster but who coordinates it. */
function rosterOf(record: string): Roster {
  const own = basename(folderOf(record)), path = join(folderOf(record), ROSTER);
  if (!existsSync(path)) return { members: [], changed: 0, complete: true };
  const roster = reading(path, (fd, _file, size, changed): Roster => {
    const all = (JSON.parse(bytes(fd, 0, size).toString()) as Json)["members"] as Record<string, Json>;
    return { changed, complete: true, members: Object.entries(all).filter(([, member]) => ID.test(String(member?.["conversation_id"])) && member["conversation_id"] !== own && member["role"] !== "coordinator") };
  });
  if (!roster) return { ...rosters.get(path) ?? { members: [], changed: 0 }, complete: false };
  rosters.delete(path);
  rosters.set(path, roster);
  if (rosters.size > FOLLOWED) rosters.delete(rosters.keys().next().value!);
  return roster;
}

/** Whether that is a worker of the swarm this record coordinates. */
export const isWorker = (record: string, id: string): boolean => rosterOf(record).members.some(([, member]) => member["conversation_id"] === id);

export function swarmOf(record: string, now = Date.now()): Swarm {
  const { members, changed: noted, complete: listed } = rosterOf(record), brain = join(folderOf(record), ".."), left = { bytes: BUDGET };
  const workers: Worker[] = [], over: Worker[] = [];
  let complete = listed;
  // those at work first: nothing of a killed one is worth a wait
  for (const [title, member] of [...members].sort(([, a], [, b]) => Number(a["killed"] === true) - Number(b["killed"] === true))) {
    const id = member["conversation_id"] as string, path = join(brain, id, LOG), killed = member["killed"] === true, known = killed ? ends.get(path) : undefined;
    if (known) { over.push(known); continue; }
    const found = follow(path, left, killed, now), view = found?.view, model = member["model"];
    const about = { id, title: title.slice(0, 300), ...typeof model === "string" && model && { model } };
    if (killed) {
      const at = view?.at ?? noted, worker: Worker = { ...about, state: view?.idle ? "done" : "cancelled", began: view?.began ?? null, at, ended: at };
      over.push(worker);
      // its last lines may come a moment after that
      if (found?.view.whole && now - found.changed > STOPPED_MS) { if (ends.size > 2_000) ends.clear(); ends.set(path, worker); views.delete(path); }
      continue;
    }
    complete &&= view?.whole === true;
    if (!view || view.at === null || (!view.whole && left.bytes <= 0)) {
      // not a line yet: the roster knows whether it waits. Of one that is not read to its end yet nobody says that it does
      const rests = left.bytes > 0 && ( member["wake_mode"] === "mentions" || member["wake_mode"] === "anything");
      workers.push({ ...about, state: rests ? "done" : "runs", began: noted, at: noted, ended: rests ? noted : null });
      continue;
    }
    const failed = view.failed && now - view.at > STOPPED_MS, runs = (!failed && !view.idle) || goesOn(view, join(brain, id));
    workers.push({ ...about, state: runs ? "runs" : failed ? "failed" : "done", began: view.began, at: view.at, ended: runs ? null : view.at });
  }
  return { complete, workers: [...workers, ...over.filter(({ at }) => now - at < RECENT_MS).sort((a, b) => b.at - a.at).slice(0, ENDED)] };
}
