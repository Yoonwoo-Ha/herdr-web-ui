import { useEffect, useState } from "react";
import { recall, remember } from "./remember.ts";

/** So many PCs are asked in a minute by all pages of this browser together, as each may cost the relay two connections, and it lets an address have only so many. So many at once. */
const MOST = 8, AT_ONCE = 2, AGAIN_MS = 60_000;
/** Whoever has more PCs than that waits for a word on each: an older answer says nothing any more. When a PC was asked is known for longer, so that each has its turn. */
const HOLDS_MS = 5 * 60_000, KNOWN_MS = 24 * 60 * 60_000;
/**
 * The count is written only by who has the lock. What came of a PC stands under its own name, as a page that goes writes that back without. The count and
 * its locks are those of 0.5.19 (pcSweepBudget.ts), which may stand open beside this at /before/: both have one budget.
 */
const KEY = "ovis:first-on", STARTS = "ovis-pc-check-opened";
/** Before the name of a PC in the count: this client asked it. */
const OWN = "next:";

/** When a PC was asked last, and what came of it: null while nobody can tell. */
export type Answers = Readonly<Record<string, readonly [at: number, on: boolean | null]>>;
/** `starts`: when any PC was asked in this minute, whatever became of that. */
export interface Kept { readonly starts: readonly (readonly [id: string, at: number])[]; readonly pcs: Answers }

/** What is kept, but for what is no answer, and what was asked after now, as a clock was set back. */
export function read(starts: string | null, pcs: Readonly<Record<string, string | null>>, now: number): Kept {
  const parsed = (text: string | null): unknown => { try { return JSON.parse(text ?? "null"); } catch { return null; } };
  const isWithin = (at: unknown, ms: number): at is number => typeof at === "number" && at <= now && now - at < ms, all = parsed(starts);
  return {
    starts: Array.isArray(all) ? all.filter((one: unknown): one is [string, number] => Array.isArray(one) && typeof one[0] === "string" && isWithin(one[1], AGAIN_MS)) : [],
    pcs: Object.fromEntries(Object.entries(pcs).flatMap(([id, text]) => { const one = parsed(text); return Array.isArray(one) && isWithin(one[0], KNOWN_MS) && (one[1] === null || typeof one[1] === "boolean") ? [[id, [one[0], isWithin(one[0], HOLDS_MS) ? one[1] : null]]] : []; })) as Answers,
  };
}

/** Whom to ask now: whoever was never asked, and then whoever was asked longest ago. */
export function due({ starts, pcs }: Kept, ids: readonly string[], now: number): string | undefined {
  if (starts.length >= MOST) return undefined;
  // the client of 0.5.19 writes down whom it asked, and not what came of it. Of whom this one asked `pcs` knows more, as one that nobody waited for any more may be asked again
  const at = (id: string): number => Math.max(pcs[id]?.[0] ?? -Infinity, ...starts.map(([one, when]) => one === id ? when : -Infinity));
  const [first] = ids.filter((id) => now - at(id) >= AGAIN_MS).sort((a, b) => at(a) - at(b));
  return first;
}

const kept = (ids: readonly string[]): Kept => read(recall(STARTS), Object.fromEntries(ids.map((id) => [id, recall(`${KEY}:${id}`)])), Date.now());
const put = (id: string, one: Answers[string] | undefined): void => remember(`${KEY}:${id}`, one ? JSON.stringify(one) : null);

/** One page of this browser at a time looks at what is kept and writes into it. */
const alone = <T>(act: () => T): Promise<T> => navigator.locks.request(STARTS, act);

/** Asks for as long as the page is looked at. Where the pages cannot share their count, or nothing can be kept, nobody is asked by itself, as in v0.5.19. */
export function watch(ids: readonly string[], isOn: (id: string, signal: AbortSignal) => Promise<boolean | null>, heard: () => void): () => void {
  if (!(navigator as { locks?: LockManager }).locks) return () => {};
  let over = new AbortController();
  /** Those that are asked right now, with what was known of them before. */
  const asking = new Map<string, Answers[string] | undefined>();
  const claim = (signal: AbortSignal): Promise<{ id: string; at: number } | undefined> => alone(() => {
    const at = Date.now(), before = kept(ids), id = signal.aborted || document.hidden ? undefined : due(before, ids, at);
    if (id === undefined) return undefined;
    remember(STARTS, JSON.stringify([...before.starts, [`${OWN}${id}`, at]]));
    put(id, [at, before.pcs[id]?.[1] ?? null]);
    const now = kept(ids);
    if (now.starts.length <= before.starts.length || now.pcs[id]?.[0] !== at) return undefined;
    asking.set(id, before.pcs[id]);
    return { id, at };
  });
  /** Asks one; false where there is nobody to ask now. */
  const next = async (signal: AbortSignal): Promise<boolean> => {
    const one = await claim(signal);
    if (!one) return false;
    const { id, at } = one, on = await isOn(id, signal).catch(() => null);
    if (signal.aborted) return false;
    asking.delete(id);
    // where it cannot be kept, what was known before says nothing any more either
    await alone(() => { put(id, [at, on]); if (recall(`${KEY}:${id}`) !== JSON.stringify([at, on])) put(id, undefined); });
    heard();
    return true;
  };
  /** A seat is given back after each PC: whoever presses "Check again" in the client of 0.5.19 waits for one. The browser frees that of a page that goes. */
  const sit = async (seat: number, signal: AbortSignal): Promise<void> => {
    while (await navigator.locks.request(`${STARTS}:${seat}`, { ifAvailable: true }, (free) => free ? next(signal) : false));
  };
  const look = (): void => {
    heard();
    for (let seat = 0; seat < AT_ONCE; seat++) void sit(seat, over.signal).catch((error: unknown) => { console.warn(error); });
  };
  /** Whom nobody waits for any more the next page may ask at once, out of the same eight. A page that goes has no time to wait for its turn. */
  const stop = (): void => {
    over.abort();
    over = new AbortController();
    for (const [id, before] of asking) put(id, before);
    asking.clear();
  };
  const seen = (): void => { if (document.hidden) stop(); else look(); };
  look();
  const timer = setInterval(look, 5_000);
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("pagehide", stop);
  window.addEventListener("pageshow", look);
  return () => { stop(); clearInterval(timer); document.removeEventListener("visibilitychange", seen); window.removeEventListener("pagehide", stop); window.removeEventListener("pageshow", look); };
}

/** Which of these PCs answer, as far as anybody knows. They are not asked while the page `rests`. */
/** Those that can be asked: one at an address of its own says nothing to this page, and would only take the turn of another. */
export const askable = (pcs: readonly { readonly id: string; readonly byAddress?: true | undefined }[]): string[] => pcs.flatMap(({ id, byAddress }) => byAddress ? [] : [id]);

export function useOn(ids: readonly string[], isOn: (id: string, signal: AbortSignal) => Promise<boolean | null>, rests: boolean): ReadonlyMap<string, boolean> {
  const all = ids.join(" "), [answers, setAnswers] = useState(() => kept(ids).pcs);
  useEffect(() => {
    const heard = (): void => setAnswers(kept(all.split(" ")).pcs), told = ({ key }: StorageEvent): void => { if (key?.startsWith(`${KEY}:`)) heard(); };
    heard();
    window.addEventListener("storage", told);
    const ends = all && !rests ? watch(all.split(" "), isOn, heard) : undefined;
    return () => { window.removeEventListener("storage", told); ends?.(); };
  }, [all, isOn, rests]);
  return new Map(Object.entries(answers).flatMap(([id, [, on]]) => on === null ? [] : [[id, on]]));
}
