/**
 * Settings → PCs & devices as Settings wires it, over the page's own PC facts (PagePcs): the account row's place while the
 * stored sign-in is read, and the list of PCs as it is read, signed out of and removed from.
 */
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, useLayoutEffect } from "react";

import type { HealthAuth, PairedDevice, SecuritySummary } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { noteAccountRow } from "../lib/account/accountRowHint.ts";
import { keepShellAccount } from "../lib/account/hostedSignIn.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import type { MyPc } from "../../../../next/bridge/lib/account/myPcs.ts";
import type { AccountListing, AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { indexedAccountStore, memoryAccountStore, newKey, type AccountSession } from "../../../../packages/account/store.ts";
import { fakeIndexedDB } from "../lib/indexedDB.fake.ts";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore, type SavedDevice } from "../../../../next/bridge/lib/relay/device.ts";
import { dropKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { installOtherPcs, otherPcId, OtherPcs, type AccountOtherPc } from "../lib/relay/otherPcs.ts";
import * as probes from "../../../../next/bridge/lib/relay/pcStatus.ts";
import type { PcFinding } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { readRemovals } from "../../../../next/bridge/lib/relay/removedPcs.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { useRosterState } from "../lib/useMachineRoster.ts";
import { PagePcs } from "./PagePcs.tsx";
import { DevicesPage, MyPcRows } from "./SettingsDevicesPage.tsx";

const noop = () => {};
const host: Machine = { id: "local", server_id: "a".repeat(32), name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };
/** a check that reached the relay and found no PC: the row reads Off */
const off: PcFinding = { kind: "offline", reason: "pc", at: 1 };
const answered: PcFinding = { kind: "answered", route: "relay", rttMs: 3 };
const gate = (pairing_gate: SecuritySummary["pairing_gate"]): SecurityFacts => ({ state: "known", summary: { token_configured: false, pairing_gate, bind_scope: "other", observed_ingress: "direct", public_exposure: "unknown" } });
/** how a fresh install lets a browser in: no token is set and nothing was ever paired, so the gate is open to whoever reaches the address */
const throughOpenGate: HealthAuth = { required: false, authenticated: true, via: "open" };
const accountPc = (name: string, serverId: string): MyPc => ({ server_id: serverId, name, listed: true, joined: true, paired: false, linked: false, offline: true, outdated: false, added_at: null, last_seen_at: null });

let page: Page;
let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
/** GET /api/devices, answered by the test; any other request gets the 404 of a PC with no relay and no account */
let deviceReads: ((devices: PairedDevice[]) => void)[];
/** what a test put in place of the app's own (a spy, the hosted app's list of other PCs), put back when it ends, however it ends */
let undo: (() => void)[];

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  page.setGlobals({
    ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
    CSS: page.window.CSS, __HERDR_TEST_HOOKS__: false, __APP_VERSION__: "0.5.15",
  });
  deviceReads = [];
  undo = [];
  fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    if (!url.pathname.endsWith("/api/devices")) return new Response(null, { status: 404 });
    return new Promise<Response>((resolve) => { deviceReads.push((devices) => resolve(Response.json({ devices }))); });
  }, { preconnect: globalThis.fetch.preconnect }));
});

afterEach(async () => {
  try {
    await page.close();
  } finally {
    for (const put of undo.reverse()) put();
    dropKeptPcFacts();
    readRemovals();
    fetch.mockRestore();
  }
});

/** What the list says of no paired device in a line of its own. */
const noDevices = () => page.container.querySelector(".devices-panel > .settings-hint:not([role])")?.textContent ?? null;
/** What the list says of this browser in a row of its own, where it came in through the open gate. */
const ownRow = () => page.container.querySelector(".devices-panel > .devices-self .settings-label")?.textContent ?? null;
const listedPcs = () => Object.fromEntries([...page.container.querySelectorAll(".my-pcs li.devices-row")]
  .map((row) => [row.querySelector(".settings-label")?.firstChild?.textContent, row.querySelector(".settings-description")?.textContent]));
const pcStates = () => [...page.container.querySelectorAll(".my-pcs li.devices-row")].map((row) => row.getAttribute("data-pc-state"));

/** Settings → PCs & devices as the dialog draws it, on the page of the PC `machines` lists first, for a browser let in as `auth` says. */
const settingsPage = (machines: readonly Machine[], security: SecurityFacts, { browserDrive = false, accountSource, auth = null }: { readonly browserDrive?: boolean; readonly accountSource?: AccountPcsSource; readonly auth?: HealthAuth | null } = {}) => (
  <SettingsProvider><PagePcs machines={machines} browserDrive={browserDrive} accountSource={accountSource} shown>
    <div className="settings-dialog">
      <DevicesPage auth={auth} security={security} onSignOut={null} onRevokedAll={noop} machines={machines} pcSettings={null}
        connectPc={noop} onHome={noop} />
    </div>
  </PagePcs></SettingsProvider>
);
async function noDevicesRead(): Promise<void> {
  await actUntil(() => deviceReads.length > 0, "the list to read its devices");
  await act(async () => { for (const answer of deviceReads.splice(0)) answer([]); });
  await actUntil(() => page.container.querySelector('.devices-panel > .settings-hint[role="status"]') === null, "the list to have read its devices");
}

