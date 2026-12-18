import type { InteractivePrompt, PromptAnswer } from "../../../packages/protocol/protocol.ts";
import { HerdrError, paneRead } from "../herdr/client.ts";
import { ovisWriter, admitted, inputController } from "../terminal/input-ledger.ts";

const CARD = ovisWriter("card");
import { kiroRecordStillOpenInFile } from "../agents/kiro/kiro.ts";
import { kiroRecord } from "../dialogs/kiro-record.ts";
import { gjcCallStillOpen, gjcCallStillOpenInFile } from "./gjc-ask.ts";
import { answerPiAskUser } from "../agents/pi/pi-ask-bridge.ts";
import { badRequest, jsonResponse } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { heldQuestionAnswer, showsHeldQuestion } from "../agents/claude/claude-question.ts";
import { answerCmdCard, cmdPending } from "../approvals/cmd-card.ts";
import { openCodePermissionsRead, openCodeService, replyOpenCodeForm, replyOpenCodePermission } from "../agents/opencode/opencode-service.ts";
import { registry } from "../dialogs/registry.ts";
import { type AnswerStep, KEY, type ParsedPrompt, parsedByPublicPrompt } from "../dialogs/shared.ts";
import { executeInteractionPlan } from "../dialogs/interaction-plan.ts";
import { copilotQuestion, copilotQuestionCommand } from "../dialogs/copilot-question.ts";
import { liveScreen, parsePrompt, promptTailIsActive } from "../dialogs/live.ts";
import { lettaPick, lettaSearchShown } from "../dialogs/letta.ts";
import { agyCustomEditorMatches, agySameQuestion, parseAgyQuestion } from "../dialogs/agy.ts";
import { codexAsyncAnswerMatches, codexAsyncFieldColumn, parseCodexNotes } from "../dialogs/codex.ts";
import { dshFreeTextRow, dshTypedText } from "../dialogs/dsh.ts";
import { ompCustomEditorMatches } from "../dialogs/omp.ts";
import { openCodeV1CustomEditorMatches } from "../dialogs/opencode.ts";
import { parsePiDialog } from "../dialogs/pi.ts";
import { piQuestionnaireInputMatches } from "../dialogs/pi-questionnaire.ts";
import { sameClaudeAsk } from "../dialogs/claude.ts";
import { navigatePiAsk } from "../dialogs/pi-ask-navigate.ts";
import { draftKept, nativeStepTarget, navigateNativeSteps } from "../dialogs/step-navigate.ts";
import { gjcCustomEditorMatches, parseFallbackPrompt } from "../dialogs/fallback.ts";
import { withRecord } from "../dialogs/record.ts";
import { recordFor, recordRequest, recordSettled, type RecordOutcome } from "./record-cards.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { agySelection } from "./agy-selection.ts";
import { selectionCurrent } from "./selection-current.ts";
import { answerOmoPending } from "../agents/omo/omo-answer.ts";
import { answerTime } from "./answer-time.ts";
import { omoPaneSocket } from "./omo-pane-socket.ts";
import { chatSent, heldCandidates, noteCommandEvidence } from "./command-sends.ts";
import { answersUnderWay, answerTurns, type Asking, askingAnswered, askingByPublicPrompt, askingEnded, askings, contentId, defaultOpenCodeState, formAnswered, noteAsking, openCodePaneOn, promptAskingId, queueFronts, trustsAnswered } from "./prompt-askings.ts";
import { answerKeys, beforeKey, dshAsks, DshNotAsking, InvalidAnswer, KeyRefused, logAnswer, MoveLapsed, OmpCallChanged, ompCallStillOpen, PiNotInFront, piOwnsInput, RecordChanged, singleLineInlineEditor, untilAborted } from "./prompt-answer-keys.ts";
import { answeringListeners, type AnswerWay, approvalDialog, claudeCardTarget, claudeStepStill, closeOpenQuestion, closeQueue, formMovedOn, heldOnly, heldRequestOf, openQueuedQuestion, promptChanged as refusal, releaseQueueOpening, queuedQuestionCurrent, type PromptRequestOptions, readFromRecord, readKnownPrompt, readPrompt, sameContent, SETTLE_MS, waitingKindOf, withPlanFile } from "./prompt-read.ts";

