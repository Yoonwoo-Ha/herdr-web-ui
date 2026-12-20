import { remember } from "../platform/remember.ts";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { open, stat } from "node:fs/promises";
import type { HerdrPane, InteractivePrompt, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { OVIS_CODEX_SOURCE } from "../../../packages/protocol/live-session.ts";
import { labelledAgent } from "../../../packages/protocol/supported-agents.ts";
import { ompTranscriptPath, paneRunsOmo } from "./transcript-paths.ts";
import { ConversationNotStarted } from "../agents/common/conversation-shared.ts";
import { codexTranscriptPath, paneCodexHomePlaced, rolloutThread } from "../agents/codex/codex.ts";
import { type QueuedQuestion, unansweredCodexQuestions } from "../agents/codex/codex-questions.ts";
import { HerdrError, paneRead, paneScrollInfo } from "../herdr/client.ts";
import { ovisWriter, admitted, inputController, inputLedger } from "../terminal/input-ledger.ts";
import { piTranscriptPath } from "../agents/pi/pi.ts";
import type { OmoAsks } from "../agents/common/omo-ask.ts";
import { ompCallPrompt, ompFormPrompt, ompMarkdownPrompt, ompStepPrompt } from "../agents/omp/omp-ask.ts";
import { ompFormOnScreen, ompFormTextareaFocus } from "../dialogs/omp-form.ts";
import { withGjcFallback } from "./gjc-ask.ts";
import { bindPiAsk, piAskUserPrompt } from "../agents/pi/pi-ask-bridge.ts";
import { jsonResponse } from "../platform/http.ts";
import { claudePlanFile } from "../agents/claude/claude-plan.ts";
import { showsHeldQuestion } from "../agents/claude/claude-question.ts";
import { heldBody, type ApprovalDialog, type ApprovalHub } from "../approvals/hub.ts";
import { servedSelection } from "../approvals/codex.ts";
import { cmdPending } from "../approvals/cmd-card.ts";
import { listPendingPermissions, listPendingQuestionForms, openCodePermissionsRead, openCodeService, withShellInput } from "../agents/opencode/opencode-service.ts";
import { opencodeSessionId } from "../agents/opencode/opencode.ts";
import { agentPickerWaits, registry, SCREEN_READ_AGENTS } from "../dialogs/registry.ts";
import { KEY, type OmoAsk, type ParsedPrompt, type PromptDraft, cleanLine, findLastIndex, finishPrompt, isDivider, own, parsedByPublicPrompt, publicPrompt } from "../dialogs/shared.ts";
import { liveScreen, parsePrompt } from "../dialogs/live.ts";
import { servedPagedQuestion } from "../agents/codex/codex-question.ts";
import { codexAsyncAnswered, codexAsyncAnswerMatches, codexPagedQuestionOpen } from "../dialogs/codex.ts";
import { agyCardPending } from "../dialogs/agy.ts";
import { sameText } from "../dialogs/omo.ts";
import { OMP_REVIEW_HINT_RE, OMP_TABS_HINT_RE } from "../dialogs/omp.ts";
import { openCodePermissionPrompt } from "../dialogs/opencode.ts";
import { pendingPiQuestionnaires } from "../agents/pi/pi-questionnaire.ts";
import { isPiQuestionnaireScreen, parsePiQuestionnaire, piQuestionnaireOf } from "../dialogs/pi-questionnaire.ts";
import { parsePiAsk } from "../dialogs/pi-ask.ts";
import { parseFallbackPrompt } from "../dialogs/fallback.ts";
import { titleStatus } from "../../../packages/hc/agent-identity.ts";
import { recordFor, recordRequest, withAgentRecord } from "./record-cards.ts";
import { SUGGESTION_READ_MS, claudeHeldIsGrey, claudeInputBoxContent, viewportShowsLive } from "../agents/claude/claude-input.ts";
import { OMO_FORM_RE, omoAskOf, omoAsksFor } from "../agents/omo/omo-questions.ts";
import type { AnswerClock } from "./answer-time.ts";
import { codexQueuedPrompt, queuedQuestionCount, queueSources } from "../agents/codex/codex-queue.ts";
import { agreedThread, paneLocalCodex, shownThread, threadRollout } from "../agents/resume-report.ts";
import { processStartIdentity } from "../platform/process-start.ts";
import { rolloutHeader } from "../agents/codex/codex-rollout-paths.ts";
import { agySelection } from "./agy-selection.ts";
import { selectionCurrent } from "./selection-current.ts";
import { claudePaneTarget, selectedClaudePane } from "../agents/claude/claude-selection.ts";
import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import { approvalHub, chatSent, heldCandidate, heldCandidates } from "./command-sends.ts";
import { agyAskSeen, answersUnderWay, answerTurns, appliedClaudeReads, asked, askings, contentId, defaultOpenCodeState, FALLBACK_LOGGED_MAX, fallbackLogged, FORM_SETTLE_MS, formsAnswered, type OmpLookups, ompLookups, openCodeClosed, promptEpoch, QUEUE_ROLLOUT_MS, queueFronts, queueRollouts, trustsAnswered, waitingAskingId } from "./prompt-askings.ts";
import { hermesOwnsInput, idleShellHoldsInput, kiroOwnsInput, ompAskReader, ompOwnsInput, piAskReader, piAskRefusesKeys, piOwnsInput } from "./prompt-answer-keys.ts";

/**
 * Codex 0.156 holds the questions it asked with request_user_input_async in a queue above
 * its main prompt, collapsed to "? 2 questions / alt+↑ to answer", and herdr reports the
 * agent blocked meanwhile. Yet the main prompt has the input and takes a message (Codex
 * then drops the questions). True only for that collapsed queue with the main prompt (›)
 * right under it and no other prompt on screen: an open question (its "enter submit …
 * skip" hint) or an approval below the queue holds the input itself.
 */
export function codexQuestionsCollapsed(screen: string): boolean {
  return parsePrompt("codex", screen) === null && queuedQuestionCount(screen) > 0;
}

/**
 * `omoAsk`: the call an omo pane's session waits on (pendingOmoAsk), for its form's own text.
 * `omoTrusted` false: an omo form on the screen counts only when that call matches it.
 */
/** `sent`: what the chat last sent to the pane, and `working`: whether its agent is under a turn, for a message Claude Code holds back (parseClaudeHeld) */
export function parseInteractivePrompt(agent: string, screen: string, omoAsk: OmoAsk | null = null, omoTrusted = true, omoOpen: OmoAsk[] = [], sent: string | null = null, working = false): InteractivePrompt | null {
  const reader = agentDriver(agent).prompt;
  const parsed = reader ? reader.parse(screen, omoAsk, omoTrusted, omoOpen, sent, working)
    : parsePrompt(agent, screen, omoAsk, omoTrusted, omoOpen, sent, working);
  return parsed ? publicPrompt(parsed) : null;
}

let claudeReads = 0;

/**
 * Claude's own input box ending the screen: a `❯` or bash `!` row between the last two rules, and
 * only Claude's footer under them (as parseClaudeHeld reads the box). A list's cursor row (`❯ 1.`)
 * between two rules, or a dialog drawn under the box, is no input box.
 */
function claudeInputBoxEndsScreen(screen: string): boolean {
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const bottom = findLastIndex(lines, (line) => isDivider(line));
  const footer = lines.slice(bottom + 1).map(cleanLine).filter(Boolean);
  if (bottom < 0 || footer.length > 8 || footer.some((line) => line.startsWith("❯"))) return false;
  const content = claudeInputBoxContent(screen) ?? "";
  return /^[❯!]/.test(content) && !/^❯\s*\d+\./.test(content);
}

// A live OmO call can own the prompt in a pane herdr labels Claude.
export function claudeCardTarget(pane: HerdrPane, prompt: InteractivePrompt | null) {
  return prompt && parsedByPublicPrompt.get(prompt)?.omoQuestion ? undefined : claudePaneTarget(pane);
}

export async function readPrompt(paneId: string, codexHome?: string, openCodeStateDir?: string, openCodeState = defaultOpenCodeState, signal?: AbortSignal, settling?: (prompt: InteractivePrompt | null) => boolean): Promise<{ agent: string; status: string; prompt: InteractivePrompt | null; pane: HerdrPane; panes: HerdrPane[]; snapshot: SessionSnapshot; screen?: string | undefined; stale?: boolean; inputUnverified?: true | undefined; agyTarget?: string | undefined }> {
  const epoch = promptEpoch, before = openCodeState.checkpoint();
  const snapshot = await openCodeState.snapshot();
  if (epoch !== promptEpoch) throw new HerdrError("pane_not_found", "The terminal server was replaced");
  const { panes } = snapshot;
  for (const store of [fallbackLogged, askings, appliedClaudeReads, answerTurns, heldCandidates, chatSent, agyAskSeen]) {
    for (const id of store.keys()) if (!panes.some(pane => pane.pane_id === id)) store.delete(id);
  }
  openCodeState.reconcile(panes, before);
  const raw = panes.find((candidate) => candidate.pane_id === paneId);
  if (!raw) throw new HerdrError("pane_not_found", `pane ${paneId} not found`);
  const agent = labelledAgent(raw.agent) ?? "";
  const status = waitStatus(raw, agent);
  const turns = answerTurns.get(paneId) ?? 0, claudeRead = agent === "claude" ? ++claudeReads : 0;
  const occurrence = claudeRead === 0 ? undefined : askings.get(paneId)?.n;
  // A pane read addresses the terminal, not a conversation. Bracket the entire read, including fallback parsing.
  const beforeAgy = agent === "agy" ? await agySelection(paneId) : undefined;
  const pane = agent === "claude" ? await selectedClaudePane(raw) : raw;
  const known = await readKnownPrompt(paneId, pane, agent, codexHome, panes, openCodeStateDir, openCodeState, signal, true);
  if (epoch !== promptEpoch || known.stale) return { agent, status, prompt: null, pane, panes, snapshot, stale: true };
  const fallback = await fallbackCard(paneId, agent, status, known);
  const agyTarget = (fallback ?? known).prompt ? beforeAgy : undefined;
  if (agyTarget === null || (agyTarget !== undefined && await agySelection(paneId) !== agyTarget)) {
    return { agent, status, prompt: null, pane, panes, snapshot, stale: true };
  }
  const drawn = fallback ? fallback.prompt : known.prompt;
  const target = claudeCardTarget(pane, drawn);
  if (target && drawn && !await target.confirm()) {
    return { agent, status, prompt: drawn, pane, panes, snapshot, screen: fallback?.screen ?? known.screen,
      inputUnverified: true, stale: epoch !== promptEpoch || pane.agent_session?.selection !== undefined };
  }
  if (epoch !== promptEpoch || !selectionCurrent(pane)) return { agent, status, prompt: null, pane, panes, snapshot, stale: true };
  const selection = agyTarget ?? pane.agent_session?.selection;
  if (claudeRead !== 0) {
    let obsolete = signal?.aborted === true;
    if (!obsolete && claudeRead < (appliedClaudeReads.get(paneId) ?? 0)) {
      const shown = fallback === null ? known.prompt : fallback.prompt;
      const asking = askings.get(paneId);
      // A poll overtaking an answer to the exact same occurrence must not refuse that answer.
      obsolete = shown === null || asking === undefined || asking.n !== occurrence
        || asking.content !== shown.id || (answerTurns.get(paneId) ?? 0) !== turns;
    } else if (!obsolete && !answersUnderWay.has(paneId) && (answerTurns.get(paneId) ?? 0) === turns) {
      // Like asked(), only publish reads outside an answer. A poll of an intermediate tab
      // must not supersede the answer's own read verifying that tab.
      appliedClaudeReads.set(paneId, claudeRead);
    }
    if (obsolete) return { agent, status, prompt: null, pane, panes, snapshot, stale: true };
  }
  if (!fallback) {
    fallbackLogged.delete(paneId);
    const prompt = settling?.(known.prompt) ? known.prompt : asked(paneId, known.prompt, turns, selection);
    return { agent, status, prompt, pane, panes, snapshot, screen: known.screen, inputUnverified: known.inputUnverified, agyTarget };
  }
  if (!fallback.prompt) {
    fallbackLogged.delete(paneId);
    const prompt = settling?.(null) ? null : asked(paneId, null, turns);
    return { agent, status, prompt, pane, panes, snapshot, screen: fallback.screen };
  }
  if (settling?.(fallback.prompt)) {
    return { agent, status, prompt: fallback.prompt, pane, panes, snapshot, screen: fallback.screen, inputUnverified: known.inputUnverified };
  }
  const prompt = asked(paneId, fallback.prompt, turns, selection)!;
  if (!fallbackLogged.has(paneId) && fallbackLogged.size < FALLBACK_LOGGED_MAX) {
    fallbackLogged.add(paneId);
    console.warn(`prompt: ${agent} pane ${paneId} is blocked on a screen no reader knows; fallback card (${prompt.options.length} options)`);
  }
  return { agent, status, prompt, pane, panes, snapshot, screen: fallback.screen, inputUnverified: known.inputUnverified, agyTarget };
}

/**
 * The pane's status as its agent says it: Letta says it waits for the user's approval only in its own title
 * (agent-identity.ts `titleStatus`), which herdr-core does not take for a status, as the session's rows do.
 */
function waitStatus(pane: HerdrPane, agent: string): HerdrPane["agent_status"] {
  return titleStatus(agent, pane.terminal_title) === "blocked" ? "blocked" : pane.agent_status;
}

/**
 * How long an Antigravity question's key hint may end the screen, its question not read whole, before the generic card
 * answers it (agyCardPending `ask`): a frame drawn in part is whole a read or two later (the prompt monitor reads every
 * 500 ms), a question taller than the pane, its header scrolled off, never is.
 */
const AGY_DRAW_MS = 1_500;

function agyAwaitsDraw(paneId: string, screen: string): boolean {
  const pending = agyCardPending(screen);
  if (pending !== "ask") agyAskSeen.delete(paneId);
  if (pending !== "ask") return pending === "box";
  const since = agyAskSeen.get(paneId) ?? Date.now();
  agyAskSeen.set(paneId, since);
  return Date.now() - since < AGY_DRAW_MS;
}

async function fallbackCard(paneId: string, agent: string, status: string | undefined, known: { prompt: InteractivePrompt | null; screen?: string | undefined; suppressFallback?: true }): Promise<{ prompt: InteractivePrompt | null; screen: string } | null> {
  if (known.prompt !== null || status !== "blocked") agyAskSeen.delete(paneId);
  // A custom form just answered can close before Herdr stops reporting blocked. Its hint may
  // outlive the widget, but that is no input to offer as fallback keys. Known next steps still
  // show immediately; only an unrecognized screen waits for this bounded settling window.
  const settling = Date.now() - (formsAnswered.get(paneId) ?? 0) < FORM_SETTLE_MS;
  if (known.prompt !== null || known.suppressFallback || !agent || settling) return null;
  // herdr reports some agents at rest under a picker of their own (their folder trust at start): read only for agents
  // no reader knows, the one pass that may show the card while herdr says no answer is waited for
  if (status !== "blocked" && SCREEN_READ_AGENTS.has(agent)) return null;
  const screen = known.screen ?? await liveScreen(paneId);
  if (status !== "blocked" && !agentPickerWaits(agent, screen)) return null;
  // Codex's collapsed question queue reads blocked while its main prompt takes a message; a
  // model list of Claude Code's or Codex's that no reader could read is left to the terminal
  // (registry.waits); Claude's own input box (a `❯` or bash `!` row between the last two rules)
  // ending the screen is no dialog: herdr says blocked a moment before Claude draws its panel,
  // and for a second or two after it closes
  if ((agent === "codex" && codexQuestionsCollapsed(screen)) || registry.waits(agent, screen)
    || (agent === "omp" && ompFormOnScreen(screen))
    || (agent === "claude" && claudeInputBoxEndsScreen(screen))
    // nor an Antigravity question before its dialog is drawn whole: its own card follows a read later (agyAwaitsDraw)
    || (agent === "agy" && agyAwaitsDraw(paneId, screen))) return { prompt: null, screen };
  // nor the keys of a dialog Antigravity or Devin left above the shell they exited to
  if ((agent === "agy" || agent === "devin") && (await idleShellHoldsInput(paneId))) return { prompt: null, screen };
  const fallback = parseFallbackPrompt(agent, screen);
  if (agent === "gjc" && parsedByPublicPrompt.get(fallback)?.responder === "fallback-gjc-menu") {
    return { prompt: await withGjcFallback(paneId, fallback, screen, true), screen };
  }
  const card = await withAgentRecord(paneId, agent, fallback, screen);
  return { prompt: card, screen };
}

const OMP_LOOKUP_FAILURES = 3;

async function withOmpMarkdown(paneId: string, cwd: string, prompt: InteractivePrompt, markdown: boolean, lookups: OmpLookups): Promise<{ prompt: InteractivePrompt | null; unverified?: true | undefined; rebind: (prompt: InteractivePrompt) => InteractivePrompt | null }> {
  const parsed = parsedByPublicPrompt.get(prompt);
  if (parsed?.responder !== "omp-question" && parsed?.responder !== "omp-submit" && parsed?.responder !== "omp-form" && !parsed?.nativeSteps) return { prompt, rebind: (card) => card };
  let path = "";
  let open: OmoAsks = [];
  let unverified: true | undefined;
  try {
    if (cwd) {
      path = (await ompTranscriptPath(paneId, cwd)).path;
      open = ompAskReader.read(path);
      remember(lookups, paneId, { path, open, failures: 0 }, 64);
    }
  } catch (error) {
    const last = lookups.get(paneId);
    if (error instanceof ConversationNotStarted || !last || last.failures + 1 >= OMP_LOOKUP_FAILURES) lookups.delete(paneId);
    // A lookup that fails for a moment (a busy herdr, an unreadable /proc): the card keeps the binding (and id) the last
    // lookup gave, and this read authorizes no key, rather than a card with another id that would start a new asking
    else {
      last.failures += 1;
      ({ path, open } = last);
      unverified = true;
    }
  }
  if (parsed?.responder === "omp-form") {
    const form = ompFormPrompt(prompt, open, path);
    return { prompt: form.prompt, unverified: unverified ?? form.unverified, rebind: (card) => ompFormPrompt(card, open, path).prompt };
  }
  const called = ompCallPrompt(prompt, open, path);
  const bound = ompStepPrompt(called.prompt, open, path);
  const rebind = (card: InteractivePrompt): InteractivePrompt => ompStepPrompt(ompCallPrompt(card, open, path).prompt, open, path);
  return { prompt: markdown ? ompMarkdownPrompt(bound, open) : bound, unverified: unverified ?? called.unverified, rebind };
}

/** local patch 27: the thread each pane's Codex process last showed in its status line (queuePath) */
/**
 * local patch 27: a queue Ovis opens itself (openQueuedQuestion) hides the status line its card was read by, until it
 * closes again. Only for that card's own checks, only for OPENING_MS, only for the same Codex process (pid and start,
 * both known) and home, and only while that open queue is what the screen shows, the thread the status line showed as
 * Ovis opened it stands. It ends with the request (a failed or cancelled opening, an answer done) or once the status
 * line shows again after its menu opened.
 */
type Opening = { card: ParsedPrompt; armed: number; opened: boolean; seen?: { owner: string; home: string; shown: { thread: string; held: boolean } } };
const openings = new Map<string, Opening>();
const OPENING_MS = 15_000;

/** Told by openQueuedQuestion before its look and its key, for the card it opens; released by the request that opened it. */
export function armQueueOpening(paneId: string, card: ParsedPrompt): { release(): void } {
  const opening: Opening = { card, armed: Date.now(), opened: false };
  remember(openings, paneId, opening);
  return { release: () => { if (openings.get(paneId) === opening) openings.delete(paneId); } };
}

/** The opening of `card` in `paneId`, ended (the answer to it is done, or it failed): no check of any card uses it again. */
export function releaseQueueOpening(paneId: string, card: ParsedPrompt): void {
  if (openings.get(paneId)?.card === card) openings.delete(paneId);
}
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > 64) map.delete(map.keys().next().value!);
}

