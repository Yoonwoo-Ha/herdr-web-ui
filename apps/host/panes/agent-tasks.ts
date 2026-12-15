import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { HerdrPane, OmoTask } from "../../../packages/protocol/protocol.ts";
import { agyTasks, readTaskLine, START_SLACK_MS, taskCount, type SessionTasks, type TaskCount } from "./agent-task-lines.ts";
export { agyTasks, readTaskLine, taskCount, type SessionTasks, type TaskCount } from "./agent-task-lines.ts";
import { piRunLive, piSubagentTasks, readPiRuns, sessionRuns, type PiRun } from "../agents/pi/pi-subagents.ts";
import { recordedRows } from "../agents/common/recorded-task-ledger.ts";
import type { AgyStore } from "../agents/agy/agy-store.ts";
import { isTaskAgent, listOnlyAgent, type TaskAgent } from "../../../packages/protocol/task-agents.ts";

/**
 * The pane's background count and task list (GET /api/pane/omo-tasks). Only agy, grok
 * and pi also hold a turn (apps/host/panes/background-wait.ts), as
 * Claude Code's are read from its transcript (apps/host/agents/claude/claude-subagents.ts). Each starts a turn by
 * itself when a task ends, with no prompt, and herdr reads the pane at rest meanwhile: it read
 * DONE and alerted while a deploy, a CI watch, a subagent or a timer the turn started still ran.
 *
 * - agy (`brain/<session>/.system_generated/logs/transcript_full.jsonl`): a `GENERIC` step at
 *   `RUNNING` saying "Tool is running as a background task with task id: <id>" starts a command
 *   or `schedule` timer ("Task Description: Timer: 1h 30m"). A `GENERIC` step at `DONE` saying
 *   "Created the following subagent:" with `"conversationId": "<uuid>"` starts a subagent (paired
 *   with the preceding `PLANNER_RESPONSE` `invoke_subagent` call's `Role`, `TypeName` and `Model`).
 *   A `SYSTEM_MESSAGE` from `sender=<id>` or saying "Subagent <uuid> has gone idle" ends it, as
 *   does a status check answering "Task: <id>" with a `Status:` other than RUNNING or a
 *   confirmed kill notice. A successful `send_message` to `<uuid>` wakes that subagent again. A
 *   `USER_INPUT` step is the person's prompt.
 * - grok (`updates.jsonl`): each `background_tasks` update lists every task with its status, so the
 *   newest one is the truth; a `user_message_chunk` that is no `<system-reminder>` notice is the
 *   person's prompt.
 * - pi with the `pi-subagents` extension: its background runs, each a `status.json` of its own
 *   (apps/host/agents/pi/pi-subagents.ts) that the session's whole folder is read again for on each poll. A
 *   run's completion wakes the parent as agy's and grok's do; no prompt is read, so every run of
 *   the session is the turn's.
 *
 * What the turn started is what started since the prompt. A task started before the pane's process
 * is a gone process's (START_SLACK_MS as in claude-subagents.ts). A Grok restarted on the same
 * session appends to the same file, so its start is looked up again with the session and is a bound
 * from below with no slack: a task its old process began seconds before the restart is not its own. A timer due within 24 hours
 * is held until it is due, past the hold's limit: it surely resumes the turn, and a command may be a
 * server. Only its process fires it, so while one is held its pane is looked up again each RESOLVE_MS,
 * and a pane whose session can no longer be looked up holds nothing: not on one lookup that failed,
 * which herdr being busy or a process read timing out gives too, but on the next, which the poll asks
 * RETRY_MS later whatever the pane holds. Each file is read on from where the last read stopped.
 */
const POLL_MS = 2000;
const RESOLVE_MS = 30_000;
/** how long after a lookup that failed the pane is asked again: every snapshot would ask, and two failures in one moment say no more than one */
const RETRY_MS = 10_000;
const READ_CHUNK = 1024 * 1024;
/** O_NONBLOCK: a FIFO put there is opened without waiting for a writer, and refused as no plain file */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

interface Tracked extends SessionTasks {
  pane: HerdrPane & { agent: TaskAgent }; agent: TaskAgent; path: string; started: number | null; owner: string | null; resolvedAt: number;
  ino: number; offset: number; decoder: StringDecoder; partial: string; told: string | null; running: number;
  readComplete?: boolean;
  /** Keep the last published rows and count until the replay reaches the end of the file. */
  beforeReplay?: OmoTask[];
  /** pi: the folder its runs are kept in, and what was read of it */
  runs?: string; runCache?: Map<string, { stamp: string; run: PiRun | null }>; listCache?: Map<string, { stamp: string; run: PiRun | null }>;
}

