/**
 * The connection map of Settings → PCs & devices is always there (owner, 2026-12-08): with nothing around this PC it
 * draws this PC alone and says, in the words the list says of no paired device, that nothing is; it keeps its place
 * while the PCs the list will draw are still being read; and a PC that is off, removed or reachable is a node worded as
 * its row. The page as Settings wires it, over the page's own PC facts (PagePcs).
 */
import { afterEach, beforeAll, beforeEach, expect, it, spyOn } from "bun:test";
import { act, useLayoutEffect } from "react";

import type { HealthAuth, PairedDevice, SecuritySummary } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { base64url } from "../../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { noteAccountRow } from "../lib/account/accountRowHint.ts";
import { keepShellAccount } from "../lib/account/hostedSignIn.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import type { AccountListing, AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { indexedAccountStore, memoryAccountStore, newKey, type AccountSession } from "../../../../packages/account/store.ts";
import { translate } from "../lib/i18n.ts";
import { fakeIndexedDB } from "../lib/indexedDB.fake.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore, type SavedDevice } from "../lib/relay/device.ts";
import { dropKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { installOtherPcs, otherPcId, OtherPcs, type AccountOtherPc } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding } from "../lib/relay/pcStatus.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { readRemovals } from "../lib/relay/removedPcs.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { useRosterState } from "../lib/useMachineRoster.ts";
import { PagePcs } from "./PagePcs.tsx";
import { createDeviceListStore, RelayOrbitMap, RelayOrbitStage } from "./RelayOrbitMap.tsx";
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

// the drawing's chunk is in before any test draws the map, as on a page drawn a second time
beforeAll(async () => { await RelayOrbitStage.preload(); });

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

