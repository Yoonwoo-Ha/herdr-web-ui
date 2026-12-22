import type { AccountSession } from "../../../../../packages/account/store.ts";
import type { AccountListingLookup, ListedFor, ListedPc } from "./addThisPc.ts";

/** The directory entry a wait keeps is listed anew a minute before the account's devices stop showing it. */
export const RELIST_MS = 9 * 60_000;
/** A wait checks its PC, its sign-in and its listing this often, and lists the PC again as soon after a listing that failed. */
export const REOPEN_MS = 30_000;
/** How long one press keeps this PC waiting: after it nothing is asked until the person presses again. */
export const WAITING_MS = 30 * 60_000;
export const ANSWER_MS = 10_000;
/** How long a sign-in that just finished here is still listed by itself while this PC's account cannot be read. */
export const SIGNED_IN_RETRY_MS = 60_000;

/** Identity token for a waiting Add-this-PC session shared across mounted copies in the same tab. */
export class AddPcWaitToken {}

/**
 * A waiting Add this PC screen, as its tab keeps it for a reload. It is one PC's wait under one account:
 * a tab that now shows another PC, or is signed in to another account, never resumes it.
 */
export interface AddPcWaiting {
  readonly name: string;
  readonly until: number;
  readonly serverId: string;
  readonly account: string;
  readonly listedAt: number;
  readonly waitMinutes?: number;
  readonly listed?: true;
  readonly listingId?: string;
  readonly token: AddPcWaitToken;
}

export class AddPcWaitOver extends Error {
  constructor(readonly why: "pc" | "sign-in" | "ended" | "declined") {
    super(`The wait to add this PC is over: ${why}`);
    this.name = "AddPcWaitOver";
  }
}

/**
 * A sign-in that just finished on the screen, as AccountSection hands it to Add this PC once. `adds`: the button
 * that began it said it adds this PC ("Sign in and add this PC"); only then is the PC listed without another press.
 */
export interface SignedInHere { readonly account: string; readonly adds: boolean }

export type AddPcState =
  | { kind: "hidden" }
  | { kind: "offer" }
  | { kind: "adding" }
  /** another PC of the account goes by this PC's name (`taken`): the person names this one, then the listing goes on as `as` would have */
  | { kind: "name-taken"; taken: string; as: string | null }
  /**
   * that listing found the relay off: one button turns it on and lists, under `account` (the sign-in that just
   * finished) and no other; `error`: why the last press did neither
   */
  | { kind: "relay-off"; account: string; error: string | null }
  /** `mark`: the wait as its tab keeps it; `resumed`: taken up after a reload */
  | { kind: "waiting"; mark: AddPcWaiting; resumed: boolean }
  | { kind: "expired"; readonly minutes?: number; readonly lapsed?: true }
  /** another device of the account denied the request (removed its listing): the PC is not added, and a press asks anew */
  | { kind: "declined" }
  /** `enrolling`: the device that added the PC has not let the account's other devices in yet */
  | { kind: "done"; account: string; enrolling: boolean }
  /**
   * `again`: the listing was refused for the sign-in itself (an old one with no key to prove): this page's own sign-in
   * again, offered in place for `from` (the sign-in stored then), under way (`link`: the page a browser would not open), and
   * then the same press with the fresh one
   */
  | { kind: "error"; message: string; again?: { readonly from: AccountSession; readonly step: "offered" | "signing-in"; readonly link: string | null } };

