import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { HerdrPane, OmoTask } from "../shared/protocol.ts";
import { readAgyTask, type AgyTaskState } from "./agy-task-ledger.ts";
import { piRunLive, piSubagentTasks, readPiRuns, sessionRuns, type PiRun } from "./pi-subagents.ts";

/**
 * The background tasks an agy, grok or pi session runs, for the pane's count, its turn's hold
 * (server/background-wait.ts), and (for agy and pi) its task list (GET /api/pane/omo-tasks), as
 * Claude Code's are read from its transcript (server/claude-subagents.ts). Each starts a turn by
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
 *   (server/pi-subagents.ts) that the session's whole folder is read again for on each poll. A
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
const START_SLACK_MS = 60_000;
const DUE_GRACE_MS = 120_000;
const RECENT_MS = 24 * 3_600_000;
const RECENT_LIMIT = 10;
const READ_CHUNK = 1024 * 1024;
/** O_NONBLOCK: a FIFO put there is opened without waiting for a writer, and refused as no plain file */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

export type TaskAgent = "agy" | "grok" | "pi";
export const isTaskAgent = (agent: string | null | undefined): agent is TaskAgent => agent === "agy" || agent === "grok" || agent === "pi";

type GrokReminder =
  | { kind: "prefix"; index: number | null; prefix: string; at: number }
  | { kind: "notice"; index: number | null; tail: string };
export interface SessionTasks extends AgyTaskState {
  promptAt: number | null;
  grokReminder?: GrokReminder;
}
export interface TaskCount { running: number; turnRunning: number; promptAt: number | null; capped: boolean }

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Row : null;
const GROK_REMINDER = "<system-reminder>";
const GROK_REMINDER_END = "</system-reminder>";
const GROK_ANSWER = new Set<unknown>(["agent_message_chunk", "agent_thought_chunk", "tool_call", "turn_completed"]);

function grokNoticeChunk(state: SessionTasks, index: number | null, text: string, tail = ""): void {
  // Indexed chunks stay in the same prompt; older logs need the closing tag as their boundary.
  if (index !== null) {
    state.grokReminder = { kind: "notice", index, tail: "" };
    return;
  }
  const keep = GROK_REMINDER_END.length - 1;
  if (text.includes(GROK_REMINDER_END) || (tail + text.slice(0, keep)).includes(GROK_REMINDER_END)) delete state.grokReminder;
  else state.grokReminder = { kind: "notice", index, tail: (tail + text.slice(-keep)).slice(-keep) };
}

export function readTaskLine(agent: Exclude<TaskAgent, "pi">, state: SessionTasks, line: string): void {
  if (agent === "agy" ? !state.agyDispatch?.size && !/USER_INPUT|SYSTEM_MESSAGE|\/task-\d|"invoke_subagent"|"send_message"/.test(line)
    : !/"(?:background_tasks|user_message_chunk|rewind_marker)"/.test(line)
      && (!state.grokReminder || !/"(?:agent_message_chunk|agent_thought_chunk|tool_call|turn_completed)"/.test(line))) return;
  let entry: Row | null;
  try { entry = row(JSON.parse(line)); } catch { return; }
  if (entry === null) return;
  if (agent === "agy") {
    const at = Date.parse(String(entry["created_at"]));
    if (!Number.isFinite(at)) return;
    if (entry["type"] === "USER_INPUT") state.promptAt = at;
    readAgyTask(state, entry);
    return;
  }
  const update = row(row(entry["params"])?.["update"]);
  if (update?.["sessionUpdate"] === "background_tasks" && Array.isArray(update["tasks"])) {
    state.tasks.clear();
    for (const value of update["tasks"]) {
      const task = row(value);
      const at = Date.parse(String(task?.["started_at"]));
      if (task?.["status"] === "running" && typeof task["task_id"] === "string" && Number.isFinite(at)) state.tasks.set(task["task_id"], { at, due: null });
    }
  } else if (update?.["sessionUpdate"] === "rewind_marker") {
    delete state.grokReminder; // The next prompt can reuse the old index.
  } else if (GROK_ANSWER.has(update?.["sessionUpdate"])) {
    if (state.grokReminder?.kind === "prefix") state.promptAt = state.grokReminder.at;
    delete state.grokReminder;
  } else if (update?.["sessionUpdate"] === "user_message_chunk") {
    const text = row(update["content"])?.["text"];
    if (typeof text !== "string" || typeof entry["timestamp"] !== "number") return;
    const rawIndex = row(update["_meta"])?.["promptIndex"];
    const index = typeof rawIndex === "number" && Number.isSafeInteger(rawIndex) && rawIndex >= 0 ? rawIndex : null;
    const at = entry["timestamp"] * 1000;
    const previous = state.grokReminder;
    if (previous?.kind === "notice" && previous.index === index) {
      if (index === null) grokNoticeChunk(state, index, text, previous.tail);
      return;
    }
    if (previous?.kind === "prefix" && previous.index !== index) state.promptAt = previous.at;
    const prefix = previous?.kind === "prefix" && previous.index === index ? previous.prefix : "";
    const part = prefix === "" ? text.trimStart() : text;
    const remaining = GROK_REMINDER.length - prefix.length;
    const head = prefix + part.slice(0, remaining);
    if (head === GROK_REMINDER) {
      const body = part.slice(remaining);
      // A legacy one-record notice can have no closing tag. Only keep following unindexed
      // records as body when the split opener or the opener on its own shows more is coming.
      if (index === null && prefix === "" && body !== "") delete state.grokReminder;
      else grokNoticeChunk(state, index, body);
      return;
    }
    if (GROK_REMINDER.startsWith(head)) {
      // Keep at most the undecided opening tag, never the notice body.
      state.grokReminder = { kind: "prefix", index, prefix: head, at };
      return;
    }
    delete state.grokReminder;
    state.promptAt = at;
  }
}