async function queuePath(paneId: string, cwd: string, codexHome?: string, card?: ParsedPrompt): Promise<string | null> {
  const store = await paneCodexHomePlaced(paneId, codexHome);
  // local patch 27: a Codex on a daemon another TUI started (codex --team) is often found by neither its environment,
  // a database lock nor an open rollout: its home then from the folder it locks there, its thread from its status line
  // where Chat's reading finds none (agreedThread); the two naming different threads, none
  const front = await paneLocalCodex(paneId).catch(() => null);
  const home = store.placed ? store.home : front?.home ?? null;
  if (home === null) return null;
  const transcript = await codexTranscriptPath(paneId, cwd, home, undefined, false, store.placed && !codexHome);
  const started = front === null ? null : processStartIdentity(front.pid);
  const owner = front === null || started === null ? null : `${front.pid}:${started}`;
  const read = front === null ? null : await shownThread(paneId, home, front.args);
  let shown: { thread: string; held: boolean } | null = read?.kind === "shown" ? read : null;
  const opening = openings.get(paneId);
  const mine = opening !== undefined && card !== undefined && opening.card === card && Date.now() - opening.armed < OPENING_MS;
  if (read?.kind === "shown") {
    // the status line back after the menu opened: the menu closed, and the opening with it
    if (opening?.opened) openings.delete(paneId);
    else if (mine && owner !== null) opening.seen = { owner, home, shown: read };
  } else if (read?.kind === "absent" && mine && opening.seen && owner !== null && opening.seen.owner === owner && opening.seen.home === home
    && parsePrompt("codex", read.screen)?.responder === "codex-async-question") {
    opening.opened = true;
    shown = opening.seen.shown;
  } else if (opening !== undefined && read?.kind !== "absent") {
    // a draft, two ids, a side thread or an unread screen ends what the opening saw: it is not looked at again
    openings.delete(paneId);
  }
  if (read?.kind === "unknown" && transcript === null) return null;
  if (shown === null) return transcript?.path ?? null;
  const toldThread = transcript === null ? null : rolloutThread(transcript.path);
  const thread = agreedThread(toldThread === null ? null : { thread: toldThread, proven: transcript!.how !== "inferred" }, shown);
  if (thread === null) return null;
  return toldThread === thread ? transcript!.path : threadRollout(home, thread);
}

