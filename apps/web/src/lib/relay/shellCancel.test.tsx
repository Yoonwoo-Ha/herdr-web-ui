import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import type { ReactElement } from "react";
import { createShellTestPage } from "./shell.fixture.ts";
import { deviceStore, shellMount, shellProps } from "./shellMount.fixture.ts";
import { dropKeptPcFacts } from "./keptPcFacts.ts";
import { issueLaunch, PC_LIST_URL, setShellRoute, shellRoute } from "../../../../../next/bridge/lib/relay/shellRoute.ts";
import { APP_BACK_EVENT } from "../../../../../next/bridge/lib/nativeApp.ts";
import { mountRelayShell, type RelayShellMount } from "./shell.tsx";
import { RelayPcOfflineError } from "../../../../../next/bridge/lib/relay/channel.ts";
import type { RelayDevice, ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import type { RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import type { AccountStore } from "../../../../../packages/account/store.ts";
import { FakeAccountService } from "../../../../../packages/mux/account-service-fake.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";

const ORIGIN = "https://app.ovis.sh";
const RELAY = "wss://relay.example";
/** more turns than any launch below takes from its first step to its last */
const TURNS = 120;
const turns = async (count: number): Promise<void> => { for (let turn = 0; turn < count; turn++) await Promise.resolve(); };

/** One tab of a browser: its history, and the page load `location.reload` began, which `stop` ends as a browser's does. */
function browserTab(entryUrl: string) {
  const page = createShellTestPage();
  const entries: { state: unknown; href: string }[] = [{ state: null, href: entryUrl }];
  let at = 0, loading: string | null = null;
  const address = (href: string): void => { const { pathname, search, hash } = new URL(href); Object.assign(window.location, { href, pathname, search, hash }); };
  const write = (state: unknown, url?: string | URL | null): void => {
    const href = new URL(String(url ?? window.location.href), window.location.href).href;
    entries[at] = { state: structuredClone(state), href };
    Object.assign(window.history, { state: structuredClone(state) });
    address(href);
  };
  Object.assign(window.history, {
    replaceState: (state: unknown, _title: string, url?: string | URL | null) => write(state, url),
    pushState: (state: unknown, _title: string, url?: string | URL | null) => { entries.length = ++at; write(state, url); },
  });
  Object.assign(window.location, { reload: () => { loading = window.location.href; } });
  Object.assign(window, { stop: () => { loading = null; } });
  address(entryUrl);
  write(null, entryUrl);
  return { page, get loading() { return loading; }, get addresses() { return entries.map(({ href }) => href.slice(ORIGIN.length)); }, get state() { return window.history.state as unknown; } };
}

let tab: ReturnType<typeof browserTab>;
let rendered: ReactElement[];
beforeEach(() => { dropKeptPcFacts(); rendered = []; });
afterEach(() => { jest.useRealTimers(); tab.page.dispose(); });

const shown = () => shellProps(rendered.at(-1)!);
const cancellable = (): boolean => rendered.length > 0 && shown().state.kind === "connecting";

async function savedPc(name: string): Promise<RelayDevice> {
  const pair = generateKeyPair(), key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: RELAY, name, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
}
/** For steps with real crypto in them, which end outside the microtasks `turns` counts. */
async function until(holds: () => boolean, what: string): Promise<void> {
  for (let tries = 0; tries < 1_000; tries++) { if (holds()) return; await new Promise((resolve) => { setImmediate(resolve); }); }
  throw new Error(`gave up waiting for ${what}`);
}
const pageOf = (pc: RelayDevice): string => `/s/${pc.server_id}/`;

interface Launch { readonly store: ShellDeviceStore; readonly accountStore: AccountStore; readonly opened: string[]; readonly mounted: Promise<void> }
function start(devices: RelayDevice[], entryUrl: string, over: Partial<RelayShellMount> = {}): Launch {
  const store = deviceStore(devices), accountStore = over.accountStore ?? tab.page.accountStore, opened: string[] = [];
  const open: NonNullable<RelayShellMount["open"]> = over.open ?? (async () => { throw new RelayPcOfflineError(); });
  const { navigate: _own, ...mount } = shellMount(rendered, {
    store, entryUrl, checkPc: async () => ({ kind: "answered", route: "relay", relay: RELAY, rttMs: 20 }), ...over, accountStore,
    // as openRelayTransport: an attempt given up before it opens reaches no relay
    open: async (offer, options) => { options?.signal?.throwIfAborted(); opened.push(offer.server_id); return await open(offer, options); },
  });
  return { store, accountStore, opened, mounted: mountRelayShell(mount) };
}

/** Your PCs on screen, and nothing left in the page or its history entry that opens a PC. */
function expectYourPcs(pcs: number): void {
  expect(shown()).toMatchObject({ scoped: false, state: { kind: "list" } });
  const { state } = shown();
  expect(state.kind === "list" && state.devices.length).toBe(pcs);
  expect(tab.loading).toBeNull();
  const { visited, command, launchedPc, resume } = shellRoute();
  expect({ visited, command, launchedPc, resume }).toEqual({ visited: true, command: undefined, launchedPc: undefined, resume: undefined });
  expect(window.location.href).toBe(`${ORIGIN}${PC_LIST_URL}`);
}

const native = (): void => { Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true } }); };
afterEach(() => { Reflect.deleteProperty(globalThis, "Capacitor"); });

