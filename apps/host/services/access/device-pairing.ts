import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { AccountPairing, AccountPairingEnd, AccountPairingState } from "../../../../packages/protocol/protocol.ts";
import type { DeviceStoreState, PairingCode, PairingFailurePath, ProvisionalRow, WaitingRows } from "./devices.ts";

/** How long a pairing code pairs new devices. */
export const CODE_TTL_MS = 10 * 60_000;
const CODE_ATTEMPTS = 5;
const PAIRING_WINDOW_MS = 10 * 60_000;
/** A device that paired with a code made for a PC in no account has this long to link itself into an account. */
export const PAIRING_LINK_MS = 30_000;
/** The pairings one such code takes: each makes a row that waits to link, and nothing gives one back. */
export const PAIRING_USES = 5;
/** Codes made for an account that ended, kept for a read of how they ended (accountPairingState): the latest ones. */
const ENDED_ACCOUNT_CODES = 8;

export const same = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export class PairingRateLimitedError extends Error {
  readonly code = "pairing_rate_limited";
  constructor(readonly retryAfter: number) {
    super("Too many pairing attempts; try again later");
  }
}

/**
 * The paired device a request came from is paired no more: it was revoked while the request was on its way (a relay
 * round trip, a look-up of who asks). It gets no pairing code: a code held by a device that is already gone is one
 * no revoke ends.
 */
export class DeviceGoneError extends Error {
  readonly code = "unauthorized";
  constructor() {
    super("this device is no longer paired");
  }
}

/**
 * The paired device a request came from may only watch by now: it was made one while the request was on its way (a
 * relay round trip). It gets no pairing code either: holding one is a driver's right.
 */
export class DeviceReadOnlyError extends Error {
  readonly code = "read_only";
  constructor() {
    super("this device can only watch");
  }
}

/**
 * This PC is in an account, so no code is made that would put it in one (DeviceStore.pairingForNoAccount): a device
 * joins a PC that has members by signing in to their account, with a member's approval (docs/account.md).
 */
export class PcInAccountError extends Error {
  readonly code = "in_account";
  constructor() {
    super("This PC is already in an Ovis account. Sign in to that account on the device to add it.");
  }
}

/**
 * An offer named the code it is to carry by its id (`x-ovis-pairing`), and that code is no longer the one pending, or
 * not one the offer can carry: no code is started, and the one pending stays as it was (pairingForAccount).
 */
export class PairingGoneError extends Error {
  readonly code = "pairing_gone";
  constructor() {
    super("The code this offer names is no longer the one pending on this PC; no new code was made.");
  }
}

/**
 * The relay tab's code is past its ten minutes while a device that paired with it in time may still link: no new code
 * is made, since one would end that device's pairing. `retryAfter`: the seconds until the last such device's time to
 * link is over.
 */
export class PairingFinishingError extends Error {
  readonly code = "pairing_finishing";
  constructor(readonly retryAfter: number) {
    super("A device that paired with this PC's code is still linking; a new code follows once it is done.");
  }
}

/** What the pairing-code group asks of the DeviceStore it belongs to: read at each call, so a spy on the store still binds. */
export interface PairingPorts {
  assertWritable(): void;
  has(id: string): boolean;
  canHoldCode(id: string): boolean;
  approverAccount(id: string): string | null;
  account(): string | null;
  opensAll(): boolean;
  /** the row `id` that waits to link goes at this look when its time is over (DeviceStore.provisional); nothing is handed back */
  dropIfLinkTimeOver(id: string): void;
  /** a row that waited under a code that ended goes with it: the one reason this group drops a row for */
  dropProvisional(waiting: WaitingRows, row: ProvisionalRow, why: "code_ended"): void;
}

/** The fields of the store's state the pairing-code group reads and writes; the rows, the gate and the denies are not among them. */
export type PairingState = Pick<DeviceStoreState, "pending" | "clock" | "codeIssues" | "codeStarts" | "endedAccountCodes" | "pairingEndedListeners" | "relayFailures" | "unconfirmedFirstPairs">;

/**
 * The pairing-code group of DeviceStore: who may start a code and what it admits, its guesses, its ten minutes on
 * both clocks, the issue and relay failure limits, the codes made for a PC in no account or for one account, and every
 * end of a code with whom it is told to. It works on the store's own state object; the store's public methods
 * delegate here. The rows that wait to link under a code stay with the store (ports).
 */
