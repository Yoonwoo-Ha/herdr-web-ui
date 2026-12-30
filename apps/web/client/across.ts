/** How long two fingers rest between two swipes, and how far they go before it is told which way. */
const REST_MS = 150, TOLD = 4;

type Turn = Pick<WheelEvent, "deltaX" | "deltaY" | "ctrlKey" | "timeStamp">;
/** Two fingers that go to the side on a trackpad, which come as a wheel that turns across. Which way they go is told once, and holds until they rest, also for what a Mac sends on after they have left. */
export class Swipe {
  #last = -Infinity; #across = 0; #down = 0; #mine: boolean | null = null;

  /** Whether a turn is part of a swipe to the side; another one goes on to what lies there, as all do where it is not allowed (`may`). */
  takes({ deltaX, deltaY, ctrlKey, timeStamp }: Turn, may: () => boolean): boolean {
    // with Ctrl two fingers make something larger
    if (ctrlKey) return false;
    if (timeStamp - this.#last > REST_MS) { this.#across = this.#down = 0; this.#mine = null; }
    this.#last = timeStamp; this.#across += deltaX; this.#down += deltaY;
    if (this.#mine !== null) return this.#mine;
    const mine = Math.abs(this.#across) > Math.abs(this.#down) && may();
    // a browser that is given the first turn goes back a page by those that follow, whatever becomes of them
    if (Math.max(Math.abs(this.#across), Math.abs(this.#down)) >= TOLD) this.#mine = mine;
    return mine;
  }
}

/** Whether what lies at `at`, up to `within`, is itself moved to the side: long lines, a table, or a picture that is larger than its place. */
export function goesAside(at: Element | null, within: Element): boolean {
  for (let one = at; one && one !== within; one = one.parentElement) if (one.matches("[data-larger]") || (one.scrollWidth > one.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(one).overflowX))) return true;
  return false;
}
