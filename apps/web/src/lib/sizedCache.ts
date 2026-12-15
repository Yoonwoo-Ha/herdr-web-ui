import { LRUMap } from "lru_map";

/** Limits both the number of results and their combined size, in the caller's units. */
export class SizedCache<T> {
  private readonly entries: LRUMap<string, { value: T; size: number }>;
  private used = 0;

  constructor(private readonly maxSize: number, maxEntries = Infinity) {
    this.entries = new LRUMap(maxEntries);
  }

  get(key: string): T | undefined {
    return this.entries.get(key)?.value;
  }

  set(key: string, value: T, size: number): void {
    if (size > this.maxSize) return;
    this.used -= this.entries.delete(key)?.size ?? 0;
    // Evict before set so we can account for entries the map would otherwise drop.
    while (this.entries.size >= this.entries.limit || this.used + size > this.maxSize) {
      const [, oldest] = this.entries.shift()!;
      this.used -= oldest.size;
    }
    this.entries.set(key, { value, size });
    this.used += size;
  }
}
