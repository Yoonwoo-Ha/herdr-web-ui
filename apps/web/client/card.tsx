import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { inOwn } from "../../../packages/wire/ours.ts";
import { isCollie, OWN_CHROME, type Question } from "../../../packages/wire/v1-first.ts";
import { named } from "./own-named.ts";
import { t } from "./card-words.ts";
import type { Sent } from "./outbox.ts";

/** So long a new card takes no tap: nobody has read it, and the thumb may have meant what stood there before. */
export const FRESH_MS = 600;

/** All that is asked, as one text: the same question may be drawn anew with other words, and is then as new as another one. */
export const askedIn = ({ id, text, about, options, given, screen, anew }: Question): string => JSON.stringify([id, text, about, options, given, screen?.id, anew]);

/** What a question asks: in the words of its agent, but where those are Ovis's own. */
export const wordsOf = ({ text, sends, away, tool, browser, about, ours }: Question): string => sends ? t.sendsAll : away ? t.away : tool ? named(browser, () => tool === OWN_CHROME && about === null ? t.seesTabs : t.mayI[tool] ?? t.mayUse(tool)) : inOwn(t.ours, ours, "text", text);
/** And what it is about, what an answer to it is called and what stands under that, likewise. */
export const aboutOf = ({ about, ours }: Question): string | null => about === null ? null : inOwn(t.ours, ours, "about", about);
export const labelOf = ({ away, tool, ours }: Question, { id, label }: Question["options"][number]): string => away ? t.bringBack : !tool ? inOwn(t.ours, ours, "label", label) : id === "yes" ? t.yes : id === "no" ? t.no : tool === OWN_CHROME && id === "always" ? t.always : label;
export const detailOf = ({ ours }: Question, { detail }: Question["options"][number]): string | null => detail === null ? null : inOwn(t.ours, ours, "detail", detail);

/** When the press that is under way began, on the clock of the events: on a slow device its handler runs much later. A held Enter presses again and again, and none of those is one. */
let pressed: number | undefined;
/** With what. A pen is a finger here: the keyboard of a phone comes up for both. */
type Hand = "key" | "mouse" | "finger";
let hand: Hand | undefined;
/** It may be meant for what stood there before: one of a finger or a pen, or one of a mouse where the last one was. */
let isHasty = false;
/** It is the second of two at one spot; a finger does not come down on the very same one. */
let isSecond = false;
/** Where the last one began, and which pointer presses. */
let last: { x: number; y: number } | undefined, holds: number | undefined;
/** However much later: a slow device shows late what the first one opened, and somebody clicks again before that. */
const isAgain = ({ x, y }: { x: number; y: number }, near = 8): boolean => last !== undefined && Math.hypot(x - last.x, y - last.y) < near;
/** A lost press had no `pointerdown`: give it the time it began, and where (`lost-press.ts`). */
export const beganAt = (time: number, at: { x: number; y: number }): void => { pressed = time; hand = "mouse"; isHasty = isSecond = isAgain(at); last = at; holds = undefined; };
const presses = ({ key }: KeyboardEvent): boolean => key === "Enter" || key === " ";
document.addEventListener("pointerdown", ({ timeStamp, pointerType, pointerId, button, clientX: x, clientY: y }) => {
  pressed = timeStamp;
  hand = pointerType === "mouse" ? "mouse" : "finger";
  isSecond = isAgain({ x, y }, pointerType === "mouse" ? 8 : 24);
  isHasty = pointerType !== "mouse" || isSecond;
  holds = pointerId;
  if (button === 0) last = { x, y };
}, true);
// one that ends without a click, as after a long touch, is over too, once its click would have come
document.addEventListener("pointerup", ({ pointerId }) => { const over = pressed; if (pointerId === holds) setTimeout(() => { if (pressed === over) pressed = undefined; }, 1_000); }, true);
document.addEventListener("keydown", (event) => { if (!presses(event)) return; isHasty = isSecond = false; hand = "key"; pressed = !event.repeat ? event.timeStamp : event.key === "Enter" ? -Infinity : pressed; }, true);
// it is over once everybody has heard of its end, by when the next one may have begun
for (const end of ["click", "keyup", "pointercancel"] as const) document.addEventListener(end, (event) => { if (event instanceof KeyboardEvent && !presses(event) || event.type === "pointercancel" && "pointerId" in event && event.pointerId !== holds) return; const over = pressed; setTimeout(() => { if (pressed === over) pressed = undefined; }); }, true);

