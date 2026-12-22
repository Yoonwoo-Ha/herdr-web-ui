import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import { alignStatusRows } from "../../../packages/protocol/pane-status.ts";
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { finishHerdrIdentity } from "./finishes.ts";
import { CompletionFile, type FinishSource } from "./completion-file.ts";
import type { OmoRest } from "../agents/common/line-status.ts";

type Projection = (snapshot: SessionSnapshot) => SessionSnapshot;
type StatusChanges = Map<string, AgentStatus | null>;

interface RosterAnswer {
  order: number;
  snapshot: SessionSnapshot;
  /** Recheck the occupant at delivery time, using the winning request's clock. */
  reconcile?: Projection | undefined;
  display?: SessionSnapshot | undefined;
}

interface PendingRead {
  changes: StatusChanges;
  /** Only retained while an older request is still outstanding. */
  replacement?: RosterAnswer;
}

interface RosterRequest {
  load: () => Promise<SessionSnapshot>;
  current?: (() => boolean) | undefined;
  reconcile?: Projection | undefined;
  /** A collector reads raw data. Only a client or delivery read settles turns. */
  project?: Projection | undefined;
  /** Optional display names must leave the underlying worker identity intact. */
  label?: ((snapshot: SessionSnapshot) => Promise<SessionSnapshot>) | undefined;
}

/**
 * herdr reports `done` for an agent that went back to idle while its pane was not being
 * looked at (not focused), and `idle` once it is. It follows the agent it saw working, so
 * an agent recognised from its screen and processes rather than an integration can
 * finish as plain `idle`: an omo pane reads `pi/working`, then `claude/unknown` while
 * omo's claude child runs, then `claude/idle` (live-traced with omo 5.0), and the
 * working agent herdr knew never finished. The sidebar said READY, and no alert came.
 *
 * herdr's focus is also no sign that anyone saw a finish. It is the pane its terminal
 * last had in front, and it stays there while the user works from a browser or a phone,
 * which never move it: an agent finishing in that pane finished as plain `idle`, READY
 * and no alert, whoever was looking.
 *
 * And the `unknown` in between, while another agent is there, is reported as `working`
 * (omo's whole turn read `claude/unknown` after `pi/working`, and the sidebar showed no RUN).
 *
 * The agent that worked reading `unknown` itself is a finish, not more work: Codex, which
 * herdr follows through its integration, reads `codex/working` for a turn and then
 * `codex/unknown` at rest (live, herdr 0.9.3). Reported as working, every Codex pane that
 * ever worked read RUN for good, and no done alert came.
 *
 * herdr keeps its own `done` across a restart of this server; what is kept here was lost
 * with it, and every omo or gjc pane that had finished read READY again after an update.
 * So the finished panes are kept in a file too, for the herdr they were seen in: a herdr
 * started anew reuses pane ids for other panes, and its socket is then another file. The
 * panes still working are not: what became of them while this server was down (finished,
 * and seen at herdr's terminal?) is unknown, and a DONE nobody needs is an alert too.
 */

export class CompletionTracker {
  private readonly worked = new Map<string, string | null>();
  private readonly finished: Map<string, string | null>;
  private readonly file: CompletionFile | null;
  ownerOf?: (id: string) => FinishSource | undefined;
  /** Each uninterrupted failure gets one token, even when the same pane ID is reused. */
  private readonly failedRest = new Map<string, number>();
  private nextFailure = 0;
  /** An older read cannot introduce a pane absent from a newer complete roster. */
  private latestRoster = 0;
  private readonly reported = new Map<string, AgentStatus>();
  private readonly pending = new Map<number, PendingRead>();
  private order = 0;

  /**
   * `reportedOnly` (herdr-core): a status is the program's own report (OSC 7501) or one its own session files give (OmO, GJC,
   * a resting Claude), never a guess from the screen.
   */
  constructor(file: string | null = null, herdr: () => string | null = finishHerdrIdentity, private readonly reportedOnly: () => boolean = () => false) {
    this.file = file === null ? null : new CompletionFile(file, herdr);
    this.finished = this.file?.load() ?? new Map();
  }

