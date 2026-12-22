/**
 * The typing of one pending message (pending.ts): its checks against the pane, the lease and the agent before each
 * write, its paste and its Enter, Codex's own server where it takes the message as data, and the receipts read back
 * after. It reads the delivery's state through the values createPendingDelivery hands it once (PendingTextDispatch),
 * the same objects its queue, leases and receipts live in, so a message typed here is one the delivery holds.
 */
import { servedSelection, servedStatus } from "../approvals/codex.ts";
import { agySelection } from "../panes/agy-selection.ts";
import { claudeWriteTarget, localClaude } from "../agents/claude/claude-selection.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { codexDisagrees, confirmCodexMessage } from "../agents/codex/codex-send.ts";
import { closeMention, type HarnessTask } from "../agents/common/command-driver.ts";
import { agyInputEmpty } from "../agents/agy/agy-input.ts";
import { claudePasteDrawn, ClaudeDialogRefusal, freeClaudeBox, InputDraftError } from "./claude-live-box.ts";
import { closeBackslash, freeAgentInput, freeHermesInput, modelSwitchText, ompStartingUntil, pendingFault, refusedFirstWrite, untilOmpReported } from "./composer.ts";
import { maskedPrompt } from "./masked-prompt.ts";
import { ClaudeRedraw } from "./claude-redraw.ts";
import { keyedBox } from "./keyed-box.ts";
import { KeyedPaste, takesKeys } from "./keyed-paste.ts";
import { PasteWatch } from "./paste-watch.ts";
import { grokEcho, grokQueue, sendGrokQueuedNow } from "./grok-queue.ts";
import type { Client } from "./connections.ts";
import type { AgentStatus, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { withCheck } from "../herdr/channel.ts";
import { HerdrError, paneRead, type ProcessInfo } from "../herdr/client.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { admitted, inputController, inputLedger } from "../terminal/input-ledger.ts";
import { bindCommandProcess, noteSubmitted, piRunsCommand, piListsTemplate, prepareCommandSend } from "../panes/command-sends.ts";
import { CODEX_OWN_SCREEN_MESSAGE } from "../dialogs/codex.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { agentPickerWaits } from "../dialogs/registry.ts";
import type { PendingInputs, PendingIdentity } from "../panes/pending-input.ts";
import { copilotAfterPaste, nativeQueueInput, queueBoxEmpty, queueBoxHolds, queueBoxShows } from "./native-queue.ts";
import { piFollowUpKey } from "../agents/pi/pi-keys.ts";
import { isQueueAgent, NATIVE_QUEUE_KEYS } from "../../../packages/protocol/submit.ts";
import { AGENT_INPUT_DRAFT_MESSAGE, NO_AGENT_MESSAGE, PASTED_NOT_SENT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import type { PiReceiptCapacity, PiDeliveryAnchor, PiReceiptReservation } from "../agents/pi/pi-delivery.ts";
import type { CodexDeliveries, CodexDeliveryAnchor } from "../agents/codex/codex-delivery.ts";
import { CLAUDE_CTRL_ENTER } from "../../../packages/protocol/herdr-input.ts";
import { interruptCodexSteering, sendNowPending } from "../agents/codex/codex-steering.ts";
import { agyDeliveryAccepted, agyLogStillAtProbe, captureAgyDelivery, checkAgyDeliveryStart, type AgyDeliveryAnchor } from "../agents/agy/agy-delivery.ts";
import { agyVisit } from "../agents/agy/agy-store.ts";
import { withFinalConfirm } from "./target-guard.ts";
import { omoRequiresLivePin } from "./omo-target.ts";
import { startOpenCodeWatch, openCodeSkillsToType, type OpenCodeWatch, skillsNotAttached } from "../panes/opencode-native.ts";
import { herdrSkillAttachIo, type PromptPiece, type SkillAttachIo, typeWithSkills } from "../agents/opencode/opencode-skill-attach.ts";
import type { MessageWriter, createPendingDelivery, PendingItem, PendingLease, PendingOwner, SubmitReply } from "./pending.ts";

const AGY_SEND_NOW_QUEUED_MESSAGE = "Agy did not show this message to send now. If Agy queued it, it sends it when it is ready.";
/**
 * `agent_blocked` for one of Codex's own screens (dialogs/codex.ts codexOwnScreenOpen). herdr reports Codex at rest
 * under it and says nothing when it closes. So a queued message refused for it is held with this reason, for its
 * Send now: queued again it would wait with no reason shown while Codex sits idle, and go out by itself at whatever
 * status event comes next, which may be the end of a turn the user started since.
 */
export class CodexOwnScreenRefusal extends HerdrError {
  constructor(message = CODEX_OWN_SCREEN_MESSAGE) { super("agent_blocked", message); }
}
export const AGENT_NOT_READY = { code: "agent_not_ready", message: NO_AGENT_MESSAGE };
/** The refusal of a chat message where no agent is in front to take it. */
export const noAgent = (): HerdrError => new HerdrError(AGENT_NOT_READY.code, AGENT_NOT_READY.message);
export const TARGET_CHANGED = { code: "pending_target_changed", message: "The pane's terminal or agent session changed; review the message before sending it again" };
/** The refusal for a changed target, naming the check that made it (see HerdrError.check). */
export const targetChanged = (check: string): HerdrError => withCheck(new HerdrError(TARGET_CHANGED.code, TARGET_CHANGED.message), check);
/** What pendingContext reads of a pane before a write: its pane, the agent in front, and whether that agent may take input. */
export type PendingContextRead = { pane: HerdrPane; identity: PendingIdentity; working: boolean; screen: string; processes: ProcessInfo | undefined; held: { pid: number; started: number | null } | null; collapsed: boolean; agentInFront: boolean; cardBlocked: boolean };
/** What dispatchPendingText reads of the delivery that made it: the same values and functions, handed over once. */
export type PendingTextDispatch = {
  messageWriter: MessageWriter;
  options: Parameters<typeof createPendingDelivery>[0]["options"];
  lastTyped: ReadonlyMap<string, number>;
  queueHeld: (paneId: string, fresh: boolean) => boolean;
  cardWaiting: (paneId: string) => boolean;
  SUBMIT_DEADLINE_MS: number;
  SUBMIT_DELAY_MS: number;
  TYPED_SETTLE_MS: number;
  pending: PendingInputs<PendingOwner, PendingLease | null>;
  pendingContext: (owner: Client, paneId: string, lease: PendingLease, identity?: PendingIdentity, pasted?: boolean, agentOnly?: boolean, acceptWaitingCard?: boolean) => Promise<PendingContextRead>;
  authorizePending: (owner: Client, paneId: string, lease: PendingLease) => void;
  sameStart: (pinned: PendingIdentity | null) => Promise<void>;
  stillInFront: (paneId: string, current: number | null | undefined, pinned?: PendingIdentity | null, agentOnly?: boolean, pane?: HerdrPane) => Promise<void>;
  noMaskedPrompt: (paneId: string, cols: number | undefined, pinned: PendingIdentity | null, pane?: HerdrPane) => Promise<string>;
  confirmOmo: (paneId: string, pinned: PendingIdentity, pane?: HerdrPane) => Promise<boolean>;
  waitForOmp: (paneId: string, until: number | null) => void;
  typedSinceStart: (paneId: string) => boolean;
  forgetOmpStart: (paneId: string) => void;
  waitForClaudeDialog: (item: PendingItem, before: AgentStatus, mark: number) => void;
  codexTyped: CodexDeliveries<{ identity: PendingIdentity | null; item?: PendingItem }>;
  prepareCodexReceipt: (paneId: string, identity: PendingIdentity) => Promise<CodexDeliveryAnchor | null>;
  behindCodexTurn: (paneId: string, over: Promise<boolean>) => void;
  piCapacity: PiReceiptCapacity<Client>;
  reservePiReceipt: (owner: Client, identity: PendingIdentity) => PiReceiptReservation<Client> | null;
  piReceiptText: (identity: PendingIdentity, text: string) => string | undefined;
  preparePiReceipt: (paneId: string, identity: PendingIdentity) => Promise<PiDeliveryAnchor | null | undefined>;
  recordPiTyped: (owner: Client, paneId: string, requestId: number, text: string, identity: PendingIdentity, anchor: PiDeliveryAnchor | null | undefined, reservation?: PiReceiptReservation<Client> | null, template?: boolean, receiptKey?: string) => void;
};

/** How long one send may look at the agent's box before its queue key, all looks together, and at its screen before a Send now key, each: the pane waits meanwhile. */
const QUEUE_BOX_MS = 2_000;

export function createPendingTextDispatch({ messageWriter, options, lastTyped, queueHeld, cardWaiting, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, TYPED_SETTLE_MS, pending, pendingContext, authorizePending, sameStart, stillInFront, noMaskedPrompt, confirmOmo, waitForOmp, typedSinceStart, forgetOmpStart, waitForClaudeDialog, codexTyped, prepareCodexReceipt, behindCodexTurn, piCapacity, reservePiReceipt, piReceiptText, preparePiReceipt, recordPiTyped }: PendingTextDispatch) {
  async function dispatchPendingText(owner: Client, paneId: string, text: string, lease: PendingLease, identity: PendingIdentity,
    automatic: boolean, arrivedAt: number, committing: (working: boolean, restarting?: boolean, readMark?: number) => void = () => {}, interruptWorkingCodex = false,
    requestId = 0, agentOnly = false, queue: false | "next-turn" | "native" = false,
    row: { withdrawn?: () => boolean; waiting?: (waits: boolean) => void; uncertain?: () => void; started?: (task: HarnessTask) => void;
      agyReceipt?: (anchor: AgyDeliveryAnchor, text: string) => void } = {}, nativeItem?: PendingItem): Promise<SubmitReply> {
    let currentPane: HerdrPane | undefined;
    const writer = messageWriter("pending", owner, paneId, identity, { agentOnly, text, pane: () => currentPane });
    const writerRefusal = () => writer.kind === "ovis" ? writer.targetGuard?.refusal?.() : undefined;
    const queued = queue !== false;
    const waitForRest = automatic || queue === "next-turn";
    const standaloneCodex = queue === "native" && identity.agent === "codex" && identity.codexSelection === undefined;
    // herdr can wait for a connection after the screen check. Confirm inside that connection
    // before its synchronous lease guard, independently for each half of a Pi submission.
    let refusedPi: unknown;
    const confirmPi = identity.agent === "pi" ? async () => {
      try {
        await noMaskedPrompt(paneId, lease.cols(), identity);
        return true;
      } catch (error) {
        refusedPi = error;
        return false;
      }
    } : undefined;
    let wrote = false;
    // a message for an agent alone pasted and then refused its Enter (#511): its text may sit in the input line, so it is
    // held for the user and never pasted again automatically
    let stranded = false;
    // set inside the admission's write: typed so its catch below still reads it
    let watch = null as OpenCodeWatch | null;
    let piReservation: PiReceiptReservation<Client> | null = null;
    let mark = pending.mark(paneId);
    try {
      const typed = Date.now() - (lastTyped.get(paneId) ?? 0);
      // fixed wait: herdr holds a lone ESC typed into the pty ~150ms, so a Stop tapped just before reaches the pane first
      if (typed < TYPED_SETTLE_MS) await Bun.sleep(TYPED_SETTLE_MS - typed);
      // every look at the pane, its agent and its box the message's bytes rest on, and the bytes, under one admission at
      // the pane's write gate taken before the first look: a typing lease's holder can then change none of them in
      // between (apps/host/terminal/input-ledger.ts)
      return await admitted<SubmitReply>(paneId, writer, () => { authorizePending(owner, paneId, lease); return undefined; }, async (): Promise<SubmitReply> => {
      mark = pending.mark(paneId);
      let context = await pendingContext(owner, paneId, lease, identity);
      currentPane = context.pane;
      let changed = false;
      const claude = localClaude(identity.agent) ? claudeWriteTarget(paneId, identity.claudeSelection) : undefined;
      const currentCodex = () => {
        const token = identity.codexSelection;
        if (standaloneCodex) return token === undefined && servedSelection(paneId) === null;
        if (token === undefined) return true;
        const current = servedSelection(paneId);
        return current !== null && current.selection === token && !codexDisagrees(context.pane, current.threadId);
      };
      const requireSelection = (claudeHolds = claude?.current()) => {
        if (changed || !currentCodex() || claudeHolds === false || identity.piConflict) {
          throw targetChanged("send-selection-changed");
        }
      };
      requireSelection();
      const confirmCodex = identity.agent !== "codex" ? undefined : async () => {
        const proven = await confirmCodexMessage(paneId, identity) && currentCodex();
        changed = !proven;
        return proven;
      };
      const recordRequest = () => {
        if (!inputController.liveRequest(paneId, writer)) throw new HerdrError("pending_lease_lost", "The pane no longer accepts this write. Review the message before sending again.");
      };
      // omp draws its input box, and herdr shows it at rest, before it takes an Enter: typed then, the message stays in
      // the box and never runs while its row says sent.
      let waitedForOmp = false, endsOmpStart = false;
      if (context.identity.agent === "omp" && automatic) {
        // one the queue makes by itself never waits here, with the pane's lane held and every key typed there behind
        // it: it waited before it was taken up (awaitsOmp).
        const until = await ompStartingUntil(paneId, context.pane, options);
        if (until !== null) {
          waitForOmp(paneId, until);
          throw new HerdrError("pending_wait", "omp is still starting; this message waits until it takes input");
        }
      } else if (context.identity.agent === "omp") {
        try {
          const inTime = (): void => {
            authorizePending(owner, paneId, lease);
            if (row.withdrawn?.()) throw new HerdrError("pending_discarded", "This message was discarded while it waited for omp; nothing was typed");
            if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "The pending message waited too long; nothing was typed");
          };
          const waited = await untilOmpReported(paneId, context.pane, inTime, options, { strict: true, waiting: () => { waitedForOmp = true; row.waiting?.(true); } });
          // the wait's last look at the process is awaited after its last check, and returns the same pane when the
          // start ran out before the first poll: nothing below would ask again before the message is queued or typed
          inTime();
          endsOmpStart = waited.agent_session?.source === "herdr:omp" || !typedSinceStart(paneId);
          if (waited !== context.pane) {
            mark = pending.mark(paneId);
            context = await pendingContext(owner, paneId, lease, identity);
            currentPane = context.pane;
          }
        } finally { if (waitedForOmp) row.waiting?.(false); }
      }
      // a message for an agent alone (#511) is typed only as the immediate path would: never into no agent, and never
      // past Codex's collapsed question queue, as Codex may exit before the write
      if (agentOnly && !context.agentInFront) throw noAgent();
      if (agentOnly && context.collapsed) throw new HerdrError("agent_blocked", "The agent is waiting for an answer in the terminal");
      const agent = context.identity.agent;
      const native = queue === "native" && isQueueAgent(agent);
      const sent = closeBackslash(context.identity.agent, modelSwitchText(context.identity.agent, text));
      const piTracked = context.identity.agent !== "pi" || !piRunsCommand(text);
      piReservation = piTracked ? reservePiReceipt(owner, context.identity) : null;
      const receiptText = piTracked ? piReceiptText(context.identity, text) : undefined;
      const piTemplate = piTracked && piListsTemplate(context.pane, text);
      if ((automatic || (queued && waitedForOmp)) && (context.working || queueHeld(paneId, false))) {
        pending.observe(paneId, "working", mark);
        throw new HerdrError("pending_wait", "The agent is working again; this message still waits for its next turn");
      }
      if ((automatic || queued) && cardWaiting(paneId)) {
        throw new HerdrError("pending_wait", "The agent is waiting for an answer in the terminal");
      }
      // a Codex on the server Ovis started for it takes plain text at rest as a turn of its thread:
      // nothing joins what is typed in its own box, and the pane's next message waits for that turn's own end
      const nativeText = agentDriver(context.identity.agent).text;
      if (!context.working && context.agentInFront && !context.collapsed && nativeText?.accepts(text, sent)) {
        // the rollout this send's receipt is read from, should Codex not answer (reconcileCodexDeliveries)
        const anchor = nativeItem ? await prepareCodexReceipt(paneId, context.identity) : null;
        // the Codex this message was bound to, by its start: one that took its PID meanwhile gets nothing
        await sameStart(identity);
        const clientId = crypto.randomUUID(), at = Date.now();
        let stopped: HerdrError | undefined;
        const confirmNative = async (): Promise<boolean> => {
          try {
            if (identity.processPid != null) await stillInFront(paneId, identity.processPid, identity, agentOnly, context.pane);
            await sameStart(identity);
            requireSelection();
            return true;
          } catch {
            return false;
          }
        };
        const viaData = await nativeText.send(context.pane, text, () => {
          authorizePending(owner, paneId, lease);
          requireSelection();
          if (row.withdrawn?.()) stopped = new HerdrError("pending_discarded", "This message was discarded before it went; nothing was sent");
          else if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) stopped = new HerdrError("submit_timeout", "The pending message waited too long; nothing was sent");
          if (stopped !== undefined) return false;
          recordRequest();
          committing(false, false, pending.mark(paneId));
          wrote = true;
          return true;
        }, clientId, confirmNative).catch((error: unknown) => {
          const threadId = servedStatus(paneId)?.threadId;
          if (wrote && nativeItem && anchor !== null && anchor.session === threadId) codexTyped.add(paneId, text, anchor, at, { identity: context.identity, item: nativeItem }, clientId);
          throw error;
        });
        if (viaData?.turn === "started") {
          if (viaData.task) row.started?.(viaData.task);
          behindCodexTurn(paneId, viaData.over);
          noteSubmitted(paneId, text, undefined, viaData.at);
          return { ok: true };
        }
        // withdrawn or late while the server was asked: it is not typed instead
        if (stopped !== undefined) throw stopped;
        // nor does the queue type into a turn the server says the thread runs, whatever herdr reads of the pane: the
        // message waits for that turn's end. A Send now is the user's own, and is typed as before
        if (viaData && (automatic || queued)) {
          behindCodexTurn(paneId, viaData.over);
          throw new HerdrError("pending_wait", "The agent is working again; this message still waits for its next turn");
        }
      }
      // a draft typed in the terminal is the user's: the paste would join it and the Enter send both (#609).
      // The box is the live screen's; only the viewport read tells Claude's grey text from a draft.
      if (context.identity.agent === "claude") await freeClaudeBox(writer, paneId, context.working, () => authorizePending(owner, paneId, lease), arrivedAt + (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS), automatic || queued, undefined, claude)
        .catch((error: unknown) => { throw error instanceof InputDraftError ? new InputDraftError(error.draft, context.identity, error.box, error.message) : error; });
      else if (context.identity.agent === "hermes") context.screen = await freeHermesInput(paneId, context.identity);
      else if (takesKeys(agent, context.processes)) {
        const box = await keyedBox(paneId, agent, closeMention(sent));
        if (box === "text") throw new InputDraftError(null, context.identity, null, AGENT_INPUT_DRAFT_MESSAGE);
        // as the writer refuses every write while the box is not there (target-guard.ts)
        if (box === "covered") throw withCheck(new HerdrError("agent_blocked", boxOnScreen(agent)!.refusal), "own-box-not-shown");
      } else await freeAgentInput(paneId, agent, context.identity, identity.requireEmptyCodexEditor ? "queue" : undefined);
      const input = native || (automatic && (agent === "grok" || agent === "agy" || agent === "opencode" || agent === "copilot" || agent === "gemini"))
        ? nativeQueueInput(agent, context, options.openCodeStateDir) : null;
      const firstAgy = identity.agySelection?.startsWith("unwritten:agy:");
      // Count from before the editor check. Only our paste may reach the pane through
      // Enter, including while hc is acknowledging the paste's channel close.
      const beforeAgyPaste = firstAgy ? inputLedger.inputMark(paneId) : undefined;
      const draft = firstAgy ? await agyInputEmpty(paneId, context.screen) !== true : input === "draft";
      if (draft) throw new InputDraftError(null, context.identity, null, AGENT_INPUT_DRAFT_MESSAGE);
      if (native && context.working && input === "unknown") return { ok: false, code: "native_queue_unavailable" };
      // OpenCode v2 attaches a skill only through its autocomplete, never from a paste.
      const opencode = await openCodeSkillsToType(context.pane, prepareCommandSend(context.pane, text, "sender" in lease ? "" : context.screen), text, context.screen, options.openCodeStateDir);
      let command = opencode.sent;
      bindCommandProcess(paneId, command, context.processes, context.pane, context.identity.agent === "omo" ? context.held : undefined);
      const skills = agentOnly ? [] : opencode.skills;
      if (agentOnly && command) command = skillsNotAttached(command, opencode.skills);
      let attached: string[] = [];
      let prompt: PromptPiece[] = [{ pasted: closeMention(sent) }];
      watch = startOpenCodeWatch(context.pane, command, options.openCodeStateDir);
      if (interruptWorkingCodex && nativeItem && context.working && context.agentInFront && context.identity.agent === "codex"
        && !context.collapsed && !command && nativeText?.accepts(text, sent)) {
        const argv = context.processes?.foreground_processes?.find((p) => p.pid === context.identity.processPid)?.argv ?? [];
        const target = options.codexServers?.steerTarget(paneId, argv);
        if (target && !codexDisagrees(context.pane, target.threadId)) {
          const anchor = await prepareCodexReceipt(paneId, context.identity);
          const clientId = crypto.randomUUID(), at = Date.now();
          let steerMark = mark;
          const reply = await target.send(text, clientId, async () => {
            steerMark = pending.mark(paneId);
            const current = await pendingContext(owner, paneId, lease, identity, false, true);
            if (!current.working || current.collapsed || codexDisagrees(current.pane, target.threadId))
              throw targetChanged("codex-steer-target-changed");
            await noMaskedPrompt(paneId, lease.cols(), identity);
          }, () => {
            authorizePending(owner, paneId, lease);
            requireSelection();
            if (row.withdrawn?.() || Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS))
              throw new HerdrError("submit_timeout", "The message expired before delivery");
            recordRequest();
            committing(true, false, steerMark);
            wrote = true;
          });
          if (reply === "accepted") { noteSubmitted(paneId, text, command, at); return { ok: true }; }
          if (reply === "unknown") {
            if (anchor?.session === target.threadId) codexTyped.add(paneId, text, anchor, at, { identity: context.identity, item: nativeItem }, clientId);
            throw new HerdrError("submit_changed", "Immediate delivery was not confirmed. Check the terminal before sending again.");
          }
          if (reply === "changed") {
            pending.holdQueued(paneId, TARGET_CHANGED);
            return { ok: false, ...TARGET_CHANGED };
          }
          // No steer went. Start the terminal path from its first guard, without trying the RPC again.
          return await dispatchPendingText(owner, paneId, text, lease, identity, automatic, arrivedAt, committing,
            interruptWorkingCodex, requestId, agentOnly, queue, row);
        }
      }
      if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "The pending message waited too long; nothing was typed");
      await stillInFront(paneId, context.identity.processPid, identity, agentOnly, context.pane);
      await noMaskedPrompt(paneId, lease.cols(), identity, context.pane);
      if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "The pending message waited too long; nothing was typed");
      authorizePending(owner, paneId, lease);
      if (waitForRest && queueHeld(paneId, true)) {
        pending.observe(paneId, "working", mark);
        throw new HerdrError("pending_wait", "The agent is working again; this message still waits for its next turn");
      }
      const allowed = (claudeHolds?: boolean): boolean => {
        try { authorizePending(owner, paneId, lease); requireSelection(claudeHolds); return refusedPi === undefined; } catch { return false; }
      };
      // whether Claude's check may be asked again: a record it wrote since the last one is what the next one reads
      const mayAskAgain = (typedBefore: number): boolean => allowed(claude?.selected()) && inputLedger.inputMark(paneId) === typedBefore;
      const target = identity.agySelection;
      let agyDraft = false;
      const confirmAgy = target === undefined ? undefined : async () => {
        changed = target !== await agySelection(paneId, identity.agyPasted).catch(() => null);
        if (changed) return false;
        // A false confirmation reaches both transports as cancelled. Retain the
        // specific refusal only for a failed editor check before the first byte.
        if (firstAgy && identity.agyPasted === undefined) agyDraft = await agyInputEmpty(paneId) !== true;
        return !agyDraft;
      };
      let omoChanged = false;
      const confirmFor = (pane?: HerdrPane) => omoRequiresLivePin(identity.agent)
        ? async () => {
          const ok = await confirmOmo(paneId, identity, pane).catch(() => false);
          if (!ok) omoChanged = true;
          return ok;
        }
        : undefined;
      const redraw = new ClaudeRedraw();
      const claudePaste = new PasteWatch(() => inputLedger.inputMark(paneId), lease.size);
      const confirm = (pane?: HerdrPane) => confirmCodex ?? confirmPi ?? confirmAgy ?? confirmFor(pane);
      // asked by the first write too, as herdr's connection opens: one that opened past the deadline types nothing.
      // Once something is typed, the rest of the message and its Enter go.
      const inTime = (): boolean => Date.now() - arrivedAt <= (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS);
      const notTyped = (): void => {
        authorizePending(owner, paneId, lease);
        requireSelection();
        if (omoChanged) throw targetChanged("omo-session-changed");
        if (!inTime()) throw new HerdrError("submit_timeout", "The pending message waited too long; nothing was typed");
      };
      // Keep the final key here so a disconnect, pane switch or new menu can cancel it.
      if (command && skills.length > 0) {
        const typing = (): boolean => allowed() && (wrote || inTime());
        // typed once a write's guard lets it go, as composer.ts counts it: typeWithSkills also asks `typing` before any write
        const io = herdrSkillAttachIo(paneId, writer);
        const writes: SkillAttachIo = {
          ...io,
          sendText: (piece, guard) => io.sendText(piece, () => guard() && (wrote = true)),
          sendKeys: (keys, guard) => io.sendKeys(keys, () => guard() && (wrote = true)),
        };
        const revalidate = async (): Promise<void> => {
          const current = await pendingContext(owner, paneId, lease, identity, wrote);
          if (automatic && !wrote && (current.working || queueHeld(paneId, false))) throw new HerdrError("pending_wait", "The agent is working again; this message still waits for its next turn");
          // and the screen last, as before the plain paste: no skill key goes into a masked prompt that came up meanwhile
          await noMaskedPrompt(paneId, lease.cols(), identity);
        };
        // the skill-accept key goes on a screen read after revalidate: no masked prompt on it, and still the bound process
        const beforeKey = async (screen: string): Promise<void> => {
          if (maskedPrompt(Bun.stripANSI(screen), lease.cols())) {
            throw new HerdrError("agent_blocked", "The terminal is waiting for masked input; answer it with the secret-input form first");
          }
          await noMaskedPrompt(paneId, lease.cols(), identity);
        };
        const result = await typeWithSkills(text, skills, typing, writes, revalidate, beforeKey).catch((error: unknown) => {
          if (!wrote && error instanceof HerdrError && error.code === "cancelled") notTyped();
          throw error;
        });
        attached = result.attached;
        prompt = result.prompt;
        command = skillsNotAttached(command, result.missed);
      } else {
        const beforePaste = inputLedger.inputMark(paneId);
        // a turn Claude begins during the wait ends it: the paste would lie in its box without an Enter
        const ready = claude && claudePasteDrawn(claude, redraw, paneId, lease.cols, null, () => mayAskAgain(beforePaste) && inTime() && !(waitForRest && queueHeld(paneId, true)), claudePaste);
        const pasteTarget = ready ? withFinalConfirm(writer, ready.confirm, ready.ask) : firstAgy ? withFinalConfirm(writer, confirm(context.pane)) : { writer, confirm: confirm(context.pane) };
        await inputController.sendText(pasteTarget.writer, paneId, `\u001b[200~${closeMention(sent)}\u001b[201~`, { confirm: pasteTarget.confirm, guard: () => allowed() && inTime() && (wrote = true) }).catch((error: unknown) => {
          if (refusedFirstWrite(error)) wrote = false;
          if (error instanceof HerdrError && error.code === "cancelled") {
            wrote = false;
            notTyped();
            if (refusedPi) throw refusedPi;
            const targetRefusal = writerRefusal();
            if (targetRefusal) throw targetRefusal;
            if (agyDraft) throw new InputDraftError(null, context.identity, null, AGENT_INPUT_DRAFT_MESSAGE);
            withCheck(error, ready?.refusedAt());
          }
          throw error;
        });
        redraw.waited = false;
        wrote = true;
        if (firstAgy) identity.agyPasted = closeMention(sent);
      }
      const typedBefore = inputLedger.inputMark(paneId);
      const unsent = (): never => {
        stranded = true;
        throw new HerdrError("pasted_not_sent", PASTED_NOT_SENT_MESSAGE);
      };
      const keyed = takesKeys(agent, context.processes) ? new KeyedPaste(async () => {
        const screen = await paneRead({ paneId, source: "detection", format: "text", timeoutMs: QUEUE_BOX_MS }).then((read) => read.text, () => null);
        return screen === null ? "unread" : queueBoxShows(agent, screen, closeMention(sent));
      }, () => allowed() && inputLedger.inputMark(paneId) === typedBefore) : undefined;
      if (keyed && !await keyed.shown(closeMention(sent).length)) {
        authorizePending(owner, paneId, lease);
        requireSelection();
        unsent();
      }
      // fixed wait: the TUI takes the paste before its Enter, which arriving with it could read as a newline
      await Bun.sleep(options.submitDelayMs ?? SUBMIT_DELAY_MS);
      // "cancelled": a read of the pane's Claude that others overtook each time (unlessOvertaken)
      const enterRefused = (error: unknown): never => {
        if (agentOnly && error instanceof HerdrError && [TARGET_CHANGED.code, AGENT_NOT_READY.code, "agent_blocked", "pending_wait", "cancelled"].includes(error.code)) {
          stranded = true;
          throw new HerdrError("pasted_not_sent", PASTED_NOT_SENT_MESSAGE);
        }
        throw error;
      };
      // the pane's event count as the read before the Enter began: whether a status came since that read (committing)
      let enterMark = pending.mark(paneId);
      let beforeEnter = await pendingContext(owner, paneId, lease, identity, true, agentOnly).catch(enterRefused);
      let copilotWorking: boolean | undefined;
      if (native && agent === "copilot" && (context.working || beforeEnter.working)) {
        let prompt = copilotAfterPaste(beforeEnter.screen);
        for (let attempt = 0; prompt === "waiting" && attempt < 6 && !cardWaiting(paneId); attempt++) {
          await Bun.sleep(50);
          enterMark = pending.mark(paneId);
          beforeEnter = await pendingContext(owner, paneId, lease, identity, true, agentOnly).catch(enterRefused);
          prompt = copilotAfterPaste(beforeEnter.screen);
        }
        if (prompt === null || prompt === "waiting") enterRefused(new HerdrError("pending_wait", "Check Copilot's input in the terminal"));
        copilotWorking = prompt === "working";
      }
      currentPane = beforeEnter.pane;
      if (automatic && (beforeEnter.working || queueHeld(paneId, false))) enterRefused(new HerdrError("pending_wait", "The agent started another turn before this queued message could be committed"));
      if ((automatic || queued) && cardWaiting(paneId)) enterRefused(new HerdrError("pending_wait", "The agent is waiting for an answer in the terminal"));
      authorizePending(owner, paneId, lease);
      // Status is deliberately not evidence: Pi can report idle/done while its TUI is staging an automatic-compaction input.
      const beforeCapturePid = beforeEnter.identity.processPid;
      const piAnchor = piTracked ? await preparePiReceipt(paneId, identity).catch(() => null) : undefined;
      const agyTracked = interruptWorkingCodex && beforeEnter.identity.agent === "agy" && beforeEnter.working;
      const agyAnchor = agyTracked ? await captureAgyDelivery(beforeEnter.pane) : null;
      if (piAnchor !== undefined || agyTracked) {
        enterMark = pending.mark(paneId);
        beforeEnter = await pendingContext(owner, paneId, lease, identity, true, agentOnly).catch(enterRefused);
        currentPane = beforeEnter.pane;
        if (automatic && (beforeEnter.working || queueHeld(paneId, false))) enterRefused(new HerdrError("pending_wait", "The agent started another turn before this queued message could be committed"));
        if ((automatic || queued) && cardWaiting(paneId)) enterRefused(new HerdrError("pending_wait", "The agent is waiting for an answer in the terminal"));
        await stillInFront(paneId, beforeCapturePid, identity, agentOnly, beforeEnter.pane).catch(enterRefused);
      }
      // its Enter only into the agent it was pasted for, never once the shell is in front or Codex's queue collapsed
      if (agentOnly && !beforeEnter.agentInFront) enterRefused(noAgent());
      if (agentOnly && beforeEnter.collapsed) enterRefused(new HerdrError("agent_blocked", "The agent is waiting for an answer in the terminal"));
      await noMaskedPrompt(paneId, lease.cols(), identity, beforeEnter.pane).catch(enterRefused);
      // a turn Claude resumed by itself since the paste (a /loop wakeup, a scheduled task, a background task's notice,
      // #3494) holds the queue whatever herdr reads the pane as: read from the transcript after the last of those reads,
      // it turns away an automatic send and one queued and typed at once, whose Enter (Ctrl+Enter, once herdr tells that
      // turn) would go into the turn at work.
      const resumed = (): boolean => waitForRest && queueHeld(paneId, true);
      const refuseResumed = (): never => enterRefused(new HerdrError("pending_wait", "The agent started another turn before this queued message could be committed"));
      if (resumed()) refuseResumed();
      authorizePending(owner, paneId, lease);
      const working = copilotWorking ?? beforeEnter.working;
      if (native && working && input === "unknown") enterRefused(new HerdrError("pending_wait", "Check the agent's input in the terminal"));
      const steering = !automatic && working;
      committing(steering, false, enterMark);
      // Claude Code queues what Enter commits during a turn; Ctrl+Enter sends it now (#737). herdr
      // encodes the key as the pane asked, and as a plain CR for a program that asked for nothing. On Herdr 1's native
      // Windows pane (`lease.windows`, never herdr-core's) Claude's own form of the key goes as text: herdr knows of no
      // keyboard mode there, and Claude reads the console's record of the key as a line break.
      // On herdr-core, Windows too, a key goes `direct`, as the bytes of the mode its program asked for: hc holds one by
      // name until nobody has typed for 3 s, our paste included, and then presses it on whatever the box holds, long
      // after the check below.
      const sentAt = Date.now();
      // the connection to herdr is awaited, and a task may fire meanwhile: the hold is read once more once connected,
      // right before the key's own write. A key refused there was not sent, and its paste is not confirmed. Not seen: a
      // task whose fire Claude has not written by then (the entry reaches the transcript some tens of milliseconds
      // after the task fires), or that fires while herdr hands the key to the pane
      let refused = false;
      const steeringClaude = steering && beforeEnter.identity.agent === "claude" && !native;
      const direct = capabilities().attach === "hc";
      const queueKey = native && working && input !== "enter";
      const keys = queueKey ? (agent === "pi" ? [piFollowUpKey(lease.windows === true, { agentDir: identity.piSession?.agentDir })] : [...NATIVE_QUEUE_KEYS[agent]]) : [steeringClaude ? "ctrl+enter" : "Enter"];
      // Another client can type into the box, or a card come up over it, until this key goes; on herdr-core its attach
      // takes time as well. The last look before the key is for our paste alone in the box, of Pi, omp, OpenCode and
      // Copilot, and of Codex on Windows, whose box has shown it by now. A box that was not read as empty before the paste (a
      // style queueBoxes does not know) has no such look, and Codex elsewhere, Gemini, Hermes, Agy and Grok have none: what
      // is typed there goes with our message, as it always did. Nor is it seen in the moment between this look and the
      // write, and while hc holds a key sent by name.
      const readsBox = keyed !== undefined || (queueKey && queueBoxEmpty(agent, context.screen));
      let boxMark: number | undefined;
      let boxChanged = false;
      let boxLeft = QUEUE_BOX_MS;
      const boxHolds = async (): Promise<boolean> => {
        const deadline = performance.now() + boxLeft;
        while (performance.now() < deadline) {
          boxMark = inputLedger.inputMark(paneId);
          // a read that fails, or that its limit ends, says nothing of the box
          const screen = await paneRead({ paneId, source: "detection", format: "text", timeoutMs: Math.ceil(deadline - performance.now()) }).then((read) => read.text, () => null);
          boxLeft = deadline - performance.now();
          if (boxLeft > 0 && screen !== null && queueBoxHolds(agent, screen, closeMention(sent))) return true;
          // the agent may not have drawn the paste yet; a look with hardly any time left would only end at its limit
          if (boxLeft <= 100) break;
          await Bun.sleep(50);
        }
        boxChanged = true;
        return false;
      };
      const pasteConfirm = confirm(beforeEnter.pane);
      const enterConfirm = readsBox ? async () => (pasteConfirm === undefined || await pasteConfirm()) && await boxHolds() : pasteConfirm;
      const drawn = claude && claudePasteDrawn(claude, redraw, paneId, lease.cols, closeMention(sent), () => mayAskAgain(typedBefore), claudePaste);
      const enterTarget = drawn ? withFinalConfirm(writer, drawn.confirm, drawn.ask) : { writer, confirm: enterConfirm };
      await (steeringClaude && lease.windows === true
        ? inputController.sendText(enterTarget.writer, paneId, CLAUDE_CTRL_ENTER, { confirm: enterTarget.confirm, guard: () => allowed() && !(refused = resumed()) && claudePaste.stillVouches() })
        : inputController.sendKeys(enterTarget.writer, paneId, keys, { direct, confirm: enterTarget.confirm, guard: () => {
          if (!allowed() || (refused = resumed()) || !claudePaste.stillVouches()) return false;
          if (beforeAgyPaste !== undefined && inputLedger.inputMark(paneId) !== beforeAgyPaste + 1) return false;
          if (agyAnchor) checkAgyDeliveryStart(agyAnchor);
          // typed through this server after that look
          if (boxMark !== undefined && inputLedger.inputMark(paneId) !== boxMark) boxChanged = true;
          return !boxChanged;
        } }))
        .catch((error: unknown) => {
          if (refused) refuseResumed();
          if (boxChanged && keyed) unsent();
          if (boxChanged) enterRefused(new HerdrError("pending_wait", "The agent's input changed before its queue key; check it in the terminal"));
          if (refusedPi) enterRefused(refusedPi);
          if (omoChanged || identity.piConflict) enterRefused(targetChanged("omo-or-pi-conflict"));
          const targetRefusal = writerRefusal();
          if (targetRefusal) enterRefused(targetRefusal);
          if (error instanceof HerdrError && error.code === "cancelled") withCheck(error, drawn?.refusedAt());
          throw error;
        });
      const after = await keyed?.left();
      if (after === "ours" || after === "more") unsent();
      if (after === "unread") throw new HerdrError("submit_changed", "Pending-message delivery could not be confirmed. Check the terminal before sending again.");
      // the screen after its Enter says whether Grok queued the message, also from a Grok read at rest: another client
      // can start a turn before the Enter, and in minimal mode herdr does not tell a running turn. Compared with the
      // queue as read right before that Enter, with this delivery's paste in the prompt
      if (interruptWorkingCodex && beforeEnter.identity.agent === "grok") {
        // the queue Enter already went: every failure here is submit_changed (wrote is set), never enterRefused's
        // paste left unsent, or a retry would queue the message twice.
        await sendGrokQueuedNow({
          message: closeMention(sent),
          before: { working: beforeEnter.working, queue: grokQueue(beforeEnter.screen), echo: grokEcho(beforeEnter.screen) },
          delayMs: options.submitDelayMs ?? SUBMIT_DELAY_MS,
          look: async () => {
            const current = await pendingContext(owner, paneId, lease, identity, true, agentOnly);
            authorizePending(owner, paneId, lease);
            return { status: current.pane.agent_status, screen: current.screen };
          },
          // pendingContext's process and /proc reads come after its screen read: a card or a draft that came up during
          // them gets no Enter. The window left is this read and the write's own call (herdr has no compare-and-send)
          lastScreen: async () => (await paneRead({ paneId, source: "detection", format: "text" })).text,
          sendEnter: async () => {
            authorizePending(owner, paneId, lease);
            await inputController.sendKeys(writer, paneId, ["Enter"], { guard: allowed });
          },
        });
      }
      if (endsOmpStart) forgetOmpStart(paneId);
      // This proves only that Ovis committed Enter to Pi, not that Pi accepted, queued or recorded
      // the message. Keep a non-resendable receipt until the bound JSONL active branch appends it.
      if (receiptText !== undefined) {
        try { recordPiTyped(owner, paneId, requestId, receiptText, identity, piAnchor, piReservation, piTemplate, lease.receiptKey); } catch {}
      }
      let statusAtRead = pending.current(paneId);
      // Always track Agy status events during steering even when pre-Enter receipt capture failed (#6667).
      const receiptMark = beforeEnter.identity.agent === "agy" ? pending.mark(paneId) : undefined;
      let steeringContext = beforeEnter;
      // The last look before the Send now key, after the writer's own checks (selection, foreground PID and birth): the
      // final async I/O before the sync visit/status/ledger checks. On herdr-core the key's attach opens before it, and
      // the agent can ask for something or take the message meanwhile: Codex's Escape would answer that, or end that turn
      const stillQueued = async (): Promise<boolean> => {
        const live = await paneRead({ paneId, source: "detection", format: "text", timeoutMs: QUEUE_BOX_MS }).then((read) => read.text, () => null);
        return live !== null && !maskedPrompt(live, lease.cols()) && !agentPickerWaits(beforeEnter.identity.agent ?? "", live)
          && sendNowPending(beforeEnter.identity.agent, live, closeMention(text));
      };
      const steeringWriter = writer.kind !== "ovis" ? writer : { ...writer, targetGuard: { ...writer.targetGuard,
        confirm: async () => (!writer.targetGuard?.confirm || await writer.targetGuard.confirm()) && await stillQueued() } };
      const steeringOutcome = await interruptCodexSteering(interruptWorkingCodex, closeMention(text), { agent: beforeEnter.identity.agent, working: beforeEnter.working, screen: beforeEnter.screen }, {
        read: async () => {
          const status = pending.current(paneId);
          const current = await pendingContext(owner, paneId, lease, identity, true);
          // Use the fresher screen from noMaskedPrompt so another client's draft typed between
          // pendingContext and noMaskedPrompt prevents Alt+M (#6667).
          const freshScreen = await noMaskedPrompt(paneId, lease.cols(), identity);
          statusAtRead = status;
          steeringContext = current;
          currentPane = current.pane;
          return { agent: current.identity.agent, working: current.working, screen: freshScreen };
        },
        accepted: agyAnchor ? async () => {
          const sampled = agyAnchor.observedSize > agyAnchor.size;
          const accepted = await agyDeliveryAccepted(steeringContext.pane, agyAnchor, closeMention(sent));
          authorizePending(owner, paneId, lease);
          if (agyVisit(paneId) !== agyAnchor.visit) throw targetChanged("agy-visit-lost");
          if (sampled && agyAnchor.rejected) throw new Error("Agy receipt could not be verified");
          return accepted;
        } : undefined,
        logUnchanged: agyAnchor ? () => agyLogStillAtProbe(agyAnchor) : undefined,
        restarting: () => committing(true, true),
        // herdr has no compare-and-send: the screen can change between this read and the write, so the
        // write is refused when the lease, the deadline, the screen draft, or the pane's status moved meanwhile
        press: (key, fresh) => inputController.sendKeys(steeringWriter, paneId, [key], {
          direct,
          confirm: confirmCodex || confirmAgy ? async () => {
            if (confirmCodex && !await confirmCodex()) return false;
            if (confirmAgy && !await confirmAgy()) return false;
            return true;
          } : undefined,
          guard: () => allowed() && fresh() && pending.current(paneId) === statusAtRead
            && (receiptMark === undefined || pending.mark(paneId) === receiptMark)
            && (!agyAnchor || agyLogStillAtProbe(agyAnchor)),
        }),
      });
      // Agy can finish while the pre-Enter snapshot is being captured. In that case
      // steering never starts, so only a receipt for this Enter can confirm the send.
      let unconfirmed = steeringOutcome === "unconfirmed";
      if (agyTracked && !steeringContext.working) {
        if (!agyAnchor) unconfirmed = true;
        else if (!beforeEnter.working) {
          const accepted = await agyDeliveryAccepted(beforeEnter.pane, agyAnchor, closeMention(sent));
          unconfirmed = accepted !== true || !allowed() || agyVisit(paneId) !== agyAnchor.visit;
        }
      }
      if (unconfirmed) {
        watch?.cancel();
        return { ok: false, code: "submit_changed", message: "Pending-message delivery could not be confirmed. Check the terminal before sending again.", keepTurnGate: true };
      }
      // Enter went in, but agy still works and showed no queued row of it to send now: it may hold the message in its
      // own queue until it is ready (its background work ends). The row stays, never typed again, and says so
      if (steeringOutcome === "queued") {
        watch?.cancel();
        // agy may record the input only when its tool call ends (#6898): the row is settled once its own record shows
        if (agyAnchor) row.agyReceipt?.(agyAnchor, closeMention(sent));
        return { ok: false, code: "agy_send_now_queued", message: AGY_SEND_NOW_QUEUED_MESSAGE, keepTurnGate: true };
      }
      // the record that confirmed it is this send's: no earlier Send now still waiting for its own takes it
      if (agyAnchor?.matched !== undefined) row.agyReceipt?.(agyAnchor, closeMention(sent));
      noteSubmitted(paneId, sent, command, sentAt);
      if (command) watch?.commit(command, prompt, attached);
      return { ok: true };
      });
    } catch (error) {
      watch?.cancel();
      if (wrote) row.uncertain?.();
      if (stranded) return { ok: false, code: "pasted_not_sent", message: PASTED_NOT_SENT_MESSAGE };
      const fault = error instanceof HerdrError && error.code === "submit_changed" ? pendingFault(error, options.herdrFailure)
        : wrote ? { code: "submit_changed", message: "Pending-message delivery could not be confirmed. Check the terminal before sending again.", ...(error instanceof HerdrError && error.check !== undefined && { check: error.check }) } : pendingFault(error, options.herdrFailure);
      const unannounced = !wrote && error instanceof CodexOwnScreenRefusal;
      if (automatic && !wrote && fault.code === "agent_blocked" && !unannounced) {
        const before = pending.current(paneId);
        pending.observe(paneId, "blocked", mark);
        if (error instanceof ClaudeDialogRefusal && nativeItem && before !== undefined && pending.current(paneId) === "blocked") waitForClaudeDialog(nativeItem, before, mark);
      }
      if (queued && !wrote && error instanceof InputDraftError && error.identity) return { ok: false, ...fault, refusal: { draft: error.draft, box: error.box, identity: error.identity } };
      return { ok: false, ...fault, ...(unannounced ? { unannounced } : {}) };
    } finally {
      delete identity.agyPasted;
      piCapacity.release(piReservation);
    }
  }
  return dispatchPendingText;
}