/** Waits for the page to reach a state, one turn of the promise queue at a time; gives up after a bounded number of turns. */
async function until(holds: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 5_000; turn++) {
    if (holds()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error(`gave up waiting for ${what}`);
}

const card = () => page.container.querySelector<HTMLElement>('[data-testid="relay-orbit-map"]');
const summary = () => card()?.querySelector(".relay-orbit-summary")?.textContent ?? null;
/** What the drawing says at its foot while nothing is around this PC. */
const nothing = () => card()?.querySelector(".relay-orbit-empty")?.textContent ?? null;
const nodes = () => [...(card()?.querySelectorAll<SVGGElement>("[data-orbit-node]") ?? [])];
/** This PC in the middle of the drawing, by the name drawn under it. */
const centre = () => card()?.querySelector(".relay-orbit-center-core")?.parentElement?.querySelector(".relay-orbit-label")?.textContent ?? null;
/** What the list says of no paired device in a line of its own. */
const noDevices = () => page.container.querySelector(".devices-panel > .settings-hint:not([role])")?.textContent ?? null;
/** What the list says of this browser in a row of its own, where it came in through the open gate. */
const ownRow = () => page.container.querySelector(".devices-panel > .devices-self .settings-label")?.textContent ?? null;
const listedPcs = () => Object.fromEntries([...page.container.querySelectorAll(".my-pcs li.devices-row")]
  .map((row) => [row.querySelector(".settings-label")?.firstChild?.textContent, row.querySelector(".settings-description")?.textContent]));
const drawnPcs = () => Object.fromEntries(nodes().map((node) => node.getAttribute("aria-label")!.split(", ", 2)));
const pcStates = () => [...page.container.querySelectorAll(".my-pcs li.devices-row")].map((row) => row.getAttribute("data-pc-state"));
const counted = (connected: number, total: number) => translate("en", "{connected} of {total} connected", { connected, total });

/** Settings → PCs & devices as the dialog draws it, on the page of the PC `machines` lists first, for a browser let in as `auth` says. */
const settingsPage = (machines: readonly Machine[], security: SecurityFacts, { browserDrive = false, accountSource, auth = null }: { readonly browserDrive?: boolean; readonly accountSource?: AccountPcsSource; readonly auth?: HealthAuth | null } = {}) => (
  <SettingsProvider><PagePcs machines={machines} browserDrive={browserDrive} accountSource={accountSource} shown>
    <div className="settings-dialog">
      <DevicesPage auth={auth} security={security} onSignOut={null} onRevokedAll={noop} machines={machines} pcSettings={null} pcSettingsError={null}
        onPcSettings={noop} openAddPc={noop} connectPc={noop} onHome={noop} onShowDevicesFromSearch={noop} />
    </div>
  </PagePcs></SettingsProvider>
);
async function noDevicesRead(): Promise<void> {
  await until(() => deviceReads.length > 0, "the list to read its devices");
  await act(async () => { for (const answer of deviceReads.splice(0)) answer([]); });
  await until(() => page.container.querySelector('.devices-panel > .settings-hint[role="status"]') === null, "the list to have read its devices");
}

function pickNode(node: SVGGElement): Promise<void> {
  return act(async () => {
    node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
}

const heldRow = () => page.container.querySelector<HTMLElement>(".settings-account-held");
const heldName = () => heldRow()?.querySelector(".account-head .settings-label")?.textContent ?? null;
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
  await until(() => reads.length > 0, "the hosted sign-in to be read");
  await answer(googleSignIn);
  await until(() => page.container.querySelector('[data-section="account"] [data-action="manage-account"]') !== null, "the hosted account row");
  // Settings closed, then opened again: its stored sign-in is read again
  await page.render(<></>);
  await page.render(settingsPage([local], gate("closed")));
  await until(() => reads.length > 0, "the hosted sign-in to be read again");

  // before any answer, the row the last read showed holds its place, hidden and out of reach, and nothing else is drawn there
  expect([heldName(), heldRow()?.getAttribute("aria-hidden"), heldRow()?.hasAttribute("inert")]).toEqual(["Signed in with Google", "true", true]);
  expect(page.container.querySelector('[data-section="account"]')).toBeNull();

  await answer(undefined);
  // the read found nobody signed in: nothing holds a place any more
  await until(() => heldRow() === null, "the held row to go once nobody is signed in");
});

it("holds the account row's place in the desktop window only while its first read of the stored sign-in is out", async () => {
  noteAccountRow("github");
  Object.assign(page.window, { ovisAccount: { service: "https://account.fixture.test", start: noop, open: noop } });
  const session = Promise.withResolvers<AccountSession | undefined>();
  // on the prototype, where the method lives: a spy on the instance leaves it an own `session` when restored, which
  // hides a later file's spy on AccountService.prototype in the same process (AccountManage.ui's)
  const read = spyOn(AccountService.prototype, "session").mockReturnValue(session.promise);
  undo.push(() => { read.mockRestore(); Reflect.deleteProperty(page.window, "ovisAccount"); });

  await page.render(settingsPage([host], gate("closed")));
  // the account section draws nothing before its first read answers: the held row alone takes the place
  expect(heldName()).toBe("Signed in with GitHub");
  expect(page.container.querySelector('[data-section="account"]')).toBeNull();

  await act(async () => { session.resolve(undefined); });
  await until(() => heldRow() === null, "the held row to go once the first read finds nobody signed in");
});

it("lists and scrolls to a live roster PC before the Settings account read knows it", async () => {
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
  const scrolled: { id: string | null; picked: boolean; options: unknown }[] = [];
  page.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: unknown) {
    scrolled.push({ id: this.getAttribute("data-machine"), picked: this.classList.contains("is-orbit-selected"), options });
  };

  await page.render(settingsPage([local], gate("closed")));
  await noDevicesRead();
  expect(nodes()).toHaveLength(0);
  // The hosted roster publishes the PC while Settings' account endpoint still has no answer for it.
  await act(async () => { others.setCandidates([{ server_id: id, name: "Den", relay: "wss://relay.example" }]); });
  await page.render(settingsPage([local, ...others.rows()], gate("closed")));
  const node = nodes().find((element) => element.getAttribute("data-orbit-node") === `machine:${otherPcId(id)}`)!;
  expect(node.getAttribute("aria-label")).toBe("Den, Unknown");
  expect(listedPcs()).toEqual({ Den: "Unknown" });
  const row = page.container.querySelector(`[data-machine="${otherPcId(id)}"]`)!;
  expect(row.querySelector('button[aria-haspopup="menu"]')).toBeNull();
  expect(scrolled).toEqual([]);

  await pickNode(node);
  expect(row.classList.contains("is-orbit-selected")).toBe(true);
  expect(scrolled).toEqual([{ id: otherPcId(id), picked: true, options: { block: "nearest" } }]);
  const inspector = card()?.querySelector('[data-testid="orbit-inspector"]')?.textContent;
  expect(inspector).toContain("Clear selection");
  expect(inspector).not.toMatch(/\d+ ms/);
});

