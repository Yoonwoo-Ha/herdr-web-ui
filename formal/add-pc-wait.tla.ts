/**
 * Formal TLA-ts model of `AddPcWait` (`apps/web/src/lib/account/addPcWait.ts`).
 *
 * Imports and drives the production `AddPcWait` class directly, from a wait one press began. Every request it makes is
 * answered by an action of its own, with what is so then, and every timer it sets fires by one, so a poll, a check and a
 * listing of the same wait, another copy of the screen, another tab, a sign-out, another device's Add or No, Stop
 * waiting, a closed screen and the end of the thirty minutes fall between any two steps of each other.
 *
 * Verifies:
 * - `nothingWrongWasDone`, judged at every request and at every state shown:
 *   - the PC is asked to take an add only for the account signed in, only for a wait nobody stopped and that still runs, by
 *     a screen still open, and never beside another such question of the same screen, unless that one outlasted its deadline;
 *   - the PC is listed again under the same conditions, and by one of a tab's screens at a time;
 *   - "added" is said only of a PC in the account that waited, while that account is signed in, and "declined" only once the listing was taken away;
 *   - a wait that was stopped is never shown again.
 * - `aWaitGoesOnAndEnds`: an open screen that waits has its end, its polls and its checks ahead of it, and its next listing ahead
 *   or under way; one that says "Not finished yet" has its polls (`anUnfinishedAddIsAskedAbout`).
 * - `nothingRunsForNobody`: a screen that is closed, or shows no wait and no enrollment, has no such timer.
 *
 * Bounds (`BOUNDS`): each variant crosses what can fall between one another, and leaves the rest still. One screen: a poll
 * and a listing while the sign-in changes twice (`signs`); a check and a listing while a device adds or declines
 * (`devices`); two polls, or two listings, that fail or outlast their deadline (`polling`, `listing`); the thirty minutes
 * over among a poll and a check (`ending`) or a listing (`lapsing`); an add that is not finished yet (`settling`); a screen closed and opened again
 * while it polls (`reload`) or lists (`relisting`). Two screens: of one tab, listing (`copies`) or polling (`twins`), and of two (`tabs`). The clock stands still until the wait's end, and a
 * timer may fire at any moment before it, in any order: more orders than a real clock has.
 * The world changes only while a request is under way (`changes`): the class sees it through answers alone, so a change
 * before a timer fires is the same as one right after.
 * KNOWN, kept as it was before there was a class: a screen opened after the add reads the sign-in, then asks which PC
 * answers, and does not read the sign-in again; and one that said "Not finished yet" says "Added" without reading it. A
 * sign-in that changes right there gets the earlier account's "Added" (both are cases of AddThisPc.wait.test.tsx).
 * Left out: the presses (AddThisPc.tsx), the hidden page, a sign-in that just finished, listing IDs, and another PC
 * answering at the address (AddThisPc.wait.test.tsx and AccountSection.addThisPc.test.tsx have these). `list` stands for
 * `listThisPc`, which asks `running` and the stored sign-in right before it writes. An answer says what is so as it
 * arrives: what changes while it is on its way back is not told from what changes right after.
 *
 * Traceability: `apps/web/src/lib/account/addPcWait.ts`
 */
import { AddPcWait, AddPcWaitOver, AddPcWaitToken, type AddPcState, type AddPcWaitHost, type AddPcWaiting } from "../apps/web/src/lib/account/addPcWait.ts";