/**
 * local: the rollout of the thread a Codex TUI in this pane shows, as a queued question finds it (queuePath: a proven
 * transcript binding, or the thread its status line names agreeing with it), for a Send now's receipt (core/pending.ts)
 */
export const codexShownRollout = (paneId: string, cwd: string, codexHome?: string): Promise<string | null> => queuePath(paneId, cwd, codexHome);

type QueueTarget = "collapsed" | { menu: ParsedPrompt; cursor: number; draft?: string | undefined; answered?: boolean };

/** A queued key needs both the original rollout and the expected menu, cursor and draft. */
export async function queuedQuestionCurrent(paneId: string, queued: ParsedPrompt, target: QueueTarget): Promise<boolean> {
  const source = queueSources.get(queued);
  if (!source) return false;
  const rollout = () => queuePath(paneId, source.cwd, source.home, queued);
  const matchesScreen = (screen: string): boolean => {
    if (target === "collapsed") return queuedQuestionCount(screen) === source.count;
    // with a draft in its field, the question is read with it, so rows of a draft of several lines (or a
    // free-form question's) are never taken for more of the question
    const shown = target.draft === undefined ? parsePrompt("codex", screen) : codexAsyncAnswered(screen, target.draft);
    if (shown?.responder !== "codex-async-question" || shown.id !== target.menu.id || shown.selectedIndex !== target.cursor) return false;
    return target.draft === undefined ? shown.menuLabels.at(-1) === target.menu.menuLabels.at(-1)
      : codexAsyncAnswerMatches(screen, target.menu, target.draft);
  };
  try {
    const beforeServed = servedSelection(paneId)?.selection;
    const beforeInput = inputLedger.mark(paneId);
    if (await rollout() !== source.path) return false;
    if (rolloutHeader(source.path)?.id !== source.thread) return false;
    const answered = target !== "collapsed" && target.answered === true;
    // the unanswered questions as the lookup starts, in order, and the rollout's last bytes, from a quiet pass
    const first = await steadyRollout(source.path, !answered, source.thread);
    if (first === null) return false;
    const before = first.at, tail = first.tail;
    let asked: string | null = null;
    if (!answered) {
      // Skipping writes no reply. A new call can replace the current question even after a cursor move.
      if (first.unanswered.at(-1)?.key !== source.latest || !first.unanswered.some(question => question.key === source.key)) return false;
      asked = questionKeys(first.unanswered);
    }
    // Resolve the owner after each viewport. Two conversations can show identical menus.
    const ownedScreen = async () => {
      const screen = await liveScreen(paneId);
      return matchesScreen(screen) && await rollout() === source.path ? screen : null;
    };
    if (await ownedScreen() === null) return false;
    if (beforeServed === undefined) {
      // Without a selection token, require a stable viewport across the lookup too: all but the clocks Codex redraws
      // every second while it works (withoutCodexClocks); the editor, the cursor, the queue and the rest compared as they are
      const screen = await ownedScreen();
      const again = screen === null ? null : await ownedScreen();
      if (screen === null || again === null || withoutCodexClocks(again) !== withoutCodexClocks(screen)) return false;
    } else if (!matchesScreen(await liveScreen(paneId))) return false;
    // Only an append is let through: a shorter file, a same-length rewrite or a changed old end is refused
    const last = await steadyRollout(source.path, !answered, source.thread, { size: before.size, tail });
    if (last === null) return false;
    const after = last.at;
    if (before.ino !== after.ino) return false;
    if (after.size < before.size || (after.size === before.size && after.mtimeMs !== before.mtimeMs)) return false;
    // Then every unanswered question, in order, must be what it was: a reply to any of them, or a new one, changes that
    if (!answered && (asked === null || questionKeys(last.unanswered) !== asked)) return false;
    // and nothing written since that pass, such as a reply landing now
    if (!sameStat(after, await stat(source.path))) return false;
    // Another Ovis client's key can precede its repaint.
    return servedSelection(paneId)?.selection === beforeServed && inputLedger.mark(paneId) === beforeInput;
  } catch { return false; }
}

