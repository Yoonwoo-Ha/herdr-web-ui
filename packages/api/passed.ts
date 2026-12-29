import type { Until } from "./index.ts";

/** So long it is known of a request that its access has ended, though it comes after the word of that. */
const KNOWN_MS = 5 * 60_000;

/**
 * The requests that another Ovis passes on for its devices, which nobody here knows. It gives each a name of its own
 * (`access`), and says by it that the access of who asked has ended (POST /v1/access/ended): that ends what is still to
 * be done for the request, as it does for a device of this PC.
 */
export class Passed {
  readonly #under = new Map<string, Set<() => void>>();
  readonly #ended = new Map<string, number>();

  /** `until`, and also until that Ovis, `owner`, says that it is over. */
  until(until: Until | undefined, owner: string | null, access: string | null): Until | undefined {
    if (!access) return until;
    const name = `${owner} ${access}`;
    return (end) => {
      const stop = until?.(end), under = this.#under.get(name) ?? new Set();
      this.#under.set(name, under.add(end));
      if (this.#ended.has(name)) end();
      return () => {
        stop?.();
        under.delete(end);
        if (under.size === 0 && this.#under.get(name) === under) this.#under.delete(name);
      };
    };
  }

  /** False where that is no name of a request. */
  ended(owner: string | null, access: string, now = Date.now()): boolean {
    if (!/^[\w-]{16,100}$/.test(access)) return false;
    for (const [name, at] of this.#ended) if (now - at > KNOWN_MS) this.#ended.delete(name);
    const name = `${owner} ${access}`;
    this.#ended.set(name, now);
    for (const end of this.#under.get(name) ?? []) end();
    return true;
  }
}
