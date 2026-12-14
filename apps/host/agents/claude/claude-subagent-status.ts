import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { watchCommandHistory } from "./claude-command-history.ts";
import { claudeSubagentState, claudeSubagentStateAsync, type ClaudeSubagentStateResult, lastStart, parents, scanParent, subagentsSignature, subagentsSignatureAsync, turnAt, type Parent, type Start } from "./claude-subagents.ts";
import { plain } from "./claude-subagent-files.ts";

export interface ClaudeSubagentDeps {
  resolve: (pane: HerdrPane) => Promise<{ path: string; startedAt: number | null; pid?: number | null } | null>;
  pid?: (pane: HerdrPane) => Promise<number | null>;
  onReset?: (paneId: string) => void;
  onChange: (paneId: string, running: number, turnRunning: number, promptAt: number | null, resting: boolean) => void;
  pollMs?: number;
  refreshMs?: number;
  now?: () => number;
}

interface Tracked {
  read: number;
  key: string; path: string | null; startedAt: number | null; pid: number | null;
  at: number; pidAt: number;
  live: boolean; running: number; turnRunning: number; promptAt: number | null; resting: boolean; holding?: boolean; looping?: boolean | undefined; sig: string | null;
  epoch: number;
  pollGen: number;
  committedGen: number;
  restedOnWork?: boolean | undefined;
  reset?: boolean;
  turns?: Turns | undefined;
  quiet?: { path: string; id: string; size: number };
  watch: string[];
}

let taskReadSequence = 0;

export type BusySource = "herdr" | "chat";

/**
 * A busy signal, and what places its turn in the transcript: for a chat send, when its Enter was
 * sent (`sentAt`; Claude dates the entry it writes for it no earlier); for herdr's, the
 * transcript's size at herdr's last word that the pane did no work (`quiet`).
 */
interface Signal { source: BusySource; at: number; sentAt?: number; quiet?: { id: string; size: number } }

interface Barrier { size: number; at: number }

/**
 * How long a signal holds the pane shown working while its turn is not written. Claude writes a
 * turn's first entry as the turn begins, so one that has none by then most likely began no turn (a
 * message taken into a turn already at work, a status herdr repeated). Most likely is no proof:
 * the queue stays held on it (`held`) until a rest is written past it or herdr says the pane does
 * no work.
 */
const BUSY_HOLD_MS = 5000;

interface Claim { turn: number; barriers: Barrier[]; held: Barrier[] }

/**
 * How long a turn Claude resumed by itself (a `/loop` wakeup's, another scheduled task's, one on a
 * background task's notice) holds the pane's queue while no rest is written after it (#3494). Claude
 * resumes it as the task fires or ends, with no prompt of the person's nor a send of the chat's, and
 * herdr reads that turn a moment later: queued input sent in between would land in the turn at work.
 * A turn that writes no rest (interrupted, on a Claude Code that writes none for it; in a session
 * that writes none; its process killed) is waited on no longer than this.
 */
export const LOOP_HOLD_MS = 60_000;

interface Loop { fire: number; since: number | null }

const foundFiring = (written: number | null, now: number): number | null => written !== null && now - written < LOOP_HOLD_MS ? Math.min(written, now) : null;

interface Turns { readonly path: string; readonly id: string; retired: number; herdr: Claim; chat: Claim; loop: Loop }

export class ClaudeSubagentStatus {
  private historyWatches = new Map<string, () => void>();
  private readonly panes = new Map<string, Tracked>();
  private readonly sessions = new Map<string, string | null>();
  private readonly lookups = new Map<string, { key: string }>();
  private readonly deferred = new Map<string, Signal[]>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private refreshing: Promise<void> | null = null;
  private timerPolling = false;
  private queued: HerdrPane[] | null = null;
  private readonly now: () => number;
  private readonly refreshMs: number;

  constructor(private readonly deps: ClaudeSubagentDeps) {
    this.now = deps.now ?? Date.now;
    this.refreshMs = deps.refreshMs ?? 5000;
  }

