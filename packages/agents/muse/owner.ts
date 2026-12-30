import { open, readdir, readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Claim, Running } from "../agent.ts";

/** A conversation beside another one says so in one of its first lines. */
export const SIDE = "session.side.started";
/** The end of a record that tells whether its program has left it, and how much of the beginning is looked through for the other: pictures may stand there. */
const TAIL = 64 * 1024, HEAD = 16 * 1024 * 1024;
/** `ps` tells whole seconds. */
const SLACK_MS = 2_000;

/** When a process began; 0 where nobody tells: then nothing is known to be its own, as a lock stays when its process has ended, and the number may be another one's by now. */
const starts = new Map<string, { at: number; began: Promise<number> }>(), KEPT_MS = 5_000;
function startOf(pid: number, argv: readonly string[], fresh: boolean): Promise<number> {
  const key = [pid, ...argv].join(" "), known = starts.get(key);
  if (known && !fresh && Date.now() - known.at < KEPT_MS) return known.began;
  if (starts.size > 500) starts.clear();
  const began = process.platform === "win32" ? Promise.resolve(0) : Bun.$`ps -o etime= -p ${pid}`.env({ ...process.env, LC_ALL: "C" }).quiet().nothrow().text().then((told) => {
    const [, days = 0, hours = 0, minutes, seconds] = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(told) ?? [];
    return seconds === undefined ? 0 : Date.now() - (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1_000 - SLACK_MS;
  }, () => 0);
  starts.set(key, { at: Date.now(), began });
  return began;
}

const names = (folder: string): Promise<string[]> => readdir(folder).catch(() => []);
/** The names of one PC may differ behind the first dot. */
const isHere = (host: string | undefined): boolean => host === undefined || host.split(".")[0]!.toLowerCase() === hostname().split(".")[0]!.toLowerCase();

const DAY_MS = 86_400_000, dayNamed = (day: Date): string => join(String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
/** The day's folder of a conversation, by the clock of this PC as Muse names it: its id begins with the time it was made. */
function dayOf(id: string, days = 0): string {
  const made = new Date(parseInt(id.replace("-", "").slice(0, 12), 16));
  made.setDate(made.getDate() + days);
  return dayNamed(made);
}

/** Whether the program has left this conversation: it says so in its last lines, and one that is gone on with later says that behind them. */
async function isLeft(record: string): Promise<boolean> {
  await using file = await open(record);
  const { size } = await file.stat(), from = Math.max(0, size - TAIL), text = (await file.read(Buffer.alloc(size - from), 0, size - from, from)).buffer.toString("utf8");
  const last = (type: string): number => text.lastIndexOf(`"payload_type":"${type}"`);
  return last("session.end") > Math.max(last("session.opened.observed"), last("session.resumed"));
}

const beside = new Map<string, boolean>();
/** Whether it is a side chat: that never changes, but it may be too young to tell. */
async function isSide(record: string): Promise<boolean> {
  const known = beside.get(record);
  if (known !== undefined) return known;
  const text = await Bun.file(record).slice(0, HEAD).text(), is = text.includes(`"payload_type":"${SIDE}"`);
  if (is || /"payload_type":"runtime\.session\.metadata"/.test(text)) {
    if (beside.size > 1_000) beside.clear();
    beside.set(record, is);
  }
  return is;
}

/** Whether the lock in a conversation's folder is of this process: Muse writes its number there as it opens one, and never takes the file away. */
async function holds(folder: string, pid: number, since: number): Promise<boolean> {
  const lock = join(folder, ".session.lock");
  try {
    if ((await stat(lock)).mtimeMs < since) return false;
    const told = await readFile(lock, "utf8");
    return Number(/^pid=(\d+)$/m.exec(told)?.[1]) === pid && isHere(/^host=(.+)$/m.exec(told)?.[1]);
  } catch { return false; }
}

/** The conversation it says that this process is in, in the list of those that run, which it keeps for messages between them. */
async function listed(home: string, pid: number, since: number): Promise<string | undefined> {
  const place = join(home, "runtime", "muse", "sessions");
  for (const name of await names(place)) try {
    const path = join(place, name), { session_id: id, process_generation_hint: hint } = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    if (hint === `pid=${pid}` && typeof id === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id) && (await stat(path)).mtimeMs >= since) return id;
  } catch { /* one that is being written, or was just taken away */ }
  return undefined;
}

/** Where a conversation lies: another clock than ours may have named its day. */
async function folderOf(home: string, id: string): Promise<string | null> {
  for (const days of [0, -1, 1]) {
    const folder = join(home, "sessions", dayOf(id, days), id);
    if (await stat(folder).then(() => true, () => false)) return folder;
  }
  return null;
}

interface Open { record: string; side: boolean }
/** One that runs for weeks has many days of conversations, and is looked at every second: what was found counts for a moment, but not for what is typed. */
const looked = new Map<string, { at: number; found: Promise<Open[]> }>(), LOOK_MS = 2_000;
/** The conversations that this process has open, of all that were made since it began: the last one it has not left, and a side chat beside that. */
export function openIn({ processes }: Pick<Running, "processes">, homes: readonly string[], fresh = false): Promise<Open[]> {
  const key = JSON.stringify([processes, homes]), last = looked.get(key);
  if (last && !fresh && Date.now() - last.at < LOOK_MS) return last.found;
  const found = lookIn(processes, homes, fresh);
  if (looked.size > 200) looked.clear();
  looked.set(key, { at: Date.now(), found });
  found.catch(() => looked.delete(key));
  return found;
}
async function lookIn(processes: Running["processes"], homes: readonly string[], fresh: boolean): Promise<Open[]> {
  const found: Open[] = [];
  for (const { pid, argv } of processes) {
    const since = await startOf(pid, argv, fresh);
    if (since) for (const day = new Date(since); day.getTime() < Date.now() + DAY_MS; day.setDate(day.getDate() + 1)) for (const home of homes) {
      const place = join(home, "sessions", dayNamed(day));
      for (const name of await names(place)) {
        const record = join(place, name, "session.jsonl");
        if (await holds(join(place, name), pid, since) && await Bun.file(record).exists() && !await isLeft(record)) found.push({ record, side: await isSide(record) });
      }
    }
  }
  return found;
}

/**
 * The conversation of this process. Its own list says it from its first moment on, before a line of it is written. That list
 * stays behind where somebody goes back to an earlier message, which begins a new one: then the locks tell. A side chat has
 * one too, and the conversation it is beside goes on.
 */
export async function ownRecord({ processes, past }: Pick<Running, "processes" | "past">, homes: readonly string[], fresh = false): Promise<Claim> {
  if (past) return undefined;
  for (const { pid, argv } of processes) {
    const since = await startOf(pid, argv, fresh);
    if (since) for (const home of homes) {
      const id = await listed(home, pid, since);
      if (!id) continue;
      const folder = await folderOf(home, id), record = join(folder ?? join(home, "sessions", dayOf(id), id), "session.jsonl");
      if (!folder || !await Bun.file(record).exists()) return { begun: record };
      if (await holds(folder, pid, since) && !await isLeft(record)) return record;
    }
  }
  const open = (await openIn({ processes }, homes, fresh)).filter(({ side }) => !side);
  return open.length > 1 ? null : open[0]?.record;
}