export async function answerPrompt(request: Pick<Request, "signal">, body: PromptAnswer, options: PromptRequestOptions): Promise<Response> {
  /** the answer's own text reached a Codex queued question's field (or its write's reply was lost): a refusal from then
   * on says it may be left there (whether it is, and why the question changed, is not known) */
  let answerTyped = false;
  const promptChanged = (): Response => refusal(answerTyped);
  let answerLog: { paneId: string; matched: boolean; record?: RecordOutcome } | null = null;
  /** the answering listeners told of this answer, to be told its end */
  const answering: ((delivered: boolean, asking?: string) => void)[] = [];
  /** how the answer went to the agent once it was delivered, null before: also where something after it failed */
  let delivered: AnswerWay | null = null;
  /** the card it matched is one the agent waits on */
  let waitedOn = false;
  /** per-asking identity of the waiting card that matched, carried to `CardWaits` once delivered */
  let answeredAsking: string | undefined;
  let answerEnded: ((way: AnswerWay | null) => void) | undefined;
  /** tells the answer's end once */
  const endAnswer = (ended: AnswerWay | null): void => { const told = answerEnded; answerEnded = undefined; told?.(ended); };
  try {
    answerEnded = options.onAnswering?.(body.pane_id);
    if (body.prompt_id.startsWith("cmd.") || cmdPending(options.approvals, body.pane_id)) {
      const result = request.signal.aborted ? "changed" : answerCmdCard(options.approvals, body);
      endAnswer(result === "answered" ? "native" : null);
      return result === "changed" ? promptChanged() : result === "invalid" ? badRequest("invalid_answer", "Choose an answer from the card.") : jsonResponse({ ok: true });
    }

    const serialize = options.serialize ?? (<T>(_paneId: string, task: () => Promise<T>) => task());
    const form: { still?: (prompt: InteractivePrompt | null) => boolean; record?: { agent: string; id: string } } = {};
    const log: { paneId: string; matched: boolean; record?: RecordOutcome } = { paneId: body.pane_id, matched: false };
    answerLog = log;
    for (const listener of answeringListeners) answering.push(listener(body.pane_id));
    const response = await serialize(body.pane_id, async () => {
      if (request.signal.aborted) return promptChanged();
      // the card's read, its id check (a plan's file revision included), every look its keys rest on and the keys, under
      // one admission at the pane's write gate taken before the read: a typing lease's holder can change nothing the
      // answer decided by before its bytes go (apps/host/terminal/input-ledger.ts). An answer that goes as data waits
      // here too, at most one lease bound: it is decided by the same read
      return await admitted<Response>(body.pane_id, CARD, () => undefined, async (): Promise<Response> => {
      const { now, sleep, until, lapsesIn, deadlineAt, deadline, left } = answerTime(options.clock, options.answerDeadlineMs ?? 4_000, request.signal);
      const keyGuard = options.beforeKey ?? beforeKey;
      const openCodeState = options.openCodeState ?? defaultOpenCodeState;
      const first = readPrompt(body.pane_id, options.codexHome, options.openCodeStateDir, openCodeState, deadline);
      first.catch(() => undefined);
      const firstRead = await Promise.race([first, until(deadlineAt).then(() => null)]);
      if (!firstRead || now() > deadlineAt) return promptChanged();
      const { prompt, agent, pane, panes, inputUnverified, agyTarget } = firstRead;
      const claudeTarget = claudeCardTarget(pane, prompt);
      const selected = () => claudeTarget?.current() ?? selectionCurrent(pane);
      if (inputUnverified || !prompt || !selected()) return promptChanged();
      // a plan card's id carries its plan file's revision: the file as it is now must match too. A command approval's
      // can carry the held hook request it showed: that request must still be held, and still the one on the screen
      const heldId = heldRequestOf(prompt, body.prompt_id, options.approvals);
      if (heldId === null && heldOnly(prompt)) return promptChanged();
      if (heldId !== null ? !options.approvals!.holds(body.pane_id, approvalDialog(prompt)!, heldId)
        : (await withPlanFile(prompt, options.claudeTranscript?.(body.pane_id)))!.id !== body.prompt_id) return promptChanged();
      log.matched = true;
      const parsedPrompt = parsedByPublicPrompt.get(prompt);
      // "Show the question" only scrolls the waiting dialog back into view; the agent is still waiting for an answer.
      waitedOn = waitingKindOf(prompt) !== undefined && parsedPrompt?.responder !== "claude-scrolled";

      const liveQuestion = agentDriver(agent).prompt?.live;
      const matchedEntry = askingByPublicPrompt.get(prompt);
      answeredAsking = waitedOn ? promptAskingId(prompt, parsedPrompt) : undefined;
      /** the answer went to the agent with no key: a command the chat sent that opened this card has that as its evidence */
      const deliveredNatively = (): void => {
        delivered = "native";
        const sent = chatSent.get(body.pane_id)?.commands.at(-1);
        if (sent?.dialogId === prompt.id) noteCommandEvidence(body.pane_id, sent.id, { kind: "native", at: Date.now() });
      };
      // before each key: the look the key needs (beforeKey), then, for an omp card read under an open ask call, that
      // call is still the pane's one open call: omp asking again since the last read takes none of this card's keys
      const ompCall = agent === "omp" ? parsedPrompt?.ompCall : undefined;
      const guardKey = async (paneId: string, keyAgent: string, signal: AbortSignal): Promise<void> => {
        await keyGuard(paneId, keyAgent, signal);
        // a key-driven card of pi's own goes to pi only while pi holds the pane (piOwnsInput)
        if (parsedPrompt?.responder?.startsWith("pi-") && !(await piOwnsInput(paneId))) throw new PiNotInFront();
        // dsh-tui's question card goes to dsh only while herdr still reports it waiting on the user: a dsh that died under
        // the answer can leave its panel on the screen, with the shell after it taking the keys (a picker card at rest
        // keeps main's keys)
        if (parsedPrompt?.responder === "dsh-question" && !(await dshAsks(paneId, signal))) throw new DshNotAsking();
        if (ompCall !== undefined && !(await ompCallStillOpen(paneId, pane.cwd ?? "", ompCall, signal))) throw new OmpCallChanged();
        // a Codex question its server says is answered (from the terminal, or as data) takes no key, whatever the screen still shows
        if (parsedPrompt !== undefined && agentDriver(keyAgent).prompt?.live?.closed(paneId, parsedPrompt)) throw new KeyRefused();
      };
      type SameDialog = (shown: ParsedPrompt | null, screen: string, settled: ParsedPrompt | null) => boolean;
      type ScreenCheck = boolean | "editor" | "omp-form-draft";
      const verifyDialog = async <T>(readUntil: number, same: SameDialog, screenOnly: ScreenCheck,
        write: (shown: ParsedPrompt | null, screen: string | null) => T): Promise<T> => {
        const reading = readKnownPrompt(body.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir, openCodeState,
          lapsesIn(Math.max(1, readUntil - now())),
          agent === "gjc" ? parsedPrompt?.gjcCall !== undefined : true,
          typeof screenOnly === "string" ? screenOnly : !screenOnly);
        reading.catch(() => undefined);
        const read = await Promise.race([reading, until(readUntil).then(() => null)]);
        const shown = read?.prompt ? parsedByPublicPrompt.get(read.prompt) ?? null : null;
        const settled = read?.settled ? parsedByPublicPrompt.get(read.settled) ?? null : null;
        // a stale read (an OpenCode lookup another session overtook) authorizes nothing: it is refused before any
        // comparison, as an empty screen could make the same generic card as the one the answer was read for
        if (read?.stale) throw new KeyRefused();
        const refreshGjcScreen = read !== null && parsedPrompt?.gjcCall !== undefined && screenOnly === true;
        const readsLive = refreshGjcScreen || (read?.screen === undefined && screenOnly === true && parsedPrompt?.responder.startsWith("fallback") === true);
        const screen = refreshGjcScreen
          ? await Promise.race([liveScreen(body.pane_id).catch(() => null), until(readUntil).then(() => null)])
          : (read?.screen ?? (read && readsLive
            ? await Promise.race([liveScreen(body.pane_id).catch(() => null), until(readUntil).then(() => null)])
            : null));
        if (readsLive && request.signal.aborted) throw new KeyRefused();
        if (!read || read.inputUnverified || ((screenOnly === "editor" || refreshGjcScreen) && (!screen || read.suppressFallback))
          || now() > readUntil || !same(shown, screen ?? "", settled)) throw new KeyRefused();
        // a card showing its record's command goes to that request only: after the screen's last read, the record must
        // still hold it open, so another request that opened meanwhile with the same command takes none of its keys
        if (parsedPrompt?.record !== undefined && (await recordRequest(body.pane_id, agent))?.id !== parsedPrompt.record.id) throw new RecordChanged();
        // Kiro's record lookup yields: re-check the live screen and cursor immediately after it, then check the bound
        // messages file synchronously with no further yield before write, so a cursor move during the lookup cannot
        // commit the wrong option and a record change during the final screen read cannot take the key either.
        if (parsedPrompt?.responder === "kiro-approval" && parsedPrompt.record !== undefined) {
          const afterRecord = await Promise.race([liveScreen(body.pane_id).catch(() => null), until(readUntil).then(() => null)]);
          if (request.signal.aborted || afterRecord === null || now() > readUntil) throw new KeyRefused();
          const reparsed = parsePrompt("kiro", afterRecord);
          const rebound = reparsed?.responder === "kiro-approval" ? withRecord(reparsed, parsedPrompt.record, afterRecord, kiroRecord) : null;
          if (!same(rebound, afterRecord, rebound)) throw new KeyRefused();
          if (!kiroRecordStillOpenInFile(parsedPrompt.record.id, kiroRecord.pending)) throw new RecordChanged();
        }
        // pi's select and confirm compare by the dialog drawn, which pi leaves on the screen when it ends, and a
        // dialog moved off its first row has no card to compare: pi must still hold the pane after this read too
        if ((parsedPrompt?.responder === "pi-question" || parsedPrompt?.responder === "pi-confirm") && !(await piOwnsInput(body.pane_id))) throw new KeyRefused();
        // the reads above yield: a Codex question its server said meanwhile is answered takes no key,
        // and a gjc ask call replaced in its session file during the final screen read takes no key or paste
        if (parsedPrompt !== undefined && liveQuestion?.closed(body.pane_id, parsedPrompt)) throw new KeyRefused();
        if (parsedPrompt?.gjcCall !== undefined && !gjcCallStillOpenInFile(parsedPrompt.gjcCall)) throw new KeyRefused();
        return write(shown, screen);
      };
      const verifyThenSend = async <T>(look: AbortSignal, guardUntil: number | null, readUntil: number,
        same: SameDialog, write: (shown: ParsedPrompt | null, confirm?: () => Promise<boolean>, screen?: string | null) => T,
        screenOnly: ScreenCheck = false): Promise<T> => {
        const guarding = guardKey(body.pane_id, agent, look);
        guarding.catch(() => undefined);
        const guarded = guardUntil === null ? await guarding.then(() => true)
          : await Promise.race([guarding.then(() => true), until(guardUntil).then(() => false)]);
        if (!guarded) throw new KeyRefused();
        if (parsedPrompt?.gjcCall !== undefined && screenOnly === "editor") {
          const checking = gjcCallStillOpen(body.pane_id, parsedPrompt.gjcCall);
          checking.catch(() => undefined);
          const open = await Promise.race([checking, until(readUntil).then(() => false)]);
          if (!open || now() > readUntil) throw new KeyRefused();
        }
        if (!claudeTarget && !parsedPrompt?.claudeAsk) return verifyDialog(readUntil, same, screenOnly, (shown, screen) => write(shown, undefined, screen));
        const confirm = async () => {
          if (look.aborted || request.signal.aborted) return false;
          if (parsedPrompt?.responder === "claude-plan"
            && (await withPlanFile(prompt, options.claudeTranscript?.(body.pane_id)))?.id !== body.prompt_id) return false;
          return verifyDialog(readUntil, same, screenOnly, () => !look.aborted && !request.signal.aborted);
        };
        return write(null, () => (claudeTarget ? claudeTarget.confirm(confirm) : confirm()).catch(() => false));
      };
      const heldMatches: SameDialog = (shown, _screen, settled) => parsedPrompt?.claudeAsk
        ? sameClaudeAsk(parsedPrompt, shown) && sameClaudeAsk(parsedPrompt, settled)
        : !!shown && shown.id === parsedPrompt?.id;
      const verifyHeld = () => verifyDialog(deadlineAt, heldMatches, false, () => selected()
        && !deadline.aborted && !request.signal.aborted && askings.get(body.pane_id) === matchedEntry
        && matchedEntry?.content === parsedPrompt?.id);
      const confirmHeld = claudeTarget ? () => claudeTarget.confirm(verifyHeld) : parsedPrompt?.claudeAsk ? verifyHeld : undefined;
      // Next goes on to another question and never answers this one: not with an answer in the same body, and not
      // where the card has no supported move (OpenCode would take it as an answer).
      // a Claude question card bound to the one question its hook holds, still showing it whole: the answer goes back as
      // that request's input, with no key (claude-question.ts). Any other answer is the dialog's, as keys
      const heldQuestion = heldId === null || parsedPrompt?.responder !== "claude-question" ? undefined
        : options.approvals!.held(body.pane_id).find((held) => held.id === heldId)?.question;
      const questionAnswer = heldQuestion !== undefined && showsHeldQuestion(prompt, heldQuestion) ? heldQuestionAnswer(prompt, body) : null;
      if (questionAnswer !== null) {
        if (request.signal.aborted || !await options.approvals!.answerQuestion(body.pane_id, approvalDialog(prompt)!, heldId!, questionAnswer, confirmHeld)) return promptChanged();
        delivered = "native";
        askingAnswered(body.pane_id, matchedEntry, parsedPrompt);
        form.still = sameContent(contentId(prompt));
        return jsonResponse({ ok: true });
      }
      if (body.step_next === true && ((!parsedPrompt?.nativeSteps && !parsedPrompt?.piAskForm && !parsedPrompt?.piAskUser)
        || body.option_index !== undefined || body.option_indices !== undefined || body.custom_text !== undefined)) {
        return badRequest("invalid_answer", "Next goes to another question and answers none.");
      }
      if (parsedPrompt?.responder === "opencode-permission" && parsedPrompt.openCodePermission) {
        const { requestID, sessionID, decisions } = parsedPrompt.openCodePermission;
        const decision = Number.isInteger(body.option_index) ? decisions[body.option_index!] : undefined;
        if (decision === undefined || body.option_indices !== undefined || body.custom_text !== undefined || body.step_back !== undefined
          || body.step_index !== undefined || body.draft !== undefined) return badRequest("invalid_answer", "A valid option index is required.");
        const asking = askings.get(body.pane_id);
        if (!(await openCodePaneOn(body.pane_id, sessionID, openCodeState, left())) || deadline.aborted) return promptChanged();
        // the service as it is right before the reply: still the one service.json names, and still a 2.x one
        const service = await openCodeService(options.openCodeStateDir, deadline, { onWindows: true });
        const config = service && openCodePermissionsRead(service.version) ? service.config : null;
        if (!config) return jsonResponse({ error: { code: "service_unavailable", message: "OpenCode service is not available. Your answer has not been sent." } }, 502);
        const replied = await replyOpenCodePermission(config, sessionID, requestID, decision, deadline);
        if (replied.ok) {
          deliveredNatively();
          formAnswered(body.pane_id);
          if (askings.get(body.pane_id) === asking) askingEnded(body.pane_id);
          // answered: no read listing it from before the reply shows it again
          const entry = openCodeState.entries.get(body.pane_id);
          if (entry?.sessionID === sessionID && entry.permissions) entry.permissions = entry.permissions.filter((request) => request.id !== requestID);
          return jsonResponse({ ok: true });
        }
        if (replied.status === 0) return jsonResponse({ error: { code: "reply_unconfirmed", message: "OpenCode may have received your answer, but its reply did not arrive. Check the request before sending again." } }, 504);
        // answered meanwhile, from its terminal or another client
        if (replied.status === 404) return promptChanged();
        return jsonResponse({ error: { code: "reply_failed", message: `Failed to reply to OpenCode's permission request (HTTP ${replied.status}).` } }, 502);
      }
      if (parsedPrompt?.responder === "opencode-question" && parsedPrompt.openCodeForm) {
        const openCodeForm = parsedPrompt.openCodeForm;
        if (!openCodeForm.available) return jsonResponse({ error: { code: "service_unavailable", message: "OpenCode service is not available. Your answer has not been sent." } }, 502);
        const state = openCodeForm.state;
        const asking = askings.get(body.pane_id);
        const current = (): boolean => !deadline.aborted
          && openCodeState.entries.get(body.pane_id) === state && state.revision === openCodeForm.revision
          && askings.get(body.pane_id) === asking && asking?.content === parsedPrompt.id;
        // The lookup above awaited HTTP. Neither its pane nor its form is a live binding now.
        const stillBound = async (): Promise<boolean> =>
          current() && await openCodePaneOn(body.pane_id, openCodeForm.sessionID, openCodeState, left()) && current();
        if (!(await stillBound())) return promptChanged();
        const navigating = body.step_back === true || body.step_index !== undefined;
        const supplied = [
          body.option_index !== undefined,
          body.option_indices !== undefined,
          body.custom_text !== undefined,
        ].filter(Boolean).length;
        const combined = parsedPrompt.multi_select && body.option_indices !== undefined && body.custom_text !== undefined && body.option_index === undefined;
        if (supplied !== 1 && !navigating && !combined) return badRequest("invalid_answer", "Exactly one answer is required.");
        if ((supplied > 1 && !combined) || (navigating && supplied !== 0) || (body.step_back === true && body.step_index !== undefined)
          || (!navigating && body.draft !== undefined)) return badRequest("invalid_answer", "Exactly one answer is required.");

        if (navigating) {
          let targetStep = openCodeForm.stepIndex - 1;
          if (body.step_index !== undefined) {
            if (!Number.isInteger(body.step_index) || body.step_index < 0 || body.step_index >= openCodeForm.stepIndex) {
              return badRequest("invalid_answer", "Invalid step index to step back to.");
            }
            targetStep = body.step_index;
          }
          if (targetStep < 0) {
            return badRequest("invalid_answer", "Cannot step back from the first step.");
          }

          const draft = state.draft ? { ...state.draft, answers: { ...state.draft.answers } } : {
            formId: openCodeForm.formId,
            stepIndex: targetStep,
            answers: {},
            updatedAt: openCodeState.now(),
          };
          if (body.draft !== undefined) {
            if (typeof body.draft !== "object" || body.draft === null
              || !Array.isArray(body.draft.option_indices) || typeof body.draft.custom_text !== "string"
              || body.draft.custom_text.length > 12_000
              || body.draft.option_indices.some((index) => !Number.isInteger(index) || index < 0 || index >= openCodeForm.options.length)
              || (!parsedPrompt.multi_select && body.draft.option_indices.length > 1)
              || (parsedPrompt.custom_option_index === null && body.draft.custom_text !== "")) return badRequest("invalid_answer", "Invalid draft.");
            const selected = body.draft.option_indices.map((index) => openCodeForm.options[index]!.value);
            const custom = body.draft.custom_text;
            draft.answers[openCodeForm.fieldKey] = parsedPrompt.multi_select ? [...selected, ...(custom ? [custom] : [])] : custom || selected[0] || "";
          }
          if (JSON.stringify(draft.answers).length > 65_536) return badRequest("invalid_answer", "The form answers are too large.");
          draft.stepIndex = targetStep;
          draft.updatedAt = openCodeState.now();
          state.draft = draft;
          state.updatedAt = draft.updatedAt;
          state.revision++;
          askingEnded(body.pane_id);
          return jsonResponse({ ok: true });
        }

        let answerValue: string | string[];
        if (body.custom_text !== undefined && body.option_indices === undefined) {
          if (typeof body.custom_text !== "string") return badRequest("invalid_answer", "Custom text must be a string.");
          const text = body.custom_text.trim();
          if ((!text && !parsedPrompt.optional) || text.length > 12_000 || (text && parsedPrompt.custom_option_index === null)) return badRequest("invalid_answer", "This prompt does not accept a custom answer.");
          answerValue = parsedPrompt.multi_select ? (text ? [text] : []) : text;
        } else if (body.option_indices !== undefined) {
          if (!Array.isArray(body.option_indices)) return badRequest("invalid_answer", "Option indices must be an array.");
          if (!parsedPrompt.multi_select || (body.option_indices.length === 0 && !combined && !parsedPrompt.optional)) return badRequest("invalid_answer", "This prompt requires one or more selections.");
          const choices = [...new Set(body.option_indices)];
          if (choices.some((c) => !Number.isInteger(c) || c < 0 || c >= openCodeForm.options.length)) {
            return badRequest("invalid_answer", "An option index is outside the displayed range.");
          }
          answerValue = choices.map((i) => openCodeForm.options[i]!.value);
          if (body.custom_text !== undefined) {
            if (typeof body.custom_text !== "string" || !body.custom_text.trim() || body.custom_text.length > 12_000 || parsedPrompt.custom_option_index === null) return badRequest("invalid_answer", "This prompt does not accept a custom answer.");
            answerValue.push(body.custom_text.trim());
          }
        } else {
          const index = body.option_index;
          if (!Number.isInteger(index) || index! < 0 || index! >= openCodeForm.options.length || index === parsedPrompt.custom_option_index || parsedPrompt.multi_select) {
            return badRequest("invalid_answer", "A valid option index is required.");
          }
          answerValue = openCodeForm.options[index!]!.value;
        }

        const draft = state.draft ? { ...state.draft, answers: { ...state.draft.answers } } : {
          formId: openCodeForm.formId,
          stepIndex: openCodeForm.stepIndex,
          answers: {},
          updatedAt: openCodeState.now(),
        };
        draft.answers[openCodeForm.fieldKey] = answerValue;
        if (JSON.stringify(draft.answers).length > 65_536) return badRequest("invalid_answer", "The form answers are too large.");
        draft.updatedAt = openCodeState.now();
        state.updatedAt = draft.updatedAt;

        const isLastStep = openCodeForm.stepIndex >= openCodeForm.totalSteps - 1;
        if (!isLastStep) {
          draft.stepIndex += 1;
          state.draft = draft;
          state.revision++;
          askingEnded(body.pane_id);
          return jsonResponse({ ok: true });
        }

        const config = (await openCodeService(options.openCodeStateDir, deadline, { onWindows: true }))?.config ?? null;
        if (!config) {
          return jsonResponse({ error: { code: "service_unavailable", message: "OpenCode service is not available." } }, 502);
        }

        if (!(await stillBound())) return promptChanged();
        const replyResult = await replyOpenCodeForm(config, openCodeForm.sessionID, openCodeForm.formId, draft.answers, deadline);
        if (replyResult.ok) {
          deliveredNatively();
          // Only clean up this asking: another form/session may already have replaced it.
          if (openCodeState.entries.get(body.pane_id) === state && state.revision === openCodeForm.revision) {
            state.draft = undefined;
            state.form = null;
            state.listed = null;
            state.revision++;
            formAnswered(body.pane_id);
            if (askings.get(body.pane_id) === asking) askingEnded(body.pane_id);
          }
          return jsonResponse({ ok: true });
        }
        if (replyResult.status === 0) return jsonResponse({ error: { code: "reply_unconfirmed", message: "OpenCode may have received your answer, but its reply did not arrive. Check the question before sending again." } }, 504);
        if (!current()) return promptChanged();
        if (replyResult.status === 409) {
          state.draft = undefined;
          state.form = null;
          state.listed = null;
          state.revision++;
          return jsonResponse({ error: { code: "prompt_changed", message: "The form has already been settled." } }, 409);
        }
        return jsonResponse({ error: { code: "reply_failed", message: `Failed to reply to OpenCode form (HTTP ${replyResult.status}).` } }, 502);
      }

      /**
       * A move to another of a form's questions, under an asking of its own, each key seen before the next. Once a key may
       * have been pressed (its write went out, or its reply never came) the move ends this asking on whatever exit it
       * takes, so an unchanged drawing reads as a new asking; a failure proven to come before the write (cancelled,
       * unreachable) does not.
       */
      const moveBetweenQuestions = async (navigate: (move: {
        active: () => boolean;
        send: (key: string, from: (shown: ParsedPrompt) => boolean) => Promise<void>;
        read: () => Promise<Awaited<ReturnType<typeof readPrompt>> | null>;
      }) => Promise<ParsedPrompt | null>): Promise<Response> => {
        const prior = askings.get(body.pane_id);
        if (!prior || prior.content === null) return promptChanged();
        const asking: Asking = { content: prior.content, n: noteAsking(), queued: prior.queued };
        askings.set(body.pane_id, asking);
        const active = (): boolean => !deadline.aborted && selected() && askings.get(body.pane_id) === asking && asking.content !== null;
        answersUnderWay.add(body.pane_id);
        answerTurns.set(body.pane_id, (answerTurns.get(body.pane_id) ?? 0) + 1);
        let pressed = false;
        let done = false;
        try {
          // under the answer's admission (above), taken before the card's read
          if (!active()) return promptChanged();
          {
            const send = async (key: string, from: (shown: ParsedPrompt) => boolean): Promise<void> => {
              const inTime = (): boolean => active() && now() < deadlineAt;
              if (!inTime()) throw new MoveLapsed();
              const { sending } = await verifyThenSend(deadline, deadlineAt, deadlineAt,
                (shown, _screen, settled) => shown !== null && from(shown) && inTime()
                  && (!parsedPrompt?.claudeAsk || (settled !== null && from(settled))),
                (_shown, confirm) => ({ sending: inputController.sendKeys(CARD, body.pane_id, [key], { guard: inTime, confirm, automatic: true }) })).catch((error: unknown) => {
                throw error instanceof KeyRefused ? new MoveLapsed() : error;
              });
              sending.catch(() => undefined);
              let sent: boolean;
              try { sent = await Promise.race([sending.then(() => true), sleep(left()).then(() => false)]); }
              catch (error) {
                const before = error instanceof HerdrError && (error.code === "cancelled" || error.code === "connect_failed");
                if (!before) pressed = true;
                throw error instanceof HerdrError && error.code === "cancelled" ? new MoveLapsed() : error;
              }
              pressed = true;
              if (!sent) throw new MoveLapsed();
            };
            const read = async (): Promise<Awaited<ReturnType<typeof readPrompt>> | null> => {
              if (!active()) return null;
              const reading = readPrompt(body.pane_id, options.codexHome, options.openCodeStateDir, openCodeState, deadline);
              reading.catch(() => undefined);
              const live = await Promise.race([reading, sleep(left()).then(() => null)]);
              return live && active() ? live : null;
            };
            const moved = await navigate({ active, send, read });
            if (!moved) return promptChanged();
            done = true;
            if (askings.get(body.pane_id) === asking) asking.content = moved.id;
            return jsonResponse({ ok: true });
          }
        } catch (error) {
          if (error instanceof KeyRefused) return promptChanged();
          throw error;
        } finally {
          answersUnderWay.delete(body.pane_id);
          answerTurns.set(body.pane_id, (answerTurns.get(body.pane_id) ?? 0) + 1);
          if (!done && pressed) askingEnded(body.pane_id);
        }
      };

      if (parsedPrompt?.nativeSteps && (body.step_back === true || body.step_next === true || body.step_index !== undefined)) {
        const target = nativeStepTarget(parsedPrompt, body);
        if (typeof target === "string") return badRequest("invalid_answer", target);
        if (!draftKept(parsedPrompt, body.draft)) return badRequest("invalid_answer", "Submit or clear edits before switching questions.");
        return await moveBetweenQuestions(({ active, send, read }) => navigateNativeSteps(parsedPrompt, target, {
          deadline: deadlineAt, now, sleep, active, send,
          read: async () => {
            const live = await read();
            const shown = live && !live.inputUnverified && live.prompt ? parsedByPublicPrompt.get(live.prompt) ?? null : null;
            return shown?.agent === parsedPrompt.agent ? shown : null;
          },
        }));
      }

      if (parsedPrompt?.responder === "pi-ask-user" && parsedPrompt.piAskUser) {
        const { response, answered } = await answerPiAskUser(body.pane_id, parsedPrompt, body, deadline);
        if (response.ok) askingEnded(body.pane_id);
        if (answered) {
          deliveredNatively();
          formAnswered(body.pane_id);
        }
        return response;
      }

      if (body.step_back === true || body.step_next === true || body.step_index !== undefined) {
        // pi's tabs, or Claude's question tabs and their review (#2465): ←/→, each move seen before the next
        const claude = parsedPrompt?.claudeTabs !== undefined;
        const native = parsedPrompt?.piAskForm ?? parsedPrompt?.claudeTabs;
        if (!parsedPrompt || !native || [body.step_back === true, body.step_next === true, body.step_index !== undefined].filter(Boolean).length !== 1
          || body.option_index !== undefined || body.option_indices !== undefined || body.custom_text !== undefined) {
          return badRequest("invalid_answer", "Exactly one supported navigation action is required.");
        }
        const target = body.step_index ?? native.index + (body.step_next === true ? 1 : -1);
        if (!Number.isInteger(target) || target < 0 || target === native.index || !parsedPrompt.steps?.[target]?.can_navigate) {
          return badRequest("invalid_answer", "Invalid question to navigate to.");
        }
        // Do not drop web-only edits or turn a navigation request into an implicit answer.
        if (body.draft !== undefined) {
          const draft = body.draft;
          const expected = parsedPrompt.multi_select ? parsedPrompt.default_option_indices ?? []
            : parsedPrompt.default_option_index !== undefined && parsedPrompt.default_option_index !== null ? [parsedPrompt.default_option_index] : [];
          if (!draft || !Array.isArray(draft.option_indices) || typeof draft.custom_text !== "string"
            || draft.option_indices.some(index => !Number.isInteger(index))
            || JSON.stringify([...draft.option_indices].sort((a, b) => a - b)) !== JSON.stringify(expected)
            || draft.custom_text !== (parsedPrompt.default_custom_text ?? "")) {
            return badRequest("invalid_answer", "Submit or clear edits before switching questions.");
          }
        }
        return await moveBetweenQuestions(({ active, send, read }) => navigatePiAsk(parsedPrompt, target, {
          deadline: deadlineAt, now, sleep, active, send,
          read: async () => {
            const live = await read();
            if (!live) return null;
            const ours = claude ? live.agent === "claude"
              : live.agent === "pi" && (live.status === "blocked" || live.status === "idle" && parsedPrompt.responder.startsWith("pi-questionnaire-"));
            return !live.inputUnverified && ours && live.prompt ? parsedByPublicPrompt.get(live.prompt) ?? null : null;
          },
        }, claude ? (shown) => shown.claudeTabs : undefined));
      }

      // Yes or No on a card built on a held hook request is that request's answer, with no key. Any other option goes as
      // keys to the dialog on the screen, only where it shows that request's command, whole, and no other's
      if (request.signal.aborted || !selected()) return promptChanged();
      const decision = heldId === null || body.option_index === undefined || body.custom_text !== undefined ? null
        : options.approvals!.decision(body.pane_id, heldId, prompt.options[body.option_index]?.label ?? "");
      if (decision !== null && parsedPrompt !== undefined) {
        // the request left since the read: no key either, as the dialog now on the screen may be another command's
        if (!await options.approvals!.answer(body.pane_id, approvalDialog(prompt)!, heldId!, decision, confirmHeld)) return promptChanged();
        delivered = "native";
        askingAnswered(body.pane_id, matchedEntry, parsedPrompt);
        form.still = parsedPrompt.responder === "claude-approval" ? claudeStepStill(parsedPrompt) : sameContent(contentId(prompt));
        return jsonResponse({ ok: true });
      }
      if (heldId !== null && !options.approvals!.showsOnly(body.pane_id, approvalDialog(prompt)!, heldId)) return promptChanged();
      // a Codex question its own server waits on too: a pick of an option goes as data, by the request's id, with no key;
      // one answered meanwhile takes no key either (codex-question.ts)
      const served = parsedPrompt && liveQuestion?.answer(body.pane_id, parsedPrompt, body);
      if (served === "gone") return promptChanged();
      if (served === "sent") {
        delivered = "native";
        askingAnswered(body.pane_id, matchedEntry, parsedPrompt);
        form.still = sameContent(contentId(prompt));
        return jsonResponse({ ok: true });
      }

      let steps: AnswerStep[];
      try {
        steps = answerKeys(prompt, body);
      } catch (error) {
        if (error instanceof InvalidAnswer) return badRequest("invalid_answer", error.message);
        throw error;
      }
      // an OmO question asked alone that does not wait: its answer, one the keys would take, goes as data on the pane's
      // own OmO control socket; one that may already have gone that way takes no key
      if (parsedPrompt?.omoData !== undefined) {
        const omoData = await answerOmoPending(await omoPaneSocket(pane), parsedPrompt, body, () => !deadline.aborted, Date.now() + left());
        if (omoData === "gone") return promptChanged();
        if (omoData === "sent") {
          delivered = "native";
          // as the keys' answer marks it, so the widget closing is not read as an unknown screen meanwhile
          formAnswered(body.pane_id);
          askingAnswered(body.pane_id, matchedEntry, parsedPrompt);
          form.still = sameContent(contentId(prompt));
          return jsonResponse({ ok: true });
        }
      }
      // The asking this answer is for, held to its last key: once anything says it ended (the
      // agent back at work), no key of this answer goes out any more, whatever the screen shows.
      const asking = askings.get(body.pane_id)!;
      const asks = (): boolean => selected() && askings.get(body.pane_id) === asking && asking.content !== null;
      let target = prompt;
      let lastSeen: string | undefined;
      const queued = parsedPrompt?.responder === "codex-queued-question" ? parsedPrompt : undefined;
      const opensOmo = parsedByPublicPrompt.get(prompt)?.responder === "omo-pending";
      let answered = false;
      let committed = false;
      let queueOpened = false;
      answersUnderWay.add(body.pane_id);
      answerTurns.set(body.pane_id, (answerTurns.get(body.pane_id) ?? 0) + 1);
      try {
        // under the answer's admission (above), taken before the card's read: nothing the keys rest on changes meanwhile
        if (request.signal.aborted || !asks()) return promptChanged();
        {
        if (queued) {
          const opened = await openQueuedQuestion(body.pane_id, queued, () => !request.signal.aborted && asks(), (open) => { queueOpened = open; });
          // a queue it could not answer in it has closed again itself, or never opened: a
          // queue another client opened meanwhile is that client's to close
          if (!opened) return promptChanged();
          if (!asks()) return promptChanged();
          target = opened;
        }
        if (opensOmo) {
          // Alt+Up opens the form even with whitespace in the composer; no draft is submitted.
          // A remapped shortcut or a different question fails closed before any answer text.
          await inputController.sendKeys(CARD, body.pane_id, [KEY.openQueue]);
          const deadline = Date.now() + SETTLE_MS;
          let opened: InteractivePrompt | null = null;
          while (Date.now() < deadline) {
            if (!asks() || request.signal.aborted) return promptChanged();
            const left = deadline - Date.now();
            const read = await Promise.race([readKnownPrompt(body.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir), Bun.sleep(left).then(() => null)]);
            if (!read || Date.now() > deadline) return promptChanged();
            const parsed = read.prompt && parsedByPublicPrompt.get(read.prompt);
            if (parsed?.responder === "omo-question") {
              // Opening a form changes its drawing, but not the call or question it answers.
              const pending = parsedByPublicPrompt.get(prompt)!;
              if (!pending.omoQuestion || parsed.omoQuestion?.call !== pending.omoQuestion.call
                || parsed.omoQuestion.index !== pending.omoQuestion.index
                || parsed.question !== pending.question || parsed.multi_select !== pending.multi_select
                || JSON.stringify(parsed.options) !== JSON.stringify(pending.options)) return promptChanged();
              opened = read.prompt;
              break;
            }
            await Bun.sleep(Math.min(50, Math.max(0, deadline - Date.now())));
          }
          if (!opened || !asks()) return promptChanged();
          target = opened;
        }
        if (target !== prompt) steps = answerKeys(target, body);
        const parsed = parsedByPublicPrompt.get(target)!;
        const responder = parsed.responder;
        const reader = registry.readerFor(responder);
        const interaction = body.custom_text === undefined ? reader?.interaction?.(parsed) : undefined;
        const checkBeforeText = singleLineInlineEditor(responder) || responder === "fallback-gjc-menu" || responder === "agy-question";
        const codexTyped = responder === "codex-question" || responder === "codex-async-question";
        const editorAnswer = body.custom_text !== undefined && (checkBeforeText || responder === "dsh-question" || codexTyped
          || responder === "claude-question" || responder === "claude-plan" || responder === "omp-question" || responder === "omo-question" || responder === "omo-review" || responder === "hermes-question"
          || responder === "hermes-input" || responder === "opencode-v1-question")
          ? { prompt: parsed, text: body.custom_text.trim() } : undefined;
        // a line wider than Codex's field can hold even to the terminal's last column is drawn wrapped, and a
        // wrapped line cannot be read back as typed: refused before a letter goes, with what to do, where the terminal's
        // own width and the field's column are known (no width is guessed; one that may fit is typed and read back)
        const cols = pane.grid?.cols;
        if (responder === "codex-async-question" && editorAnswer && cols !== undefined) {
          const column = codexAsyncFieldColumn(await liveScreen(body.pane_id));
          if (column !== null && editorAnswer.text.split("\n").some((line) => column + Bun.stringWidth(line) > cols)) {
            throw new InvalidAnswer("A line of the answer is wider than Codex's field, which would wrap it: break it into shorter lines, or answer in the terminal.");
          }
        }
        // where the moves sent so far leave the cursor (↑ stops at the first row: omoWalk)
        let cursor = parsed.selectedIndex;
        // Claude's unnumbered rows and pi's models are read with no number to aim at: looked at
        // again before the Enter even when it needs no move. So is Claude's model list, picked
        // with a letter: typed after the list has gone, it would stand in the agent's own prompt
        let moved = reader !== undefined && reader.reread !== "none";
        // Claude's and Codex's model lists: a window on a list, picked with a letter; Claude's effort
        // slider the same way, its levels side by side
        const list = reader !== undefined && reader.list !== "none";
        // ←/→ move the slider; anywhere else they are a menu's own keys (Claude's question tabs)
        const sideways = reader?.list === "slider";
        let seen: ParsedPrompt | null = null;
        const looked = (shown: ParsedPrompt | null): void => { seen = shown; lastSeen = shown?.id; };
        const sameBoundRadio = (shown: ParsedPrompt): boolean => moved && parsed.ompFormRadioGroup !== undefined
          && shown.ompFormRadioGroup === parsed.ompFormRadioGroup && shown.ompCall === parsed.ompCall
          && JSON.stringify(shown.menuLabels) === JSON.stringify(parsed.menuLabels);
        const sameOmpFormField = (field: ParsedPrompt | null): boolean => {
          if (field?.responder !== "omp-form" || field.selectedIndex !== cursor) return false;
          return sameBoundRadio(field) || (field.question === parsed.question && field.nativeSteps?.index === parsed.nativeSteps?.index
            && field.ompCall === parsed.ompCall
            && JSON.stringify(field.menuLabels) === JSON.stringify(parsed.menuLabels));
        };
        const ompChecks = responder === "omp-form" && parsed.multi_select
          ? new Set(body.option_indices ?? parsed.checkedOptionIndices) : null;
        let ompDraft: string | undefined;
        const sameMenu = (shown: ParsedPrompt): boolean => {
          if (responder === "agy-question") return agySameQuestion(shown, parsed);
          if (body.option_indices !== undefined && parsed.claudeChecks !== undefined) return shown.claudeChecks === parsed.claudeChecks;
          return shown.id === parsed.id;
        };
        const aimed = (shown: ParsedPrompt | null, screen: string): boolean => {
          if (interaction) return shown?.responder === responder && interaction.matches(screen);
          if ((responder === "pi-question" || responder === "pi-confirm") && cursor !== 0) {
            const dialog = parsePiDialog(screen, true);
            return dialog?.id === parsed.id && dialog.selectedIndex === cursor && promptTailIsActive(dialog, screen);
          }
          if (responder === "dsh-question" && cursor === parsed.customMenuIndex) return dshFreeTextRow(screen, parsed, "") === "typed";
          if (shown === null || !(sameMenu(shown) || sameBoundRadio(shown))) return false;
          return shown.selectedIndex === cursor && ticked(shown)
            && (responder !== "pi-questionnaire-question" || shown.piQuestionnaireInput === undefined);
        };
        let matchedScreen: string | null = null;
        const onRow = async (): Promise<boolean> => {
          const deadline = Date.now() + SETTLE_MS;
          for (;;) {
            if (!asks() || request.signal.aborted) return false;
            const left = deadline - Date.now();
            if (left <= 0) return false;
            const reading = readKnownPrompt(body.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir,
              openCodeState, undefined, agent === "gjc" ? (parsed.record !== undefined ? "record" : "screen") : false);
            reading.catch(() => undefined);
            const read = await Promise.race([reading, Bun.sleep(left).then(() => null)]);
            if (!read || Date.now() > deadline) return false;
            const shown = read.prompt ? parsedByPublicPrompt.get(read.prompt) ?? null : null;
            if (!read.inputUnverified && asks() && aimed(shown, read.screen ?? "")) { looked(shown); matchedScreen = read.screen ?? ""; return true; }
            await Bun.sleep(50);
          }
        };
        const sameQuestion = (shown: ParsedPrompt | null, screen: string, onCursor: boolean, settled: ParsedPrompt | null): boolean => {
          if (interaction) return shown?.responder === responder && interaction.matches(screen);
          if (responder === "dsh-question" && cursor === parsed.customMenuIndex) {
            return dshFreeTextRow(screen, parsed, "") === "typed";
          }
          if (responder === "pi-question" || responder === "pi-confirm") {
            const dialog = parsePiDialog(screen, true);
            return dialog?.id === parsed.id && (!onCursor || dialog.selectedIndex === cursor) && promptTailIsActive(dialog, screen);
          }
          if (responder.startsWith("fallback")) {
            if (shown?.copilotAsk) return false;
            if (!asks()) return false;
            const drawn = parsedByPublicPrompt.get(parseFallbackPrompt(agent, screen));
            // a card with its record's command is that request's: the screen must still show it, with nothing else changed
            const record = parsed.record === undefined ? undefined : recordFor(agent);
            const card = drawn && record ? withRecord(drawn, parsed.record!, screen, record) : drawn;
            return card?.id === parsed.id
              && (parsed.gjcCall === undefined || shown?.gjcCall === parsed.gjcCall)
              && (!onCursor || card.selectedIndex === cursor);
          }
          if (shown !== null && sameBoundRadio(shown)) return !onCursor || shown.selectedIndex === cursor;
          if (shown === null || !sameMenu(shown)) return false;
          return shown.question === parsed.question && shown.ompCall === parsed.ompCall
            && shown.nativeSteps?.index === parsed.nativeSteps?.index
            && (!onCursor || (shown.selectedIndex === cursor && ticked(shown) && (settled === null || (settled.selectedIndex === cursor && ticked(settled)))));
        };
        let agyWriteInOpened = false;
        const togglesInPlace = (): boolean =>
          ((responder === "hermes-question" || responder === "claude-question") && body.option_indices !== undefined)
          || (responder === "agy-question" && parsed.multi_select && !agyWriteInOpened)
          || (responder === "dsh-question" && body.option_indices !== undefined);
        const ticks = new Set(parsed.checkedOptionIndices);
        let askEditor: "original" | "cut" | "cleared" = "original";
        function ticked(shown: ParsedPrompt): boolean {
          return !togglesInPlace() || (shown.checkedOptionIndices.length === ticks.size && shown.checkedOptionIndices.every((index) => ticks.has(index)));
        }
        const inlineEditorMatches = (shown: ParsedPrompt | null, screen: string, draft: string): boolean => {
          switch (responder) {
            case "pi-questionnaire-question":
              return shown?.id === parsed.id && shown.selectedIndex === parsed.customMenuIndex && piQuestionnaireInputMatches(shown, draft);
            case "pi-ask-question":
              return shown?.id === parsed.id && shown.selectedIndex === parsed.customMenuIndex && shown.piAskTyping === true && shown.piAskDraft === draft;
            case "agy-question":
              return agyCustomEditorMatches(screen, parsed, ticks, draft);
            case "fallback-gjc-menu":
              return gjcCustomEditorMatches(screen, parsed, draft);
            case "agy-approval": case "agy-trust": case "claude-approval": case "claude-confirm":
            case "claude-effort": case "claude-goal": case "claude-held": case "claude-model": case "claude-plan":
            case "claude-question": case "claude-scrolled": case "claude-submit": case "cmd-question": case "codex-approval":
            case "codex-async-question": case "codex-menu": case "codex-model": case "codex-question":
            case "codex-queued-question": case "copilot-question": case "devin-trust": case "dsh-question":
            case "fallback-keys": case "fallback-menu": case "hermes-approval": case "hermes-help":
            case "hermes-input": case "hermes-profile": case "hermes-question": case "hermes-reload-skills":
            case "hermes-status": case "hermes-version": case "kiro-approval": case "letta-effort":
            case "letta-model": case "omo-model": case "omo-pending": case "omo-question": case "omo-review":
            case "omo-typing": case "omp-approval": case "omp-form": case "omp-handoff": case "omp-model":
            case "omp-question": case "omp-submit": case "opencode-permission": case "opencode-question":
            case "opencode-v1-question": case "pi-ask-submit": case "pi-ask-user": case "pi-confirm": case "pi-input":
            case "pi-model": case "pi-question": case "pi-questionnaire-submit": case "pi-thinking":
            default:
              return false;
          }
        };
        const sendStep = async (step: AnswerStep, move: boolean, more: boolean): Promise<void> => {
          const readUntil = now() + SETTLE_MS;
          const look = agent === "pi" ? deadline : lapsesIn(SETTLE_MS);
          const write = async (expected?: ParsedPrompt | null, confirmDialog?: () => Promise<boolean>, verifiedScreen?: string | null): Promise<void> => {
            const first = !move && !committed;
            if (!move) committed = true;
            // asked again right before herdr writes: a question known to have ended since the last read takes no committing
            // key (a move keeps its own cancellation boundaries)
            const call = parsed.copilotAsk;
            const asked = (): boolean => asks() && !request.signal.aborted
              && (agyTarget === undefined || (!deadline.aborted && !look.aborted && now() < Math.min(deadlineAt, readUntil)))
              && (!claudeTarget || heldId === null || options.approvals!.showsOnly(body.pane_id, approvalDialog(prompt)!, heldId))
              && (!call || (call.foregroundUnchanged?.() === true && call.unchanged?.() === true && now() < readUntil))
              && (parsed.gjcCall === undefined || gjcCallStillOpenInFile(parsed.gjcCall));
            let confirmationRefused = false;
            const guard = call ? () => {
              confirmationRefused = !asked();
              return !confirmationRefused;
            } : move && !confirmDialog && !queued && pane.agent_session?.selection === undefined && agyTarget === undefined ? undefined : asked;
            const confirm = confirmDialog ? async () => {
              confirmationRefused = !await confirmDialog() || !asked();
              return !confirmationRefused;
            } : call ? async () => {
              // Connect (or a socket drain) can outlast the screen check. Resolve the pane again;
              // an identical panel and an untouched old transcript do not prove ownership.
              const signal = AbortSignal.any([look, request.signal]);
              const current = !signal.aborted && call.foregroundUnchanged && call.stillForeground && await untilAborted(call.stillForeground(), signal);
              const frame = current && !signal.aborted ? await untilAborted(liveScreen(body.pane_id), signal) : undefined;
              const final = frame === undefined ? null : copilotQuestion(frame, call.id);
              confirmationRefused = !expected || !final || final.id !== expected.id || final.selectedIndex !== expected.selectedIndex
                || copilotQuestionCommand(final) !== call.command || signal.aborted;
              return !confirmationRefused;
            } : queued ? async () => {
              const live = await queuedQuestionCurrent(body.pane_id, queued, { menu: parsed, cursor, draft: typedEditor?.text });
              if (!live) queueOpened = false;
              return live;
            } : agyTarget === undefined ? undefined : async () => {
              const signal = AbortSignal.any([look, deadline]);
              // Even within one conversation the question (or its cursor) may change while connecting.
              confirmationRefused = !asked() || agyTarget !== await untilAborted(agySelection(body.pane_id), signal)
                || (verifiedScreen !== undefined && (!verifiedScreen
                  || verifiedScreen !== await untilAborted(liveScreen(body.pane_id), signal)
                  || agyTarget !== await untilAborted(agySelection(body.pane_id), signal)));
              return !confirmationRefused && asked();
            };
            try {
              // the card's own keys: no draft of the person's for herdr-core to hold their next chat message for (#5518)
              if (step.keys) await inputController.sendKeys(CARD, body.pane_id, step.keys, { guard, confirm, automatic: true });
              else if (step.text !== undefined) {
                await inputController.sendText(CARD, body.pane_id, step.text, { guard, confirm, automatic: true });
                if (responder === "codex-async-question") answerTyped = true;
              }
              if (confirmationRefused) throw new KeyRefused();
            } catch (error) {
              // the text went to herdr and its reply was lost: it may stand in the editor. Refused or never connected: it is not
              const unwritten = error instanceof HerdrError && (error.code === "connect_failed" || error.code === "cancelled");
              if (step.text !== undefined && responder === "codex-async-question" && error instanceof HerdrError && !unwritten) answerTyped = true;
              // herdr was never reached, or the write was cancelled, so nothing was pressed: the card is still to be answered
              if (first && error instanceof HerdrError && (error.code === "connect_failed" || error.code === "cancelled")) committed = false;
              // the question ended while the write was on its way: nothing was pressed, and the card has changed
              if (guard && error instanceof HerdrError && error.code === "cancelled" && (confirmationRefused || !asked())) throw new KeyRefused();
              throw error;
            }
          };
          const guardUntil = agent === "pi" ? null : now() + SETTLE_MS;
          const lettaTyping = committed && responder === "letta-model" && body.custom_text !== undefined;
          const claudeDown = responder === "claude-question" && parsed.multi_select && step.keys?.[0] === KEY.down;
          const editorPaste = committed && !customTyped && step.text !== undefined
            && ((responder === "fallback-gjc-menu" && parsed.gjcCall !== undefined) || (responder === "agy-question" && agyWriteInOpened));
          const codexNotesPaste = committed && responder === "codex-question" && step.text !== undefined;
          const typedEditor = customTyped && step.keys?.length === 1 && (step.keys[0] === KEY.enter || claudeDown) ? editorAnswer : undefined;
          const ompEnter = responder === "omp-form" && step.keys?.[0] === KEY.enter;
          if (claudeTarget || parsed.claudeAsk || !committed || responder === "copilot-question" || responder === "omp-form" || togglesInPlace() || lettaTyping || typedEditor || editorPaste || codexNotesPaste) {
            const onCursor = !!claudeTarget || !move && (step.keys?.every((key) => key === KEY.enter || key === KEY.space) ?? false);
            const { written } = await verifyThenSend(look, guardUntil, readUntil,
              (shown, screen, settled) => {
                if (parsed.claudeAsk) {
                  const matches = (panel: ParsedPrompt | null) => sameClaudeAsk(parsed, panel, cursor, ticks, typedEditor ?? askEditor);
                  return matches(shown) && (settled === null || matches(settled));
                }
                if (responder === "codex-question" && (codexNotesPaste || typedEditor)) {
                  if (!asks() || request.signal.aborted) return false;
                  const notes = parseCodexNotes(screen, typedEditor?.text);
                  return notes !== null && liveQuestion?.bind(body.pane_id, notes).id === parsed.id;
                }
                if (editorPaste) {
                  if (!asks() || request.signal.aborted) return false;
                  return inlineEditorMatches(shown, screen, "");
                }
                if (typedEditor) {
                  if (!asks() || request.signal.aborted) return false;
                  if (checkBeforeText) return inlineEditorMatches(shown, screen, typedEditor.text);
                  if (responder === "codex-async-question") return codexAsyncAnswerMatches(screen, parsed, typedEditor.text);
                  if (responder === "dsh-question") return dshFreeTextRow(screen, parsed, dshTypedText(typedEditor.text)) === "typed";
                  if (responder === "omp-question") return ompCustomEditorMatches(screen, typedEditor);
                  if (responder === "opencode-v1-question") return openCodeV1CustomEditorMatches(screen, typedEditor);
                  return shown?.agent === parsed.agent && shown.customEditorMatches?.(typedEditor, claudeDown ? "editor" : "submit") === true;
                }
                if (responder === "copilot-question") {
                  return step.keys !== undefined && shown?.id === parsed.id && shown.selectedIndex === cursor && settled?.selectedIndex === cursor;
                }
                // The open call only identifies the form: Tab or Esc in the terminal can hand focus elsewhere mid-answer.
                if (responder === "omp-form" && (committed || ompEnter && ompChecks !== null)) {
                  if (!sameOmpFormField(shown) || !settled || !sameOmpFormField(settled)) return false;
                  if (!ompEnter) return true;
                  if (customTyped && (settled.default_custom_text ?? "") !== ompDraft) return false;
                  if (ompChecks === null) return true;
                  if (settled.checkedOptionIndices.length !== ompChecks.size
                    || !settled.checkedOptionIndices.every((index) => ompChecks.has(index))) return false;
                  const other = settled.customMenuIndex === null ? null : settled.ompFormChoices?.shown.other;
                  return other ? other.ticked === customTyped && other.text === (ompDraft ?? "") : !customTyped;
                }
                return lettaTyping ? lettaSearchShown(shown, parsed, lettaSearch) : sameQuestion(shown, screen, onCursor, settled);
              }, (shown, confirm, screen) => ({ written: write(shown, confirm, screen) }),
              ompEnter && customTyped ? "omp-form-draft" : typedEditor || editorPaste || codexNotesPaste ? "editor"
                : interaction !== undefined || responder === "pi-question" || responder === "pi-confirm" || responder.startsWith("fallback"));
            await written;
          } else {
            const guarding = guardKey(body.pane_id, agent, look);
            guarding.catch(() => undefined);
            const guarded = guardUntil === null ? await guarding.then(() => true)
              : await Promise.race([guarding.then(() => true), until(guardUntil).then(() => false)]);
            if (!guarded) throw new KeyRefused();
            await write();
          }
          if (more) await Bun.sleep(30);
        };
        let customTyped = false;
        let lettaSearch = parsed.lettaSearch ?? "";
        const customEditorReady = async (draft: string): Promise<boolean> => {
          const deadline = Date.now() + SETTLE_MS;
          if (singleLineInlineEditor(responder)) {
            while (asks() && !request.signal.aborted && Date.now() < deadline) {
              const reading = readKnownPrompt(body.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir);
              const read = await Promise.race([reading, Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
              if (!read || read.inputUnverified || !asks() || request.signal.aborted || Date.now() >= deadline) return false;
              const shown = read.prompt ? parsedByPublicPrompt.get(read.prompt) ?? null : null;
              if (inlineEditorMatches(shown, read.screen ?? "", draft)) return true;
              // the same editor, still empty: the paste has not been drawn yet
              if (draft === "" || !inlineEditorMatches(shown, read.screen ?? "", "")) return false;
              await Bun.sleep(50);
            }
            return false;
          }
          if (codexTyped) {
            // Codex on Windows draws a typed answer a few letters at a time: one look could find half of it and refuse the Enter
            const shows = (screen: string): boolean => responder === "codex-question"
              ? parseCodexNotes(screen, draft) !== null : codexAsyncAnswerMatches(screen, parsed, draft);
            while (asks() && !request.signal.aborted && Date.now() < deadline) {
              const screen = await Promise.race([liveScreen(body.pane_id), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
              if (screen !== null && shows(screen)) {
                // letters that come this fast read as a paste to Codex: an Enter within 120ms of the last is a line break in it
                await Bun.sleep(200);
                return asks() && !request.signal.aborted;
              }
              await Bun.sleep(50);
            }
            return false;
          }
          if (responder === "letta-model") {
            // Letta's picker, its search as the keys so far left it (the line drops trailing spaces): a closed
            // picker would hand the next key to Letta's input
            while (asks() && !request.signal.aborted && Date.now() < deadline) {
              const reading = readKnownPrompt(body.pane_id, pane, agent, options.codexHome, panes, options.openCodeStateDir);
              reading.catch(() => undefined);
              const read = await Promise.race([reading, Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
              const shown = read?.prompt ? parsedByPublicPrompt.get(read.prompt) : null;
              if (read && !read.inputUnverified && lettaSearchShown(shown, parsed, draft)) {
                return asks() && !request.signal.aborted && Date.now() < deadline;
              }
              await Bun.sleep(50);
            }
            return false;
          }
          if (responder === "dsh-question") {
            // the row holds this answer's text and nothing else: words typed there meanwhile would go out with the Enter,
            // and a question answered or cancelled meanwhile would hand it to dsh-tui's own input box
            const typed = dshTypedText(draft);
            while (asks() && !request.signal.aborted && Date.now() < deadline) {
              const read = await Promise.race([
                paneRead({ paneId: body.pane_id, source: "detection" }),
                Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null),
              ]);
              if (!read || !asks() || request.signal.aborted || Date.now() >= deadline) return false;
              const row = dshFreeTextRow(read.text, parsed, typed);
              if (row !== "typing") return row === "typed";
              await Bun.sleep(50);
            }
            return false;
          }
          if (responder === "agy-question") {
            while (asks() && !request.signal.aborted && Date.now() < deadline) {
              const read = await Promise.race([
                paneRead({ paneId: body.pane_id, source: "detection" }),
                Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null),
              ]);
              if (!read || !asks() || request.signal.aborted || Date.now() >= deadline) return false;
              if (inlineEditorMatches(null, read.text, draft)) return true;
              if (agyCustomEditorMatches(read.text, parsed, ticks, draft, true)) {
                await Bun.sleep(50);
                continue;
              }
              const before = parseAgyQuestion(read.text);
              if (!agySameQuestion(before, parsed) || before.selectedIndex !== parsed.customMenuIndex || !ticked(before)) return false;
              await Bun.sleep(50);
            }
            return false;
          }
          while (asks() && !request.signal.aborted && Date.now() < deadline) {
            const read = await Promise.race([
              paneRead({ paneId: body.pane_id, source: "detection" }),
              Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null),
            ]);
            if (!read || !asks() || request.signal.aborted || Date.now() >= deadline) return false;
            if (inlineEditorMatches(null, read.text, draft)) return true;
            // the same editor, still empty: the paste has not been drawn yet
            const waiting = draft !== "" && inlineEditorMatches(null, read.text, "");
            const before = waiting ? undefined : parsedByPublicPrompt.get(parseFallbackPrompt("gjc", read.text));
            if (!waiting && (before?.id !== parsed.id || before.selectedIndex !== parsed.customMenuIndex)) return false;
            await Bun.sleep(50);
          }
          return false;
        };
        if (interaction) {
          const result = await executeInteractionPlan(interaction, body.option_index!, {
            rereadMoves: list || reader?.reread === "each-move",
            active: asks,
            cancelled: () => request.signal.aborted,
            read: async () => await onRow() ? matchedScreen : null,
            send: (step, commit) => sendStep(step, !commit, !commit),
          });
          if (result === "prompt_changed") return promptChanged();
        } else {
          let walked = false;
          for (let index = 0; index < steps.length; index += 1) {
            const step = steps[index]!;
            const move = step.keys?.every((key) => key === KEY.up || key === KEY.down || (sideways && (key === KEY.left || key === KEY.right))) ?? false;
            if (!asks()) return promptChanged();
            // Wait for an editor opened by earlier keys before sending text. dsh draws typed text
            // incrementally; it gets the same settling wait before the final verify-and-send.
            if (editorAnswer && committed && !customTyped && checkBeforeText && (responder !== "agy-question" || agyWriteInOpened)
              && !(await customEditorReady(""))) return promptChanged();
            // the paste can show a moment after its write: wait, bounded, for the editor to hold it before the fresh check of
            // the Enter (gjc's menu, agy and Codex redraw late; pi's readers look once)
            if (editorAnswer && customTyped && (responder === "dsh-question" || codexTyped || checkBeforeText) && !(await customEditorReady(editorAnswer.text))) return promptChanged();
            if (responder === "letta-model" && body.custom_text !== undefined && committed && !(await customEditorReady(lettaSearch))) return promptChanged();
            // GJC's selector can close under the answer: its composer must not take the moves.
            if (move && walked && (list || reader?.reread === "each-move" || responder === "fallback-gjc-menu") && !(await onRow())) return promptChanged();
            if (!move && (!committed || togglesInPlace())) {
              if ((moved || (togglesInPlace() && committed)) && !(await onRow())) return promptChanged();
              if (request.signal.aborted) return promptChanged();
            }
            // herdr may press the key and lose its reply; a possibly pressed key ends the asking.
            const key: AnswerStep | null = step.pick ? (seen as ParsedPrompt | null)?.rowKey ?? null : step;
            if (key === null) return promptChanged();
            await sendStep(key, move, index < steps.length - 1);
            if (responder === "agy-question" && body.custom_text !== undefined && !move && key.keys?.includes(KEY.enter)) agyWriteInOpened = true;
            // From here the typed editor is verified after the next key's look, in the same turn as its write.
            if (parsed.claudeAsk && parsed.customMenuIndex !== null) {
              if (key.keys?.[0] === "ctrl+k") askEditor = "cut";
              if (key.keys?.[0] === "ctrl+u") {
                askEditor = "cleared";
                ticks.delete(parsed.customMenuIndex);
              }
              if (key.text !== undefined && parsed.multi_select) ticks.add(parsed.customMenuIndex);
            }
            if (key.text !== undefined) {
              customTyped = true;
              if (responder === "omp-form") ompDraft = /^\u001b\[200~([\s\S]*)\u001b\[201~$/u.exec(key.text)?.[1];
              lettaSearch += key.text;
            }
            for (const pressed of key.keys ?? []) if (pressed === KEY.backspace) lettaSearch = lettaSearch.slice(0, -1);
            if (move) {
              moved = true;
              walked = true;
              for (const key of step.keys!) cursor = key === KEY.down || key === KEY.right ? cursor + 1 : Math.max(0, cursor - 1);
            } else if (togglesInPlace() && step.keys?.length === 1 && step.keys[0] === (responder === "claude-question" ? KEY.enter : KEY.space)) {
              if (!ticks.delete(cursor)) ticks.add(cursor);
            }
          }
        }
        answered = true;
        delivered = readFromRecord(parsed) ? "record" : "screen";
        // a card showing its record's command: whether that request closed is looked at after the pane's turn
        if (committed && parsedPrompt?.record !== undefined) form.record = { agent, id: parsedPrompt.record.id };
        const sent = chatSent.get(body.pane_id)?.commands.at(-1);
        if (committed && sent?.dialogId === prompt.id && sent.form?.dialog === parsed.responder
          && body.option_index !== parsed.rejectWithEscapeIndex) noteCommandEvidence(body.pane_id, sent.id, { kind: "dialog", at: Date.now() });
        }
      } catch (error) {
        if (error instanceof InvalidAnswer) return badRequest("invalid_answer", error.message);
        if (error instanceof KeyRefused || (queued && error instanceof HerdrError && error.code === "cancelled")
          || (answerTyped && error instanceof HerdrError)) return promptChanged();
        throw error;
      } finally {
        answersUnderWay.delete(body.pane_id);
        answerTurns.set(body.pane_id, (answerTurns.get(body.pane_id) ?? 0) + 1);
        if (queued && queueOpened && !answered) await closeOpenQuestion(body.pane_id, selected, queued, parsedByPublicPrompt.get(target)).catch(() => undefined);
        // local patch 27: an answer not given ends its opening here; one given, once its queue closed again (below)
        if (queued && !answered) releaseQueueOpening(body.pane_id, queued);
        if (committed) {
          if (waitedOn && delivered !== null) askingAnswered(body.pane_id, matchedEntry, parsedPrompt, contentId(target));
          else askingEnded(body.pane_id);
        }
        const answeredCard = parsedByPublicPrompt.get(target);
        if (committed && (answeredCard?.responder === "letta-model" || answeredCard?.responder === "letta-effort") && body.option_index !== undefined
          && answeredCard.optionSteps?.[body.option_index]?.at(-1)?.keys?.[0] === KEY.enter) {
          const asking = askings.get(body.pane_id);
          if (asking) asking.picked = lettaPick(answeredCard);
        }
        if (committed && parsedByPublicPrompt.get(target)?.responder === "claude-held") heldCandidates.delete(body.pane_id);
        if (committed && (answeredCard?.responder === "agy-trust" || answeredCard?.responder === "devin-trust")) {
          trustsAnswered.set(body.pane_id, { content: answeredCard.id, at: Date.now() });
          if (trustsAnswered.size > 64) trustsAnswered.delete(trustsAnswered.keys().next().value!);
        }
      }
      // answered from the chat, the queue closes again: the next question waits collapsed, and
      // the main prompt (where a message typed in the chat goes) has the input back
      if (parsedByPublicPrompt.get(target)?.responder === "codex-async-question") {
        queueFronts.delete(body.pane_id);
        try { await closeQueue(body.pane_id, contentId(target)!, selected, queued); }
        finally { if (queued) releaseQueueOpening(body.pane_id, queued); }
      }
      if (queued) releaseQueueOpening(body.pane_id, queued);
      const responder = parsedByPublicPrompt.get(target)?.responder;
      if (responder === "omo-question" || responder === "omo-review" || responder === "omo-typing" || responder === "omo-pending"
        || responder === "pi-ask-question" || responder === "pi-ask-submit"
        || responder === "pi-questionnaire-question" || responder === "pi-questionnaire-submit") {
        formAnswered(body.pane_id);
      }
      // A model list closes, or opens its next list, a moment after its key: the same wait, so
      // the card's read right after the answer does not get the list just answered once more
      // Claude draws its next tab, or its review, a moment after the key: the same wait, by what the
      // step asks, whether or not its tabs are steps (#2465; order by @jpcarranza94 in #2503). Its
      // other dialogs close a moment after the key too, and get the same wait
      if (responder === "claude-question" || responder === "claude-submit"
        || responder === "claude-approval" || responder === "claude-plan" || responder === "claude-confirm") form.still = claudeStepStill(parsedByPublicPrompt.get(target)!);
      else if (target.steps || responder === "claude-scrolled") form.still = sameContent(contentId(target));
      else if (responder === "claude-model" || responder === "claude-effort" || responder === "codex-model") form.still = sameContent(lastSeen ?? contentId(target));
      else if (form.record !== undefined) form.still = sameContent(contentId(target));
      return jsonResponse({ ok: true });
      });
    });
    // the wait for the form's next step only reads the pane: after the pane's turn, so a message
    // queued for it meanwhile is not held up behind the polls
    // a key is no proof its request ended: the record says whether it did (never a reason to send it again)
    const closing = form.record === undefined ? null : recordSettled(body.pane_id, form.record.agent, form.record.id);
    if (form.still !== undefined) await formMovedOn(body.pane_id, form.still, options.codexHome, options.openCodeStateDir);
    if (closing !== null) log.record = await closing;
    endAnswer(response.ok ? delivered : null);
    const answered = waitedOn && response.ok && delivered !== null;
    for (const told of answering.splice(0)) told(answered, answered ? answeredAsking : undefined);
    await logAnswer(log, response);
    return response;
  } catch (error) {
    // keys that reached the pane are an answer even when something after them failed
    endAnswer(delivered);
    const answered = waitedOn && delivered !== null;
    for (const told of answering.splice(0)) told(answered, answered ? answeredAsking : undefined);
    const response = errorResponse(error);
    if (answerLog !== null) await logAnswer(answerLog, response);
    return response;
  }
}
