/**
 * The read of herdr's snapshot behind every snapshot the status hub gives (rawSnapshot): what herdr shows, with the
 * hub's own statuses applied, and what the newest read teaches the hub about each pane's agent, session and folders.
 */
import type { AgentStatus, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { AgentTaskStatus } from "../panes/agent-tasks.ts";
import type { AgyStatus } from "../agents/agy/agy-status.ts";
import type { StatusRoster } from "./status-roster.ts";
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
import { HerdrError, sessionSnapshot, snapshotProcessInfo } from "../herdr/client.ts";
import { noteReportsAnswered } from "../herdr/report-clock.ts";
import { launchedAgents } from "../panes/launched-agents.ts";
import type { OmoRest, OmoStatus } from "../agents/omo/omo-status.ts";
import type { ownStatuses } from "../panes/own-status.ts";
import type { SessionPlans } from "../panes/session-plan.ts";
import { notePaneFolders } from "../platform/windows-share.ts";
import { possibleRest, type TurnHistory } from "./status-turns.ts";
import type { createStatusHub } from "./status.ts";

export function readRawSnapshot(hub: RawSnapshotHub, current = hub.lifetime.capture(), project?: (snapshot: SessionSnapshot) => SessionSnapshot): Promise<SessionSnapshot> {
  const order = hub.roster.beginRead();
  return hub.completions.readRoster({
    load: () => readRuntime(hub, current, order),
    current: () => !hub.stopped && current(),
    reconcile: snapshot => hub.roster.withCurrentOccupants(snapshot, order),
    project,
  });
}

async function readRuntime(hub: RawSnapshotHub, current: () => boolean, read: number): Promise<SessionSnapshot> {
  // a stopped hub reads nothing: a read under way that retries after the stop would ask whatever herdr is configured
  // by then, not the one this hub served
  if (hub.stopped) throw new HerdrError("connect_failed", "The status hub stopped");
  const { options, remoteHc, completions, roster, lettaTitled, lettaRests, turns, codexTurnOver, claudeLate, failedRests, sameLettaApproval, lettaChanged, hearClaude, restingClaude } = hub;
  const codexRead = hub.codex.beginRead();
  const promptCheckpoint = options.openCodeState?.checkpoint();
  const opencodeRead = hub.opencodeAgents.beginRead();
  const claudeEpoch = claudeObservationEpoch();
  // Recheck after every asynchronous discovery step. A late result can still
  // be returned to its caller, but cannot teach any tracker about an old pane.
  const live = () => !hub.stopped && current() && roster.current(read);
  const snapshot = remoteHc ? noteReportsAnswered(await sessionSnapshot()) : await readOmoSnapshot(sessionSnapshot, hub.omo, live);
  if (!live()) return snapshot;
  if (!remoteHc) {
    forgetAbsentClaudePanes(snapshot.panes, claudeEpoch);
    for (const pane of snapshot.panes) if (hub.letta.runs(pane.pane_id) && (pane.agent !== "letta" || pane.agent_status !== "unknown")) hub.letta.ended(pane.pane_id);
    const hasClaude = snapshot.panes.some((pane) => pane.agent === "claude");
    const [claudePanes] = await Promise.all([
      hasClaude ? Promise.all(snapshot.panes.map((pane) => selectedClaudePane(pane, snapshotProcessInfo(pane)))) : Promise.resolve(null),
      hub.gjc.refresh(snapshot.panes),
      hub.letta.refresh(snapshot.panes),
    ]);
    if (!live()) return snapshot;
    if (claudePanes !== null) snapshot.panes = claudePanes;
  }
  const discovered = hub.ownStatus.apply(snapshot);
  roster.accept(discovered.panes, read);
  if (!remoteHc) {
    for (const pane of discovered.panes) {
      if (!roster.current(read, pane.pane_id)) continue;
      if (pane.agent !== "codex") {
        if (hub.codex.turnOf(pane.pane_id) !== undefined) hub.codex.working(pane.pane_id, false);
        continue;
      }
      if (hub.codex.failedBefore(pane.pane_id, codexRead)) {
        if (pane.agent_status === "working") hub.codex.working(pane.pane_id, true);
        else if (pane.agent_status === "blocked" && hub.codex.failed(pane.pane_id)) hub.codex.working(pane.pane_id, false);
      }
      hub.codex.noteSession(pane);
      if (possibleRest(pane.agent_status) && (codexTurnOver(pane.agent_status) || hub.codex.failed(pane.pane_id)
        || (hub.codex.unsettled(pane.pane_id) && completions.current(pane.pane_id) === "done"))
        && !hub.ownStatus.wraps(pane.pane_id)) void hub.codex.rest(pane.pane_id, snapshot);
    }
    for (const pane of discovered.panes) {
      if (roster.current(read, pane.pane_id) && pane.agent === "claude" && possibleRest(pane.agent_status) && hub.claudeEnds.open(pane.pane_id)) claudeLate(pane.pane_id);
    }
  }
  const named = failedRests(discovered);
  notePaneFolders(named.panes.flatMap((pane) => [pane.cwd, pane.foreground_cwd]));
  if (capabilities().agents === "reported") for (const { paneId, status } of lettaTitleStatus(named, (paneId) => hub.letta.tracks(paneId), lettaTitled, id => roster.current(read, id))) {
    const saved = lettaRests.get(paneId);
    const rest = status === "idle" && saved && sameLettaApproval(paneId, saved) ? saved.rest : undefined;
    if (status !== "blocked") lettaRests.delete(paneId);
    lettaChanged(paneId, status, rest);
  }
  for (const [paneId, saved] of lettaRests) {
    if (lettaTitled.get(paneId) !== "blocked" || !sameLettaApproval(paneId, saved)) lettaRests.delete(paneId);
  }
  for (const pane of named.panes) {
    if (!roster.current(read, pane.pane_id)) continue;
    options.observeHookAgent?.(pane.pane_id, pane.agent ?? null);
    turns.get(pane.pane_id)?.report(pane.agent ?? null, pane.agent_status, read);
    hearClaude(pane.pane_id, pane.agent, pane.agent_status, false);
    hub.agy.observe(pane.pane_id, pane.agent, pane.agent_status);
  }
  if (!remoteHc && !hub.stopped) {
    void hub.claudeAgents.refresh(named.panes).catch(() => undefined).then(() => {
      if (!live()) return;
      return hub.plans.refresh(named.panes.filter(pane => roster.pane(pane.pane_id) !== undefined && roster.change(pane) === null));
    }).catch(() => undefined);
    void hub.opencodeAgents.refresh(named.panes, opencodeRead);
    void hub.taskAgents.refresh(named.panes).catch(() => undefined);
    const claudePanes = named.panes.filter((pane) => pane.agent === "claude" && roster.current(read, pane.pane_id) && roster.agent(pane.pane_id) === "claude");
    if (claudePanes.length > 0) await Promise.all(claudePanes.map((pane) => hub.claudeAgents.pollAsync(pane.pane_id)));
    if (!live()) return named;
  }
  for (const pane of named.panes) {
    if (!roster.current(read, pane.pane_id)) continue;
    pane.agent_status = launchedAgents.settle(pane.pane_id, pane.agent_status);
    if (!remoteHc && pane.agent_status === "working" && restingClaude(pane.pane_id, pane.agent, "working") !== "working") turns.forPane(pane.pane_id).restedOnTranscript = true;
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
  readonly roster: StatusRoster;
  readonly lettaTitled: Map<string, AgentStatus>;
  readonly lettaRests: Map<string, { path: string; title: string; rest: OmoRest }>;
  readonly turns: TurnHistory;
  readonly codexTurnOver: (status: AgentStatus) => boolean;
  readonly claudeLate: (paneId: string) => void;
  readonly failedRests: (snapshot: SessionSnapshot) => SessionSnapshot;
  readonly sameLettaApproval: (paneId: string, saved: { path: string; title: string }) => boolean;
  readonly lettaChanged: (paneId: string, status: AgentStatus, rest: OmoRest | undefined) => void;
  readonly hearClaude: (paneId: string, agent: string | null | undefined, status: AgentStatus, event: boolean) => void;
  readonly agy: AgyStatus;
  readonly restingClaude: (paneId: string, agent: string | null | undefined, status: AgentStatus) => AgentStatus;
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
