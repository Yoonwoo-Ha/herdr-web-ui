/**
 * The connection map of Settings → PCs & devices is always there (owner, 2026-12-08): with nothing around this PC it
 * draws this PC alone and says, in the words the list says of no paired device, that nothing is; it keeps its place
 * while the PCs the list will draw are still being read; and a PC that is off, removed or held back is a node worded as
 * its row. The page as Settings wires it, over the page's own PC facts (PagePcs).
 */
import { afterEach, beforeAll, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { HealthAuth, PairedDevice, SecuritySummary } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../shared/relay-server-proof.ts";
import type { DesktopKeyPcs } from "../lib/account/desktopPcs.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import { translate } from "../lib/i18n.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore, type SavedDevice } from "../lib/relay/device.ts";
import { installOtherPcs, OtherPcs, type AccountOtherPc } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding } from "../lib/relay/pcStatus.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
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
/** the desktop window's own PCs, as it checked them: every one off, so none is a tree of the roster */
const ownWindow = (listed: readonly MyPc[]): DesktopKeyPcs => ({
  account: "acct", pcs: listed, signInAgain: null, accountOff: new Set(listed.map((pc) => pc.server_id)),
  status: new Map(listed.map((pc) => [pc.server_id, off])), failures: new Map(), remove: noop, restore: noop, recheck: noop,
});

const GLOBALS = ["ResizeObserver", "MutationObserver", "CSS", "Element", "HTMLElement", "SVGElement", "requestAnimationFrame", "__HERDR_TEST_HOOKS__", "__APP_VERSION__"] as const;
let page: Page;
let saved: Map<string, PropertyDescriptor | undefined>;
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
  saved = new Map(GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of GLOBALS) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: name === "__HERDR_TEST_HOOKS__" ? false : name === "__APP_VERSION__" ? "0.5.15" : name === "requestAnimationFrame" ? page.window.requestAnimationFrame.bind(page.window) : page.window[name],
    });
  }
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
    fetch.mockRestore();
    for (const [name, was] of saved) {
      if (was) Object.defineProperty(globalThis, name, was);
      else Reflect.deleteProperty(globalThis, name);
    }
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
const settingsPage = (machines: readonly Machine[], security: SecurityFacts, { desktop, auth = null }: { readonly desktop?: DesktopKeyPcs; readonly auth?: HealthAuth | null } = {}) => (
  <SettingsProvider><PagePcs machines={machines} desktop={desktop} shown>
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

/**
 * The map over the list of PCs on the hosted app's page of this PC: this browser's own pairings as IndexedDB gives them
 * (`pairings`), what a check of a PC finds (`found`), and the account's PCs it has no pairing for (`account`; none:
 * signed out). The PC's devices are not read yet.
 */
async function hostedPage({ pairings, found, account }: { readonly pairings: Promise<SavedDevice[]>; readonly found: PcFinding; readonly account?: readonly AccountOtherPc[] }) {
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
  const roster: Machine[] = [{ ...host, server_id: here }];
  const devices = createDeviceListStore();
  await page.render(<SettingsProvider><PagePcs machines={roster} shown>
    <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    <MyPcRows machines={roster} accountPcs={null} accountReachable onAccountChanged={noop} relayKey="" watching={false} onSetup={noop} />
  </PagePcs></SettingsProvider>);
  return devices;
}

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
  // this PC answers for its devices at once; the account's PCs come over the network after them
  await page.render(settingsPage([host], gate("closed"), { desktop: ownWindow([]) }));
  await noDevicesRead();
  expect({ says: nothing(), nodes: nodes().length, centre: centre() }).toEqual({ says: noDevices(), nodes: 0, centre: host.name });

  await page.render(settingsPage([host], gate("closed"), { desktop: ownWindow(pcs) }));
  expect(Object.keys(listedPcs()).sort()).toEqual(["Den", "Lab"]);
  expect(drawnPcs()).toEqual(listedPcs());
  expect(nodes().map((node) => node.querySelector(".relay-orbit-status")?.getAttribute("data-state"))).toEqual(["offline", "offline"]);
  expect([summary(), nothing()]).toEqual([counted(0, 2), null]);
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
  // what Remove PC… kept on this desktop: the account still lists the PC, the window no longer opens it
  page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: lab.server_id, account: "acct", why: "here", at: 1 }]));
  await page.render(settingsPage([host], gate("closed"), { desktop: ownWindow([lab]) }));
  await noDevicesRead();
  expect(pcStates()).toEqual(["removed"]);
  expect(drawnPcs()).toEqual(listedPcs());
  expect([summary(), nothing()]).toEqual([counted(0, 1), null]);
});

it("draws a PC the account holds back for its first day as its row in the list words it, and says nothing of no devices beside it", async () => {
  // signed in: the account lists one PC this browser may not open by the account's key yet, and has no pairing with
  const held: AccountOtherPc = { server_id: "e".repeat(32), name: "Den", relay: "wss://relay.example", server_public_key: "key", open: false, off: false, reason: "new_pc" };
  const devices = await hostedPage({ pairings: Promise.resolve([]), found: answered, account: [held] });
  await act(async () => { devices.set([]); });
  await until(() => pcStates().length > 0, "the held PC's row");
  expect(pcStates()).toEqual(["held"]);
  expect(drawnPcs()).toEqual(listedPcs());
  expect([summary(), nothing()]).toEqual([counted(0, 1), null]);
});