/** What the wait asks of the PC, the account service and the page (addThisPc.ts, addPcWaitHost). */
export interface AddPcWaitHost {
  /** the account this PC is in, and whether its first member still enrolls it */
  readonly membership: () => Promise<{ readonly account: string | null; readonly enrolling: boolean }>;
  /** whether the PC lets this browser only watch it */
  readonly watching: () => Promise<boolean>;
  /** whether the PC refused this browser its account, which it will again */
  readonly refused: (error: unknown) => boolean;
  /** the account of the sign-in stored now */
  readonly signedInAs: () => Promise<string | undefined>;
  /** whether the PC that answers this page is that one */
  readonly answers: (serverId: string) => Promise<boolean>;
  /** takes the add another device approved, if one did */
  readonly take: (account: string) => Promise<"added" | "none" | "expired" | "in-account" | "unavailable">;
  readonly find: (serverId: string, account: string, listingId?: string) => Promise<AccountListingLookup>;
  /** lists the PC again for a wait, under the name it was listed by */
  readonly list: (name: string, wait: ListedFor) => Promise<ListedPc>;
  /** the PC this page is for, where its address names one */
  readonly pagePc: () => string | null;
  /** the wait this tab keeps, for all its screens */
  readonly kept: () => AddPcWaiting | null;
  readonly keep: (waiting: AddPcWaiting | null) => void;
  readonly hear: (heard: (waiting: AddPcWaiting | null) => void) => () => void;
  readonly hidden: () => boolean;
  /** calls `turned` whenever the page is hidden or shows again; answers how to stop */
  readonly turned: (turned: () => void) => () => void;
  readonly now: () => number;
  /** runs `run` after `ms`; answers how to call it off */
  readonly later: (run: () => void, ms: number) => () => void;
  /** runs `run` every `ms` until called off */
  readonly every: (run: () => void, ms: number) => () => void;
  readonly pollMs: number;
}

/** What the screen around the wait is asked, as it is when asked. */
export interface AddPcWaitScreen {
  /** this PC lists account-opens-all/1 now: only then is an add another device approved taken */
  readonly opensAll: () => boolean;
  /** the PC was listed or added: the account's lists are worth another read */
  readonly listed: () => void;
  /** goes on from a sign-in that just finished on this screen: adds this PC, or offers to */
  readonly signedIn: (fresh: SignedInHere) => void;
}

export const warned = (what: string) => (error: unknown): void => console.warn(what, error instanceof Error ? error.name : error);

const offering = (state: AddPcState): boolean => state.kind === "offer" || state.kind === "expired" || state.kind === "declined" || state.kind === "error" || state.kind === "relay-off";

function expiredStateOf(mark: AddPcWaiting): AddPcState {
  if (mark.waitMinutes === 0) return { kind: "expired", lapsed: true };
  if (mark.waitMinutes !== undefined) return { kind: "expired", minutes: mark.waitMinutes };
  return { kind: "expired" };
}

/** The listing under way for a wait: its tab's copies of the screen wait for the same one. */
let relistOnItsWay: { readonly token: AddPcWaitToken; readonly listed: Promise<ListedPc> } | null = null;

const nothing = (): void => undefined;

/**
 * What one Add this PC screen shows, and the wait behind it (docs/account.md, "Adding a PC"). Each state runs what belongs
 * to it, and ends it as the next one comes:
 * - while it offers the button, a wait another copy of the screen begins is taken up;
 * - while it waits, it asks the PC for the add every few seconds, checks every half minute that PC, sign-in and listing
 *   are still the wait's, and lists the PC again before its entry leaves the account's devices;
 * - once added, it asks until the device that added the PC has enrolled it.
 * As it opens, this PC's account is read, and a wait its tab keeps is taken up again (`resume`).
 * What a press does is the component's (AddThisPc.tsx): it shows what comes of it here.
 */
export class AddPcWait {
  private shown: AddPcState = { kind: "hidden" };
  /** null while it is closed */
  private screen: AddPcWaitScreen | null = null;
  /** ends what runs for the state shown */
  private end: () => void = nothing;
  /** the wait last pressed for on this screen, which it does not take up as another copy's */
  private pressed: AddPcWaitToken | null = null;
  private readonly watchers = new Set<() => void>();

  constructor(private readonly host: AddPcWaitHost) {}

  readonly get = (): AddPcState => this.shown;

  readonly watch = (changed: () => void): (() => void) => {
    this.watchers.add(changed);
    return () => { this.watchers.delete(changed); };
  };

  /** The screen opened; answers how to close it. The wait its tab keeps stays for the next one. */
  open(screen: AddPcWaitScreen): () => void {
    this.screen = screen;
    return () => { this.screen = null; this.finish(); };
  }

  /** Shows `next`, or what it makes of the state shown; a closed screen shows nothing more. */
  show(next: AddPcState | ((shown: AddPcState) => AddPcState)): void {
    const { screen, shown: before } = this;
    const state = typeof next === "function" ? next(before) : next;
    if (screen === null || state === before) return;
    this.shown = state;
    // from one offer to another the same goes on: a wait it is about to take up is not lost
    if (!offering(before) || !offering(state)) {
      this.finish();
      if (offering(state)) this.end = this.follow();
      else if (state.kind === "waiting") this.end = this.run(state.mark, state.resumed, screen);
      else if (state.kind === "done" && state.enrolling) this.end = this.settle(state.account);
    }
    for (const changed of [...this.watchers]) changed();
    if (state.kind === "waiting" && before.kind !== "waiting") screen.listed();
  }