export async function readKnownPrompt(
  paneId: string,
  pane: { cwd?: string | null; agent_status?: string } & Pick<HerdrPane, "agent_session">,
  agent: string,
  codexHome?: string,
  panes: HerdrPane[] = [],
  openCodeStateDir?: string,
  openCodeState = defaultOpenCodeState,
  signal?: AbortSignal,
  markdown: boolean | "record" | "screen" = false,
  /**
   * for a key's verifying read: once every other look of this read is done, the screen is read again as it was
   * read before and parsed with what this read found; a card the screen no longer draws so authorizes no key
   */
  settle: boolean | "editor" | "omp-form-draft" = false,
  ompBindings = ompLookups,
): Promise<{ prompt: InteractivePrompt | null; screen?: string | undefined; stale?: boolean; inputUnverified?: true | undefined; suppressFallback?: true;
  settled?: InteractivePrompt }> {
  if (agent === "cmd" && cmdPending(approvalHub, paneId)) return { prompt: null, suppressFallback: true };
  // no native card (no session herdr reports, no verified v2 service, no pending permission or form): OpenCode
  // v1's own question prompt is read off the screen below (dialogs/opencode.ts, #1386), and the fallback card stands
  // for what no reader knows
  native: if (agent === "opencode") {
    // a card answers the one request it shows, by its id: also for a session only last seen in the pane (#5423)
    const sessionID = opencodeSessionId(pane);
    if (!sessionID) break native;
    const state = openCodeState.begin(paneId, sessionID);
    // only the process service.json names, as /api/info proves it; never a service started here
    const service = await openCodeService(openCodeStateDir, signal, { onWindows: true });
    const config = service?.config ?? null;
    const revision = state.revision;
    const issued = ++state.issued;
    const [forms, permissions] = config ? await Promise.all([
      listPendingQuestionForms(config, sessionID, signal),
      openCodePermissionsRead(service!.version)
        ? listPendingPermissions(config, sessionID, signal).then((listed) => withShellInput(config, listed, state.permissions, signal))
        : null,
    ]) : [null, null];
    if (signal?.aborted || openCodeState.entries.get(paneId) !== state) return { prompt: null, stale: true };
    if (state.revision === revision && issued >= state.applied) {
      state.applied = issued;
      const permissionGone = permissions !== null && state.permissions?.some((held) => !permissions.some((listed) => listed.id === held.id));
      const heldForm = state.listed;
      const formGone = forms !== null && heldForm !== null && !forms.some((listed) => listed.id === heldForm.id);
      if (permissionGone || formGone) {
        openCodeClosed.set(paneId, { sessionID, at: Date.now() });
        if (openCodeClosed.size > 64) openCodeClosed.delete(openCodeClosed.keys().next().value!);
      }
      state.permissions = permissions;
      state.available = forms !== null;
      if (forms !== null) {
        state.listed = forms[0] ?? null;
        if (state.listed === null && state.form !== null) {
          state.draft = undefined;
          state.form = null;
          state.revision++;
        }
      }
    }
    // a pending permission is the card before a form, as the latest read listed it; one a card cannot show whole is
    // left to the fallback card
    const permission = state.permissions?.[0];
    if (permission) {
      const card = openCodePermissionPrompt(permission);
      if (!card) break native;
      return { prompt: publicPrompt(card) };
    }
    const form = state.listed;
    // a request or form answered or cancelled elsewhere (its own terminal, an interrupt): OpenCode's dialog closes a
    // moment before herdr stops reporting blocked, so no fallback card stands in for it meanwhile while this session
    // has nothing else pending, as this read's lists, both read, say
    const closed = openCodeClosed.get(paneId);
    const listsRead = forms !== null && (permissions !== null || !openCodePermissionsRead(service!.version));
    if (!form && listsRead && !state.permissions?.length && closed?.sessionID === sessionID && Date.now() - closed.at < FORM_SETTLE_MS) {
      return { prompt: null, suppressFallback: true };
    }
    if (!form || form.fields.length === 0) break native;

    const identity = JSON.stringify({
      id: form.id, title: form.title,
      fields: form.fields.map(({ key, type, title, description, required, custom, options }) => ({
        key, type, title, description, required, custom,
        options: options?.map(({ value, label, description }) => ({ value, label, description })),
      })),
    });
    if (state.form !== identity) {
      state.draft = undefined;
      state.form = identity;
      state.revision++;
      state.updatedAt = openCodeState.now();
    }
    const draft = state.draft;
    let stepIndex = 0;
    if (draft && draft.formId === form.id) {
      stepIndex = Math.min(draft.stepIndex, form.fields.length - 1);
    }

    const field = form.fields[stepIndex]!;
    const multiSelect = field.type === "multiselect";
    const rawOptions = field.options ?? [];
    const customAllowed = field.custom === true || rawOptions.length === 0;

    let options: PromptDraft["options"];
    let customOptionIndex: number | null = null;

    if (rawOptions.length === 0) {
      options = [{ label: own("Type your answer"), description: null }];
      customOptionIndex = 0;
    } else {
      options = rawOptions.map((opt) => ({
        label: opt.label || opt.value,
        description: opt.description ?? null,
      }));
      if (customAllowed) {
        options.push({ label: own("Type your own answer"), description: null });
        customOptionIndex = options.length - 1;
      }
    }

    const title = field.title && field.title !== field.description ? field.title : (form.title || own("Question"));
    const question = field.description || field.title || form.title || "";
    const steps = form.fields.length > 1
      ? form.fields.map((f, i) => ({
          label: f.title || own("Question {n}", { n: i + 1 }),
          answered: i < stepIndex,
          current: i === stepIndex,
        }))
      : undefined;

    let defaultOptionIndex: number | null = null;
    let defaultOptionIndices: number[] | undefined;
    let defaultCustomText: string | undefined;

    const savedAnswer = draft?.answers[field.key];
    if (savedAnswer !== undefined) {
      if (Array.isArray(savedAnswer)) {
        defaultOptionIndices = savedAnswer
          .map((val) => rawOptions.findIndex((opt) => opt.value === val))
          .filter((idx) => idx >= 0);
        if (customAllowed) defaultCustomText = savedAnswer.filter((value) => !rawOptions.some((option) => option.value === value)).join("\n") || undefined;
      } else if (typeof savedAnswer === "string") {
        const optIdx = rawOptions.findIndex((opt) => opt.value === savedAnswer);
        if (optIdx >= 0) {
          defaultOptionIndex = optIdx;
        } else if (customAllowed) {
          defaultCustomText = savedAnswer;
        }
      }
    }

    const parsed = finishPrompt(
      "opencode",
      {
        kind: "question",
        title,
        question,
        body: null,
        options,
        multi_select: multiSelect,
        ...(field.required === false ? { optional: true as const } : {}),
        custom_option_index: customOptionIndex,
        steps,
        can_step_back: stepIndex > 0,
        default_option_index: defaultOptionIndex,
        default_option_indices: defaultOptionIndices,
        default_custom_text: defaultCustomText,
      },
      {
        responder: "opencode-question",
        menuLabels: [],
        selectedIndex: 0,
        checkedOptionIndices: [],
        customMenuIndex: customOptionIndex,
        rejectWithEscapeIndex: null,
        openCodeForm: {
          formId: form.id,
          fieldKey: field.key,
          stepIndex,
          totalSteps: form.fields.length,
          options: rawOptions,
          sessionID,
          state,
          revision: state.revision,
          available: state.available,
        },
      },
      { call: `${sessionID}:${identity}:${field.key}:${stepIndex}` },
    );

    return { prompt: publicPrompt(parsed) };
  }

  // An agent with only a blocked-screen reader must never offer it over the shell's next prompt.
  const dialogs = agentDriver(agent).prompt;
  if (dialogs ? !dialogs.reads(pane.agent_status) : !SCREEN_READ_AGENTS.has(agent)) return { prompt: null };
  const piTranscript = agent === "pi" ? await piTranscriptPath(paneId, undefined, { requireBranch: true }).catch(() => null) : null;
  // pi-ask's ask_user form, as the web UI's pi extension reports it: answered through pi-ask, never keys
  if (piTranscript && "path" in piTranscript) {
    const card = await bindPiAsk(paneId, piTranscript, signal);
    if (card) return { prompt: publicPrompt(piAskUserPrompt(paneId, piTranscript.path, card)) };
  }
  let screen = await liveScreen(paneId);
  if (agent === "codex" && codexPagedQuestionOpen(screen)) {
    const card = servedPagedQuestion(paneId, screen);
    return { prompt: card && publicPrompt(card), screen, suppressFallback: true };
  }
  const question = dialogs?.question;
  const call = question?.shown(screen) ? await recordRequest(paneId, question.record) : null;
  if (question && !call) return { prompt: null };
  if (call) screen = await liveScreen(paneId);
  const questionnaire = agent === "pi" && isPiQuestionnaireScreen(screen);
  const piTabs = agent === "pi" && (questionnaire && /[□■]/.test(screen)
    || /^\s*←.*✓ Submit\s*→$/m.test(screen) && /Enter to select · ↑\/↓ to navigate/.test(screen));
  // Claude's question tabs, whole (2.1.340's: `Ask … Submit`): only the bar's colors say which tab is shown (dialogs/claude.ts)
  const claudeTabs = agent === "claude" && (/^\s*\u2190\s+[\u2610\u2612\u2611\u2714].*\u2192\s*$/m.test(screen) || /^\s*Ask {2,}\S.*\s{2,}Submit\s*$/m.test(screen));
  let inputUnverified: true | undefined;
  const ompTabs = agent === "omp" && (OMP_TABS_HINT_RE.test(screen) || OMP_REVIEW_HINT_RE.test(screen));
  const plain = (value: string): string => Bun.stripANSI(value)
    .split(/\r?\n/).map(line => line.trimEnd()).join("\n").trimEnd();
  if (piTabs || claudeTabs || ompTabs) {
    // Detection text has no styles. Background or neutral-vs-dim/green text identifies
    // the active tab, not answered boxes: verify the viewport before authorizing moves.
    const before = screen;
    const scrollBefore = await paneScrollInfo(paneId).catch(() => null);
    const colors = await paneRead({ paneId, source: "visible", format: "ansi", timeoutMs: SUGGESTION_READ_MS }).then(read => read.text, () => null);
    const scrollAfter = await paneScrollInfo(paneId).catch(() => null);
    screen = await liveScreen(paneId);
    if (colors !== null && viewportShowsLive(scrollBefore, scrollAfter, colors, before, screen)
      && plain(colors) === plain(screen)) screen = colors;
    // Plain-text labels remain readable, but authorize no input.
    else if (piTabs) inputUnverified = true;
  }
  // omo's form reads its text from the session's call, the screen showing where the form stands
  const omoAsks = ["omo", "pi", "claude", ""].includes(agent) && pane.cwd && OMO_FORM_RE.test(screen)
    ? await omoAsksFor(paneId, pane.cwd, panes) : [];
  // a pane herdr names claude, or not at all, is omo's only on evidence: herdr reports it waiting
  // on the user, or the session's pending call is the form on screen
  const omoTrusted = (agent !== "claude" && agent !== "") || pane.agent_status === "blocked";
  let piNative: ParsedPrompt | null = null;
  let piNativeAgain: ((drawn: string) => ParsedPrompt | null) | null = null;
  if (agent === "pi") {
    const transcript = piTranscript;
    if (transcript && "path" in transcript) {
      try {
        const calls = pendingPiQuestionnaires(transcript.path);
        if (calls === null && questionnaire) return { prompt: null, screen, suppressFallback: true };
        const matches = (calls ?? []).flatMap(call => {
          const source = piQuestionnaireOf(`${transcript.path}\0${call.id}`, call.args);
          const parsed = source && parsePiQuestionnaire(screen, source);
          return parsed ? [{ parsed, again: (drawn: string) => parsePiQuestionnaire(drawn, source) }] : [];
        });
        if (matches.length === 1) ({ parsed: piNative, again: piNativeAgain } = matches[0]!);
        else if (calls?.length) return { prompt: null, screen, suppressFallback: true }; // never guess keys for a partial custom widget
      } catch { /* Missing or replaced session: no authorization from a screen alone. */ }
    }
  }
  if (piTabs && !questionnaire && !piNative) {
    // A saved custom answer replaces the Other label. Only the pane's verified pending call
    // can prove that last row is still input, not a clipped third/fourth ordinary option.
    const transcript = piTranscript;
    if (transcript && "path" in transcript) {
      try {
        const matches = piAskReader.read(transcript.path).flatMap(call => {
          const ask = omoAskOf({ ...call, id: `${transcript.path}\0${call.id}` });
          const parsed = ask && parsePiAsk(screen, ask);
          return parsed ? [{ parsed, again: (drawn: string) => parsePiAsk(drawn, ask) }] : [];
        });
        if (matches.length === 1) ({ parsed: piNative, again: piNativeAgain } = matches[0]!);
        else screen = Bun.stripANSI(screen); // no unambiguous call binding: labels, not navigation
      } catch { screen = Bun.stripANSI(screen); }
    }
  }
  const held = agent === "claude" ? heldCandidate(paneId) : null;
  const parseDrawn = (drawn: string): InteractivePrompt | null => {
    if (question && call) {
      const card = question.bind(drawn, call);
      return card ? publicPrompt(card) : null;
    }
    if (piNativeAgain) {
      const again = piNativeAgain(drawn);
      return again ? publicPrompt(again) : null;
    }
    const parsed = parseInteractivePrompt(agent, drawn, omoAsks[0] ?? null, omoTrusted, omoAsks, held, pane.agent_status === "working");
    if (parsed === null && agent === "omp" && settle === "omp-form-draft") {
      const textarea = ompFormTextareaFocus(drawn);
      return textarea ? publicPrompt(textarea) : null;
    }
    // a dialog the screen cannot show whole is a card of its own only while the hub holds its request; else it is left
    // to the fallback card, as an agent Ovis did not start
    return agent !== "claude" && heldOnly(parsed) && !approvalHub?.held(paneId).length ? null : parsed;
  };
  let prompt = piNative ? publicPrompt(piNative) : parseDrawn(screen);
  const owns = dialogs?.owns;
  if (prompt && owns && !owns(parsedByPublicPrompt.get(prompt)?.responder)) prompt = null;
  let rebind = (card: InteractivePrompt): InteractivePrompt | null => card;
  if (prompt && agent === "omp") {
    const read = await withOmpMarkdown(paneId, pane.cwd ?? "", prompt, markdown === true, ompBindings);
    if (!read.prompt) return { prompt: null, screen, suppressFallback: true, inputUnverified: true };
    prompt = read.prompt;
    rebind = read.rebind;
    if (read.unverified) inputUnverified = true;
  }
  // every omp card answers by keys, and so would a fallback card: offered only while omp holds the input
  if (agent === "omp" && (prompt !== null || pane.agent_status === "blocked") && !(await ompOwnsInput(paneId))) {
    // The screen can still show the old form, including a pasted multiline textarea.
    return { prompt: null, screen, suppressFallback: true, inputUnverified: true };
  }
  // Hermes's approval answers by keys that grant or refuse: offered only while Hermes holds the input.
  // Looked at before the read that settles a key, never after it: a look between that read's check and
  // the key would let a cursor moved meanwhile take the Enter. A Hermes suspended during that read takes
  // that one key at the shell's fresh prompt, where an arrow or Enter runs nothing, and refuses the next
  if (agent === "hermes" && prompt !== null && parsedByPublicPrompt.get(prompt)?.responder === "hermes-approval" && !(await hermesOwnsInput(paneId))) {
    return { prompt: null, screen, suppressFallback: true };
  }
  // Kiro's approval answers by keys that grant or refuse: offered only while Kiro holds the input
  if (agent === "kiro" && prompt !== null && parsedByPublicPrompt.get(prompt)?.responder === "kiro-approval" && !(await kiroOwnsInput(paneId))) {
    return { prompt: null, screen, suppressFallback: true };
  }
  const answeredTrust = trustsAnswered.get(paneId);
  if (prompt !== null && answeredTrust !== undefined && answeredTrust.content === contentId(prompt) && Date.now() - answeredTrust.at < FORM_SETTLE_MS) {
    return { prompt: null, screen, suppressFallback: true };
  }
  // redrawn since, or long enough: the same trust drawn again is asked again
  if (answeredTrust !== undefined) trustsAnswered.delete(paneId);
  // Antigravity's and Devin's cards answer by keys too: not offered while an idle shell holds the input
  if ((agent === "agy" || agent === "devin") && prompt !== null && (await idleShellHoldsInput(paneId))) {
    return { prompt: null, screen, suppressFallback: true };
  }
  // Bind the same native request again after the settling read. A different request drawn alike must not take a key.
  const responder = prompt && parsedByPublicPrompt.get(prompt)?.responder;
  if (prompt && dialogs?.approval && dialogs.approval.responder === responder) {
    const approval = dialogs.approval;
    const request = await recordRequest(paneId, agent);
    const record = recordFor(agent)!;
    rebind = card => {
      const parsed = parsedByPublicPrompt.get(card);
      return parsed ? publicPrompt(approval.bind(parsed, request, screen, record)) : card;
    };
    prompt = rebind(prompt);
  }
  if (prompt && dialogs?.live && responder === dialogs.live.responder) {
    const live = dialogs.live;
    rebind = card => {
      const parsed = parsedByPublicPrompt.get(card);
      return parsed ? publicPrompt(live.bind(paneId, parsed)) : card;
    };
    prompt = rebind(prompt);
  }
  // and every card pi's own dialogs and questionnaires draw, which answer by keys (pi-ask's form answers
  // through the extension and returned above; omo's cards on a pane herdr names pi keep their own checks)
  if (agent === "pi" && prompt !== null && parsedByPublicPrompt.get(prompt)?.responder?.startsWith("pi-") && !(await piOwnsInput(paneId))) {
    return { prompt: null, screen, suppressFallback: true };
  }
  if (prompt && await claudeHeldIsGrey(paneId, prompt)) return { prompt: null, screen };
  // pi-ask's form with no card: pi-ask takes no typed keys (its docs/remote-events.md), so no card
  // that answers by keys is offered, pi's own dialogs included (the answer would refuse them too):
  // the terminal answers it. The pane's pi says so through the extension (any open form, a card or
  // not, with or without a session written yet); without it, an open ask_user call in the session
  // does. Asked after the screen read, so a form that opened during it counts
  // A pi pane gets no generic card: its Enter/Esc would be keys guessed into pi, which may be showing
  // pi-ask's form (it takes no typed keys); the terminal answers what no reader knows. herdr labels an
  // OmO pane `pi` while OmO waits: told apart by its process tree, it keeps the card other agents get
  if (agent === "pi" && (prompt === null || parsedByPublicPrompt.get(prompt)?.responder.startsWith("fallback"))
    && !(await paneRunsOmo(paneId).catch(() => false))) return { prompt: null, screen, suppressFallback: true };
  // a command approval stays: its held request is answered through the approval hub with no key, and a key for it is
  // still refused before it goes (beforeKey)
  if (agent === "pi" && approvalDialog(prompt) === null && await piAskRefusesKeys(paneId, signal)) return { prompt: null, screen, suppressFallback: true };
  if (!prompt && agent === "gjc" && markdown !== false && settle !== "editor") {
    const fallback = parseFallbackPrompt(agent, screen);
    if (parsedByPublicPrompt.get(fallback)?.responder === "fallback-gjc-menu") {
      if (markdown === "screen") return { prompt: fallback, screen };
      return { prompt: await withGjcFallback(paneId, fallback, screen, markdown === true), screen };
    }
  }
  const count = agent === "codex" && prompt === null ? queuedQuestionCount(screen) : 0;
  let settled: InteractivePrompt | undefined;
  if (settle && (prompt || settle === "editor")) {
    const styled = screen.includes("\u001b[");
    const drawn = await (styled
      ? paneRead({ paneId, source: "visible", format: "ansi", timeoutMs: SUGGESTION_READ_MS }).then(read => read.text)
      : liveScreen(paneId)).catch(() => null);
    // Typing can change the card's ID or replace the menu with its editor. Compare the editor
    // on this last screen, after the other lookups, using the same parser context as the read.
    if (settle === "editor") {
      if (styled && drawn !== null && plain(drawn) !== plain(await liveScreen(paneId))) return { prompt: null, inputUnverified: true };
      return { prompt: drawn === null ? null : parseDrawn(drawn), screen: drawn ?? undefined, inputUnverified };
    }
    if (prompt) {
      const again = drawn === null ? null : parseDrawn(drawn);
      const now = again ? rebind(again) : null;
      const at = (card: InteractivePrompt): number | undefined => card.steps?.findIndex(step => step.current);
      if (!now || now.id !== prompt.id || at(now) !== at(prompt)) inputUnverified = true;
      else settled = now;
    }
  }
  if (count === 0 || !pane.cwd) return { prompt, screen, inputUnverified, ...(settled ? { settled } : {}) };
  let rollout = queueRollouts.get(paneId);
  const selection = pane.agent_session?.source === OVIS_CODEX_SOURCE ? pane.agent_session.selection : undefined;
  if (!selection || !rollout?.path || rollout.selection !== selection || Date.now() - rollout.at > QUEUE_ROLLOUT_MS) {
    const path = await queuePath(paneId, pane.cwd, codexHome);
    // The queue can open while its rollout is being matched. A stale read must not end the asking.
    if (path === null && queuedQuestionCount(await liveScreen(paneId)) !== count) return { prompt: null, stale: true };
    if (!selectionCurrent({ ...pane, pane_id: paneId })) return { prompt: null, stale: true };
    if (rollout?.selection !== selection) queueFronts.delete(paneId);
    rollout = { path, at: Date.now(), selection };
    queueRollouts.set(paneId, rollout);
    if (queueRollouts.size > 64) queueRollouts.delete(queueRollouts.keys().next().value!);
  }
  try {
    const front = queueFronts.get(paneId);
    if (front && front.rollout !== rollout.path) queueFronts.delete(paneId);
    if (!rollout.path) return { prompt: null, screen };
    const thread = rolloutHeader(rollout.path)?.id;
    if (typeof thread !== "string" || !thread) return { prompt: null, screen };
    const queued = codexQueuedPrompt(screen, await unansweredCodexQuestions(rollout.path), front?.rollout === rollout.path ? front : null,
      { path: rollout.path, thread, cwd: pane.cwd, home: codexHome });
    return { prompt: queued, screen };
  } catch {
    return { prompt: null, screen };
  }
}

