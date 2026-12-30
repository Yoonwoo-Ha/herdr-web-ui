/**
 * Whether this worker has stood still: a computer that is busy gives it no processor for a while, and one that sleeps has none. What was said to it
 * meanwhile comes all at once as it goes on, and nobody may want it any more by then.
 */

/** So often it notes that it runs. Where that was longer ago than this it has stood still, and so long after that something may come which was said before. */
const BEATS_MS = 1_000, STILL_MS = 5_000, DOUBTS_MS = 1_000;
/** Nothing waits for an Ovis that says for so long of nothing whether somebody wants it still. */
const SAYS_MS = 10_000;

export class Stalls {
  /** how often it has: that something is wanted still is said after one of them, and holds for no later one */
  nth = 0;
  private last = 0;
  private until = 0;
  private beats: ReturnType<typeof setInterval> | undefined;
  /** what was late, by its number and in its order, until it is known whether somebody wants it still, and when one of them was done with last */
  private readonly late = new Set<number>();
  private said = 0;

  /** By the clock, which goes on while the computer sleeps. Where somebody sets that, something is asked for once more, and that is all. */
  constructor(private readonly now: () => number = Date.now) {}

  /** It is looked at from now on, until it `ends`. */
  begins(): void {
    this.ends();
    this.last = this.now();
    this.until = 0;
    this.beats = setInterval(() => { this.looks(); }, BEATS_MS);
  }
  ends(): void {
    clearInterval(this.beats);
    this.beats = undefined;
    this.late.clear();
  }

  private looks(): void {
    const now = this.now();
    if (now - this.last > STILL_MS) {
      this.nth += 1;
      this.until = now + DOUBTS_MS;
      // nobody could be heard meanwhile
      this.said = now;
    }
    this.last = now;
  }

  /**
   * Whether what has come now, by that number, may have been said before it stood still. What comes after such a one is not done either, as it would be
   * done before it otherwise. `sure`: somebody wants it still, as was said after that standstill, or (`false`) nobody does. What is said so before
   * another one that came earlier is asked for once more: the earlier one may have been late twice.
   */
  doubts(id: number, sure?: number | false): boolean {
    if (this.beats === undefined) return false;
    this.looks();
    if (this.last - this.said > SAYS_MS) this.late.clear();
    const [oldest = id] = this.late, isDone = sure === false || (sure === this.nth && oldest === id);
    if (isDone || this.late.size === 0) this.said = this.last;
    if (isDone) {
      this.late.delete(id);
      return false;
    }
    if (sure === undefined && this.last >= this.until && this.late.size === 0) return false;
    this.late.add(id);
    return true;
  }
}
