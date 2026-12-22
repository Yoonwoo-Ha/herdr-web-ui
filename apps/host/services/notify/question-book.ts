/**
 * The questions panes wait on, as web push has them (push.ts): for each, who is still owed its alert and what the
 * question is told apart by. Kept in the state folder (push-questions.json), so that a restart neither loses a question
 * whose alert was still waiting nor tells one a second time, and so that a question asked, or answered, while nobody
 * listened (Ovis was down, a remote PC's link was lost, herdr's events had a gap) is seen for what it is once the pane
 * is read again. A question is in the book from its asking until it is over, told or not: one that waits and is not in
 * the book was asked while nobody listened.
 *
 * A status names no question. Two reads of a waiting pane are taken for one asking unless something says otherwise:
 * - its terminal: a pane's own for as long as it lives;
 * - its `mark`: when the runtime last changed the pane's status. Herdr 1 counts its changes (`state_change_seq`, which
 *   stands still while a question waits and goes on by two for an answer and the next question), herdr-core dates them.
 * A question only drawn on the screen has neither: its card's content is read again (card-waits.ts `restore`).
 * Marks are compared where a change may have gone unheard (`doubted`): at every roster of this PC, whose stream has
 * short gaps of its own, and at the first one after a remote PC's link was lost. That PC's rows do not say which question
 * its Ovis read from a screen, under which the count may go on.
 *
 * It loads no runtime code, so that formal/question-book.tla.ts can run it.
 */
import { ownsItsStatus } from "../../../../packages/protocol/agent-status.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

/** `run`: the herdr whose count `at` is, where it is a count. */
export interface QuestionMark { readonly run?: string; readonly at: number }

/** What one report or read of a waiting pane says of its question; what is absent, nothing said. */
export interface QuestionFacts {
  readonly terminal?: string | undefined;
  readonly mark?: QuestionMark | undefined;
  /** the content id of the card it was read from */
  readonly card?: string | undefined;
}

interface Question extends QuestionFacts { readonly owed: readonly string[] }
export type SavedQuestion = Question & { readonly pane: string };

/** What a read of a pane says of its question: another one, the one before still owed to these, or that it is over. */
export type QuestionNews = "new" | "over" | { readonly owed: readonly string[] } | null;

/** More panes than wait at once anywhere; the oldest question goes first. */
export const QUESTIONS_KEPT = 500;

export class QuestionBook {
  private readonly questions = new Map<string, Question>();
  /** panes whose question may have been answered, and another asked, since it was last heard of */
  private readonly doubted = new Set<string>();

  constructor(saved: readonly SavedQuestion[], private readonly save: (questions: readonly SavedQuestion[]) => void) {
    for (const { pane, ...question } of saved.slice(-QUESTIONS_KEPT)) {
      this.questions.set(pane, question);
      this.doubted.add(pane);
    }
  }

  has(pane: string): boolean { return this.questions.has(pane); }
  panes(): string[] { return [...this.questions.keys()]; }

  /** The questions known by their cards that nobody has read again since they were doubted. */
  doubtedCards(): { pane: string; card: string; terminal: string | undefined }[] {
    return [...this.doubted].flatMap((pane) => {
      const { card, terminal } = this.questions.get(pane) ?? {};
      return card === undefined ? [] : [{ pane, card, terminal }];
    });
  }

  /** The pane asks something else than before: `owed` are to hear of it. */
  asked(pane: string, owed: readonly string[], facts: QuestionFacts): void {
    this.questions.delete(pane);
    this.doubted.delete(pane);
    this.put(pane, { owed, ...known(facts) });
    for (const oldest of this.questions.keys()) {
      if (this.questions.size <= QUESTIONS_KEPT) break;
      this.over(oldest);
    }
  }

  /** The question is the one before, and now `owed` to these alone. */
  owe(pane: string, owed: readonly string[]): void {
    const question = this.questions.get(pane);
    if (question && !(question.owed.length === owed.length && owed.every((who) => question.owed.includes(who)))) this.put(pane, { ...question, owed });
  }

  told(pane: string, who: string): void {
    const question = this.questions.get(pane);
    if (question?.owed.includes(who)) this.put(pane, { ...question, owed: question.owed.filter((other) => other !== who) });
  }

  /** Answered, or its pane is gone. */
  over(pane: string): void {
    this.doubted.delete(pane);
    if (this.questions.delete(pane)) this.write();
  }

  moved(from: string, to: string): void {
    const question = this.questions.get(from);
    if (!question || from === to) return;
    const doubted = this.doubted.delete(from);
    this.questions.delete(from);
    if (doubted) this.doubted.add(to); else this.doubted.delete(to);
    this.put(to, question);
  }

