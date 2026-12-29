/**
 * Formal TLA-ts model of `endOtherSubscriptions` (`apps/web/bridge/lib/pushElsewhere.ts`).
 *
 * Imports and drives the production function directly, from the page of PC a. Alerts are one switch for the site, turned
 * on either page and heard by the other later, while the browser holds a subscription for each PC. The page of PC b may
 * open at any moment: it ends or makes its own subscription, in turn, as `apps/web/src/lib/useNotifications.ts` and `push.ts` do.
 * The browser answers each question of page a by an action of its own, so a turn of the switch, b's own work and a
 * second look of page a fall between any two of them, and it may once fail to end a subscription.
 *
 * Verifies:
 * - `nothingWrongWasDone`: page a ends another PC's subscription only while its alerts are off, and never its own there.
 * - `offReachesEveryPc`: with alerts off, once both pages came back into view and are done, no PC has a subscription.
 * - `onComesBackWhereAPageIsOpen`: with alerts on, once both came back and are done, b's open page has one its PC knows.
 *
 * Bounds: 2 PCs, 3 turns of the switch, 1 refusal by the browser, 2 looks. By hand: page b's work and what a page does as
 * it comes back into view. Left out: a PC that does not answer (useNotifications.hook.test.ts), the service worker that
 * replaces a subscription (push.test.ts, push-rotation.test.ts), and the phone app, which keeps one for each page origin.
 *
 * Traceability: `apps/web/bridge/lib/pushElsewhere.ts`, `apps/web/src/lib/useNotifications.ts`
 */
import { endOtherSubscriptions, type PushHolder } from "../apps/web/bridge/lib/pushElsewhere.ts";

const TURNS = 3;
const LOOKS = 2;
const scopeOf = (id: string): string => `https://app.test/s/${id.repeat(32)}/`;

let bOpen = false;
let on = true;
const heard = { a: true, b: true };
let turns = 0;
let looks = 0;
let refusals = 0;
/** the subscription the browser holds for PC b (0: none), and the one that PC was told */
let held = 1;
let told = 1;
let made = 1;
/** what page b still has to do, in turn, and what it read for the first of them */
const work: ("make" | "end")[] = [];
let read: number | null = null;
/** what page a asked the browser */
const asked: { readonly what: "read" | "end"; readonly settle: (done: boolean) => void }[] = [];
/** both pages came back into view after the last change */
let seenAgain = false;
let violation: string | null = null;

const idle = (): boolean => asked.length === 0 && work.length === 0 && heard.a === on && (!bOpen || heard.b === on);

const holders: readonly PushHolder[] = [
  { scope: scopeOf("a"), pushManager: { getSubscription: () => { violation ??= "the page's own subscription ended without its PC told"; return Promise.resolve(null); } } },
  { scope: scopeOf("b"), pushManager: {
    getSubscription: () => new Promise((resolve) => { asked.push({ what: "read", settle: () => { resolve(held === 0 ? null : { unsubscribe: () => {
      if (heard.a) violation ??= "another PC's subscription ended with alerts on";
      return new Promise((ended) => { asked.push({ what: "end", settle: (done) => { if (done) held = 0; ended(done); } }); });
    } }); } }); }),
  } },
];

function endOthers(): void {
  if (!heard.a) void endOtherSubscriptions(holders, scopeOf("a"), () => !heard.a);
}

export const turn = (page: "a" | "b"): void => {
  if (turns >= TURNS || heard[page] !== on || (page === "b" && !bOpen)) return;
  turns += 1;
  on = !on;
  seenAgain = false;
  hears(page);
};

function hears(page: "a" | "b"): void {
  heard[page] = on;
  if (page === "a") endOthers();
  else work.push(on ? "make" : "end");
}

/** The page of PC b opens with the switch as it is now, and does what its start does. */
export const bOpens = (): void => {
  if (bOpen) return;
  bOpen = true;
  seenAgain = false;
  hears("b");
};

export const hear = (page: "a" | "b"): void => {
  if (heard[page] === on || (page === "b" && !bOpen)) return;
  hears(page);
};

export const browserAnswers = (which: "older" | "newer", done: boolean): void => {
  if (asked.length < (which === "older" ? 1 : 2)) return;
  const request = which === "older" ? asked[0]! : asked.at(-1)!;
  if (!done) {
    if (request.what === "read" || refusals > 0) return;
    refusals += 1;
    seenAgain = false;
  }
  asked.splice(asked.indexOf(request), 1);
  request.settle(done);
};

export const pageBWorks = (): void => {
  const next = work[0];
  if (next === undefined) return;
  if (read === null) { read = held; return; }
  if (next === "end") held = 0;
  else {
    if (read === 0) { made += 1; held = made; read = made; }
    told = read;
  }
  read = null;
  work.shift();
};

/** Both pages are in view once what was under way is over: a page does then what is left to do. */
export const comeBack = (): void => {
  if (!idle() || seenAgain || looks >= LOOKS + refusals) return;
  looks += 1;
  seenAgain = true;
  endOthers();
  if (bOpen && !on) work.push("end");
  else if (bOpen && held === 0) work.push("make");
};

const rested = (): boolean => seenAgain && idle();

export const nothingWrongWasDone = (): boolean => violation === null;
export const offReachesEveryPc = (): boolean => !rested() || on || held === 0;
export const onComesBackWhereAPageIsOpen = (): boolean => !rested() || !on || !bOpen || (held !== 0 && told === held);
