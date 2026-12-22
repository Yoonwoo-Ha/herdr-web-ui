import type { ConversationSearchResponse } from "../../../packages/protocol/conversation-search.ts";
import { searchTurns } from "../../../packages/protocol/conversation-search.ts";
import { ConversationUnavailable, HistoryChanged, type ConversationPage, type RecognizedConversation } from "./conversation.ts";
import { MAX_PAGE_PROMPTS } from "./transcript-pages.ts";

/**
 * What one search answer may read before it says where to go on: a 1000-prompt Claude session of
 * 25 MB parses as 20 pages of 50 prompts in about 0.8 s on a desktop (2000 prompts, 2.3 s), so a
 * long session takes the browser a few answers, each one a little over a second at most.
 */
export const SEARCH_PAGES = 20;
export const SEARCH_MS = 1000;
export const SEARCH_MATCHES = 50;

export async function searchConversationPages(read: (page: ConversationPage) => Promise<RecognizedConversation>, pattern: RegExp,
  { before, historyId, signal }: { before?: string | undefined; historyId?: string | undefined; signal?: AbortSignal }, now: () => number = () => performance.now()): Promise<ConversationSearchResponse> {
  const started = now();
  const matches: ConversationSearchResponse["matches"] = [];
  let cursor = before;
  let history = historyId;
  for (let pages = 1; ; pages++) {
    // a search box that was closed reads no further page, on this PC or on another one
    signal?.throwIfAborted();
    const page = await read({ ...(cursor === undefined ? {} : { before: cursor }), prompts: MAX_PAGE_PROMPTS }).catch((error: unknown) => {
      throw error instanceof ConversationUnavailable && cursor !== undefined ? new HistoryChanged() : error;
    });
    if (history !== undefined && page.history_id !== history) throw new HistoryChanged();
    history = page.history_id;
    matches.push(...searchTurns(page.turns, pattern));
    if (page.cursor === null) return { history_id: history, matches, cursor: null };
    cursor = page.cursor;
    if (pages >= SEARCH_PAGES || matches.length >= SEARCH_MATCHES || now() - started >= SEARCH_MS) return { history_id: history, matches, cursor };
  }
}
