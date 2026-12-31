import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { agentSessionKey, OVIS_CLAUDE_SOURCE, OVIS_CODEX_SOURCE, sessionBinding } from "../../../packages/protocol/live-session.ts";
import { agySelectionToSend } from "./agy-redraw.ts";
import { withoutTrailingBreaks } from "../../../packages/protocol/launch-rules.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { CODEX_BUSY_MESSAGE, CODEX_TARGET_REFUSALS, codexTerminalRefusal } from "../../../packages/protocol/submit.ts";
import { AGENT_INPUT_DRAFT_MESSAGE, FALLBACK_ENTER_WITHHELD_MESSAGE, GROK_SEND_UNCONFIRMED_MESSAGE, NO_AGENT_MESSAGE, submitNotTyped, WITHHELD_CHANGED_MESSAGE, WITHHELD_WORKING_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { withCheck } from "../herdr/channel.ts";
import { HerdrError, paneProcessInfo, paneRead, paneScrollInfo, type ProcessInfo, faultOf, type HerdrFailureView } from "../herdr/client.ts";
import { claudeGeneration, claudeWriteTarget, localClaude, selectedPane as paneGet } from "../agents/claude/claude-selection.ts";
import { ovisWriter, type Writer, admitted, inputController, inputLedger } from "../terminal/input-ledger.ts";
import { paneSize, PasteWatch } from "./paste-watch.ts";
import { mirrorInput } from "../terminal/mirror-input.ts";
import { closeMention, type HarnessTask } from "../agents/common/command-driver.ts";
import { servedSelection, servesCommands } from "../approvals/codex.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { codexResumeHint } from "../agents/codex/codex-resume-hint.ts";
import { codexMessageSelection, confirmCodexMessage } from "../agents/codex/codex-send.ts";
import { selectionCurrent } from "../panes/selection-current.ts";
import { resolveAgent, typingRoots } from "../agents/common/pane-context.ts";
import { paneAgentOf } from "../panes/pane-agent.ts";
import { paneProcessRoots } from "../panes/transcript-paths.ts";
import type { CommandSend } from "../panes/outcome.ts";
import { commandDataRoute, sendCommandAsData } from "../panes/command-data-send.ts";
import { processStartedAt } from "../platform/process-start.ts";
import { isOmpProcess, ompLoadsIntegration } from "../agents/omp/omp.ts";
import { isOmoProcess, omoHoldsNow } from "../agents/omo/omo.ts";
import { OMO_PANE_LABELS, otherAgentProgram, otherReaderBeside } from "./omo-target.ts";
import { processEnviron } from "../platform/process-env.ts";
import { CLAUDE_CLEAR_INPUT_KEYS, claudeClearableDraft, claudeInputDraft, claudeInputEmpty, claudeSendAnywayBox } from "../agents/claude/claude-input.ts";
import { hermesInputDraft } from "../agents/hermes/hermes-input.ts";
import { bindCommandProcess, noteCommandEvidence, noteSubmitted, prepareCommandSend } from "../panes/command-sends.ts";
import { codexQuestionsCollapsed } from "../panes/prompt-read.ts";
import { agentPickerWaits, SCREEN_READ_AGENTS } from "../dialogs/registry.ts";
import { codexOwnScreenOpen, CODEX_OWN_SCREEN_MESSAGE } from "../dialogs/codex.ts";
import { codexChatOn, codexChatShown } from "../panes/codex-chat-shown.ts";
import { type PendingIdentity, PendingInputError } from "../panes/pending-input.ts";
import { startOpenCodeWatch, openCodeSkillsToType, skillsNotAttached } from "../panes/opencode-native.ts";
import { herdrSkillAttachIo, type SkillAttachIo, typeWithSkills } from "../agents/opencode/opencode-skill-attach.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { type GrokBeforeSend, grokEcho, grokQueue, sendGrokQueuedNow } from "./grok-queue.ts";
import { ClaudeBoxMovedError, claudeBoxReads, claudeInputFault, claudeInputLook, claudeInputReady, claudeNotReady, claudeRefusalMessage, CLEAR_BLOCKED_MESSAGE, freeClaudeBox, InputDraftError, keyRefused, refuseClearOverCard } from "./claude-live-box.ts";
import type { ClaudeInput } from "./claude-box.ts";
import { claudeCheckSays, type ClaudeInputLook, ClaudeRedraw } from "./claude-redraw.ts";
import { maskedPromptAtAnyWidth } from "./masked-prompt.ts";
import { keyedLine, TYPED_LINE_MAX } from "./keyed-line.ts";
import { otherChatFault, withFinalConfirm } from "./target-guard.ts";
import { drawsColour, inputRowState, POWERLINE_WORKING_RULE, readsTypedDraft, screenFromAnsi, typedDraft } from "../../../packages/protocol/input-row.ts";
import { openCodeEditor } from "../../../packages/protocol/opencode-input.ts";

const HERMES_INPUT_DRAFT_MESSAGE = "Hermes' input in the terminal is not empty (a draft, or an input that could not be read); send or clear it there, then send this message";

/**
 * Claude Code's box took the paste but Ovis withheld Enter (FALLBACK_ENTER_WITHHELD_MESSAGE): `pasted` is the text as it
 * went into the box, and `identity` the Claude it went to, which Send it and Take it back must find again.
 */
export class WithheldEnterError extends HerdrError {
  constructor(readonly identity: PendingIdentity, readonly pasted: string) {
    super("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
  }
}

/** A cancelled Enter names the last check as in claudePasteDrawn. Other write errors say nothing about the box. */
export function withheldEnter(identity: PendingIdentity | null | undefined, pasted: string, look: ClaudeInputLook | "target", error: unknown): HerdrError {
  const partial = identity ? new WithheldEnterError(identity, pasted) : new HerdrError("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
  const check = error instanceof HerdrError && error.code === "cancelled" ? (look === "ready" ? "target" : look) : "write";
  return withCheck(partial, `claude-enter-${check}`);
}

/** What a withheld message's Send it or Take it back acts on: the WithheldEnterError it answers. */
export type WithheldAction = { action: "send" | "take_back"; identity: PendingIdentity; pasted: string };

const PROMPT_REFUSED = new Set(["agent_not_found", "agent_not_ready", "agent_blocked"]);
/** A reply from herdr refusing the first input, not a missing reply or a refusal after a paste. */
export const refusedFirstWrite = (error: unknown): boolean => error instanceof HerdrError && error.fromReply
  && (error.code === "agent_not_found" || submitNotTyped(error.code));

export const modelSwitchText = (agent: string | null, text: string): string =>
  agentDriver(agent).rewriteCommand?.(text) ?? text;

/**
 * Claude Code reads `\` + Enter as a new line, so the Enter after a message whose last character is a
 * backslash adds a line instead of sending: the message stays in the input box (Claude Code 2.1.312,
 * #2277). Pi's editor does the same (pi-tui 1.5.2). A space after it lets the Enter send, and both
 * record the message without the space.
 * A framed payload gets the space inside its closing paste marker.
 * A chat or queued message gets it; the terminal's input line types `\` + Enter as the keyboard does.
 */
export const closeBackslash = (agent: string | null, text: string): string =>
  agentDriver(agent).backslashContinuesLine ? text.replace(/\\(\u001b\[201~)?$/, "\\ $1") : text;

const PASTE_OPEN = "\u001b[200~";
/** A chat or queued message, or a task, as it is typed: one that begins with "!", or another sign that has the agent run it, is words and no command, or refused where nobody knows how. `runs`: the agent that takes it, where the pane's label is another one's. In a framed payload it stands behind the opening paste marker. */
export function messageForBox(agent: string | null, text: string, runs = agent): string {
  const closed = closeBackslash(agent, text), open = closed.startsWith(PASTE_OPEN) ? PASTE_OPEN : "", words = closed.slice(open.length).trimStart(), { bangAsWords: before, signs = /^!/ } = agentDriver(runs);
  if (!signs.test(words)) return closed;
  if (before === undefined) throw new HerdrError("invalid_submit_text", "Not sent: a message that begins with \"!\" may be run as a command here. Put a word before it.");
  return before === "" ? closed : open + before + words;
}

/** The agent that would run a message which begins with "!": herdr labels an OmO `claude` while that asks Claude. null where one may be there and nothing tells. */
export async function runsBang(paneId: string, agent: string | null, text: string, roots?: Awaited<ReturnType<typeof paneProcessRoots>> | null): Promise<string | null> {
  const { ownsTerminal } = agentDriver(agent);
  if (!ownsTerminal || !text.trimStart().startsWith("!")) return agent;
  const { omo, processes } = roots ?? await paneProcessRoots(paneId, agent), own = processes?.foreground_process_group_id;
  // its own record tells of an OmO that goes by another name
  if (omo?.held) return "omo";
  // the one that has the terminal first
  const programs = [...processes?.foreground_processes ?? []].sort((a, b) => Number(b.pid === own) - Number(a.pid === own)).map(({ argv, argv0, name }) => argv?.length ? argv : [argv0 ?? name ?? ""]);
  const front = programs.find((argv) => isOmoProcess(argv) || ownsTerminal(argv));
  return !front ? null : isOmoProcess(front) ? "omo" : agent;
}

/** How long after its process starts an omp that has not reported is waited for: from cold it takes up to about 20 s. */
export const OMP_STARTUP_MS = 30_000;

export const OMP_REPORT_POLL_MS = 250;

/**
 * The longest the Pi guard waits for its fresh look at an OmO (omoHoldsNow) before it refuses as for a Pi. Windows' process
 * table takes milliseconds natively and about 1.3 s through PowerShell (#5555); a host slower than this gets no paste.
 */
export const OMO_EVIDENCE_MS = 3_000;

/**
 * omp (18.12.3) draws its input box before it takes an Enter: it connects its submit handler only once
 * its slash commands are loaded, so a message agent.prompt sends meanwhile stays typed in the box and
 * never runs. herdr's omp integration reports the session from omp's `session_start`, which omp emits
 * only after connecting that handler, so while an omp that started moments ago has not reported, the
 * send waits for the report (at most OMP_STARTUP_MS after the process started) and then sends once:
 * nothing is pressed after a send.
 */
export async function untilOmpReported(paneId: string, pane: HerdrPane, inTime: () => void, options: { ompReportPollMs?: number; ompStartupMs?: number },
  { strict = false, waiting }: { strict?: boolean; waiting?: () => void } = {}): Promise<HerdrPane> {
  const pollMs = options.ompReportPollMs ?? OMP_REPORT_POLL_MS, startupMs = options.ompStartupMs ?? OMP_STARTUP_MS;
  if (pane.agent_session?.source === "herdr:omp") return pane;
  const starting = await startingOmp(paneId, pane, startupMs, strict);
  inTime();
  if (starting === null) return pane;
  waiting?.();
  let reported = false;
  while (Date.now() < starting.until) {
    await Bun.sleep(pollMs);
    inTime();
    pane = await paneGet(paneId);
    // an omp that quit while it started leaves its shell: the message was for omp, so it is not typed there
    if (resolveAgent(pane).agent !== "omp") throw withCheck(new HerdrError("pending_target_changed", "The omp this message waited for stopped while it started; nothing was sent"), "omp-stopped-while-starting");
    if (pane.agent_session?.source === "herdr:omp") { reported = true; break; }
  }
  // reported or out of time, a pane restarted into another omp meanwhile is not the one the message waited for
  // (a lookup that finds no omp proves nothing: the look above already found the pane's agent still omp)
  const now = (await ompProcess(paneId).catch(() => null))?.pid ?? null;
  if (now !== null && now !== starting.pid) throw withCheck(new HerdrError("pending_target_changed", "The omp this message waited for was replaced while it started; nothing was sent"), "omp-replaced-while-starting");
  if (!reported) console.warn(`[omp] ${paneId}: herdr's omp integration reported no session within ${startupMs / 1000} s of omp starting; sending anyway`);
  return pane;
}

/**
 * A look at its process that herdr does not answer says nothing either way. The immediate send takes it for
 * no omp starting and sends, as it always did; `strict` (the queue) fails on it: not known is not ready, and
 * a message typed into an omp that does not take input yet is one its row says was sent.
 */
async function startingOmp(paneId: string, pane: HerdrPane, startupMs: number, strict: boolean): Promise<{ pid: number; until: number } | null> {
  if (pane.agent_session?.source === "herdr:omp") return null;
  const omp = await ompProcess(paneId).catch((error: unknown) => { if (strict) throw error; return null; });
  const started = omp?.integrated ? processStartedAt(omp.pid) : null;
  return omp === null || started === null || Date.now() >= started + startupMs ? null : { pid: omp.pid, until: started + startupMs };
}

export async function ompStartingUntil(paneId: string, pane: HerdrPane, options: { ompStartupMs?: number }): Promise<number | null> {
  return (await startingOmp(paneId, pane, options.ompStartupMs ?? OMP_STARTUP_MS, true))?.until ?? null;
}

async function ompProcess(paneId: string): Promise<{ pid: number; integrated: boolean } | null> {
  const info = await paneProcessInfo(paneId);
  for (const candidate of info?.foreground_processes ?? []) {
    const argv = Array.isArray(candidate.argv) ? candidate.argv.map(String) : [];
    if (typeof candidate.pid !== "number" || !isOmpProcess(argv)) continue;
    const environ = processEnviron(candidate.pid);
    const home = environ?.find((word) => word.startsWith("HOME="))?.slice(5) || userHome();
    return { pid: candidate.pid, integrated: ompLoadsIntegration(argv, environ, home, candidate.cwd ?? null) };
  }
  return null;
}

export async function blockedOnlyByCodexQueue(paneId: string): Promise<boolean> {
  const codex = async (): Promise<boolean> => paneIs(await paneGet(paneId).catch((error: unknown) => {
    if (error instanceof HerdrError && error.code === "pane_not_found") return undefined;
    throw error;
  }), "codex");
  if (!(await codex())) return false;
  // A collapsed queue in scrollback must not bypass an approval on the live screen.
  if (!codexQuestionsCollapsed((await paneRead({ paneId, source: "detection", format: "text" })).text)) return false;
  // the screen was Codex's only if Codex still runs once it is read: one that exited meanwhile left a shell to type into
  return await codex();
}

async function paneIs(pane: HerdrPane | undefined, kind: string): Promise<boolean> {
  return await paneRootsAs(pane, kind) !== null;
}

async function paneRootsAs(pane: HerdrPane | undefined, kind: string): Promise<Awaited<ReturnType<typeof paneProcessRoots>> | null> {
  if (!pane || resolveAgent(pane).agent !== kind) return null;
  const roots = await paneProcessRoots(pane.pane_id, kind);
  return resolveAgent(pane, typingRoots(roots)).agent === kind ? roots : null;
}

export function pendingIdentity(pane: HerdrPane): PendingIdentity {
  const agent = resolveAgent(pane).agent;
  const codexSelection = agent === "codex" ? codexMessageSelection(pane) : undefined;
  return {
    agent, terminalId: pane.terminal_id,
    session: agentSessionKey(pane.agent_session),
    codexSelection,
    // Ovis's own server names the main conversation, whichever the terminal has in front
    codexChat: codexSelection ? "main" : codexChatOn(codexChatShown(pane.pane_id), pane.terminal_id),
    codexReport: agent === "codex" ? codexResumeHint(pane.pane_id, pane.terminal_id) ?? undefined : undefined,
    claudeSelection: pane.agent_session?.source === OVIS_CLAUDE_SOURCE ? pane.agent_session.selection : undefined,
  };
}

export const pendingText = (text: string): string => {
  const written = withoutTrailingBreaks(text);
  const normalized = written.length > 2 * 20_000 ? written : written.replace(/\r\n?/g, "\n");
  if (normalized.length > 20_000 || !normalized.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(normalized)) {
    throw new HerdrError("invalid_submit_text", "A pending chat message must be nonempty text, at most 20000 characters, without terminal control characters");
  }
  return normalized;
};

const MAX_CHAT_SUBMIT_CHARS = 20_000;
const MAX_TYPED_SUBMIT_CHARS = 32_768;

/**
 * `text` is the message as written: trailing newlines dropped, CRLF and a lone CR read as LF, and no terminal
 * control character but tab and newline, so it holds no paste marker. `payload` must be that text with each LF a CR, bare or inside exactly one bracketed-paste pair:
 * a payload that ends its own paste early, or carries bytes its text does not, would run what follows as
 * commands.
 */
export function submitFraming(text: string, payload: string, typed: boolean): { text: string; payload: string } {
  const written = withoutTrailingBreaks(text);
  const limit = typed ? MAX_TYPED_SUBMIT_CHARS : MAX_CHAT_SUBMIT_CHARS;
  const refusal = (): HerdrError => new HerdrError("invalid_submit_text", `A message must be at most ${limit} characters, without terminal control characters or paste markers, and sent as the composer shapes it; nothing was typed`);
  if (written.length > 2 * limit) throw refusal();
  const message = written.replace(/\r\n?/g, "\n");
  const body = message.replace(/\n/g, "\r");
  if (message.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(message)
    || (payload !== body && payload !== `\u001b[200~${body}\u001b[201~`)) throw refusal();
  return { text: message, payload };
}

export const pendingFault = (error: unknown, view: HerdrFailureView | undefined): { code: string; message: string; check?: string } => {
  const fault: { code: string; message: string; check?: string } = error instanceof PendingInputError
    ? { code: error.code, message: error.message } : faultOf(error, "submit_failed", view);
  const check = error instanceof HerdrError ? error.check : undefined;
  if (check !== undefined) fault.check = check;
  return fault;
};

export async function freeHermesInput(paneId: string, identity?: PendingIdentity): Promise<string> {
  // Match the ANSI viewport: herdr's detection view may include older scrollback.
  const before = (await paneRead({ paneId, source: "visible", format: "text" })).text;
  const scrollBefore = await paneScrollInfo(paneId);
  const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  const confirmed = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  const scrollAfter = await paneScrollInfo(paneId);
  const live = (await paneRead({ paneId, source: "visible", format: "text" })).text;
  const atBottom = scrollBefore === null && scrollAfter === null
    || scrollBefore?.offset_from_bottom === 0 && scrollAfter?.offset_from_bottom === 0;
  if (!atBottom || hermesInputDraft(before, colors, confirmed, live)) {
    throw new InputDraftError(null, identity, null, HERMES_INPUT_DRAFT_MESSAGE);
  }
  return live;
}

function checkOpenCodeDraft(live: string, identity?: PendingIdentity): void {
  if (openCodeEditor(screenText(live).split("\n"))?.state === "draft") {
    throw new InputDraftError(null, identity, null, AGENT_INPUT_DRAFT_MESSAGE);
  }
}

/**
 * Any other agent's input box whose recorded shape reports typed text (packages/protocol/input-row.ts typedDraft), refused
 * with input_draft only when it shows text a person typed: the paste would join it and the Enter send both
 * (#3627). Unlike Claude's and Hermes' checks, a box this read cannot make out is sent to as before, so a
 * misreading never refuses every send to an agent. Claude and Hermes keep their own checks.
 *
 * herdr gives colours for the viewport alone, which any client may have scrolled into the history, so the
 * viewport is read first and the live screen last: the colours count only when their text is the live
 * screen's. OpenCode's framed editor also identifies text on the live screen
 * without colour, even during a repaint or when the viewport is scrolled up.
 * A native Codex queue shortcut needs a confirmed empty editor. A dim placeholder and the shortcuts
 * footer can be read together only on a viewport that matches the live screen.
 * Text typed after the live read joins the message. herdr cannot compare and write in one step.
 */
export async function freeAgentInput(paneId: string, agent: string | null, identity?: PendingIdentity, codexScreens?: "submit" | "queue"): Promise<void> {
  if (!readsTypedDraft(agent)) return;
  for (let round = 0; round < AGENT_BOX_READS; round++) {
    const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
    const live = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (codexScreens && codexOwnScreenOpen(live)) throw new HerdrError("agent_blocked", CODEX_OWN_SCREEN_MESSAGE);
    // the keys go to the chat in front, which is not the one the message was written in once ctrl+/ was pressed there
    const other = identity && otherChatFault({ agent, codexChat: identity.codexChat }, live);
    if (other) throw other;
    if (agent === "opencode") checkOpenCodeDraft(live, identity);
    if (codexScreens !== "queue" && !drawsColour(colors)) return;
    if (!showsLive(colors, live)) continue;
    const screen = screenFromAnsi(colors);
    if (codexScreens === "queue" && inputRowState("codex", screen) !== "ready") {
      throw new InputDraftError(null, identity, null, AGENT_INPUT_DRAFT_MESSAGE);
    }
    const typing = agent === "pi" && inputRowState("omo", screen) !== "gone" ? "omo" : agent;
    if (typedDraft(typing, screen)) throw new InputDraftError(null, identity, null, AGENT_INPUT_DRAFT_MESSAGE);
    return;
  }
  if (codexScreens === "queue") throw new InputDraftError(null, identity, null, AGENT_INPUT_DRAFT_MESSAGE);
}

const AGENT_BOX_READS = 3;

/**
 * Whether the viewport's read shows the live screen: its rows are the live screen's last ones. herdr's live read can
 * hold a row more at its top than the viewport, never other rows at the bottom.
 */
export function showsLive(colors: string, live: string): boolean {
  const shown = spinnerless(screenText(colors)).split("\n"), current = spinnerless(screenText(live)).split("\n");
  return shown.length <= current.length && shown.length >= current.length - 2 && current.slice(current.length - shown.length).join("\n") === shown.join("\n");
}

const screenText = (text: string): string => Bun.stripANSI(text).split(/\r?\n/).map((line) => line.trimEnd()).join("\n").trimEnd();
/** pi-powerline-footer's working border (packages/protocol/input-row.ts POWERLINE_WORKING_RULE) is the same screen whichever frame its
    braille spinner shows. Every other row is compared as drawn, the box's own and plain pi's border included: no box is read under that one */
const spinnerless = (text: string): string => text.split("\n")
  .map((row) => POWERLINE_WORKING_RULE.test(row) ? row.replace(/^( ── )[\u2801-\u28ff]/, "$1\u2800") : row).join("\n");

/**
 * herdr reports Codex at rest
 * with one of its own screens up (a list such as `/model` or `/permissions`, `/rename`'s field, the `/diff` pager:
 * dialogs/codex.ts codexOwnScreenOpen), so agent.prompt would paste the message there and its Enter would take the
 * row under the cursor.
 * herdr cannot compare and write in one step: a screen that opens during this read's
 * answer or herdr's write is not seen.
 */
export async function freeCodexInput(paneId: string): Promise<void> {
  if (codexOwnScreenOpen((await paneRead({ paneId, source: "detection", format: "text" })).text)) {
    throw new HerdrError("agent_blocked", CODEX_OWN_SCREEN_MESSAGE);
  }
}

export const AGENT_PICKER_MESSAGE = "The agent is waiting for an answer to its own menu; answer the card above, then send";

/**
 * herdr reports an agent no reader knows at rest under a picker of its own (a folder trust at start), so agent.prompt would paste
 * the message there and its Enter would pick the row under the cursor ("Yes, trust"), losing the message.
 */
async function freeAgentPicker(paneId: string, agent: string): Promise<void> {
  const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
  if (agentPickerWaits(agent, screen)) {
    throw new HerdrError("agent_blocked", AGENT_PICKER_MESSAGE);
  }
}

interface Submission {
  /** Only the host's own delegation connection sends task text, never a Chat command. */
  delegated?: boolean;
  /** The pending router sends Pi through the branch-bound writer. It cannot use this generic fallback. */
  nonPiOnly?: boolean;
  /**
   * What the pending router verified this send for. herdr labels an idle OmO `pi`, and on Windows no held OmO process is
   * found in front to say otherwise (#7039): the same terminal as an OmO is that OmO, not a Pi, while a fresh look at the
   * pane's processes finds an omo there holding the session the send was verified for (omoHoldsNow).
   */
  verified?: Pick<PendingIdentity, "agent" | "terminalId" | "omoSession" | "codexChat"> | undefined;
  clearDraft?: string | undefined;
  confirmation?: { draft: string | null; identity: PendingIdentity; box?: string | null } | undefined;
  sendAnyway?: boolean;
  agentOnly?: boolean;
  sendNow?: boolean;
  afterWriteFailure?: (() => void) | undefined;
  writer?: Writer;
  expectedTarget?: string | undefined;
  agySelection?: string | undefined;
  /** True when the caller already verified arrival-time Agy ownership and must not re-learn a new lock (#6651). */
  agyBound?: boolean | undefined;
  submittedClaude?: string | undefined;
  withheld?: WithheldAction | undefined;
  /**
   * The agent takes typed text as keys (keyed-paste.ts), and the caller has the way to type it: what the agent's own server
   * does not take is answered `untyped`, with nothing written.
   */
  keyed?: boolean | undefined;
}

export function createSubmitText({ currentLifetime, options, lastTyped, attachments, terminalAttach, SUBMIT_DEADLINE_MS, TYPED_SETTLE_MS, DRAFT_CLEAR_WAIT_MS, DRAFT_CLEAR_POLL_MS, SUBMIT_DELAY_MS }: {
  currentLifetime?: () => string | undefined;
  options: { submitDeadlineMs?: number; submitDelayMs?: number; submitWait?: ((ms: number) => Promise<void>) | undefined; ompReportPollMs?: number; ompStartupMs?: number; omoEvidenceMs?: number; openCodeStateDir?: string };
  lastTyped: Map<string, number>;
  attachments: ReadonlyMap<string, { cols: number; rows: number }>;
  terminalAttach: () => Promise<boolean>;
  SUBMIT_DEADLINE_MS: number;
  TYPED_SETTLE_MS: number;
  DRAFT_CLEAR_WAIT_MS: number;
  DRAFT_CLEAR_POLL_MS: number;
  SUBMIT_DELAY_MS: number;
}) {
  async function settlePaste<T>(delivery: Promise<T>): Promise<T> {
    const result = await delivery;
    const gap = options.submitDelayMs ?? SUBMIT_DELAY_MS;
    // fixed wait: a TUI busy with the paste takes an Enter in the same chunk for a newline (SUBMIT_DELAY_MS)
    await (options.submitWait ? options.submitWait(gap) : Bun.sleep(gap));
    return result;
  }

  /**
   * Types a composer message and submits it, with its own Enter after the text: arriving
   * in the same chunk as the paste, a TUI still busy with it (turning an image path into
   * an attachment, redrawing after the phone keyboard closed) could take it for a newline
   * and leave the message unsent in its input box. Done here rather than in the browser,
   * the gap survives a jittery connection and the Enter still goes when the phone locks.
   *
   * An agent gets it through herdr's agent.prompt (the paste, then Enter 300ms later),
   * which refuses while the agent waits for an answer: the message is not typed into its
   * menu. A pane without an agent in front gets `payload`, shaped for its own paste mode,
   * through send_text, then Enter SUBMIT_DELAY_MS later; both return once the pane has
   * the bytes, so the pane sees the whole gap. So does a Codex "blocked" only by questions
   * waiting collapsed in its queue: its main prompt still takes the message.
   *
   * A working Grok queues that Enter. Only a Send now (`sendNow`: a saved copy's resend) then
   * sends one more Enter, and only while the message is the one row queued (sendGrokQueuedNow).
   * A plain Send, an idle Grok, and the terminal's own input line keep the single Enter.
   */

  /**
   * `clearDraft`: the draft an input_draft refusal named, which the user asked to clear and send
   * over. It goes only while the box still holds exactly that, and the message only once the box
   * reads empty.
   * `sendAnyway`: the user saw the box a refusal naming no draft showed and chose to send: only into
   * the Claude terminal and session that refusal was for (`confirmation` with no draft), and only while
   * the box still shows what they saw or reads empty. Never typed instead of agent.prompt.
   * Answers with the end of the turn the message became, and that turn (`task`), where a Codex's own server took it as
   * one (ServedTurn), or `untyped` (Submission.keyed).
   */
  async function submitText(paneId: string, text: string, payload: string, arrivedAt: number,
    fromTerminal = false, authorize: () => void = () => {}, submission: Submission = {},
  ): Promise<{ readonly over: Promise<boolean>; readonly task?: HarnessTask } | "untyped" | void> {
    const { clearDraft, confirmation, sendAnyway = false, agentOnly = false, sendNow = false,
      afterWriteFailure, writer = ovisWriter("composer"), expectedTarget, withheld } = submission;
    let activeWriter: Writer = writer;
    const submittedClaude = "submittedClaude" in submission ? submission.submittedClaude : claudeGeneration(paneId);
    const chatAtStart = codexChatShown(paneId);
    ({ text, payload } = submitFraming(text, payload, fromTerminal));
    const requireTarget = (pane: HerdrPane | undefined) => {
      if (expectedTarget !== undefined && (!pane || sessionBinding(pane, currentLifetime?.()) !== expectedTarget || !selectionCurrent(pane))) {
        throw withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), "expected-target-mismatch");
      }
    };
    const verified = submission.verified;
    // the fresh look ends by OMO_EVIDENCE_MS and the send's own deadline, whichever is first; one that does not is no proof
    const omoNow = async (pane: HerdrPane, session: string): Promise<boolean> => {
      const bound = Math.max(0, Math.min(options.omoEvidenceMs ?? OMO_EVIDENCE_MS, arrivedAt + (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS) - Date.now()));
      const cutoff = Date.now() + bound;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<false>((done) => { timer = setTimeout(done, bound, false); });
      // the look's own synchronous work (the native table read, holder files) holds the timer back: a late answer is none
      try { return await Promise.race([omoHoldsNow(pane, session, otherAgentProgram, undefined, otherReaderBeside).catch(() => false), late]) && Date.now() <= cutoff; }
      finally { clearTimeout(timer); }
    };
    const forOmo = verified?.agent === "omo";
    /** the OmO this send was verified for still holds that session in the same terminal, whatever herdr labels the pane */
    const verifiedOmo = async (pane: HerdrPane): Promise<boolean> => forOmo && verified.omoSession != null
      && pane.terminal_id === verified.terminalId && await omoNow(pane, verified.omoSession);
    const nowPi = async (pane: HerdrPane | undefined): Promise<boolean> => await paneIs(pane, "pi")
      && !(pane !== undefined && await verifiedOmo(pane));
    const unsupported = (message = "This operation cannot address the selected conversation. Nothing was sent.") =>
      new HerdrError("session_target_unsupported", message);
    if (expectedTarget !== undefined && (!agentOnly || fromTerminal || sendAnyway || clearDraft !== undefined)) throw unsupported();
    let clearedDraft = false;
    let writeStarted = false;
    let sentText = text;
    let command: ReturnType<typeof prepareCommandSend>;
    let beforeScreen: string | undefined;
    let pickerAgent: string | undefined;
    let grokSendNow: { target: PendingIdentity; before: GrokBeforeSend } | undefined;
    let seen: ProcessInfo | undefined;
    let top: number | undefined;
    let noted: CommandSend | undefined;
    const recorded = <T extends CommandSend | undefined>(sent: T): T => {
      if (sent && top !== undefined) sent.top = top;
      noted = sent;
      return sent;
    };
    const inTime = (reserve = 0): void => {
      authorize();
      if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS) - reserve) {
        throw new HerdrError("submit_timeout", "the message waited too long behind earlier input; nothing was typed");
      }
    };
    // agent.prompt asks the sender once more right before herdr is written to: it can be revoked, or switch
    // to watching, while the connection opens. Its refusal sends nothing, and nothing is typed instead.
    let refused: unknown;
    let codexTarget: PendingIdentity | undefined;
    const changedTarget = (check: string) => withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), check);
    const currentCodex = (): boolean => {
      if (!codexTarget) return true;
      const token = codexTarget.codexSelection;
      if (typeof token === "string" && servedSelection(paneId)?.selection === token) return true;
      refused = changedTarget("codex-selection-changed");
      return false;
    };
    const confirmTarget = async (): Promise<boolean> => {
      if (!codexTarget || await confirmCodexMessage(paneId, codexTarget)) return currentCodex();
      refused = changedTarget("codex-confirm-failed");
      return false;
    };
    const mayType = (check = authorize): boolean => {
      if (!currentCodex()) return false;
      try { check(); writeStarted = true; return true; } catch (error) { refused = error; return false; }
    };
    // hc asks more than once before handing over the paste. Its Enter must still go after the deadline.
    const mayStart = () => mayType(inTime);
    const writerRefusal = () => activeWriter.kind === "ovis" ? activeWriter.targetGuard?.refusal?.() : undefined;
    const refusal = (error: unknown): never => { throw refused ?? writerRefusal() ?? error; };
    const firstWriteFailure = (error: unknown): never => {
      if (error instanceof HerdrError && error.code === "cancelled" && activeWriter.kind === "ovis" && activeWriter.targetGuard) {
        writeStarted = false;
        authorize();
      }
      if (refusedFirstWrite(error)) writeStarted = false;
      return refusal(error);
    };
    /**
     * Send now's one more Enter for a Grok that queued the message (sendGrokQueuedNow), only on a fresh read of the
     * Grok terminal and session the send began in. The queue Enter already landed, so a failure here is submit_changed,
     * never "nothing was typed", or chat would type it again.
     */
    const confirmGrokQueue = async (message: string): Promise<void> => {
      if (fromTerminal || grokSendNow === undefined) return;
      const { target, before } = grokSendNow;
      await sendGrokQueuedNow({
        message,
        before,
        delayMs: options.submitDelayMs ?? SUBMIT_DELAY_MS,
        look: async () => {
          const latest = await paneGet(paneId);
          inTime();
          // a Grok restarted in the pane (another session) has a queue of its own: nothing goes into it
          const now = pendingIdentity(latest);
          if (now.agent !== "grok" || now.terminalId !== target.terminalId || now.session !== target.session) {
            throw new HerdrError("submit_changed", GROK_SEND_UNCONFIRMED_MESSAGE);
          }
          const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
          inTime();
          return { status: latest.agent_status, screen };
        },
        sendEnter: async () => {
          inTime();
          await inputController.sendKeys(activeWriter, paneId, ["Enter"], { guard: mayType });
        },
      });
    };
    const typed = Date.now() - (lastTyped.get(paneId) ?? 0);
    // fixed wait: herdr holds a lone ESC typed through the attach pty and says nothing when it lets go
    if (typed < TYPED_SETTLE_MS) await Bun.sleep(TYPED_SETTLE_MS - typed);
    lastTyped.delete(paneId);
    // every look at the agent's box, screen and session the message's bytes rest on, and the bytes, under one admission
    // at the pane's write gate taken before the first look: a typing lease's holder can then change none of them in
    // between (apps/host/terminal/input-ledger.ts)
    return await admitted(paneId, writer, () => { inTime(); return undefined; }, async () => {
    try {
      if (!fromTerminal) {
        let pane = await paneGet(paneId).catch((error: unknown) => {
          if (error instanceof HerdrError && error.code === "pane_not_found") return undefined;
          throw error;
        });
        inTime();
        requireTarget(pane);
        // herdr names an OmO's pane by the Claude or the Pi it runs. The router verified this send for the OmO, and the
        // writer is bound to it: from here on the pane is the OmO's, or the send is refused (#7020)
        const named = pane && forOmo ? OMO_PANE_LABELS[resolveAgent(pane).agent ?? ""] : undefined;
        if (pane && named?.mustProve && !await verifiedOmo(pane)) throw changedTarget("not-the-verified-omo");
        if (submission.nonPiOnly && await nowPi(pane)) {
          throw withCheck(new HerdrError("pending_target_changed", "The pane now runs Pi. Check its conversation before sending."), "pane-now-pi");
        }
        if (pane && named) {
          const { agent_session: reported, ...own } = pane;
          pane = { ...own, ...(reported && !named.mustProve ? { agent_session: reported } : {}), agent: "omo" };
        }
        inTime();
        const identity = pane ? pendingIdentity(pane) : null;
        // the page may have been read again since the message came, and may show Codex's other chat by now
        if (identity && !identity.codexSelection) identity.codexChat = verified ? verified.codexChat : codexChatOn(chatAtStart, identity.terminalId);
        const agyTarget = submission.agySelection
          ?? (submission.agyBound ? (identity?.agent === "agy" ? null : undefined)
            : identity?.agent === "agy" ? await agySelectionToSend(paneId) : undefined);
        if (agyTarget === null || (agyTarget !== undefined && identity?.agent !== "agy")) {
          throw withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), "agy-selection-changed");
        }
        const sameClaude = (current: PendingIdentity | null): boolean => current?.agent === "claude"
          && confirmation !== undefined && confirmation.draft === clearDraft
          && current.terminalId === confirmation.identity.terminalId && current.session === confirmation.identity.session;
        if (clearDraft !== undefined && !sameClaude(identity)) {
          throw withCheck(new HerdrError("pending_target_changed", "The named draft's Claude terminal or session changed; nothing was cleared or sent"), "claude-draft-session-changed");
        }
        if (sendAnyway && !(identity?.agent === "claude" && confirmation !== undefined && confirmation.draft === null
          && identity.terminalId === confirmation.identity.terminalId && identity.session === confirmation.identity.session)) {
          throw withCheck(new HerdrError("pending_target_changed", "The refused message's Claude terminal or session changed, or nothing was refused; nothing was sent"), "claude-refused-session-changed");
        }
        let sendAnywayBox: string | null | undefined;
        if (sendAnyway) {
          // only over the box the user was shown: anything typed there since is refused again, and shown
          const reads = await claudeBoxReads(paneId);
          beforeScreen = reads[0];
          inTime();
          const box = claudeSendAnywayBox(reads[0]);
          const hasDraft = claudeInputDraft(...reads);
          if (hasDraft && (box === null || box !== confirmation!.box)) throw new InputDraftError(claudeClearableDraft(...reads), identity ?? undefined, box, claudeRefusalMessage(reads[0]));
          if (hasDraft) sendAnywayBox = confirmation!.box;
          const now = pendingIdentity(await paneGet(paneId));
          inTime();
          if (now.agent !== "claude" || now.terminalId !== confirmation!.identity.terminalId || now.session !== confirmation!.identity.session) {
            throw withCheck(new HerdrError("pending_target_changed", "The refused message's Claude terminal or session changed; nothing was sent"), "claude-send-anyway-session-changed");
          }
        }
        const labelledClaude = pane && resolveAgent(pane).agent === "claude" ? await paneProcessRoots(pane.pane_id, "claude") : null;
        const claudeRoots = labelledClaude && resolveAgent(pane!, typingRoots(labelledClaude)).agent === "claude" ? labelledClaude : null;
        const claude = claudeRoots !== null;
        const target = claude && localClaude(identity?.agent) ? claudeWriteTarget(paneId, submittedClaude) : undefined;
        if (submittedClaude !== identity?.claudeSelection || (submittedClaude && !target)) {
          // no Claude was known in the pane when the message was checked: it has only just started
          if (submittedClaude === undefined && verified?.agent === null) throw claudeNotReady();
          throw withCheck(new HerdrError("pending_target_changed", "Claude's conversation changed. Continue in the terminal."), "claude-selection-changed");
        }
        seen = claudeRoots?.processes;
        // the process lookup waited on herdr: the device may have lost its access meanwhile
        inTime();
        const fault = target && pane && await claudeInputFault(pane);
        if (fault) throw fault;
        if (withheld) {
          const { action, identity: pastedTo, pasted } = withheld;
          if (!target || identity?.agent !== "claude" || identity.terminalId !== pastedTo.terminalId || identity.session !== pastedTo.session) {
            throw new HerdrError("pending_target_changed", "Claude's terminal or conversation changed since the message was pasted; nothing was pressed");
          }
          const holds = () => claudeInputReady(paneId, attachments.get(paneId)?.cols, { pasted, withheld: true });
          const changed = () => new HerdrError("input_changed", WITHHELD_CHANGED_MESSAGE);
          if (!await holds()) throw changed();
          inTime();
          if (action === "take_back") {
            // Esc during a turn stops Claude's turn rather than clearing its box
            if (pane?.agent_status === "working") throw new HerdrError("agent_not_ready", WITHHELD_WORKING_MESSAGE);
            try {
              await freeClaudeBox(activeWriter, paneId, false, authorize, arrivedAt + (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS), false, pasted, target, true);
            } catch (error) {
              if (error instanceof InputDraftError) throw changed();
              throw error;
            }
            return;
          }
          const enter = withFinalConfirm(activeWriter, () => target.confirm(holds).catch(() => false));
          const sentAt = Date.now();
          await inputController.sendKeys(enter.writer, paneId, ["Enter"], { confirm: enter.confirm, guard: () => target.current() && mayType() });
          noteSubmitted(paneId, pasted, undefined, sentAt);
          return;
        }
        if (claude && !sendAnyway) {
          if (clearDraft === undefined) {
            try {
              await freeClaudeBox(activeWriter, paneId, pane?.agent_status === "working", authorize, arrivedAt + (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS), false, undefined, target);
            } catch (error) {
              if (error instanceof InputDraftError) throw new InputDraftError(error.draft, identity ?? undefined, error.box, error.message);
              throw error;
            }
          }
          let reads = await claudeBoxReads(paneId);
          inTime();
          const clearScreenReady = async (): Promise<void> => {
            const current = await paneGet(paneId);
            if (clearDraft !== undefined && !sameClaude(pendingIdentity(current))) {
              throw withCheck(new HerdrError("pending_target_changed", "The named draft's Claude terminal or session changed; nothing was cleared or sent"), "claude-draft-session-changed-clear");
            }
            reads = await claudeBoxReads(paneId);
            refuseClearOverCard(paneId, reads[0], attachments.get(paneId)?.cols);
            if (current.agent_status === "blocked") throw new HerdrError("agent_blocked", CLEAR_BLOCKED_MESSAGE);
            if (current.agent_status !== "working" && !isAgentAtRest(current.agent_status)) {
              throw new HerdrError("agent_not_ready", "The agent's current input state is not known");
            }
          };
          if (clearDraft !== undefined) await clearScreenReady();
          // Send it names the terminal's draft as the message itself. An empty box can mean it
          // was already sent there; only Clear it and send of different text may continue.
          const draftGone = () => new HerdrError("agent_not_ready", "The named draft is no longer in Claude Code's input box; nothing was cleared or sent");
          if (clearDraft !== undefined && text === clearDraft && claudeInputEmpty(...reads)) throw draftGone();
          if (claudeInputDraft(...reads)) {
            // only the draft the user was shown goes, never what has since replaced it
            const draft = claudeClearableDraft(...reads);
            if (clearDraft === undefined || draft !== clearDraft) throw new InputDraftError(draft, identity ?? undefined, clearDraft === undefined ? claudeSendAnywayBox(reads[0]) : null, claudeRefusalMessage(reads[0]));
            const reserve = DRAFT_CLEAR_WAIT_MS + 500;
            inTime(reserve);
            await clearScreenReady();
            inTime(reserve);
            const currentDraft = claudeClearableDraft(...reads);
            if (currentDraft !== clearDraft) throw new InputDraftError(currentDraft, identity ?? undefined);
            // The final draft comparison and clearing keys are not atomic (herdr has no compare-and-clear),
            // so terminal text another client types moments after the user's explicit "Clear it and send"
            // click can also be cleared.
            // Connecting to herdr also yields: check the budget and authority again at the write.
            const allowed = (): boolean => {
              try { inTime(reserve); if (target?.current() === false) return false; clearedDraft = true; return true; } catch { return false; }
            };
            try {
              const confirm = target ? () => target.confirm(() =>
                claudeInputReady(paneId, attachments.get(paneId)?.cols, { clear: clearDraft })).catch(() => false) : undefined;
              const clear = withFinalConfirm(activeWriter, confirm);
              await inputController.sendKeys(clear.writer, paneId, CLAUDE_CLEAR_INPUT_KEYS,
                // at once, as freeClaudeBox's Esc, but as typing: after an automatic Ctrl+U hc still believes in the draft
                { guard: allowed, confirm: clear.confirm, direct: capabilities().attach === "hc" });
              clearedDraft = true;
            } catch (error) {
              // no key went, though `allowed` had let it: nothing was cleared, and the same send may be tried again
              if (keyRefused(error) || refusedFirstWrite(error)) clearedDraft = false;
              if (!keyRefused(error)) throw error;
              inTime(reserve);
              const other = writerRefusal();
              if (other) throw other;
              await clearScreenReady();
              if (!claudeInputEmpty(...reads)) throw new InputDraftError(claudeClearableDraft(...reads), identity ?? undefined, null, claudeRefusalMessage(reads[0]));
              // the draft left the box by itself: as over a box that was empty from the start, only another message goes on
              if (text === clearDraft) throw draftGone();
            }
            const stillDraft = async (): Promise<boolean> => {
              try { await clearScreenReady(); } catch (error) { if (error instanceof ClaudeBoxMovedError) return true; throw error; }
              return claudeInputDraft(...reads);
            };
            for (const deadline = Date.now() + DRAFT_CLEAR_WAIT_MS; await stillDraft();) {
              if (Date.now() >= deadline) throw new InputDraftError(claudeClearableDraft(...reads));
              await Bun.sleep(DRAFT_CLEAR_POLL_MS);
            }
            await clearScreenReady();
            if (!claudeInputEmpty(...reads)) throw new InputDraftError(null);
            inTime();
          }
          if (clearDraft !== undefined && !claudeInputEmpty(...reads)) throw new InputDraftError(null);
          beforeScreen = reads[0];
        }
        if (target?.current() === false) {
          throw withCheck(new HerdrError("pending_target_changed", "Claude's conversation could not be verified. Continue in the terminal."), "claude-selection-unverified");
        }
        const hermesRoots = await paneRootsAs(pane, "hermes");
        const hermes = hermesRoots !== null;
        seen ??= hermesRoots?.processes;
        inTime();
        if (hermes) {
          beforeScreen = await freeHermesInput(paneId, identity ?? undefined);
          inTime();
        }
        // omp's `/model` opens its Models hub, which assigns roles and saves the default one for
        // later sessions, while omp itself calls the command "Switch model for this session":
        // the chat's `/model` opens omp's session-only picker, the one its card answers
        let agent = pane ? resolveAgent(pane).agent : null;
        if (pane && agent === "omp" && pane.agent_session?.source !== "herdr:omp") {
          const roots = await paneProcessRoots(pane.pane_id, agent);
          seen ??= roots.processes;
          agent = resolveAgent(pane, typingRoots(roots)).agent;
        }
        const switched = modelSwitchText(agent, text);
        const runs = fromTerminal ? agent : await runsBang(paneId, agent, switched, labelledClaude);
        inTime();
        const boxed = (body: string): string => fromTerminal ? closeBackslash(agent, body) : messageForBox(agent, body, runs), sent = boxed(switched);
        sentText = sent;
        payload = switched === text ? boxed(payload) : sent;
        if (pane && agent === "omp") {
          pane = await untilOmpReported(paneId, pane, inTime, options);
          // the last look waited on herdr: the device may have lost its access meanwhile
          inTime();
        }
        // A task has no TUI commands or attachments. Keep its exact text, including leading
        // command examples, on the thread-bound turn/start path with the usual write guards.
        const codexTask = submission.delegated && agent === "codex" && expectedTarget !== undefined;
        if (pane && !codexTask) command = prepareCommandSend(pane, text, beforeScreen);
        // an older app's bare /resume (command-sends.ts olderAppResume): answered as pane-only, nothing typed
        if (command?.withheld) {
          if (expectedTarget !== undefined) throw unsupported(agent === "codex" ? CODEX_TARGET_REFUSALS.slash : undefined);
          noteSubmitted(paneId, text, recorded(command));
          return;
        }
        // Bind Codex thread ownership for every immediate write (plain text, image paths, fallback paste/Enter,
        // and slash commands on served Codex panes), keeping standalone non-served slash commands like /resume working (#6671).
        const codexServed = pane !== undefined
          && (pane.agent_session?.source === OVIS_CODEX_SOURCE || servedSelection(paneId) !== null || servesCommands(paneId));
        if (identity?.codexSelection !== undefined && expectedTarget === undefined && (!command || codexServed)) {
          codexTarget = identity;
          if (!currentCodex()) throw refused!;
          if (activeWriter.kind === "ovis" && !activeWriter.targetGuard) {
            activeWriter = { ...activeWriter, targetGuard: { confirm: confirmTarget, stillCurrent: currentCodex, refusal: () => refused } };
          }
        }
        const snapshotTop = pane?.scroll?.max_offset_from_bottom;
        if (command && beforeScreen !== undefined && snapshotTop !== undefined) {
          void paneScrollInfo(paneId).then((scroll) => {
            if (scroll?.max_offset_from_bottom !== snapshotTop) return;
            top = snapshotTop;
            if (noted) noted.top = snapshotTop;
          }, () => {});
        }
        inTime();
        const route = pane && command ? commandDataRoute(command, text) : null;
        if (pane && command && route) {
          if (expectedTarget !== undefined && !agentDriver(route.agent).commands?.sessionBound) throw unsupported();
          const sending = command;
          const sendingTo = pane;
          // asked as the request's bytes leave, as herdr asks at its write: a revoked sender or a spent deadline sends
          // nothing, and one that goes is told to the input ledger then
          const mayWrite = (): boolean => {
            try { inTime(); requireTarget(sendingTo); } catch (error) { refused = error; return false; }
            if (!mayType() || !inputController.liveRequest(paneId, activeWriter)) return false;
            bindCommandProcess(paneId, sending, seen, sendingTo);
            return true;
          };
          if (expectedTarget !== undefined) requireTarget(await paneGet(paneId));
          const targetConfirm = activeWriter.kind === "ovis" ? activeWriter.targetGuard?.confirm : undefined;
          const confirmData = targetConfirm ? async () => {
            if (await targetConfirm()) return true;
            refused ??= writerRefusal() ?? changedTarget("target-guard-refused");
            return false;
          } : undefined;
          const viaData = await sendCommandAsData(pane, route, mayWrite, options.openCodeStateDir, confirmData).catch((error: unknown) => {
            // the agent refused the command in its answer: nothing ran, so the send is no uncertain one
            if (error instanceof HerdrError && error.code === "agent_refused") writeStarted = false;
            throw error;
          });
          if (viaData) {
            sending.path = "live";
            noteSubmitted(paneId, text, recorded(command), viaData.at);
            // evidence counts only after the send it belongs to (outcome.ts)
            if (viaData.ran) noteCommandEvidence(paneId, command.id, { kind: "native", at: Math.max(Date.now(), viaData.at + 1), resultText: viaData.resultText });
            // a command that started a turn: the pane's queue waits for that turn's own end, as behind a message
            return viaData.over ? { over: viaData.over } : undefined;
          }
          if (refused !== undefined) throw refused;
          // nothing reached the agent: what follows types it as before
          writeStarted = false;
          inTime();
        }
        // agent.prompt pastes the whole text, and OpenCode v2 leaves a pasted @skill unattached
        let skills: string[] = [];
        if (pane) ({ sent: command, skills } = await openCodeSkillsToType(pane, command, text, beforeScreen, options.openCodeStateDir));
        inTime();
        // a message for an agent alone goes whole through agent.prompt (#511): typing it key by key checks the agent
        // between writes, never with them, so its @skills stay text, as its send says
        if (agentOnly && command) command = skillsNotAttached(command, skills);
        if (pane && command && skills.length > 0 && !agentOnly) {
          const expected = pendingIdentity(pane);
          let current = pane;
          let typed = false;
          // as the queued path does (pending.ts): no key goes into a masked prompt that came up on the live screen
          const noMaskedPrompt = async (screen?: string): Promise<void> => {
            const live = screen !== undefined && maskedPromptAtAnyWidth(Bun.stripANSI(screen)) ? null
              : (await paneRead({ paneId, source: "detection", format: "text" })).text;
            if (live === null || maskedPromptAtAnyWidth(live)) {
              throw new HerdrError("agent_blocked", "The terminal is waiting for masked input; answer it with the secret-input form first");
            }
            // Once this send has begun, its own text belongs in the editor.
            if (!typed) checkOpenCodeDraft(live, expected);
            inTime();
          };
          const revalidate = async (): Promise<void> => {
            current = await paneGet(paneId);
            inTime();
            const now = pendingIdentity(current);
            if (now.agent !== expected.agent || now.terminalId !== expected.terminalId || now.session !== expected.session) {
              throw withCheck(new HerdrError("pending_target_changed", "The pane's terminal or agent session changed; nothing more was typed"), "typing-target-changed");
            }
            if (current.agent_status === "blocked") throw new HerdrError("agent_blocked", "The agent is waiting for an answer in the terminal");
            await noMaskedPrompt();
          };
          const watch = startOpenCodeWatch(pane, command, options.openCodeStateDir);
          await revalidate().catch((error: unknown) => { watch?.cancel(); throw error; });
          const allowed = (): boolean => {
            try { inTime(); return true; } catch (error) { refused = error; return false; }
          };
          const io = herdrSkillAttachIo(paneId, activeWriter);
          const writes: SkillAttachIo = {
            ...io,
            sendText: (piece, guard) => io.sendText(piece, () => guard() && (typed = true)),
            sendKeys: (keys, guard) => io.sendKeys(keys, () => guard() && (typed = true)),
          };
          try {
            const typing = typeWithSkills(text, skills, allowed, writes, revalidate, noMaskedPrompt);
            bindCommandProcess(paneId, command, seen, pane);
            const { attached, missed, prompt } = await settlePaste(typing);
            await revalidate();
            if (!allowed()) throw new HerdrError("cancelled", "The message's sender may no longer type into this pane");
            const sentAt = Date.now();
            await inputController.sendKeys(activeWriter, paneId, ["Enter"], { guard: allowed });
            const final = recorded(skillsNotAttached(command, missed));
            noteSubmitted(paneId, text, final, sentAt);
            watch?.commit(final, prompt, attached);
            return;
          } catch (error) {
            watch?.cancel();
            if (!typed) throw refused ?? error;
            writeStarted = true;
            if (error instanceof HerdrError && error.code === "submit_changed") throw error;
            throw new HerdrError("submit_partial", "Part of the message was typed into OpenCode's input, but sending was not confirmed. Your chat text stayed here. Check the terminal before sending again.");
          }
        }
        // a Codex on the server Ovis started for it takes plain text as a turn of its thread, at rest: nothing joins what
        // is typed in its own box, and none of its own screens takes it. Into a turn that thread runs, a message sent at
        // once is typed as before: it is the user's own send
        const nativeText = agentDriver(agent).text;
        if (pane && !command && clearDraft === undefined && !sendAnyway && nativeText && (codexTask || nativeText.accepts(text, sent))) {
          if (expectedTarget !== undefined) requireTarget(await paneGet(paneId));
          if (expectedTarget !== undefined && !nativeText.sessionBound) throw unsupported();
          const selected = pane;
          const confirmNative = activeWriter.kind === "ovis" ? activeWriter.targetGuard?.confirm : undefined;
          const viaData = await nativeText.send(pane, text, () => {
            try { inTime(); requireTarget(selected); } catch (error) { refused = error; return false; }
            return mayType() && inputController.liveRequest(paneId, activeWriter);
          }, undefined, confirmNative);
          if (viaData?.turn === "started") {
            noteSubmitted(paneId, text, recorded(command), viaData.at);
            // the pane's queue waits for this turn's own end, as it does behind a queued message sent as a turn
            return viaData;
          }
          if (refused !== undefined) throw refused;
          writeStarted = false;
          inTime();
          if (agent === "codex" && expectedTarget !== undefined) {
            const live = await paneGet(paneId);
            requireTarget(live);
            if (viaData?.turn === "running" || live.agent_status === "working") throw new HerdrError("agent_not_ready", CODEX_BUSY_MESSAGE);
            throw unsupported(CODEX_TARGET_REFUSALS.server);
          }
        }
        if (submission.keyed) return "untyped";
        // the last read before herdr is written to: one of Codex's own screens gets no paste and no Enter
        // and what a person typed into the agent's own box, which the paste would join (Claude's and Hermes' were read
        // above): for Codex both on the same last read
        const boxAgent = pane && labelledClaude && !claude ? resolveAgent(pane, typingRoots(labelledClaude)).agent : agent;
        if (pane && !claude && !hermes && readsTypedDraft(boxAgent)) {
          await freeAgentInput(paneId, boxAgent, identity ?? undefined, boxAgent === "codex" ? "submit" : undefined);
          inTime();
        } else if (agent === "codex") await freeCodexInput(paneId);
        if (agent === "codex" || (agent && !SCREEN_READ_AGENTS.has(agent))) {
          pickerAgent = agent;
          if (agent !== "codex") await freeAgentPicker(paneId, agent);
        }
        // a plain Send queues behind a working Grok's turn, as typing in the terminal does: only Send now goes ahead
        if (sendNow && agent === "grok" && pane) {
          const latest = await paneGet(paneId);
          inTime();
          if (resolveAgent(latest).agent === "grok") {
            const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
            inTime();
            grokSendNow = { target: pendingIdentity(latest), before: { working: latest.agent_status === "working", queue: grokQueue(screen), echo: grokEcho(screen) } };
          }
        }
        if (target && pane) {
          // agent.prompt owns its delayed Enter. Claude can switch the conversation in that gap.
          const selected = pane;
          const allowed = (check = authorize) => {
            try { requireTarget(selected); } catch (error) { refused = error; return false; }
            return target.current() && mayType(check);
          };
          const over = sendAnyway ? sendAnywayBox : undefined;
          const message = closeMention(sent);
          const redraw = new ClaudeRedraw();
          const typedBefore = inputLedger.inputMark(paneId);
          let look: ClaudeInputLook | "target" = "target";
          const confirm = (expected?: ClaudeInput) => {
            look = "target";
            return target.confirm(async () => {
              const live = await paneGet(paneId);
              requireTarget(live);
              if (live.terminal_id !== selected.terminal_id || live.agent !== "claude") return false;
              look = "refused";
              // herdr-core with no status goes by the box on the screen alone, which the look reads
              const noStatus = live.agent_status === "unknown" && capabilities().agents === "reported";
              const fault = noStatus ? undefined : await claudeInputFault(live);
              if (fault) { refused = fault; return false; }
              const { says, box } = await claudeInputLook(paneId, attachments.get(paneId)?.cols, expected, noStatus, redraw).catch((error: unknown) => {
                if (noStatus) refused = claudeNotReady();
                throw error;
              });
              look = says;
              if (says === "ready") return true;
              const hidden = box === "waits" || box === "foreign" || box === "none";
              refused = noStatus && hidden ? claudeNotReady() : new HerdrError("agent_blocked", "Check Claude's input in the terminal.");
              return false;
            }).catch(() => false);
          };
          /**
           * The whole check again while Claude redraws its box (ClaudeRedraw), unless the send was called off, the pane is
           * another target, or anybody but this send (`own` writes of it so far) typed into it. The last look's refusal is
           * the send's.
           */
          const drawn = (own: 0 | 1, check = authorize) => (confirmed: () => Promise<boolean>): Promise<boolean> => redraw.passes(async () => {
            refused = undefined;
            return claudeCheckSays(await confirmed(), look === "target" ? "refused" : look, target.rewritten());
          }, () => {
            if (inputLedger.inputMark(paneId) !== typedBefore + own) return false;
            try {
              check();
              requireTarget(selected);
              if (claudeGeneration(paneId) === submittedClaude && (activeWriter.kind !== "ovis" || activeWriter.targetGuard?.stillCurrent?.() !== false)) return true;
              refused = undefined;
            } catch (error) { refused = error; }
            return false;
          });
          inTime();
          bindCommandProcess(paneId, command, seen, pane);
          const paste = `\u001b[200~${message}\u001b[201~`;
          const watch = new PasteWatch(() => inputLedger.inputMark(paneId), () => paneSize(attachments.get(paneId)));
          const pasteTarget = withFinalConfirm(activeWriter, () => { watch.start(); return confirm(over ? { box: over } : undefined); }, drawn(0, inTime));
          const delivery = inputController.sendText(pasteTarget.writer, paneId, paste, { confirm: pasteTarget.confirm, guard: () => allowed(inTime) }).catch((error: unknown) => {
            if (error instanceof HerdrError && error.code === "cancelled" && refused === undefined) {
              refused = writerRefusal() ?? withCheck(new HerdrError("pending_target_changed", "Check Claude's conversation in the terminal."), "claude-paste-cancelled");
            }
            firstWriteFailure(error);
          });
          await settlePaste(delivery);
          writeStarted = true;
          redraw.pasted();
          look = "target";
          const sentAt = Date.now();
          const enterTarget = withFinalConfirm(activeWriter, () => confirm({ pasted: message, over, watch }), drawn(1));
          try { await inputController.sendKeys(enterTarget.writer, paneId, ["Enter"], { confirm: enterTarget.confirm, guard: () => allowed() && watch.stillVouches() }); }
          catch (error) { throw withheldEnter(identity, message, look, error); }
          noteSubmitted(paneId, sent, recorded(command), sentAt);
          return;
        }
        const watch = pane ? startOpenCodeWatch(pane, command, options.openCodeStateDir) : null;
        try {
          inTime();
          if (expectedTarget !== undefined) {
            requireTarget(await paneGet(paneId));
            // agent.prompt only takes a pane. It cannot reject a new occupant at the point of acceptance.
            throw unsupported(agent === "codex" ? codexTerminalRefusal(text) ?? CODEX_TARGET_REFUSALS.server : undefined);
          }
          if (agyTarget !== undefined && agyTarget !== await agySelectionToSend(paneId)) {
            throw withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), "agy-selection-changed-prompt");
          }
          inTime();
          const sentAt = Date.now();
          const confirm = codexTarget ? confirmTarget : agyTarget === undefined ? undefined : async () => {
            if (agyTarget === await agySelectionToSend(paneId).catch(() => null)) return true;
            refused = withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), "agy-selection-changed-confirm");
            return false;
          };
          const delivery = inputController.promptAgent(activeWriter, paneId, closeMention(sent), mayStart, confirm).catch(firstWriteFailure);
          bindCommandProcess(paneId, command, seen, pane);
          await delivery;
          // herdr's prompt already sent the Enter that queues a working Grok's follow-up. A failure
          // here must not fall through to another paste: the message is already in Grok's queue.
          await confirmGrokQueue(closeMention(sent));
          noteSubmitted(paneId, sent, recorded(command), sentAt);
          if (command) watch?.commit(command, [{ pasted: closeMention(sent) }], []);
          return;
        } catch (error) {
          watch?.cancel();
          // a revoked sender after the queue Enter is submit_changed, not the refusal from before the write
          if (error instanceof HerdrError && error.code === "submit_changed") throw error;
          if (refused !== undefined) throw refused;
          if (!(error instanceof HerdrError)) throw error;
          if (clearDraft !== undefined || sendAnyway) throw error;
          // a message for an agent alone (#511) is never typed into what is there once the agent has gone, nor is any other
          // once this pane's own check found only a shell there: another look could miss it (Windows' process list)
          if ((agentOnly || agyTarget !== undefined || error === writerRefusal()) && (error.code === "agent_not_found" || error.code === "agent_not_ready")) throw new HerdrError("agent_not_ready", NO_AGENT_MESSAGE);
          // nor typed past a collapsed queue: herdr cannot type only if the agent still runs, and Codex may exit first
          const queuedOnly = !agentOnly && error.code === "agent_blocked" && await blockedOnlyByCodexQueue(paneId);
          if (error.code !== "agent_not_found" && error.code !== "agent_not_ready" && !queuedOnly) throw error;
        }
      }
      const line = fromTerminal ? await keyedLine(paneId, closeMention(sentText), authorize) : undefined;
      if (fromTerminal && !line && !sentText.includes("\n") && sentText.length > TYPED_LINE_MAX) {
        try {
          inTime();
          const sentAt = Date.now();
          await inputController.promptAgent(activeWriter, paneId, closeMention(sentText), mayType).catch(firstWriteFailure);
          noteSubmitted(paneId, sentText, recorded(command), sentAt);
          return;
        } catch (error) {
          if (refused !== undefined) throw refused;
          if (!(error instanceof HerdrError) || !PROMPT_REFUSED.has(error.code)) throw error;
        }
      }
      inTime();
      if (!fromTerminal && submission.nonPiOnly && await nowPi(await paneGet(paneId))) {
        throw withCheck(new HerdrError("pending_target_changed", "The pane now runs Pi. Check its conversation before sending."), "pane-now-pi");
      }
      const shaped = await mirrorInput(closeMention(payload), async () => await terminalAttach() ? null : await paneAgentOf(paneId));
      if (pickerAgent !== undefined && pickerAgent !== "codex") await freeAgentPicker(paneId, pickerAgent);
      inTime();
      await settlePaste(inputController.sendText(activeWriter, paneId, shaped, { guard: fromTerminal ? mayType : mayStart, confirm: codexTarget ? confirmTarget : undefined }).then(line?.typed).catch(firstWriteFailure));
      if (pickerAgent !== undefined) {
        try {
          if (pickerAgent === "codex") await freeCodexInput(paneId);
          else await freeAgentPicker(paneId, pickerAgent);
        } catch (error) {
          if (!(error instanceof HerdrError)) throw error;
          throw new HerdrError("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
        }
      }
      if (line) {
        await line.shown();
        await settlePaste(Promise.resolve());
      }
      const sentAt = Date.now();
      let enterAttempted = false;
      try {
        authorize();
        enterAttempted = true;
        await inputController.sendKeys(activeWriter, paneId, ["Enter"], { guard: mayType, confirm: line?.holds ?? (codexTarget ? confirmTarget : undefined) });
      } catch (error) {
        if (line && refused === undefined && error instanceof HerdrError && error.code === "cancelled") throw line.unsent();
        const enterWithheld = !enterAttempted
          || (error instanceof HerdrError && error.code === "cancelled")
          || refusedFirstWrite(error);
        if (enterWithheld && activeWriter.kind === "ovis" && activeWriter.targetGuard) {
          throw new HerdrError("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
        }
        refusal(error);
      }
      await line?.left();
      if (!fromTerminal) await confirmGrokQueue(closeMention(sentText));
      noteSubmitted(paneId, sentText, recorded(command), sentAt);
    } catch (error) {
      if (clearedDraft || writeStarted) afterWriteFailure?.();
      if (clearedDraft) {
        throw new HerdrError("submit_partial", "Claude Code's terminal draft was cleared or may have changed, but sending was not confirmed. Your chat text stayed here. Check the terminal before sending again.");
      }
      throw error;
    }
    });
  }
  return submitText;
}