type Account = "a" | "b";
type Wide = "signs" | "devices" | "polling" | "listing" | "ending" | "lapsing" | "settling" | "copies" | "twins" | "tabs" | "reload" | "relisting";
type Spent = Record<"polls" | "checks" | "lists" | "signs" | "devices" | "joins" | "deadlines" | "fails" | "stops" | "closes" | "ends", number>;
const NONE: Spent = { polls: 0, checks: 0, lists: 0, signs: 0, devices: 0, joins: 0, deadlines: 0, fails: 0, stops: 0, closes: 0, ends: 0 };
const BOUNDS: Record<Wide, Spent & { readonly screens: 1 | 2; readonly tabs: 1 | 2 }> = {
  signs: { ...NONE, screens: 1, tabs: 1, polls: 1, lists: 1, signs: 2, stops: 1 },
  devices: { ...NONE, screens: 1, tabs: 1, checks: 1, lists: 1, devices: 1, joins: 1, stops: 1 },
  polling: { ...NONE, screens: 1, tabs: 1, polls: 2, signs: 1, devices: 1, deadlines: 1, fails: 1, stops: 1 },
  listing: { ...NONE, screens: 1, tabs: 1, lists: 2, signs: 1, devices: 1, deadlines: 1, fails: 1, stops: 1 },
  ending: { ...NONE, screens: 1, tabs: 1, polls: 1, checks: 1, ends: 1 },
  lapsing: { ...NONE, screens: 1, tabs: 1, polls: 1, lists: 1, ends: 1 },
  settling: { ...NONE, screens: 1, tabs: 1, polls: 3, signs: 1, joins: 1, fails: 1, closes: 1 },
  copies: { ...NONE, screens: 2, tabs: 1, lists: 2, stops: 1, closes: 1 },
  twins: { ...NONE, screens: 2, tabs: 1, polls: 2, stops: 1 },
  tabs: { ...NONE, screens: 2, tabs: 2, polls: 2, devices: 1, stops: 1 },
  reload: { ...NONE, screens: 1, tabs: 1, polls: 1, signs: 1, joins: 1, closes: 1 },
  relisting: { ...NONE, screens: 1, tabs: 1, lists: 1, devices: 1, stops: 1, closes: 1 },
};

const UNTIL = 30 * 60_000;
const POLL_MS = 3_000;
const CHECK_MS = 30_000;
const ANSWER_DEADLINE_MS = 10_000;
const LIST_DEADLINE_MS = 60_000;

interface Tab { kept: AddPcWaiting | null; readonly ears: ((kept: AddPcWaiting | null) => void)[]; stopped: boolean }
interface Request { readonly what: "take" | "list" | "listed" | "membership" | "watching" | "sign-in" | "answers" | "find"; readonly settle: () => void; readonly fail: () => void; outlasted: boolean }
interface Timer { readonly run: () => void; readonly ms: number; readonly every: boolean }
interface Screen { readonly wait: AddPcWait; readonly tab: Tab; readonly requests: Request[]; readonly timers: Timer[]; readonly ends: (() => void)[]; open: boolean; shown: AddPcState["kind"]; signedInAs: Account | null }

let wide: Wide | null = null;
let stored: Account | null = "a";
let pcIn: Account | null = null;
let enrolling = false;
/** the account's listing of this PC, and whether another device pressed Add on it */
let row = true;
let approved = false;
let clock = 0;
const spent: Spent = { ...NONE };
const tabs: Tab[] = [];
const screens: Screen[] = [];
let violation: string | null = null;

const spend = (what: keyof typeof spent): boolean => {
  if (wide === null || spent[what] >= BOUNDS[wide][what]) return false;
  spent[what] += 1;
  return true;
};
/** Something outside the class changes, while a request that may tell of it is under way. */
const changes = (what: "signs" | "devices" | "joins"): boolean => screens.some(({ requests }) => requests.length > 0) && spend(what);

/** Whether `screen` may still act for its wait. */
function acts(screen: Screen, what: string): void {
  if (!screen.open) violation ??= `${what} by a closed screen`;
  if (screen.tab.stopped) violation ??= `${what} for a wait that was stopped`;
  if (screen.wait.get().kind !== "waiting") violation ??= `${what} by a screen that waits no more`;
  if (stored !== "a") violation ??= `${what} for an account that is not signed in`;
}