it("shows the measured check latency when a roster PC is picked in Settings", async () => {
  const pair = generateKeyPair();
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const savedDen: SavedDevice = {
    server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey),
    device_id: "device-1", name: "Den", relay: "wss://relay.example", label: "Browser",
    private_key: key.privateKey, public_spki: base64url(new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey))),
  };
  const roster = await hostedRoster({ pairings: Promise.resolve([savedDen]), found: answered });
  const den: Machine = { ...host, id: otherPcId(savedDen.server_id), server_id: savedDen.server_id, name: "Den", kind: "relay", route: "relay",
    relay: { server_id: savedDen.server_id, relay: "wss://relay.example" } };
  await page.render(settingsPage([...roster, den], gate("closed")));
  await noDevicesRead();
  const node = nodes().find((element) => element.getAttribute("data-orbit-node") === `machine:${den.id}`)!;
  await pickNode(node);
  await until(() => card()?.querySelector('[data-testid="orbit-inspector"]')?.textContent?.includes("3 ms") === true, "measured latency to appear");
  expect(card()?.querySelector('[data-testid="orbit-inspector"]')?.textContent).toContain("3 ms");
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

/** The map over that list (`hostedRoster`), with the PC's devices not read yet: the list it draws from, by name. */
async function hostedPage(options: Parameters<typeof hostedRoster>[0]) {
  const roster = await hostedRoster(options);
  const devices = createDeviceListStore();
  await page.render(<SettingsProvider><PagePcs machines={roster} shown>
    <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    <MyPcRows machines={roster} accountPcs={null} accountReachable onAccountChanged={noop} relayKey="" watching={false} onSetup={noop} />
  </PagePcs></SettingsProvider>);
  return devices;
}

it("marks and scrolls to the Settings row when an Off link PC is picked on the map", async () => {
  const pair = generateKeyPair();
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const den: SavedDevice = {
    server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey),
    device_id: "device-1", name: "Den", relay: "wss://relay.example", label: "Browser",
    private_key: key.privateKey, public_spki: base64url(new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey))),
  };
  const roster = await hostedRoster({ pairings: Promise.resolve([den]), found: off });
  await page.render(settingsPage(roster, gate("closed")));
  await noDevicesRead();
  await until(() => pcStates().includes("off"), "the saved PC's row to read Off");
  const row = page.container.querySelector<HTMLElement>('.my-pcs [data-pc-state="off"]');
  const node = nodes().find((element) => element.getAttribute("data-orbit-node") === `link:${den.server_id}`);
  if (!row || !node) throw new Error("expected the Off link PC in the list and on the map");
  const scrolled: (boolean | ScrollIntoViewOptions | undefined)[] = [];
  row.scrollIntoView = (options) => { scrolled.push(options); };
  expect(row.classList.contains("is-orbit-selected")).toBe(false);

  await pickNode(node);

  expect(node.getAttribute("aria-pressed")).toBe("true");
  expect({ marked: row.classList.contains("is-orbit-selected"), scrolled }).toEqual({ marked: true, scrolled: [{ block: "nearest" }] });
});