export class DevicePairing {
  constructor(private readonly state: PairingState, private readonly ports: PairingPorts) {}

  /** Hears every end of a code (cancel, expiry, an admission, Revoke all, a relay identity reset), by its id (T71). */
  onPairingEnded(listener: (codeId: string) => void): () => void {
    this.state.pairingEndedListeners.add(listener);
    return () => { this.state.pairingEndedListeners.delete(listener); };
  }

  /**
   * Hears of every new six-digit code, which replaces the one pending, and of a code ended (endPairing):
   * either way a typed relay code bound to the old one goes (server/relay/pair-code.ts).
   */
  onPairingStarted(listener: () => void): () => void {
    this.state.codeStarts.add(listener);
    return () => { this.state.codeStarts.delete(listener); };
  }

  activePairing(now = Date.now()): PairingCode | null {
    const pending = this.state.pending;
    if (pending === null || this.codeOver(pending, now) || pending.attempts >= CODE_ATTEMPTS) return null;
    return { code: pending.code, expires_at: new Date(pending.expires).toISOString() };
  }

  /**
   * A fresh six-digit code, replacing any code still pending. `by`: the paired device whose request started it
   * (null for this PC itself), which holds it from then on. One that is paired no more by now, or may only watch by
   * now, starts nothing (assertHolder), and the code pending stays as it was.
   */
  startPairing(now = Date.now(), from: { remote: boolean; startedBy: string | null; memberRequired: boolean; ownPc?: boolean; open?: boolean; noAccountOnly?: boolean; by?: string | null; account?: string; issuedUnder?: string } = { remote: false, startedBy: null, memberRequired: false, ownPc: true }): PairingCode {
    this.ports.assertWritable();
    const { by = null, account, issuedUnder, ...how } = from;
    if (by !== null) this.assertHolder(by);
    if (how.startedBy !== null && !this.ports.has(how.startedBy)) throw new DeviceGoneError();
    this.pruneUnconfirmedFirstPairs(now);
    this.state.codeIssues = this.state.codeIssues.filter((at) => now - at < PAIRING_WINDOW_MS);
    if (this.state.codeIssues.length >= 10) throw new PairingRateLimitedError(Math.ceil(((this.state.codeIssues[0] ?? now) + PAIRING_WINDOW_MS - now) / 1000));
    this.state.codeIssues.push(now);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    // the code this one replaces takes the rows that waited under it along
    this.voidPending("replaced");
    this.state.pending = {
      code, id: randomBytes(16).toString("hex"), expires: now + CODE_TTL_MS, deadline: this.state.clock.now() + CODE_TTL_MS, attempts: 0, ...how,
      // the account its starter approves the pairing for, judged as the code is made: a starter that joins later approved nothing
      ...(how.startedBy !== null && this.ports.approverAccount(how.startedBy) !== null ? { approvedIn: this.ports.approverAccount(how.startedBy)! } : {}),
      holders: new Set([by, how.startedBy].filter((id): id is string => id !== null)),
      ...(how.noAccountOnly === true ? { waiting: { usesLeft: PAIRING_USES, rows: new Map<string, ProvisionalRow>(), turnedAway: [] } } : {}),
      // no paired device asked for it: a person at this PC did (addAtPcRequired)
      ...(how.noAccountOnly === true && by === null ? { atPc: true as const } : {}),
      ...(how.noAccountOnly === true && account !== undefined ? { named: { account } } : {}),
      ...(how.noAccountOnly === true && issuedUnder !== undefined ? { issuedUnder } : {}),
    };
    if (this.ports.opensAll()) {
      // the code ends on the store's own clock when its ten minutes are over, not at the next look (T71)
      const pending = this.state.pending;
      pending.cancelExpiry = this.state.clock.setTimeout(() => {
        if (this.state.pending !== pending) return;
        pending.over = true;
        this.expirePending();
      }, CODE_TTL_MS + 1);
    }
    const started = { code, expires_at: new Date(this.state.pending.expires).toISOString() };
    for (const listener of this.state.codeStarts) listener();
    return started;
  }