function openScreen(tab: Tab, mark: AddPcWaiting | null): void {
  const requests: Request[] = [];
  const timers: Timer[] = [];
  const asks = <T>(what: Request["what"], answer: () => T | Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    requests.push({ what, outlasted: false, fail: () => { reject(new Error("503")); }, settle: () => { try { resolve(answer()); } catch (error) { reject(error as Error); } } });
  });
  /** What was written, on its way back: a request of its own, so what comes between is seen. */
  const back = <T>(value: T): Promise<T> => asks("listed", () => value);
  const sets = (timer: Timer): (() => void) => {
    timers.push(timer);
    return () => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); };
  };
  const host: AddPcWaitHost = {
    membership: () => asks("membership", () => ({ account: pcIn, enrolling })),
    watching: () => asks("watching", () => false),
    refused: () => false,
    signedInAs: () => asks("sign-in", () => { screen.signedInAs = stored; return stored ?? undefined; }),
    answers: () => asks("answers", () => true),
    take: () => {
      acts(screen, "an add taken");
      if (requests.some((other) => other.what === "take" && !other.outlasted)) violation ??= "two adds asked for at once";
      return asks("take", () => {
        if (pcIn !== null) return "in-account";
        if (!approved) return "none";
        pcIn = "a";
        return "added";
      });
    },
    find: () => asks("find", () => stored === "a" ? { present: row } : null),
    list: (name, wait) => {
      if (screens.some((other) => other.tab === tab && other.requests.some((request) => (request.what === "list" || request.what === "listed") && !request.outlasted))) violation ??= "one tab lists the PC twice at once";
      return asks("list", () => {
        if (!wait.running()) throw new AddPcWaitOver("ended");
        if (stored !== wait.account) throw new AddPcWaitOver("sign-in");
        if (pcIn !== null) return { name, serverId: wait.serverId, account: stored, membership: { account: pcIn, enrolling } };
        if (!row) throw new AddPcWaitOver("declined");
        // written now: a copy of the screen that went leaves its listing to the tab's other one
        if (tab.stopped) violation ??= "the PC listed again for a wait that was stopped";
        if (!screen.open) violation ??= "the PC listed again by a closed screen";
        if (screen.wait.get().kind !== "waiting") violation ??= "the PC listed again by a screen that waits no more";
        return back({ name, serverId: wait.serverId, account: stored });
      });
    },
    pagePc: () => null,
    kept: () => tab.kept,
    keep: (kept) => {
      if (kept !== null && tab.stopped) violation ??= "a wait kept again after it was stopped";
      tab.kept = kept; 
      for (const heard of [...tab.ears]) heard(kept);
    },
    hear: (heard) => { tab.ears.push(heard); return () => { tab.ears.splice(tab.ears.indexOf(heard), 1); }; },
    hidden: () => false,
    turned: () => () => {},
    now: () => clock,
    later: (run, ms) => { const timer: Timer = { ms, every: false, run: () => { timers.splice(timers.indexOf(timer), 1); run(); } }; return sets(timer); },
    every: (run, ms) => sets({ run, ms, every: true }),
    pollMs: POLL_MS,
  };
  const wait = new AddPcWait(host);
  const screen: Screen = { wait, tab, requests, timers, open: true, ends: [], shown: "hidden", signedInAs: null };
  screens.push(screen);
  wait.watch(() => {
    const shown = wait.get();
    if (shown.kind === "waiting" && tab.stopped) violation ??= "a wait shown after it was stopped";
    // "Not finished yet" is asked about again (`anUnfinishedAddIsAskedAbout`): an account the PC left meanwhile is put right then
    if (shown.kind === "done" && !shown.enrolling && shown.account !== pcIn) violation ??= "a PC said to be added to an account it is not in";
    // KNOWN: a screen that waited says it for the account signed in; one opened since, for the account it read before it asked which PC answers
    if (shown.kind === "done" && screen.shown !== "done" && shown.account !== (screen.shown === "waiting" ? stored : screen.signedInAs)) violation ??= "a PC said to be added to an account that is not signed in";
    screen.shown = shown.kind;
    if (shown.kind === "declined" && row) violation ??= "a listing nobody took away said to be declined";
    if (shown.kind === "expired" && clock < UNTIL) violation ??= "a wait ended before its time";
  });
  screen.ends.push(wait.open({ opensAll: () => true, listed: () => {}, signedIn: () => {} }));
  if (mark === null) screen.ends.push(wait.resume(() => null));
  else wait.show({ kind: "waiting", mark, resumed: false });
}

export const explore = (more: Wide): void => {
  if (wide !== null) return;
  wide = more;
  for (let n = 0; n < BOUNDS[more].tabs; n += 1) {
    tabs.push({ stopped: false, ears: [], kept: { name: "desk", until: UNTIL, serverId: "srv", account: "a", listedAt: 0, listed: true, token: new AddPcWaitToken() } });
  }
  for (let n = 0; n < BOUNDS[more].screens; n += 1) {
    const tab = tabs[n % tabs.length]!;
    openScreen(tab, tab.kept);
  }
};

const fire = (which: 0 | 1, of: (timer: Timer) => boolean, what?: "polls" | "checks" | "lists"): void => {
  const timer = screens[which]?.timers.find(of);
  if (timer === undefined || (what !== undefined && !spend(what))) return;
  timer.run();
};
const isEnd = (timer: Timer): boolean => !timer.every && timer.ms === UNTIL;
/** a listing is due in nine minutes, or half a minute after one that failed */
const isListing = (timer: Timer): boolean => !timer.every && (timer.ms === 9 * 60_000 || timer.ms === CHECK_MS);

