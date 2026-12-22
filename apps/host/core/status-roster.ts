import { paneWithReport } from "../../../packages/protocol/pane-status.ts";
import type { AgentStatus, CoreStatusTime, HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { continuedStatusSession, differentStatusSession } from "../../../packages/protocol/agent-status.ts";

interface Report {
  status: AgentStatus;
  time: CoreStatusTime | undefined;
}

interface StatusEvent {
  agent: string | null;
  since: number;
  read: number;
  /** Most recent change of word, even when it changed back during a read. */
  changed: number;
  report: Report | undefined;
}

interface Occupant {
  agent: string | null;
  /** Keep the old terminal identity through a move without scanning its old screen. */
  terminal: string | undefined;
  session: HerdrPane["agent_session"];
  /** The latest event or snapshot and the latest actual change of occupant. */
  read: number;
  changed: number;
  generation: number;
  event?: StatusEvent;
}

export type OccupantChange = "agent" | "session" | "terminal" | "absent";

/** A status event names the new program, but supplies none of its predecessor's
 * report details. The event's actual status is applied by the completion tracker. */
function afterHandoff<T extends HerdrPane>(row: T, agent: string | null): T {
  const next = { ...row, agent, agent_session: null, display_agent: null, agent_status: "unknown" };
  for (const field of [
    "agent_kind", "agent_message", "agent_progress", "core_status_time", "copilot_processing",
    "background_wait", "background_tasks", "turn_failed", "plan", "context", "tokens", "state_labels",
  ] as const) delete next[field];
  return next;
}

/**
 * The roster and status subscription share one clock. An event can supersede
 * one pane while a read is out. A newer complete roster supersedes the whole
 * read, including panes omitted from it. Only an explicit change of occupant
 * invalidates a screen read. Missing session reports preserve the last proof.
 */
export class StatusRoster {
  private readonly occupants = new Map<string, Occupant>();
  private readonly panes = new Map<string, HerdrPane>();
  private readonly closed = new Map<string, number>();
  private issued = 0;
  private latest = 0;
  private generation = 0;

  constructor(
    /** `pane`: the row that shows the change, at the status told since its read began, if any */
    private readonly onChange: (id: string, kind: OccupantChange, pane?: HerdrPane) => void,
    private readonly restoredChange: (pane: HerdrPane) => "terminal" | "session" | null,
  ) {}

  reset(): void {
    this.occupants.clear();
    this.panes.clear();
    this.closed.clear();
    this.latest = 0;
  }

  /** Independent of any agent adapter and of wall-clock corrections. */
  beginRead(): number { return ++this.issued; }
  get known(): boolean { return this.latest > 0; }
  agent(id: string) { return this.occupants.get(id)?.agent; }
  session(id: string) { return this.occupants.get(id)?.session; }
  lastEvent(id: string) { return this.occupants.get(id)?.event; }
  lifetime(id: string) { return this.occupants.get(id)?.generation ?? 0; }
  pane(id: string) { return this.panes.get(id); }
  /** Stable evidence for a saved finish, including a temporarily omitted session. */
  finishOwner(id: string) {
    const current = this.occupants.get(id);
    return current?.terminal
      ? { terminal_id: current.terminal, agent: current.agent, agent_session: current.session ?? null }
      : undefined;
  }
  all() { return [...this.panes.values()]; }

  current(read: number, id?: string): boolean {
    return read >= this.latest && (id === undefined || ((this.closed.get(id) ?? 0) < read && (this.occupants.get(id)?.read ?? 0) <= read));
  }

  /** Events never identify a conversation. If a program changed while a read
   * was out, preserve its terminal but revoke the old selection on both rows. */
  withCurrentOccupants(snapshot: SessionSnapshot, order: number): SessionSnapshot {
    if (order === this.issued) return snapshot;
    const changed = new Map<string, string | null>();
    const reports = new Map<string, StatusEvent>();
    const closed = new Set<string>();
    for (const pane of snapshot.panes) {
      const id = pane.pane_id;
      if ((this.closed.get(id) ?? 0) > order) { closed.add(id); continue; }
      const occupant = this.occupants.get(id);
      if (occupant && occupant.read > order && (occupant.changed > order || (occupant.agent && occupant.agent !== pane.agent))) {
        changed.set(id, occupant.agent);
      }
      const event = occupant?.event;
      if (event?.report && event.read > order && event.agent === (changed.has(id) ? changed.get(id) : pane.agent ?? null)) {
        reports.set(id, event);
      }
    }
    if (!changed.size && !closed.size && !reports.size) return snapshot;
    const update = <T extends HerdrPane>(rows: T[]) => !closed.size && !changed.size ? rows : rows.filter(row => !closed.has(row.pane_id)).map(row =>
      changed.has(row.pane_id) ? afterHandoff(row, changed.get(row.pane_id) ?? null) : row);
    const panes = update(snapshot.panes);
    return { ...snapshot, agents: update(snapshot.agents), panes: !reports.size ? panes : panes.map(pane => {
      const event = reports.get(pane.pane_id);
      return event?.report ? paneWithReport(pane, event.report.status, event.report.time, event.changed > order) : pane;
    }) };
  }

  /** Passive reads can check identity without advancing the clock or clearing state. */
  change(pane: HerdrPane): OccupantChange | null {
    const id = pane.pane_id;
    const before = this.occupants.get(id);
    const terminal = before?.terminal ?? this.panes.get(id)?.terminal_id;
    if (terminal && pane.terminal_id && terminal !== pane.terminal_id) return "terminal";
    const restored = this.restoredChange(pane);
    if (restored) return restored;
    if (!before) return null;
    if (before.agent !== (pane.agent ?? null)) return "agent";
    const reported = pane.agent_session;
    return before.session && reported && reported.agent === pane.agent && differentStatusSession(before.session, reported) ? "session" : null;
  }

  /** A status carries the agent name but no selection. It cannot restore an old selection. */
  event(id: string, agent: string | null, now: number, report?: Report): void {
    const read = this.beginRead();
    const before = this.occupants.get(id);
    const last = this.panes.get(id);
    const previous = before?.agent ?? last?.agent;
    const changed = !!previous && previous !== agent;
    if (changed) {
      this.onChange(id, "agent");
      if (last) this.panes.set(id, afterHandoff(last, agent));
    }
    const prior = before?.event?.agent === agent ? before.event : undefined;
    this.occupants.set(id, {
      agent, read, terminal: before?.terminal ?? last?.terminal_id, session: changed ? null : before?.session,
      generation: changed || !before ? ++this.generation : before.generation,
      changed: changed ? read : before?.changed ?? 0,
      event: {
        agent, since: prior?.since ?? now, read, report,
        changed: prior?.report && prior.report.status !== report?.status ? read : prior?.changed ?? 0,
      },
    });
  }

  /** Retire the old name immediately, even if its last snapshot has yet to return. */
  close(id: string, read = this.beginRead()): void {
    this.panes.delete(id);
    this.occupants.delete(id);
    this.closed.set(id, read);
  }

  /** The terminal survives the move. Wait for a snapshot before scanning its new location. */
  moved(from: string, to: string): void {
    if (from === to) return;
    const read = this.beginRead();
    const before = this.occupants.get(from);
    this.close(from, read);
    if (before && !this.occupants.has(to)) {
      this.occupants.set(to, { ...before, read, changed: read });
    }
  }

  /** Apply a complete roster after local agent discovery, before reading turn evidence. */
  accept(panes: readonly HerdrPane[], read: number): void {
    if (!this.current(read)) return;
    this.latest = read;
    const present = new Set<string>();
    for (const pane of panes) {
      const id = pane.pane_id;
      if ((this.closed.get(id) ?? 0) >= read) continue;
      present.add(id);
      const before = this.occupants.get(id);
      // A later exit wins even if the old snapshot still names the agent.
      if (before && before.changed > read) {
        this.panes.set(id, afterHandoff(pane, before.agent));
        continue;
      }
      const newerEvent = before !== undefined && before.read > read;
      if (newerEvent && before.agent !== (pane.agent ?? null)) {
        // An unnamed event before the first agent was discovered carries no exit evidence.
        this.panes.set(id, pane);
        continue;
      }
      const change = this.change(pane);
      const told = before?.event && before.event.read > read ? before.event.report : undefined;
      if (change) this.onChange(id, change, told ? { ...pane, agent_status: told.status } : pane);
      const reported = pane.agent && pane.agent_session?.agent === pane.agent ? pane.agent_session : undefined;
      // Keep the last selection across a less specific report of the same ID.
      const kept = !change && before?.agent === pane.agent ? before?.session : undefined;
      this.occupants.set(id, {
        agent: pane.agent ?? null,
        terminal: pane.terminal_id || before?.terminal,
        session: continuedStatusSession(kept, reported),
        // A same-program event supersedes the read only for the same visit.
        read: newerEvent && !change ? before.read : read,
        changed: change ? read : before?.changed ?? 0,
        generation: change || !before ? ++this.generation : before.generation,
        ...(!change && before?.event ? { event: before.event } : {}),
      });
      this.panes.set(id, pane);
    }
    for (const [id, before] of this.occupants) {
      if (present.has(id)) continue;
      this.panes.delete(id);
      if (before.read > read) continue;
      this.onChange(id, "absent");
      this.occupants.delete(id);
    }
    for (const [id, closed] of this.closed) if (closed < read) this.closed.delete(id);
  }
}
