import type { TailnetPcsOptions } from "../services/machines/tailnet-pcs.ts";
import type { SshCandidatesOptions } from "../services/machines/ssh-candidates.ts";
import { createAlertWebhook } from "../services/notify/alert-webhook.ts";
import { closeSync, openSync, readSync } from "node:fs";
import { basename, join } from "node:path";
import type { RelaySocket } from "../../../packages/mux/relay-channel.ts";
import type { AgentStatus, CoreStatusTime, HerdrPane, PaneContext, PlanSummary, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { alertStatus, paneAlertsMuted, pushPaneTitle } from "../../../packages/protocol/notify-policy.ts";
import { holdsTaskTurn, isTaskAgent } from "../../../packages/protocol/task-agents.ts";
import { AgentTaskStatus } from "../panes/agent-tasks.ts";
import { resolveAgentTasks } from "../panes/agent-task-session.ts";
import { BackgroundWait } from "../panes/background-wait.ts";
import { CardWaits, changedHands, type Roster } from "../panes/card-waits.ts";
import { busyPanes, DESKTOP_ACTIVITY_FILE, trackDesktopActivity } from "../services/desktop-activity.ts";
import { codexOpenRollout, paneCodexHome } from "../agents/codex/codex.ts";
import { ClaudeTurnEnds } from "../agents/claude/claude-turn-ends.ts";
import { CodexTurnEnds } from "../agents/codex/codex-turn-ends.ts";
import { onServedStatus, servedSelection, servedStatus, servedTurnEnd } from "../approvals/codex.ts";
import { startStatusCollector } from "../herdr-host/collector.ts";
import type { TurnEvent } from "../approvals/hub.ts";
import { CompletionTracker } from "../panes/completion.ts";
import { CopilotActivity } from "../panes/copilot-activity.ts";
import { listHcMachines, startMachineBridge } from "../herdr-core/machine-bridge.ts";
import { coreConnection, hcMachine } from "../herdr-core/runtime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { cardPace } from "./card-pace.ts";
import { StatusVerification } from "./status-verification.ts";
import type { SessionManager } from "./session-manager.ts";
import { Finishes } from "../panes/finishes.ts";
import { forgetPaneTranscriptState, forgetTranscriptState } from "../panes/transcript-state.ts";
import { claudePanePid, claudePaneSession } from "../agents/claude/transcript-claude.ts";
import { paneTranscript } from "../panes/transcript-paths.ts";
import { closeOpenCodeNative, releaseOpenCodePane, trackVerifiedOpenCodePanes } from "../panes/opencode-native.ts";
import { opencodeDatabasePath } from "../agents/opencode/opencode.ts";
import { OpencodeSubagentStatus } from "../agents/opencode/opencode-subagents.ts";
import { openCodeServiceOptions, readOpenCodeService } from "../agents/opencode/opencode-service.ts";
import { processStartUpperBoundAsync } from "../platform/process-start.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { createGjcStatus, gjcPanes, gjcTurnAfter, readOmoSnapshot, reconcileProviderStatus } from "../agents/gjc/gjc-status.ts";
import { createLettaStatus, lettaPanes, lettaTitleName } from "../agents/letta/letta-status.ts";
import type { HerdrMachineProfile } from "../services/machines/herdr-profiles.ts";
import { paneGet, paneRead, sessionSnapshot } from "../herdr/client.ts";
import { agyStatusRowAtRest } from "../agents/common/start-screen.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { versionSourceOf } from "../panes/pane-agent.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { paneSessionKey } from "../../../packages/protocol/live-session.ts";
import { storeAgentVersion } from "../agents/common/agent-version.ts";
import { launchedAgents } from "../panes/launched-agents.ts";
import { AgentNews, MachineManager } from "../services/machines/machines.ts";
import { omoPanes } from "../agents/omo/omo.ts";
import { createOmoStatus, OMO_ALIASES, type OmoRest, type OmoStatus } from "../agents/omo/omo-status.ts";
import { ownStatuses } from "../panes/own-status.ts";
import type { OrderSequence } from "../platform/order-sequence.ts";
import type { PendingInputs } from "../panes/pending-input.ts";
import type { PreferenceStore } from "../services/preferences.ts";
import { onChatSubmitted } from "../panes/command-sends.ts";
import { forgetPromptAsking, type OmpLookups, promptWaitEnded } from "../panes/prompt-askings.ts";
import { currentPrompt, onPromptAnswering, waitingCard } from "../panes/prompt-read.ts";
import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import { createPushService, defaultStateDir } from "../services/notify/push.ts";
import type { AlertTiming } from "../services/notify/push-payload.ts";
import { SessionPlans } from "../panes/session-plan.ts";
import { readStatuslineContext } from "../agents/claude/statusline.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import type { Telemetry } from "../services/telemetry.ts";
import type { VisitPane } from "../services/telemetry-records.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { UsageService } from "../services/usage/usage.ts";
import { broadcastMessage, type Client } from "./connections.ts";
import type { TelemetryIngress, TelemetrySurface } from "../../../packages/protocol/telemetry.ts";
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

export function createStatusHub<Owner, Lease>({ options, sessions, devices, preferences, clients, present, pending, drainPending, holdPendingPane, paneMoved, usage, usageLogin }: {
  options: {
    stateDir?: string;
    codexHome?: string;
    telemetry?: Telemetry;
    machines?: boolean;
    relayPcSocket?: (url: string) => RelaySocket;
    relayPcDirectSocket?: (url: string) => RelaySocket;
    pcUpdateTimings?: { pollMs?: number; startMs?: number; checkMs?: number; offerMs?: number };
    tailnetPcs?: TailnetPcsOptions;
    sshCandidates?: SshCandidatesOptions;
    herdrProfiles?: () => Promise<HerdrMachineProfile[]>;
    alertTiming?: Partial<AlertTiming>;
    serverId?: () => string | undefined;
    pushLoopbackHttp?: boolean;
    backgroundWait?: { grace: number; limit: number };
    statusNow?: () => number;
    desktopActivity?: boolean;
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
  usage: UsageService;
  usageLogin: UsageLoginService;
}) {
  const { lifetime, currentHerdrLifetime } = sessions;
  const canDeliver = (id: string | null | undefined): boolean => id === null || (id === undefined ? !devices.gated : devices.has(id));
  const alertWebhook = createAlertWebhook({ stateDir: options.stateDir ?? defaultStateDir(), canDeliver });
  const push = lifetime.register(createPushService({
    stateDir: options.stateDir ?? defaultStateDir(),
    webhook: alertWebhook,
    serverId: options.serverId,
    timing: options.alertTiming,
    now: options.statusNow,
    loopbackHttp: options.pushLoopbackHttp === true,
    canDeliver,
    // a device paired to watch gets the alert, never its answer buttons
    canAnswer: (id) => id === null || (id === undefined ? !devices.gated : devices.canDrive(id)),
    lookupPrompt: (paneId, signal) => currentPrompt(paneId, { codexHome: options.codexHome, openCodeStateDir: options.openCodeStateDir, openCodeState: options.openCodeState, signal }),
    inUse: () => present.size > 0,
    muted: (machineId, paneId) => paneAlertsMuted(preferences.get().muted_panes, machineId, paneId),
    localLifetime: () => lifetime.capture(),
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
  const finishes = new Finishes(lifetime);
  lifetime.register(pending, input => input.replaced(holdPendingPane));
  lifetime.register(usageLogin, login => login.forgetPanes());
  const remoteHc = hcMachine() !== null;
  let omo: OmoStatus = lifetime.store(current => createOmoStatus({
    discover: (panes) => remoteHc ? Promise.resolve(new Map()) : omoPanes(panes),
    snapshot: sessionSnapshot,
    onChange: (paneId, derived, background, turn, rest) => { if (current()) omoChanged(paneId, derived, background, turn, rest); },
    onFound: (paneId, again) => { if (!current()) return; completions.adopt(paneId, "omo", OMO_ALIASES); if (!again) waits.forget(paneId); },
  }), next => { omo = next; if (!remoteHc) next.start(); }, old => old.stop());
  const omoSnapshot = () => readOmoSnapshot(sessionSnapshot, omo, lifetime.capture());
  let gjc: OmoStatus = lifetime.store(current => createGjcStatus({
    discover: (panes) => remoteHc ? Promise.resolve(new Map()) : gjcPanes(panes),
    snapshot: omoSnapshot,
    onChange: (paneId, derived, background, turn, rest) => { if (current()) gjcChanged(paneId, derived, turn, rest, "gjc", background); },
    // a gjc found anew counts its jobs from nothing: what a gjc left before is not its wait
    onFound: (paneId, again) => { if (!current()) return; completions.adopt(paneId, "gjc", []); if (!again) forgetGjcWait(paneId); },
    onLost: (paneId) => { if (current()) gjcLost(paneId); },
  }, omo), next => { gjc = next; if (!remoteHc) next.start(); }, old => old.stop());
  const lettaTitled = lifetime.map<string, AgentStatus>();
  const lettaRests = lifetime.map<string, { path: string; title: string; rest: OmoRest }>();
  const sameLettaApproval = (paneId: string, saved: { path: string; title: string }): boolean => {
    const path = letta.pathOf(paneId);
    // A peer can make the transcript temporarily ambiguous without ending the title's approval.
    return lettaTitleName(lastPanes.get(paneId)) === saved.title && (path === null || path === saved.path);
  };
  let titleReads = 0;
  let titleApplied = 0;
  let letta: OmoStatus = lifetime.store(current => createLettaStatus({
    discover: (panes) => !remoteHc && capabilities().agents === "reported" ? lettaPanes(panes) : Promise.resolve(new Map()),
    snapshot: omoSnapshot,
    onChange: (paneId, derived, _background, turn, rest) => {
      if (!current()) return;
      if (lettaTitled.get(paneId) !== "blocked") { gjcChanged(paneId, derived, turn, rest, "letta"); return; }
      if (turn) {
        const path = letta.pathOf(paneId);
        if (path !== null && rest !== undefined && derived !== "working") {
          lettaRests.set(paneId, { path, title: lettaTitleName(lastPanes.get(paneId)), rest });
        }
        else lettaRests.delete(paneId);
      }
    },
    onFound: (paneId) => { if (current()) completions.adopt(paneId, "letta", []); },
  }, gjcTurnAfter), next => { letta = next; if (!remoteHc) next.start(); }, old => old.stop());
  let ownStatus: ReturnType<typeof ownStatuses> = lifetime.store(() => ownStatuses([{ agent: "omo", status: omo, wraps: true }, { agent: "gjc", status: gjc, wraps: true }, { agent: "letta", status: letta, wraps: false }]), next => { ownStatus = next; });
  let waits: BackgroundWait = lifetime.store(() => new BackgroundWait(options.statusNow ?? Date.now, options.backgroundWait), next => { waits = next; });
  /**
   * GJC's waits on the jobs its turns left running (gjcChanged), kept apart from `waits`, which the other agents'
   * trackers share: nothing GJC reads, a late discovery included, ends or holds another agent's wait, nor theirs GJC's.
   * Each is held for the gjc process and session whose transcript counted its jobs (`gjcLives`) and no other.
   */
  let gjcWaits: BackgroundWait = lifetime.store(() => new BackgroundWait(options.statusNow ?? Date.now, options.backgroundWait), next => { gjcWaits = next; });
  const gjcLives = lifetime.map<string, { path: string | null; startedAt: number | null }>();
  /** the same gjc: the same session, and the same process unless a start could not be read */
  const sameGjc = (a: { path: string | null; startedAt: number | null }, b: { path: string | null; startedAt: number | null }): boolean =>
    a.path === b.path && (a.startedAt === null || b.startedAt === null || a.startedAt === b.startedAt);
  const gjcWaiting = (paneId: string): boolean => {
    const life = gjc.lifeOf(paneId);
    const counted = gjcLives.get(paneId);
    return life !== undefined && counted !== undefined && sameGjc(counted, life) && gjcWaits.waiting(paneId);
  };
  const forgetGjcWait = (paneId: string): void => { gjcWaits.forget(paneId); gjcLives.delete(paneId); };
  /** whether a pane at rest waits on background work: its agent tracker's wait, or GJC's */
  const waitingOn = (paneId: string): boolean => waits.waiting(paneId) || gjcWaiting(paneId);
  /** herdr-core panes whose agent asks on screen what it did not report (apps/host/panes/card-waits.ts); read with state of their own, as a prompt watch is */
  let cardOpenCode: OpenCodePromptState = lifetime.store(() => new OpenCodePromptState(), next => { cardOpenCode = next; });
  let cardOmp: OmpLookups = lifetime.store(() => new Map(), next => { cardOmp = next; });
  let cards: CardWaits = lifetime.store(current => new CardWaits(
    (pane, panes) => waitingCard(pane, panes, { codexHome: options.codexHome, openCodeStateDir: options.openCodeStateDir, openCodeState: cardOpenCode, ompLookups: cardOmp }),
    (paneId, waiting) => { if (current()) cardChanged(paneId, waiting); },
  ), next => { cards = next; });
  /** The status a client and an alert are told for what the pane's agent reported: a card it waits on first, then a failure told of it (displayStatus). */
  const shownStatus = (paneId: string, status: AgentStatus): AgentStatus => cards.status(paneId, displayStatus(paneId, status));
  const alert = (paneId: string, status: AgentStatus): void => {
    // an Agy rest its screen told, its tasks not counted yet, alerts as working until they are (agyAlertHeld)
    const held = agyAlertHeld(paneId);
    if (held) agyAlertsHeld.add(paneId); else agyAlertsHeld.delete(paneId);
    if (!held && agyTurnAlertedEarly(paneId, status)) return;
    const reported = displayStatus(paneId, held ? alertStatus(status, true) : status);
    push.onStatus(paneId, cards.status(paneId, reported), "local", reported).catch(logPushError);
  };
  const lastPanes = lifetime.map<string, HerdrPane>();
  let rosterKnown = false;
  lifetime.onReplace(() => { rosterKnown = false; options.openCodeState?.clear(); });
  let settling: string | null = null;
  const agentNow = lifetime.map<string, string | null>();
  const agentRead = lifetime.map<string, number>();
  /** when (opencodeAgents.beginRead) each pane's agent was last told gone: a snapshot read begun before then names it to no card read */
  const agentExited = lifetime.map<string, number>();
  /** when each pane closed, until a snapshot read begun after it is in: one begun before lists it to no card read */
  const paneClosed = lifetime.map<string, number>();
  /**
   * How many times each pane's agent, or its session, was told to be another, by an event or a snapshot, a change back
   * to the one before counted too: a card read begun under an earlier count is of an agent that left (apps/host/panes/card-waits.ts)
   */
  const agentLifetime = lifetime.map<string, number>();
  /** last reported session of each pane's current agent; kept when a snapshot omits `agent_session`, cleared on exit/change/close */
  const agentSession = lifetime.map<string, NonNullable<HerdrPane["agent_session"]>>();
  /** when (opencodeAgents.beginRead) each pane's agent last changed or exited: snapshots begun before then cannot restore an older session or bump lifetime */
  const agentChangedAt = lifetime.map<string, number>();
  let copilotActivity: CopilotActivity = lifetime.store(() => new CopilotActivity(), next => { copilotActivity = next; }, old => old.stop());
  const handsChanged = (paneId: string): void => { copilotActivity.forget(paneId); agentLifetime.set(paneId, (agentLifetime.get(paneId) ?? 0) + 1); };
  const eventAgent = lifetime.map<string, { agent: string | null; since: number }>();
  const statusNow = options.statusNow ?? Date.now;
  function newLifetime(paneId: string, keep: string | null): void {
    const held = waits.waiting(paneId);
    const seen = eventAgent.get(paneId);
    if (keep !== null && seen?.agent === keep) waits.resetBefore(paneId, seen.since); else waits.reset(paneId);
    claudeAgentsChanged(paneId, 0, 0, null, held);
  }
  let service: { pid: number; started: number | null } | null = null;
  let claudeAgents: ClaudeSubagentStatus = lifetime.store(current => new ClaudeSubagentStatus({
    resolve: claudePaneSession,
    pid: claudePanePid,
    onReset: (paneId) => {
      if (!current()) return;
      const agent = agentNow.get(paneId) ?? null;
      if (owns(paneId, "claude")) newLifetime(paneId, agent === "claude" ? null : agent);
    },
    onChange: (paneId, running, turnRunning, promptAt) => {
      if (!current()) return;
      if (agentNow.get(paneId) !== "claude" || !owns(paneId, "claude")) return;
      claudeAgentsChanged(paneId, running, turnRunning, promptAt, false, "claude");
      if (paneId !== settling) tellQueue(paneId);
    },
  }), next => { claudeAgents = next; if (!remoteHc) next.start(); }, old => old.stop());
  function tellQueue(paneId: string): void {
    const status = completions.current(paneId);
    if (status !== undefined && pending.current(paneId) !== queueStatus(paneId, status)) { pending.status(paneId, queueStatus(paneId, status)); drainPending(paneId); }
  }
  const heard = lifetime.map<string, AgentStatus>();
  /**
   * Claude panes a snapshot read at rest on the transcript's word alone, herdr reading them at work, until herdr's word
   * is rest, by an event or a read: each told only by the newest word on the pane (agentRead)
   */
  const restedOnTranscript = lifetime.set<string>();
  /**
   * Claude and Copilot panes whose turn the Stop hook of an agent this server started told ended (apps/host/approvals/
   * claude.ts, copilot.ts), herdr still reading them at work, with where the session's transcript ended at that Stop: at
   * rest on the hook's word until herdr reads the rest, or a working it tells anew, or the UserPromptSubmit hook tells a
   * turn began, or the agent answers again in the transcript (another Stop hook, the user's or a plugin's, kept the turn
   * going: hookTurnWentOn).
   */
  const stoppedOnHook = lifetime.map<string, { kind: "claude" | "copilot"; path: string; id: string; size: number }>();
  /**
   * The prompts each Claude pane's UserPromptSubmit hook told of whose turn no Stop has ended yet, oldest first, since
   * herdr last told the pane at rest: Claude tells a prompt typed under a turn as it is queued, before that turn's Stop
   * (2.1.330), and a turn may take it in and end once for both. A Stop ends its own prompt and those before it; only one
   * that leaves none open is the rest, and one for a prompt not open (late, after herdr's rest) tells nothing.
   */
  const hookPrompts = lifetime.map<string, (string | null)[]>();
  /**
   * Copilot panes whose UserPromptSubmit hook told a prompt that no Stop has ended yet. Copilot tells a prompt only as a
   * turn takes it in (1.0.109), so the latest is the turn that runs: a turn that failed with no Stop is over by then.
   */
  const copilotPrompted = lifetime.set<string>();
  /** the prompts herdr's rest dropped from hookPrompts with no Stop: their Stop, if it comes, is late and ends nothing */
  const droppedPrompts = lifetime.map<string, Set<string>>();
  /** Only the latest prompt from this rest can still supply a failure for it. Older IDs remain Stop tombstones. */
  const lateClaudeFailure = lifetime.map<string, string>();
  const dropPrompts = (paneId: string, ready: boolean): void => {
    const open = (hookPrompts.get(paneId) ?? []).filter((prompt): prompt is string => prompt !== null);
    hookPrompts.delete(paneId);
    const last = open.at(-1);
    if (ready && last !== undefined) lateClaudeFailure.set(paneId, last);
    else if (!ready) lateClaudeFailure.delete(paneId);
    if (open.length > 0) droppedPrompts.set(paneId, new Set([...(droppedPrompts.get(paneId) ?? []), ...open].slice(-16)));
  };
  /** A Copilot pane at rest on its Stop hook's word alone, herdr still reading it at work. */
  const restingCopilot = (paneId: string, agent: string | null | undefined, status: AgentStatus): AgentStatus =>
    agent === "copilot" && status === "working" && agentNow.get(paneId) === "copilot" && stoppedOnHook.get(paneId)?.kind === "copilot" ? "idle" : status;
  /** The status a pane shows: Claude's, Copilot's and Agy's rests herdr does not read yet (restingClaude, restingCopilot, restingAgy). */
  const resting = (paneId: string, agent: string | null | undefined, status: AgentStatus): AgentStatus =>
    agent === "copilot" ? restingCopilot(paneId, agent, status) : agent === "agy" ? restingAgy(paneId, status) : restingClaude(paneId, agent, status);
  /**
   * Agy reports working (to herdr-core) while a background task it started runs, back at its prompt. Its screen tells: a
   * status row reading `? for shortcuts` is at rest (start-screen.ts agyStatusRowAtRest). While Agy reports working its
   * screen is looked at every AGY_LOOK_MS, so the wait on its tasks (BackgroundWait) holds the pane as it does Claude's.
   * Only the newest read of the looks under way counts: one of looks a later status ended (another turn, a closed pane,
   * another agent) or older than a read already taken changes nothing. A read that fails, or a screen that tells neither
   * (a dialog, a scrolled view), drops the rest and leaves herdr's word.
   */
  /** each Agy pane its screen reads at rest, and since when */
  const agyAtRest = lifetime.map<string, number>();
  // a replaced herdr names no pane of the last one: each look of it ends with it, its timer stopped before the map is
  // emptied in the same reset, so no timer of the last herdr looks at a pane of that id in the new one
  const agyLooks = lifetime.register(new Map<string, { timer: ReturnType<typeof setInterval>; issued: number; taken: number }>(), (looks) => {
    for (const look of looks.values()) clearInterval(look.timer);
    looks.clear();
  });
  const AGY_LOOK_MS = 2_000;
  function restingAgy(paneId: string, status: AgentStatus): AgentStatus {
    return status === "working" && agentNow.get(paneId) === "agy" && agyAtRest.has(paneId) ? "idle" : status;
  }
  /**
   * The rest an Agy's screen tells shows at once, but its done alert waits on the pane's task count: a task started in
   * the turn can run while it is not counted yet (the session's lookup under way), and an alert of work finished cannot
   * be taken back. So while the count is not read, the alert takes the rest for working; once it is read,
   * BackgroundWait holds the alert as long as a task runs (WAIT_LIMIT_MS at most), and with none the rest is alerted
   * then, once. A count unread for AGY_COUNT_WAIT_MS, its lookup under way, not made or failed, holds it no longer, so
   * it is never lost; that done may come early, as a task nothing has counted may still run.
   */
  const AGY_COUNT_WAIT_MS = 60_000;
  const agyAlertsHeld = lifetime.set<string>();
  function agyAlertHeld(paneId: string): boolean {
    const since = agyAtRest.get(paneId);
    return since !== undefined && agentNow.get(paneId) === "agy" && taskAgents.countRead(paneId, "agy") !== true
      && (options.statusNow ?? Date.now)() - since < AGY_COUNT_WAIT_MS;
  }
  /**
   * An Agy turn alerted done before its count was read (AGY_COUNT_WAIT_MS ran out), and when the rest it alerted began
   * (`restAt`). A task the count finds after that still belongs to the turn already alerted: its wait (working) and its
   * end (done) are not alerted again, nor a turn Agy goes on with on its notice, until a turn of its own begins: a
   * question (blocked), another agent, or a prompt the person typed after that rest began (the count's promptAt, Agy's
   * last USER_INPUT), once the pane leaves that rest for it. The turn's own prompt came before its rest; and the alert went out only once the rest had lasted
   * AGY_COUNT_WAIT_MS, so a prompt typed after it is recorded at least that long after the rest began. Agy records its
   * USER_INPUT to the second, and the rest's start (not the alert's time) keeps those a minute apart, a prompt typed
   * in the very second of the alert included. Until the count is read (`read`) nothing tells such a turn from the one
   * alerted, and every alert goes out as before.
   */
  const agyEarlyDone = lifetime.map<string, { restAt: number; read: boolean }>();
  function agyTurnAlertedEarly(paneId: string, status: AgentStatus): boolean {
    const early = agyEarlyDone.get(paneId);
    if (early === undefined) return false;
    if (status === "blocked" || agentNow.get(paneId) !== "agy") {
      agyEarlyDone.delete(paneId);
      return false;
    }
    // a prompt read while the pane still shows that rest ends that turn's wait, which is no alert of its own: the
    // person's turn begins with the work it starts
    const promptAt = waits.promptAt(paneId);
    if (promptAt !== null && promptAt > early.restAt && (status === "working" || agyAtRest.get(paneId) !== early.restAt)) {
      agyEarlyDone.delete(paneId);
      return false;
    }
    return early.read;
  }
  /** a held Agy alert whose count is read now, or that waited long enough: its rest is alerted (alert() lets it go) */
  function agyAlertReleased(paneId: string): void {
    if (!agyAlertsHeld.has(paneId) || agyAlertHeld(paneId)) return;
    const status = completions.current(paneId);
    if (status === undefined) { agyAlertsHeld.delete(paneId); return; }
    const told = alertStatus(status, waitingOn(paneId));
    const restAt = agyAtRest.get(paneId);
    const early = restAt !== undefined && taskAgents.countRead(paneId, "agy") !== true && told !== "working" && told !== "blocked";
    alert(paneId, told);
    if (early) agyEarlyDone.set(paneId, { restAt, read: false });
  }
  function forgetAgyLook(paneId: string): void {
    const look = agyLooks.get(paneId);
    if (look !== undefined) clearInterval(look.timer);
    agyLooks.delete(paneId);
    agyAtRest.delete(paneId);
    agyAlertsHeld.delete(paneId);
  }
  // the reads under way, for a test to wait on (agyLooks)
  const agyReads = lifetime.set<Promise<void>>();
  function lookAtAgy(paneId: string): void {
    const look = agyLooks.get(paneId);
    if (look === undefined) return;
    const read = readAgyScreen(paneId, look, ++look.issued);
    agyReads.add(read);
    void read.finally(() => agyReads.delete(read));
  }
  async function readAgyScreen(paneId: string, look: { issued: number; taken: number }, number: number): Promise<void> {
    let atRest: boolean | null;
    try { atRest = agyStatusRowAtRest((await paneRead({ paneId, source: "detection", format: "text" })).text); } catch { atRest = null; }
    // looks ended or begun again since, or a newer read already taken: this one tells nothing now
    if (stopped || agyLooks.get(paneId) !== look || number <= look.taken || agentNow.get(paneId) !== "agy") return;
    look.taken = number;
    if ((atRest === true) === agyAtRest.has(paneId)) return;
    if (atRest === true) agyAtRest.set(paneId, (options.statusNow ?? Date.now)()); else agyAtRest.delete(paneId);
    reportStatus(paneId, restingAgy(paneId, "working"), "agy");
  }
  /** Agy read working (an event or a snapshot): its screen is looked at until it reads something else; any other agent or status ends the looks. */
  function hearAgy(paneId: string, agent: string | null | undefined, status: AgentStatus): void {
    if (agent !== "agy" || status !== "working") { forgetAgyLook(paneId); return; }
    if (agyLooks.has(paneId)) return;
    agyLooks.set(paneId, { timer: setInterval(() => lookAtAgy(paneId), AGY_LOOK_MS), issued: 0, taken: 0 });
    lookAtAgy(paneId);
  }
  /**
   * Claude keeps its busy title up while a background subagent works after its turn ended, and herdr reads `working` (#2069).
   * Nor is a turn its Stop hook ended still at work.
   */
  function restingClaude(paneId: string, agent: string | null | undefined, status: AgentStatus): AgentStatus {
    if (agent !== "claude" || agentNow.get(paneId) !== "claude") return status;
    if (status !== "working" || ownStatus.wraps(paneId)) return status;
    return claudeAgents.restsOn(paneId) || stoppedOnHook.has(paneId) ? "idle" : status;
  }
  /**
   * Its working event may be a turn the transcript does not show yet (ClaudeSubagentStatus.busy), even with no
   * idle before it: the subagents' spinner keeps herdr at working across turns.
   */
  function hearClaude(paneId: string, agent: string | null | undefined, status: AgentStatus, event: boolean): void {
    if (agent !== "claude" || status !== "working") restedOnTranscript.delete(paneId);
    const stopped = stoppedOnHook.get(paneId);
    if (stopped !== undefined && (agent !== stopped.kind || status !== "working" || event)) stoppedOnHook.delete(paneId);
    if (agent !== "claude") { hookPrompts.delete(paneId); droppedPrompts.delete(paneId); }
    if (agent !== "claude" || (event && status === "working")) lateClaudeFailure.delete(paneId);
    else if (event && status !== "working") dropPrompts(paneId, atRest(status));
    // a Copilot's prompt stays open through its approval wait (blocked); herdr's rest, or another agent, ends it
    if (agent !== "copilot" || (event && atRest(status))) copilotPrompted.delete(paneId);
    // a Copilot's turn its hook ended stands only while herdr reads it at work: what herdr read last is kept for it
    if (agent === "copilot") { heard.set(paneId, status); return; }
    if (agent !== "claude") { heard.delete(paneId); return; }
    const before = heard.get(paneId);
    heard.set(paneId, status);
    if (status === "working" && (event || (before !== undefined && before !== "working"))) claudeAgents.busy(paneId, "herdr");
    else if (status !== "working") claudeAgents.quiet(paneId, event);
  }
  /**
   * The status the pane's queued input goes by: a Claude pane shown at rest while a busy signal
   * whose turn was never written holds it (ClaudeSubagentStatus.holdsQueue) is not ready for it.
   * Nor is one whose turn Claude resumed by itself (a /loop wakeup, a scheduled task, a background
   * task's notice) and no rest was written since, which herdr may still read at rest, or at rest
   * again (loopHolds, #3494): that hold is the transcript's alone, so no word of herdr's begins or
   * ends it.
   */
  function queueStatus(paneId: string, status: AgentStatus): AgentStatus {
    if (agentNow.get(paneId) === "copilot" && stoppedOnHook.get(paneId)?.kind === "copilot" && (status === "idle" || status === "done")) return "working";
    if (agentNow.get(paneId) !== "claude" || (status !== "idle" && status !== "done")) return status;
    // nor one at rest on its Stop hook's word alone: another Stop hook may keep the turn going (hookTurnWentOn), and a
    // queued message typed into it would be taken in mid-turn. herdr's own rest releases it
    if (stoppedOnHook.has(paneId)) return "working";
    return (heard.get(paneId) === "working" && claudeAgents.holdsQueue(paneId)) || claudeAgents.loopHolds(paneId) ? "working" : status;
  }
  const stopSubmitted = onChatSubmitted((paneId, prompt, sentAt) => {
    lifetime.observe();
    if (!prompt || agentNow.get(paneId) !== "claude" || ownStatus.wraps(paneId)) return;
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
    onChange: (paneId, running, turnRunning, promptAt, toggled) => { if (!current()) return; if (owns(paneId, "opencode")) claudeAgentsChanged(paneId, running, turnRunning, promptAt, false, null, toggled); },
  }), next => { opencodeAgents = next; if (!remoteHc) next.start(); }, old => old.stop());
  let taskAgents: AgentTaskStatus = lifetime.store(current => new AgentTaskStatus({
    resolve: resolveAgentTasks,
    onReset: (paneId, agent) => { if (!current()) return; if (holdsTaskTurn(agent) && agentNow.get(paneId) === agent) newLifetime(paneId, null); },
    onChange: (paneId, count, baseline, agent) => {
      if (!current()) return;
      if (agentNow.get(paneId) !== agent || omo.runs(paneId)) return;
      if (holdsTaskTurn(agent)) {
        if (!baseline) waits.restedUnseen(paneId, count.turnRunning, count.promptAt);
        const early = agyEarlyDone.get(paneId);
        if (early !== undefined) early.read = true;
        claudeAgentsChanged(paneId, count.running, count.turnRunning, count.promptAt, false, null, false, count.capped);
        // a status under way tells its own alert (reportStatus)
        if (paneId !== settling) agyAlertReleased(paneId);
      } else {
        const status = completions.current(paneId);
        if (status !== undefined) broadcastAll(paneStatus(paneId, status, { background_tasks: count.running }));
      }
    },
  }), next => { taskAgents = next; if (!remoteHc) next.start(); }, old => old.stop());
  function owns(paneId: string, tracker: "claude" | "opencode"): boolean {
    if (omo.runs(paneId)) return false;
    const agent = agentNow.get(paneId);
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
  // Hook/app-server failures are an overlay for clients and alerts only. The completion tracker also feeds delivery.
  const toldFailures = lifetime.map<string, { agent: "claude" | "codex"; thread?: string; rested: boolean; notified: boolean }>();
  const toldClaudePrompts = lifetime.map<string, Set<string>>();
  const codexAlertTurn = lifetime.map<string, { prompt: string | null; thread: string | undefined; failed: boolean; afterFailure: boolean }>();
  const displayStatus = (paneId: string, status: AgentStatus): AgentStatus =>
    status !== "blocked" && toldFailures.has(paneId) ? "idle" : status;
  // the tracker's failed rest is the agent's that was in the pane when it was first seen, for that stay of the agent:
  // another program there, or none, did not fail, nor did the one that failed once it comes back with no new work. A
  // failed rest the tracker began since (work in between ended the last) is bound anew, read or not in between.
  const failedAgents = lifetime.map<string, { rest: number; agent: string | null; lifetime: number }>();
  const trackedFailure = (paneId: string): boolean => {
    const rest = completions.failure(paneId);
    if (rest === undefined) { failedAgents.delete(paneId); return false; }
    const agent = agentNow.get(paneId) ?? null;
    const lifetime = agentLifetime.get(paneId) ?? 0;
    let bound = failedAgents.get(paneId);
    if (bound?.rest !== rest) failedAgents.set(paneId, bound = { rest, agent, lifetime });
    return bound.agent === agent && bound.lifetime === lifetime;
  };
  // a snapshot's panes say a failed rest where its finishes are numbered (Finishes.snapshot), the overlay's with the tracker's
  finishes.failed = (pane) => (pane.agent_status === "idle" && trackedFailure(pane.pane_id))
    || (pane.agent_status !== "blocked" && toldFailures.get(pane.pane_id)?.agent === pane.agent);
  // the status a client draws stays idle for a failed turn; this says why, for the ones that draw it (HerdrPane.turn_failed)
  const failedRest = (paneId: string, shown: AgentStatus): { turn_failed?: true } =>
    shown === "idle" && (trackedFailure(paneId) || toldFailures.has(paneId)) ? { turn_failed: true } : {};
  function broadcastDisplayStatus(paneId: string, status: AgentStatus): void {
    const shown = shownStatus(paneId, status);
    broadcastAll({ type: "pane-status", pane_id: paneId, agent_status: shown, ...failedRest(paneId, shown),
      ...(waitingOn(paneId) ? { background_wait: true as const } : {}) });
  }
  function tellFailure(paneId: string, agent: "claude" | "codex"): void {
    const thread = agent === "codex" ? servedStatus(paneId)?.threadId : undefined;
    const status = completions.current(paneId);
    toldFailures.set(paneId, { agent, ...(thread === undefined ? {} : { thread }), rested: status === "idle" || status === "done", notified: false });
    broadcastDisplayStatus(paneId, status ?? "idle");
    notifyToldFailure(paneId);
  }
  function notifyToldFailure(paneId: string): void {
    const failure = toldFailures.get(paneId);
    if (failure === undefined || failure.notified || waits.waiting(paneId)
      || completions.current(paneId) === "blocked" || cards.status(paneId, "idle") === "blocked") return;
    failure.notified = true;
    alert(paneId, "idle");
    push.onFailed(paneId).catch(logPushError);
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
    const failure = toldFailures.get(paneId);
    if (failure?.agent === "codex" && failure.thread !== thread) toldFailures.delete(paneId);
    if (codexAlertTurn.get(paneId)?.thread !== thread) codexAlertTurn.delete(paneId);
    plans.servedChanged(paneId);
  });
  const CODEX_LOOK_MS = 1000;
  let codex: CodexTurnEnds = lifetime.store(current => new CodexTurnEnds({
    served: (paneId) => servedTurnEnd(paneId),
    snapshot: () => sessionSnapshot(),
    transcript: (paneId, seen) => paneTranscript(paneId, options.codexHome, seen),
    lastTurnEnd: (path) => codexLastTurnEnd(path),
    ended: (paneId, end) => { if (current()) codexEnded(paneId, end); },
  }), next => { codex = next; });
  /** herdr calls a Codex at rest DONE, idle or `unknown` (codex/unknown at rest, apps/host/panes/completion.ts) */
  const atRest = (status: AgentStatus): boolean => status === "done" || status === "idle" || status === "unknown";
  // A Codex stream error can leave herdr-core reporting unknown. Consult the rollout rather than hold the queue forever.
  const codexTurnOver = (status: AgentStatus): boolean => status === "done" || (status === "unknown" && capabilities().agents === "reported");
  const claudeFailed = lifetime.set<string>();
  let claudeEnds: ClaudeTurnEnds = lifetime.store(() => new ClaudeTurnEnds({
    session: (paneId) => claudeAgents.sessionOf(paneId),
    sessionId: (paneId) => claudeAgents.sessionIdOf(paneId),
    wrapped: (paneId) => ownStatus.wraps(paneId),
    now: statusNow,
  }), next => { claudeEnds = next; });
  const claudeFailHeld = lifetime.map<string, number | null>();
  const claudeWorking = (paneId: string, began: boolean): void => {
    claudeFailed.delete(paneId);
    claudeFailHeld.delete(paneId);
    if (began) claudeEnds.began(paneId); else claudeEnds.forget(paneId);
  };
  function claudeFailedAlert(paneId: string): void {
    if (waits.waiting(paneId)) { claudeFailHeld.set(paneId, waits.promptAt(paneId)); return; }
    claudeFailHeld.delete(paneId);
    push.onFailed(paneId).catch(logPushError);
  }
  function claudeFailHeldEnds(paneId: string): void {
    notifyToldFailure(paneId);
    if (!claudeFailHeld.has(paneId) || waits.waiting(paneId) || !claudeFailed.has(paneId) || completions.current(paneId) !== "idle") return;
    claudeFailedAlert(paneId);
  }
  function claudeLate(paneId: string): void {
    const told = completions.current(paneId);
    if (told === undefined || told === "working" || told === "blocked") return;
    const end = claudeEnds.rest(paneId);
    if (end === "answered") claudeEnds.settled(paneId);
    if (end === "answered" && claudeFailed.delete(paneId)) {
      claudeFailHeld.delete(paneId);
      const status = completions.observe(paneId, "idle", "claude", "answered");
      pending.status(paneId, queueStatus(paneId, status)); drainPending(paneId);
      waits.status(paneId, status);
      broadcastAll(paneStatus(paneId, status));
      alert(paneId, alertStatus(status, waits.waiting(paneId)));
      return;
    }
    if (end !== "failed" || claudeFailed.has(paneId)) return;
    claudeFailed.add(paneId);
    const status = completions.observe(paneId, "idle", "claude", "failed");
    pending.status(paneId, queueStatus(paneId, status)); drainPending(paneId);
    waits.status(paneId, status);
    broadcastAll(paneStatus(paneId, status));
    alert(paneId, alertStatus(status, waits.waiting(paneId)));
    if (!toldFailures.has(paneId)) claudeFailedAlert(paneId);
  }
  /** herdr calls such a pane's rest DONE as it calls any finish it did not see, or `unknown`: it is at rest, and READY */
  const failedRests = (snapshot: SessionSnapshot): SessionSnapshot => {
    if (!codex.anyFailed && claudeFailed.size === 0) return snapshot;
    const failed = (pane: { pane_id: string; agent?: string | null }) => (pane.agent === "codex" && codex.failed(pane.pane_id)) || (pane.agent === "claude" && claudeFailed.has(pane.pane_id));
    const rest = (pane: { pane_id: string; agent?: string | null; agent_status: AgentStatus }) => failed(pane) && (pane.agent_status === "done" || pane.agent_status === "unknown");
    return { ...snapshot, panes: snapshot.panes.map((pane) => rest(pane) ? { ...pane, agent_status: "idle" } : pane), agents: snapshot.agents.map((agent) => rest(agent) ? { ...agent, agent_status: "idle" } : agent) };
  };
  /** the hub stopped: no snapshot refresh or timer starts after stop(), and a read under way drops its follow-up RPCs */
  let stopped = false;
  const snapshotHub: RawSnapshotHub = {
    options, lifetime, remoteHc, completions, lastPanes, agentRead, paneClosed, agentExited, agentChangedAt, agentLifetime, agentSession, agentNow, lettaTitled, lettaRests, eventAgent, heard, restedOnTranscript, stoppedOnHook, hookPrompts, copilotPrompted, droppedPrompts, lateClaudeFailure, toldClaudePrompts, toldFailures, codexAlertTurn, atRest, codexTurnOver, claudeLate, failedRests, handsChanged, sameLettaApproval, gjcChanged, hearClaude, hearAgy, forgetAgyLook, restingClaude,
    knowRoster: () => { rosterKnown = true; },
    nextTitleRead: () => ++titleReads,
    get titleApplied() { return titleApplied; }, set titleApplied(next) { titleApplied = next; },
    get stopped() { return stopped; }, get codex() { return codex; }, get opencodeAgents() { return opencodeAgents; }, get omo() { return omo; }, get gjc() { return gjc; }, get letta() { return letta; }, get ownStatus() { return ownStatus; }, get claudeEnds() { return claudeEnds; }, get claudeAgents() { return claudeAgents; }, get plans() { return plans; }, get taskAgents() { return taskAgents; },
  };
  const rawSnapshot = (current?: () => boolean): Promise<SessionSnapshot> => readRawSnapshot(snapshotHub, current);
  const backgroundOf = (paneId: string): number => {
    const wrapper = ownStatus.wrapper(paneId);
    if (wrapper !== null) return wrapper.status.backgroundOf(paneId);
    const agent = agentNow.get(paneId);
    if (isTaskAgent(agent)) return taskAgents.countOf(paneId, agent);
    if (agent === "claude") return claudeAgents.countOf(paneId);
    if (agent === "opencode") return opencodeAgents.countOf(paneId);
    return 0;
  };
  const { clientSnapshot, passiveSnapshot, deliverySnapshot } = sessions.snapshots({
    get stopped() { return stopped; },
    orderSequence: options.orderSequence,
    read: current => completions.readSnapshot(async () => {
      const raw = await rawSnapshot(current);
      if (!current()) return raw;
      return { ...raw, panes: raw.panes.map((pane) => ({ ...pane, agent_status: resting(pane.pane_id, pane.agent, pane.agent_status) })) };
    }, undefined, current),
    delivery: snapshot => finishes.snapshot({
      ...snapshot,
      panes: snapshot.panes.map((pane) => {
        const background = backgroundOf(pane.pane_id);
        const waiting = waitingOn(pane.pane_id);
        const plan = plans.summaryOf(pane.pane_id);
        const context = options.hookContextOf?.(pane.pane_id, pane.agent) ?? plans.contextOf(pane.pane_id);
        return background > 0 || waiting || plan !== null || context !== null ? { ...pane, ...(background > 0 ? { background_tasks: background } : {}), ...(waiting ? { background_wait: true as const } : {}), ...(plan !== null ? { plan } : {}), ...(context !== null ? { context } : {}) } : pane;
      }),
    }, completions),
    passive(raw) {
      // A wait herdr reports now is never hidden behind an older recorded status (a tracker's or a completion's): a passive
      // read commits nothing, so it cannot tell a newer event from a stale one, and the fresh blocked wins. It is taken
      // from the raw rows, before any overlay replaces it.
      const freshBlocked = new Set([...raw.panes, ...raw.agents].filter((row) => row.agent_status === "blocked").map((row) => row.pane_id));
      const named = failedRests(ownStatus.apply(raw));
      const projectedStatus = (pane: { pane_id: string; agent?: string | null; agent_status: AgentStatus }): AgentStatus =>
        freshBlocked.has(pane.pane_id) ? "blocked" : completions.current(pane.pane_id) ?? resting(pane.pane_id, pane.agent, pane.agent_status);
      const passiveFailed = (pane: { pane_id: string; agent?: string | null; agent_status: AgentStatus }): boolean => {
        if (pane.agent_status !== "blocked" && toldFailures.get(pane.pane_id)?.agent === pane.agent) return true;
        if (pane.agent_status !== "idle") return false;
        const rest = completions.failure(pane.pane_id);
        if (rest === undefined) return false;
        const bound = failedAgents.get(pane.pane_id);
        const agent = agentNow.get(pane.pane_id) ?? null;
        const life = agentLifetime.get(pane.pane_id) ?? 0;
        return bound?.rest === rest ? bound.agent === agent && bound.lifetime === life : true;
      };
      const finish_epoch = finishes.epoch;
      return {
        ...named,
        finish_epoch,
        panes: named.panes.map((pane) => {
          const status = projectedStatus(pane);
          const withStatus = status === pane.agent_status ? pane : { ...pane, agent_status: status };
          const background = backgroundOf(pane.pane_id);
          const waiting = waitingOn(pane.pane_id);
          const plan = plans.summaryOf(pane.pane_id);
          const context = options.hookContextOf?.(pane.pane_id, pane.agent) ?? plans.contextOf(pane.pane_id);
          const finish_id = finishes.current(pane.pane_id);
          return {
            ...withStatus,
            finish_id,
            ...(passiveFailed(withStatus) ? { turn_failed: true as const } : {}),
            ...(background > 0 ? { background_tasks: background } : {}),
            ...(waiting ? { background_wait: true as const } : {}),
            ...(plan !== null ? { plan } : {}),
            ...(context !== null ? { context } : {}),
          };
        }),
        agents: named.agents.map((agent) => {
          const status = projectedStatus(agent);
          return status === agent.agent_status ? agent : { ...agent, agent_status: status };
        }),
      };
    },
    display(raw) {
      const snapshot = copilotActivity.apply(raw);
      if (toldFailures.size === 0) return cards.apply(snapshot);
      const display = <T extends { pane_id: string; agent?: string | null; agent_status: AgentStatus }>(pane: T): T =>
        toldFailures.get(pane.pane_id)?.agent === pane.agent ? { ...pane, agent_status: displayStatus(pane.pane_id, pane.agent_status) } : pane;
      return cards.apply({ ...snapshot, panes: snapshot.panes.map(display), agents: snapshot.agents.map(display) });
    },
  });
  let visitReadAt = -Infinity;
  function countVisit(snapshot?: ReturnType<typeof clientSnapshot>, visit: { surface?: TelemetrySurface | undefined; ingress?: TelemetryIngress | undefined } = {}): void {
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
    const source = await paneTranscript(pane.pane_id, options.codexHome, read, undefined, options.opencodeDb).then(versionSourceOf, () => null);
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
  const paneStatus = (paneId: string, status: AgentStatus, about: { background_tasks?: number; plan?: PlanSummary | null; context?: PaneContext | null; core_status_time?: CoreStatusTime } = {}): ServerMessage =>
    ({ type: "pane-status", pane_id: paneId, agent_status: shownStatus(paneId, status), ...failedRest(paneId, shownStatus(paneId, status)), ...finishes.status(paneId, status), ...about, ...(waitingOn(paneId) ? { background_wait: true as const } : {}) });
  const machines = lifetime.register(options.machines === false ? null : new MachineManager(options.stateDir ?? defaultStateDir(), push, completions, clientSnapshot, { restoreReplaced: () => preferences.get().settings.restoreReplacedServer === true, bootId: options.orderSequence?.epoch, localFinishEpoch: () => finishes.epoch, relaySocket: options.relayPcSocket, relayDirectSocket: options.relayPcDirectSocket, serverId: options.serverId, tailnet: options.tailnetPcs, sshCandidates: options.sshCandidates, previewProfile: process.env["OVIS_PREVIEW_PROFILE"] === "1", ...(options.pcUpdateTimings ? { ownUpdate: options.pcUpdateTimings } : {}) }), manager => manager?.resetLocalPanes());
  if (machines && options.herdrProfiles) machines.watchHerdrProfiles(options.herdrProfiles);
  if (machines && capabilities().machines) machines.watchHcMachines(() => listHcMachines(coreConnection()), (machine, signal) => startMachineBridge(machine, options.stateDir ?? defaultStateDir(), signal));

  const desktopActivity = options.desktopActivity === true ? trackDesktopActivity({
    path: join(options.stateDir ?? defaultStateDir(), DESKTOP_ACTIVITY_FILE),
    working: async () => busyPanes((await clientSnapshot()).panes),
  }) : null;

  function broadcastAll(message: ServerMessage): void {
    if (message.type === "pane-status" || message.type === "pane-exited" || message.type === "session-changed") desktopActivity?.changed();
    machines?.localMessage(message);
    broadcastMessage(clients, message);
  }
  /** A broken state file must cost the alert, never the server. */
  const logPushError = (error: unknown): void => { console.error(`web push: ${error instanceof Error ? error.message : String(error)}`); };
  // The registry write succeeded: notify other devices, excluding the originating browser's stream keys.
  devices.onPaired((event, origin) => { push.devicePaired(event, origin).catch(logPushError); });

  function omoChanged(paneId: string, derived: AgentStatus, background: number, turn: boolean, rest: OmoRest | undefined): void {
    if (turn && derived === "working") promptWaitEnded(paneId);
    if (turn) options.telemetry?.paneStatus(paneId, derived);
    const status = turn ? completions.observe(paneId, derived, "omo", rest) : completions.current(paneId) ?? completions.observe(paneId, derived, "omo");
    if (turn) { pending.status(paneId, status); drainPending(paneId); }
    const held = waits.waiting(paneId);
    waits.running(paneId, background, null, false);
    if (turn) waits.status(paneId, status);
    broadcastAll(paneStatus(paneId, status, { background_tasks: background }));
    if (turn || waits.waiting(paneId) !== held) alert(paneId, alertStatus(status, waits.waiting(paneId)));
    if (turn && rest === "failed" && status === "idle") push.onFailed(paneId).catch(logPushError);
  }

  /**
   * A GJC or Letta pane's own turn. A GJC turn that ended while background jobs it started still run (gjc-status.ts
   * `gjcJobsAfter`: their ids on gjc's own list lines, each over at its `async-result`) waits on them as an OmO one
   * does: BG, not DONE, and a finish alerted once they are over. Nothing proves a job gjc wrote no end for still runs,
   * so the wait is held at most WAIT_LIMIT_MS, as a Claude one is. A whole turn read at once shows only in the jobs it
   * left running: their rise at rest is its rest (`restedUnseen`). Another gjc process or session in the pane starts
   * its count anew.
   */
  function gjcChanged(paneId: string, derived: AgentStatus, turn: boolean, rest: OmoRest | undefined, agent: "gjc" | "letta" = "gjc", background = 0): void {
    if (turn && derived === "working") promptWaitEnded(paneId);
    if (turn) options.telemetry?.paneStatus(paneId, derived);
    const status = turn ? completions.observe(paneId, derived, agent, rest) : completions.current(paneId) ?? completions.observe(paneId, derived, agent);
    if (turn) { pending.status(paneId, status); drainPending(paneId); }
    const held = gjcWaiting(paneId);
    if (agent === "gjc") {
      const life = gjc.lifeOf(paneId);
      const counted = gjcLives.get(paneId);
      if (counted !== undefined && (life === undefined || !sameGjc(counted, life))) forgetGjcWait(paneId);
      if (life !== undefined) gjcLives.set(paneId, life);
      if (!turn && derived === "idle") gjcWaits.restedUnseen(paneId, background);
      gjcWaits.running(paneId, background, null, true);
      if (turn) gjcWaits.status(paneId, status);
    }
    broadcastAll(paneStatus(paneId, status, agent === "gjc" ? { background_tasks: background } : {}));
    if (turn || gjcWaiting(paneId) !== held) alert(paneId, agent === "gjc" ? alertStatus(status, waitingOn(paneId)) : status);
    if (turn && rest === "failed" && status === "idle") push.onFailed(paneId).catch(logPushError);
  }

  /**
   * GJC's discovery no longer finds gjc in a pane: what its turn waited on is over, and its count goes with it. Where
   * GJC's wait held the pane, its end is alerted. A pane native OmO took is OmO's to tell.
   */
  function gjcLost(paneId: string): void {
    const told = gjcLives.has(paneId);
    const held = told && gjcWaits.waiting(paneId);
    forgetGjcWait(paneId);
    if (!told || omo.runs(paneId)) return;
    const status = completions.current(paneId);
    if (status === undefined) return;
    broadcastAll(paneStatus(paneId, status, { background_tasks: backgroundOf(paneId) }));
    if (held) alert(paneId, alertStatus(status, waitingOn(paneId)));
  }

  function claudeAgentsChanged(paneId: string, running: number, turnRunning: number, promptAt: number | null, resetHold = false, agent: string | null = null, settled = false, capped = true): void {
    const changed = waits.running(paneId, turnRunning, promptAt, capped, settled) || resetHold;
    const held = claudeFailHeld.get(paneId);
    if (held !== undefined && promptAt !== null && (held === null || promptAt > held)) claudeFailHeld.delete(paneId);
    if (paneId === settling) return;
    if (agent === "claude" && agentNow.get(paneId) === "claude" && !gjc.runs(paneId) && heard.get(paneId) === "working" && (completions.current(paneId) === "working") === (restingClaude(paneId, agent, "working") !== "working")) {
      reportStatus(paneId, restingClaude(paneId, agent, "working"), agent);
      return;
    }
    const status = completions.current(paneId);
    if (status === undefined) return;
    // a pane whose gjc transcript is read shows GJC's count: a Claude or OpenCode session that held it before counts nothing there
    broadcastAll(paneStatus(paneId, status, { background_tasks: gjc.tracks(paneId) ? gjc.backgroundOf(paneId) : running }));
    if (changed) alert(paneId, alertStatus(status, waits.waiting(paneId)));
    if (changed) claudeFailHeldEnds(paneId);
  }

  function waitsRanOut(): void {
    for (const paneId of [...waits.tick(), ...gjcWaits.tick().filter((paneId) => gjcLives.has(paneId))]) {
      const status = completions.current(paneId);
      if (status === undefined) continue;
      broadcastAll(paneStatus(paneId, status));
      alert(paneId, alertStatus(status, waitingOn(paneId)));
      claudeFailHeldEnds(paneId);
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

  let bridgeAgents: AgentNews = lifetime.store(() => new AgentNews(), next => { bridgeAgents = next; });

  function onStatus(paneId: string, read: AgentStatus, agent: string | null, replay?: { before: AgentStatus; agent: string | null; askedAt?: number }, time?: CoreStatusTime): void {
    lifetime.observe();
    // Provider aliases of a recognized OmO are not a change of agent; a shell or another kind is.
    options.observeHookAgent?.(paneId, agent !== null && OMO_ALIASES.includes(agent) && omo.runs(paneId) ? "omo" : agent);
    if (agent !== "opencode" && (!replay || agent || read !== "unknown")) {
      options.openCodeState?.forget(paneId);
      if (!replay) releaseOpenCodePane(paneId);
    }
    const ran = agentNow.get(paneId);
    if (agent !== "copilot") copilotActivity.forget(paneId);
    agentNow.set(paneId, agent);
    // its agent is gone (it exited at its card): the wait goes with it, so does a read of its screen under way, and the
    // status reported now is what shows. The card reads take no agent for it from a snapshot read begun before this,
    // whether a snapshot or only its own status events had named that agent
    if (agent === null) {
      const waited = cards.waiting(paneId);
      cards.forget(paneId);
      agentSession.delete(paneId);
      const last = lastPanes.get(paneId);
      if (ran || last?.agent) {
        const exitedAt = opencodeAgents.beginRead();
        agentExited.set(paneId, exitedAt);
        agentChangedAt.set(paneId, exitedAt);
        handsChanged(paneId);
      }
      if (last?.agent) lastPanes.set(paneId, { ...last, agent: null, agent_session: null });
      if (waited) broadcastAll({ type: "session-changed" });
    }
    const was = settling;
    settling = paneId;
    const resumed = claudeAgents.loopTold(paneId);
    try {
      hearClaude(paneId, agent, read, replay === undefined);
      hearAgy(paneId, agent, read);
      if (agent === "claude") claudeAgents.poll(paneId);
    } finally { settling = was; }
    if (replay === undefined && (agent !== "letta" || read !== "unknown")) {
      lettaTitled.delete(paneId);
      lettaRests.delete(paneId);
    }
    const titled = agent === "letta" && read === "unknown" && capabilities().agents === "reported" && !letta.tracks(paneId) ? lettaTitled.get(paneId) : undefined;
    const raw = resting(paneId, agent, launchedAgents.settle(paneId, titled ?? read));
    void gjc.poll();
    if (letta.runs(paneId) && (agent !== "letta" || (replay === undefined && read !== "unknown"))) letta.ended(paneId);
    void letta.poll();
    if (replay && (omo.runs(paneId) || ownStatus.tracks(paneId) || !completions.replayed(paneId, raw, replay))) {
      if (claudeAgents.loopTold(paneId) !== resumed) tellQueue(paneId);
      return;
    }
    // A sample taken (or begun) before Herdr reported new work cannot describe that turn.
    if (agent === "copilot" && read === "working") copilotActivity.forget(paneId);
    if (reconcileProviderStatus(omo, gjc, { pane_id: paneId, agent })) completions.forget(paneId);
    // herdr names another agent there: GJC's wait goes with gjc, and the status reported now is what shows
    if (!gjc.runs(paneId)) forgetGjcWait(paneId);
    const named = [{ pane_id: paneId, agent: ownStatus.wrapper(paneId)?.agent ?? agent }];
    if (machines) machines.localAgents(named); else bridgeAgents.hear(named);
    const readAt = opencodeAgents.beginRead();
    if (named[0]!.agent && changedHands({ agent: ran }, named[0]!)) {
      handsChanged(paneId);
      agentSession.delete(paneId);
      agentChangedAt.set(paneId, readAt);
      const last = lastPanes.get(paneId);
      if (last?.agent_session) lastPanes.set(paneId, { ...last, agent_session: null });
    }
    agentNow.set(paneId, named[0]!.agent ?? null);
    agentRead.set(paneId, readAt);
    if (eventAgent.get(paneId)?.agent !== (named[0]!.agent ?? null)) eventAgent.set(paneId, { agent: named[0]!.agent ?? null, since: statusNow() });
    // herdr says `claude/idle` for an OmO pane whatever it does, and a provider child's work for
    // a GJC one while its transcript is tracked: their own status stands, and no Claude turn waits there
    // (an OmO pane's wait on its background tasks is omoChanged's)
    if (omo.tracks(paneId)) return;
    if (gjc.tracks(paneId) || letta.tracks(paneId)) {
      waits.forget(paneId);
      return;
    }
    reportStatus(paneId, raw, agent, { askedAt: replay?.askedAt, time });
  }

  /**
   * A herdr-core pane began or stopped waiting on a card its agent did not report: shown and alerted as blocked, then
   * as what the agent's reports make it (the turn, its finish included, is counted from those alone). A pane whose agent
   * reports blocked itself is left as it said. Web push hears the status before the wait first, so the wait is news and
   * alerts, not a first sighting. Another card in a waited one's place comes as that wait's end and a new beginning: push
   * hears the agent's own status between the two, so the new card alerts as any other.
   */
  function cardChanged(paneId: string, waiting: boolean): void {
    if (!waiting) drainPending(paneId);
    const status = completions.current(paneId) ?? lastPanes.get(paneId)?.agent_status ?? "unknown";
    if (status === "blocked") return;
    const told = alertStatus(status, waitingOn(paneId));
    if (waiting) push.assume(paneId, told);
    broadcastAll(paneStatus(paneId, status));
    alert(paneId, told);
    // the rows say what it waits on from the next snapshot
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
    const agent = agentNow.get(pane.pane_id) ?? pane.agent ?? null;
    const kept = agentSession.get(pane.pane_id);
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
    all: () => [...lastPanes.values()].map(cardPane),
    pane: (paneId) => { const pane = cardsStopped ? undefined : lastPanes.get(paneId); return pane && cardPane(pane); },
    lifetime: (paneId) => agentLifetime.get(paneId) ?? 0,
  };
  /**
   * Read: a pane whose agent works or has reported nothing (Codex's question, Claude Code's folder trust), and one that
   * waits; never an agent at rest or one that reports blocked itself. The panes are the newest snapshot's, with each
   * agent and status as its own reports made them since, so no snapshot is taken for a read.
   */
  function cardTick(only?: ReadonlySet<string>, followUp = false): Promise<void> {
    const valid = lifetime.capture();
    if (cardsStopped || capabilities().agents !== "reported" || !rosterKnown) return Promise.resolve();
    if (cardReading !== null) {
      if (followUp && only !== undefined) for (const paneId of only) cardFollowUp.add(paneId);
      return cardReading;
    }
    // OmO, GJC and Letta panes have trackers of their own, whose status stands: none is read, and a wait begun before
    // its tracker found the pane ends there
    const run = cards.tick(cardRoster, (pane) => pane.agent_status === "working" || pane.agent_status === "unknown", (paneId) => omo.runs(paneId) || ownStatus.tracks(paneId), only)
      .catch(() => undefined).then(() => {
        if (!valid()) return;
        cardReading = null;
        if (cardFollowUp.size === 0 || cardsStopped) return;
        const next = new Set([...cardFollowUp].filter((paneId) => cards.waiting(paneId)));
        cardFollowUp.clear();
        if (next.size === 0) return;
        return cardTick(next);
      });
    cardReading = run;
    return run;
  }
  // an answer from a card carries both the wait the pane was in as the answer began and the per-asking identity that it
  // matched (`apps/host/panes/prompt-askings.ts`). Once delivered to a card the agent waits on on herdr-core:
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
    return (delivered, asking) => {
      if (!delivered || !valid() || cardsStopped || capabilities().agents !== "reported") return;
      cards.answer(paneId, wait, asking, paneLifetime, beganAsking);
      if (cards.waiting(paneId)) void cardTick(new Set([paneId]), true);
    };
  });

  /** `askedAt`: a status replayed from a snapshot asked for then, which the queue takes as that snapshot (`pending.baseline`) */
  function reportStatus(paneId: string, raw: AgentStatus, agent: string | null, { askedAt, time }: { askedAt?: number | undefined; time?: CoreStatusTime | undefined } = {}): void {
    const valid = lifetime.capture();
    const told = toldFailures.get(paneId);
    if (told !== undefined) {
      // after resting on its failure the agent works or asks again: that failure is over
      if (told.agent !== agent || (told.rested && (raw === "working" || raw === "blocked"))) toldFailures.delete(paneId);
      else if (atRest(raw)) told.rested = true;
    }
    // back at work, the agent has had its answer, maybe from a terminal: the same prompt on
    // its screen after this is another asking, which an answer to the old card must not take.
    if (raw === "working") promptWaitEnded(paneId);
    options.telemetry?.paneStatus(paneId, raw);
    if (raw === "working" || agent !== "codex") codex.working(paneId, raw === "working" && agent === "codex");
    if (raw === "working" || agent !== "claude") claudeWorking(paneId, raw === "working" && agent === "claude");
    const claudeEnd = agent === "claude" && raw !== "blocked" && raw !== "working" ? claudeEnds.rest(paneId) : null;
    if (agent === "claude" && raw !== "blocked" && raw !== "working") claudeEnds.rested(paneId);
    const claudeFailedNow = claudeEnd === "failed" && !claudeFailed.has(paneId);
    if (claudeFailedNow) claudeFailed.add(paneId);
    const claudeAnswered = claudeEnd === "answered" && claudeFailed.delete(paneId);
    const failedRest = (codex.failed(paneId) || (agent === "claude" && claudeFailed.has(paneId))) && raw !== "blocked";
    const status = completions.observe(paneId, failedRest || claudeAnswered ? "idle" : raw, ownStatus.wrapper(paneId)?.agent ?? agent, failedRest ? "failed" : claudeAnswered ? "answered" : undefined);
    if (askedAt === undefined) pending.status(paneId, queueStatus(paneId, status)); else pending.baseline(paneId, queueStatus(paneId, status), askedAt);
    drainPending(paneId);
    const tracker = omo.runs(paneId) ? null : agent === "claude" ? claudeAgents : agent === "opencode" ? opencodeAgents : holdsTaskTurn(agent) ? taskAgents : null;
    if (tracker !== null) {
      const resumed = claudeAgents.loopTold(paneId);
      settling = paneId;
      try { void tracker.poll(paneId); } finally { settling = null; }
      if (claudeAgents.loopTold(paneId) !== resumed) tellQueue(paneId);
      waits.status(paneId, status);
    } else waits.forget(paneId);
    const tell = (): void => {
      broadcastAll(paneStatus(paneId, status, { ...(tracker !== null ? { background_tasks: tracker.countOf(paneId) } : {}), ...(time ? { core_status_time: time } : {}) }));
      alert(paneId, alertStatus(status, waitingOn(paneId)));
      notifyToldFailure(paneId);
    };
    if (!stopped && agent === "codex" && codexTurnOver(status) && !ownStatus.wraps(paneId) && codex.turnOf(paneId) !== undefined) {
      const turn = codex.turnOf(paneId);
      let timer: ReturnType<typeof setTimeout> | undefined;
      void Promise.race([codex.rest(paneId), new Promise<void>((resolve) => {
        timer = setTimeout(() => { if (timer !== undefined) codexLookTimers.delete(timer); resolve(); }, CODEX_LOOK_MS);
        codexLookTimers.add(timer);
      })])
        .then(() => {
          if (timer !== undefined) { clearTimeout(timer); codexLookTimers.delete(timer); }
          if (!stopped && valid() && codex.turnOf(paneId) === turn && completions.current(paneId) === status) tell();
        });
    } else tell();
    if (claudeFailedNow && status === "idle" && !toldFailures.has(paneId)) claudeFailedAlert(paneId);
    if (claudeEnd === "answered") claudeEnds.settled(paneId);
    if (!stopped && tracker === opencodeAgents && opencodeAgents.sessionOf(paneId)?.live !== true) {
      const begun = opencodeAgents.beginRead();
      void paneGet(paneId).then((pane) => { if (!stopped && valid() && opencodeAgents.ensure(pane, begun)) void opencodeAgents.poll(paneId); }).catch(() => undefined);
    }
    if (!stopped && tracker === taskAgents && taskAgents.stale(paneId)) void paneGet(paneId).then((pane) => { if (!stopped && valid()) void taskAgents.track(pane); }).catch(() => undefined);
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
    lifetime.observe();
    const { turn, prompt } = event;
    if (kind === "omo") {
      omo.told(paneId, turn);
      if (turn === "ended") void omo.poll();
      return;
    }
    if (kind === "codex") {
      if (agentNow.get(paneId) !== "codex" || ownStatus.wraps(paneId)) return;
      const previous = codexAlertTurn.get(paneId);
      const thread = servedStatus(paneId)?.threadId;
      if (turn === "began") {
        const afterFailure = codex.failed(paneId);
        codexAlertTurn.set(paneId, { prompt, thread, failed: false, afterFailure });
        if (toldFailures.delete(paneId)) {
          const next = completions.current(paneId) === "blocked" ? "blocked" : "working";
          broadcastDisplayStatus(paneId, next);
          alert(paneId, next);
        }
        return;
      }
      if (!event.failed || (previous?.prompt != null && prompt !== previous.prompt) || previous?.failed) return;
      codexAlertTurn.set(paneId, { prompt, thread, failed: true, afterFailure: false });
      if (!codex.failed(paneId) || previous?.afterFailure) tellFailure(paneId, "codex");
      return;
    }
    if (kind === "copilot") return copilotHookTurn(paneId, event);
    if (kind === "cmd") {
      if (agentNow.get(paneId) !== kind) return;
      // The mod reports the run, not readiness of the terminal's input. Only herdr drains its queue.
      const status = completions.observe(paneId, turn === "began" ? "working" : "idle", kind);
      broadcastAll(paneStatus(paneId, status));
      alert(paneId, status);
      return;
    }
    if (kind !== "claude" || agentNow.get(paneId) !== "claude" || ownStatus.wraps(paneId)) return;
    const open = hookPrompts.get(paneId) ?? [];
    if (turn === "began") {
      lateClaudeFailure.delete(paneId);
      toldFailures.delete(paneId);
      hookPrompts.set(paneId, [...open, prompt]);
      hookRestEnds(paneId);
      return;
    }
    const at = open.indexOf(prompt);
    if (event.failed) {
      if (prompt !== null) {
        if (at < 0 && (open.length > 0 || lateClaudeFailure.get(paneId) !== prompt)) return;
        const seen = toldClaudePrompts.get(paneId) ?? new Set<string>();
        if (seen.has(prompt)) return;
        toldClaudePrompts.set(paneId, new Set([...seen, prompt].slice(-16)));
      } else if (toldFailures.has(paneId)) return;
      if (at >= 0 && at < open.length - 1) push.onFailed(paneId, undefined, true).catch(logPushError);
      else if (!claudeFailed.has(paneId) || at >= 0) tellFailure(paneId, "claude");
      return;
    }
    // the Stop of a prompt herdr's rest already dropped: late, while another turn may run (a repeated Stop of a prompt
    // that ended, after another Stop hook blocked the first, is still the rest)
    if (at < 0 && prompt !== null && droppedPrompts.get(paneId)?.delete(prompt)) return;
    const left = at >= 0 ? open.slice(at + 1) : open;
    if (left.length > 0) { hookPrompts.set(paneId, left); return; }
    hookPrompts.delete(paneId);
    // what the transcript holds at this Stop: an answer written after it is the turn going on. None known, no early rest
    const session = claudeAgents.sessionOf(paneId);
    const file = session?.live === true ? plain(session.path) : null;
    if (completions.current(paneId) !== "working" || session === null || file === null) return;
    stoppedOnHook.set(paneId, { kind: "claude", path: session.path, id: file.id, size: file.size });
    reportStatus(paneId, "idle", "claude");
  }

  /**
   * Copilot's hooks (apps/host/approvals/copilot.ts) name no prompt, and tell a prompt only as its turn takes it in: a Stop
   * ends the prompt open (copilotPrompted), with the transcript it names. A Stop with none open (herdr's rest ended it,
   * or Copilot began the turn with no prompt) ends nothing early: herdr's reading stands.
   */
  function copilotHookTurn(paneId: string, event: TurnEvent): void {
    if (agentNow.get(paneId) !== "copilot" || ownStatus.wraps(paneId)) return;
    if (event.turn === "began") {
      copilotPrompted.add(paneId);
      hookRestEnds(paneId);
      return;
    }
    if (!copilotPrompted.delete(paneId) || event.transcript === undefined) return;
    const file = plain(event.transcript);
    if (completions.current(paneId) !== "working" || file === null) return;
    stoppedOnHook.set(paneId, { kind: "copilot", path: event.transcript, id: file.id, size: file.size });
    reportStatus(paneId, "idle", "copilot");
  }

  /** The hook's rest of `paneId` is over: what herdr reads stands again. */
  function hookRestEnds(paneId: string): void {
    const stopped = stoppedOnHook.get(paneId);
    if (stopped === undefined) return;
    stoppedOnHook.delete(paneId);
    if (heard.get(paneId) === "working") reportStatus(paneId, resting(paneId, stopped.kind, "working"), stopped.kind);
  }

  /** The most of a transcript read past a Stop: Claude's next answer comes in its first entries. */
  const WENT_ON_READ = 256 * 1024;
  /**
   * Whether Claude answered again after the Stop its hook told (another Stop hook blocked that stop, and the turn goes
   * on with no prompt and, to herdr, no change). Read on the wait timer's tick, so a DONE told in error is taken back
   * within a second or two, before push's short wait sends its alert.
   */
  function hookTurnWentOn(): void {
    for (const [paneId, mark] of stoppedOnHook) {
      const file = plain(mark.path);
      if (file === null || file.id !== mark.id || file.size <= mark.size) continue;
      const length = Math.min(file.size - mark.size, WENT_ON_READ);
      const bytes = Buffer.alloc(length);
      let fd: number | undefined;
      try {
        fd = openSync(mark.path, "r");
        readSync(fd, bytes, 0, length, mark.size);
      } catch { continue; } finally { if (fd !== undefined) closeSync(fd); }
      const text = bytes.toString("utf8");
      const whole = text.slice(0, text.lastIndexOf("\n") + 1);
      // one entry longer than a read, written after the Stop: the turn went on
      if (whole === "" && length === WENT_ON_READ) { hookRestEnds(paneId); continue; }
      // Claude writes its answer as an `assistant` entry; Copilot begins one with `assistant.turn_start` (1.0.109)
      const answer = mark.kind === "claude" ? "assistant" : "assistant.turn_start";
      const answered = whole.split("\n").some((line) => {
        try { return (JSON.parse(line) as { type?: unknown }).type === answer; } catch { return false; }
      });
      if (answered) hookRestEnds(paneId);
      // the lines read whole are not read again
      else mark.size += Buffer.byteLength(whole);
    }
  }

  /** What a Codex turn's end tells: a failure alerts once, and an answer after one clears it. */
  function codexEnded(paneId: string, end: "answered" | "failed"): void {
    if (end === "answered") {
      if (!codex.answer(paneId)) return;
      const status = completions.observe(paneId, "idle", "codex", "answered");
      pending.status(paneId, queueStatus(paneId, status)); drainPending(paneId);
      waits.status(paneId, status);
      broadcastAll(paneStatus(paneId, status));
      alert(paneId, status);
      return;
    }
    const now = completions.current(paneId);
    if (now === "working" || now === "blocked" || codex.failed(paneId)) return;
    codex.fail(paneId);
    const told = codexAlertTurn.get(paneId);
    if (told !== undefined) told.afterFailure = false;
    const status = completions.observe(paneId, "idle", "codex", "failed");
    pending.status(paneId, queueStatus(paneId, status)); drainPending(paneId);
    waits.status(paneId, status);
    broadcastAll(paneStatus(paneId, status));
    alert(paneId, status);
    if (toldFailures.has(paneId)) notifyToldFailure(paneId);
    else push.onFailed(paneId).catch(logPushError);
  }

  let verification: StatusVerification = lifetime.store(() => new StatusVerification(), next => { verification = next; });
  function paneGone(paneId: string): void {
    copilotActivity.forget(paneId);
    cards.forget(paneId);
    forgetPromptAsking(paneId);
    lastPanes.delete(paneId);
    paneClosed.set(paneId, opencodeAgents.beginRead());
    codex.working(paneId, false);
    claudeWorking(paneId, false);
    ownStatus.ended(paneId);
    lettaRests.delete(paneId);
    options.openCodeState?.forget(paneId);
    releaseOpenCodePane(paneId);
    finishes.ended(paneId);
    const signedIn = usageLogin.ended(paneId);
    if (signedIn) usage.invalidate(signedIn);
    holdPendingPane(paneId, { code: "pane_not_found", message: "The pane ended; its pending messages were not sent" });
    pending.forget(paneId);
    waits.forget(paneId);
    forgetGjcWait(paneId);
    taskAgents.forget(paneId);
    completions.forget(paneId);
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
    agentNow.delete(paneId);
    agentRead.set(paneId, opencodeAgents.beginRead());
    agentExited.delete(paneId);
    agentSession.delete(paneId);
    agentChangedAt.delete(paneId);
    cardFollowUp.delete(paneId);
    eventAgent.delete(paneId);
    forgetPaneTranscriptState(paneId);
    bridgeAgents.forget(paneId);
    forgetAgyLook(paneId);
    agyEarlyDone.delete(paneId);
  }
  let holderLostAt = -Infinity;
    // the queue's gate, which the collector's handlers ask through: its calls stay with the hub, as the queue is its own
  const gate = {
    status: (paneId: string, status: AgentStatus): void => { pending.status(paneId, queueStatus(paneId, status)); },
    baseline: (paneId: string, status: AgentStatus, askedAt: number): void => { pending.baseline(paneId, queueStatus(paneId, status), askedAt); },
    drain: (paneId: string): void => { drainPending(paneId); },
  };
  const collector = startStatusCollector(...statusCollectorArgs({
    onStatus, sessions, broadcastAll, completions, paneStatus, alert, waitingOn, resting, push, logPushError, alertRoster, options, machines, finishes, paneGone, codexAlertTurn, toldFailures, toldClaudePrompts, claudeFailed, stoppedOnHook, hookPrompts, copilotPrompted, droppedPrompts, lateClaudeFailure, claudeFailHeld, paneMoved, rawSnapshot, gate, forgetAgyLook,
    get waits() { return waits; }, get cards() { return cards; }, get ownStatus() { return ownStatus; }, get verification() { return verification; }, get bridgeAgents() { return bridgeAgents; }, get codex() { return codex; }, get claudeEnds() { return claudeEnds; }, get stopped() { return stopped; },
    get holderLostAt() { return holderLostAt; }, set holderLostAt(next) { holderLostAt = next; },
  }));
  if (!remoteHc) {
    ownStatus.start();
    claudeAgents.start();
    opencodeAgents.start();
    taskAgents.start();
  }
  const waitTimer = setInterval(() => { lifetime.observe(); waitsRanOut(); for (const paneId of [...agyAlertsHeld]) agyAlertReleased(paneId); hookTurnWentOn(); }, 1000);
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
  const copilotRoster = { ...cardRoster, herdrLifetime: () => currentHerdrLifetime() };
  const activityTimer = setInterval(() => {
    // Remote bridges already poll snapshots. Refresh the local roster without announcing a session replacement.
    void copilotActivity.tick(copilotRoster, () => { void machines?.refreshLocal(); }, clients.size > 0 || machines?.rosterWatched === true);
  }, 3000);
  activityTimer.unref?.();
  if (!remoteHc) plans.start();

  lifetime.onReplace(() => { closeOpenCodeNative(); forgetTranscriptState(); forgetPromptAsking(); options.resetLocalPaneBindings?.(); service = null; holderLostAt = visitReadAt = -Infinity; });
  const untrackOpenCode = trackVerifiedOpenCodePanes((paneId) => collector.trackPane(paneId), () => collector.refresh(), () => lifetime.capture());
  const tracked = { ...collector, stop() { lifetime.dispose(); stopped = true; cardsStopped = true; for (const paneId of [...agyLooks.keys()]) forgetAgyLook(paneId); cardFollowUp.clear(); for (const timer of codexLookTimers) clearTimeout(timer); codexLookTimers.clear(); clearInterval(activityTimer); copilotActivity.stop(); untrackOpenCode(); stopMutes(); stopSubmitted(); stopAnswered(); stopCardTimer(); desktopActivity?.stop(); taskAgents.stop(); stopServed(); collector.stop(); } };

  /**
   * `fresh` is asked of every caller: a wiring that dropped it would make delivery's last checks read an answer up
   * to a poll old, with every test still passing. Read fresh, a rest the queue has on the transcript's word alone,
   * herdr reading the pane at work (restingClaude), ends with a turn begun since the last read, also one a poll read
   * first. A turn herdr tells is not this: a message typed at once still commits into it.
   */
  const queueHeld = (paneId: string, fresh: boolean): boolean => {
    lifetime.observe();
    if (!fresh) return queueStatus(paneId, "idle") === "working";
    if (agentNow.get(paneId) === "copilot") return stoppedOnHook.get(paneId)?.kind === "copilot";
    if (agentNow.get(paneId) !== "claude") return false;
    if (claudeAgents.loopHoldsNow(paneId)) return true;
    return (restedOnTranscript.has(paneId) || restingClaude(paneId, "claude", "working") !== "working") && !claudeAgents.restsOnNow(paneId);
  };
  return { push, alertWebhook,
    get omo() { return omo; },
    get gjc() { return gjc; },
    get letta() { return letta; },
    get claudeAgents() { return claudeAgents; },
    get opencodeAgents() { return opencodeAgents; },
    get taskAgents() { return taskAgents; },
    get plans() { return plans; },
    get cards() { return cards; },
    cardTick, clientSnapshot, passiveSnapshot, deliverySnapshot, currentHerdrLifetime, queueHeld, countVisit, machines, broadcastAll, logPushError, collector: tracked, waitTimer, hookTurn, contextChanged, codexLooks: () => codex.looks(),
    agyLooks: async () => { await Promise.all([...agyReads]); } };
}