  /**
   * The code of the QR code that puts this PC in an account: a signed-in device that scans it links itself as the
   * PC's first member, with no approval here (the relay tab's QR code, POST /api/relay/offer with
   * `x-ovis-no-account-only`). So it is made only while the PC is in no account (PcInAccountError otherwise, and the
   * code pending stays as it was), and it ends when the PC joins one (endNoAccountCode). The code pending when that
   * was made the same way, else a fresh one: never a code another place started, which may be on a screen as digits.
   * A device that pairs with it through the relay is no device yet: it waits to link (pairProvisional), and the
   * code takes PAIRING_USES such pairings. No other offer carries it (pairingForOffer), and it is redeemed through
   * the relay only (pair). `by` as in startPairing. `issuedUnder`: the account named for this PC as the code is made
   * (RelayService.offer); a device that waits under the code is taken into that account only (issuedUnder), and a code
   * pending that was made under another is not carried on: a fresh one replaces it.
   */
  pairingForNoAccount(by: string | null = null, now = Date.now(), issuedUnder?: string): PairingCode {
    if (by !== null) this.assertHolder(by);
    if (this.ports.account() !== null) throw new PcInAccountError();
    const active = this.activePairing(now);
    const pending = this.state.pending;
    // never a code made for one account: the device that pairs with this one is taken into the account named for the PC
    const carried = pending?.noAccountOnly === true && pending.named === undefined && pending.issuedUnder === issuedUnder;
    if (active !== null && carried) {
      if (by !== null) pending.holders.add(by);
      else pending.atPc = true;
      return active;
    }
    // past its ten minutes, the code stays while a device that paired with it in time may still link (expirePending)
    if (carried && this.codeOver(pending, now)) {
      this.expirePending();
      const rows = [...this.state.pending === pending ? pending.waiting?.rows.values() ?? [] : []];
      if (rows.length > 0) throw new PairingFinishingError(Math.max(1, Math.ceil(Math.max(...rows.map((row) => row.pairedAt + PAIRING_LINK_MS - this.state.clock.now())) / 1000)));
    }
    return this.startPairing(now, { remote: false, startedBy: null, memberRequired: false, noAccountOnly: true, by, ...(issuedUnder === undefined ? {} : { issuedUnder }) });
  }

  /**
   * The code of an offer asked for with `x-ovis-expect-account: <account>` (docs/relay.md, "Who gets
   * in"): the code pending when that was made for the same account, else a fresh one (startAccountPairing).
   * `want`: the id of the code pending to carry; `new` asks for a fresh one. An id that names no code this offer can
   * carry starts none (PairingGoneError): a fresh code would replace the one pending, which another run may have made
   * since, with the devices that wait under it. `by` as in startPairing.
   */
  pairingForAccount(account: string, by: string | null = null, now = Date.now(), want?: string): PairingCode & AccountPairing {
    if (by !== null) this.assertHolder(by);
    // a code made for an account ends when the PC joins one (endNoAccountCode): one still pending is for a PC in none
    const active = this.activePairing(now);
    const pending = this.state.pending;
    if (active !== null && pending?.named?.account === account && (want === undefined || want === pending.id)) {
      if (by !== null) pending.holders.add(by);
      else pending.atPc = true;
      return { ...active, expect_account: account, pairing: { id: pending.id } };
    }
    // a PC in an account says so first (startAccountPairing)
    if (want !== undefined && want !== "new" && this.ports.account() === null) throw new PairingGoneError();
    return this.startAccountPairing(account, by, now);
  }

  /**
   * A fresh code made for `account`, replacing any code pending. It is the code of the QR code that puts this PC in
   * an account (pairingForNoAccount), with one difference: a device that pairs with it and waits to link is taken
   * into `account` alone, whatever account was named for this PC (server/account/records.ts applyLink). So it is made
   * only while the PC is in no account (PcInAccountError otherwise, and the code pending stays as it was). Its id
   * names it for a read of its state (accountPairingState). `by` as in startPairing.
   */
  startAccountPairing(account: string, by: string | null = null, now = Date.now()): PairingCode & AccountPairing {
    if (this.ports.account() !== null) throw new PcInAccountError();
    const started = this.startPairing(now, { remote: false, startedBy: null, memberRequired: false, noAccountOnly: true, by, account });
    return { ...started, expect_account: account, pairing: { id: this.state.pending!.id } };
  }

  /**
   * Ends the relay tab's code (pairingForNoAccount) and the rows that wait to link under it, as endPairing does; a code
   * made for an account, or another code, stays. False when that code is not the one pending.
   */
  endNoAccountPairing(): boolean {
    if (this.state.pending?.noAccountOnly !== true || this.state.pending.named !== undefined) return false;
    return this.endPairing();
  }

