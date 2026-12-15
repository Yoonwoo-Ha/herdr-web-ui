import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { processStartIdentity } from "../../platform/process-start.ts";

/**
 * local patch 15: what a pane's Codex process is known to have left, by a switch seen (its own report, a clear, its
 * screen): its command line's resume id (`spent`), and the report of its own the screen showed left behind (`stale`,
 * that word: thread and time). One per process: a terminal's address, its pid, its start (ticks after boot) and the boot.
 * No conversation or screen is kept.
 */
export interface SwitchMark {
  address: string;
  pid: number;
  start: number;
  boot: string | null;
  spent: boolean;
  stale: { thread: string; time: number } | null;
  /** the last report of its own the pane bound (its stored conversation and process checked): no earlier word is taken after it */
  bound?: { thread: string; time: number } | null;
}

/** far more than the Codex panes of one PC */
const MARK_LIMIT = 200;

/** this boot of Linux (`/proc/sys/kernel/random/boot_id`); null elsewhere, where a process's start already names its boot */
export function bootId(): string | null {
  if (process.platform !== "linux") return null;
  try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null; } catch { return null; }
}

const isMark = (entry: unknown): entry is SwitchMark => {
  const mark = entry as Partial<SwitchMark> | null;
  return mark !== null && typeof mark === "object" && typeof mark.address === "string" && Number.isSafeInteger(mark.pid)
    && Number.isSafeInteger(mark.start) && (mark.boot === null || typeof mark.boot === "string") && typeof mark.spent === "boolean"
    && (mark.stale === null || (typeof mark.stale === "object" && typeof mark.stale?.thread === "string" && Number.isSafeInteger(mark.stale?.time)))
    && (mark.bound === undefined || mark.bound === null || (typeof mark.bound === "object" && typeof mark.bound.thread === "string" && Number.isSafeInteger(mark.bound.time)));
};

/**
 * local patch 15: the switch marks, kept in Ovis's state folder (resume-ledger.ts's way: written whole, through a temporary
 * file) so a restarted server never shows a conversation the same process left. A mark counts only for its very process
 * on this boot: a pid given again (another start), a reboot or a new process is none of it.
 * No file is a first run: no marks. A file that does not read (damaged, in no shape written here, not readable now) is
 * unknown, never no marks: it is read again on every look and never written over; marks made meanwhile are kept here
 * and saved with its own once it reads. While it is unknown, a question no mark made here answers is null (cannot tell).
 */
export class SwitchMarks {
  /** the file's marks; null while it does not read */
  private marks: SwitchMark[] | null;
  /** marks made while the file did not read */
  private pending: SwitchMark[] = [];
  private warned = false;

  constructor(private readonly file: string | null, private readonly boot: () => string | null = bootId,
    private readonly startOf: (pid: number) => number | null = (pid) => processStartIdentity(pid)) {
    this.marks = file === null ? [] : SwitchMarks.load(file);
  }

