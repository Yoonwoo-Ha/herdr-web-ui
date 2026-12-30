/** So many pictures are on their way to a viewer on any line, and where there are two, so much of them. */
const USUAL = 2, USUAL_BYTES = 512 * 1024;
/** So many where the line has room for them, and so much: the host closes a connection that 1 MiB waits on, the words of the page among them. */
const MOST = 8, MOST_BYTES = 768 * 1024;
/** An answer is late that takes longer than the best one by so much of that, and by so many ms at least: a window draws 60 times a second. */
const LATER = 0.1, LATER_MS = 20;
/** So often one comes from the browser of a page that moves (FRAME_GAP_MS, apps/host/services/browser/controlled-page.ts): where that many are sent there is nothing to be had by more. */
const EVERY_MS = 22;
/** There are more only where the line takes a picture within so long: on a narrower one they stand behind each other. */
const PASSES_MS = 35;
/** By the middle of so many of the last answers that is told. */
const TOLD_BY = 9;
/** For so long at first, and four times as long each time that one more was too many again, no more are sent than were seen to be enough. */
const HOLDS_MS = 4_000, MOST_HOLDS_MS = 64_000;
/** For so long the best answer counts, and how long a picture takes: the line may be another one by then. */
const BEST_MS = 60_000;

/**
 * How many pictures of a page one viewer is sent before it says to have seen the first. On a far line two are shown in the
 * time that one takes there and back, however wide it is. So there are more of them as long as each is answered as soon as
 * the best one was, and fewer once they come later: what a full line is sent stands in a queue, and is old as it is seen.
 * A window that is slower than its line, as Safari's engine may be, says that a picture `stood` there: it gets one fewer each time, down to one at a time.
 */
export class OnTheirWay {
  readonly #sent: { readonly size: number; readonly at: number }[] = [];
  /** By size, in steps of half as much again: how soon one was answered. A larger one takes no less. */
  readonly #best = new Map<number, { ms: number; at: number }>();
  #most = USUAL;
  /** When that was another number last: only an answer to one that was sent since says what became of it. */
  #changed = -Infinity;
  #holds = HOLDS_MS;
  /** The last one that was answered, and of those that went out right behind another how much later than that they were answered. */
  #before: { sent: number; answered: number } | undefined;
  #passes: { ms: number; at: number }[] = [];
  #holdsUntil = -Infinity;
  /** Whether the last change was to more, and stood. */
  #grows = false;
  /** Whether one had to wait since it was let have more. */
  #isShort = false;

  // Keep quality changes separate from the per-viewer window. Three bad reports
  // lower quality, twelve good ones restore it. A single burst does neither.
  #blocked = false;
  #congested = false;
  #reports = 0;
  get congested(): boolean { return this.#congested; }

  get count(): number { return this.#sent.length; }

  /** Whether one of that size may go now. */
  takes(size: number): boolean {
    const takes = this.#sent.length === 0 || (this.#sent.length < this.#most && this.#sent.reduce((sum, one) => sum + one.size, size) <= (this.#most > USUAL ? MOST_BYTES : USUAL_BYTES));
    this.#isShort ||= !takes;
    this.#blocked ||= !takes;
    return takes;
  }
  goes(size: number): void { this.#sent.push({ size, at: performance.now() }); }

  /** The first so many were seen, or passed over for the last of them, which `stood` in the window behind another one. */
  seen(count: number, stood = false): void {
    const seen = this.#sent.splice(0, count), last = seen.at(-1);
    if (!last) return;
    const now = performance.now(), before = this.#before;
    this.#before = { sent: last.at, answered: now };
    // it went out so soon after the one before that it had to wait for that one on a narrow line: the later answer tells how long
    if (before && seen.length === 1 && last.at - before.sent < PASSES_MS) this.#passes.push({ ms: now - before.answered, at: now });
    this.#passes = this.#passes.filter(({ at }) => now - at < BEST_MS).slice(-TOLD_BY);
    // where nothing has told yet, one more is tried, which goes out right behind the last one
    const isNarrow = (this.#passes.toSorted((a, b) => a.ms - b.ms)[this.#passes.length >> 1]?.ms ?? 0) > PASSES_MS, ms = now - last.at, step = Math.round(Math.log(last.size) / Math.log(1.5)), own = this.#best.get(step);
    if (!own || ms <= own.ms || now - own.at > BEST_MS) this.#best.set(step, { ms, at: now });
    const best = Math.min(...[...this.#best].flatMap(([size, one]) => size >= step && now - one.at <= BEST_MS ? [one.ms] : [])), isLate = ms > best + Math.max(LATER_MS, best * LATER), least = stood ? 1 : USUAL;
    const struggling = stood || (this.#blocked && (isLate || isNarrow || this.#most === 1));
    this.#blocked = false;
    this.#reports = struggling === this.#congested ? 0 : this.#reports + 1;
    if (this.#reports >= (this.#congested ? 12 : 3)) {
      this.#congested = struggling;
      this.#reports = 0;
    }
    if (isNarrow) this.#most = Math.min(this.#most, USUAL);
    // of one that was sent before the last change its time says nothing, but the window's word stands
    if (last.at < this.#changed && !stood) return;
    if (isLate || stood) {
      if (this.#most <= least) return;
      this.#most -= 1;
      this.#changed = now;
      this.#holdsUntil = now + this.#holds;
      if (this.#grows) this.#holds = Math.min(MOST_HOLDS_MS, this.#holds * 4);
      this.#grows = false;
    } else if (this.#isShort && this.#most < MOST && now >= this.#holdsUntil && ms > this.#most * EVERY_MS && (!isNarrow || this.#most < USUAL)) {
      this.#most += 1;
      this.#changed = now;
      this.#grows = true;
      this.#isShort = false;
    }
  }
}
