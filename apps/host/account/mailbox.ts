/**
 * The PC's mailbox at the account service (docs/account.md, "Account service API"): records left for
 * this PC while it was off. The PC signs in with nothing but its relay key, answering a server proof
 * for the `account` role, which the relay itself never accepts. The service can hold records back,
 * never forge one: each is checked and applied like a record a client hands over directly.
 */
import { bytesToHex } from "@noble/hashes/utils.js";
import { writePrivateState } from "../platform/private-state.ts";
import { ACCOUNT_RECORDS_MAX, isAccountKeyEncoding } from "../../../packages/crypto/account-records.ts";
import { importPublicKey, importSecretKey } from "../../../packages/mux/relay-e2ee.ts";
import { parseRelayPass } from "../../../packages/protocol/relay-pass.ts";
import { answerServerChallenge } from "../../../packages/crypto/relay-server-proof.ts";
import type { RelayIdentity } from "../relay/identity.ts";
import type { UsedReport } from "../../../packages/protocol/account-snapshot.ts";
import type { PageAnswer, ReadOutcome } from "./snapshot-read.ts";
import { readAccountSnapshot, snapshotReadDevices, type ListingVerdict, type NamedListing, type SnapshotReadPorts } from "./mailbox-snapshot.ts";
import { applyAccountRecords, type AddGates } from "./records.ts";
import { askListingDevices, askServiceListing, ListingChecks, listingKeyDevices } from "./mailbox-listing.ts";
import {
  AccountServiceOff, AccountServiceRefusal, ADMISSION_TTL_MS, admissionKeys, ASKED_PULL_MS, completed, isAllow, LISTING_ID,
  listingAdmitted, listingChanged, MAILBOX_PULL_MS, MAX_PAGES, namedListing, PENDING_MAX, readCompletion, readPending, refusalOf, removedKey,
  retryAfterSeconds, scope, SERVICE_RETRY_MAX_MS, SIGN_IN_IDS_MAX, SIGN_IN_PULL_GAP_MS, SIGN_IN_PULL_MS, SIGN_IN_WAIT_MS, SNAPSHOT_RECHECK_MS,
  snapshotVersion, VOUCH_READ_GAP_MS, VOUCH_READ_MS, waits, type AccountMailboxOptions, type CompletionScope, type SignInBatch, type Vouch,
  type VouchWaiter,
} from "./mailbox-parts.ts";

export {
  AccountServiceRefusal, MAILBOX_PULL_MS, ADMISSION_TTL_MS, SIGN_IN_PULL_MS, SIGN_IN_PULL_GAP_MS, SIGN_IN_WAIT_MS, VOUCH_READ_GAP_MS, VOUCH_READ_MS,
  SERVICE_RETRY_MAX_MS, retryAfterDelayMs, AccountServiceOff, passAccountService, accountServiceUrl, PENDING_MAX, LISTING_CONFIRMED_MS, SNAPSHOT_RECHECK_MS,
} from "./mailbox-parts.ts";
export type { AccountMailboxOptions, Vouch } from "./mailbox-parts.ts";
export type { ListingVerdict };

export class AccountMailbox {
  lastPullAt: string | null = null;
  private admissions = new Map<string, number>();
  private lastAskedPull = Number.NEGATIVE_INFINITY;
  private readonly signInPulls = new Map<string, SignInBatch>();
  private pendingSignIn: SignInBatch | undefined;
  private signInNextAt = Number.NEGATIVE_INFINITY;
  private pullRetryAt = Number.NEGATIVE_INFINITY;
  private pullRetryAccount: string | null = null;
  private drainedAt: number | null = null;
  private drainedScope: string | null = null;
  error: string | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  private pulling: Promise<number> | undefined;
  private nextFreshAt = -Infinity;
  private queuedFresh: Promise<number> | undefined;
  /**
   * The last read of the mailbox got no answer from the account service: its calls failed on the way or ran out of time.
   * Only the last drain sets it (a join that starts no read sees an earlier one's, and a drain that stops early leaves
   * it); a TypeError can also be a fault of this PC's, and a 503 or 429 counts as answered. It only chooses the words of
   * a refusal (joinAdmitted), never who is let in.
   */
  private unanswered = false;

  private pending: unknown[];
  private draining: unknown[] = [];
  /** Why the waiting records cannot be read: no add applies and nothing is pulled until it is fixed. */
  private readonly pendingError: string | null;

  /** Links waiting for the account service's word (vouch), oldest first. */
  private vouchWaiters: VouchWaiter[] = [];
  private vouchReading = false;
  /** From when, on the store's clock (DeviceStore.waitClock), a read for links may start. */
  private vouchNextAt = Number.NEGATIVE_INFINITY;
  private vouchTimer: (() => void) | undefined;

  /** A bind's completion receipt the account service has not taken yet (account#57): sent again after each pull. */
  private completion: CompletionScope | null;

  /** What the pull under way read from its mailbox of this PC's listing in its account; undefined when it failed, or no link bound the PC. */
  private drainedListing: NamedListing | undefined;
  /** The yes that stands for this PC's listing and the checks under way; made before the constructor hands `this` out. */
  private readonly listing = new ListingChecks({
    devices: () => listingKeyDevices(this.options.devices),
    identity: () => this.options.identity(),
    stopped: () => this.stopped,
    ask: (binding) => this.askListing(binding),
  });
  /** The `snapshot_version` the pull under way read on its first mailbox page; undefined when it failed or named none. */
  private drainedVersion: string | undefined;
  /** The last pull's whole read that committed: the version its mailbox named, for which PC state, and when. */
  private wholeRead: { readonly key: string; readonly version: string; readonly at: number; readonly wallAt: number } | null = null;