const LEAVES = [
  ["Cancel", () => { shown().onCancel(); }],
  // the phone app asks the page before its Back leaves it (MainActivity.java pageBack)
  ["Android's Back", () => { expect(window.dispatchEvent(new Event(APP_BACK_EVENT, { cancelable: true }))).toBe(false); }],
] as const;

describe.each(LEAVES)("%s while the app's launch connects", (_way, leave) => {
  it("shows Your PCs in the page that is up, and waits for no page to load", async () => {
    native();
    const a = await savedPc("pc-a"), b = await savedPc("pc-b");
    tab = browserTab(ORIGIN + pageOf(a));
    const signal = Promise.withResolvers<AbortSignal>();
    void start([a, b], ORIGIN + pageOf(a), { open: (_offer, options) => { signal.resolve(options!.signal!); return new Promise(() => {}); } });
    const attempt = await signal.promise;
    leave();
    expect(attempt.aborted).toBe(true);
    await turns(TURNS);
    expectYourPcs(2);
    // the PC that was given up is not behind the list, where Back would connect to it again
    expect(tab.addresses).toEqual([PC_LIST_URL]);
  });

  it("ends the pause before the next try of a PC that is not ready", async () => {
    native();
    jest.useFakeTimers();
    const a = await savedPc("pc-a");
    tab = browserTab(ORIGIN + pageOf(a));
    const launch = start([a], ORIGIN + pageOf(a), { open: async () => { throw new MuxProtocolError("account_unreachable", "not now"); } });
    while (!(cancellable() && shown().state.kind === "connecting" && (shown().state as { waiting?: true }).waiting)) await Promise.resolve();
    leave();
    await turns(TURNS);
    jest.advanceTimersByTime(60_000);
    await turns(TURNS);
    expect(launch.opened).toEqual([a.server_id]);
    expectYourPcs(1);
  });

  // every place the press can fall in: the launch's steps are promises, so after each turn of them is each place
  it("wins at every step of a launch whose PC turns out off, on its way to the next PC too", async () => {
    let pressed = 0, whileLeaving = 0;
    for (let at = 0; at < TURNS; at++) {
      dropKeptPcFacts();
      rendered = [];
      native();
      const a = await savedPc("pc-a"), b = await savedPc("pc-b");
      tab = browserTab(ORIGIN + pageOf(a));
      const launch = start([a, b], ORIGIN + pageOf(a));
      await turns(at);
      if (cancellable()) {
        pressed++;
        if (tab.loading !== null) whileLeaving++;
        const opens = launch.opened.length;
        leave();
        await turns(TURNS);
        expect(launch.opened).toHaveLength(opens);
        expectYourPcs(2);
        expect(tab.addresses).toEqual([PC_LIST_URL]);
      }
      await turns(TURNS);
      tab.page.dispose();
    }
    expect(pressed).toBeGreaterThan(5);
    expect(whileLeaving).toBeGreaterThan(5);
  });

  it("wins at every step of a front page that found a PC to open", async () => {
    let pressed = 0, whileLeaving = 0;
    for (let at = 0; at < TURNS; at++) {
      dropKeptPcFacts();
      rendered = [];
      const a = await savedPc("pc-a"), b = await savedPc("pc-b");
      tab = browserTab(`${ORIGIN}/`);
      setShellRoute({ tried: [a.server_id] });
      await issueLaunch(tab.page.accountStore, { resume: true });
      const launch = start([a, b], `${ORIGIN}/`);
      await turns(at);
      if (cancellable()) {
        pressed++;
        if (tab.loading !== null) whileLeaving++;
        leave();
        await turns(TURNS);
        expect(launch.opened).toEqual([]);
        expectYourPcs(2);
      }
      await turns(TURNS);
      tab.page.dispose();
    }
    expect(pressed).toBeGreaterThan(5);
    expect(whileLeaving).toBeGreaterThan(5);
  });
});

