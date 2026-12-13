import type { PanePromptResponse, PromptAnswer } from "../../../packages/protocol/protocol.ts";
import { paneRead, paneScrollInfo } from "../herdr/client.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { cmdCard, cmdPending } from "../approvals/cmd-card.ts";
import { ANSI_RE, parsedByPublicPrompt } from "../dialogs/shared.ts";
import { SUGGESTION_READ_MS, claudeInputDraft, claudeRestoredDraft, viewportShowsLive } from "../agents/claude/claude-input.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { chatSent, commandOutcomes, lastChatSubmitted } from "./command-sends.ts";
import { currentPrompt, promptChanged, type PromptRequestOptions, readPrompt, withHeldPermission, withPlanFile } from "./prompt-read.ts";
import { answerPrompt } from "./prompt-answer.ts";

/**
 * The chat's own message back in Claude's box (claudeRestoredDraft), only when the live screen holds
 * it: a pane scrolled into its history can show an older box with the same words.
 */
async function restoredOnLiveScreen(paneId: string, viewport: string): Promise<string | null> {
  // the last chat send remains owned when Claude puts a cancelled send back in its input box
  const sent = lastChatSubmitted(paneId);
  const plain = (text: string): string => text.replace(ANSI_RE, "").replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
  if (claudeRestoredDraft(plain(viewport), viewport, sent) === null) return null;
  const detection = async (): Promise<string> => (await paneRead({ paneId, source: "detection", format: "text", timeoutMs: SUGGESTION_READ_MS })).text;
  const before = await detection();
  if (!claudeInputDraft(before, null)) return null;
  const scrollBefore = await paneScrollInfo(paneId);
  const colors = (await paneRead({ paneId, source: "visible", format: "ansi", timeoutMs: SUGGESTION_READ_MS })).text;
  const scrollAfter = await paneScrollInfo(paneId);
  const live = await detection();
  return viewportShowsLive(scrollBefore, scrollAfter, colors, before, live) ? claudeRestoredDraft(live, colors, sent) : null;
}

export async function handlePromptRequest(request: Request, url: URL, options: PromptRequestOptions = {}): Promise<Response | null> {
  if (url.pathname !== "/api/pane/prompt" && url.pathname !== "/api/pane/prompt/answer") return null;
  setRequestRoute(url.pathname);
  try {
    if (url.pathname === "/api/pane/prompt") {
      if (request.method !== "GET") return badRequest("method_not_allowed", "GET is required.");
      const paneId = url.searchParams.get("pane_id")?.trim();
      if (!paneId) return badRequest("missing_pane_id", "pane_id is required.");
      const cmd = cmdPending(options.approvals, paneId);
      if (cmd) return jsonResponse({ prompt: cmdCard(cmd), suggestion: null, restored: null } satisfies PanePromptResponse);
      const readSendId = chatSent.get(paneId)?.commands.at(-1)?.id;
      const read = await readPrompt(paneId, options.codexHome, options.openCodeStateDir, options.openCodeState, request.signal);
      if (read.stale) return promptChanged();
      const { agent, status } = read;
      // `plan=0` is how a connection server asks for a watching device through its PC proxy, which
      // reaches this PC with its own credential: it only ever narrows the answer
      const watching = options.readOnly || url.searchParams.get("plan") === "0";
      const prompt = watching ? read.prompt : await withPlanFile(read.prompt, options.claudeTranscript?.(paneId));
      // no menu up: what the agent suggests typing next (Claude, and gjc and omp with their
      // suggestions turned on), for the composer's placeholder, and the chat's own last message where
      // Claude put it back into the box on a cancel. Only a nicety: it is read only while the agent
      // waits for the next prompt (a working agent shows none), and a failed or slow read of it (a
      // herdr without ansi reads, a busy one) leaves the prompt answer as it is, on time. gjc's and
      // omp's box is read only at the bottom of the screen: a viewport scrolled into the history
      // could end in an older frame of it. The snapshot's scroll is from before the read, so for a
      // suggestion found there, where the viewport is gets asked again (another device may have
      // scrolled meanwhile), within the same short deadline as the read; a look herdr does not
      // answer in time proves nothing, and offers none.
      const parseSuggestion = agentDriver(agent).prompt?.suggestion ?? null;
      const scrolled = agent !== "claude" && (read.pane.scroll?.offset_from_bottom ?? 0) > 0;
      // herdr-core (hc) does not know gjc, so a gjc pane there has no status: its box is read all the same, as
      // gjc draws its suggestion only in the empty box after a turn, never while it works (release QA 8a)
      const resting = status === "idle" || status === "done" || (agent === "gjc" && status === "unknown");
      const box = prompt === null && parseSuggestion !== null && !scrolled && resting
        ? await paneRead({ paneId, source: "visible", format: "ansi", timeoutMs: SUGGESTION_READ_MS })
          .then((read) => read.text, () => null)
        : null;
      const found = box === null || parseSuggestion === null ? null : parseSuggestion(box);
      const suggestion = found === null || agent === "claude" ? found
        : await paneScrollInfo(paneId, undefined, SUGGESTION_READ_MS).then((scroll) => (scroll?.offset_from_bottom ?? 0) > 0 ? null : found, () => null);
      const outcomes = await commandOutcomes(paneId, read.pane, read.prompt, read.screen, readSendId, options.codexHome, read.snapshot);
      return jsonResponse({
        prompt: withHeldPermission(paneId, prompt, options.approvals),
        suggestion,
        restored: box === null || agent !== "claude" ? null : await restoredOnLiveScreen(paneId, box).catch(() => null),
        ...(outcomes.length ? { outcomes: watching ? outcomes.map(({ preview: _preview, result_text: _resultText, ...outcome }) => outcome) : outcomes } : {}),
      } satisfies PanePromptResponse);
    }

    if (request.method !== "POST") return badRequest("method_not_allowed", "POST is required.");
    let body: PromptAnswer;
    try {
      body = await request.json() as PromptAnswer;
    } catch {
      return badRequest("invalid_json", "The request body must be valid JSON.");
    }
    if (!body || typeof body !== "object") return badRequest("invalid_answer", "The answer body is required.");
    if (typeof body.pane_id !== "string" || !body.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required.");
    if (typeof body.prompt_id !== "string" || !body.prompt_id) return badRequest("invalid_answer", "prompt_id is required.");
    return await answerPrompt(request, body, options);
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * The composer pick supplies consent only for the model it names, not any other Claude confirmation, and only for the
 * dialog `card` it first saw (null before it saw one): one that replaced it is the person's own. null: no such dialog
 * shows. `answered` false: the answer was refused as the card changed under its reread, and that card may be answered
 * again; any other end is final, even a key that went through but could not be acknowledged.
 */
export async function confirmClaudeModelSwitch(
  pick: { paneId: string; label: string; card: string | null; signal: AbortSignal },
  options: PromptRequestOptions,
): Promise<{ card: string; answered: boolean } | null> {
  const { paneId, label, card, signal } = pick;
  if (signal.aborted) return null;
  const shown = await currentPrompt(paneId, { ...options, signal });
  if (signal.aborted || shown === null || parsedByPublicPrompt.get(shown.prompt)?.claudeModelSwitch !== label) return null;
  if (card !== null && shown.prompt.id !== card) return null;
  // The card's occurrence id and cursor are verified again in the same pane queue as a card tap.
  const response = await answerPrompt(pick, { pane_id: paneId, prompt_id: shown.prompt.id, option_index: 0 }, options);
  const code = response.ok ? null : ((await response.clone().json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
  return { card: shown.prompt.id, answered: code !== "prompt_changed" };
}
