/**
 * Anonymous install and update counts (packages/protocol/telemetry.ts). One event when an install first
 * runs, one when it runs a new version; nothing in between. Plus one active message per UTC day
 * a browser visits, naming the kinds of coding agents running then and the day's usage (the
 * kinds of screen and ways in of its visits, and its prompt answers and pane alerts counted by
 * `tally`, both only once the current notice was shown); a later visit that day resends it when a
 * new kind of agent appeared, or the usage changed and USAGE_RESEND_MS passed since it last went
 * (an earlier resend carries the usage already sent). Once a day has ended, its counts message (what
 * a browser said it used that day, `tallyCounts`) goes once, as buckets; a day's exact numbers stay
 * here, and they are dropped when the switch is turned off. With them goes one settings message, naming which settings
 * the browsers changed and whether they stayed so (`tallySettings`, telemetry-settings.ts): where each stands, never when
 * it changed. No event or message goes out before the app has
 * shown its notice once, while the switch is off, or where the environment says not to.
 * Events include the schema-validated settings snapshot that the screens before 0.6 told last; free-form strings and
 * account identifiers are summarized or omitted in it.
 * Only the real entrypoint (index.ts) makes one of these, so tests and a remote PC's bridge
 * send nothing.
 */
import { localQuality } from "../runtime/quality.ts";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ACTIVE_LATE_DAYS, countBucket, COUNTS_LATE_DAYS, emptyUsage, harnessOf, sameUsage, type TelemetryAnswerWay, TELEMETRY_COUNT_MAX, telemetrySettings, type TelemetryActive, type TelemetryBucket, type TelemetryChange, type TelemetryCounts, type TelemetryCountsChange, type TelemetryCountSide, type TelemetryEvent, type TelemetryHarness, type TelemetryRuntime, type TelemetryStatus, type TelemetryUsage, type TelemetryUsageCount } from "../../../packages/protocol/telemetry.ts";
import { COUNTS_ON, NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import type { TelemetrySettingsReading } from "../../../packages/protocol/telemetry-settings.ts";
import { LIST } from "../../../packages/wire/counted.ts";
import { closeSettingsDay, emptyLedger, readSettings, settingsMessage } from "./telemetry-settings.ts";
import { HostUse, Uses } from "./telemetry-host-use.ts";
import { badRequest, isJsonObject, jsonResponse } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { heldStateFolderPath, type StateFolderHold } from "../platform/state-folder.ts";
import { FileBusyError } from "../platform/file-pool.ts";
import { updateRequestAllowed } from "./updates/update-api.ts";
import { TELEMETRY_URL, ACTIVE_URL, COUNTS_URL, SETTINGS_URL, FILE, OFF_FILE, MIGRATED_MARK, LOCK_FILE, LOCK_WAIT_MS, heldLocks, CHANGE_BUSY, sleepSync, staleLock, SEND_TIMEOUT_MS, START_DELAY_MS, NOTICE_GRACE_MS, COUNTS_SETTLE_MS, USAGE_RESEND_MS, MAX_CHANGE_BYTES, claimSend, type ActiveDay, type VisitPane, withPanes, withKind, type Timer, type PaneWait, MAX_WAITS, type TelemetryVisit, utcDay, sameHarnesses, message, readActive, widthCounts, type Saved, type Env, telemetryBlocked, installMethod, telemetryChange, offMark, pageGeneration, fileSaysOn, keptDiffers, readSaved } from "./telemetry-records.ts";

export class Telemetry {
  private saved: Saved;
  private sending: Promise<void> | null = null;
  private abort?: AbortController | undefined;
  private timer?: ReturnType<typeof setTimeout>;
  private activeSending: Promise<void> | null = null;
  private activeAgain = false;
  private activeAgainVisit = false;
  private activeAbort?: AbortController | undefined;
  private activeTimer?: Timer;
  private countsSending: Promise<void> | null = null;
  private readonly countsDelivered = new Map<string, number>();
  private countsAbort?: AbortController | undefined;
  private settingsSending: Promise<void> | null = null;
  private settingsAbort?: AbortController | undefined;
  /** how deep this server is in a lock section: one inside another takes no second lock, so a server never waits on itself */
  private lockDepth = 0;
  private lockStamp: string | null = null;
  private countsTimer?: Timer;
  private readonly directory: string;
  private readonly file: string;
  private readonly offFile: string;
  private starting = true;
  private lostFolder = false;
  /** false when the state file could not be written: then nothing is sent (it could not be remembered) */
  private writable = true;
  /** what agents, scripts and the server itself did, on its way into today's counts */
  readonly host = new HostUse(this.into("host"));
  /** what is used on the screens, by the width of their window, on its way there too */
  readonly next = { narrow: new Uses(this.into("next_narrow")), wide: new Uses(this.into("next_wide")) };
  /** each pane whose agent waits for its user (`paneStatus`), in memory only */
  private readonly waits = new Map<string, PaneWait>();
  /** each pane's answers from Ovis under way (`answering`) */
  private readonly inFlight = new Map<string, number>();

  private into(width: TelemetryCountSide): ConstructorParameters<typeof Uses>[0] {
    return {
      generation: () => this.countsOn() && this.countingUsage() ? pageGeneration(this.saved.forgotten, offMark(this.offFile)) : null,
      now: () => this.now(),
      tell: (batch) => { this.tallyCounts({ width, ...batch }); },
      arm: (fn, ms) => this.arm(fn, ms),
    };
  }

  constructor(private readonly options: {
    stateDir: string;
    stateFolderHold?: StateFolderHold | undefined;
    version: string;
    env: Env;
    fetch: typeof fetch;
    url?: string;
    activeUrl?: string;
    countsUrl?: string;
    settingsUrl?: string;
    /** whether buttons are counted; COUNTS_ON (this build's notice says so) when unset. Tests turn it on */
    countsOn?: boolean | undefined;
    platform?: string;
    arch?: string;
    previousVersion?: () => string | null;
    runtime?: TelemetryRuntime | undefined;
    now?: () => number;
    noticeGraceMs?: number;
    setTimer?: (fn: () => void, ms: number) => Timer;
  }) {
    this.directory = options.stateFolderHold ? heldStateFolderPath(options.stateDir, options.stateFolderHold) : options.stateDir;
    this.file = join(this.directory, FILE);
    this.offFile = join(this.directory, OFF_FILE);
    // a first run's state directory is made before the mark is looked for: one that is not there reads off
    try { if (!options.stateFolderHold) mkdirSync(options.stateDir, { recursive: true, mode: 0o700 }); } catch { /* not made: offMark reads off */ }
    const saved = readSaved(this.file, this.offFile);
    // a state made fresh names no version an update replaced: the updater's record of it is from before this file (one a
    // purge removed, or one that never was)
    this.saved = saved ?? { install_id: randomUUID(), enabled: offMark(this.offFile) === null, enabled_mark: null, notice_seen_at: null, notice_version: NOTICE_VERSION, reported_version: null, replaced_forgotten: true, forgotten: 0, visits_after_notice: true, settings: null, active: [], usage_after_notice: true, counts: [], settings_use: null };
    // what was read and not kept (an older build's rows, an off file's) is written away once, so it does not stay on disk
    if (saved) {
      this.locked(() => {
        this.refresh();
        if (!keptDiffers(this.file, this.saved)) return;
        try { this.persist(); } catch (error) {
          console.error(`telemetry: ${this.file} could not be written (${error instanceof Error ? error.message : String(error)})`);
        }
      }, () => this.skipped("the start's cleaned state"));
    } else {
      this.locked(() => {
        const made = readSaved(this.file, this.offFile);
        if (made) { this.saved = made; return; }
        try { this.persist(); } catch (error) {
          this.writable = false;
          console.error(`telemetry: ${this.file} could not be written, so nothing will be sent (${error instanceof Error ? error.message : String(error)})`);
        }
      }, () => { this.skipped("a new state"); this.refresh(); });
    }
    // the environment forbids sending: as an off, whatever was kept and not sent is deleted, so none of it goes once the
    // variable is removed; like an off it goes without the lock when another server holds it
    if (this.blocked() && this.writable) {
      const purge = () => {
        this.refresh();
        this.forgetUnsent();
        try { this.persist(); } catch (error) {
          if (!this.available()) return;
          // the deletion could not be written: the old file would send what it holds once the variable is gone, so the file
          // goes instead (a removal usually still works on a full disk; the next start makes a new install ID)
          console.error(`telemetry: ${this.file} could not be written, so it is removed (${error instanceof Error ? error.message : String(error)})`);
          try { rmSync(this.file, { force: true }); } catch (removal) {
            console.error(`telemetry: ${this.file} could not be removed either (${removal instanceof Error ? removal.message : String(removal)})`);
          }
        }
      };
      this.locked(purge, purge);
    }
    this.starting = false;
  }

  /** An unverified folder stops startup. Losing it later disables telemetry, including scheduled sends. */
  private available(): boolean {
    if (this.lostFolder) return false;
    if (!this.options.stateFolderHold) return true;
    try {
      heldStateFolderPath(this.options.stateDir, this.options.stateFolderHold);
      return true;
    } catch (error) {
      if (this.starting) throw error;
      this.lostFolder = true;
      this.writable = false;
      this.saved.enabled = false;
      this.stop();
      console.error(`telemetry: disabled for this run (${message(error)})`);
      return false;
    }
  }

  private now(): number { return this.options.now?.() ?? Date.now(); }

  /** another server on the same state directory may have changed the switch: its file wins */
  private refresh(): void {
    if (!this.available()) return;
    const latest = readSaved(this.file, this.offFile);
    if (latest) this.saved = latest;
    // the file could not be read: what is known of it stays, but an off, or no way to tell, wins
    else if (offMark(this.offFile) !== this.saved.enabled_mark) this.saved.enabled = false;
  }

  private markOff(): void {
    if (!this.available()) throw new FileBusyError(CHANGE_BUSY);
    if (!this.options.stateFolderHold) mkdirSync(this.options.stateDir, { recursive: true, mode: 0o700 });
    const mark = randomUUID();
    const temp = `${this.offFile}.${mark}.tmp`;
    writeFileSync(temp, mark, { mode: 0o600 });
    if (!this.available()) throw new FileBusyError(CHANGE_BUSY);
    try { renameSync(temp, this.offFile); } catch (error) {
      if (this.available()) rmSync(temp, { force: true });
      throw error;
    }
  }

  private persist(): boolean {
    if (!this.available()) return false;
    if (!this.options.stateFolderHold) mkdirSync(this.options.stateDir, { recursive: true, mode: 0o700 });
    // an off another server wrote since this one read the file: what this one holds is from before it, so it is not
    // written back, and the counter is never lowered
    const onDisk = readSaved(this.file, this.offFile);
    if (onDisk && onDisk.forgotten > this.saved.forgotten) {
      this.saved.forgotten = onDisk.forgotten;
      this.saved.active = [];
      this.saved.counts = [];
      this.saved.settings_use = null;
      this.saved.settings = null;
      this.saved.replaced_forgotten = true;
    }
    if (!this.available()) return false;
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(this.saved), { mode: 0o600 });
    // inside a section, right before the rename: a lock that no longer holds this section's stamp was taken over (this
    // server stalled past LOCK_MAX_HOLD_MS), so another server may have written since, and this state is not put back
    if (this.lockStamp !== null) {
      let still = false;
      try { still = readFileSync(join(this.directory, LOCK_FILE), "utf8") === this.lockStamp; } catch {}
      if (!still) {
        if (this.available()) rmSync(temp, { force: true });
        console.error(`telemetry: ${this.file} was not written: this server's lock was taken over while it held it`);
        return false;
      }
    }
    if (!this.available()) return false;
    renameSync(temp, this.file);
    this.writable = true;
    return true;
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.report(); this.flushEnded(); }, ms);
    this.timer.unref?.();
  }

  private blocked(): boolean { return telemetryBlocked(this.options.env); }

  private prune(): boolean {
    const today = new Date(this.now());
    const cutoff = utcDay(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - ACTIVE_LATE_DAYS));
    const kept = this.saved.active.filter((entry) => entry.day >= cutoff);
    const countsCutoff = utcDay(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - COUNTS_LATE_DAYS));
    const counts = this.saved.counts.filter((entry) => entry.day >= countsCutoff);
    const settings = this.saved.settings_use;
    const settingsLate = settings?.due != null && settings.due.day < countsCutoff;
    if (kept.length === this.saved.active.length && counts.length === this.saved.counts.length && !settingsLate) return false;
    this.saved.active = kept;
    this.saved.counts = counts;
    if (settingsLate) settings.due = null;
    return true;
  }

  private countsMessage(day: string): TelemetryCounts {
    const entry = this.saved.counts.find((known) => known.day === day);
    return { event: "counts", day, install_id: this.saved.install_id, version: entry?.version ?? this.options.version, narrow: widthCounts(entry?.narrow ?? null), wide: widthCounts(entry?.wide ?? null),
      // a day kept by an app that counted no features says so by having no `host`: they are not known, not unused
      ...(entry !== undefined && entry.host === undefined ? {} : { host: widthCounts(entry?.host ?? null) ?? { counts: {}, shown: [] } }),
      ...(entry !== undefined && entry.next_narrow === undefined && entry.next_wide === undefined ? {} : { next_narrow: widthCounts(entry?.next_narrow ?? null), next_wide: widthCounts(entry?.next_wide ?? null) }) };
  }

  private activeMessage(entry?: { day: string; harnesses: TelemetryHarness[]; usage: TelemetryUsage }): TelemetryActive {
    return {
      event: "active",
      day: entry?.day ?? utcDay(this.now()),
      install_id: this.saved.install_id,
      version: this.options.version,
      os: this.options.platform ?? process.platform,
      arch: this.options.arch ?? process.arch,
      install_method: installMethod(this.options.env),
      harnesses: [...(entry?.harnesses ?? [])],
      usage: entry ? { ...entry.usage, surfaces: [...entry.usage.surfaces], ingress: [...entry.usage.ingress], ...entry.usage.next_surfaces && { next_surfaces: [...entry.usage.next_surfaces] } } : emptyUsage(),
      runtime: this.options.runtime ?? "herdr",
    };
  }

  private pending(): TelemetryEvent | null {
    const { version } = this.options;
    const reported = this.saved.reported_version;
    if (reported === version) return null;
    const known = reported ?? this.options.previousVersion?.() ?? null;
    const update = known !== null && known !== version;
    // after an off the version it replaced is a fact from before it: an update that names none, as one from before telemetry
    const replaced = this.saved.replaced_forgotten ? null : known;
    return {
      event: update ? "update" : "install",
      install_id: this.saved.install_id,
      version,
      previous_version: update ? replaced : null,
      os: this.options.platform ?? process.platform,
      arch: this.options.arch ?? process.arch,
      install_method: installMethod(this.options.env),
      settings: this.saved.settings === null ? null : telemetrySettings(this.saved.settings),
      runtime: this.options.runtime ?? "herdr",
    };
  }

  status(): TelemetryStatus {
    // read before the refresh: the generation never names an off the state told with it did not see
    const mark = this.available() ? offMark(this.offFile) : undefined;
    this.refresh();
    return {
      enabled: this.saved.enabled,
      blocked_by_env: this.blocked(),
      notice_seen: this.saved.notice_seen_at !== null,
      next: this.pending(),
      active: this.activeMessage(this.saved.active.find((entry) => entry.day === utcDay(this.now()))),
      ...(this.countsOn() ? { counts: this.countsMessage(utcDay(this.now())), counts_generation: pageGeneration(this.saved.forgotten, mark), settings_use: settingsMessage(this.saved.settings_use, this.saved.install_id, { day: utcDay(this.now()), version: this.options.version }) } : {}),
    };
  }

  change(patch: TelemetryChange): TelemetryStatus {
    if (!this.available()) throw new FileBusyError(CHANGE_BUSY);
    const clean = telemetryChange(patch);
    if (!clean) throw new TypeError("Invalid telemetry change");
    // turned off while an event is on its way: stop it before anything is read or written (a read may write the mark), and
    // even if OFF_FILE cannot be written
    if (clean.enabled === false) {
      this.abort?.abort(); this.activeAbort?.abort(); this.countsAbort?.abort(); this.settingsAbort?.abort();
      // marked before the lock is even asked for: another server's send checks the mark right before it goes, so an off
      // stops it at once, whatever the wait for the lock
      this.markOff();
    }
    // the off mark an on was asked against: an off marked after it, even one done before this server gets the lock, wins
    const markAsked = clean.enabled === true ? offMark(this.offFile) : null;
    const apply = () => this.locked((): "applied" | "superseded" => {
      let markAtStart = offMark(this.offFile);
      if (clean.enabled === true && markAtStart !== markAsked && !(markAsked === null && markAtStart?.startsWith(MIGRATED_MARK))) return "superseded";
      this.refresh();
      // the read just now marked an older build's off: that mark is the one this change found
      if (markAtStart === null) {
        const migrated = offMark(this.offFile);
        if (migrated?.startsWith(MIGRATED_MARK)) markAtStart = migrated;
      }
      // the generation as the request found it: settings told with the one the page heard last are from now
      const heard = pageGeneration(this.saved.forgotten, markAtStart);
      // an off another server marked and has not written yet: no page heard it, so settings told now may be from before it
      const offUnwritten = !this.saved.enabled && fileSaysOn(this.file);
      // off is marked before FILE is written, whatever another server writes to FILE meanwhile
      if (clean.enabled === false) this.markOff();
      // nothing kept before an off is sent after it: the off, and an on after an off (one another server marked), drop every
      // visit day and count day not yet delivered
      if (clean.enabled === false || (clean.enabled === true && !this.saved.enabled)) this.forgetUnsent();
      if (clean.enabled === true) {
        if (markAtStart === undefined) return "superseded";
        this.saved.enabled_mark = markAtStart;
      }
      if (clean.enabled !== undefined) this.saved.enabled = clean.enabled;
      // on again with nothing owed: the version running now is what a later update replaces, known at the on
      if (clean.enabled === true && this.saved.reported_version === this.options.version) this.saved.replaced_forgotten = false;
      if (clean.notice_seen && this.saved.notice_seen_at === null) this.saved.notice_seen_at = new Date(this.now()).toISOString();
      // kept for the next install/update event, only once the notice that names it was seen (the page sends it with its
      // acknowledgement) and while the counts are on; telling it sends nothing by itself
      // a request that names no generation, or one from before an off the page had not heard, keeps none: they may be from
      // before it (a request delayed while another page turned the counts off and on)
      if (clean.settings !== undefined && clean.generation === heard && !offUnwritten && this.saved.notice_seen_at !== null && this.saved.enabled && !this.blocked()) this.saved.settings = clean.settings;
      if (clean.enabled !== false && offMark(this.offFile) !== markAtStart) return "superseded";
      if (!this.persist()) throw new FileBusyError(CHANGE_BUSY);
      // and again after: an on from another server between the two writes cannot leave this off without its mark
      if (clean.enabled === false) this.markOff();
      return "applied";
    }, (): "applied" | "superseded" | "busy" => {
      // another server holds the lock: an off still goes, with its mark and without what was not sent; anything else waits
      if (clean.enabled !== false) return "busy";
      this.markOff();
      this.refresh();
      this.forgetUnsent();
      this.saved.enabled = false;
      try { this.persist(); } catch (error) { console.error(`telemetry: ${this.file} could not be written (${message(error)})`); }
      this.markOff();
      return "applied";
    });
    let applied = apply();
    if (applied === "busy") applied = apply();
    if (applied === "busy") throw new FileBusyError(CHANGE_BUSY);
    if (applied === "superseded") return this.status();
    if (clean.notice_seen || clean.enabled !== undefined) {
      this.quality?.refresh();
      // what waits from before the notice or the off goes nowhere, and what comes now does not wait among it
      this.flushUses();
    }
    if (clean.alert_opened) {
      if (this.tally("alerts_opened") === false) throw new FileBusyError(CHANGE_BUSY);
      // a tap alone sends nothing: the day's next visit carries it, so no message tells when it was
      if (Object.keys(clean).length === 1) return this.status();
    }
    if (clean.counts) {
      if (this.tallyCounts(clean.counts) === false) throw new FileBusyError(CHANGE_BUSY);
      // a browser's counts alone send nothing: a finished day goes at a start or a visit, so no message tells when a button was pressed
      if (Object.keys(clean).length === 1) return this.status();
    }
    void this.report();
    void this.flushActive();
    this.flushEnded();
    return this.status();
  }

  /**
   * Everything captured and not delivered yet, gone: visit days, count days, the settings snapshot and the record of the
   * settings changed, whose days begin anew. This version's
   * install or update event may still go once the counts are on, built from what holds then: no settings until a page
   * tells them again, and no version it replaced (known only from before the off).
   */
  private forgetUnsent(): void {
    this.quality?.reset();
    this.saved.active = [];
    this.saved.counts = [];
    this.saved.settings_use = null;
    this.saved.settings = null;
    this.saved.replaced_forgotten = true;
    this.saved.forgotten += 1;
  }

  /** Whether a browser visit is recorded at all: never while the switch is off or the environment forbids sending. */
  counting(): boolean {
    if (!this.writable) return false;
    this.refresh();
    return this.saved.enabled && !this.blocked();
  }

  /** Whether the day's usage is counted: as visits are, and only once the current notice, which names it, was shown. */
  private countingUsage(): boolean {
    return this.counting() && this.saved.notice_seen_at !== null;
  }

  /**
   * Counts one prompt answer, alert delivered or alert tapped in today's usage; never while usage
   * is not counted. It sends nothing by itself: the day's next visit (or a later day's) carries it.
   */
  tally(kind: TelemetryUsageCount, since?: number): boolean | undefined {
    return this.countToday(`the ${kind} count`, (entry) => {
      // it began under another generation than that of now, `counts_generation` as a page hears it
      if (since !== undefined && since !== pageGeneration(this.saved.forgotten, offMark(this.offFile))) return false;
      if (entry.usage[kind] >= TELEMETRY_COUNT_MAX) return false;
      entry.usage = { ...entry.usage, [kind]: entry.usage[kind] + 1 };
      return true;
    });
  }

  /** Changes today's row as `change` says (false: nothing changed) and records it; never while usage is not counted. */
  private countToday(what: string, change: (entry: ActiveDay) => boolean): boolean | undefined { return this.locked(() => {
      if (!this.countingUsage()) return;
      const day = utcDay(this.now());
      this.prune();
      if (!this.saved.active.some((entry) => entry.day === day)) {
        this.saved.active = readActive([...this.saved.active, { day, harnesses: [], sent: null, visited: false, usage: emptyUsage(), sent_usage: null, wire_usage: null, sent_at: null, answer_counts: {} }]);
      }
      const entry = this.saved.active.find((known) => known.day === day);
      if (!entry || !change(entry)) return;
      try { return this.persist(); } catch (error) {
        console.error(`telemetry: ${what} could not be recorded (${message(error)})`);
      }
    }, () => { this.skipped(what); return false; });
  }

  /** the counting generation now, or null while nothing is counted: what began under another is not counted when it ends */
  private generation(): number | null { return this.countingUsage() ? this.saved.forgotten : null; }

  /** One answer that went the given way: counted under its way, and as a prompt answer when it went from Ovis. */
  private tallyAnswer(way: TelemetryAnswerWay, generation: number | null): void {
    if (generation === null) return;
    this.countToday(`the ${way} answer count`, (entry) => {
      // read anew under the lock: another server may have turned the counts off and on since
      if (generation !== this.saved.forgotten) return false;
      const count = Math.min((entry.answer_counts[way] ?? 0) + 1, TELEMETRY_COUNT_MAX);
      entry.answer_counts = { ...entry.answer_counts, [way]: count };
      const bucket = countBucket(count) as TelemetryBucket;
      const fromOvis = way !== "terminal" && entry.usage.prompt_answers < TELEMETRY_COUNT_MAX;
      entry.usage = { ...entry.usage, answers: { ...entry.usage.answers, [way]: bucket }, ...(fromOvis ? { prompt_answers: entry.usage.prompt_answers + 1 } : {}) };
      return true;
    });
  }

  /**
   * Told as an answer from a card begins on a pane; what it gives back is told once that answer ended, with the way it
   * went (TelemetryAnswerWay) when it was delivered, else null. An answer delivered while the pane's agent waited
   * (`paneStatus`) is that wait's: a wait that ends with none counts as answered at the `terminal`.
   */
  answering(paneId: string): (way: Exclude<TelemetryAnswerWay, "terminal"> | null) => void {
    const generation = this.generation();
    this.inFlight.set(paneId, (this.inFlight.get(paneId) ?? 0) + 1);
    return (way) => {
      const left = (this.inFlight.get(paneId) ?? 1) - 1;
      if (left > 0) this.inFlight.set(paneId, left); else this.inFlight.delete(paneId);
      if (way !== null) this.tallyAnswer(way, generation);
      // the pane's wait now, whenever it began: a blocked report can arrive after the answer did
      const wait = this.waits.get(paneId);
      if (!wait) return;
      if (way !== null) wait.answered = true;
      if (wait.ended && left === 0) this.waitEnded(paneId, wait);
    };
  }

  /**
   * The status a pane's agent reported. `blocked` begins a wait for its user; any other status ends it (once an answer
   * under way has ended), as answered at the terminal when no answer from Ovis was delivered to it.
   */
  paneStatus(paneId: string, status: string): void {
    const wait = this.waits.get(paneId);
    if (status === "blocked") {
      if (wait && !wait.ended) return;
      // a wait that ended while an answer was under way is that answer's, which is not known to have missed it: no terminal
      if (wait) this.waits.delete(paneId);
      if (this.waits.size >= MAX_WAITS) this.waits.delete(this.waits.keys().next().value!);
      this.waits.set(paneId, { answered: false, ended: false, generation: this.generation() });
      return;
    }
    if (!wait || wait.ended) return;
    wait.ended = true;
    if (!this.inFlight.get(paneId)) this.waitEnded(paneId, wait);
  }

  private waitEnded(paneId: string, wait: PaneWait): void {
    if (this.waits.get(paneId) === wait) this.waits.delete(paneId);
    if (!wait.answered) this.tallyAnswer("terminal", wait.generation);
  }

  /**
   * Adds what a browser used in one width, or what ran without one (`host`), to today's counts (each to TELEMETRY_COUNT_MAX) under the running
   * version; never while usage is not counted (off, blocked, or the current notice not shown), so nothing
   * pressed before the notice is kept. It sends nothing by itself.
   */
  tallyCounts(change: Omit<TelemetryCountsChange, "width"> & { width: TelemetryCountSide }): false | undefined { return this.locked(() => {
      if (!this.countsOn() || !this.countingUsage()) return;
      // counted under another generation (before an off, in a tab that did not hear it), or by a page that names none
      if (change.generation !== pageGeneration(this.saved.forgotten, offMark(this.offFile))) return;
      const today = utcDay(this.now());
      const yesterday = utcDay(this.now() - 86_400_000);
      const day = change.day ?? today;
      if (day !== today && day !== yesterday) return;
      this.prune();
      let entry = this.saved.counts.find((known) => known.day === day);
      if (!entry) {
        entry = { day, version: this.options.version, narrow: null, wide: null, host: null, next_narrow: null, next_wide: null };
        this.saved.counts = [...this.saved.counts, entry].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
      }
      entry.version = this.options.version;
      const tally = entry[change.width] ?? { counts: {}, shown: [] };
      for (const [name, add] of Object.entries(change.add)) {
        // a name may be one that every object has
        tally.counts[name] = Math.min((Object.hasOwn(tally.counts, name) ? tally.counts[name]! : 0) + add, TELEMETRY_COUNT_MAX);
      }
      tally.shown = [...new Set([...tally.shown, ...change.shown])].sort();
      entry[change.width] = tally;
      try { if (!this.persist()) return false; } catch (error) {
        console.error(`telemetry: the counts could not be recorded (${message(error)})`);
      }
      if (day !== today) this.settleLater();
    }, () => { this.skipped("a browser's counts"); return false; });
  }

  /**
   * Adds which settings a browser has away from their defaults to this PC's record, as counts are added: never while usage
   * is not counted, nor from another generation, nor by another list than this build's. It sends nothing by itself.
   */
  tallySettings(reading: TelemetrySettingsReading): false | undefined { return this.locked(() => {
      // what another server on this folder recorded since stays: the record is written back whole
      this.refresh();
      if (!this.countsOn() || !this.countingUsage() || reading.list !== LIST) return;
      if (reading.generation !== pageGeneration(this.saved.forgotten, offMark(this.offFile))) return;
      this.prune();
      this.saved.settings_use ??= emptyLedger();
      readSettings(this.saved.settings_use, reading, utcDay(this.now()), this.options.version);
      try { if (!this.persist()) return false; } catch (error) {
        console.error(`telemetry: the settings reading could not be recorded (${message(error)})`);
        return false;
      }
    }, () => { this.skipped("a browser's settings reading"); return false; });
  }

  private countsOn(): boolean { return this.options.countsOn ?? COUNTS_ON; }

  /** whether a browser's counts are taken at all: not while this build's notice does not say so, where they are refused as before */
  takesCounts(): boolean { return this.countsOn(); }

  /**
   * Delivers each recorded day that has ended, oldest first, once: a delivered day is forgotten. No sooner than
   * COUNTS_SETTLE_MS after the day's end, nor NOTICE_GRACE_MS after the notice; a failure is logged and tried again at the next start or visit. A day the
   * receiver took is also remembered in this process, so one whose removal could not be written is not sent twice
   * while it runs; after a restart such a day is in the file and goes again (the receiver keeps the first message).
   */
  private flushCounts(): Promise<void> {
    if (!this.countsOn()) return Promise.resolve();
    if (this.countsSending) return this.countsSending;
    if (!this.writable) return Promise.resolve();
    this.refresh();
    const seen = this.saved.notice_seen_at === null ? NaN : Date.parse(this.saved.notice_seen_at);
    if (!this.saved.enabled || Number.isNaN(seen) || this.blocked()) return Promise.resolve();
    if (this.now() < seen + (this.options.noticeGraceMs ?? NOTICE_GRACE_MS)) return Promise.resolve();
    const pruned = this.locked(() => {
      this.refresh();
      try { return !this.prune() || this.persist(); } catch (error) {
        console.error(`telemetry: ${this.file} could not be written (${message(error)})`);
        return false;
      }
    }, () => { this.skipped("the counts to send"); return false; });
    if (!pruned) return Promise.resolve();
    // a day goes once it has ended and COUNTS_SETTLE_MS more have passed, for the batches still on their way
    const settled = utcDay(this.now() - COUNTS_SETTLE_MS);
    const generation = this.saved.forgotten;
    const due = this.saved.counts.filter((entry) => entry.day < settled && this.countsDelivered.get(entry.day) !== generation).map((entry) => entry.day);
    this.settleLater();
    if (due.length === 0) return Promise.resolve();
    const abort = new AbortController();
    this.countsAbort = abort;
    this.countsSending = (async () => {
      try {
        for (const day of due) {
          const next = this.locked(() => {
            this.refresh();
            if (abort.signal.aborted || !this.saved.enabled || this.saved.forgotten !== generation) return "stop";
            const entry = this.saved.counts.find((known) => known.day === day);
            const claim = entry && claimSend(entry);
            if (!claim) return "skip";
            return this.persist() ? { claim, counts: this.countsMessage(day) } : "stop";
          }, () => { this.skipped("a counts message about to go"); return "stop" as const; });
          if (next === "stop") return;
          if (next === "skip") continue;
          let delivered = false;
          try {
            this.refresh();
            if (abort.signal.aborted || !this.saved.enabled || this.saved.forgotten !== generation
              || !this.saved.counts.some((entry) => entry.day === day && entry.claim?.id === next.claim.id)) return;
            // last, the statement before the POST: an off marked since the reads above
            if (offMark(this.offFile) !== this.saved.enabled_mark) return;
            const response = await this.options.fetch(this.options.countsUrl ?? COUNTS_URL, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(next.counts),
              signal: AbortSignal.any([abort.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
            });
            delivered = response.ok;
            if (!delivered) throw new Error(`HTTP ${response.status}`);
          } catch (error) {
            if (!abort.signal.aborted) console.error(`telemetry: the counts message was not delivered (${message(error)})`);
            return;
          } finally {
            if (delivered) this.countsDelivered.set(day, generation);
            this.locked(() => {
              this.refresh();
              // A completion from before an off cannot touch the new generation.
              if (this.saved.forgotten !== generation) return;
              const entry = this.saved.counts.find((known) => known.day === day);
              if (entry?.claim?.id !== next.claim.id) return;
              if (delivered) this.saved.counts = this.saved.counts.filter((known) => known.day !== day);
              else delete entry.claim;
              this.persist();
            }, () => this.skipped("a counts day's delivery"));
          }
        }
      } catch (error) {
        console.error(`telemetry: ${this.file} could not be written (${message(error)})`);
      }
    })().finally(() => {
      this.countsSending = null;
      this.countsAbort = undefined;
    });
    return this.countsSending;
  }

  /** What a day that has ended owes: its counts and where the settings stood, each sent on its own, so a receiver that does not know one still takes the other. */
  private flushEnded(): void {
    void this.flushCounts();
    void this.flushSettings();
  }

  /**
   * Delivers where the settings stood on the last finished day, once, under the conditions of flushCounts. A failure is
   * logged and tried again at the next start or visit, until a later day takes its place or COUNTS_LATE_DAYS pass.
   */
  private flushSettings(): Promise<void> {
    if (!this.countsOn() || !this.writable) return Promise.resolve();
    if (this.settingsSending) return this.settingsSending;
    this.refresh();
    const seen = this.saved.notice_seen_at === null ? NaN : Date.parse(this.saved.notice_seen_at);
    if (!this.saved.enabled || Number.isNaN(seen) || this.blocked()) return Promise.resolve();
    if (this.now() < seen + (this.options.noticeGraceMs ?? NOTICE_GRACE_MS)) return Promise.resolve();
    const generation = this.saved.forgotten;
    const settled = utcDay(this.now() - COUNTS_SETTLE_MS);
    const abort = new AbortController();
    const claimed = this.locked(() => {
      this.refresh();
      if (!this.saved.enabled || this.saved.forgotten !== generation) return null;
      const ledger = this.saved.settings_use;
      // closed before the old days go: the last day read may be too old itself by now
      const closed = ledger !== null && closeSettingsDay(ledger, utcDay(this.now()));
      const pruned = this.prune();
      const due = ledger?.due ?? null;
      const claim = ledger !== null && due !== null && due.day < settled ? claimSend(ledger) : null;
      try {
        if (!(pruned || closed || claim) || !this.persist()) return null;
      } catch (error) {
        console.error(`telemetry: ${this.file} could not be written (${message(error)})`);
        return null;
      }
      return claim && due ? { claim, message: settingsMessage(ledger, this.saved.install_id, due, due) } : null;
    }, () => { this.skipped("the settings to send"); return null; });
    this.settleLater();
    if (!claimed) return Promise.resolve();
    this.settingsAbort = abort;
    this.settingsSending = (async () => {
      let delivered = false;
      try {
        this.refresh();
        if (abort.signal.aborted || !this.saved.enabled || this.saved.forgotten !== generation || this.saved.settings_use?.claim?.id !== claimed.claim.id) return;
        // last, the statement before the POST: an off marked since the reads above
        if (offMark(this.offFile) !== this.saved.enabled_mark) return;
        const response = await this.options.fetch(this.options.settingsUrl ?? SETTINGS_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(claimed.message),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
        });
        delivered = response.ok;
        if (!delivered) throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        if (!abort.signal.aborted) console.error(`telemetry: the settings message was not delivered (${message(error)})`);
      } finally {
        this.locked(() => {
          this.refresh();
          const ledger = this.saved.settings_use;
          if (this.saved.forgotten !== generation || ledger?.claim?.id !== claimed.claim.id) return;
          delete ledger.claim;
          // a later day may have taken its place while this one was on its way: that one still goes
          if (delivered && ledger.due?.day === claimed.message.day) ledger.due = null;
          try { this.persist(); } catch (error) { console.error(`telemetry: ${this.file} could not be written (${message(error)})`); }
        }, () => this.skipped("the settings message's delivery"));
      }
    })().finally(() => {
      this.settingsSending = null;
      this.settingsAbort = undefined;
    });
    return this.settingsSending;
  }

  /**
   * A day that has ended but is still settling: one flush at the end of the settle time, which checks everything again
   * (on, notice, generation), so the day does not wait for a start or visit that may not come before it is too old.
   */
  private settleLater(): void {
    const today = utcDay(this.now());
    const settled = utcDay(this.now() - COUNTS_SETTLE_MS);
    if (settled === today) return;
    if (!this.saved.counts.some((entry) => entry.day === settled && this.countsDelivered.get(entry.day) !== this.saved.forgotten) && this.saved.settings_use?.due?.day !== settled) return;
    this.countsTimer?.clear();
    this.countsTimer = this.arm(() => this.flushEnded(), Date.parse(`${today}T00:00:00Z`) + COUNTS_SETTLE_MS - this.now());
  }

  private locked<T>(section: () => T, busy: () => T): T {
    if (this.lockDepth > 0) {
      this.lockDepth += 1;
      try { return section(); } finally { this.lockDepth -= 1; }
    }
    const lock = join(this.directory, LOCK_FILE);
    const deadline = Date.now() + LOCK_WAIT_MS;
    const stamp = `${process.pid} ${Date.now()} ${randomUUID()}`;
    for (;;) {
      if (!this.available()) return busy();
      try {
        const fd = openSync(lock, "wx", 0o600);
        try { writeSync(fd, stamp); } finally { closeSync(fd); }
        heldLocks.add(lock);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") return busy();
        if (staleLock(lock) && this.available()) { rmSync(lock, { force: true }); continue; }
        if (Date.now() >= deadline) return busy();
        sleepSync(5);
      }
    }
    this.lockDepth = 1;
    this.lockStamp = stamp;
    try { return this.available() ? section() : busy(); } finally {
      this.lockDepth = 0;
      this.lockStamp = null;
      heldLocks.delete(lock);
      try { if ((process.platform === "linux" || this.available()) && readFileSync(lock, "utf8") === stamp) rmSync(lock, { force: true }); } catch {}
    }
  }

  private skipped(what: string): void { if (!this.lostFolder) console.error(`telemetry: ${what} was not recorded: another server held ${LOCK_FILE}`); }

  private arm(fn: () => void, ms: number): Timer {
    if (this.options.setTimer) return this.options.setTimer(fn, ms);
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return { clear: () => clearTimeout(timer) };
  }

  private quality: ReturnType<typeof localQuality> | undefined;
  start(): void {
    this.schedule(START_DELAY_MS);
    if (this.options.env["OVIS_RUNTIME_METRICS"] === "1" && !this.blocked()) {
      this.quality ??= localQuality(this.options.runtime ?? "herdr", () => {
        if (!this.countingUsage()) return null;
        const mark = offMark(this.offFile);
        return mark === this.saved.enabled_mark ? pageGeneration(this.saved.forgotten, mark) : null;
      });
    }
  }
  private flushUses(): void { for (const uses of [this.host, this.next.narrow, this.next.wide]) uses.flush(); }
  stop(): void {
    this.flushUses();
    const quality = this.quality;
    this.quality = undefined;
    quality?.stop();
    clearTimeout(this.timer); this.abort?.abort(); this.activeTimer?.clear(); this.activeAbort?.abort(); this.countsTimer?.clear(); this.countsAbort?.abort(); this.settingsAbort?.abort();
  }

  active(agents: readonly VisitPane[] | Promise<readonly VisitPane[]>, visit: TelemetryVisit = {}): Promise<void> {
    const day = utcDay(this.now());
    // the counter the visit is recorded under, or null when it is not kept: while off, before the current notice, when its
    // write failed, or when another server held the lock
    const forgotten = this.locked((): number | null => {
      // a visit made while off, or before the current notice was seen, is not kept for later
      if (!this.countingUsage()) return null;
      const counter = this.saved.forgotten;
      const pruned = this.prune();
      let changed = false;
      if (!this.saved.active.some((entry) => entry.day === day)) {
        this.saved.active = readActive([...this.saved.active, { day, harnesses: [], sent: null, visited: true, usage: emptyUsage(), sent_usage: null, wire_usage: null, sent_at: null, answer_counts: {} }]);
        changed = true;
      }
      const today = this.saved.active.find((entry) => entry.day === day);
      if (today) {
        const surfaces = withKind(today.usage.surfaces, visit.next ? null : visit.surface);
        const next_surfaces = withKind(today.usage.next_surfaces ?? [], visit.next ? visit.surface : null);
        const ingress = withKind(today.usage.ingress, visit.ingress);
        if (!today.visited || surfaces.join() !== today.usage.surfaces.join() || next_surfaces.join() !== (today.usage.next_surfaces ?? []).join() || ingress.join() !== today.usage.ingress.join()) {
          today.visited = true;
          today.usage = { ...today.usage, surfaces, ingress, next_surfaces };
          changed = true;
        }
      }

      if (changed || pruned) {
        try { if (!this.persist()) return null; } catch (error) {
          console.error(`telemetry: the visit could not be recorded (${message(error)})`);
          return null;
        }
      }
      return counter;
    }, () => { this.skipped("a visit"); return null; });
    if (forgotten === null) {
      Promise.resolve(agents).catch(() => {});
      return Promise.resolve();
    }
    return (async () => {
      let found: readonly VisitPane[];
      try { found = await agents; } catch (error) {
        console.error(`telemetry: the panes could not be read (${message(error)})`);
        found = [];
      }
      const go = this.locked(() => {
        // turned off while the panes were read: the off dropped the visit, and what was read is not kept, even when the
        // counts are on again and a later visit recorded the day anew
        if (!this.countingUsage() || this.saved.forgotten !== forgotten) return false;
        const entry = this.saved.active.find((known) => known.day === day);
        if (entry) {
          const merged = [...new Set([...entry.harnesses, ...found.map((pane) => harnessOf(pane.agent)).filter((harness) => harness !== null)])].sort();
          const usage = { ...entry.usage, agents: withPanes(entry.usage.agents ?? {}, found) };
          if (!sameHarnesses(merged, entry.harnesses) || !sameUsage(usage, entry.usage)) {
            entry.harnesses = merged;
            entry.usage = usage;
            try { if (!this.persist()) return false; } catch (error) {
              console.error(`telemetry: the visit could not be recorded (${message(error)})`);
              return false;
            }
          }
        }
        return true;
      }, () => { this.skipped("a visit's kinds of agents"); return false; });
      if (!go) return;
      this.flushEnded();
      return this.flushActive(true);
    })();
  }

  /**
   * Delivers every recorded day whose harnesses were not delivered yet, oldest first, no sooner
   * than NOTICE_GRACE_MS after the notice; never records a day. A failure is logged and tried
   * again at the next visit or change. Today's usage as it stands goes only with its first message or
   * from a `visit`, USAGE_RESEND_MS after it last went on the wire; any other message carries what went.
   */
  private flushActive(visit = false): Promise<void> {
    if (!this.writable) return Promise.resolve();
    const pruned = this.locked(() => {
      this.refresh();
      try { return !this.prune() || this.persist(); } catch (error) {
        console.error(`telemetry: ${this.file} could not be written (${message(error)})`);
        return false;
      }
    }, () => { this.skipped("the visit days to send"); return false; });
    if (!pruned) return Promise.resolve();
    const seen = this.saved.notice_seen_at === null ? NaN : Date.parse(this.saved.notice_seen_at);
    if (!this.saved.enabled || Number.isNaN(seen) || this.blocked()) return Promise.resolve();
    const today = utcDay(this.now());
    // the day's usage as it stands may go before it ever went, else only USAGE_RESEND_MS after it last went: with a visit
    // for today, with any flush for a day already over. Midnight is no exception: a message at 23:59:59 and another for the
    // same day at 00:00:00 would tell what happened in that second
    const usageDue = (entry: ActiveDay) => entry.sent_at === null
      || ((visit || entry.day < today) && this.now() - entry.sent_at >= USAGE_RESEND_MS);
    // what a message for the day carries: the usage as it stands when due, else what last went on the wire
    const carried = (entry: ActiveDay) => usageDue(entry) ? entry.usage : entry.wire_usage ?? entry.sent_usage ?? entry.usage;
    const owed = (entry: ActiveDay) => entry.visited && (entry.sent === null || entry.sent_usage === null
      || !sameHarnesses(entry.sent, entry.harnesses)
      || !sameUsage(entry.sent_usage, carried(entry)));
    if (!this.activeSending && !this.saved.active.some(owed)) return Promise.resolve();
    const wait = seen + (this.options.noticeGraceMs ?? NOTICE_GRACE_MS) - this.now();
    if (wait > 0) {
      this.activeTimer?.clear();
      this.activeTimer = this.arm(() => void this.flushActive(), wait);
      return Promise.resolve();
    }
    if (this.activeSending) { this.activeAgain = true; this.activeAgainVisit ||= visit; return this.activeSending; }
    const due = this.saved.active.filter(owed).map((entry) => entry.day);
    const forgotten = this.saved.forgotten;
    const abort = new AbortController();
    this.activeAbort = abort;
    this.activeSending = (async () => {
      try {
        for (const day of due) {
          if (abort.signal.aborted) return;
          const next = this.locked(() => {
            this.refresh();
            if (!this.saved.enabled || this.saved.forgotten !== forgotten) return "stop";
            const going = this.saved.active.find((known) => known.day === day);
            if (!going || !owed(going)) return "skip";
            const claim = claimSend(going);
            if (!claim) return "skip";
            const fresh = usageDue(going);
            const active = this.activeMessage({ ...going, usage: carried(going) });
            // Keep the sample even if the receiver's answer is lost; a retry within the hour carries it again.
            going.wire_usage = active.usage;
            if (fresh) going.sent_at = this.now();
            return this.persist() ? { claim, active } : "stop";
          }, () => { this.skipped("an active message about to go"); return "stop" as const; });
          if (next === "stop") return;
          if (next === "skip") continue;
          const { active, claim } = next;
          let delivered = false;
          try {
            if (offMark(this.offFile) !== this.saved.enabled_mark) return;
            const current = this.locked(() => {
              this.refresh();
              return this.saved.enabled && this.saved.forgotten === forgotten
                && this.saved.active.some((entry) => entry.day === day && entry.claim?.id === claim.id);
            }, () => false);
            // last, after the lock is let go and right before the POST: an off marked meanwhile
            if (!current || abort.signal.aborted || offMark(this.offFile) !== this.saved.enabled_mark) return;
            const response = await this.options.fetch(this.options.activeUrl ?? ACTIVE_URL, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(active),
              signal: AbortSignal.any([abort.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
            });
            delivered = response.ok;
            if (!delivered) throw new Error(`HTTP ${response.status}`);
          } catch (error) {
            if (!abort.signal.aborted) console.error(`telemetry: the active message was not delivered (${message(error)})`);
            return;
          } finally {
            this.locked(() => {
              this.refresh();
              if (this.saved.forgotten !== forgotten) return;
              const entry = this.saved.active.find((known) => known.day === day);
              if (entry?.claim?.id !== claim.id) return;
              if (delivered) {
                entry.sent = active.harnesses;
                entry.sent_usage = active.usage;
              }
              delete entry.claim;
              this.persist();
            }, () => this.skipped("an active message's delivery"));
          }
        }
      } catch (error) {
        console.error(`telemetry: ${this.file} could not be written (${message(error)})`);
      }
    })().finally(() => {
      // after the assignment, even when the first write failed before any await: else the failed
      // run would stand as in flight and hold every later delivery behind it
      this.activeSending = null;
      this.activeAbort = undefined;
      if (this.activeAgain) {
        const again = this.activeAgainVisit;
        this.activeAgain = false;
        this.activeAgainVisit = false;
        void this.flushActive(again);
      }
    });
    return this.activeSending;
  }

  /**
   * Sends the owed event once, no sooner than NOTICE_GRACE_MS after the notice was shown; a
   * failure is logged and tried again at the next start or change.
   */
  report(): Promise<void> {
    if (this.sending) return this.sending;
    if (!this.writable) return Promise.resolve();
    this.refresh();
    const event = this.pending();
    const seen = this.saved.notice_seen_at === null ? NaN : Date.parse(this.saved.notice_seen_at);
    if (!event || !this.saved.enabled || Number.isNaN(seen) || this.blocked()) return Promise.resolve();
    const wait = seen + (this.options.noticeGraceMs ?? NOTICE_GRACE_MS) - this.now();
    if (wait > 0) { this.schedule(wait); return Promise.resolve(); }
    const forgotten = this.saved.forgotten;
    const abort = new AbortController();
    this.abort = abort;
    this.sending = (async () => {
      try {
        // turned off by another server on the same state directory since the read above
        if (offMark(this.offFile) !== this.saved.enabled_mark) return;
        const current = this.locked(() => {
          this.refresh();
          return this.saved.enabled && this.saved.forgotten === forgotten;
        }, () => false);
        // right before it goes, after the lock is let go: turned off by another server on the same state directory meanwhile
        if (!current || abort.signal.aborted || offMark(this.offFile) !== this.saved.enabled_mark) return;
        const response = await this.options.fetch(this.options.url ?? TELEMETRY_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(event),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        this.locked(() => {
          this.refresh();
          // an off since it was built: the event is from before it, and what it reported is not taken as the boundary
          if (this.saved.forgotten !== forgotten) return;
          this.saved.reported_version = event.version;
          this.saved.replaced_forgotten = false;
          this.persist();
        }, () => this.skipped(`the ${event.event} event's delivery`));
      } catch (error) {
        if (!abort.signal.aborted) console.error(`telemetry: the ${event.event} event was not delivered (${error instanceof Error ? error.message : String(error)})`);
      }
    })().finally(() => {
      // after the assignment, even when the off check returned before any await: else the finished send would stand as
      // in flight and the owed event would wait for a restart
      this.sending = null;
      this.abort = undefined;
    });
    return this.sending;
  }
}

export async function handleTelemetryRequest(request: Request, telemetry?: Telemetry): Promise<Response> {
  const reply = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
  if (!telemetry) return reply({ error: { code: "not_found", message: "This server sends no telemetry" } }, 404);
  if (request.method === "GET") return reply(telemetry.status());
  if (request.method !== "POST") return reply({ error: { code: "method_not_allowed", message: "Use GET or POST /api/telemetry" } }, 405);
  if (!updateRequestAllowed(request)) return reply({ error: { code: "invalid_telemetry_request", message: "Use the controls from this app." } }, 403);
  // a body announced over the limit is refused unread; one that lies about its length is measured. Nothing is counted
  const tooLarge = () => reply({ error: { code: "too_large", message: "The telemetry change is too large" } }, 413);
  const announced = Number(request.headers.get("content-length"));
  if (Number.isFinite(announced) && announced > MAX_CHANGE_BYTES) return tooLarge();
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_CHANGE_BYTES) return tooLarge();
  let body: unknown;
  try { body = JSON.parse(text); } catch { return badRequest("invalid_json", "The body is not JSON"); }
  if (!isJsonObject(body)) return badRequest("invalid_body", "Send an object");
  const change = telemetryChange(body);
  // counts and a settings reading are refused as any unknown key was before, while this build counts nothing
  if (!change || (change.counts !== undefined && !telemetry.takesCounts())) return badRequest("invalid_body", "Send enabled, settings, or the current notice acknowledgement");
  try { return reply(telemetry.change(change)); }
  catch (error) { return errorResponse(error); }
}
