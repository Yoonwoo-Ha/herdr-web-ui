/**
 * Formal TLA-ts model of `AccountList` (`apps/web/src/lib/account/accountList.ts`).
 *
 * Imports and drives the production `AccountList` class directly, around one list that two places show. The stored
 * sign-in is read by one action and the account service answers by another, so a sign-out, another sign-in, the word of
 * either from its tab, another call and the end of a read's hold fall between any two steps of a read.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every list shown, every request and every call answered:
 *   - a list is shown only as the answer to the sign-in stored when it came (or before a change this tab is still to
 *     hear of or to read), and never replaced by an older answer;
 *   - a read that fails keeps the list shown for that account;
 *   - a stored sign-in that cannot be read changes nothing shown but that the read failed;
 *   - the service is asked for one sign-in once at a time, unless the read before it outlasted its hold or the list
 *     went on to another sign-in or none since (it comes back to one only where reads of the stored sign-in overtake
 *     each other, for the change still to be heard of);
 *   - a call is answered with what a request made after it said, with the end of the sign-in, or while such a request
 *     is on its way for a sign-in stored since.
 * - `anotherAccountsListIsGone`: once a change of the stored sign-in was heard, or a call came after it, and the store
 *   answered, the list shown is the stored one's, or being read for it: another account's goes before the service answers.
 * - `everyCallIsAnswered`: once nothing is under way, no call waits and no timer is left.
 *
 * Bounds: 3 calls under one sign-in; or 2 calls with 2 changes of the stored sign-in (signed out, a second sign-in to
 * the account, another account) this tab never hears of; or 2 calls with 1 such change and 1 hold that ends; or 1 call
 * with 2 changes it hears of; or the same (signed out and another account only) where any of the three oldest reads of
 * the stored sign-in answers next, with what was stored as it began; or 1 call with 1 change it hears of and 1 read of
 * the stored sign-in that fails, after which the list may stay as it was until the stored sign-in is read again.
 * `same` stands for `sameSignIn` (`packages/account/service-wire.ts`). Left out: the list's last reader leaving (accountList.test.ts).
 *
 * Traceability: `apps/web/src/lib/account/accountList.ts`, `apps/web/src/lib/account/accountLists.ts`
 */
import { AccountList, type AccountRead } from "../apps/web/src/lib/account/accountList.ts";
import type { AccountSession } from "../packages/account/store.ts";

type SignIn = "a1" | "a2" | "b1";
/** What the service answered: whose list, and which request it answers. */
interface Answer { readonly account: string; readonly asked: number }

const session = (signIn: SignIn): AccountSession =>
  ({ account: signIn[0], sign_in_id: signIn, refresh_token: signIn }) as unknown as AccountSession;

/** what this run has more of (`explore`): calls for the list, changes of the sign-in, a read that outlasts its hold, changes this tab hears of, reads of the sign-in that overtake each other, or a sign-in that cannot be read */
type Wide = "calls" | "changes" | "hold" | "heard" | "overlap" | "storage";
const BOUNDS = {
  calls: { calls: 3, changes: 0, holds: 0, hears: false, unreadable: 0 },
  changes: { calls: 2, changes: 2, holds: 0, hears: false, unreadable: 0 },
  hold: { calls: 2, changes: 1, holds: 1, hears: false, unreadable: 0 },
  heard: { calls: 1, changes: 2, holds: 0, hears: true, unreadable: 0 },
  overlap: { calls: 1, changes: 2, holds: 0, hears: true, unreadable: 0 },
  storage: { calls: 1, changes: 1, holds: 0, hears: true, unreadable: 1 },
} as const satisfies Record<Wide, unknown>;
let wide: Wide | null = null;
let stored: SignIn | null = "a1";
let changes = 0;
let calls = 0;
let waiting = 0;
let asked = 0;
let outlasting = 0;
/** changes of the stored sign-in whose word is still on its way to this tab */
let unheard = 0;
/** the stored sign-in was changed since the last call, and this tab never hears of it: nothing reads the list for it yet */
let unread = false;
let unreadable = 0;
/** the last read of the stored sign-in failed: whose it is now is not known */
let blind = false;
const noStorage = new Error("no storage");
const ears: (() => void)[] = [];
/** `began`: what was stored as the read began, kept only where that is what it says */
const storeReads: { readonly began: SignIn | null; readonly settle: (ok: boolean, says: SignIn | null) => void }[] = [];
/** `outlasted`: its hold ended, or the list went on to another sign-in or none, so another request may stand beside it */
const requests: { readonly n: number; readonly signIn: SignIn; readonly settle: (ok: boolean) => void; outlasted: boolean }[] = [];
const timers: (() => void)[] = [];
const outlast = (of: (signIn: SignIn) => boolean): void => { for (const request of requests) if (of(request.signIn)) request.outlasted = true; };
let known: Answer | null = null;
let last: AccountRead<Answer> | null = null;
let violation: string | null = null;