/**
 * After an answer from the chat: if Codex opened its next question, close the queue, so
 * the main prompt has the input back. Only once another question shows (`answered` is the
 * id of the one just answered, which can still be on screen for a moment). alt+↓ elsewhere,
 * on the main prompt or an approval, changes nothing (checked on Codex 0.156.1).
 */
export async function closeQueue(paneId: string, answered: string, current: () => boolean, queued?: ParsedPrompt): Promise<void> {
  const since = Date.now();
  // its looks and its key under one admission at the pane's write gate (apps/host/terminal/input-ledger.ts)
  await admitted(paneId, ovisWriter("card"), () => undefined, async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await Bun.sleep(100);
      const screen = await liveScreen(paneId);
      if (!current()) return;
      const shown = parsePrompt("codex", screen);
      if (shown?.responder === "codex-async-question") {
        // the question just answered, a moment ago; still there after 600ms, it is its twin
        // (Codex takes the Enter at once, and questions may repeat a title and options)
        if (shown.id === answered && Date.now() - since < 600) continue;
        const confirm = queued ? () => queuedQuestionCurrent(paneId, queued, { menu: shown, cursor: shown.selectedIndex, answered: true }) : undefined;
        await inputController.sendKeys(ovisWriter("card"), paneId, [KEY.closeQueue], { guard: current, confirm }).catch((error: unknown) => {
          if (!confirm || !(error instanceof HerdrError) || error.code !== "cancelled") throw error;
        });
        return;
      }
      if (queuedQuestionCount(screen) > 0 || shown === null) return;
    }
  });
}

