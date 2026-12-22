import type { PromptAnswer } from "../../../packages/protocol/protocol.ts";
import type { PaneProcessInfoProcess } from "../../../packages/protocol/runtime-api.ts";
import { copilotQuestion, copilotQuestionCommand } from "../dialogs/copilot-question.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { withRecord, type RecordRequest } from "../dialogs/record.ts";
import type { OmoAsk, ParsedPrompt } from "../dialogs/shared.ts";

/**
 * What must be in front of the pane (herdr's `pane.process_info`) before a card of the agent's is offered whose answer is
 * keys. herdr keeps naming the pane after an agent stopped behind its shell (Ctrl+Z) or gone from it, and the screen can
 * still show its last dialog: a key answered there would go to the shell, or to what runs in it.
 */
export interface Keyboard {
  /** The agent, by its program's name or by `runs`; no answer from herdr is not it. Without either: anything but an idle shell, no answer included. */
  readonly programs?: readonly string[];
  readonly runs?: (entry: PaneProcessInfoProcess) => boolean;
  /** The answer on Windows, which has no job control and lists no foreground process group. Left out, it is looked at there too. */
  readonly windows?: boolean;
  /** What the cards looked at start with (ParsedPrompt.responder), whose answer looks before each key itself (prompt-answer.ts); left out, every card, and every key (beforeKey). */
  readonly cards?: string;
  /** Looked at after a trust answered a moment ago is told from a new one, not before. */
  readonly afterTrust?: true;
  /** The generic card is looked at too. */
  readonly fallback?: true;
  /** One a script in front runs as its child has it too: herdr lists every process of the job in front, herdr-core its first one only. */
  readonly below?: true;
  /** The screen can hold a draft of the agent's own form: a blocked pane with no card is looked at too, and its input is then unverified. */
  readonly drafts?: true;
}

export interface PromptDriver {
  keyboard?: Keyboard;
  reads(status: string | undefined): boolean;
  parse(screen: string, ask: OmoAsk | null, trusted: boolean, open: OmoAsk[], sent: string | null, working: boolean): ParsedPrompt | null;
  suggestion?: (ansi: string) => string | null;
  owns?: (responder: string | undefined) => boolean;
  question?: {
    record: string;
    shown(screen: string): boolean;
    bind(screen: string, request: RecordRequest): ParsedPrompt | null;
  };
  approval?: { responder: string; bind: typeof withRecord };
  live?: {
    responder: string;
    bind(paneId: string, card: ParsedPrompt): ParsedPrompt;
    answer(paneId: string, card: ParsedPrompt, answer: PromptAnswer): "sent" | "gone" | null;
    closed(paneId: string, card: ParsedPrompt): boolean;
  };
}

/** Copilot's command must match the call still open in the pane's verified transcript. */
export const boundCopilotQuestion = {
  record: "copilot-question",
  shown: (screen: string) => copilotQuestion(screen, "") !== null,
  bind(screen: string, request: RecordRequest): ParsedPrompt | null {
    const card = copilotQuestion(screen, request.id);
    return card && copilotQuestionCommand(card) === request.command ? { ...card, copilotAsk: request } : null;
  },
};

export function dialogs(agent: string, options: Omit<PromptDriver, "parse" | "reads"> & { blockedOnly?: true } = {}): PromptDriver {
  const { blockedOnly, ...readers } = options;
  return {
    ...readers,
    reads: status => !blockedOnly || status === "blocked",
    parse: (screen, ask, trusted, open, sent, working) => parsePrompt(agent, screen, ask, trusted, open, sent, working),
  };
}

export function recordedApproval(agent: "hermes" | "kiro" | "agy") {
  return { responder: `${agent}-approval`, bind: withRecord };
}

/** A generic picker on these agents' screens is not one of their own dialogs. */
export function ownDialogs(agent: string, keyboard: Keyboard, approval?: PromptDriver["approval"]): PromptDriver {
  return dialogs(agent, { keyboard, owns: responder => responder?.startsWith(`${agent}-`) === true, ...(approval && { approval }) });
}
