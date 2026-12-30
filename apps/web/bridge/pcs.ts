// a page that a PC has served begins without it
import "./lib/builtins.ts";
import { indexedAccountService } from "../../../packages/account/service.ts";
import { SignedOutError } from "../../../packages/account/service-wire.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, watchAccountWrites } from "../../../packages/account/store.ts";
import { type AccountListing, signedInAccount } from "./lib/account/accountListing.ts";
import { browserCandidates, browserPcOpen } from "./lib/account/browserPcOpen.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "./lib/account/myPcs.ts";
import { indexedDeviceStore, SAVED_PCS_CHANGED_EVENT, watchSavedDeviceWrites } from "./lib/relay/device.ts";
import { LISTED } from "./lib/nextKept.ts";
import { stillReady } from "./lib/nextShell.ts";
import { nativeDirectSocket, nativeDirectTailnet } from "./lib/relay/directSocket.ts";
import { fits } from "./lib/relay/fits.ts";
import type { OpenOtherPc, OtherPcCandidate, OtherPcTransport } from "./lib/relay/otherPc.ts";
import { PC_RECHECK_MS } from "./lib/relay/pcHub.ts";
import { pcRefusal } from "./lib/relay/pcRefusals.ts";
import { asEventStream } from "./lib/relay/relayStreams.ts";
import { keyAgain, SIGN_IN_KEY_REGISTERED_EVENT } from "./lib/account/signInKey.ts";
import { readRemovals, subscribeRemovals } from "./lib/relay/removedPcs.ts";
import { revokeResourceUrl } from "./lib/relay/resources.ts";
import { RelayPcOfflineError, RelayUnreachableError, SecurityOfferChangedError } from "./lib/relay/channel.ts";
import { failureOf } from "./lib/relay/shellState.ts";
import { WITHOUT } from "../../../packages/wire/renew.ts";
import { compareVersions, parseVersion } from "./lib/relay/skew.ts";
import { openRelayTransport, type RelayTransport } from "./lib/relay/transport.ts";
import { thisDeviceLabel } from "./lib/phone.ts";
import { CarrierDownError } from "./lib/transport.ts";
import type { Reached } from "../client/way.ts";
import { ready, sleep } from "./ready.ts";
import { Renewal } from "./renewal.ts";
import { kept, remember, says, type Shown, until } from "./shown.ts";
import { holdBack } from "./socket.ts";

/** After an open that failed, and longer after each one more: until then who asks hears at once that the PC is away. Whoever looks at the page again asks anew. */
const AGAIN_MS = 1_500, LONGEST_MS = 60_000;
/** Between two tries to listen where a connection that seems to be there takes no request, and so many of them. */
const SOON_MS = 100, TRIES = 5;
/** So long a PC that this device does not know is looked for in the account, whose service may be slow; and so soon this device's records are read again after they could not be. */
const ACCOUNT_MS = 10_000, RECORDS_MS = 5_000;
/** So long the first word that a PC is too old waits for its update to be asked for: with that word the page may leave. */
const RENEWS_MS = 3_000;

export { loadedAnew } from "./lib/relay/fits.ts";

type Why = ReturnType<typeof failureOf>;
/** One of the two is too old for the other, and this device is not let in, or not before somebody has said so. All else is a PC that is not there. */
const OLD: ReadonlySet<Why> = new Set<Why>(["pc-older", "needs-update"]), SHUT: ReadonlySet<Why> = new Set<Why>(["revoked", "identity-changed", "offer-changed", "account-refused", "not-in-account", "not-added-yet"]);
/** In what way a PC that is not there is not there, as the new client reads it (apps/web/client/pc.ts). */
function answerFor(error: unknown): Response {
  if (error instanceof SignedOutError) return says(401, "signed_out");
  const why = failureOf(error, { code: false, paired: true });
  if (OLD.has(why)) return says(409, "pc_update_required");
  // this app is what is too old there, and not that PC: the first page says so ("app-older")
  return SHUT.has(why) ? says(401, "signed_out") : says(503, "machine_offline");
}

/** With what a PC is opened. The relay of a pairing is no part of that while it is open: the one it came by may be written into it. */
const openedWith = ({ relay, browser, saved }: OtherPcCandidate, open: boolean): string => JSON.stringify([
  browser && [browser.account, browser.signInId, browser.serverPublicKey, relay], saved && [saved.deviceId, saved.publicSpki, saved.serverPublicKey, open || saved.relay],
]);