const heldRow = () => page.container.querySelector<HTMLElement>(".settings-account-held");
const heldName = () => heldRow()?.querySelector(".account-head .settings-label")?.textContent ?? null;
/** the account service this PC's own page signs in with */
const pcService = (service: string): void => {
  Object.defineProperty(page.window, "isSecureContext", { configurable: true, value: true });
  document.head.insertAdjacentHTML("beforeend", `<meta name="ovis-pc-account-service" content="${service}">`);
};
const googleSignIn: AccountSession = { service: "https://account.fixture.test", account: "fixture", provider: "google",
  access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: 1_900_000_000_000 };

it("holds the place of the account row the last read showed while a hosted PC page reads its stored sign-in again", async () => {
  const here = "d".repeat(32);
  page.window.history.replaceState({}, "", `/s/${here}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const pairings = spyOn(indexedDeviceStore, "list").mockReturnValue(new Promise(() => {}));
  // every read of the stored sign-in waits for the test to answer it; nothing else is stored
  const reads: { readonly resolve: (session: AccountSession | undefined) => void }[] = [];
  const stored = spyOn(indexedAccountStore, "get").mockImplementation(((name: string) => {
    if (name !== "session") return Promise.resolve(undefined);
    const read = Promise.withResolvers<AccountSession | undefined>();
    reads.push(read);
    return read.promise;
  }) as typeof indexedAccountStore.get);
  const answer = (session: AccountSession | undefined) => act(async () => { for (const read of reads.splice(0)) read.resolve(session); });
  keepShellAccount({ signOut: noop, leave: async () => ({ left: false, message: null }), deleteAccount: async () => null, signOutEverywhere: async () => null });
  undo.push(() => { pairings.mockRestore(); stored.mockRestore(); keepShellAccount(null); });
  const local = { ...host, server_id: here };

  await page.render(settingsPage([local], gate("closed")));
  await actUntil(() => reads.length > 0, "the hosted sign-in to be read");
  await answer(googleSignIn);
  await actUntil(() => page.container.querySelector('[data-section="account"] [data-action="manage-account"]') !== null, "the hosted account row");
  // Settings closed, then opened again: its stored sign-in is read again
  await page.render(<></>);
  await page.render(settingsPage([local], gate("closed")));
  await actUntil(() => reads.length > 0, "the hosted sign-in to be read again");

  // before any answer, the row the last read showed holds its place, hidden and out of reach, and nothing else is drawn there
  expect([heldName(), heldRow()?.getAttribute("aria-hidden"), heldRow()?.hasAttribute("inert")]).toEqual(["Signed in with Google", "true", true]);
  expect(page.container.querySelector('[data-section="account"]')).toBeNull();

  await answer(undefined);
  // the read found nobody signed in: nothing holds a place any more
  await actUntil(() => heldRow() === null, "the held row to go once nobody is signed in");
});

it("holds the account row's place on the PC's own page only while its first read of the stored sign-in is out", async () => {
  noteAccountRow("github");
  pcService("https://account.fixture.test");
  const session = Promise.withResolvers<AccountSession | undefined>();
  // on the prototype, where the method lives: a spy on the instance leaves it an own `session` when restored, which
  // hides a later file's spy on AccountService.prototype in the same process (AccountManage.ui's)
  const read = spyOn(AccountService.prototype, "session").mockReturnValue(session.promise);
  undo.push(() => read.mockRestore());

  await page.render(settingsPage([host], gate("closed")));
  // the account section draws nothing before its first read answers: the held row alone takes the place
  expect(heldName()).toBe("Signed in with GitHub");
  expect(page.container.querySelector('[data-section="account"]')).toBeNull();

  await act(async () => { session.resolve(undefined); });
  await actUntil(() => heldRow() === null, "the held row to go once the first read finds nobody signed in");
});

it("lists a live roster PC before the Settings account read knows it", async () => {
  const here = "d".repeat(32);
  const id = "b".repeat(32);
  page.window.history.replaceState({}, "", `/s/${here}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const pairings = spyOn(indexedDeviceStore, "list").mockReturnValue(new Promise(() => {}));
  undo.push(() => pairings.mockRestore());
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key,
    open: async () => { throw Error("the new tree is folded"); }, events: () => noop });
  installOtherPcs(others);
  undo.push(() => { installOtherPcs(null); others.dispose(); });
  const local = { ...host, server_id: here };

  await page.render(settingsPage([local], gate("closed")));
  await noDevicesRead();
  // The hosted roster publishes the PC while Settings' account endpoint still has no answer for it.
  await act(async () => { others.setCandidates([{ server_id: id, name: "Den", relay: "wss://relay.example" }]); });
  await page.render(settingsPage([local, ...others.rows()], gate("closed")));
  expect(listedPcs()).toEqual({ Den: "Unknown" });
  const row = page.container.querySelector(`[data-machine="${otherPcId(id)}"]`)!;
  expect(row.querySelector('button[aria-haspopup="menu"]')).toBeNull();
});

