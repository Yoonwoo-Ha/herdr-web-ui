import type { WebSocketHandler } from "bun";
import { setImmediate, setTimeout as after } from "node:timers/promises";
import type { PaneContext, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { paneGet, paneRead, ping, HerdrError, sessionSnapshot } from "../herdr/client.ts";
import { windowsControlBinary } from "../terminal/windows-control.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { hcMachine, heldCoreEndpoint } from "../herdr-core/runtime.ts";
import { launchedInFront, processesInFront } from "../panes/agent-process.ts";
import { processAlive } from "../platform/process-start.ts";
import type { PreferenceStore } from "../services/preferences.ts";
import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import type { OmpLookups } from "../panes/prompt-askings.ts";
import { shownPromptText } from "../panes/prompt-read.ts";
import { sidecarAvailable } from "../herdr/terminal-select.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { UsageService } from "../services/usage/usage.ts";
import { claudeBoxReads, freeClaudeBox } from "./claude-live-box.ts";
import { freeAgentInput } from "./composer.ts";
import { ovisWriter } from "../terminal/input-ledger.ts";
import { claudeInputEmpty } from "../agents/claude/claude-input.ts";
import { agyInputEmpty } from "../agents/agy/agy-input.ts";
import { promptBoxEmpty } from "../agents/common/start-screen.ts";
import { type Client, createConnections, send, type SocketData } from "./connections.ts";
import { createInputLane } from "./input.ts";
import { createLeaseFrames } from "./lease-frames.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { createPromptWatch } from "./prompt-watch.ts";
import { asksFrame, createSocket } from "./socket.ts";
import { AgentController } from "./agent-controller.ts";
import type { ShellAgentLocator } from "../agents/shell-agents.ts";
import { SessionManager } from "./session-manager.ts";
import { createStatusHub } from "./status.ts";
import { ATTACH_HELD_RETRY_MS, ATTACH_HOLD_MS, ATTACH_RELOOKUP_FOR_MS, ATTACH_RETRY_FOR_MS } from "./terminal-process.ts";
import { createTerminalRegistry } from "./terminals.ts";
import { onConversationDelta } from "../agents/common/conversation-delta.ts";
import { askRoster } from "./ask-target.ts";
import { askJournal } from "./ask-journal.ts";
import { AskBook } from "./asks.ts";
import { DelegationBook, type DelegationPorts } from "./delegations.ts";
import { successorOf, workerRuns } from "./delegation-target.ts";
import { NativeTasks } from "./native-tasks.ts";
import { StartedPanes } from "./started-panes.ts";
import { WorkerFinishes } from "./worker-finish.ts";
import { MachineJobs } from "./machine-jobs.ts";
import { CollieBook, namingCollies, type Runtime as CollieRuntime } from "./collies.ts";
import { launchedAgent } from "./launched-agent.ts";
import { collieFile } from "./collie-file.ts";
import { sendDelegatedTask } from "./delegation-send.ts";

/** how long a snapshot waits for the process of a project's Collie */
const COLLIE_WAIT_MS = 1_000;

type CoreOptions = Parameters<typeof createTerminalRegistry>[0]["options"] & ConstructorParameters<typeof AgentController>[0] & Parameters<typeof createStatusHub>[0]["options"] & {
    herdrIdentity?: () => string | null;
    terminalAttach?: boolean | (() => Promise<boolean>);
    sidecar?: boolean | (() => boolean);
    attachRetryForMs?: number;
    attachHeldRetryMs?: number;
    /** has the new screens of this Ovis let go of a pane they hold: whether they did (next/server/terminals.ts) */
    giveWay?: (paneId: string) => Promise<boolean>;
    /** why these are not to be ended, as one of them is locked (next/server/locks.ts) */
    refusesEnd?: ConstructorParameters<typeof SessionManager>[1];
    /** what the pane's agent asks its person to do in a web page that it handed over, for as long as it waits for that (browser-control.ts `askedBy`) */
    handedOver?: (paneId: string) => string | undefined;
    attachRelookupForMs?: number;
    attachHoldMs?: number | undefined;
    accountOpensAll?: boolean;
  };

export function createCore({ options, shellAgents, devices, preferences, usage, usageLogin, browserSnapshot, TYPED_SETTLE_MS, KEY_SETTLE_MS, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS }: {
  options: CoreOptions;
  shellAgents: ShellAgentLocator;
  devices: DeviceStore;
  preferences: PreferenceStore;
  usage: UsageService;
  usageLogin: UsageLoginService;
  /** a snapshot as a browser's /ws is told it (apps/host/herdr-host/herdr-sidebar.ts snapshotWithoutHiddenTokens); a `bridgeOnly` server's gets it whole */
  browserSnapshot: (snapshot: SessionSnapshot) => SessionSnapshot;
  TYPED_SETTLE_MS: number;
  KEY_SETTLE_MS: number;
  SUBMIT_DEADLINE_MS: number;
  SUBMIT_DELAY_MS: number;
  DRAFT_CLEAR_WAIT_MS: number;
  DRAFT_CLEAR_POLL_MS: number;
}) {
  const sidecar = typeof options.sidecar === "function" ? options.sidecar() : options.sidecar ?? (options.terminalAttach === undefined ? sidecarAvailable() : options.terminalAttach !== false);
  const sessions = new SessionManager(options.herdrIdentity, options.refusesEnd);
  const agents = new AgentController(options, sessions, shellAgents, () => preferences.get().settings);
  const { terminalAttach, terminalAttachKnown } = sessions.attachSupport(options.terminalAttach, sidecar);
  const retryFor = options.attachRetryForMs ?? ATTACH_RETRY_FOR_MS;
  const heldRetry = options.attachHeldRetryMs ?? ATTACH_HELD_RETRY_MS;
  const relookupFor = options.attachRelookupForMs ?? ATTACH_RELOOKUP_FOR_MS;
  const holdFor = options.attachHoldMs ?? ATTACH_HOLD_MS;
  const clients = new Set<Client>();
  const present = new Set<Client>();
  let stopped = false;
  const nativeControl = process.platform === "win32" && capabilities().attach === "pty-cli" && options.terminalAttach === undefined
    ? (socket: string) => ping(socket).then(windowsControlBinary).catch(() => null) : undefined;
  const { attachments, conversations, notifyConversation, notifyConversationDelta, reconcileOutput, closeAttachments, paneMoved, detachClaimed, dropClaims, releaseFit, sight, poke, drainOutput, terminalFrames } = createTerminalRegistry({ options, clients, stopped: () => stopped, terminalAttach, nativeControl, holdFor, heldRetry, retryFor, relookupFor, holdPending: (owner, paneId) => holdPending(owner, paneId), holdPendingPane: (paneId, fault) => holdPendingPane(paneId, fault), attached: (client, paneId) => attached(client, paneId), transcriptChanged: (paneId) => { void Promise.all([reconcilePiDeliveries(paneId), reconcileCodexDeliveries(paneId), reconcileAgyDeliveries(paneId)]); }, inputReady: (paneId) => drainPending(paneId), end: (client, reason) => end(client, reason) });
  const stopConversationDeltas = onConversationDelta(notifyConversationDelta);

  const { serialize, laneBusy, settleAfterTyping, lastTyped, typedInto, personTyped, onTyped, inputFrames } = createInputLane({ TYPED_SETTLE_MS, KEY_SETTLE_MS, clients, sight, poke, terminalAttach, terminalAttachKnown, captureLifetime: sessions.captureLifetime, mayType: (client) => mayType(client), authorizeSocket: (client) => authorizeSocket(client) });

  const { pending, holdPending, holdPendingPane, movePendingPane, drainPending, pendingFrames, queueFirstMessage, askFirstMessage,
    attached, resumeQueued, closeConnection, stopPending, reconcilePiDeliveries, reconcileCodexDeliveries, reconcileAgyDeliveries } = agents.delivery({
    clients, devices, attachments, sight, serialize, laneBusy, lastTyped, typedInto, terminalAttach,
    authorizeSocket: client => authorizeSocket(client),
    deliverySnapshot: () => status.deliverySnapshot(),
    omo: { sessionOf: paneId => status.omo.sessionOf(paneId) },
    queueHeld: (paneId, fresh) => status.queueHeld(paneId, fresh),
    cardWaiting: paneId => status.cards.waiting(paneId),
    SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, TYPED_SETTLE_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS,
  });

  let watchedOpenCode = new OpenCodePromptState();
  let watchedOmp: OmpLookups = new Map();
  const promptWatch = createPromptWatch({ clients, capture: sessions.captureLifetime, read: async (pane, panes) =>
    shownPromptText(pane, panes, { codexHome: options.codexHome, openCodeStateDir: options.openCodeStateDir, openCodeState: watchedOpenCode, ompLookups: watchedOmp, answers: options.openCodeState }),
  });

  const { mayType, authorizeSocket, admit, setRole, watchPane, unwatchPane, killWatches, end } = createConnections({ clients, present, pending: { close: closeConnection }, devices, detachClaimed,
    dropClaims: (client) => { dropClaims(client); promptWatch.drop(client); typingLeases.leave(client.data.connectionId); } });
  // the one Ovis on its runtime: this server holds its herdr-core's lock (S3). On herdr, or a core another Ovis holds, none
  const leaseAuthority = () => heldCoreEndpoint() !== null;
  const leaseFrames = createLeaseFrames({ authority: leaseAuthority, clients, sight, mayType: (client) => mayType(client) });
  // the tasks agents hand each other (delegations.ts): their sends' receipts, their targets' statuses and the book's own
  // deadlines move them; with no task it runs nothing
  const nativeTasks = new NativeTasks(options.stateDir);
  // whose finish a finish is, for every alert: told by the tasks, their reports, what is typed and the panes' statuses
  const workers = new WorkerFinishes({
    atWork: (paneId) => status.atWork(paneId),
    changed: (paneId) => status.finishAlertChanged(paneId),
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
  });
  nativeTasks.onReport = ({ id }) => workers.reported(id);
  // which agent each pane was opened for: the new client shows a helper under it
  const started = new StartedPanes();
  nativeTasks.onOpened = (paneId, from) => started.opened(paneId, from);
  onTyped((paneId) => workers.typed(paneId));
  pendingFrames.tasks.onPersonSent = (paneId) => workers.typed(paneId);
  const jobs = new MachineJobs(options.stateDir);
  const collieRuntime: CollieRuntime = {
    roster: () => sessionSnapshot(),
    front: async (pane) => {
      const info = await Promise.race([processesInFront(pane.pane_id, pane.agent), after(COLLIE_WAIT_MS, undefined, { ref: false })]);
      return info?.foreground_processes && { pids: info.foreground_processes.map(({ pid }) => pid), ...launchedInFront(info, pane.agent) };
    },
  };
  // none for another machine of the core: its processes cannot be read from here, so no Collie of it would be known again
  const collies = hcMachine() !== null ? undefined : new CollieBook(collieFile(options.stateDir), { ...collieRuntime, launched: (paneId) => launchedAgent(collieRuntime, paneId), gone: (pid) => !processAlive(pid) });
  // one more connection of this host's own socket handlers, sending as a page does (delegation-send.ts)
  const sendAsPage: DelegationPorts["send"] = (order) => sendDelegatedTask({
    open: (client) => socketHandlers.open(client as Parameters<typeof socketHandlers.open>[0]),
    message: (client, raw) => socketHandlers.message(client as Parameters<typeof socketHandlers.message>[0], raw),
    close: (client, code, reason) => socketHandlers.close(client as Parameters<typeof socketHandlers.close>[0], code, reason),
    scopeOf: (client, paneId, requestId) => pendingFrames.tasks.keyOf(client, paneId, requestId),
  }, order);
  // the questions a project's Collie asks its person (asks.ts); with none asked it tells no page anything
  const asks = new AskBook({
    ...askJournal(options.stateDir),
    send: sendAsPage,
    publish: (all) => { for (const client of clients) send(client, asksFrame(client, all)); },
    waits: (paneId, waiting) => { status.askChanged(paneId, waiting); },
    now: () => Date.now(),
    roster: async () => askRoster(await passiveSnapshot()),
    gone: (paneId) => paneGet(paneId).then(() => false, (error: unknown) => error instanceof HerdrError && error.code === "pane_not_found"),
  });
  const delegations = new DelegationBook({
    waiting: (paneId) => status.cards.waiting(paneId) || options.handedOver?.(paneId) !== undefined,
    send: sendAsPage,
    publish: (frame) => { nativeTasks.observe(frame.delegations, (id) => delegations.ending(id)); workers.tasks(frame.delegations); status.broadcastAll(frame); },
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    running: workerRuns,
    successor: async (pin) => successorOf(await passiveSnapshot(), pin),
    schedule: (at, run) => {
      const timer = setTimeout(run, Math.max(0, at - Date.now()));
      timer.unref();
      return () => clearTimeout(timer);
    },
  });
  pendingFrames.tasks.watch((receipt, key) => delegations.receipt(receipt, key));
  const endings = new Set<(pane: string) => void>();
  const status = createStatusHub({ options, sessions, devices, preferences, clients, present, pending, drainPending, holdPendingPane, usage, usageLogin, collies,
    // a journal that cannot be read must not cost an alert
    asking: (terminal) => { try { return asks.waitsIn(terminal); } catch { return false; } },
    handedOver: options.handedOver,
    // the messages first: the old ID's terminal closing holds what it still leases
    paneMoved: (from, to) => { movePendingPane(from, to); paneMoved(from, to); },
    observed: (message) => { if (message.type === "pane-exited") for (const hear of endings) hear(message.pane_id); delegations.observe(message); asks.observe(message); workers.observe(message); started.observe(message); },
    paneGone: (paneId) => { delegations.paneGone(paneId); void asks.settle(); workers.left(paneId); started.gone(paneId); }, workers });
  // the hub's one herdr lifetime: a pane ID the herdr before used names no pane of the next one
  sessions.lifetime.onReplace(() => { watchedOpenCode = new OpenCodePromptState(); watchedOmp = new Map(); promptWatch.replaced(); delegations.runtimeReplaced(); asks.runtimeReplaced(); workers.clear(); started.clear(); });
  const { push, finishRead, inUse, usedTill, lostAt, currentHerdrLifetime, countVisit, machines, broadcastAll, logPushError, collector, hookTurn, contextChanged, contextOf, planOf, handedChanged } = status;
  function batchUntilReadStarts(read: () => Promise<SessionSnapshot>) {
    let queued: Promise<SessionSnapshot> | undefined;
    return () => queued ??= setImmediate().then(() => {
      queued = undefined;
      if (stopped) throw new HerdrError("connect_failed", "The status hub stopped");
      return read();
    });
  }
  const clientSnapshot = batchUntilReadStarts(namingCollies(collies, status.clientSnapshot, () => sessions.lifetime.epoch));
  const passiveSnapshot = batchUntilReadStarts(namingCollies(collies, status.passiveSnapshot, () => sessions.lifetime.epoch));
  const socketHandlers = createSocket({
    delegations: () => delegations.list(),
    asks: () => { try { return asks.list(); } catch { return []; } },
    typingLease: leaseAuthority,
    herdrFailure: options.herdrFailure,
    accountEnabled: options.accountOpensAll,
    clients, present, stopped: () => stopped, admit,
    setRole: (client, mode) => {
      setRole(client, mode);
      if (mode === "observe") { releaseFit(client); typingLeases.leave(client.data.connectionId); }
      else for (const paneId of client.data.attached.keys()) resumeQueued(client, paneId);
    },
    watchable: () => capabilities().attach === "pty-cli", terminalHistory: () => capabilities().attach !== "pty-cli", terminalModes: () => capabilities().attach === "hc", watchPane, unwatchPane, end, holdPending, attachments, clientSnapshot, herdrLifetime: currentHerdrLifetime, browserSnapshot, countVisit, drainOutput,
    // each frame type by name, with the handler of the module that owns it: anything else on a frame object never
    // becomes a frame a client can send, and a type named twice fails the build instead of replacing a handler
    frames: {
      attach: terminalFrames.attach,
      "take-over": terminalFrames["take-over"],
      detach: terminalFrames.detach,
      "conversation-watch": terminalFrames["conversation-watch"],
      "prompt-watch": promptWatch.frames["prompt-watch"],
      "pty-ack": terminalFrames["pty-ack"],
      resize: terminalFrames.resize,
      "release-size": terminalFrames["release-size"],
      input: inputFrames.input,
      keys: inputFrames.keys,
      secret: inputFrames.secret,
      insert: inputFrames.insert,
      submit: pendingFrames.submit,
      "task-lookup": pendingFrames["task-lookup"],
      "pending-action": pendingFrames["pending-action"],
      "lease-request": leaseFrames["lease-request"],
      "lease-ack": leaseFrames["lease-ack"],
      "lease-release": leaseFrames["lease-release"],
      "lease-leave": leaseFrames["lease-leave"],
    },
  });
  const websocket: WebSocketHandler<SocketData> = {
    ...socketHandlers,
    open: (ws) => socketHandlers.open(ws),
    message: (ws, message) => socketHandlers.message(ws, message),
    close: (ws, code, reason) => socketHandlers.close(ws, code, reason),
    drain: (ws) => socketHandlers.drain(ws),
  };
  let outputTimer: ReturnType<typeof setInterval> | undefined;

  return {
    readPaneServices: () => { sessions.lifetime.observe(); return status; },
    sessions, agents, delegations, workers, started, asks, nativeTasks, jobs, collies, sidecar, serialize, settleAfterTyping, personTyped, push, finishRead, inUse, usedTill, lostAt, onEnded: (hear: (pane: string) => void): void => { endings.add(hear); }, logPushError, clientSnapshot, passiveSnapshot, machines, broadcastAll, collector, websocket, contextOf, planOf, countVisit, queueFirstMessage, askFirstMessage, hookTurn, handedChanged,
    /**
     * Readies an agent's input box before typing a command (such as Claude Code's `/model` switch).
     */
    freeAgentInput(paneId: string, kind: string, sent: string | null, deadline: number, mayType: () => boolean): Promise<void> {
      const authorize = () => { if (!mayType()) throw new HerdrError("taken_over", "A person took this session over."); };
      return kind === "claude" ? freeClaudeBox(ovisWriter("composer"), paneId, false, authorize, deadline, false, sent) : freeAgentInput(paneId, kind);
    },
    hookContextChanged(paneId: string, context: PaneContext | null): void {
      contextChanged(paneId, context);
      // A model's window or its live token count can change without a transcript append.
      notifyConversation(paneId, context === null ? "context:unknown" : `context:${context.used}:${context.window}`);
    },
    holdsPending: (paneId: string): boolean => pending.holds(paneId),
    inputEmpty: async (paneId: string, agent: string): Promise<boolean | null> => {
      // Agy's and OmO's input boxes are read from the live screen (start-screen.ts promptBoxEmpty)
      if (agent === "omo") {
        try { return promptBoxEmpty((await paneRead({ paneId, source: "detection", format: "text" })).text, "❯"); } catch { return false; }
      }
      if (agent === "agy") return agyInputEmpty(paneId);
      if (agent !== "claude") return null;
      try { return claudeInputEmpty(...await claudeBoxReads(paneId)); } catch { return false; }
    },
    socketHandlers,
    start(): void {
      // ACKs can stop arriving entirely (a suspended tab). Bound the pause even then.
      outputTimer = setInterval(() => {
        for (const paneId of pending.expire()) drainPending(paneId);
        for (const paneId of attachments.keys()) reconcileOutput(paneId);
      }, 100);
      outputTimer.unref();
      // a terminal may have ended while no host ran
      void asks.settle();
    },
    stop(beforeTerminals: () => void): Promise<void> | undefined {
      stopped = true;
      nativeTasks.stop();
      workers.clear();
      jobs.stop();
      stopPending();
      stopConversationDeltas();
      conversations.stop();
      promptWatch.stop();
      clearInterval(outputTimer);
      collector.stop();
      const stoppingMachines = machines?.stop();
      beforeTerminals();
      for (const client of clients) killWatches(client);
      closeAttachments();
      return stoppingMachines;
    },
  };
}