  restoredChange(pane: HerdrPane): "terminal" | "session" | null {
    return this.finished.has(pane.pane_id) ? this.file?.changed(pane) ?? null : null;
  }

  observe(paneId: string, status: AgentStatus, agent: string | null = null, rest?: OmoRest): AgentStatus {
    if (status === "idle" && (rest === "failed" || rest === "failed-before")) {
      this.worked.delete(paneId);
      if (rest === "failed") this.finished.delete(paneId);
    }
    if (status === "idle" && rest === "answered" && this.failedRest.has(paneId)) this.worked.set(paneId, agent);
    const reported = this.settle(paneId, status, agent);
    if (status === "idle" && (rest === "failed" || rest === "failed-before")) {
      if (!this.failedRest.has(paneId)) this.failedRest.set(paneId, ++this.nextFailure);
    } else if (rest === "answered") this.failedRest.delete(paneId);
    this.record(paneId, reported, ++this.order);
    this.save();
    return reported;
  }

  /** Whether the pane rests on a turn that ended in a failure: until it works, asks, answers or goes. */
  failed(paneId: string): boolean {
    return this.failedRest.has(paneId);
  }

  /** Which failed rest the pane is in (another number once one ended in work, a question or a finish), or `undefined`. */
  failure(paneId: string): number | undefined {
    return this.failedRest.get(paneId);
  }

  seen(paneId: string): boolean {
    const changed = this.finished.delete(paneId);
    const current = this.reported.get(paneId);
    if (changed || current !== undefined) this.record(paneId, changed ? "idle" : current!, ++this.order);
    if (changed) this.save();
    return changed;
  }

  adopt(paneId: string, agent: string, from: readonly string[]): void {
    let kept = false;
    for (const state of [this.finished, this.worked]) {
      if (!state.has(paneId)) continue;
      const was = state.get(paneId) ?? null;
      if (was === null || was === agent || from.includes(was)) { state.set(paneId, agent); kept = true; }
      else state.delete(paneId);
    }
    if (!kept) {
      this.reported.delete(paneId);
      for (const { changes } of this.pending.values()) changes.delete(paneId);
    }
    this.save();
  }

  /**
   * Between two statuses at rest it is news only while the pane is shown as working (`unknown`
   * under another agent's name reads as work going on): herdr reads a finish nobody saw
   * as `done` in one place and `idle` in another, and that difference must not undo a DONE.
   */
  replayed(paneId: string, status: AgentStatus, before: { before: AgentStatus; agent: string | null }): boolean {
    const shown = this.reported.get(paneId);
    const unseenWork = isAgentBusy(before.before) && !isAgentBusy(status) && !this.worked.has(paneId) && !this.finished.has(paneId) && (shown === undefined || !isAgentBusy(shown));
    if (shown === undefined || unseenWork) {
      this.observe(paneId, before.before, before.agent);
      return true;
    }
    if (this.reportedOnly() && status !== shown) return true;
    return isAgentBusy(shown) || isAgentBusy(status) || isAgentBusy(before.before);
  }

  resync(panes: readonly { pane_id: string; agent_status: AgentStatus; agent?: string | null }[], newer: ReadonlySet<string>): void {
    const order = ++this.order;
    this.latestRoster = order;
    const live = new Set(panes.map((pane) => pane.pane_id));
    for (const pane of panes) {
      if (newer.has(pane.pane_id)) continue;
      const agent = pane.agent ?? null;
      if ((isAgentAtRest(pane.agent_status) || pane.agent_status === "unknown") && this.worked.has(pane.pane_id)) {
        const worker = this.worked.get(pane.pane_id);
        this.worked.delete(pane.pane_id);
        if (agent !== null && (!this.reportedOnly() || (pane.agent_status === "idle" && worker === agent))) this.finished.set(pane.pane_id, agent);
      }
      this.record(pane.pane_id, this.settle(pane.pane_id, pane.agent_status, agent), order);
    }
    for (const paneId of new Set([...this.worked.keys(), ...this.finished.keys(), ...this.reported.keys()])) {
      if (!live.has(paneId) && !newer.has(paneId)) this.drop(paneId, order);
    }
    this.save();
  }