/** pi: the session's runs, those marked active only unless `all` (the task list's, which shows ended ones too) */
function readPi(tracked: Tracked, now: number, all = false): PiRun[] {
  // the list keeps a cache of its own: the poll's holds the active runs only
  const cache = all ? (tracked.listCache ??= new Map()) : (tracked.runCache ??= new Map());
  const runs = tracked.runs === undefined ? [] : sessionRuns(readPiRuns(tracked.runs, cache, all), tracked.path);
  tracked.tasks = new Map(runs.filter((run) => piRunLive(run, now)).map((run) => [run.id, { at: run.startedAt ?? now, due: null }]));
  return runs;
}

function transcriptRows(tracked: Tracked, now: number): OmoTask[] {
  return tracked.agent === "agy" ? agyTasks(tracked, tracked.started, now) : recordedRows(tracked, tracked.started ?? -Infinity, now);
}

function readOn(tracked: Tracked, now: number): void {
  if (tracked.agent === "pi") { readPi(tracked, now); return; }
  tracked.readComplete = false;
  const agent = tracked.agent;
  let fd: number;
  try { fd = openSync(tracked.path, READ_FLAGS); } catch { return; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    const { ino, size } = stat;
    if (ino !== tracked.ino || size < tracked.offset) {
      delete tracked.beforeReplay;
      delete tracked.grokReminder;
      delete tracked.agyHistory;
      delete tracked.agyDispatch;
      delete tracked.ended;
      delete tracked.museLinks;
      Object.assign(tracked, { ino, offset: 0, told: null, running: 0, decoder: new StringDecoder("utf8"), partial: "", promptAt: null, tasks: new Map() });
    }
    // a list-only agent's large log is read a chunk per poll; a turn-holding agent's at once, as its hold depends on the whole read
    const end = listOnlyAgent(agent) ? Math.min(size, tracked.offset + READ_CHUNK) : size;
    if (end < size) tracked.beforeReplay ??= transcriptRows(tracked, now);
    const buffer = Buffer.alloc(Math.min(READ_CHUNK, Math.max(0, end - tracked.offset)));
    while (tracked.offset < end) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, end - tracked.offset), tracked.offset);
      if (read <= 0) break;
      tracked.offset += read;
      const lines = (tracked.partial + tracked.decoder.write(buffer.subarray(0, read))).split("\n");
      tracked.partial = lines.pop()!;
      for (const line of lines) readTaskLine(agent, tracked, line);
    }
    if (tracked.offset === size) delete tracked.beforeReplay;
    tracked.readComplete = size > 0 && tracked.offset === size && tracked.partial === "";
  } catch {} finally { closeSync(fd); }
}

export interface AgentTaskDeps {
  resolve: (pane: HerdrPane & { agent: TaskAgent }) => Promise<{ path: string; started: number | null; owner: string | null; runs?: string } | null>;
  onChange: (paneId: string, count: TaskCount, baseline: boolean, agent: TaskAgent) => void;
  onReset: (paneId: string, agent: TaskAgent) => void;
  now?: () => number;
}

/**
 * A grok session is found by the id herdr reports, so another id is another session's file; an agy
 * one is found by the pane's process, whatever the pane says of a session.
 */
const sessionOf = (pane: HerdrPane): string | null => pane.agent === "agy" ? null : pane.agent_session?.value ?? null;
/** `reported` runs another agent or session than the one looked up; a grok pane herdr names no session for names no other one */
const outran = (reported: HerdrPane, agent: TaskAgent, session: string | null): boolean =>
  reported.agent !== agent || (sessionOf(reported) !== session && !(agent === "grok" && reported.agent_session == null));

export class AgentTaskStatus {
  private readonly panes = new Map<string, Tracked>();
  /** the agent and session each lookup in flight is for */
  private readonly resolving = new Map<string, { agent: TaskAgent; session: string | null; done: Promise<void> }>();
  private readonly asked = new Map<string, HerdrPane>();
  private readonly lifetimes = new Map<string, number>();
  private readonly failed = new Map<string, { agent: TaskAgent; at: Map<string | null, number> }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly now: () => number;

  constructor(private readonly deps: AgentTaskDeps) { this.now = deps.now ?? Date.now; }