  constructor(private readonly options: AccountMailboxOptions) {
    this.completion = readCompletion(options.completionPath);
    const pending = readPending(options.pendingPath);
    this.pending = pending ?? [];
    this.pendingError = pending === null ? `Cannot read ${options.pendingPath}: account adds wait until it is restored or fixed.` : null;
    if (options.devices.opensAll()) options.devices.onRemoved((_event, key) => {
      if (key !== undefined) this.dropSignerRemovals(key);
    });
  }

  /**
   * Whether a waiting remove may hold its key back (P19): with the release flag on, only one the key signed of itself
   * or that a drive member of the account here signed; any other holds nothing. Without the flag, every one does.
   */
  private authorized(record: unknown): boolean {
    if (!this.options.devices.opensAll()) return true;
    const { key, signer, account } = record as { key?: unknown; signer?: unknown; account?: unknown };
    if (signer === key) return true;
    return typeof signer === "string" && typeof account === "string" && this.options.devices.accountSigner(signer, account) !== null;
  }

  /** A list candidate meets the same enrollment, held-key and counted-removal checks as a signed add. */
  listHeld(key: string): boolean {
    const gates = this.gates("list");
    return gates.held(key);
  }

  private dropSignerRemovals(key: string): void {
    if (this.pendingError !== null) return;
    const keep = (record: unknown) => typeof record !== "object" || record === null
      || !("signer" in record) || record.signer !== key || removedKey(record) === null;
    const pending = this.pending.filter(keep);
    const draining = this.draining.filter(keep);
    if (pending.length === this.pending.length && draining.length === this.draining.length) return;
    if (this.options.pendingPath) writePrivateState(this.options.pendingPath, [...draining, ...pending]);
    this.draining.splice(0, this.draining.length, ...draining);
    this.pending = pending;
  }

  /**
   * What holds an add back here: the enrollment barrier, a waiting
   * remove for its key (whatever its signer), a held key, and a queue that is full or cannot be read.
   */
  gates(_source: "add" | "list" = "add"): AddGates {
    const removing = (key: string) => this.pendingError !== null || this.waiting().some(record => removedKey(record) === key && this.authorized(record));
    return {
      enrolling: () => false,
      held: (key, includeWaiting = true) => this.pendingError !== null || (includeWaiting && removing(key)),
      removing,
    };
  }

  /** Every add is held back here, whatever its key: the waiting records cannot be read, or removes were lost to a full queue. */
  holdsEveryAdd(): boolean { return this.pendingError !== null; }

  /** The keys of the removes waiting here: /api/account/status lists them as `blocked`. */
  waitingRemoveKeys(): string[] {
    return [...new Set(this.waiting().flatMap((record) => this.authorized(record) ? removedKey(record) ?? [] : []))];
  }

  private waiting(): unknown[] { return [...this.draining, ...this.pending]; }

  pull(): Promise<number> {
    return this.pullNow();
  }

  private pullNow(signIn?: SignInBatch): Promise<number> {
    this.pulling ??= this.exclusively(async () => {
      const clock = this.options.devices.waitClock();
      const now = clock.now();
      if (signIn) {
        if (this.pendingSignIn !== signIn) return 0;
        this.pendingSignIn = undefined;
        if (this.stopped || this.options.devices.account() !== signIn.account || now > signIn.until) return 0;
      }
      if (now < this.retryAt()) { this.drainedAt = null; return 0; }
      if (signIn) {
        signIn.startedAt = now;
        this.signInNextAt = now + SIGN_IN_PULL_GAP_MS;
      }
      const applied = await this.drain();
      let adds = applied;
      if (clock.now() >= this.retryAt() && !this.unchangedSinceWholeRead(applied)) {
        const version = this.drainedVersion;
        // the listing this pull's own mailbox named: a read rests on no other
        const read = await readAccountSnapshot(this.snapshotReadPorts(), this.drainedListing);
        adds += read.adds;
        const key = this.wholeReadKey();
        this.wholeRead = read.outcome?.committed && version !== undefined && key !== null && this.error === null
          ? { key, version, at: this.options.devices.waitClock().now(), wallAt: Date.now() } : null;
      }
      if (clock.now() >= this.retryAt()) await this.sendCompletion();
      return adds;
    }).finally(() => { this.pulling = undefined; });
    return this.pulling;
  }

  /** What a whole read was made for here: a pull for another account, binding, listing, generation or waiting queue reads again. */
  private wholeReadKey(): string | null {
    const { devices } = this.options;
    const account = devices.account();
    let identity: RelayIdentity | undefined;
    try { identity = this.options.identity(); } catch { return null; }
    if (account === null || !identity) return null;
    return [account, identity.server_id, devices.serviceBinding() ?? "", devices.linkBinding() ?? "", devices.serviceListing() ?? "",
      devices.gen(), this.pending.length].join("\0");
  }

  /**
   * Whether this pull may skip the snapshot read and the listing check: its whole mailbox was read without an error and
   * applied nothing, it named the `snapshot_version` the last committed whole read did, for the same PC state, and that
   * read is less than SNAPSHOT_RECHECK_MS old on both clocks. The service's version moves on anything those reads would
   * show, so they would commit the same again. A service that names no version is read every pull, as before.
   */
  private unchangedSinceWholeRead(applied: number): boolean {
    const kept = this.wholeRead;
    const version = this.drainedVersion;
    if (kept === null || version === undefined || applied > 0 || this.error !== null || this.drainedAt === null) return false;
    const age = this.options.devices.waitClock().now() - kept.at;
    const wallAge = Date.now() - kept.wallAt;
    return kept.version === version && kept.key === this.wholeReadKey()
      && age >= 0 && age < SNAPSHOT_RECHECK_MS && wallAge >= 0 && wallAge < SNAPSHOT_RECHECK_MS;
  }

