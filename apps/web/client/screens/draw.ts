import { inHand } from "../early.ts";

/** So far a mouse goes before a press becomes a drag, and so near to an end of what scrolls it draws that along. */
const SLOP = 6, EDGE = 28, STEP = 8;

/** Where one of several goes: before another one of them, or behind the `last` that is shown of all. */
export interface There { before: HTMLElement | undefined; last: HTMLElement }
/** `one` goes to the place that `place` names among its `peers`: undefined where it stands there. */
export function goes(one: HTMLElement, peers: readonly HTMLElement[], last: HTMLElement | undefined, place: number, comes = false): There | undefined {
  const from = comes ? NaN : peers.indexOf(one);
  return !last || from < 0 || place < 0 || place > peers.length || place === from || place === from + 1 ? undefined : { before: peers[place], last };
}

/** What is drawn: `way` they stand in, what scrolls, and the `room` in which letting go counts. `peers` are asked for anew at each look. */
interface Drawing { way: "x" | "y"; scrolls: HTMLElement; room: Element; peers: () => { peers: readonly HTMLElement[]; last: HTMLElement | undefined }; put: (there: There) => void; /** It is none of them yet, and comes among them anywhere. */ comes?: boolean; /** What else it can be let go of on, which is lit (`data-onto`) meanwhile. */ onto?: Onto | undefined }
/** `at` finds it under the mouse, and `off` hears once that nobody has it any more, whatever came of it. */
export interface Onto { at: (x: number, y: number) => HTMLElement | undefined; put: (on: HTMLElement) => void; off?: () => void }
/** Nothing is there, and nothing is lit for it. */
export const NOWHERE = [-1, -1] as const;

/**
 * `one`, on which the button of a mouse was pressed, is drawn to another place among its peers once the mouse goes. It
 * has `data-drawn` meanwhile, and the one beside which it would come `data-line`. What this gives ends it.
 */
export function draw(press: PointerEvent, one: HTMLElement, { way, scrolls, room, peers, put, onto, comes }: Drawing): () => void {
  const begun = new AbortController(), held = { signal: begun.signal, capture: true };
  let x = press.clientX, y = press.clientY, frame = 0, there: There | undefined, lined: HTMLElement | undefined, on: HTMLElement | undefined;
  const clear = (): void => { delete lined?.dataset["line"]; lined = undefined; };
  const light = (now?: HTMLElement): void => { if (on === now) return; delete on?.dataset["onto"]; on = now; if (on) on.dataset["onto"] = ""; };
  /** Only once: who began it ends it too as it goes itself, long after the hand. */
  const ends = (): void => { if (begun.signal.aborted) return; begun.abort(); cancelAnimationFrame(frame); clear(); light(); if (frame) onto?.off?.(); scrolls.style.cursor = ""; delete one.dataset["drawn"]; };
  /** Where it would go now; what scrolls moves under a mouse that rests at its end. */
  const aim = (): void => {
    light(onto?.at(x, y));
    if (on) { there = undefined; return; }
    const { left, right, top, bottom } = scrolls.getBoundingClientRect(), all = room.getBoundingClientRect(), over = one.isConnected && x > all.left - EDGE && x < all.right + EDGE && y > all.top - EDGE && y < all.bottom + EDGE;
    const [at, from, to] = way === "x" ? [x, left, right] : [y, top, bottom], step = at < from + EDGE ? -STEP : at > to - EDGE ? STEP : 0;
    if (over && step) { if (way === "x") scrolls.scrollLeft += step; else scrolls.scrollTop += step; }
    const now = peers();
    there = over ? goes(one, now.peers, now.last, now.peers.filter((peer) => { const box = peer.getBoundingClientRect(); return (way === "x" ? box.x + box.width / 2 : box.y + box.height / 2) < at; }).length, comes) : undefined;
  };
  const look = (): void => {
    if (!one.isConnected) return ends();
    aim();
    clear();
    if (there) { lined = there.before ?? there.last; lined.dataset["line"] = there.before ? "before" : "after"; }
    scrolls.style.cursor = on || there ? "grabbing" : "";
    frame = requestAnimationFrame(look);
  };
  window.addEventListener("pointermove", (move) => {
    ({ clientX: x, clientY: y } = move);
    // the page of somebody else in a box heard of the release, and nobody here
    if (!move.buttons) return ends();
    if (frame || Math.hypot(x - press.clientX, y - press.clientY) < SLOP) return;
    one.dataset["drawn"] = "";
    // also over the page of somebody else, in a box beside the pane
    scrolls.setPointerCapture(press.pointerId);
    // whatever becomes of it, what is pressed is not opened as well
    const until = new AbortController(), last = { signal: until.signal, capture: true };
    addEventListener("click", (click) => { click.preventDefault(); click.stopPropagation(); }, last);
    for (const over of ["pointerup", "pointercancel"]) addEventListener(over, () => setTimeout(() => until.abort()), last);
    // where the window lost it nobody hears of that release: the next press is one again, by a key too
    addEventListener("pointerdown", () => until.abort(), last);
    window.addEventListener("keydown", ({ key }) => { if (key === "Enter") until.abort(); }, last);
    look();
  }, held);
  window.addEventListener("pointerup", () => {
    if (frame === 0 || !one.isConnected) return ends();
    aim();
    const to = on ? undefined : there;
    // what is lit knows where that is until it is over
    if (on) onto!.put(on);
    ends();
    if (to) put(to);
  }, held);
  // of the window, and not of the field that had the focus
  for (const over of ["pointercancel", "blur"]) addEventListener(over, ({ type, target }) => { if (type !== "blur" || target === window) ends(); }, held);
  window.addEventListener("keydown", (event) => { if (frame && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); ends(); } }, held);
  return ends;
}

const heard = new WeakSet<Element>();
/**
 * For a hand that was faster than the part of the page that draws in `room`: `begins` hears of a press there that is still held, and what listens to the mouse
 * then of where that is by now. Only as the part comes: it has heard of every later press itself, and what is held may be something else in the next run.
 */
export function takesUp(room: Element, begins: (press: PointerEvent) => void): void {
  const [press, last] = inHand, isFirst = !heard.has(room);
  heard.add(room);
  if (!isFirst || !press || !room.contains(press.target as Element)) return;
  begins(press);
  if (last) window.dispatchEvent(new PointerEvent(last.type, last));
}
