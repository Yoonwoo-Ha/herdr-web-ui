import { Fragment, type KeyboardEvent, useContext, useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronUp, FileText, Send } from "lucide-react";

import "./PromptCard.css";

import { ApiError } from "@ovis/sdk/host";
import { useMachineApi } from "../lib/machineContext.tsx";
import type { InteractivePrompt, PromptAnswer } from "../../../../packages/protocol/protocol.ts";
import { blocksStepNavigation, focusFollowsAnswer, pressOrigin, sendsChecksWithText, type TypedAnswer } from "../lib/promptAnswer.ts";
import { approvalScope, optionName, promptWords, type ApprovalScope } from "../lib/promptText.ts";
import { dismissKeyboardOn } from "../lib/keyboard.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { frameClasses, framePanelClasses } from "./ui/Frame.tsx";
import { kbdClasses } from "./ui/Kbd.tsx";

// the question an agent asked through Ovis (AskCards) is drawn as this card is
export const PROMPT_HEADER_CLASS = "prompt-card-header flex-none flex items-center gap-[var(--space-2)] px-[var(--space-2)] [&>h2]:m-0 [&>h2]:inline-flex [&>h2]:items-center [&>h2]:gap-[var(--space-2)] [&>h2]:text-text-strong [&>h2]:text-sm [&>h2]:font-semibold [&>h2]:[overflow-wrap:anywhere] [&>h2]:before:content-[''] [&>h2]:before:flex-none [&>h2]:before:w-[var(--dot-size)] [&>h2]:before:h-[var(--dot-size)] [&>h2]:before:rounded-pill [&>h2]:before:bg-accent";
export const PROMPT_HINT_CLASS = "prompt-card-hint flex-none m-0 px-[var(--space-2)] text-text-dim text-meta leading-[var(--lh-base)]";
export const PROMPT_OPTION_BASE =
  "prompt-card-option group w-full min-h-[var(--control-h)] flex items-baseline gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] border-0 rounded-none bg-clip-padding text-sm leading-[var(--lh-base)] text-left [overflow-wrap:anywhere] touch-manipulation transition-[background-color,color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none focus-visible:bg-hover focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:text-lg";

function scopeCue(t: Translate, scope: ApprovalScope): string {
  switch (scope) {
    case "once": return t("This time only");
    case "always": return t("Keep allowing");
    case "deny": return t("Deny");
  }
}

export interface PromptCardProps {
  paneId: string;
  prompt: InteractivePrompt;
  onPromptChanged(): void;
  onTextChange?(text: string, cardGone?: boolean): void;
  initialText?: string | undefined;
  onAnswered(toMessageBox: boolean): void;
  answered?: boolean;
  /** an option picked by a typed message, sent only on Confirm */
  typedAnswer?: TypedAnswer | null;
  onTypedAnswerDone?(): void;
  stale?: boolean;
  refreshing?: boolean;
  screenWords?: string | null;
  context?: string | null;
  /** this device may only watch: the PC refuses its answers, so the card offers none and sends none, and says why */
  watching?: boolean;
  /** a refused answer whose text was typed into the agent first (`answer_typed`): it may be left in the agent's input.
   * Given, the card says only that the answer could not be confirmed and the caller shows what to check */
  onAnswerMayRemain?: () => void;
}