  /** The account the last snapshot read was told no longer exists (`account_gone`), until a read of it commits. */
  private goneAccount: string | null = null;
  /** Whether this PC's account no longer exists, as the service said on the last read of it: /api/account/status says so. */
  accountGone(): boolean { return this.goneAccount !== null && this.goneAccount === this.options.devices.account(); }
  /** One whole snapshot read now, in turn with pulls; null when the server gave no snapshot ports or there is nothing to read for. */
  readSnapshot(): Promise<ReadOutcome | null> {
    return this.exclusively(async () => {
      const answer = await this.askListingNamed();
      return (await readAccountSnapshot(this.snapshotReadPorts(), answer)).outcome;
    });
  }

  /**
   * The state and calls of this mailbox a snapshot read uses (mailbox-snapshot.ts): every write goes back through this
   * mailbox, and each is looked up when the read uses it. The device store is reached only through the calls it needs.
   */
  private snapshotReadPorts(): SnapshotReadPorts {
    return {
      devices: () => snapshotReadDevices(this.options.devices),
      snapshot: () => this.options.snapshot,
      stopped: () => this.stopped,
      pendingError: () => this.pendingError,
      snapshotPage: (account, cursor, used) => this.snapshotPage(account, cursor, used),
      snapshotRefusal: (error) => error instanceof AccountServiceRefusal && error.path === "/v1/pc/snapshot" ? error : null,
      checkListing: (binding) => this.listing.checkListing(binding),
      listingFresh: (binding) => this.listingFresh(binding),
      confirmListing: (binding, answer, at, wallAt) => this.listing.confirmListing(binding, answer, at, wallAt),
      markGone: (account) => { this.goneAccount = account; },
      fail: (error) => { this.error = error instanceof Error ? error.message : String(error); },
    };
  }

  /**
   * For a read with no pull beside it, on a PC a device's link bound: the listing the account names for it now, asked
   * with a mailbox call that reads, applies and acknowledges nothing. Undefined for any other PC, or with no answer.
   */
  private async askListingNamed(): Promise<NamedListing | undefined> {
    const account = this.options.devices.account();
    const binding = this.options.devices.linkBinding();
    if (account === null || binding === null || this.options.service instanceof Error || this.stopped) return undefined;
    try {
      const identity = this.options.identity();
      if (!identity) return undefined;
      // read as a pull reads it: an answer a pull would reject names nothing
      return { binding, account, seq: this.listing.nextSeq(), listing: (await this.page(identity, account, null)).listing };
    } catch { return undefined; }
  }

  /** Whether the account still holds the listing this PC was admitted in (ListingChecks.confirmsListing). */
  confirmsListing(binding: string): Promise<ListingVerdict> { return this.listing.confirmsListing(binding); }

  /** Whether a positive answer for this binding's listing stands now: what a grant or a commit made later than its check rests on. */
  listingFresh(binding: string): boolean { return this.listing.listingFresh(binding); }

  /** One ask of the account service for `binding`'s listing (askServiceListing): the state it reads and the calls it makes are this mailbox's. */
  private askListing(binding: string): Promise<ListingVerdict> {
    return askServiceListing({
      devices: () => askListingDevices(this.options.devices),
      identity: () => this.options.identity(),
      stopped: () => this.stopped,
      completion: () => this.completion,
      mailboxListing: (identity, account) => this.page(identity, account, null),
      confirmCompletion: (identity, scope) => this.confirmCompletion(identity, scope),
    }, binding);
  }

  /**
   * One press (docs/account.md): the account service's word that `account`, the one this PC's owner named, admitted
   * this PC within the last ten minutes. The admission is spent by this read. Null when there is none (404).
   */
  async admission(account: string, identity = this.options.identity()): Promise<{ readonly account: string; readonly new_until: string; readonly listing_id?: string } | null> {
    if (!identity) throw new Error("This PC has no relay identity");
    try {
      // the listing it was admitted in: the completion receipt after the bind names it (an older service names none)
      const answer = (await this.proved(identity, "/v1/pc/admission", { account, with_listing_id: true }))!;
      if (typeof answer.account !== "string" || typeof answer.new_until !== "string") throw new Error("The account service sent a malformed admission");
      const listing = typeof answer.listing_id === "string" && LISTING_ID.test(answer.listing_id) ? { listing_id: answer.listing_id } : {};
      return { account: answer.account, new_until: answer.new_until, ...listing };
    } catch (error) {
      if (error instanceof AccountServiceRefusal && error.status === 404) return null;
      throw error;
    }
  }

  /** Read evidence of this PC's taken admission without applying the target's records to the source binding. */
  async moveListing(identity: RelayIdentity, account: string): Promise<{ listing: string | null; admitted: boolean }> {
    const answer = await this.proved(identity, "/v1/pc/mailbox", { account, with_listing_id: true });
    const listing = answer === null ? undefined : namedListing(answer);
    const admitted = answer === null ? undefined : listingAdmitted(answer);
    if (listing === undefined || admitted === undefined) throw new Error("The account service did not name the PC's listing and admission");
    return { listing, admitted };
  }

  /** Apply the source's waiting removals before its rows become local pairings. No source read can straddle the switch. */
  commitMove<T>(binding: string, work: () => T): Promise<T | undefined> {
    return this.exclusively(async () => {
      if (this.stopped || this.options.devices.standingAccountBinding()?.bind_id !== binding) return undefined;
      this.drainedAt = null;
      await this.drain();
      if (this.drainedAt === null || this.error !== null) return undefined;
      const read = await readAccountSnapshot(this.snapshotReadPorts(), this.drainedListing, true);
      if (!read.whole || this.error !== null || this.stopped) return undefined;
      return work();
    });
  }

  /** A relay pass under the destination before the switch: `relay_limit` there gives the move up; the answer is the pass kept after it. */
  async moveRelayPass(identity: RelayIdentity, account: string): Promise<Record<string, unknown>> {
    const answer = await this.proved(identity, "/v1/pc/relay-pass", { account, pass_versions: [1, 2] });
    if (answer === null || parseRelayPass(answer.pass)?.payload.sid !== identity.server_id) throw new Error("The account service did not issue this PC a relay pass");
    return answer;
  }

