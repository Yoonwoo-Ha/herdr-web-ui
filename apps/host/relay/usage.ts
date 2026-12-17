/**
 * What this PC sent and received through the relay, counted here on its own relay connections (link.ts `onTraffic`)
 * and kept in `relay/usage.json` of its state folder: one sum a calendar day of this PC's own clock, for the day it
 * is and the six before it. The file is written USAGE_SAVE_MS after the first count it does not hold yet, and at once
 * when the relay stops or the server shuts down, so a stop that is asked for loses nothing and one that is not loses
 * at most that long. What the run itself carried is kept in memory only.
 *
 * The file follows the stored-format rules (docs/development.md): one a newer Ovis wrote is never written, and one
 * that cannot be read as usage is kept as `.bad` when the first count is saved over it.
 */
import { existsSync } from "node:fs";
import { uptime as pcUptime } from "node:os";
import { join } from "node:path";
import type { RelayTraffic, RelayUsage } from "../../../packages/protocol/protocol.ts";
import { isCount, isJsonObject } from "../platform/http.ts";
import { damagedCopy, readStateDocument, writeStateDocument } from "../platform/state-document.ts";

export const USAGE_SAVE_MS = 30_000;
const FILE_VERSION = 1;
const DAYS_SUMMED = 7;
/** More days than a clock set back and forth leaves behind: a file with more is not this log's. */
const MAX_DAYS_READ = 64;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export interface RelayUsageLogOptions {
  readonly stateDir: string;
  /** this PC's wall clock, in ms; its calendar days are the ones summed */
  readonly now?: () => number;
  /** how long this PC has been up, in ms: the run's length is counted on it, since setting the wall clock does not move it */
  readonly uptime?: () => number;
  readonly setTimeout?: (run: () => void, ms: number) => () => void;
}

const dayKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The days summed at `now`, the day it is first: calendar days, so a day of 23 or 25 hours is still one. */
function daysSummed(now: number): string[] {
  const today = new Date(now);
  return Array.from({ length: DAYS_SUMMED }, (_, back) => dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - back)));
}

type DaySum = { -readonly [Direction in keyof RelayTraffic]: number };

function savedDays(document: unknown): Map<string, DaySum> | null {
  if (!isJsonObject(document) || document["v"] !== FILE_VERSION || !isJsonObject(document["days"])) return null;
  const entries = Object.entries(document["days"]);
  if (entries.length > MAX_DAYS_READ) return null;
  const days = new Map<string, DaySum>();
  for (const [day, sum] of entries) {
    if (!DAY_KEY.test(day) || !isJsonObject(sum) || !isCount(sum["sent"]) || !isCount(sum["received"])) return null;
    days.set(day, { sent: sum["sent"], received: sum["received"] });
  }
  return days;
}

export class RelayUsageLog {
  private readonly stateDir: string;
  private readonly path: string;
  private readonly now: () => number;
  private readonly uptime: () => number;
  private readonly setTimeout: NonNullable<RelayUsageLogOptions["setTimeout"]>;
  /** when this run began, on the uptime clock */
  private readonly started: number;
  private readonly run: DaySum = { sent: 0, received: 0 };
  /** read from the file at the first count or read, so a PC that never uses the relay opens no file */
  private days: Map<string, DaySum> | undefined;
  /** the calendar day the clock is in, kept until the clock leaves it: a frame is counted without making a date */
  private day: { readonly key: string; readonly from: number; readonly until: number } | undefined;
  /** the file is one this release must not write: a newer Ovis's, or one it could not open */
  private readOnly = false;
  private damaged = false;
  private unsaved = false;
  private cancelSave: (() => void) | undefined;