  /** A press began this wait: kept for its tab, also by a screen that closed meanwhile. */
  begin(mark: AddPcWaiting): void {
    this.pressed = mark.token;
    this.host.keep(mark);
  }

  /** Stops waiting in every copy of the screen. */
  readonly stop = (): void => {
    this.host.keep(null);
    this.show({ kind: "offer" });
  };

  /** What the screen shows of a PC that has an account: "in your account" only when it is the one signed in to now, else nothing here is true of it. */
  async joinedAs(account: string, enrolling: boolean): Promise<AddPcState> {
    return await this.host.signedInAs() === account ? { kind: "done", account, enrolling } : { kind: "hidden" };
  }

  private finish(): void {
    const { end } = this;
    this.end = nothing;
    end();
  }

  /** `run`, given up after `ms`: `late` then tells what is left of it that nothing waits for it any more. */
  private bounded<T>(ms: number, run: (late: () => boolean) => Promise<T>): Promise<T> {
    let late = false;
    const over = Promise.withResolvers<never>();
    const cancel = this.host.later(() => { late = true; over.reject(new Error("Timed out")); }, ms);
    return Promise.race([run(() => late), over.promise]).finally(cancel);
  }

  /** A kept wait this page may take up, else null: within the thirty minutes of its press, and for the PC this page shows. */
  private running(kept: AddPcWaiting | null): AddPcWaiting | null {
    const now = this.host.now();
    const pc = this.host.pagePc();
    return kept !== null && kept.until > now && kept.until <= now + WAITING_MS && (pc === null || pc === kept.serverId) ? kept : null;
  }