type Opens = (away: (yes: boolean) => void) => OpenOtherPc;
/** As today's shell opens the PCs beside the page's own: by the account where it lists the PC, else by the pairing, and in an app also without the relay. `away` hears what the relay says of the PC long before the wait for it is over. */
const opens: Opens = (away) => browserPcOpen(undefined, (offer, options) => {
  const direct = nativeDirectSocket();
  return openRelayTransport(offer, { ...options, watchSilence: true, onAssigned: (online) => { away(online === false); }, ...direct ? { directSocket: direct, directTailnet: nativeDirectTailnet() } : {} });
});

/** One PC this device reaches by itself. Its connection is opened by the first request, and then held by the transport. */
export class PhonePc {
  #transport: OtherPcTransport | undefined;
  #opening: Promise<OtherPcTransport> | undefined;
  #failed: { readonly error: unknown; readonly until: number; readonly pause: number } | undefined;
  /** While it is opened: the relay has nobody for this PC, which may still come. */
  #away = Promise.withResolvers<void>();
  #nobody = false;
  readonly #closed = new AbortController();
  /** Who waits for its connection, told once there is none to wait for any more. */
  readonly #waits = new Set<() => void>();
  // All callbacks from an open, including a refusal after a successful login, belong to its turn.
  #turn = 0;
  #unlisten: (() => void) | undefined;
  #met = false;
  readonly #renewal: Renewal;
  #isOld = false;

  /** `told` hears of a PC that only today's screens can open: its Ovis is from before the new ones, or it does not let this device in. `because` hears whenever there is another cause why it is not reached, and whenever it is reached another way. `leaves`, asked as a PC newer than this page is reached for the first time, says whether the page goes for one of now. */
  constructor(readonly candidate: OtherPcCandidate, private readonly told: () => void, private readonly open = opens, readonly because: () => void = () => {}, private readonly leaves: (version: string) => boolean = () => false) {
    const key = `ovis:renewal-failed:${candidate.server_id}`;
    this.#renewal = new Renewal(() => { this.because(); }, { get: () => kept<string>(key), set: (revision) => { remember(key, revision); } });
  }