  current(paneId: string): AgentStatus | undefined {
    return this.reported.get(paneId);
  }

  reset(): void {
    for (const history of [this.worked, this.finished, this.reported, this.failedRest, this.pending]) history.clear();
    this.file?.reset();
  }

  readSnapshot(load: RosterRequest["load"], label?: RosterRequest["label"], current?: RosterRequest["current"]): Promise<SessionSnapshot> {
    return this.readRoster({ load, label, current, project: snapshot => snapshot });
  }

  /**
   * One order for collector and client requests. A newer completed read
   * replaces both the roster and its event baseline. A later event can still
   * correct the status or revoke the selection in that replacement.
   */
  async readRoster({ load, current, reconcile, project, label }: RosterRequest): Promise<SessionSnapshot> {
    const order = ++this.order;
    const pending: PendingRead = { changes: new Map() };
    this.pending.set(order, pending);
    try {
      const snapshot = await load();
      const display = label ? await label(snapshot) : undefined;
      if (current?.() === false || !this.pending.has(order)) return display ?? snapshot;
      const answer = pending.replacement ?? { order, snapshot, display, reconcile };
      if (!pending.replacement) this.supersede(answer, pending.changes);
      const raw = answer.reconcile?.(answer.snapshot) ?? answer.snapshot;
      return project ? this.project(project(raw), pending.changes, answer.order, answer.display) : raw;
    }
    finally { this.pending.delete(order); }
  }

  present(snapshot: SessionSnapshot): SessionSnapshot {
    const order = ++this.order;
    const changes: StatusChanges = new Map();
    this.supersede({ order, snapshot }, changes);
    return this.project(snapshot, changes, order);
  }

  private supersede(answer: RosterAnswer, changes: StatusChanges): void {
    for (const [asked, earlier] of this.pending) if (asked < answer.order) {
      earlier.replacement = answer;
      earlier.changes = new Map(changes);
    }
  }

  private project(snapshot: SessionSnapshot, newer: StatusChanges, order: number, display = snapshot): SessionSnapshot {
    const superseded = order < this.latestRoster;
    const statuses = new Map<string, AgentStatus>();
    const ended = new Set<string>();
    for (const pane of snapshot.panes) {
      const later = newer.get(pane.pane_id);
      if (later === null || (superseded && later === undefined)) {
        ended.add(pane.pane_id);
        continue;
      }
      const status = later ?? this.settle(pane.pane_id, pane.agent_status, pane.agent ?? null);
      if (later === undefined) this.record(pane.pane_id, status, order);
      if (status !== pane.agent_status) statuses.set(pane.pane_id, status);
    }
    if (!superseded) {
      this.latestRoster = order;
      const live = new Set(snapshot.panes.map((pane) => pane.pane_id));
      for (const pane of new Set([...this.worked.keys(), ...this.finished.keys(), ...this.reported.keys()])) {
        if (!live.has(pane) && !newer.has(pane)) this.drop(pane, order);
      }
      this.save();
    }
    return alignStatusRows(statuses.size === 0 && ended.size === 0 ? display : {
      ...display,
      panes: display.panes.filter((pane) => !ended.has(pane.pane_id)).map((pane) => statuses.has(pane.pane_id) ? { ...pane, agent_status: statuses.get(pane.pane_id)! } : pane),
      agents: ended.size === 0 ? display.agents : display.agents.filter((agent) => !ended.has(agent.pane_id)),
    });
  }