  /**
   * Whether the code made for an account that `id` names is still the pending one, and how it ended. A code whose ten
   * minutes are over pairs no new device, and stays the pending one only while a device that paired with it in time
   * may still link (expirePending): with none, it has ended at this read, whether or not anything used it since. While
   * it lives, the rows that wait under it, and every row of it that went without becoming a member.
   */
  accountPairingState(id: string, now = Date.now()): AccountPairingState {
    const pending = this.state.pending;
    if (pending?.named !== undefined && pending.id === id) {
      if (this.codeOver(pending, now)) this.expirePending();
      if (this.state.pending === pending) {
        const waiting = [...pending.waiting?.rows.values() ?? []].map((row) => ({ id: row.id, label: row.label, link: row.link ?? "not_sent" as const }));
        return { state: "live", id, expect_account: pending.named.account, expires_at: new Date(pending.expires).toISOString(), waiting, turned_away: [...pending.waiting?.turnedAway ?? []] };
      }
    }
    return this.state.endedAccountCodes.find((ended) => ended.id === id) ?? { state: "unknown" };
  }

  /**
   * The code of every other relay offer (POST /api/relay/offer without `x-ovis-no-account-only`): the code pending,
   * else a fresh one. Never the code made for a PC in no account (pairingForNoAccount): the device that pairs with
   * that one waits to link, and this offer is for a device that is paired at once. With that code pending a fresh
   * one is started, which replaces it as every new code does. `want` as in pairingForAccount, `by` as in startPairing.
   */
  pairingForOffer(by: string | null = null, now = Date.now(), want?: string): PairingCode {
    const active = this.activePairing(now);
    if (active !== null && this.state.pending?.noAccountOnly !== true && (want === undefined || want === this.state.pending?.id)) return active;
    if (want !== undefined && want !== "new") throw new PairingGoneError();
    return this.startPairing(now, { remote: false, startedBy: null, memberRequired: false, by });
  }

  /**
   * A row just became an account member. A code made only for a PC in no account goes: left pending, whoever scans it
   * next would be paired with a PC that has members, with nobody approving and nobody asked.
   */
  endNoAccountCode(): void {
    if (this.state.pending?.noAccountOnly === true && this.ports.account() !== null) this.endPairing(undefined, "joined");
  }

  /**
   * The paired device `id` is handed the code pending (a relay offer it asked for carries it): it holds it too.
   * Called before the code leaves this PC: a device that is paired no more, or may only watch, by now is handed
   * nothing (assertHolder).
   */
  holdPairing(id: string): void {
    this.assertHolder(id);
    this.state.pending?.holders.add(id);
  }

  /**
   * The paired device `id` may still hold a pairing code: checked right before one is started or handed to it, since
   * its request may have waited (on the relay, say) while it was removed (DeviceGoneError) or made one that only
   * watches (DeviceReadOnlyError).
   */
  private assertHolder(id: string): void {
    if (!this.ports.has(id)) throw new DeviceGoneError();
    if (!this.ports.canHoldCode(id)) throw new DeviceReadOnlyError();
  }

  /**
   * Whether the code pending is past its ten minutes: from the first time the wall clock `now`, or the store's clock,
   * which only moves forward, said so. A clock set back or forward and back again gives no time back, so a code kept
   * past its ten minutes for the devices that paired with it in time (expirePending) never pairs a new one. Those
   * devices keep their own time to link, on the store's clock.
   */
  codeOver(pending: { expires: number; deadline: number; over?: true }, now: number): boolean {
    if (now > pending.expires || this.state.clock.now() > pending.deadline) pending.over = true;
    return pending.over === true;
  }

  /** The id of the code pending (endPairing, accountPairingState); null when none is. */
  pairingId(): string | null {
    return this.state.pending?.id ?? null;
  }

  /**
   * Takes the pending six-digit code back, and the typed relay code bound to it: nothing it was shown as pairs any more.
   * With `match`, only when its `code` and its `id`, each that is given, are the pending code's, so a caller never ends
   * a pairing started after its own; false when it did not. `why`: what a code made for an account is remembered to
   * have ended by.
   */
  endPairing(match?: { readonly code?: string; readonly id?: string }, why: AccountPairingEnd = "cancelled"): boolean {
    const pending = this.state.pending;
    if (match !== undefined && (pending === null || (match.code !== undefined && !same(match.code, pending.code)) || (match.id !== undefined && match.id !== pending.id))) return false;
    this.voidPending(why);
    for (const listener of this.state.codeStarts) listener();
    return true;
  }

