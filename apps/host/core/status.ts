import type { SshCandidatesOptions } from "../services/machines/ssh-candidates.ts";
import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import { statusViews, type StatusDetails } from "./status-views.ts";
import { StatusFailures } from "./status-failures.ts";
import { StatusRoster } from "./status-roster.ts";
import { possibleRest, TurnHistory } from "./status-turns.ts";
import { basename, join } from "node:path";
import type { AgentStatus, CoreStatusTime, HerdrPane, PaneContext, PlanSummary, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { alertStatus, paneAlertsMuted, pushPaneTitle } from "../../../packages/protocol/notify-policy.ts";
import { isTaskAgent } from "../../../packages/protocol/task-agents.ts";
import { AgentTaskStatus } from "../panes/agent-tasks.ts";
import { resolveAgentTasks } from "../panes/agent-task-session.ts";
import { BackgroundWait } from "../panes/background-wait.ts";
import { CardWaits, type Roster } from "../panes/card-waits.ts";
import { codexOpenRollout, paneCodexHome } from "../agents/codex/codex.ts";
import { ClaudeTurnEnds } from "../agents/claude/claude-turn-ends.ts";
import { CodexTurnEnds } from "../agents/codex/codex-turn-ends.ts";
import { onServedStatus, servedSelection, servedStatus, servedTurnEnd } from "../approvals/codex.ts";
import { startStatusCollector } from "../herdr-host/collector.ts";
import type { TurnEvent } from "../approvals/hub.ts";
import { CompletionTracker } from "../panes/completion.ts";
import { listHcMachines, startMachineBridge } from "../herdr-core/machine-bridge.ts";
import { coreConnection, coreIdentity, hcMachine } from "../herdr-core/runtime.ts";
import { capabilities, checksPromptCards } from "../runtime/capabilities.ts";
import { cardPace } from "./card-pace.ts";
import { createPaneAlert } from "./pane-alert.ts";
import { PaneRests } from "./pane-rests.ts";
import { statusForQueue } from "./queue-status.ts";
import { StatusVerification } from "./status-verification.ts";
import { createTurnLooks } from "./turn-looks.ts";
import type { SessionManager } from "./session-manager.ts";
import { type CollieBook, namingCollies } from "./collies.ts";
import { Finishes, type FinishOwners, herdrLifetime } from "../panes/finishes.ts";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import type { SeenFinish } from "../../../packages/protocol/seen.ts";
import { forgetPaneTranscriptState, forgetTranscriptState } from "../panes/transcript-state.ts";
import { claudePanePid, claudePaneSession } from "../agents/claude/transcript-claude.ts";
import { paneTranscript } from "../panes/transcript-paths.ts";
import { closeOpenCodeNative, releaseOpenCodePane, trackVerifiedOpenCodePanes } from "../panes/opencode-native.ts";
import { opencodeDatabasePath } from "../agents/opencode/opencode.ts";
import { OpencodeSubagentStatus } from "../agents/opencode/opencode-subagents.ts";
import { openCodeServiceOptions, readOpenCodeService } from "../agents/opencode/opencode-service.ts";
import { processStartUpperBoundAsync } from "../platform/process-start.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { createLettaStatus, lettaPanes, lettaTitleName } from "../agents/letta/letta-status.ts";
import { herdrSocketPath, paneGet, paneRead, sessionSnapshot } from "../herdr/client.ts";
import { AgyStatus } from "../agents/agy/agy-status.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { versionSourceOf } from "../panes/pane-agent.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { paneSessionKey } from "../../../packages/protocol/live-session.ts";
import { storeAgentVersion } from "../agents/common/agent-version.ts";
import { launchedAgents } from "../panes/launched-agents.ts";
import { AgentNews, MachineManager } from "../services/machines/machines.ts";
import { omoPanes } from "../agents/omo/omo.ts";
import { createOmoStatus, leftOmo, OMO_ALIASES, readOmoSnapshot, type OmoRest, type OmoStatus } from "../agents/omo/omo-status.ts";
import { ownStatuses } from "../panes/own-status.ts";
import type { OrderSequence } from "../platform/order-sequence.ts";
import type { PendingInputs } from "../panes/pending-input.ts";
import type { PreferenceStore } from "../services/preferences.ts";
import { onChatSubmitted } from "../panes/command-sends.ts";
import { forgetPromptAsking, type OmpLookups, promptWaitEnded } from "../panes/prompt-askings.ts";
import { currentPrompt, onPromptAnswering, waitingCard } from "../panes/prompt-read.ts";
import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import { keepPaneMutes } from "../services/notify/pane-mutes-file.ts";
import { createPushService, defaultStateDir } from "../services/notify/push.ts";
import type { AlertTiming } from "../services/notify/push-payload.ts";
import { SessionPlans } from "../panes/session-plan.ts";
import { readStatuslineContext } from "../agents/claude/statusline.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import type { Telemetry } from "../services/telemetry.ts";
import type { TelemetryVisit, VisitPane } from "../services/telemetry-records.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { UsageService } from "../services/usage/usage.ts";
import { broadcastMessage, type Client } from "./connections.ts";
import { readRawSnapshot, type RawSnapshotHub } from "./status-raw-snapshot.ts";
import { statusCollectorArgs } from "./status-collector.ts";
import { plain } from "../agents/claude/claude-subagent-files.ts";
import { ClaudeSubagentStatus } from "../agents/claude/claude-subagent-status.ts";
import { codexLastTurnEnd } from "../agents/codex/codex-turn-end.ts";
const VISIT_READ_MS = 10 * 60_000;
/** how long a pane whose session named no version waits before it is read again for the usage counts */
const VERSION_RETRY_MS = 60 * 60_000;
/**
 * How often a herdr-core server reads its agents' screens for an asking they did not report (apps/host/panes/card-waits.ts).
 * One read of one terminal costs four hc requests, not one: a `terminal.read`, plus the `terminal.list` and two
 * `doc.get` the prompt readers make (measured with 30 working agents for 60 s: 600 reads came with 596 lists and
 * 1192 doc reads more than at rest). So 30 working agents read every 3 s are about 40 hc requests a second, and read
 * every second about 120.
 *
 * Hence two paces. A terminal a page in use shows is read on every tick: someone is looking at it, and its card
 * should show within a second. Every other one is read on every third tick only: its card counts as waiting within
 * 3 s, and its alert waits for push's short wait (10 s) after that anyway, so a faster read would only cost requests.
 */
const CARD_READ_MS = 1000;
const CARD_UNWATCHED_EVERY = 3;
/** how long after it came to rest a screen is still looked at (pane-rests.ts): two rounds of the panes nobody watches */
const CARD_RESTED_MS = 2 * CARD_UNWATCHED_EVERY * CARD_READ_MS;

export function createStatusHub<Owner, Lease>({ options, sessions, devices, preferences, clients, present, pending, drainPending, holdPendingPane, paneMoved, observed, paneGone: paneEnded, workers, usage, usageLogin, collies, asking, handedOver }: {
  options: {
    stateDir?: string;
    codexHome?: string;
    telemetry?: Telemetry;
    machines?: boolean;
    pcUpdateTimings?: { pollMs?: number; startMs?: number; checkMs?: number; offerMs?: number };
    sshCandidates?: SshCandidatesOptions;
    alertTiming?: Partial<AlertTiming>;
    serverId?: () => string | undefined;
    pushLoopbackHttp?: boolean;
    /** whether it is a phone whose app answers from an alert by itself */
    answersAlone?: (deviceId: string) => boolean;
    backgroundWait?: { grace: number; limit: number };
    statusNow?: () => number;
    openCodeState?: OpenCodePromptState;
    opencodeDb?: string;
    openCodeStateDir?: string;
    orderSequence?: OrderSequence;
    seenMoved?: (from: string, to: string, renumber: (id: number) => number) => void;
    /** a pane that ended, closed or moved to another ID: what was kept under its ID is no longer that pane's */
    paneVacated?: (paneId: string) => void;
    resetLocalPaneBindings?: () => void;
    /** context the agent's launch extension last reported, for this pane's agent kind */
    hookContextOf?: (paneId: string, kind: string | null | undefined) => PaneContext | null | undefined;
    /** what herdr sees in front, so a launch cannot keep reporting after the pane changes hands */
    observeHookAgent?: (paneId: string, kind: string | null) => void;
    /** runs each tick of the card reads (CARD_READ_MS) and returns how to stop them; tests tick by hand */
    cardTimer?: (tick: () => Promise<void>) => () => void;
  };
  sessions: SessionManager;
  devices: DeviceStore;
  preferences: PreferenceStore;
  clients: Set<Client>;
  present: Set<Client>;
  pending: PendingInputs<Owner, Lease>;
  drainPending: (paneId: string) => void;
  holdPendingPane: (paneId: string, fault: { code: string; message: string }) => void;
  paneMoved?: (from: string, to: string) => void;
  /** each frame the hub tells every page, as it tells it (delegations.ts follows its targets' statuses, moves and exits) */
  observed?: (message: ServerMessage) => void;
  /** a pane exited or closed (a close tells its pages nothing: delegations.ts ends the tasks it ran by this) */
  paneGone?: (paneId: string) => void;
  /** whose finish each one on this PC is (worker-finish.ts) */
  workers?: FinishOwners;
  usage: UsageService;
  usageLogin: UsageLoginService;
  collies?: Pick<CollieBook, "marked"> | undefined;
  /** whether a question card of the agent in this terminal waits for the person (asks.ts) */
  asking?: (terminal: string) => boolean;
  /** what the pane's agent asks its person to do in a web page that it handed over, for as long as it waits for that (browser-control.ts `askedBy`) */
  handedOver?: ((paneId: string) => string | undefined) | undefined;
}) {
  const { lifetime, currentHerdrLifetime } = sessions;
  /** Until when a page of the new client counts as in use: it has no socket here, and says so again and again (`/v1/here`). */
  let usedUntil = -Infinity;
  const canDeliver = (id: string | null | undefined): boolean => id === null || (id === undefined ? !devices.gated : devices.has(id));
  const mutes = lifetime.register(keepPaneMutes(options.stateDir ?? defaultStateDir(), preferences,
    () => lifetime.known === null ? undefined : { place: coreIdentity()?.socket ?? herdrSocketPath(), life: herdrLifetime(lifetime.known) }), kept => kept.resetLocal());
  const push = lifetime.register(createPushService({
    stateDir: options.stateDir ?? defaultStateDir(),
    serverId: options.serverId,
    timing: options.alertTiming,
    now: options.statusNow,
    loopbackHttp: options.pushLoopbackHttp === true,
    canDeliver,
    // a device paired to watch gets the alert, never its answer buttons
    canAnswer: (id) => id === null || (id === undefined ? !devices.gated : devices.canDrive(id)),
    answersAlone: options.answersAlone,
    lookupPrompt: (paneId, signal) => currentPrompt(paneId, { codexHome: options.codexHome, openCodeStateDir: options.openCodeStateDir, openCodeState: options.openCodeState, signal }),
    inUse: () => present.size > 0 || Date.now() < usedUntil,
    endsShown: () => present.size > 0,
    muted: (machineId, paneId) => paneAlertsMuted(preferences.get().muted_panes, machineId, paneId),
    // another PC says it with its rows, as it says it to the pages
    finishAlert: (machineId, paneId): string | undefined => machineId === LOCAL_MACHINE ? workers?.alertOf(paneId)
      : machines?.list().find((machine) => machine.id === machineId)?.snapshot?.panes.find((pane) => pane.pane_id === paneId)?.finish_alert,
    linked: (machineId): boolean => machineId === LOCAL_MACHINE || machines?.list().find((machine) => machine.id === machineId)?.state === "connected",
    mutes,
    localLifetime: () => lifetime.capture(),
    cardOf: (paneId) => cards.cardOf(paneId),
    lookupPane: async (paneId) => {
      const pane: Pick<HerdrPane, "agent_kind"> & Parameters<typeof pushPaneTitle>[0] = await paneGet(paneId);
      // or what the card it waits on asks, where the agent itself did not say (apps/host/panes/card-waits.ts)
      const kind = pane.agent_kind ?? cards.kindOf(paneId) ?? undefined;
      return { title: pushPaneTitle(pane), ...(kind ? { agent_kind: kind } : {}) };
    },
    onAlertDelivered: () => options.telemetry?.tally("alerts_delivered"),
  }), service => service.resetLocal());
  const stopMutes = preferences.subscribe(() => push.mutesChanged());

  // on herdr-core every status is the program's own report (completion.ts reportedOnly)
  const alertRoster = lifetime.map<string, string | null>();
  const completions = lifetime.register(new CompletionTracker(join(options.stateDir ?? defaultStateDir(), "completions.json"), () => lifetime.known, () => capabilities().agents === "reported"), tracker => tracker.reset());
  const finishes = new Finishes(lifetime, workers);
  lifetime.register(pending, input => input.replaced(holdPendingPane));
  lifetime.register(usageLogin, login => login.forgetPanes());
  const remoteHc = hcMachine() !== null;
  let omo: OmoStatus = lifetime.store(current => createOmoStatus({
    discover: (panes) => remoteHc ? Promise.resolve(new Map()) : omoPanes(panes),
    snapshot: sessionSnapshot,
    onChange: (paneId, derived, background, turn, rest) => { if (current()) trackedChanged("omo", paneId, derived, turn, rest, background); },
    onFound: (paneId, again) => { if (!current()) return; completions.adopt(paneId, "omo", OMO_ALIASES); if (!again) waits.forget(paneId); },
  }), next => { omo = next; if (!remoteHc) next.start(); }, old => old.stop());
  const omoSnapshot = () => readOmoSnapshot(sessionSnapshot, omo, lifetime.capture());
  const lettaTitled = lifetime.map<string, AgentStatus>();
  const lettaRests = lifetime.map<string, { path: string; title: string; rest: OmoRest }>();
  const sameLettaApproval = (paneId: string, saved: { path: string; title: string }): boolean => {
    const path = letta.pathOf(paneId);
    // A peer can make the transcript temporarily ambiguous without ending the title's approval.
    return lettaTitleName(roster.pane(paneId)) === saved.title && (path === null || path === saved.path);
  };
  let letta: OmoStatus = lifetime.store(current => createLettaStatus({
    discover: (panes) => !remoteHc && capabilities().agents === "reported" ? lettaPanes(panes) : Promise.resolve(new Map()),
    snapshot: omoSnapshot,
    onChange: (paneId, derived, _background, turn, rest) => {
      if (!current()) return;
      if (lettaTitled.get(paneId) !== "blocked") { trackedChanged("letta", paneId, derived, turn, rest); return; }
      if (turn) {
        const path = letta.pathOf(paneId);
        if (path !== null && rest !== undefined && derived !== "working") {
          lettaRests.set(paneId, { path, title: lettaTitleName(roster.pane(paneId)), rest });
        }
        else lettaRests.delete(paneId);
      }
    },
    onFound: (paneId) => { if (current()) completions.adopt(paneId, "letta", []); },
  }), next => { letta = next; if (!remoteHc) next.start(); }, old => old.stop());
  let ownStatus: ReturnType<typeof ownStatuses> = lifetime.store(() => ownStatuses([{ agent: "omo", status: omo, wraps: true }, { agent: "letta", status: letta, wraps: false }]), next => { ownStatus = next; });
  let waits: BackgroundWait = lifetime.store(() => new BackgroundWait(options.statusNow ?? Date.now, options.backgroundWait), next => { waits = next; });
  /** whether a pane at rest waits on background work */
  const waitingOn = (paneId: string): boolean => waits.waiting(paneId);
  /** Panes whose agent asks on screen what it did not report (apps/host/panes/card-waits.ts); read with state of their own, as a prompt watch is */
  let cardOpenCode: OpenCodePromptState = lifetime.store(() => new OpenCodePromptState(), next => { cardOpenCode = next; });
  let cardOmp: OmpLookups = lifetime.store(() => new Map(), next => { cardOmp = next; });
  const statusNow = options.statusNow ?? Date.now;
  const rests = lifetime.register(new PaneRests(statusNow, CARD_RESTED_MS), looks => { looks.clear(); });
  let cards: CardWaits = lifetime.store(current => new CardWaits(
    (pane, panes) => rests.read(pane, () => waitingCard(pane, panes, { codexHome: options.codexHome, openCodeStateDir: options.openCodeStateDir, openCodeState: cardOpenCode, ompLookups: cardOmp })),
    (paneId, waiting, next) => { if (current()) cardChanged(paneId, waiting, next); },
  ), next => { cards = next; });
  const cardsReadOn = (pane: HerdrPane): boolean => rests.reads(pane);
  const alert = lifetime.register(createPaneAlert({
    push, logPushError: (error) => { logPushError(error); }, display: (paneId, status) => failures.display(paneId, status), cards: () => cards,
    asking: (paneId) => { const occupant = roster.finishOwner(paneId); return !!occupant?.agent && (asking?.(occupant.terminal_id) === true || handedOver?.(paneId) !== undefined); },
  }), told => told.reset());
  /** Before a pane's address goes: push must not take a question carried there to the new one, where no read would end it. */
  const uncarry = (paneId: string): void => {
    const status = cards.uncarry(paneId);
    if (status !== undefined) alert(paneId, alertStatus(status, waitingOn(paneId)));
  };
  lifetime.onReplace(() => options.openCodeState?.clear());
  let settling: string | null = null;
  const turns = lifetime.register(new TurnHistory(), history => history.reset());
  /** Codex finishes whose alert waits for a look at how the turn ended (reportStatus): what tells one at once */
  const codexTells = lifetime.map<string, () => void>();
  const roster = lifetime.register(new StatusRoster((id, change, pane) => {
    if (change === "absent" && pane) workers?.moved(id, pane.pane_id);
    else workers?.left(id);
    if (change !== "session") launchedAgents.left(id, roster.agent(id));
    // An unanswered card belongs to its previous selection. A finish told before
    // this read may be either conversation's, and a missed alert costs more than a spare one.
    // An absence alone may be a move whose new ID has yet to be announced.
    let carried = false;
    if (change === "session" && pane) {
      codexTells.get(id)?.();
      codexTells.delete(id);
      rests.tellNow(id);
      // A question found on the screen may be the new conversation's own. Alerted for already, it is not news to push
      // until a read of the screen says otherwise (apps/host/panes/card-waits.ts).
      carried = cardsReadOn(pane) && push.toldQuestion(id) && cards.carry(id, pane.agent_status);
      push.newConversation(carried || alert.asking(id) ? { ...pane, agent_status: "blocked" } : pane);
    } else if (change === "terminal" || (change === "agent" && cards.asks(id))) push.closed(id);
    else if (change === "absent") uncarry(id);
    if (!carried) cards.forget(id);
    rests.forget(id);
    turns.forget(id);
    plans.forget(id, change === "absent" ? "retired" : "handoff");
    agy.forget(id);
    codex.working(id, false);
    claudeEnds.forget(id);
    if (change === "absent") {
      failures.forget(id);
      codexChoices.delete(id);
    }
    // Legacy herdr may temporarily name a wrapper's provider during a turn.
    // A different terminal or a new selection of the same agent is conclusive.
    if (change === "session" || change === "terminal") {
      completions.newSession(id, change === "session" && pane?.agent_status === "working");
      finishes.ended(id);
      waits.forget(id);
      forgetPromptAsking(id);
    }
  }, pane => completions.restoredChange(pane)), state => state.reset());
  completions.ownerOf = id => roster.finishOwner(id);
  function newLifetime(paneId: string, keep: string | null): void {
    const held = waits.waiting(paneId);
    const seen = roster.lastEvent(paneId);
    if (keep !== null && seen?.agent === keep) waits.resetBefore(paneId, seen.since); else waits.reset(paneId);
    backgroundChanged(paneId, { running: 0, turnRunning: 0, promptAt: null, resetHold: held });
  }
  let service: { pid: number; started: number | null } | null = null;
  let claudeAgents: ClaudeSubagentStatus = lifetime.store(current => new ClaudeSubagentStatus({
    resolve: claudePaneSession,
    pid: claudePanePid,
    onReset: (paneId) => {
      if (!current()) return;
      const agent = roster.agent(paneId) ?? null;
      if (owns(paneId, "claude")) newLifetime(paneId, agent === "claude" ? null : agent);
    },
    onChange: (paneId, running, turnRunning, promptAt) => {
      if (!current()) return;
      if (roster.agent(paneId) !== "claude" || !owns(paneId, "claude")) return;
      backgroundChanged(paneId, { running, turnRunning, promptAt, source: "claude" });
      if (paneId !== settling) tellQueue(paneId);
    },
  }), next => { claudeAgents = next; if (!remoteHc) next.start(); }, old => old.stop());
  function tellQueue(paneId: string): void {
    const status = completions.current(paneId);
    if (status !== undefined && pending.current(paneId) !== queueStatus(paneId, status)) { pending.status(paneId, queueStatus(paneId, status)); drainPending(paneId); }
  }
  let agy: AgyStatus = lifetime.store(current => new AgyStatus(
    async paneId => (await paneRead({ paneId, source: "detection", format: "text" })).text,
    id => !stopped && current() && roster.agent(id) === "agy",
    (id, status, askedAt) => reportStatus(id, status, "agy", { askedAt }),
  ), next => { agy = next; }, old => old.stop());

  /** Project a verified rest only for the agent whose evidence was observed. */
  function resting(paneId: string, agent: string | null | undefined, status: AgentStatus): AgentStatus {
    if (status !== "working" || roster.agent(paneId) !== agent) return status;
    if (agent === "agy") return agy.status(paneId, status);
    return restingClaude(paneId, agent, status);
  }
  /**
   * Claude keeps its busy title up while a background subagent works after its turn ended, and herdr reads `working` (#2069).
   * Nor is a turn its Stop hook ended still at work.
   */
  function restingClaude(paneId: string, agent: string | null | undefined, status: AgentStatus): AgentStatus {
    if (agent !== "claude" || roster.agent(paneId) !== "claude") return status;
    if (status !== "working" || ownStatus.wraps(paneId)) return status;
    return claudeAgents.restsOn(paneId) || turns.get(paneId)?.stopped ? "idle" : status;
  }
  /**
   * Its working event may be a turn the transcript does not show yet (ClaudeSubagentStatus.busy), even with no
   * idle before it: the subagents' spinner keeps herdr at working across turns.
   */
  function hearClaude(paneId: string, agent: string | null | undefined, status: AgentStatus, event: boolean): void {
    const turn = turns.get(paneId) ?? (agent === "claude" ? turns.forPane(paneId) : undefined);
    const before = turn?.heard;
    turn?.hear(agent, status, event);
    if (agent !== "claude") return;
    if (status === "working" && (event || (before !== undefined && before !== "working"))) claudeAgents.busy(paneId, "herdr");
    else if (status !== "working") claudeAgents.quiet(paneId, event);
  }
  /** The status the pane's queued input goes by (queue-status.ts). */
  function queueStatus(paneId: string, status: AgentStatus): AgentStatus {
    return statusForQueue(paneId, status, { roster, turns, claudeAgents });
  }
  const stopSubmitted = onChatSubmitted((paneId, prompt, sentAt) => {
    lifetime.observe();
    if (!prompt) return;
    launchedAgents.submitted(paneId, sentAt);
    if (roster.agent(paneId) === "agy") agy.submitted(paneId);
    if (roster.agent(paneId) !== "claude" || ownStatus.wraps(paneId)) return;
    claudeAgents.busy(paneId, "chat", sentAt);
  });
  let opencodeAgents: OpencodeSubagentStatus = lifetime.store(current => new OpencodeSubagentStatus({
    store: () => options.opencodeDb ?? opencodeDatabasePath(),
    parentEnds: () => preferences.get().settings.opencodeParentEnds === true,
    serviceStart: () => {
      const found = readOpenCodeService(options.openCodeStateDir ?? openCodeServiceOptions.stateDir);
      if (found === null) return null;
      if (service?.pid !== found.pid) {
        const looked: { pid: number; started: number | null } = service = { pid: found.pid, started: null };
        void processStartUpperBoundAsync(found.pid).then((at) => {
          if (!current() || service !== looked) return;
          if (at === null) { service = null; return; }
          looked.started = at;
          void opencodeAgents.poll();
        }, () => { if (service === looked) service = null; });
      }
      return service.started;
    },
    onReset: (paneId, first) => { if (!current()) return; if (owns(paneId, "opencode")) newLifetime(paneId, first ? "opencode" : null); },
    onChange: (paneId, running, turnRunning, promptAt, toggled) => { if (!current()) return; if (owns(paneId, "opencode")) backgroundChanged(paneId, { running, turnRunning, promptAt, settled: toggled }); },
  }), next => { opencodeAgents = next; if (!remoteHc) next.start(); }, old => old.stop());
  let taskAgents: AgentTaskStatus = lifetime.store(current => new AgentTaskStatus({
    resolve: resolveAgentTasks,
    onReset: (paneId, agent) => { if (!current()) return; if (isTaskAgent(agent) && roster.agent(paneId) === agent) newLifetime(paneId, null); },
    onChange: (paneId, count, baseline, agent) => {
      if (!current()) return;
      if (roster.agent(paneId) !== agent || omo.runs(paneId)) return;
      if (isTaskAgent(agent)) {
        if (!baseline) waits.restedUnseen(paneId, count.turnRunning, count.promptAt);
        backgroundChanged(paneId, count);
      } else {
        const status = completions.current(paneId);
        if (status !== undefined) broadcastAll(paneStatus(paneId, status, { background_tasks: count.running }));
      }
    },
  }), next => { taskAgents = next; if (!remoteHc) next.start(); }, old => old.stop());
  function owns(paneId: string, tracker: "claude" | "opencode"): boolean {
    if (omo.runs(paneId)) return false;
    const agent = roster.agent(paneId);
    const other = tracker === "claude" ? "opencode" : "claude";
    if (agent !== undefined && agent !== other) return true;
    return (tracker === "claude" ? opencodeAgents : claudeAgents).sessionOf(paneId)?.live !== true;
  }
  let plans: SessionPlans = lifetime.store(current => new SessionPlans({
    claudePath: (paneId) => claudeAgents.sessionOf(paneId)?.path ?? null,
    omoPath: (paneId) => omo.pathOf(paneId),
    codexPath: async (pane) => codexOpenRollout(pane.pane_id, pane.cwd, await paneCodexHome(pane.pane_id, options.codexHome)),
    codexServed: servedStatus,
    onChange: (paneId, summary) => { if (current()) planChanged(paneId, summary); },
    onContext: (paneId, context) => { if (current()) contextChanged(paneId, context); },
    claudeWindow: (path, model) => readStatuslineContext(userHome(), basename(path, ".jsonl"), model, path),
  }), next => { plans = next; if (!remoteHc) next.start(); }, old => old.stop());
  const failures = lifetime.register(new StatusFailures({
    roster, turns, completions,
    waiting: id => waitingOn(id) || cards.asks(id),
    promptAt: id => waits.promptAt(id),
    show: broadcastDisplayStatus,
    clearAlert: id => alert(id, "idle"),
    notify: id => { push.onFailed(id).catch(logPushError); },
  }), tracker => tracker.reset());
  finishes.failed = pane => pane.agent_status === "idle" && failures.tracked(pane.pane_id, "active", pane.agent ?? null);
  function broadcastDisplayStatus(paneId: string, status: AgentStatus): void {
    // A hook changes only the presentation. Reuse the counter without recording
    // a turn transition that could release input or count a second finish.
    broadcastAll(views.frame(paneId, status, { finish_epoch: finishes.epoch, finish_id: finishes.current(paneId) }));
  }
  /** Release a hook's failure immediately, even if herdr stayed at working. */
  function showResumedTurn(paneId: string): void {
    const next = completions.current(paneId) === "blocked" ? "blocked" : "working";
    broadcastDisplayStatus(paneId, next);
    alert(paneId, next);
  }
  const codexChoices = lifetime.map<string, string>();
  const stopServed = onServedStatus((paneId) => {
    lifetime.observe();
    const choice = servedSelection(paneId)?.selection;
    if (codexChoices.get(paneId) !== choice) {
      if (choice) codexChoices.set(paneId, choice);
      else codexChoices.delete(paneId);
      broadcastAll({ type: "session-changed" });
    }
    const thread = servedStatus(paneId)?.threadId;
    const failure = failures.told(paneId);
    const turn = turns.get(paneId);
    if (turn && failure?.agent === "codex" && failure.thread !== thread) turn.failure = undefined;
    if (turn && turn.codex?.thread !== thread) turn.codex = undefined;
    plans.servedChanged(paneId);
  });
  const CODEX_LOOK_MS = 1000;
  let codex: CodexTurnEnds = lifetime.store(current => new CodexTurnEnds({
    served: (paneId) => servedTurnEnd(paneId),
    snapshot: () => sessionSnapshot(),
    transcript: (paneId, seen) => paneTranscript(paneId, options.codexHome, seen),
    lastTurnEnd: (path) => codexLastTurnEnd(path),
    ended: (paneId, end) => { if (!stopped && current()) codexEnded(paneId, end); },
  }), next => { codex = next; }, old => old.stop());
  // A Codex stream error can leave herdr-core reporting unknown. Consult the rollout rather than hold the queue forever.
  const codexTurnOver = (status: AgentStatus): boolean => status === "done" || (status === "unknown" && capabilities().agents === "reported");
  let claudeEnds: ClaudeTurnEnds = lifetime.store(() => new ClaudeTurnEnds({
    session: (paneId) => claudeAgents.sessionOf(paneId),
    sessionId: (paneId) => claudeAgents.sessionIdOf(paneId),
    wrapped: (paneId) => ownStatus.wraps(paneId),
    now: statusNow,
  }), next => { claudeEnds = next; });
  const claudeWorking = (paneId: string, began: boolean): void => {
    const turn = turns.get(paneId);
    if (turn) {
      if (turn.claudeFailed || began) turn.heldFailure = undefined;
      turn.claudeFailed = false;
    }
    if (began) claudeEnds.began(paneId); else claudeEnds.forget(paneId);
  };
  /** A late transcript verdict corrects the same turn, in the same order for both agents. */
  function correctTurn(paneId: string, agent: "claude" | "codex", end: "answered" | "failed"): void {
    const status = completions.observe(paneId, "idle", agent, end);
    pending.status(paneId, queueStatus(paneId, status));
    drainPending(paneId);
    waits.status(paneId, status);
    broadcastAll(paneStatus(paneId, status));
    alert(paneId, alertStatus(status, waitingOn(paneId)));
  }

  function claudeLate(paneId: string): void {
    const told = completions.current(paneId);
    if (told === undefined || isAgentBusy(told)) return;
    const end = claudeEnds.rest(paneId);
    if (end === "answered") claudeEnds.settled(paneId);
    if (end !== "answered" && end !== "failed") return;
    const turn = turns.forPane(paneId);
    if (turn.claudeFailed === (end === "failed")) return;
    turn.claudeFailed = end === "failed";
    if (!turn.claudeFailed) turn.heldFailure = undefined;
    correctTurn(paneId, "claude", end);
    if (turn.claudeFailed) failures.announceRest(paneId);
  }
  /** the hub stopped: no snapshot refresh or timer starts after stop(), and a read under way drops its follow-up RPCs */
  let stopped = false;
  const backgroundOf = (paneId: string): number => {
    const wrapper = ownStatus.wrapper(paneId);
    if (wrapper !== null) return wrapper.status.backgroundOf(paneId);
    const agent = roster.agent(paneId);
    if (isTaskAgent(agent)) return taskAgents.countOf(paneId, agent);
    if (agent === "claude") return claudeAgents.countOf(paneId);
    if (agent === "opencode") return opencodeAgents.countOf(paneId);
    return 0;
  };
  // Bind the read-only view to this runtime's plan, card and activity trackers.
  let views: ReturnType<typeof statusViews> = lifetime.store(() => statusViews({
    roster, completions, finishes, failures, backgroundOf, waitingOn, resting, plans, cards, handedOver: id => handedOver?.(id),
    hookContext: (id, agent) => options.hookContextOf?.(id, agent),
    named: raw => ownStatus.apply(raw),
    reportedOnly: () => capabilities().agents === "reported",
    transcriptFailed: pane => (pane.agent === "codex" && codex.failed(pane.pane_id))
      || (pane.agent === "claude" && turns.get(pane.pane_id)?.claudeFailed === true),
  }), next => { views = next; });
  const snapshotHub: RawSnapshotHub = {
    options, lifetime, remoteHc, completions, roster, lettaTitled, lettaRests, turns, codexTurnOver, claudeLate, failedRests: raw => views.failedRests(raw),
    sameLettaApproval, lettaChanged: (id, status, rest) => trackedChanged("letta", id, status, true, rest), hearClaude, get agy() { return agy; }, restingClaude,
    get stopped() { return stopped; }, get codex() { return codex; }, get opencodeAgents() { return opencodeAgents; }, get omo() { return omo; }, get letta() { return letta; }, get ownStatus() { return ownStatus; }, get claudeEnds() { return claudeEnds; }, get claudeAgents() { return claudeAgents; }, get plans() { return plans; }, get taskAgents() { return taskAgents; },
  };
  const rawSnapshot = (current?: () => boolean): Promise<SessionSnapshot> => readRawSnapshot(snapshotHub, current);
  const { clientSnapshot, passiveSnapshot, deliverySnapshot } = sessions.snapshots({
    get stopped() { return stopped; },
    orderSequence: options.orderSequence,
    read: current => readRawSnapshot(snapshotHub, current, raw => ({
      ...raw, panes: raw.panes.map((pane) => ({ ...pane, agent_status: resting(pane.pane_id, pane.agent, pane.agent_status) })),
    })),
    delivery: snapshot => stopped ? snapshot : finishes.snapshot({ ...snapshot, panes: snapshot.panes.map(views.withDetails) }, completions),
    passive: raw => views.passive(raw),
    display: raw => stopped ? raw : views.display(raw),
  });
  let visitReadAt = -Infinity;
  function countVisit(snapshot?: ReturnType<typeof clientSnapshot>, visit: TelemetryVisit = {}): void {
    const telemetry = options.telemetry;
    if (!telemetry?.counting()) return;
    let agents: Promise<VisitPane[]> | VisitPane[] = [];
    if (snapshot || Date.now() - visitReadAt >= VISIT_READ_MS) {
      visitReadAt = Date.now();
      agents = (snapshot ?? clientSnapshot()).then(visitPanes);
    }
    void telemetry.active(agents, visit)
      .catch((error) => console.error(`telemetry: the visit was not counted (${error instanceof Error ? error.message : String(error)})`));
  }
  // Cache a missing version only until VERSION_RETRY_MS, and only for the session that was read.
  const visitVersions = lifetime.map<string, { session: string; version: string | null; at: number }>();
  async function visitVersion(pane: HerdrPane, agent: string | null, read: SessionSnapshot): Promise<string | null> {
    if (!agentDriver(agent).readVersion) return null;
    const session = paneSessionKey({ ...pane, agent });
    const known = visitVersions.get(pane.pane_id);
    if (known?.session === session && (known.version !== null || Date.now() - known.at < VERSION_RETRY_MS)) return known.version;
    const current = lifetime.capture();
    const source = await paneTranscript(pane.pane_id, options.codexHome, read, options.opencodeDb).then(versionSourceOf, () => null);
    const version = storeAgentVersion(agent, source);
    if (!current()) return null;
    visitVersions.set(pane.pane_id, { session, version, at: Date.now() });
    return version;
  }
  /** what a visit tells the usage counts of each pane: its agent, whether this server started it, and its version */
  async function visitPanes(read: SessionSnapshot): Promise<VisitPane[]> {
    const agents = read.panes.map((pane) => ({ pane_id: pane.pane_id, agent: resolveAgent(pane).agent }));
    for (const paneId of visitVersions.keys()) if (!agents.some((pane) => pane.pane_id === paneId && pane.agent)) visitVersions.delete(paneId);
    const started = launchedAgents.startedPanes(agents, { omo: OMO_ALIASES });
    return Promise.all(read.panes.map(async (pane, index) => {
      const agent = agents[index]!.agent;
      return { agent, ovis: started.has(pane.pane_id), version: await visitVersion(pane, agent, read).catch(() => null) };
    }));
  }
  const paneStatus = (id: string, status: AgentStatus, about?: StatusDetails) =>
    views.frame(id, status, finishes.status(id, status), about);
  const machines = lifetime.register(options.machines === false ? null : new MachineManager(options.stateDir ?? defaultStateDir(), push, completions, namingCollies(collies, clientSnapshot, () => lifetime.epoch), { bootId: options.orderSequence?.epoch, localFinishEpoch: () => finishes.epoch, serverId: options.serverId, sshCandidates: options.sshCandidates, ...(options.pcUpdateTimings ? { ownUpdate: options.pcUpdateTimings } : {}) }), manager => manager?.resetLocalPanes());
  machines?.subscribe((event) => { mutes.heard(event); }, { internal: true });
  if (machines && capabilities().machines) machines.watchHcMachines(() => listHcMachines(coreConnection()), (machine, signal) => startMachineBridge(machine, options.stateDir ?? defaultStateDir(), signal));

  function broadcastAll(message: ServerMessage): void {
    observed?.(message);
    machines?.localMessage(message);
    broadcastMessage(clients, message);
  }
  /** A broken state file must cost the alert, never the server. */
  const logPushError = (error: unknown): void => { console.error(`web push: ${error instanceof Error ? error.message : String(error)}`); };
  // The registry write succeeded: notify other devices, excluding the originating browser's stream keys.
  devices.onPaired((event, origin) => { push.devicePaired(event, origin).catch(logPushError); });

  /**
   * Only a turn report from an authoritative transcript advances the queue.
   * OmO counts active processes, and Letta has no separate task count.
   */
  function trackedChanged(agent: "omo" | "letta", paneId: string, derived: AgentStatus, turn: boolean, rest: OmoRest | undefined, background = 0): void {
    if (turn && derived === "working") promptWaitEnded(paneId);
    if (turn) options.telemetry?.paneStatus(paneId, derived);
    const status = turn ? completions.observe(paneId, derived, agent, rest) : completions.current(paneId) ?? completions.observe(paneId, derived, agent);
    if (turn && (rest === "failed" || rest === "failed-before")) failures.fromTranscript(paneId, agent);
    if (turn) { pending.status(paneId, status); drainPending(paneId); }
    const held = waitingOn(paneId);
    if (agent === "omo") {
      waits.running(paneId, background, null, false);
      if (turn) waits.status(paneId, status);
    }
    broadcastAll(paneStatus(paneId, status, agent === "letta" ? {} : { background_tasks: background }));
    const waiting = waitingOn(paneId);
    if (turn || waiting !== held) alert(paneId, alertStatus(status, waiting));
    if (turn && rest === "failed" && status === "idle") failures.announceRest(paneId);
    else if (held && !waiting) failures.release(paneId);
  }

  /** A count can change between reports. Only a Claude transcript can also revise the foreground status here. */
  function backgroundChanged(paneId: string, update: {
    running: number;
    turnRunning: number;
    promptAt: number | null;
    source?: "claude";
    resetHold?: boolean;
    settled?: boolean;
    capped?: boolean;
  }): void {
    const { running, turnRunning, promptAt, capped, settled } = update;
    const changed = waits.running(paneId, turnRunning, promptAt, capped, settled) || update.resetHold;
    failures.prompt(paneId, promptAt);
    if (paneId === settling) return;
    const status = completions.current(paneId);
    if (update.source === "claude" && roster.agent(paneId) === "claude" && turns.get(paneId)?.heard === "working") {
      const observed = restingClaude(paneId, "claude", "working");
      if ((status === "working") !== (observed === "working")) {
        reportStatus(paneId, observed, "claude");
        return;
      }
    }
    if (status === undefined) return;
    broadcastAll(paneStatus(paneId, status, { background_tasks: running }));
    if (changed) {
      alert(paneId, alertStatus(status, waitingOn(paneId)));
      failures.release(paneId);
    }
  }

  function waitsRanOut(): void {
    for (const paneId of waits.tick()) {
      const status = completions.current(paneId);
      if (status === undefined) continue;
      broadcastAll(paneStatus(paneId, status));
      alert(paneId, alertStatus(status, waitingOn(paneId)));
      failures.release(paneId);
    }
  }

  function planChanged(paneId: string, plan: PlanSummary | null): void {
    const status = completions.current(paneId);
    if (status !== undefined) broadcastAll(paneStatus(paneId, status, { plan }));
  }

  function contextChanged(paneId: string, context: PaneContext | null): void {
    const status = completions.current(paneId);
    if (status !== undefined) broadcastAll(paneStatus(paneId, status, { context }));
  }

  /** Whether the agent in the pane has a finish still to come: it works, asks, or waits on its own background work. */
  const atWork = (paneId: string): boolean => cards.waiting(paneId) || isAgentBusy(alertStatus(completions.current(paneId) ?? "unknown", waitingOn(paneId)));

  /** Another word on how the pane's finish is alerted. It can come amid the frame that brought it about, so it is told after that one. */
  function finishAlertChanged(paneId: string): void {
    const valid = lifetime.capture();
    queueMicrotask(() => {
      if (stopped || !valid()) return;
      const status = completions.current(paneId);
      if (status !== undefined) broadcastAll(paneStatus(paneId, status));
    });
  }

  let bridgeAgents: AgentNews = lifetime.store(() => new AgentNews(), next => { bridgeAgents = next; });

  function onStatus(paneId: string, read: AgentStatus, agent: string | null, replay?: { before: AgentStatus; agent: string | null; askedAt?: number }, time?: CoreStatusTime): void {
    lifetime.observe();
    // Provider aliases of a recognized OmO are not a change of agent; a shell or another kind is.
    options.observeHookAgent?.(paneId, agent !== null && OMO_ALIASES.includes(agent) && omo.runs(paneId) ? "omo" : agent);
    if (agent !== "opencode" && (!replay || agent || read !== "unknown")) {
      options.openCodeState?.forget(paneId);
      if (!replay) releaseOpenCodePane(paneId);
    }
    const waited = cards.waiting(paneId);
    if (!replay && leftOmo(omo, { pane_id: paneId, agent })) completions.forget(paneId);
    const occupant = ownStatus.wrapper(paneId)?.agent ?? agent;
    // A provider's word is not the wrapper's report. A replay already came
    // from a roster, and cannot replace metadata on a newer read.
    const report = !replay && agent === occupant && !ownStatus.tracks(paneId) ? { status: read, time } : undefined;
    roster.event(paneId, occupant, statusNow(), report);
    if (agent === null) cards.forget(paneId);
    if (waited && !cards.waiting(paneId)) broadcastAll({ type: "session-changed" });
    const was = settling;
    settling = paneId;
    const resumed = claudeAgents.loopTold(paneId);
    try {
      hearClaude(paneId, agent, read, replay === undefined);
      agy.observe(paneId, agent, read);
      if (agent === "claude") claudeAgents.poll(paneId);
    } finally { settling = was; }
    if (replay === undefined && (agent !== "letta" || read !== "unknown")) {
      lettaTitled.delete(paneId);
      lettaRests.delete(paneId);
    }
    const titled = agent === "letta" && read === "unknown" && capabilities().agents === "reported" && !letta.tracks(paneId) ? lettaTitled.get(paneId) : undefined;
    const raw = resting(paneId, agent, launchedAgents.settle(paneId, titled ?? read));
    if (letta.runs(paneId) && (agent !== "letta" || (replay === undefined && read !== "unknown"))) letta.ended(paneId);
    void letta.poll();
    if (replay && (omo.runs(paneId) || ownStatus.tracks(paneId) || !completions.replayed(paneId, raw, replay))) {
      if (claudeAgents.loopTold(paneId) !== resumed) tellQueue(paneId);
      return;
    }
    if (replay && leftOmo(omo, { pane_id: paneId, agent })) completions.forget(paneId);
    const named = [{ pane_id: paneId, agent: occupant }];
    if (machines) machines.localAgents(named); else bridgeAgents.hear(named);
    // herdr says `claude/idle` for an OmO pane whatever it does: its own status stands, and no Claude turn waits there
    // (an OmO pane's wait on its background tasks is trackedChanged's)
    if (omo.tracks(paneId)) return;
    if (letta.tracks(paneId)) {
      waits.forget(paneId);
      return;
    }
    reportStatus(paneId, raw, agent, { askedAt: replay?.askedAt, time, heard: replay ? undefined : read });
  }

  /**
   * A herdr-core pane began or stopped waiting on a card its agent did not report: shown and alerted as blocked, then
   * as what the agent's reports make it (the turn, its finish included, is counted from those alone). A pane whose agent
   * reports blocked itself is left as it said. Web push hears the status before the wait first, so the wait is news and
   * alerts, not a first sighting. Another card in a waited one's place comes as that wait's end and a new beginning: push
   * hears the agent's own status between the two, so the new card alerts as any other.
   */
  function cardChanged(paneId: string, waiting: boolean, next?: true): void {
    const status = completions.current(paneId) ?? roster.pane(paneId)?.agent_status ?? "unknown";
    // at work between the two questions, whatever rest was told over the first
    if (next && isAgentAtRest(status)) { alert(paneId, "working"); return; }
    if (!waiting) drainPending(paneId);
    if (status === "blocked") return;
    // at rest since, maybe over its next question: told after a look of its own
    if (!waiting && isAgentAtRest(status) && rests.waits(paneId)) { alert(paneId, "working"); return; }
    const told = alertStatus(status, waitingOn(paneId));
    if (waiting) push.assume(paneId, told);
    broadcastAll(paneStatus(paneId, status));
    alert(paneId, told);
    const turn = turns.get(paneId);
    if (!waiting && turn && (turn.heldFailure || (turn.failure && !turn.failure.notified))) {
      // A replacement question begins in the same tick. Give it precedence.
      const valid = lifetime.capture();
      queueMicrotask(() => {
        if (!stopped && valid() && turns.get(paneId) === turn) failures.release(paneId);
      });
    }
    // the rows say what it waits on from the next snapshot
    broadcastAll({ type: "session-changed" });
  }
  /** A question card began to wait in the pane, or stopped (asks.ts). A pane that ended took its question along, and its end is told. */
  function askChanged(paneId: string, waiting: boolean): void {
    if (roster.finishOwner(paneId)) alert.askChanged(paneId, waiting, alertStatus(completions.current(paneId) ?? roster.pane(paneId)?.agent_status ?? "unknown", waitingOn(paneId)));
  }
  /** The pane's agent handed a web page over to its person, or such a wait ended (`handedOver`): shown and alerted as one that asks. */
  function handedChanged(paneId: string, waiting: boolean): void {
    broadcastAll(paneStatus(paneId, completions.current(paneId) ?? roster.pane(paneId)?.agent_status ?? "unknown"));
    askChanged(paneId, waiting);
    // the rows say what it asks from the next snapshot
    broadcastAll({ type: "session-changed" });
  }
  /** never two reads at once: a slow read skips a tick rather than pile up */
  let cardReading: Promise<void> | null = null;
  const codexLookTimers = lifetime.set<ReturnType<typeof setTimeout>>(clearTimeout);
  /** panes whose answer arrived while a card read was already in flight, to be read immediately after it finishes */
  lifetime.onReplace(() => { cardReading = null; });
  const cardFollowUp = lifetime.set<string>();
  /** the hub stopped: no read starts, and one under way finds no pane, so it shows and alerts nothing */
  let cardsStopped = false;
  const cardPane = (pane: HerdrPane): HerdrPane => {
    const agent = roster.agent(pane.pane_id) ?? pane.agent ?? null;
    const kept = roster.session(pane.pane_id);
    const session = pane.agent_session?.agent === agent ? pane.agent_session
      : kept?.agent === agent ? kept : null;
    return {
      ...pane,
      // a status event told before the program in front was known names no agent: the snapshot's then stands
      agent,
      agent_session: session,
      agent_status: completions.current(pane.pane_id) ?? pane.agent_status,
    };
  };
  /** each pane asked for anew around its own read (apps/host/panes/card-waits.ts): an agent that left, or was replaced, while a screen was read is not read as itself */
  const cardRoster: Roster = {
    all: () => roster.all().map(cardPane),
    pane: (paneId) => { const pane = cardsStopped ? undefined : roster.pane(paneId); return pane && cardPane(pane); },
    lifetime: (paneId) => roster.lifetime(paneId),
  };
  /** OmO and Letta panes have trackers whose status stands: none is read, and a wait from before ends */
  const ownTracker = (paneId: string): boolean => omo.runs(paneId) || ownStatus.tracks(paneId);
  /**
   * Read: a pane whose agent works or has reported nothing (Codex's question, Claude Code's folder trust), and one that
   * waits; never one that reports blocked itself or an agent at rest, but for a Claude that just came to it on Herdr, and
   * a Pi there until looked at (pane-rests.ts). The panes are the newest snapshot's, with each agent and status as
   * its own reports made them since, so no snapshot is taken for a read.
   */
  function cardTick(only?: ReadonlySet<string>, followUp = false): Promise<void> {
    const valid = lifetime.capture();
    if (cardsStopped || !roster.known) return Promise.resolve();
    if (cardReading !== null) {
      if (followUp && only !== undefined) for (const paneId of only) cardFollowUp.add(paneId);
      return cardReading;
    }
    const run = cards.tick(cardRoster, cardsReadOn, ownTracker, only)
      .catch(() => undefined).then(() => {
        if (!valid()) return;
        cardReading = null;
        rests.settle();
        if (cardFollowUp.size === 0 || cardsStopped) return;
        const next = new Set([...cardFollowUp].filter((paneId) => cards.waiting(paneId) || rests.waits(paneId)));
        cardFollowUp.clear();
        if (next.size === 0) return;
        return cardTick(next);
      });
    cardReading = run;
    return run;
  }
  // an answer from a card carries both the wait the pane was in as the answer began and the per-asking identity that it
  // matched (`apps/host/panes/prompt-askings.ts`). Once delivered to a card the agent waits on:
  // - if that wait (or a wait begun in flight for the same asking) is active, mark it answered and trigger a read right
  //   away (or queue a follow-up behind an in-flight tick) so the first post-delivery read without a card ends it;
  // - if no wait exists yet, record the answered asking for this pane lifetime so a subsequent periodic `cardTick`
  //   seeing that same asking still tearing down starts no spurious wait or blocked alert, without letting it affect any
  //   later asking in the same words.
  const stopAnswered = onPromptAnswering((paneId) => {
    const valid = lifetime.capture();
    const wait = cards.generation(paneId);
    const beganAsking = cards.askingOf(paneId);
    const paneLifetime = cardRoster.lifetime(paneId);
    if (rests.asks(roster.agent(paneId))) rests.answered(paneId);
    return (delivered, asking) => {
      if (!delivered || !valid() || cardsStopped) return;
      const agent = cardRoster.pane(paneId)?.agent;
      if (!checksPromptCards(capabilities(), agent)) return;
      cards.answer(paneId, wait, asking, paneLifetime, beganAsking);
      if (cards.waiting(paneId)) void cardTick(new Set([paneId]), true);
    };
  });

  const turnLooks = lifetime.register(createTurnLooks({ pending, lifetime, stopped: () => stopped, queued: (paneId, agent, read) => queueStatus(paneId, resting(paneId, agent, read)), drain: drainPending }), looks => looks.reset());

  /**
   * `askedAt`: a status replayed from a snapshot asked for then, which the queue takes as that snapshot (`pending.baseline`).
   * `heard`: herdr's own word in the live event this is, which proves nothing of the turn the queue waits for until herdr is
   * read again (`pending.heard`)
   */
  function reportStatus(paneId: string, raw: AgentStatus, agent: string | null, { askedAt, time, heard }: { askedAt?: number | undefined; time?: CoreStatusTime | undefined; heard?: AgentStatus | undefined } = {}): void {
    const valid = lifetime.capture();
    const generation = roster.lifetime(paneId);
    const current = () => !stopped && valid() && roster.lifetime(paneId) === generation;
    cards.reported(paneId, raw);
    rests.reported(paneId, raw);
    turns.get(paneId)?.report(agent, raw);
    // back at work, the agent has had its answer, maybe from a terminal: the same prompt on
    // its screen after this is another asking, which an answer to the old card must not take.
    if (raw === "working") promptWaitEnded(paneId);
    options.telemetry?.paneStatus(paneId, raw);
    if (raw === "working" || agent !== "codex" || (raw === "blocked" && codex.failed(paneId))) {
      codex.working(paneId, raw === "working" && agent === "codex");
    }
    if (raw === "working" || agent !== "claude" || (raw === "blocked" && turns.get(paneId)?.claudeFailed)) {
      claudeWorking(paneId, raw === "working" && agent === "claude");
    }
    const claudeRest = agent === "claude" && possibleRest(raw);
    const claudeEnd = claudeRest ? claudeEnds.rest(paneId) : null;
    if (claudeRest) claudeEnds.rested(paneId);
    const claudeFailedNow = claudeEnd === "failed" && !turns.get(paneId)?.claudeFailed;
    if (claudeFailedNow) turns.forPane(paneId).claudeFailed = true;
    const claudeAnswered = claudeEnd === "answered" && turns.get(paneId)?.claudeFailed;
    if (claudeAnswered) turns.forPane(paneId).claudeFailed = false;
    const failedRest = possibleRest(raw) && (codex.failed(paneId) || (agent === "claude" && turns.get(paneId)?.claudeFailed));
    const status = completions.observe(paneId, failedRest || claudeAnswered ? "idle" : raw, ownStatus.wrapper(paneId)?.agent ?? agent, failedRest ? "failed" : claudeAnswered ? "answered" : undefined);
    const queued = queueStatus(paneId, status);
    if (askedAt !== undefined) pending.baseline(paneId, queued, askedAt);
    // a rest over herdr's `working`, or work over its rest, is a transcript's or a hook's word, not the event's
    else if (heard === undefined || (heard === "working" && isAgentAtRest(queued)) || (isAgentAtRest(heard) && queued === "working")) pending.status(paneId, queued);
    else {
      pending.heard(paneId, queued);
      turnLooks.heard(paneId, { heard, status: queued, agent });
    }
    drainPending(paneId);
    cards.resumed(paneId);
    const tracker = omo.runs(paneId) ? null : agent === "claude" ? claudeAgents : agent === "opencode" ? opencodeAgents : isTaskAgent(agent) ? taskAgents : null;
    if (tracker !== null) {
      const resumed = claudeAgents.loopTold(paneId);
      const previous = settling;
      settling = paneId;
      try { void tracker.poll(paneId); } finally { settling = previous; }
      if (claudeAgents.loopTold(paneId) !== resumed) tellQueue(paneId);
      waits.status(paneId, status);
    } else waits.forget(paneId);
    const tell = (): void => {
      broadcastAll(paneStatus(paneId, status, { ...(tracker !== null ? { background_tasks: tracker.countOf(paneId) } : {}), ...(time ? { core_status_time: time } : {}) }));
      alert(paneId, alertStatus(status, waitingOn(paneId)));
      failures.notifyTold(paneId);
    };
    if (!stopped && agent === "codex" && codexTurnOver(status) && !ownStatus.wraps(paneId) && codex.turnOf(paneId) !== undefined) {
      const turn = codex.turnOf(paneId);
      const stands = () => codex.turnOf(paneId) === turn && completions.current(paneId) === status;
      const tellNow = (): void => { if (stands()) alert(paneId, alertStatus(status, waitingOn(paneId))); };
      codexTells.set(paneId, tellNow);
      let timer: ReturnType<typeof setTimeout> | undefined;
      void Promise.race([codex.rest(paneId), new Promise<void>((resolve) => {
        timer = setTimeout(() => { if (timer !== undefined) codexLookTimers.delete(timer); resolve(); }, CODEX_LOOK_MS);
        codexLookTimers.add(timer);
      })])
        .then(() => {
          if (timer !== undefined) { clearTimeout(timer); codexLookTimers.delete(timer); }
          if (codexTells.get(paneId) === tellNow) codexTells.delete(paneId);
          if (current() && stands()) tell();
        });
    } else if (!stopped && roster.known && rests.asks(agent) && isAgentAtRest(status) && !ownTracker(paneId)) {
      rests.told(paneId, () => { if (!stopped && valid() && completions.current(paneId) === status) tell(); });
      void cardTick(new Set([paneId]), true);
    } else tell();
    if (claudeFailedNow && status === "idle") failures.announceRest(paneId);
    if (claudeEnd === "answered") claudeEnds.settled(paneId);
    if (!stopped && tracker === opencodeAgents && opencodeAgents.sessionOf(paneId)?.live !== true) {
      const begun = opencodeAgents.beginRead();
      void paneGet(paneId).then(pane => {
        if (current() && pane.pane_id === paneId && opencodeAgents.ensure(pane, begun)) return opencodeAgents.poll(paneId);
      }).catch(() => undefined);
    }
    if (!stopped && tracker === taskAgents && taskAgents.stale(paneId)) {
      void paneGet(paneId).then(pane => {
        if (current() && pane.pane_id === paneId && pane.agent === agent) return taskAgents.track(pane);
      }).catch(() => undefined);
    }
  }

  /**
   * A turn of an agent this server started, as its hook or app server told. Claude's Stop ends its prompt before herdr
   * reads the rest. StopFailure tells it failed, without waiting for the transcript. Either is a rest only once no
   * newer prompt is open. UserPromptSubmit ends the hook's rest, and herdr's reading stands again.
   *
   * OmO's extension tells its runs instead (apps/host/approvals/omo.ts): its session file stays the status's source, which
   * holds the rest it reads while a run told began has not ended (line-status.ts), and is read again at once when one does.
   */
  function hookTurn(paneId: string, kind: string, event: TurnEvent): void {
    if (stopped) return;
    lifetime.observe();
    const { turn } = event;
    if (turn === "began" && kind === roster.agent(paneId)) launchedAgents.submitted(paneId);
    if (kind === "omo") {
      omo.told(paneId, turn);
      if (turn === "ended") void omo.poll();
      return;
    }
    if (kind === "codex") {
      if (roster.agent(paneId) !== "codex" || ownStatus.wraps(paneId)) return;
      const action = turns.forPane(paneId).codexHook(event, servedStatus(paneId)?.threadId, codex.failed(paneId));
      if (action === "failed") failures.tell(paneId, "codex", servedStatus(paneId)?.threadId);
      if (action === "resumed") showResumedTurn(paneId);
      return;
    }
    if (kind !== "claude" || roster.agent(paneId) !== "claude" || ownStatus.wraps(paneId)) return;
    const evidence = turns.forPane(paneId);
    const failed = evidence.failure !== undefined;
    switch (evidence.claudeHook(event)) {
      case "ignore": return;
      case "began":
        if (failed && !evidence.stopped) showResumedTurn(paneId);
        hookRestEnds(paneId);
        return;
      case "earlier-failure": push.onFailed(paneId, undefined, true).catch(logPushError); return;
      case "failed": failures.tell(paneId, "claude"); return;
      case "stop": break;
    }
    // what the transcript holds at this Stop: an answer written after it is the turn going on. None known, no early rest
    const session = claudeAgents.sessionOf(paneId);
    const file = session?.live === true ? plain(session.path) : null;
    if (completions.current(paneId) !== "working" || session === null || file === null) return;
    evidence.stopped = { path: session.path, id: file.id, size: file.size };
    reportStatus(paneId, "idle", "claude");
  }

  /** The hook's rest of `paneId` is over: what herdr reads stands again. */
  function hookRestEnds(paneId: string): void {
    const evidence = turns.get(paneId);
    if (!evidence?.stopped) return;
    evidence.stopped = undefined;
    if (evidence.heard === "working") reportStatus(paneId, resting(paneId, "claude", "working"), "claude");
  }

  /** What a Codex turn's end tells: a failure alerts once, and an answer after one clears it. */
  function codexEnded(paneId: string, end: "answered" | "failed"): void {
    if (end === "answered") {
      if (!codex.answer(paneId)) return;
      correctTurn(paneId, "codex", "answered");
      return;
    }
    const now = completions.current(paneId);
    if (isAgentBusy(now) || codex.failed(paneId)) return;
    codex.fail(paneId);
    const told = turns.get(paneId)?.codex;
    if (told !== undefined) told.afterFailure = false;
    correctTurn(paneId, "codex", "failed");
    failures.announceRest(paneId);
  }

  let verification: StatusVerification = lifetime.store(() => new StatusVerification(), next => { verification = next; });
  /** A moved terminal keeps its turn, while lookups addressed to its old
   * pane must be verified again. A close retires these same lookups. */
  function retireAddress(id: string): void {
    agy.forget(id);
    cards.forget(id);
    plans.forget(id, "retired");
    rests.forget(id);
    cardFollowUp.delete(id);
    failures.forget(id);
    codexChoices.delete(id);
    lettaTitled.delete(id);
    lettaRests.delete(id);
    forgetPromptAsking(id);
    options.openCodeState?.forget(id);
    releaseOpenCodePane(id);
    taskAgents.forget(id);
    forgetPaneTranscriptState(id);
    bridgeAgents.forget(id);
  }

  function moveStatus(from: string, to: string): void {
    if (from === to) return;
    uncarry(from);
    roster.moved(from, to);
    launchedAgents.moved(from, to);
    alert.moved(from, to);
    const destination = completions.moved(from, to);
    if (destination === undefined) {
      turns.moved(from, to);
      codex.moved(from, to);
      claudeEnds.moved(from, to);
      waits.moved(from, to);
      rests.readdressed(from, to, cards.waiting(from));
    } else {
      // A report from the new address beat the move. Its new turn must not
      // inherit a delayed stop, failure or wait from the old address.
      forgetTurn(from);
      if (isAgentBusy(destination)) finishes.status(to, destination);
    }
    rests.moved(from, to, () => {
      const status = completions.current(to);
      if (stopped || !isAgentAtRest(status)) return;
      broadcastAll(paneStatus(to, status));
      alert(to, alertStatus(status, waitingOn(to)));
    });
    retireAddress(from);
  }

  function forgetTurn(id: string): void {
    turns.forget(id);
    codex.working(id, false);
    claudeEnds.forget(id);
    waits.forget(id);
  }

  function paneGone(paneId: string): void {
    paneEnded?.(paneId);
    launchedAgents.left(paneId, roster.agent(paneId));
    roster.close(paneId);
    retireAddress(paneId);
    forgetTurn(paneId);
    ownStatus.ended(paneId);
    finishes.ended(paneId);
    const signedIn = usageLogin.ended(paneId);
    if (signedIn) usage.invalidate(signedIn);
    holdPendingPane(paneId, { code: "pane_not_found", message: "The pane ended; its pending messages were not sent" });
    pending.forget(paneId);
    completions.forget(paneId);
  }
  let holderLostAt = -Infinity;
  // The hub keeps delivery checks separate from the collector's display policy.
  const gate = {
    status: (paneId: string, status: AgentStatus): void => { pending.status(paneId, queueStatus(paneId, status)); },
    baseline: (paneId: string, status: AgentStatus, askedAt: number): void => { pending.baseline(paneId, queueStatus(paneId, status), askedAt); },
    drain: (paneId: string): void => { drainPending(paneId); },
  };
  const collector = startStatusCollector(...statusCollectorArgs({
    onStatus, sessions, broadcastAll, completions, paneStatus, alert, waitingOn, resting, push, logPushError, alertRoster, options, machines, finishes, paneGone, moveStatus, paneMoved, rawSnapshot, gate,
    get waits() { return waits; }, get cards() { return cards; }, get ownStatus() { return ownStatus; }, get verification() { return verification; }, get bridgeAgents() { return bridgeAgents; }, get stopped() { return stopped; },
    get holderLostAt() { return holderLostAt; }, set holderLostAt(next) { holderLostAt = next; },
  }));
  if (!remoteHc) {
    ownStatus.start();
    claudeAgents.start();
    opencodeAgents.start();
    taskAgents.start();
  }
  const waitTimer = setInterval(() => { lifetime.observe(); waitsRanOut(); turns.checkStops(hookRestEnds); }, 1000);
  waitTimer.unref?.();
  /** the panes a page in use shows: its terminal attached (the chat lens's too), or its chat or prompt followed without one */
  const shownPanes = (): Set<string> => {
    const shown = new Set<string>();
    for (const client of present) for (const panes of [client.data.attached.keys(), client.data.conversationWatches, client.data.promptWatches]) for (const paneId of panes) shown.add(paneId);
    return shown;
  };
  let pace: ReturnType<typeof cardPace> = lifetime.store(() => cardPace(remoteHc ? 15 : CARD_UNWATCHED_EVERY, () => cardReading, shownPanes, cardTick), next => { pace = next; });
  const stopCardTimer = (options.cardTimer ?? ((tick) => {
    const timer = setInterval(() => { void tick(); }, CARD_READ_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }))(() => { lifetime.observe(); return pace(); });
  if (!remoteHc) plans.start();

  lifetime.onReplace(() => { closeOpenCodeNative(); forgetTranscriptState(); forgetPromptAsking(); options.resetLocalPaneBindings?.(); service = null; holderLostAt = visitReadAt = -Infinity; });
  const untrackOpenCode = trackVerifiedOpenCodePanes((paneId) => collector.trackPane(paneId), () => collector.refresh(), () => lifetime.capture());
  // The hub owns its timers and trackers. Every shutdown path, including a
  // test or a partial server startup, retires the same set exactly once.
  const tracked = { ...collector, stop() {
    if (stopped) return;
    stopped = true;
    cardsStopped = true;
    lifetime.dispose();
    collector.stop();
    clearInterval(waitTimer);
    stopCardTimer();
    cardFollowUp.clear();
    rests.clear();
    for (const timer of codexLookTimers) clearTimeout(timer);
    codexLookTimers.clear();
    for (const tracker of [agy, codex, omo, letta, claudeAgents, opencodeAgents, taskAgents, plans]) tracker.stop();
    untrackOpenCode();
    stopMutes();
    mutes.stop();
    stopSubmitted();
    stopAnswered();
    stopServed();
  } };

  /**
   * `fresh` is asked of every caller: a wiring that dropped it would make delivery's last checks read an answer up
   * to a poll old, with every test still passing. Read fresh, a rest the queue has on the transcript's word alone,
   * herdr reading the pane at work (restingClaude), ends with a turn begun since the last read, also one a poll read
   * first. A turn herdr tells is not this: a message typed at once still commits into it.
   */
  const queueHeld = (paneId: string, fresh: boolean): boolean => {
    lifetime.observe();
    if (!fresh) return queueStatus(paneId, "idle") === "working";
    if (roster.agent(paneId) !== "claude") return false;
    if (claudeAgents.loopHoldsNow(paneId)) return true;
    return (turns.get(paneId)?.restedOnTranscript || restingClaude(paneId, "claude", "working") !== "working") && !claudeAgents.restsOnNow(paneId);
  };
  /** A page reports a finish as read (services/notify/seen.ts): the alert of the pane's last one hears of it, and a late report of an earlier one is nothing to it. */
  function finishRead(finish: SeenFinish, shown: boolean): void {
    const local = finish.pc === LOCAL_MACHINE;
    const remote = local ? undefined : machines?.list().find((machine) => machine.id === finish.pc)?.snapshot;
    const epoch = local ? finishes.epoch : remote?.finish_epoch;
    const id = local ? finishes.current(finish.pane) : remote?.panes.find((pane) => pane.pane_id === finish.pane)?.finish_id;
    if (epoch !== finish.epoch || id !== finish.id) return;
    // an older page says so of a pane in front of nobody too, as push hears of it (alert-run.ts `read`)
    if (local && shown && present.size > 0) workers?.seen(finish.pane);
    push.finishRead(finish.pane, { shown, marked: local && capabilities().seen === "label" }, finish.pc);
  }
  return { push, finishRead, inUse: (): boolean => present.size > 0, usedTill: (time: number): void => { usedUntil = time; }, lostAt: (): number => holderLostAt, atWork, finishAlertChanged, askChanged, handedChanged,
    get omo() { return omo; },
    get letta() { return letta; },
    get claudeAgents() { return claudeAgents; },
    get opencodeAgents() { return opencodeAgents; },
    get taskAgents() { return taskAgents; },
    get plans() { return plans; },
    /** Of what runs in the pane now, from what is kept: nothing is read for it. */
    contextOf: (paneId: string): PaneContext | null => { const pane = roster.pane(paneId); return pane && roster.change(pane) === null ? views.contextOf(pane) : null; },
    planOf: (paneId: string): PlanSummary | null => { const pane = roster.pane(paneId); return pane && roster.change(pane) === null && plans.known(pane) ? plans.summaryOf(paneId) : null; },
    get cards() { return cards; },
    cardTick, clientSnapshot, passiveSnapshot, deliverySnapshot, currentHerdrLifetime, queueHeld, countVisit, machines, broadcastAll, logPushError, collector: tracked, hookTurn, contextChanged, codexLooks: () => codex.looks(),
    agyLooks: () => agy.settled() };
}
