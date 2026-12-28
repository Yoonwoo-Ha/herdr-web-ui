/**
 * Messages a connection sends to wait for the agent: queued for its next turn, or held for the
 * sender's Send now. On transport loss a fully accepted automatic follow-up can keep its own grant
 * for the same agent. Its sender's attachment and all other input leases still end. Every write
 * checks the grant, the terminal and the agent again.
 *
 * A create request's first message (POST /api/workspace/create and /api/tab/create `first_message`)
 * is listed by the bridge (FIRST_MESSAGE_OWNER), so every connection attached to the pane sees it among
 * its pending messages and may discard or send it now; one pane holds one. It is typed on its own only
 * through the page connection that sent the request (`first_message_connection`), while that connection
 * has the pane attached, with the same checks as its own queued messages. Once that connection closes
 * or leaves the pane before it went, or when the request named none, it is held. A later attachment
 * never sends it by itself, and the pane's other messages can proceed. It is bound to the launched agent:
 * process and session in front when it is queued, and what herdr says of that agent at each event of the
 * pane after, so another session or process of the same kind gets none.
 */
import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { type CodexServers } from "../approvals/codex-servers.ts";
import { closeMention } from "../agents/common/command-driver.ts";
import { agySelectionToSend } from "./agy-redraw.ts";
import { agyVisit } from "../agents/agy/agy-store.ts";
import { CLAUDE_DIALOG_POLL_MS, CLAUDE_DIALOG_WAIT_MS, claudeDialogClosed } from "./claude-live-box.ts";
import { createClaudeStart, type PaneInput } from "./claude-start.ts";
import { AGENT_PICKER_MESSAGE, type createSubmitText, messageForBox, modelSwitchText, OMP_REPORT_POLL_MS, OMP_STARTUP_MS, ompStartingUntil, pendingFault, pendingIdentity, pendingText } from "./composer.ts";
import { maskedPrompt } from "./masked-prompt.ts";
import { type Client, connectionOf, send } from "./connections.ts";
import { personConnection } from "./connection-kinds.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { queuePane } from "./native-queue.ts";
import { ATTACH_HELD_MESSAGE } from "./terminal-process.ts";
import type { AttachmentView, TerminalSighting } from "./terminals.ts";
import type { AgentStatus, ClientMessage, HerdrPane, PendingMessage, PendingRemoval, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { inputLedger, type Writer } from "../terminal/input-ledger.ts";
import { typingGuards } from "../terminal/input-guard.ts";
import { claudeGeneration, foregroundChoice, localClaude, unlessOvertaken } from "../agents/claude/claude-selection.ts";
import { claudeForegroundSession, isClaudeProcess } from "../agents/claude/claude-sessions.ts";
import { claudeCommandLines } from "../agents/claude/transcript-claude.ts";
import { HerdrError, type HerdrFailureView, paneFarProcesses, paneGet, paneProcessInfo, paneRead, type ProcessInfo } from "../herdr/client.ts";
import { withCheck } from "../herdr/channel.ts";
import { claudeHeldIsGrey, isClaudeHeld } from "../agents/claude/claude-input.ts";
import { codexQuestionsCollapsed, parseInteractivePrompt, waitingKindOf } from "../panes/prompt-read.ts";
import { heldCandidate } from "../panes/command-sends.ts";
import { agentPickerWaits, registry } from "../dialogs/registry.ts";
import { claudeAskPending } from "../dialogs/claude.ts";
import { codexOwnScreenOpen } from "../dialogs/codex.ts";
import { PendingInputs, samePendingIdentity, type FirstMessageAsk, type PendingIdentity, type PendingRecord } from "../panes/pending-input.ts";
import { processStartedAtAsync } from "../platform/process-start.ts";
import { agentProcessInFront } from "../panes/agent-process.ts";
import { agentProcesses } from "../panes/transcript-paths.ts";
import { isShellAgentKind, SHELL_AGENTS } from "../agents/shell-agents.ts";
import { matchPiDeliveries, PiReceiptCapacity, piRecordText, type PiDeliveryAnchor, type PiReceiptReservation } from "../agents/pi/pi-delivery.ts";
import { createLaunchBinding, LAUNCH_GONE } from "./pending-launch.ts";
import { checkPiTarget, pinPiTarget, piReceiptAnchor, piSnapshotHolds, piTarget, snapshotRead, submittedPi } from "./pi-target.ts";
import { reportClock } from "../herdr/report-clock.ts";
import { isPiProcess, piTranscriptPath, processArgv } from "../agents/pi/pi.ts";
import { PendingRequestBook } from "../panes/pending-requests.ts";
import { captureCodexDelivery, CodexDeliveries, type CodexDeliveryAnchor } from "../agents/codex/codex-delivery.ts";
import { rememberCodexConsumed } from "../agents/codex/codex-consumed.ts";
import { AgyDeliveries } from "../agents/agy/agy-delivery.ts";
import { codexOpenRollout, paneCodexHomePlaced } from "../agents/codex/codex.ts";
import type { OmoStatus } from "../agents/common/line-status.ts";
import { heldOmoProcess, omoForegroundSession, type OmoForegroundSession } from "../agents/omo/omo.ts";
import { farPidOf, withFarProgram } from "./far-program.ts";
import { CodexOwnScreenRefusal, createPendingTextDispatch, noAgent, type PendingContextRead, TARGET_CHANGED, targetChanged } from "./pending-dispatch.ts";
import { createPendingFrames } from "./pending-frames.ts";
import { paneSize } from "./paste-watch.ts";
import { hasVerifiedOmoPin, omoRequiresLivePin, omoSwitchedFrom, omoUnpinned, otherReaderBeside, ownsOmoPin } from "./omo-target.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import type { HostUse } from "../services/telemetry-host-use.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { captureSubmittedTarget, createTargetWriter, isKnownShellForeground, onlyShellInFront, type TargetWriterOptions, windowsShellIdle } from "./target-guard.ts";

export type Frame<T extends ClientMessage["type"]> = Extract<ClientMessage, { type: T }>;

type DeliveryChecks = {
  current: (() => boolean) | undefined;
  cols: () => number | undefined;
  /** The pane's size as this host set it, whoever views it (PasteWatch). */
  size: () => string | undefined;
  windows?: boolean | undefined;
  receiptKey: string | undefined;
};
export type BrowserLease = DeliveryChecks & { sighting: TerminalSighting; authority: object; accepted?: true };
/** Of a message sent at once: it goes on when its page leaves the pane, so only its sender has to stay allowed. */
type SenderLease = DeliveryChecks & { sender: Client };
export type PendingLease = BrowserLease | SenderLease | (DeliveryChecks & { row: PendingItem; source: Client });
export type FirstMessageOwner = { readonly firstMessages: true };
export const FIRST_MESSAGE_OWNER: FirstMessageOwner = { firstMessages: true };
export type PendingOwner = Client | FirstMessageOwner;
export type Asked = FirstMessageAsk & { page: Client | undefined; paneId: string | null; left: boolean; fault: { code: string; message: string } | null;
  /** what had gone into the pane as its launch began */
  from: PaneInput;
  /** what happened to a pane before the request knew which pane is its own (herdr may tell of the pane before it answers the create) */
  early: Map<string, { left: boolean; fault: { code: string; message: string } | null }> };
const PANE_GONE = "pane_not_found";
const isClient = (owner: PendingOwner): owner is Client => owner !== FIRST_MESSAGE_OWNER;
/** a first message's lease is the delivering connection's, taken at each attempt: none is kept on the record */
export type PendingItem = PendingRecord<PendingOwner, PendingLease | null>;
export type SubmitReply = { ok: boolean; pending?: PendingMessage; sending_at?: string; code?: string; message?: string; /** the code-owned name of the check that refused (log only; never sent) */ check?: string; refusal?: { draft: string | null; box: string | null; identity: PendingIdentity };
  unannounced?: true; keepTurnGate?: true };
/**
 * A picker of the agent's own that has the input of an agent no reader knows (registry agentPickerWaits: a
 * folder trust). herdr reports the agent at rest under it and says nothing when it is answered, so a queued
 * message refused for it is held as one refused for Codex's own screens is.
 */
const agentPickerRefusal = (): HerdrError => new CodexOwnScreenRefusal(AGENT_PICKER_MESSAGE);
/** Codex's question whether to trust the folder it was started in, by its card's title (0.167, and as older versions asked it). */
const CODEX_FOLDER_QUESTION_RE = /^(?:Trust this folder\?|Do you trust the contents)/i;
const CODEX_UPDATE_MENU_TITLE = "Codex";
/**
 * What a screen of Codex's own that has the input (codexOwnScreenOpen) is refused as, given the card the chat reads
 * of it, if any; null when the composer has the input.
 * - A screen the user opened is not reported by herdr, and neither is its end (CodexOwnScreenRefusal): one with no
 *   card, and /model's levels, which the chat reads as a card (registry.waits).
 * - A prompt Codex asks (an approval, a question: a card) is one herdr reports, maybe a moment after the screen: the
 *   refusal of a waiting menu, after whose end a status event drains the queue again. So is anything herdr already
 *   calls blocked.
 * - The folder question is a card herdr reports on a wide pane only (blocked at 80 columns and up, at rest at 60
 *   and under, Codex 0.167 under herdr 0.9.5). Where herdr is known not to report it (`herdr` is "rest"), nothing
 *   tells its end either, and it is refused as a screen the user opened; a caller that has not read the pane's
 *   status ("unknown") leaves it to the waiting-menu refusal.
 * - The update menu is held as a screen the user opened, whatever herdr reports (rest, blocked, or not read): "Update
 *   now" leaves Codex's screen for npm run under Codex's own process, so a status event during the install would
 *   otherwise drain a message queued again into the terminal, where the shell reads it once Codex exits.
 */
function codexScreenRefusal(screen: string, card: { title: string | null } | null, herdr: "blocked" | "rest" | "unknown"): HerdrError | null {
  if (card?.title === CODEX_UPDATE_MENU_TITLE) return new CodexOwnScreenRefusal();
  if (!codexOwnScreenOpen(screen)) return null;
  const waiting = (): HerdrError => new HerdrError("agent_blocked", "The agent is waiting for an answer in the terminal");
  if (herdr === "blocked") return waiting();
  if (card === null || registry.waits("codex", screen)) return new CodexOwnScreenRefusal();
  return herdr === "rest" && (CODEX_FOLDER_QUESTION_RE.test(card.title ?? "")) ? new CodexOwnScreenRefusal() : waiting();
}
export type MessageWriter = (source: "composer" | "pending", owner: Client, paneId: string, identity?: PendingIdentity, options?: TargetWriterOptions) => Writer;
export type PiTypedReceipt = { owner: Client; resumeKey?: string | undefined; message: PendingMessage; match: string; template: boolean; identity: PendingIdentity; anchor: PiDeliveryAnchor | null };
const FIRST_MESSAGE_RETRY_CODES = new Set(["input_not_ready", "pending_lease_lost", "disconnected", "read_only"]);
const FIRST_MESSAGE_UNVERIFIED = { code: "first_message_unverified", message: "Ovis could not verify that Codex is still running on the remote machine. Check the terminal, then use Edit to send this message from the composer." };
const FIRST_MESSAGE_UNATTENDED = { code: "first_message_unattended", message: "The page that sent this first message is gone; send it now or discard it" };
const GRANT_LOST = { code: "pending_lease_lost", message: "The sender no longer has permission to type here" };
/**
 * An agent runs where herdr names one and its own program is in front (#511): herdr can keep naming an agent that
 * has exited, and a shell, the pane's own or one started since, is no agent for a message whose `> quote` lines it
 * would run as redirects.
 */
function runsAgentProgram(entry: { name?: string | null; argv0?: string | null; argv?: readonly string[] | null }, agent: string | null): boolean {
  if (agent === null) return false;
  if (agentProcesses([entry], agent).length > 0) return true;
  if (isShellAgentKind(agent) && SHELL_AGENTS[agent]!(entry.argv ?? [])) return true;
  // Claude's native build titles itself `Claude`, or by its version on macOS (claude-sessions.ts)
  if (agent === "claude") return isClaudeProcess({ name: entry.name ?? undefined, argv0: entry.argv0 ?? undefined, argv: entry.argv ?? undefined });
  return agent === "pi" && isPiProcess(entry.argv ?? []);
}
function runsOtherProgram(entry: { name?: string | null; argv0?: string | null; argv?: readonly string[] | null }, agent: string | null): boolean {
  if (runsAgentProgram(entry, agent)) return false;
  if ((entry.argv?.length ?? 0) > 0 || entry.argv0) return true;
  const name = entry.name?.trim() ?? "";
  return name !== "" && !["node", "bun", "python", "python3"].includes(name);
}
/** The program in front by its pid: on the pane's own PC where that one was asked (far-program.ts), else on this one. */
const frontPid = ({ farPid, processPid }: Pick<PendingIdentity, "farPid" | "processPid">): number | null => farPid ?? processPid ?? null;
/** The one answer to "is this agent in front", for a pane here and one on another PC. `recognized`: currentIdentity's. */
const agentRuns = (identity: PendingIdentity, recognized: boolean): boolean => identity.agent !== null && frontPid(identity) !== null && recognized;
export const PI_SESSION_UNKNOWN = { code: "input_not_ready", message: "Pi's session could not be confirmed; review the saved message before sending it" };
/** PI_SESSION_UNKNOWN where the send's lookup found no pi extension for the pane's one Pi (pi.ts onNoExtension): the page shows these words */
const PI_EXTENSION_MISSING = { code: "input_not_ready", message: "The web UI's pi extension does not answer for this Pi, so its session could not be confirmed. Install it on the PC that runs Pi and restart Pi (https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#supported-agents), then review the saved message before sending it" };
/** why a message that waited for a starting omp is held: its paste would follow what was typed into omp's input box meanwhile, and its Enter send both */
const TYPED_WHILE_WAITING = { code: "typed_while_waiting", message: "Something was typed in this terminal while omp was starting. Check its input line there, then send this message" };
const FIRST_MESSAGE_RECEIPTS = 8;

export function createPendingDelivery({ options, clients, devices, attachments, sight, serialize, laneBusy = () => true, lastTyped, typedInto = () => 0, launchedAs = () => false, captureLifetime, submitText, authorizeSocket, clientSnapshot, omo, queueHeld = () => false, cardWaiting = () => false, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, TYPED_SETTLE_MS }: {
  options: { pendingStartTimeoutMs?: number; piReceiptLimit?: number; submitDeadlineMs?: number; submitDelayMs?: number; ompReportPollMs?: number; ompStartupMs?: number; claudeDialogPollMs?: number; claudeStartPollMs?: number; claudeStartMs?: number; openCodeStateDir?: string; codexHome?: string;
    currentLifetime?: () => string | undefined; codexServers?: Pick<CodexServers, "steerTarget">; stateDir?: string; herdrFailure?: HerdrFailureView;
    telemetry?: { readonly host: Pick<HostUse, "queue"> } };
  clients: Set<Client>;
  devices?: Pick<DeviceStore, "canDrive" | "gated" | "onRevoke" | "endWithGate">;
  attachments: ReadonlyMap<string, AttachmentView>;
  sight: (client: Client, paneId: string) => TerminalSighting;
  laneBusy?: (paneId: string) => boolean;
  serialize: <T>(paneId: string, task: () => T | Promise<T>) => Promise<T>;
  lastTyped: ReadonlyMap<string, number>;
  typedInto?: (paneId: string) => number;
  /** `argv` is the command line of the last launch in the pane, and of no other agent there */
  launchedAs?: (paneId: string, argv: readonly string[]) => boolean;
  captureLifetime?: () => () => boolean;
  submitText: ReturnType<typeof createSubmitText>;
  authorizeSocket: (client: Client) => void;
  clientSnapshot: () => Promise<SessionSnapshot>;
  omo: Pick<OmoStatus, "sessionOf">;
  queueHeld?: (paneId: string, fresh: boolean) => boolean;
  cardWaiting?: (paneId: string) => boolean;
  SUBMIT_DEADLINE_MS: number; SUBMIT_DELAY_MS: number; TYPED_SETTLE_MS: number;
}) {
  const pendingAuthorities = new WeakMap<Client, Map<string, object>>();
  const grants = new Map<string, () => void>();
  let stopped = false;
  function releaseGrant(id: string): void {
    grants.get(id)?.();
    grants.delete(id);
  }
  function stopPending(): void {
    stopped = true;
    for (const id of grants.keys()) releaseGrant(id);
  }
  const firstReceipts = new Map<string, Array<{ id: string; outcome: "sent" | "discarded" | "consumed" | "dismissed" }>>();
  /** the connections that could type into the pane now: attached, allowed to type, and with a ready lease */
  const typists = (paneId: string): Client[] => [...clients].filter((client) => {
    if (!client.data.attached.has(paneId)) return false;
    try { authorizeSocket(client); } catch { return false; }
    return typingGuards.pendingLease(sight(client, paneId).facts());
  });
  const pending = new PendingInputs<PendingOwner, PendingLease | null>((owner, paneId, messages, removed) => {
    pendingFrames.tasks.queue(messages, removed);
    if (isClient(owner)) {
      // a person's own messages: an agent's task or call is counted as that
      if (personConnection(owner.data)) options.telemetry?.host.queue(messages, removed);
      for (const message of messages) if (message.state === "held" || message.state === "uncertain") releaseGrant(message.id);
      for (const entry of removed ?? []) releaseGrant(entry.id);
      send(owner, { type: "pending-messages", pane_id: paneId, messages, ...(removed ? { removed } : {}) });
      keepReceipts(owner, paneId, messages, removed);
      return;
    }
    if (removed) firstReceipts.set(paneId, [...(firstReceipts.get(paneId) ?? []), ...removed].slice(-FIRST_MESSAGE_RECEIPTS));
    for (const client of clients) {
      if (client.data.attached.has(paneId) && connectionOf(client).mode !== "observe") send(client, { type: "pending-messages", pane_id: paneId, messages, ...(removed ? { removed } : {}) });
    }
  }, Date.now, options.pendingStartTimeoutMs, undefined, (owner) => !isClient(owner));
  let nextFirstRequestId = -1;
  const launchBound = new WeakSet<PendingItem>();
  const launchedNames = new WeakMap<PendingItem, string>();
  const processName = (processes: ProcessInfo | undefined, pid: number | null | undefined): string | undefined =>
    pid == null ? undefined : processes?.foreground_processes?.find((entry) => entry.pid === pid)?.name;
  const launchBoundIn = (paneId: string): PendingItem[] => pending.list(FIRST_MESSAGE_OWNER, paneId)
    .map((message) => pending.get(FIRST_MESSAGE_OWNER, paneId, message.id))
    .filter((item): item is PendingItem => item !== undefined && launchBound.has(item)
      && (item.message.state === "queued" || (item.message.state === "held" && item.message.error?.code !== TARGET_CHANGED.code && item.message.error?.code !== LAUNCH_GONE.code)));
  const holdFor = (item: PendingItem, fault: { code: string; message: string }): void => {
    if (item.message.state === "held") pending.rehold(item, fault);
    else pending.holdItem(item, fault);
  };
  /** the page connection that sent each first message: the only one that types it on its own */
  const requesters = new WeakMap<PendingItem, Client>();
  const requested = new WeakMap<Client, Set<PendingItem>>();
  /** the first messages asked for and not listed yet: nothing is there to hold when their page leaves or their pane's terminal restarts, so each remembers it */
  const asking = new Set<Asked>();
  const present = (client: Client): boolean => clients.has(client) && !connectionOf(client).closing;
  const pendingDrains = new Set<string>();
  const pendingRequests = new WeakMap<Client, PendingRequestBook<SubmitReply>>();
  /** the connection's record of its submit frames by id: a frame that comes again is answered from it, not run again */
  const requestBook = (client: Client): PendingRequestBook<SubmitReply> => {
    let book = pendingRequests.get(client);
    if (!book) { book = new PendingRequestBook((reply: SubmitReply) => reply.pending !== undefined && pending.retains(client, reply.pending.id)); pendingRequests.set(client, book); }
    return book;
  };
  const requestFingerprint = (message: Frame<"submit">, agentOnly: boolean): string =>
    new Bun.CryptoHasher("sha256").update(JSON.stringify([message.pane_id, message.text, message.payload, message.delivery ?? "immediate", message.queue_agent, agentOnly, message.expected_target ?? message.pending_target])).digest("hex");
  const draftConfirmations = new WeakMap<Client, Map<string, { draft: string | null; identity: PendingIdentity; box?: string | null }>>();

  const codexTyped = new CodexDeliveries<{ identity: PendingIdentity | null; item?: PendingItem }>();
  const prepareCodexReceipt = async (paneId: string, identity: PendingIdentity): Promise<CodexDeliveryAnchor | null> => {
    if (identity.agent !== "codex" || identity.processPid == null || identity.processBirth == null) return null;
    try {
      const { home, placed } = await paneCodexHomePlaced(paneId, options.codexHome);
      if (!placed) return null;
      const pane = (await clientSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
      const path = await codexOpenRollout(paneId, pane?.cwd, home);
      return path === null ? null : captureCodexDelivery(path);
    } catch { return null; }
  };
  /**
   * The pane's queue goes behind a turn Codex's own server tells the end of (PendingInputs.awaitTurn), and on again once
   * that end is told or can no longer be.
   */
  const behindCodexTurn = (paneId: string, over: Promise<boolean>): void => {
    const wait = pending.awaitTurn(paneId);
    void over.then((told) => { pending.turnOver(paneId, wait, told); drainPending(paneId); });
  };
  async function reconcileCodexDeliveries(paneId: string): Promise<void> {
    if (codexTyped.values(paneId).length === 0) return;
    await serialize(paneId, async () => {
      // Retry failed reads with fresh RPC/file handles. A final native append may be followed
      // by no further signature change, so waiting for another invalidation can strand a receipt.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const entries = codexTyped.values(paneId);
          if (entries.length === 0) return;
          const identities = entries.flatMap(({ identity }) => identity === null ? [] : [identity]);
          if (identities.length === 0) return;
          const bound = identities[0]!.processPid ?? null;
          const matches = (current: Awaited<ReturnType<typeof currentIdentity>>): boolean => current.recognized
            && identities.every((identity) => identity.processPid != null && identity.processBirth != null
              && current.identity.processPid === identity.processPid && current.identity.processBirth === identity.processBirth
              && samePendingIdentity(identity, current.identity));
          const current = await currentIdentity(paneId, bound);
          if (!matches(current)) { codexTyped.invalidate(paneId); return; }
          const { home, placed } = await paneCodexHomePlaced(paneId, options.codexHome);
          if (!placed) continue;
          const path = await codexOpenRollout(paneId, current.pane.cwd, home);
          if (path === null) continue;
          const receipts = await codexTyped.reconcile(paneId, path, async () => {
            if (matches(await currentIdentity(paneId, bound))) return true;
            codexTyped.invalidate(paneId);
            return false;
          });
          const dir = options.stateDir;
          for (const { item } of receipts) if (item && dir) pending.confirmRecorded(item, () => rememberCodexConsumed(dir, item.message.id, paneId, item.message.text));
          return;
        } catch {
          if (attempt === 2) return;
        }
      }
    }).catch(() => { /* A later native invalidation retries; no failed read confirms input. */ });
  }
  const agyTyped = new AgyDeliveries<PendingItem>();
  /** Agy's ledger shows the input of a Send now its steering window left unconfirmed (#6898): that row alone is settled. */
  async function reconcileAgyDeliveries(paneId: string): Promise<void> {
    if (!agyTyped.has(paneId)) return;
    // only a row still held for its receipt, uncertain, in this pane: a discarded or settled one's receipt claims nothing
    const held = (item: PendingItem): boolean => pending.get(item.owner, paneId, item.message.id) === item && item.message.state === "uncertain";
    await serialize(paneId, async () => {
      for (const item of await agyTyped.reconcile(paneId, held)) pending.confirmRecorded(item, () => true);
    }).catch(() => { /* A failed read confirms nothing; the next ledger change reads again. */ });
  }

  const piTyped = new Map<string, PiTypedReceipt[]>();
  // Presentation only, bound to both the authenticated device and an opaque browser
  // correlator. Retaining a receipt never retains permission to send input.
  const PI_RESUME_MS = 10 * 60 * 1000, PI_RESUME_LIMIT = 1024;
  // A command receipt holds neither text nor its old socket/lease. Queue text comes
  // from the matching retry; only the existing held-copy receipts prove it sendable.
  type CommandReceipt = { hash: string; at: number; fault?: { code: string; message?: string };
    pending?: Pick<PendingMessage, "id" | "created_at" | "request_id" | "agent_only" | "state"> };
  const commands = new Map<string, CommandReceipt>();
  const submitting = new Set<string>();
  const livePiOwner = (owner: Client): boolean => clients.has(owner) && !connectionOf(owner).closing;
  const piCompleted: Array<{ paneId: string; key: string; id: string; at: number }> = [];
  /**
   * `at` is on `elapsed`, a clock that only moves forward: a PC clock set forward must not end a receipt before the
   * proof a page counts on its own clock, and one set back must not stretch it.
   */
  const completed: Array<{ paneId: string; key: string; id: string; outcome: "sent" | "discarded" | "consumed" | "held" | "uncertain" | "sending"; at: number; /** a resend's text, when one sent it */ hash?: string;
    agySelection?: string | undefined; pi?: PendingIdentity | undefined; codexChat?: PendingIdentity["codexChat"];
    /** a `sending` claim whose pane ended while its send was on its way: its held receipt is not put back */ gone?: true }> = [];
  const elapsed = (): number => performance.now();
  /**
   * herdr may give the ID to another pane: a follow-up taken before that time was written for the pane that ended,
   * and gets no held receipt (keepReceipts), so no browser is offered it with Send now for the pane that has the ID next.
   */
  const endedPanes = new Map<string, number>();
  const receiptKeys = new WeakMap<Client, Map<string, string>>();
  const resumeKey = (client: Client, paneId: string, id = client.data.attached.get(paneId)?.receiptResumeId): string | undefined => {
    return id ? JSON.stringify([client.data.deviceId ?? null, id]) : undefined;
  };
  const prunePi = (): void => {
    for (const [key, receipt] of commands) {
      if (elapsed() - receipt.at < PI_RESUME_MS) break;
      if (!pendingFrames.tasks.active(key)) commands.delete(key);
    }
    const cutoff = Date.now() - PI_RESUME_MS;
    while (piCompleted.length && (piCompleted[0]!.at < cutoff || piCompleted.length > PI_RESUME_LIMIT)) piCompleted.shift();
    // A sent or uncertain one stays its whole window (their number is bounded by the
    // sends a pane takes in ten minutes). It is what answers a resend of that ID once its resend record (a minute)
    // is gone, and every held receipt issued for the ID came before the send, so it ends before this does: a tab
    // that still holds its copy on one never types what another tab already sent, or may have sent.
    const ended = elapsed() - PI_RESUME_MS;
    for (let at = 0; at < completed.length && completed[at]!.at < ended;) {
      if (completed[at]!.outcome === "sending") at++; else completed.splice(at, 1);
    }
    const counted = (entry: (typeof completed)[number]): boolean => entry.outcome === "held" || entry.outcome === "discarded";
    for (let over = completed.filter(counted).length - PI_RESUME_LIMIT; over > 0; over--) completed.splice(completed.findIndex(counted), 1);
    let count = 0;
    for (const [paneId, items] of piTyped) {
      const kept = items.filter((item) => {
        if (!livePiOwner(item.owner) && (Date.parse(item.message.created_at) < cutoff || ++count > PI_RESUME_LIMIT)) {
          releasePiSlot(item); return false;
        }
        return true;
      });
      if (kept.length) piTyped.set(paneId, kept); else piTyped.delete(paneId);
      if (!kept.some((item) => item.message.error?.code === "pi_transcript_pending")) piConsumed.delete(paneId);
    }
  };
  const piConsumed = new Map<string, Set<string>>();
  const piCapacity = new PiReceiptCapacity<Client>(options.piReceiptLimit ?? 256);
  const piSlots = new WeakSet<PiTypedReceipt>();
  const releasePiSlot = (item: PiTypedReceipt): void => {
    if (piSlots.delete(item)) piCapacity.remove(item.owner);
  };
  const activePiReceipt = (paneId: string, item: PiTypedReceipt): boolean =>
    item.message.error?.code === "pi_transcript_pending" && piSlots.has(item) && piTyped.get(paneId)?.includes(item) === true;
  const reservePiReceipt = (owner: Client, identity: PendingIdentity): PiReceiptReservation<Client> | null => {
    if (identity.agent !== "pi") return null;
    const reservation = piCapacity.reserve(owner);
    if (reservation === null) throw new HerdrError("pending_limit", "Too many Pi transcript receipts are still waiting; dismiss one before sending more");
    return reservation;
  };
  const piReceiptText = (identity: PendingIdentity, text: string): string | undefined => {
    if (identity.agent !== "pi") return undefined;
    try { return closeMention(pendingText(modelSwitchText(identity.agent, text))); }
    catch { return undefined; }
  };
  const piMessages = (paneId: string, owner: Client): PendingMessage[] => (piTyped.get(paneId) ?? [])
    .filter((item) => item.owner === owner)
    .map((item) => ({ ...item.message, ...(item.message.error ? { error: { ...item.message.error } } : {}) }));
  const publishPi = (paneId: string, removed?: Array<{ owner: Client; id: string; outcome: "consumed" | "discarded" }>): void => {
    const owners = new Set((piTyped.get(paneId) ?? []).map((item) => item.owner));
    for (const item of removed ?? []) owners.add(item.owner);
    for (const owner of owners) {
      if (!clients.has(owner) || !owner.data.attached.has(paneId) || connectionOf(owner).mode === "observe") continue;
      const ownRemoved = removed?.filter((item) => item.owner === owner).map(({ id, outcome }) => ({ id, outcome }));
      send(owner, { type: "pending-messages", pane_id: paneId, messages: piMessages(paneId, owner), ...(ownRemoved?.length ? { removed: ownRemoved } : {}) });
    }
  };
  const preparePiReceipt = async (paneId: string, identity: PendingIdentity): Promise<PiDeliveryAnchor | null | undefined> =>
    identity.agent === "pi" ? piReceiptAnchor(paneId, identity) : undefined;
  async function pinPiSession(submitted: ReturnType<typeof submittedPi> | undefined, identity: PendingIdentity, confirmed: boolean, processes?: ProcessInfo): Promise<typeof PI_SESSION_UNKNOWN | undefined> {
    if (!submitted) return identity.agent === "pi" ? PI_SESSION_UNKNOWN : undefined;
    if (identity.agent !== "pi") {
      // A label alone cannot rule out Pi. A confirmed writer can proceed, subject to later foreground evidence.
      if (!confirmed) await submitted.target;
      if (identity.agent === null && (!isKnownShellForeground(processes, identity.processPid)
        || !await windowsShellIdle(identity.processPid, processes))) {
        throw targetChanged("shell-not-idle");
      }
      submitted.watchNonPi(identity);
      return undefined;
    }
    const looked = await submitted.looked;
    return pinPiTarget(identity, looked) ? undefined : looked.noExtension ? PI_EXTENSION_MISSING : PI_SESSION_UNKNOWN;
  }
  const recordPiTyped = (owner: Client, paneId: string, requestId: number, text: string, identity: PendingIdentity, anchor: PiDeliveryAnchor | null | undefined,
    reservation?: PiReceiptReservation<Client> | null, template = false, receiptKey?: string): void => {
    if (anchor === undefined || (!livePiOwner(owner) && !receiptKey)) return;
    if (anchor === null) piCapacity.release(reservation);
    else if (!piCapacity.retain(owner, reservation)) return;
    prunePi();
    const receipt: PiTypedReceipt = {
      owner, resumeKey: receiptKey ?? resumeKey(owner, paneId), identity: { ...identity }, anchor,
      // Pi expands pasted tabs and trims its record, including closeMention's space (#2454), and keeps what makes a "!" words.
      match: piRecordText(messageForBox(identity.agent, text)), template,
      message: { id: `pi:${crypto.randomUUID()}`, request_id: requestId, text, state: "uncertain", created_at: new Date().toISOString(),
        error: anchor === null
          ? { code: "transcript_unconfirmed", message: "Pi's exact transcript could not be resolved before Enter" }
          : { code: "pi_transcript_pending", message: "Waiting for Pi's durable transcript append" } },
    };
    if (anchor !== null) piSlots.add(receipt);
    const items = piTyped.get(paneId) ?? [];
    items.push(receipt); piTyped.set(paneId, items);
    if (!livePiOwner(owner)) {
      for (const next of clients) if (livePiOwner(next) && resumeKey(next, paneId) === receiptKey && resumePi(next, paneId)) break;
    }
    publishPi(paneId);
    void reconcilePiDeliveries(paneId);
  };
  const failPi = (paneId: string, items: readonly PiTypedReceipt[], reason: "changed" | "budget" | "ambiguous" = "changed"): void => {
    let changed = false;
    for (const item of items) {
      if (!activePiReceipt(paneId, item)) continue;
      releasePiSlot(item);
      item.message.error = reason === "budget"
        ? { code: "transcript_unconfirmed", message: "Pi's transcript exceeded the confirmation budget" }
        : reason === "ambiguous"
          ? { code: "transcript_unconfirmed", message: "Pi's transcript shows the same text submitted before this send" }
          : { code: "pi_transcript_target_changed", message: "The Pi terminal or session changed before its transcript append was confirmed" };
      changed = true;
    }
    if (changed) {
      if (!(piTyped.get(paneId) ?? []).some((item) => item.message.error?.code === "pi_transcript_pending")) piConsumed.delete(paneId);
      publishPi(paneId);
    }
  };
  async function reconcilePiDeliveries(paneId: string): Promise<void> {
    prunePi();
    const items = piTyped.get(paneId);
    if (!items?.some((item) => item.message.error?.code === "pi_transcript_pending")) return;
    await serialize(paneId, async () => {
      const currentItems = piTyped.get(paneId)?.filter((item): item is PiTypedReceipt & { anchor: PiDeliveryAnchor } => activePiReceipt(paneId, item) && item.anchor !== null) ?? [];
      if (currentItems.length === 0) return;
      let identity: PendingIdentity;
      try { identity = (await currentIdentity(paneId, currentItems[0]!.identity.processPid ?? null)).identity; }
      catch { return; }
      if (identity.processBirth == null && currentItems.some((item) => item.identity.processPid === identity.processPid && item.identity.processBirth != null)) return;
      const same = currentItems.filter((item) => activePiReceipt(paneId, item) && samePendingIdentity(item.identity, identity));
      failPi(paneId, currentItems.filter((item) => !same.includes(item)));
      if (same.length === 0) return;
      let found: Awaited<ReturnType<typeof piTranscriptPath>>;
      try { found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true }); } catch { return; }
      if (found === null) return;
      const path = "unwritten" in found ? found.unwritten.path : found.path;
      let matching = same.filter((item) => activePiReceipt(paneId, item) && path === item.anchor.path);
      failPi(paneId, same.filter((item) => !matching.includes(item)));
      if (matching.length === 0 || "unwritten" in found) return;
      const { selection } = found;
      const candidates = matching.map((item) => ({ id: item.message.id, text: item.match, template: item.template, anchor: item.anchor, selection }));
      const entries = piConsumed.get(paneId) ?? new Set<string>();
      piConsumed.set(paneId, entries);
      let result = matchPiDeliveries(path, candidates, entries);
      // fs.watch may report the first chunk of Pi's append. Retry only an explicitly unstable
      // snapshot, briefly and boundedly; absence of a matching user record is never polled.
      for (let attempt = 0; result.retry && attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (selection) {
          const fresh = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true });
          if (!fresh || !("path" in fresh) || fresh.path !== path || fresh.selection?.generation !== selection.generation
            || fresh.selection.leaf !== selection.leaf) return;
        }
        matching = matching.filter((item) => activePiReceipt(paneId, item));
        if (matching.length === 0) return;
        result = matchPiDeliveries(path, candidates.filter((candidate) => matching.some((item) => item.message.id === candidate.id)), entries);
      }
      if (result.retry) return;
      failPi(paneId, matching.filter((item) => result.changed.includes(item.message.id)));
      failPi(paneId, matching.filter((item) => result.unavailable?.includes(item.message.id)), "budget");
      failPi(paneId, matching.filter((item) => result.ambiguous?.includes(item.message.id)), "ambiguous");
      if (result.consumed.length === 0) return;
      const consumed = new Set(matching.filter((item) => activePiReceipt(paneId, item) && result.consumed.includes(item.message.id)).map((item) => item.message.id));
      for (const item of matching) if (consumed.has(item.message.id)) {
        releasePiSlot(item);
        if (item.resumeKey) piCompleted.push({ paneId, key: item.resumeKey, id: item.message.id, at: Date.now() });
      }
      prunePi();
      const retained = (piTyped.get(paneId) ?? []).filter((item) => !consumed.has(item.message.id));
      if (retained.length > 0) piTyped.set(paneId, retained); else piTyped.delete(paneId);
      if (!retained.some((item) => item.message.error?.code === "pi_transcript_pending")) piConsumed.delete(paneId);
      publishPi(paneId, matching.filter((item) => consumed.has(item.message.id)).map((item) => ({ owner: item.owner, id: item.message.id, outcome: "consumed" as const })));
    }).catch(() => {});
  }
  const discardPiReceipt = (owner: Client, paneId: string, id: string): boolean => {
    const items = piTyped.get(paneId);
    const item = items?.find((candidate) => candidate.owner === owner && candidate.message.id === id);
    if (!item || item.message.error?.code === "pi_transcript_pending") return false;
    const retained = items!.filter((candidate) => candidate !== item);
    if (retained.length > 0) piTyped.set(paneId, retained); else piTyped.delete(paneId);
    publishPi(paneId, [{ owner, id, outcome: "discarded" }]);
    return true;
  };

  function pendingLease(owner: Client, paneId: string): BrowserLease {
    const sighting = sight(owner, paneId);
    if (!sighting.facts().attached) throw new HerdrError("input_not_ready", "The pane is not attached and ready");
    let authorities = pendingAuthorities.get(owner);
    if (!authorities) { authorities = new Map(); pendingAuthorities.set(owner, authorities); }
    let authority = authorities.get(paneId);
    if (!authority) { authority = {}; authorities.set(paneId, authority); }
    const lease = { sighting, authority, current: captureLifetime?.(), receiptKey: resumeKey(owner, paneId),
      cols: () => sighting.facts().cols, size: () => paneSize(attachments.get(paneId)), windows: sighting.windows };
    authorizePending(owner, paneId, lease);
    return lease;
  }
  // Rejoining the attachment must never revive a captured lease.
  function holdPending(owner: Client, paneId?: string): void {
    if (paneId === undefined) pendingAuthorities.delete(owner);
    else pendingAuthorities.get(owner)?.delete(paneId);
    pending.hold(owner, paneId);
    holdRequested(owner, paneId);
  }
  /**
   * The first messages `client`'s page sent, in `paneId` or in every pane, that have not gone: once it
   * leaves the pane, may no longer type or closes, each is held for an explicit Send now or Discard, and
   * the pane's other messages go at their turn. One on its way settles held, not retried.
   */
  function holdRequested(client: Client, paneId?: string): void {
    for (const ask of asking) {
      if (ask.page !== client) continue;
      if (paneId === undefined || ask.paneId === paneId) ask.left = true;
      else if (ask.paneId === null) ask.early.set(paneId, { fault: null, ...ask.early.get(paneId), left: true });
    }
    const items = requested.get(client);
    if (!items) return;
    for (const item of [...items]) {
      if (paneId !== undefined && item.paneId !== paneId) continue;
      items.delete(item);
      requesters.delete(item);
      pending.holdItem(item, FIRST_MESSAGE_UNATTENDED);
      drainPending(item.paneId);
    }
  }
  function holdPendingPane(paneId: string, fault: { code: string; message: string }): void {
    for (const ask of asking) {
      // a pane that ended stays ended, whatever its terminal reports after
      if (ask.paneId === paneId) ask.fault = ask.fault?.code === PANE_GONE ? ask.fault : fault;
      else if (ask.paneId === null) {
        const before = ask.early.get(paneId);
        ask.early.set(paneId, { left: before?.left === true, fault: before?.fault?.code === PANE_GONE ? before.fault : fault });
      }
    }
    for (const owner of clients) pendingAuthorities.get(owner)?.delete(paneId);
    pending.holdPane(paneId, fault);
    // A typed Pi receipt is never re-sent. Losing its exact terminal only stops automatic
    // transcript confirmation and makes the saved receipt dismissible.
    failPi(paneId, piTyped.get(paneId) ?? []);
    codexTyped.invalidate(paneId);
    agyTyped.invalidate(paneId);
    if (fault.code === "pane_not_found") {
      for (const message of pending.list(FIRST_MESSAGE_OWNER, paneId)) {
        const item = pending.get(FIRST_MESSAGE_OWNER, paneId, message.id);
        if (item) pending.discard(item);
      }
      firstReceipts.delete(paneId);
      // Its held receipts go with it too: herdr may give the ID to another pane, and a browser that attaches there
      // must not be told the old pane's copy is held, with Send now, for a terminal it was never written for.
      ompUnknown.delete(paneId);
      forgetOmpStart(paneId);
      endedPanes.delete(paneId);
      endedPanes.set(paneId, Date.now());
      if (endedPanes.size > PI_RESUME_LIMIT) endedPanes.delete(endedPanes.keys().next().value!);
      for (let at = completed.length - 1; at >= 0; at--) {
        const entry = completed[at]!;
        if (entry.paneId !== paneId) continue;
        if (entry.outcome === "held") completed.splice(at, 1);
        else if (entry.outcome === "sending") entry.gone = true;
      }
    }
  }
  /**
   * herdr moved the pane under a new ID: its messages follow it there, held for an explicit send, since the
   * leases and typed Pi receipts they had were for the old ID's terminal (#1503).
   */
  function movePendingPane(from: string, to: string): void {
    if (from === to) return;
    const fault = { code: "pane_moved", message: "The pane moved to another workspace; review this message and send it again" };
    holdPendingPane(from, fault);
    pending.move(from, to, fault);
    forgetOmpStart(from);
    ompUnknown.delete(from);
    const receipts = firstReceipts.get(from);
    firstReceipts.delete(from);
    if (receipts) firstReceipts.set(to, [...firstReceipts.get(to) ?? [], ...receipts].slice(-FIRST_MESSAGE_RECEIPTS));
    for (const entry of completed) if (entry.paneId === from) entry.paneId = to;
    const typed = piTyped.get(from);
    piTyped.delete(from);
    piConsumed.delete(from);
    if (typed) {
      piTyped.set(to, [...piTyped.get(to) ?? [], ...typed]);
      publishPi(to);
    }
  }
  function authorizeAttachment(owner: Client, paneId: string, lease: BrowserLease): void {
    if (lease.current?.() === false || pendingAuthorities.get(owner)?.get(paneId) !== lease.authority) throw new HerdrError("pending_lease_lost", "The pending message's authority changed; review it before sending again");
    const facts = lease.sighting.facts();
    if (facts.currentHeld) throw new HerdrError("attach_held", ATTACH_HELD_MESSAGE);
    if (!typingGuards.pendingLease(facts)) throw new HerdrError("input_not_ready", "The pending message's pane connection changed");
  }
  function authorizePending(owner: Client, paneId: string, lease: PendingLease): void {
    authorizeSocket(owner);
    if ("row" in lease) {
      const { row, source } = lease;
      authorizeSocket(source);
      if (stopped || !grants.has(row.message.id) || row.lease !== lease || !row.inFlight || row.message.state !== "sending"
        || pending.get(row.owner, paneId, row.message.id) !== row || lease.current?.() === false
        || (source.data.deviceId && devices && !devices.canDrive(source.data.deviceId)) || (source.data.open && devices?.gated)) {
        throw new HerdrError("pending_lease_lost", "The pending message's authority changed; review it before sending again");
      }
      if (attachments.get(paneId)?.held) throw new HerdrError("attach_held", ATTACH_HELD_MESSAGE);
      return;
    }
    if ("sender" in lease) {
      if (attachments.get(paneId)?.held) throw new HerdrError("attach_held", ATTACH_HELD_MESSAGE);
      return;
    }
    if (!clients.has(owner) || connectionOf(owner).closing) throw new HerdrError("disconnected", "The pending message's connection closed");
    authorizeAttachment(owner, paneId, lease);
  }
  // The roster can still name the last agent. Never let a Pi visible in the foreground group use that writer.
  async function readForeground(paneId: string, agent: string | null) {
    const info = await paneProcessInfo(paneId);
    if (agent !== "pi" && info?.foreground_processes?.some(entry => runsAgentProgram(entry, "pi")
      || (!entry.argv?.length && typeof entry.pid === "number" && isPiProcess(processArgv(entry.pid) ?? [])))) {
      throw targetChanged("pi-in-front");
    }
    return info;
  }
  const omoUnpinnedFault = (id: PendingIdentity): typeof TARGET_CHANGED | undefined => omoUnpinned(id) ? TARGET_CHANGED : undefined;
  /** what OmO's holder lookup needs of a pane not read in this check: its cwd as the tracker knows it */
  const omoPaneOf = (paneId: string): HerdrPane => ({ pane_id: paneId, cwd: omo.sessionOf(paneId)?.cwd ?? null } as HerdrPane);
  const paneInput = (paneId: string): PaneInput => ({ typed: typedInto(paneId), sent: inputLedger.messageMark(paneId) });
  const claudeStart = createClaudeStart({
    input: paneInput,
    own: async (paneId, processes: ProcessInfo | undefined) => (await claudeCommandLines(paneId, processes)).some((argv) => launchedAs(paneId, argv)),
    asks: async (paneId) => {
      const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
      return parseInteractivePrompt("claude", screen, null, true) !== null || registry.waits("claude", screen);
    },
    named: async (paneId) => await foregroundChoice(paneId) !== null,
    conversation: claudeGeneration,
    launched: (item) => launchBound.has(item) && localClaude(item.identity.agent),
    open: (item) => launchBoundIn(item.paneId).includes(item),
    drain: drainPending,
    hold: holdFor,
    pollMs: options.claudeStartPollMs, startMs: options.claudeStartMs,
  });
  const { learn, holdChangedLaunch, learnLaunched, bindLaunched } = createLaunchBinding({ launchBound, launchedNames, launchBoundIn, holdFor, processName,
    currentIdentity, runsOtherProgram, claudeStart });
  /**
   * Its process is the agent's in front of the pane, as a command outcome picks it (agentProcessInFront): `bound`
   * (the process a message was bound to, or its launch reported) while it is among those in front, else the
   * agent's own program, so a wrapper that does not exec its agent (a shim, a launcher, `sh -c` with more to run)
   * and stays listed before it is not taken for it. Its birth is read without holding the event loop (no `ps` on
   * it on macOS); the foreground is then read again, and a process no longer in front by then is not the one that
   * runs now: the reads are made again from what is, so a replacement that came meanwhile is never checked against
   * the old process's birth. `pinned`: a message whose Pi pin takes this snapshot's report as herdr answers it, before
   * any check below can refuse the send.
   */
  async function currentIdentity(paneId: string, bound: number | null = null, kind: string | null = null, pinned?: PendingIdentity): Promise<{ pane: HerdrPane; identity: PendingIdentity; shellPid: number | null; processes: ProcessInfo | undefined;
    /** the process, as the last read shows it, here or on the pane's own PC, is the agent's own program (runsAgentProgram); a holder record alone is no proof */
    recognized: boolean;
    held: { pid: number; started: number | null } | null }> {
    const asked = reportClock();
    const pane = (await clientSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
    if (!pane) throw new HerdrError("pane_not_found", `pane ${paneId} not found`);
    const base = pendingIdentity(pane);
    // this snapshot is a read of herdr's report too, counted from herdr's answer (pi-target.ts)
    base.reportRead = snapshotRead(pane.agent_session ?? null, asked);
    if (pinned) piSnapshotHolds(pinned, base);
    if (base.agent === "agy") {
      const selection = await agySelectionToSend(paneId, pinned?.agyPasted);
      if (!selection) throw targetChanged("agy-selection-missing");
      base.agySelection = selection;
      base.agyVisit = agyVisit(paneId);
    }
    const pick = async (info: ProcessInfo | undefined): Promise<{ pid: number | null; held: { pid: number; started: number | null } | null; omoLive: OmoForegroundSession | null }> => {
      const held = base.agent === "omo" ? await heldOmoProcess(pane, info?.foreground_processes ?? [], undefined, bound) : null;
      const omoLive = base.agent === "omo" ? await omoForegroundSession(pane, info?.foreground_processes ?? [], undefined, bound) : null;
      const agent = base.agent ?? kind;
      const foreground = info?.foreground_processes ?? [];
      return { pid: agentProcessInFront(info, agent, bound, held?.pid)?.pid
        ?? foreground.find((entry) => entry.pid !== info?.shell_pid && runsAgentProgram(entry, agent))?.pid
        ?? foreground[0]?.pid ?? null, held, omoLive };
    };
    const inFront = (info: ProcessInfo | undefined, pid: number | null): boolean =>
      pid === null ? (info?.foreground_processes ?? []).length === 0 : (info?.foreground_processes ?? []).some((entry) => entry.pid === pid);
    let firstOmo: OmoForegroundSession | null = null;
    let omoChanged = false;
    let info = await readForeground(paneId, base.agent ?? kind);
    for (let attempt = 1; ; attempt++) {
      const { pid, held, omoLive } = await pick(info);
      if (base.agent === "omo" && omoLive !== null) {
        if (firstOmo === null) firstOmo = omoLive;
        else if (firstOmo.state !== "held" || omoLive.state !== "held" || firstOmo.sessionId !== omoLive.sessionId) omoChanged = true;
      }
      const processBirth = pid === null ? null : await processStartedAtAsync(pid);
      const choice = localClaude(base.agent) ? await unlessOvertaken((again) => foregroundChoice(paneId, again ? undefined : info ?? null)) : null;
      const claudeSession = localClaude(base.agent) ? choice?.value ?? null
        : base.agent === "claude" ? await claudeForegroundSession(info?.foreground_processes ?? []) : null;
      const after = await readForeground(paneId, base.agent ?? kind);
      const settled = inFront(after, pid);
      if (settled || attempt === 3) {
        const processPid = settled ? pid : (await pick(after)).pid;
        const processHeld = settled && held?.pid === pid && held.started !== null && held.started === processBirth ? held : null;
        const entry = after?.foreground_processes?.find((candidate) => candidate.pid === processPid);
        // Windows has no foreground process group (windows-processes.ts): the pane's shell itself, whatever it names,
        // is no proof of what takes the input there. herdr does name the agent it found under that shell, as its own
        // agent.prompt checks before an immediate send: that program is the agent, as on the other systems (#511)
        // only positive evidence of the agent's own program counts: a session holder record outlives an exec at its PID,
        // so an argv-silent OmO known by that record alone is refused (fail closed)
        const recognized = (settled && choice !== null) || (entry !== undefined && runsAgentProgram(entry, base.agent)
          && (process.platform !== "win32" || entry.pid !== after?.shell_pid
            // herdr-core names a terminal's own program in front only where it is no shell, and an agent whose own box
            // every write looks for (own-box.ts) cannot be mistaken for what it opened. Herdr 1 says no such thing of its
            // panes' own program (#7306)
            || (capabilities().foreground === "leader" && !after?.other_machine && boxOnScreen(base.agent) !== undefined)));
        const liveOmoHeld = !omoChanged && settled && omoLive?.state === "held" && omoLive.pid === processPid && omoLive.started !== null && omoLive.started === processBirth;
        // On the send path, OmO session ownership comes from the live foreground process (terminal.get), never the
        // display tracker's cached terminal.list discovery. Windows has no OS start time to verify holder records.
        const omoSession = base.agent !== "omo"
          ? omo.sessionOf(paneId)?.sessionId ?? null
          : liveOmoHeld ? omoLive.sessionId
          : omoLive?.state === "none" && process.platform === "win32" ? omo.sessionOf(paneId)?.sessionId ?? null
          : null;
        const processes = await withFarProgram(paneId, base.agent, pane.foreground_cwd ?? pane.cwd, after), farPid = farPidOf(processes?.far, base.agent);
        return { pane, shellPid: after?.shell_pid ?? null, processes, held: processHeld, recognized: recognized || agentProcessInFront(processes?.far, base.agent) !== null, identity: {
          ...base, claudeSelection: choice?.selection, processPid, ...(farPid === undefined ? {} : { farPid }), processBirth: settled ? processBirth : null,
          omoSession,
          ...(liveOmoHeld ? { omoSessionHeld: true } : {}),
          claudeSession: settled ? claudeSession : null,
        } };
      }
      info = after;
    }
  }
  async function verifyLiveOmoOwner(paneId: string, pinned: PendingIdentity, pane?: HerdrPane): Promise<boolean> {
    if (!omoRequiresLivePin(pinned.agent)) return true;
    if (!hasVerifiedOmoPin(pinned)) return false;
    const pid = pinned.processPid ?? null;
    const omoPane = pane ?? omoPaneOf(paneId);
    const foreground = (await readForeground(paneId, pinned.agent))?.foreground_processes ?? [];
    if (pid !== null && !foreground.some((entry) => entry.pid === pid)) return false;
    const live = await omoForegroundSession(omoPane, foreground, undefined, pid);
    return ownsOmoPin(live, pinned, pid) && live.state === "held" && !otherReaderBeside(live.pid, foreground);
  }
  /** Check the foreground again after the awaits. Herdr cannot compare and send in the same call. */
  async function stillInFront(paneId: string, current: number | null | undefined, pinned: PendingIdentity | null = null, agentOnly = false, pane?: HerdrPane): Promise<void> {
    const pid = pinned?.processPid ?? current;
    let livePane: HerdrPane | undefined = pane;
    const openCodeTarget = pinned?.agent === "opencode" ? pinned.pendingTarget : undefined;
    const needsMatch = !!pinned?.requireProgram || openCodeTarget !== undefined;
    const inFront = async (): Promise<NonNullable<ProcessInfo["foreground_processes"]>> => {
      if (agentOnly || needsMatch) {
        // A foreground PID can now run a shell or another program (#511). OpenCode can switch sessions at the same PID.
        const now = await currentIdentity(paneId, pid ?? null, null, pinned ?? undefined), front = pinned?.farPid ?? pid;
        livePane = now.pane;
        if (pinned && piSnapshotHolds(pinned, now.identity)) throw targetChanged("pi-snapshot-lost");
        if (pinned && needsMatch && (front == null || frontPid(now.identity) !== front || !now.recognized
          || !samePendingIdentity(pinned, now.identity) || (pinned.session !== null && now.identity.session === null))) {
          throw targetChanged("identity-changed");
        }
        if (front == null || frontPid(now.identity) !== front || !agentRuns(now.identity, now.recognized)) throw noAgent();
        return now.processes?.foreground_processes ?? [];
      }
      const info = pinned ? await readForeground(paneId, pinned.agent) : await paneProcessInfo(paneId);
      const foreground = info?.foreground_processes ?? [];
      // An exec can replace the shell without changing its PID or start time.
      const matches = pinned?.agent === null
        ? isKnownShellForeground(info, pid) && (process.platform !== "win32" || !info?.other_machine)
        : pid == null || foreground.some((entry) => entry.pid === pid);
      if (!matches) throw targetChanged("foreground-process-changed");
      // asked again before each write: an agent can end by running a shell in its own process
      if (pinned && await onlyShellInFront({ processPid: pid }, false, info)) throw noAgent();
      return foreground;
    };
    // /clear and /resume switch Claude's session in the same process, so its PID in front says nothing of the
    // session the message is pinned to: that is read from Claude's own records (once more for a record caught being
    // rewritten), and the process is then asked for again, as one that left the front still alive keeps its record
    // (#2279). Neither can be compared in the write's own call: a switch during that last herdr read is not seen
    const session = pinned?.agent === "claude" ? pinned.claudeSession ?? null : null;
    const checkOmo = pinned !== null && omoRequiresLivePin(pinned.agent);
    if (pid == null && session === null && !checkOmo && !agentOnly && !needsMatch) {
      if (pinned?.farPid === undefined) return;
      // a shell was in front when the message came, whatever hc still says of the agent
      if (pinned.farPid === null) throw noAgent();
      if (farPidOf(await paneFarProcesses(paneId), pinned.agent) !== pinned.farPid) throw targetChanged("far-program-changed");
      return;
    }
    let foreground = await inFront();
    if (session !== null) {
      const live = localClaude(pinned?.agent) ? (await unlessOvertaken(() => foregroundChoice(paneId)))?.value : await claudeForegroundSession(foreground);
      if (live !== session) throw targetChanged("claude-foreground-stamp");
      foreground = await inFront();
    }
    if (checkOmo) {
      if (!hasVerifiedOmoPin(pinned)) throw targetChanged("omo-pin-unverified");
      const omoPane = livePane ?? omoPaneOf(paneId);
      const ownsPinned = async (procs: NonNullable<ProcessInfo["foreground_processes"]>): Promise<boolean> =>
        ownsOmoPin(await omoForegroundSession(omoPane, procs, undefined, pid ?? null), pinned, pid);
      if (!(await ownsPinned(foreground))) {
        foreground = await inFront();
        if (!(await ownsPinned(foreground))) throw targetChanged("omo-pin-not-owned-recheck");
      }
      foreground = await inFront();
      if (!(await ownsPinned(foreground))) throw targetChanged("omo-pin-not-owned");
    }
    await sameStart(pinned);
    if (openCodeTarget !== undefined) {
      const shown = await paneGet(paneId);
      if (sessionBinding(shown, options.currentLifetime?.()) !== openCodeTarget) throw targetChanged("opencode-session-changed");
    }
  }
  /** Refuse a reused PID or a previously known start time that can no longer be read. */
  async function sameStart(pinned: PendingIdentity | null): Promise<void> {
    if (pinned?.processPid == null || pinned.processBirth == null) return;
    const birth = await processStartedAtAsync(pinned.processPid);
    if (!samePendingIdentity(pinned, { ...pinned, processBirth: birth })) throw targetChanged("process-birth-changed");
  }
  /**
   * The screen once more, right before a write: a masked prompt that came up while the other checks were
   * awaited gets no paste and no Enter, and neither does a screen of Codex's own (a list, a field, a pager), which herdr
   * reports as Codex at rest. Then the bound process's start again, which costs no herdr call: one that took
   * its PID during this read is not written to. herdr cannot compare and write in one step, so what changes during the
   * last reads or herdr's write is still not seen: the window is those reads and the write's own call.
   */
  async function noMaskedPrompt(paneId: string, cols: number | undefined, pinned: PendingIdentity | null, pane?: HerdrPane): Promise<string> {
    const pi = pinned?.piSession;
    if (pinned?.agent === "pi" && !pi) throw withCheck(new HerdrError(PI_SESSION_UNKNOWN.code, PI_SESSION_UNKNOWN.message), "pi-session-unpinned");
    if (pinned !== null && pi !== undefined) {
      checkPiTarget(pinned, await piTarget(paneId, pinned));
      await stillInFront(paneId, pinned.processPid, pinned, false, pane);
    }
    const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (maskedPrompt(screen, cols)) {
      throw new HerdrError("agent_blocked", "The terminal is waiting for masked input; answer it with the secret-input form first");
    }
    const own = pinned?.agent === "codex" ? codexScreenRefusal(screen, parseInteractivePrompt("codex", screen, null, true, [], null), "unknown") : null;
    if (own !== null) throw own;
    if (pinned?.agent && agentPickerWaits(pinned.agent, screen)) throw agentPickerRefusal();
    if (pinned !== null && omoRequiresLivePin(pinned.agent)) {
      await stillInFront(paneId, pinned.processPid, pinned, false, pane);
      return screen;
    }
    if (pinned?.agySelection !== undefined && pinned.agySelection !== await agySelectionToSend(paneId, pinned.agyPasted)) {
      throw targetChanged("agy-selection-changed");
    }
    await sameStart(pinned);
    // /tree can leave and return to the same leaf during either read without changing the PID.
    if (pinned && pi) checkPiTarget(pinned, await piTarget(paneId, pinned));
    return screen;
  }
  async function pendingContext(owner: Client, paneId: string, lease: PendingLease, identity?: PendingIdentity, pasted = false, agentOnly = false, acceptWaitingCard = false, submittedOmoDisplayed?: string | null): Promise<PendingContextRead> {
    authorizePending(owner, paneId, lease);
    let { pane, identity: current, processes, held: holder, recognized } = await currentIdentity(paneId, identity?.processPid ?? null, null, identity);
    // a Claude session known before and unknown now (its PID record or its job's state cannot be read) may be
    // another one: nothing is typed for it (#2125). It is read once more first, as a record being rewritten
    // fails only for a moment. After this delivery's own paste too: an Enter for a session that cannot be told
    // may commit the paste in another one, so the message is left uncertain without it (#2279). The same holds
    // for an OmO session verified by a live holder record; an unverified or ambiguous OmO holder fails closed
    // and never learns a replacement session.
    // A retry may confirm an already-pinned session across a momentary record rewrite, never learn a new
    // OmO holder on an unverified enqueue read. If the display tracker already showed session A while live
    // ownership is ambiguous, missing, or switched to B (including when a due tracker refresh moved display to B
    // after submit arrival, #6647), keep the enqueue unverified so it holds.
    const unknown = (): boolean => (identity?.claudeSession != null && current.claudeSession == null)
      || (identity !== undefined && omoRequiresLivePin(identity.agent) && hasVerifiedOmoPin(identity) && !hasVerifiedOmoPin(current));
    if (unknown()) ({ pane, identity: current, processes, held: holder, recognized } = await currentIdentity(paneId, identity?.processPid ?? null, null, identity));
    const displayedOmo = current.agent === "omo" ? omo.sessionOf(paneId)?.sessionId ?? null : null;
    const arrivalOmo = submittedOmoDisplayed !== undefined ? submittedOmoDisplayed : displayedOmo;
    if (identity === undefined && current.agent === "omo"
      && ((omoRequiresLivePin(current.agent) && omoSwitchedFrom(displayedOmo, current)) || omoSwitchedFrom(arrivalOmo, current))) {
      current = { ...current, omoSession: null, omoSessionHeld: undefined };
    }
    const lost = unknown();
    const lostSession = (identity?.agent === "pi" || "row" in lease) && identity?.session != null && current.session === null;
    const omoMismatch = identity !== undefined && (omoRequiresLivePin(identity.agent)
      ? (!hasVerifiedOmoPin(identity) || !hasVerifiedOmoPin(current) || identity.omoSession !== current.omoSession)
      : (identity.agent === "omo" && identity.omoSession != null && current.omoSession !== identity.omoSession));
    // a read of herdr's report too, kept before any rule refuses it: a Pi pin judges it, an unpinned Pi message keeps it for the pin a Send now makes
    const reportLost = identity !== undefined && piSnapshotHolds(identity, current);
    if (identity && (reportLost || !samePendingIdentity(identity, current) || lost || lostSession || omoMismatch || (identity.requireProgram && !recognized))) {
      throw targetChanged("pending-identity-changed");
    }
    if (identity) {
      identity.session ??= current.session;
      if (identity.codexSelection === undefined) identity.codexSelection = current.codexSelection;
      identity.agySelection ??= current.agySelection;
      identity.agyVisit ??= current.agyVisit;
      identity.processPid ??= current.processPid;
      identity.processBirth ??= current.processBirth;
      if (identity.farPid === undefined) identity.farPid = current.farPid;
      if (!omoRequiresLivePin(identity.agent)) identity.omoSession ??= current.omoSession;
      identity.claudeSession ??= current.claudeSession;
    }
    // the live screen, not the viewport: a pane scrolled into its history still draws its next
    // menu or password prompt at the bottom (apps/host/panes/prompt.ts liveScreen)
    const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (maskedPrompt(screen, lease.cols())) {
      throw new HerdrError("agent_blocked", "The terminal is waiting for masked input; answer it with the secret-input form first");
    }
    const collapsed = current.agent === "codex" && codexQuestionsCollapsed(screen);
    // a message Claude Code holds for its invisible characters is a card to answer first, also once its hint has gone.
    // Not so with this delivery's own paste in the box (`pasted`), which the check before the paste found
    // free of a held message: the same words as the message noted before would be taken for that one,
    // and so would any paste under a hint left up from it (typing does not take Claude's hint down)
    const held = !pasted && current.agent === "claude" ? heldCandidate(paneId) : null;
    const prompt = current.agent ? parseInteractivePrompt(current.agent, screen, null, true, [], held) : null;
    const waits = prompt !== null && !(pasted && isClaudeHeld(prompt)) && !(await claudeHeldIsGrey(paneId, prompt));
    // One of Codex's own screens (a list, a field, a pager) has the input while herdr reports Codex at rest: as a menu
    // herdr does report, nothing is typed into it (codexScreenRefusal says as which of the two it is refused)
    const own = current.agent === "codex" ? codexScreenRefusal(screen, waits ? prompt : null, pane.agent_status === "blocked" ? "blocked" : "rest") : null;
    // When accepting a waiting row (hold, or queue on a herdr-core server where cards drive `blocked`), allow a
    // drawn waiting card through to pending.enqueue without authorizing immediate typing; agent-reported `blocked`,
    // masked prompts, user-opened screens and delivery-time checks still refuse with `agent_blocked`.
    const waitingCard = acceptWaitingCard && pane.agent_status !== "blocked" && !(own instanceof CodexOwnScreenRefusal)
      && ((current.agent === "claude" && claudeAskPending(screen))
        || (waits && prompt !== null && waitingKindOf(prompt) !== undefined && !registry.waits(current.agent ?? "", screen)));
    if (own !== null && !waitingCard) throw own;
    if (current.agent && pane.agent_status !== "blocked" && !waitingCard && agentPickerWaits(current.agent, screen)) throw agentPickerRefusal();
    if (current.agent && ((!waitingCard && (waits || registry.waits(current.agent, screen, isAgentAtRest(pane.agent_status)))) || (pane.agent_status === "blocked" && !collapsed))) {
      throw new HerdrError("agent_blocked", "The agent is waiting for an answer in the terminal");
    }
    if (current.agent && pane.agent_status !== "working" && !isAgentAtRest(pane.agent_status) && !collapsed && !waitingCard) {
      throw new HerdrError("agent_not_ready", "The agent's current input state is not known");
    }
    await stillInFront(paneId, current.processPid, identity ?? null, agentOnly, pane);
    authorizePending(owner, paneId, lease);
    const agentInFront = agentRuns(current, recognized);
    if (agentInFront) pane = queuePane(pane, current.agent, screen);
    return { pane, identity: current, working: current.agent !== null && (pane.agent_status === "working" || collapsed), screen, processes, held: holder, collapsed, agentInFront, cardBlocked: waitingCard };
  }

  const messageWriter: MessageWriter = (source, owner, paneId, identity, targetOptions) =>
    createTargetWriter(source, owner.data.connectionId, paneId, identity, {
      currentLifetime: options.currentLifetime,
      omoSessionOf: (id) => omo.sessionOf(id),
      verifyLiveOmoOwner,
      stillInFront,
    }, targetOptions);

  const dispatchPendingText = createPendingTextDispatch({ messageWriter, options, lastTyped, queueHeld, cardWaiting, SUBMIT_DEADLINE_MS, SUBMIT_DELAY_MS, TYPED_SETTLE_MS, pending, pendingContext, authorizePending, sameStart, stillInFront, noMaskedPrompt, confirmOmo: verifyLiveOmoOwner, waitForOmp, typedSinceStart, forgetOmpStart, waitForClaudeDialog, codexTyped, prepareCodexReceipt, behindCodexTurn, piCapacity, reservePiReceipt, piReceiptText, preparePiReceipt, recordPiTyped });
  async function dispatchPending(item: PendingItem, automatic: boolean, arrivedAt: number, interruptWorkingCodex = false, by: Client | null = isClient(item.owner) ? item.owner : null): Promise<SubmitReply> {
    let reply: SubmitReply;
    try {
      if (by === null) throw new HerdrError("input_not_ready", "No connection has the pane attached to type the message");
      const lease = item.lease ?? pendingLease(by, item.paneId);
      reply = await dispatchPendingText(by, item.paneId, item.message.text, lease, item.identity,
        automatic, arrivedAt, (working, restarting, readMark) => pending.committing(item, working, restarting, readMark), interruptWorkingCodex, item.message.request_id, item.message.agent_only === true, false,
        { withdrawn: () => withdrawn.has(item), waiting: (waits) => pending.sendingWaitsFor(item, waits ? "omp_starting" : undefined), started: (task) => pendingFrames.tasks.dispatched(item.message.id, task),
          agyReceipt: (anchor, text) => agyTyped.track(item.paneId, anchor, text, item) }, item);
    } catch (error) {
      reply = { ok: false, ...pendingFault(error, options.herdrFailure) };
    }
    const code = reply.code ?? "";
    // a first message its page could not type yet stays queued for that page's next attach or turn. One whose
    // page left or closed during its own automatic send is held as at that leaving, never retried: no page is
    // left to type it, and queued again it would head the pane's queue ahead of the other devices' messages
    const requester = requesters.get(item);
    const unattended = automatic && !isClient(item.owner) && (requester === undefined || !present(requester));
    const retryable = (["pending_wait", "agent_blocked"].includes(code) && reply.unannounced !== true) || (!isClient(item.owner) && FIRST_MESSAGE_RETRY_CODES.has(code));
    const retry = automatic && retryable && !unattended;
    // a connection's message that lost its lease on its way (PendingInputs.hold marked it) and was then only put off is held
    // with that reason: queued again, its row would say it still waits for the agent's turn
    const left = retry && isClient(item.owner) && item.message.state === "uncertain" ? item.message.error
      : retry && item.lease && "row" in item.lease && !grants.has(item.message.id) ? GRANT_LOST : undefined;
    const fault = reply.ok ? undefined : left ?? (unattended && retryable ? FIRST_MESSAGE_UNATTENDED : { code: reply.code!, message: reply.message! });
    // a paste left in the input line (#511) is uncertain like a delivery not confirmed: the pane's queue stops behind it, and
    // only the user copies or discards it
    const { keepTurnGate, ...result } = reply;
    pending.settle(item, fault, keepTurnGate ? "preserve-turn" : reply.code === "submit_changed" || reply.code === "pasted_not_sent", retry && left === undefined);
    pendingFrames.tasks.settled(item.message.id);
    // The messages queued behind one held for a screen of Codex's own are held with it, in the same step: tried one
    // by one, a later one would be typed ahead of it if the screen closed between two tries.
    if (automatic && reply.unannounced === true && fault !== undefined) pending.holdPane(item.paneId, fault);
    void reconcileCodexDeliveries(item.paneId);
    void reconcileAgyDeliveries(item.paneId);
    return result;
  }
  function drainPending(paneId: string): void {
    const learning = launchBoundIn(paneId).length > 0;
    if (pending.next(paneId) === null && !learning) return;
    if (pendingDrains.has(paneId)) {
      if (learning) drainAgain.add(paneId);
      return;
    }
    pendingDrains.add(paneId);
    const arrivedAt = Date.now();
    // drained again only after a dispatch: a message no connection can type yet waits for the next
    // attach, readiness or status event, where draining again at once would spin the event loop
    let dispatched = false;
    void serialize(paneId, async () => {
      if (learning) await learnLaunched(paneId);
      const item = pending.next(paneId);
      if (!item) return;
      const requester = requesters.get(item);
      const by = isClient(item.owner) ? item.owner : requester !== undefined && typists(paneId).includes(requester) ? requester : null;
      if (by === null) return;
      const bound = await bindLaunched(item).catch(error => holdChangedLaunch(item, error));
      if (bound === null || bound === "wait") return;
      if (bound === "ended") { holdFor(item, LAUNCH_GONE); drainAgain.add(paneId); return; }
      if (await awaitsOmp(item)) return;
      if (cardWaiting(paneId)) return;
      if (!pending.claim(item, true)) return;
      dispatched = true;
      await dispatchPending(item, true, arrivedAt, false, by);
      takenWithPane(item, arrivedAt);
    }).catch((error) => console.warn("pending message:", pendingFault(error, options.herdrFailure).code)).finally(() => {
      pendingDrains.delete(paneId);
      const again = drainAgain.delete(paneId);
      if (dispatched || again) drainPending(paneId);
    });
  }
  const drainAgain = new Set<string>();
  /** Per pane, the latest refusal a Claude dialog wait answers: its message, the status before it, its mark, and the wait's end */
  const claudeDialogWaits = new Map<string, { item: PendingItem; before: AgentStatus; mark: number; deadline: number }>();
  /**
   * A queued message refused for a dialog Claude's PID record names (ClaudeDialogRefusal) left the pane read blocked,
   * and herdr, which reported Claude at rest throughout, tells no event when the dialog closes. So the screen is read
   * again until the dialog has closed (claudeDialogClosed): the pane is then read as it was (`before`) and its queue
   * drained. A status event since (`mark` moved), or the message no longer queued (sent, held, discarded, or gone with
   * its pane), ends the wait: the queue goes on as that event or end says. A refusal again for the dialog while the wait
   * runs (a status event drained the queue meanwhile) is the one the wait answers from then on, within the first one's
   * CLAUDE_DIALOG_WAIT_MS; past it the screen is no longer read, and the message waits for the pane's next status event.
   * A screen that cannot be read says nothing: it is read again.
   */
  function waitForClaudeDialog(item: PendingItem, before: AgentStatus, mark: number): void {
    const paneId = item.paneId;
    const running = claudeDialogWaits.get(paneId);
    claudeDialogWaits.set(paneId, { item, before, mark, deadline: running?.deadline ?? Date.now() + CLAUDE_DIALOG_WAIT_MS });
    if (running) return;
    const waiting = (): boolean => {
      const wait = claudeDialogWaits.get(paneId)!;
      return pending.get(wait.item.owner, paneId, wait.item.message.id) === wait.item && wait.item.message.state === "queued"
        && pending.mark(paneId) === wait.mark && pending.current(paneId) === "blocked";
    };
    void (async () => {
      while (Date.now() < claudeDialogWaits.get(paneId)!.deadline) {
        await Bun.sleep(options.claudeDialogPollMs ?? CLAUDE_DIALOG_POLL_MS);
        if (!waiting()) return;
        if (!await claudeDialogClosed(paneId).catch(() => false)) continue;
        if (!waiting()) return;
        const wait = claudeDialogWaits.get(paneId)!;
        pending.observe(paneId, wait.before, wait.mark, "dialog");
        if (pendingDrains.has(paneId)) drainAgain.add(paneId); else drainPending(paneId);
        return;
      }
    })().finally(() => claudeDialogWaits.delete(paneId));
  }
  /**
   * A first message whose pane ended while it was on its way (since `since`) goes with the pane after all, once its
   * send has ended. The pane's end could not take it then (holdPendingPane discards what is not on its way), and no
   * connection's end expires a first message: left under the pane's id, it is what the next pane herdr gives that
   * id shows, and takes that pane's own first message's place.
   */
  function takenWithPane(item: PendingItem, since: number): void {
    if (!isClient(item.owner) && (endedPanes.get(item.paneId) ?? -Infinity) >= since && pending.discard(item)) firstReceipts.delete(item.paneId);
  }
  const ompWaits = new Set<string>();
  const ompUnknown = new Map<string, number>();
  const ompStarts = new Map<string, { typed: number; until: number }>();
  const linesTyped = new Map<string, number>();
  const typedCount = (paneId: string): number => typedInto(paneId) + (linesTyped.get(paneId) ?? 0);
  /**
   * omp has no check of its input box as Claude and Hermes have, and before it takes input even a line's own Enter leaves the
   * line in the box: pasted behind it, a message would be sent with those words as one. So from then until that
   * start is over, no message goes to the pane unless a person sends it: what waits is held, and so is what comes.
   */
  function typedWhileOmpStarted(paneId: string): boolean {
    const start = ompStarts.get(paneId);
    if (!start) return false;
    if (Date.now() >= start.until) {
      if (ompWaits.has(paneId) && typedSinceStart(paneId)) return true;
      forgetOmpStart(paneId);
      return false;
    }
    return typedSinceStart(paneId);
  }
  function typedSinceStart(paneId: string): boolean {
    const start = ompStarts.get(paneId);
    return start !== undefined && typedCount(paneId) !== start.typed;
  }
  function forgetOmpStart(paneId: string): void {
    ompStarts.delete(paneId);
    linesTyped.delete(paneId);
  }
  const withdrawn = new WeakSet<PendingItem>();
  async function awaitsOmp(item: PendingItem): Promise<boolean> {
    const paneId = item.paneId;
    if (ompWaits.has(paneId)) return true;
    if (item.identity.agent !== "omp") return false;
    let until: number | null;
    try {
      const pane = (await clientSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
      until = !pane || pendingIdentity(pane).agent !== "omp" ? null : await ompStartingUntil(paneId, pane, options);
      ompUnknown.delete(paneId);
    } catch {
      // herdr did not say whether omp is starting: not known is not ready, and left at that the message would stay
      // queued with nothing to drain it.
      const since = ompUnknown.get(paneId) ?? Date.now();
      if (Date.now() - since >= (options.ompStartupMs ?? OMP_STARTUP_MS)) { ompUnknown.delete(paneId); return false; }
      ompUnknown.set(paneId, since);
      if (!ompStarts.has(paneId)) ompStarts.set(paneId, { typed: typedCount(paneId), until: since + (options.ompStartupMs ?? OMP_STARTUP_MS) });
      waitForOmp(paneId, null);
      return true;
    }
    if (until === null) {
      if (typedWhileOmpStarted(paneId)) { pending.holdQueued(paneId, TYPED_WHILE_WAITING); return true; }
      forgetOmpStart(paneId);
      return false;
    }
    if (typedWhileOmpStarted(paneId)) { pending.holdQueued(paneId, TYPED_WHILE_WAITING); return true; }
    waitForOmp(paneId, until);
    return true;
  }
  function waitForOmp(paneId: string, until: number | null): void {
    if (ompWaits.has(paneId)) return;
    ompWaits.add(paneId);
    if (until !== null) {
      const start = ompStarts.get(paneId);
      if (start) start.until = until; else ompStarts.set(paneId, { typed: typedCount(paneId), until });
      pending.waitingFor(paneId, "omp_starting");
    }
    const typedMeanwhile = (): boolean => {
      if (!typedSinceStart(paneId)) return false;
      pending.holdQueued(paneId, TYPED_WHILE_WAITING);
      return true;
    };
    void (async () => {
      for (;;) {
        await Bun.sleep(options.ompReportPollMs ?? OMP_REPORT_POLL_MS);
        if (pending.next(paneId) === null) {
          ompUnknown.delete(paneId);
          if (!typedSinceStart(paneId)) forgetOmpStart(paneId);
          return;
        }
        if (typedMeanwhile() || until === null) return;
        if (Date.now() >= until) {
          console.warn(`[omp] ${paneId}: herdr's omp integration reported no session while omp started; sending anyway`);
          return;
        }
        try {
          const pane = await paneGet(paneId);
          if (pendingIdentity(pane).agent !== "omp" || pane.agent_session?.source === "herdr:omp") return;
        } catch (error) {
          if (pendingFault(error, options.herdrFailure).code === "pane_not_found") return;
        }
      }
    })().finally(() => {
      ompWaits.delete(paneId);
      typedMeanwhile();
      pending.waitingFor(paneId, undefined);
      if (pendingDrains.has(paneId)) drainAgain.add(paneId); else drainPending(paneId);
    });
  }
  /**
   * A create request's first message, taken when the request comes: its page is looked up now, and from now on a page
   * that leaves the pane, may no longer type or closes, and a pane whose terminal restarts, get the message listed held
   * (holdRequested, holdPendingPane). Without it the minute a launch may take would go unseen: queueFirstMessage runs after it.
   */
  function askFirstMessage(requester: string | null): FirstMessageAsk {
    const ask: Asked = {
      page: requester === null ? undefined : [...clients].find((client) => client.data.connectionId === requester && present(client)),
      paneId: null, left: false, fault: null, early: new Map(), from: { typed: 0, sent: 0 },
      at: (paneId) => {
        if (ask.paneId !== null) return;
        ask.paneId = paneId;
        ask.from = paneInput(paneId);
        const before = ask.early.get(paneId);
        ask.early.clear();
        if (before?.left) ask.left = true;
        if (before?.fault) ask.fault = before.fault;
      },
      end: () => { asking.delete(ask); },
    };
    asking.add(ask);
    return ask;
  }
  /**
   * A create request's first message for the pane's agent, queued as the request's own send: typed once
   * the agent is ready through `requester`, the id of the page connection that sent the request, while it
   * has the pane attached (drainPending), and listed to every connection attached to the pane. Without a
   * connection of that id it is held from the start. Refused as a submit frame's text would be.
   * `requester` may be the request as askFirstMessage took it: then what happened since the request came counts too.
   */
  async function queueFirstMessage(paneId: string, raw: string, kind: string, requester: string | null | FirstMessageAsk = null, launchedPid: number | null = null, current = captureLifetime?.()): Promise<PendingMessage> {
    const text = pendingText(raw), submittedClaude = localClaude(kind) ? claudeGeneration(paneId) : undefined;
    const ask = typeof requester === "object" && requester !== null ? requester as Asked : askFirstMessage(requester) as Asked;
    ask.at(paneId);
    const page = ask.page;
    const ended = (): void => {
      if (current && !current()) throw new HerdrError("connect_failed", "herdr changed before the first message could be queued");
      if (ask.fault?.code === PANE_GONE) throw new HerdrError(ask.fault.code, ask.fault.message);
    };
    const submitted = submittedPi(paneId);
    const message = await serialize(paneId, async () => {
      ended();
      // bound to the terminal and the kind launched there, and to the process the launch left in front when
      // it runs that kind's program: a replacement of the same kind is not what the message was sent to. Right
      // after a launch herdr may name no agent yet, and what is in front may be a child the agent runs as it
      // starts (Claude Code's git and gh); that binding is completed when herdr names it (learn, bindLaunched)
      const { pane, identity, shellPid, processes, held, recognized } = await currentIdentity(paneId, launchedPid, kind);
      const launchedProcess = launchedPid !== null
        ? { processPid: launchedPid, processBirth: identity.processPid === launchedPid ? identity.processBirth : await processStartedAtAsync(launchedPid) }
        : identity.processPid !== null && identity.processPid !== undefined && identity.processPid !== shellPid
          && runsAgentProgram(processes?.foreground_processes?.find((entry) => entry.pid === identity.processPid) ?? {}, kind)
          ? { processPid: identity.processPid, processBirth: identity.processBirth } : {};
      const sessions = identity.agent === kind
        ? { session: identity.session, codexSelection: identity.codexSelection, claudeSelection: submittedClaude,
          agySelection: identity.agySelection, agyVisit: identity.agyVisit, omoSession: identity.omoSession ?? null,
          ...(identity.omoSessionHeld ? { omoSessionHeld: true } : {}), claudeSession: identity.claudeSession ?? null } : { session: null };
      // hc can still report Codex as idle after the shell returns. Remote process IDs cannot pin a send here.
      const unverifiedLaunch = kind === "codex" && processes?.other_machine ? FIRST_MESSAGE_UNVERIFIED : undefined;
      const target: PendingIdentity = { agent: kind, terminalId: pane.terminal_id, ...sessions, ...launchedProcess, unverifiedLaunch };
      const noPiSession = kind === "pi" && identity.agent === null
        ? PI_SESSION_UNKNOWN : await pinPiSession(submitted, target, identity.agent === kind && recognized, processes);
      const noOmoSession = identity.agent === kind ? omoUnpinnedFault(target) : undefined;
      // After the last await, a pane that ended has nothing left to discard this message later.
      ended();
      if (unverifiedLaunch) ask.fault ??= unverifiedLaunch;
      const attended = page !== undefined && present(page) && !ask.left;
      const item = pending.enqueue(FIRST_MESSAGE_OWNER, paneId, nextFirstRequestId--, text, null,
        target, false, false, attended ? ask.fault ?? noPiSession ?? noOmoSession : FIRST_MESSAGE_UNATTENDED);
      launchBound.add(item);
      if (kind === "omp" && !ompStarts.has(paneId)) ompStarts.set(paneId, { typed: typedCount(paneId), until: Date.now() + (options.ompStartupMs ?? OMP_STARTUP_MS) });
      claudeStart.begin(item, ask.from);
      const lost = learn(item, identity, shellPid, processes, held);
      // asked again: the first listing above is a send, and a page whose socket it closes has left by now
      if (attended && present(page) && !ask.left) {
        requesters.set(item, page);
        requested.set(page, (requested.get(page) ?? new Set()).add(item));
      } else if (attended) pending.holdItem(item, FIRST_MESSAGE_UNATTENDED);
      if (!lost) await claudeStart.bind(item, identity, processes);
      return item.message;
    }).finally(() => ask.end());
    const queued = pending.get(FIRST_MESSAGE_OWNER, paneId, message.id);
    if (queued) claudeStart.watch(queued);
    drainPending(paneId);
    return { ...message };
  }
  function canMonitorAccess({ data }: Client): boolean {
    if (data.managedReceipts) return false;
    return devices !== undefined || (!data.deviceId && !data.open);
  }
  function watchGrant(client: Client, revoke: () => void): () => void {
    const device = client.data.deviceId ? devices?.onRevoke(client.data.deviceId, revoke) : undefined;
    const gate = client.data.open ? devices?.endWithGate(revoke) : undefined;
    const lock = client.data.untilLock?.(revoke);
    return () => { device?.(); gate?.(); lock?.(); };
  }
  function continueQueued(client: Client, item: PendingItem): boolean {
    const { lease, paneId, message } = item;
    if (stopped || !lease || pending.resending(message.id)) return false;
    if ("row" in lease) return grants.has(message.id);
    if ("sender" in lease || !lease.accepted || !canMonitorAccess(client)) return false;
    try { authorizeAttachment(client, paneId, lease); } catch { return false; }
    // A native terminal can resize the pane after the browser disconnects.
    const grant: PendingLease = { row: item, source: client, current: lease.current, receiptKey: lease.receiptKey,
      cols: () => undefined, size: lease.size };
    item.lease = grant;
    item.identity.requireProgram = true;
    const release = watchGrant(client, () => {
      if (item.lease !== grant) return;
      releaseGrant(message.id);
      pending.holdItem(item, GRANT_LOST);
    });
    if (message.state !== "queued") { release(); return false; }
    grants.set(message.id, release);
    return true;
  }
  function resumeQueued(client: Client, paneId: string): void {
    const key = resumeKey(client, paneId);
    if (!key || !grants.size || !present(client)) return;
    try {
      authorizeSocket(client);
      if (!sight(client, paneId).facts().origin) return;
    } catch { return; }
    pending.resume(client, paneId, ({ lease, message }) => grants.has(message.id) && lease?.receiptKey === key);
  }
  function closeConnection(client: Client): void {
    let resumable = true;
    try { authorizeSocket(client); } catch { resumable = false; }
    if (!resumable) {
      // only its held receipts go: the keys stay, so a send still on its way when the connection closed leaves its
      // sent or discarded receipt as before (replayed only to a connection that may resume, resumePi)
      const keys = receiptKeys.get(client);
      if (keys) for (const id of keys.keys()) {
        const at = completed.findIndex((entry) => entry.id === id && entry.outcome === "held");
        if (at >= 0) completed.splice(at, 1);
      }
    }
    const kept = new Set<string>();
    pending.close(client, (item) => {
      if (!resumable || !continueQueued(client, item)) return false;
      kept.add(item.paneId);
      return true;
    });
    pendingAuthorities.delete(client);
    for (const paneId of kept) {
      for (const successor of clients) if (successor !== client) resumeQueued(successor, paneId);
    }
    holdRequested(client);
    requested.delete(client);
    for (const [paneId, items] of piTyped) {
      const drop = (item: PiTypedReceipt): boolean => item.owner === client && (!resumable || !item.resumeKey);
      for (const item of items) if (drop(item)) releasePiSlot(item);
      const retained = items.filter((item) => !drop(item));
      if (retained.length > 0) piTyped.set(paneId, retained); else piTyped.delete(paneId);
      if (!retained.some((item) => item.message.error?.code === "pi_transcript_pending")) piConsumed.delete(paneId);
      // Reload can attach its successor before the old socket's close reaches us.
      // Rebind presentation only; never call drainPending or recover an input lease.
      for (const successor of clients) if (successor !== client && livePiOwner(successor) && successor.data.attached.has(paneId)) {
        if (resumePi(successor, paneId, client)) {
          publishPi(paneId);
          void reconcilePiDeliveries(paneId);
        }
      }
    }
    prunePi();
  }
  function resumePi(client: Client, paneId: string, closing?: Client): boolean {
    let rebound = false;
    const key = resumeKey(client, paneId);
    if (key && connectionOf(client).mode !== "observe") {
      try {
        authorizeSocket(client);
        for (const item of piTyped.get(paneId) ?? []) {
          if (item.resumeKey !== key || livePiOwner(item.owner) && item.owner !== closing) continue;
          if (piSlots.has(item)) {
            if (!piCapacity.retain(client)) continue;
            piCapacity.remove(item.owner);
          }
          item.owner = client;
          rebound = true;
        }
        const mine = completed.filter((item) => item.paneId === paneId && item.key === key);
        const removed = [
          ...piCompleted.filter((item) => item.paneId === paneId && item.key === key).map(({ id }) => ({ id, outcome: "consumed" as const })),
          ...mine.flatMap(({ id, outcome }) => outcome === "sent" || outcome === "discarded" || outcome === "consumed" ? [{ id, outcome, resumed: true as const }] : []),
        ];
        const held = mine.filter(({ outcome }) => outcome === "held");
        if (removed.length || held.length) send(client, { type: "pending-messages", pane_id: paneId, messages: [], ...(removed.length ? { removed } : {}), ...(held.length ? heldPart(held) : {}) });
      } catch { /* failed authorization cannot resume even presentation */ }
    }
    return rebound;
  }
  function heldPart(entries: ReadonlyArray<{ id: string; at: number }>): { held: string[]; held_ms: Record<string, number>; held_until: Record<string, number>; server_time: number } {
    const now = Date.now(), left = (at: number): number => Math.max(0, at + PI_RESUME_MS - elapsed());
    return { held: entries.map(({ id }) => id), held_ms: Object.fromEntries(entries.map(({ id, at }) => [id, left(at)])),
      held_until: Object.fromEntries(entries.map(({ id, at }) => [id, now + left(at)])), server_time: now };
  }
  function pushResumed(owner: Client, paneId: string, kept: string, part: { removed: PendingRemoval[] } | ReturnType<typeof heldPart>): void {
    for (const successor of clients) {
      if (successor === owner || !livePiOwner(successor) || !successor.data.attached.has(paneId)
        || resumeKey(successor, paneId) !== kept || connectionOf(successor).mode === "observe") continue;
      try {
        authorizeSocket(successor);
        send(successor, { type: "pending-messages", pane_id: paneId, messages: [], ...part });
      } catch { /* failed authorization cannot resume even presentation */ }
    }
  }
  /**
   * Only an exact outcome is kept (never a dismissed
   * uncertain copy), bound to the device and browser that sent it, and it is presentation only: nothing is typed.
   */
  function keepReceipts(owner: Client, paneId: string, messages: PendingMessage[], removed: readonly PendingRemoval[] | undefined): void {
    let resumable = true;
    try { authorizeSocket(owner); } catch { resumable = false; }
    const key = resumable ? resumeKey(owner, paneId) : undefined;
    const keys = receiptKeys.get(owner) ?? new Map<string, string>();
    if (key) for (const message of messages) if (!keys.has(message.id)) {
      const lease = pending.get(owner, paneId, message.id)?.lease;
      const original = lease ? lease.receiptKey : key;
      if (original) keys.set(message.id, original);
    }
    for (const message of messages) {
      const kept = resumable ? keys.get(message.id) : undefined;
      if (!kept) continue;
      const existing = completed.findIndex((entry) => entry.id === message.id && entry.outcome !== "sending");
      if (message.state !== "held") {
        if (existing >= 0 && completed[existing]!.outcome === "held") completed.splice(existing, 1);
        continue;
      }
      if (existing >= 0 && completed[existing]!.outcome === "held" && completed[existing]!.paneId === paneId) continue;
      // only once its connection is gone: while it lives, it alone may send the held copy, and another
      // tab told it is held could offer it again after that send's outcome became uncertain
      if (livePiOwner(owner)) continue;
      const ended = endedPanes.get(paneId);
      if (ended !== undefined && Date.parse(message.created_at) <= ended) continue;
      if (existing >= 0) completed.splice(existing, 1);
      const at = elapsed();
      completed.push({ paneId, key: kept, id: message.id, outcome: "held", at, agySelection: pending.resendAgySelection(message.id), pi: pending.resendPi(message.id), codexChat: pending.resendCodexChat(message.id) });
      pushResumed(owner, paneId, kept, heldPart([{ id: message.id, at }]));
    }
    for (const item of removed ?? []) {
      const kept = keys.get(item.id);
      keys.delete(item.id);
      const existing = completed.findIndex((entry) => entry.id === item.id && entry.outcome !== "sending");
      if (existing >= 0 && (item.outcome !== "dismissed" || completed[existing]!.outcome === "held")) completed.splice(existing, 1);
      if (!kept || (item.outcome !== "sent" && item.outcome !== "discarded" && item.outcome !== "consumed")) continue;
      completed.push({ paneId, key: kept, id: item.id, outcome: item.outcome, at: elapsed() });
      pushResumed(owner, paneId, kept, { removed: [{ id: item.id, outcome: item.outcome, resumed: true }] });
    }
    if (keys.size) receiptKeys.set(owner, keys); else receiptKeys.delete(owner);
    prunePi();
  }
  function attached(client: Client, paneId: string): void {
    prunePi();
    resumeQueued(client, paneId);
    resumePi(client, paneId);
    const messages = [...pending.list(FIRST_MESSAGE_OWNER, paneId), ...piMessages(paneId, client)];
    const removed = firstReceipts.get(paneId) ?? [];
    if ((messages.length > 0 || removed.length > 0) && connectionOf(client).mode !== "observe") {
      send(client, { type: "pending-messages", pane_id: paneId, messages, ...(removed.length > 0 ? { removed } : {}) });
    }
    drainPending(paneId);
    if (piTyped.has(paneId)) void reconcilePiDeliveries(paneId);
    void reconcileCodexDeliveries(paneId);
    void reconcileAgyDeliveries(paneId);
  }
  function replayPendingOutcome(owner: Client, paneId: string, id: string): boolean {
    const outcome = pending.outcome(owner, paneId, id) ?? pending.outcome(FIRST_MESSAGE_OWNER, paneId, id);
    if (!outcome) return false;
    send(owner, { type: "pending-messages", pane_id: paneId, messages: pending.list(owner, paneId), removed: [{ id, outcome }] });
    return true;
  }

  const captureTarget = (paneId: string, typed: boolean, withPi = !typed) => captureSubmittedTarget(paneId, typed, (id) => omo.sessionOf(id), withPi);
  const pendingFrames = createPendingFrames({ messageWriter, captureTarget, options, clients, attachments, serialize, laneBusy, authorizeSocket, submitText, queueHeld, cardWaiting, SUBMIT_DEADLINE_MS, commands, PI_RESUME_LIMIT, pending, hasGrant: id => grants.has(id), elapsed, resumeKey, PI_RESUME_MS, completed, submitting, requestBook, requestFingerprint, pendingLease, pendingContext, pinPiSession, omoUnpinnedFault, typedWhileOmpStarted, dispatchPendingText, authorizePending, replayPendingOutcome, draftConfirmations, drainPending, askFirstMessage, pendingRequests, ompWaits, ompStarts, linesTyped, currentIdentity, behindCodexTurn, pushResumed, prunePi, withdrawn, piTyped, discardPiReceipt, bindLaunched, dispatchPending, takenWithPane, FIRST_MESSAGE_OWNER, isClient, agentRuns, TYPED_WHILE_WAITING, LAUNCH_GONE });

  return { pending, holdPending, holdPendingPane, movePendingPane, drainPending, pendingFrames, queueFirstMessage, askFirstMessage, attached, resumeQueued, closeConnection, stopPending, reconcilePiDeliveries, reconcileCodexDeliveries, reconcileAgyDeliveries };
}
