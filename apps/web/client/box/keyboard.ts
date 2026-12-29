import { type RefObject, useLayoutEffect, useRef } from "react";

/** So long after Tab the keyboard may have gone into the page by that. */
const TAB_MS = 150;
/** Who has just pressed a key here has not pressed in the page since, for a hand takes longer to get there. */
const HAND_MS = 400;
/** So long Firefox may take to say who has the keyboard, where the page is another process's. */
const SAYS_MS = 500;
/** What has the keyboard for so long keeps it. */
const HOLDS_MS = 40;
/** Where somebody types. */
const TYPED = "textarea, input, [contenteditable]";

/**
 * The keyboard goes back to `field`, and stays. Not at once: while the page is just taking it, Chromium and Safari give the
 * field the caret, and the page the letters. And a moment after it was given Firefox may say once more that nobody has it.
 * Who has gone to another window by then, or to anything but the `frame` it is taken from, stays there. Without a `frame`
 * that is gone, so nothing is waited for; and as it goes Chromium says that the window has no keyboard at all.
 */
export function givesBack(field: HTMLElement, frame: HTMLElement | null = null): void {
  const from = performance.now();
  let since = Infinity;
  const gives = (): void => {
    const now = performance.now(), has = document.activeElement;
    // somebody has gone elsewhere, or it holds. Where the page has it once more, by a script or a press, `guards` hears of that anew
    if (!field.isConnected || now - from > SAYS_MS || (has === field && now - since > HOLDS_MS) || (has !== field && has !== document.body && !(has === frame && since === Infinity)) || (frame && !document.hasFocus())) return;
    if (has !== field) {
      since = now;
      window.focus();
      field.focus({ preventScroll: true });
    }
    setTimeout(gives, 4);
  };
  if (frame) setTimeout(gives); else gives();
}

/**
 * A page beside what somebody types can take the keyboard, by a script or as it loads anew, and what they type then goes to
 * the page. With the mouse elsewhere, and no finger that could have been there, nobody has pressed in the page. Otherwise
 * that is `pressed`'s to say. Where nobody has, it `takes` it: from the field that the keyboard is to go back to.
 * In doubt the page has it: honest ones would be many, and those that set out to take letters are few.
 */
export function guards(frame: RefObject<HTMLIFrameElement | null>, { pressed, takes }: { pressed: (answer: (pressed: boolean) => void, at: number, came: number) => void; takes: (field: HTMLElement) => void }, signal: AbortSignal): void {
  let last = document.activeElement, tabbed = -Infinity, over = false, came = -Infinity, away = false, later: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener("pointerover", ({ target }) => { over = target === frame.current; if (over) came = performance.now(); }, { signal });
  document.addEventListener("focusin", ({ target }) => { if (target !== frame.current) last = target as Element; }, { signal });
  // who left the field for nothing types nowhere
  document.addEventListener("focusout", () => { setTimeout(() => { if (document.activeElement === document.body) last = null; }); }, { signal });
  window.addEventListener("keydown", ({ key }) => { if (key === "Tab") tabbed = performance.now(); }, { signal, capture: true });
  window.addEventListener("focus", () => { clearTimeout(later); away = false; }, { signal });
  /** The window lost the keyboard `at` that moment, and `field` had it until then. */
  const left = (field: Element | null, at: number): void => {
    if (signal.aborted) return;
    // the browser's own search has the keyboard, or another window. What the search finds in the page has it next
    if (document.activeElement !== frame.current) { away = true; return; }
    const isIn = (): boolean => !signal.aborted && document.activeElement === frame.current;
    // it is in the page from here on, whatever becomes of the window
    last = null;
    if (away || !(field instanceof HTMLElement) || !field.matches(TYPED) || at - tabbed < TAB_MS) return;
    if (!over && navigator.maxTouchPoints === 0) return takes(field);
    pressed((isPressed) => { if (!isPressed && isIn()) takes(field); }, at, came);
  };
  window.addEventListener("blur", () => {
    const field = last, at = performance.now();
    // Firefox tells of the window first, and only then who has the keyboard in it: until then it is nobody
    const asks = (): void => { if (document.activeElement === document.body && performance.now() - at < SAYS_MS) later = setTimeout(asks, 4); else left(field, at); };
    clearTimeout(later);
    asks();
  }, { signal });
}

/** For the frame of a page that is not ours, whose scripts always run: where it takes the keyboard from who types, that goes back, as often as it does. */
export function useGuarded(): RefObject<HTMLIFrameElement | null> {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const gone = new AbortController(), { signal } = gone;
    let typed = -Infinity;
    // what is dictated comes without a key
    for (const kind of ["keydown", "input"]) window.addEventListener(kind, () => { typed = performance.now(); }, { signal, capture: true });
    // a mouse that came to it after the last key came to press
    guards(frame, { pressed: (answer, at, came) => answer(came > typed || at - typed > HAND_MS), takes: (field) => givesBack(field, frame.current) }, signal);
    return () => gone.abort();
  }, []);
  return frame;
}