const list = new AccountList<Answer>(
  (of) => new Promise((resolve, reject) => {
    const n = ++asked;
    const signIn = of.sign_in_id as SignIn;
    if (requests.some((other) => other.signIn === signIn && !other.outlasted)) violation ??= `request ${String(n)} beside another of ${signIn}`;
    outlast((other) => other !== signIn);
    requests.push({ n, signIn, outlasted: false, settle: (ok) => { if (ok) resolve({ account: of.account, asked: n }); else reject(new Error("503")); } });
  }),
  {
    signIn: () => new Promise((resolve, reject) => { storeReads.push({ began: wide === "overlap" ? stored : null, settle: (ok, says) => { if (ok) resolve(says === null ? undefined : session(says)); else reject(noStorage); } }); }),
    hear: (heard) => { ears.push(heard); return () => { ears.splice(ears.indexOf(heard), 1); }; },
    same: (a, b) => a.sign_in_id === b.sign_in_id,
    now: () => 0,
    later: (run) => {
      timers.push(run);
      return () => { const at = timers.indexOf(run); if (at >= 0) timers.splice(at, 1); };
    },
  },
);

function judge(read: AccountRead<Answer> | null): void {
  const before = last;
  last = read;
  if (read === null) { known = null; return; }
  if (read.error === noStorage) {
    if (read.session?.sign_in_id !== before?.session?.sign_in_id || read.value?.asked !== before?.value?.asked) violation ??= "a sign-in that could not be read changed the list";
    return;
  }
  const toRead = wide === "overlap" && (unheard > 0 || storeReads.length > 0);
  if ((read.session?.sign_in_id ?? null) !== stored && !toRead) violation ??= "a list was shown for a sign-in that is not the stored one";
  if (read.session === undefined) {
    outlast(() => true);
    known = null;
    return;
  }
  if (read.value !== undefined && read.value.account !== read.session.account) violation ??= "another account's list was shown";
  if (read.error === undefined) {
    if (known !== null && read.value !== undefined && read.value.asked < known.asked) violation ??= "an older answer took a newer one's place";
    known = read.value ?? null;
  } else if (read.value?.asked !== known?.asked) violation ??= "a failed read changed the list";
}
list.watch(() => { judge(list.get()); });

export const explore = (more: Wide): void => { wide ??= more; };

export const call = (): void => {
  if (wide === null || calls >= BOUNDS[wide].calls) return;
  calls += 1;
  waiting += 1;
  unread = false;
  const before = asked;
  void list.read().then((read) => {
    waiting -= 1;
    if (read === null) violation ??= "a call was answered with nothing read";
    // a list with neither is on its way, for a sign-in stored since the call's own read ended
    else if (read.session !== undefined && read.error === undefined && (read.value?.asked ?? asked) <= before) violation ??= "a call was answered by an earlier request";
  });
};

/** The oldest read of the stored sign-in is answered, as it is now, or fails. */
export const storeAnswers = (ok: boolean): void => {
  if (wide === null || wide === "overlap" || storeReads.length === 0 || (!ok && unreadable >= BOUNDS[wide].unreadable)) return;
  if (!ok) unreadable += 1;
  blind = !ok;
  storeReads.shift()!.settle(ok, stored);
};

/** One of the three oldest reads of the stored sign-in is answered, with what was stored as it began. */
export const storeAnswersLate = (which: 0 | 1 | 2): void => {
  if (wide !== "overlap" || which >= storeReads.length) return;
  const [read] = storeReads.splice(which, 1);
  read!.settle(true, read!.began);
};

export const serviceAnswers = (which: 0 | 1, ok: boolean): void => {
  const request = requests[which];
  if (request === undefined) return;
  requests.splice(which, 1);
  request.settle(ok);
};

export const holdEnds = (): void => {
  if (wide === null || outlasting >= BOUNDS[wide].holds || timers.length === 0) return;
  outlasting += 1;
  outlast(() => true);
  timers.shift()!();
};

/** Signed out, or in again: a sign-in that ended never comes back, a new one has an id of its own. */
export const storeSignIn = (next: "a2" | "b1" | null): void => {
  if (wide === null || changes >= BOUNDS[wide].changes || next === stored || (wide === "overlap" && next === "a2")) return;
  changes += 1;
  stored = next;
  if (BOUNDS[wide].hears) unheard += 1; else unread = true;
};

/** The word of a change reaches this tab. */
export const signInHeard = (): void => {
  if (unheard === 0) return;
  unheard -= 1;
  for (const heard of [...ears]) heard();
};

const idle = (): boolean => storeReads.length === 0 && requests.length === 0;

export const nothingWrongWasSeen = (): boolean => violation === null;
export const everyCallIsAnswered = (): boolean => !idle() || (waiting === 0 && timers.length === 0);
export const anotherAccountsListIsGone = (): boolean => {
  if (storeReads.length > 0 || unheard > 0 || unread || blind) return true;
  const read = list.get();
  if (read === null) return calls === 0 || requests.length > 0;
  // no account's list at all: the first read could not tell whose it was
  if (read.session === undefined && read.error === noStorage) return true;
  return read.session?.account === stored?.[0];
};