  /** The question `terminal` waited on under an ID that is `gone`: its pane moved, and nobody told of the move here, nor maybe of an answer before it. */
  follow(pane: string, terminal: string, gone: (pane: string) => boolean): void {
    if (this.questions.has(pane)) return;
    for (const [other, question] of this.questions) if (question.terminal === terminal && gone(other)) { this.moved(other, pane); this.doubted.add(pane); return; }
  }

  /** Nobody listened to these panes for a while. */
  unheard(which: (pane: string) => boolean): void {
    for (const pane of this.questions.keys()) if (which(pane)) this.doubted.add(pane);
  }

  /** Only these may still be told: the others are no longer anybody's. */
  keep(who: (owed: string) => boolean): void {
    for (const [pane, question] of [...this.questions]) if (!question.owed.every(who)) this.put(pane, { ...question, owed: question.owed.filter(who) });
  }

  /**
   * A read of the pane that no event heard of it is newer than. `asked`: whether the pane was last heard asking,
   * undefined where nothing was heard of it since this server started. `news`: whether the read may tell what no event
   * did; one that may not leaves the beginning and the end of a known pane's question to its events.
   */
  read(pane: string, asked: boolean | undefined, asks: boolean, facts: QuestionFacts, news: boolean): QuestionNews {
    const question = this.questions.get(pane);
    if (!asks) {
      if (asked && !news) return null;
      this.over(pane);
      return asked ? "over" : null;
    }
    if (asked === false) return news ? "new" : null;
    if (!question) return asked ? null : "new";
    if (this.doubted.delete(pane) && !sameQuestion(question, facts)) return "new";
    const terminal = question.terminal ?? facts.terminal;
    // the mark it had first: a roster may run ahead of the events, and show the next question's
    const mark = question.mark && question.mark.run === facts.mark?.run ? question.mark : facts.mark ?? question.mark;
    if (terminal !== question.terminal || mark !== question.mark) this.put(pane, { ...question, ...known({ mark, terminal }) });
    return asked ? null : { owed: question.owed };
  }

  private put(pane: string, question: Question): void {
    this.questions.set(pane, question);
    this.write();
  }

  private write(): void {
    this.save([...this.questions].map(([pane, question]) => ({ pane, ...question })));
  }
}

function known({ terminal, mark, card }: QuestionFacts): QuestionFacts {
  return { ...(terminal ? { terminal } : {}), ...(mark ? { mark } : {}), ...(card === undefined ? {} : { card }) };
}

/** Counts of two runs of herdr say nothing of each other: a terminal that outlived the first (a handoff) still waits. */
function sameQuestion(before: QuestionFacts, now: QuestionFacts): boolean {
  if (before.terminal && now.terminal && before.terminal !== now.terminal) return false;
  return !before.mark || !now.mark || before.mark.run !== now.mark.run || before.mark.at === now.mark.at;
}

/**
 * Each waiting pane's mark, as the runtime's own status has it. None for an agent whose status Ovis reads from its
 * session file, as the runtime's stands still or moves for other reasons there, and none where the runtime itself does
 * not say that the pane waits.
 */
export function questionMarks({ panes, agents }: Pick<SessionSnapshot, "panes" | "agents">, run: string | undefined): Map<string, QuestionMark> {
  const counts = new Map(agents.map((agent) => [agent.pane_id, agent.state_change_seq]));
  const marks = new Map<string, QuestionMark>();
  for (const { pane_id: pane, agent, agent_status: status, core_status_time: time } of panes) {
    if (status !== "blocked" || ownsItsStatus(agent)) continue;
    const count = counts.get(pane);
    if (time) { if (time.state === "blocked") marks.set(pane, { at: time.status_ms }); }
    else if (count !== undefined) marks.set(pane, { ...(run === undefined ? {} : { run }), at: count });
  }
  return marks;
}

/** The questions a file holds: an entry that is not one is left out. */
export function parseQuestions(value: unknown): SavedQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): SavedQuestion[] => {
    const { pane, owed, terminal, mark, card } = (entry ?? {}) as Partial<Record<keyof SavedQuestion, unknown>>;
    if (typeof pane !== "string" || !Array.isArray(owed)) return [];
    const { run, at } = (mark ?? {}) as Partial<Record<keyof QuestionMark, unknown>>;
    return [{
      pane, owed: owed.filter((who): who is string => typeof who === "string"),
      ...known({
        terminal: typeof terminal === "string" ? terminal : undefined, card: typeof card === "string" ? card : undefined,
        mark: typeof at === "number" ? { ...(typeof run === "string" ? { run } : {}), at } : undefined,
      }),
    }];
  });
}