  private static load(file: string): SwitchMark[] | null {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null; }
    try {
      const parsed = JSON.parse(text) as unknown;
      return Array.isArray(parsed) && parsed.every(isMark) ? parsed : null;
    } catch { return null; }
  }

  /** the file read again while it does not read; once it does, what was marked meanwhile joins it and is saved */
  private known(): SwitchMark[] | null {
    if (this.marks !== null || this.file === null) return this.marks;
    const read = SwitchMarks.load(this.file);
    if (read === null) {
      if (!this.warned) console.warn(`[herdr-core] codex switches: ${this.file} does not read; it is kept as it is, and asked again`);
      this.warned = true;
      return null;
    }
    // what was marked meanwhile joins the file's, field by field for the same process: a spent id stays spent, and of two
    // stale words the later stands (a spent mark made meanwhile never takes a stale word away); another process marked
    // meanwhile in that terminal is the one there now
    let merged = read;
    for (const mark of this.pending) {
      const kept = merged.find((each) => each.address === mark.address);
      const same = kept !== undefined && kept.pid === mark.pid && kept.start === mark.start && kept.boot === mark.boot;
      const next = same ? { ...kept, spent: kept.spent || mark.spent, stale: laterStale(kept.stale, mark.stale), bound: laterStale(kept.bound ?? null, mark.bound ?? null) } : mark;
      merged = [...merged.filter((each) => each.address !== mark.address), next];
    }
    this.marks = merged.slice(-MARK_LIMIT);
    this.pending = [];
    this.warned = false;
    this.save();
    return this.marks;
  }

  private find(list: readonly SwitchMark[], address: string, pid: number, start: number): SwitchMark | undefined {
    const boot = this.boot();
    return list.find((mark) => mark.address === address && mark.pid === pid && mark.start === start && mark.boot === boot);
  }

  /** whether anything changed */
  private put(address: string, pid: number, start: number, change: (mark: SwitchMark) => SwitchMark): boolean {
    const marks = this.known();
    const list = marks ?? this.pending;
    const boot = this.boot();
    const found = this.find(list, address, pid, start);
    const after = change(found ?? { address, pid, start, boot, spent: false, stale: null, bound: null });
    if (found !== undefined && JSON.stringify(after) === JSON.stringify(found)) return false;
    // one mark per terminal: an earlier process's there is no longer its
    const next = [...list.filter((mark) => mark.address !== address), after].slice(-MARK_LIMIT);
    if (marks === null) { this.pending = next; return true; }
    this.marks = next;
    this.save();
    return true;
  }

  spend(address: string, pid: number, start: number): boolean {
    return this.put(address, pid, start, (mark) => ({ ...mark, spent: true }));
  }

  /** whether that process's command line id is spent; null: the file does not read and nothing marked here tells */
  spent(address: string, pid: number, start: number): boolean | null {
    const marks = this.known();
    if (marks !== null) return this.find(marks, address, pid, start)?.spent === true;
    return this.find(this.pending, address, pid, start)?.spent === true ? true : null;
  }

  markStale(address: string, pid: number, start: number, report: { thread: string; time: number }): boolean {
    return this.put(address, pid, start, (mark) => ({ ...mark, stale: { thread: report.thread, time: report.time } }));
  }

  /**
   * Whether `report` is stale for that process, changing nothing: the word marked stale or one written no later (an
   * earlier word read late is no newer report), or one written before the last report bound. Null: the file does not
   * read and nothing marked here tells.
   */
  stale(address: string, pid: number, start: number, report: { thread: string; time: number }): boolean | null {
    const marks = this.known();
    const mark = this.find(marks ?? this.pending, address, pid, start);
    const told = mark !== undefined && ((mark.stale !== null && !newer(report, mark.stale)) || (mark.bound != null && newer(mark.bound, report)));
    // a file that does not read may hold a later word than any marked here: only "stale" is told then
    if (marks === null) return told ? true : null;
    return told;
  }

  /**
   * A report the pane has bound (its stored conversation and its process checked): kept as the last one bound, so no
   * earlier word is taken after it, and it lifts that process's stale mark where it is newer than the word marked.
   * Nothing while the file does not read: its words may be later still.
   */
  accept(address: string, pid: number, start: number, report: { thread: string; time: number }): boolean {
    // a word that is stale (or cannot be told) is no binding made: nothing changes
    if (this.stale(address, pid, start, report) !== false) return false;
    return this.put(address, pid, start, (kept) => ({
      ...kept,
      bound: laterStale(kept.bound ?? null, { thread: report.thread, time: report.time }),
      stale: kept.stale !== null && newer(report, kept.stale) ? null : kept.stale,
    }));
  }

  /**
   * Lets go of marks whose process is gone (another boot, its pid not alive or given to another start), and, with
   * `open` given, of terminals no longer open. A runtime replaced (none given) keeps the rest: the processes survive it.
   * A file that does not read is left as it is: only what was marked meanwhile is pruned.
   */
  prune(open?: ReadonlySet<string>): void {
    const boot = this.boot();
    const live = (mark: SwitchMark) => mark.boot === boot && this.startOf(mark.pid) === mark.start && (open === undefined || open.has(mark.address));
    this.pending = this.pending.filter(live);
    const marks = this.known();
    if (marks === null) return;
    const kept = marks.filter(live);
    if (kept.length === marks.length) return;
    this.marks = kept;
    this.save();
  }

  /** every mark let go (marks kept in memory alone: what a restart forgets) */
  forget(): void {
    this.marks = this.file === null ? [] : this.marks;
    if (this.file === null) this.pending = [];
  }

  private save(): void {
    if (this.file === null || this.marks === null) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(this.marks), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch (error) {
      console.warn(`[herdr-core] codex switches: the marks were not saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** of two words of one process, the later */
function laterStale(left: SwitchMark["stale"], right: SwitchMark["stale"]): SwitchMark["stale"] {
  if (left === null) return right;
  if (right === null) return left;
  return newer(right, left) ? right : left;
}

/** a word written after `than`: a later second, or another thread in the same second */
function newer(report: { thread: string; time: number }, than: { thread: string; time: number }): boolean {
  return report.time > than.time || (report.time === than.time && report.thread !== than.thread);
}
