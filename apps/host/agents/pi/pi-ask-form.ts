import { placed } from "../../../../packages/agents/screen.ts";
import type { Form } from "../../../../packages/api/runtime.ts";
import { answerPiAskUser, bindPiAsk, piAskUserPrompt } from "./pi-ask-bridge.ts";
import { bridgeState, piForegroundBridge, piTranscriptPath } from "./pi.ts";

/**
 * The form of pi-ask that stands in a pane, as the new screens ask it: a card for each of its questions, as far as Ovis's
 * extension of pi vouches for it (pi-ask-bridge.ts). The answers are kept here until the last one is given, and go to pi-ask together.
 */
export async function piAskForm(pane: string): Promise<Form | null> {
  const pi = await piForegroundBridge(pane);
  // most have none open, and this one word of it tells that
  if (!pi || !(await bridgeState(pi.socket))?.flows.length) return null;
  const transcript = await piTranscriptPath(pane);
  if (!transcript || !("path" in transcript)) return null;
  const bound = await bindPiAsk(pane, transcript);
  if (!bound) return null;
  const { flow, generation } = bound, card = piAskUserPrompt(pane, transcript.path, bound), step = card.piAskUser!.stepIndex, { label } = flow.questions[step]!;
  const given = card.default_option_indices ?? (card.default_option_index == null ? [] : [card.default_option_index]), own = card.default_custom_text;
  return {
    mark: JSON.stringify([generation, flow.flowId, flow.createdAt]), since: flow.createdAt,
    asked: {
      // pi-ask calls one without a name by its number, which its place says as well
      text: card.question, about: flow.title || null, ...label && label !== `Q${step + 1}` && { topic: label }, ...placed(step + 1, flow.questions.length),
      many: card.multi_select, write: true, optional: true, prose: true, ...step + 1 < flow.questions.length && { kept: true }, ...card.can_step_back && { back: "left" }, ...(given.length > 0 || own) && { given: { options: given.map((at) => String(at + 1)), text: own ?? null } },
      // the last one is for own words
      options: card.options.slice(0, -1).map(({ label, description }, at) => ({ id: String(at + 1), label, detail: description })),
    },
    async answer({ options, text, back }, access = new AbortController().signal) {
      const chosen = options.map((id) => Number(id) - 1), words = text ? { custom_text: text } : {};
      const said = back ? { step_back: true } : card.multi_select || chosen.length > 1 ? { option_indices: chosen, ...words } : chosen.length > 0 ? { option_index: chosen[0]!, ...words } : { custom_text: text ?? "" };
      const { response } = await answerPiAskUser(pane, card, { pane_id: pane, prompt_id: card.id, ...said }, access);
      return response.ok ? "delivered" : response.status === 409 ? "gone" : response.status === 504 ? "unclear" : "refused";
    },
  };
}
