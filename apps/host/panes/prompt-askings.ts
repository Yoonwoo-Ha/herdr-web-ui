import { createHash, randomBytes } from "node:crypto";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import type { OmoAsks } from "../agents/common/omo-ask.ts";
import { opencodeSessionId } from "../agents/opencode/opencode.ts";
import { type ParsedPrompt, parsedByPublicPrompt } from "../dialogs/shared.ts";
import { lettaPick } from "../dialogs/letta.ts";
import type { QueueFront } from "../agents/codex/codex-queue.ts";
import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import { chatSent, heldCandidates, hookHeard } from "./command-sends.ts";

/**
 * The panes whose current wait on an unknown screen is logged: once per wait, not per screen,
 * so a screen that keeps changing (a clock, a spinner) cannot log on every poll.
 */
export const fallbackLogged = new Set<string>();
export const FALLBACK_LOGGED_MAX = 256;

/**
 * The question each pane's queue opened on when that was not the card's (a skipped
 * question leaves the rollout's newest-first guess behind): the next card shows it.
 */
export const queueFronts = new Map<string, QueueFront & { rollout: string }>();

/**
 * A prompt's own id is a hash of what it says, so the same question asked twice in a row would be one card: an
 * answer tapped for the first asking (or a typed pick left waiting for Confirm) would go to the second.
 */
/**
 * `picked`: a Letta picker answered with its Enter (a model, a level), by what it says: Letta redraws a moment after
 * the key, and until a read shows anything else that drawing is the asking just answered, never a new one.
 * `answered`: the waiting card this asking just answered (its raw content id, optional call ids, and when), cleared on
 * any read that finds none or another asking, on `promptWaitEnded`, or after `FORM_SETTLE_MS`: lets a periodic
 * `waitingCard` read that sees the answered card still tearing down recognize the same asking (`n`) without keeping
 * `content` open to a duplicate POST /api/pane/prompt/answer.
 */
interface AnsweredAsking { readonly content: string; readonly altContent?: string; readonly call?: string; readonly gjcCall?: string; readonly at: number }
export interface Asking { content: string | null; n: number; queued: boolean; call?: string; gjcCall?: string; picked?: string | undefined; answered?: AnsweredAsking | undefined }
export const askings = new Map<string, Asking>();
export const askingByPublicPrompt = new WeakMap<InteractivePrompt, Asking>();
export let askingCount = 0, promptEpoch = 0;
/** The next asking's number: askingCount moves only here, in the module that holds it. */
export function noteAsking(): number { return askingCount += 1; }
// A read begun before a redraw can finish after the refreshed approval has been shown.
export const appliedClaudeReads = new Map<string, number>();
const SERVER_RUN = randomBytes(6).toString("hex");
/**
 * The panes an answer is on its way to. Its keys redraw the menu (a move, a row opened for typing,
 * pi's dialog with its cursor off the first row), so what another read finds meanwhile says
 * nothing about the asking: it neither ends it nor starts one.
 */
export const answersUnderWay = new Set<string>();
export const answerTurns = new Map<string, number>();

