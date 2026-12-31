/** The anonymous telemetry's file names, lock helpers, saved records and their readers (telemetry.ts). */
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync, readFileSync, statSync, writeFileSync, type Stats } from "node:fs";
import { dirname } from "node:path";
import { countBucket, emptyUsage, harnessOf, TELEMETRY_ANSWER_WAYS, telemetryAgentVersion, TELEMETRY_VERSIONS_MAX, type TelemetryAgentDay, type TelemetryAnswerWay, TELEMETRY_COUNT_MAX, isCountedName, telemetryCountsChange, telemetryHarnesses, telemetrySettings, telemetrySurface, telemetryUsage, type InstallMethod, type TelemetryBucket, type TelemetryChange, type TelemetryHarness, type TelemetryIngress, type TelemetrySettings, type TelemetrySurface, type TelemetryUsage, type TelemetryWidthCounts } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { isJsonObject } from "../platform/http.ts";
import { savedLedger, type SettingsLedger } from "./telemetry-settings.ts";

export const TELEMETRY_URL = "https://herdr-web-ui-telemetry.devswha.workers.dev/v1/events";
export const ACTIVE_URL = "https://herdr-web-ui-telemetry.devswha.workers.dev/v1/active";
export const COUNTS_URL = "https://herdr-web-ui-telemetry.devswha.workers.dev/v1/counts";
export const SETTINGS_URL = "https://herdr-web-ui-telemetry.devswha.workers.dev/v1/settings";
export const FILE = "telemetry.json";
/** Each off replaces this mark. An on acknowledges the mark it saw without removing it. */
export const OFF_FILE = "telemetry-off";
/** A mark written for an off an older build kept in FILE alone: no off happened then, so an on asked before it still goes. */
export const MIGRATED_MARK = "migrated:";
export const LOCK_FILE = "telemetry.lock";
/** how long a server waits for another's lock before it skips its write (an off is not skipped: it is marked before this wait, and goes without the lock after it) */
export const LOCK_WAIT_MS = 200;
const LOCK_STALE_MS = 5_000;
/** a section holds the lock for well under a millisecond: one held this long, by anyone, was left behind */
const LOCK_MAX_HOLD_MS = 5 * 60_000;
export const heldLocks = new Set<string>();
export const CHANGE_BUSY = "Another Ovis server on this PC is changing the usage counts; try again";

