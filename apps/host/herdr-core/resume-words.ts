import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * local patch 15: what a program reported to hc about how it comes back (OSC 7577), as hc keeps it for one terminal: the
 * report of one process (`pid`, at `time`, seconds), `record` its command and the process it names (pid and start in
 * ticks after boot, /proc stat), or null where the process took its report back (`clear=1`).
 */
export interface ResumeWord {
  pid: number;
  time: number;
  record: { ownerPid: number; ownerStart: number; argv: string[]; cwd: string | null } | null;
}

/** the words of a terminal (null: kept in a shape not read here, or a terminal hc keeps no state of), or why none could be read */
export type ResumeWordsRead = { kind: "read"; words: (address: string) => ResumeWord[] | null } | { kind: "unknown"; why: string };

const number = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);

/** one terminal's `resume.words`, or null where its `resume` or any of them is not as hc 0.1.23 writes them */
function wordsOf(resume: unknown): ResumeWord[] | null {
  if (resume === null || resume === undefined) return [];
  // a resume that is no object (a string, a number, a list) is no state hc writes: unknown, not "no report"
  if (typeof resume !== "object" || Array.isArray(resume)) return null;
  const words = (resume as { words?: unknown }).words;
  if (words === undefined || words === null) return [];
  if (typeof words !== "object" || Array.isArray(words)) return null;
  const read: ResumeWord[] = [];
  for (const [key, value] of Object.entries(words as Record<string, unknown>)) {
    const pid = Number(key);
    const word = value as { time?: unknown; record?: unknown } | null;
    if (!Number.isSafeInteger(pid) || pid <= 0 || word === null || typeof word !== "object" || !number(word.time)) return null;
    if (word.record === null) { read.push({ pid, time: word.time, record: null }); continue; }
    const record = word.record as { owner?: { pid?: unknown; start?: unknown }; argv?: unknown; reported_cwd?: unknown } | undefined;
    if (record === undefined || typeof record !== "object" || !number(record.owner?.pid) || !number(record.owner?.start)
      || !Array.isArray(record.argv) || !record.argv.every((arg) => typeof arg === "string")) return null;
    read.push({ pid, time: word.time, record: { ownerPid: record.owner.pid, ownerStart: record.owner.start, argv: record.argv as string[],
      cwd: typeof record.reported_cwd === "string" ? record.reported_cwd : null } });
  }
  return read;
}

/** every terminal's words in hc's `terminals.json` by its address, or null where the file is not read as hc writes it */
export function parseResumeWords(text: string): Map<string, ResumeWord[] | null> | null {
  let state: unknown;
  try { state = JSON.parse(text); } catch { return null; }
  const terminals = (state as { terminals?: unknown } | null)?.terminals;
  if (terminals === null || typeof terminals !== "object") return null;
  const words = new Map<string, ResumeWord[] | null>();
  for (const terminal of Array.isArray(terminals) ? terminals : Object.values(terminals)) {
    const address = (terminal as { address?: unknown } | null)?.address;
    if (typeof address === "string") words.set(address, wordsOf((terminal as { resume?: unknown }).resume));
  }
  return words;
}

/** what tells one state of a file from another: a replacement (another inode), any write (its times), its size */
function fileKey(path: string): { key: string; mtimeMs: number } | null {
  try {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    return stat === undefined ? null : { key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`, mtimeMs: Number(stat.mtimeNs / 1_000_000n) };
  } catch { return null; }
}

/** how long a file must have stood still for its read to be kept: a write within the clock's tick may keep its size and times */
const SETTLED_MS = 1_000;

/**
 * local patch 15: the resume words hc keeps for its terminals, read only, from the state folder of the core this server
 * reached (`folder`, coreStateFolder): its `core.json` must name that core (`coreId`, hello's). The file is read again
 * only once it changed (another inode, size or time); one that changed while it was read, is not in hc's shape, or
 * names another core is unknown, never a state. A read is kept only once the file stood still for SETTLED_MS.
 */
export class CoreResumeWords {
  private kept: { key: string; core: string; words: Map<string, ResumeWord[] | null> } | null = null;

  constructor(private readonly folder: string | null, private readonly coreId: () => Promise<string | null>, private readonly now: () => number = Date.now) {}

  async read(): Promise<ResumeWordsRead> {
    if (this.folder === null) return { kind: "unknown", why: "no state folder" };
    let core: string | null;
    try { core = await this.coreId(); } catch { core = null; }
    if (core === null) return { kind: "unknown", why: "the core named no id" };
    // the folder's core is asked on every read: a cached read of another core's terminals is none of this one's
    let named: unknown;
    try { named = (JSON.parse(readFileSync(join(this.folder, "core.json"), "utf8")) as { id?: unknown } | null)?.id; }
    catch { return { kind: "unknown", why: "the state was not read" }; }
    if (named !== core) { this.kept = null; return { kind: "unknown", why: "another core's state" }; }
    const file = join(this.folder, "terminals.json");
    const before = fileKey(file);
    if (before === null) return { kind: "unknown", why: "no terminals.json" };
    // a terminal hc keeps no state of is unknown, and one in no shape read here stays null: neither is "no report"
    const answer = (words: Map<string, ResumeWord[] | null>): ResumeWordsRead => ({ kind: "read", words: (address) => (words.has(address) ? words.get(address)! : null) });
    if (this.kept !== null && this.kept.key === before.key && this.kept.core === core) return answer(this.kept.words);
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch { return { kind: "unknown", why: "the state was not read" }; }
    if (fileKey(file)?.key !== before.key) return { kind: "unknown", why: "changed while read" };
    const words = parseResumeWords(text);
    if (words === null) return { kind: "unknown", why: "not in hc's shape" };
    this.kept = this.now() - before.mtimeMs >= SETTLED_MS ? { key: before.key, core, words } : null;
    return answer(words);
  }
}
