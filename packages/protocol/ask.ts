/**
 * A question a project's Collie (core/collies.ts) asks its person: docs/sdk-sessions.md. The Collie asks with one SDK call
 * and ends its turn. The person presses an answer on the card in Chat, and the host sends it to the same conversation as an
 * ordinary Chat message. The agent's own question tool is something else (pane-prompt.ts).
 */
import { hasNoControlCharacters } from "./launch-rules.ts";
import type { TaskAgent } from "./native-task.ts";

/**
 * `open`: waits for the person. `sending`: answered, on its way. `delivered`: the conversation took the answer.
 * `undelivered`: answered, and nothing was typed (`reason`); only a person sends it again. `unknown`: it may have arrived,
 * and nothing is sent again. `withdrawn`: the agent or the person closed it, or its terminal ended. `expired`: too old.
 */
export type AskState = "open" | "sending" | "delivered" | "undelivered" | "unknown" | "withdrawn" | "expired";

export interface AskChoice { readonly label: string }

export interface Ask {
  readonly id: string;
  /** Raised by each change: an answer names the one it saw, so a late press answers nothing. */
  readonly rev: number;
  /** The asking agent's pane, followed as it moves. */
  readonly from: string;
  readonly agent: TaskAgent;
  readonly state: AskState;
  readonly question: string;
  /** One line: why it matters. */
  readonly why?: string;
  /** The recommended answer first; none for a device that only watches (watchedAsk). */
  readonly choices: readonly AskChoice[];
  /** The answer, by its place in `choices`. */
  readonly choice?: number;
  /** The name of the device it was answered from; absent for this PC itself. */
  readonly answeredBy?: string;
  readonly reason?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** POST /api/asks/create, from the Collie's own pane. The same key and request answers the same ask. */
export interface AskCreate {
  readonly from: string;
  readonly key: string;
  readonly question: string;
  readonly why?: string | undefined;
  readonly choices: readonly AskChoice[];
}

/** POST /api/asks/answer, from a person's page only. */
export interface AskAnswer { readonly id: string; readonly rev: number; readonly choice: number }

type AskCards = "work" | "refused" | "untested";
/** Whether question cards work with each agent that can be a Collie. Only one they work with is told to use them. */
export const ASK_AGENTS: Readonly<Record<string, AskCards>> = { claude: "work", codex: "refused", agy: "untested", pi: "untested" } satisfies Record<TaskAgent, AskCards>;

/** Why a question cannot be a card, in words the asking agent can act on: the host and the SDK say the same. */
export const ASK_REFUSALS = {
  ask_collie_only: "Only a project's Collie asks with a card. Ask in your reply instead.",
  ask_agent_unsupported: "Question cards do not work with Codex yet. Ask in your reply instead.",
  ask_target_required: "Ovis cannot verify the conversation in this pane, so an answer could not reach it. Ask in your reply instead.",
} as const;

/** Every ask the PC keeps, whole, after each change. A connection that may not answer gets each one as `watchedAsk`. */
export interface AsksFrame { readonly type: "asks"; readonly asks: readonly Ask[] }

export const ASKS_PATH = "/api/asks";
export const ASK_QUESTION_MAX = 140;
export const ASK_WHY_MAX = 280;
export const ASK_LABEL_MAX = 40;
export const ASK_CHOICES_MAX = 3;
/** Cards one conversation may have waiting at once. */
export const ASK_OPEN_MAX = 2;

/** An ask that still needs the person: a press, or a look at an answer that did not arrive. */
export const askWaits = (ask: Ask): boolean => ask.state === "open" || ask.state === "undelivered";

/** What a watching device, or another PC, is told: the question and its state. Not why it is asked, nor any answer. */
export const watchedAsk = ({ id, rev, from, agent, state, question, createdAt, updatedAt }: Ask): Ask =>
  ({ id, rev, from, agent, state, question, choices: [], createdAt, updatedAt });

const line = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= max && hasNoControlCharacters(value);
/** The answer is typed into the agent's box, where a first `/`, `!` or `#`, or an `@` or `$` word, means something else. */
const plain = (value: string): boolean => !/(?:^|\s)[@$]/u.test(value);

/** What is wrong with a question, in words the asking agent can act on; null when it can be asked. */
export function askFault({ question, why, choices }: Record<"question" | "why" | "choices", unknown>): string | null {
  if (!line(question, ASK_QUESTION_MAX)) return `question must be one line of at most ${ASK_QUESTION_MAX} characters.`;
  if (why !== undefined && !line(why, ASK_WHY_MAX)) return `why must be one line of at most ${ASK_WHY_MAX} characters.`;
  if (!Array.isArray(choices) || choices.length < 2 || choices.length > ASK_CHOICES_MAX) return `Offer 2 to ${ASK_CHOICES_MAX} choices, the recommended one first.`;
  const labels = choices.map((choice: unknown) => choice !== null && typeof choice === "object" && Object.keys(choice).join() === "label"
    ? (choice as Record<string, unknown>)["label"] : undefined);
  if (!labels.every(label => line(label, ASK_LABEL_MAX))) return `Each choice needs only a label: one line of at most ${ASK_LABEL_MAX} characters.`;
  if (new Set(labels).size !== labels.length) return "Give each choice its own label.";
  if (!labels.every(label => /^[\p{L}\p{N}]/u.test(label))) return "Start each label with a letter or a number.";
  if (![question, ...labels].every(plain)) return "Leave words that start with @ or $ out of the question and its labels.";
  return null;
}

/** What the agent reads as its next message. Chat draws this turn as one line (askAnswerOf). */
export const askAnswerText = (ask: Pick<Ask, "id" | "question">, label: string): string =>
  `${label}\n\n(Ovis: the person chose this answer to your question "${ask.question}". Ask ${ask.id})`;

const ANSWER = /^([^\n]+)\n+\(Ovis: the person chose this answer to your question "([^\n]+)"\. Ask ([0-9a-f-]{36})\)$/u;

/** The answer a user turn holds, for drawing it only: anyone can type these words. */
export function askAnswerOf(text: string): { id: string; question: string; label: string } | null {
  const match = ANSWER.exec(text.trim());
  return match ? { label: match[1]!, question: match[2]!, id: match[3]! } : null;
}