  /** Its transport, once it was reached; null where it cannot be. */
  async connected(): Promise<OtherPcTransport | null> { const transport = await this.#up(); return transport instanceof Response ? null : transport; }

  /** Whether what it is opened with is still so. Under another sign-in or a new pairing it is another one: nothing of this one is used for that. */
  isStill(now: OtherPcCandidate): boolean {
    const open = this.#transport !== undefined || this.#opening !== undefined;
    // a pairing made while the account holds it open is for the next time
    const { saved, ...account } = now, same = !this.candidate.saved && this.#transport && saved ? account : now;
    return openedWith(this.candidate, open) === openedWith(same, open);
  }

  close(): void {
    this.#closed.abort();
    this.#renewal.close();
    const transport = this.#transport;
    this.#gone();
    transport?.close();
  }
  #gone(): void {
    ++this.#turn;
    this.#unlisten?.();
    this.#unlisten = undefined;
    this.#transport = undefined;
    for (const look of [...this.#waits]) look();
  }

  /** Why it is not reached, as far as that is known (`Reached` in apps/web/client/way.ts). */
  get cause(): Reached["cause"] {
    if (this.#transport) return this.#transport.unreached;
    if (this.#nobody) return "pc";
    if (!this.#failed) return undefined;
    const { error } = this.#failed, why = failureOf(error, { code: false, paired: true });
    // it stands for all that nobody knows more of, too
    if (why === "relay-unreachable") return error instanceof RelayUnreachableError ? "relay" : undefined;
    return why === "pc-offline" || why === "pc-unresponsive" ? "pc" : "other";
  }

  /** Why the last try failed, in all that is known of it; undefined while none has. */
  get why(): Why | undefined { return this.#failed && failureOf(this.#failed.error, { code: false, paired: true }); }

  /** On which way what the two agree on for their security was changed, where that is why the last try ended. */
  get blocked(): "relay" | "network" | undefined { const error = pcRefusal(this.candidate.server_id) ?? this.#failed?.error; return error instanceof SecurityOfferChangedError ? error.path : undefined; }

  /** What it sends goes through a relay just now, and not straight to this device. */
  get relayed(): boolean { return this.#transport?.route === "relay"; }

  /** How the update of an Ovis that is too old stands (`Reached` in apps/web/client/way.ts). */
  get update(): Reached["update"] { return this.#renewal.state; }
  /** Somebody has it updated. Whether the PC took that on. */
  async renew(): Promise<boolean> {
    const transport = this.#transport;
    return transport !== undefined && transport.role !== "watch" && await this.#renewal.press((target, init) => transport.fetch(target, init));
  }

  /** Somebody does not want to wait for the next try. */
  again(): void {
    this.#soon();
    const transport = this.#transport;
    if (transport?.route === undefined) transport?.reconnectNow?.();
    else void transport.probeCarrier?.();
  }
  #soon(): void { if (this.#failed) this.#failed = { ...this.#failed, until: 0, pause: AGAIN_MS }; }

  /** Somebody looks at the page again. */
  wake(): void {
    this.#soon();
    // too many windows had this PC open, and one of them is wanted now
    if (this.#transport?.unreached === "places") this.#transport.reconnectNow?.();
  }

  /** Its transport, whose connection may be down just now; or why it has none. */
  async #up(signal?: AbortSignal | null): Promise<OtherPcTransport | Response> {
    if (this.#closed.signal.aborted) return says(503, "machine_offline");
    if (this.#transport) return this.#transport;
    // only somebody's press opens it again, and that is on today's page
    const refused = pcRefusal(this.candidate.server_id);
    if (refused) { this.told(); return answerFor(refused); }
    if (!this.#opening && this.#failed && Date.now() < this.#failed.until) return answerFor(this.#failed.error);
    if (!this.#opening) {
      const turn = ++this.#turn;
      const current = (): boolean => !this.#closed.signal.aborted && turn === this.#turn;
      const away = this.#away = Promise.withResolvers<void>();
      const lost = (error: unknown): void => {
        if (!current()) return;
        const pause = error instanceof RelayPcOfflineError ? AGAIN_MS : Math.min(this.#failed ? this.#failed.pause * 2 : AGAIN_MS, LONGEST_MS);
        this.#failed = { error, until: Date.now() + pause, pause };
        this.#nobody = false;
        this.#gone();
        this.because();
        if (answerFor(error).status !== 503 || this.why === "app-older") this.told();
      };
      // Publish the one promise before the opener can call back into this PC.
      this.#opening = Promise.resolve().then(() => {
        this.#closed.signal.throwIfAborted();
        const connect: OpenOtherPc = this.open((yes) => {
          if (!current() || this.#transport) return;
          this.#nobody = yes;
          if (yes) { away.resolve(); this.because(); }
        });
        return connect(this.candidate.server_id, this.#closed.signal, lost, this.candidate);
      }).then((opened) => {
        if (!current()) { opened.close(); throw new CarrierDownError(); }
        const { server } = opened as Partial<RelayTransport>, isFirst = !this.#met;
        this.#met = true;
        // whom it does not go together with is not reached, for that cause
        try { if (server && fits(server) === "newer" && isFirst && this.leaves(server.version)) throw new CarrierDownError(); } catch (error) { opened.close(); lost(error); throw error; }
        this.#failed = undefined;
        this.#nobody = false;
        this.#transport = opened;
        this.#unlisten = opened.onRouteChange?.(() => {
          // the PC may have been updated while its connection was down. What tells of it is still at work on the new one
          try { if (server && opened.route) fits((opened as RelayTransport).server!); } catch (error) { lost(error); queueMicrotask(() => { opened.close(); }); return; }
          this.because();
        });
        this.because();
        return opened;
      }, (error: unknown) => { lost(error); throw error; })
        .finally(() => { this.#opening = undefined; });
      // whoever asked for it may be gone when it fails
      this.#opening.catch(() => {});
    }
    const offline = this.#away.promise.then(() => says(503, "machine_offline"));
    try { return await until(Promise.race([this.#opening, offline]), signal); } catch (error) { signal?.throwIfAborted(); return answerFor(error); }
  }

  /**
   * `target` begins at the root of this PC. What only listens waits until the connection is back. All else is told at once
   * where it is gone, and soon where the first is still being made (ready), that the PC has not heard of it: nothing is
   * typed later than somebody meant it.
   */
  async fetch(target: string, init: RequestInit = {}): Promise<Response> {
    const { signal } = init, listens = /^(?:\/pc\/[^/]+)?\/v1\/events(?:\?|$)/.test(target);
    // so it keeps nobody waiting who wants to go over to a better connection
    if (listens) asEventStream(init);
    for (let tries = TRIES; ;) {
      const transport = this.#transport ?? await ready(this.#up(signal), init);
      if (transport instanceof Response) return transport;
      try {
        if (listens && !await this.#carrier(transport, signal)) return says(503, "machine_offline");
        const version = parseVersion((transport as Partial<RelayTransport>).server?.version ?? "");
        // the oldest of them would end the connection over a header it does not know
        if (version && compareVersions(version, WITHOUT) < 0) return await this.#tooOld(transport);
        const answer = await transport.fetch(target, init);
        if (!listens || !answer.ok) return answer;
        if (answer.headers.get("content-type")?.startsWith("text/event-stream")) {
          this.#isOld = false;
          this.#renewal.done();
          return answer;
        }
        // an Ovis from before the new screens answers with its own page
        void answer.body?.cancel();
        return await this.#tooOld(transport);
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof CarrierDownError) && !listens) throw error;
        if (!listens || --tries === 0) return says(503, "machine_offline");
        // the connection went while it was asked: it is asked again on the next one
        await until(sleep(SOON_MS), signal);
      }
    }
  }

  /** Whoever comes to such a PC has it updated, unless they may only watch it. */
  async #tooOld(transport: OtherPcTransport): Promise<Response> {
    const looks = transport.role === "watch" ? undefined : this.#renewal.look((target, init) => transport.fetch(target, init));
    if (!this.#isOld) {
      this.#isOld = true;
      await Promise.race([looks, sleep(RENEWS_MS)]);
    }
    this.told();
    return says(409, "pc_update_required");
  }

  /** Waits for the connection: false once `transport` is over and there will be none. */
  async #carrier(transport: OtherPcTransport, signal?: AbortSignal | null): Promise<boolean> {
    let stop: (() => void) | undefined, look = (): void => {};
    const come = new Promise<void>((resolve) => { look = () => { if (transport.route !== undefined || this.#transport !== transport) resolve(); }; });
    this.#waits.add(look);
    try {
      stop = transport.onRouteChange?.(look);
      look();
      await until(come, signal);
      return this.#transport === transport;
    } finally { stop?.(); this.#waits.delete(look); }
  }

  /** Once there is a connection to open it on, until `signal`. */
  async openSocket(target: string, signal?: AbortSignal): Promise<WebSocket> {
    const transport = await this.#up(signal);
    if (transport instanceof Response || !await this.#carrier(transport, signal)) throw new CarrierDownError();
    const socket = transport.openSocket(target) as unknown as WebSocket;
    holdBack(transport, socket);
    return socket;
  }

  async address(target: string, signal: AbortSignal): Promise<string> {
    const transport = await this.#up(signal);
    if (transport instanceof Response) throw new CarrierDownError();
    const address = await transport.resourceUrl(target, signal);
    if (address.startsWith("blob:")) {
      if (signal.aborted) revokeResourceUrl(address);
      else signal.addEventListener("abort", () => { revokeResourceUrl(address); }, { once: true });
    }
    signal.throwIfAborted();
    return address;
  }
}

/** Of what the account says only what the next start opens its PCs with: whom to sign in again comes with that sign-in's tokens, which have no place beside the page's settings. */
/** `at`: when it was asked for. */
interface Listed extends AccountListing { readonly at?: number }
const toKeep = ({ account, pcs, browserSignInId = null }: AccountListing, at?: number): Listed => ({ account, pcs, browserSignInId, ...at !== undefined && { at } });

/** Where this device keeps its pairings and its sign-in, and whom it asks for the account's PCs. With `opens` a PC is opened otherwise than by the relay. */
const RECORDS = { devices: indexedDeviceStore, accounts: indexedAccountStore, account: signedInAccount, registers: () => keyAgain(indexedAccountStore, indexedAccountService, thisDeviceLabel()) };

/** One very pairing: a PC that is paired anew has another. */
interface Paired { readonly deviceId: string; readonly publicSpki: string }

/** The PCs this device reaches by itself: those it was paired with, and those of the account somebody is signed in to. `shown` is told of them, and `told` of one that only today's screens can open, or that this device was told to forget. Those that `otherwise` names are reached by the PC that has served the page, and `look` is for when it names others. */
export class PhonePcs {
  readonly #pcs = new Map<string, PhonePc>();
  readonly #account: Pick<ReturnType<typeof signedInAccount>, "list">;
  readonly #known: Promise<void>;
  /** The account asked for a PC that this device does not know: after a sign-in the first list may still be on its way. */
  #sought: Promise<void> | undefined;
  /** Who is signed in: null for nobody, undefined until it was read. */
  #signIn: string | null | undefined;
  /** When it was asked last for somebody who came to the page. */
  #read = -Infinity;
  /** Of two looks at this device's records the older one may be read last, and says nothing any more then. */
  #looks = 0;
  #looked = 0;
  /** As with these: of two answers of the account the one that was asked for first says nothing after the other. */
  #asks = 0;
  #answered = 0;
  #again: ReturnType<typeof setTimeout> | undefined;
  #next: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly shown: Shown<string | null>, private readonly told: (serverId: string, blocked?: PhonePc["blocked"]) => void, private readonly from: { devices: Pick<typeof indexedDeviceStore, "list">; accounts: Pick<typeof indexedAccountStore, "get">; account: () => Pick<ReturnType<typeof signedInAccount>, "list">; registers?: () => Promise<void>; opens?: Opens } = RECORDS, private readonly otherwise: () => ReadonlySet<string> = () => new Set(), private readonly leaves: (serverId: string, version: string) => boolean = () => false) {
    this.#account = from.account();
    shown.again = (serverId) => { this.#pcs.get(serverId)?.again(); };
    shown.renew = async (serverId) => await this.#pcs.get(serverId)?.renew() ?? false;
    this.#known = this.look();
    watchSavedDeviceWrites();
    window.addEventListener(SAVED_PCS_CHANGED_EVENT, () => void this.look());
    subscribeRemovals(() => void this.look());
    // somebody signed in or out, in this window or another: the PCs of the account come or go at once
    watchAccountWrites();
    window.addEventListener(ACCOUNT_SESSION_EVENT, () => void this.look());
    // one came to the account or left it here, or this device may only now see them: what it said last is over
    for (const event of [ACCOUNT_PCS_CHANGED_EVENT, SIGN_IN_KEY_REGISTERED_EVENT]) window.addEventListener(event, () => void this.#ask());
    const wake = (): void => {
      if (document.hidden) return;
      for (const pc of this.#pcs.values()) pc.wake();
      // what this page was not told of while it lay aside, too
      void this.look();
      if (Date.now() - this.#read >= PC_RECHECK_MS) void this.#ask();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    // the PCs come first: the account may be slow, and names none that this device does not know but a new one
    setTimeout(wake, 1_000);
  }

  /** One that this page may have shown before the device's records were read is waited for, and one of the account until that was asked once. It is asked `anew` for somebody who wants a PC that it did not name, or could not. */
  readonly find = async (serverId: string, anew = false): Promise<PhonePc | undefined> => {
    await this.#known;
    const sought = this.#sought;
    if (!this.#pcs.has(serverId)) await (sought ?? this.#seek());
    if (anew && sought && !this.#pcs.has(serverId)) await this.#seek();
    return this.#pcs.get(serverId);
  };
  /** What this device was paired with, as its records have it now: a PC may be open by the account, or by what it was paired with before. */
  #paired: ReadonlyMap<string, Paired> = new Map();
  readonly #pairings = new Set<() => void>();
  /** The pairing of this device with that PC, if there is one: the account may list it too. */
  readonly pairing = (serverId: string): Paired | undefined => this.#paired.get(serverId);
  /** Hears of each pairing that comes, goes or is made anew, also where the list stays as it was. */
  readonly followPairings = (changed: () => void): void => { this.#pairings.add(changed); };
  /** Does `act` with each of them, as far as it goes. */
  async each(act: (fetch: PhonePc["fetch"]) => Promise<void>): Promise<void> { await this.#known; await Promise.allSettled([...this.#pcs.values()].map((pc) => act((target, init) => pc.fetch(target, init)))); }
  #seek(): Promise<void> { return this.#sought = Promise.race([this.#ask(), sleep(ACCOUNT_MS)]); }

  /** `byClock`: nobody has come for it, who would have it asked at once. */
  async #ask(byClock = false): Promise<void> {
    const at = Date.now(), ask = ++this.#asks;
    if (!byClock) this.#read = at;
    // a PC may come to the account or leave it elsewhere, while somebody goes on looking at this page
    clearTimeout(this.#next);
    this.#next = setTimeout(() => { if (!document.hidden) void this.#ask(true); }, PC_RECHECK_MS);
    try {
      const listing = await this.#account.list("directory", "remote");
      // one that was asked for before may have a PC in it that has left since
      if (ask < this.#answered) return;
      this.#answered = ask;
      // there is none for a sign-in that is over: another one may have its own by now
      // and another window may have asked later than this one, and have its answer already
      const { at: before = 0 } = kept<Listed>(LISTED) ?? {};
      if ((listing || this.#signIn === null) && !(before > at && before <= Date.now())) remember(LISTED, listing && toKeep(listing, at));
      // just after a sign-in the account does not know this device yet: it is asked again as soon as somebody looks
      if (listing && !listing.browserSignInId) { this.#read = -Infinity; this.from.registers?.().catch((error: unknown) => { console.warn("Ovis: this device's key was not registered", error instanceof Error ? error.name : ""); }); }
    } catch (error) {
      if (!(error instanceof SignedOutError)) console.warn("Ovis: the account's PCs could not be read", error instanceof Error ? error.name : error);
    }
    // also where the account says that this sign-in is over
    await this.look();
  }

  /** Finds out which they are. What was found before holds where this device's records cannot be read, until they can be. */
  readonly look = async (): Promise<void> => {
    try { await this.#compare(); } catch (error) {
      console.warn("Ovis: the PCs of this device could not be read", error instanceof Error ? error.name : error);
      if (!this.#again) this.#again = setTimeout(() => { this.#again = undefined; void this.look(); }, RECORDS_MS);
    }
  };
  async #compare(): Promise<void> {
    const look = ++this.#looks, [devices, session] = await Promise.all([this.from.devices.list(), this.from.accounts.get("session")]);
    if (look < this.#looked) return;
    this.#looked = look;
    const before = this.#signIn;
    this.#signIn = session?.sign_in_id ?? null;
    if (this.shown.page !== null) stillReady(this.shown.page, session?.sign_in_id ?? "");
    // what the account said last, so that its PCs open before it is asked again: each PC still decides whom it lets in.
    // It is read after both, so that of two looks the later one has the later list
    const listing = kept<AccountListing>(LISTED), account = listing && session?.account === listing.account && session.sign_in_id === listing.browserSignInId ? listing : null;
    const others = this.otherwise();
    const candidates = browserCandidates(account?.pcs ?? [], [], "", account?.account ?? "", account?.browserSignInId ?? "", readRemovals(), devices).filter(({ server_id }) => !others.has(server_id));
    const were = [...this.#pcs.keys()];
    for (const [id, pc] of this.#pcs) if (!candidates.some((now) => now.server_id === id && pc.isStill(now))) { this.#pcs.delete(id); pc.close(); this.shown.because(id, undefined); }
    for (const candidate of candidates) if (!this.#pcs.has(candidate.server_id)) {
      const pc: PhonePc = new PhonePc(candidate, () => { this.told(candidate.server_id, pc.blocked); }, this.from.opens, () => { if (this.#pcs.get(candidate.server_id) === pc) this.shown.because(candidate.server_id, pc.cause, pc.relayed, pc.update); }, (version) => this.leaves(candidate.server_id, version));
      this.#pcs.set(candidate.server_id, pc);
    }
    // by the name it was paired under, which the PC itself sent, and not by that of the account (apps/web/bridge/lib/pcNames.ts)
    this.shown.set(candidates.map(({ server_id, name, saved }) => ({ server_id, name: saved ? devices.find((device) => device.server_id === server_id)?.name ?? null : name })));
    const pairedBefore = JSON.stringify([...this.#paired]);
    this.#paired = new Map(devices.flatMap(({ server_id: id, device_id: deviceId, public_spki: publicSpki }) => deviceId === null ? [] : [[id, { deviceId, publicSpki }] as const]));
    if (JSON.stringify([...this.#paired]) !== pairedBefore) for (const changed of this.#pairings) changed();
    for (const id of were) if (!this.#pcs.has(id)) this.told(id);
    if (before !== undefined && before !== this.#signIn) void this.#seek();
  }
}