export const polls = (which: 0 | 1): void => { fire(which, (timer) => timer.ms === POLL_MS, "polls"); };
export const checks = (which: 0 | 1): void => { fire(which, (timer) => timer.every && timer.ms === CHECK_MS, "checks"); };
export const listsAgain = (which: 0 | 1): void => { fire(which, isListing, "lists"); };
export const ends = (which: 0 | 1): void => { if (clock >= UNTIL) fire(which, isEnd); };
/** The thirty minutes are over. */
export const timePasses = (): void => { if (clock === 0 && spend("ends")) clock = UNTIL; };

/** The deadline of what is under way passes: its answer may still come. */
export const outlasts = (of: "answer" | "listing"): void => {
  const ms = of === "answer" ? ANSWER_DEADLINE_MS : LIST_DEADLINE_MS;
  const screen = screens[0];
  if (screen === undefined || !screen.timers.some((timer) => timer.ms === ms) || !spend("deadlines")) return;
  for (const request of screen.requests) if ((of === "answer" ? request.what === "take" : request.what === "list" || request.what === "listed")) request.outlasted = true;
  fire(0, (timer) => timer.ms === ms);
};

export const answers = (which: 0 | 1, request: 0 | 1 | 2, ok: boolean): void => {
  const open = screens[which]?.requests;
  const asked = open?.[request];
  if (open === undefined || asked === undefined || (!ok && !spend("fails"))) return;
  open.splice(request, 1);
  if (!ok) { asked.fail(); return; }
  asked.settle();
  const back = open.at(-1);
  if (asked.outlasted && back?.what === "listed") back.outlasted = true;
};

export const signsIn = (next: "b" | "a" | null): void => { if (next !== stored && changes("signs")) stored = next; };
/** Another device of the account presses Add, or No. */
export const deviceAdds = (): void => { if (row && !approved && changes("devices")) approved = true; };
export const deviceDeclines = (): void => { if (row && !approved && changes("devices")) row = false; };
/** The PC joins an account by another way: another tab's press, or a device's. */
export const joinsElsewhere = (account: Account, still: boolean): void => {
  if (pcIn !== null || (still && wide !== "settling") || !changes("joins")) return;
  pcIn = account;
  enrolling = still;
};

/** The device that added the PC finishes its enrollment, or leaves the account before it does. */
export const enrollmentEnds = (left: boolean): void => {
  if (!enrolling || !screens.some(({ requests }) => requests.length > 0)) return;
  enrolling = false;
  if (left) pcIn = null;
};

export const stops = (which: 0 | 1): void => {
  const screen = screens[which];
  if (screen === undefined || !screen.open || screen.wait.get().kind !== "waiting" || screen.tab.stopped || !spend("stops")) return;
  screen.tab.stopped = true;
  screen.wait.stop();
};
export const closes = (which: 0 | 1): void => {
  const screen = screens[which];
  if (screen === undefined || !screen.open || !spend("closes")) return;
  screen.open = false;
  for (const end of screen.ends) end();
};
/** Settings opens again, in the place of the screen that closed. */
export const opensAgain = (): void => {
  if ((wide !== "reload" && wide !== "relisting") || screens.length > 1 || screens[0]!.open) return;
  openScreen(tabs[0]!, null);
};

export const nothingWrongWasDone = (): boolean => violation === null;
export const aWaitGoesOnAndEnds = (): boolean => screens.every(({ open, wait, timers }) => !open || wait.get().kind !== "waiting" || (
  timers.some(isEnd) && timers.some((timer) => timer.ms === POLL_MS) && timers.some((timer) => timer.every && timer.ms === CHECK_MS)
  && timers.some((timer) => isListing(timer) || timer.ms === LIST_DEADLINE_MS)));
export const anUnfinishedAddIsAskedAbout = (): boolean => screens.every(({ open, wait, timers }) => {
  const shown = wait.get();
  return !open || shown.kind !== "done" || !shown.enrolling || timers.some((timer) => timer.every && timer.ms === POLL_MS);
});
export const nothingRunsForNobody = (): boolean => screens.every(({ open, wait, timers }) => {
  const shown = wait.get();
  if (open && (shown.kind === "waiting" || shown.kind === "hidden" || (shown.kind === "done" && shown.enrolling))) return true;
  return !timers.some((timer) => timer.every || isEnd(timer) || isListing(timer));
});
