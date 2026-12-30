import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { AccountServiceUnreachableError, type DirectoryPc } from "../../../packages/account/service-wire.ts";
import { ACCOUNT_SESSION_EVENT, type AccountSession, memoryAccountStore } from "../../../packages/account/store.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { letIn } from "./let-in.ts";
import { signedInAccount } from "./lib/account/accountListing.ts";
import { browserPcOpen } from "./lib/account/browserPcOpen.ts";
import { pair } from "./lib/account/pair.ts";
import { PcGate } from "./lib/account/pcGate.fixture.ts";
import { MemoryDeviceStore } from "./lib/relay/device.fixture.ts";
import { notifySavedDeviceWrite, type RelayDevice } from "./lib/relay/device.ts";
import { markPcRemoved } from "./lib/relay/removedPcs.ts";
import { memoryStorage, stubGlobals } from "./lib/test-helpers.ts";
import { PhonePcs } from "./pcs.ts";
import { Shown } from "./shown.ts";

const MINUTE = 60_000, turns = async (): Promise<void> => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
/** The clock goes on only as far as something waits for it. What waits for nothing any more would never end. */
async function settled<T>(come: Promise<T>): Promise<T> {
  let isOver = false;
  come.then(() => { isOver = true; }, () => { isOver = true; });
  for (await turns(); !isOver; await turns()) {
    if (jest.getTimerCount() === 0) throw new Error("It waits, and for nothing that will come");
    jest.advanceTimersToNextTimer();
  }
  return come;
}
const passes = async (ms: number): Promise<void> => { await turns(); jest.advanceTimersByTime(ms); await turns(); };

/** As the browser's own store, which tells the page of each change. */
class Pairings extends MemoryDeviceStore {
  override async update(id: string, change: (device: RelayDevice | undefined) => RelayDevice): Promise<RelayDevice> { const next = await super.update(id, change); notifySavedDeviceWrite(); return next; }
  override async removeRow(id: string, deviceId: string | null, publicSpki?: string | null): Promise<boolean> { const isGone = await super.removeRow(id, deviceId, publicSpki); if (isGone) notifySavedDeviceWrite(); return isGone; }
}

/** This device, with the first page open on it: what it holds for the PC, and what the page does with that. */
class Phone {
  readonly gate = new PcGate();
  readonly #devices = new Pairings();
  readonly #accounts = memoryAccountStore();
  #signIns = 0;
  /** Whether a service that does not answer says so, or keeps whoever asks waiting. */
  hangs = false;
  #back = Promise.withResolvers<void>();
  #shown!: Shown<string | null>;
  #pcs!: PhonePcs;
  readonly id = this.gate.offer.server_id;