  async leaveMovedAccount(identity: RelayIdentity, account: string): Promise<void> {
    const path = `/v1/pcs/${identity.server_id}/leave`;
    const response = await this.post(path, { server_id: identity.server_id, ...await this.prove(identity), account });
    if (response.status !== 204) throw await refusalOf(response, path);
  }

  /**
   * This PC is bound to `account` by an admission of `listing_id`: it tells the account service, with a proof scoped to
   * that account and listing (POST /v1/pc/complete, account#57), so its add is complete rather than only listed. Kept on
   * disk first and sent again after each pull until the service has it; never throws. A listing changed or gone since
   * (409 `listing_changed`) ends it: that add is no longer the one to complete.
   */
  async complete(account: string, listingId: string): Promise<void> {
    this.keepCompletion({ account, listing_id: listingId });
    await this.sendCompletion();
  }

  /** The receipt goes on disk first: sendCompletion sends it, now or after a pull. */
  private keepCompletion(scope: CompletionScope): void {
    this.completion = scope;
    this.writeCompletionFile(scope);
  }

  private writeCompletionFile(value: CompletionScope | null): void {
    try { if (this.options.completionPath) writePrivateState(this.options.completionPath, value); }
    catch (error) {
      console.error(`[account] the completion receipt could not be kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async confirmCompletion(identity: RelayIdentity, scope: CompletionScope) {
    const devices = this.options.devices;
    const binding = devices.serviceBinding();
    const bound = () => !this.stopped && binding !== null && devices.serviceBinding() === binding && devices.account() === scope.account
      && this.options.identity()?.server_id === identity.server_id;
    try { return await this.proved(identity, "/v1/pc/complete", { ...scope }, false, scope); }
    catch (error) {
      if (listingChanged(error) && bound() && devices.serviceListing() === scope.listing_id) devices.clearAccountBinding("unlisted", "account");
      throw error;
    }
  }

  private async sendCompletion(): Promise<void> {
    const scope = this.completion;
    const identity = this.options.identity();
    if (scope === null || !identity) return;
    const devices = this.options.devices;
    // a PC that left that account since has nothing of it to complete
    const done = devices.account() !== scope.account;
    // a binding that names no listing yet has this receipt as its proof of one: pinOldBinding spends it
    if (!done && devices.serviceBinding() !== null && devices.serviceListing() === undefined) return;
    // kept until the service takes it or says its listing changed: no other answer says the receipt is spent
    try {
      if (!done && !completed(await this.confirmCompletion(identity, scope))) {
        console.warn("[account] the account service sent no completion time for this PC's completed add");
        return;
      }
    } catch (error) {
      // a 429, a lapsed proof (401), a request that timed out and a 5xx are no word on the receipt: it is sent again after the next pull
      if (!listingChanged(error)) {
        console.warn(`[account] the account service did not take this PC's completed add yet: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    if (this.completion !== scope) return;
    this.completion = null;
    try { if (this.options.completionPath) writePrivateState(this.options.completionPath, null); } catch {}
  }

  /** The waiting records are retried by one run at a time (a pull, or settle), so none of them is ever out of the gate's sight. */
  private turn: Promise<unknown> = Promise.resolve();

  private exclusively<T>(run: () => Promise<T>): Promise<T> {
    const next = this.turn.then(run, run);
    this.turn = next.catch(() => undefined);
    return next;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    void this.pull();
    this.timer = setInterval(() => { void this.pull(); }, MAILBOX_PULL_MS);
    this.timer.unref?.();
  }

  /**
   * Whether the account service has an admission at most 10 minutes old naming `key` for this PC's
   * current account and relay identity. A miss pulls again, at most once every 10 seconds, so refused
   * requests cannot make the PC call the service at will.
   */
  currentAdmission(key: string): boolean {
    const account = this.options.devices.account();
    const identity = this.options.identity();
    if (account === null || !identity) return false;
    const at = this.admissions.get(scope(account, identity.server_id, key));
    const now = Date.now();
    return at !== undefined && now - at < ADMISSION_TTL_MS && at <= now + 60_000;
  }

  async admitted(key: string): Promise<boolean> {
    if (this.currentAdmission(key)) return true;
    if (this.pulling) await this.pulling;
    else if (Date.now() - this.lastAskedPull >= ASKED_PULL_MS) {
      this.lastAskedPull = Date.now();
      await this.pull();
    }
    return this.currentAdmission(key);
  }

  /**
   * `admitted`, telling an account service that did not answer apart from one that holds no admission for the key:
   * "unanswered" when the read it waited for got no answer from the service, false when the service answered.
   */
  async joinAdmitted(key: string): Promise<boolean | "unanswered"> {
    if (await this.admitted(key)) return true;
    return this.unanswered ? "unanswered" : false;
  }

  /** The account service is turned off on purpose: nothing can be asked of it, so nothing waits for its word. */
  serviceOff(): boolean {
    return this.options.service instanceof AccountServiceOff;
  }

  /** How long until a read for links may start, 0 when one may now (the keep's `service_retry_ms`). */
  serviceRetryMs(): number {
    return Math.max(0, Math.ceil(this.vouchNextAt - this.options.devices.waitClock().now()));
  }

  /**
   * Whether `account` vouched for `key` at this PC: the account service holds a fresh admission for it
   * (docs/relay.md, "Who gets in"). For a link made while a code made for a PC in no account lives; this PC
   * needs no member for it. It is answered by a read that starts after it was asked, so an admission posted before
   * the link was sent is seen. A read is two calls, the challenge and the mailbox call (which reads, applies and
   * acknowledges nothing), with VOUCH_READ_MS for both; one at a time, and VOUCH_READ_GAP_MS apart, so a flood of
   * links calls the service no more often. A 429 that names a later time starts no read before it, and a link that no
   * read can start for within VOUCH_READ_GAP_MS is answered at once (`unavailable`). So a link waits 15 seconds at most. The service's
   * ordinary admissions count, and its quiet ones (`quiet_admissions`) only for `firstLink`: a
   * device that paired with that code and links as this PC's first member. Never throws.
   */
  vouch(account: string, key: string, firstLink: boolean): Promise<Vouch> {
    const clock = this.options.devices.waitClock();
    const arrivedAt = clock.now();
    if (this.vouchNextAt > arrivedAt + VOUCH_READ_GAP_MS) return Promise.resolve(this.unvouched());
    return new Promise((resolve) => {
      const answer = (vouch: Vouch) => {
        this.vouchWaiters = this.vouchWaiters.filter((waiter) => waiter !== entry);
        resolve(vouch);
      };
      const entry: VouchWaiter = { account, key, firstLink, arrivedAt, answer };
      this.vouchWaiters.push(entry);
      this.nextVouchRead();
    });
  }

  private unvouched(): Vouch {
    return { unavailable: true, retryAfter: Math.max(1, Math.ceil(this.serviceRetryMs() / 1000)) };
  }

  /** Starts the read the oldest waiting link needs, now or when one may start. */
  private nextVouchRead(): void {
    if (this.vouchReading || this.vouchWaiters.length === 0) return;
    const clock = this.options.devices.waitClock();
    const now = clock.now();
    if (now < this.vouchNextAt) {
      this.vouchTimer ??= clock.setTimeout(() => { this.vouchTimer = undefined; this.nextVouchRead(); }, this.vouchNextAt - now);
      return;
    }
    const account = this.vouchWaiters[0]!.account;
    // the links waiting now, and none that comes during the read: a read answers only links that came before it began
    const judged = this.vouchWaiters.filter((waiter) => waiter.account === account);
    this.vouchReading = true;
    this.vouchNextAt = now + VOUCH_READ_GAP_MS;
    void this.readAdmissions(account).then((read) => {
      this.vouchReading = false;
      for (const waiter of judged) {
        waiter.answer(read === null ? this.unvouched() : { vouched: read.ordinary.has(waiter.key) || (waiter.firstLink && read.quiet.has(waiter.key)) });
      }
      // a 429 named a time past the bound of links that came meanwhile: they are answered now, not held
      for (const waiter of [...this.vouchWaiters]) if (this.vouchNextAt > waiter.arrivedAt + VOUCH_READ_GAP_MS) waiter.answer(this.unvouched());
      this.nextVouchRead();
    });
  }

  /** One read of `account`'s admissions for this PC: its ordinary and its quiet ones, or null when it failed. */
  private async readAdmissions(account: string): Promise<{ ordinary: Set<string>; quiet: Set<string> } | null> {
    const service = this.options.service;
    let identity: RelayIdentity | undefined;
    try { identity = this.options.identity(); } catch { return null; }
    if (service instanceof Error || !identity) return null;
    const clock = this.options.devices.waitClock();
    const controller = new AbortController();
    let timedOut: () => void = () => {};
    const late = new Promise<null>((resolve) => { timedOut = () => resolve(null); });
    const cancel = clock.setTimeout(() => { controller.abort(); timedOut(); }, VOUCH_READ_MS);
    const call = async (path: string, body: unknown) => {
      const response = await (this.options.fetch ?? fetch)(new Request(service + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal,
      }));
      if (response.status === 429) {
        // a wait it names holds every read back that long; without one, the next read starts VOUCH_READ_GAP_MS after this one
        const wait = retryAfterSeconds(response.headers.get("retry-after"));
        if (wait !== null) this.vouchNextAt = Math.max(this.vouchNextAt, clock.now() + Math.min(wait * 1000, SERVICE_RETRY_MAX_MS));
      }
      if (!response.ok) throw new Error(`The account service answered ${response.status} to ${path}`);
      return await response.json() as Record<string, unknown>;
    };
    const read = async () => {
      const challenge = await call("/v1/pc/challenge", { server_id: identity.server_id, public_key: bytesToHex(importPublicKey(identity.public_key)) });
      if (typeof challenge.challenge_id !== "string") return null;
      const proof = answerServerChallenge(challenge.frame, importSecretKey(identity.secret_key),
        { server_id: identity.server_id, role: "account", connection_id: challenge.challenge_id });
      if (!proof) return null;
      const mailbox = await call("/v1/pc/mailbox", { server_id: identity.server_id, challenge_id: challenge.challenge_id, proof, account, ack: null });
      return { ordinary: admissionKeys(mailbox.admissions), quiet: admissionKeys(mailbox.quiet_admissions) };
    };
    try { return await Promise.race([read().catch(() => null), late]); }
    finally { cancel(); }
  }

  /**
   * A sign-in this PC could not accept: a member may have added the device on another PC a moment ago,
   * and its signed add then waits in the mailbox (docs/account.md, "Account service API"). On a PC in
   * an account this waits at most `waitMs` for a fresh pull. The AUTH ID stands for its key until a
   * read lets us prove it. A new ID asks for a read that starts after it arrived; everyone waiting
   * for that slot shares the read. Failed reads spend only the PC-wide gate, not an ID's minute.
   */
  async pullForRefusedSignIn(deviceId: string, waitMs = SIGN_IN_WAIT_MS): Promise<void> {
    const account = this.options.devices.account();
    if (account === null || this.stopped || this.options.service instanceof Error) return;
    const clock = this.options.devices.waitClock();
    const now = clock.now();
    const until = now + waitMs;
    const id = `${account}\0${deviceId}`;
    const kept = this.signInPulls.get(id);
    let batch = kept && now < kept.holdUntil ? kept : undefined;
    if (batch === undefined) {
      if (Math.max(this.signInNextAt, this.retryAt()) > until || waitMs <= 0) return;
      if (this.pendingSignIn?.account !== account) {
        this.pendingSignIn?.cancel?.();
        this.pendingSignIn?.finish(false);
        const { promise: done, resolve } = Promise.withResolvers<void>();
        const queued: SignInBatch = { account, until, done, holdUntil: Infinity, finish: (read) => {
          queued.holdUntil = read && queued.startedAt !== undefined ? queued.startedAt + SIGN_IN_PULL_MS : -Infinity;
          resolve();
        } };
        this.pendingSignIn = queued;
      }
      batch = this.pendingSignIn;
      batch.until = Math.max(batch.until, until);
      if (this.signInPulls.size >= SIGN_IN_IDS_MAX) {
        for (const [key, entry] of this.signInPulls) {
          if (now >= entry.holdUntil) this.signInPulls.delete(key);
        }
      }
      if (this.signInPulls.size < SIGN_IN_IDS_MAX) this.signInPulls.set(id, batch);
      this.startSignInBatch(batch);
    }
    let cancel: (() => void) | undefined;
    const late = new Promise<void>(resolve => { cancel = clock.setTimeout(resolve, waitMs); });
    try { await Promise.race([batch.done, late]); }
    finally { cancel?.(); }
  }

  private startSignInBatch(batch: SignInBatch): void {
    if (this.pendingSignIn !== batch || batch.cancel !== undefined) return;
    const clock = this.options.devices.waitClock();
    const now = clock.now();
    const startAt = Math.max(this.signInNextAt, this.retryAt());
    if (this.stopped || this.options.devices.account() !== batch.account || Math.max(now, startAt) > batch.until) {
      this.pendingSignIn = undefined;
      batch.finish(false);
    } else if (this.pulling) {
      const resume = () => { batch.cancel = undefined; this.startSignInBatch(batch); };
      let waiting = true;
      batch.cancel = () => { waiting = false; };
      const settled = () => { if (waiting) resume(); };
      void this.pulling.then(settled, settled);
    } else if (startAt > now) {
      batch.cancel = clock.setTimeout(() => { batch.cancel = undefined; this.startSignInBatch(batch); }, startAt - now);
    } else {
      // The pull may have to wait for the mailbox's other work. Keep accepting IDs until it actually starts.
      batch.cancel = () => {};
      void this.pullNow(batch).then(() => batch.finish(batch.startedAt !== undefined && this.error === null && clock.now() >= this.retryAt()), () => batch.finish(false));
    }
  }

  /**
   * A pull a drive member's `?fresh=1` asked for: one that starts after the request. True only when it
   * read the whole mailbox without an error, so nothing the service holds for this PC is left unread
   * (docs/account.md, "PC API"); true with no account service at all, as there is no mailbox to read.
   */
  async freshen(reason: "enrollment" | "disconnect" = "enrollment"): Promise<boolean> {
    if (this.options.service instanceof AccountServiceOff) return this.pendingError === null;
    const asked = Date.now();
    // a pull under way may have read the mailbox before this request: the answer waits for one that starts after it,
    // which every request waiting meanwhile shares (pull)
    if (reason === "disconnect") await this.requestFreshPull();
    else {
      // A peer checking an enrollment waits for the account's answer. It does not spend
      // part of its deadline waiting for a removal hint's rate-limit window to expire.
      if (this.pulling) await this.pulling;
      await this.pull();
    }
    if (this.drainedAt === null || this.drainedAt < asked) return false;
    const account = this.options.devices.account();
    const identity = this.options.identity();
    const current = account === null || !identity ? null : scope(account, identity.server_id, "");
    return this.error === null && current !== null && this.drainedScope === current;
  }

  /** One trailing read for every request during a pull or the four-second PC-wide gap. A read
   * already under way may predate the removal; dropping the hint in the gap would lose it. */
  private requestFreshPull(): Promise<number> {
    const clock = this.options.devices.waitClock();
    const start = () => {
      this.queuedFresh = undefined;
      if (this.stopped) return Promise.resolve(0);
      this.nextFreshAt = clock.now() + 4_000;
      return this.pull();
    };
    if (this.queuedFresh) return this.queuedFresh;
    if (!this.pulling && clock.now() >= this.nextFreshAt) return start();
    const afterPull = async () => {
      const wait = this.nextFreshAt - clock.now();
      if (wait > 0) await new Promise<void>(resolve => clock.setTimeout(resolve, wait));
      // A periodic pull may have started during the wait. Its result (including failure)
      // does not answer this request, which needs its own later read.
      if (this.pulling) await this.pulling.catch(() => undefined);
      return start();
    };
    this.queuedFresh = Promise.resolve(this.pulling).then(afterPull, afterPull);
    return this.queuedFresh;
  }

  settle(): Promise<number> {
    return this.exclusively(() => this.settleNow());
  }

  private async settleNow(): Promise<number> {
    const identity = this.options.identity();
    if (!identity || this.pendingError !== null || this.pending.length === 0) return 0;
    const early = this.pending.splice(0);
    this.draining = early;
    try {
      const applied = await this.retry(early, identity.server_id);
      return applied;
    } finally {
      this.pending = [...early, ...this.pending];
      this.draining = [];
      if (this.options.pendingPath) writePrivateState(this.options.pendingPath, this.pending);
    }
  }

  private async retry(early: unknown[], serverId: string): Promise<number> {
    let applied = 0;
    for (let progress = true; progress && early.length;) {
      // A removal listener can shrink `early` during apply. Walk a snapshot and never put its dropped entries back.
      const pass = [...early];
      if (pass.length === 0) break;
      for (let start = 0; start < pass.length; start += ACCOUNT_RECORDS_MAX) {
        const batch = pass.slice(start, start + ACCOUNT_RECORDS_MAX).filter((record) => early.includes(record));
        const outcomes = await applyAccountRecords(this.options.devices, batch, serverId, Date.now(), this.gates());
        applied += outcomes.filter(({ outcome }) => outcome === "applied").length;
        const done = new Set(batch.filter((_record, index) => !waits(outcomes[index])));
        for (let index = early.length - 1; index >= 0; index--) {
          if (done.has(early[index])) early.splice(index, 1);
        }
      }
      progress = pass.some(value => !early.includes(value));
    }
    return applied;
  }

  /**
   * A `remove` a client relayed (POST /api/account/records) that was refused only because its signer
   * is not a member here yet: kept with the mailbox's own such records, so it applies on the pull after
   * its signer joins (#2956). One already waiting is not kept twice, and none is kept once PENDING_MAX
   * wait: a relayed record never pushes out one that waits already. False when it could not be kept,
   * so the client hears the outcome is undecided and sends it again.
   */
  wait(record: unknown): boolean {
    if (removedKey(record) === null) return false;
    const waiting = this.waiting();
    const text = JSON.stringify(record);
    if (waiting.some((kept) => JSON.stringify(kept) === text)) return true;
    // a PC whose account state cannot be trusted keeps nothing for later: the record is undecided, and its sender tries
    // again once the state is repaired, as apply() answers it (records.ts)
    if (this.pendingError !== null || this.options.devices.accountError !== null) return false;
    const next = [...this.pending, record];
    if (waiting.length >= PENDING_MAX) return false;
    // on disk first, with the ones a pull is retrying, so a stop (or a failed write) loses none of them
    if (this.options.pendingPath) writePrivateState(this.options.pendingPath, [...this.draining, ...next]);
    this.pending = next;
    return true;
  }

  stop(): void {
    this.stopped = true;
    this.pendingSignIn?.cancel?.();
    this.pendingSignIn?.finish(false);
    this.pendingSignIn = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async drain(): Promise<number> {
    this.drainedListing = undefined;
    this.drainedVersion = undefined;
    const account = this.options.devices.account();
    let identity: RelayIdentity | undefined;
    try { identity = this.options.identity(); } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return 0;
    }
    if (account === null || !identity) return 0;
    const linked = this.options.devices.linkBinding();
    if (this.options.service instanceof Error) { this.error = this.options.service.message; return 0; }
    // a removal refused for a local reason would be acknowledged and lost: collect nothing until it is fixed
    if (this.options.devices.accountError !== null) { this.error = this.options.devices.accountError; return 0; }
    if (this.pendingError !== null) { this.error = this.pendingError; return 0; }
    let applied = 0;
    let ack: number | null = null;
    const early: unknown[] = this.pending.splice(0);
    this.draining = early;
    const retry = async () => { applied += await this.retry(early, identity.server_id); };
    /** On disk before any page that put a record here is acknowledged, so a stop never loses one. */
    const save = () => {
      if (early.length + this.pending.length > PENDING_MAX) throw new Error("Too many pending removals to acknowledge the mailbox page");
      if (this.options.pendingPath) writePrivateState(this.options.pendingPath, [...early, ...this.pending]);
    };
    let complete = false;
    this.drainedAt = null;
    try {
      const admissions = new Map<string, number>();
      await retry();
      for (let page = 0; ; page++) {
        const seq = page === 0 && linked !== null ? this.listing.nextSeq() : null;
        const { entries, waiting, listing, version } = await this.page(identity, account, ack);
        if (seq !== null && linked !== null) this.drainedListing = { binding: linked, account, listing, seq };
        if (page === 0) this.drainedVersion = version;
        for (const admission of waiting) admissions.set(scope(account, identity.server_id, admission.key), Date.parse(admission.at));
        if (entries.length === 0) { complete = true; break; }
        if (page === MAX_PAGES) break;
        const opensAll = this.options.devices.opensAll();
        const batchSize = opensAll ? 1 : ACCOUNT_RECORDS_MAX;
        for (let start = 0; start < entries.length; start += batchSize) {
          const batch = entries.slice(start, start + batchSize).map(({ record }) => record);
          const record = batch[0];
          if (opensAll && isAllow(record)) continue;
          if (opensAll && typeof record === "object" && record !== null && "kind" in record && record.kind === "block") {
            // a block keeps nobody out any more (#5306): it is refused as record_invalid, and the read goes on unless this
            // PC fails closed
            if (this.options.devices.failsClosed) throw new Error("Mailbox block not applied: record_invalid");
            continue;
          }
          // a remove waiting on its signer joins `early` at once, so an add for its key later in the page meets it
          const queued = new Set<unknown>();
          const keep = (record: unknown) => {
            // Do not requeue one the removal listener dropped between application and outcome processing.
            if (queued.has(record)) return true;
            queued.add(record);
            const text = JSON.stringify(record);
            if (!early.some((kept) => JSON.stringify(kept) === text)) early.push(record);
            return true;
          };
          const gates = this.gates();
          const outcomes = await applyAccountRecords(this.options.devices, batch, identity.server_id, Date.now(), gates, keep);
          applied += outcomes.filter(({ outcome }) => outcome === "applied").length;
          outcomes.forEach((outcome, index) => { if (waits(outcome)) keep(batch[index]); });
        }
        await retry();
        save();
        // every record read is acknowledged, refused ones too, so a refused one cannot hold the rest back
        ack = Math.max(...entries.map(({ seq }) => seq));
      }
      save();
      this.pending = [...early, ...this.pending];
      this.draining = [];
      this.admissions = admissions;
      this.lastPullAt = new Date().toISOString();
      this.error = null;
      this.unanswered = false;
      if (complete) { this.drainedAt = Date.now(); this.drainedScope = scope(account, identity.server_id, ""); }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      // fetch fails with a TypeError only when no answer came; a call's own deadline ends it as a TimeoutError
      this.unanswered = error instanceof TypeError || (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"));
      try { save(); } catch {}
      this.pending = [...early, ...this.pending];
      this.draining = [];
    }
    return applied;
  }



  private async post(path: string, body: unknown): Promise<Response> {
    const response = await (this.options.fetch ?? fetch)(new Request(String(this.options.service) + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000), redirect: "error",
    }));
    if (response.ok) this.pullRetryAt = Number.NEGATIVE_INFINITY;
    else if (response.status === 429 || response.status === 503) {
      const header = response.headers.get("retry-after");
      const seconds = retryAfterSeconds(header);
      const delay = seconds === null ? (header === null ? NaN : Date.parse(header) - Date.now()) : seconds * 1000;
      if (delay > 0) {
        const at = this.options.devices.waitClock().now() + Math.min(delay, SERVICE_RETRY_MAX_MS);
        this.pullRetryAt = Math.max(this.retryAt(), at);
        this.pullRetryAccount = this.options.devices.account();
      }
    }
    return response;
  }

