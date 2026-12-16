import type { ConversationTurn } from "../../../../packages/protocol/conversation.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { type AgentChanges, type AnswerAsk, lastAnswer } from "../../panes/agent-changes.ts";

/**
 * local patch 25: a pane's turns of its newest `prompts`, which conversation they are and the source read (its parser
 * says whether unmarked words can be an answer); null: none to read. What its last answer is read from.
 */
export type AnswerReader = (paneId: string, prompts: number) => Promise<{ turns: readonly ConversationTurn[]; history: string; source?: string } | null>;

/** the prompts a read reaches back over: the newest two, and wider once where they hold no finished answer */
const ANSWER_PROMPTS = 2;
const ANSWER_WIDE_PROMPTS = 20;
/** how long after a turn's end a conversation that does not show it yet is read once more */
export const ANSWER_RETRY_MS = 5_000;

/**
 * local patch 25: reads this PC's conversations for the time of their last answer (the Last reply order), as
 * AgentChanges asks: once each, and again at a status or conversation change. One read at a time, a page of the
 * newest prompts, never the whole file. Another PC's agents keep the time their status settled.
 */
export class LastAnswers {
  private reader: AnswerReader | null = null;
  private reads: Promise<void> = Promise.resolve();

  constructor(private readonly changes: AgentChanges, private readonly retryMs: number,
    private readonly host: { stopped: () => boolean; answered: () => void }) {}

  start(reader: AnswerReader, panes: readonly HerdrPane[] | undefined): void {
    this.reader = reader;
    this.ask(panes);
  }

  ask(panes: readonly HerdrPane[] | undefined): void {
    const reader = this.reader;
    if (reader === null || this.host.stopped() || panes === undefined) return;
    for (const ask of this.changes.unanswered(LOCAL_MACHINE, panes)) this.queue(reader, ask, false);
  }

  private queue(reader: AnswerReader, ask: AnswerAsk, again: boolean): void {
    this.reads = this.reads.then(() => this.read(reader, ask, again));
  }

  private async read(reader: AnswerReader, ask: AnswerAsk, again: boolean): Promise<void> {
    if (this.host.stopped()) return;
    const found = async () => {
      const page = await reader(ask.paneId, ANSWER_PROMPTS);
      const answered = page === null ? undefined : lastAnswer(page.turns, ask.working, page.source);
      // a long working stretch (tools, a compaction) can fill the newest prompts: their finished answer is further back
      if (page === null || answered !== undefined) return page && { answered, history: page.history };
      const wide = await reader(ask.paneId, ANSWER_WIDE_PROMPTS);
      return wide && { answered: lastAnswer(wide.turns, ask.working, wide.source), history: wide.history };
    };
    const read = await found().then(
      (answer) => answer === null ? "same" as const : this.changes.answer(LOCAL_MACHINE, ask, answer),
      (error: unknown) => {
        // a conversation still being found is read once more; after that the status's time stays the order's until the next turn's end
        if (again) console.warn(`Cannot read ${ask.paneId}'s last answer: ${error instanceof Error ? error.message : String(error)}`);
        return "failed" as const;
      });
    if (this.host.stopped()) return;
    if (read === "changed") this.host.answered();
    // a status can settle before the conversation is written: read once more, after which the answer kept stands
    if ((read === "behind" || read === "failed") && !again) setTimeout(() => this.queue(reader, ask, true), this.retryMs).unref?.();
  }
}
