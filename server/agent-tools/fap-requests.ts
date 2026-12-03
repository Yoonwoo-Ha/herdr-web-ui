import type { ChildQuestion, FapRequest, Untrusted } from "../../shared/harness-contract.generated.ts";
import { isRecord } from "../../shared/harness-tool.ts";
import type { InteractivePrompt } from "../../shared/protocol.ts";
import { fail, fromRefusal } from "./fap-errors.ts";

type Json = Record<string, unknown>;
const optionId = (index: number) => String(index);
const choiceIndex = (id: unknown) => typeof id === "string" && /^(?:[0-9]|[12][0-9]|3[01])$/.test(id) ? Number(id) : -1;

export function questionRequest(question: ChildQuestion): FapRequest {
  const options = question.choices.map((word, index) => ({ option_id: optionId(index), name: word.text }));
  return {
    request_id: question.id, request_kind: "elicitation", title: question.prompt.text, blocking: true,
    ...(options.length && { options }),
    ovis: { question },
  };
}

export function cardRequest(card: InteractivePrompt, trust: (text: string) => Untrusted, kinds: readonly (string | undefined)[] = []): FapRequest | null {
  if (card.kind === "menu" || card.fallback) return null;
  const permission = card.kind !== "question";
  const title = permission ? card.title : card.question;
  const options = card.options.flatMap((option, index) => option.action || index === card.custom_option_index ? [] : [{
    option_id: optionId(index), name: option.label, ...(kinds[index] && { option_kind: kinds[index] }),
  }]);
  return {
    request_id: card.id, request_kind: permission ? "permission" : "elicitation", title, blocking: true,
    ...(permission && { approval_kind: "permission" }),
    ...(options.length && { options }),
    ovis: { title: trust(title), ...(card.body && { description: trust(card.body) }),
      ...(!permission && { multiple: card.multi_select, accepts_text: card.custom_option_index !== null }),
      options: options.map(option => trust(option.name)) },
  };
}

export function requestAnswer(params: Json) {
  const invalid = () => fail("invalid_arguments", "Use a listed option_id or an elicitation answer with action and content.");
  const raw = params.answer;
  if (params.comment) return fail("unsupported", "This card cannot carry a comment.", undefined, { param: "comment", reason: "comment_unsupported" });
  if (params.option_id !== undefined && raw !== undefined) return invalid();
  const question_id = String(params.request_id);
  if (params.option_id !== undefined) {
    const choice = choiceIndex(params.option_id);
    return choice < 0 ? invalid() : { question_id, choice };
  }
  if (typeof raw === "string" && raw.length <= 4096 && raw.trim()) return { question_id, text: raw };
  if (!isRecord(raw) || Object.keys(raw).some(key => key !== "action" && key !== "content")) return invalid();
  if (raw.action === "decline" || raw.action === "cancel") {
    return raw.content !== undefined ? invalid() : fail("unsupported", "Only a person can dismiss the question; use thread_send answer with no choice to pass it to them.", undefined, { reason: "dismissal_unsupported" });
  }
  const content = raw.content;
  if (raw.action !== "accept") return invalid();
  if (typeof content === "string" && content.length <= 4096 && content.trim()) return { question_id, text: content };
  if (!isRecord(content) || Object.keys(content).some(key => key !== "option_ids" && key !== "text")) return invalid();
  const choices = Array.isArray(content.option_ids) ? content.option_ids.map(choiceIndex) : [];
  const text = content.text;
  if (content.option_ids !== undefined && (choices.length < 1 || choices.length > 32 || choices.includes(-1)) ||
      text !== undefined && (typeof text !== "string" || text.length > 4096 || !text.trim()) ||
      !choices.length && text === undefined) return invalid();
  return { question_id, ...(choices.length && { choices }), ...(typeof text === "string" && { text }) };
}

export function requestRefusal(reply: Json, request_id: string) {
  const refusal = fromRefusal(reply);
  const details: Json = { ...refusal.error.details, request_id };
  switch (details.ovis_code) {
    case "request_answered": {
      const { reason: outcome, ...known } = details;
      return fail("already_answered", refusal.error.message, undefined, { ...known, outcome });
    }
    case "request_not_found":
    case "unknown_session": return fail("not_found", refusal.error.message, undefined, details);
    case "unavailable":
    case "request_unavailable":
    case "unsupported": return fail("approval_unavailable", refusal.error.message, "Read the thread or open its card in Ovis.", details);
    case "waiting_human": return fail("scope_denied", refusal.error.message, refusal.error.next_action, details);
    default: return refusal;
  }
}