  /** Until when the account service's last 429 or 503 holds pulls back: a later answer that succeeded, or another account, ends it. */
  private retryAt(): number {
    if (this.pullRetryAccount !== this.options.devices.account()) this.pullRetryAt = Number.NEGATIVE_INFINITY;
    return this.pullRetryAt;
  }

  /** One POST to the account service; `gone` answers 410 with null instead of throwing. */
  private async call(path: string, body: unknown, gone = false): Promise<Record<string, unknown> | null> {
    const response = await this.post(path, body);
    if (gone && response.status === 410) return null;
    if (!response.ok) throw await refusalOf(response, path);
    return await response.json() as Record<string, unknown>;
  }

  /**
   * A fresh, single-use proof of this PC's relay key for the `account` role: a challenge of the account service, answered.
   * A completion's proof answers for its account and listing alone (account#57): its context is not the wire nonce.
   */
  private async prove(identity: RelayIdentity, completion?: CompletionScope): Promise<{ challenge_id: string; proof: string }> {
    const challenge = (await this.call("/v1/pc/challenge", { server_id: identity.server_id, public_key: bytesToHex(importPublicKey(identity.public_key)), ...(completion ? { completion } : {}) }))!;
    // Rollback exposes the original native property-read error for a JSON null response.
    if ((this.options.devices.opensAll() && challenge === null) || typeof challenge.challenge_id !== "string") throw new Error("The account service sent no challenge");
    const context = completion ? `pc-complete/1:${completion.account}:${completion.listing_id}:${challenge.challenge_id}` : challenge.challenge_id;
    const proof = answerServerChallenge(challenge.frame, importSecretKey(identity.secret_key),
      { server_id: identity.server_id, role: "account", connection_id: context });
    if (!proof) throw new Error("The account service sent a malformed challenge");
    return { challenge_id: challenge.challenge_id, proof };
  }

