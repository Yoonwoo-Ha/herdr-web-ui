export function deferred<T>() { return Promise.withResolvers<T>(); }

/** `what` names the event in the timeout's message, so a run that times out says which wait it was. */
export async function bounded<T>(promise: Promise<T>, milliseconds = 10_000, what?: string | (() => string)): Promise<T> {
  const failure = deferred<T>();
  const timer = setTimeout(() => failure.reject(new Error(what === undefined ? "Relay test event timed out" : `Relay test event timed out: ${typeof what === "function" ? what() : what}`)), milliseconds);
  try { return await Promise.race([promise, failure.promise]); }
  finally { clearTimeout(timer); }
}

/** A manual clock for tests that observe what happened at each deadline. */
export class TestClock {
  private next = 0;
  readonly tasks = new Map<number, { at: number; callback: () => void }>();

  constructor(private time = 0) {}

  now(): number { return this.time; }

  /** Browser timers return a handle. Relay and queue clocks return a cancellation function. */
  readonly timers = {
    setTimeout: (callback: () => void, ms: number): number => {
      const id = ++this.next;
      this.tasks.set(id, { at: this.time + ms, callback });
      return id;
    },
    clearTimeout: (id: unknown): void => { if (typeof id === "number") this.tasks.delete(id); },
  };

  setTimeout(callback: () => void, ms: number): () => void {
    const id = this.timers.setTimeout(callback, ms);
    return () => this.timers.clearTimeout(id);
  }

  /** A suspended page's clock can move while its callbacks wait. */
  skip(ms: number): void { this.time += ms; }

  advance(ms: number): void {
    const target = this.time + ms;
    let budget = 100_000;
    for (;;) {
      let next: [number, { at: number; callback: () => void }] | undefined;
      for (const entry of this.tasks) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) break;
      if (--budget === 0) throw new Error("Timer did not quiesce");
      this.tasks.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].callback();
    }
    this.time = target;
  }
}
