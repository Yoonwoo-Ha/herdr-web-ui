import type { InteractivePrompt, PromptAnswer } from "../../../packages/protocol/protocol.ts";
import { CODEX_MENU_ROW_LIKE } from "../dialogs/codex.ts";
import { agentProcesses, ompTranscriptPath } from "./transcript-paths.ts";
import { paneGet, paneProcessInfo } from "../herdr/client.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import type { Keyboard } from "../agents/agent-prompt.ts";
import { jobProcessesBelow } from "../platform/foreground-job.ts";
import { plainPosixShell } from "../platform/shell-quote.ts";
import { OmoAskReader, ompAsksAfter } from "../agents/common/omo-ask.ts";
import { ompOpenCall } from "../agents/omp/omp-ask.ts";
import { piAskActivity } from "../agents/pi/pi-ask-bridge.ts";
import { type AnswerStep, KEY, type ParsedPrompt, keySteps, navigationKeys, parsedByPublicPrompt } from "../dialogs/shared.ts";
import { capabilities } from "../runtime/capabilities.ts";
import type { RecordOutcome } from "./record-cards.ts";

export class InvalidAnswer extends Error {}

/**
 * How a card's own key goes. hc holds one sent by name until nobody has typed for 3 s, and then presses it on whatever is
 * there: the agent can show its next card meanwhile. So there it goes `direct`, right after the look its sender takes at
 * the card once the attach is open, and as `automatic` input: it is no draft of the person's for hc to hold their next
 * chat message for (#5518). Herdr presses a key at once and is asked for nothing more.
 */
export const cardKey = (): { automatic?: true; direct?: true } => capabilities().attach === "hc" ? { automatic: true, direct: true } : {};

export const singleLineInlineEditor = (responder: ParsedPrompt["responder"]): boolean =>
  responder === "pi-ask-question" || responder === "pi-questionnaire-question";

