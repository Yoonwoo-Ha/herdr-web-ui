/**
 * The frames a page sends about its pending messages (pending.ts): a message sent to wait for the agent or typed at
 * once, Send now, Discard and Edit, and a held copy sent again. It reads the delivery's state through the values
 * createPendingDelivery hands it once (PendingFramesContext), the same objects its queue, leases and receipts live in.
 */
import { countRuntime } from "../runtime/quality.ts";
import { agyBinding } from "../panes/agy-selection.ts";
import { claudeNotReady, InputDraftError } from "./claude-live-box.ts";
import { pendingFault, pendingText, submitFraming, WithheldEnterError, type WithheldAction } from "./composer.ts";
import { type Client, type SocketLike, connectionOf, send } from "./connections.ts";
import { hostConnection } from "./connection-kinds.ts";
import { ATTACH_HELD_MESSAGE } from "./terminal-process.ts";
import type { HerdrPane, PendingMessage, PendingRemoval } from "../../../packages/protocol/protocol.ts";
import { withCheck } from "../herdr/channel.ts";
import { logSubmitRefused } from "../platform/connection-diagnostics.ts";
import { agentGet, HerdrError, type ProcessInfo } from "../herdr/client.ts";
import { noteSubmitted, prepareCommandSend } from "../panes/command-sends.ts";
import { shownInputBox } from "../agents/claude/claude-input.ts";
import { capabilities } from "../runtime/capabilities.ts";
import type { PendingInputs, FirstMessageAsk, PendingIdentity } from "../panes/pending-input.ts";
import { canQueueText, isQueueAgent } from "../../../packages/protocol/submit.ts";
import { submitNotTyped } from "../../../packages/protocol/submit-outcome.ts";
import { adoptHeldPiPin, piBinding, submittedPi } from "./pi-target.ts";
import type { PendingRequestBook } from "../panes/pending-requests.ts";
import { codexConsumedReplay } from "../agents/codex/codex-consumed.ts";
import { opencodeSessionOnScreen } from "../agents/opencode/opencode.ts";
import { selectionCurrent } from "../panes/selection-current.ts";
import { claudeGeneration, claudeGenerationAt, claudeJustStarted, localClaude } from "../agents/claude/claude-selection.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { RECEIPT_RESUME_ID } from "../../../packages/protocol/receipt-resume.ts";
import { taskKey, TaskReceipts } from "./task-receipts.ts";
import type { HarnessTask } from "../agents/common/command-driver.ts";
import { AGENT_NOT_READY, type PendingContextRead, TARGET_CHANGED, targetChanged, type createPendingTextDispatch } from "./pending-dispatch.ts";
import { agentLeftItsShell, isKnownShellForeground, isStandaloneCodexCommand, verifyAgyArrival, verifyCodexArrival, verifyOmoArrival, windowsShellIdle, type SubmittedTarget } from "./target-guard.ts";
import { omoRequiresLivePin, omoSwitchedFrom } from "./omo-target.ts";
import { takesKeys } from "./keyed-paste.ts";
import { paneSize } from "./paste-watch.ts";
import type { MessageWriter, Asked, BrowserLease, FirstMessageOwner, Frame, PI_SESSION_UNKNOWN, PendingItem, PendingLease, PendingOwner, PiTypedReceipt, SubmitReply, createPendingDelivery } from "./pending.ts";

/** What pendingFrames reads of the delivery that made it: the same values and functions, handed over once. */
export type PendingFramesContext = {
  messageWriter: MessageWriter;
  captureTarget: (paneId: string, typed: boolean, withPi?: boolean) => SubmittedTarget;
  options: Parameters<typeof createPendingDelivery>[0]["options"];
  clients: Set<Client>;
  attachments: Parameters<typeof createPendingDelivery>[0]["attachments"];
  laneBusy: (paneId: string) => boolean;
  serialize: <T>(paneId: string, task: () => T | Promise<T>) => Promise<T>;
  authorizeSocket: (client: Client) => void;
  submitText: Parameters<typeof createPendingDelivery>[0]["submitText"];
  queueHeld: (paneId: string, fresh: boolean) => boolean;
  cardWaiting: (paneId: string) => boolean;
  SUBMIT_DEADLINE_MS: number;
  commands: Map<string, { hash: string; at: number; fault?: { code: string; message?: string | undefined; } | undefined; pending?: Pick<PendingMessage, "id" | "created_at" | "request_id" | "agent_only" | "state"> | undefined; }>;
  PI_RESUME_LIMIT: number;
  pending: PendingInputs<PendingOwner, PendingLease | null>;
  hasGrant: (id: string) => boolean;
  elapsed: () => number;
  resumeKey: (client: Client, paneId: string, id?: string) => string | undefined;
  PI_RESUME_MS: number;
  completed: { paneId: string; key: string; id: string; outcome: "sent" | "discarded" | "consumed" | "held" | "uncertain" | "sending"; at: number; hash?: string; gone?: true; agySelection?: string | undefined; pi?: PendingIdentity | undefined; }[];
  submitting: Set<string>;
  requestBook: (client: Client) => PendingRequestBook<SubmitReply>;
  requestFingerprint: (message: Frame<"submit">, agentOnly: boolean) => string;
  pendingLease: (owner: Client, paneId: string) => BrowserLease;
  pendingContext: (owner: Client, paneId: string, lease: PendingLease, identity?: PendingIdentity, pasted?: boolean, agentOnly?: boolean, acceptWaitingCard?: boolean, submittedOmoDisplayed?: string | null) => Promise<PendingContextRead>;
  pinPiSession: (submitted: ReturnType<typeof submittedPi> | undefined, identity: PendingIdentity, confirmed: boolean, processes?: ProcessInfo) => Promise<typeof PI_SESSION_UNKNOWN | undefined>;
  omoUnpinnedFault: (identity: PendingIdentity) => typeof TARGET_CHANGED | undefined;
  typedWhileOmpStarted: (paneId: string) => boolean;
  dispatchPendingText: ReturnType<typeof createPendingTextDispatch>;
  authorizePending: (owner: Client, paneId: string, lease: PendingLease) => void;
  replayPendingOutcome: (owner: Client, paneId: string, id: string) => boolean;
  draftConfirmations: WeakMap<SocketLike, Map<string, { draft: string | null; identity: PendingIdentity; box?: string | null; }>>;
  drainPending: (paneId: string) => void;
  askFirstMessage: (requester: string | null) => FirstMessageAsk;
  pendingRequests: WeakMap<SocketLike, PendingRequestBook<SubmitReply>>;
  ompWaits: Set<string>;
  ompStarts: Map<string, { typed: number; until: number; }>;
  linesTyped: Map<string, number>;
  currentIdentity: (paneId: string, bound?: number | null, kind?: string | null, pinned?: PendingIdentity) => Promise<{ pane: HerdrPane; identity: PendingIdentity; shellPid: number | null; processes: ProcessInfo | undefined; recognized: boolean; held: { pid: number; started: number | null; } | null; }>;
  behindCodexTurn: (paneId: string, over: Promise<boolean>) => void;
  pushResumed: (owner: Client, paneId: string, kept: string, part: { removed: PendingRemoval[]; } | { held: string[]; held_ms: Record<string, number>; held_until: Record<string, number>; server_time: number }) => void;
  prunePi: () => void;
  withdrawn: WeakSet<PendingItem>;
  piTyped: Map<string, PiTypedReceipt[]>;
  discardPiReceipt: (owner: Client, paneId: string, id: string) => boolean;
  bindLaunched: (item: PendingItem) => Promise<"bound" | "wait" | "ended">;
  dispatchPending: (item: PendingItem, automatic: boolean, arrivedAt: number, interruptWorkingCodex?: boolean, by?: Client | null) => Promise<SubmitReply>;
  takenWithPane: (item: PendingItem, since: number) => void;
  FIRST_MESSAGE_OWNER: FirstMessageOwner;
  isClient: (owner: PendingOwner) => owner is Client;
  agentRuns: (identity: PendingIdentity, recognized: boolean) => boolean;
  TYPED_WHILE_WAITING: { code: string; message: string };
  LAUNCH_GONE: { code: string; message: string };
};

