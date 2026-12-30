import { useSyncExternalStore } from "react";
import { KeyboardControlStore } from "../../../../packages/terminal/index.ts";
import { pageKeyboard } from "../page-height.ts";
import { touch } from "../settings.ts";
import { terminalSettings as settings } from "./settings.ts";

/** Whether the phone's keyboard is up, which it only shows by the room it takes. */
export const keyboard = new KeyboardControlStore();
const OWNER = "terminal";

export const keyboardIsUp = (): boolean => keyboard.view(OWNER).direction === "hide";
export const useKeyboardUp = (): boolean => useSyncExternalStore(keyboard.subscribe, keyboardIsUp);

/** Whether the key bar's button brought it: that counts until it goes, or the focus leaves the terminal's fields. */
let asked = false;
const heard = new Set<() => void>();
const ask = (now: boolean): void => {
  if (asked === now) return;
  asked = now;
  for (const changed of heard) changed();
};
/** The fields of a terminal bring no keyboard for now, as somebody wants it who opens it with the key bar alone. */
export const useKeyboardHeld = (): boolean => useSyncExternalStore((changed) => { heard.add(changed); return () => { heard.delete(changed); }; }, () => touch && settings.keyboardOnRequest && !asked);

const over = pageKeyboard();
/** How much of the window's height the keyboard takes. */
export const keyboardTakes = (): number => over.takes;
let wasUp = false;
const measure = (): void => {
  const { isUp } = over;
  keyboard.measure(isUp);
  // the engine reads it there
  document.documentElement.toggleAttribute("data-keyboard", isUp);
  if (wasUp && !isUp) ask(false);
  wasUp = isUp;
};
if (touch) { over.heard.add(measure); measure(); }
document.addEventListener("focusout", () => setTimeout(() => { if (!document.activeElement?.closest(".terminal")) ask(false); }));

/** Brings the keyboard for `field`, or puts it away from whichever has it, as the button says that was pressed. */
export function toggleKeyboard(field: HTMLElement): void {
  const does = keyboard.press({ refused: false, hideTarget: true, showTarget: true, owner: OWNER }), { activeElement } = document;
  // a field that has the focus already brings no keyboard by getting it again
  if (activeElement instanceof HTMLElement) activeElement.blur();
  ask(does === "show");
  if (does === "show") { field.inputMode = ""; field.focus({ preventScroll: true }); }
  else keyboard.settled("hide", document.activeElement === document.body || document.activeElement === null);
}

/** Android brings the keyboard back for a field that has the focus, with every touch the page takes for itself. Until what this returns is called, the field wants none; null where that is so anyway. */
export function hushKeyboard(): (() => void) | null {
  const field = document.activeElement;
  if (keyboardIsUp() || !(field instanceof HTMLElement) || !field.matches("textarea, input") || field.inputMode === "none") return null;
  const before = field.inputMode;
  field.inputMode = "none";
  return () => void setTimeout(() => { field.inputMode = before; });
}

/** So long after a finger was lifted its click has come, if one does. */
const CLICKED_MS = 300;
let back: (() => void) | null = null, clicked: ReturnType<typeof setTimeout> | undefined;
const pressing = new Set<number>();
/** A tap on a key leaves the keyboard down, also of several fingers one after another. */
export function keepKeyboard(pointer: number): void {
  clearTimeout(clicked);
  back ??= hushKeyboard();
  if (back) pressing.add(pointer);
}
for (const type of ["pointerup", "pointercancel"] as const) window.addEventListener(type, ({ pointerId }) => {
  if (!pressing.delete(pointerId) || pressing.size > 0) return;
  clicked = setTimeout(() => { back?.(); back = null; }, CLICKED_MS);
}, true);