it("draws this PC alone on the page of a PC with nothing around it, and says what the list says of no devices", async () => {
  await page.render(settingsPage([host], gate("closed")));
  // before the devices are read the place is taken, with this PC in it
  expect([card() !== null, nodes().length, centre()]).toEqual([true, 0, host.name]);

  await noDevicesRead();
  expect(noDevices()).not.toBeNull();
  expect({ says: nothing(), counts: summary(), nodes: nodes().length, centre: centre() }).toEqual({ says: noDevices(), counts: "", nodes: 0, centre: host.name });
});

it("draws this PC alone for a browser that came in through the open gate, and says of it what the list's own row for it says", async () => {
  await page.render(settingsPage([host], gate("open"), { auth: throughOpenGate }));
  expect([card() !== null, nodes().length, centre()]).toEqual([true, 0, host.name]);

  await noDevicesRead();
  // through the open gate the list has no line of its own for nothing paired: it says it of this browser, in its row
  expect([noDevices(), ownRow() !== null]).toEqual([null, true]);
  expect({ says: nothing(), counts: summary(), nodes: nodes().length, centre: centre() }).toEqual({ says: ownRow(), counts: "", nodes: 0, centre: host.name });
});

it("keeps the map while the account's PCs are still being read, then draws them all Off as their rows in the list say", async () => {
  const pcs = [accountPc("Lab", "b".repeat(32)), accountPc("Den", "c".repeat(32))];
  const listing = Promise.withResolvers<AccountListing | null>();
  const accountSource: AccountPcsSource = { store: memoryAccountStore(), account: async () => "acct", list: () => listing.promise };
  // this PC answers for its devices at once; the account's PCs come over the network after them
  await page.render(settingsPage([host], gate("closed"), { accountSource }));
  await noDevicesRead();
  expect({ says: nothing(), nodes: nodes().length, centre: centre() }).toEqual({ says: noDevices(), nodes: 0, centre: host.name });

  await act(async () => { listing.resolve({ account: "acct", pcs }); });
  await until(() => Object.keys(listedPcs()).length === 2, "the account PCs to list");
  expect(Object.keys(listedPcs()).sort()).toEqual(["Den", "Lab"]);
  expect(drawnPcs()).toEqual(listedPcs());
  expect(nodes().map((node) => node.querySelector(".relay-orbit-status")?.getAttribute("data-state"))).toEqual(["offline", "offline"]);
  expect([summary(), nothing()]).toEqual(["0 of 2 PCs on · 0 devices", null]);
});

it("Sign out drops account PCs from the desktop list and map before revocation finishes", async () => {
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
  Object.assign(page.window, { ovisAccount: { service: session.service, start: noop, open: noop } });
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key,
    open: async () => { throw Error("folded browser tree is not opened here"); }, events: () => noop });
  installOtherPcs(others);
  undo.push(() => {
    installOtherPcs(null);
    Reflect.deleteProperty(page.window, "ovisAccount");
  });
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
  function Desktop() {
    const { machines, setMachines } = useRosterState();
    useLayoutEffect(() => setMachines(wireRows), [setMachines]);
    return <PagePcs machines={machines} browserDrive shown>
      <DevicesPage auth={{ required: false, authenticated: true, via: "local", role: "drive" }} security={gate("closed")}
        onSignOut={null} onRevokedAll={noop} machines={machines} pcSettings={null} pcSettingsError={null}
        onPcSettings={noop} openAddPc={noop} connectPc={noop} onHome={noop} onShowDevicesFromSearch={noop} />
    </PagePcs>;
  }
  await page.render(<SettingsProvider><Desktop /></SettingsProvider>);
  await until(() => Object.keys(drawnPcs()).length === 3 && page.container.querySelector(".account-head-btn[aria-label]") !== null,
    "the signed-in desktop to draw its tree, account link and code pairing");
  const names = () => ({ list: Object.keys(listedPcs()).sort(), map: Object.keys(drawnPcs()).sort() });
  expect(names()).toEqual({ list: ["Account link", "Account tree", "Code PC"], map: ["Account link", "Account tree", "Code PC"] });
  await act(async () => page.one<HTMLButtonElement>(".account-head-btn[aria-label]").click());
  await until(() => revoking, "the local sign-out to commit and start service revocation");

  try {
    // Neither the account service's response nor a replacement roster has arrived.
    expect(names()).toEqual({ list: ["Code PC"], map: ["Code PC"] });
    await page.render(null);
    await page.render(<SettingsProvider><Desktop /></SettingsProvider>);
    await until(() => JSON.stringify(names()) === JSON.stringify({ list: ["Code PC"], map: ["Code PC"] }),
      "the reloaded page to read the ended sign-in and keep only the code pairing");
  } finally {
    await act(async () => { reply.resolve(new Response(null, { status: 204 })); });
  }
});

