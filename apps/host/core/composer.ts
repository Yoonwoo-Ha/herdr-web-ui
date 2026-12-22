import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { agentSessionKey, OVIS_CLAUDE_SOURCE, OVIS_CODEX_SOURCE, sessionBinding } from "../../../packages/protocol/live-session.ts";
import { agySelection } from "../panes/agy-selection.ts";
import { withoutTrailingBreaks } from "../../../packages/protocol/launch-rules.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { displayWidth, firstGraphemeWidth, secretPrompt } from "../../../packages/protocol/secret-prompt.ts";
import { CODEX_BUSY_MESSAGE, CODEX_TARGET_REFUSALS, codexTerminalRefusal } from "../../../packages/protocol/submit.ts";
import { AGENT_INPUT_DRAFT_MESSAGE, CLAUDE_FOLDED_DRAFT_MESSAGE, FALLBACK_ENTER_WITHHELD_MESSAGE, GROK_SEND_UNCONFIRMED_MESSAGE, NO_AGENT_MESSAGE, submitNotTyped, WITHHELD_CHANGED_MESSAGE, WITHHELD_WORKING_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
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
import { claudeProcesses } from "../agents/claude/transcript-claude.ts";
import { paneProcessRoots } from "../panes/transcript-paths.ts";
import { claudeRestoredPaste } from "../agents/claude/claude-store.ts";
import type { CommandSend } from "../panes/outcome.ts";
import { commandDataRoute, sendCommandAsData } from "../panes/command-data-send.ts";
import { processStartedAt } from "../platform/process-start.ts";
import { isOmpProcess, ompLoadsIntegration } from "../agents/omp/omp.ts";
import { omoHoldsNow } from "../agents/omo/omo.ts";
import { OMO_PANE_LABELS, otherAgentProgram, otherReaderBeside } from "./omo-target.ts";
import { processEnviron } from "../platform/process-env.ts";
import { CLAUDE_CLEAR_INPUT_KEYS, claudeBoxRows, claudeClearableDraft, claudeDraftRows, claudeReaderPast, claudeReaderPrompt, claudeInputBoxContent, claudeInputDraft, foldedPlaceholder, claudeInputEmpty, claudePasteCut, claudeRestoredDraft, claudeRewindOpen, claudeSendAnywayBox, historyEndShowsLive, sameAnsiBottom, samePlainBottom, viewportShowsLive } from "../agents/claude/claude-input.ts";
import { hermesInputDraft } from "../agents/hermes/hermes-input.ts";
import { bindCommandProcess, heldCandidate, lastChatSubmitted, noteCommandEvidence, noteSubmitted, prepareCommandSend } from "../panes/command-sends.ts";
import { codexQuestionsCollapsed, parseInteractivePrompt } from "../panes/prompt-read.ts";
import { agentPickerWaits, registry, SCREEN_READ_AGENTS } from "../dialogs/registry.ts";
import { withoutEchoedDevinDraft } from "../dialogs/fallback.ts";
import { codexOwnScreenOpen, CODEX_OWN_SCREEN_MESSAGE } from "../dialogs/codex.ts";
import { CLAUDE_REWIND_OPEN_MESSAGE } from "../dialogs/claude.ts";
import { type PendingIdentity, PendingInputError } from "../panes/pending-input.ts";
import { startOpenCodeWatch, openCodeSkillsToType, skillsNotAttached } from "../panes/opencode-native.ts";
import { herdrSkillAttachIo, type SkillAttachIo, typeWithSkills } from "../agents/opencode/opencode-skill-attach.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { claudeForegroundWaiting } from "../agents/claude/claude-store.ts";
import { type GrokBeforeSend, grokEcho, grokQueue, sendGrokQueuedNow } from "./grok-queue.ts";
import { claudeBox, claudeBoxHolds, claudeBoxWords, claudeTallRead, type ClaudeInput } from "./claude-box.ts";
import { type ClaudeBox, claudeCheckSays, type ClaudeInputLook, claudeLookSays, ClaudeRedraw } from "./claude-redraw.ts";
import { withFinalConfirm } from "./target-guard.ts";
import { drawsColour, inputRowState, POWERLINE_WORKING_RULE, readsTypedDraft, screenFromAnsi, typedDraft } from "../../../packages/protocol/input-row.ts";
import { openCodeEditor } from "../../../packages/protocol/opencode-input.ts";

const CLAUDE_INPUT_DRAFT_MESSAGE = "Claude Code's input box is not empty (a draft, bash mode, or a box that could not be read); send or clear it in the terminal, then send this message";

const claudeRefusalMessage = (live: string): string => {
  const content = claudeInputBoxContent(live);
  return content !== null && foldedPlaceholder(content, true) ? CLAUDE_FOLDED_DRAFT_MESSAGE : CLAUDE_INPUT_DRAFT_MESSAGE;
};

const HERMES_INPUT_DRAFT_MESSAGE = "Hermes' input in the terminal is not empty (a draft, or an input that could not be read); send or clear it there, then send this message";


export class InputDraftError extends HerdrError {
  readonly draft: string | null;
  constructor(draft: string | null, readonly identity?: PendingIdentity, readonly box: string | null = null, message = CLAUDE_INPUT_DRAFT_MESSAGE) {
    super("input_draft", message);
    withCheck(this, "input-draft");
    this.draft = draft;
  }
}

class ClaudeBoxMovedError extends InputDraftError {}

/**
 * Claude Code's box took the paste but Ovis withheld Enter (FALLBACK_ENTER_WITHHELD_MESSAGE): `pasted` is the text as it
 * went into the box, and `identity` the Claude it went to, which Send it and Take it back must find again.
 */
export class WithheldEnterError extends HerdrError {
  constructor(readonly identity: PendingIdentity, readonly pasted: string) {
    super("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
  }
}

/** What a withheld message's Send it or Take it back acts on: the WithheldEnterError it answers. */
export type WithheldAction = { action: "send" | "take_back"; identity: PendingIdentity; pasted: string };

const RESTORED_CLEAR_GAP_MS = 200;

const RESTORED_CLEAR_SETTLE_MS = 300;

const RESTORED_CLEAR_RESERVE_MS = 2_000;

/**
 * The longest line the terminal's input line types raw; a longer one goes to the pane's agent as its prompt.
 * Typed raw, a line reaches the program in pty-sized reads, and Claude Code took each full one for a paste of
 * its own and dropped it before the Enter came: only the tail was sent (#1174). Lines of about 400 characters
 * still arrived whole; 200 (at most 600 bytes) stays well under the smallest read seen, 1,022 bytes.
 */
const TYPED_LINE_MAX = 200;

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
  return {
    agent, terminalId: pane.terminal_id,
    session: agentSessionKey(pane.agent_session),
    codexSelection: agent === "codex" ? codexMessageSelection(pane) : undefined,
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
 * hold a row more at its top than the viewport (measured with Gemini CLI 0.68.0), never other rows at the bottom.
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
 * herdr reports an agent no reader knows at rest under a picker of its own (Devin's and Copilot's folder trust at start), so agent.prompt would paste
 * the message there and its Enter would pick the row under the cursor ("Yes, trust"), losing the message.
 */
async function freeAgentPicker(paneId: string, agent: string): Promise<string> {
  const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
  if (agentPickerWaits(agent, screen)) {
    throw new HerdrError("agent_blocked", AGENT_PICKER_MESSAGE);
  }
  return screen;
}

/**
 * hc's terminal.read joins soft wraps, but the ANSI paint keeps physical rows. A fresh
 * Claude often still shows a launch command wider than the pane. Account for extra
 * rows only above the box, at the full rule width, preserving every word and hard break.
 */
function hcWrappedAboveClaudeBox(colors: string, live: string, boxRows: number | null): boolean {
  if (boxRows === null || !samePlainBottom(colors, live, boxRows)) return false;
  const rows = (screen: string) => Bun.stripANSI(screen).trimEnd().split(/\r?\n/).map(row => row.trimEnd());
  const plain = rows(live), painted = rows(colors);
  if (painted.length <= plain.length) return false;
  const width = displayWidth(plain.at(-boxRows)!);
  const start = painted.length - boxRows;
  let at = 0;
  for (const line of plain.slice(0, -boxRows)) {
    let offset = 0;
    for (;;) {
      if (at >= start) return false;
      const row = painted[at++]!;
      if (!line.startsWith(row, offset)) return false;
      offset += row.length;
      if (offset === line.length) break;
      // The paint trims trailing spaces. Restore only spaces present in the joined line
      // up to the margin. A two-column grapheme wraps with one column still free.
      let left = width - displayWidth(row);
      while (left > 0 && line[offset] === " ") { offset++; left--; }
      if (left !== 0 && !(left === 1 && firstGraphemeWidth(line.slice(offset)) === 2)) return false;
    }
  }
  return at === start;
}

/**
 * herdr reports Claude Code idle with its rewind dialog up, which shows no input box: on a Summarize row the message
 * and its Enter would go to the add-context field and summarize the conversation. Any other dialog Claude draws in the
 * box's place (`/model`'s list, `/add-dir`'s confirmation, an approval or a question no reader made out) is told by
 * Claude's own PID record, which says what it waits on: nothing is typed into it either, by the first read or the last.
 * `reads` collects each plain read, also of a box that moved and is thrown for.
 */
export async function claudeBoxReads(paneId: string, reads: string[] = []): Promise<[string, string | null]> {
  const before = await claudePlainRead(paneId, reads);
  if (!claudeInputDraft(before, null)) return [before, null];
  const scrollBefore = await paneScrollInfo(paneId);
  // a viewport scrolled into the history (any client's scroll is every client's) shows no live box:
  // the history's last rows do, colors included, so Claude's grey suggestion is still told from a draft
  if (scrollBefore !== null && scrollBefore.offset_from_bottom > 0) {
    const recent = async (): Promise<string> => (await paneRead({ paneId, source: "recent", format: "ansi", lines: scrollBefore.viewport_rows })).text;
    const colors = await recent();
    const live = await claudePlainRead(paneId, reads);
    // read again last, after the live screen: equal words do not prove equal colors (a suggestion
    // accepted with Tab keeps its words), so any change across the reads refuses as a draft does.
    const colorsAfter = await recent();
    if (historyEndShowsLive(colors, colorsAfter, [before, live])) return [live, colors];
    if (claudeRewindOpen(Bun.stripANSI(colorsAfter))) throw new HerdrError("rewind_dialog_open", CLAUDE_REWIND_OPEN_MESSAGE);
    throw new ClaudeBoxMovedError(null, undefined, claudeSendAnywayBox(live), claudeRefusalMessage(live));
  }
  const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  const scrollAfter = await paneScrollInfo(paneId);
  const live = await claudePlainRead(paneId, reads);
  if (viewportShowsLive(scrollBefore, scrollAfter, colors, before, live)) return [live, colors];
  // the colored and the plain reads lay out the rows above the box apart (#4321): its colors count from its top rule
  // down, and only if a colored read taken last, after the live one, is the same, colors included: a suggestion
  // accepted with Tab keeps its words and changes only its colors
  const boxRows = claudeBoxRows(live);
  if (!viewportShowsLive(scrollBefore, scrollAfter, colors, before, live, boxRows)
    && !(scrollBefore === null && scrollAfter === null && capabilities().attach === "hc"
      && samePlainBottom(before, live, boxRows) && hcWrappedAboveClaudeBox(colors, live, boxRows))) return [live, null];
  const colorsAfter = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
  return [live, sameAnsiBottom(colorsAfter, colors, boxRows) ? colors : null];
}

/**
 * One plain read of Claude's live screen, added to `reads` when it shows anything new. Throws while the rewind dialog, or
 * a dialog Claude's own record names, stands in the box's place.
 */
async function claudePlainRead(paneId: string, reads: string[]): Promise<string> {
  const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
  if (screen === reads.at(-1)) return screen;
  reads.push(screen);
  if (claudeRewindOpen(screen)) throw new HerdrError("rewind_dialog_open", CLAUDE_REWIND_OPEN_MESSAGE);
  await refuseClaudeDialog(paneId, screen);
  return screen;
}

/**
 * Refuses a send to a screen that shows no Claude input box while Claude's PID record says it waits on a dialog. A
 * lookup that fails says nothing: the send goes on as it did without this check, and no write was tried. herdr's
 * detection read of a short pane reaches up into the history above the live screen (herdr 0.9.5): a box drawn there,
 * not within the viewport's rows from the bottom, is an older one, and the record is read.
 */
async function refuseClaudeDialog(paneId: string, screen: string): Promise<void> {
  if (await claudeBoxLive(paneId, screen)) return;
  const waiting = await claudeProcesses(paneId).then((processes) => claudeForegroundWaiting(processes), () => null);
  if (waiting !== null) throw new ClaudeDialogRefusal(`Claude Code is waiting in the terminal (${waiting}); answer or close it there, then send`);
}

/** Whether `screen` shows Claude's input box within the viewport's rows from the bottom (refuseClaudeDialog). */
async function claudeBoxLive(paneId: string, screen: string): Promise<boolean> {
  if (claudeInputBoxContent(screen) === null) return false;
  const rows = (await paneScrollInfo(paneId).catch(() => null))?.viewport_rows;
  // claudeBoxRows counts to the last row with text: the blank rows under it are on the live screen too
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  let blank = 0;
  while (blank < lines.length && lines[lines.length - 1 - blank]!.trim() === "") blank++;
  return rows === undefined || (claudeBoxRows(screen) ?? 0) + blank <= rows;
}

/**
 * Whether the dialog a send was refused for (ClaudeDialogRefusal) has closed: Claude draws its input box at the live
 * bottom again, where the dialog was, and a send goes on whatever the PID record says. A record that names no dialog is
 * no proof: one that cannot be read says so too. Rejects when the screen cannot be read.
 */
export async function claudeDialogClosed(paneId: string): Promise<boolean> {
  return claudeBoxLive(paneId, (await paneRead({ paneId, source: "detection", format: "text" })).text);
}

/**
 * `agent_blocked` for a dialog Claude's PID record names (refuseClaudeDialog). herdr reports Claude at rest under it and
 * says nothing when it closes, so a queued message refused for it is tried again once the dialog has closed.
 */
export class ClaudeDialogRefusal extends HerdrError {
  constructor(message: string) { super("agent_blocked", message); }
}

/** How often a queued message refused for a Claude dialog reads the screen again. */
export const CLAUDE_DIALOG_POLL_MS = 2_000;
/** How long that message reads it before it is left to the pane's next status event. */
export const CLAUDE_DIALOG_WAIT_MS = 10 * 60_000;

/**
 * Claude puts the chat's last message back as typed text when the send right after it is cancelled.
 * Two Esc presses empty that copy; Ctrl+C would arm "press Ctrl-C again to exit".
 * An `automatic` send (a queued message, whether the drain or its own request types it) refuses over that copy too: the user stopped
 * that send, and the composer gets it back only from its next prompt read, seconds after the drain.
 * `authorize` throws once the sender may no longer send: it is asked before each Esc, and again
 * right before herdr is written to. A send with less than RESTORED_CLEAR_RESERVE_MS left before its
 * `deadline` clears nothing: it would erase the copy, then time out without sending. The Esc presses are `writer`'s, the
 * send's own (a queued message's pending writer, a composer send's connection).
 */
export async function freeClaudeBox(writer: Writer, paneId: string, working: boolean, authorize: () => void, deadline: number, automatic = false, sent = lastChatSubmitted(paneId),
  target = localClaude("claude") ? claudeWriteTarget(paneId, claudeGeneration(paneId)) : undefined, withheld = false): Promise<void> {
  let refused: unknown;
  const allowed = (): boolean => { try { authorize(); return target?.current() !== false; } catch (error) { refused = error; return false; } };
  const writerRefusal = () => writer.kind === "ovis" ? writer.targetGuard?.refusal?.() : undefined;
  const refusal = (error: unknown): never => { throw refused ?? writerRefusal() ?? error; };
  const [live, colors] = await claudeBoxReads(paneId);
  if (!claudeInputDraft(live, colors)) return;
  const box = claudeDraftRows(live);
  const typed = claudeRestoredDraft(live, colors, sent, true) !== null;
  if (box === null || working || automatic || (!typed && (withheld || !await restoredPaste(paneId, live, sent)))) {
    throw new InputDraftError(claudeClearableDraft(live, colors), undefined, claudeSendAnywayBox(live), claudeRefusalMessage(live));
  }
  const confirm = target ? () => target.confirm(() => claudeInputReady(paneId, undefined, { restored: box })).catch(() => false) : undefined;
  // Claude's records were read meanwhile: the box they were checked for must still be the one the Esc presses clear
  if (!typed) {
    const [now] = await claudeBoxReads(paneId);
    if (claudeDraftRows(now) !== box) throw new InputDraftError(null, undefined, claudeSendAnywayBox(now), claudeRefusalMessage(now));
  }
  if (deadline - Date.now() < RESTORED_CLEAR_RESERVE_MS) throw new HerdrError("submit_timeout", "Too little time was left to clear Claude Code's input box and send; nothing was typed");
  // the read proved the box holds the copy: a lone Esc on an EMPTY box would open Claude's
  // rewind dialog instead
  const esc = withFinalConfirm(writer, confirm);
  authorize();
  await inputController.sendKeys(esc.writer, paneId, ["esc"], { guard: allowed, confirm: esc.confirm }).catch(refusal);
  // fixed wait: Claude Code takes the second Esc only after a gap
  await Bun.sleep(RESTORED_CLEAR_GAP_MS);
  authorize();
  await inputController.sendKeys(esc.writer, paneId, ["esc"], { guard: allowed, confirm: esc.confirm }).catch(refusal);
  // fixed wait: the box redraws after the two Esc presses before it reads empty
  await Bun.sleep(RESTORED_CLEAR_SETTLE_MS);
  if (claudeInputDraft(...await claudeBoxReads(paneId))) throw new HerdrError("input_draft", CLAUDE_INPUT_DRAFT_MESSAGE);
}

/** Whether the screen alone shows Claude's live prompt: its box, or the prompt of a Claude without one, with nothing behind it. */
async function visibleClaudePrompt(paneId: string, screen: string): Promise<boolean> {
  return (claudeReaderPrompt(screen) === "❯" || (claudeInputBoxContent(screen)?.startsWith("❯") === true && await claudeBoxLive(paneId, screen)))
    && (await paneRead({ paneId, source: "detection", format: "text" })).text === screen;
}

export const claudeNotReady = (): HerdrError => new HerdrError("agent_not_ready", "Wait for Claude to finish starting before sending.");

async function claudeInputFault(pane: HerdrPane): Promise<HerdrError | undefined> {
  if (pane.agent_status === "blocked") return new HerdrError("agent_blocked", "Claude is waiting for an answer in the terminal.");
  if (pane.agent_status === "working" || isAgentAtRest(pane.agent_status)) return undefined;
  // Claude 2.1.284 and 2.1.286 can leave hc at unknown even after drawing their input box.
  if (pane.agent_status === "unknown" && capabilities().agents === "reported") {
    const screen = (await paneRead({ paneId: pane.pane_id, source: "detection", format: "text" })).text;
    if (await visibleClaudePrompt(pane.pane_id, screen)) return undefined;
  }
  return claudeNotReady();
}

export async function claudeInputReady(paneId: string, cols: number | undefined, expected?: ClaudeInput): Promise<boolean> {
  return (await claudeInputLook(paneId, cols, expected)).says === "ready";
}

/**
 * The two halves of withFinalConfirm for a queued message's paste (`pasted` null) and its Enter, each of which waits for
 * Claude to finish drawing while `still` lets it. `refusedAt` names a write they refused, for the log.
 */
export function claudePasteDrawn(target: ReturnType<typeof claudeWriteTarget>, redraw: ClaudeRedraw, paneId: string, cols: () => number | undefined, pasted: string | null, still: () => boolean, watch: PasteWatch) {
  let look: ClaudeInputLook | "target" = "target";
  return {
    refusedAt: (): string => `claude-${pasted === null ? "paste" : "enter"}-${look === "ready" ? "target" : look}`,
    confirm: (): Promise<boolean> => {
      look = "target";
      if (pasted === null) watch.start();
      return target.confirm(async () => {
        look = "refused";
        look = (await claudeInputLook(paneId, cols(), pasted === null ? undefined : { pasted, watch }, false, redraw)).says;
        return look === "ready";
      }).catch(() => false);
    },
    ask: (whole: () => Promise<boolean>): Promise<boolean> =>
      redraw.passes(async () => claudeCheckSays(await whole(), look === "target" ? "refused" : look, target.rewritten()), still),
  };
}

/**
 * One look at Claude's box: reads the screen, tells what each read shows and leaves the answer to claudeLookSays. `redraw`
 * is the send's own, which looks again after a redraw. `needsBox`: only a `❯` box on the live screen, or the empty
 * prompt of a Claude without one, can take the paste. `box` is what the last read showed. Throws for a dialog or the
 * rewind list (claudePlainRead).
 */
async function claudeInputLook(paneId: string, cols: number | undefined, expected?: ClaudeInput, needsBox = false, redraw?: ClaudeRedraw): Promise<{ says: ClaudeInputLook; box: ClaudeBox }> {
  const reads: string[] = [];
  const [live, colors] = await claudeBoxReads(paneId, reads).catch((error: unknown): [null, null] => {
    if (redraw && error instanceof ClaudeBoxMovedError) return [null, null];
    throw error;
  });
  const own = expected && "pasted" in expected && !expected.over ? expected : undefined;
  const tall = live !== null && own?.watch ? await claudeTallRead(paneId, live, own.pasted, own.watch) : undefined;
  const screen = await claudePlainRead(paneId, reads);
  // the colours were read with `live`, and say nothing about a read that shows another box
  const asLive = (read: string): boolean => live !== null && samePlainBottom(live, read, claudeBoxRows(read));
  const prompt = claudeReaderPrompt(screen);
  const settled = asLive(screen) && claudeBoxWords(screen) !== "" && (!needsBox
    || (((expected ? prompt !== null : prompt === "❯") || !!tall || await claudeBoxLive(paneId, screen)) && await claudePlainRead(paneId, reads) === screen));

  const pasted = expected && "pasted" in expected ? expected.pasted : undefined;
  const shown = reads.map((read) => {
    const its = asLive(read) ? colors : null;
    const words = (own && claudePasteCut(read, own.pasted)?.words) ?? claudeBoxWords(read, redraw?.past);
    // a prompt without a box is read without its colours
    const unknown = its === null && (claudeInputDraft(read, null) || (words !== "❯" && claudeReaderPrompt(read) !== null));
    return { words, typed: unknown ? null : claudeInputDraft(read, its), box: maskedPrompt(read, cols) ? "waits" as const : claudeBox(read, its, pasted) };
  });
  const last = shown.at(-1)!;
  if (pasted !== undefined) for (const { words, typed } of shown) redraw?.shows(words, typed);
  const says = claudeLookSays({
    at: pasted === undefined ? "paste" : "Enter",
    over: expected !== undefined && (!("pasted" in expected) || !!expected.over),
    reads: shown.map(({ box }) => box),
    settled,
    typed: last.typed,
    holds: expected !== undefined && claudeBoxHolds(screen, colors, expected, redraw, tall),
    again: redraw?.waited === true,
  });
  if (redraw && !expected && says === "ready") {
    redraw.untyped(last.words);
    redraw.past = claudeReaderPast(screen);
  }
  return { says, box: last.box };
}

/** The chat's own last message, which Claude put back folded into one paste placeholder, by Claude's own records (#3563). */
async function restoredPaste(paneId: string, live: string, sent: string | null): Promise<boolean> {
  const box = claudeInputBoxContent(live);
  if (sent === null || box === null || !foldedPlaceholder(box, true)) return false;
  return claudeRestoredPaste((await paneProcessRoots(paneId, "claude")).processes?.foreground_processes ?? [], box, sent);
}

/**
 * A masked prompt on `screen` at any width it could be wrapped at. A send need not be attached, and an attachment's width
 * can change during the read, so the widths tried are every one at which the row above the last reaches the right edge
 * (secretPrompt joins only such a row): fail closed rather than trust a width the screen was not drawn at.
 */
function maskedPromptAtAnyWidth(screen: string): boolean {
  const rows = screen.split(/\r?\n/u);
  while (rows.length > 0 && !rows.at(-1)!.trim()) rows.pop();
  const above = displayWidth(rows.at(-2)?.trimEnd() ?? "");
  return [Infinity, ...(above > 0 ? [above, above + 1] : [])].some((columns) => secretPrompt(screen, columns) !== null);
}

export function maskedPrompt(screen: string, cols: number | undefined): boolean {
  return cols === undefined ? maskedPromptAtAnyWidth(screen) : secretPrompt(screen, cols) !== null;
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
  verified?: Pick<PendingIdentity, "agent" | "terminalId" | "omoSession"> | undefined;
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
   * one (ServedTurn).
   */
  async function submitText(paneId: string, text: string, payload: string, arrivedAt: number,
    fromTerminal = false, authorize: () => void = () => {}, submission: Submission = {},
  ): Promise<{ readonly over: Promise<boolean>; readonly task?: HarnessTask } | void> {
    const { clearDraft, confirmation, sendAnyway = false, agentOnly = false, sendNow = false,
      afterWriteFailure, writer = ovisWriter("composer"), expectedTarget, withheld } = submission;
    let activeWriter: Writer = writer;
    const submittedClaude = "submittedClaude" in submission ? submission.submittedClaude : claudeGeneration(paneId);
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
        const agyTarget = submission.agySelection
          ?? (submission.agyBound ? (identity?.agent === "agy" ? null : undefined)
            : identity?.agent === "agy" ? await agySelection(paneId) : undefined);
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
            if (secretPrompt(reads[0], attachments.get(paneId)?.cols) !== null
              || parseInteractivePrompt("claude", reads[0], null, true, [], heldCandidate(paneId)) !== null
              || registry.waits("claude", reads[0]) || current.agent_status === "blocked") {
              throw new HerdrError("agent_blocked", "The terminal is waiting for an answer; its draft was not cleared");
            }
            if (current.agent_status !== "working" && !isAgentAtRest(current.agent_status)) {
              throw new HerdrError("agent_not_ready", "The agent's current input state is not known");
            }
          };
          if (clearDraft !== undefined) await clearScreenReady();
          // Send it names the terminal's draft as the message itself. An empty box can mean it
          // was already sent there; only Clear it and send of different text may continue.
          if (clearDraft !== undefined && text === clearDraft && claudeInputEmpty(...reads)) {
            throw new HerdrError("agent_not_ready", "The named draft is no longer in Claude Code's input box; nothing was cleared or sent");
          }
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
              await inputController.sendKeys(clear.writer, paneId, CLAUDE_CLEAR_INPUT_KEYS, { guard: allowed, confirm: clear.confirm });
            } catch (error) {
              if (error instanceof HerdrError && error.code === "cancelled") inTime(reserve);
              throw error;
            }
            clearedDraft = true;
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
        const sent = closeBackslash(agent, switched);
        sentText = sent;
        payload = switched === text ? closeBackslash(agent, payload) : sent;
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
          let look: ClaudeInputLook = "refused";
          const confirm = (expected?: ClaudeInput) => {
            look = "refused";
            return target.confirm(async () => {
              const live = await paneGet(paneId);
              requireTarget(live);
              if (live.terminal_id !== selected.terminal_id || live.agent !== "claude") return false;
              // herdr-core with no status goes by the box on the screen alone, which the look reads
              const noStatus = live.agent_status === "unknown" && capabilities().agents === "reported";
              const fault = noStatus ? undefined : await claudeInputFault(live);
              if (fault) { look = "refused"; refused = fault; return false; }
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
            return claudeCheckSays(await confirmed(), look, target.rewritten());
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
          redraw.waited = false;
          const sentAt = Date.now();
          const enterTarget = withFinalConfirm(activeWriter, () => confirm({ pasted: message, over, watch }), drawn(1));
          try { await inputController.sendKeys(enterTarget.writer, paneId, ["Enter"], { confirm: enterTarget.confirm, guard: () => allowed() && watch.stillVouches() }); }
          catch { throw identity ? new WithheldEnterError(identity, message) : new HerdrError("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE); }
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
          if (agyTarget !== undefined && agyTarget !== await agySelection(paneId)) {
            throw withCheck(new HerdrError("pending_target_changed", "The pane changed. Check the agent session before sending."), "agy-selection-changed-prompt");
          }
          inTime();
          const sentAt = Date.now();
          const confirm = codexTarget ? confirmTarget : agyTarget === undefined ? undefined : async () => {
            if (agyTarget === await agySelection(paneId).catch(() => null)) return true;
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
          // a message for an agent alone (#511) is never typed into what is there once the agent has gone
          if ((agentOnly || agyTarget !== undefined) && (error.code === "agent_not_found" || error.code === "agent_not_ready")) throw new HerdrError("agent_not_ready", NO_AGENT_MESSAGE);
          // nor typed past a collapsed queue: herdr cannot type only if the agent still runs, and Codex may exit first
          const queuedOnly = !agentOnly && error.code === "agent_blocked" && await blockedOnlyByCodexQueue(paneId);
          if (error.code !== "agent_not_found" && error.code !== "agent_not_ready" && !queuedOnly) throw error;
        }
      }
      if (fromTerminal && !sentText.includes("\n") && sentText.length > TYPED_LINE_MAX) {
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
      const beforePaste = pickerAgent !== undefined && pickerAgent !== "codex" ? await freeAgentPicker(paneId, pickerAgent) : undefined;
      inTime();
      await settlePaste(inputController.sendText(activeWriter, paneId, shaped, { guard: fromTerminal ? mayType : mayStart, confirm: codexTarget ? confirmTarget : undefined }).catch(firstWriteFailure));
      if (pickerAgent !== undefined) {
        try {
          if (pickerAgent === "codex") await freeCodexInput(paneId);
          else {
            const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
            if (agentPickerWaits(pickerAgent, screen) && (pickerAgent !== "devin" || beforePaste === undefined
              || agentPickerWaits(pickerAgent, withoutEchoedDevinDraft(beforePaste, screen, sentText)))) {
              throw new HerdrError("agent_blocked", AGENT_PICKER_MESSAGE);
            }
          }
        } catch (error) {
          if (!(error instanceof HerdrError)) throw error;
          throw new HerdrError("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
        }
      }
      const sentAt = Date.now();
      let enterAttempted = false;
      try {
        authorize();
        enterAttempted = true;
        await inputController.sendKeys(activeWriter, paneId, ["Enter"], { guard: mayType, confirm: codexTarget ? confirmTarget : undefined });
      } catch (error) {
        const enterWithheld = !enterAttempted
          || (error instanceof HerdrError && error.code === "cancelled")
          || refusedFirstWrite(error);
        if (enterWithheld && activeWriter.kind === "ovis" && activeWriter.targetGuard) {
          throw new HerdrError("submit_partial", FALLBACK_ENTER_WITHHELD_MESSAGE);
        }
        refusal(error);
      }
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