  start(): void {
    this.stopped = false;
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      if (this.timerPolling) return;
      this.timerPolling = true;
      void this.pollAsync().finally(() => { this.timerPolling = false; });
    }, this.deps.pollMs ?? 2000);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    for (const release of this.historyWatches.values()) release();
    this.historyWatches.clear();
    this.lookups.clear();
    this.sessions.clear();
    this.deferred.clear();
    this.queued = null;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  countOf(paneId: string): number {
    return this.panes.get(paneId)?.running ?? 0;
  }

  holdsQueue(paneId: string): boolean {
    const turns = this.panes.get(paneId)?.turns;
    return turns !== undefined && turns.herdr.held.length + turns.chat.held.length > 0;
  }

  /**
   * Claude resumed a turn by itself (a `/loop` wakeup, a scheduled task, a background task's notice) and
   * no rest was written since: the pane's queue holds. Until that turn's rest is written, or LOOP_HOLD_MS
   * after the last entry that told of it was read (a later fire or prompt holds anew). No word of herdr's
   * ends it: herdr reads the pane at rest until it reads the turn, and its working may be a late one for
   * the turn before, or heard while a delivery is at its last checks. So a resumed turn that is interrupted
   * and writes no rest holds the queue until that time is up, though herdr reads the pane at rest again.
   * That time is this PC's clock's: a hold a poll found over holds no more, wherever the clock is set later;
   * one that stands as the clock is set back ends LOOP_HOLD_MS past the next poll at the latest (poll).
   */
  loopHolds(paneId: string): boolean {
    const since = this.panes.get(paneId)?.turns?.loop.since ?? null;
    return since !== null && this.now() - since < LOOP_HOLD_MS;
  }

  loopTold(paneId: string): boolean {
    return this.panes.get(paneId)?.looping ?? false;
  }

  /**
   * restsOn, with the session's transcript read again first: a turn begun since the last poll (a teammate's message,
   * a prompt typed in the terminal) ends the rest the queue goes by before its keys go.
   */
  restsOnNow(paneId: string): boolean {
    const tracked = this.panes.get(paneId);
    const turns = !this.stopped && tracked?.path != null && tracked.live && tracked.turns?.path === tracked.path ? tracked.turns : undefined;
    const parent = turns ? scanParent(turns.path) : null;
    if (tracked?.resting && parent && (parent.id !== turns!.id || parent.restAt === null)) this.poll(paneId);
    return this.restsOn(paneId);
  }

  loopHoldsNow(paneId: string): boolean {
    const tracked = this.panes.get(paneId);
    const turns = !this.stopped && tracked?.path != null && tracked.live && tracked.turns?.path === tracked.path ? tracked.turns : undefined;
    const parent = turns ? scanParent(turns.path) : null;
    if (tracked && turns && parent) {
      const changed = parent.loopAt === null ? turns.loop.since !== null : parent.id !== turns.id || parent.loopAt !== turns.loop.fire;
      if (changed || this.loopHolds(paneId) !== (tracked.looping ?? false)) this.poll(paneId);
    }
    return this.loopHolds(paneId);
  }

  /**
   * The session's own turn ended while subagents or commands still run: Claude keeps its busy
   * title up while a background subagent works, and herdr reads that as `working` (#2069), as
   * Claude Code 2.1.326's own report is while a teammate works (scanParentLine). The
   * last of that work ending keeps the rest until a turn begins: herdr's working may be from before.
   */
  restsOn(paneId: string): boolean {
    const tracked = this.panes.get(paneId);
    return tracked !== undefined && tracked.resting && (tracked.running > 0 || tracked.restedOnWork === true);
  }

  /**
   * Claude writes a turn's prompt to its transcript as the turn begins, but a signal can come
   * before that entry or after the whole turn.
   */
  busy(paneId: string, source: BusySource, sentAt?: number): void {
    const tracked = this.panes.get(paneId);
    const signal: Signal = { source, at: this.now(), ...(sentAt !== undefined ? { sentAt } : {}) };
    if (source === "herdr" && tracked) {
      if (tracked.quiet && tracked.quiet.path === tracked.path) signal.quiet = { id: tracked.quiet.id, size: tracked.quiet.size };
      delete tracked.quiet;
    }
    const turns = tracked?.path != null && tracked.live && tracked.turns?.path === tracked.path ? tracked.turns : undefined;
    const size = turns ? plain(turns.path) : null;
    const parent = turns && size?.id === turns.id ? scanParent(turns.path) : null;
    if (turns && parent?.id === turns.id) match(turns, parent, signal, size!.size);
    else this.deferred.set(paneId, [...(this.deferred.get(paneId) ?? []).slice(-15), signal]);
    if (!tracked) return;
    tracked.epoch += 1;
    tracked.sig = null;
    this.poll(paneId);
  }

  quiet(paneId: string, event: boolean): void {
    const tracked = this.panes.get(paneId);
    if (!tracked) return;
    // a chat send's is the transcript's to release: Claude may write its prompt late (a slow
    // UserPromptSubmit hook) while its title shows no work
    if (tracked.turns && tracked.turns.herdr.held.length > 0) {
      tracked.turns.herdr.held = [];
      tracked.epoch += 1;
      tracked.sig = null;
    }
    if (!event) return;
    const stat = tracked.path !== null && tracked.live ? plain(tracked.path) : null;
    if (stat !== null && tracked.path !== null) tracked.quiet = { path: tracked.path, id: stat.id, size: stat.size };
    else delete tracked.quiet;
  }

  sessionOf(paneId: string): { path: string; live: boolean; startedAt: number | null; read?: number } | null {
    const tracked = this.panes.get(paneId);
    return tracked?.path ? { path: tracked.path, live: tracked.live, startedAt: tracked.startedAt, read: tracked.read } : null;
  }

  sessionIdOf(paneId: string): string | null {
    return this.sessions.get(paneId) || null;
  }

  refresh(panes: HerdrPane[]): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const ids = new Set(panes.map((pane) => pane.pane_id));
    for (const paneId of this.panes.keys()) if (!ids.has(paneId)) this.panes.delete(paneId);
    for (const paneId of this.lookups.keys()) if (!ids.has(paneId)) this.lookups.delete(paneId);
    for (const paneId of this.sessions.keys()) if (!ids.has(paneId)) this.sessions.delete(paneId);
    for (const paneId of this.deferred.keys()) if (!ids.has(paneId)) this.deferred.delete(paneId);
    for (const [path, release] of this.historyWatches) {
      if (![...this.panes.values()].some((pane) => pane.path === path && pane.live)) { release(); this.historyWatches.delete(path); }
    }
    for (const pane of panes) {
      this.observeSession(pane);
      const key = `${pane.agent_session?.value ?? ""}\0${pane.cwd ?? ""}`;
      if (pane.agent !== "claude" || this.lookups.get(pane.pane_id)?.key !== key) this.lookups.delete(pane.pane_id);
      if (pane.agent !== "claude") {
        const tracked = this.panes.get(pane.pane_id);
        if (tracked) { tracked.live = false; tracked.epoch += 1; tracked.sig = null; }
      }
    }
    if (this.refreshing) { this.queued = panes; return this.refreshing; }
    this.refreshing = (async () => {
      try {
        for (let next: HerdrPane[] | null = panes; next !== null && !this.stopped; next = this.queued) {
          this.queued = null;
          await Promise.all(next.map((pane) => this.ensure(pane)));
          if (!this.stopped) await this.pollAsync();
        }
      } finally { this.refreshing = null; }
    })();
    return this.refreshing;
  }

  async ensure(pane: HerdrPane): Promise<void> {
    if (this.stopped) return;
    this.observeSession(pane);
    const tracked = this.panes.get(pane.pane_id);
    if (pane.agent !== "claude") {
      this.lookups.delete(pane.pane_id);
      if (tracked) { tracked.live = false; tracked.epoch += 1; tracked.sig = null; }
      return;
    }
    const session = pane.agent_session?.value ?? "";
    const key = `${session}\0${pane.cwd ?? ""}`;
    const claim = { key };
    this.lookups.set(pane.pane_id, claim);
    const due = !tracked || tracked.key !== key || !tracked.live || tracked.path === null || (session === "" && this.now() - tracked.at >= 6 * this.refreshMs);
    let again = due;
    if (!due && tracked && this.now() - tracked.pidAt >= this.refreshMs) {
      tracked.pidAt = this.now();
      const pid = this.deps.pid ? await this.deps.pid(pane).catch(() => null) : null;
      if (this.stopped || this.lookups.get(pane.pane_id) !== claim) return;
      again = tracked.startedAt === null || tracked.pid === null || (pid !== null && pid !== tracked.pid);
    }
    if (!again || this.stopped) return;
    if (tracked && tracked.key === key && tracked.path === null && this.now() - tracked.at < this.refreshMs) return;
    const found = await this.deps.resolve(pane).catch(() => null);
    if (this.stopped || this.lookups.get(pane.pane_id) !== claim) return;
    const current = this.panes.get(pane.pane_id);
    const same = current?.key === key;
    const sameLife = current !== undefined && (same || (!!found && current.path === found.path));
    const reset = !!(found && current && ((current.path !== null && current.path !== found.path)
      || (current.pid !== null && found.pid != null && current.pid !== found.pid)
      || (current.startedAt !== null && found.startedAt !== null && current.startedAt !== found.startedAt)));
    if (reset) this.deps.onReset?.(pane.pane_id);
    if (reset && found) this.deferred.set(pane.pane_id, [...this.deferred.get(pane.pane_id) ?? [], { source: "herdr", at: this.now() }]);
    this.panes.set(pane.pane_id, { read: same && !reset ? current.read : ++taskReadSequence, key, path: found?.path ?? (same ? current.path : null), startedAt: found ? found.startedAt : same ? current.startedAt : null, pid: found ? found.pid ?? null : same ? current.pid : null, at: this.now(), pidAt: this.now(), live: true, running: current?.running ?? 0, turnRunning: current?.turnRunning ?? 0, promptAt: current?.promptAt ?? null, resting: current?.resting ?? false, looping: current?.looping, restedOnWork: sameLife && !reset ? current.restedOnWork : false, turns: reset ? undefined : current?.turns, sig: null, epoch: (current?.epoch ?? 0) + 1, pollGen: (current?.pollGen ?? 0) + 1, committedGen: current?.committedGen ?? 0, watch: same && !found ? current.watch : [], reset });
  }

  private observeSession(pane: HerdrPane): void {
    const previous = this.sessions.get(pane.pane_id);
    const session = pane.agent === "claude" ? pane.agent_session?.value ?? "" : null;
    const replaced = previous !== undefined && previous !== session
      && (previous === null || session === null || (previous !== "" && session !== ""));
    this.sessions.set(pane.pane_id, session === "" && previous != null ? previous : session);
    if (!replaced) return;
    this.lookups.delete(pane.pane_id);
    this.deps.onReset?.(pane.pane_id);
    const tracked = this.panes.get(pane.pane_id);
    if (!tracked) return;
    tracked.read = ++taskReadSequence;
    tracked.live = false;
    tracked.epoch += 1;
    tracked.reset = true;
    tracked.restedOnWork = false;
    // Leaving Claude retains the old transcript for the lost-task list, but a new Claude session cannot read it.
    if (session !== null) {
      tracked.path = null;
      tracked.startedAt = null;
      tracked.pid = null;
      tracked.at = -Infinity;
      tracked.watch = [];
      tracked.sig = null;
    }
    this.poll(pane.pane_id);
  }

  poll(only?: string): void {
    if (this.stopped) return;
    for (const [paneId, tracked] of this.panes) {
      if (only !== undefined && paneId !== only) continue;
      tracked.pollGen += 1;
      tracked.committedGen = tracked.pollGen;
      tracked.epoch += 1;
      let running = 0;
      let turnRunning = 0;
      let promptAt: number | null = null;
      let resting = false;
      if (tracked.path !== null && tracked.live) {
        const scanAt = this.now();
        const before = subagentsSignature(tracked.path, tracked.watch, scanAt);
        if (`${before.sig}:${tracked.startedAt}` === tracked.sig) continue;
        const state = claudeSubagentState(tracked.path, true, this.now(), tracked.startedAt);
        let waiting = false;
        ({ running, turnRunning, promptAt, resting, waiting } = this.applyScanned(paneId, tracked, state));
        // Certify only the versions and dependency set read, never a concurrent append's newer signature.
        // Coarse file clocks require every input to have been quiet before the scan began.
        if (!waiting && !this.loopHolds(paneId) && state.settled && scanAt - before.latestMs >= 1000) {
          const after = subagentsSignature(tracked.path, tracked.watch, this.now());
          tracked.sig = before.sig === after.sig ? `${after.sig}:${tracked.startedAt}` : null;
        } else {
          tracked.sig = null;
        }
      }
      this.publishTracked(paneId, tracked, running, turnRunning, promptAt, resting);
    }
  }

  /**
   * Off-event-loop poll over the full watched set (#5891). Each pane carries monotonic `pollGen` and
   * `epoch` guards and commits atomically after its final await so overlapping polls, refreshes, and
   * agent exits can never republish stale counts or skip a newly added pane.
   */
  async pollAsync(only?: string): Promise<void> {
    if (this.stopped) return;
    if (only !== undefined) {
      const tracked = this.panes.get(only);
      if (tracked !== undefined) await this.pollPaneAsync(only, tracked);
      return;
    }
    const snapshot = [...this.panes.entries()];
    await Promise.all(snapshot.map(([paneId, tracked]) => this.pollPaneAsync(paneId, tracked)));
  }

  private async pollPaneAsync(paneId: string, tracked: Tracked): Promise<void> {
    if (this.stopped || this.panes.get(paneId) !== tracked) return;
    const gen = ++tracked.pollGen;
    const epoch = tracked.epoch;
    const stale = (): boolean =>
      this.stopped
      || this.panes.get(paneId) !== tracked
      || tracked.epoch !== epoch
      || tracked.committedGen >= gen;
    if (tracked.path === null || !tracked.live) {
      tracked.committedGen = gen;
      this.publishTracked(paneId, tracked, 0, 0, null, false);
      return;
    }
    const path = tracked.path;
    const scanAt = this.now();
    const before = await subagentsSignatureAsync(path, tracked.watch, scanAt);
    if (stale()) return;
    if (`${before.sig}:${tracked.startedAt}` === tracked.sig) {
      tracked.committedGen = gen;
      return;
    }
    const state = await claudeSubagentStateAsync(path, true, this.now(), tracked.startedAt);
    if (stale()) return;
    const after = state.settled && scanAt - before.latestMs >= 1000
      ? await subagentsSignatureAsync(path, state.watch, this.now())
      : null;
    if (stale()) return;
    tracked.committedGen = gen;
    const { running, turnRunning, promptAt, resting, waiting } = this.applyScanned(paneId, tracked, state);
    tracked.sig = !waiting && !this.loopHolds(paneId) && after !== null && before.sig === after.sig
      ? `${after.sig}:${tracked.startedAt}` : null;
    this.publishTracked(paneId, tracked, running, turnRunning, promptAt, resting);
  }

  private applyScanned(paneId: string, tracked: Tracked, state: ClaudeSubagentStateResult): { running: number; turnRunning: number; promptAt: number | null; resting: boolean; waiting: boolean } {
    const path = tracked.path!;
    let { running, turnRunning, promptAt, resting } = state;
    if (!state.historyNeeded) { this.historyWatches.get(path)?.(); this.historyWatches.delete(path); }
    else if (!this.historyWatches.has(path)) {
      const release = watchCommandHistory(path, () => {
        this.historyWatches.get(path)?.();
        this.historyWatches.delete(path);
        for (const pane of this.panes.values()) if (pane.path === path) { pane.epoch += 1; pane.sig = null; }
        void this.pollAsync();
      });
      if (release !== null) this.historyWatches.set(path, release);
    }
    const parent = parents.get(path);
    let waiting = false;
    if (parent === undefined) resting = false;
    else {
      const known = tracked.turns;
      const turns = this.turnsOf(paneId, path, parent);
      settle(turns, parent, this.now());
      if (parent.loopAt === null) turns.loop.since = null;
      else if (parent.loopAt !== turns.loop.fire) turns.loop = { fire: parent.loopAt, since: turns === known ? this.now() : foundFiring(parent.loopTime, this.now()) };
      // a clock set back to before the hold began would let it outlive its time: it holds from this read at the
      // latest. One set back by less is not told from a clock that was not: the hold stands for what that clock
      // leaves of its time, so no longer than LOOP_HOLD_MS past this read either way
      else if (turns.loop.since !== null && turns.loop.since > this.now()) turns.loop.since = this.now();
      const latest = turnAt(parent);
      if (resting && latest !== null) turns.retired = Math.max(turns.retired, latest);
      waiting = turns.herdr.barriers.length + turns.chat.barriers.length > 0;
      resting &&= !waiting;
    }
    tracked.watch = state.watch;
    return { running, turnRunning, promptAt, resting, waiting };
  }

  private publishTracked(paneId: string, tracked: Tracked, running: number, turnRunning: number, promptAt: number | null, resting: boolean): void {
    const holding = this.holdsQueue(paneId);
    const looping = this.loopHolds(paneId);
    // a hold this poll finds over is over for good, by its rest or by its time. Left standing in the pane's turns,
    // one whose time ran out would hold again once this PC's clock is set back, told to no one; and where the
    // pane's files stay as they were (the read skipped above), no poll would say when that time was up again
    if (!looping && tracked.turns) tracked.turns.loop.since = null;
    if (!tracked.reset && running === tracked.running && turnRunning === tracked.turnRunning && promptAt === tracked.promptAt && resting === tracked.resting && holding === (tracked.holding ?? false) && looping === (tracked.looping ?? false)) return;
    tracked.holding = holding;
    tracked.looping = looping;
    tracked.restedOnWork = resting && (running > 0 || (!tracked.reset && (tracked.running > 0 || (tracked.resting && tracked.restedOnWork === true))));
    tracked.reset = false;
    tracked.running = running;
    tracked.turnRunning = turnRunning;
    tracked.promptAt = promptAt;
    tracked.resting = resting;
    this.deps.onChange(paneId, running, turnRunning, promptAt, resting);
  }

  private turnsOf(paneId: string, path: string, parent: Parent): Turns {
    const tracked = this.panes.get(paneId)!;
    if (tracked.turns?.path === path && tracked.turns.id === parent.id) return tracked.turns;
    const turns: Turns = { path, id: parent.id, retired: -1, herdr: { turn: -1, barriers: [], held: [] }, chat: { turn: -1, barriers: [], held: [] }, loop: { fire: -1, since: null } };
    if (parent.restAt !== null) turns.retired = turnAt(parent) ?? -1;
    for (const signal of this.deferred.get(paneId) ?? []) match(turns, parent, signal, parent.offset);
    this.deferred.delete(paneId);
    tracked.turns = turns;
    return turns;
  }
}

