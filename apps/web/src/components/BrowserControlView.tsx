/**
 * The page an agent drives, in the browser panel's place (lib/useBrowserControl.ts): the newest frame of the headless
 * browser on the PC, who holds the page and what was last done to it. Clicking, scrolling or typing on it makes the
 * page the person's at once: the agent's actions are refused until the person hands it back or leaves it alone.
 *
 * Typing goes through a hidden text field, so committed IME text and pasted text reach the page as the person wrote
 * them, once each. The field and the page keep their keys: the panel's own Escape and Tab handling skip them
 * (`data-remote-keys`).
 */
import { useRef, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";

import { CONTROL_VIEWPORT, MAX_TYPED_TEXT, NAMED_KEYS, type ControlAction, type ControlState, type PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";

export interface BrowserControlViewProps {
  state: ControlState;
  onInput: (input: PersonInput) => void;
  onHandBack: () => void;
}

function said(t: Translate, action: ControlAction): string {
  const target = action.target ?? "";
  switch (action.kind) {
    case "navigate": return t("Opened {address}", { address: target });
    case "read": return t("Read the page");
    case "click": return target === "" ? t("Clicked the page") : t("Clicked “{name}”", { name: target });
    case "type": return target === "" ? t("Typed {count} characters", { count: action.chars ?? 0 }) : t("Typed {count} characters into “{name}”", { count: action.chars ?? 0, name: target });
    case "press": return t("Pressed {key}", { key: target });
    case "scroll": return t("Scrolled the page");
    case "screenshot": return t("Took a screenshot");
    case "take-over": return t("You took over the page");
    case "hand-back": return t("You handed the page back");
  }
}

const KEYS: ReadonlySet<string> = new Set(NAMED_KEYS);

export function BrowserControlView({ state, onInput, onHandBack }: BrowserControlViewProps) {
  const t = useT();
  const typing = useRef<HTMLTextAreaElement>(null);
  const { control, frame } = state;
  if (control === null) return null;
  const person = control.holder === "person";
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
    const field = typing.current;
    if (field === null || field.value === "") return;
    const text = field.value;
    field.value = "";
    for (let from = 0; from < text.length; from += MAX_TYPED_TEXT) onInput({ kind: "text", text: text.slice(from, from + MAX_TYPED_TEXT) });
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    // a pointer with a keyboard types into the page next; a tap on a phone only clicks, and opens no keyboard
    if (event.pointerType !== "touch") {
      event.preventDefault();
      typing.current?.focus({ preventScroll: true });
    }
    onInput({ kind: "click", ...at(event) });
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => onInput({ kind: "scroll", dx: event.deltaX, dy: event.deltaY });
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || !KEYS.has(event.key)) return;
    event.preventDefault();
    sendTyped();
    onInput({ kind: "press", key: event.key });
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
        {person && <button type="button" className="btn browser-control-back ms-auto min-w-0 max-w-full" onClick={onHandBack}><span className="min-w-0 truncate">{t("Let the agent continue")}</span></button>}
      </div>
      <div className="browser-control-page relative w-full flex-none cursor-default overflow-hidden bg-[var(--pdf-page)] focus-within:[outline:var(--ring)]" data-remote-keys=""
        style={{ aspectRatio: `${CONTROL_VIEWPORT.width} / ${CONTROL_VIEWPORT.height}` }}
        onPointerDown={onPointerDown} onWheel={onWheel}>
        <textarea ref={typing} className="absolute top-0 left-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0" aria-label={t("The agent's page. Click, scroll or type here to take it over.")}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          onKeyDown={onKeyDown} onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) sendTyped(); }} onCompositionEnd={() => setTimeout(sendTyped)} />
        {frame === null
          ? <p className="m-0 p-[var(--space-4)] text-sm text-text-dim">{t("Starting the agent's browser…")}</p>
          : <img className="block h-full w-full select-none" src={frame.data} alt="" draggable={false} />}
      </div>
    </div>
  );
}