  /**
   * Reads this PC's account and shows what comes of it: a wait its tab keeps goes on, a PC in an account says so, and any
   * other offers the button. `signedInHere` answers once with a sign-in that just finished on this screen. Answers how to
   * end it. It runs beside the state shown, as it is read again under a screen signed in to another account.
   */
  resume(signedInHere: () => SignedInHere | null): () => void {
    const { host } = this;
    let live = true;
    let cancel = nothing;
    let waited = false;
    const began = host.now();
    /**
     * The sign-in that just finished here, taken once by this screen whatever comes of it, also when the PC's
     * account could not be read: a later screen has no sign-in that just finished.
     */
    let fresh: SignedInHere | null | undefined;
    const takeFresh = (): SignedInHere | null => fresh === undefined ? fresh = signedInHere() : fresh;
    /** that sign-in while it still counts as one that just finished: a minute, also for a PC that answered only after it */
    const justSignedIn = (): SignedInHere | null => { const signedIn = takeFresh(); return host.now() < began + SIGNED_IN_RETRY_MS ? signedIn : null; };
    const signedInAs = (): Promise<string | undefined> => host.signedInAs().catch(() => undefined);
    const read = (): void => {
      this.bounded(ANSWER_MS, host.membership).then(async ({ account, enrolling }) => {
        if (!live) return;
        const signedIn = justSignedIn();
        const stored = host.kept();
        const kept = this.running(stored);
        if (kept === null) {
          host.keep(null);
          if (account !== null) {
            const page = host.pagePc();
            if (stored !== null && page !== null && page !== stored.serverId) return;
            const next = await this.joinedAs(account, enrolling);
            if (live) this.show(next);
            return;
          }
          // a device that only watches this PC lists nothing (the PC refuses it the window): no listing, and no button that could only fail
          const watching = await this.bounded(ANSWER_MS, host.watching).catch((error: unknown) => {
            warned("Ovis: what this browser may do on this PC could not be read")(error);
            return null;
          });
          if (!live || watching === true) return;
          // while that could not be read nothing is listed without a press: the button, which the PC answers for itself
          const adding = watching === null ? null : signedIn;
          if (adding === null && this.running(host.kept()) === null) { this.show({ kind: "offer" }); return; }
          // the sign-in that just finished here adds the PC, when it is still the one stored: another, or none, starts from the offer
          const now = await signedInAs();
          if (!live) return;
          const begun = this.running(host.kept());
          if (begun !== null) this.show(now === begun.account ? { kind: "waiting", mark: begun, resumed: false } : { kind: "offer" });
          else if (adding !== null && now === adding.account) this.screen?.signedIn(adding);
          else this.show({ kind: "offer" });
          return;
        }
        if (account !== null) {
          // a device added this PC while the tab that waited for it was reloading: said only of the PC that waited (this address
          // may answer for another PC of the account now), and only under the sign-in that waited, read last as it may change meanwhile
          const added = kept.account === account && await this.bounded(ANSWER_MS, () => host.answers(kept.serverId)) && await signedInAs() === account;
          if (!live) return;
          if (host.kept()?.token === kept.token) host.keep(null);
          if (added) this.show({ kind: "done", account, enrolling });
          return;
        }
        const now = await signedInAs();
        if (!live) return;
        const running = this.running(host.kept());
        if (running === null) { this.show({ kind: "offer" }); return; }
        // only the account the press was made under goes on waiting: another sign-in, or none, starts from the offer
        if (now !== running.account) {
          host.keep(null);
          if (signedIn !== null && now === signedIn.account) this.screen?.signedIn(signedIn);
          else this.show({ kind: "offer" });
          return;
        }
        // the screen was waiting when its tab reloaded: it goes on, within the thirty minutes of its press
        this.show({ kind: "waiting", mark: running, resumed: true });
      }).catch((error: unknown) => {
        warned("Ovis: this PC's account could not be read")(error);
        if (!live) return;
        const signedIn = takeFresh();
        const stored = host.kept();
        if (stored === null) {
          // the PC refused this browser its account (403: one in only through an open device gate, or a Portal visitor):
          // asking again gets the same answer, so it is not asked again
          if (host.refused(error)) return;
          // a sign-in that just finished here is asked about too: closely for a minute, after which the PC is no longer
          // listed without a press, then now and then, so its button comes once the PC answers again
          if (signedIn !== null) cancel = host.later(read, host.now() < began + SIGNED_IN_RETRY_MS ? host.pollMs : REOPEN_MS);
          return;
        }
        if (this.running(stored) !== null) { waited = true; cancel = host.later(read, host.pollMs); }
        else if (waited) { host.keep(null); this.show(expiredStateOf(stored)); }
      });
    };
    read();
    return () => { live = false; cancel(); };
  }

  /** Takes up a wait another copy of the screen begins: only under the sign-in it was begun in, and only while it is still the wait the tab keeps. */
  private follow(): () => void {
    let live = true;
    const off = this.host.hear((kept) => {
      if (kept === null || kept.token === this.pressed || this.running(kept) === null) return;
      this.host.signedInAs().then((account) => {
        const now = this.host.kept();
        if (!live || account !== kept.account || now === null || now.token !== kept.token) return;
        this.show({ kind: "waiting", mark: now, resumed: false });
      }, warned("Ovis: the account's sign-in could not be read"));
    });
    return () => { live = false; off(); };
  }

