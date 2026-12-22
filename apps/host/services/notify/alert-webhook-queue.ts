/**
 * The alerts that wait for the webhook destination (alert-webhook.ts), one for each terminal: a newer one replaces only
 * its own terminal's, as on a device. An alert leaves by being posted, by a newer one of its terminal, by being over, or
 * after `maxTries` posts that failed. formal/alert-queue.tla.ts drives this class.
 */
export interface QueuedAlert {
  /** the terminal it is about */
  readonly key: string;
  /** an agent waits for an answer: told before the finishes that wait with it */
  readonly question: boolean;
}

interface Waiting<A> { readonly alert: A; readonly arrival: number; tries: number }

/** The most that wait, for a destination that is down for long: one more drops the oldest finish. */
export const MAX_WAITING_ALERTS = 50;

export class AlertQueue<A extends QueuedAlert> {
  /** oldest first */
  private waiting: Waiting<A>[] = [];
  /** the alerts of the post under way */
  private out: Waiting<A>[] = [];
  private arrivals = 0;

  constructor(private readonly maxTries: number, private readonly maxWaiting: number = MAX_WAITING_ALERTS) {}

  get size(): number { return this.waiting.length; }

  /** The alert dropped to make room, if one had to be. */
  add(alert: A): A | null {
    this.waiting = this.waiting.filter((one) => one.alert.key !== alert.key);
    this.arrivals += 1;
    this.waiting.push({ alert, arrival: this.arrivals, tries: 0 });
    return this.makeRoom();
  }

  /**
   * The alerts of the next post, none when nothing waits: the first, and those after it while `fits` takes them. The least
   * tried go first, so one the destination cannot take does not hold up the others, then questions, then the oldest.
   * Those `isNews` refuses are dropped.
   */
  take(isNews: (alert: A) => boolean, fits: (alerts: readonly A[]) => boolean): readonly A[] {
    const order = this.waiting.filter((one) => isNews(one.alert))
      .sort((a, b) => a.tries - b.tries || Number(b.alert.question) - Number(a.alert.question));
    let count = Math.min(1, order.length);
    while (count < order.length && fits(order.slice(0, count + 1).map((one) => one.alert))) count += 1;
    this.out = order.slice(0, count);
    this.waiting = this.waiting.filter((one) => order.includes(one) && !this.out.includes(one));
    return this.out.map((one) => one.alert);
  }

  sent(): void {
    this.out = [];
  }

  /** The post under way failed: its alerts wait again, unless trying again is no use. Those given up are returned. */
  failed(again: boolean): readonly A[] {
    const back: Waiting<A>[] = [];
    const lost: A[] = [];
    for (const one of this.out) {
      if (this.waiting.some((newer) => newer.alert.key === one.alert.key)) continue;
      one.tries += 1;
      if (again && one.tries < this.maxTries) back.push(one);
      else lost.push(one.alert);
    }
    this.out = [];
    this.waiting = [...back, ...this.waiting].sort((a, b) => a.arrival - b.arrival);
    for (let dropped = this.makeRoom(); dropped !== null; dropped = this.makeRoom()) lost.push(dropped);
    return lost;
  }

  clear(): void {
    this.waiting = [];
    this.out = [];
  }

  private makeRoom(): A | null {
    if (this.waiting.length <= this.maxWaiting) return null;
    const finish = this.waiting.findIndex((one) => !one.alert.question);
    return this.waiting.splice(Math.max(0, finish), 1)[0]?.alert ?? null;
  }
}