export function answerKeys(prompt: InteractivePrompt, answer: Pick<PromptAnswer, "option_index" | "option_indices" | "custom_text">): AnswerStep[] {
  const parsed = parsedByPublicPrompt.get(prompt);
  if (!parsed) throw new InvalidAnswer("The prompt was not produced by parseInteractivePrompt.");
  if (parsed.piQuestionnaireInput !== undefined) throw new InvalidAnswer("Finish or cancel the terminal-owned questionnaire draft in the terminal.");
  const combined = Boolean(parsed.checks_with_text && parsed.multi_select && answer.option_indices !== undefined && answer.custom_text !== undefined && answer.option_index === undefined);
  const supplied = [answer.option_index !== undefined, answer.option_indices !== undefined, answer.custom_text !== undefined].filter(Boolean).length;
  if (supplied !== 1 && !combined) throw new InvalidAnswer("Exactly one answer is required.");

  if (answer.custom_text !== undefined) {
    if (typeof answer.custom_text !== "string") throw new InvalidAnswer("Custom text must be a string.");
    // A raw newline/control in rpiv's inline input can submit it and type into the next
    // question, review, or composer. Validate before trimming and before any navigation.
    if (singleLineInlineEditor(parsed.responder) && /[\u0000-\u001f\u007f-\u009f]/.test(answer.custom_text)) {
      throw new InvalidAnswer("Custom answers must be one line without control characters.");
    }
    // dsh-tui reads a control byte inside the typed run as its key (measured on 0.20.0): ESC [B moves to an option the
    // answer then carries, Ctrl+C or a lone ESC cancels the question
    if ((parsed.responder === "agy-question" || parsed.responder === "dsh-question") && (/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]|\r(?!\n)/.test(answer.custom_text))) {
      throw new InvalidAnswer("Custom text contains unsupported control characters.");
    }
    // Codex's queued question takes a line break typed as itself (LF) and shows each line on its own rows;
    // any other control character is a key there (CR submits, ESC and Tab move), and spaces ending a line are drawn as
    // nothing, so the answer could not be read back off the screen before its Enter: refused before anything is typed
    if (parsed.responder === "codex-async-question") {
      for (let at = 0; at < answer.custom_text.length; at += 1) {
        const code = answer.custom_text.charCodeAt(at);
        if ((code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f)) throw new InvalidAnswer("Custom text contains unsupported control characters.");
      }
      const lines = answer.custom_text.trim().split("\n");
      if (lines.some((line) => /\s$/.test(line))) throw new InvalidAnswer("A line of the answer ends in spaces Codex does not show; remove them and send again.");
      // a later line drawn like the menu's own row (a number and a dot) could not be told from it
      if (lines.slice(1).some((line) => CODEX_MENU_ROW_LIKE.test(line))) throw new InvalidAnswer("A later line of the answer reads like one of the question's options; send it from the terminal.");
    }
    if (parsed.claudeAsk && parsed.multi_select && parsed.checkedOptionIndices.some(index => index !== parsed.customMenuIndex)) {
      throw new InvalidAnswer("Clear the checked options in the terminal before sending only a write-in answer.");
    }
    const text = answer.custom_text.trim();
    if (!text || parsed.customMenuIndex === null || (parsed.multi_select && parsed.responder !== "claude-question" && !parsed.checks_with_text)) throw new InvalidAnswer("This prompt does not accept a custom answer.");
    let picked: number[] | undefined;
    if (answer.option_indices !== undefined) {
      if (!Array.isArray(answer.option_indices)) throw new InvalidAnswer("Option indices must be an array.");
      picked = [...new Set(answer.option_indices)];
      if (picked.some((choice) => !Number.isInteger(choice) || choice < 0 || choice >= parsed.options.length)) {
        throw new InvalidAnswer("An option index is outside the displayed range.");
      }
      // ticks with typed text are sent only by a card whose own steps take both (agy's write-in); any other card that
      // says it takes them (pi-ask's form, answered through its bridge) would type the text and drop the ticks
      if (!parsed.customSteps) throw new InvalidAnswer("This prompt does not take ticks and typed text together.");
    }
    if (parsed.responder === "fallback-gjc-menu") {
      if (/[\r\n]/.test(text)) throw new InvalidAnswer("Use the terminal for a multiline GJC custom answer.");
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) throw new InvalidAnswer("Custom text contains unsupported control characters.");
      // GJC handles bracketed paste atomically without /, @ or # autocomplete, as in core/pending.ts.
      return [...keySteps([...navigationKeys(parsed.customMenuIndex - parsed.selectedIndex), KEY.enter]), { text: `\u001b[200~${text}\u001b[201~` }, ...keySteps([KEY.enter])];
    }
    if (parsed.customSteps) return parsed.customSteps(text, picked);
    // Claude's multiple choice: typing into the row ticks it, and Enter on Submit, the row under
    // it, sends the choice (→ in the row would move the text's cursor; measured on 2.1.301)
    if (parsed.multi_select) return [...keySteps(navigationKeys(parsed.customMenuIndex - parsed.selectedIndex)), { text }, ...keySteps([KEY.down, KEY.enter])];
    const navigation = navigationKeys(parsed.customMenuIndex - parsed.selectedIndex);
    // Codex's queue types into its last row once it is selected: no enter first. pi's text
    // dialog is the same but for a worse reason: its `>` line already owns the input, so an
    // enter typed before the answer submits the dialog empty and leaves the answer behind to
    // be typed into the agent's own prompt.
    if (!["claude-question", "claude-plan", "codex-question", "codex-async-question", "pi-input"].includes(parsed.responder)) navigation.push(KEY.enter);
    if (parsed.responder === "codex-question") navigation.push(KEY.tab);
    // what was typed into pi's line in the terminal would stay around the answer: the line is
    // emptied first, after the cursor and before it (pi's editor keys, measured on 0.87.1)
    if (parsed.responder === "pi-input") navigation.push("ctrl+k", "ctrl+u");
    // Claude's plan too: Enter on "Tell Claude what to change" sends the words and keeps planning,
    // where shift+tab approves the plan with them (measured on 2.1.316)
    return [...keySteps(navigation), { text }, ...keySteps([KEY.enter])];
  }

  if (answer.option_indices !== undefined) {
    if (!Array.isArray(answer.option_indices)) throw new InvalidAnswer("Option indices must be an array.");
    if (!parsed.multi_select || answer.option_indices.length === 0) throw new InvalidAnswer("This prompt requires one or more selections.");
    const choices = [...new Set(answer.option_indices)];
    if (choices.some((choice) => !Number.isInteger(choice) || choice < 0 || choice >= parsed.options.length)) {
      throw new InvalidAnswer("An option index is outside the displayed range.");
    }
    if (parsed.responder === "claude-question" && parsed.customMenuIndex !== null && parsed.checkedOptionIndices.includes(parsed.customMenuIndex)) {
      throw new InvalidAnswer("Finish or clear the checked write-in answer in the terminal first.");
    }
    if (parsed.multiSteps) return parsed.multiSteps(choices);
    const desired = new Set(choices);
    const checked = new Set(parsed.checkedOptionIndices);
    const toggles = parsed.options.flatMap((_, index) => desired.has(index) !== checked.has(index) ? [index] : []);
    let cursor = parsed.selectedIndex;
    const keys: string[] = [];
    for (const optionIndex of toggles) {
      keys.push(...navigationKeys(optionIndex - cursor), parsed.responder === "omp-question" ? KEY.space : KEY.enter);
      cursor = optionIndex;
    }
    if (parsed.responder === "omp-question") keys.push(KEY.tab, KEY.enter);
    // → leaves the choice for the next question or the review of the answers, never an
    // enter: on the next question it would pick that question's first option
    else if (parsed.responder === "claude-question") keys.push(KEY.right);
    else throw new InvalidAnswer("This agent does not support multiple selections.");
    return keySteps(keys);
  }

  const index = answer.option_index;
  if (!Number.isInteger(index) || index! < 0 || index! >= parsed.options.length || index === parsed.custom_option_index || parsed.multi_select) {
    throw new InvalidAnswer("A valid option index is required.");
  }
  if (parsed.optionSteps) return parsed.optionSteps[index!]!;
  if (parsed.rejectWithEscapeIndex === index) return keySteps([KEY.escape]);
  return keySteps([...navigationKeys(index! - parsed.selectedIndex), KEY.enter]);
}