  constructor(options: RelayUsageLogOptions) {
    this.stateDir = options.stateDir;
    this.path = join(options.stateDir, "relay", "usage.json");
    this.now = options.now ?? Date.now;
    this.uptime = options.uptime ?? (() => pcUptime() * 1000);
    this.setTimeout = options.setTimeout ?? ((run, ms) => {
      const timer = setTimeout(run, ms);
      // a save still waiting never holds the process open: a shutdown flushes it first
      timer.unref();
      return () => clearTimeout(timer);
    });
    this.started = this.uptime();
  }

  private dayAt(now: number): string {
    if (this.day && now >= this.day.from && now < this.day.until) return this.day.key;
    const date = new Date(now);
    const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
    this.day = { key: dayKey(date), from: new Date(year, month, day).getTime(), until: new Date(year, month, day + 1).getTime() };
    return this.day.key;
  }

  private load(): Map<string, DaySum> {
    if (this.days) return this.days;
    this.days = new Map();
    let read: ReturnType<typeof readStateDocument>;
    try { read = readStateDocument(this.path); } catch (error) {
      this.readOnly = true;
      console.error(`Cannot read ${this.path} (${(error as NodeJS.ErrnoException).code ?? "error"}); relay usage is counted for this run only and not saved until it can be read`);
      return this.days;
    }
    if (read.kind === "missing") return this.days;
    const version = read.kind === "json" && isJsonObject(read.value) ? read.value["v"] : undefined;
    if (typeof version === "number" && version > FILE_VERSION) {
      this.readOnly = true;
      console.error(`${this.path} was written by a newer Ovis; relay usage is counted for this run only here and that file is left as it is`);
      return this.days;
    }
    const saved = read.kind === "json" ? savedDays(read.value) : null;
    if (saved === null) {
      this.damaged = true;
      console.error(`${this.path} is not a record of relay usage; counting starts again, and the next save keeps it as ${damagedCopy(this.path)}`);
    } else this.days = saved;
    return this.days;
  }

  count(direction: keyof RelayTraffic, bytes: number): void {
    const days = this.load();
    const today = this.dayAt(this.now());
    let sum = days.get(today);
    if (!sum) {
      sum = { sent: 0, received: 0 };
      days.set(today, sum);
    }
    sum[direction] += bytes;
    this.run[direction] += bytes;
    this.unsaved = true;
    if (!this.readOnly) this.cancelSave ??= this.setTimeout(() => { this.cancelSave = undefined; this.flush(); }, USAGE_SAVE_MS);
  }

  read(): RelayUsage {
    const days = this.load();
    const now = this.now();
    const [today, ...earlier] = daysSummed(now);
    const none: RelayTraffic = { sent: 0, received: 0 };
    const todays = days.get(today!) ?? none;
    const week = earlier.reduce<RelayTraffic>((sum, day) => {
      const counted = days.get(day) ?? none;
      return { sent: sum.sent + counted.sent, received: sum.received + counted.received };
    }, todays);
    return { session: { seconds: Math.max(0, Math.round((this.uptime() - this.started) / 1000)), ...this.run }, today: { ...todays }, last_7_days: week };
  }

  /** Writes what was counted since the last write; a write that fails is tried again with the next count. */
  flush(): void {
    this.cancelSave?.();
    this.cancelSave = undefined;
    if (!this.unsaved || this.readOnly || !this.days) return;
    // a count that comes as the server stops is not written into a state folder that was removed meanwhile
    if (!existsSync(this.stateDir)) return;
    const oldest = daysSummed(this.now()).at(-1)!;
    // a day after today (the clock was set back, or the PC moved west) is kept for when it is today again
    for (const day of [...this.days.keys()]) if (day < oldest) this.days.delete(day);
    try {
      // a save that set the damaged file aside and then failed has kept it already: there is none to keep again
      const keepDamaged = this.damaged && existsSync(this.path);
      writeStateDocument(this.path, JSON.stringify({ v: FILE_VERSION, days: Object.fromEntries([...this.days].sort(([a], [b]) => a.localeCompare(b))) }), keepDamaged);
      this.damaged = false;
      this.unsaved = false;
    } catch (error) {
      console.warn(`Could not save ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