/**
 * Opens Codex's collapsed queue on its first question and returns that question, only
 * if it is the one the card showed (title and options). Another one is kept in `queueFronts`,
 * so the chat's next read shows the question actually waiting (a skip can leave the rollout's
 * guess behind), and the queue is closed again.
 */
export async function openQueuedQuestion(paneId: string, queued: ParsedPrompt, current: () => boolean, opens: (open: boolean) => void): Promise<InteractivePrompt | null> {
  // local patch 27: the opening this request arms is its own; it fails, is cancelled or throws: released at once
  let opening: { release(): void } | undefined;
  try {
    const opened = await openQueue(paneId, queued, current, opens, (armed) => { opening = armed; });
    if (opened === null) opening?.release();
    return opened;
  } catch (error) {
    opening?.release();
    throw error;
  }
}

async function openQueue(paneId: string, queued: ParsedPrompt, current: () => boolean, opens: (open: boolean) => void,
  armed: (opening: { release(): void }) => void): Promise<InteractivePrompt | null> {
  // the look that lets the queue open, and what follows, under one admission at the pane's write gate
  return await admitted(paneId, ovisWriter("card"), async () => queuedQuestionCount(await liveScreen(paneId)) === 0 || !current() ? null : undefined, async () => {
  // told before the key goes: it may be pressed and its reply still be lost
  opens(true);
  armed(armQueueOpening(paneId, queued));
  const collapsed = () => queuedQuestionCurrent(paneId, queued, "collapsed");
  await inputController.sendKeys(ovisWriter("card"), paneId, [KEY.openQueue], { guard: current, confirm: collapsed });
  let correction: ParsedPrompt | undefined;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await Bun.sleep(100);
    const opened = parsePrompt("codex", await liveScreen(paneId));
    if (!current()) return null;
    if (opened?.responder !== "codex-async-question") continue;
    if (opened.title !== queued.title || !await queuedQuestionCurrent(paneId, queued, { menu: opened, cursor: opened.selectedIndex }) || !current()) { opens(false); return null; }
    if (sameText(opened.question, queued.question) && opened.options.length === queued.options.length
      && opened.options.every((option, index) => sameText(option.label, queued.options[index]!.label))) return publicPrompt(opened);
    correction = opened;
    break;
  }
  // not the card's question (a skip can leave the rollout's guess behind), or nothing opened:
  // never leave the queue open, where it would hold the input a message goes to. The one
  // close of this request's opening, told before it is tried: if its reply is lost, nobody
  // closes a second time what another client may have opened since
  opens(false);
  await closeOpenQuestion(paneId, current, queued, correction);
  // The open menu can cover the answer that identifies this conversation.
  const source = queueSources.get(queued);
  if (correction && source && await collapsed() && current()) {
    queueFronts.set(paneId, { question: correction.question, options: correction.options.map(option => option.label), rollout: source.path });
    if (queueFronts.size > 64) queueFronts.delete(queueFronts.keys().next().value!);
  }
  return null;
  });
}

export async function closeOpenQuestion(paneId: string, current: () => boolean, queued: ParsedPrompt, expected?: ParsedPrompt): Promise<void> {
  await admitted(paneId, ovisWriter("card"), () => undefined, async () => {
    const menu = parsePrompt("codex", await liveScreen(paneId));
    if (menu?.responder !== "codex-async-question" || !expected || menu.id !== expected.id) return;
    const confirm = () => queuedQuestionCurrent(paneId, queued, { menu, cursor: menu.selectedIndex });
    await inputController.sendKeys(ovisWriter("card"), paneId, [KEY.closeQueue], { guard: current, confirm });
  });
}

export const SETTLE_MS = 1_500;

