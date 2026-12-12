/**
 * How long this page wants one pane's typing lease (typingLease.ts), terminal by terminal. A terminal wants it:
 * - for its keys: a second after its last key or that key's echo, and while the echo of its latest key is still due,
 *   at most a grant's life after that key;
 * - for a fresh prompt it showed, until its first key there or PROMPT_HOLD_MS, whichever comes first.
 * Only while it can still draw that pane's guesses (`LeaseWant.eligible`), asked each time the lease weighs how long it is
 * wanted, so before every request it sends of its own: a terminal that stops qualifying wants nothing more, and another
 * terminal's want stays as it is.
 */

/**
 * A terminal that may want a pane's lease: whether it can still draw guesses under lease `of` (prediction on, a screen
 * open to guesses, that pane shown), and for a prompt's hold also the keyboard's focus, a live view and a line editor.
 */
export interface LeaseWant { eligible(of: object, prompt: boolean): boolean }

/** the lease goes back once no key or echo of one came for this long */
export const LEASE_IDLE_MS = 1_000;
/** a fresh prompt keeps the lease wanted this long for its first key: no key, and it goes back */
export const PROMPT_HOLD_MS = 10_000;
/**
 * A grant's life on the PC (its LEASE_TTL_MS). The echo of a key is awaited this long at most, and a request unanswered
 * this long is given up (typingLease.ts).
 */
export const GRANT_LIFE_MS = 1_500;

interface Want {
  /** until when an unused prompt's hold lasts, or null: none, or used up by a key */
  prompt: number | null;
  /** until when the last key, or its echo, keeps it wanted */
  idle: number;
  /** when the latest key left, while its echo is still due */
  due: number | null;
}

export class LeaseDemand {
  private readonly wants = new Map<LeaseWant, Want>();

  /** `of`: the lease this is the demand for, the one each want is asked about */
  constructor(private readonly of: object) {}

  /**
   * `by` sent a key at `now`: true when the lease may be asked for or renewed for it (`asks`, and it can draw guesses). A
   * key that does not ask still counts for a want `by` already has (its prompt's hold is used up, and the echo awaited is
   * this key's), but never makes one; one that cannot draw guesses ends `by`'s want.
   */
  key(by: LeaseWant, now: number, asks: boolean): boolean {
    if (!by.eligible(this.of, false)) {
      this.wants.delete(by);
      return false;
    }
    const want = asks ? this.want(by) : this.wants.get(by);
    if (want === undefined) return false;
    want.prompt = null;
    want.due = now;
    want.idle = Math.max(want.idle, now + LEASE_IDLE_MS);
    return asks;
  }

  /** the echo of `by`'s latest key showed */
  echoed(by: LeaseWant, now: number): void {
    const want = this.wants.get(by);
    if (want === undefined || want.due === null) return;
    want.due = null;
    want.idle = Math.max(want.idle, now + LEASE_IDLE_MS);
  }

  /** `by` shows a fresh prompt: false (nothing wanted) when it may not ask for a prompt's hold */
  prompt(by: LeaseWant, now: number): boolean {
    if (!by.eligible(this.of, true)) return false;
    this.want(by).prompt = now + PROMPT_HOLD_MS;
    return true;
  }

  /** until when anything still wants the lease, once what no longer qualifies was let go */
  until(): number {
    let until = 0;
    for (const [by, want] of this.wants) {
      if (!by.eligible(this.of, false)) {
        this.wants.delete(by);
        continue;
      }
      if (want.prompt !== null && !by.eligible(this.of, true)) want.prompt = null;
      until = Math.max(until, want.prompt ?? 0, want.idle, want.due === null ? 0 : want.due + GRANT_LIFE_MS);
    }
    return until;
  }

  clear(): void { this.wants.clear(); }

  private want(by: LeaseWant): Want {
    let want = this.wants.get(by);
    if (want === undefined) this.wants.set(by, want = { prompt: null, idle: 0, due: null });
    return want;
  }
}
