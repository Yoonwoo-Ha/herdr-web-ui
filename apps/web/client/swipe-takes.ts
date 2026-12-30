/** So far a finger goes along the line before that has taken what is offered there, and so far before it goes anywhere at all. */
const TAKES = 48, SLOP = 10;
/** So near to a side of the screen it means the phone's own way back, on Android from both. */
const EDGE = 24;
/** One that rested so long before it went marks something, or moves the caret. */
const RESTS_MS = 400;
/** So many times as far along the line as up or down is flat. */
const FLAT = 1.5;

/**
 * `take` hears of a finger that goes along the line of `field` the way that is read: what Tab is on a keyboard, and a phone has none.
 * Nothing is kept from the browser for that, as all else is its own: a tap, a finger that rests first, that scrolls or
 * turns to that, a second one anywhere, and any while words are marked. What is given back ends it.
 */
export function swipeTakes(field: HTMLElement, take: () => void): () => void {
  const over = new AbortController(), how = { passive: true, signal: over.signal }, marks = (): boolean => document.getSelection()?.isCollapsed === false;
  /** What becomes of the finger that is down, by where it is now. */
  let goes: ((now: Touch, at: number) => void) | null = null;
  // the box hears nothing of one that comes down elsewhere
  document.addEventListener("touchstart", () => { goes = null; }, { ...how, capture: true });
  field.addEventListener("touchstart", ({ touches, timeStamp }) => {
    const { clientX: from, clientY: high } = touches[0]!, way = getComputedStyle(field).direction === "rtl" ? -1 : 1;
    if (touches.length > 1 || from < EDGE || from > innerWidth - EDGE || marks()) return;
    /** From where its last stretch is measured, once it does not rest any more. */
    let last: { x: number; y: number } | null = null;
    goes = ({ clientX: x, clientY: y }, at) => {
      const along = (x - from) * way, off = Math.abs(y - high), isFlat = along > FLAT * off;
      if (!last && Math.abs(along) < SLOP && off < SLOP) return;
      const across = last ? Math.abs(x - last.x) : 0, down = last ? Math.abs(y - last.y) : 0;
      // the browser may tell of one point back near the beginning, which is no turn
      if (last ? (down >= SLOP && across <= FLAT * down) || (off >= SLOP && !isFlat) : !isFlat || at - timeStamp > RESTS_MS) { goes = null; return; }
      if (!last || Math.max(across, down) >= SLOP) last = { x, y };
      if (!isFlat || along < TAKES) return;
      goes = null;
      if (!marks()) take();
    };
  }, how);
  field.addEventListener("touchmove", ({ touches, timeStamp }) => goes?.(touches[0]!, timeStamp), how);
  // as it is lifted it may tell of its last stretch
  field.addEventListener("touchend", ({ changedTouches, timeStamp }) => { goes?.(changedTouches[0]!, timeStamp); goes = null; }, how);
  field.addEventListener("touchcancel", () => { goes = null; }, how);
  return () => over.abort();
}
