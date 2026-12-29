import { readFile, stat, statfs } from "node:fs/promises";
import * as os from "node:os";
import { parse } from "node:path";
import type { Load } from "../wire/v1.ts";

const FRESH_MS = 1_500;
/** Two looks at the clocks of the CPU this far apart tell what it does now; older ones only what it did on average. */
const APART_MS = 250, STALE_MS = 30_000;
/** A disk that does not answer, on a network say, is left out. */
const DISK_MS = 1_500;
const SMALLEST_DISK = 1024 ** 3;

interface Clocks { at: number; busy: number; all: number; cores: number }
function clocks(): Clocks {
  const cores = os.cpus();
  const sum = (names: readonly ("user" | "nice" | "sys" | "irq" | "idle")[]): number => cores.reduce((total, { times }) => total + names.reduce((own, name) => own + times[name], 0), 0);
  return { at: Date.now(), busy: sum(["user", "nice", "sys", "irq"]), all: sum(["user", "nice", "sys", "irq", "idle"]), cores: cores.length };
}

let last: { at: number; load: Promise<Load> } | undefined, before: Clocks | undefined;
/** The disks that were asked and have not answered: each holds a thread of this process, so none is asked twice. */
const silent = new Set<string>();

/** What this PC has to do now. Who asks before it is known, or within a moment after, gets the same answer. */
export function load(): Promise<Load> {
  if (last && Date.now() - last.at <= FRESH_MS) return last.load;
  const now = last = { at: Infinity, load: read() }, known = (): void => { now.at = Date.now(); };
  now.load.then(known, known);
  return now.load;
}

async function read(): Promise<Load> {
  if (!before || Date.now() - before.at > STALE_MS || before.cores !== os.cpus().length) {
    before = clocks();
    await Bun.sleep(APART_MS);
  }
  const then = before, now = before = clocks(), all = now.all - then.all;
  const [memory, disks] = await Promise.all([used().catch(() => null), Promise.all([...new Set([parse(os.homedir()).root, os.homedir()])].map(diskAt))]);
  // two names of one disk have the same numbers
  const known = disks.filter((disk) => disk !== null).filter((disk, i, every) => every.findIndex((other) => other.id === disk.id || (other.used === disk.used && other.size === disk.size)) === i);
  return {
    cpu: all > 0 ? Math.min(1, Math.max(0, (now.busy - then.busy) / all)) : null, cores: now.cores, memory: memory === null ? null : { used: memory, size: os.totalmem() },
    // Windows counts none
    waiting: process.platform === "win32" ? null : os.loadavg(), since: Date.now() - os.uptime() * 1000, disks: known.map(({ path, used, size }) => ({ path, used, size })),
  };
}

/** The memory in use, without what is only kept in case it is read again: a PC with a warm cache is not full. */
async function used(): Promise<number | null> {
  if (process.platform === "linux") {
    const free = /^MemAvailable:\s+(\d+) kB/m.exec(await readFile("/proc/meminfo", "utf8"));
    return free && os.totalmem() - Number(free[1]) * 1024;
  }
  if (process.platform !== "darwin") return os.totalmem() - os.freemem();
  const text = await new Response(Bun.spawn(["/usr/bin/vm_stat"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2_000 }).stdout).text();
  const pages = (name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? NaN);
  // as its Activity Monitor counts
  const sum = (Math.max(0, pages("Anonymous pages") - pages("Pages purgeable")) + pages("Pages wired down") + pages("Pages occupied by compressor")) * Number(/page size of (\d+)/.exec(text)?.[1] ?? NaN);
  return Number.isFinite(sum) ? Math.min(sum, os.totalmem()) : null;
}

async function diskAt(path: string): Promise<{ id: number; path: string; used: number; size: number } | null> {
  if (silent.has(path)) return null;
  silent.add(path);
  const asked = Promise.all([stat(path), statfs(path)]).then(([{ dev }, { bsize, blocks, bfree, bavail }]) => {
    // as `df` counts: what only the system itself may still fill is no space for anybody
    const used = (blocks - bfree) * bsize, size = used + bavail * bsize;
    return size >= SMALLEST_DISK ? { id: dev, path, used, size } : null;
  }).catch(() => null).finally(() => { silent.delete(path); });
  return await Promise.race([asked, Bun.sleep(DISK_MS).then(() => null)]);
}
