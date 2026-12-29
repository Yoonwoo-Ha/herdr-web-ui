import { APP } from "./way.ts";

/** So near to the left side of a screen a finger may mean the browser's own way back. */
export const EDGE = 30;
/** So far a finger goes before it is a stroke, and one from the middle of the screen before it brings the list out for good. */
const SLOP = 10, BRINGS = 56;
/** Chrome on a phone tells of a finger only once it went about 8 pixels, fewer on a page made larger, and takes one that is not stopped there for its own. So the first move counts from here on. */
const FIRST = 4;
/** A finger that rested so long before it went marks something, or has a menu. */
const RESTS_MS = 400;
/** So fast it throws the list, in pixels for each ms, by what it did in the last of these ms. One that stood still so long throws nothing. */
const THROWS = 0.35, LAST_MS = 100;
/** Then the list goes on about as fast as the finger went, but never slower than so many pixels for each ms, and within these times. */
const SLOWEST = 1.1, LEAST_MS = 90, MOST_MS = 240, SLOWS_DOWN = "cubic-bezier(.22,1,.36,1)";
/** Safari and the apps of its home screen go back with a finger from the side unless the page stops the move with preventDefault(). */
export const GOES_BACK = "ongesturestart" in window && !APP;

/** The list and what darkens the screen under it. */
export interface Drawn { list: HTMLElement | null; shade: HTMLElement | null }

const isOn = (from: Element, { list, shade }: Drawn): boolean => from === shade || !!list?.contains(from);

/** Whether a stroke from there is for something else: what lies over the screen or the list, a field, a line that is moved, or what was scrolled sideways and goes back with it. A terminal takes every finger, and has no use for this one. */
function isTaken(from: Element, x: number, parts: Drawn): boolean {
  if (from.closest("input, textarea, select, [contenteditable], [role=separator]")) return true;
  if (isOn(from, parts)) return false;
  if ((x < EDGE && GOES_BACK) || from.closest("[role=dialog], [role=alertdialog]") || !from.closest("#root")) return true;
  for (let at: Element | null = from; at; at = at.parentElement) if ((at.scrollLeft > 0 && at.scrollWidth > at.clientWidth) || (/^(?:none|pan-x)$/.test(getComputedStyle(at).touchAction) && !at.matches(".pane-terminal"))) return true;
  return false;
}

/** So much of the list is in sight, in pixels. */
const inSight = ({ list }: Drawn): number => Math.max(0, list?.getBoundingClientRect().right ?? 0);

function place({ list, shade }: Drawn, shown: number): void {
  if (!list || !shade) return;
  list.style.transition = shade.style.transition = "none";
  list.style.transform = `translateX(min(0px, calc(-100% + ${shown}px)))`;
  shade.style.opacity = String(Math.min(1, shown / (list.offsetWidth || Infinity)));
}

/** The list goes on from where a finger left it: out, or back to its side until it is gone. Says false where it was not drawn yet. */
function letGo(drawn: Drawn, out: boolean, speed: number): boolean {
  const { list, shade } = drawn;
  if (!list?.offsetWidth || !shade) { clear(drawn); return false; }
  const shown = inSight(drawn), ms = Math.min(MOST_MS, Math.max(LEAST_MS, (out ? list.offsetWidth - shown : shown) / Math.max(SLOWEST, 1.15 * Math.abs(speed))));
  list.style.transition = shade.style.transition = `transform ${ms}ms ${SLOWS_DOWN}, opacity ${ms}ms ${SLOWS_DOWN}`;
  list.style.transform = out ? "" : "translateX(-100%)";
  shade.style.opacity = out ? "" : "0";
  // now it is on its way, and what comes after it goes as the list does by itself
  list.getBoundingClientRect();
  list.style.transition = shade.style.transition = "";
  return true;
}

/** Nothing is left of a finger. */
export function clear({ list, shade }: Drawn): void {
  if (!list || !shade) return;
  list.style.transition = shade.style.transition = list.style.transform = shade.style.opacity = "";
}

/**
 * The list is under a finger from where it began to move until it is lifted, and then goes the way the finger did: one
 * that goes to the right over the screen draws it out, one to the left puts it back, and one that comes down while it
 * is on its way holds it there. `isOpen` says null where it has to stay; `holds`: it is to be there; `done`: it is to
 * stay, or not. What is given back says whether a finger has it, and with `end` lets nobody have it any more.
 */
