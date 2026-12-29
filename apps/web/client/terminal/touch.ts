import { type Cell, createTouchFling, createTouchWheelPacer, createVelocityTracker, edgeScrollDelta, extendTouchRange, finalStep, FLING_SLOP_PX, type Range, type TerminalView, TOUCH_GLIDE_STEP_INTERVAL_MS, wheelSteps } from "../../../../packages/terminal/index.ts";
import { asksMenu } from "../keys.ts";
import { hushKeyboard } from "./keyboard.ts";
import { SIZES } from "./settings.ts";

/** A finger held so long marks. */
const HOLD_MS = 450;
/** So soon after the first, and so near to it, a second tap makes two of one. */
const TWICE_MS = 300, TWICE_PX = 24;
/** How often the old lines move while a mark is held at the edge. */
const EDGE_MS = 60;

export interface TouchDoes {
  size: () => number;
  /** two fingers make the letters larger or smaller; `done` when they are lifted, and else it may go back to what it was */
  resize: (size: number, done: boolean) => void;
  /** a finger marks, or has let go of what is marked */
  marks: (active: boolean) => void;
  /** whether the tap was for this alone, and no click for the program */
  tapped: () => boolean;
  /** two taps, one right after the other; null: those are two like any others */
  twice: (() => void) | null;
}

interface At { clientX: number; clientY: number }
interface Tap extends At { time: number }

/** One finger: where it was put down and is now, and what it does. `caught`: it stopped a glide, and is no tap. `into`: what a swipe goes to there now. `before`: the tap right before it. */
interface Stroke { id: number; since: number; x: number; y: number; at: At; into: string; way: "none" | "down" | "across" | "native"; hold?: ReturnType<typeof setTimeout>; caught: boolean; before: Tap | null; grabbed?: { anchor: Cell; off: At } }

/**
 * Fingers on a terminal: a swipe moves the old lines and what does not fit, one held marks words, two change the size.
 * None of them raises the keyboard; a tap is left to the browser, which makes a click of it.
 */