const startsFor = (parent: Parent, source: BusySource): Start[] => source === "chat" ? parent.starts : parent.starts.filter((start) => start.turn);

function match(turns: Turns, parent: Parent, signal: Signal, size: number): void {
  settle(turns, parent, null);
  const claim = turns[signal.source];
  const other = turns[signal.source === "herdr" ? "chat" : "herdr"];
  const starts = startsFor(parent, signal.source);
  let start: Start | undefined;
  if (claim.barriers.length === 0) {
    if (signal.sentAt !== undefined) start = starts.find((each) => each.end > claim.turn && each.at !== null && each.at >= signal.sentAt!);
    else if (signal.quiet?.id === parent.id) start = starts.find((each) => each.end > Math.max(claim.turn, signal.quiet!.size));
    else {
      const floor = Math.max(claim.turn, turns.retired, other.turn);
      if (signal.source === "chat") start = lastStart(starts, (each) => each.end > floor);
      else if (parent.turnOpen) start = lastStart(starts, (each) => each.turn && each.end > floor && each.end === turnAt(parent));
    }
  }
  if (start !== undefined) claim.turn = start.end;
  else claim.barriers.push({ size, at: signal.at });
}

function settle(turns: Turns, parent: Parent, now: number | null): void {
  for (const source of ["herdr", "chat"] as const) {
    const claim = turns[source];
    for (let barrier = claim.barriers[0]; barrier !== undefined; barrier = claim.barriers[0]) {
      const floor = Math.max(barrier.size, claim.turn);
      const start = startsFor(parent, source).find((each) => each.end > floor);
      if (start === undefined) break;
      claim.turn = start.end;
      claim.barriers.shift();
    }
    if (now !== null) {
      claim.held.push(...claim.barriers.filter((barrier) => now - barrier.at >= BUSY_HOLD_MS));
      claim.barriers = claim.barriers.filter((barrier) => now - barrier.at < BUSY_HOLD_MS);
    }
    claim.held = claim.held.filter((barrier) => (parent.restAt === null || parent.restAt <= barrier.size)
      && !(source === "chat" && parent.starts.some((start) => start.end > barrier.size)));
  }
}