export function asked(paneId: string, prompt: InteractivePrompt | null, turns: number, selection?: string): InteractivePrompt | null {
  let asking = askings.get(paneId);
  const parsed = prompt === null ? undefined : parsedByPublicPrompt.get(prompt);
  if (prompt !== null && asking?.picked !== undefined && asking.picked === lettaPick(parsed)) return null;
  if (!answersUnderWay.has(paneId) && (answerTurns.get(paneId) ?? 0) === turns) {
    if (asking) asking.picked = undefined;
    if (prompt === null) {
      if (asking) { asking.content = null; asking.answered = undefined; }
      return null;
    }
    const call = parsed?.ompCall;
    const gjcCall = parsed?.gjcCall;
    // the same drawing under another ask call is another asking: omp/gjc asked again with the same questions;
    // a bound gjc ask card never shares an asking or public id with an unbound screen read
    if (asking?.content !== prompt.id
      || (call !== undefined && asking.call !== undefined && asking.call !== call)
      || asking.gjcCall !== gjcCall) {
      asking = { content: prompt.id, n: noteAsking(), queued: prompt.queued !== undefined, ...(gjcCall === undefined ? {} : { gjcCall }) };
      askings.set(paneId, asking);
    }
    if (call !== undefined) asking.call = call;
  }
  if (prompt === null) return null;
  if (asking !== undefined) askingByPublicPrompt.set(prompt, asking);
  const identity = [prompt.id, SERVER_RUN, asking?.n ?? 0];
  if (parsed?.gjcCall !== undefined) identity.push(parsed.gjcCall);
  // Bind the public card to the answers seen before POST. The internal question ID survives our own toggles.
  if (parsed?.claudeAsk) identity.push(JSON.stringify([parsed.checkedOptionIndices, parsed.claudeAsk, parsed.steps]));
  if (selection !== undefined) identity.push(selection);
  prompt.id = createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 12);
  return prompt;
}

export function askingEnded(paneId: string): void {
  const asking = askings.get(paneId);
  if (asking) { asking.content = null; asking.answered = undefined; }
}

export function askingAnswered(paneId: string, asking: Asking | undefined, parsed: ParsedPrompt | undefined, altContent?: string): void {
  askingEnded(paneId);
  if (asking !== undefined && parsed !== undefined && askings.get(paneId) === asking) {
    asking.answered = {
      content: parsed.id,
      ...(altContent !== undefined && altContent !== parsed.id ? { altContent } : {}),
      ...(parsed.ompCall === undefined ? {} : { call: parsed.ompCall }),
      ...(parsed.gjcCall === undefined ? {} : { gjcCall: parsed.gjcCall }),
      at: Date.now(),
    };
  }
}

/** On replacement no pane ID keeps an asking; on an exit only that pane loses it. */
export function forgetPromptAsking(paneId?: string): void {
  if (paneId !== undefined) { askings.delete(paneId); return; }
  promptEpoch++;
  for (const cache of [askings, heldCandidates, chatSent, hookHeard, fallbackLogged, queueFronts, appliedClaudeReads,
    answersUnderWay, answerTurns, formsAnswered, trustsAnswered, openCodeClosed, queueRollouts, agyAskSeen]) cache.clear();
  defaultOpenCodeState = new OpenCodePromptState(); ompLookups = new Map();
}

/** Whether `entry` describes the same card as `content`/`call`/`gjcCall` (mirroring `asked()`). */
function sameAskingCard(
  entry: { content: string | null; call?: string | undefined; gjcCall?: string | undefined } | undefined,
  content: string,
  call: string | undefined,
  gjcCall: string | undefined,
): boolean {
  return entry !== undefined && entry.content === content
    && (call === undefined || entry.call === undefined || entry.call === call)
    && entry.gjcCall === gjcCall;
}

export function promptAskingId(prompt: InteractivePrompt, parsed: ParsedPrompt | undefined): string | undefined {
  if (parsed?.openCodePermission) return `opencode-permission:${parsed.openCodePermission.sessionID}:${parsed.openCodePermission.requestID}`;
  if (parsed?.openCodeForm) return `opencode-form:${parsed.openCodeForm.sessionID}:${parsed.openCodeForm.formId}`;
  const asking = askingByPublicPrompt.get(prompt);
  return asking === undefined ? undefined : `asking:${asking.n}`;
}