  private run(begun: AddPcWaiting, resumed: boolean, screen: AddPcWaitScreen): () => void {
    const { host } = this;
    const { until, token, serverId, account: waitsFor } = begun;
    let live = true;
    let mark = begun;
    const shared = host.kept()?.token === token;
    /** Another copy of this screen ended this wait: nothing more is checked, listed or kept for it. */
    const withdrawn = (): boolean => shared && host.kept()?.token !== token;
    /** The tab keeps this wait no more; another one it keeps by now stays. */
    const forget = (): void => { const now = host.kept(); if (now === null || now.token === token) host.keep(null); };
    /** The wait is over here, and `next` is shown. */
    const leave = (next: AddPcState): void => { live = false; forget(); this.show(next); };
    /** Stopped, here or by another copy, which may have begun another wait. */
    const left = (): void => {
      live = false;
      const now = this.running(host.kept());
      this.show(now !== null && now.token !== token && now.account === waitsFor ? { kind: "waiting", mark: now, resumed: false } : { kind: "offer" });
    };
    const stopped = (): void => { forget(); left(); };
    // If the server confirmed the listing on PUT (mark.listed === true), start seenListed=true so an immediate
    // decline before the first 30s check is detected right away. For resumed waits (including v0.5.17 markers
    // persisted without listed/listingId), require an existing directory row and capture its listingId when present.
    let seenListed = mark.listed === true || mark.listingId !== undefined;
    /**
     * The listing this wait made, gone from the account once it was seen there: a device of the account denied the
     * request (No on its notice). The wait ends rather than list the PC again, which would ask once more.
     */
    const deniedElsewhere = async (): Promise<boolean> => {
      const found = await host.find(serverId, waitsFor, mark.listingId);
      if (found === null) return false;
      if (!found.present) return seenListed || resumed;
      seenListed = true;
      if (mark.listed !== true || (found.listingId !== undefined && mark.listingId !== found.listingId)) {
        mark = { ...mark, listed: true, ...(found.listingId === undefined ? {} : { listingId: found.listingId }) };
        if (live && shared && !withdrawn()) host.keep(mark);
      }
      return false;
    };
    const expired = (): boolean => {
      if (host.now() < until) return false;
      leave(expiredStateOf(mark));
      return true;
    };
    /** Whether the sign-in stored now is the one the press was made under: another tab may have signed out, or in as someone else. */
    const stillSignedIn = async (): Promise<boolean> => await host.signedInAs() === waitsFor;
    /** The PC has an account: the screen says so, or shows nothing when it is not the one signed in to. */
    const joined = async (account: string, enrolling: boolean): Promise<void> => {
      // believed only of the PC that waited: this address may answer for another PC now, one that has an account
      // already, and of that one the screen says nothing, as on a page that kept no wait
      const next: AddPcState = await host.answers(serverId) ? await this.joinedAs(account, enrolling) : { kind: "hidden" };
      if (live) leave(next);
    };
    let checking = false;
    /** Checks that this wait is still for this PC and sign-in, and has not been declined on another device. */
    const checkWait = (): void => {
      if (expired() || host.hidden() || checking || withdrawn()) return;
      checking = true;
      this.bounded(ANSWER_MS, async (late): Promise<void> => {
        const active = (): boolean => live && !late();
        if (!await stillSignedIn()) { if (active()) stopped(); return; }
        if (!active() || withdrawn()) return;
        if (!await host.answers(serverId)) { if (active()) stopped(); return; }
        if (!active() || withdrawn()) return;
        if (await deniedElsewhere() && active() && !withdrawn()) leave({ kind: "declined" });
      }).catch(warned("Ovis: this PC's add wait could not be checked")).finally(() => { checking = false; });
    };
    let asking = false;
    const ask = (): void => {
      if (expired() || host.hidden() || asking) return;
      asking = true;
      this.bounded(ANSWER_MS, async (late): Promise<void> => {
        const active = (): boolean => live && !late();
        // When another device presses Add on this PC's unconfirmed notice, the PC takes that admission via POST /api/account/one-press.
        // Revalidate PC identity first, then sign-in and wait token immediately before sending the mutating bind request.
        let validForBind = true;
        if (screen.opensAll() && !withdrawn()) {
          const samePc = await host.answers(serverId);
          if (!active()) return;
          const signedIn = samePc && !withdrawn() ? await stillSignedIn() : false;
          if (!active()) return;
          validForBind = samePc && signedIn;
          if (validForBind && !withdrawn() && !expired()) {
            const taken = await host.take(waitsFor);
            if (!active()) return;
            if (taken === "added") { screen.listed(); await joined(waitsFor, false); return; }
            if (taken === "expired") { leave({ kind: "expired", lapsed: true }); return; }
          }
        }
        const { account, enrolling } = await host.membership();
        if (!active()) return;
        if (account !== null) await joined(account, enrolling);
        else if (withdrawn()) left();
        else if (!validForBind) stopped();
      }).catch(warned("Ovis: this PC's account could not be read")).finally(() => { asking = false; });
    };
    let relisting: (() => void) | null = null;
    const due = (): number => Math.min(RELIST_MS, Math.max(0, mark.listedAt + RELIST_MS - host.now()));
    /**
     * Lists the PC anew when its entry is about to leave the account's devices,
     * `RELIST_MS` after it was last listed; a listing that failed is tried again after `REOPEN_MS`.
     */
    const relist = (): void => {
      relisting = null;
      if (expired()) return;
      let mine: typeof relistOnItsWay = null;
      let over = false;
      void this.bounded(2 * REOPEN_MS, async (): Promise<void> => {
        const { account, enrolling } = await host.membership();
        if (!live) return;
        if (account !== null) { await joined(account, enrolling); return; }
        if (withdrawn()) { left(); return; }
        // listed only under the account the press was made in: another sign-in since then ends the wait
        if (!await stillSignedIn()) { if (live) stopped(); return; }
        if (!live || over) return;
        // denied on another device since a check saw it listed (or absent on a resumed wait): never listed again by itself
        if ((seenListed || resumed) && await deniedElsewhere()) { if (live && !withdrawn()) leave({ kind: "declined" }); return; }
        if (!live || over) return;
        if (withdrawn()) { left(); return; }
        const kept = shared ? host.kept() : null;
        if (kept !== null) {
          if (kept.listedAt > mark.listedAt) { mark = kept; return; }
          if (kept.listingId !== undefined && mark.listingId === undefined) mark = kept;
        }
        const flying = shared && relistOnItsWay?.token === token ? relistOnItsWay : null;
        const listedNow = flying?.listed ?? host.list(mark.name, {
          serverId, account: waitsFor, running: (): boolean => live && !withdrawn(),
          ...(seenListed ? { seenListed: true } : {}),
          ...(mark.listingId === undefined ? {} : { listingId: mark.listingId }),
        });
        if (shared && flying === null) relistOnItsWay = mine = { token, listed: listedNow };
        const { membership, listingId, invitedAt } = await listedNow;
        if (!live) return;
        if (withdrawn()) { left(); return; }
        if (membership !== undefined) { await joined(membership.account, membership.enrolling); return; }
        seenListed = true;
        const now = host.now();
        const listedAt = invitedAt !== undefined && invitedAt <= now && invitedAt + RELIST_MS > now ? Math.max(mark.listedAt, invitedAt) : now;
        mark = { ...mark, listed: true, listedAt, ...(listingId === undefined ? {} : { listingId }) };
        host.keep(mark);
      }).then(() => true, (error: unknown) => {
        if (error instanceof AddPcWaitOver) {
          if (!live) return true;
          if (error.why === "declined") { if (!withdrawn()) leave({ kind: "declined" }); return true; }
          if (error.why !== "ended") { stopped(); return true; }
          if (withdrawn()) { left(); return true; }
          return false;
        }
        warned("Ovis: this PC was not listed in the account again")(error);
        return false;
      }).then((ok) => {
        over = true;
        if (mine !== null && relistOnItsWay === mine) relistOnItsWay = null;
        if (live && relisting === null) relisting = host.later(relist, ok ? due() || RELIST_MS : REOPEN_MS);
      });
    };
    const cancels = [host.every(checkWait, REOPEN_MS), host.every(ask, host.pollMs), host.later(expired, Math.max(0, until - host.now())),
      host.turned(() => { if (!host.hidden()) { checkWait(); ask(); } })];
    relisting = host.later(relist, due());
    // once this wait is the one that runs: a check may end it at once
    if (resumed) queueMicrotask(() => { if (live) checkWait(); });
    return () => {
      live = false;
      for (const cancel of cancels) cancel();
      relisting?.();
    };
  }

  /** The PC is in the account, but the device that added it has not finished its enrollment: asked until it has, or that account is not the one signed in to. */
  private settle(settling: string): () => void {
    const { host } = this;
    let live = true;
    let asking = false;
    // also at once when the page shows again: an enrollment that ended while it was hidden is said without a tick's wait
    const ask = (): void => {
      if (host.hidden() || asking) return;
      asking = true;
      this.bounded(ANSWER_MS, async (): Promise<AddPcState> => {
        const { account, enrolling } = await host.membership();
        // its first member left before enrolling it: the PC is in no account again
        if (account === null) return { kind: "offer" };
        return account === settling ? await this.joinedAs(account, enrolling) : { kind: "hidden" };
      }).then((next) => {
        if (live && !(next.kind === "done" && next.enrolling)) this.show(next);
      }, warned("Ovis: this PC's account could not be read")).finally(() => { asking = false; });
    };
    const cancels = [host.every(ask, host.pollMs), host.turned(ask)];
    return () => { live = false; for (const cancel of cancels) cancel(); };
  }
}
