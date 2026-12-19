/** Pane IDs are names inside one herdr, not identities across server replacement. */
export class HerdrLifetime {
  private last: string | null;
  private observed: string | null;
  private batch: string | null | undefined;
  private generation: string;
  private readonly stores = new Set<() => void>();

  constructor(
    private readonly identify: () => string | null,
    private readonly newEpoch: () => string = () => crypto.randomUUID(),
  ) {
    this.observed = this.last = identify();
    this.generation = newEpoch();
  }

  observe(): string | null {
    if (this.batch !== undefined) return this.batch;
    const now = this.observed = this.identify();
    if (now !== null && now !== this.last) {
      // Anonymous observations are not a baseline for the first identified server either.
      this.last = now;
      this.generation = this.newEpoch();
      this.batch = now;
      try { for (const reset of this.stores) reset(); } finally { this.batch = undefined; }
    }
    return now;
  }

  get epoch(): string { return this.generation; }

  /** The socket line reader and the in-process wire drain their batch synchronously.
   * All nested handlers see the identity sampled for those frames. A later batch checks again. */
  frameBatch(): (deliver: () => void) => void {
    let sample: { identity: string | null; epoch: string } | undefined;
    return deliver => {
      if (!sample || sample.epoch !== this.generation || sample.identity !== this.observed) {
        sample = { identity: this.observe(), epoch: this.generation };
        queueMicrotask(() => { sample = undefined; });
      }
      const outer = this.batch;
      this.batch = sample.identity;
      try { deliver(); } finally { this.batch = outer; }
    };
  }

  /** The identity already checked by the caller, not a new identity to label an old write with. */
  get known(): string | null { return this.last; }

  checkpoint() {
    const identity = this.observe(), epoch = this.generation;
    return { identity, current: () => this.observe() === identity && this.generation === epoch && (identity !== null || this.last === null) };
  }

  capture(): () => boolean { return this.checkpoint().current; }

  onReplace(reset: () => void): () => void {
    this.stores.add(reset);
    return () => { this.stores.delete(reset); };
  }

  register<T>(store: T, reset: (store: T) => void): T {
    this.onReplace(() => reset(store));
    return store;
  }

  dispose(): void { this.stores.clear(); }

  map<K, V>(): Map<K, V> {
    const store = new Map<K, V>();
    this.onReplace(() => store.clear());
    return store;
  }

  set<T>(release?: (value: T) => void): Set<T> {
    const store = new Set<T>();
    this.onReplace(() => { if (release) store.forEach(release); store.clear(); });
    return store;
  }

  /** Retire the actual instance. A lookup already running on it cannot mutate its successor. */
  store<T>(make: (current: () => boolean) => T, install: (next: T) => void, stop?: (old: T) => void): T {
    const build = () => {
      const epoch = this.generation;
      return make(() => (this.observe() !== null || this.last === null) && this.epoch === epoch);
    };
    let active = build();
    this.onReplace(() => { stop?.(active); active = build(); install(active); });
    return active;
  }
}
