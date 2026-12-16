import type { TranscriptMessage } from "../lib/transcript.ts";
import type { CommandOutcome, ConversationResponse, ConversationTurn } from "../../../../packages/protocol/protocol.ts";

export interface ChatState {
  openCodeSession?: string | null;
  activity?: ConversationResponse["activity"];
  source: "conversation" | "scrollback";
  conversationSource?: ConversationResponse["source"];
  turns: ConversationTurn[];
  messages: TranscriptMessage[];
  scrollback?: string;
  truncated: boolean;
  hint?: ConversationResponse["hint"];
  unavailable?: ConversationResponse["unavailable"];
}

export const EMPTY_STATE: ChatState = { source: "conversation", turns: [], messages: [], truncated: false };

/** Fast structural equality for JSON values (avoids multi-MB JSON.stringify on every chat poll). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = Object.keys(ao);
  let definedA = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const av = ao[k];
    if (av === undefined) continue;
    definedA++;
    if (!Object.hasOwn(bo, k) || !sameJson(av, bo[k])) return false;
  }
  let definedB = 0;
  for (const k in bo) if (Object.prototype.hasOwnProperty.call(bo, k) && bo[k] !== undefined) definedB++;
  return definedA === definedB;
}

/** Preserves previous ConversationTurn references for unchanged turns so React.memo(<Turn>) skips them during streaming. */
function shareUnchangedTurns(previous: readonly ConversationTurn[], incoming: ConversationTurn[]): { turns: ConversationTurn[]; same: boolean } {
  let allSame = previous.length === incoming.length;
  const shared = new Array<ConversationTurn>(incoming.length);
  for (let i = 0; i < incoming.length; i++) {
    const next = incoming[i]!;
    const prev = i < previous.length ? previous[i] : undefined;
    if (prev !== undefined && sameJson(prev, next)) {
      shared[i] = prev;
    } else {
      shared[i] = next;
      allSame = false;
    }
  }
  return allSame ? { turns: previous as ConversationTurn[], same: true } : { turns: shared, same: false };
}

export function sameChatState(a: ChatState | null, b: ChatState): { state: ChatState; same: boolean } {
  if (a === null) return { state: b, same: false };
  const sharedTurns = a.source === "conversation" && b.source === "conversation"
    ? shareUnchangedTurns(a.turns, b.turns)
    : { turns: b.turns, same: sameJson(a.turns, b.turns) };
  const same = sharedTurns.same
    && a.openCodeSession === b.openCodeSession
    && a.source === b.source
    && a.conversationSource === b.conversationSource
    && a.scrollback === b.scrollback
    && a.truncated === b.truncated
    && a.hint === b.hint
    && a.unavailable === b.unavailable
    && sameJson(a.activity, b.activity)
    && sameJson(a.messages, b.messages);
  if (same) return { state: a, same: true };
  // Give state.turns a fresh array identity whenever non-turn state (e.g. native activity) changed
  // so page-identity guards like sentOver.page !== state.turns observe the change, while keeping
  // every unchanged ConversationTurn object identical for React.memo(<Turn>).
  const nextTurns = sharedTurns.turns === a.turns ? [...sharedTurns.turns] : sharedTurns.turns;
  return { state: nextTurns === b.turns ? b : { ...b, turns: nextTurns }, same: false };
}

export type ChatRow = { key: string; beforeUser: boolean } & (
  | { turn: ConversationTurn; index: number; outcome: CommandOutcome | null }
  | { turn: null; outcome: CommandOutcome }
);

export const EMPTY_LIVE_TURN: ConversationTurn = { role: "assistant", ts: null, parts: [] };
export type TranscriptRow = Extract<ChatRow, { turn: ConversationTurn }>;

export function onlyAssistantTailChanged(previous: readonly ChatRow[], rows: readonly ChatRow[]): boolean {
  const last = rows.length - 1;
  const tail = rows[last]?.turn, prior = previous[last]?.turn;
  if (previous.length !== rows.length || tail?.role !== "assistant" || prior?.role !== "assistant"
    || tail === EMPTY_LIVE_TURN || prior === EMPTY_LIVE_TURN) return false;
  for (let index = 0; index <= last; index++) {
    const before = previous[index]!, row = rows[index]!;
    if (before.key !== row.key || before.beforeUser !== row.beforeUser || before.outcome !== row.outcome
      || (index !== last && before.turn !== row.turn)) return false;
  }
  return true;
}

export function conversationState(conversation: ConversationResponse, agentSession: string | null): ChatState {
  return { ...(conversation.source === "opencode-transcript" ? { openCodeSession: agentSession } : {}),
    source: "conversation", conversationSource: conversation.source, turns: conversation.turns, messages: [], truncated: false, activity: conversation.activity };
}
