import type { WebSocketHandler } from "bun";
import type { PaneContext, ServerBrowserFeature, SessionSnapshot } from "../../shared/protocol.ts";
import type { DeviceStore } from "../devices.ts";
import type { AcpChildren } from "../acp/children.ts";
import { acpPrompt } from "../approvals/acp.ts";
import { crossPcCards } from "../agent-tools/cards.ts";
import { ping, HerdrError } from "../herdr/client.ts";
import { windowsControlBinary } from "../windows-control.ts";
import { capabilities } from "../runtime/capabilities.ts";
import type { PreferenceStore } from "../preferences.ts";
import { type OmpLookups, OpenCodePromptState, shownPromptText } from "../prompt.ts";
import { attachableIdentity, sidecarAvailable } from "../pty/sidecar.ts";
import type { UsageLoginService } from "../usage-login.ts";
import type { UsageService } from "../usage.ts";
import { claudeBoxReads, createSubmitText, freeAgentInput, freeClaudeBox } from "./composer.ts";
import { claudeInputEmpty } from "../claude-input.ts";
import { type Client, createConnections, send, type SocketData } from "./connections.ts";
import { createInputLane } from "./input.ts";
import { createPendingDelivery } from "./pending.ts";
import { createPromptWatch } from "./prompt-watch.ts";
import { createFapEvents } from "./fap-events.ts";
import { createSocket } from "./socket.ts";
import { createStatusHub } from "./status.ts";
import { ATTACH_HELD_RETRY_MS, ATTACH_HOLD_MS, ATTACH_RELOOKUP_FOR_MS, ATTACH_RETRY_FOR_MS } from "./terminal-process.ts";
import { createTerminalRegistry } from "./terminals.ts";
import { createBrowserControl } from "./browser-control.ts";
import type { ServerBrowser } from "../browser-host/host.ts";

type CoreOptions = Parameters<typeof createTerminalRegistry>[0]["options"] & Parameters<typeof createSubmitText>[0]["options"]
  & Parameters<typeof createPendingDelivery>[0]["options"] & Parameters<typeof createStatusHub>[0]["options"] & {
    acp?: AcpChildren | null;
    chatLeft?: () => void;
    terminalAttach?: boolean | (() => Promise<boolean>);
    sidecar?: boolean | (() => boolean);
    attachRetryForMs?: number;
    attachHeldRetryMs?: number;
    attachRelookupForMs?: number;
    attachHoldMs?: number;
    accountOpensAll?: boolean;
    /** the browser the server runs of its own for its agents (server/browser-host/host.ts), if it does */
    serverBrowser?: ServerBrowser | null;
    /** what this PC's own browser offers its devices (server/browser-host, socket.ts), null where it runs none */
    serverBrowserFeature?: () => ServerBrowserFeature | null;
    /** that browser's setting is off (socket.ts `server-browser-off`) */
    serverBrowserOff?: () => boolean;
  };