describe("after a Cancel", () => {
  it("a page load the browser does not stop launches nothing: it draws Your PCs too", async () => {
    native();
    const a = await savedPc("pc-a"), b = await savedPc("pc-b");
    tab = browserTab(ORIGIN + pageOf(a));
    const launch = start([a, b], ORIGIN + pageOf(a));
    await launch.mounted;
    expect(tab.loading).toBe(`${ORIGIN}/`);
    const carried = structuredClone(tab.state), left = tab.loading!, accountStore = tab.page.accountStore;
    shown().onCancel();
    await turns(TURNS);
    tab.page.dispose();
    tab = browserTab(left);
    window.history.replaceState(carried, "");
    const next = start([a, b], left, { accountStore });
    await next.mounted;
    await turns(TURNS);
    expect(next.opened).toEqual([]);
    expectYourPcs(2);
  });

  it("an answer or a failure of the given up PC changes nothing on Your PCs, nor in the look for another PC", async () => {
    for (const end of ["opens", "fails"] as const) {
      native();
      const a = await savedPc("pc-a"), b = await savedPc("pc-b");
      tab = browserTab(ORIGIN + pageOf(a));
      const late = Promise.withResolvers<RelayTransport>(), asked = Promise.withResolvers<void>(), check = Promise.withResolvers<void>();
      let closed = 0;
      const launch = start([a, b], ORIGIN + pageOf(a), {
        open: () => { asked.resolve(); return late.promise; },
        checkPc: async () => { await check.promise; return { kind: "answered", route: "relay", relay: RELAY, rttMs: 20 }; },
      });
      await asked.promise;
      shown().onCancel();
      await turns(TURNS);
      shown().onCheckPc!(b.server_id, true);
      await turns(TURNS);
      expect(shown().state).toMatchObject({ kind: "connecting", name: "pc-b" });
      const draws = rendered.length;
      if (end === "opens") late.resolve({ close: () => { closed++; } } as unknown as RelayTransport);
      else late.reject(new RelayPcOfflineError());
      await turns(TURNS);
      expect({ draws: rendered.length, closed, loading: tab.loading }).toEqual({ draws, closed: end === "opens" ? 1 : 0, loading: null });
      check.resolve();
      await turns(TURNS);
      expect(tab.loading).toBe(ORIGIN + pageOf(b));
      expect(launch.opened).toEqual([a.server_id]);
      tab.page.dispose();
    }
  });
});

it("a sign-in on the Your PCs a Cancel left opens a PC, as on a page of its own", async () => {
  const a = await savedPc("pc-a"), b = await savedPc("pc-b"), fake = new FakeAccountService(), realFetch = globalThis.fetch;
  fake.offerSignIns(["google"], ["google"]);
  fake.signInAs("google", "acct_1");
  tab = browserTab(ORIGIN + pageOf(a));
  Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: {
    isNativePlatform: () => true, PluginHeaders: [{ name: "OvisAuth" }],
    nativePromise: async (_plugin: string, _method: string, { url }: { url: string }) => ({ url: (await fake.fetch(url)).headers.get("location") }),
  } });
  globalThis.fetch = fake.fetch as typeof fetch;
  try {
    const asked = Promise.withResolvers<void>();
    void start([a, b], ORIGIN + pageOf(a), {
      accountService: "https://account.ovis.sh", accountFetch: fake.fetch as typeof fetch,
      open: () => { asked.resolve(); return new Promise(() => {}); },
    });
    await asked.promise;
    shown().onCancel();
    await until(() => { const { state } = shown(); return state.kind === "list" && state.account?.kind === "signed-out"; }, "Your PCs, signed out");
    expect(tab.loading).toBeNull();
    shown().onSignIn!("google");
    await until(() => tab.loading !== null, "the PC the sign-in opens");
    expect(new URL(tab.loading!).pathname).toStartWith("/s/");
  } finally { globalThis.fetch = realFetch; }
});

it("a launch that goes on from a PC that is off leaves that PC's page out of the history", async () => {
  native();
  const a = await savedPc("pc-a"), b = await savedPc("pc-b");
  tab = browserTab(ORIGIN + pageOf(a));
  await start([a, b], ORIGIN + pageOf(a)).mounted;
  expect(tab.loading).toBe(`${ORIGIN}/`);
  expect(tab.addresses).toEqual(["/"]);
});

it("leaves the app's Back alone on Your PCs", async () => {
  const a = await savedPc("pc-a");
  tab = browserTab(ORIGIN + PC_LIST_URL);
  await start([a], ORIGIN + PC_LIST_URL).mounted;
  expect(shown().state.kind).toBe("list");
  expect(window.dispatchEvent(new Event(APP_BACK_EVENT, { cancelable: true }))).toBe(true);
});