export function waitingAskingId(
  paneId: string,
  prompt: InteractivePrompt,
  parsed: ParsedPrompt,
  turns: number,
  before: { asking: Asking; content: string | null; call?: string | undefined; gjcCall?: string | undefined } | undefined,
): string | undefined {
  if (parsed.openCodePermission) return `opencode-permission:${parsed.openCodePermission.sessionID}:${parsed.openCodePermission.requestID}`;
  if (parsed.openCodeForm) return `opencode-form:${parsed.openCodeForm.sessionID}:${parsed.openCodeForm.formId}`;
  const content = parsed.id;
  const call = parsed.ompCall;
  const gjcCall = parsed.gjcCall;
  const settled = !answersUnderWay.has(paneId) && (answerTurns.get(paneId) ?? 0) === turns;
  let asking = askings.get(paneId);
  if (sameAskingCard(asking, content, call, gjcCall)) {
    if (settled && call !== undefined) asking!.call = call;
    return `asking:${asking!.n}`;
  }
  if (asking?.answered !== undefined) {
    const fresh = Date.now() - asking.answered.at < FORM_SETTLE_MS;
    if (fresh && (sameAskingCard(asking.answered, content, call, gjcCall)
      || (asking.answered.altContent !== undefined && sameAskingCard({ ...asking.answered, content: asking.answered.altContent }, content, call, gjcCall)))) {
      return `asking:${asking.n}`;
    }
    if (!fresh && settled) asking.answered = undefined;
  }
  if (!settled) {
    if (before !== undefined && sameAskingCard(before, content, call, gjcCall) && (asking === undefined || asking === before.asking)) {
      return `asking:${before.asking.n}`;
    }
    return undefined;
  }
  asking = { content, n: noteAsking(), queued: prompt.queued !== undefined, ...(call === undefined ? {} : { call }), ...(gjcCall === undefined ? {} : { gjcCall }) };
  askings.set(paneId, asking);
  return `asking:${asking.n}`;
}

/**
 * The pane's agent is back at work: it has had its answer, maybe from a terminal, and the same
 * prompt on its screen after this is asked anew. Not so for a question in Codex's queue, which
 * Codex asks while it works and goes on working under: its status says nothing about the
 * question.
 */
export function promptWaitEnded(paneId: string): void {
  if (!askings.get(paneId)?.queued) askingEnded(paneId);
}

export function contentId(prompt: InteractivePrompt | null): string | undefined {
  return prompt ? parsedByPublicPrompt.get(prompt)?.id : undefined;
}

export const formsAnswered = new Map<string, number>();
export function formAnswered(paneId: string): void {
  formsAnswered.set(paneId, Date.now());
  if (formsAnswered.size > 64) formsAnswered.delete(formsAnswered.keys().next().value!);
}
export const FORM_SETTLE_MS = 3_000;
/** each pane's folder trust last answered, and when: drawn a moment more after its keys, it is not asked again */
export const trustsAnswered = new Map<string, { content: string; at: number }>();
/** each pane's OpenCode session whose permission request or form a read last saw go, and when */
export const openCodeClosed = new Map<string, { sessionID: string; at: number }>();

export let defaultOpenCodeState = new OpenCodePromptState();

/** Whether herdr reports the pane running OpenCode on this session now: a card's binding, read again after an awaited lookup. */
export async function openCodePaneOn(paneId: string, sessionID: string, openCodeState: OpenCodePromptState, budgetMs: number): Promise<boolean> {
  const before = openCodeState.checkpoint();
  const snapshot = await openCodeState.snapshot(Math.max(1, budgetMs)).catch(() => null);
  if (!snapshot) return false;
  openCodeState.reconcile(snapshot.panes, before);
  const live = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
  return !!live && live.agent === "opencode" && opencodeSessionId(live) === sessionID;
}

/** Each pane's rollout, resolved for its collapsed queue: a poll every 2s would otherwise redo it. */
export const queueRollouts = new Map<string, { path: string | null; at: number; selection?: string | undefined }>();
export const QUEUE_ROLLOUT_MS = 15_000;

/** when each pane's unread Antigravity question was first seen */
export const agyAskSeen = new Map<string, number>();

export type OmpLookups = Map<string, { path: string; open: OmoAsks; failures: number }>;
export let ompLookups: OmpLookups = new Map();
