import type { Machine } from "../../shared/machines.ts";
import type { AgentStatus, CoreStatusTime, HerdrPane, PaneContext, PlanSummary, ServerMessage, SessionSnapshot } from "../../shared/protocol.ts";

/** Time the PC already waited for herdr, as told by both the roster and the terminal socket. */
export function snapshotTimeoutMs(error: string | null | undefined): number {
  return Number(/^herdr session\.snapshot timed out after (\d+)ms$/.exec(error ?? "")?.[1] ?? 0);
}

const samePlan = (a: PlanSummary | undefined, b: PlanSummary | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.done === b.done && a.total === b.total && a.current === b.current);

export function applyPaneStatus(snapshot: SessionSnapshot, paneId: string, status: AgentStatus, background?: number, waiting = false, plan?: PlanSummary | null, finishId?: number, finishEpoch?: string, context?: PaneContext | null, changedAt?: number, fapWorking?: true, coreTime?: CoreStatusTime, failed = false): SessionSnapshot {
  const epochChanged = snapshot.finish_epoch !== finishEpoch;
  let paneChanged = epochChanged;
  const panes = snapshot.panes.map((pane: HerdrPane) => {
    if (pane.pane_id !== paneId) {
      if (!epochChanged) return pane;
      const { finish_id: _finish, fap_working: _hint, ...rest } = pane;
      return rest;
    }
    const tasks = background === undefined ? pane.background_tasks : background > 0 ? background : undefined;
    const progress = plan === undefined ? pane.plan : plan ?? undefined;
    const filled = context === undefined ? pane.context : context ?? undefined;
    // a frame without a time keeps the pane's: only a frame that changes the status names one
    const changed = changedAt ?? pane.changed_at;
    const time = coreTime ?? (pane.agent_status === status ? pane.core_status_time : undefined);
    if (pane.fap_working === fapWorking && pane.agent_status === status && pane.changed_at === changed && pane.core_status_time?.state === time?.state && pane.core_status_time?.status_ms === time?.status_ms && pane.finish_id === finishId && pane.background_tasks === tasks && (pane.background_wait === true) === waiting && (pane.turn_failed === true) === failed && samePlan(pane.plan, progress) && pane.context?.used === filled?.used && pane.context?.window === filled?.window) return pane;
    paneChanged = true;
    const { background_tasks: _before, background_wait: _waited, turn_failed: _failed, plan: _plan, context: _context, finish_id: _finish, copilot_processing: processing, fap_working: _hint, core_status_time: _time, ...rest } = pane;
    const started = status === "working" && pane.agent_status !== "working";
    const sample = started && processing === false ? undefined : processing;
    return { ...rest, agent_status: status, ...(time ? { core_status_time: time } : {}), ...(fapWorking && { fap_working: fapWorking }), ...(changed === undefined ? {} : { changed_at: changed }), ...(sample === undefined ? {} : { copilot_processing: sample }), ...(finishId === undefined ? {} : { finish_id: finishId }), ...(tasks === undefined ? {} : { background_tasks: tasks }), ...(waiting ? { background_wait: true as const } : {}), ...(failed ? { turn_failed: true as const } : {}), ...(progress === undefined ? {} : { plan: progress }), ...(filled === undefined ? {} : { context: filled }) };
  });
  if (!paneChanged) return snapshot;
  const agents = snapshot.agents.map((agent) =>
    agent.pane_id === paneId && agent.agent_status !== status ? { ...agent, agent_status: status } : agent,
  );
  return { ...snapshot, finish_epoch: finishEpoch, panes, agents };
}

/** A PC's row with one pane-status message applied to its snapshot; the same row when it changes nothing. */
export function machineWithPaneStatus(machine: Machine, message: Extract<ServerMessage, { type: "pane-status" }>): Machine {
  if (!machine.snapshot) return machine;
  const snapshot = applyPaneStatus(machine.snapshot, message.pane_id, message.agent_status, message.background_tasks, message.background_wait === true, message.plan, message.finish_id, message.finish_epoch, message.context, message.changed_at, message.fap_working, message.core_status_time, message.turn_failed === true);
  return snapshot === machine.snapshot ? machine : { ...machine, snapshot };
}
