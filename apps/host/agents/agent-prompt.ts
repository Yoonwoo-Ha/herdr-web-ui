import type { PromptAnswer } from "../../../packages/protocol/protocol.ts";
import { copilotQuestion, copilotQuestionCommand } from "../dialogs/copilot-question.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { withRecord, type RecordRequest } from "../dialogs/record.ts";
import type { OmoAsk, ParsedPrompt } from "../dialogs/shared.ts";

export interface PromptDriver {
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
export function ownDialogs(agent: string, approval?: PromptDriver["approval"]): PromptDriver {
  return dialogs(agent, { owns: responder => responder?.startsWith(`${agent}-`) === true, ...(approval && { approval }) });
}