export function underFinger(drawn: () => Drawn, isOpen: () => boolean | null, holds: () => void, done: (out: boolean) => void): { held: () => boolean; end: () => void } {
  const over = new AbortController();
  /** `says`: what the last finger did, until it is told. */
  let held = false, ends = (): void => {}, says: { out: boolean } | null = null;
  const say = (): void => { const now = says; says = null; if (now && !over.signal.aborted) done(now.out); };
  document.addEventListener("touchstart", (down) => {
    ends();
    const target = down.target as Element, finger = down.touches[0]!, parts = drawn(), open = says?.out ?? isOpen(), shown = inSight(parts);
    if (down.touches.length > 1 || open === null || isTaken(target, finger.clientX, parts)) return say();
    const { clientX: from, clientY, identifier } = finger, stroke = new AbortController(), steps = [{ x: from, at: down.timeStamp }], side = from < EDGE;
    /** From there on the list goes with the finger. */
    let begins = 0, moves = 0, taken = false, told: Event | undefined;
    const caught = shown > 0 && parts.list!.getAnimations().length > 0;
    const lift = (out: boolean, speed = 0): void => {
      stroke.abort();
      ends = () => {};
      held = false;
      if (!taken && !caught) return;
      const goes = letGo(drawn(), out, speed), mine = says = { out };
      // a tap goes on to what is under it, and that may lead elsewhere; and a list that was not there yet does not come only to go
      if (!taken || !goes) return say();
      // first it is on its way: on a slow phone it would stand still while the screen is worked out
      requestAnimationFrame(() => setTimeout(() => { if (says === mine) say(); }));
    };
    ends = () => lift(open);
    // this finger says now what becomes of it
    if (caught) { held = true; says = null; place(parts, shown); if (!open) holds(); } else say();
    // what the finger is on hears of it to the end, also when it is drawn anew meanwhile and stands in no page
    const hears = (type: string, act: (event: TouchEvent) => void): void => target.addEventListener(type, (event) => act(event as TouchEvent), { capture: true, passive: false, signal: stroke.signal });
    hears("touchmove", (move) => {
      const now = [...move.touches].find((one) => one.identifier === identifier);
      if (!now || move.touches.length > 1) return lift(open);
      const across = now.clientX - from, along = Math.abs(now.clientY - clientY);
      if (!taken) {
        if (Math.hypot(across, along) < (moves++ ? SLOP : FIRST)) return;
        // flat from its beginning, and more so in the middle of a screen, where much else is meant with it. What the browser scrolls already is its own
        const flat = shown > 0 ? Math.abs(across) > along && (caught || across < 0) : across >= along * (side ? 1 : 2);
        if (!flat || !move.cancelable || (!caught && (move.timeStamp - down.timeStamp > RESTS_MS || document.getSelection()?.isCollapsed === false))) return lift(open);
        taken = held = true;
        if (!shown) { holds(); if (!side) begins = across; }
        // it is no longer theirs who have begun something with it
        target.dispatchEvent(told = Object.assign(new Event("touchcancel", { bubbles: true }), { touches: [], targetTouches: [], changedTouches: [now] }));
      }
      move.preventDefault();
      move.stopPropagation();
      steps.push({ x: now.clientX, at: move.timeStamp });
      place(drawn(), Math.max(0, shown + across - begins));
    });
    hears("touchend", (up) => {
      // on a list on its way back nobody pressed what is under the finger, but in the head over it they did
      if (taken || (caught && !open && isOn(target, parts))) { up.preventDefault(); up.stopPropagation(); }
      if (!taken) return lift(open);
      const last = steps.at(-1)!, first = steps.findLast(({ at }) => last.at - at >= LAST_MS) ?? steps[0]!, speed = up.timeStamp - last.at > LAST_MS ? 0 : (last.x - first.x) / Math.max(1, last.at - first.at), now = drawn();
      lift(Math.abs(speed) > THROWS ? speed > 0 : (!shown && !side && last.x - from >= BRINGS) || inSight(now) > (now.list?.offsetWidth || Infinity) / 2, speed);
    });
    // as when Android takes the finger for its own way back
    hears("touchcancel", (event) => { if (event !== told) lift(open); });
  }, { passive: true, capture: true, signal: over.signal });
  // Safari lets nobody keep it from scrolling who listens only once the finger is down (WebKit bug 185656)
  document.addEventListener("touchmove", () => {}, { passive: false, signal: over.signal });
  return { held: () => held, end: () => { over.abort(); ends(); } };
}