export function attachTouch(box: HTMLElement, view: TerminalView, does: TouchDoes) {
  const speed = createVelocityTracker(), fling = createTouchFling(), pacer = createTouchWheelPacer();
  let stroke: Stroke | null = null;
  /** The last thing fingers did, where that was a tap. */
  let tap: Tap | null = null;
  let pinch: { ids: [number, number]; apart: number; size: number; now: number } | null = null;
  /** what a swipe is ahead of the last step of the wheel */
  let rest = 0;
  let marked: Range | null = null, ended: number | null = null;
  /** `off`: how far the finger is from the letter it moves the mark by. `goes`: it has moved since, and may take the old lines along at an edge. */
  let mark: { anchor: Range | Cell; at: At; off: At; goes: boolean; edge?: ReturnType<typeof setTimeout> | undefined } | null = null;

  const turn = (steps: number, at: At): void => {
    const into = view.swipesIn;
    pacer.push(steps, { emit: (step) => view.wheel(step, at), allowed: () => view.swipesIn === into });
  };
  /** Moves what is under the finger by so many pixels, down when positive; false when nothing can. */
  const move = (down: number, at: At): boolean => {
    if (view.pan(0, -down)) return true;
    if (view.swipes === "here") return view.scroll(-down);
    if (view.swipes !== "wheel") return false;
    const turned = wheelSteps(rest - down, view.wheelStep);
    rest = turned.rest;
    turn(turned.steps, at);
    return true;
  };
  const stop = (): void => { fling.cancel(); pacer.cancel(); };

  // ── Marking ──
  /** Where that place is now: as the oldest lines go, all rows go up, and what is marked with them. What was in one of those begins with the first that is left. */
  const now = <T extends Range | Cell>(place: T): T => {
    const by = ended === null ? 0 : (view.markEnds ?? ended) - ended, up = (cell: Cell): Cell => cell.row + by < 0 ? { row: 0, col: 0 } : { ...cell, row: cell.row + by };
    return ("row" in place ? up(place) : { start: up(place.start), end: up(place.end) }) as T;
  };
  const follow = (): void => {
    if (!mark) return;
    const { at: { clientX, clientY }, off } = mark;
    mark.anchor = now(mark.anchor);
    view.mark(marked = extendTouchRange(mark.anchor, view.cellAt({ clientX: clientX - off.clientX, clientY: clientY - off.clientY })));
    ended = view.markEnds;
    if (beyond() === 0) {
      clearTimeout(mark.edge);
      mark.edge = undefined;
    } else mark.edge ??= setTimeout(() => {
      if (!mark) return;
      mark.edge = undefined;
      const by = beyond();
      if (!view.pan(0, by) && (view.swipes === "browser" || view.swipes === "here")) view.scroll(by);
      follow();
    }, EDGE_MS);
  };
  /** How far the old lines are to move, as the finger is at an edge. */
  const beyond = (): number => mark?.goes ? edgeScrollDelta(mark.at.clientY, box.getBoundingClientRect(), view.cell[1] / devicePixelRatio) : 0;
  const begin = (anchor: Range | Cell, at: At, off?: At): void => {
    stop();
    mark = { anchor, at, off: off ?? { clientX: 0, clientY: 0 }, goes: off !== undefined };
    does.marks(true);
    follow();
  };
  const letGo = (): void => {
    clearTimeout(mark?.edge);
    mark = null;
    does.marks(false);
  };
  /** The nearer end of what is marked, as both lie over each other where that is one letter: the other end stays, wherever this one goes, and this one goes as far as the finger does. */
  const handle = ({ clientX, clientY }: At): Stroke["grabbed"] => {
    const ends = view.handles(box), { left, top } = box.getBoundingClientRect();
    if (!marked || !ends) return undefined;
    const far = ({ x, y }: { x: number; y: number }): number => Math.hypot(clientX - left - x, clientY - top - y), side = far(ends.start) <= far(ends.end) ? "start" : "end", at = ends[side];
    marked = now(marked);
    ended = view.markEnds;
    return { anchor: side === "start" ? marked.end : marked.start, off: { clientX: clientX - left - at.x + (side === "start" ? -1 : 1), clientY: clientY - top - at.y + at.height / 2 } };
  };

  /** What fingers do ends as if it had not begun: no size is kept, nothing is copied. */
  const cancel = (): void => {
    stop();
    clearTimeout(stroke?.hold);
    stroke = null;
    if (mark) { view.mark(null); letGo(); }
    if (pinch) does.resize(pinch.size, false);
    pinch = null;
  };

  // ── Fingers ──
  const isOurs = (target: EventTarget | null): boolean => target instanceof Element && box.contains(target) && !target.closest("button, a");
  const fingers = ({ touches }: TouchEvent, ids: readonly number[]): Touch[] => ids.flatMap((id) => [...touches].find(({ identifier }) => identifier === id) ?? []);
  const apart = ([a, b]: readonly Touch[]): number => Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY);
  /** The browser makes no click of this. */
  const take = (event: TouchEvent): void => {
    if (!event.cancelable) return;
    if (event.type === "touchend") hushKeyboard()?.();
    event.preventDefault();
  };

  const start = (event: TouchEvent): void => {
    const target = event.target as Element, { touches } = event;
    if (!isOurs(target)) return;
    // a finger put down stops what glides, and does nothing more. Said at once: Android brings the keyboard back when it is said at the end
    const caught = fling.active, before = tap;
    tap = null;
    if (caught) take(event);
    cancel();
    followOn(target);
    // with one on the keys nothing moves here
    if (touches.length > 2 || ![...touches].every((touch) => followed.has(touch.target))) return;
    const [touch, second] = touches;
    if (second) {
      pinch = { ids: [touch!.identifier, second.identifier], apart: apart([touch!, second]) || 1, size: does.size(), now: does.size() };
      return take(event);
    }
    const { clientX, clientY, identifier: id } = touch!, at = { clientX, clientY };
    speed.reset();
    speed.add(event.timeStamp, 0);
    rest = 0;
    stroke = { id, since: event.timeStamp, x: clientX, y: clientY, at, into: view.swipesIn, way: "none", caught, before };
    if (target.closest("[data-mark]")) {
      take(event);
      const grabbed = handle(at);
      if (grabbed) stroke.grabbed = grabbed;
      else stroke = null;
      return;
    }
    // folded lines are plain text, which the browser marks by itself
    if (target.closest(".terminal-fold")) return;
    stroke.hold = setTimeout(() => {
      navigator.vibrate?.(8);
      ended = null;
      begin(view.word(view.cellAt(at)), at);
    }, HOLD_MS);
  };

  const moved = (event: TouchEvent): void => {
    if (pinch) {
      take(event);
      const both = fingers(event, pinch.ids);
      if (both.length < 2) return;
      const size = Math.min(SIZES.most, Math.max(SIZES.least, Math.round(pinch.size * apart(both) / pinch.apart)));
      if (size !== pinch.now) does.resize(pinch.now = size, false);
      return;
    }
    const [touch] = stroke ? fingers(event, [stroke.id]) : [];
    if (!stroke || !touch) return;
    const { clientX, clientY } = touch, across = clientX - stroke.x, down = clientY - stroke.y, at = { clientX, clientY }, before = stroke.at;
    if (!mark && stroke.way === "none") {
      if (Math.hypot(across, down) < FLING_SLOP_PX) return;
      clearTimeout(stroke.hold);
      const upright = Math.abs(down) >= Math.abs(across), table = (event.target as Element).closest(".terminal-fold-table");
      if (stroke.grabbed) begin(stroke.grabbed.anchor, at, stroke.grabbed.off);
      // what the browser scrolls by itself it also throws; a text it marks is its own too
      else stroke.way = (upright ? view.swipes === "browser" : table) || !document.getSelection()?.isCollapsed ? "native" : upright ? "down" : "across";
    }
    if (stroke.way === "native") return;
    take(event);
    stroke.at = at;
    if (mark) {
      mark.at = at;
      mark.goes ||= Math.hypot(across, down) >= FLING_SLOP_PX;
      return follow();
    }
    if (stroke.way === "across") { view.pan(before.clientX - clientX, 0); return; }
    // what was swiped in one program is not for the next one
    if (stroke.into !== view.swipesIn) {
      stroke.into = view.swipesIn;
      rest = 0;
      pacer.cancel();
      speed.reset();
      return;
    }
    speed.add(event.timeStamp, down);
    move(clientY - before.clientY, at);
  };

  const lifted = (event: TouchEvent): void => {
    const gone = (id: number): boolean => fingers(event, [id]).length === 0;
    if (event.type === "touchcancel") cancel();
    if (pinch?.ids.some(gone)) {
      take(event);
      // the size as it was is nobody's choice
      if (pinch.now !== pinch.size) does.resize(pinch.now, true);
      pinch = null;
    }
    if (stroke && gone(stroke.id)) {
      const { since, way, at, hold, caught, before, grabbed, into } = stroke, time = event.timeStamp;
      clearTimeout(hold);
      stroke = null;
      if (mark) { take(event); letGo(); }
      else if (way === "none" && !caught && !grabbed) {
        if (does.twice && before && time - before.time <= TWICE_MS && Math.hypot(at.clientX - before.clientX, at.clientY - before.clientY) <= TWICE_PX) {
          take(event);
          does.twice();
        } else {
          if (time - since <= TWICE_MS) tap = { ...at, time };
          if (does.tapped()) take(event);
        }
      }
      else if (way === "down" && view.swipesIn === into) throwOn(speed.release(event.timeStamp), at);
    }
    if (![...event.touches].some(({ target }) => followed.has(target))) followOn(null);
  };
  const throwOn = (velocity: number, at: At): void => {
    const into = view.swipesIn;
    let glided = false;
    fling.start(velocity, (pixels) => {
      glided ||= pixels !== 0;
      // thrown in one program, it does not go on in the next one
      return view.swipesIn === into && move(pixels, at);
    }, () => {
      // what is left of a step is rounded, but no single line comes late after a glide of them
      if (view.swipes === "wheel" && view.swipesIn === into && !(glided && view.oneRow)) turn(finalStep(rest, view.wheelStep), at);
    }, view.swipes === "wheel" && view.oneRow ? view.wheelStep / TOUCH_GLIDE_STEP_INTERVAL_MS : undefined);
  };

  /** What fingers were put down on. It is told of them as long as they are there, also when it is drawn anew under them and the box hears no more of it. */
  const followed = new Set<EventTarget>();
  const alone = (listener: (event: TouchEvent) => void) => (event: Event): void => { if (!box.contains(event.currentTarget as Node)) listener(event as TouchEvent); };
  const onItself = [["touchmove", alone(moved)], ["touchend", alone(lifted)], ["touchcancel", alone(lifted)]] as const;
  /** null: no finger is there any more. */
  function followOn(target: Element | null): void {
    if (target && followed.has(target)) return;
    for (const [type, listener] of onItself) {
      if (target) target.addEventListener(type, listener, { passive: false });
      else for (const one of followed) one.removeEventListener(type, listener);
    }
    if (target) followed.add(target);
    else followed.clear();
  }

  const over = new AbortController(), { signal } = over;
  for (const [type, listener] of [["touchstart", start], ["touchmove", moved], ["touchend", lifted], ["touchcancel", lifted]] as const) box.addEventListener(type, listener, { passive: false, signal });
  // the browser moves a tap to the nearest thing one can type in, which stands on the cursor: for a finger it is not there (terminal.css), and that before it comes down. Only a mouse needs it, to paste there: until its menu has opened, or its middle button has pasted
  const forFinger = (is = true): void => void box.toggleAttribute("data-finger", is);
  forFinger();
  box.addEventListener("pointerdown", ({ pointerType, button, ctrlKey }) => forFinger(pointerType !== "mouse" || !(button === 1 || asksMenu({ button, ctrlKey }))), { capture: true, signal });
  // the menu of a pane (asked.tsx) lets nothing below the window hear of it
  window.addEventListener("contextmenu", () => void setTimeout(forFinger), { capture: true, signal });
  window.addEventListener("auxclick", ({ button }) => { if (button === 1) setTimeout(forFinger); }, { capture: true, signal });
  // one beside the box ends what one in it does
  document.addEventListener("touchstart", ({ target }) => { if (!isOurs(target)) cancel(); }, { capture: true, passive: true, signal });
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancel(); }, { signal });
  // Android has a menu for a finger that is held, for which the engine would take what stands in its field; and Safari enlarges the page
  box.addEventListener("contextmenu", (event) => {
    if (!stroke) return;
    event.stopPropagation();
    if (!(event.target as Element).closest(".terminal-fold")) event.preventDefault();
  }, { capture: true, signal });
  for (const type of ["gesturestart", "gesturechange"]) box.addEventListener(type, (event) => event.preventDefault(), { passive: false, signal });
  return {
    /** Nothing glides on. */
    stop,
    /** Another screen is there, with other lines where the finger marked. */
    replaced: (): void => {
      marked = null;
      if (!mark && !stroke?.grabbed) return;
      view.mark(null);
      if (mark) letGo();
      if (stroke) { stroke.way = "native"; delete stroke.grabbed; }
    },
    detach: (): void => {
      cancel();
      followOn(null);
      fling.dispose();
      pacer.dispose();
      over.abort();
    },
  };
}