  /**
   * A verified selection changed in place. Keep the pane in the read that learned it. `working`: the newest word on the
   * pane says it works, so this turn is the new selection's and its end is a finish.
   */
  newSession(paneId: string, working = false): void {
    this.finished.delete(paneId);
    this.failedRest.delete(paneId);
    if (!working) {
      this.worked.delete(paneId);
      this.reported.delete(paneId);
      // An event received before the handoff was attributed to the previous
      // occupant. Let each pending read project the new pane's own observation.
      // A close remains conclusive, and changes for other panes still apply.
      for (const { changes } of this.pending.values()) {
        if (changes.get(paneId) !== null) changes.delete(paneId);
      }
    }
    this.save();
  }

  /** A move keeps the turn and failure. Return a destination's newer
   * observation so that the other turn trackers honor the same decision. */
  moved(from: string, to: string): AgentStatus | undefined {
    const destination = this.reported.get(to);
    if (from === to) return destination;
    const order = ++this.order;
    if (destination === undefined) {
      for (const states of [this.worked, this.finished]) {
        if (states.has(from)) states.set(to, states.get(from) ?? null);
      }
      const failure = this.failedRest.get(from);
      if (failure !== undefined) this.failedRest.set(to, failure);
      const status = this.reported.get(from);
      if (status !== undefined) this.record(to, status, order);
    }
    this.drop(from, order);
    this.save();
    return destination;
  }

  forget(paneId: string): void {
    this.drop(paneId, ++this.order);
    this.save();
  }

  private drop(paneId: string, order: number): void {
    this.worked.delete(paneId);
    this.failedRest.delete(paneId);
    this.finished.delete(paneId);
    this.record(paneId, null, order);
  }

  private record(paneId: string, status: AgentStatus | null, order: number): void {
    if (status === null) this.reported.delete(paneId);
    else this.reported.set(paneId, status);
    for (const [requested, { changes }] of this.pending) if (requested < order) changes.set(paneId, status);
  }

  private save(): void {
    this.file?.save(this.finished, this.ownerOf);
  }

  private settle(paneId: string, status: AgentStatus, agent: string | null): AgentStatus {
    if (this.finished.has(paneId)) {
      const finishedAgent = this.finished.get(paneId);
      if (agent === null || (finishedAgent === null ? status !== "idle" : finishedAgent !== agent)) this.finished.delete(paneId);
    }
    switch (status) {
      case "working":
      case "blocked":
        if (status === "blocked" && this.reportedOnly()) this.worked.delete(paneId);
        else this.worked.set(paneId, agent);
        this.finished.delete(paneId);
        this.failedRest.delete(paneId);
        return status;
      case "done":
        this.failedRest.delete(paneId);
        this.worked.delete(paneId);
        this.finished.delete(paneId);
        return status;
      case "idle":
        // A shell left behind by a named worker cannot finish that worker's turn.
        if (agent === null && this.worked.get(paneId) != null) this.worked.delete(paneId);
        if (this.reportedOnly() && (agent === null || this.worked.get(paneId) !== agent)) this.worked.delete(paneId);
        if (this.worked.delete(paneId)) this.finished.set(paneId, agent);
        return this.finished.has(paneId) ? "done" : status;
      case "unknown":
        if (this.reportedOnly()) {
          this.worked.delete(paneId);
          this.finished.delete(paneId);
          return status;
        }
        if (this.worked.has(paneId)) {
          if (agent === null) {
            this.worked.delete(paneId);
            return status;
          }
          if (this.worked.get(paneId) !== agent) return "working";
          this.worked.delete(paneId);
          this.finished.set(paneId, agent);
        }
        return this.finished.has(paneId) && agent !== null ? "done" : status;
      default:
        // Future wire values pass through. Only the literal legacy "unknown"
        // carries the special end-of-work meaning described above.
        this.worked.delete(paneId);
        this.finished.delete(paneId);
        return status;
    }
  }
}