  start(): void {
    this.stopped = false;
    this.timer ??= setInterval(() => this.poll(), POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  countOf(paneId: string, agent?: TaskAgent): number {
    const pane = this.panes.get(paneId);
    return pane && (agent === undefined || pane.agent === agent) ? pane.running : 0;
  }

  /**
   * Whether the pane's task count was read for what it runs: false while its lookup is under way or yet to be made,
   * when a count of 0 tells nothing; null once the lookup failed, when nothing will tell it soon.
   */
  countRead(paneId: string, agent: TaskAgent): boolean | null {
    if (this.resolving.has(paneId)) return false;
    const tracked = this.panes.get(paneId);
    if (tracked?.agent === agent && tracked.told !== null) return true;
    return this.failed.get(paneId)?.agent === agent ? null : false;
  }

  /** A move can quit Agy only after reading through the last task record of the process holding the lock. */
  async verifiedAgyCount(pane: HerdrPane, store: AgyStore): Promise<number | null> {
    if (pane.agent !== "agy" || this.stopped) return null;
    const id = pane.pane_id;
    await (this.resolving.get(id)?.done ?? this.track(pane));
    const tracked = this.panes.get(id);
    if (this.stopped || this.resolving.has(id) || this.failed.has(id) || tracked?.agent !== "agy"
      || tracked.path !== store.path || tracked.owner !== `${store.pid}:${store.started}`) return null;
    this.poll(id);
    return tracked.readComplete ? tracked.running : null;
  }

  /** Null means this tracker does not own the pane; an empty list means it owns an idle pane. */
  tasksOf(paneId: string, expected?: TaskAgent): OmoTask[] | null {
    const tracked = this.panes.get(paneId);
    if (!tracked || (expected !== undefined && tracked.agent !== expected)) return null;
    if (tracked.agent === "pi") return piSubagentTasks(readPi(tracked, this.now(), true), this.now());
    this.poll(paneId);
    return tracked.beforeReplay ?? transcriptRows(tracked, this.now());
  }

  /** A pi pane's subagent runs for its task list, read now; null for a pane not known to run pi. */
  piTasksOf(paneId: string): OmoTask[] | null {
    return this.panes.get(paneId)?.agent === "pi" ? this.tasksOf(paneId) : null;
  }

  stale(paneId: string): boolean {
    const tracked = this.panes.get(paneId);
    return tracked === undefined || (this.now() - tracked.resolvedAt >= RESOLVE_MS && !this.failedLately(paneId, tracked.agent, sessionOf(tracked.pane)));
  }

  forget(paneId: string): void {
    this.endLifetime(paneId);
    this.panes.delete(paneId);
    this.failed.delete(paneId);
    this.asked.delete(paneId);
  }

  async refresh(panes: readonly HerdrPane[]): Promise<void> {
    if (this.stopped) return;
    const ids = new Set(panes.filter((pane) => isTaskAgent(pane.agent)).map((pane) => pane.pane_id));
    for (const paneId of [...this.panes.keys()]) if (!ids.has(paneId)) this.letGo(paneId);
    for (const kept of [this.failed, this.asked]) for (const paneId of [...kept.keys()]) if (!ids.has(paneId)) kept.delete(paneId);
    await Promise.all(panes.map((pane) => this.track(pane, true)));
  }

  async track(reported: HerdrPane, spaced = false): Promise<void> {
    if (this.stopped) return;
    const agent = reported.agent;
    if (!isTaskAgent(agent)) return;
    const known = this.panes.get(reported.pane_id);
    // herdr naming no session for a grok pane names no other one: the session known for it stands, and
    // the pane is asked for by that one (as herdr reports it, with no id, it is never found)
    const pane = agent === "grok" && reported.agent_session == null && known?.agent === agent ? { ...reported, agent_session: known.pane.agent_session ?? null } : reported;
    const session = sessionOf(pane);
    const recent = known === undefined ? spaced && this.failedLately(pane.pane_id, agent, session) : known.agent === agent && sessionOf(known.pane) === session && !this.stale(pane.pane_id);
    // a lookup in flight is squared with this snapshot first, even for a pane known lately: it may be for another session
    const inFlight = this.resolving.get(pane.pane_id);
    if (recent && inFlight === undefined) return;
    if (inFlight !== undefined) {
      // a snapshot naming what is in flight already asks nothing new; one naming another agent or session does.
      // The newest snapshot is the truth: one naming what is in flight again takes back what an earlier one asked
      if (!spaced || outran(reported, inFlight.agent, inFlight.session)) this.asked.set(pane.pane_id, reported);
      else this.asked.delete(pane.pane_id);
      return;
    }
    const done = Promise.withResolvers<void>();
    this.resolving.set(pane.pane_id, { agent, session, done: done.promise });
    const lifetime = this.lifetimes.get(pane.pane_id);
    let found: { path: string; started: number | null; owner: string | null; runs?: string } | null;
    try { found = await this.deps.resolve({ ...pane, agent }); } catch { found = null; } finally {
      this.resolving.delete(pane.pane_id);
      done.resolve();
    }
    const asked = this.asked.get(pane.pane_id);
    this.asked.delete(pane.pane_id);
    if (this.stopped || this.lifetimes.get(pane.pane_id) !== lifetime) return;
    const current = this.panes.get(pane.pane_id);
    if (found === null) {
      // the process is gone or its session cannot be read: what it ran, a timer too, holds nothing. One
      // failure does not tell that (herdr was busy, a process read timed out), so what the pane holds is
      // dropped on the second in a row, and at once when it is another agent's or another session's:
      // what the pane holds was never that one's
      const again = this.missAt(pane.pane_id, agent, session) !== undefined;
      if (current !== undefined && (again || current.agent !== agent || sessionOf(current.pane) !== session)) this.letGo(pane.pane_id);
      else if (current !== undefined) current.pane = { ...pane, agent };
      if (spaced || current !== undefined) this.miss(pane.pane_id, agent, session);
      if (asked !== undefined) await this.track(asked);
      return;
    }
    // the pane runs another agent or session by now: what was found is not what it runs
    if (asked !== undefined && outran(asked, agent, session)) {
      await this.track(asked);
      return;
    }
    this.failed.delete(pane.pane_id);
    if (current !== undefined && current.agent === agent && current.path === found.path && current.runs === found.runs
      && (current.owner === found.owner || listOnlyAgent(agent))) {
      const rebound = current.owner !== found.owner || current.started !== found.started;
      current.resolvedAt = this.now();
      current.pane = { ...pane, agent };
      current.started = found.started ?? current.started;
      current.owner = found.owner;
      if (rebound && listOnlyAgent(agent)) {
        // The log cursor belongs to the file. The visible jobs belong to the new birth.
        if (current.beforeReplay) { current.beforeReplay = []; current.running = 0; current.told = null; }
        this.poll(pane.pane_id);
      }
      return;
    }
    if (current !== undefined) this.deps.onReset(pane.pane_id, agent);
    this.panes.set(pane.pane_id, { pane: { ...pane, agent }, agent, ...found, resolvedAt: this.now(), ino: -1, offset: 0, decoder: new StringDecoder("utf8"), partial: "", tasks: new Map(), promptAt: null, told: null, running: 0 });
    this.poll(pane.pane_id);
  }

  poll(only?: string): void {
    for (const [paneId, tracked] of this.panes) {
      if (only !== undefined && paneId !== only) continue;
      readOn(tracked, this.now());
      if (tracked.beforeReplay) continue;
      const count = taskCount(tracked, tracked.started, this.now(), tracked.agent === "agy" || tracked.agent === "pi" ? START_SLACK_MS : 0);
      // a timer is held past the hold's limit only while its process lasts: no event tells that of a pane at rest.
      // Nor does any bring the lookup after one that failed, which keeps what the pane holds or lets it go
      // a lookup in flight answers for the pane already, and may be for the agent a newer snapshot names
      if ((!count.capped || this.failed.has(paneId)) && this.now() - tracked.resolvedAt >= RESOLVE_MS && !this.resolving.has(paneId)) void this.track(tracked.pane).catch(() => undefined);
      const told = `${count.running}:${count.turnRunning}:${count.promptAt}:${count.capped}`;
      if (told === tracked.told) continue;
      const baseline = tracked.told === null;
      tracked.told = told;
      tracked.running = count.running;
      this.deps.onChange(paneId, count, baseline, tracked.agent);
    }
  }

  private endLifetime(paneId: string): void {
    if (this.resolving.has(paneId)) this.lifetimes.set(paneId, (this.lifetimes.get(paneId) ?? 0) + 1);
    else this.lifetimes.delete(paneId);
  }

  private missAt(paneId: string, agent: TaskAgent, session: string | null): number | undefined {
    const misses = this.failed.get(paneId);
    return misses?.agent === agent ? misses.at.get(session) : undefined;
  }

  private failedLately(paneId: string, agent: TaskAgent, session: string | null): boolean {
    const at = this.missAt(paneId, agent, session);
    return at !== undefined && this.now() - at < RETRY_MS;
  }

  private miss(paneId: string, agent: TaskAgent, session: string | null): void {
    const misses = this.failed.get(paneId);
    if (misses?.agent === agent) misses.at.set(session, this.now());
    else this.failed.set(paneId, { agent, at: new Map([[session, this.now()]]) });
  }

  private letGo(paneId: string): void {
    this.endLifetime(paneId);
    const tracked = this.panes.get(paneId);
    this.panes.delete(paneId);
    if (tracked !== undefined && tracked.told !== null) this.deps.onChange(paneId, { running: 0, turnRunning: 0, promptAt: null, capped: true }, true, tracked.agent);
  }
}
