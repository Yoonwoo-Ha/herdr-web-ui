/**
 * Formal TLA-ts model of `ReadAgain` (`apps/host/account/read-again.ts`): when a PC reads its account again before the
 * periodic read, five minutes later.
 *
 * Drives the production class as `AccountMailbox` does: one read runs at a time, whoever asked for it, and each is told
 * to `ended`. A read the class asks for starts after that call, so after the one under way (`requestFreshPull`). A read
 * sees the account as it was when it began. The account changes only while the relay link is away, which is when nobody
 * can tell this PC; the network comes and goes with the link or without it.
 *
 * Verifies:
 * - `backIsOwedARead`: a link that came back has a read due, waiting or under way that began since, until one was answered.
 * - `anUnansweredReadIsOwedAnother`: after a read that got no answer another is due, waiting or under way, until the
 *   pauses reached the periodic read.
 * - `atMostOneTimer`: however many ends and returns, one read is due at most.
 * - `noReadAfterStop`: a stopped mailbox starts nothing and leaves no timer.
 * - `aChangeIsRead`: a change made while the link was away is read, once the link and the network stay, with no help of
 *   the periodic read.
 *
 * Bounds: 2 losses of the link, 2 reads asked for by others (the periodic one, a sign-in), 2 unanswered reads before
 * the network stays, 1 stop.
 * Left out: the lengths of the pauses (the tests have them), Retry-After, and what a read does with its answer.
 *
 * Traceability: `apps/host/account/read-again.ts`, `apps/host/account/mailbox.ts`, `apps/host/relay/link.ts`
 */
import { ReadAgain } from "../apps/host/account/read-again.ts";

let timers: (() => void)[] = [];
let link = true;
let losses = 0;
let others = 0;
let failures = 0;
let stopped = false;
/** The account changed and no answered read saw it. */
let unseen = false;
/** The link came back and no read that began since was answered. */
let owedForBack = false;
/** The last read got no answer. */
let failed = false;
/** The read under way: whether it began after the link's last return, and after the account's last change. */
let running: { sinceBack: boolean; sinceChange: boolean } | null = null;
/** A read the class asked for waits for the one under way. */
let waiting = false;
let startedAfterStop = false;

const again = new ReadAgain({
  clock: () => ({
    now: () => 0,
    setTimeout: (run: () => void) => {
      timers.push(run);
      return () => { timers = timers.filter((other) => other !== run); };
    },
  }),
  random: () => 0.5,
  read: () => {
    if (stopped) startedAfterStop = true;
    if (running === null) begin();
    else waiting = true;
  },
});

function begin(): void {
  running = { sinceBack: true, sinceChange: true };
}

/** @fair */
export const fire = (): void => {
  const run = timers[0];
  if (run === undefined) return;
  timers = timers.slice(1);
  run();
};

/** The periodic read, or one a sign-in asked for. */
export const otherRead = (): void => {
  if (running !== null || stopped || others >= 2) return;
  others++;
  begin();
};

/** @fair */
export const answered = (): void => {
  if (running === null) return;
  if (running.sinceBack) owedForBack = false;
  if (running.sinceChange) unseen = false;
  failed = false;
  end(true);
};

export const unanswered = (): void => {
  if (running === null || failures >= 2) return;
  failures++;
  failed = true;
  end(false);
};

function end(answer: boolean): void {
  running = null;
  again.ended(answer);
  if (!waiting) return;
  waiting = false;
  if (!stopped) begin();
}

export const loseLink = (accountChanges: boolean): void => {
  if (!link || losses >= 2) return;
  link = false;
  losses++;
  if (!accountChanges) return;
  unseen = true;
  if (running !== null) running.sinceChange = false;
};

/** @fair */
export const linkBack = (): void => {
  if (link) return;
  link = true;
  owedForBack = true;
  if (running !== null) running.sinceBack = false;
  again.linkBack();
};

export const stop = (): void => {
  if (stopped) return;
  stopped = true;
  again.stop();
};

const owed = (): boolean => timers.length > 0 || waiting;

export const backIsOwedARead = (): boolean => !owedForBack || stopped || owed() || running?.sinceBack === true;
export const anUnansweredReadIsOwedAnother = (): boolean => !failed || stopped || owed() || running !== null;
export const atMostOneTimer = (): boolean => timers.length <= 1;
export const noReadAfterStop = (): boolean => !startedAfterStop && !(stopped && timers.length > 0);

const _seenOrStopped = (): boolean => !unseen || stopped;
void _seenOrStopped;
/** @leadsTo _seenOrStopped */
export const aChangeIsRead = (): boolean => unseen;
