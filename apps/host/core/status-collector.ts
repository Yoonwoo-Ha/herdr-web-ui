/**
 * What the status hub gives herdr's status collector (status.ts): its handlers, what the hub does at each event the
 * collector hears (a status, a focus, a baseline or resync of every pane, a pane that ends, closes or moves, a lost
 * holder), and the snapshot it reads. The queue's gate stays the hub's; the handlers ask it through StatusCollectorHub.
 */
import type { AgentStatus, CoreStatusTime, HerdrPane, PaneContext, PlanSummary, ServerMessage, SessionSnapshot, TabInfo } from "../../../packages/protocol/protocol.ts";
import { alertStatus } from "../../../packages/protocol/notify-policy.ts";
import { holdsTaskTurn } from "../../../packages/protocol/task-agents.ts";
import type { BackgroundWait } from "../panes/background-wait.ts";
import type { CardWaits } from "../panes/card-waits.ts";
import type { ClaudeTurnEnds } from "../agents/claude/claude-turn-ends.ts";
import type { CodexTurnEnds } from "../agents/codex/codex-turn-ends.ts";
import type { startStatusCollector } from "../herdr-host/collector.ts";
import type { CompletionTracker } from "../panes/completion.ts";
import type { StatusVerification } from "./status-verification.ts";
import type { SessionManager } from "./session-manager.ts";
import type { Finishes } from "../panes/finishes.ts";
import { openCodeVerificationCheckpoint } from "../panes/opencode-native.ts";
import type { AgentNews, MachineManager } from "../services/machines/machines.ts";
import type { ownStatuses } from "../panes/own-status.ts";
import type { PushService } from "../services/notify/push-payload.ts";
import type { createStatusHub } from "./status.ts";

/** one lost holder reports every terminal it held in one burst: reports this soon after are the same loss, later ones another */
const HOLDER_LOST_QUIET_MS = 5_000;

/**
 * What the collector's handlers read and change of the status hub that binds them. The maps and functions are the
 * hub's own, handed over once; the trackers, `stopped`, the live herdr and the last lost holder's time are read (and the
 * last two written) at each use, as the hub's closure did, since herdr's replacement installs new trackers. The queue's
 * gate stays the hub's: the handlers ask it through `gate`.
 */
export type StatusCollectorHub = {
  readonly onStatus: (paneId: string, read: AgentStatus, agent: string | null, replay?: { before: AgentStatus; agent: string | null; askedAt?: number; }, time?: CoreStatusTime) => void;
  readonly sessions: SessionManager;
  readonly broadcastAll: (message: ServerMessage) => void;
  readonly completions: CompletionTracker;
  readonly paneStatus: (paneId: string, status: AgentStatus, about?: { background_tasks?: number; plan?: PlanSummary | null; context?: PaneContext | null; core_status_time?: CoreStatusTime; }) => ServerMessage;
  readonly alert: (paneId: string, status: AgentStatus) => void;
  readonly waitingOn: (paneId: string) => boolean;
  readonly resting: (paneId: string, agent: string | null | undefined, status: AgentStatus) => AgentStatus;
  readonly push: PushService;
  readonly logPushError: (error: unknown) => void;
  readonly alertRoster: Map<string, string | null>;
  readonly options: Parameters<typeof createStatusHub>[0]["options"];
  readonly machines: MachineManager | null;
  readonly finishes: Finishes;
  readonly paneGone: (paneId: string) => void;
  /** ends the looks at an Agy pane's screen (status.ts hearAgy), and drops its rest */
  readonly forgetAgyLook: (paneId: string) => void;
  readonly codexAlertTurn: Map<string, { prompt: string | null; thread: string | undefined; failed: boolean; afterFailure: boolean; }>;
  readonly toldFailures: Map<string, { agent: "claude" | "codex"; thread?: string; rested: boolean; notified: boolean; }>;
  readonly toldClaudePrompts: Map<string, Set<string>>;
  readonly claudeFailed: Set<string>;
  readonly stoppedOnHook: Map<string, { kind: "claude" | "copilot"; path: string; id: string; size: number; }>;
  readonly hookPrompts: Map<string, (string | null)[]>;
  readonly copilotPrompted: Set<string>;
  readonly droppedPrompts: Map<string, Set<string>>;
  readonly lateClaudeFailure: Map<string, string>;
  readonly claudeFailHeld: Map<string, number | null>;
  readonly paneMoved: ((from: string, to: string) => void) | undefined;
  readonly rawSnapshot: (current?: () => boolean) => Promise<SessionSnapshot>;
  /** the queue's gate, which the hub keeps: its status and baseline readings, and the drain after them */
  readonly gate: { status: (paneId: string, status: AgentStatus) => void; baseline: (paneId: string, status: AgentStatus, askedAt: number) => void; drain: (paneId: string) => void };
  readonly waits: BackgroundWait;
  readonly cards: CardWaits;
  readonly ownStatus: ReturnType<typeof ownStatuses>;
  readonly verification: StatusVerification;
  readonly bridgeAgents: AgentNews;
  readonly codex: CodexTurnEnds;
  readonly claudeEnds: ClaudeTurnEnds;
  readonly stopped: boolean;
  holderLostAt: number;
};