/** A screen that does not move within a second leaves it to the card's next poll. */
export async function formMovedOn(paneId: string, still: (prompt: InteractivePrompt | null) => boolean, codexHome?: string, openCodeStateDir?: string): Promise<void> {
  const deadlineAt = Date.now() + 1_000;
  for (let attempt = 0; attempt < 20 && Date.now() < deadlineAt; attempt += 1) {
    await Bun.sleep(50);
    const read = await readPrompt(paneId, codexHome, openCodeStateDir, undefined, undefined, still).catch(() => undefined);
    if (read === undefined || read.stale) continue;
    if (!still(read.prompt)) return;
  }
}

export const sameContent = (answered: string | undefined) => (prompt: InteractivePrompt | null): boolean => contentId(prompt) === answered;

/**
 * Claude's question (AskUserQuestion) just answered, still on screen: its question with the same
 * options, whatever is ticked (a tick marks its tab answered, and the card's title changes with it),
 * or the review still up. Any other dialog of Claude's (a tool approval, a plan, the folder-trust
 * check): the same panel, whatever its options say (the plan's feedback row shows the typed answer).
 * A screen no reader knows while Claude still waits (the fallback card) is the next step half drawn.
 */
export function claudeStepStill(answered: ParsedPrompt): (prompt: InteractivePrompt | null) => boolean {
  return (prompt) => {
    if (prompt?.fallback === true) return true;
    const shown = prompt ? parsedByPublicPrompt.get(prompt) : undefined;
    if (!shown) return false;
    if (answered.responder === "claude-submit") return shown.responder === "claude-submit";
    if (answered.responder !== "claude-question") return shown.responder === answered.responder && shown.title === answered.title
      && shown.question === answered.question && shown.body === answered.body;
    return shown.responder === "claude-question" && shown.question === answered.question
      && JSON.stringify(shown.options) === JSON.stringify(answered.options);
  };
}

/** How an answer from a card went to its agent (packages/protocol/telemetry.ts TelemetryAnswerWay, but `terminal`, which is no answer from here). */
export type AnswerWay = "native" | "record" | "screen";

/** A card whose text was read from the agent's session record (the call it waits on: omo's, omp's, pi's questionnaire, or a recorded request), not off the screen alone. */
export const readFromRecord = (parsed: ParsedPrompt): boolean =>
  parsed.omoQuestion !== undefined || parsed.ompCall !== undefined || parsed.copilotAsk !== undefined || parsed.record !== undefined || parsed.responder.startsWith("pi-questionnaire-");

/**
 * The answer's refusal. `answerTyped`: the answer's own text was written to the terminal (or its write's reply was lost)
 * before the refusal, so it may stand in the agent's input now; said as `answer_typed`, the code unchanged. Why the
 * prompt changed, and whether the text is still there, is not told: neither is known.
 */
export function promptChanged(answerTyped = false): Response {
  return jsonResponse({ error: { code: "prompt_changed", message: answerTyped
    ? "The answer could not be confirmed as sent; its text may be left in the agent's input."
    : "The interactive prompt changed; reopen it and try again.", ...(answerTyped ? { answer_typed: true } : {}) } }, 409);
}

export interface PromptRequestOptions {
  serialize?: <T>(paneId: string, task: () => Promise<T>) => Promise<T>;
  codexHome?: string | undefined;
  claudeTranscript?: ((paneId: string) => string | null) | undefined;
  /** the requester can only watch: it gets the screen's card, never the plan file's text or path */
  readOnly?: boolean | undefined;
  openCodeStateDir?: string | undefined;
  openCodeState?: OpenCodePromptState;
  onAnswering?: (paneId: string) => (way: AnswerWay | null) => void;
  /** the approvals an agent this server started holds through its hook */
  approvals?: ApprovalHub;
  answerDeadlineMs?: number;
  clock?: AnswerClock;
  beforeKey?: ((paneId: string, agent: string, deadline: AbortSignal) => Promise<void>) | undefined;
}

/**
 * The command approval on the screen that keeps a held hook request open (Claude's Bash approval, OmO's permission
 * dialog for a shell command, the one Ovis's pi extension draws like it): null for any other dialog.
 */
export const approvalDialog = (prompt: InteractivePrompt | null): ApprovalDialog | null => {
  const parsed = prompt === null ? undefined : parsedByPublicPrompt.get(prompt);
  return parsed?.approvalCommand !== undefined ? { command: parsed.approvalCommand, ...(parsed.approvalKind === undefined ? {} : { kind: parsed.approvalKind }) } : null;
};

/**
 * A command approval built from its held hook request: the agent's words and the whole command, where the screen may
 * have cut, wrapped or mixed them. Its id names that request, so that its Yes or No answers that request and no other
 * (heldRequestOf). The read is also what tells the hooks the screen no longer shows a request, which releases it. The
 * pane's requests are those of the agent Ovis started there, whatever herdr names it now (OmO waiting on its user is
 * pi to herdr).
 */
export function withHeldPermission(paneId: string, prompt: InteractivePrompt | null, approvals: ApprovalHub | undefined): InteractivePrompt | null {
  const held = approvals?.shown(paneId, approvalDialog(prompt)) ?? null;
  if (held === null || prompt === null) return heldOnly(prompt) ? null : prompt;
  // a question card keeps what the screen shows, and is bound only where it shows the held question's options whole and
  // no other request asked the same words
  if (held.question !== undefined) {
    return showsHeldQuestion(prompt, held.question) && approvals!.onlyOpen(paneId, approvalDialog(prompt)!, held.id) ? { ...prompt, id: `${prompt.id}.${held.id}` } : prompt;
  }
  return { ...prompt, id: `${prompt.id}.${held.id}`, body: heldBody(held) };
}

/** A dialog that is a card only while the hub holds a request for it (ParsedPrompt.approvalHeldOnly): never from the screen alone. */
export const heldOnly = (prompt: InteractivePrompt | null): boolean =>
  prompt !== null && parsedByPublicPrompt.get(prompt)?.approvalHeldOnly === true;

/** The held request an answer's card was built on (withHeldPermission), or null for a card built on the screen alone. */
export function heldRequestOf(prompt: InteractivePrompt, promptId: string, approvals: ApprovalHub | undefined): string | null {
  return approvals !== undefined && approvalDialog(prompt) !== null && promptId.startsWith(`${prompt.id}.`)
    ? promptId.slice(prompt.id.length + 1) : null;
}

/**
 * A Claude plan card with the whole plan from Claude's plan file, as the screen shows only what fits
 * the pane. The plan's revision is part of the id, so an answer to a card read before the file
 * changed is refused.
 */
export async function withPlanFile(prompt: InteractivePrompt | null, transcript: string | null | undefined): Promise<InteractivePrompt | null> {
  if (!prompt || !transcript || parsedByPublicPrompt.get(prompt)?.responder !== "claude-plan") return prompt;
  const plan = await claudePlanFile(transcript);
  if (!plan) return prompt;
  const revision = createHash("sha256").update(plan.text).digest("hex").slice(0, 8);
  return { ...prompt, id: `${prompt.id}.${revision}`, body: plan.text.slice(0, 12_000), plan_file: plan.path };
}

/**
 * The prompt the pane shows now, as GET /api/pane/prompt reads it (without a plan's file), and the screen
 * it was read from: what a question's alert offers as buttons (apps/host/services/notify/push-payload.ts promptActions, which checks
 * the one against the other). Null when none stands, or the read is not one an answer could be checked against.
 */
export async function currentPrompt(paneId: string, options: { codexHome?: string | undefined; openCodeStateDir?: string | undefined; openCodeState?: OpenCodePromptState | undefined; signal?: AbortSignal | undefined }): Promise<{ prompt: InteractivePrompt; screen?: string } | null> {
  const read = await readPrompt(paneId, options.codexHome, options.openCodeStateDir, options.openCodeState ?? defaultOpenCodeState, options.signal);
  if (read.stale || read.inputUnverified || !read.prompt || heldOnly(read.prompt)) return null;
  return { prompt: read.prompt, ...(read.screen === undefined ? {} : { screen: read.screen }) };
}

/**
 * `openCodeState` is the watch's own, never the route's: a watch's read, late or from an older snapshot, must not
 * replace the entry or draft an answer uses. A pi pane is not read at all (undefined): its pi-ask card keeps the
 * answers to earlier steps in a draft of the route's (pi-ask-bridge.ts), which a late read of an older form would
 * replace. omp's session lookups are the watch's own too (`ompLookups`), so failing watch reads never use up the ones
 * an answer stands on.
 */
export async function shownPromptText(pane: HerdrPane, panes: HerdrPane[], options: { codexHome?: string | undefined; openCodeStateDir?: string | undefined; openCodeState: OpenCodePromptState; ompLookups: OmpLookups; answers?: OpenCodePromptState | undefined }): Promise<string | null | undefined> {
  const cmd = cmdPending(approvalHub, pane.pane_id);
  if (cmd) return cmd.id;
  const agent = labelledAgent(pane.agent) ?? "";
  if (agent === "pi") return undefined;
  const known = await readKnownPrompt(pane.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir, options.openCodeState, undefined, false, false, options.ompLookups);
  if (known.stale) return undefined;
  const shown = contentId(known.prompt ?? (await fallbackCard(pane.pane_id, agent, waitStatus(pane, agent), known))?.prompt ?? null) ?? null;
  const draft = agent === "opencode" ? (options.answers ?? defaultOpenCodeState).entries.get(pane.pane_id)?.draft : undefined;
  return shown !== null && draft ? `${shown}\0${JSON.stringify(draft)}` : shown;
}

