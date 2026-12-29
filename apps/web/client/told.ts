import { useCallback, useEffect, useSyncExternalStore } from "react";
import { within } from "./outbox.ts";
import { fetch } from "./way.ts";

interface Told { readonly value: unknown; readonly failed: boolean }
const NONE: Told = { value: null, failed: false };
/** By address, for as long as something on the page shows it. */
const held = new Map<string, { told: Told; turn: number; readonly readers: Set<() => void> }>();
/** How many changes went out, by address. */
const changes = new Map<string, number>();

function settle(url: string, how: (before: Told) => Told): void {
  const one = held.get(url);
  if (!one) return;
  one.told = how(one.told); one.turn += 1;
  for (const changed of one.readers) changed();
}
async function read(url: string): Promise<void> {
  const one = held.get(url);
  if (!one) return;
  const mine = one.turn += 1, value: unknown = await fetch(url, { cache: "no-store", signal: within(60_000) }).then((r) => r.ok ? r.json() : null).catch(() => null);
  // whoever asked later, or was told meanwhile, knows better
  if (held.get(url) === one && one.turn === mine) settle(url, (before) => value === null ? { ...before, failed: true } : { value, failed: false });
}

/** What a PC says at `url`, the same wherever it is shown: the search of the settings shows a card beside its page. `failed`: it was not read the last time. `change`: begins one, and gives what tells the PC's answer to it; the answer of an earlier one, that comes later, is not told. `reached`: without it nobody asks, and what was told stays. */
export function useTold<T>(url: string | null, reached = true): { readonly told: T | null; readonly failed: boolean; readonly read: () => Promise<void>; readonly change: () => (value: T) => void } {
  const subscribe = useCallback((changed: () => void) => {
    if (url === null) return () => {};
    const one = held.get(url) ?? { told: NONE, turn: 0, readers: new Set() };
    held.set(url, one); one.readers.add(changed);
    return () => { one.readers.delete(changed); if (one.readers.size === 0) held.delete(url); };
  }, [url]);
  const { value, failed } = useSyncExternalStore(subscribe, () => url === null ? NONE : held.get(url)?.told ?? NONE), again = useCallback(async () => { if (url !== null) await read(url); }, [url]);
  useEffect(() => { if (reached) void again(); }, [again, reached]);
  return { told: value as T | null, failed, read: again, change: useCallback(() => {
    if (url === null) return () => {};
    const mine = (changes.get(url) ?? 0) + 1;
    changes.set(url, mine);
    return (now: T) => { if (changes.get(url) === mine) settle(url, () => ({ value: now, failed: false })); };
  }, [url]) };
}