export function createCore({ options, devices, preferences, usage, usageLogin, browserSnapshot, TYPED_SETTLE_MS, KEY_SETTLE_MS, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS }: {
  options: CoreOptions;
  devices: DeviceStore;
  preferences: PreferenceStore;
  usage: UsageService;
  usageLogin: UsageLoginService;
  /** a snapshot as a browser's /ws is told it (server/herdr-sidebar.ts snapshotWithoutHiddenTokens); a bridge connection gets it whole */
  browserSnapshot: (snapshot: SessionSnapshot) => SessionSnapshot;
  TYPED_SETTLE_MS: number;
  KEY_SETTLE_MS: number;
  SUBMIT_DEADLINE_MS: number;
  SUBMIT_DELAY_MS: number;
  DRAFT_CLEAR_WAIT_MS: number;
  DRAFT_CLEAR_POLL_MS: number;
}) {
  const sidecar = typeof options.sidecar === "function" ? options.sidecar() : options.sidecar ?? (options.terminalAttach === undefined ? sidecarAvailable() : options.terminalAttach !== false);
  let terminalAttachKnown: boolean | null = typeof options.terminalAttach === "boolean" ? options.terminalAttach : null;
  const terminalAttach = async (): Promise<boolean> => {
    if (terminalAttachKnown === null) {
      terminalAttachKnown = typeof options.terminalAttach === "function" ? await options.terminalAttach() : attachableIdentity(await ping(), sidecar).terminal_attach !== false;
    }
    return terminalAttachKnown;
  };
  const retryFor = options.attachRetryForMs ?? ATTACH_RETRY_FOR_MS;
  const heldRetry = options.attachHeldRetryMs ?? ATTACH_HELD_RETRY_MS;
  const relookupFor = options.attachRelookupForMs ?? ATTACH_RELOOKUP_FOR_MS;
  const holdFor = options.attachHoldMs ?? ATTACH_HOLD_MS;
  const clients = new Set<Client>();
  const present = new Set<Client>();
  let stopped = false;
  const nativeControl = process.platform === "win32" && capabilities().attach === "pty-cli" && options.terminalAttach === undefined
    ? (socket: string) => ping(socket).then(windowsControlBinary).catch(() => null) : undefined;
  const { attachments, conversations, notifyConversation, reconcileOutput, closeAttachments, paneMoved, detachClaimed, dropClaims, releaseFit, sight, poke, drainOutput, terminalFrames } = createTerminalRegistry({ options, clients, stopped: () => stopped, terminalAttach, nativeControl, holdFor, heldRetry, retryFor, relookupFor, holdPending: (owner, paneId) => holdPending(owner, paneId), holdPendingPane: (paneId, fault) => holdPendingPane(paneId, fault), attached: (client, paneId) => attached(client, paneId), transcriptChanged: async (paneId) => { await Promise.all([reconcilePiDeliveries(paneId), reconcileCodexDeliveries(paneId)]); }, inputReady: (paneId) => drainPending(paneId), end: (client, reason) => end(client, reason) });

  const { serialize, settleAfterTyping, lastTyped, typedInto, inputFrames } = createInputLane({ TYPED_SETTLE_MS, KEY_SETTLE_MS, clients, acp: options.acp, sight, poke, terminalAttach, terminalAttachKnown: () => terminalAttachKnown, mayType: (client) => mayType(client), authorizeSocket: (client) => authorizeSocket(client) });

  const submitText = createSubmitText({ options, lastTyped, attachments, terminalAttach, SUBMIT_DEADLINE_MS, TYPED_SETTLE_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS, SUBMIT_DELAY_MS });

  const { pending, holdPending, holdPendingPane, movePendingPane, drainPending, pendingFrames, queueFirstMessage, askFirstMessage, attached, closeConnection, reconcilePiDeliveries, reconcileCodexDeliveries } = createPendingDelivery({ options, clients, attachments, sight, serialize, lastTyped, typedInto, submitText, authorizeSocket: (client) => authorizeSocket(client), clientSnapshot: () => deliverySnapshot(), omo: { sessionOf: (paneId) => omo.sessionOf(paneId) }, queueHeld: (paneId, fresh) => queueHeld(paneId, fresh), SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, TYPED_SETTLE_MS });

  const watchedOpenCode = new OpenCodePromptState();
  const watchedOmp: OmpLookups = new Map();
  const fapEvents = createFapEvents();
  const promptWatch = createPromptWatch({ clients, read: async (pane, panes) => {
    const child = options.acp?.forPane(pane.pane_id);
    // an ACP child that asks for a start on another PC shows that card before its keeper's (shownPromptText does it for any other pane)
    return child ? crossPcCards.shown(pane.pane_id)?.id ?? acpPrompt(child)?.id ?? null : shownPromptText(pane, panes, { codexHome: options.codexHome, openCodeStateDir: options.openCodeStateDir, openCodeState: watchedOpenCode, ompLookups: watchedOmp, answers: options.openCodeState });
  } });

  const stopAcp = options.acp?.onStatus(child => {
    if (child.client.status === "unknown") holdPendingPane(child.terminal, { code: "input_not_ready", message: "The ACP connection changed; review the pending message before sending" });
  });
  const { mayType, chatConnected, authorizeSocket, admit, setRole, watchPane, unwatchPane, killWatches, end } = createConnections({ clients, present, pending: { close: closeConnection }, devices, detachClaimed,
    dropClaims: (client) => { dropClaims(client); promptWatch.drop(client); fapEvents.drop(client); } });
  const browserControl = createBrowserControl(options.serverBrowser ?? null, clients);
  const { push, alertWebhook, omo, gjc, letta, claudeAgents, opencodeAgents, taskAgents, plans, clientSnapshot, deliverySnapshot, currentHerdrLifetime, queueHeld, countVisit, machines, broadcastAll, logPushError, collector, waitTimer, hookTurn, contextChanged, sidebarTurns } = createStatusHub({ options, devices, preferences, clients, present, pending, drainPending, holdPendingPane, usage, usageLogin,
    // the messages first: the old ID's terminal closing holds what it still leases
    paneMoved: (from, to) => { movePendingPane(from, to); paneMoved(from, to); } });
  const { featuresChanged, ...socketHandlers } = createSocket({
    chatLeft: options.chatLeft,
    herdrFailure: options.herdrFailure,
    accountEnabled: options.accountOpensAll,
    serverBrowser: options.serverBrowserFeature,
    serverBrowserOff: options.serverBrowserOff,
    clients, present, stopped: () => stopped, admit, setRole: (client, mode) => { setRole(client, mode); if (mode === "observe") releaseFit(client); }, watchable: () => capabilities().attach === "pty-cli", terminalHistory: () => capabilities().attach !== "pty-cli", terminalModes: () => capabilities().attach === "hc", watchPane, unwatchPane, end, holdPending, attachments, clientSnapshot, herdrLifetime: currentHerdrLifetime, browserSnapshot, countVisit, drainOutput,
    notices: { replay: (deviceId) => devices.noticeReplay(deviceId), seen: (deviceId, seq) => devices.noticeSeen(deviceId, seq), block: (record, onApplied) => devices.applyBlock(record, "session", onApplied), open: id => devices.openNotices().find(n => n.id === id), mayAnswer: (caller, id) => devices.mayAnswerNotice(caller, id), decide: (id, replay) => devices.decideNotice(id, replay), itsMe: (deviceId, id, provedKey) => devices.itsMe(deviceId, id, provedKey) },
    // each frame type by name, with the handler of the module that owns it: anything else on a frame object never
    // becomes a frame a client can send, and a type named twice fails the build instead of replacing a handler
    frames: {
      attach: terminalFrames.attach,
      "take-over": terminalFrames["take-over"],
      detach: terminalFrames.detach,
      "conversation-watch": terminalFrames["conversation-watch"],
      "prompt-watch": promptWatch.frames["prompt-watch"],
      "fap-events": fapEvents.frames["fap-events"],
      "pty-ack": terminalFrames["pty-ack"],
      resize: terminalFrames.resize,
      "release-size": terminalFrames["release-size"],
      input: inputFrames.input,
      keys: inputFrames.keys,
      secret: inputFrames.secret,
      insert: inputFrames.insert,
      submit: pendingFrames.submit,
      "pending-action": pendingFrames["pending-action"],
      "browser-control": browserControl.frames["browser-control"],
      "browser-input": browserControl.frames["browser-input"],
    },
  });
  // a journal entry goes at once to each connected row it concerns (P10); one not connected hears it at its next connect
  devices.onNotice((entry) => {
    for (const client of clients) {
      const notice = client.data.deviceId === undefined ? null : devices.noticeFor(client.data.deviceId, entry);
      if (notice) send(client, { type: "device-notice", notice });
    }
  });
  // however a connection ends (closed, revoked, stalled), its socket closes: the tabs it held go back to their agents.
  // Bun's own sockets and a relay session's (server/relay/link.ts, direct.ts) both close through these
  const connectionHandlers: typeof socketHandlers = {
    ...socketHandlers,
    close: (client, code, reason) => { socketHandlers.close(client, code, reason); browserControl.leave(client); },
  };
  const websocket: WebSocketHandler<SocketData> = {
    ...connectionHandlers,
    open: (ws) => connectionHandlers.open(ws),
    message: (ws, message) => connectionHandlers.message(ws, message),
    close: (ws, code, reason) => connectionHandlers.close(ws, code, reason),
    drain: (ws) => connectionHandlers.drain(ws),
  };
  let outputTimer: ReturnType<typeof setInterval> | undefined;

  return {
    featuresChanged,
    sidecar, serialize, settleAfterTyping, push, alertWebhook, logPushError, omo, gjc, claudeAgents, opencodeAgents, taskAgents, plans, clientSnapshot, machines, broadcastAll, collector, websocket, queueFirstMessage, askFirstMessage, hookTurn,
    chatConnected, sidebarTurns,
    /**
     * Readies an agent's input box for a send that is not the chat's (a FAP terminal child): for Claude Code, `sent` is
     * that sender's own last message, whose copy Claude put back may be cleared; any other text there throws input_draft.
     */
    freeAgentInput(paneId: string, kind: string, sent: string | null, deadline: number, mayType: () => boolean): Promise<void> {
      // asked before each key it presses: a person who took the child over meanwhile stops it
      const authorize = () => { if (!mayType()) throw new HerdrError("taken_over", "A person took this session over."); };
      return kind === "claude" ? freeClaudeBox(paneId, false, authorize, deadline, false, sent) : freeAgentInput(paneId, kind);
    },
    hookContextChanged(paneId: string, context: PaneContext | null): void {
      contextChanged(paneId, context);
      // A model's window or its live token count can change without a transcript append.
      notifyConversation(paneId, context === null ? "context:unknown" : `context:${context.used}:${context.window}`);
    },
    holdsPending: (paneId: string): boolean => pending.holds(paneId),
    inputEmpty: async (paneId: string, agent: string): Promise<boolean | null> => {
      if (agent !== "claude") return null;
      try { return claudeInputEmpty(...await claudeBoxReads(paneId)); } catch { return false; }
    },
    socketHandlers: connectionHandlers,
    start(): void {
      // ACKs can stop arriving entirely (a suspended tab). Bound the pause even then.
      outputTimer = setInterval(() => {
        for (const paneId of pending.expire()) drainPending(paneId);
        for (const paneId of attachments.keys()) reconcileOutput(paneId);
      }, 100);
      outputTimer.unref();
    },
    stop(beforeTerminals: () => void): Promise<void> | undefined {
      stopped = true;
      stopAcp?.();
      conversations.stop();
      promptWatch.stop();
      clearInterval(outputTimer);
      collector.stop();
      omo.stop();
      gjc.stop();
      letta.stop();
      claudeAgents.stop();
      opencodeAgents.stop();
      clearInterval(waitTimer);
      plans.stop();
      const stoppingMachines = machines?.stop();
      beforeTerminals();
      for (const client of clients) killWatches(client);
      closeAttachments();
      return stoppingMachines;
    },
  };
}