export const piAskReader = new OmoAskReader(); // Pi and OmO share the message/toolCall JSONL envelope.

/**
 * Whether no key may go into the pi pane: the web UI's pi-ask extension serves the pane's pi (its
 * socket answers, or cannot be read), so a pi-ask form can open there at any moment, between any
 * check and the key that follows it. pi-ask takes no typed keys (its docs/remote-events.md): such a
 * pane gets no key-driven card at all, pi's own dialogs included, and the terminal answers them.
 * The pi-ask card answers through the extension instead. A pi without the extension is as on main.
 */
export async function piAskRefusesKeys(paneId: string, signal?: AbortSignal): Promise<boolean> {
  return await piAskActivity(paneId, signal) !== "absent";
}

export class KeyRefused extends Error {}

class PiAskFormOpen extends KeyRefused {}

export function untilAborted<T>(look: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  const settled = look.catch(() => undefined);
  if (!signal) return settled;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const stop = (): void => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
    void settled.then((value) => { signal.removeEventListener("abort", stop); resolve(value); });
  });
}

class NotInFront extends KeyRefused {}

export class PiNotInFront extends KeyRefused {}

/** Whether the pane's agent has its input, as its `keyboard` tells it (agent-prompt.ts). `signal` ends the look, unanswered. */
export async function ownsInput(keyboard: Keyboard, paneId: string, signal?: AbortSignal): Promise<boolean> {
  if (process.platform === "win32" && keyboard.windows !== undefined) return keyboard.windows;
  const info = await untilAborted(paneProcessInfo(paneId), signal);
  const front = info?.foreground_processes ?? [];
  const { programs, runs } = keyboard;
  const its = (entry: (typeof front)[number]): boolean => runs?.(entry) === true || programs?.some((name) => agentProcesses([entry], name).length > 0) === true;
  if (programs || runs) return front.some(its) || (keyboard.below === true && front.length === 1
    && (await untilAborted(jobProcessesBelow(front[0]!.pid), signal))?.some(its) === true);
  // the test of an idle shell in front that a typed command makes (shell-agents.ts): an agent the terminal started as its
  // first program is its own group's leader too, so the group alone does not tell
  return !(typeof info?.shell_pid === "number" && info.foreground_process_group_id === info.shell_pid
    && front.length === 1 && front[0]!.pid === info.shell_pid && plainPosixShell(front[0]!.argv ?? []));
}