/**
 * The list of PCs on the hosted app's page of this PC: this browser's own pairings as IndexedDB gives them
 * (`pairings`), what a check of a PC finds (`found`), and the account's PCs it has no pairing for (`account`; none:
 * signed out). The PC's devices are not read yet.
 */
async function hostedRoster({ pairings, found, account }: { readonly pairings: Promise<SavedDevice[]>; readonly found: PcFinding; readonly account?: readonly AccountOtherPc[] }): Promise<readonly Machine[]> {
  const here = "d".repeat(32);
  page.window.history.replaceState({}, "", `/s/${here}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const savedPairings = spyOn(indexedDeviceStore, "list").mockReturnValue(pairings);
  const probe = spyOn(probes, "checkPc").mockResolvedValue(found);
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key,
    open: async () => { throw Error("no PC is opened here"); }, events: () => noop,
    ...(account === undefined ? {} : { account: { read: async () => true, rows: () => account } }) });
  undo.push(() => savedPairings.mockRestore(), () => probe.mockRestore(), () => { installOtherPcs(null); others.dispose(); });
  if (account !== undefined) await others.readAccount();
  installOtherPcs(others);
  return [{ ...host, server_id: here }];
}

/** The rows of that list (`hostedRoster`). */
async function hostedPage(options: Parameters<typeof hostedRoster>[0]) {
  const roster = await hostedRoster(options);
  await page.render(<SettingsProvider><PagePcs machines={roster} shown>
    <MyPcRows machines={roster} accountPcs={null} onAccountChanged={noop} relayKey="" watching={false} />
  </PagePcs></SettingsProvider>);
}

it("says of a browser that came in through the open gate, in its own row, what the list says of nothing paired", async () => {
  await page.render(settingsPage([host], gate("open"), { auth: throughOpenGate }));
  await noDevicesRead();
  expect([noDevices(), ownRow() !== null]).toEqual([null, true]);
});

it("lists the account's PCs once they are read, after this PC answered for its devices", async () => {
  const pcs = [accountPc("Lab", "b".repeat(32)), accountPc("Den", "c".repeat(32))];
  const listing = Promise.withResolvers<AccountListing | null>();
  const accountSource: AccountPcsSource = { store: memoryAccountStore(), account: async () => "acct", list: () => listing.promise };
  // this PC answers for its devices at once; the account's PCs come over the network after them
  await page.render(settingsPage([host], gate("closed"), { accountSource }));
  await noDevicesRead();
  expect(listedPcs()).toEqual({});

  await act(async () => { listing.resolve({ account: "acct", pcs }); });
  await actUntil(() => Object.keys(listedPcs()).length === 2, "the account PCs to list");
  expect(Object.keys(listedPcs()).sort()).toEqual(["Den", "Lab"]);
});

it("Sign out drops account PCs from the list before revocation finishes", async () => {
  for (const [key, value] of Object.entries({
    indexedDB: fakeIndexedDB().factory, Event: page.window.Event,
    dispatchEvent: page.window.dispatchEvent.bind(page.window),
    addEventListener: page.window.addEventListener.bind(page.window),
    removeEventListener: page.window.removeEventListener.bind(page.window),
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    undo.push(() => { if (before) Object.defineProperty(globalThis, key, before); else Reflect.deleteProperty(globalThis, key); });
  }
  const session: AccountSession = {
    service: "https://account.fixture.test", account: "acct", provider: "github",
    access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000, sign_in_id: "si-1",
  };
  await indexedAccountStore.set("session", session);
  await indexedAccountStore.set("signin_key", { account: session.account, sign_in_id: session.sign_in_id!, key: await newKey(), no: 1 });
  pcService(session.service);
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key,
    open: async () => { throw Error("folded browser tree is not opened here"); }, events: () => noop });
  installOtherPcs(others);
  undo.push(() => installOtherPcs(null));
  const relay = "wss://relay.example";
  const pair = generateKeyPair();
  const addedAt = new Date(Date.now() - 86_400_000).toISOString();
  const treePc = { server_id: deriveServerId(pair.publicKey), label: "Account tree", public_key: Buffer.from(pair.publicKey).toString("hex"), relay,
    added_at: addedAt, last_seen_at: new Date(Date.now() - 3_600_000).toISOString(), completed_at: addedAt, new_until: null, admitted_at: addedAt };
  const unjoinedPc = { server_id: "b".repeat(32), label: "Account link", public_key: null, relay: null,
    added_at: addedAt, last_seen_at: null, completed_at: null, new_until: null, admitted_at: null };
  const codeId = "c".repeat(32);
  const wireRows: Machine[] = [host, { ...host, id: "relay-code", kind: "relay", name: "Code PC", state: "disconnected", server_id: codeId, relay: { server_id: codeId, relay } }];
  let revoking = false;
  const reply = Promise.withResolvers<Response>();
  fetch.mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname;
    if (path === "/api/devices") return Response.json({ devices: [] });
    if (path === "/api/machines") return Response.json({ machines: wireRows });
    if (path === "/api/account/status") return Response.json({ account: null, unlinked: [], removals: [], adds: [], blocked: [] });
    if (path === "/v1/pcs") return Response.json({ pcs: [treePc, unjoinedPc] });
    if (path === "/v1/signout") { revoking = true; return reply.promise; }
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  function OwnPage() {
    const { machines, setMachines } = useRosterState();
    useLayoutEffect(() => setMachines(wireRows), [setMachines]);
    return <PagePcs machines={machines} browserDrive shown>
      <DevicesPage auth={{ required: false, authenticated: true, via: "local", role: "drive" }} security={gate("closed")}
        onSignOut={null} onRevokedAll={noop} machines={machines} pcSettings={null}
        connectPc={noop} onHome={noop} />
    </PagePcs>;
  }
  await page.render(<SettingsProvider><OwnPage /></SettingsProvider>);
  await actUntil(() => Object.keys(listedPcs()).length === 3 && page.container.querySelector(".account-head-btn[aria-label]") !== null,
    "the signed-in page to draw its tree, account link and code pairing");
  const names = () => Object.keys(listedPcs()).sort();
  expect(names()).toEqual(["Account link", "Account tree", "Code PC"]);
  await act(async () => page.one<HTMLButtonElement>(".account-head-btn[aria-label]").click());
  await actUntil(() => revoking, "the local sign-out to commit and start service revocation");

  try {
    // Neither the account service's response nor a replacement roster has arrived.
    expect(names()).toEqual(["Code PC"]);
    await page.render(null);
    await page.render(<SettingsProvider><OwnPage /></SettingsProvider>);
    await actUntil(() => JSON.stringify(names()) === JSON.stringify(["Code PC"]),
      "the reloaded page to read the ended sign-in and keep only the code pairing");
  } finally {
    await act(async () => { reply.resolve(new Response(null, { status: 204 })); });
  }
});

it("lists a saved PC that is off on the hosted page of a signed-out browser once its saved pairings are read", async () => {
  const pair = generateKeyPair();
  const den = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), device_id: "device-1", name: "Den", relay: "wss://relay.example" } as SavedDevice;
  const pairings = Promise.withResolvers<SavedDevice[]>();
  await hostedPage({ pairings: pairings.promise, found: off });
  expect(listedPcs()).toEqual({});

  await act(async () => { pairings.resolve([den]); });
  await actUntil(() => pcStates().includes("off"), "the saved PC's row to read Off");
  expect(Object.keys(listedPcs())).toEqual(["Den"]);
});

it("lists a PC removed here as removed", async () => {
  const lab = accountPc("Lab", "b".repeat(32));
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key,
    open: async () => { throw Error("removed PC must not open"); }, events: () => noop });
  installOtherPcs(others);
  pcService("https://account.fixture.test");
  const read = spyOn(AccountService.prototype, "session").mockResolvedValue(undefined);
  undo.push(() => { read.mockRestore(); installOtherPcs(null); });
  const accountSource: AccountPcsSource = {
    store: memoryAccountStore(), account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [lab], browserSignInId: "si-1" }),
  };
  // what Remove PC… kept on this device: the account still lists the PC, the window no longer opens it
  page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: lab.server_id, account: "acct", why: "here", at: 1 }]));
  await page.render(settingsPage([host], gate("closed"), { browserDrive: true, accountSource }));
  await noDevicesRead();
  await actUntil(() => pcStates().includes("removed"), "the removed PC to appear");
  expect(pcStates()).toEqual(["removed"]);
});

it("lists a reachable account PC as On even without a sign-in key", async () => {
  const pair = generateKeyPair();
  const den: AccountOtherPc = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), name: "Den", relay: "wss://relay.example", open: false, off: false, reason: "no_key" };
  await hostedPage({ pairings: Promise.resolve([]), found: answered, account: [den] });
  await actUntil(() => pcStates().includes("on"), "the answering PC's row to read On");
  expect(pcStates()).toEqual(["on"]);
  expect(listedPcs()).toEqual({ Den: "On" });
});