/** Whether the press that is under way may be meant for what stood there before. What clicks without a press, as a voice does, never is, nor a key or a single click of a mouse. */
export const pressesHastily = (): boolean => pressed !== undefined && isHasty;
/** Whether it is the second of two at one spot. */
export const pressesAgain = (): boolean => pressed !== undefined && isSecond;

let answered: { question: string; by: Hand | null } | undefined;
/** The press that is under way answers this question. */
export const answersNow = (question: string): void => { answered = { question, by: pressed === undefined ? null : hand! }; };
/** With what that was answered here: null where nothing says it, as of a voice, and undefined where it was not. */
export const answeredBy = (question: string | undefined): Hand | null | undefined => answered && answered.question === question ? answered.by : undefined;

/**
 * Whether the press that is under way is meant for `what`: that was on the screen, and stood there for a moment, before the
 * finger or the key came down. `anew` lets that moment begin again, as after a press that came too early to a question: so a
 * run of taps never gets through. `least`: so long it has to have stood there. `read` is told once somebody can have read it. Undefined is nothing, and not new where one begins with it.
 */
export function useMeant(what: unknown, read?: () => void): { isMeant: (least?: number) => boolean; anew: () => void } {
  const since = useRef(what === undefined ? -Infinity : Infinity), anew = (): void => { if (since.current < Infinity) since.current = performance.now(); };
  useLayoutEffect(() => {
    if (what === undefined && since.current === -Infinity) return;
    since.current = Infinity;
    // the second frame begins once the first is drawn: a slow device takes long for that, and a hidden page does it not at all
    let timer: ReturnType<typeof setTimeout> | undefined, frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { since.current = performance.now(); timer = setTimeout(() => read?.(), FRESH_MS); });
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [what]);
  return { anew, isMeant: (least = FRESH_MS) => (pressed ?? performance.now()) - since.current >= least };
}

/** The same for a question, whose `content` is shown as `fresh` until it can have been read. */
export function useRead(content: string) {
  const [stands, setStands] = useState({ content }), [read, setRead] = useState<typeof stands>();
  // at once: words that come back are as new as others
  if (stands.content !== content) setStands({ content });
  const fresh = stands.content !== content || read !== stands, { isMeant } = useMeant(stands, () => setRead(stands));
  /** The same words are new again, as where they came to stand under the finger. */
  const anew = (): void => setStands({ content });
  return {
    fresh, anew,
    begins: { onPointerDownCapture: (event: PointerEvent): void => { if (fresh) { event.preventDefault(); anew(); } } },
    isMeant: (): boolean => { const is = isMeant(); if (!is) anew(); return is; },
  };
}

/** What became of an answer, in words; null while there is nothing to say. */
export function saidOf({ state, what, unsure, held, waits, pane }: Sent): string | null {
  const answer = what.kind === "answer";
  switch (state) {
    case "sending": return t.sending;
    case "waiting": return answer ? t.waitsForConnection : unsure ? t.messageUnsure : what.conversation === null ? t.messageWaitsBriefly : t.messageWaits;
    case "expired": return waits ? waits === "before" ? t.messageKeptBefore : t.messageKept : answer ? t.answerExpired : unsure ? t.messageExpiredUnsure : held ? t.messageHeld : t.messageExpired;
    case "gone": return t.answerGone;
    case "refused": return t.answerRefused;
    case "unclear": return isCollie(pane) ? t.unheard : answer ? t.answerUnclear : t.messageUnclear;
    case "missing": return isCollie(pane) ? t.unwritten : t.messageMissing;
    case "delivered": return null;
  }
}
