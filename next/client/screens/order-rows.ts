import { RESTS, type Rests } from "../asked.tsx";
import { goes, takesUp, type There } from "./draw.ts";
import { type Lifted, lift, type Out } from "./lift.ts";

/** So far a mouse goes before a press draws the row, and a finger that has lifted it. */
const SLOP = 6, FINGER_SLOP = 8;

const ROWS = "[data-menu^='workspace:']";
/** The line of the list that a row of a workspace is in, with its worktrees, and by what it is known: its `data-menu`. */
const lineOf = (within: Element): HTMLElement | null => within.closest(ROWS)?.closest("li") ?? null;
/** What is drawn of the list: also the row of an agent, and that of a workspace on a device that gets no menu. */
const drawnOf = (within: Element): HTMLElement | null => lineOf(within) ?? within.closest("a")?.closest<HTMLElement>("[data-row], li") ?? null;
const keyOf = (line: Element): string => line.querySelector<HTMLElement>(ROWS)?.dataset["menu"] ?? "";

/**
 * The workspaces in `list` are drawn to another place with a mouse or a finger that has rested there, or go there with Alt and an arrow: `peers` names those
 * among which one goes, and `put` places it before another, or behind them all, and says when that is over. `onto` says of any line where else it can be let go of.
 */
export function ordersRows(list: HTMLElement, peers: (key: string) => readonly string[], put: (key: string, before: string | null) => Promise<unknown>, onto: (line: HTMLElement, finger: boolean) => Out | undefined): () => void {
  const stop = new AbortController(), { signal } = stop;
  const among = (line: HTMLElement) => (): { peers: HTMLElement[]; last: HTMLElement | undefined } => {
    // a worktree that is folded away has no line
    const lines = [...line.parentElement?.children ?? []] as HTMLElement[], keys = peers(keyOf(line)), all = keys.flatMap((key) => lines.find((one) => keyOf(one) === key) ?? []);
    return { peers: all, last: all.at(-1) };
  };
  const place = (line: HTMLElement, { before }: There): Promise<unknown> => put(keyOf(line), before ? keyOf(before) : null);

  list.addEventListener("keydown", (event) => {
    const { key, altKey, shiftKey, ctrlKey, metaKey } = event, by = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0, line = lineOf(event.target as Element);
    if (!line || !by || !altKey || shiftKey || ctrlKey || metaKey) return;
    const { peers: all, last } = among(line)(), there = goes(line, all, last, all.indexOf(line) + (by > 0 ? 2 : -1));
    if (all.length < 2) return;
    event.preventDefault();
    if (!there || event.repeat) return;
    void place(line, there);
    // it has the keys still, and goes on where it stands now
    requestAnimationFrame(() => { if (line.contains(document.activeElement)) document.activeElement!.scrollIntoView({ block: "nearest" }); });
  }, { signal });

  let drawn: Lifted | undefined, over = new AbortController();
  const back = (atOnce = false): void => { over.abort(); drawn?.back(atOnce); };
  /** One press or finger begins, and has the listeners until it is over. Where nobody may ever hear of the release (the window loses the focus, the page is put aside) it is over at once, as with Escape or a second finger. */
  const begin = (): { signal: AbortSignal; capture: true; passive: false } => {
    back(true);
    drawn = undefined;
    over = new AbortController();
    const held = { signal: over.signal, capture: true, passive: false } as const;
    window.addEventListener("keydown", (event) => { if (drawn && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); back(); } }, held);
    // of the window, and not of the field that had the focus
    window.addEventListener("blur", ({ target }) => { if (target === window) back(); }, held);
    window.addEventListener("touchstart", () => back(), held);
    window.addEventListener("pagehide", () => back(true), held);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") back(true); }, held);
    return held;
  };
  /** Whatever becomes of what is drawn, the release does not press what is under it as well. The next press does, also where that release was never heard of. */
  const presses = (): void => {
    const until = new AbortController(), last = { signal: until.signal, capture: true };
    window.addEventListener("click", (click) => { click.preventDefault(); click.stopPropagation(); }, last);
    for (const up of ["pointerup", "pointercancel"]) window.addEventListener(up, () => setTimeout(() => until.abort()), last);
    window.addEventListener("pointerdown", () => until.abort(), last);
    window.addEventListener("keydown", ({ key }) => { if (key === "Enter") until.abort(); }, last);
  };
  interface Begun { line: HTMLElement; scrolls: HTMLElement; onto: Out | undefined; finger: boolean }
  const begins = (target: EventTarget | null, finger: boolean): Begun | null => {
    const line = target instanceof Element ? drawnOf(target) : null, scrolls = line?.closest<HTMLElement>(".scrolls");
    if (!line || !scrolls) return null;
    const out = onto(line, finger);
    return out || among(line)().peers.length > 1 ? { line, scrolls, onto: out, finger } : null;
  };
  const lifts = ({ line, ...it }: Begun, at: { x: number; y: number }): Lifted => lift(line, at, { ...it, peers: among(line), put: (there) => place(line, there), gone: () => back(true) });

  const byMouse = (press: PointerEvent): void => {
    // with one of these held it is picked, or opened in a window of its own
    const it = press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || press.metaKey || press.shiftKey ? null : begins(press.target, false);
    if (!it) return;
    const held = begin();
    // a browser would draw the link itself, and mark the words
    for (const own of ["dragstart", "selectstart"]) list.addEventListener(own, (event) => event.preventDefault(), held);
    window.addEventListener("pointermove", ({ clientX: x, clientY: y, buttons }) => {
      // the page of somebody else in a box heard of the release, and nobody here
      if (!buttons) return back();
      if (!drawn) {
        if (Math.hypot(x - press.clientX, y - press.clientY) < SLOP) return;
        drawn = lifts(it, { x: press.clientX, y: press.clientY });
        // also over the page of somebody else, in a box beside the pane
        it.scrolls.setPointerCapture(press.pointerId);
        presses();
      }
      drawn.move(x, y);
    }, held);
    window.addEventListener("pointerup", () => { over.abort(); drawn?.drop(); }, held);
    window.addEventListener("pointercancel", () => back(), held);
  };
  list.addEventListener("pointerdown", byMouse, { signal });
  takesUp(list, byMouse);

  // a finger that rests on a row lifts it: it is drawn from there, or has its menu when it is let go of
  list.addEventListener(RESTS, (event) => {
    const { x, y, menu } = (event as CustomEvent<Rests>).detail, it = begins(event.target, true);
    if (!it) return;
    event.preventDefault();
    const held = begin(), one = drawn = lifts(it, { x, y });
    let moved = false;
    // what the finger is on hears of it to the end, also when it is drawn anew meanwhile
    const hears = (type: string, act: (event: TouchEvent) => void): void => event.target!.addEventListener(type, (event) => act(event as TouchEvent), held);
    hears("touchmove", (move) => {
      const now = move.touches[0]!;
      // nothing is scrolled with it
      if (move.cancelable) move.preventDefault();
      if (!moved && Math.hypot(now.clientX - x, now.clientY - y) < FINGER_SLOP) return;
      moved = true;
      one.move(now.clientX, now.clientY);
    });
    hears("touchend", () => { if (moved) { over.abort(); return one.drop(); } back(); menu(); });
    hears("touchcancel", () => back());
  }, { signal });
  // Safari lets nobody keep it from scrolling who listens only once the finger is down (WebKit bug 185656)
  list.addEventListener("touchmove", () => {}, { passive: false, signal });
  return () => { stop.abort(); back(true); };
}