/**
 * The readers whose card is the agent asking its user something it waits on: a permission, a question, a plan to
 * approve, a confirmation or a menu it opened by itself (Claude's folder trust, Codex's continue menu). Not a picker
 * the user opened (a `/model` or `/effort` list, Claude's goal dialog), not a held message, and never a fallback card,
 * which only stands for a status someone reported. pi is not read here (shownPromptText).
 */
const WAITING_RESPONDERS: ReadonlySet<string> = new Set([
  "claude-approval", "claude-confirm", "claude-plan", "claude-question", "claude-scrolled", "claude-submit", "cmd-question",
  "codex-approval", "codex-question", "codex-async-question", "codex-queued-question", "codex-menu",
  "agy-question", "agy-approval", "agy-trust", "devin-trust", "hermes-approval", "hermes-question", "hermes-input", "kiro-approval", "omo-question", "omo-review", "omo-pending",
  "omp-approval", "omp-form", "omp-question", "omp-submit", "opencode-v1-question", "opencode-question", "opencode-permission",
]);

/** What the waiting a card stands for is about, in the words an agent's own report uses (`kind`); null: it does not say. */
export function waitingKindOf(prompt: InteractivePrompt): "permission" | "question" | null | undefined {
  if (!WAITING_RESPONDERS.has(parsedByPublicPrompt.get(prompt)?.responder ?? "")) return undefined;
  return prompt.kind === "approval" || prompt.kind === "plan" ? "permission" : prompt.kind === "question" ? "question" : null;
}

/**
 * Whether the agent on a pane's screen waits for its user (apps/host/panes/card-waits.ts): the kind, content id, and per-asking
 * identity of the card a reader returns for it now, null when no such card shows, undefined when the read says nothing
 * (it raced a change or an answer to another card, or failed). OpenCode's form kept from a lookup that no longer
 * answers is such a read: the card stays for its user, but whether it is still asked is not known. Read with the
 * caller's own OpenCode and omp state so it never overwrites the route's drafts, while sharing per-asking identity with
 * `askings` (never clearing an active page asking on a null or non-waiting read).
 */
export async function waitingCard(pane: HerdrPane, panes: HerdrPane[], options: { codexHome?: string | undefined; openCodeStateDir?: string | undefined; openCodeState: OpenCodePromptState; ompLookups: OmpLookups }): Promise<{ kind: "permission" | "question" | null; id: string; asking?: string } | null | undefined> {
  const cmd = cmdPending(approvalHub, pane.pane_id);
  if (cmd) return { kind: cmd.question ? "question" : "permission", id: cmd.id, asking: cmd.id };
  const agent = pane.agent;
  if (!agent || agent === "pi") return undefined;
  const epoch = promptEpoch, turns = answerTurns.get(pane.pane_id) ?? 0;
  const prior = askings.get(pane.pane_id);
  const before = prior === undefined ? undefined : { asking: prior, content: prior.content, call: prior.call, gjcCall: prior.gjcCall };
  const known = await readKnownPrompt(pane.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir, options.openCodeState, undefined, false, false, options.ompLookups).catch(() => undefined);
  if (epoch !== promptEpoch || known === undefined || known.stale || known.inputUnverified) return undefined;
  const clearAnswered = (): void => {
    const current = askings.get(pane.pane_id);
    if (current?.answered !== undefined && !answersUnderWay.has(pane.pane_id) && (answerTurns.get(pane.pane_id) ?? 0) === turns) {
      current.answered = undefined;
    }
  };
  if (!known.prompt) {
    clearAnswered();
    return null;
  }
  const parsed = parsedByPublicPrompt.get(known.prompt);
  if (parsed?.openCodeForm?.available === false) return undefined;
  const kind = waitingKindOf(known.prompt);
  const id = contentId(known.prompt);
  if (kind === undefined || id === undefined || parsed === undefined) {
    clearAnswered();
    return null;
  }
  const asking = waitingAskingId(pane.pane_id, known.prompt, parsed, turns, before);
  if (asking === undefined) return undefined;
  return { kind, id, asking };
}

type AnsweringListener = (paneId: string) => (delivered: boolean, asking?: string) => void;
export const answeringListeners = new Set<AnsweringListener>();
/**
 * Told the pane as an answer from a card's button begins (POST /api/pane/prompt/answer), before anything is read or
 * typed for it. What the listener gives back is told once that answer ended, whether it was delivered to a card the agent
 * waits on (`waitingKindOf`) and, when delivered, the per-asking identity that matched: never true for a picker the user
 * opened or a fallback card. By then its form has settled and the pane may show its next card, so what the answer was
 * for is the listener's to note as it begins.
 */
export function onPromptAnswering(listener: AnsweringListener): () => void {
  answeringListeners.add(listener);
  return () => { answeringListeners.delete(listener); };
}

/**
 * A Codex screen without the two clocks it redraws while it works, and nothing else:
 * - its status row, the last "• <what> (<time> • esc to interrupt)" row at the left edge, followed only by its "└"
 *   detail rows and blank rows down to the queue's header or the editor ("Working (1m 5s • …", "Compacting context (0s • …")
 * - the age of its queued questions, the row right under "• Queued follow-up inputs" ("  ? 2 questions · 11s")
 * Every other row, spaces included, and the same text in the editor, an answer, a question, its options or a code block
 * are compared as they are.
 */
const CLOCK = String.raw`(?:\d+h )?(?:\d+m )?\d+s`;
const STATUS_ROW = new RegExp(String.raw`^(• [^\s(][^(]*\()${CLOCK}( • esc to interrupt\)(?: · .*)?)$`);
const QUEUE_HEADER = /^• Queued follow-up inputs$/;
const QUEUE_AGE = new RegExp(String.raw`^(  \? \d+ questions? · )${CLOCK}$`);

function withoutCodexClocks(screen: string): string {
  const rows = screen.split("\n");
  const last = (test: (row: string) => boolean) => { for (let at = rows.length - 1; at >= 0; at -= 1) if (test(rows[at]!)) return at; return -1; };
  const header = last(row => QUEUE_HEADER.test(row.trimEnd()));
  const age = rows[header + 1];
  if (header >= 0 && age !== undefined && QUEUE_AGE.test(age.trimEnd())) rows[header + 1] = age.trimEnd().replace(QUEUE_AGE, "$1");
  const status = last(row => STATUS_ROW.test(row.trimEnd()));
  if (status >= 0) {
    let next = status + 1;
    while (next < rows.length && (rows[next]!.trim() === "" || rows[next]!.startsWith("  └ "))) next += 1;
    const below = rows[next]?.trimEnd();
    if (below !== undefined && (QUEUE_HEADER.test(below) || /^[›»]/.test(below))) rows[status] = rows[status]!.trimEnd().replace(STATUS_ROW, "$1$2");
  }
  return rows.join("\n");
}

/**
 * The rollout's stat, unanswered questions and last bytes from one pass in which it did not change. Codex appends while
 * it works, so a pass that met an append is tried again (three passes in all). Any other change, or no quiet pass: null.
 */
async function steadyRollout(path: string, questions: boolean, thread: string, since?: { size: number; tail: Buffer }):
  Promise<{ at: Stats; unanswered: QueuedQuestion[]; tail: Buffer } | null> {
  let at = await stat(path);
  let previous: { size: number; tail: Buffer } | undefined;
  for (let tries = 0; tries < 3; tries += 1) {
    // the end, the questions, then the ends known so far again: a rewrite during the pass is caught in it
    const tail = await rolloutEnd(path, at.size);
    const unanswered = questions ? await unansweredCodexQuestions(path) : [];
    for (const end of [since, previous, { size: at.size, tail }]) {
      if (end && !(await rolloutEnd(path, end.size)).equals(end.tail)) return null;
    }
    if (rolloutHeader(path)?.id !== thread) return null;
    const then = await stat(path);
    if (sameStat(at, then)) return { at, unanswered, tail };
    if (then.ino !== at.ino || then.size <= at.size) return null;
    previous = { size: at.size, tail };
    at = then;
  }
  return null;
}

const sameStat = (one: Stats, other: Stats): boolean => one.ino === other.ino && one.size === other.size && one.mtimeMs === other.mtimeMs;
const questionKeys = (questions: readonly { key: string }[]): string => questions.map(question => question.key).join("\n");

/** the rollout's last bytes up to `size` (4 KiB at most), to tell an append from a file written over */
async function rolloutEnd(path: string, size: number): Promise<Buffer> {
  const length = Math.min(size, 4096);
  if (length === 0) return Buffer.alloc(0);
  const bytes = Buffer.alloc(length);
  const fh = await open(path, "r");
  try {
    const { bytesRead } = await fh.read(bytes, 0, length, size - length);
    return bytesRead === length ? bytes : bytes.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
