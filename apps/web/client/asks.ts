import { useSyncExternalStore } from "react";
import * as z from "zod/mini";
import { within } from "./outbox.ts";
import { ended, fetch, joins, type Joining, SERVED, signedInAs } from "./way.ts";

/** A device that was removed on this PC and asks to come back over Tailscale, which has proven what it is and whose. */
export interface Returning { readonly id: string; readonly hostname: string; readonly login: string | null; readonly asked_at: string }
export interface Asks { /** Somebody goes to sign in anew, as an answer wants that. */ readonly again: boolean; /** An answer is on its way: one at a time, also where the card is gone meanwhile. */ readonly answers: boolean; /** What was answered or put away since the page was opened, by the name of each: a look from before may bring it once more. */ readonly gone: readonly string[]; readonly joining: readonly Joining[]; /** Who is signed in, once that was read. */ readonly as?: string | null; readonly returning: Returning | null; readonly over: Awaited<ReturnType<NonNullable<typeof ended>>> }

/** This PC's own window, which alone may let such a device in (apps/host/services/access/tailnet-nodes.ts). */
const HERE = SERVED && /^(?:(?:.+\.)?localhost\.?|127\..+|\[::1\])$/.test(location.hostname), NODES = "/api/devices/tailnet-nodes";
const Nodes = z.object({ pending: z.nullable(z.object({ id: z.string(), hostname: z.string(), login: z.nullable(z.string()), asked_at: z.string() })) });

async function nodes(): Promise<z.infer<typeof Nodes>> {
  const answer = await fetch(NODES, { cache: "no-store", signal: within(10_000) });
  // what the PC could not say just now is no word on who asks
  if (answer.status >= 500) throw new Error(`${NODES}: ${answer.status}`);
  // another window of this PC than its own, or an Ovis from before
  return answer.ok ? Nodes.parse(await answer.json()) : { pending: null };
}

/** The account's service is asked no sooner than this page has shown what somebody came to see, then so often, and by who comes back not at once again. */
const FIRST_MS = 2_000, ACCOUNT_MS = 120_000, AGAIN_MS = 5_000;
/** A device gives up after two minutes. */
const DEVICE_MS = 15_000;

const NOTHING: Asks = { again: false, answers: false, gone: [], joining: [], returning: null, over: null };
/** Nothing of it is kept while nobody hears who signs in, and what was asked for before then is not heard any more. */
let now = NOTHING, era = 0;
const readers = new Set<() => void>();
const tell = (news: Partial<Asks>): void => { now = { ...now, ...news }; for (const reader of readers) reader(); };
const warn = (error: unknown): void => { console.warn("Ovis: who asks to be let in was not looked for", error instanceof Error ? error.name : ""); };

/** Asks `find` now and `every` so often while the page is seen; whoever comes back to it hears at once, and `again` asks anew. What it found last stays where it fails. */
function follow(find: () => Promise<void>, first: number, every: number): { again: () => void; end: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined, last = -Infinity, asks = false, anew = false, over = false;
  const look = async (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    if (over || document.hidden) return;
    // what is asked meanwhile may be answered from before: it is asked once more
    if (asks) { anew = true; return; }
    [asks, anew, last] = [true, false, performance.now()];
    await find().catch(warn);
    asks = false;
    next(anew ? 0 : every);
  };
  const next = (ms: number): void => { clearTimeout(timer); if (!over) timer = setTimeout(() => void look(), ms); };
  // an alert that was tapped brings the app to the front, or only its window
  // but the first look keeps its time, unless that went by while nobody saw the page
  const back = (): void => { if (!document.hidden && (last > -Infinity || timer === undefined)) next(Math.max(0, last + AGAIN_MS - performance.now())); };
  next(first);
  document.addEventListener("visibilitychange", back);
  addEventListener("focus", back);
  return { again: () => void look(), end: () => { over = true; clearTimeout(timer); document.removeEventListener("visibilitychange", back); removeEventListener("focus", back); } };
}

/** Somebody signed in or out, in this window or another (packages/account/store.ts): what waits for another account is not shown to them, also while theirs is still asked for. */
const SIGN_IN = "ovis:account-session";
/** Drops what was another's, and tells whether somebody else is signed in now. A window that did not hear of the change finds it here at its next look. */
async function mine(of = era): Promise<boolean> {
  const as = await signedInAs?.();
  if (of !== era || as === undefined || now.as === as) return false;
  const joining = now.joining.filter((one) => one.as === as), over = as === null ? now.over : null, isOther = now.as !== undefined || joining.length < now.joining.length || over !== now.over;
  tell({ as, joining, over });
  return isOther;
}
const changes = (): void => { mine().then((isOther) => { if (isOther) running[0]?.again(); }, warn); };

let running: readonly ReturnType<typeof follow>[] = [];
function subscribe(reader: () => void): () => void {
  readers.add(reader);
  if (readers.size === 1) addEventListener(SIGN_IN, changes);
  if (readers.size === 1) running = [
    ...joins || ended ? [follow(async () => {
      const of = era;
      await mine();
      try {
        const joining = await joins?.();
        // whoever has signed in since they were asked for has others
        await mine(of);
        if (joining && of === era) tell({ joining: joining.filter(({ as }) => now.as === undefined || as === now.as) });
      } finally {
        // a sign-in may turn out to be over only as they are asked for
        if (ended) {
          const over = await ended();
          await mine(of);
          // nor is it of any matter to whoever has signed in meanwhile
          if (of === era) tell(over && typeof now.as !== "string" ? { over, joining: [] } : { over: null });
        }
      }
    }, FIRST_MS, ACCOUNT_MS)] : [],
    ...HERE ? [follow(async () => {
      const of = era, { pending } = await nodes();
      if (of === era) tell({ returning: pending });
    }, 0, DEVICE_MS)] : [],
  ];
  return () => { readers.delete(reader); if (readers.size === 0) { removeEventListener(SIGN_IN, changes); for (const each of running) each.end(); running = []; era += 1; now = { ...NOTHING, answers: now.answers, gone: now.gone }; } };
}
export const useAsks = (): Asks => useSyncExternalStore(subscribe, () => now);
/** Has one answer done, and no other before it is over: null where one is on its way. */
export async function oneAnswer<T>(act: () => Promise<T>): Promise<T | null> {
  if (now.answers) return null;
  tell({ answers: true });
  try { return await act(); } finally { tell({ answers: false }); }
}
export const isGone = (name: string): void => tell({ gone: [...now.gone, name] });
export const wantSignIn = (again: boolean): void => tell({ again });
/** As after an answer: what waits now, and not only when its time has come. */
export const lookAgain = (): void => { for (const each of running) each.again(); };

/** `changed`: it waits no more, and nothing was done. */
export async function answerDevice({ id, asked_at }: Returning, allow: boolean): Promise<"done" | "changed" | "locked" | "failed"> {
  try {
    const { ok, status } = await fetch(`${NODES}/answer`, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ id, decision: allow ? "allow" : "decline", asked_at }), signal: within(20_000) });
    return ok ? "done" : status === 404 ? "changed" : status === 423 ? "locked" : "failed";
  } catch { return "failed"; }
}