export function createPendingFrames({ messageWriter, captureTarget, options, clients, attachments, serialize, laneBusy, authorizeSocket, submitText, queueHeld, cardWaiting, SUBMIT_DEADLINE_MS, commands, PI_RESUME_LIMIT, pending, hasGrant, elapsed, resumeKey, PI_RESUME_MS, completed, submitting, requestBook, requestFingerprint, pendingLease, pendingContext, pinPiSession, omoUnpinnedFault, typedWhileOmpStarted, dispatchPendingText, authorizePending, replayPendingOutcome, draftConfirmations, drainPending, askFirstMessage, pendingRequests, ompWaits, ompStarts, linesTyped, currentIdentity, behindCodexTurn, pushResumed, prunePi, withdrawn, piTyped, discardPiReceipt, bindLaunched, dispatchPending, takenWithPane, FIRST_MESSAGE_OWNER, isClient, agentRuns, TYPED_WHILE_WAITING, LAUNCH_GONE }: PendingFramesContext) {
  // per connection and pane: the message whose Claude paste had its Enter withheld (WithheldEnterError), as pasted and where
  const withheldConfirmations = new WeakMap<SocketLike, Map<string, { text: string; identity: PendingIdentity; pasted: string }>>();
  function matchesTarget({ pane, identity }: Pick<PendingContextRead, "pane" | "identity">, target: string | undefined, agentOnly: boolean): boolean {
    const openCode = identity.agent === "opencode";
    if (target === undefined) return !openCode;
    if (!agentOnly && !openCode) throw new HerdrError("invalid_delivery", "Only OpenCode supports a session-bound skill send");
    const selected = openCode ? opencodeSessionOnScreen(pane) !== null : identity.codexSelection != null || identity.claudeSelection !== undefined;
    return selected && sessionBinding(pane, options.currentLifetime?.()) === target && selectionCurrent(pane);
  }

  // What became of a send is told only to who could send it again: a connection that may type, in the scope its
  // command keys have (submit, below). Any other is answered that the PC does not know the send.
  const tasks = new TaskReceipts(clients, (client, paneId) => {
    try { authorizeSocket(client); } catch { return undefined; }
    return client.data.deviceId || client.data.bridge || client.data.managedReceipts ? resumeKey(client, paneId, client.data.commandBrowser) : undefined;
  }, elapsed, PI_RESUME_MS, PI_RESUME_LIMIT, (key) => {
    // a replay receipt counts from its send's last change: a retry after a turn longer than the window is not sent again
    const command = commands.get(key);
    if (!command) return;
    commands.delete(key);
    commands.set(key, { ...command, at: elapsed() });
  }, send);
  const pendingFrames = {
    tasks,
    "task-lookup"(client: Client, message: Frame<"task-lookup">): void {
      if (typeof message.pane_id !== "string" || !message.pane_id || typeof message.request_id !== "string" || !RECEIPT_RESUME_ID.test(message.request_id)) {
        send(client, { type: "error", code: "invalid_task_lookup", message: "pane_id must be a string and request_id a command key" });
        return;
      }
      prunePi();
      tasks.lookup(client, message.pane_id, message.request_id);
    },
    async submit(client: Client, message: Frame<"submit">): Promise<void> {
      let claim: { key: string; hash: string } | undefined;
      // a held copy sent again is the send its row was accepted under
      const started = (task: HarnessTask): void => {
        if (claim) tasks.started(claim.key, task);
        else if (typeof message.resend_id === "string") tasks.dispatched(message.resend_id, task);
      };
      let uncertain = false;
      const afterWriteFailure = (): void => { uncertain = true; };
      // the code-owned name of the check behind the refusal being answered, for the log line only
      let refusedCheck: string | undefined;
      const result = (ok: boolean, code?: string, text?: string, accepted?: PendingMessage, draft?: string | null, box?: string | null, typedNow = false, sendingAt?: string) => {
        countRuntime(ok ? "submit_accepted" : "submit_refused");
        if (!ok && code) logSubmitRefused(code, refusedCheck, message.queue_agent !== undefined && isQueueAgent(message.queue_agent) ? message.queue_agent : undefined, message.delivery === "queue" || message.delivery === "hold" ? message.delivery : "now");
        const fault = !ok && code && uncertain ? { code, message: text } : undefined;
        if ((ok || fault) && claim) {
          if (commands.size >= PI_RESUME_LIMIT) {
            // the receipt of a send the PC still works on is the last to make room
            let spare: string | undefined;
            for (const key of commands.keys()) {
              spare ??= key;
              if (!tasks.active(key)) { spare = key; break; }
            }
            commands.delete(spare!);
          }
          const pending = accepted && { id: accepted.id, created_at: accepted.created_at, request_id: accepted.request_id, agent_only: accepted.agent_only,
            state: message.delivery === "hold" ? "held" as const : "queued" as const };
          commands.set(claim.key, { hash: claim.hash, at: elapsed(), pending, fault });
        }
        if (claim) {
          if (accepted) tasks.accepted(claim.key, accepted, pending.get(client, message.pane_id, accepted.id)?.inFlight);
          else if (ok) tasks.typed(claim.key);
          // a refusal typed nothing; one after a write may have
          else tasks.report(claim.key, fault ? "outcome_unknown" : "failed");
        }
        send(client, {
          type: "submit-result", id: message.id, pane_id: message.pane_id, ok, ...(accepted ? { pending: accepted } : {}), ...(typedNow ? { typed_now: true as const } : {}), ...(code ? { code, message: text } : {}),
          ...(ok && sendingAt ? { sending_at: sendingAt } : {}),
          ...(draft ? { draft } : {}), ...(!draft && typeof box === "string" ? { box } : {}),
        });
      };
      if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string" || !message.pane_id
        || typeof message.text !== "string" || typeof message.payload !== "string") {
        send(client, { type: "error", code: "invalid_submit", message: "id must be an integer, pane_id, text and payload strings" });
        return;
      }
      const waits = message.delivery === "queue" || message.delivery === "hold";
      const agent = message.queue_agent;
      if (agent !== undefined && (!isQueueAgent(agent) || message.delivery !== "queue" || message.agent_only !== true
        || (agent === "claude" && message.pending_target === undefined))) {
        result(false, "invalid_delivery", "Use an agent-only queue request with the original agent and its required session target");
        return;
      }
      if (message.expected_target !== undefined &&
          (typeof message.expected_target !== "string" || !message.expected_target || message.agent_only !== true || waits
            || message.clear_draft !== undefined || message.send_anyway !== undefined || message.resend_id !== undefined)) {
        result(false, "invalid_delivery", "A session target requires an immediate agent-only message");
        return;
      }
      if (message.pending_target !== undefined &&
          (typeof message.pending_target !== "string" || !message.pending_target || (!waits && message.resend_id === undefined))) {
        result(false, "invalid_delivery", "A pending target requires a queued or held message");
        return;
      }
      if (message.command_key !== undefined && (typeof message.command_key !== "string" || !RECEIPT_RESUME_ID.test(message.command_key)
        || message.typed === true || message.resend_id !== undefined)) {
        result(false, "invalid_delivery", "Use a command key only for a chat draft, as a UUID");
        return;
      }
      if ((message.delivery !== undefined && message.delivery !== "immediate" && !waits)
        || (waits && message.typed !== undefined && message.typed !== false)) {
        result(false, "invalid_delivery", "Use immediate delivery, or queue or hold a chat message");
        return;
      }
      if (message.clear_draft !== undefined && (typeof message.clear_draft !== "string" || !message.clear_draft
        || waits || (message.typed !== undefined && message.typed !== false))) {
        result(false, "invalid_delivery", "Clear a terminal draft only for a chat message sent at once");
        return;
      }
      if (message.send_anyway !== undefined && (message.send_anyway !== true || waits || message.clear_draft !== undefined
        || (message.typed !== undefined && message.typed !== false))) {
        result(false, "invalid_delivery", "Send anyway only a chat message sent at once, without clearing a draft");
        return;
      }
      if (message.withheld !== undefined && ((message.withheld !== "send" && message.withheld !== "take_back") || waits
        || (message.typed !== undefined && message.typed !== false) || message.clear_draft !== undefined || message.send_anyway !== undefined
        || message.resend_id !== undefined || message.expected_target !== undefined || message.pending_target !== undefined)) {
        result(false, "invalid_delivery", "Send it or Take it back only a chat message whose Enter was withheld, at once");
        return;
      }
      if (message.resend_id !== undefined && (typeof message.resend_id !== "string" || !message.resend_id || message.resend_id.length > 128
        || waits || message.typed === true || message.clear_draft !== undefined || message.send_anyway !== undefined)) {
        result(false, "invalid_delivery", "Use a held-copy resend id only for an immediate chat message");
        return;
      }
      if (message.resend_generation !== undefined && (!Number.isSafeInteger(message.resend_generation) || message.resend_generation < 0 || message.resend_id === undefined)) {
        result(false, "invalid_delivery", "A resend generation must be a nonnegative integer with a held-copy id");
        return;
      }
      // #511: a chat message for an agent alone (comments on a reply, whose `> quote` lines a shell would run as redirects)
      if (message.agent_only !== undefined && (message.agent_only !== true || message.typed === true)) {
        result(false, "invalid_delivery", "Only a chat message can be for an agent alone, with agent_only true");
        return;
      }
      // a saved copy's resend keeps the rule its accepted message had, even from a page that lost the flag
      const agentOnly = message.agent_only === true
        || (typeof message.resend_id === "string" && pending.agentOnly(message.pane_id, message.resend_id));
      if (connectionOf(client).mode === "observe") {
        result(false, "read_only", "this connection is in observe mode");
        return;
      }
      // another web bridge has this pane's terminal: its user types there, not this one
      if (attachments.get(message.pane_id)?.held) {
        result(false, "attach_held", ATTACH_HELD_MESSAGE);
        return;
      }
      let framed = { text: message.text, payload: message.payload };
      if (!waits) {
        try { framed = submitFraming(message.text, message.payload, message.typed === true); }
        catch (error) { const fault = pendingFault(error, options.herdrFailure); refusedCheck = fault.check; result(false, fault.code, fault.message); return; }
      }
      const arrivedAt = Date.now();
      // A startup wait may end while this submit awaits the lane, the roster or the write gate.
      // The hold already observed belongs to this message even after the startup tracker is gone.
      let typedAtStart = !message.typed && !message.resend_id && typedWhileOmpStarted(message.pane_id);
      const typedDuringStart = () => typedAtStart ||= typedWhileOmpStarted(message.pane_id);
      try {
        // Capture arrival-time target facts inside the try block so unexpected OS lookup failures
        // surface as a correlated submit-result refusal rather than an uncaught socket error.
        const arrival = captureTarget(message.pane_id, message.typed === true, false);
        const submittedClaude = arrival.claudeGeneration;
        const cold = !submittedClaude && !laneBusy(message.pane_id);
        const requireAgy = (identity: PendingIdentity, confirmedOtherForeground = false) =>
          verifyAgyArrival(arrival, identity, confirmedOtherForeground);
        const requireCodex = (identity: PendingIdentity) => verifyCodexArrival(arrival, identity);
        // An authenticated machine bridge has already scoped the correlator to its
        // downstream principal (RelayReceiptIds); a bare unpaired socket has not.
        const scopedCommand = message.command_key && (client.data.deviceId || client.data.bridge || client.data.managedReceipts);
        const scope = scopedCommand && resumeKey(client, message.pane_id, client.data.commandBrowser);
        if (scopedCommand && !scope && !client.data.attached.has(message.pane_id)) {
          throw new HerdrError("input_not_ready", "The pane is not attached yet; nothing was typed");
        }
        if (scope) {
          authorizeSocket(client);
          const key = taskKey(scope, message.pane_id, message.command_key!);
          const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify([message.text, message.expected_target ?? message.pending_target])).digest("hex");
          const receipt = commands.get(key);
          if (receipt && (tasks.active(key) || elapsed() - receipt.at < PI_RESUME_MS)) {
            if (receipt.hash !== hash) throw new HerdrError("invalid_submit_id", "This command key belongs to another draft");
            if (receipt.fault) { result(false, receipt.fault.code, receipt.fault.message); return; }
            const copy = receipt.pending;
            const disposition = copy && completed.find((item) => item.id === copy.id && item.key === scope && item.paneId === message.pane_id)?.outcome;
            const settled = disposition === "sent" || disposition === "discarded";
            const held = copy?.state === "held" && (disposition === "held" || pending.get(client, message.pane_id, copy.id)?.message.state === "held");
            send(client, { type: "submit-result", pane_id: message.pane_id, id: message.id, ok: true, replayed: true,
              ...(copy && !settled ? { pending: { ...copy, text: pendingText(message.text), state: held ? "held" : "queued" } } : {}) });
            return;
          }
          if (receipt) commands.delete(key);
          if (submitting.has(key)) throw new HerdrError("pending_busy", "This draft is already being submitted");
          if (submitting.size >= PI_RESUME_LIMIT) throw new HerdrError("pending_limit", "Too many drafts are being submitted");
          submitting.add(key);
          claim = { key, hash };
          tasks.begin(key, message.pane_id, message.command_key!);
        }
        if (waits) {
          const book = requestBook(client);
          const fingerprint = requestFingerprint(message, agentOnly);
          const previous = book.get(message.id, fingerprint);
          const lease = previous ? null : pendingLease(client, message.pane_id);
          // Older clients and the SDK queue for a pane. Share the agent read Pi already starts at
          // admission. Only an OpenCode queue waits for its session before it can accept the message.
          const lifetime = !previous && agent === undefined && message.pending_target === undefined ? options.currentLifetime?.() : undefined;
          const atArrival = lifetime ? agentGet(message.pane_id).catch(() => null) : undefined;
          const submitted = previous ? undefined : submittedPi(message.pane_id, atArrival);
          const enqueue = async (canRecover: boolean): Promise<SubmitReply> => {
            const text = pendingText(message.text);
            const mark = pending.mark(message.pane_id);
            const acceptWaitingCard = capabilities().agents === "reported" || message.delivery === "hold";
            let context: PendingContextRead;
            try {
              context = await pendingContext(client, message.pane_id, lease!, undefined, false, false, acceptWaitingCard, arrival.omoDisplayedSession);
            } catch (error) {
              // A detach during the submission proof can precede even the lane's
              // first lease check. Preserve the pinned draft without write authority.
              if (!(error instanceof HerdrError) || error.code !== "pending_lease_lost" || message.pending_target !== undefined || (agent !== undefined && agent !== "pi")) throw error;
              const piSession = await submitted?.target;
              if (!piSession) throw error;
              const { identity } = await currentIdentity(message.pane_id);
              if (identity.agent !== "pi") throw error;
              return { ok: true, pending: pending.enqueue(client, message.pane_id, message.id, text, null,
                { ...identity, piSession }, true, agentOnly).message };
            }
            let target = message.pending_target;
            if (context.identity.agent === "opencode" && atArrival) {
              const shown = await atArrival;
              const binding = shown && sessionBinding(shown, lifetime);
              if (!binding) throw targetChanged("opencode-binding-missing");
              target = binding;
            }
            const confirmedOther = context.identity.agent !== "agy"
              && (context.agentInFront || (context.identity.agent === null
                && isKnownShellForeground(context.processes, context.identity.processPid)
                && await windowsShellIdle(context.identity.processPid, context.processes)));
            const requireTarget = () => {
              requireAgy(context.identity, confirmedOther);
              requireCodex(context.identity);
              // Reject if OmO exited to a shell/other agent while queued admission waited; same-agent session switches stay held (#6647).
              verifyOmoArrival(arrival, context.identity, true);
              if (agent !== undefined && agent !== context.identity.agent) throw targetChanged("queue-agent-mismatch");
              if (agent === "codex" && message.pending_target === undefined && context.identity.codexSelection !== undefined) {
                throw targetChanged("codex-selection-unexpected");
              }
              if (!matchesTarget(context, target, agentOnly)) {
                throw targetChanged("pending-target-mismatch");
              }
            };
            requireTarget();
            if (target !== undefined) context.identity.pendingTarget = target;
            if (submittedClaude !== undefined && context.identity.agent !== "claude") throw targetChanged("submitted-claude-not-claude");
            if (localClaude(context.identity.agent)) {
              context.identity = { ...context.identity, claudeSelection: submittedClaude,
                claudeRecovery: canRecover ? context.identity.claudeSelection : undefined };
            }
            // an older app's bare /resume (command-sends.ts olderAppResume): answered as pane-only, never queued or typed
            const withheld = prepareCommandSend(context.pane, text, context.screen);
            if (withheld?.withheld) { noteSubmitted(message.pane_id, text, withheld); return { ok: true }; }
            typedDuringStart();
            if (context.identity.agent === null) {
              // A queue request has no shell fallback. Preserve evidence that Pi left while it waited.
              await submitted?.target;
              submitted?.watchNonPi(context.identity);
              throw new HerdrError(AGENT_NOT_READY.code, AGENT_NOT_READY.message);
            }
            const noPiSession = await pinPiSession(submitted, context.identity, context.agentInFront, context.processes);
            const initialHold = noPiSession ?? omoUnpinnedFault(context.identity) ?? (omoSwitchedFrom(arrival.omoDisplayedSession, context.identity) ? TARGET_CHANGED : undefined);
            const shellAlone = await agentLeftItsShell(context.identity, context.agentInFront, context.processes);
            if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "This pending message waited too long; nothing was typed");
            if (shellAlone || (agentOnly && !context.agentInFront)) throw new HerdrError(AGENT_NOT_READY.code, AGENT_NOT_READY.message);
            const held = queueHeld(message.pane_id, false);
            const cardBlocked = context.cardBlocked || cardWaiting(message.pane_id);
            const native = agent !== undefined && canQueueText(agent, text) && (agent !== "claude" || localClaude(agent));
            if (native && agent === "codex") context.identity.requireEmptyCodexEditor = true;
            let waited = false;
            if (!cardBlocked && (native || (!context.working && !held))) {
              // A request that raced the turn's finish still needs cancellable
              // paste + Enter; agent.prompt commits its key inside herdr.
              // A held message is never typed by arriving after the turn: it waits for Send now.
              // Queued, it never clears a stopped send Claude put back in its box, as the drain does not (#2546).
              const queue = native ? "native" : "next-turn";
              if (initialHold === undefined && message.delivery !== "hold" && !pending.waiting(message.pane_id, queue) && !typedDuringStart()) {
                const sendingAt = new Date().toISOString();
                const typed = await dispatchPendingText(client, message.pane_id, text, lease!, context.identity, false, arrivedAt,
                  (working) => pending.typedAtOnce(message.pane_id, working), false, message.id, agentOnly, queue, { uncertain: afterWriteFailure, started });
                if (typed.ok) return { ...typed, sending_at: sendingAt };
                if (typed.code === "pending_wait") waited = true;
                else if (!(native && (typed.code === "native_queue_unavailable" || (typed.code === "input_draft" && typed.refusal)))) return typed;
              }
            }
            if (!waited) pending.observe(message.pane_id, held && !context.working ? "working" : context.pane.agent_status, mark);
            // hold: kept for the owner's Send now, never sent by the turn's end. A queue request accepted over a
            // waiting card while herdr already reports the agent at rest is also held so clearing the card cannot
            // auto-type it into a turn resumed by answering the card (verified by verify-turn-gate).
            const holdRow = message.delivery === "hold" || (cardBlocked && !context.working);
            requireTarget();
            const item = pending.enqueue(client, message.pane_id, message.id, text, lease!, context.identity, holdRow, agentOnly, initialHold);
            if (target !== undefined) item.message.pending_target = target;
            // the lease was last checked before the awaits above (pinPiSession, a send put off): a page that left the pane
            // meanwhile was held by holdPending before this row existed, so it is held now as that would have held it
            try {
              authorizePending(client, message.pane_id, lease!);
              if (item.message.state === "queued" && context.agentInFront && context.identity.terminalId
                && (context.identity.processBirth != null || sessionBinding(context.pane, options.currentLifetime?.()) !== null)) {
                lease!.accepted = true;
              }
            } catch { pending.hold(client, message.pane_id); }
            if (typedDuringStart()) pending.holdQueued(message.pane_id, TYPED_WHILE_WAITING);
            return { ok: true, pending: item.message };
          };
          const reply = previous ?? book.run(message.id, fingerprint, () => {
            // The request book defers its task. Another input can take the lane before this turn is registered.
            const canRecover = cold && !laneBusy(message.pane_id);
            return serialize(message.pane_id, () => enqueue(canRecover))
              .catch((error): SubmitReply => ({ ok: false, ...pendingFault(error, options.herdrFailure) }));
          });
          const answer = await reply;
          const accepted = answer.pending ? pending.get(client, message.pane_id, answer.pending.id)?.message : undefined;
          if (answer.pending && !accepted) replayPendingOutcome(client, message.pane_id, answer.pending.id);
          const refusal = answer.refusal;
          if (refusal && (refusal.draft || refusal.box !== null)) {
            let confirmations = draftConfirmations.get(client);
            if (!confirmations) { confirmations = new Map(); draftConfirmations.set(client, confirmations); }
            confirmations.set(message.pane_id, refusal);
          }
          const typedNow = !previous && answer.ok && answer.pending === undefined;
          refusedCheck = answer.check;
          result(answer.ok, answer.code, answer.message, accepted, refusal?.draft ?? null, refusal && refusal.box !== null ? shownInputBox(refusal.box) : null,
            typedNow, typedNow ? answer.sending_at : undefined);
          drainPending(message.pane_id);
          return;
        }
        let sendingAt: string | undefined;
        let behind: PendingMessage | undefined;
        const queuable = message.typed !== true && message.resend_id === undefined && message.clear_draft === undefined && message.send_anyway !== true
          && message.withheld === undefined;
        const fingerprint = requestFingerprint(message, agentOnly);
        let recorded: Promise<SubmitReply> | undefined;
        // taken as the frame comes, for a message that is queued after all (below): a lease taken in the lane would be a
        // new one for a page that left the pane and came back while its frame waited there
        const arrived = queuable ? (() => { try { return pendingLease(client, message.pane_id); } catch { return null; } })() : null;
        // and for one whose pane was not ready yet as it came, its page leaving the pane meanwhile is noted (holdRequested)
        const way = queuable && arrived === null ? askFirstMessage(client.data.connectionId) as Asked : null;
        way?.at(message.pane_id);
        const submitted = message.typed === true ? undefined : submittedPi(message.pane_id);
        // a saved copy's held Pi pin takes this send's reads from its arrival, also while it waits for the pane or once refused
        if (message.resend_id !== undefined) submitted?.into(pending.resendPi(message.resend_id));
        // Send it and Take it back answer the withheld paste of this same message on this pane, and nothing else
        const withheldAction = (): WithheldAction | undefined => {
          if (message.withheld === undefined) return undefined;
          const held = withheldConfirmations.get(client)?.get(message.pane_id);
          if (!held || held.text !== message.text) throw new HerdrError("pending_target_changed", "No withheld paste of this message is known on this pane; nothing was pressed");
          return { action: message.withheld, identity: held.identity, pasted: held.pasted };
        };
        const dispatch = async (heldAgy?: string, heldPi?: PendingIdentity) => {
          const originalPi = message.resend_id === undefined ? undefined : pending.resendPi(message.resend_id) ?? heldPi;
          // a held receipt alone (its sender's record gone) is known only here; this send arrived when its frame came
          submitted?.into(originalPi);
          if (originalPi && submitted) originalPi.piSince = submitted.since;
          // a message that was queued after all (below) is answered from its record when its frame comes again, asked in
          // the frame's turn as the choice below is: listed once, and never typed again once it was sent or discarded
          if (queuable && pendingRequests.get(client)?.has(message.id)) { recorded = requestBook(client).get(message.id, fingerprint); return; }
          if (attachments.get(message.pane_id)?.held) throw new HerdrError("attach_held", ATTACH_HELD_MESSAGE);
          // A chat message sent at once while the pane's queue waits for its omp to take input (a new workspace's first
          // message) would wait for the same report with the pane's lane held, and be typed ahead of what waits there.
          // And one sent after the terminal was typed into during that start would be pasted behind those words: it is accepted
          // and held, as what waited was.
          const waitsForOmp = () => queuable && (typedDuringStart() || (ompWaits.has(message.pane_id) && pending.waiting(message.pane_id)));
          const queueForOmp = async () => {
            if (message.expected_target !== undefined) throw new HerdrError("agent_not_ready", "Wait for this agent to finish starting before sending.");
            if (way?.left) throw new HerdrError("pending_lease_lost", "This message's page left the pane while it waited its turn; nothing was typed");
            const lease = arrived ?? pendingLease(client, message.pane_id);
            const context = await pendingContext(client, message.pane_id, lease, undefined, false, false, false, arrival.omoDisplayedSession);
            const confirmedOther = context.identity.agent !== "agy"
              && (context.agentInFront || (context.identity.agent === null
                && isKnownShellForeground(context.processes, context.identity.processPid)
                && await windowsShellIdle(context.identity.processPid, context.processes)));
            requireAgy(context.identity, confirmedOther);
            requireCodex(context.identity);
            verifyOmoArrival(arrival, context.identity, true);
            if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "This message waited too long; nothing was typed");
            typedDuringStart();
            const queued = await requestBook(client).run(message.id, fingerprint, async (): Promise<SubmitReply> => {
              const noPiSession = await pinPiSession(submitted, context.identity, context.agentInFront, context.processes);
              const fault = typedDuringStart() ? TYPED_WHILE_WAITING : noPiSession ?? omoUnpinnedFault(context.identity) ?? (omoSwitchedFrom(arrival.omoDisplayedSession, context.identity) ? TARGET_CHANGED : undefined);
              return { ok: true, pending: pending.enqueue(client, message.pane_id, message.id, pendingText(message.text), lease, context.identity, false, agentOnly, fault).message };
            });
            behind = queued.pending;
            if (typedDuringStart()) pending.holdQueued(message.pane_id, TYPED_WHILE_WAITING);
          };
          if (waitsForOmp()) return queueForOmp();
          if (message.typed === true && ompStarts.has(message.pane_id)) linesTyped.set(message.pane_id, (linesTyped.get(message.pane_id) ?? 0) + 1);
          const current = message.typed === true ? null : await currentIdentity(message.pane_id, null, null, originalPi);
          if (current) {
            const confirmedOther = current.identity.agent !== "agy"
              && (current.recognized || (current.identity.agent === null
                && isKnownShellForeground(current.processes, current.identity.processPid)
                && await windowsShellIdle(current.identity.processPid, current.processes)));
            requireAgy(current.identity, confirmedOther);
            requireCodex(current.identity);
          }
          if (waitsForOmp()) return queueForOmp();
          // nobody had looked at this Claude when the message came; one sent from an OmO's conversation is for no Claude at all
          const unseen = cold && arrival.omoDisplayedSession === null && localClaude(current?.identity.agent);
          const claude = submittedClaude ?? (unseen ? await claudeGenerationAt(message.pane_id, arrivedAt) : undefined);
          if (current && (claude !== undefined || localClaude(current.identity.agent))
            && (!claude || current.identity.claudeSelection !== claude)) {
            const named = (message.expected_target ?? message.pending_target) !== undefined;
            if (unseen && !claude && !named && claudeJustStarted(current.identity.processBirth, arrivedAt)) throw claudeNotReady();
            throw targetChanged("claude-selection-changed");
          }
          // Send it and Take it back belong to the Claude the paste went to: no other agent's path may type them
          if (message.withheld !== undefined && current?.identity.agent !== "claude") {
            throw new HerdrError(TARGET_CHANGED.code, TARGET_CHANGED.message);
          }
          if (message.resend_id !== undefined) {
            const stored = pending.resendTarget(message.resend_id);
            // The sender's record can expire before its held receipt. Never bind an unknown copy to today's Agy.
            const originalAgy = pending.resendAgySelection(message.resend_id) ?? heldAgy;
            if (originalAgy !== current?.identity.agySelection
              || (localClaude(current?.identity.agent) && message.pending_target === undefined)
              || (stored !== undefined && stored !== message.pending_target)
              || !current || !matchesTarget(current, message.pending_target, agentOnly)) {
              throw targetChanged("queued-target-mismatch");
            }
            if (originalPi) adoptHeldPiPin(current.identity, originalPi);
          }
          if (agentOnly && (current === null || !agentRuns(current.identity, current.recognized))) throw new HerdrError(AGENT_NOT_READY.code, AGENT_NOT_READY.message);
          // Immediate OmO sends enforce arrival continuity (even if OmO exited to a shell) and the live-owner pin (#6646, #6647).
          if (current) {
            verifyOmoArrival(arrival, current.identity);
            const omoFault = omoUnpinnedFault(current.identity);
            if (omoFault) throw new HerdrError(omoFault.code, omoFault.message);
            if (await agentLeftItsShell(current.identity, current.recognized, current.processes)) throw new HerdrError(AGENT_NOT_READY.code, AGENT_NOT_READY.message);
          }
          sendingAt = new Date().toISOString();
          if (current) {
            const cold = await pinPiSession(submitted, current.identity, current.recognized, current.processes);
            if (waitsForOmp()) return queueForOmp();
            if (cold) throw withCheck(new HerdrError(cold.code, cold.message), "pi-session-unpinned");
            // Ovis's own guarded paste and Enter, as for a queued message, even for one sent at once
            const typeGuarded = async (lease: PendingLease = arrived ?? pendingLease(client, message.pane_id)): Promise<void> => {
              const reply = await dispatchPendingText(client, message.pane_id, framed.text, lease,
                current.identity, false, arrivedAt, undefined, false, message.id, agentOnly, false, { uncertain: afterWriteFailure, started });
              if (!reply.ok) throw withCheck(new HerdrError(reply.code ?? TARGET_CHANGED.code, reply.message ?? TARGET_CHANGED.message), reply.check);
            };
            const targetedAgy = current.identity.agent === "agy" && message.expected_target !== undefined;
            if (targetedAgy || current.identity.agent === "pi" || (current.identity.agent === "opencode" && message.resend_id !== undefined)) {
              current.identity.pendingTarget = message.expected_target ?? message.pending_target;
              // The Agy visit or Pi branch must match the selection. The writer checks again before paste and Enter.
              const binding = targetedAgy ? agyBinding(current.pane, current.identity.agySelection, options.currentLifetime?.())
                : piBinding(current.pane, current.identity.piSession, options.currentLifetime?.());
              if ((message.expected_target !== undefined && binding !== message.expected_target)
                || message.clear_draft !== undefined || message.send_anyway) {
                throw targetChanged("expected-target-mismatch");
              }
              if (message.expected_target !== undefined) current.identity.requireProgram = true;
              await typeGuarded();
              return;
            }
            // herdr's agent.prompt says an OmO is no longer in front while the Claude Code it runs its turns with is alive
            // beside it, and an agent-only message has no other way in (composer.ts)
            if (agentOnly && omoRequiresLivePin(current.identity.agent)
              && message.expected_target === undefined && message.clear_draft === undefined && !message.send_anyway && message.withheld === undefined) {
              await typeGuarded();
              return;
            }
            // A Codex that takes its text as keys (keyed-paste.ts); one on the server Ovis started for it takes the text there
            if (takesKeys(current.identity.agent, current.processes) && current.identity.codexSelection === undefined
              && (message.expected_target ?? message.pending_target ?? message.clear_draft) === undefined && !message.send_anyway) {
              authorizeSocket(client);
              // an older app's bare /resume, as submitText and the queue above answer it: nothing is typed
              const command = prepareCommandSend(current.pane, framed.text);
              if (command?.withheld) { noteSubmitted(message.pane_id, framed.text, command); return; }
              await typeGuarded({ sender: client, current: undefined, receiptKey: undefined, cols: () => attachments.get(message.pane_id)?.cols, size: () => paneSize(attachments.get(message.pane_id)) });
              return;
            }
          }
          const authorize = () => {
            authorizeSocket(client);
            if (current?.identity.piConflict) throw targetChanged("pi-conflict");
            if (queuable && typedDuringStart()) throw new HerdrError(TYPED_WHILE_WAITING.code, TYPED_WHILE_WAITING.message);
          };
          authorize();
          const delegated = hostConnection(client.data);
          const standaloneCodexCommand = !delegated && !arrival.codexServedAtArrival
            && isStandaloneCodexCommand(current?.pane, current?.pane ? prepareCommandSend(current.pane, framed.text) : undefined);
          const turn = await submitText(message.pane_id, framed.text, framed.payload, arrivedAt, message.typed === true, authorize, {
            nonPiOnly: true, delegated, verified: current?.identity, clearDraft: message.clear_draft, confirmation: draftConfirmations.get(client)?.get(message.pane_id), withheld: withheldAction(),
            sendAnyway: message.send_anyway === true, agentOnly, sendNow: message.resend_id !== undefined, afterWriteFailure,
            writer: messageWriter("composer", client, message.pane_id, current?.identity, {
              pane: current?.pane, agentOnly, text: framed.text,
              submittedAgyVisit: current?.identity.agent === "agy" ? arrival.agyVisit : undefined,
              standaloneCodexCommand,
            }), submittedClaude: claude,
            agySelection: current?.identity.agySelection, agyBound: true, expectedTarget: message.expected_target ?? message.pending_target,
          });
          if (turn?.task) started(turn.task);
          if (turn) behindCodexTurn(message.pane_id, turn.over);
        };
        if (message.resend_id !== undefined) {
          authorizeSocket(client);
          const id = message.resend_id, pane = message.pane_id, key = resumeKey(client, pane);
          const hash = new Bun.CryptoHasher("sha256").update(framed.text).digest("hex");
          let typedNow = false;
          // Every check and claim on the receipts runs in the pane's serialized turn, by the original ID: two
          // resends of one copy (any generations) see each other's claim, so the text is typed once.
          const answer = await serialize(pane, async () => {
            if (hasGrant(id)) return { ok: false, code: "pending_busy", message: "This message is already queued or being sent" };
            const unverified = pending.unverifiedLaunch(id);
            if (unverified) return { ok: false, ...unverified };
            if (options.stateDir) {
              let replay: ReturnType<typeof codexConsumedReplay>;
              try { replay = codexConsumedReplay(options.stateDir, id, pane, framed.text); }
              catch { return { ok: false, code: "pending_uncertain", message: "The saved delivery record could not be read. Check the terminal before sending again." }; }
              if (replay === "same") return { ok: true };
              if (replay === "different") return { ok: false, code: "invalid_submit_id", message: "This resend id already belongs to another message" };
            }
            // a claim answers every resend of its ID under any pane ID: a turn is its pane ID's, so a pane herdr moves
            // while the text is on its way would otherwise let another tab's copy, under the new ID, be typed beside it
            if (completed.some((entry) => entry.id === id && entry.outcome === "sending")) return { ok: false, code: "pending_busy", message: "This message is already being sent" };
            if (completed.some((entry) => entry.id === id && (entry.outcome === "sent" || entry.outcome === "consumed") && entry.paneId === pane && (entry.hash === undefined || entry.hash === hash))) return { ok: true };
            if (completed.some((entry) => entry.id === id && entry.outcome === "uncertain" && entry.paneId === pane)) return { ok: false, code: "pending_uncertain", message: "Check the terminal before sending this message again" };
            // the held receipt is this pane's and this browser's to claim, no other's
            const at = completed.findIndex((entry) => entry.id === id && entry.outcome === "held" && entry.paneId === pane && entry.key === key);
            const held = at >= 0 ? completed.splice(at, 1)[0] : undefined;
            const claim: (typeof completed)[number] = { paneId: pane, key: held?.key ?? key ?? "", id, outcome: "sending", at: elapsed() };
            completed.push(claim);
            const settle = (): void => { const at = completed.indexOf(claim); if (at >= 0) completed.splice(at, 1); };
            const restore = (): void => {
              if (!held || claim.gone) return;
              if (completed.some((entry) => entry.id === id && entry.outcome === "held")) return;
              held.paneId = claim.paneId;
              const back = completed.findIndex((entry) => entry.at > held.at);
              completed.splice(back < 0 ? completed.length : back, 0, held);
            };
            let sent: Awaited<ReturnType<typeof pending.resend>>;
            try {
              sent = await pending.resend(pane, id, hash, async () => {
                try { await dispatch(held?.agySelection, held?.pi); typedNow = true; return { ok: true }; }
                catch (error) { return { ok: false, ...pendingFault(error, options.herdrFailure) }; }
              }, message.resend_generation);
            } catch (error) {
              settle();
              restore();
              throw error;
            }
            settle();
            const now = claim.paneId;
            if (sent.ok && (typedNow || held)) {
              if (!completed.some((entry) => entry.id === id && entry.outcome === "sent" && entry.paneId === now)) completed.push({ paneId: now, key: claim.key, id, outcome: "sent", at: elapsed(), hash });
              if (held) pushResumed(client, now, held.key, { removed: [{ id, outcome: "sent", resumed: true }] });
              tasks.gone(id);
            } else if (!sent.ok && submitNotTyped(sent.code ?? "")) {
              restore();
            } else if (!sent.ok) {
              if (!completed.some((entry) => entry.id === id && entry.outcome === "uncertain" && entry.paneId === now)) completed.push({ paneId: now, key: claim.key, id, outcome: "uncertain", at: elapsed() });
              tasks.gone(id);
            }
            prunePi();
            return sent;
          });
          refusedCheck = answer.check;
          result(answer.ok, answer.code, answer.message, undefined, undefined, undefined, answer.ok && typedNow, typedNow ? sendingAt : undefined);
          return;
        }
        try { await serialize(message.pane_id, dispatch); } finally { way?.end(); }
        if (recorded) {
          const answer = await recorded;
          const accepted = answer.pending ? pending.get(client, message.pane_id, answer.pending.id)?.message : undefined;
          if (answer.pending && !accepted) replayPendingOutcome(client, message.pane_id, answer.pending.id);
          refusedCheck = answer.check;
          result(answer.ok, answer.code, answer.message, accepted);
          return;
        }
        if (message.clear_draft !== undefined || message.send_anyway) draftConfirmations.get(client)?.delete(message.pane_id);
        withheldConfirmations.get(client)?.delete(message.pane_id);
        result(true, undefined, undefined, behind, undefined, undefined, false, sendingAt);
        if (behind) drainPending(message.pane_id);
      } catch (error) {
        if (message.clear_draft !== undefined || message.send_anyway) draftConfirmations.get(client)?.delete(message.pane_id);
        if (error instanceof WithheldEnterError) {
          let held = withheldConfirmations.get(client);
          if (!held) { held = new Map(); withheldConfirmations.set(client, held); }
          held.set(message.pane_id, { text: message.text, identity: error.identity, pasted: error.pasted });
        }
        if (error instanceof InputDraftError && error.identity && (error.draft || error.box !== null)) {
          let confirmations = draftConfirmations.get(client);
          if (!confirmations) { confirmations = new Map(); draftConfirmations.set(client, confirmations); }
          confirmations.set(message.pane_id, { draft: error.draft, identity: error.identity, box: error.box });
        }
        const fault = pendingFault(error, options.herdrFailure);
        refusedCheck = fault.check;
        result(false, fault.code, fault.message, undefined, error instanceof InputDraftError ? error.draft : null,
          error instanceof InputDraftError && error.identity && error.box !== null ? shownInputBox(error.box) : null);
      } finally {
        if (claim) submitting.delete(claim.key);
      }
      return;
    },
    async "pending-action"(client: Client, message: Frame<"pending-action">): Promise<void> {
      const known = (full: SubmitReply): SubmitReply => {
        const reply: SubmitReply = { ...full };
        delete reply.unannounced;
        delete reply.check;
        return reply.code === LAUNCH_GONE.code && message.launch_ended !== true ? { ...reply, code: TARGET_CHANGED.code } : reply;
      };
      const result = (reply: SubmitReply) => send(client, { type: "pending-result", id: message.id, pane_id: message.pane_id, pending_id: message.pending_id, ...known(reply) });
      if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string" || !message.pane_id
        || typeof message.pending_id !== "string" || !message.pending_id || !["steer", "discard"].includes(message.action)) {
        result({ ok: false, code: "invalid_pending_action", message: "Use steer or discard with a pending-message id" }); return;
      }
      if (message.resend_generation !== undefined && (!Number.isSafeInteger(message.resend_generation) || message.resend_generation < 0)) {
        result({ ok: false, code: "invalid_pending_action", message: "A resend generation must be a nonnegative integer" }); return;
      }
      if (message.withdrawal_only !== undefined && (message.withdrawal_only !== true || message.action !== "discard")) {
        result({ ok: false, code: "invalid_pending_action", message: "Withdrawal-only applies to discarding unsent input" }); return;
      }
      const arrivedAt = Date.now();
      const steeredClaude = message.action === "steer" ? claudeGeneration(message.pane_id) : undefined;
      try {
        authorizeSocket(client);
        const lease = message.action === "steer" ? pendingLease(client, message.pane_id) : null;
        // a pane's first message is every attached connection's to send now or discard
        const pendingItem = (): PendingItem | undefined => pending.get(client, message.pane_id, message.pending_id)
          ?? (client.data.attached.has(message.pane_id) ? pending.get(FIRST_MESSAGE_OWNER, message.pane_id, message.pending_id) : undefined);
        const submitted = lease ? submittedPi(message.pane_id) : undefined;
        // the held message's Pi pin takes this send's reads from its arrival, also while it waits for the pane
        submitted?.into(pendingItem()?.identity);
        let marked: PendingItem | undefined;
        if (message.action === "discard") {
          const sending = pendingItem();
          if (sending?.inFlight) { marked = sending; withdrawn.add(sending); }
        }
        const answer = await serialize(message.pane_id, async (): Promise<SubmitReply> => {
          if (marked) withdrawn.delete(marked);
          authorizeSocket(client);
          if (!clients.has(client) || connectionOf(client).closing) throw new HerdrError("disconnected", "This connection closed");
          // A typed Pi receipt is never sendable again. Once its transcript confirmation became
          // unavailable, Discard dismisses only the receipt. It cannot retract terminal input.
          const piReceipt = client.data.attached.has(message.pane_id)
            ? piTyped.get(message.pane_id)?.find((candidate) => candidate.owner === client && candidate.message.id === message.pending_id) : undefined;
          if (piReceipt) {
            if (message.withdrawal_only) return { ok: false, code: "pending_uncertain", message: "This receipt cannot prove withdrawal" };
            if (message.action === "steer") return { ok: false, code: "pending_sent", message: "This message was already sent to Pi" };
            return discardPiReceipt(client, message.pane_id, message.pending_id)
              ? { ok: true } : { ok: false, code: "pending_busy", message: "Pi transcript confirmation is still pending" };
          }
          const item = pendingItem();
          // this send's arrival: a loss any send of the message finds after it holds this one
          if (item && submitted) item.identity.piSince = submitted.since;
          if (!item) return replayPendingOutcome(client, message.pane_id, message.pending_id)
            ? { ok: true } : { ok: false, code: "pending_not_found", message: "This pending message does not belong to this connection" };
          if (message.action === "discard") return pending.discard(item, message.withdrawal_only) ? { ok: true }
            : item.message.state === "uncertain" ? { ok: false, code: "pending_uncertain", message: "Check the terminal before changing this message" }
            : { ok: false, code: "pending_busy", message: "This message is already being sent" };
          if (item.identity.unverifiedLaunch) return { ok: false, ...item.identity.unverifiedLaunch };
          if (item.message.state === "uncertain") return { ok: false, code: "pending_uncertain", message: "Check the terminal before sending this message again" };
          let dispatched = false;
          const reply = await pending.resend(item.paneId, item.message.id,
            new Bun.CryptoHasher("sha256").update(item.message.text).digest("hex"), async (): Promise<SubmitReply> => {
              try {
                const bound = await bindLaunched(item);
                if (bound === "wait") return { ok: false, code: "input_not_ready", message: "The agent started for this message is not up yet" };
                if (bound === "ended") return { ok: false, ...LAUNCH_GONE };
                const identity = item.identity;
                if (localClaude(identity.agent) && identity.claudeSelection === undefined) {
                  if (item.message.state !== "held" || !steeredClaude || !identity.claudeSession
                    || identity.claudeRecovery !== steeredClaude) {
                    return { ok: false, ...TARGET_CHANGED };
                  }
                  // The submit-time Pi lookup can still report a conflict on this same object.
                  identity.claudeSelection = steeredClaude;
                }
                // An explicit Send now may choose the current Pi session for an unpinned
                // message. Pin it before checking the dispatch and never change that pin.
                const context = await pendingContext(client, item.paneId, lease!, item.identity);
                const noPiSession = await pinPiSession(submitted, item.identity, context.agentInFront, context.processes);
                if (noPiSession) return { ok: false, ...noPiSession };
                if (!pending.claim(item, false)) return { ok: false, code: "pending_busy", message: "This message is already being sent" };
                if (isClient(item.owner)) item.lease = lease!;
                dispatched = true;
                return await dispatchPending(item, false, arrivedAt, true, client);
              } catch (error) { return { ok: false, ...pendingFault(error, options.herdrFailure) }; }
            }, message.resend_generation, (code) => code === "submit_changed");
          if (!dispatched && pending.get(client, item.paneId, item.message.id) === item && pending.claim(item, false))
            pending.settle(item, reply.ok ? undefined : { code: reply.code!, message: reply.message! }, reply.code === "submit_changed");
          if (!dispatched && !isClient(item.owner) && (reply.code === TARGET_CHANGED.code || reply.code === LAUNCH_GONE.code)) pending.rehold(item, { code: reply.code, message: reply.message! });
          takenWithPane(item, arrivedAt);
          if (reply.code === "pending_discarded" && withdrawn.has(item) && pending.discard(item)) return { ok: true };
          return reply;
        });
        result(answer);
        drainPending(message.pane_id);
      } catch (error) { result({ ok: false, ...pendingFault(error, options.herdrFailure) }); }
      return;
    },
  };
  return pendingFrames;
}