export function statusCollectorArgs(hub: StatusCollectorHub): Parameters<typeof startStatusCollector> {
  const { onStatus, sessions, broadcastAll, completions, paneStatus, alert, waitingOn, resting, push, logPushError, alertRoster, options, machines, finishes, paneGone, codexAlertTurn, toldFailures, toldClaudePrompts, claudeFailed, stoppedOnHook, hookPrompts, copilotPrompted, droppedPrompts, lateClaudeFailure, claudeFailHeld, paneMoved, rawSnapshot, gate } = hub;
  const { lifetime, startup, herdrLive } = sessions;
  return [{
    onStatus, herdrLive,
    onFocus: (paneId, passing) => {
      lifetime.observe();
      broadcastAll({ type: "session-changed" });
      if (passing) return;
      broadcastAll({ type: "pane-focused", pane_id: paneId });
      if (!completions.seen(paneId)) return;
      gate.status(paneId, "idle"); gate.drain(paneId);
      broadcastAll(paneStatus(paneId, "idle"));
      alert(paneId, alertStatus("idle", waitingOn(paneId)));
    },
    onBaseline: (panes, newer = new Set(), askedAt = Date.now(), created = new Map(), tabs: readonly TabInfo[] = []) => {
      // A roster may already show a terminal under its new pane ID while its move event is in transit.
      const roster = new Map<string, string | null>();
      for (const pane of panes) {
        if (pane.terminal_id) roster.set(pane.terminal_id, roster.has(pane.terminal_id) ? null : pane.pane_id);
      }
      const projected = panes.map((pane) => ({ ...pane, agent_status: resting(pane.pane_id, pane.agent, pane.agent_status) }));
      for (const pane of projected) if (pane.agent === "claude" || pane.agent === "opencode" || holdsTaskTurn(pane.agent)) hub.waits.seed(pane.pane_id, pane.agent_status);
      const reported = projected.map((pane) => ({ ...pane, agent_status: alertStatus(pane.agent_status, waitingOn(pane.pane_id)) }));
      const reportedByPane = new Map(reported.map((pane) => [pane.pane_id, pane.agent_status]));
      const alerted = reported.map((pane) => ({ ...pane, agent_status: hub.cards.status(pane.pane_id, pane.agent_status) }));
      // web push alone hears a new pane's first reading as a change from its creation; everything else takes the
      // snapshot as for any pane, the queue below included
      for (const pane of alerted) {
        const began = created.get(pane.pane_id);
        if (began !== undefined) push.firstStatus(pane.pane_id, began, pane.agent_status, "local", reportedByPane.get(pane.pane_id)).catch(logPushError);
      }
      const present = new Set(alerted.map((pane) => pane.pane_id));
      for (const pane of alerted) {
        const before = alertRoster.get(pane.terminal_id);
        // The roster gives us the terminal's identity; push checks the latest question at its source,
        // including one heard while this roster was in flight.
        if (pane.agent_status === "blocked" && before && roster.get(pane.terminal_id) === pane.pane_id
          && !present.has(before)) push.movedQuestion(before, pane.pane_id, newer.has(pane.pane_id));
      }
      alertRoster.clear();
      for (const [terminal, id] of roster) alertRoster.set(terminal, id);
      push.seed(alerted, undefined, undefined, undefined, { tabs, reported: reportedByPane });
      // a tab, workspace or worktree that closed names none of its panes: the snapshot without them says they went
      push.gone(projected, newer);
      for (const pane of projected) {
        // herdr told the pane's status after this snapshot was read: the queue has the newer reading
        if (newer.has(pane.pane_id)) continue;
        // a pane already waiting for its user when the server started (or reconnected) begins its wait for the usage counts
        if (!(hub.ownStatus.tracks(pane.pane_id))) options.telemetry?.paneStatus(pane.pane_id, pane.agent_status);
        // A fast mirrored client may queue before the collector's first baseline. A
        // known ready baseline can schedule a fresh guarded check even when the tracker
        // still remembers working; an unknown baseline never supplies that permission.
        // A snapshot reading the agent at work says so itself: the tracker's older ready is no turn evidence. Not for a pane
        // whose own status an OmO, GJC or Letta tracker keeps: herdr reads its provider child, at work after the turn ended
        const owned = hub.ownStatus.tracks(pane.pane_id);
        const read = pane.agent_status === "idle" || pane.agent_status === "done" || (pane.agent_status === "working" && !owned);
        const status = read ? pane.agent_status : completions.current(pane.pane_id) ?? pane.agent_status;
        // the tracker's remembered working is what its events already told the queue, and no reading of a new turn
        if (read || status !== "working") gate.baseline(pane.pane_id, status, askedAt);
        gate.drain(pane.pane_id);
      }
    },
    onReconciled: (panes, refreshed) => {
      hub.verification.reconcile(panes);
      if (machines) return machines.localAgents(panes, !refreshed) && refreshed === true;
      return hub.bridgeAgents.hear(panes);
    },
    onResync: (panes, newer, askedAt) => {
      const projected = panes.map((pane) => ({ ...pane, agent_status: resting(pane.pane_id, pane.agent, pane.agent_status) }));
      finishes.resync(completions, projected, newer);
      const settled = (pane: HerdrPane): AgentStatus => completions.current(pane.pane_id) ?? pane.agent_status;
      // read from a snapshot: one asked for before an Enter says nothing of its turn. A pane with an event since has it already
      for (const pane of panes) {
        if (!newer.has(pane.pane_id)) gate.baseline(pane.pane_id, settled(pane), askedAt);
        gate.drain(pane.pane_id);
      }
      for (const pane of panes) if (!newer.has(pane.pane_id) && (pane.agent === "claude" || pane.agent === "opencode" || holdsTaskTurn(pane.agent))) hub.waits.status(pane.pane_id, settled(pane));
      const reportedByPane = new Map(panes.map((pane) => [pane.pane_id, alertStatus(settled(pane), waitingOn(pane.pane_id))]));
      push.resync(panes.map((pane) => ({ ...pane, agent_status: hub.cards.status(pane.pane_id, reportedByPane.get(pane.pane_id)!) })), newer, "local", reportedByPane);
    },
    onPaneEnded: (paneId) => {
      paneGone(paneId);
      options.paneVacated?.(paneId);
      broadcastAll({ type: "pane-exited", pane_id: paneId });
      push.onEnded(paneId).catch(logPushError);
    },
    onPaneClosed: (paneId) => {
      paneGone(paneId);
      options.paneVacated?.(paneId);
      push.closed(paneId);
    },
    onHolderLost: () => {
      // one lost holder is told once per terminal it held, in one burst: the PC hears of it once
      const at = Date.now();
      if (at - hub.holderLostAt < HOLDER_LOST_QUIET_MS) return;
      hub.holderLostAt = at;
      broadcastAll({ type: "terminals-lost" });
      push.onTerminalsLost().catch(logPushError);
    },
    onPaneMoved: (from, to, status) => {
      // Keep the roster this reconcile reads in step with the move.
      for (const [terminal, pane] of alertRoster) {
        if (pane === from) alertRoster.set(terminal, to);
      }
      options.paneVacated?.(from);
      const renumber = finishes.moved(from, to);
      hub.codex.moved(from, to);
      if (codexAlertTurn.has(from)) { codexAlertTurn.set(to, codexAlertTurn.get(from)!); codexAlertTurn.delete(from); }
      if (toldFailures.has(from)) { toldFailures.set(to, toldFailures.get(from)!); toldFailures.delete(from); }
      if (toldClaudePrompts.has(from)) { toldClaudePrompts.set(to, toldClaudePrompts.get(from)!); toldClaudePrompts.delete(from); }
      hub.claudeEnds.moved(from, to);
      // the looks at the old id end, a read of it still out with them: the moved pane is looked at again once read working
      hub.forgetAgyLook(from);
      if (claudeFailed.delete(from)) claudeFailed.add(to);
      if (stoppedOnHook.has(from)) { stoppedOnHook.set(to, stoppedOnHook.get(from)!); stoppedOnHook.delete(from); }
      if (hookPrompts.has(from)) { hookPrompts.set(to, hookPrompts.get(from)!); hookPrompts.delete(from); }
      if (copilotPrompted.delete(from)) copilotPrompted.add(to);
      if (droppedPrompts.has(from)) { droppedPrompts.set(to, droppedPrompts.get(from)!); droppedPrompts.delete(from); }
      const late = lateClaudeFailure.get(from);
      if (late !== undefined) { lateClaudeFailure.set(to, late); lateClaudeFailure.delete(from); }
      if (claudeFailHeld.has(from)) { claudeFailHeld.set(to, claudeFailHeld.get(from) ?? null); claudeFailHeld.delete(from); }
      try { options.seenMoved?.(from, to, renumber); }
      catch (error) { console.warn(`seen: could not carry the reads of ${from} to ${to}:`, error); }
      broadcastAll({ type: "pane-moved", from, to });
      // A provider's work is not a tracked agent resuming, nor does it answer a card managed here.
      const ownsQuestion = hub.ownStatus.tracks(from) || hub.cards.waiting(from);
      push.moved(from, to, ownsQuestion ? "unknown" : status);
      paneMoved?.(from, to);
    },
    onStructureChange: () => broadcastAll({ type: "session-changed" }),
  }, { snapshot: async () => {
    const valid = lifetime.capture();
    const current = () => !hub.stopped && valid();
    const checkpoint = openCodeVerificationCheckpoint();
    const snapshot = await startup.track(rawSnapshot(current));
    if (!current()) return snapshot;
    await hub.verification.read(snapshot, checkpoint, current);
    return snapshot;
  } }];
}
