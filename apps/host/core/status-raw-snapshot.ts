/**
 * The read of herdr's snapshot behind every snapshot the status hub gives (rawSnapshot): what herdr shows, with the
 * hub's own statuses applied, and what the newest read teaches the hub about each pane's agent, session and folders.
 */
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { AgentTaskStatus } from "../panes/agent-tasks.ts";
import { changedHands } from "../panes/card-waits.ts";
import { claudeObservationEpoch, forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";
import type { ClaudeSubagentStatus } from "../agents/claude/claude-subagent-status.ts";
import type { ClaudeTurnEnds } from "../agents/claude/claude-turn-ends.ts";
import type { CodexTurnEnds } from "../agents/codex/codex-turn-ends.ts";
import type { CompletionTracker } from "../panes/completion.ts";
import { capabilities } from "../runtime/capabilities.ts";
import type { HerdrLifetime } from "../herdr-host/herdr-lifetime.ts";
import type { OpencodeSubagentStatus } from "../agents/opencode/opencode-subagents.ts";
import { readOmoSnapshot } from "../agents/gjc/gjc-status.ts";
import { lettaTitleStatus } from "../agents/letta/letta-status.ts";
import { HerdrError, sessionSnapshot } from "../herdr/client.ts";
import { launchedAgents } from "../panes/launched-agents.ts";
import type { OmoRest, OmoStatus } from "../agents/omo/omo-status.ts";
import type { ownStatuses } from "../panes/own-status.ts";
import type { SessionPlans } from "../panes/session-plan.ts";
import { notePaneFolders } from "../platform/windows-share.ts";
import type { createStatusHub } from "./status.ts";

export async function readRawSnapshot(hub: RawSnapshotHub, current = hub.lifetime.capture()): Promise<SessionSnapshot> {
  // a stopped hub reads nothing: a read under way that retries after the stop would ask whatever herdr is configured
  // by then, not the one this hub served
  if (hub.stopped) throw new HerdrError("connect_failed", "The status hub stopped");
  const { options, remoteHc, completions, lastPanes, agentRead, paneClosed, agentExited, agentChangedAt, agentLifetime, agentSession, agentNow, lettaTitled, lettaRests, eventAgent, heard, restedOnTranscript, stoppedOnHook, hookPrompts, copilotPrompted, droppedPrompts, lateClaudeFailure, toldClaudePrompts, toldFailures, codexAlertTurn, atRest, codexTurnOver, claudeLate, failedRests, handsChanged, sameLettaApproval, gjcChanged, hearClaude, hearAgy, restingClaude } = hub;
  const titleRead = hub.nextTitleRead();
  const codexRead = hub.codex.beginRead();
  const promptCheckpoint = options.openCodeState?.checkpoint();
  const read = hub.opencodeAgents.beginRead();
  const claudeEpoch = claudeObservationEpoch();
  const snapshot = remoteHc ? await sessionSnapshot() : await readOmoSnapshot(sessionSnapshot, hub.omo, current);
  if (hub.stopped || !current()) return snapshot;
  if (!remoteHc) {
    if (titleRead > hub.titleApplied) forgetAbsentClaudePanes(snapshot.panes, claudeEpoch);
    if (snapshot.panes.some(pane => pane.agent === "claude")) {
      snapshot.panes = await Promise.all(snapshot.panes.map(selectedClaudePane));
      if (hub.stopped || !current()) return snapshot;
    }
    await hub.gjc.refresh(snapshot.panes);
    if (hub.stopped || !current()) return snapshot;
    for (const pane of snapshot.panes) if (hub.letta.runs(pane.pane_id) && (pane.agent !== "letta" || pane.agent_status !== "unknown")) hub.letta.ended(pane.pane_id);
    await hub.letta.refresh(snapshot.panes);
    if (hub.stopped || !current()) return snapshot;
    for (const pane of snapshot.panes) {
      if ((agentRead.get(pane.pane_id) ?? 0) > read || (paneClosed.get(pane.pane_id) ?? 0) >= read) continue;
      if (pane.agent !== "codex") {
        if (hub.codex.turnOf(pane.pane_id) !== undefined) hub.codex.working(pane.pane_id, false);
        continue;
      }
      if (pane.agent_status === "working" && hub.codex.failedBefore(pane.pane_id, codexRead)) hub.codex.working(pane.pane_id, true);
      hub.codex.noteSession(pane);
      if (atRest(pane.agent_status) && (codexTurnOver(pane.agent_status) || hub.codex.failed(pane.pane_id)
        || (hub.codex.unsettled(pane.pane_id) && completions.current(pane.pane_id) === "done"))
        && !hub.ownStatus.wraps(pane.pane_id)) void hub.codex.rest(pane.pane_id, snapshot);
    }
    for (const pane of snapshot.panes) if (pane.agent === "claude" && atRest(pane.agent_status) && hub.claudeEnds.open(pane.pane_id)) claudeLate(pane.pane_id);
  }
  const named = failedRests(hub.ownStatus.apply(snapshot));
  const newest = titleRead > hub.titleApplied;
  if (newest) hub.titleApplied = titleRead;
  const ids = new Set(named.panes.map((pane) => pane.pane_id));
  // the newest read also gives the card reads their panes, without a pane closed, or an agent whose exit was told,
  // after this read began
  if (newest) {
    hub.knowRoster();
    lastPanes.clear();
    for (const pane of named.panes) {
      const id = pane.pane_id;
      if ((paneClosed.get(id) ?? 0) >= read) continue;
      lastPanes.set(id, (agentExited.get(id) ?? 0) > read ? { ...pane, agent: null, agent_session: null }
        : (agentChangedAt.get(id) ?? 0) > read ? { ...pane, agent_session: null } : pane);
    }
    for (const [paneId, closed] of paneClosed) {
      if (closed > read) continue;
      paneClosed.delete(paneId);
      if (!ids.has(paneId)) {
        agentLifetime.delete(paneId);
        agentSession.delete(paneId);
        agentChangedAt.delete(paneId);
      }
    }
    for (const paneId of [...agentSession.keys()]) {
      if (!ids.has(paneId) && (agentRead.get(paneId) ?? 0) <= read) {
        agentSession.delete(paneId);
        agentChangedAt.delete(paneId);
      }
    }
    // Update each pane's remembered session and lifetime together from the newest snapshot alone, rejecting any read
    // begun before a pane close, agent exit or agent change. A snapshot omitting `agent_session` retains the last
    // reported session for that agent so a round trip through "none" still counts as a change of hands.
    for (const pane of named.panes) {
      const paneId = pane.pane_id;
      if ((paneClosed.get(paneId) ?? 0) >= read || (agentExited.get(paneId) ?? 0) > read || (agentChangedAt.get(paneId) ?? 0) > read) continue;
      const knownAgent = agentNow.get(paneId);
      if ((agentRead.get(paneId) ?? 0) > read && knownAgent !== (pane.agent ?? null)) continue;
      const previousSession = agentSession.get(paneId);
      const reportedSession = pane.agent && pane.agent_session?.agent === pane.agent ? pane.agent_session : undefined;
      if (changedHands({ agent: knownAgent, agent_session: previousSession }, { agent: pane.agent, agent_session: reportedSession })) {
        handsChanged(paneId);
      }
      if (!pane.agent) agentSession.delete(paneId);
      else if (reportedSession !== undefined) agentSession.set(paneId, reportedSession);
      else if (previousSession?.agent !== pane.agent) agentSession.delete(paneId);
    }
  }
  if (newest) notePaneFolders(named.panes.flatMap((pane) => [pane.cwd, pane.foreground_cwd]));
  if (capabilities().agents === "reported") for (const { paneId, status } of lettaTitleStatus(named, (paneId) => hub.letta.tracks(paneId), lettaTitled, newest)) {
    const saved = lettaRests.get(paneId);
    const rest = status === "idle" && saved && sameLettaApproval(paneId, saved) ? saved.rest : undefined;
    if (status !== "blocked") lettaRests.delete(paneId);
    gjcChanged(paneId, status, true, rest, "letta");
  }
  if (newest) for (const [paneId, saved] of lettaRests) {
    if (lettaTitled.get(paneId) !== "blocked" || !sameLettaApproval(paneId, saved)) lettaRests.delete(paneId);
  }
  for (const paneId of [...agentNow.keys()]) {
    if (ids.has(paneId) || (agentRead.get(paneId) ?? 0) > read) continue;
    if (hub.codex.turnOf(paneId) !== undefined) hub.codex.working(paneId, false);
    // gone with no close heard (one lost while lifecycle delivery was down): its Agy looks end too, by the same read order
    hub.forgetAgyLook(paneId);
    agentNow.delete(paneId);
    agentRead.delete(paneId);
    agentExited.delete(paneId);
    agentLifetime.delete(paneId);
    agentSession.delete(paneId);
    agentChangedAt.delete(paneId);
    eventAgent.delete(paneId);
    heard.delete(paneId);
    restedOnTranscript.delete(paneId);
    stoppedOnHook.delete(paneId);
    hookPrompts.delete(paneId);
    copilotPrompted.delete(paneId);
    droppedPrompts.delete(paneId);
    lateClaudeFailure.delete(paneId);
    toldClaudePrompts.delete(paneId);
    toldFailures.delete(paneId);
    codexAlertTurn.delete(paneId);
  }
  for (const pane of named.panes) {
    if ((agentRead.get(pane.pane_id) ?? 0) > read) continue;
    options.observeHookAgent?.(pane.pane_id, pane.agent ?? null);
    agentNow.set(pane.pane_id, pane.agent ?? null);
    agentRead.set(pane.pane_id, read);
    hearClaude(pane.pane_id, pane.agent, pane.agent_status, false);
    hearAgy(pane.pane_id, pane.agent, pane.agent_status);
  }
  if (!remoteHc && !hub.stopped) {
    void hub.claudeAgents.refresh(named.panes).catch(() => undefined).then(() => hub.stopped || !current() ? undefined : hub.plans.refresh(named.panes)).catch(() => undefined);
    void hub.opencodeAgents.refresh(named.panes, read);
    void hub.taskAgents.refresh(named.panes).catch(() => undefined);
  }
  if (!remoteHc && !hub.stopped) {
    const claudePanes = named.panes.filter((pane) => pane.agent === "claude" && agentNow.get(pane.pane_id) === "claude");
    if (claudePanes.length > 0) await Promise.all(claudePanes.map((pane) => hub.claudeAgents.pollAsync(pane.pane_id)));
    if (hub.stopped || !current()) return named;
  }
  for (const pane of named.panes) {
    pane.agent_status = launchedAgents.settle(pane.pane_id, pane.agent_status);
    if (!remoteHc && agentRead.get(pane.pane_id) === read && pane.agent_status === "working" && restingClaude(pane.pane_id, pane.agent, "working") !== "working") restedOnTranscript.add(pane.pane_id);
  }
  options.openCodeState?.reconcile(named.panes, promptCheckpoint);
  return named;
}

/**
 * What the read of herdr's snapshot reads and keeps of the hub that made it. The maps and functions are the hub's own,
 * handed over once. The trackers, `stopped` and the read counters are read at each use, as the hub's closure read them: herdr's replacement
 * installs new trackers, and the read must use the ones in place at that moment.
 */
export type RawSnapshotHub = {
  readonly options: Parameters<typeof createStatusHub>[0]["options"];
  readonly lifetime: HerdrLifetime;
  readonly remoteHc: boolean;
  readonly completions: CompletionTracker;
  readonly lastPanes: Map<string, HerdrPane>;
  readonly agentRead: Map<string, number>;
  readonly paneClosed: Map<string, number>;
  readonly agentExited: Map<string, number>;
  readonly agentChangedAt: Map<string, number>;
  readonly agentLifetime: Map<string, number>;
  readonly agentSession: Map<string, NonNullable<HerdrPane["agent_session"]>>;
  readonly agentNow: Map<string, string | null>;
  readonly lettaTitled: Map<string, AgentStatus>;
  readonly lettaRests: Map<string, { path: string; title: string; rest: OmoRest }>;
  readonly eventAgent: Map<string, { agent: string | null; since: number }>;
  readonly heard: Map<string, AgentStatus>;
  readonly restedOnTranscript: Set<string>;
  readonly stoppedOnHook: Map<string, { kind: "claude" | "copilot"; path: string; id: string; size: number }>;
  readonly hookPrompts: Map<string, (string | null)[]>;
  readonly copilotPrompted: Set<string>;
  readonly droppedPrompts: Map<string, Set<string>>;
  readonly lateClaudeFailure: Map<string, string>;
  readonly toldClaudePrompts: Map<string, Set<string>>;
  readonly toldFailures: Map<string, { agent: "claude" | "codex"; thread?: string; rested: boolean; notified: boolean }>;
  readonly codexAlertTurn: Map<string, { prompt: string | null; thread: string | undefined; failed: boolean; afterFailure: boolean }>;
  readonly atRest: (status: AgentStatus) => boolean;
  readonly codexTurnOver: (status: AgentStatus) => boolean;
  readonly claudeLate: (paneId: string) => void;
  readonly failedRests: (snapshot: SessionSnapshot) => SessionSnapshot;
  readonly handsChanged: (paneId: string) => void;
  readonly sameLettaApproval: (paneId: string, saved: { path: string; title: string }) => boolean;
  readonly gjcChanged: (paneId: string, derived: AgentStatus, turn: boolean, rest: OmoRest | undefined, agent?: "gjc" | "letta", background?: number) => void;
  readonly hearClaude: (paneId: string, agent: string | null | undefined, status: AgentStatus, event: boolean) => void;
  /** an Agy read working starts the looks at its screen (status.ts hearAgy) */
  readonly hearAgy: (paneId: string, agent: string | null | undefined, status: AgentStatus) => void;
  /** ends the looks at an Agy pane's screen and drops its rest (status.ts forgetAgyLook) */
  readonly forgetAgyLook: (paneId: string) => void;
  readonly restingClaude: (paneId: string, agent: string | null | undefined, status: AgentStatus) => AgentStatus;
  /** the newest read has given the card reads their roster */
  readonly knowRoster: () => void;
  /** the number of this read, counted across every read of the hub */
  readonly nextTitleRead: () => number;
  /** the number of the newest read whose titles were applied */
  titleApplied: number;
  readonly stopped: boolean;
  readonly codex: CodexTurnEnds;
  readonly opencodeAgents: OpencodeSubagentStatus;
  readonly omo: OmoStatus;
  readonly gjc: OmoStatus;
  readonly letta: OmoStatus;
  readonly ownStatus: ReturnType<typeof ownStatuses>;
  readonly claudeEnds: ClaudeTurnEnds;
  readonly claudeAgents: ClaudeSubagentStatus;
  readonly plans: SessionPlans;
  readonly taskAgents: AgentTaskStatus;
};
