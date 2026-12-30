import { beforeEach, expect, it } from "bun:test";
import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { type AccountSession, type AccountStore, memoryAccountStore, memoryLock, newKey, type SignInKey } from "../../../../../packages/account/store.ts";
import { identityAnswer } from "../../../../../packages/account/identityAnswers.ts";
import { forgetLater, tidyUp } from "./leftovers.ts";
import { signInFor } from "./heldSignIn.ts";
import { addPc, blockAccountDevice, deleteAccount, followName, forgetAccount, isSettled, readAnew, signsHere, takeAdded, type Waiting } from "./manage.ts";

const ACCOUNT = "acct_owner", ORIGIN = "https://account.ovis.sh", MINUTE = 60_000;
const { publicKey } = generateKeyPair(), PC = deriveServerId(publicKey);
let now: number, fake: FakeAccountService, store: AccountStore, service: AccountService, session: AccountSession;

/** Signs in, on this device itself or with a code, and registers a key as an app does. */
async function signIn(device = false): Promise<SignInKey & { no: number }> {
  session = { service: ORIGIN, account: ACCOUNT, provider: "github", access_token: fake.issueToken(ACCOUNT, { device, provider: "github" }), refresh_token: `r${now}`, expires_at: now + 60 * MINUTE, sign_in_id: "b".repeat(32), signed_in_at: now };
  await store.set("session", session);
  const key = await newKey(), no = device ? 0 : fake.registerSessionKey(session.access_token, key.public_spki, "Laptop"), kept = { account: ACCOUNT, sign_in_id: session.sign_in_id!, key, no };
  await store.set("signin_key", kept);
  return kept;
}
beforeEach(async () => {
  now = Date.now();
  fake = new FakeAccountService(() => now);
  Object.assign(fake, { opensAll: true, completions: true, pcAddProofs: true, deviceRemoval: true, olderDeviceRemoval: true });
  store = memoryAccountStore();
  service = new AccountService({ store, fetch: fake.fetch, lock: memoryLock(), now: () => now });
});

/** The PC of this page: what it was asked, and what its relay says. */
function pc(relay: object = {}, press = 200, code?: string) {
  const asked: string[] = [];
  return { asked, ask: async (path: string, body?: object): Promise<Response> => {
    asked.push(body && Object.keys(body).length > 0 ? `${path} ${JSON.stringify(body)}` : path);
    if (path === "/api/relay") return Response.json({ phase: "online", server_id: PC, public_key: exportPublicKey(publicKey), relay: "wss://relay.ovis.sh", name: "attic", ...relay });
    if (path === "/api/account/pc-proof") return Response.json({}, { status: 404 });
    return Response.json(code === undefined ? {} : { error: { code } }, { status: path === "/api/account/one-press" ? press : 200 });
  } };
}
const mine = (): AccountService => service.forSignIn(session), later = (): never => { throw new Error("it was forgotten at once"); };

it("brings the PC into the account of whoever is signed in, and has it told which one before it is admitted", async () => {
  await signIn();
  const { ask, asked } = pc();
  expect(await addPc(mine(), store, session, "linux", ask)).toBe("done");
  expect(fake.pcs(ACCOUNT)).toMatchObject([{ server_id: PC, label: "attic" }]);
  expect(asked.slice(-2)).toEqual([`/api/account/relay-account {"account":"${ACCOUNT}","provider":"github"}`, `/api/account/one-press {"account":"${ACCOUNT}"}`]);
});

it("has the account call the PC what it calls itself now, and asks nothing where that is so", async () => {
  await signIn();
  const named = async (name: string) => followName(mine(), await mine().listAllPcs(), pc({ name }).ask);
  expect(await named("cellar")).toEqual([]);
  await addPc(mine(), store, session, "linux", pc().ask);
  const [before] = fake.pcs(ACCOUNT);
  expect((await named("cellar")).map(({ label }) => label)).toEqual(["cellar"]);
  // the same listing, by another name
  expect(fake.pcs(ACCOUNT)).toMatchObject([{ server_id: PC, label: "cellar", listing_id: before!.listing_id }]);
  const same = await mine().listAllPcs();
  expect(await followName(mine(), same, pc({ name: "cellar" }).ask)).toBe(same);
});