  /** A PC route called with a fresh proof of this PC's relay key for the `account` role. */
  private async proved(identity: RelayIdentity, path: string, body: Record<string, unknown>, gone = false, completion?: CompletionScope): Promise<Record<string, unknown> | null> {
    return await this.call(path, { server_id: identity.server_id, ...await this.prove(identity, completion), ...body }, gone);
  }

  /**
   * This PC's own proof for its listing (`PUT /v1/pcs/{server_id}` with `challenge_id` and `proof`): only a PUT that carries
   * it lists the PC again within 30 days of its leave (`ovis logout`). Handed to this PC's own window or CLI alone
   * (POST /api/account/pc-proof), which sends it at once: it is spent by that PUT and lapses after a minute.
   */
  async listingProof(expectedServerId?: string): Promise<{ server_id: string; challenge_id: string; proof: string }> {
    const identity = this.options.identity();
    if (!identity) throw new Error("This PC has no relay identity");
    if (expectedServerId !== undefined && identity.server_id !== expectedServerId) throw new Error("This PC's relay identity changed.");
    return { server_id: identity.server_id, ...await this.prove(identity) };
  }

  /**
   * One page of the account's snapshot (Step 2, G1; only with OVIS_ACCOUNT_OPENS_ALL): page 0 asks for a new snapshot,
   * every later page names the first page's id. The page is checked by readSnapshot, never here.
   */
  async snapshotPage(account: string, cursor: { snapshot: string | null; page: number }, used?: UsedReport): Promise<PageAnswer> {
    const identity = this.options.identity();
    if (!identity) throw new Error("This PC has no relay identity");
    const page = await this.proved(identity, "/v1/pc/snapshot", { account, page: cursor.page, ...(cursor.snapshot === null ? {} : { snapshot: cursor.snapshot }), ...(cursor.page === 0 && used !== undefined ? { used } : {}) }, true);
    return page === null ? { snapshot_gone: true } : { page };
  }

  private async page(identity: RelayIdentity, account: string, ack: number | null): Promise<{ entries: { seq: number; record: unknown }[]; waiting: { key: string; at: string }[]; listing: string | null | undefined; admitted: boolean | undefined; version: string | undefined }> {
    const mailbox = (await this.proved(identity, "/v1/pc/mailbox", { account, ack, with_listing_id: true, with_snapshot_version: true }))!;
    const records = mailbox.records;
    if (!Array.isArray(records) || !records.every((entry) => typeof entry === "object" && entry !== null && Number.isSafeInteger((entry as { seq?: unknown }).seq))) {
      throw new Error("The account service sent a malformed mailbox");
    }
    const admissions = Array.isArray(mailbox.admissions) ? mailbox.admissions : [];
    const waiting = admissions.filter((a): a is { key: string; at: string } => typeof a === "object" && a !== null
      && isAccountKeyEncoding((a as { key?: unknown }).key) && typeof (a as { at?: unknown }).at === "string" && !Number.isNaN(Date.parse((a as { at: string }).at)));
    return { entries: records as { seq: number; record: unknown }[], waiting, listing: namedListing(mailbox), admitted: listingAdmitted(mailbox), version: snapshotVersion(mailbox) };
  }
}