  /** The page is loaded anew, as at the next start of the app. */
  opens(): void {
    // nothing that is told from here on reaches the one before
    Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false }) });
    this.#shown = new Shown<string | null>(null);
    const service = { session: () => this.#accounts.get("session"), forSignIn: () => ({ listPcs: () => this.#asks(() => this.gate.inAccount ? [this.gate.listed as unknown as DirectoryPc] : []) }) };
    this.#pcs = new PhonePcs(this.#shown, () => {}, { devices: this.#devices, accounts: this.#accounts, account: () => signedInAccount(service as never, this.#accounts), opens: (_away) => browserPcOpen(this.#accounts, this.gate.open, this.#devices) });
  }
  async #asks<T>(answer: () => T): Promise<T> {
    if (!this.gate.answers && this.hangs) await this.#back.promise;
    if (!this.gate.answers) throw new AccountServiceUnreachableError({ cause: "down" });
    return answer();
  }
  answers(does: boolean, hangs = false): void {
    this.gate.answers = does;
    this.hangs = hangs;
    if (does) { this.#back.resolve(); this.#back = Promise.withResolvers(); }
  }
  async #signs(session: AccountSession | undefined): Promise<void> {
    await this.#accounts.set("session", session);
    window.dispatchEvent(new Event(ACCOUNT_SESSION_EVENT));
    await turns();
  }
  /** Each sign-in has a key of its own, which goes with it. The account's service may name that to a PC only `late`. */
  async signsIn(late = 0): Promise<void> {
    await this.signsOut();
    const signIn = `sign-in ${++this.#signIns}`, key = { private_key: {} as CryptoKey, public_spki: `key of ${signIn}` };
    this.gate.signedIn.set(key.public_spki, Date.now() + late);
    await this.#accounts.set("signin_key", { account: "me", sign_in_id: signIn, key, no: this.#signIns });
    await this.#signs({ account: "me", sign_in_id: signIn, provider: "github", signed_in_at: Date.now() } as AccountSession);
  }
  async signsOut(): Promise<void> {
    this.gate.signedIn.clear();
    await this.#accounts.set("signin_key", undefined);
    await this.#signs(undefined);
  }
  /** Somebody scans a code of the PC. */
  async pairs(): Promise<void> {
    await pair({ ...this.gate.offer, code: "123456" }, null, { service: undefined as never, accounts: this.#accounts, devices: this.#devices, label: "Phone", pause: async () => {}, open: this.gate.open }, new AbortController().signal);
    await turns();
  }
  /** Of an earlier version, which wrote down that the PC had ended a pairing, and may have kept that. */
  async wasRemoved(keepsRow: boolean): Promise<void> {
    await this.pairs();
    this.gate.removes(await this.keys());
    if (!keepsRow) await this.#devices.remove(this.id);
    markPcRemoved({ server_id: this.id, account: null, why: "revoked", at: Date.now(), name: "Desk" });
  }
  /** What this device holds: the key of its pairing, and that of its sign-in. */
  async keys(): Promise<string[]> { return [(await this.#devices.get(this.id))?.public_spki, (await this.#accounts.get("signin_key"))?.key.public_spki].filter((key) => key !== undefined); }
  opensPc(signal: AbortSignal, waits?: () => void): ReturnType<typeof letIn> { return letIn(this.id, this.#pcs, signal, { devices: this.#devices, accounts: this.#accounts, ...waits && { waits } }); }
  /** Somebody opens the PC, by its row or its address. It comes up exactly where the PC lets in what this device holds, as far as the account can be asked for that. */
  async visits(): Promise<boolean> {
    const lets = this.gate.online && (await this.keys()).some((key) => this.gate.lets(key, true));
    const came = await settled(this.opensPc(new AbortController().signal)), isIn = typeof came !== "string" && came.isIn && this.gate.online;
    await turns();
    if (this.gate.answers || isIn) expect(isIn).toBe(lets);
    return isIn;
  }
  /** Somebody comes back to the page. */
  comesBack(): void { window.dispatchEvent(new Event("focus")); }
  get isListed(): boolean { return this.#shown.list().some(({ server }) => server === this.id); }
}

const EVENTS = {
  "pairs by a code": (phone) => phone.pairs(),
  "is removed at the PC": async (phone) => { phone.gate.removes(await phone.keys()); },
  "has its pairing removed there": async (phone) => { phone.gate.removes((await phone.keys()).filter((key) => key.startsWith("paired"))); },
  "signs in": (phone) => phone.signsIn(),
  "signs out": (phone) => phone.signsOut(),
  "the PC leaves the account": (phone) => { phone.gate.joins(false); },
  "the PC comes into the account": (phone) => { phone.gate.joins(true); },
  "the account does not answer": (phone) => { phone.answers(false); },
  "the account is slow": (phone) => { phone.answers(false, true); },
  "the account answers again": (phone) => { phone.answers(true); },
  "the line breaks": (phone) => { phone.gate.connects(false); },
  "the line is back": (phone) => { phone.gate.connects(true); },
  "five minutes go by": async (phone) => { await passes(5 * MINUTE); phone.gate.reads(); },
  "opens the PC": async (phone) => { await phone.visits(); },
  "loads the page anew": (phone) => { phone.opens(); },
} satisfies Record<string, (phone: Phone) => void | Promise<unknown>>;
type Happens = keyof typeof EVENTS;
const NAMES = Object.keys(EVENTS) as Happens[];
/** What this device had as it came to this version. */
const BEFORE = ["nothing", "a pairing", "a pairing that was removed", "a pairing that was removed, and its key"] as const;

let restore: () => void;
beforeEach(() => {
  jest.useFakeTimers();
  restore = stubGlobals({ window: new EventTarget(), document: new EventTarget(), localStorage: memoryStorage(), navigator: { userAgent: "", maxTouchPoints: 0 }, BroadcastChannel: undefined });
});
afterEach(() => { restore(); jest.useRealTimers(); });

async function begins(before: typeof BEFORE[number]): Promise<Phone> {
  // the pages of the run before are closed
  jest.clearAllTimers();
  localStorage.clear();
  const phone = new Phone();
  if (before === "a pairing") await phone.pairs(); else if (before !== "nothing") await phone.wasRemoved(before.endsWith("its key"));
  phone.opens();
  await turns();
  return phone;
}
async function goesOn(phone: Phone, events: readonly Happens[]): Promise<void> { for (const event of events) { await (EVENTS[event] as (phone: Phone) => void | Promise<unknown>)(phone); await turns(); } }
/** Nothing is in the way any more, and the PC and the page have heard of all that happened. */
async function quiet(phone: Phone): Promise<void> {
  await goesOn(phone, ["the line is back", "the account answers again", "five minutes go by"]);
  phone.comesBack();
  await turns();
}

it("a PC is listed and comes up for whatever this device holds that the PC lets in, whatever it said of another key before (#5623, #5635, #5642)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom(...BEFORE), fc.array(fc.constantFrom(...NAMES), { maxLength: 12 }), async (before, events) => {
    const phone = await begins(before);
    await goesOn(phone, events);
    await quiet(phone);
    const keys = await phone.keys(), opens = keys.some((key) => phone.gate.lets(key));
    expect([phone.isListed || !opens, await phone.visits()]).toEqual([true, opens]);
    // a pairing that the PC has ended is no reason to list it, and its account is
    expect(phone.isListed).toBe(opens || (phone.gate.inAccount && keys.some((key) => phone.gate.signedIn.has(key))));
  }), { examples: [
    ["a pairing that was removed", ["signs in"]], ["a pairing", ["is removed at the PC", "opens the PC", "signs in"]],
    ["nothing", ["the account does not answer", "signs in", "the account answers again", "opens the PC"]], ["nothing", ["the PC leaves the account", "signs in", "the PC comes into the account", "opens the PC"]],
  ] });
});

it("a device that a PC removed stays out until it signs in or is paired anew, and is off the list where nobody is signed in (#5623)", async () => {
  const later = NAMES.filter((name) => name !== "signs in" && name !== "pairs by a code"), had = fc.record({ before: fc.constantFrom(...BEFORE), pairs: fc.boolean(), signsIn: fc.boolean(), opened: fc.boolean() });
  await fc.assert(fc.asyncProperty(had, fc.array(fc.constantFrom(...later), { maxLength: 8 }), fc.constantFrom("signs in", "pairs by a code"), async ({ before, pairs, signsIn, opened }, events, anew) => {
    const phone = await begins(before);
    // also what an earlier version wrote down of it holds, before anybody opens the PC
    expect(phone.isListed).toBe(before === "a pairing");
    if (pairs) await phone.pairs();
    if (signsIn) await phone.signsIn();
    if (opened) await phone.visits();
    // whoever sits at the PC sees all that it lets in of this device, and removes that: also a sign-in, which is older then
    phone.gate.reads();
    phone.gate.removes(await phone.keys());
    await turns();
    for (const event of events) if (event === "opens the PC") expect(await phone.visits()).toBe(false); else await goesOn(phone, [event]);
    await quiet(phone);
    expect(await phone.visits()).toBe(false);
    expect(phone.isListed).toBe(phone.gate.inAccount && phone.gate.signedIn.size > 0);
    await goesOn(phone, [anew]);
    await quiet(phone);
    expect(await phone.visits()).toBe(anew === "pairs by a code" || phone.gate.inAccount);
  }), {
    // each page that was opened hears of every PC that ends a pairing, and there is one more for each run
    numRuns: 100,
    // nobody has signed in since, and somebody who had before that
    examples: [[{ before: "a pairing", pairs: false, signsIn: false, opened: true }, ["opens the PC", "loads the page anew", "opens the PC"], "signs in"], [{ before: "nothing", pairs: true, signsIn: true, opened: true }, ["opens the PC", "loads the page anew", "opens the PC"], "signs in"]],
  });
});

it("a PC that has not read of a sign-in yet is asked again ever later, up to five times, and comes up by itself once it has (#5578, #5671)", async () => {
  const why = fc.constantFrom("the PC does not reach its account", "the account does not name the sign-in yet"), stops = fc.option(fc.integer({ min: 0, max: 10 * MINUTE }), { nil: Infinity });
  await fc.assert(fc.asyncProperty(why, fc.oneof(fc.integer({ min: 1, max: MINUTE }), fc.integer({ min: 1, max: 20 * MINUTE })), stops, async (why, late, stop) => {
    const phone = await begins("nothing"), began = Date.now(), over = new AbortController(), isOff = why === "the PC does not reach its account";
    await phone.signsIn(isOff ? 0 : late);
    phone.gate.answersPc = !isOff;
    if (isOff) setTimeout(() => { phone.gate.answersPc = true; }, late);
    if (stop < Infinity) setTimeout(() => { over.abort(); }, stop);
    let waits = 0;
    const came = await settled(phone.opensPc(over.signal, () => { waits += 1; }).catch(() => "given up" as const)), at = Date.now() - began;
    const tries = phone.gate.asked.map((one) => one.at - began), pauses = tries.slice(1).map((one, i) => one - tries[i]!);
    // whoever looks at the page is told that it goes on
    expect([tries.length <= 6, waits]).toEqual([true, pauses.length + Number(came === "given up")]);
    for (const [i, pause] of pauses.entries()) expect(pause).toBeGreaterThan(i === 0 ? 1_000 : pauses[i - 1]!);
    const isIn = typeof came !== "string" && came.isIn;
    if (came === "given up") expect(at).toBe(stop);
    // that outlasts the five minutes after which a PC reads its account by itself; it does not read it again within a minute for the same key
    else if (late <= 5 * MINUTE) expect([isIn, at <= Math.max(isOff ? 5_000 : 65_000, 4 * late)]).toEqual([true, true]);
    await passes(20 * MINUTE);
    expect(phone.gate.asked.length).toBe(tries.length);
    if (isIn || came === "given up") return;
    // it was waited for once: from then on the PC's word is its word
    await settled(phone.opensPc(new AbortController().signal, () => { waits += 1; }));
    expect([phone.gate.asked.length, waits]).toEqual([tries.length + 1, pauses.length]);
  }), { examples: [["the PC does not reach its account", 3_000, Infinity], ["the account does not name the sign-in yet", 3_000, Infinity]] });
});

it("a PC that has let a sign-in in and removed it since says so at once, and is not waited for", async () => {
  const phone = await begins("nothing");
  await phone.signsIn();
  expect(await phone.visits()).toBe(true);
  phone.gate.removes(await phone.keys());
  const tries = phone.gate.asked.length, came = await settled(phone.opensPc(new AbortController().signal, () => { throw new Error("It waits"); }));
  expect([typeof came !== "string" && came.pc.why, phone.gate.asked.length - tries]).toEqual(["not-added-yet", 1]);
});