  /**
   * Drops the code pending, with nobody told; the rows that waited to link under it go with it. A code made for an
   * account is remembered as ended by `why` (accountPairingState).
   */
  voidPending(why: AccountPairingEnd = "cancelled"): void {
    const waiting = this.state.pending?.waiting;
    const id = this.state.pending?.id;
    const named = this.state.pending?.named;
    this.state.pending?.cancelExpiry?.();
    this.state.pending = null;
    // every end of a code is heard: its reservations go with it (T71, S2-13 PendingRedemptions.dropCode)
    if (id !== undefined) for (const listener of [...this.state.pairingEndedListeners]) {
      try { listener(id); } catch (error) { console.warn(`[devices] a pairing-end listener failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (waiting) for (const row of [...waiting.rows.values()]) this.ports.dropProvisional(waiting, row, "code_ended");
    if (named && id !== undefined) {
      const joined = why === "joined" ? waiting?.joined : undefined;
      this.state.endedAccountCodes = [...this.state.endedAccountCodes, { state: "ended" as const, id, expect_account: named.account, ended: { why, at: new Date().toISOString() }, ...(joined ? { joined } : {}), turned_away: [...waiting?.turnedAway ?? []] }]
        .slice(-ENDED_ACCOUNT_CODES);
    }
  }

  /**
   * The code pending is past its ten minutes: it pairs no new device. It goes now, unless devices that paired with it
   * in time still wait to link: each keeps its own PAIRING_LINK_MS, and the code goes with the last of them
   * (dropProvisional), or when one links.
   */
  expirePending(): void {
    const waiting = this.state.pending?.waiting;
    // a row whose time is over goes at this look (provisional)
    if (waiting) for (const id of [...waiting.rows.keys()]) this.ports.dropIfLinkTimeOver(id);
    if (this.state.pending !== null && (this.state.pending.waiting?.rows.size ?? 0) === 0) this.voidPending("expired");
  }

  /**
   * Both transports spend the same pending code's five guesses. The LAN HTTPS listener has five of its
   * own instead (`lan`), so a stranger there cannot spend a code a phone is about to type in elsewhere.
   */
  checkPairingCode(code: string, now: number, lan = false): boolean {
    const pending = this.state.pending;
    if (pending === null) return false;
    // the devices that paired with it in time still have their own time to link (expirePending)
    if (this.codeOver(pending, now)) { this.expirePending(); return false; }
    // made for a PC in no account, and the PC is in one: it ended as the PC joined (endNoAccountCode), and pairs nobody
    if (pending.noAccountOnly === true && this.ports.account() !== null) { this.endPairing(undefined, "joined"); return false; }
    if (lan) {
      if ((pending.lanAttempts ?? 0) >= CODE_ATTEMPTS) return false;
      if (same(code.replace(/\D/g, ""), pending.code)) return true;
      pending.lanAttempts = (pending.lanAttempts ?? 0) + 1;
      return false;
    }
    if (!same(code.replace(/\D/g, ""), pending.code)) {
      pending.attempts += 1;
      if (pending.attempts >= CODE_ATTEMPTS) this.voidPending("guessed");
      return false;
    }
    return true;
  }

  assertRelayPairing(path: PairingFailurePath = "code", now = Date.now()): void {
    this.ports.assertWritable();
    const { blockedUntil } = this.state.relayFailures[path];
    if (now < blockedUntil) throw new PairingRateLimitedError(Math.ceil((blockedUntil - now) / 1000));
  }

  noteRelayFailure(path: PairingFailurePath = "code", now = Date.now()): void {
    const count = this.state.relayFailures[path];
    count.at = count.at.filter((at) => now - at < PAIRING_WINDOW_MS);
    count.at.push(now);
    if (count.at.length >= 20) count.blockedUntil = now + PAIRING_WINDOW_MS;
  }

  pruneUnconfirmedFirstPairs(now: number): void {
    this.state.unconfirmedFirstPairs = this.state.unconfirmedFirstPairs.filter(({ expires }) => now <= expires);
  }
}
