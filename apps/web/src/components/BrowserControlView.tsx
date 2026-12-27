/**
 * The page an agent drives, in the browser panel's place (lib/useBrowserControl.ts): the newest frame of the headless
 * browser on the PC, who holds the page and what was last done to it. Clicking, scrolling or typing on it makes the
 * page the person's at once: the agent's actions are refused until the person hands it back or leaves it alone.
 *
 * Typing goes through a hidden text field, so committed IME text and pasted text reach the page as the person wrote
 * them, once each. The field and the page keep their keys: the panel's own Escape and Tab handling skip them
 * (`data-remote-keys`).
 *
 * A page may open a window, which stands in front of it until it closes. So what the person does says which of them it is
 * meant for, by the picture that was there to be seen as they did it: a password is not to land in another one.
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject, type WheelEvent } from "react";

import { CONTROL_VIEWPORT, MAX_TYPED_TEXT, NAMED_KEYS, type AnswerDialog, type ControlAction, type ControlState, type PageDialog, type PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";

export interface BrowserControlViewProps {
  state: ControlState;
  /** `seen`: the page or the window that they had before them as they did it, by its `target_id`; none for an answer, which names its dialog. */
  onInput: (input: PersonInput, seen: string | undefined) => void;
  onHandBack: () => void;
}

function said(t: Translate, action: ControlAction): string {
  const target = action.target ?? "";
  switch (action.kind) {
    case "navigate": return t("Opened {address}", { address: target });
    case "read": return t("Read the page");
    case "click": return target === "" ? t("Clicked the page") : t("Clicked “{name}”", { name: target });
    case "type": return action.chars === undefined ? t("Typed into the page") : target === "" ? t("Typed {count} characters", { count: action.chars ?? 0 }) : t("Typed {count} characters into “{name}”", { count: action.chars ?? 0, name: target });
    case "press": return target === "" ? t("Pressed a key") : t("Pressed {key}", { key: target });
    case "scroll": return t("Scrolled the page");
    case "screenshot": return t("Took a screenshot");
    case "close-window": return t("Closed a window of the page");
    case "answer-dialog": return t("Answered a dialog of the page");
    case "take-over": return t("You took over the page");
    case "hand-back": return t("You handed the page back");
    case "hand-over": return t("The agent handed you the page: “{reason}”", { reason: action.reason ?? "" });
  }
}

/**
 * A dialog that the page has open: its words, and whose they are. An answer takes the page over as a click on it does.
 * Whoever was typing into the page by its `typing` answers with the keyboard, and types there again after that.
 */
function PageAsks({ dialog, onAnswer, typing, word }: { dialog: PageDialog; onAnswer: (answer: AnswerDialog) => void; typing: RefObject<HTMLTextAreaElement | null>; /** What an input method writes there. */ word: RefObject<object | null> }) {
  const t = useT(), id = useId(), form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const page = typing.current, asks = form.current;
    // one that still writes there is not cut short, though nothing of its word is there yet
    if (page === null || asks === null || document.activeElement !== page || word.current !== null) return;
    asks.querySelector<HTMLElement>("input, [type=submit]")?.focus({ preventScroll: true });
    return () => { if (asks.contains(document.activeElement)) page.focus({ preventScroll: true }); };
  }, [typing, word]);
  const [text, setText] = useState(dialog.value ?? "");
  const { kind, from } = dialog, prompt = kind === "prompt", leave = kind === "leave";
  const answer = (accept: boolean): void => onAnswer({ kind: "answer-dialog", dialog: dialog.id, accept, ...(accept && prompt ? { text } : {}) });
  return (
    <div className="browser-control-dialog flex-none border-b border-border-hairline bg-elevated px-[var(--space-3)] py-[var(--space-2-5)] text-sm" role="group"
      aria-labelledby={`${id}from`} aria-describedby={`${id}says`} data-kind={kind}>
      <form ref={form} className="flex flex-col gap-[var(--space-2)]" onSubmit={(event) => { event.preventDefault(); answer(true); }}
        // a key that is held down since before the dialog came answers nothing
        onKeyDown={(event) => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}>
        <p id={`${id}from`} className="m-0 truncate text-meta text-text-dim">{from === "" ? t("This page says") : t("{site} says", { site: from })}</p>
        <p id={`${id}says`} role="alert" className="m-0 max-h-[40dvh] overflow-y-auto whitespace-pre-wrap text-text-strong wrap-anywhere">{leave ? t("Leave this page? What you wrote there may be lost.") : dialog.says}</p>
        {prompt && <input className="input" aria-label={t("Your answer")} autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />}
        <div className="flex justify-end gap-[var(--space-2)]">
          {kind !== "alert" && <button type="button" className="btn" onClick={() => answer(false)}>{leave ? t("Stay on the page") : t("Cancel")}</button>}
          <button type="submit" className="btn btn-primary">{leave ? t("Leave the page") : t("OK")}</button>
        </div>
      </form>
    </div>
  );
}

const KEYS: ReadonlySet<string> = new Set(NAMED_KEYS);