it("tells a renamed PC apart from another one of that name, once", async () => {
  await signIn();
  const other = generateKeyPair().publicKey, id = deriveServerId(other);
  await addPc(mine(), store, session, "linux", pc({ server_id: id, public_key: exportPublicKey(other), name: "Cellar" }).ask);
  await addPc(mine(), store, session, "linux", pc().ask);
  const label = `cellar · ${PC.slice(0, 4)}`, all = await followName(mine(), await mine().listAllPcs(), pc({ name: "cellar" }).ask);
  expect(all.find(({ server_id }) => server_id === PC)?.label).toBe(label);
  expect(await followName(mine(), all, pc({ name: "cellar" }).ask)).toBe(all);
});

it("waits for another device where the sign-in was made with a code, and presses nothing itself", async () => {
  await signIn(true);
  const { ask, asked } = pc();
  expect(await addPc(mine(), store, session, "linux", ask)).toMatchObject({ id: PC, listing: fake.pcs(ACCOUNT)[0]!.listing_id });
  expect(asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
  expect((await mine().listUnconfirmedPcs()).map(({ server_id }) => server_id)).toEqual([PC]);
});

it("lists nothing while the relay is off, or where this is not the PC's own window", async () => {
  await signIn();
  expect(await addPc(mine(), store, session, null, pc({ phase: "off" }).ask)).toBe("relay_off");
  expect(await addPc(mine(), store, session, null, pc({ server_id: undefined, public_key: undefined }).ask)).toBe("refused");
  expect(fake.pcs(ACCOUNT)).toEqual([]);
});

it("says that the PC did not join where it says so itself", async () => {
  await signIn();
  expect(await addPc(mine(), store, session, null, pc({}, 409).ask)).toBe("refused");
});

it("tells two PCs of one name apart", async () => {
  await signIn();
  const other = generateKeyPair().publicKey;
  await mine().putPc(deriveServerId(other), { label: "Attic", public_key: Buffer.from(other).toString("hex"), relay: "wss://relay.ovis.sh" });
  await addPc(mine(), store, session, null, pc().ask);
  const names = fake.pcs(ACCOUNT).map(({ label }) => label.toLowerCase());
  expect(new Set(names).size).toBe(2);
});

it("removes another device by this sign-in's own key, and once more without a fault", async () => {
  const key = await signIn(), lost = (await newKey()).public_spki, no = fake.registerDevice(ACCOUNT, lost, "Lost phone");
  await blockAccountDevice(mine(), ACCOUNT, { key: lost, no }, key);
  const left = (await mine().registeredDevices())!.rows;
  expect(left.map(({ label }) => label)).toEqual(["Laptop"]);
  await blockAccountDevice(mine(), ACCOUNT, { key: lost, no }, key);
});

it("signs only with a confirmed key of this very sign-in that the account's list has as this device", async () => {
  const key = await signIn(), { rows } = (await mine().registeredDevices())!;
  expect(signsHere(key, session, rows)).toBe(true);
  expect(signsHere(undefined, session, rows)).toBe(false);
  expect(signsHere({ ...key, no: null }, session, rows)).toBe(false);
  expect(signsHere(key, { ...session, sign_in_id: "c".repeat(32) }, rows)).toBe(false);
  expect(signsHere(key, { ...session, account: "acct_other" }, rows)).toBe(false);
  expect(signsHere(key, session, rows.map((row) => ({ ...row, current: false })))).toBe(false);
});

/** This PC asks to be added by a sign-in with a code. */
async function asks(): Promise<Waiting> {
  await signIn(true);
  const waiting = await addPc(mine(), store, session, "linux", pc().ask);
  if (typeof waiting === "string") throw new Error(waiting);
  return waiting;
}
const taken = (waiting: Waiting, { ask } = pc()) => takeAdded(mine(), store, session, waiting, ask);

it("takes a yes for the request that was made here, and waits as long as nobody has said one", async () => {
  const waiting = await asks();
  expect(await taken(waiting, pc({}, 404, "no_admission"))).toBe("waits");
  expect(await taken(waiting)).toBe("done");
});

it("ends the wait where another device said no, or another request took its place", async () => {
  const waiting = await asks(), other = pc();
  expect(await taken({ ...waiting, listing: "f".repeat(32) }, other)).toBe("declined");
  await mine().deletePc(PC, waiting.listing);
  expect(await taken(waiting, other)).toBe("declined");
  expect(other.asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
});

it("ends the wait where its time is over and takes the request back, so that the next press makes a new one", async () => {
  const waiting = await asks(), late = pc();
  expect(await taken({ ...waiting, until: now - MINUTE }, late)).toBe("expired");
  expect(fake.pcs(ACCOUNT)).toEqual([]);
  expect(late.asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
  expect((await asks()).listing).not.toBe(waiting.listing);
});

it("ends the wait where another signs in, or another PC answers, and presses nothing for them", async () => {
  const waiting = await asks(), elsewhere = pc({ server_id: "e".repeat(32) }), here = pc();
  expect(await taken(waiting, elsewhere)).toBe("stopped");
  await store.set("session", { ...session, account: "acct_other", sign_in_id: "c".repeat(32), refresh_token: "another" });
  expect(await taken(waiting, here)).toBe("stopped");
  for (const { asked } of [elsewhere, here]) expect(asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
});

/** What a sign-in comes to that was begun under what this device has now. */
async function made(account: string): Promise<AccountSession> {
  return { service: ORIGIN, account, provider: "github", access_token: fake.issueToken(account, { provider: "github" }), refresh_token: "made", expires_at: now + 60 * MINUTE, sign_in_id: "d".repeat(32), signed_in_at: now, sign_in_generation: (await store.get("generation"))! };
}
const isLive = async (one: AccountSession): Promise<boolean> => (await fake.fetch(new URL("/v1/pcs", ORIGIN), { headers: { authorization: `Bearer ${one.access_token}` } })).ok;

it("keeps no sign-in that was called off as it came, and ends that one at the service", async () => {
  await store.set("generation", "g1");
  const under = new AbortController(), came = await made(ACCOUNT);
  expect(await signInFor(store, undefined, async (held) => { await AccountService.storeSignIn(held, came); under.abort(); return came; }, under.signal, fake.fetch)).toBeNull();
  expect([await store.get("session"), await isLive(came)]).toEqual([undefined, false]);
});

it("renews a sign-in for the same account alone, and only while that one is still there", async () => {
  await signIn();
  await store.set("generation", "g1");
  const from = session, { signal } = new AbortController(), strange = await made("acct_other"), late = await made(ACCOUNT), good = await made(ACCOUNT);
  expect(await signInFor(store, from, async () => strange, signal, fake.fetch)).toBe("other");
  expect([await store.get("session"), await isLive(strange)]).toEqual([from, false]);
  expect(await signInFor(store, from, async () => good, signal, fake.fetch)).toEqual(good);
  expect(await store.get("session")).toEqual(good);
  // somebody signed in or out in another tab meanwhile
  expect(await signInFor(store, from, async () => late, signal, fake.fetch)).toBeNull();
  await store.set("session", undefined);
  expect(await signInFor(store, from, async () => late, signal, fake.fetch)).toBeNull();
  expect(await store.get("session")).toBeUndefined();
});

it("presses nothing for a request whose time ran out while the account was read", async () => {
  const waiting = await asks(), { ask, asked } = pc(), real = Date.now;
  try {
    expect(await taken(waiting, { asked, ask: async (path, body) => { const answer = await ask(path, body); if (asked.filter((one) => one === "/api/relay").length === 2) Date.now = () => waiting.until + MINUTE; return answer; } })).toBe("expired");
  } finally { Date.now = real; }
  expect(asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
});

it("does not wait past its time for a service that does not answer", async () => {
  const waiting = await asks();
  service = new AccountService({ store, fetch: async () => { throw new TypeError("offline"); }, lock: memoryLock(), now: () => now });
  expect(await taken({ ...waiting, until: now - MINUTE })).toBe("expired");
});

it("waits for a yes that was said before the page had looked for its request", async () => {
  await signIn(true);
  const { ask } = pc();
  let until: string | null | undefined;
  service = new AccountService({ store, lock: memoryLock(), now: () => now, fetch: async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith("/admit")) until = (await mine().listUnconfirmedPcs())[0]!.asking_until;
    const answer = await fake.fetch(input, init);
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith("/admit")) for (const one of fake.pcs(ACCOUNT)) Object.assign(one, { listed_by_device: false, admitted_at: new Date(now).toISOString() });
    return answer;
  } });
  const waiting = await addPc(mine(), store, session, "linux", ask) as Waiting;
  // no longer than the request itself had
  expect([waiting.id, new Date(waiting.until).toISOString()]).toEqual([PC, until!]);
});

it("keeps the word of a device's removal where a new sign-in was called off", async () => {
  await store.set("generation", "g1");
  const removed = { service: ORIGIN, account: ACCOUNT, provider: "github", sign_in_id: "a".repeat(32) } as never, came = await made(ACCOUNT), under = new AbortController();
  await store.set("removed_signin", removed);
  await signInFor(store, undefined, async (held) => { await AccountService.storeSignIn(held, came); under.abort(); return came; }, under.signal, fake.fetch);
  expect(await store.get("removed_signin")).toEqual(removed);
});

it("has every PC that is reached read the account anew, also through another one, and none that only watches or is away", async () => {
  const asked: string[] = [], machine = (id: string, more: object = {}): object => ({ id, state: "connected", ...more });
  await readAnew(async (target) => {
    asked.push(target);
    if (target === "/api/machines") return Response.json({ machines: [machine("local"), machine("b"), machine("c", { view_only: true }), machine("d", { state: "disconnected" })] });
    throw new TypeError("offline");
  });
  expect(asked.sort()).toEqual(["/api/account/status?fresh=1&reason=disconnect", "/api/machines", "/api/machines/b/account/status?fresh=1&reason=disconnect"]);
});

it("presses nothing for somebody who signed out while the PC took its time", async () => {
  const waiting = await asks(), { ask, asked } = pc();
  expect(await taken(waiting, { asked, ask: async (path, body) => { const answer = await ask(path, body); if (asked.filter((one) => one === "/api/relay").length === 2) await store.set("session", undefined); return answer; } })).toBe("stopped");
  expect(asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
});

it("does nothing about a request whose number cannot be read", async () => {
  await asks();
  const sent: string[] = [];
  service = new AccountService({ store, lock: memoryLock(), now: () => now, fetch: async (input, init) => {
    const request = new Request(input, init), answer = await fake.fetch(request);
    sent.push(request.method);
    const body = await answer.json() as { pcs: object[] };
    return Response.json({ ...body, pcs: body.pcs.map((one) => ({ ...one, listing_id: "?", asking_until: new Date(now - 1).toISOString() })) });
  } });
  expect(await addPc(mine(), store, session, "linux", pc().ask)).toBe("refused");
  expect(sent).toEqual(["GET"]);
});

it("lets nobody remove anything by a way of signing in that is new, or of which the service says nothing", () => {
  const way = (more: object = {}): object => ({ provider: "github", added_at: new Date(now).toISOString(), ...more }), of = (...identities: object[]) => isSettled("github", identityAnswer({ identities }), now);
  expect([of(way()), of(way({ how: "email", deniable_until: new Date(now - 1).toISOString() }))]).toEqual([true, true]);
  expect([of(way({ how: "email", deniable_until: new Date(now + MINUTE).toISOString() })), of(way({ provider: "google" })), of(), isSettled("github", identityAnswer({}), now), isSettled("github", null, now)]).toEqual([false, false, false, false, false]);
});

it("presses nothing at once either for somebody who signed out as the PC was admitted", async () => {
  await signIn();
  const { ask, asked } = pc(), by = mine(), admit = by.admitPc.bind(by);
  by.admitPc = async (...of) => { const admitted = await admit(...of); await store.set("session", undefined); return admitted; };
  expect(await addPc(by, store, session, "linux", ask)).toBe("refused");
  expect(asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
});

it("names no account to the PC for somebody who signed out as it was listed", async () => {
  await signIn();
  const { ask, asked } = pc(), by = mine(), put = by.putPc.bind(by);
  by.putPc = async (...of) => { const made = await put(...of); await store.set("session", undefined); return made; };
  expect(await addPc(by, store, session, "linux", ask)).toBe("refused");
  expect(asked.some((one) => one.startsWith("/api/account/relay-account"))).toBe(false);
});

it("deletes the account of the sign-in it was asked for, and keeps nothing of it here but a sign-in that is under way", async () => {
  await signIn();
  const own = (await store.key()).public_spki;
  await store.set("last_pc", PC);
  await store.set("generation", "g1");
  await deleteAccount(mine(), store, session, later);
  expect(fake.pcs(ACCOUNT)).toEqual([]);
  expect((await fake.fetch(new URL("/v1/pcs", ORIGIN), { headers: { authorization: `Bearer ${session.access_token}` } })).ok).toBe(false);
  expect([await store.get("session"), await store.get("signin_key"), await store.get("generation"), await store.get("last_pc")]).toEqual([undefined, undefined, "g1", PC]);
  expect((await store.key()).public_spki).not.toBe(own);
});

it("leaves alone whoever signed in meanwhile, here and at the service", async () => {
  await signIn();
  const asked = session, by = mine();
  await signInAnother();
  await expect(deleteAccount(by, store, asked, later)).rejects.toThrow();
  expect((await store.get("session"))?.account).toBe("acct_other");
  expect([await isThere(asked), await isThere(session)]).toEqual([true, true]);
});

it("forgets that sign-in also where this device's key cannot be read, and what was to be said of an earlier one of that account", async () => {
  await signIn();
  await store.set("ended_signin", { account: ACCOUNT, sign_in_id: "e".repeat(32) });
  await deleteAccount(mine(), { ...store, key: () => Promise.reject(new Error("unreadable")) }, session, later);
  expect([await store.get("session"), await store.get("signin_key"), await store.get("ended_signin")]).toEqual([undefined, undefined, undefined]);
});

it("is deleted from the service's yes on, whatever this device can still write, and what is left goes at the next start", async () => {
  await signIn();
  const full = (): Promise<never> => Promise.reject(new Error("no room")), kept = new Map<string, string>(), had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
  try {
    await deleteAccount(mine(), { ...store, clear: full, updateMany: full, update: full }, session, forgetLater);
    expect(await isThere(session)).toBe(false);
    expect([...kept.values()].join()).not.toContain(session.access_token);
    await expect(tidyUp({ ...store, clear: full })).rejects.toThrow("no room");
    expect((await store.get("session"))?.account).toBe(ACCOUNT);
    await tidyUp(store);
    expect([await store.get("session"), await store.get("signin_key"), kept.size]).toEqual([undefined, undefined, 0]);
    // whoever signs in after that is left alone at every start
    await signInAnother();
    await tidyUp(store);
    expect((await store.get("session"))?.account).toBe("acct_other");
  } finally { if (had) Object.defineProperty(globalThis, "localStorage", had); else Reflect.deleteProperty(globalThis, "localStorage"); }
});

it("takes the key of the deleted sign-in from beside another one, and leaves that one its own", async () => {
  await signIn();
  const asked = session, by = mine(), goes = { deleteAccount: async () => { await by.deleteAccount(); await signInAnother(); } } as AccountService;
  await deleteAccount(goes, store, asked, later);
  expect([(await store.get("session"))?.account, await store.get("signin_key")]).toEqual(["acct_other", undefined]);
  await store.set("signin_key", { account: "acct_other", sign_in_id: "d".repeat(32), key: await newKey(), no: 1 });
  await forgetAccount(store, asked);
  expect((await store.get("signin_key"))?.account).toBe("acct_other");
});

it("takes nothing of whoever was signed in after that account and is signed out by now", async () => {
  await signIn();
  const gone = session;
  await signInAnother();
  await store.set("signin_key", { account: "acct_other", sign_in_id: "d".repeat(32), key: await newKey(), no: 1 });
  await store.update("session", () => undefined);
  const own = (await store.key()).public_spki;
  await forgetAccount(store, gone);
  expect([(await store.key()).public_spki, (await store.get("signin_key"))?.account]).toEqual([own, "acct_other"]);
  // but of that account itself, whose sign-in the service has ended meanwhile
  await store.set("signin_key", { account: ACCOUNT, sign_in_id: gone.sign_in_id!, key: await newKey(), no: 1 });
  await forgetAccount(store, gone);
  expect((await store.key()).public_spki).not.toBe(own);
  expect(await store.get("signin_key")).toBeUndefined();
});

it("keeps the account and the sign-in where the service says no", async () => {
  const says = async (): Promise<string> => { try { await deleteAccount(mine(), store, session, later); return "gone"; } catch (error) { return (error as { code: string }).code; } };
  await signIn();
  fake.subscribe(ACCOUNT);
  expect(await says()).toBe("subscription_active");
  fake.subscribe(ACCOUNT, false);
  now += 11 * MINUTE;
  expect(await says()).toBe("reauth_required");
  expect(await store.get("session")).toEqual(session);
  await signIn(true);
  expect(await says()).toBe("web_sign_in_required");
  expect(await store.get("session")).toEqual(session);
});

const isThere = async (one: AccountSession): Promise<boolean> => (await fake.fetch(new URL("/v1/pcs", ORIGIN), { headers: { authorization: `Bearer ${one.access_token}` } })).ok;
/** Somebody else signs in here, in another tab. */
async function signInAnother(): Promise<void> {
  session = { service: ORIGIN, account: "acct_other", provider: "google", access_token: fake.issueToken("acct_other", { provider: "google" }), refresh_token: "other", expires_at: now + 60 * MINUTE, sign_in_id: "d".repeat(32), signed_in_at: now };
  await store.set("session", session);
}
