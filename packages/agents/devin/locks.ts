import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Running } from "../agent.ts";

/**
 * Whoever has a conversation open keeps `session_locks/<conversation>.lock` locked, with the number of its process in it: that is
 * a `devin acp` below the one in the pane, another one for each conversation it goes to. A file stays when its process has ended.
 */
const LOCK = /^([a-z\d]+(?:-[a-z\d]+)*)\.lock$/;

/** By path, the process that a file names, as long as nobody has written it since. */
const written = new Map<string, { at: number; pid: number }>();
async function locksIn(folder: string): Promise<{ id: string; pid: number; at: number }[]> {
  const names = (await readdir(folder).catch(() => [])).flatMap((name) => LOCK.exec(name)?.[1] ?? []);
  return (await Promise.all(names.map(async (id) => {
    try {
      const path = join(folder, `${id}.lock`), { mtimeMs: at, size } = await stat(path);
      let known = written.get(path);
      if (known?.at !== at) {
        if (size > 20) return [];
        if (written.size > 5_000) written.clear();
        written.set(path, known = { at, pid: Number(await readFile(path, "utf8")) });
      }
      return Number.isSafeInteger(known.pid) && known.pid > 1 ? [{ id, ...known }] : [];
    } catch { return []; }
  }))).flat();
}

const isHolder = (argv: string): boolean => /(?:^|[\\/])devin(?:\.exe)?[\0 ]acp(?:[\0 ]|$)/.test(argv);

/** Whose child a process is, since when it runs, and whether it is one that holds a conversation for another one. */
interface Known { above: number; began: number; holds: boolean }
async function onLinux(pids: readonly number[]): Promise<Map<number, Known>> {
  const now = Date.now(), up = parseFloat(await readFile("/proc/uptime", "utf8").catch(() => ""));
  return new Map((await Promise.all(pids.map(async (pid): Promise<[number, Known][]> => {
    try {
      const [told, argv] = await Promise.all([readFile(`/proc/${pid}/stat`, "utf8"), readFile(`/proc/${pid}/cmdline`, "utf8")]), [, above, ticks] = /^.*\) \S+ (\d+) (?:\S+ ){17}(\d+)/s.exec(told) ?? [];
      return above && up ? [[pid, { above: Number(above), began: now - (up - Number(ticks) / 100) * 1_000, holds: isHolder(argv) }]] : [];
    } catch { return []; }
  }))).flat());
}
/** What `ps -o pid=,ppid=,etime=,command=` says at `now`, a line for each that still runs. */
export const knownIn = (ps: string, now: number): Map<number, Known> => new Map(ps.split("\n").flatMap((line): [number, Known][] => {
  const [, pid, above, days = 0, hours = 0, minutes, seconds, argv] = /^\s*(\d+)\s+(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line) ?? [];
  return argv === undefined ? [] : [[Number(pid), { above: Number(above), began: now - (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1_000, holds: isHolder(argv) }]];
}));
let asked: { of: string; at: number; all: Promise<Map<number, Known>> } | undefined;
/** Several panes are looked at each second, and all of them are told by one answer. */
function onDarwin(pids: readonly number[], fresh: boolean): Promise<Map<number, Known>> {
  const of = pids.toSorted((a, b) => a - b).join();
  if (!fresh && asked?.of === of && Date.now() - asked.at < 2_000) return asked.all;
  const all = (async () => {
    const now = Date.now(), child = Bun.spawn(["/bin/ps", "-ww", "-o", "pid=,ppid=,etime=,command=", "-p", of], { env: { LC_ALL: "C" }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3_000 });
    return knownIn(await new Response(child.stdout).text(), now);
  })().catch(() => new Map<number, Known>());
  asked = { of, at: Date.now(), all };
  return all;
}
/** `ps` tells whole seconds. */
const SLACK_MS = 2_000;

/**
 * The conversation that these processes have open: null where they have several, undefined where nothing tells of one. A file
 * that is older than the process of its number is of one that had that number before; so may be one whose process nobody knows.
 */
export async function heldBy(folder: string, processes: Running["processes"], fresh = false): Promise<string | null | undefined> {
  const front = new Set(processes.map(({ pid }) => pid)), locks = front.size > 0 ? await locksIn(folder) : [], pids = [...new Set(locks.map(({ pid }) => pid))];
  const known = pids.length === 0 ? new Map<number, Known>() : process.platform === "linux" ? await onLinux(pids) : process.platform === "darwin" ? await onDarwin(pids, fresh) : new Map<number, Known>();
  const own = locks.filter(({ pid, at }) => { const is = known.get(pid); return is && at >= is.began - SLACK_MS && (front.has(pid) || (is.holds && front.has(is.above))); }).sort((a, b) => b.at - a.at);
  // one process that went from one to the next has written the last one last
  return own.some(({ pid }) => pid !== own[0]!.pid) ? null : own[0]?.id;
}
