import { useEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

/** Who goes by the list of a phone also while that is away, where it is else not drawn anew (`Side`). */
const users = new Set<object>(), changed = new Set<() => void>();
const tell = (): void => { for (const one of changed) one(); };
const begin = (): (() => void) => {
  const user = {};
  users.add(user);
  tell();
  return () => { users.delete(user); tell(); };
};
const subscribe = (one: () => void): (() => void) => { changed.add(one); return () => { changed.delete(one); }; };

export const useListLive = (): boolean => useSyncExternalStore(subscribe, () => users.size > 0);
/** As long as it is `needed`: something that came from the list stands over the pane. */
export function useNeedsList(needed: boolean): void { useEffect(() => needed ? begin() : undefined, [needed]); }
/** For a key that reads the rows as they are drawn: they are what the PCs tell by now. */
export function withListNow<T>(read: () => T): T {
  const end = flushSync(begin);
  try { return read(); } finally { end(); }
}