it("keeps the map on the hosted page of a signed-out browser while its saved pairings are read, then draws the saved PC that is off as its row says", async () => {
  const pair = generateKeyPair();
  const den = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), device_id: "device-1", name: "Den", relay: "wss://relay.example" } as SavedDevice;
  const pairings = Promise.withResolvers<SavedDevice[]>();
  const devices = await hostedPage({ pairings: pairings.promise, found: off });
  // the PC's devices are read as none before this browser has read its own pairings
  await act(async () => { devices.set([]); });
  expect([card() !== null, nothing() !== null, nodes().length, centre()]).toEqual([true, true, 0, host.name]);

  await act(async () => { pairings.resolve([den]); });
  await until(() => pcStates().includes("off"), "the saved PC's row to read Off");
  expect(Object.keys(listedPcs())).toEqual(["Den"]);
  expect(drawnPcs()).toEqual(listedPcs());
  expect([summary(), nothing()]).toEqual([counted(0, 1), null]);
});

it("draws a PC removed here as its row in the list words it, and says nothing of no devices beside it", async () => {
  const lab = accountPc("Lab", "b".repeat(32));
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key,
    open: async () => { throw Error("removed PC must not open"); }, events: () => noop });
  installOtherPcs(others);
  Object.assign(page.window, { ovisAccount: { service: "https://account.fixture.test", start: noop, open: noop } });
  const read = spyOn(AccountService.prototype, "session").mockResolvedValue(undefined);
  undo.push(() => { read.mockRestore(); installOtherPcs(null); Reflect.deleteProperty(page.window, "ovisAccount"); });
  const accountSource: AccountPcsSource = {
    store: memoryAccountStore(), account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [lab], browserSignInId: "si-1" }),
  };
  // what Remove PC… kept on this device: the account still lists the PC, the window no longer opens it
  page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: lab.server_id, account: "acct", why: "here", at: 1 }]));
  await page.render(settingsPage([host], gate("closed"), { browserDrive: true, accountSource }));
  await noDevicesRead();
  await until(() => pcStates().includes("removed"), "the removed PC to appear");
  expect(pcStates()).toEqual(["removed"]);
  expect(drawnPcs()).toEqual(listedPcs());
  expect([summary(), nothing()]).toEqual(["0 of 1 PC on · 0 devices", null]);
});

it("draws a reachable account PC as On even without a sign-in key and keeps the map out of its empty state", async () => {
  const pair = generateKeyPair();
  const den: AccountOtherPc = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), name: "Den", relay: "wss://relay.example", open: false, off: false, reason: "no_key" };
  const devices = await hostedPage({ pairings: Promise.resolve([]), found: answered, account: [den] });
  await act(async () => { devices.set([]); });
  await until(() => pcStates().includes("on"), "the answering PC's row to read On");
  expect(pcStates()).toEqual(["on"]);
  expect(listedPcs()).toEqual({ Den: "On" });
  expect(drawnPcs()).toEqual(listedPcs());
  expect([summary(), nothing()]).toEqual([counted(1, 1), null]);
});