export function PromptCard({ paneId, prompt, onPromptChanged, onTextChange, initialText, onAnswered, answered = false, typedAnswer = null, onTypedAnswerDone, stale = false, refreshing = false, screenWords = null, context = null, watching = false, onAnswerMayRemain }: PromptCardProps) {
  const t = useT();
  const { answerPanePrompt } = useMachineApi();
  /** a Codex queued question (its answer typed into its own field) takes several lines */
  const multilineAnswer = prompt.agent === "codex" && prompt.queued !== undefined;
  const [selected, setSelected] = useState<Set<number>>(() => {
    if (prompt.default_option_indices && prompt.default_option_indices.length > 0) {
      return new Set(prompt.default_option_indices);
    }
    if (prompt.default_option_index !== undefined && prompt.default_option_index !== null) {
      return new Set([prompt.default_option_index]);
    }
    return new Set();
  });
  const [custom, setCustom] = useState(() => initialText ?? prompt.default_custom_text ?? "");
  const [sending, setPending] = useState(false);
  const pending = sending || answered;
  const held = pending || watching || refreshing;
  const watchReason = watching ? t("This device can only watch.") : undefined;
  const watchReasonId = useId();
  const watchDescribed = watching ? watchReasonId : undefined;
  const describedBy = (...ids: (string | undefined)[]): string | undefined => ids.filter((id) => id !== undefined).join(" ") || undefined;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const [error, setError] = useState<(UserError & { retry?: Omit<PromptAnswer, "pane_id" | "prompt_id"> | undefined }) | null>(null);
  const [foldedByUser, setFoldedByUser] = useState(false);
  const folded = foldedByUser && typedAnswer?.option_index === undefined;
  const cardRef = useRef<HTMLElement | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  // the control Enter or Space last went down on: the click that follows on it is that key's
  const keyed = useRef<EventTarget | null>(null);
  // and the button a pointer last went down on, with what it was: a click can misname its pointer
  const down = useRef<{ target: EventTarget; pointerType: string } | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

  useEffect(() => {
    confirmRef.current?.scrollIntoView({ block: "nearest" });
  }, [typedAnswer]);

  useEffect(() => {
    const node = cardRef.current;
    return node === null ? undefined : dismissKeyboardOn(node, { atTopOnly: true });
  }, []);

  const answer = async (choice: Omit<PromptAnswer, "pane_id" | "prompt_id">, press?: { nativeEvent: Event; currentTarget: EventTarget }): Promise<boolean> => {
    if (pendingRef.current || watching || refreshing) return false;
    pendingRef.current = true;
    // Native OpenCode multiselect fields and pi-ask's take checks and a custom entry in one answer.
    if (sendsChecksWithText(prompt) && (choice.option_indices !== undefined || choice.custom_text !== undefined)) {
      choice = {
        option_indices: [...selected].sort((a, b) => a - b),
        ...(custom.trim() ? { custom_text: custom.trim() } : {}),
      };
    }
    // read now: the pressed button is disabled while the answer is on its way, and loses the focus
    const fromCard = cardRef.current?.contains(document.activeElement) === true;
    const click = press?.nativeEvent as Partial<PointerEvent> | undefined;
    const origin = pressOrigin(press === undefined ? undefined : { pointerType: click?.pointerType, downType: down.current?.target === press.currentTarget ? down.current.pointerType : undefined, detail: click?.detail, keyed: keyed.current === press.currentTarget });
    keyed.current = null;
    down.current = null;
    const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
    setPending(true);
    setError(null);
    onTextChange?.("");
    try {
      await answerPanePrompt({ pane_id: paneId, prompt_id: prompt.id, ...choice });
      if (!shown.current) return false;
      const card = cardRef.current;
      const active = document.activeElement;
      onAnswered(focusFollowsAnswer({ fromCard, origin, coarse, cardMounted: card !== null, inCard: card?.contains(active) === true, onPage: active === null || active === document.body }));
    } catch (cause) {
      onTextChange?.(custom, !shown.current);
      // only a refusal of the question changing says the answer may be left typed; told whether or not the card is still
      // shown: the notice outlives it (ChatView)
      const mayRemain = cause instanceof ApiError && cause.status === 409 && cause.code === "prompt_changed" && cause.answerTyped;
      if (mayRemain) onAnswerMayRemain?.();
      if (!shown.current) return false;
      if (cause instanceof ApiError && cause.code === "reply_unconfirmed") {
        setError({ message: t("OpenCode did not confirm the answer. Check the question before sending again."), detail: null });
        onPromptChanged();
      } else if (cause instanceof ApiError && cause.status === 400 && cause.code === "invalid_answer" && multilineAnswer) {
        // an answer the queued question cannot take as written (a line too wide for its field, a control
        // character, spaces ending a line, a later line like an option): nothing was typed; the server says which
        setError({ message: t("This answer cannot be sent from here as written. Change it, or answer in the terminal."), detail: cause.detail });
      } else if (cause instanceof ApiError && ((cause.status === 409 && cause.code === "prompt_changed") || (cause.status === 400 && cause.code === "invalid_answer"))) {
        // the notice above the message box tells what to check; a card with none to show it says it here
        setError({ message: !mayRemain ? t("The question on screen changed; check it and answer again.")
          : onAnswerMayRemain ? t("The answer could not be confirmed as sent.") : t("The answer could not be confirmed as sent. A draft may be left in the agent's input: check it before you send anything next."), detail: null });
        onPromptChanged();
      } else {
        setError({ ...userErrorMessage(cause), retry: choice });
      }
    }
    pendingRef.current = answered;
    setPending(false);
    return true;
  };

  const dropRetry = (): void => setError((current) => current?.retry === undefined ? current : { ...current, retry: undefined });

  const toggle = (index: number): void => {
    dropRetry();
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  };

  const customLabelId = useId();
  const contextId = useId();

  const scopeIdBase = useId();
  // Claude renders the menu's own pick as "Redis (Recommended)": a tag reads better than the suffix (optionName)
  const labelOf = (option: string | InteractivePrompt["options"][number]): { text: string; recommended: boolean } => optionName(prompt, option);
  const hasChoices = prompt.options.some((_, index) => index !== prompt.custom_option_index);
  const words = promptWords(prompt, t);
  const markdown = prompt.text_format === "markdown";
  const openFile = useContext(OpenFileContext);
  const planFile = prompt.plan_file;
  const navigationBlocked = blocksStepNavigation(prompt, selected, custom);
  const stepsHeld = navigationBlocked || typedAnswer?.option_index !== undefined;
  const statusText = [
    pending ? t("Sending your answer…") : null,
    stale ? t("Not updated: the question on screen may have changed.") : refreshing ? t("Checking…") : null,
  ].filter(Boolean).join(" · ");
  const hasNext = Boolean(prompt.can_step_next);
  const hasPlanFile = Boolean(planFile && openFile);
  const hasStatus = Boolean(statusText);

  return (
    <section
      className={cn(
        "prompt-card",
        frameClasses(
          "flex-[0_1_auto] min-h-0 max-h-[max(calc(var(--app-height,100dvh)*var(--prompt-card-share)),calc(var(--touch-target)*6))] [@media(min-width:769px)]:max-h-[max(calc((var(--app-height,100dvh)-var(--control-h))*var(--prompt-card-share)),calc(var(--touch-target)*6))] [&.prompt-card]:px-[var(--space-2)] [&.prompt-card]:pt-[var(--space-2)] [&.prompt-card]:pb-0 [&.prompt-card]:gap-[var(--space-2)] overflow-y-auto overscroll-contain border [border-width:var(--hairline)] border-border-hairline-active bg-clip-padding shadow-card",
          { radius: "xl" },
        ),
        prompt.kind === "question" && "is-question",
        prompt.kind === "question" && screenWords === null ? "[--prompt-card-share:0.8]" : "[--prompt-card-share:0.6]",
        folded && "is-folded [&>:not(.prompt-card-header):not(.prompt-card-error):not(.visually-hidden)]:hidden",
      )}
      ref={cardRef}
      role="region"
      aria-label={t("Agent is asking")}
      aria-describedby={context ? contextId : undefined}
      onKeyDown={(event) => { down.current = null; keyed.current = event.key === "Enter" || event.key === " " ? event.target : null; }}
      onPointerDown={(event) => {
        keyed.current = null;
        const button = (event.target as Element).closest("button");
        down.current = button === null ? null : { target: button, pointerType: event.pointerType };
      }}
    >
      {context && <p id={contextId} className="visually-hidden">{context}</p>}
      <header className={PROMPT_HEADER_CLASS}>
        {prompt.can_step_back && (
          <button
            type="button"
            className="btn btn-ghost prompt-card-back flex-none h-[var(--space-6)] px-[var(--space-2)] gap-[var(--space-1)] text-xs"
            disabled={held || stepsHeld}
            aria-label={t("Back")}
            aria-describedby={watchDescribed}
            title={watchReason ?? t("Back")}
            onClick={(event) => void answer({ step_back: true, draft: { option_indices: [...selected], custom_text: custom } }, event)}
          >
            <ArrowLeft aria-hidden="true" />
            <span>{t("Back")}</span>
          </button>
        )}
        <span className="visually-hidden">{t("input needed")}</span>
        <h2>{words.title}</h2>
        {/* on to the next question, this one left unanswered, as the agent's own key does (omo's Tab, Codex's →) */}
        {prompt.can_step_next && (
          <button
            type="button"
            className="btn btn-ghost prompt-card-next flex-none h-[var(--space-6)] ms-auto px-[var(--space-2)] gap-[var(--space-1)] text-xs"
            disabled={held || navigationBlocked || typedAnswer?.option_index !== undefined}
            aria-label={t("Next question")}
            aria-describedby={watchDescribed}
            title={watchReason ?? t("Next question")}
            onClick={(event) => void answer({ step_next: true, draft: { option_indices: [...selected], custom_text: custom } }, event)}
          >
            <span>{t("Next")}</span>
            <ArrowRight aria-hidden="true" />
          </button>
        )}
        {planFile && openFile && (
          <button type="button" className="btn btn-ghost prompt-card-plan-file ms-auto flex-none" onClick={() => openFile(planFile)}>
            <FileText aria-hidden="true" />{t("View plan")}
          </button>
        )}
        {/* in the header from its first render, clipped while empty (never display: none): a live region
            that appears together with its words is not read; one that is there and gets them is, and
            drawing it on one line in the header adds no row at rest and moves no option when the words arrive */}
        <p
          className={cn(
            "prompt-card-status",
            hasStatus
              ? cn(
                  "flex-[0_1_auto] min-w-0 my-0 mr-0 overflow-hidden text-text-dim text-xs leading-[var(--lh-tight)] text-end text-ellipsis whitespace-nowrap",
                  hasNext || hasPlanFile ? "ms-0" : "ms-auto",
                )
              : "is-empty absolute w-px h-px -m-px p-0 overflow-hidden [clip:rect(0,0,0,0)] whitespace-nowrap border-0",
          )}
          role="status"
          title={statusText || undefined}
        >
          {statusText}
        </p>
        <button
          type="button"
          className={cn(
            "prompt-card-fold inline-grid flex-none place-items-center w-[var(--control-h)] h-[var(--control-h)] p-0 border-0 rounded-sm bg-transparent text-text-dim cursor-pointer hover:bg-hover hover:text-text focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] [&_svg]:w-[var(--fs-md)] [&_svg]:h-[var(--fs-md)]",
            hasNext || hasPlanFile || hasStatus ? "ms-0" : "ms-auto",
          )}
          disabled={typedAnswer?.option_index !== undefined}
          aria-expanded={!folded}
          aria-label={t(folded ? "Expand question" : "Collapse question")}
          title={t(folded ? "Expand question" : "Collapse question")}
          onClick={() => setFoldedByUser(!folded)}
        >
          {folded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </button>
      </header>
      {prompt.steps && (
        <ol className="prompt-card-steps flex-none flex flex-wrap gap-x-[var(--space-2)] gap-y-[var(--space-1)] m-0 px-[var(--space-2)] list-none" aria-label={t("Questions")}>
          {prompt.steps.map((step, index) => {
            const isClickable = !step.current && (step.can_navigate || step.answered && prompt.can_step_back && !prompt.steps!.some((other) => other.can_navigate));
            const markClass = cn(
              "prompt-card-step-mark flex-none w-[var(--icon-size)] h-[var(--icon-size)] inline-grid place-items-center rounded-pill font-mono text-2xs [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [&_svg]:stroke-[3]",
              step.current ? "bg-primary text-primary-text" : cn("bg-hover text-text-dim", step.answered && "text-accent"),
            );
            return (
              <li
                key={index}
                className={cn(
                  "prompt-card-step min-w-0 inline-flex items-center gap-[var(--space-1)] border [border-width:var(--hairline)] rounded-pill text-meta leading-[var(--lh-tight)] transition-[color,border-color,background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none",
                  isClickable ? "is-clickable p-0 hover-fine:hover:border-border-hairline-active hover-fine:hover:bg-hover" : "py-[var(--space-half)] pr-[var(--space-2)] pl-[var(--space-half)]",
                  step.current
                    ? "is-current border-border-hairline-active bg-surface-frame-panel text-text-strong font-medium shadow-highlight"
                    : cn("border-transparent bg-transparent", step.answered ? "is-answered text-text" : "text-text-dim"),
                )}
                aria-current={step.current ? "step" : undefined}
              >
                {isClickable ? (
                  <button
                    type="button"
                    className="prompt-card-step-button inline-flex items-center gap-[var(--space-1)] py-[var(--space-half)] pr-[var(--space-2)] pl-[var(--space-half)] border-0 bg-transparent text-inherit text-[length:inherit] leading-[inherit] cursor-pointer rounded-pill focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]"
                    disabled={held || stepsHeld}
                    aria-label={words.step(index)}
                    aria-describedby={watchDescribed}
                    title={watchReason ?? (step.can_navigate ? words.step(index) : t("Back"))}
                    onClick={(event) => void answer({ step_index: index, draft: { option_indices: [...selected], custom_text: custom } }, event)}
                  >
                    <span className={markClass} aria-hidden="true">{step.answered ? <Check /> : index + 1}</span>
                    <span className="prompt-card-step-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{words.step(index)}</span>
                    {step.answered && <span className="visually-hidden">{t("(answered)")}</span>}
                  </button>
                ) : (
                  <>
                    <span className={markClass} aria-hidden="true">{step.answered ? <Check /> : index + 1}</span>
                    <span className="prompt-card-step-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{words.step(index)}</span>
                    {step.answered && <span className="visually-hidden">{t("(answered)")}</span>}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {/* why nothing on the card can be pressed here, for a touch screen too, where no title shows */}
      {watching && <p id={watchReasonId} className={PROMPT_HINT_CLASS}>{watchReason}</p>}
      {navigationBlocked && <p className={PROMPT_HINT_CLASS}>{t("Submit or clear edits before switching questions.")}</p>}
      {screenWords !== null && (
        <div className="prompt-card-words contents">
          <p className="prompt-card-words-text flex-[0_1_auto] min-h-[2lh] max-h-[8lh] m-0 px-[var(--space-2)] overflow-y-auto overscroll-contain text-text text-sm leading-[var(--lh-base)] whitespace-pre-wrap [overflow-wrap:anywhere]">{screenWords}</p>
          <p className={cn(PROMPT_HINT_CLASS, "-mt-[var(--space-1)]")}>{t("From the terminal, until the agent saves this turn")}</p>
        </div>
      )}
      {/* a Claude approval's heading is its question too: said once */}
      {prompt.question !== prompt.title && (markdown
        ? <Markdown className="prompt-card-question flex-none m-0 px-[var(--space-2)] text-text-strong text-md leading-[var(--lh-base)] [overflow-wrap:anywhere] [@media(pointer:coarse)]:text-lg">{words.question}</Markdown>
        : <p className="prompt-card-question flex-none m-0 px-[var(--space-2)] text-text-strong text-md leading-[var(--lh-base)] [overflow-wrap:anywhere] [@media(pointer:coarse)]:text-lg">{words.question}</p>)}
      {prompt.queued && (
        <p className={PROMPT_HINT_CLASS}>
          {prompt.queued === "open"
            ? t("Codex keeps working meanwhile. Answer here; the question holds the terminal's input until it is answered or closed.")
            : t("Codex keeps working meanwhile. Answer here; the message box still talks to Codex.")}
        </p>
      )}
      {prompt.answers && (
        <dl className={cn("prompt-card-answers", framePanelClasses("flex-[0_1_auto] min-h-[calc(2lh+2*var(--space-2))] max-h-[calc(8lh+2*var(--space-2))] flex flex-col gap-[var(--space-2)] m-0 px-[var(--space-3)] py-[var(--space-2)] overflow-y-auto text-sm leading-[var(--lh-base)] [overflow-wrap:anywhere]", { radius: "xl" }))}>
          {prompt.answers.map((item, index) => {
            const answer = item.answer === null ? null : labelOf(item.answer);
            return (
              <div key={index} className="prompt-card-answer">
                {item.question !== null && <dt className="text-text-dim">{item.question}</dt>}
                <dd className={cn("m-0", answer === null ? "is-empty text-text-dim font-normal" : "text-text font-medium")}>
                  {answer === null ? t("Not answered") : <>{answer.text}{answer.recommended && <> <span className={cn("prompt-card-tag", badgeClasses(undefined, { tone: "accent" }))}>{t("Recommended")}</span></>}</>}
                </dd>
                {item.note !== undefined && <dd className="prompt-card-answer-note m-0 text-text-dim font-normal">{t("Note: {note}", { note: item.note })}</dd>}
              </div>
            );
          })}
        </dl>
      )}
      {words.body !== null && words.body.length > 0 && (
        <pre
          className={cn(
            "prompt-card-body",
            framePanelClasses(
              "m-0 px-[var(--space-3)] pt-[var(--space-2)] pb-0 overflow-y-auto text-text leading-[var(--lh-base)] whitespace-pre-wrap [overflow-wrap:anywhere]",
              { radius: "xl" },
            ),
            words.body.includes("\n") ? "min-h-[calc(2lh+2*var(--space-2))]" : "is-line min-h-[calc(1lh+2*var(--space-2))]",
            prompt.kind === "question"
              ? "is-prose flex-none max-h-[calc(10lh+2*var(--space-2))] [font-family:inherit] text-sm"
              : "flex-[0_1_auto] max-h-[calc(6lh+2*var(--space-2))] font-mono text-xs",
          )}
        >
          {words.body}
        </pre>
      )}
      {hasChoices && (
        /* busy on the options alone, never on the card: a live region inside an aria-busy subtree is not
           read (Chromium), and the status line below has to be */
        <div className={cn("prompt-card-options", framePanelClasses("flex-none flex flex-col overflow-hidden", { radius: "xl" }), watching && "is-unavailable")} role={prompt.multi_select ? "group" : undefined} aria-label={prompt.multi_select ? words.question : undefined} aria-busy={pending || refreshing}>
          {prompt.options.map((option, index) => {
            if (index === prompt.custom_option_index) return null;
            const isFirstChoice = prompt.options.findIndex((_, i) => i !== prompt.custom_option_index) === index;
            const dividerClass = isFirstChoice
              ? "border-t-0"
              : "border-t [border-top-width:var(--hairline)]";
            const { text, recommended } = labelOf({ ...option, label: words.label(index) });
            const description = words.description(index);
            // The same words, as text, are the option's description: in a hidden span beside the option
            // (inside it they would join its name), which its aria-describedby names
            const scope = approvalScope(prompt, index);
            const scopeId = scope === null ? undefined : `${scopeIdBase}-${index}`;
            const scopeText = scope === null ? null : <span id={scopeId} className="visually-hidden">{scopeCue(t, scope)}</span>;
            const content = (
              <span className="prompt-card-option-text flex-auto min-w-0 flex flex-col gap-[var(--space-half)]">
                <span className="prompt-card-option-label flex items-baseline flex-wrap gap-x-[var(--space-2)] gap-y-[var(--space-1)] font-medium"><span className="prompt-card-option-title min-w-0 [overflow-wrap:anywhere]">{markdown ? <InlineMarkdown>{text}</InlineMarkdown> : text}</span>{recommended && <> <span className={cn("prompt-card-tag", badgeClasses(undefined, { tone: "accent" }))}>{t("Recommended")}</span></>}{scope !== null && <span className={cn("prompt-card-tag prompt-card-scope ms-auto", badgeClasses(undefined, { tone: "neutral" }))} data-scope={scopeCue(t, scope)} aria-hidden="true" />}</span>
                {description !== null && <span className="prompt-card-option-description text-text-dim text-xs font-normal [@media(pointer:coarse)]:text-md">{markdown ? <InlineMarkdown>{description}</InlineMarkdown> : description}</span>}
              </span>
            );
            const hasDesc = option.description !== null;
            // Claude draws an option's preview for the one under its cursor only, beside its menu (#1212)
            const shown = prompt.option_preview?.option_index === index ? prompt.option_preview : null;
            const preview = shown !== null && (
              <div className="prompt-card-option-preview flex-none mt-0 mr-[var(--space-3)] mb-[var(--space-2)] ml-[calc(var(--space-3)+var(--space-5)+var(--space-2))]" role="group" aria-label={t("Preview of {option}", { option: text })}>
                <pre className="max-h-[calc(8lh+2*var(--space-2))] m-0 px-[var(--space-3)] py-[var(--space-2)] overflow-auto overscroll-contain border [border-width:var(--hairline)] border-border-hairline rounded-md bg-surface-well text-text font-mono text-xs leading-[var(--lh-base)] whitespace-pre">{shown.text}</pre>
                {shown.hidden_lines !== undefined && <p className={cn(PROMPT_HINT_CLASS, "mt-[var(--space-1)] px-0")}>{t("{n} more lines Claude left out", { n: shown.hidden_lines })}</p>}
              </div>
            );
            if (prompt.multi_select && option.action !== "terminal") {
              const checked = selected.has(index);
              const number = (
                <span className={cn("prompt-card-number flex-none min-w-[var(--space-5)] text-center", checked && "is-selected", kbdClasses(cn("[&.prompt-card-number]:text-2xs [&.is-selected]:bg-accent-tint [&.is-selected]:text-accent", !held && "group-hover:bg-accent-tint group-hover:text-accent")))}>
                  <span aria-hidden="true">{index + 1}</span><span className="visually-hidden">{index + 1}.</span>
                </span>
              );
              return (
                <Fragment key={index}>
                  <label
                    className={cn(
                      PROMPT_OPTION_BASE,
                      dividerClass,
                      hasDesc && "has-description [@media(pointer:coarse)]:py-[var(--space-1)]",
                      checked
                        ? "is-checked bg-accent-tint border-t-accent [box-shadow:inset_0_0_0_var(--hairline)_var(--accent)]"
                        : "bg-transparent border-t-border-hairline",
                      held ? "text-text-dim cursor-default" : cn("text-text-strong cursor-pointer", !checked && "hover-fine:hover:bg-hover"),
                    )}
                    title={watchReason}
                  >
                    <input
                      type="checkbox"
                      className="flex-none self-start w-[var(--icon-size-md)] h-[var(--icon-size-md)] mt-[calc((var(--fs-sm)*var(--lh-base)-var(--icon-size-md))/2)] mr-0 mb-0 ml-0 [cursor:inherit]"
                      checked={checked}
                      disabled={held}
                      aria-describedby={describedBy(scopeId, watchDescribed)}
                      onChange={() => toggle(index)}
                    />
                    {number} {content}
                  </label>
                  {scopeText}
                  {preview}
                </Fragment>
              );
            }
            const isTyped = typedAnswer?.option_index === index;
            const isSelected = prompt.default_option_index === index;
            const isHighlighted = isTyped || isSelected;
            const number = (
              <span className={cn("prompt-card-number flex-none min-w-[var(--space-5)] text-center", isHighlighted && "is-selected", kbdClasses(cn("[&.prompt-card-number]:text-2xs [&.is-selected]:bg-accent-tint [&.is-selected]:text-accent", !held && "group-hover:bg-accent-tint group-hover:text-accent")))}>
                <span aria-hidden="true">{index + 1}</span><span className="visually-hidden">{index + 1}.</span>
              </span>
            );
            return (
              <Fragment key={index}>
                <button
                  type="button"
                  className={cn(
                    PROMPT_OPTION_BASE,
                    dividerClass,
                    hasDesc && "has-description [@media(pointer:coarse)]:py-[var(--space-1)]",
                    isTyped && "is-typed",
                    isSelected && "is-selected",
                    isHighlighted
                      ? "bg-accent-tint border-t-accent [box-shadow:inset_0_0_0_var(--hairline)_var(--accent)]"
                      : "bg-transparent border-t-border-hairline",
                    held ? "text-text-dim cursor-default" : cn("text-text-strong cursor-pointer", !isHighlighted && "hover-fine:hover:bg-hover"),
                  )}
                  disabled={held}
                  aria-describedby={describedBy(scopeId, watchDescribed)}
                  title={watchReason}
                  onClick={(event) => void answer({ option_index: index }, event)}
                >
                  {number} {content}
                </button>
                {scopeText}
                {preview}
              </Fragment>
            );
          })}
        </div>
      )}
      {prompt.multi_select && (
        <button type="button" className={cn("btn", selected.size > 0 && "btn-primary", "prompt-card-submit flex-none self-start mx-[var(--space-2)]")} disabled={held || (selected.size === 0 && !prompt.optional && !(sendsChecksWithText(prompt) && custom.trim()))} aria-describedby={watchDescribed} title={watchReason} onClick={(event) => void answer({ option_indices: [...selected].sort((a, b) => a - b) }, event)}>
          {selected.size > 0 ? t("Submit ({n})", { n: selected.size }) : t("Submit")}
        </button>
      )}
      {prompt.custom_option_index !== null && (
        <div className="prompt-card-custom flex-none flex flex-col gap-[var(--space-1)] px-[var(--space-2)]">
          {hasChoices && <span className="prompt-card-custom-label text-text-dim text-meta" id={customLabelId}>{sendsChecksWithText(prompt) ? t("Custom answer") : t("Or type your own answer")}</span>}
          <div className="prompt-card-custom-row flex items-start gap-[var(--space-2)]">
            {(() => {
              const shared = {
                className: "input flex-auto min-w-0 h-auto border-border-input focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
                value: custom, disabled: held, title: watchReason, "aria-describedby": watchDescribed,
                placeholder: prompt.options[prompt.custom_option_index] !== undefined ? words.label(prompt.custom_option_index) : t("Type an answer"),
                "aria-label": hasChoices ? undefined : t("Custom answer"), "aria-labelledby": hasChoices ? customLabelId : undefined,
                onChange: (event: { currentTarget: { value: string } }) => {
                  const next = event.currentTarget.value;
                  setCustom(next);
                  onTextChange?.(next);
                  dropRetry();
                },
              };
              // an IME's Enter commits the candidate; WebKit can send it after compositionend, as key code 229
              const committed = (event: KeyboardEvent<HTMLElement>) => event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229;
              // Codex's queued question takes an answer of several lines; Shift+Enter (or a paste) keeps a line
              // break there, Enter alone sends. Every other card keeps its one line. Its first line stands centred in a field as
              // tall as the button beside it (the row aligns their tops), further lines growing below
              return multilineAnswer
                ? <textarea {...shared} rows={Math.min(6, Math.max(1, custom.split("\n").length))} className={cn(shared.className, "resize-none min-h-[var(--control-h)] py-[max(0px,calc((var(--control-h)-1lh)/2-var(--hairline)))]")} onKeyDown={(event) => {
                  if (!committed(event) || event.shiftKey) return;
                  event.preventDefault();
                  if (custom.trim().length > 0) void answer({ custom_text: custom.trim() });
                }} />
                : <input {...shared} onKeyDown={(event) => {
                  if (committed(event) && custom.trim().length > 0) void answer({ custom_text: custom.trim() });
                }} />;
            })()}
            <button type="button" className={cn("btn [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)]", custom.trim().length > 0 && "btn-primary")} disabled={held || custom.trim().length === 0} aria-describedby={watchDescribed} title={watchReason} onClick={(event) => void answer({ custom_text: custom.trim() }, event)}>
              <Send aria-hidden="true" /> {t("Send")}
            </button>
          </div>
        </div>
      )}
      {prompt.optional && !prompt.multi_select && (
        <button type="button" className="btn prompt-card-skip flex-none mx-[var(--space-2)]" disabled={held} aria-describedby={watchDescribed} title={watchReason} onClick={(event) => void answer({ custom_text: "" }, event)}>
          {t("Skip question")}
        </button>
      )}
      {typedAnswer?.option_index !== undefined && (
        <div className="prompt-card-confirm flex-none sticky bottom-[var(--space-3)] z-[1] flex flex-wrap items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] border border-accent rounded-xl bg-surface-frame-panel text-text-strong text-sm shadow-[0_var(--space-3)_0_var(--surface-well),0_calc(-1*var(--space-2))_var(--space-2)_var(--surface-well)]" role="alert" ref={confirmRef}>
          <span className="prompt-card-confirm-text flex-[1_1_12em] min-w-0 max-h-[2lh] overflow-y-auto overscroll-contain leading-[var(--lh-base)] [overflow-wrap:anywhere]">{t("Send {answer}?", { answer: `${typedAnswer.option_index + 1}. ${words.label(typedAnswer.option_index)}` })}</span>
          <span className="prompt-card-confirm-actions flex-none flex gap-[var(--space-2)] ml-auto">
            <button type="button" className="btn btn-primary" disabled={held} aria-describedby={watchDescribed} title={watchReason} onClick={(event) => void answer(typedAnswer, event).then((current) => { if (current) onTypedAnswerDone?.(); })}>{t("Confirm")}</button>
            <button type="button" className="btn" disabled={pending} onClick={() => onTypedAnswerDone?.()}>{t("Cancel")}</button>
          </span>
        </div>
      )}
      {error !== null && (
        <div className="prompt-card-error flex-none m-0 px-[var(--space-2)] flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] text-status-blocked text-meta leading-[var(--lh-base)]" role="alert">
          <span className="prompt-card-error-text flex-[1_1_12rem] min-w-0 [overflow-wrap:anywhere]">{error.message}{error.detail !== null && <><br /><code>{error.detail}</code></>}</span>
          {error.retry !== undefined && (
            <button type="button" className="btn prompt-card-retry flex-none ms-auto text-xs" disabled={held} aria-describedby={watchDescribed} title={watchReason} onClick={(event) => void answer(error.retry!, event)}>{t("Retry")}</button>
          )}
        </div>
      )}
    </section>
  );
}