export function sleepSync(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/**
 * whether the lock file was left by a server that is gone: its pid no longer runs, or it is this process's pid and this
 * process does not hold it (an earlier run with the same pid), or it never got a pid written and is older than
 * LOCK_STALE_MS (a lock being made has no pid for a moment), or anyone has held it past LOCK_MAX_HOLD_MS (a section takes
 * well under a millisecond; this also ends a lock whose pid another process reuses)
 */
export function staleLock(file: string): boolean {
  try {
    const [pid = NaN] = readFileSync(file, "utf8").split(" ").map(Number);
    const age = Date.now() - statSync(file).mtimeMs;
    if (age > LOCK_MAX_HOLD_MS) return true;
    if (!Number.isSafeInteger(pid) || pid <= 0) return age > LOCK_STALE_MS;
    // this process's pid on a lock it does not hold: an earlier run with the same pid (a container's) stopped inside a section
    if (pid === process.pid) return !heldLocks.has(file);
    try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    try { return Date.now() - statSync(file).mtimeMs > LOCK_STALE_MS; } catch { return false; }
  }
}
export const SEND_TIMEOUT_MS = 10_000;
/** A claim outlives a POST's timeout but can be reclaimed after a crash or a skipped completion write. */
const SEND_CLAIM_MS = 2 * SEND_TIMEOUT_MS;
export const START_DELAY_MS = 15_000;
/** after the notice was shown, time to read it and press Turn off before the first event goes */
export const NOTICE_GRACE_MS = 10 * 60_000;
/** the first notices that named the settings snapshot (3) and the daily visit with the agent kinds (4): packages/protocol/telemetry-notice.ts */
const SETTINGS_NOTICE_VERSION = 3;
const VISITS_NOTICE_VERSION = 4;
/**
 * how long after its UTC midnight a day's counts wait before they go: longer than a page holds what was done (LOOKS in
 * apps/web/client/count.tsx), so what was pressed in the day's last minute has arrived when the day is sent
 */
export const COUNTS_SETTLE_MS = 5 * 60_000;
const TELEMETRY_CHANGE_KEYS = new Set(["enabled", "notice_seen", "notice_version", "settings", "alert_opened", "counts", "generation"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** today's usage (its kinds of screen and ways in as much as its counts) changes on the wire at most this often, and only with a
 * visit: a resend for a new kind of agent in between carries the usage already sent, so no message tells when a count changed */
export const USAGE_RESEND_MS = 60 * 60_000;
/** a change is a few small fields and at most one settings snapshot, which the receiver takes only under 8 KiB with the rest of its event */
export const MAX_CHANGE_BYTES = 16 * 1024;

interface SendClaim {
  readonly id: string;
  readonly until: number;
}

function readClaim(value: unknown): SendClaim | undefined {
  if (!isJsonObject(value) || typeof value["id"] !== "string" || typeof value["until"] !== "number" || !Number.isFinite(value["until"])) return undefined;
  return { id: value["id"], until: value["until"] };
}

export function claimSend(entry: { claim?: SendClaim | undefined }): SendClaim | null {
  const now = Date.now();
  if (entry.claim && entry.claim.until > now) return null;
  const claim = { id: randomUUID(), until: now + SEND_CLAIM_MS };
  entry.claim = claim;
  return claim;
}

export interface ActiveDay {
  day: string;
  harnesses: TelemetryHarness[];
  sent: TelemetryHarness[] | null;
  /** a browser opened the app that day. A count made on a day without one (an alert at night) waits
   * for a visit that day and is never sent alone: the active row is a day the app was used */
  visited: boolean;
  usage: TelemetryUsage;
  sent_usage: TelemetryUsage | null;
  /** the usage last put on the wire for that day, answered or not: a retry within the hour carries it again, since
   * a receiver may have read a message whose answer was lost; null before one went */
  wire_usage: TelemetryUsage | null;
  sent_at: number | null;
  claim?: SendClaim | undefined;
  /** the day's answers per way, exactly: `usage.answers` sends only their buckets */
  answer_counts: Partial<Record<TelemetryAnswerWay, number>>;
}

/** Where a visit was made: the kind of screen, the way in, and whether it was the screens of 0.6 that were opened. */
export interface TelemetryVisit { surface?: TelemetrySurface | null | undefined; ingress?: TelemetryIngress | null | undefined; next?: boolean }

/** What a visit saw of one pane: its agent, whether an Ovis server started it (launched-agents.ts), and the version its session names. */
export interface VisitPane {
  agent: string | null | undefined;
  ovis?: boolean;
  version?: string | null;
}

/** `agents` with what one visit saw added: per kind, the most panes of each origin at one visit, and the versions named. */
export function withPanes(agents: Partial<Record<TelemetryHarness, TelemetryAgentDay>>, panes: readonly VisitPane[]): Partial<Record<TelemetryHarness, TelemetryAgentDay>> {
  const seen = new Map<TelemetryHarness, { ovis: number; other: number; versions: Set<string> }>();
  for (const pane of panes) {
    const kind = harnessOf(pane.agent);
    if (kind === null) continue;
    const day = seen.get(kind) ?? { ovis: 0, other: 0, versions: new Set<string>() };
    if (pane.ovis) day.ovis += 1; else day.other += 1;
    const version = telemetryAgentVersion(pane.version);
    if (version !== null) day.versions.add(version);
    seen.set(kind, day);
  }
  const next = { ...agents };
  for (const [kind, now] of seen) {
    const before = agents[kind];
    next[kind] = {
      ovis: Math.min(Math.max(before?.ovis ?? 0, now.ovis), TELEMETRY_COUNT_MAX),
      other: Math.min(Math.max(before?.other ?? 0, now.other), TELEMETRY_COUNT_MAX),
      versions: [...new Set([...(before?.versions ?? []), ...now.versions])].sort().slice(0, TELEMETRY_VERSIONS_MAX),
    };
  }
  return next;
}

function readAnswerCounts(value: unknown): Partial<Record<TelemetryAnswerWay, number>> {
  const counts: Partial<Record<TelemetryAnswerWay, number>> = {};
  if (!isJsonObject(value)) return counts;
  for (const way of TELEMETRY_ANSWER_WAYS) {
    const count = value[way];
    if (typeof count === "number" && Number.isInteger(count) && count > 0) counts[way] = Math.min(count, TELEMETRY_COUNT_MAX);
  }
  return counts;
}

export function withKind<T extends string>(list: readonly T[], item: T | null | undefined): T[] {
  return item ? [...new Set([...list, item])].sort() : [...list];
}

export interface Timer { clear(): void }

/**
 * a pane's agent waiting for its user: whether an answer from Ovis was delivered to it, whether it is over (and waits only
 * for the pane's answers under way), and the counting generation it began under (null: begun while nothing was counted)
 */
export interface PaneWait { answered: boolean; ended: boolean; generation: number | null }
/** the most waits kept: one per pane, so more are of panes long closed */
export const MAX_WAITS = 256;

export function utcDay(ms: number): string { return new Date(ms).toISOString().slice(0, 10); }

export function sameHarnesses(a: readonly TelemetryHarness[], b: readonly TelemetryHarness[]): boolean {
  return a.length === b.length && a.every((harness, index) => harness === b[index]);
}

export function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export function readActive(value: unknown): ActiveDay[] {
  if (!Array.isArray(value)) return [];
  const days: ActiveDay[] = [];
  for (const item of value) {
    if (!isJsonObject(item) || typeof item["day"] !== "string" || !DAY.test(item["day"])) continue;
    const harnesses = telemetryHarnesses(item["harnesses"]);
    const sent = item["sent"] === null ? null : telemetryHarnesses(item["sent"]);
    if (!harnesses || (item["sent"] !== null && !sent)) continue;
    if (days.some((known) => known.day === item["day"])) continue;
    const kept = telemetryUsage(item["usage"]);
    // a day an older build kept has no agents or answers yet: counted from here on
    const usage = kept === null ? emptyUsage() : { ...emptyUsage(), ...kept };
    const sentUsage = item["sent_usage"] === undefined ? (sent === null ? null : kept ?? emptyUsage()) : telemetryUsage(item["sent_usage"]);
    const wireUsage = item["wire_usage"] === undefined ? sentUsage : telemetryUsage(item["wire_usage"]);
    const sentAt = typeof item["sent_at"] === "number" && Number.isFinite(item["sent_at"]) ? item["sent_at"] : null;
    days.push({ day: item["day"], harnesses, sent, visited: item["visited"] !== false, usage, sent_usage: sentUsage, wire_usage: wireUsage, sent_at: sentAt, claim: readClaim(item["claim"]), answer_counts: readAnswerCounts(item["answer_counts"]) });
  }
  return days.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/**
 * The days with no usage counted: a day that only had counts (no visit) goes, and a delivered day keeps
 * its delivery without the usage, so dropping it sends nothing.
 */
function withoutUsage(days: ActiveDay[]): ActiveDay[] {
  return days.filter((entry) => entry.visited).map((entry) => ({ ...entry, usage: emptyUsage(), sent_usage: entry.sent_usage === null ? null : emptyUsage(), wire_usage: entry.wire_usage === null ? null : emptyUsage(), answer_counts: {} }));
}

interface WidthTally {
  counts: Record<string, number>;
  shown: string[];
}

interface CountDay {
  day: string;
  version: string;
  narrow: WidthTally | null;
  wide: WidthTally | null;
  /** what ran without a page; null when nothing did, undefined on a day an app kept that counted no features */
  host: WidthTally | null | undefined;
  /** of the screens of 0.6; null where they were not opened, undefined on a day an app kept that did not have them */
  next_narrow: WidthTally | null | undefined;
  next_wide: WidthTally | null | undefined;
  claim?: SendClaim | undefined;
}

function readTally(value: unknown): WidthTally | null {
  if (!isJsonObject(value) || !isJsonObject(value["counts"]) || !Array.isArray(value["shown"])) return null;
  const counts: Record<string, number> = {};
  for (const [name, count] of Object.entries(value["counts"])) {
    if (isCountedName(name) && typeof count === "number" && Number.isInteger(count) && count >= 1) counts[name] = Math.min(count, TELEMETRY_COUNT_MAX);
  }
  const shown = [...new Set(value["shown"].filter(isCountedName))].sort();
  return { counts, shown };
}

function readCountDays(value: unknown): CountDay[] {
  if (!Array.isArray(value)) return [];
  const days: CountDay[] = [];
  for (const item of value) {
    if (!isJsonObject(item) || typeof item["day"] !== "string" || !DAY.test(item["day"]) || typeof item["version"] !== "string") continue;
    if (days.some((known) => known.day === item["day"])) continue;
    const narrow = item["narrow"] === null ? null : readTally(item["narrow"]);
    const wide = item["wide"] === null ? null : readTally(item["wide"]);
    const [host, next_narrow, next_wide] = ["host", "next_narrow", "next_wide"].map((side) => item[side] === undefined ? undefined : item[side] === null ? null : readTally(item[side]));
    if (narrow === null && wide === null && !host && !next_narrow && !next_wide) continue;
    days.push({ day: item["day"], version: item["version"], narrow, wide, host, next_narrow, next_wide, claim: readClaim(item["claim"]) });
  }
  return days.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

function readSettingsUse(value: unknown): Saved["settings_use"] {
  const ledger = savedLedger(value);
  const claim = readClaim((value as { claim?: unknown } | null | undefined)?.claim);
  return ledger && { ...ledger, ...(claim ? { claim } : {}) };
}

/** A side's day as it leaves this PC: each counter used as its bucket, in name order, and the shown controls. */
export function widthCounts(tally: WidthTally | null): TelemetryWidthCounts | null {
  if (tally === null) return null;
  const counts: Record<string, TelemetryBucket> = {};
  for (const name of Object.keys(tally.counts).sort()) {
    const bucket = countBucket(tally.counts[name] ?? 0);
    if (bucket !== 0) counts[name] = bucket;
  }
  return { counts, shown: [...tally.shown] };
}

export interface Saved {
  install_id: string;
  enabled: boolean;
  enabled_mark: string | null;
  /** when the current notice (notice_version) was shown; null before, and for a file that saw only an older notice */
  notice_seen_at: string | null;
  notice_version: number;
  reported_version: string | null;
  /** an off came since the last delivered event: the version an update replaced was known before it, so the next
   * install or update event names none */
  replaced_forgotten: boolean;
  /**
   * how many offs have deleted what was not sent: a visit, a send or a browser batch begun before one does not write or
   * send after it. The browser hears it as TelemetryStatus.counts_generation and names it in each batch
   */
  forgotten: number;
  /** the visit days in `active` were recorded only after the current notice. A file without it (an older build's) may
   * hold a day recorded before the notice, so its days not yet delivered are dropped when read */
  visits_after_notice: true;
  /** the last browser's complete, allowlisted settings snapshot; null before one has */
  settings: TelemetrySettings | null;
  active: ActiveDay[];
  /** the usage in `active` was counted only after the current notice. A file without it (an older build's) may hold usage
   * counted before the notice, so its usage is dropped when read; so is any usage while the current notice is unseen */
  usage_after_notice: true;
  /** days whose counts were not delivered yet, ascending, no older than COUNTS_LATE_DAYS; counted only after the current notice */
  counts: CountDay[];
  /** which settings this PC's browsers changed, and what of it was not delivered yet; read only after the current notice. Null while none was told */
  settings_use: (SettingsLedger & { claim?: SendClaim | undefined }) | null;
}

export type Env = Record<string, string | undefined>;

export function telemetryBlocked(env: Env): boolean {
  const own = env["OVIS_TELEMETRY"]?.trim().toLowerCase();
  if (own && ["0", "false", "off", "no"].includes(own)) return true;
  const dnt = env["DO_NOT_TRACK"]?.trim();
  if (dnt && dnt !== "0") return true;
  return Boolean(env["CI"] || env["HERDR_TEST_MODE"] || env["HERDR_TEST_SESSION"]);
}

/**
 * What a visit's `/ws?surface=` gives the day's usage: a known kind of screen; null when the page named none (a page
 * from before surfaces: the visit still counts its way in); or false for any other value, whose connection then counts
 * no usage at all, neither a screen nor its way in. The connection itself is never refused for it.
 */
export function visitSurface(asked: string | null): TelemetrySurface | null | false {
  return asked === null ? null : telemetrySurface(asked) ?? false;
}

export function installMethod(env: Env): InstallMethod {
  if (env["HERDR_PLUGIN_ROOT"]) return "plugin";
  return env["OVIS_MANAGED"] === "1" ? "managed" : "source";
}

export function telemetryChange(value: unknown): TelemetryChange | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;

    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string" || !TELEMETRY_CHANGE_KEYS.has(key))) return null;

    const clean: TelemetryChange = {};
    for (const key of keys as string[]) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return null;
      switch (key) {
        case "enabled":
          if (typeof descriptor.value !== "boolean") return null;
          clean.enabled = descriptor.value;
          break;
        case "notice_seen":
          if (descriptor.value !== true) return null;
          clean.notice_seen = true;
          break;
        case "notice_version":
          if (descriptor.value !== NOTICE_VERSION) return null;
          clean.notice_version = NOTICE_VERSION;
          break;
        case "settings": {
          const settings = telemetrySettings(descriptor.value);
          if (!settings) return null;
          clean.settings = settings;
          break;
        }
        case "alert_opened":
          if (descriptor.value !== true) return null;
          clean.alert_opened = true;
          break;
        case "generation":
          if (typeof descriptor.value !== "number" || !Number.isSafeInteger(descriptor.value) || descriptor.value < 0) return null;
          clean.generation = descriptor.value;
          break;
        case "counts": {
          const counts = telemetryCountsChange(descriptor.value);
          if (!counts) return null;
          clean.counts = counts;
          break;
        }
      }
    }
    if (clean.notice_seen === true && clean.notice_version !== NOTICE_VERSION) return null;
    return clean;
  } catch {
    return null;
  }
}

/** Null is a missing mark; undefined means the mark could not be read and the counts stay off. */
export function offMark(offFile: string): string | null | undefined {
  let stat: Stats;
  try {
    stat = lstatSync(offFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    try {
      accessSync(dirname(offFile), constants.R_OK | constants.X_OK);
      return null;
    } catch { return undefined; }
  }
  if (!stat.isFile()) return undefined;
  try {
    // Older versions wrote an empty file.
    return readFileSync(offFile, "utf8") || `legacy:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch { return undefined; }
}

/** the bits of a page's counting generation below the counter: they name the off mark */
const MARK_BITS = 24;

/**
 * The counting generation a page hears (TelemetryStatus.counts_generation) and names with its settings and batches: the
 * counter of offs, and below it a hash of the off mark. Every off writes a new mark, and a mark never comes back once
 * replaced, so a generation heard before an off is not the one after it, even when the off's server went before it raised
 * the counter (#4213). It still grows with every off that does raise it, which a page's counts rely on.
 */
export function pageGeneration(forgotten: number, mark: string | null | undefined): number {
  const tag = typeof mark === "string" ? createHash("sha256").update(mark).digest().readUIntBE(0, MARK_BITS / 8) : 0;
  return Math.min(forgotten, Math.floor(Number.MAX_SAFE_INTEGER / 2 ** MARK_BITS)) * 2 ** MARK_BITS + tag;
}

/** Whether FILE itself says on, whatever the mark says; false when it cannot be read. */
export function fileSaysOn(file: string): boolean {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isJsonObject(value) && value["enabled"] !== false;
  } catch { return false; }
}

export function keptDiffers(file: string, saved: Saved): boolean {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (value["visits_after_notice"] !== true) return true;
    return JSON.stringify([value["active"] ?? [], value["counts"] ?? [], value["settings"] ?? null, value["settings_use"] ?? null]) !== JSON.stringify([saved.active, saved.counts, saved.settings, saved.settings_use]);
  } catch { return false; }
}

export function readSaved(file: string, offFile: string): Saved | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isJsonObject(value) || typeof value["install_id"] !== "string" || value["install_id"] === "") return null;
    // a switch an older build turned off is copied into OFF_FILE whenever it is read, so no late write of FILE can turn it
    // on; a read that cannot write it now still reads off, and the next read tries again
    const mark = offMark(offFile);
    if (value["enabled"] === false && mark === null) {
      try { writeFileSync(offFile, `${MIGRATED_MARK}${randomUUID()}`, { flag: "wx", mode: 0o600 }); } catch { /* already marked or read-only: still off */ }
    }
    // a notice from before it said what is sent now does not count: it is shown again first
    const noticeSeenAt = value["notice_version"] === NOTICE_VERSION && typeof value["notice_seen_at"] === "string" ? value["notice_seen_at"] : null;
    // the notice that was seen, if any: what was kept under it stays only as far as it said so
    const seenVersion = typeof value["notice_seen_at"] === "string" && typeof value["notice_version"] === "number" ? value["notice_version"] : 0;
    // days an older build kept may have been recorded before the notice: only the ones it delivered stay, so none is sent again
    // and a delivered one is cut back to what was delivered of it: what was added since may be from before an off
    const active = seenVersion < VISITS_NOTICE_VERSION ? [] : value["visits_after_notice"] === true ? readActive(value["active"]) : readActive(value["active"]).flatMap((entry) => entry.sent === null ? [] : [{ ...entry, harnesses: [...entry.sent], usage: entry.sent_usage ?? emptyUsage(), sent_usage: entry.sent_usage ?? emptyUsage(), wire_usage: entry.sent_usage ?? emptyUsage() }]);
    // a file that is off keeps nothing to send: an older build, or a write that failed, may have left rows in it
    const enabledMark = typeof value["enabled_mark"] === "string" ? value["enabled_mark"] : null;
    const on = value["enabled"] !== false && mark === enabledMark;
    return {
      install_id: value["install_id"],
      enabled: on,
      enabled_mark: enabledMark,
      notice_seen_at: noticeSeenAt,
      notice_version: NOTICE_VERSION,
      reported_version: typeof value["reported_version"] === "string" ? value["reported_version"] : null,
      replaced_forgotten: value["replaced_forgotten"] === true,
      forgotten: typeof value["forgotten"] === "number" && Number.isSafeInteger(value["forgotten"]) && value["forgotten"] >= 0 ? value["forgotten"] : 0,
      visits_after_notice: true,
      // an older build kept a snapshot told before its notice too: one from a file without the mark waits for a page to tell it again
      settings: on && seenVersion >= SETTINGS_NOTICE_VERSION && value["visits_after_notice"] === true ? telemetrySettings(value["settings"]) : null,
      active: !on ? [] : noticeSeenAt !== null && value["usage_after_notice"] === true ? active : withoutUsage(active),
      usage_after_notice: true,
      // counted only once the current notice was shown: a file whose notice is older keeps none
      counts: noticeSeenAt === null || !on ? [] : readCountDays(value["counts"]),
      settings_use: noticeSeenAt === null || !on ? null : readSettingsUse(value["settings_use"]),
    };
  } catch { return null; }
}
