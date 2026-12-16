import { isAgentBusy, moreUrgentStatus, type KnownStatus } from "./agent-status.ts";
import type { AgentStatus, CoreStatusTime, HerdrPane, PlanSummary, ServerMessage, SessionSnapshot } from "./protocol.ts";

export type PaneStatusMessage = Extract<ServerMessage, { type: "pane-status" }>;

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Known fields on both snapshots and deltas. Deltas also use null to clear a plan or context. */
export function validStatusDetails(row: Record<string, unknown>): boolean {
  const { finish_id, changed_at, replied_at, background_tasks, background_wait, turn_failed, core_status_time, plan, context } = row;
  return (finish_id === undefined || count(finish_id))
    && (changed_at === undefined || count(changed_at))
    // local patch 25: the time of the agent's last answer, a count like changed_at
    && (replied_at === undefined || count(replied_at))
    && (background_tasks === undefined || count(background_tasks))
    && (background_wait === undefined || typeof background_wait === "boolean")
    && (turn_failed === undefined || typeof turn_failed === "boolean")
    && (core_status_time === undefined || (record(core_status_time) && typeof core_status_time.state === "string" && count(core_status_time.status_ms)))
    && (plan == null || (record(plan) && count(plan.done) && count(plan.total) && (plan.current === null || typeof plan.current === "string")))
    && (context == null || (record(context) && count(context.used) && (context.window === null || count(context.window))));
}

/** Older bridges omit the epoch and counter. Future status words must survive the wire. */
export function isPaneStatusMessage(value: unknown): value is PaneStatusMessage {
  return record(value) && value.type === "pane-status"
    && typeof value.pane_id === "string" && value.pane_id.trim() !== ""
    && typeof value.agent_status === "string" && value.agent_status.trim() !== ""
    && (value.finish_epoch === undefined || typeof value.finish_epoch === "string")
    && validStatusDetails(value);
}

const samePlan = (a: PlanSummary | undefined, b: PlanSummary | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.done === b.done && a.total === b.total && a.current === b.current);

/**
 * A question and its clock belong to one uninterrupted report. A status event
 * never carries the question text. A fresh snapshot can supply it again.
 * An in-flight read may have missed both leaving and returning to the same word.
 */
export function paneWithReport(pane: HerdrPane, status: AgentStatus, time?: CoreStatusTime, interrupted = false): HerdrPane {
  const sameWord = pane.agent_status === status;
  const sameTime = !time || (time.state === pane.core_status_time?.state && time.status_ms === pane.core_status_time.status_ms);
  if (!interrupted && sameWord && sameTime) return pane;
  const next = { ...pane, agent_status: status };
  if (time) next.core_status_time = time; else delete next.core_status_time;
  if (interrupted || !sameWord || pane.core_status_time) {
    delete next.agent_kind;
    delete next.agent_message;
    if (interrupted || !isAgentBusy(status) || !isAgentBusy(pane.agent_status)) delete next.agent_progress;
    if (status === "working" && pane.copilot_processing === false) delete next.copilot_processing;
  }
  return next;
}

/**
 * One patch rule for the host's machine cache and every browser feed.
 * Each frame replaces the flags and finish counter. Counts, plans and context
 * are deltas, cleared by zero or null. A status change retires the previous
 * report's clock and question. A frame carrying only metadata keeps them.
 */
export function paneAfterStatus(pane: HerdrPane, message: PaneStatusMessage): HerdrPane {
  const { agent_status: status, background_tasks, plan, context, finish_id } = message;
  const report = paneWithReport(pane, status, message.core_status_time);
  const tasks = background_tasks === undefined ? pane.background_tasks : background_tasks > 0 ? background_tasks : undefined;
  const progress = plan === undefined ? pane.plan : plan ?? undefined;
  const filled = context === undefined ? pane.context : context ?? undefined;
  const changed = message.changed_at ?? pane.changed_at;
  // local patch 25: likewise the time of its last answer
  const replied = message.replied_at ?? pane.replied_at;
  const waiting = message.background_wait === true;
  const failed = message.turn_failed === true;
  if (report === pane && pane.changed_at === changed && pane.replied_at === replied && pane.finish_id === finish_id && pane.background_tasks === tasks
    && (pane.background_wait === true) === waiting && (pane.turn_failed === true) === failed && samePlan(pane.plan, progress)
    && pane.context?.used === filled?.used && pane.context?.window === filled?.window) return pane;

  const next = report === pane ? { ...pane } : report;
  if (changed !== undefined) next.changed_at = changed;
  if (replied !== undefined) next.replied_at = replied;
  if (finish_id !== undefined) next.finish_id = finish_id; else delete next.finish_id;
  if (tasks !== undefined) next.background_tasks = tasks; else delete next.background_tasks;
  if (progress) next.plan = progress; else delete next.plan;
  if (filled) next.context = filled; else delete next.context;
  if (waiting) next.background_wait = true; else delete next.background_wait;
  if (failed) next.turn_failed = true; else delete next.turn_failed;
  return next;
}

/** Preserve unchanged rows and arrays so a status tick need not redraw the layout. */
function withStatuses<T extends { agent_status: AgentStatus }>(rows: T[], statusOf: (row: T) => AgentStatus | undefined): T[] {
  let result = rows;
  rows?.forEach((row, index) => {
    const status = statusOf(row);
    if (status === undefined || row.agent_status === status) return;
    if (result === rows) result = rows.slice();
    result[index] = { ...row, agent_status: status };
  });
  return result;
}