export function agyTasks(state: SessionTasks, started: number | null, now: number, slack = START_SLACK_MS): OmoTask[] {
  const running: OmoTask[] = [];
  const ended: Array<{ at: number; task: OmoTask }> = [];
  for (const rec of state.agyHistory?.values() ?? []) {
    let status = rec.status;
    let endedAt = rec.endedAt;
    if (status === "running") {
      if (started !== null && rec.startedAt < started - slack) status = "lost";
      else if (rec.due !== null && now >= rec.due + DUE_GRACE_MS) { status = "completed"; endedAt = rec.due; }
    }
    const task: OmoTask = {
      id: rec.id,
      title: rec.title,
      category: rec.category,
      model: rec.model,
      status,
      started_at: new Date(rec.startedAt).toISOString(),
      ended_at: endedAt === null ? null : new Date(endedAt).toISOString(),
      turns: null,
      tool_calls: null,
      tokens: null,
      detail_kind: null,
    };
    if (status === "running") running.push(task);
    else {
      const at = endedAt ?? rec.startedAt;
      if (now - at <= RECENT_MS) ended.push({ at, task });
    }
  }
  running.sort((a, b) => Date.parse(b.started_at ?? "") - Date.parse(a.started_at ?? ""));
  ended.sort((a, b) => b.at - a.at);
  return [...running, ...ended.slice(0, RECENT_LIMIT).map((entry) => entry.task)];
}

export function taskCount(state: SessionTasks, started: number | null, now: number, slack = START_SLACK_MS): TaskCount {
  const live = [...state.tasks.values()].filter((task) => (started === null || task.at >= started - slack) && (task.due === null || now < task.due + DUE_GRACE_MS));
  const turn = live.filter((task) => state.promptAt === null || task.at >= state.promptAt);
  // a timer surely resumes the turn when it is due, whatever runs beside it; commands alone are held to the limit
  return { running: live.length, turnRunning: turn.length, promptAt: state.promptAt, capped: !turn.some((task) => task.due !== null) };
}

interface Tracked extends SessionTasks {
  pane: HerdrPane & { agent: TaskAgent }; agent: TaskAgent; path: string; started: number | null; owner: string | null; resolvedAt: number;
  ino: number; offset: number; decoder: StringDecoder; partial: string; told: string | null; running: number;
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

function readOn(tracked: Tracked, now: number): void {
  if (tracked.agent === "pi") { readPi(tracked, now); return; }
  const agent = tracked.agent;
  let fd: number;
  try { fd = openSync(tracked.path, READ_FLAGS); } catch { return; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    const { ino, size } = stat;
    if (ino !== tracked.ino || size < tracked.offset) {
      delete tracked.grokReminder;
      delete tracked.agyHistory;
      delete tracked.agyDispatch;
      Object.assign(tracked, { ino, offset: 0, told: null, decoder: new StringDecoder("utf8"), partial: "", promptAt: null, tasks: new Map() });
    }
    const buffer = Buffer.alloc(Math.min(READ_CHUNK, Math.max(0, size - tracked.offset)));
    while (tracked.offset < size) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - tracked.offset), tracked.offset);
      if (read <= 0) break;
      tracked.offset += read;
      const lines = (tracked.partial + tracked.decoder.write(buffer.subarray(0, read))).split("\n");
      tracked.partial = lines.pop()!;
      for (const line of lines) readTaskLine(agent, tracked, line);
    }
  } catch {} finally { closeSync(fd); }
}

export interface AgentTaskDeps {
  resolve: (pane: HerdrPane & { agent: TaskAgent }) => Promise<{ path: string; started: number | null; owner: string | null; runs?: string } | null>;
  onChange: (paneId: string, count: TaskCount, baseline: boolean) => void;
  onReset: (paneId: string) => void;
  now?: () => number;
}

/**
 * A grok session is found by the id herdr reports, so another id is another session's file; an agy
 * one is found by the pane's process, whatever the pane says of a session.
 */
