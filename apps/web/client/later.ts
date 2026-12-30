import { useEffect, useSyncExternalStore } from "react";
import { heldUntil } from "./bring.ts";
import { newerPage } from "./page.ts";
import { restOfStyle } from "./rest-style.ts";

/** What every part needs beside its style. The page says so as it begins (main.tsx): it is asked for with each until it has come, and none is run before. */
let needed: () => Promise<unknown> = async () => {};
export function partsNeed(load: () => Promise<unknown>): void {
  let one: Promise<unknown> | undefined;
  needed = () => one ??= load().catch((error: unknown) => { one = undefined; throw error; });
}
const withStyle = <T,>(load: () => Promise<T>): Promise<T> => { const before = Promise.all([restOfStyle(), needed()]); return Promise.all([heldUntil(before, load), before]).then(([part]) => part); };

/** The hook says null until the part is here; `get` fetches it too, and fails where it does not come; `want` fetches it until it does; `useFailed` says that it did not come when it was last asked for. */
export interface Later<T> { (wanted?: boolean): T | null; get: () => Promise<T>; want: () => void; useFailed: () => boolean }

/** While something comes first: what ends that. */
let stands: (() => void) | undefined;
/** What waits, in the order in which it was wanted. */
let behind: { asks: () => Promise<unknown>; isNext: boolean }[] = [];
/**
 * The page was opened at something that lies over a screen: until that stands, or for so long at most, what is drawn under it asks for no part but those that
 * come `first`: what it is made of, and what somebody has to be told at once. There is one processor for all, and Safari's may be busy for seconds. The others
 * come one after the other then, so that whoever opens something meanwhile finds room, and the screen itself, which is `next`, before all else. `came` tells of the last.
 */
export function firstThat(most = 8_000): { stood: Promise<void>; came: Promise<void> } {
  const stood = new Promise<void>((done) => { stands = done; setTimeout(done, most); });
  const came = stood.then(async () => {
    const all = behind;
    stands = undefined; behind = [];
    // one that is long on its way holds up no other: what is run has the processor to itself all the same
    for (const { asks } of [...all.filter(({ isNext }) => isNext), ...all.filter(({ isNext }) => !isNext)]) await Promise.race([asks().then(() => new Promise((done) => setTimeout(done))), new Promise((done) => setTimeout(done, 100))]);
  });
  return { stood, came };
}
/** It stands, or somebody has left it, once `here`: the others may come. */
export const useStands = (here: boolean): void => useEffect(() => { if (here) stands?.(); }, [here]);

/**
 * A part of the client that comes after the first picture: nobody waits for a question because of a menu. The hook it
 * gives says null until the part is here, and what uses it does without. Without a connection it is asked for again, but not
 * once its PC was updated, which has it no more. Its style is asked for beside it, and it is run once that is here: a part may draw by itself as it is run, and none is made twice because of its style. It is fetched once somebody wants it, by the hook or with `get`, which fails where it does not come.
 */
export function later<T>(load: () => Promise<T>, when?: "first" | "next"): Later<T> {
  let part: T | null = null, failed = false, loading: Promise<T> | null = null, asked = false;
  const readers = new Set<() => void>(), tell = (): void => { for (const reader of readers) reader(); };
  const bring = (): Promise<T> => loading ??= withStyle(load).then((loaded) => { part = loaded; failed = false; tell(); return loaded; }, (error: unknown) => { loading = null; failed = true; if (when === "first") stands?.(); tell(); throw error; });
  // somebody wants it now: that it failed before is said no longer, but while it is asked for again by itself it is
  const get = (): Promise<T> => { if (failed) { failed = false; tell(); } return bring(); };
  const waits = async (): Promise<void> => { if (await newerPage() === undefined) setTimeout(() => { bring().catch(waits); }, 10_000); };
  const read = (changed: () => void): (() => void) => { readers.add(changed); return () => readers.delete(changed); };
  const asks = (): Promise<unknown> => get().catch(waits);
  const want = (): void => { if (!asked) { asked = true; if (stands && when !== "first") behind.push({ asks, isNext: when === "next" }); else void asks(); } };
  const wanting = (changed: () => void): (() => void) => { want(); return read(changed); };
  return Object.assign((wanted = true) => useSyncExternalStore(wanted ? wanting : read, () => part), { get, want, useFailed: () => useSyncExternalStore(read, () => failed) });
}
