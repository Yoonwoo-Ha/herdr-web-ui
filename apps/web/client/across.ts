/** How far two fingers go to the side for the next one, how long they rest between two swipes, and how far they go before it is told which way. */
const FAR = 60, REST_MS = 150, TOLD = 4;

type Turn = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "timeStamp">;
/**
 * Two fingers that go to the side on a trackpad, which come as a wheel that turns across. One swipe leads to one thing,
 * however far it goes and however long it runs out, as a Mac sends on for a second after the fingers have left. Another one
 * meanwhile is told by its getting faster again.
 */
export class Swipe {
  #last = -Infinity; #across = 0; #down = 0; #mine: boolean | null = null;
  /** Once it has led somewhere: how fast it went at most, and how slow it has been since it fell below half of that. */
  #ran: { most: number; least: number } | null = null;

  /** What a turn does: 1 for the next one, -1 for the one before, 0 for nothing though it is part of a swipe; null is none, and goes on to what lies there. */
  takes({ deltaX, deltaY, deltaMode, ctrlKey, timeStamp }: Turn, may: () => boolean): -1 | 0 | 1 | null {
    // with Ctrl two fingers make something larger
    if (ctrlKey) return null;
    if (timeStamp - this.#last > REST_MS) { this.#across = this.#down = 0; this.#mine = this.#ran = null; }
    this.#last = timeStamp;
    const by = deltaX * (deltaMode === 0 ? 1 : 20), fast = Math.abs(by);
    this.#across += by; this.#down += deltaY * (deltaMode === 0 ? 1 : 20);
    if (this.#mine === null) {
      if (Math.max(Math.abs(this.#across), Math.abs(this.#down)) < TOLD) return /* a browser that is given the first turn goes back a page by those that follow, whatever becomes of them */ Math.abs(this.#across) > Math.abs(this.#down) && may() ? 0 : null;
      this.#mine = Math.abs(this.#across) > Math.abs(this.#down) && may();
    }
    if (!this.#mine) return null;
    if (this.#ran) {
      const { most, least } = this.#ran;
      if (least === Infinity ? fast >= most / 2 : fast <= 2 * least + 8) { this.#ran = { most: Math.max(most, fast), least: least === Infinity ? least : Math.min(least, fast) }; return 0; }
      if (least === Infinity) { this.#ran = { most, least: fast }; return 0; }
      this.#ran = null; this.#across = by;
    }
    if (Math.abs(this.#across) < FAR) return 0;
    this.#ran = { most: fast, least: Infinity };
    return this.#across > 0 ? 1 : -1;
  }
}

/** Whether what lies at `at`, up to `within`, is itself moved to the side: long lines, a table, or a picture that is larger than its place. */
function goesAside(at: Element | null, within: Element): boolean {
  for (let one = at; one && one !== within; one = one.parentElement) if (one.matches("[data-larger]") || (one.scrollWidth > one.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(one).overflowX))) return true;
  return false;
}

/** Over how many of those that are swiped the pointer is. */
let over = 0;
const keepPage = (by: 1 | -1): void => { over += by; document.documentElement.style.overscrollBehaviorX = over > 0 ? "none" : ""; };

/**
 * Leads to the next one or the one before by a swipe over `on`, where `may` allows it there. As long as the pointer is over
 * it the browser goes back to no page by a swipe, also where there is no other one, or what lies there is moved to its end.
 */
export function swiped(on: HTMLElement, go: (by: -1 | 1) => void, may: (at: Element) => boolean): () => void {
  const swipe = new Swipe(), wheel = (event: WheelEvent): void => {
    const at = event.target as Element, by = swipe.takes(event, () => may(at) && !goesAside(at, on));
    if (by === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (by) go(by);
  };
  let isOver = false;
  const lies = (now: boolean) => (): void => { if (isOver !== now) { isOver = now; keepPage(now ? 1 : -1); } }, comes = lies(true), leaves = lies(false);
  on.addEventListener("pointerover", comes);
  on.addEventListener("pointerleave", leaves);
  // before what lies there: a picture is made larger by a wheel
  on.addEventListener("wheel", wheel, { passive: false, capture: true });
  return () => { leaves(); on.removeEventListener("pointerover", comes); on.removeEventListener("pointerleave", leaves); on.removeEventListener("wheel", wheel, { capture: true }); };
}