export function BrowserControlView({ state, onInput, onHandBack }: BrowserControlViewProps) {
  const t = useT();
  const typing = useRef<HTMLTextAreaElement>(null);
  /** The picture that was drawn last. A page and each window of it have one of their own, which goes with them. */
  const drawn = useRef<HTMLImageElement>(null);
  /** The word that an input method writes, until it is sent, and what they had before them as they began it. */
  const word = useRef<{ seen: string | null; open: boolean } | null>(null);
  const { control, frame } = state;
  if (control === null) return null;
  const front = control.target_id;
  // a page that never showed anything here is taken over by a press all the same
  const seen = (): string | null => (drawn.current === null ? !control.window : drawn.current.isConnected) ? front : null;
  const does = (input: PersonInput, at = seen()): void => { if (at !== null) onInput(input, at); };
  const person = control.holder === "person";
  // a window of the new screens may have given the page another size
  const { width, height } = frame ?? CONTROL_VIEWPORT;
  const at = (event: { clientX: number; clientY: number; currentTarget: Element }): { x: number; y: number } => {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number, size: number): number => Math.min(Math.max(Math.round(value), 0), size - 1);
    return {
      x: clamp((event.clientX - box.left) / box.width * CONTROL_VIEWPORT.width, CONTROL_VIEWPORT.width),
      y: clamp((event.clientY - box.top) / box.height * CONTROL_VIEWPORT.height, CONTROL_VIEWPORT.height),
    };
  };
  // what the field holds is sent and cleared, so it goes once: after compositionend the send waits a task, since WebKit
  // updates the field with an input event after compositionend (as components/TerminalInput.tsx does)
  const sendTyped = (): void => {
    const field = typing.current, at = word.current === null ? seen() : word.current.seen;
    // another word may have been begun while the last one waited here
    if (word.current?.open === false) word.current = null;
    if (field === null || field.value === "") return;
    const text = field.value;
    field.value = "";
    for (let from = 0; from < text.length; from += MAX_TYPED_TEXT) does({ kind: "text", text: text.slice(from, from + MAX_TYPED_TEXT) }, at);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    // a pointer with a keyboard types into the page next; a tap on a phone only clicks, and opens no keyboard
    if (event.pointerType !== "touch") {
      event.preventDefault();
      typing.current?.focus({ preventScroll: true });
    }
    does({ kind: "click", ...at(event) });
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => does({ kind: "scroll", dx: event.deltaX, dy: event.deltaY });
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || !KEYS.has(event.key)) return;
    event.preventDefault();
    sendTyped();
    does({ kind: "press", key: event.key });
  };
  const done = control.last_action === null ? null : said(t, control.last_action);
  return (
    <div className="browser-control flex w-full min-h-0 flex-col self-stretch" data-holder={control.holder}>
      {/* A panel is as narrow as a split or a phone leaves it. The row breaks between its parts, and squeezes none of
          them beside another: what was last done goes under the sentence once less than a short phrase's width is left
          beside it, the button goes under them rather than out of the panel, and the sentence itself breaks only once
          it has a line to itself. */}
      <div className={cn(
        "browser-control-status flex flex-none flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] border-b border-border-hairline px-[var(--space-3)] py-[var(--space-2)] text-sm",
        person ? "bg-elevated" : "bg-status-working-tint",
      )} role="status">
        <span className={cn(
          "browser-control-holder min-w-0 font-medium",
          person
            ? "text-text-strong"
            : "text-status-working before:content-[''] before:inline-block before:w-[var(--dot-size-sm)] before:h-[var(--dot-size-sm)] before:rounded-pill before:bg-status-working before:me-[var(--space-1-5)] before:align-middle",
        )}>
          {person ? t("You have this page. The agent waits.") : t("An agent is using this page")}
        </span>
        {done !== null && <span className="browser-control-action min-w-0 flex-[1_1_8rem] truncate text-text-dim" title={done}>{done}</span>}
        {control.window && <button type="button" className="btn browser-control-window ms-auto min-w-0 max-w-full" onClick={() => onInput({ kind: "close-window" }, front)}><span className="min-w-0 truncate">{t("Close the window")}</span></button>}
        {person && <button type="button" className="btn browser-control-back ms-auto min-w-0 max-w-full" onClick={onHandBack}><span className="min-w-0 truncate">{t("Let the agent continue")}</span></button>}
      </div>
      {control.dialog && <PageAsks key={control.dialog.id} dialog={control.dialog} onAnswer={(answer) => onInput(answer, undefined)} typing={typing} word={word} />}
      <div className="browser-control-page relative w-full flex-none cursor-default overflow-hidden bg-[var(--pdf-page)] focus-within:[outline:var(--ring)]" data-remote-keys=""
        style={{ aspectRatio: `${width} / ${height}` }}
        onPointerDown={onPointerDown} onWheel={onWheel}>
        <textarea ref={typing} className="absolute top-0 left-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0" aria-label={t("The agent's page. Click, scroll or type here to take it over.")}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          onKeyDown={onKeyDown} onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) sendTyped(); }}
          onCompositionStart={() => { word.current = { seen: word.current === null ? seen() : word.current.seen, open: true }; }}
          onCompositionEnd={() => { if (word.current !== null) word.current.open = false; setTimeout(sendTyped); }} />
        {frame === null
          ? <p className="m-0 p-[var(--space-4)] text-sm text-text-dim">{control.window ? t("Loading…") : t("Starting the agent's browser…")}</p>
          : <img key={front} className="block h-full w-full select-none" src={frame.data} alt="" draggable={false} onLoad={(event) => { drawn.current = event.currentTarget; }} />}
      </div>
    </div>
  );
}
