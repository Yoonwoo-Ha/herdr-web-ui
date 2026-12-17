import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";

/**
 * One clock for every read of herdr's agent report for a pane (apps/host/core/pi-target.ts reportHolds orders reads by it):
 * when this process asked, and when herdr's answer arrived.
 */
let clock = 0;
export const reportClock = (): number => ++clock;

const answered = new WeakMap<object, number>();

/**
 * Marks when herdr's snapshot answer arrived on each report in it. Status processing after that answer (discovery, labels)
 * can take long, and the panes it projects keep the same report objects: a report counts from herdr's answer, not from
 * when its projection resolved. Each answer brings its own report objects; one passed on again keeps its first mark.
 */
export function noteReportsAnswered(snapshot: SessionSnapshot): SessionSnapshot {
  const at = reportClock();
  for (const pane of snapshot.panes) if (pane.agent_session && !answered.has(pane.agent_session)) answered.set(pane.agent_session, at);
  return snapshot;
}

export const reportAnsweredAt = (report: object): number | undefined => answered.get(report);