/**
 * Pane statuses are authoritative after the host's projections. Keep the wire
 * rows in step without changing agent identity, activity counters or ordering.
 * A partial legacy roster may have no groups or agent rows for some panes.
 * A single event only needs its own groups.
 */
export function alignStatusRows(snapshot: SessionSnapshot, only?: HerdrPane): SessionSnapshot {
  const statuses = new Map<string, AgentStatus>();
  const tabs = new Map<string, KnownStatus>();
  const workspaces = new Map<string, KnownStatus>();
  for (const pane of snapshot.panes) {
    if (!only || pane === only) statuses.set(pane.pane_id, pane.agent_status);
    if (!only || pane.tab_id === only.tab_id) tabs.set(pane.tab_id, moreUrgentStatus(tabs.get(pane.tab_id), pane.agent_status));
    if (!only || pane.workspace_id === only.workspace_id) workspaces.set(pane.workspace_id, moreUrgentStatus(workspaces.get(pane.workspace_id), pane.agent_status));
  }
  const agents = withStatuses(snapshot.agents, row => statuses.get(row.pane_id));
  const tabRows = withStatuses(snapshot.tabs, row => tabs.get(row.tab_id));
  const workspaceRows = withStatuses(snapshot.workspaces, row => workspaces.get(row.workspace_id));
  return agents === snapshot.agents && tabRows === snapshot.tabs && workspaceRows === snapshot.workspaces
    ? snapshot : { ...snapshot, agents, tabs: tabRows, workspaces: workspaceRows };
}

/** A lower counter in the same bridge epoch predates an observed finish.
 * Equal counters say nothing about the order of work and questions. */
function earlierFinish(epoch: string | undefined, counter: number | undefined, message: PaneStatusMessage): boolean {
  return epoch !== undefined && message.finish_epoch === epoch && message.finish_id !== undefined
    && counter !== undefined && message.finish_id < counter;
}

/** Check before notifying observers as well as before patching a cache. */
export function predatesFinish(snapshot: SessionSnapshot | null, message: PaneStatusMessage): boolean {
  if (!snapshot || snapshot.finish_epoch === undefined || message.finish_epoch !== snapshot.finish_epoch || message.finish_id === undefined) return false;
  return earlierFinish(snapshot.finish_epoch, snapshot.panes.find(pane => pane.pane_id === message.pane_id)?.finish_id, message);
}

/** For live consumers that act before a new snapshot is rendered or read.
 * Track only listed panes, so an unknown id cannot retire the roster's epoch
 * or grow the map indefinitely. Rebuild on a complete snapshot. */
export class PaneFinishCounters {
  private readonly counters: Map<string, number | undefined>;
  private epoch: string | undefined;

  constructor(snapshot: SessionSnapshot | null) {
    this.epoch = snapshot?.finish_epoch;
    this.counters = new Map(snapshot?.panes.map(pane => [pane.pane_id, pane.finish_id]));
  }

  accept(message: PaneStatusMessage): boolean {
    const id = message.pane_id;
    if (!this.counters.has(id)) return true;
    if (earlierFinish(this.epoch, this.counters.get(id), message)) return false;
    if (this.epoch !== message.finish_epoch) {
      this.epoch = message.finish_epoch;
      for (const key of this.counters.keys()) this.counters.set(key, undefined);
    }
    this.counters.set(id, message.finish_id);
    return true;
  }
}

/**
 * Preserve event order within a paint, including explicit clears and epoch
 * changes. Build the pane index once per batch and recalculate summaries once.
 */
export function snapshotAfterStatuses(snapshot: SessionSnapshot, messages: readonly PaneStatusMessage[]): SessionSnapshot {
  let epoch = snapshot.finish_epoch;
  let panes = snapshot.panes;
  const positions = messages.length > 1 ? new Map(panes.map((pane, index) => [pane.pane_id, index])) : null;
  let changedPane: HerdrPane | undefined;
  for (const message of messages) {
    const index = positions ? positions.get(message.pane_id) : panes.findIndex(pane => pane.pane_id === message.pane_id);
    if (index === undefined || index < 0) continue;
    const pane = panes[index]!;
    const epochChanged = epoch !== message.finish_epoch;
    if (earlierFinish(epoch, pane.finish_id, message)) continue;
    const next = paneAfterStatus(pane, message);
    if (next === pane && !epochChanged) continue;
    if (panes === snapshot.panes) panes = panes.slice();
    if (epochChanged) {
      epoch = message.finish_epoch;
      panes.forEach((other, i) => {
        if (i === index || other.finish_id === undefined) return;
        const { finish_id: _finish, ...rest } = other;
        panes[i] = rest;
      });
    }
    panes[index] = next;
    if (next.agent_status !== pane.agent_status) changedPane = next;
  }
  if (panes === snapshot.panes) return snapshot;
  const updated = { ...snapshot, finish_epoch: epoch, panes };
  return changedPane ? alignStatusRows(updated, messages.length === 1 ? changedPane : undefined) : updated;
}

export function snapshotAfterStatus(snapshot: SessionSnapshot, message: PaneStatusMessage): SessionSnapshot {
  return snapshotAfterStatuses(snapshot, [message]);
}