const sessionOf = (pane: HerdrPane): string | null => pane.agent === "grok" || pane.agent === "pi" ? pane.agent_session?.value ?? null : null;
/** `reported` runs another agent or session than the one looked up; a grok pane herdr names no session for names no other one */
const outran = (reported: HerdrPane, agent: TaskAgent, session: string | null): boolean =>
  reported.agent !== agent || (sessionOf(reported) !== session && !(agent === "grok" && reported.agent_session == null));

export class AgentTaskStatus {
  private readonly panes = new Map<string, Tracked>();
  /** the agent and session each lookup in flight is for */
  private readonly resolving = new Map<string, { agent: TaskAgent; session: string | null }>();
  private readonly asked = new Map<string, HerdrPane>();
  private readonly lifetimes = new Map<string, number>();
  private readonly failed = new Map<string, { agent: TaskAgent; at: Map<string | null, number> }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: AgentTaskDeps) { this.now = deps.now ?? Date.now; }

  start(): void {
    this.timer ??= setInterval(() => this.poll(), POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  countOf(paneId: string): number {
    return this.panes.get(paneId)?.running ?? 0;
  }

  /** A pi or agy pane's background tasks for its task list, read now; null when the pane runs neither. */
  tasksOf(paneId: string): OmoTask[] | null {
    const tracked = this.panes.get(paneId);
    if (tracked?.agent === "pi") return piSubagentTasks(readPi(tracked, this.now(), true), this.now());
    if (tracked?.agent === "agy") {
      readOn(tracked, this.now());
      return agyTasks(tracked, tracked.started, this.now(), START_SLACK_MS);
    }
    return null;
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
    const ids = new Set(panes.filter((pane) => isTaskAgent(pane.agent)).map((pane) => pane.pane_id));
    for (const paneId of [...this.panes.keys()]) if (!ids.has(paneId)) this.letGo(paneId);
    for (const kept of [this.failed, this.asked]) for (const paneId of [...kept.keys()]) if (!ids.has(paneId)) kept.delete(paneId);
    await Promise.all(panes.map((pane) => this.track(pane, true)));
  }

  async track(reported: HerdrPane, spaced = false): Promise<void> {
    const agent = reported.agent;
    if (!isTaskAgent(agent)) return;
    const known = this.panes.get(reported.pane_id);
    // herdr naming no session for a grok pane names no other one: the session known for it stands, and
    // the pane is asked for by that one (as herdr reports it, with no id, it is never found)
    const pane = agent === "grok" && reported.agent_session == null && known?.agent === agent ? { ...reported, agent_session: known.pane.agent_session } : reported;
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
    this.resolving.set(pane.pane_id, { agent, session });
    const lifetime = this.lifetimes.get(pane.pane_id);
    let found: { path: string; started: number | null; owner: string | null; runs?: string } | null;
    try { found = await this.deps.resolve({ ...pane, agent }); } catch { found = null; } finally { this.resolving.delete(pane.pane_id); }
    const asked = this.asked.get(pane.pane_id);
    this.asked.delete(pane.pane_id);
    if (this.lifetimes.get(pane.pane_id) !== lifetime) return;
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
    if (current !== undefined && current.agent === agent && current.path === found.path && current.owner === found.owner && current.runs === found.runs) {
      current.resolvedAt = this.now();
      current.pane = { ...pane, agent };
      current.started = found.started ?? current.started;
      return;
    }
    if (current !== undefined) this.deps.onReset(pane.pane_id);
    this.panes.set(pane.pane_id, { pane: { ...pane, agent }, agent, ...found, resolvedAt: this.now(), ino: -1, offset: 0, decoder: new StringDecoder("utf8"), partial: "", tasks: new Map(), promptAt: null, told: null, running: 0 });
    this.poll(pane.pane_id);
  }

  poll(only?: string): void {
    for (const [paneId, tracked] of this.panes) {
      if (only !== undefined && paneId !== only) continue;
      readOn(tracked, this.now());
      const count = taskCount(tracked, tracked.started, this.now(), tracked.agent === "grok" ? 0 : START_SLACK_MS);
      // a timer is held past the hold's limit only while its process lasts: no event tells that of a pane at rest.
      // Nor does any bring the lookup after one that failed, which keeps what the pane holds or lets it go
      // a lookup in flight answers for the pane already, and may be for the agent a newer snapshot names
      if ((!count.capped || this.failed.has(paneId)) && this.now() - tracked.resolvedAt >= RESOLVE_MS && !this.resolving.has(paneId)) void this.track(tracked.pane).catch(() => undefined);
      const told = `${count.running}:${count.turnRunning}:${count.promptAt}:${count.capped}`;
      if (told === tracked.told) continue;
      const baseline = tracked.told === null;
      tracked.told = told;
      tracked.running = count.running;
      this.deps.onChange(paneId, count, baseline);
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
    if (tracked !== undefined && tracked.told !== null) this.deps.onChange(paneId, { running: 0, turnRunning: 0, promptAt: null, capped: true }, true);
  }
}
