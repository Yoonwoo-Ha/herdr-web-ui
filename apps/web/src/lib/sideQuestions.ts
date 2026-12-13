import type { SideQuestionAnswer } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";

/** One question of a side conversation and its answer. */
export interface SideExchange {
  question: string;
  state: "asking" | "answered" | "failed";
  answer?: string;
  via?: SideQuestionAnswer["via"];
  /** the server's error code, or null for one that never reached it */
  error?: string | null;
}

/**
 * The side questions (`/btw`) asked in each pane's chat, kept in this tab while it lives and never in the
 * conversation: the newest is open above the message box, an earlier one folds into a chip. A card holds its first
 * question and its follow-ups, asked in the side conversation the server keeps (`thread`) until the card closes. A
 * pane keeps its last five cards; closing one stops what it still asks and lets the server throw its copy away.
 */
export interface SideQuestion {
  id: number;
  asked: number;
  exchanges: readonly SideExchange[];
  thread: string | null;
  folded: boolean;
}

/** Asks one question, in the side conversation `thread` when there is one. */
export type SideAsk = (question: string, signal: AbortSignal, thread?: string) => Promise<SideQuestionAnswer>;

const MAX_KEPT = 5;
export const MAX_EXCHANGES = 20;
const NONE: readonly SideQuestion[] = Object.freeze([]);
const lists = new Map<string, readonly SideQuestion[]>();
const running = new Map<number, AbortController>();
const asks = new Map<number, { ask: SideAsk; close: (thread: string) => void }>();
const listeners = new Set<() => void>();
let next = 1;

function write(key: string, change: (list: readonly SideQuestion[]) => readonly SideQuestion[]): void {
  const list = change(lists.get(key) ?? NONE);
  if (list.length === 0) lists.delete(key);
  else lists.set(key, list);
  for (const listener of listeners) listener();
}

const find = (key: string, id: number): SideQuestion | undefined => lists.get(key)?.find((item) => item.id === id);

const settle = (key: string, id: number, change: (item: SideQuestion) => Partial<SideQuestion>): void =>
  write(key, (list) => list.map((item) => item.id === id ? { ...item, ...change(item) } : item));

const lastSettled = (exchanges: readonly SideExchange[], change: Partial<SideExchange>): SideExchange[] =>
  exchanges.map((exchange, index) => index === exchanges.length - 1 ? { ...exchange, ...change } : exchange);

/** Stops what `item` still asks and lets the server throw its copy away. */
function release(item: SideQuestion): void {
  running.get(item.id)?.abort();
  running.delete(item.id);
  if (item.thread) asks.get(item.id)?.close(item.thread);
  asks.delete(item.id);
}

/** Asks `question` on the card `id`, its first question or a follow-up in its side conversation. */
function start(key: string, id: number, question: string, thread: string | null): void {
  const sender = asks.get(id);
  if (!sender) return;
  const controller = new AbortController();
  running.set(id, controller);
  sender.ask(question, controller.signal, thread ?? undefined).then(
    (answer) => {
      if (controller.signal.aborted) return;
      settle(key, id, (item) => ({ exchanges: lastSettled(item.exchanges, { state: "answered", answer: answer.answer, via: answer.via }), thread: answer.thread ?? null }));
    },
    (error: unknown) => {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.code : null;
      // a side conversation the server threw away takes no more follow-ups
      settle(key, id, (item) => ({ exchanges: lastSettled(item.exchanges, { state: "failed", error: code }), ...(code === "side_question_gone" ? { thread: null } : {}) }));
    },
  ).finally(() => { if (running.get(id) === controller) running.delete(id); });
}

export const sideQuestions = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  read(key: string): readonly SideQuestion[] {
    return lists.get(key) ?? NONE;
  },
  /** Asks `question` on a new card; the earlier ones fold, and the oldest past five is dropped (and released). */
  ask(key: string, question: string, ask: SideAsk, close: (thread: string) => void, now = Date.now()): number {
    const id = next++;
    asks.set(id, { ask, close });
    write(key, (list) => {
      const kept = [...list.map((item) => item.folded ? item : { ...item, folded: true }), { id, asked: now, exchanges: [{ question, state: "asking" as const }], thread: null, folded: false }];
      for (const dropped of kept.slice(0, Math.max(0, kept.length - MAX_KEPT))) release(dropped);
      return kept.slice(-MAX_KEPT);
    });
    start(key, id, question, null);
    return id;
  },
  /** A follow-up on the card `id`, in the side conversation its last answer named. */
  follow(key: string, id: number, question: string): void {
    const item = find(key, id);
    if (!item?.thread || running.has(id) || item.exchanges.length >= MAX_EXCHANGES) return;
    settle(key, id, (current) => ({ exchanges: [...current.exchanges, { question, state: "asking" }] }));
    start(key, id, question, item.thread);
  },
  open(key: string, id: number): void {
    write(key, (list) => list.map((item) => ({ ...item, folded: item.id !== id })));
  },
  fold(key: string, id: number): void {
    settle(key, id, () => ({ folded: true }));
  },
  close(key: string, id: number): void {
    const item = find(key, id);
    if (item) release(item);
    write(key, (list) => list.filter((other) => other.id !== id));
  },
};

/** The question a composer message asks as a side question: `/btw <question>`; "" for a bare `/btw`, null for any other message. */
export function sideQuestionOf(message: string): string | null {
  const found = /^\/btw(?:\s+([\s\S]*))?$/u.exec(message.trim());
  return found ? (found[1] ?? "").trim() : null;
}

/** A side conversation's questions and answers as quoted lines, for the message box: the agent reads them as quoted text. */
export function quotedSideAnswer(exchanges: readonly SideExchange[]): string {
  return exchanges.filter((exchange) => exchange.state === "answered")
    .flatMap((exchange) => [...`/btw ${exchange.question}`.split("\n"), ...(exchange.answer ?? "").split("\n")])
    .map((line) => line ? `> ${line}` : ">").join("\n");
}