export const piOwnsInput = (paneId: string): Promise<boolean> => ownsInput(agentDriver("pi").prompt.keyboard!, paneId);

export class MoveLapsed extends KeyRefused {}

/**
 * Right before each key an answer or a move sends: a pi-ask form that opened since the read takes none of them,
 * and an agent whose every card is looked at (Keyboard) and that lost the input since the read takes none either: the
 * shell would. A stop between this look and herdr writing the key is not seen: herdr's send_keys takes no condition
 * on the foreground.
 */
export async function beforeKey(paneId: string, agent: string, deadline: AbortSignal): Promise<void> {
  if (agent === "pi" && await piAskRefusesKeys(paneId, deadline)) throw new PiAskFormOpen();
  const keyboard = agentDriver(agent).prompt?.keyboard;
  if (keyboard && keyboard.cards === undefined && !(await ownsInput(keyboard, paneId, deadline))) throw new NotInFront();
}

export class DshNotAsking extends KeyRefused {}

export async function dshAsks(paneId: string, signal: AbortSignal): Promise<boolean> {
  const pane = await untilAborted(paneGet(paneId), signal);
  return pane?.agent === "dsh-tui" && pane.agent_status === "blocked";
}

export class OmpCallChanged extends KeyRefused {}

/** The request a card read from its agent's record is no longer the one the record holds open (record-cards.ts). */
export class RecordChanged extends KeyRefused {}

export async function ompCallStillOpen(paneId: string, cwd: string, call: string, deadline: AbortSignal): Promise<boolean> {
  if (!cwd) return false;
  const open = await untilAborted((async () => {
    const path = (await ompTranscriptPath(paneId, cwd)).path;
    return ompOpenCall(ompAskReader.read(path), path);
  })(), deadline);
  return open === call;
}
export const ompAskReader = new OmoAskReader(ompAsksAfter);

/** One line per answer that got as far as the pane: the pane, whether the card's prompt still stood, and the
 * refusal's own code (prompt_changed, invalid_answer, agent_blocked, a herdr error...). Never the answer. The pane
 * id is the client's until the snapshot has checked it, so it is logged as a JSON string: one field, whatever it holds. */
export async function logAnswer(log: { paneId: string; matched: boolean; record?: RecordOutcome }, response: Response): Promise<void> {
  const outcome = response.ok ? "ok" : ((await response.clone().json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? `status_${response.status}`;
  // quoted as JSON: a space or a newline in the client's id cannot pass for a field of the line
  const pane = JSON.stringify(log.paneId.slice(0, 80));
  console.log(`[prompt/answer] pane=${pane} prompt_matched=${log.matched} outcome=${outcome}${log.record === undefined ? "" : ` record=${log.record}`}`);
}
