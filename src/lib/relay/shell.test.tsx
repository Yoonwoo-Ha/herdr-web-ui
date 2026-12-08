import { sweepLocks } from "./pcSweepLocks.fixture.ts";
import { CHECK_PCS, recentStarts } from "./pcSweepBudget.ts";
import { createPcSweep } from "./pcSweep.ts";
import { seedOpenCaches } from "./openCaches.fixture.ts";
import { dropKeptPcFacts, forgetOpenFailure, keepFinding, keepOpenFailure, keptFinding, keptOpenFailure } from "./keptPcFacts.ts";
import { issueLaunch, shellRoute, setShellRoute } from "./shellRoute.ts";
import { afterEach, beforeEach, describe, expect, it, jest, setSystemTime } from "bun:test";
import { act, type ReactElement } from "react";
import { openPage } from "../page.fixture.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsProvider } from "../settings.ts";
import { RelayShellCardContent } from "../../components/RelayShellScreens.tsx";
import { KEY_APPROVAL_CAUSES } from "../../../shared/pair-fingerprint.ts";

import { exportPublicKey, generateKeyPair, openDaemonSecureChannel, type Transport as NoiseTransport } from "../../../shared/relay-e2ee.ts";
import { RelaySession } from "../../../server/relay/session.ts";
import { bounded, relayDevice, relayFixture } from "../../../server/relay/test-helpers.ts";
import { unitHerdrOnly } from "../../../scripts/test-herdr.ts";
import { encodeOffer } from "../../../shared/relay-offer.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { usePagePcWorking } from "../../components/PagePcs.tsx";
import { shellAccountActions } from "../account/hostedSignIn.ts";
import { beginSignIn } from "../account/signin.ts";
import { memoryAccountStore, newKey, type AccountStore } from "../account/store.ts";
import { getTransport, nativeTransport, setTransport } from "../transport.ts";
import type { RelayDevice, ShellDeviceStore } from "./device.ts";
import { ACCOUNT_READ_WAIT_MS, ACCOUNT_STEPS_WAIT_MS, DIRECTORY_HINT_WAIT_MS, mountRelayShell, type RelayShellMount } from "./shell.tsx";
import { pcHeld, setPcNewness } from "./newPcHere.ts";
import { openRelayTransport, RelayTransport, type RelayTransportOptions } from "./transport.ts";
import { RelayAdmissionTimeoutError, RelayPcOfflineError, RelayUnreachableError } from "./channel.ts";
import { readRemovals } from "./removedPcs.ts";
import type { offerFromCode } from "./pairCode.ts";
import { decodeFrame, FrameType, MuxProtocolError, RELAY_PROTOCOL } from "../../../shared/relay-mux.ts";
import { GLOBAL_RELAY } from "../../../shared/relay-regions.ts";
import { RelayStub } from "./relayRace.fixture.ts";
import { pcRow } from "./pcRow.ts";

const AP = "wss://relay-ap.ovis.sh";
const SERVICE = "https://account.ovis.sh";
import { prepareHandoff } from "./pairingHandoff.ts";

async function signInReturnUrl(store: AccountStore, result = "code=good-code"): Promise<string> {
  const redirectUri = "https://app.ovis.sh/";
  const started = await beginSignIn("github", { store, service: SERVICE, redirectUri });
  return `${redirectUri}#${result}&state=${new URL(started).searchParams.get("state")}`;
}

const keyFor = () => { const pair = generateKeyPair(); return { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey) }; };

async function until(holds: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) { if (holds()) return; await Promise.resolve(); }
  throw new Error(`gave up waiting for ${what}`);
}
async function settleSigned(): Promise<void> {
  for (let turn = 0; turn < 2_000; turn++) await crypto.subtle.digest("SHA-256", new Uint8Array(1));
}
let waiting: (() => void)[] = [];
/** Told by a test's device store (deviceStore) whenever it writes or removes a record. */
const stored = (): void => { for (const wake of waiting.splice(0)) wake(); };
/**
 * Settles once `holds`, looked at again at each write of the device store: for a record that work which signs writes,
 * which no count of turns bounds. The test's own timeout does, which no faked clock holds.
 */
async function untilStored(holds: () => boolean): Promise<void> {
  for (;;) {
    const next = new Promise<void>((resolve) => { waiting.push(resolve); });
    if (holds()) return;
    await next;
  }
}
const drain = async (): Promise<void> => { for (let turn = 0; turn < 500; turn++) await Promise.resolve(); };

export function createShellTestPage() {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let visibility: "visible" | "hidden" = "visible";
  const page = new EventTarget();
  // a tab past its launch: a front page stays on screen instead of opening the PC saved last (shell.tsx, launchPc)
  const sessionStore = new Map<string, string>();
  const accountStore = memoryAccountStore();
    for (const key of ["window", "document", "navigator", "localStorage", "sessionStorage", "matchMedia", "addEventListener", "removeEventListener", "dispatchEvent", "setTimeout", "clearTimeout", "setInterval", "clearInterval"]) descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const timeouts = new Set<ReturnType<typeof setTimeout>>();
    const intervals = new Set<ReturnType<typeof setInterval>>();
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const pageSetTimeout = Object.assign((...args: Parameters<typeof setTimeout>): ReturnType<typeof setTimeout> => {
      const [handler, timeout, ...rest] = args;
      let id!: ReturnType<typeof setTimeout>;
      const wrapped = typeof handler === "function" ? (...called: unknown[]) => { timeouts.delete(id); return (handler as (...a: unknown[]) => unknown)(...called); } : handler;
      id = realSetTimeout(wrapped as Parameters<typeof setTimeout>[0], timeout, ...rest);
      timeouts.add(id);
      return id;
    }, realSetTimeout) as unknown as typeof setTimeout;
    const pageClearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
      if (id !== undefined) timeouts.delete(id as ReturnType<typeof setTimeout>);
      realClearTimeout(id);
    }) as typeof clearTimeout;
    const pageSetInterval = ((...args: Parameters<typeof setInterval>): ReturnType<typeof setInterval> => {
      const id = realSetInterval(...args);
      intervals.add(id);
      return id;
    }) as typeof setInterval;
    const pageClearInterval = ((id: Parameters<typeof clearInterval>[0]) => {
      if (id !== undefined) intervals.delete(id as ReturnType<typeof setInterval>);
      realClearInterval(id);
    }) as typeof clearInterval;
    // real timers armed by this simulated tab (waitForRead, armRefresh, pcSweep) go with the page at dispose,
    // just as global listeners do, so they never fire into a later test's page or fake clock
    Object.defineProperty(globalThis, "setTimeout", { configurable: true, writable: true, value: pageSetTimeout });
    Object.defineProperty(globalThis, "clearTimeout", { configurable: true, writable: true, value: pageClearTimeout });
    Object.defineProperty(globalThis, "setInterval", { configurable: true, writable: true, value: pageSetInterval });
    Object.defineProperty(globalThis, "clearInterval", { configurable: true, writable: true, value: pageClearInterval });
    const storage = (store: Map<string, string>) => ({ getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); }, key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; }, clear: () => store.clear() });
    const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: sweepLocks(), languages: ["en"], userAgent: "Mozilla/5.0 (X11; Linux x86_64)", maxTouchPoints: 0 } });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage(new Map()) });
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage(sessionStore) });
    Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: matchMedia });
    // the page's window is its global, as in a browser: what the app listens for on globalThis (a sweep's pagehide, a
    // transport's online) goes with the page at dispose, instead of hearing a later test file's events
    const events = new EventTarget();
    for (const key of ["addEventListener", "removeEventListener", "dispatchEvent"] as const) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: events[key].bind(events) });
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      location: { href: "https://app.ovis.sh/", search: "", hash: "", origin: "https://app.ovis.sh", pathname: "/" },
      history: { state: { ovisRoute: { visited: true } }, replaceState(state: unknown) { Object.assign(this, { state }); } },
      matchMedia, innerWidth: 1440,
      addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
    } });
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      cookie: "",
      get visibilityState() { return visibility; },
      documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } },
      querySelector: () => null,
      addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), dispatchEvent: page.dispatchEvent.bind(page),
    } });
  return { page, accountStore, sessionStore, setVisibility: (next: typeof visibility) => { visibility = next; }, dispose: () => {
    for (const id of timeouts) realClearTimeout(id);
    timeouts.clear();
    for (const id of intervals) realClearInterval(id);
    intervals.clear();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  } };
}

describe("the hosted shell's front page", () => {
  let browser: ReturnType<typeof createShellTestPage>;
  let rendered: ReactElement[];
  beforeEach(() => { browser = createShellTestPage(); rendered = []; });
  afterEach(() => { jest.useRealTimers(); setTransport(nativeTransport); browser.dispose(); waiting = []; });

  const deviceStore = (devices: RelayDevice[]): ShellDeviceStore => ({
    async get(serverId) { return devices.find((device) => device.server_id === serverId); },
    async list() { return [...devices]; },
    async remove(serverId) { const at = devices.findIndex((device) => device.server_id === serverId); if (at >= 0) devices.splice(at, 1); stored(); },
    async removeRow(serverId, row) { const at = devices.findIndex((device) => device.server_id === serverId && device.device_id === row); if (at < 0) return false; devices.splice(at, 1); stored(); return true; },
    async update(serverId, change) { const next = change(devices.find((device) => device.server_id === serverId)); const at = devices.findIndex((device) => device.server_id === serverId); if (at >= 0) devices[at] = next; else devices.push(next); stored(); return next; },
  });
  let lastStore: AccountStore;
  const pending = async () => (await lastStore.get("pairing_handoffs"))?.[shellRoute().handoff ?? ""];
  const mountFor = (over: Partial<RelayShellMount>): RelayShellMount => ({
    container: {} as HTMLElement, entryUrl: "https://app.ovis.sh/", shellVersion: "0.0.0-test", label: "Test phone",
    renderApp: () => { throw new Error("the app is not expected here"); },
    createRoot: () => ({ render(element: ReactElement) { rendered.push(element); }, unmount() {} }),
    open: () => Promise.reject(new Error("no connection is expected here")),
    checkPc: async () => ({ kind: "offline", reason: "relay" }),
    reload: async () => {},
    accountStore: lastStore = over.accountStore ?? browser.accountStore, accountService: null,
    ...over,
  });
  const shellProps = (element: ReactElement): RelayShellProps => {
    let node = element;
    while (node.type !== RelayShell) node = (node.props as { children: ReactElement }).children;
    return node.props as RelayShellProps;
  };
  const last = (): RelayShellProps => shellProps(rendered.at(-1)!);
  const pcs = async (...ids: string[]): Promise<RelayDevice[]> => {
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    return ids.map((server_id) => ({ server_id, server_public_key: "k", relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" }));
  };
  // every saved PC answers its check, unless a test says which do not
  const answering = (off: readonly string[] = []): RelayShellMount["checkPc"] => async (device) => off.includes(device.server_id) ? { kind: "offline", reason: "pc" } : { kind: "answered", route: "relay", relay: AP, rttMs: 20 };
  // an account PC this device has no pairing for, by default one it may open by itself: confirmed, past its new window
  const accountRow = (over: Record<string, unknown> = {}) => {
    const pair = generateKeyPair();
    return { server_id: deriveServerId(pair.publicKey), label: "Desk", added_at: new Date(Date.now() - 2 * 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(),
      public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP, new_until: null, ...over };
  };
  // signed in, with this sign-in's key registered: the account's PCs that trust its device list take this device by it
  const registeredSignIn = async () => {
    const accountStore = memoryAccountStore();
    await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000, sign_in_id: "launch-test" });
    await accountStore.set("signin_key", { account: "acct-test", sign_in_id: "launch-test", no: 1, key: await newKey() });
    return { accountStore, accountService: SERVICE, accountProviders: ["github" as const] };
  };
  const directoryOf = (rows: readonly unknown[]): NonNullable<RelayShellMount["accountFetch"]> => async (input) =>
    new URL(String(input)).pathname === "/v1/pcs" ? Response.json({ pcs: rows }) : new Response(null, { status: 404 });
  const account = () => { const { state } = last(); if ((state.kind !== "list" && state.kind !== "empty") || state.account?.kind !== "signed-in") throw new Error(`not the signed-in front page: ${state.kind}`); return state.account; };

  it("starts a fresh typed challenge after wrong digits and ignores repeated pending submissions", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP };
    const challenges: RelayTransportOptions[] = [];
    setShellRoute({ handoff: await prepareHandoff(browser.accountStore, offer, { typed: true }) });
    await mountRelayShell(mountFor({
      entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]),
      open: async (_offer, options = {}) => {
        challenges.push(options);
        await options.compare?.(challenges.length === 1 ? "123456" : "654321");
        throw new MuxProtocolError("auth_failed", "fixture declined");
      },
    }));
    last().onPair();
    await until(() => last().state.kind === "compare", "first challenge");
    last().onPair();
    await drain();
    expect(challenges).toHaveLength(1);
    last().onMatch("000000");
    expect(challenges[0]?.signal?.aborted).toBe(true);
    last().onRetry();
    await until(() => challenges.length === 2 && last().state.kind === "compare", "fresh challenge");
    expect(last().state).toMatchObject({ kind: "compare", typed: true, confirmed: false });
    expect(JSON.stringify(last().state)).not.toContain("654321");
    expect([...browser.sessionStore.values()].join()).not.toMatch(/123456|654321|000000/);
    last().onMatch("123456");
    expect(challenges[1]?.signal?.aborted).toBe(true);
  });

  it("suppresses a cancelled failure even when its saved-key lookup finishes late", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP };
    const held = Promise.withResolvers<RelayDevice | undefined>();
    const store = deviceStore([]);
    let reading = false;
    store.get = () => { reading = true; return held.promise; };
    await mountRelayShell(mountFor({
      entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store, navigate() {},
      open: async () => { throw new MuxProtocolError("auth_revoked", "fixture revoked"); },
    }));
    last().onPair();
    await until(() => reading, "revocation lookup");
    last().onCancel();
    const count = rendered.length;
    held.resolve(undefined);
    await drain();
    expect(rendered).toHaveLength(count);
  });

  it("enters the PC as soon as a fresh code pairing is admitted, with no Ready screen", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP, code: "123456" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    const opened = new Admitted(offer);
    let apps = 0;
    await mountRelayShell(mountFor({
      entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), shellVersion: "1.0.0",
      open: async () => opened,
      renderApp: () => { apps++; return { render() {}, unmount() {} }; },
      pendingPush: { get: async () => undefined, clear: async () => {} },
    }));
    expect(last().state.kind).toBe("confirm");
    last().onPair();
    await until(() => apps === 1, "the app");
    await drain();
    expect(apps).toBe(1);
    expect(rendered.map((element) => shellProps(element).state.kind)).not.toContain("ready");
    opened.close();
  });

  it.each([
    ["signed in, inside its window on this device's clock", 3_600_000, "signed-in", true],
    ["signed in, past its window on this device's clock (a clock running fast): only the account ends it", -60_000, "signed-in", true],
    ["with no account service, inside its window", 3_600_000, "none", true],
    ["with no account service, past its window: nothing could answer, so its time ends it", -60_000, "none", false],
    ["signed out, past its window: nothing could answer, so its time ends it", -60_000, "signed-out", false],
  ] as const)("#16, C3 pin 1: a PC kept in this browser as new in the account opens with its sessions held from any selection made without a tap (%s)", async (_case, newFor, here, held) => {
    const { server_id, server_public_key } = keyFor();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id, server_public_key, relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    let apps = 0;
    setPcNewness(null);
    // the window the launch's join kept for it (shell.tsx keepNewPc)
    localStorage.setItem(`ovis-new-pc:${server_id}`, `${Date.now() + newFor}:before-you`);
    // signed in, the account's PCs cannot be read (the kept window is all there is); signed out, the service answers
    // there is no sign-in
    let reads = 0;
    const account = here === "signed-in" ? { ...await registeredSignIn(), accountFetch: async (input: RequestInfo | URL) => { if (new URL(String(input)).pathname === "/v1/pcs") reads++; return new Response(null, { status: 503 }); } }
      : here === "signed-out" ? { accountStore: memoryAccountStore(), accountService: SERVICE, accountProviders: ["github" as const] } : {};
    try {
      await mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([saved]), shellVersion: "1.0.0",
        open: async (offer) => new Admitted(offer),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; },
        pendingPush: { get: async () => undefined, clear: async () => {} },
        ...account,
      }));
      await until(() => apps === 1, "the app");
      // signed in, the read of the account's PCs the held PC asks for has failed before the hold is judged
      if (here === "signed-in") for (let round = 0; round < 50 && reads === 0; round++) await settleSigned();
      for (let round = 0; round < 50 && pcHeld() !== held; round++) await settleSigned();
      expect(here !== "signed-in" || reads > 0).toBe(true);
      expect(pcHeld()).toBe(held);
    } finally { setPcNewness(null); }
  });

  it("#16, C3 pin 1: a window kept in this browser is released by a read of the account's PCs that no longer lists the PC as new, and by nothing else", async () => {
    const { server_id, server_public_key } = keyFor();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id, server_public_key, relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    let apps = 0;
    const directory = Promise.withResolvers<Response>();
    setPcNewness(null);
    localStorage.setItem(`ovis-new-pc:${server_id}`, String(Date.now() + 3_600_000));
    try {
      await mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([saved]), shellVersion: "1.0.0",
        open: async (offer) => new Admitted(offer),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; },
        pendingPush: { get: async () => undefined, clear: async () => {} },
        ...await registeredSignIn(),
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs" ? directory.promise : new Response(null, { status: 404 }),
      }));
      await until(() => apps === 1, "the app");
      expect(pcHeld()).toBe(true);
      directory.resolve(Response.json({ pcs: [{ server_id, label: "Mac", added_at: new Date(Date.now() - 2 * 864e5).toISOString(), last_seen_at: new Date().toISOString(), public_key: null, relay: null, new_until: null, admitted_at: new Date(Date.now() - 2 * 864e5).toISOString() }] }));
      for (let round = 0; round < 50 && pcHeld(); round++) await settleSigned();
      expect(pcHeld()).toBe(false);
      expect((await lastStore.get("new_windows"))?.[server_id]).toBeUndefined();
    } finally { setPcNewness(null); }
  });

  it.each([
    ["inside its 24 hours", 3_600_000, true],
    ["past its 24 hours (the account sends no window for it any more)", null, false],
    ["the account still lists as new while this device's clock is past its window (a clock running fast)", -60_000, true],
  ] as const)("#16, C3 pin 1: an approved device signed in again opens a PC %s with its sessions held until the account's PCs are read, then as they say: %p", async (_case, newFor, held) => {
    const { server_id, server_public_key } = keyFor();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id, server_public_key, relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    let apps = 0;
    const directory = Promise.withResolvers<Response>();
    setPcNewness(null);
    // no window kept in this browser: the launch of its new sign-in opened the PC before the account's PCs were read
    localStorage.removeItem(`ovis-new-pc:${server_id}`);
    try {
      await mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([saved]), shellVersion: "1.0.0",
        open: async (offer) => new Admitted(offer),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; },
        pendingPush: { get: async () => undefined, clear: async () => {} },
        ...await registeredSignIn(),
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs" ? directory.promise : new Response(null, { status: 404 }),
      }));
      await until(() => apps === 1, "the app");
      expect(pcHeld()).toBe(true);
      directory.resolve(Response.json({ pcs: [{ server_id, label: "Mac", added_at: new Date(Date.now() - 3_600_000).toISOString(), last_seen_at: new Date().toISOString(), public_key: null, relay: null, new_until: newFor === null ? null : new Date(Date.now() + newFor).toISOString(), admitted_at: new Date(Date.now() - 3_600_000).toISOString() }] }));
      for (let round = 0; round < 50 && pcHeld() !== held; round++) await settleSigned();
      expect(pcHeld()).toBe(held);
    } finally { setPcNewness(null); }
  });

  it("#29: clearing every cache keeps a PC added before this device joined held on the next load", async () => {
    const { server_id, server_public_key } = keyFor();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id, server_public_key, relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    let apps = 0;
    const app = { open: async (offer: Parameters<NonNullable<RelayShellMount["open"]>>[0]) => new Admitted(offer), renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} } };
    const signed = await registeredSignIn();
    const written = Promise.withResolvers<void>();
    const store: AccountStore = { ...signed.accountStore, async update(name, change) {
      await signed.accountStore.update(name, change);
      if (name === "new_windows" && (await signed.accountStore.get("new_windows"))?.[server_id] !== undefined) written.resolve();
    } };
    setPcNewness(null);
    localStorage.removeItem(`ovis-new-pc:${server_id}`);
    try {
      await mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([saved]), shellVersion: "1.0.0", ...app,
        ...signed, accountStore: store,
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs"
          ? Response.json({ pcs: [{ server_id, label: "Mac", added_at: new Date(Date.now() - 3_600_000).toISOString(), last_seen_at: new Date().toISOString(), public_key: null, relay: null, new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date(Date.now() - 3_600_000).toISOString(), admitted_before_you: true }] })
          : new Response(null, { status: 404 }),
      }));
      await until(() => apps === 1, "the app");
      // the account's PCs were read once the window is kept here
      await written.promise;
      expect((await signed.accountStore.get("new_windows"))?.[server_id]).toBeGreaterThan(Date.now());
      expect(pcHeld()).toBe(true);
      localStorage.clear(); sessionStorage.clear();
      setPcNewness(null);
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([saved]), accountStore: signed.accountStore, shellVersion: "1.0.0", ...app }));
      await until(() => apps === 2, "the app again");
      expect(pcHeld()).toBe(true);
    } finally { setPcNewness(null); }
  }, 5000);

  it("#16, C3 pin 1: a PC page whose read of the account's PCs fails keeps its sessions held (fail closed) until a read answers", async () => {
    const { server_id, server_public_key } = keyFor();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id, server_public_key, relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    let apps = 0, reads = 0;
    setPcNewness(null);
    localStorage.removeItem(`ovis-new-pc:${server_id}`);
    try {
      await mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([saved]), shellVersion: "1.0.0",
        open: async (offer) => new Admitted(offer),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; },
        pendingPush: { get: async () => undefined, clear: async () => {} },
        ...await registeredSignIn(),
        accountFetch: async (input) => { if (new URL(String(input)).pathname !== "/v1/pcs") return new Response(null, { status: 404 }); reads++; return new Response(null, { status: 503 }); },
      }));
      await until(() => apps === 1, "the app");
      for (let round = 0; round < 50 && reads === 0; round++) await settleSigned();
      for (let round = 0; round < 10; round++) await settleSigned();
      expect(reads).toBeGreaterThan(0);
      expect(pcHeld()).toBe(true);
    } finally { setPcNewness(null); }
  });

  // the account service's provider list landing while a PC that turned this phone away is still being cleaned up draws
  // nothing: the app is gone, and the screen it left behind (Connecting) is not the one to bring back
  it("draws no stale screen when the provider list lands while a revoked PC's failure is still being read", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP, code: "123456" };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }
    const providers = Promise.withResolvers<Response>();
    const reading = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const devices = deviceStore([]);
    let holding = false, roots = 0, apps = 0;
    let fatal: ((error: Error) => void) | undefined;
    const opened: RelayTransport[] = [];
    await mountRelayShell(mountFor({
      store: { ...devices, async get(serverId) { if (holding) { reading.resolve(); await held.promise; } return devices.get(serverId); } },
      shellVersion: "1.0.0", navigate() {}, accountStore: memoryAccountStore(), accountService: SERVICE, accountProviders: ["github"],
      accountFetch: async (input) => new URL(String(input)).pathname === "/v1/providers" ? providers.promise : Response.json({ pcs: [] }),
      createRoot: () => { roots++; return { render(element: ReactElement) { rendered.push(element); }, unmount() {} }; },
      renderApp: () => { apps++; return { render() {}, unmount() {} }; },
      pendingPush: { get: async () => undefined, clear: async () => {} },
      open: async (_offer, options = {}) => { fatal = options.onFatal; const transport = new Admitted(offer); opened.push(transport); return transport; },
    }));
    expect(last().accountProviders).toEqual(["github"]);
    const link = new URL(encodeOffer(offer, "https://app.ovis.sh"));
    Object.assign(window.location, { href: link.href, hash: link.hash });
    window.dispatchEvent(new Event("hashchange"));
    await until(() => last().state.kind === "confirm", "the confirm");
    last().onPair();
    await until(() => apps === 1, "the app");
    holding = true;
    fatal!(new MuxProtocolError("auth_revoked", "fixture revoked"));
    await reading.promise;
    const before = { roots, drawn: rendered.length };
    providers.resolve(Response.json({ providers: ["github", "apple"], device: ["github"] }));
    await drain();
    expect({ roots, drawn: rendered.length }).toEqual(before);
    held.resolve();
    await until(() => last().state.kind === "failed", "the reason");
    expect(last().accountProviders).toEqual(["github", "apple"]);
    for (const transport of opened) transport.close();
  });

  // REGRESSION GUARD: only a consent stored one navigation earlier (the typed code's ID match, the Add-a-PC sheet)
  // skips the confirm. A link someone sends, with a code or without, never pairs by itself.
  it.each([["a code", "123456", false], ["no code", undefined, false], ["a code, signed in", "123456", true], ["no code, signed in", undefined, true]] as const)(
    "stops a link opened by navigation with %s at the confirm, and pairs only after the button", async (_what, code, signedIn) => {
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", ...(code === undefined ? {} : { code }) };
      const accountStore = memoryAccountStore();
      if (signedIn) await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      let attempts = 0;
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        ...(signedIn ? { accountStore, accountService: SERVICE, accountProviders: ["github"] as const, accountFetch: async () => Response.json({ pcs: [] }) } : {}),
        open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await drain();
      expect(attempts).toBe(0);
      expect(last().state).toEqual({ kind: "confirm", offer, ...(signedIn ? { account: "unlisted" } : {}) });
      last().onPair();
      await until(() => attempts === 1, "the pairing");
    });

  // the confirm is the consent: what it said is what the pairing does to the account, whatever changed since it was drawn
  it("asks again, and pairs nothing, when a Pair press finds a sign-in stored after the confirm was drawn", async () => {
    browser.setVisibility("hidden");
    const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
    const accountStore = memoryAccountStore();
    const prepared: RelayTransportOptions[] = [];
    await mountRelayShell(mountFor({
      entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
      accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
      open: async (_offer, options = {}) => { prepared.push(options); throw new MuxProtocolError("auth_failed", "fixture declined"); },
    }));
    await until(() => last().state.kind === "confirm" && !("account" in last().state), "the signed-out confirm");
    await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    await drain();
    expect(last().state).toEqual({ kind: "confirm", offer });
    last().onPair();
    expect(last().state).toEqual({ kind: "confirm", offer, account: "checking", pressed: "own" });
    last().onPair();
    await until(() => last().state.kind === "confirm" && (last().state as { account?: string }).account === "unlisted", "the confirm asked again");
    await drain();
    expect(prepared).toHaveLength(0);
    last().onPair();
    await until(() => prepared.length === 1, "the pairing");
    expect(prepared[0]?.accountKey).toBeDefined();
  });

  it("asks again when the PC left the account's directory since the confirm said it was listed", async () => {
    browser.setVisibility("hidden");
    const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
    const accountStore = memoryAccountStore();
    await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    let pcs: unknown[] = [{ server_id: offer.server_id, label: "Desk PC", added_at: new Date().toISOString(), last_seen_at: null, public_key: null, relay: AP }];
    let attempts = 0;
    await mountRelayShell(mountFor({
      entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
      accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs }),
      open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "fixture declined"); },
    }));
    const variant = () => { const { state } = last(); return state.kind === "confirm" ? state.account : state.kind; };
    await until(() => variant() === "listed", "the listed confirm");
    pcs = [];
    last().onPair();
    await until(() => variant() === "unlisted", "the confirm asked again");
    await drain();
    expect(attempts).toBe(0);
    last().onPair();
    await until(() => attempts === 1, "the pairing");
  });

  it("lets nothing be confirmed on a link pasted while a sign-in's return is still finishing, then asks as the signed-in device", async () => {
    browser.setVisibility("hidden");
    const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
    const accountStore = memoryAccountStore();
    const entryUrl = await signInReturnUrl(accountStore);
    const token = Promise.withResolvers<Response>();
    let exchanging = false, attempts = 0;
    const mounted = mountRelayShell(mountFor({
      entryUrl, store: deviceStore([]), navigate() {},
      accountStore, accountService: SERVICE, accountProviders: ["github"],
      accountFetch: async (input) => {
        if (new URL(String(input)).pathname === "/v1/pcs") return Response.json({ pcs: [] });
        if (new URL(String(input)).pathname === "/v1/providers") return new Response(null, { status: 404 });
        exchanging = true; return token.promise;
      },
      open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "fixture declined"); },
    }));
    await until(() => exchanging, "the token exchange");
    const link = new URL(encodeOffer(offer, "https://app.ovis.sh"));
    Object.assign(window.location, { href: link.href, hash: link.hash });
    window.dispatchEvent(new Event("hashchange"));
    await drain();
    expect(last().state).toEqual({ kind: "confirm", offer, account: "checking" });
    last().onPair();
    await drain();
    expect(attempts).toBe(0);
    token.resolve(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, account: "acct-test", provider: "github" }));
    await until(() => { const { state } = last(); return state.kind === "confirm" && state.account === "unlisted"; }, "the signed-in confirm");
    expect(attempts).toBe(0);
    await mounted;
  });

  it("pairs with a key of the device's own, and adds nothing to an account, when the confirm said so and a sign-in lands after the press", async () => {
    browser.setVisibility("hidden");
    const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
    const accountStore = memoryAccountStore();
    const session = { service: SERVICE, account: "acct-test", provider: "github" as const, access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 };
    const devices: RelayDevice[] = [];
    const store = deviceStore(devices);
    const prepared: RelayTransportOptions[] = [];
    let accountRequests = 0, apps = 0;
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
      override async fetch(): Promise<Response> { accountRequests++; return Response.json({}); }
    }
    const opened = new Admitted(offer);
    await mountRelayShell(mountFor({
      entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store, navigate() {}, shellVersion: "1.0.0",
      createRoot: () => ({ render(element: ReactElement) { rendered.push(element); if (shellProps(element).state.kind === "connecting") void accountStore.set("session", session); }, unmount() {} }),
      accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => { accountRequests++; return Response.json({ pcs: [] }); },
      renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
      open: async (_offer, options = {}) => {
        prepared.push(options);
        devices.push({ ...offer, device_id: "12".repeat(8), private_key: {} as CryptoKey, public_spki: "device-key", label: "Test phone" });
        return opened;
      },
    }));
    await until(() => last().state.kind === "confirm" && !("account" in last().state), "the signed-out confirm");
    last().onPair();
    await until(() => apps === 1, "the app");
    await drain();
    expect(await accountStore.get("session")).toEqual(session);
    expect(prepared).toHaveLength(1);
    expect(prepared[0]?.accountKey).toBeUndefined();
    expect(accountRequests).toBe(0);
    expect((shellRoute().subject !== undefined)).toBe(false);
    opened.close();
  });

  it("keeps a pairing confirmed with a key of the device's own out of an account signed in meanwhile when the page reloads for a newer shell", async () => {
    browser.setVisibility("hidden");
    (window as unknown as { sessionStorage: Storage }).sessionStorage = sessionStorage;
    const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
    const accountStore = memoryAccountStore();
    const session = { service: SERVICE, account: "acct-test", provider: "github" as const, access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 };
    const devices: RelayDevice[] = [];
    const store = deviceStore(devices);
    const prepared: RelayTransportOptions[] = [];
    const transports: RelayTransport[] = [];
    let accountRequests = 0, apps = 0, reloads = 0;
    class Newer extends RelayTransport {
      override get server() { return { version: "1.1.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
      override async renew() {}
      override async fetch(): Promise<Response> { accountRequests++; return Response.json({}); }
    }
    const page = (entryUrl: string, over: Partial<RelayShellMount> = {}) => mountRelayShell(mountFor({
      entryUrl, store, navigate() {}, shellVersion: "1.0.0", reload: async () => { reloads++; },
      accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => { accountRequests++; return Response.json({ pcs: [] }); },
      renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
      open: async (_offer, options = {}) => {
        prepared.push(options);
        if (devices.length === 0) await options.store!.update(offer.server_id, () => ({ ...offer, device_id: "12".repeat(8), private_key: {} as CryptoKey, public_spki: "device-key", label: "Test phone" }));
        const opened = new Newer(offer); transports.push(opened); return opened;
      },
      ...over,
    }));
    await page(encodeOffer(offer, "https://app.ovis.sh"), {
      createRoot: () => ({ render(element: ReactElement) { rendered.push(element); if (shellProps(element).state.kind === "connecting") void accountStore.set("session", session); }, unmount() {} }),
    });
    await until(() => last().state.kind === "confirm" && !("account" in last().state), "the signed-out confirm");
    last().onPair();
    await until(() => reloads === 1, "the reload for the newer shell");
    expect(apps).toBe(0);
    expect(await accountStore.get("session")).toEqual(session);
    await page(`https://app.ovis.sh/s/${offer.server_id}/`);
    await until(() => apps === 1, "the app");
    await drain();
    expect(reloads).toBe(1);
    expect(prepared).toHaveLength(2);
    expect(prepared[0]?.accountKey).toBeUndefined();
    expect(prepared[1]?.accountKey).toBeUndefined();
    expect(accountRequests).toBe(0);
    await page(`https://app.ovis.sh/s/${offer.server_id}/`);
    await until(() => apps === 2, "the app, on a later load");
    expect(prepared[2]?.accountKey).toBeDefined();
    for (const transport of transports) transport.close();
  });

  describe("a Pair press is held to the confirm it was made on", () => {
    const sessionOf = (who: string) => ({ service: SERVICE, account: `acct-${who}`, provider: "github" as const, access_token: who, refresh_token: `refresh-${who}`, expires_at: Date.now() + 3_600_000, sign_in_id: `sign-in-${who}` });
    const bearerOf = (input: Request | string | URL, init?: RequestInit): string => new Headers(input instanceof Request ? input.headers : init?.headers).get("authorization") ?? "";
    const variant = () => { const { state } = last(); return state.kind === "confirm" ? state.account : state.kind; };
    const listing = (offer: { server_id: string }) => [{ server_id: offer.server_id, label: "Desk PC", added_at: new Date().toISOString(), last_seen_at: null, public_key: null, relay: AP }];

    it("pairs nothing when Not now is pressed while the press reads the sign-in again", async () => {
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const held = Promise.withResolvers<Response>();
      const paths: string[] = [];
      let reads = 0, attempts = 0;
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate: (path) => { paths.push(path); },
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => ++reads === 1 ? Response.json({ pcs: [] }) : held.promise,
        open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      await until(() => reads === 2, "the press's read");
      expect(variant()).toBe("checking");
      last().onCancel();
      expect(paths).toEqual(["/"]);
      held.resolve(Response.json({ pcs: [] }));
      await drain();
      expect(attempts).toBe(0);
      expect(rendered.map((element) => shellProps(element).state.kind)).not.toContain("connecting");
    });

    it("asks again when another tab signed in as another account since the confirm was drawn, though neither lists the PC", async () => {
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const read: string[] = [];
      const prepared: RelayTransportOptions[] = [];
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async (input, init) => { read.push(bearerOf(input, init)); return Response.json({ pcs: [] }); },
        open: async (_offer, options = {}) => { prepared.push(options); throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await until(() => variant() === "unlisted", "the confirm for the first account");
      await accountStore.set("session", sessionOf("b"));
      last().onPair();
      await until(() => read.includes("Bearer b") && variant() === "unlisted", "the confirm asked again for the second account");
      await drain();
      expect(prepared).toHaveLength(0);
      last().onPair();
      await until(() => prepared.length === 1, "the pairing");
      expect(prepared[0]?.accountKey).toBeDefined();
    });

    it("reads the directory of a sign-in that took the place of the one a press was reading, and asks again", async () => {
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const held = Promise.withResolvers<Response>();
      const read: string[] = [];
      let attempts = 0;
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input, init) => { const bearer = bearerOf(input, init); read.push(bearer); return bearer === "Bearer b" ? Response.json({ pcs: listing(offer) }) : read.length === 1 ? Response.json({ pcs: [] }) : held.promise; },
        open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await until(() => variant() === "unlisted", "the confirm for the first account");
      last().onPair();
      await until(() => read.length === 2, "the press's read");
      await accountStore.set("session", sessionOf("b"));
      held.resolve(Response.json({ pcs: [] }));
      await until(() => variant() === "listed", "the confirm for the second account");
      expect(read).toEqual(["Bearer a", "Bearer a", "Bearer b"]);
      await drain();
      expect(attempts).toBe(0);
    });

    it("pairs nothing, and asks again, when the sign-in changes between the press's read and the pairing", async () => {
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      let attempts = 0, switched = false;
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        createRoot: () => ({ render(element: ReactElement) { rendered.push(element); if (!switched && shellProps(element).state.kind === "connecting") { switched = true; void accountStore.set("session", sessionOf("b")); } }, unmount() {} }),
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
        open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      await until(() => switched && variant() === "unlisted", "the confirm asked again");
      await drain();
      expect(attempts).toBe(0);
      last().onPair();
      await until(() => attempts === 1, "the pairing, confirmed for the sign-in stored now");
    });

    it("opens a PC this page paired again with the key it holds, and no account, once the sign-in the confirm named is gone", async () => {
      browser.setVisibility("hidden");
      const { code: _code, ...pc } = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const offer = { ...pc, code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const key = await accountStore.key();
      const devices: RelayDevice[] = [];
      const prepared: RelayTransportOptions[] = [];
      const transports: RelayTransport[] = [];
      const putPcs: string[] = [];
      let apps = 0;
      class Admitted extends RelayTransport {
        override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
        override async renew() {}
        override async fetch(path: string): Promise<Response> {
          if (path === "/api/account/status") return Response.json({ account: "acct-a", unlinked: [], removals: [], enrolling: false });
          if (path === "/api/account/introduction") return Response.json({ pcs: [] });
          throw new TypeError(`Unexpected PC request: ${path}`);
        }
      }
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore(devices), navigate() {}, shellVersion: "1.0.0",
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input, init) => { if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "PUT") putPcs.push(bearerOf(input, init)); return Response.json({ pcs: [] }); },
        renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
        open: async (_offer, options = {}) => {
          prepared.push(options);
          if (devices.length === 0) devices.push({ ...pc, device_id: "12".repeat(8), private_key: key.private_key, public_spki: key.public_spki, label: "Test phone" });
          const opened = new Admitted(pc); transports.push(opened); return opened;
        },
      }));
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      await until(() => (devices[0] as { account_enrollment?: { state: string } } | undefined)?.account_enrollment?.state === "complete", "the enrollment");
      expect(apps).toBe(1);
      const listed = putPcs.length;
      await accountStore.set("session", sessionOf("b"));
      prepared.find((options) => options.onFatal)!.onFatal!(new Error("the session ended"));
      await until(() => last().state.kind === "failed", "the reason");
      last().onRetry();
      await until(() => apps === 2, "the PC, opened again");
      await drain();
      expect(prepared.at(-1)?.accountKey).toBeUndefined();
      expect(putPcs).toHaveLength(listed);
      expect(putPcs).not.toContain("Bearer b");
      for (const transport of transports) transport.close();
    });

    it("stops saying checking, and still pairs, when the account service never answers", async () => {
      jest.useFakeTimers();
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const prepared: RelayTransportOptions[] = [];
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: () => new Promise<Response>(() => {}),
        open: async (_offer, options = {}) => { prepared.push(options); throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await drain();
      expect(variant()).toBe("checking");
      jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
      await until(() => variant() === "unlisted", "the confirm without the directory");
      last().onPair();
      await drain();
      expect(variant()).toBe("checking");
      expect(prepared).toHaveLength(0);
      jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
      await until(() => prepared.length === 1, "the pairing");
      expect(prepared[0]?.accountKey).toBeDefined();
    });

    /**
     * The new row has no account (server/devices.ts, enrollRelay), so the status lists it as unlinked until its
     * `link` (accountRows), and the link ends the row's other sessions, the app's among them (linkAccountKey,
     * onLinked: `auth_changed`).
     */
    const accountPc = (account: string, deviceId: string, linked: () => void) => {
      let member = false;
      return (path: string): Response | undefined => {
        if (path === "/api/account/status") return Response.json({ account, unlinked: member ? [] : [deviceId], removals: [], adds: [], blocked: [], enrolling: false });
        if (path === "/api/account/link") { member = true; linked(); return Response.json({}); }
        if (path === "/api/account/introduction") return Response.json({ pcs: [] }, { status: 404 });
        return undefined;
      };
    };
    const pathOf = (input: RequestInfo | URL): string => typeof input === "string" ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname;

    it("links and signs a fresh account pairing in again before the app opens, so nothing ends a terminal after it", async () => {
      browser.setVisibility("hidden");
      const { code: _code, ...pc } = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const offer = { ...pc, code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const key = await accountStore.key();
      const deviceId = "12".repeat(8);
      const devices: RelayDevice[] = [{ ...pc, device_id: null, private_key: key.private_key, public_spki: "own-key", label: "Test phone" }];
      const renewedAt: number[] = [], linkedAt: number[] = [];
      const transports: RelayTransport[] = [];
      let apps = 0;
      const answer = accountPc("acct-a", deviceId, () => { linkedAt.push(apps); });
      class Admitted extends RelayTransport {
        override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
        override async renew() { renewedAt.push(apps); }
        override async fetch(input: RequestInfo | URL): Promise<Response> {
          const response = answer(pathOf(input));
          if (response === undefined) throw new TypeError(`Unexpected PC request: ${pathOf(input)}`);
          return response;
        }
      }
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore(devices), navigate() {}, shellVersion: "1.0.0",
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
        open: async () => {
          devices[0] = { ...devices[0]!, device_id: deviceId, public_spki: key.public_spki };
          const opened = new Admitted(pc); transports.push(opened); return opened;
        },
      }));
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      await untilStored(() => (devices[0] as { account_enrollment?: { state: string } }).account_enrollment?.state === "complete");
      expect(apps).toBe(1);
      expect(linkedAt).toEqual([0]);
      expect(renewedAt).toEqual([0]);
      expect(rendered.map((element) => shellProps(element).state.kind)).not.toContain("ready");
      for (const transport of transports) transport.close();
    });

    it.each([["opens the PC anyway when the account's steps before it do not finish in time", false], ["opens nothing once Cancel is pressed while the account's steps run", true]] as const)("%s", async (_what, cancelled) => {
      jest.useFakeTimers();
      browser.setVisibility("hidden");
      const { code: _code, ...pc } = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const offer = { ...pc, code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const key = await accountStore.key();
      const devices: RelayDevice[] = [{ ...pc, device_id: null, private_key: key.private_key, public_spki: "own-key", label: "Test phone" }];
      const transports: RelayTransport[] = [];
      let apps = 0, asked = 0;
      class Admitted extends RelayTransport {
        override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
        override async renew() {}
        override fetch(): Promise<Response> { asked++; return new Promise<Response>(() => {}); }
      }
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore(devices), navigate() {}, shellVersion: "1.0.0",
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
        open: async () => {
          devices[0] = { ...devices[0]!, device_id: "12".repeat(8), public_spki: key.public_spki };
          const opened = new Admitted(pc); transports.push(opened); return opened;
        },
      }));
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      await until(() => asked === 1, "the account's status, asked of the PC");
      await drain();
      expect(apps).toBe(0);
      expect(last().state.kind).toBe("connecting");
      if (cancelled) last().onCancel();
      jest.advanceTimersByTime(ACCOUNT_STEPS_WAIT_MS);
      await drain();
      expect(apps).toBe(cancelled ? 0 : 1);
      for (const transport of transports) transport.close();
    });

    for (const then of ["another", "the same", "no"] as const) {
      it(`${then === "the same" ? "goes on adding the PC to the account its confirm named" : "adds the PC to no account"} when the page reloads for a newer shell with ${then} sign-in stored by then`, async () => {
        browser.setVisibility("hidden");
        (window as unknown as { sessionStorage: Storage }).sessionStorage = sessionStorage;
        const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
        const accountStore = memoryAccountStore();
        await accountStore.set("session", sessionOf("a"));
        const devices: RelayDevice[] = [];
        const store = deviceStore(devices);
        const prepared: RelayTransportOptions[] = [];
        const transports: RelayTransport[] = [];
        const written: string[] = [];
        let asked = 0, apps = 0, reloads = 0;
        class Newer extends RelayTransport {
          override get server() { return { version: "1.1.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
          override async renew() {}
          override async fetch(): Promise<Response> { asked++; return Response.json({}); }
        }
        const page = (entryUrl: string) => mountRelayShell(mountFor({
          entryUrl, store, navigate() {}, shellVersion: "1.0.0",
          reload: async () => { reloads++; if (then === "another") await accountStore.set("session", sessionOf("b")); else if (then === "no") await accountStore.set("session", undefined); },
          accountStore, accountService: SERVICE, accountProviders: ["github"],
          accountFetch: async (input, init) => {
            const method = input instanceof Request ? input.method : init?.method ?? "GET";
            if (method !== "GET") written.push(`${bearerOf(input, init)} ${method} ${new URL(String(input instanceof Request ? input.url : input)).pathname}`);
            return Response.json({ pcs: [] });
          },
          renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
          open: async (_offer, options = {}) => {
            prepared.push(options);
            if (devices.length === 0) await options.store!.update(offer.server_id, () => ({ ...offer, device_id: "12".repeat(8), private_key: {} as CryptoKey, public_spki: "device-key", label: "Test phone" }));
            const opened = new Newer(offer); transports.push(opened); return opened;
          },
        }));
        await page(encodeOffer(offer, "https://app.ovis.sh"));
        await until(() => variant() === "unlisted", "the confirm, drawn for the first sign-in");
        last().onPair();
        await until(() => reloads === 1, "the reload for the newer shell");
        expect(apps).toBe(0);
        expect(prepared[0]?.accountKey).toBeDefined();
        // what crosses the reload names the sign-in, and holds none of its tokens
        expect(JSON.stringify((await store.get(offer.server_id))?.pending_consent)).toContain("sign-in-a");
        expect(JSON.stringify((await store.get(offer.server_id))?.pending_consent)).not.toMatch(/refresh-a|access_token|refresh_token/);
        const before = { written: written.length, asked };
        await page(`https://app.ovis.sh/s/${offer.server_id}/`);
        await until(() => apps === 1, "the app");
        await settleSigned();
        expect(prepared).toHaveLength(2);
        if (then === "the same") {
          expect(prepared[1]?.accountKey).toBeDefined();
          expect(asked).toBeGreaterThan(before.asked);
        } else {
          // the confirm was drawn for the first sign-in: the one stored now gets nothing of this pairing
          expect(prepared[1]?.accountKey).toBeUndefined();
          expect(asked).toBe(before.asked);
          expect(written.slice(before.written)).toEqual([]);
        }
        expect((shellRoute().subject !== undefined)).toBe(false);
        for (const transport of transports) transport.close();
      });
    }

    it("a fresh destination never consumes confirmation for a different sign-in", async () => {
      const offer = { v: 1 as const, ...keyFor(), relay: AP, code: "123456" };
      const db = memoryAccountStore();
      await db.set("session", sessionOf("a"));
      const handoff = await prepareHandoff(db, offer, { confirmed: true, codeTyped: true });
      await db.set("session", sessionOf("b"));
      setShellRoute({ handoff });
      const attempts: string[] = [];
      await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), accountStore: db, accountService: SERVICE, accountFetch: directoryOf([]), store: deviceStore([]), open: async (pc) => { attempts.push(pc.server_id); throw new Error("not confirmed"); } }));
      expect(last().state.kind).toBe("confirm");
      expect(attempts).toEqual([]);
    }, 5000);

    for (const confirm of ["a sign-in", "a key of the device's own"] as const) {
      it(`adds the PC to no account after Back, another sign-in and a new visit to the saved PC (the confirm named ${confirm})`, async () => {
        browser.setVisibility("hidden");
        (window as unknown as { sessionStorage: Storage }).sessionStorage = sessionStorage;
        const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
        const accountStore = memoryAccountStore();
        if (confirm === "a sign-in") await accountStore.set("session", sessionOf("a"));
        const devices: RelayDevice[] = [];
        const store = deviceStore(devices);
        const prepared: RelayTransportOptions[] = [];
        const transports: RelayTransport[] = [];
        const written: string[] = [];
        let asked = 0, apps = 0, reloads = 0, hangs = 0;
        class Newer extends RelayTransport {
          override get server() { return { version: "1.1.0", relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
          override async renew() {}
          override async fetch(): Promise<Response> { asked++; return Response.json({}); }
        }
        const page = (entryUrl: string, hang = false) => mountRelayShell(mountFor({
          entryUrl, store, navigate() {}, shellVersion: "1.0.0", reload: async () => { reloads++; },
          accountStore, accountService: SERVICE, accountProviders: ["github"],
          accountFetch: async (input, init) => {
            const method = input instanceof Request ? input.method : init?.method ?? "GET";
            if (method !== "GET") written.push(`${bearerOf(input, init)} ${method} ${new URL(String(input instanceof Request ? input.url : input)).pathname}`);
            return Response.json({ pcs: [] });
          },
          renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
          open: async (_offer, options = {}) => {
            if (hang) { hangs++; return new Promise<RelayTransport>(() => {}); }
            prepared.push(options);
            if (devices.length === 0) await options.store!.update(offer.server_id, () => ({ ...offer, device_id: "12".repeat(8), private_key: {} as CryptoKey, public_spki: "device-key", label: "Test phone" }));
            const opened = new Newer(offer); transports.push(opened); return opened;
          },
        }));
        await page(encodeOffer(offer, "https://app.ovis.sh"));
        await until(() => confirm === "a sign-in" ? variant() === "unlisted" : last().state.kind === "confirm" && !("account" in last().state), "the confirm");
        last().onPair();
        await until(() => reloads === 1, "the reload for the newer shell");
        expect(prepared[0]?.accountKey !== undefined).toBe(confirm === "a sign-in");
        const before = { written: written.length, asked };
        void page(`https://app.ovis.sh/s/${offer.server_id}/`, true);
        await until(() => hangs === 1, "the connecting that never ends");
        // Back reaches the list; selecting the saved PC creates a new history entry.
        window.history.replaceState({ ovisRoute: { visited: true } }, "", "/");
        await accountStore.clear();
        await accountStore.set("session", sessionOf("b"));
        await page("https://app.ovis.sh/");
        const list = last().state;
        if (list.kind !== "list") throw new Error("Back did not return to the PC list");
        expect(list.devices.map((device) => device.server_id)).toEqual([offer.server_id]);
        window.history.replaceState(null, "", `/s/${list.devices[0]!.server_id}/`);
        await page(`https://app.ovis.sh/s/${offer.server_id}/`);
        await until(() => apps === 1, "the app");

        expect(prepared).toHaveLength(2);
        expect(prepared[1]?.accountKey).toBeUndefined();
        expect(asked).toBe(before.asked);
        expect(written.slice(before.written)).toEqual([]);
        expect(shellRoute().subject).toBeUndefined();
        for (const transport of transports) transport.close();
      }, 5000);
    }

    it("opens a signed-in fresh pairing's PC once the update it needed is installed", async () => {
      jest.useFakeTimers();
      browser.setVisibility("hidden");
      const { code: _code, ...pc } = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const offer = { ...pc, code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const key = await accountStore.key();
      const deviceId = "12".repeat(8);
      const devices: RelayDevice[] = [{ ...pc, device_id: null, private_key: key.private_key, public_spki: "own-key", label: "Test phone" }];
      const transports: RelayTransport[] = [];
      let apps = 0, version = "0.1.0", installs = 0;
      const answer = accountPc("acct-a", deviceId, () => undefined);
      class Admitted extends RelayTransport {
        override get server() { return { version, relayProtocol: RELAY_PROTOCOL, features: ["account"] }; }
        override async renew() {}
        override async fetch(input: RequestInfo | URL): Promise<Response> {
          const path = pathOf(input);
          if (path === "/api/updates") return Response.json({ managed: true, available: true, latest_revision: "rev-2", phase: "idle" });
          if (path === "/api/updates/install") { installs++; return Response.json({}); }
          const response = answer(path);
          if (response === undefined) throw new TypeError(`Unexpected PC request: ${path}`);
          return response;
        }
      }
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore(devices), navigate() {}, shellVersion: "1.0.0",
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
        renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
        open: async () => {
          devices[0] = { ...devices[0]!, device_id: deviceId, public_spki: key.public_spki };
          const opened = new Admitted(pc); transports.push(opened); return opened;
        },
      }));
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      const update = () => { const { state } = last(); return state.kind === "outdated" ? state.update.phase : state.kind; };
      await until(() => update() === "offer", "the Update button");
      last().onUpdate();
      await until(() => installs === 1, "the install");
      await drain();
      version = "1.0.0";
      jest.advanceTimersByTime(1_000);
      // the PC opens once the link and the renewal are done, before the enrollment records itself complete
      await untilStored(() => (devices[0] as { account_enrollment?: { state: string } }).account_enrollment?.state === "complete");
      expect(apps).toBe(1);
      for (const transport of transports) transport.close();
    });

    it("stops saying checking, and pairs with a key of the device's own, when the sign-in on this device cannot be read", async () => {
      jest.useFakeTimers();
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const memory = memoryAccountStore();
      const accountStore = { ...memory, update: () => new Promise<void>(() => {}) };
      const prepared: RelayTransportOptions[] = [];
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
        open: async (_offer, options = {}) => { prepared.push(options); throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      await drain();
      expect(variant()).toBe("checking");
      jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
      await until(() => last().state.kind === "confirm" && variant() === undefined, "the confirm without a sign-in");
      last().onPair();
      await drain();
      expect(variant()).toBe("checking");
      expect(prepared).toHaveLength(0);
      jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
      await until(() => prepared.length === 1, "the pairing");
      expect(prepared[0]?.accountKey).toBeUndefined();
    });

    it("keeps the wording a press was made on while the press is checked", async () => {
      browser.setVisibility("hidden");
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC", code: "123456" };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", sessionOf("a"));
      const held = Promise.withResolvers<Response>();
      let reads = 0;
      await mountRelayShell(mountFor({
        entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => ++reads === 1 ? Response.json({ pcs: [] }) : held.promise,
        open: async () => { throw new MuxProtocolError("auth_failed", "fixture declined"); },
      }));
      expect(rendered.map((element) => shellProps(element).state).filter((state) => state.kind === "confirm" && state.account === "checking")).not.toHaveLength(0);
      expect(rendered.map((element) => shellProps(element).state).some((state) => state.kind === "confirm" && state.pressed !== undefined)).toBe(false);
      await until(() => variant() === "unlisted", "the confirm");
      last().onPair();
      await until(() => reads === 2, "the press's read");
      expect(last().state).toEqual({ kind: "confirm", offer, account: "checking", pressed: "unlisted" });
      last().onCancel();
      held.resolve(Response.json({ pcs: [] }));
      await drain();
    });
  });

  it("says on the confirm whether the pairing adds the PC to the account: nothing confirmable until the sign-in is read, then by the directory", async () => {
    browser.setVisibility("hidden");
    const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Desk PC" };
    const confirm = () => { const { state } = last(); if (state.kind !== "confirm") throw new Error(`not the confirm: ${state.kind}`); return state; };
    const signedInMount = async (pcs: unknown[], signedIn = true) => {
      const accountStore = memoryAccountStore();
      if (signedIn) await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      const directory = Promise.withResolvers<Response>();
      rendered = [];
      await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: () => directory.promise }));
      return () => directory.resolve(Response.json({ pcs }));
    };
    const answer = await signedInMount([{ server_id: offer.server_id, label: "Desk PC", added_at: new Date().toISOString(), last_seen_at: null, public_key: null, relay: AP }]);
    expect(shellProps(rendered[0]!).state).toMatchObject({ kind: "confirm", account: "checking" });
    await drain();
    expect(confirm().account).toBe("checking");
    last().onPair();
    await drain();
    expect(confirm().account).toBe("checking");
    answer();
    await until(() => confirm().account === "listed", "the directory");
    const failing = Promise.withResolvers<Response>();
    rendered = [];
    const accountStore = memoryAccountStore();
    await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: () => failing.promise }));
    await drain();
    expect(confirm().account).toBe("checking");
    failing.reject(new TypeError("offline"));
    await until(() => confirm().account === "unlisted", "the failed read");
    await signedInMount([], false);
    expect(shellProps(rendered[0]!).state).toMatchObject({ kind: "confirm", account: "checking" });
    await until(() => confirm().account === undefined, "the missing sign-in");
  });

  describe("a browser that cleared what was saved here", () => {
    const mark = (before: boolean) => {
      const calls: string[] = [];
      return { calls, kept: { before: () => before, keep: async () => { calls.push("keep"); }, drop: () => { calls.push("drop"); } } };
    };
    const listed = (count: number) => (): boolean => { const state = last().state; return count === 0 ? state.kind === "empty" : state.kind === "list" && state.devices.length === count; };

    it("says so on the front page when the host's mark outlived every pairing and sign-in, and not without the mark", async () => {
      const cleared = mark(true);
      await mountRelayShell(mountFor({ store: deviceStore([]), kept: cleared.kept }));
      await until(() => rendered.length > 0 && last().wiped === true, "the cleared storage");
      expect(last().state.kind).toBe("empty");
      expect(cleared.calls).toEqual([]);
      rendered = [];
      await mountRelayShell(mountFor({ store: deviceStore([]), kept: mark(false).kept }));
      await until(listed(0), "the front page");
      await drain();
      expect(last().wiped).toBe(false);
    });

    it("keeps what is saved and its mark, and drops the mark once the last saved PC is forgotten", async () => {
      const [a, b] = ["a".repeat(32), "b".repeat(32)];
      const saved = mark(true);
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b)), kept: saved.kept }));
      await until(listed(2), "My PCs");
      await drain();
      expect([last().wiped, saved.calls.includes("keep")]).toEqual([false, true]);
      last().onForgetSaved!(a);
      await until(listed(1), "one PC left");
      expect(saved.calls).not.toContain("drop");
      last().onForgetSaved!(b);
      await until(listed(0), "no PC left");
      expect([last().wiped, saved.calls.filter((call) => call === "drop")]).toEqual([false, ["drop"]]);
    });

    it("stops saying so once a PC is saved here, and not again when the person forgets it", async () => {
      const devices: RelayDevice[] = [];
      const cleared = mark(true);
      await mountRelayShell(mountFor({ store: deviceStore(devices), kept: cleared.kept }));
      await until(() => rendered.length > 0 && last().wiped === true, "the cleared storage");
      devices.push(...await pcs("a".repeat(32)));
      last().onCancel();
      await until(listed(1), "the PC saved since");
      expect([last().wiped, cleared.calls]).toEqual([false, ["keep"]]);
      last().onForgetSaved!("a".repeat(32));
      await until(listed(0), "no PC left");
      expect([last().wiped, cleared.calls]).toEqual([false, ["keep", "drop"]]);
    });

    it("keeps a saved pairing's mark on its PC's own page, though the PC is off and the app never opens", async () => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const kept = mark(false);
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([{ ...saved!, server_public_key }]), navigate() {}, open: async (): Promise<never> => { throw new RelayPcOfflineError(); }, kept: kept.kept }));
      await until(() => kept.calls.includes("keep"), "the saved pairing kept");
      expect(last().wiped).toBe(false);
    });

    it("drops the mark at a sign-out that leaves nothing saved, while the sign-in is still being removed", async () => {
      const cleared = mark(true);
      await mountRelayShell(mountFor({ store: deviceStore([]), kept: cleared.kept, ...await registeredSignIn(), accountFetch: directoryOf([]) }));
      await until(() => last().signedIn === true, "the sign-in");
      await drain();
      expect([last().wiped, cleared.calls.includes("keep")]).toEqual([false, true]);
      shellAccountActions()!.signOut();
      await until(() => last().signedIn === false, "the sign-out");
      await drain();
      expect([last().wiped, cleared.calls.includes("drop")]).toEqual([false, true]);
    });
  });

  describe("a launch", () => {
    const launch = (): void => { sessionStorage.removeItem("ovis-launched"); setShellRoute({ visited: undefined }); };

    it("list navigation: reloading the address written by the list opens no PC, even without stored navigation", async () => {
      const [saved] = await pcs("a".repeat(32));
      const store = deviceStore([saved!]), went: string[] = [];
      const write = window.history.replaceState.bind(window.history);
      window.history.replaceState = (data, title, url) => {
        write(data, title, url);
        if (url != null) {
          const next = new URL(url, window.location.href);
          Object.assign(window.location, { href: next.href, hash: next.hash, pathname: next.pathname });
        }
      };
      const load = () => mountRelayShell(mountFor({ entryUrl: window.location.href, store, navigate: (path) => went.push(path), checkPc: answering() }));
      await load(); // This tab is already past its launch; the shell itself draws the list.
      expect(last().state.kind).toBe("list");
      expect(window.location.href).toBe("https://app.ovis.sh/#my-pcs");
      localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "");
      await load();
      expect({ screen: last().state.kind, went }).toEqual({ screen: "list", went: [] });
    });

    // one gate for every way a launch opens a PC: only the tab's first front page launches, whatever key would open it.
    // This replaces 0.5.10's #16 (13), under which a later front page of the tab, signed in with nothing saved, asked an
    // account PC again: now it stays on the list, and the PC's row still opens it
    it.each([
      ["its saved pairing", async () => {
        const id = "a".repeat(32);
        return { mount: { store: deviceStore(await pcs(id)) }, first: `/s/${id}/` };
      }],
      ["the account key", async () => {
        const row = accountRow();
        return { mount: { store: deviceStore([]), ...await registeredSignIn(), accountFetch: directoryOf([row]) }, first: `/s/${row.server_id}/` };
      }],
      ["a join request", async () => {
        const row = accountRow();
        const accountStore = memoryAccountStore();
        await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
        return { mount: { store: deviceStore([]), accountStore, accountService: SERVICE, accountProviders: ["github" as const], accountFetch: directoryOf([row]) }, first: `/s/${row.server_id}/#offer=` };
      }],
    ])("list navigation: a second plain root visit in the same tab launches no PC again, one it would open by %s", async (_way, make) => {
      launch();
      const { mount, first } = await make(), went: string[] = [];
      const load = () => mountRelayShell(mountFor({ ...mount, checkPc: answering(), navigate: (path) => { went.push(path); } }));
      await load();
      await until(() => went.length > 0, "the tab's launch");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^${first}`))]);
      window.history.replaceState(null, "", "/"); // A new entry, not a reload of the visited entry.
      rendered.length = 0;
      await load();
      // the list, drawn once the account's PCs are read where an account would open one
      await until(() => went.length > 1 || (rendered.length > 0 && ["list", "empty"].includes(last().state.kind)
        && (!("accountService" in mount) || (account().pcs?.length ?? 0) > 0)), "the second visit's front page");
      await drain();
      expect(went).toHaveLength(1);
      expect(["list", "empty"]).toContain(last().state.kind);
    });

    it("a copied launch history entry opens and resumes only once across two tabs", async () => {
      const first = keyFor(), next = keyFor(), [a, b] = await pcs(first.server_id, next.server_id);
      const store = deviceStore([{ ...a!, ...first }, { ...b!, ...next }]);
      const accountStore = memoryAccountStore(), paths: string[] = [], opened: string[] = [];
      const page = (entryUrl: string) => mountRelayShell(mountFor({ store, accountStore, entryUrl,
        checkPc: answering(), navigate: (path) => paths.push(path), open: async (pc) => { opened.push(pc.server_id); throw new RelayPcOfflineError(); } }));
      const tab = (state: unknown): void => {
        browser.dispose(); browser = createShellTestPage();
        window.history.replaceState(structuredClone(state), "");
      };
      launch();
      const front = "https://app.ovis.sh/";
      await page(front);
      expect(paths).toEqual([`/s/${first.server_id}/`]);
      const scope = new URL(paths[0]!, front).href, start = structuredClone(window.history.state);
      tab(start); await page(scope);
      expect(paths.at(-1)).toBe("/");
      const resume = structuredClone(window.history.state);
      tab(start); await page(scope);
      expect(opened).toEqual([first.server_id]);
      paths.length = 0;
      tab(resume); await page(front);
      tab(resume); await page(front);
      expect(paths).toEqual([`/s/${next.server_id}/`]);
    }, 5000);

    it("clearing every cache leaves a fresh launch's PC and pairing unchanged", async () => {
      const a = keyFor(), b = keyFor(), introduced = keyFor();
      const rows = await pcs(a.server_id, b.server_id, introduced.server_id);
      const base = await registeredSignIn(), listed = accountRow(), introducedAt = Date.now();
      const accountFetch = directoryOf([listed]);
      const results: string[][] = [];
      for (const clear of [false, true]) {
        browser.dispose();
        browser = createShellTestPage();
        launch();
        const store = deviceStore([{ ...rows[2]!, ...introduced, introduced_at: introducedAt }, { ...rows[1]!, ...b }, { ...rows[0]!, ...a }]);
        const signed = { ...base, accountStore: { ...memoryAccountStore(), key: () => base.accountStore.key() } };
        await signed.accountStore.set("session", await base.accountStore.get("session"));
        await signed.accountStore.set("signin_key", await base.accountStore.get("signin_key"));
        await signed.accountStore.set("last_pc", a.server_id);
        seedOpenCaches(localStorage, sessionStorage, "acct-test", b.server_id, listed.public_key);
        if (clear) { localStorage.clear(); sessionStorage.clear(); }
        const trace: string[] = [];
        const mounted = mountFor({ store, ...signed, accountFetch, checkPc: answering(), navigate: (path) => trace.push(path) });
        await mountRelayShell(mounted);
        for (const path of [trace[0], `/s/${listed.server_id}/`]) {
          if (!path) continue;
          class Admitted extends RelayTransport { override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; } }
          const opened: Admitted[] = [];
          await mountRelayShell({ ...mounted, entryUrl: new URL(path, "https://app.ovis.sh").href, shellVersion: "1.0.0",
            open: async (offer, options) => { trace.push(`${options?.accountOpensAll ? "account" : "pairing"}:${offer.server_id}`); const pc = new Admitted(offer); opened.push(pc); return pc; },
            renderApp: () => { trace.push("app"); return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} } });
          for (const pc of opened) pc.close();
        }
        results.push(trace);
      }
      expect(results[0]).toEqual(results[1]);
      expect(results[0]).toEqual([`/s/${a.server_id}/`, `pairing:${a.server_id}`, "app", `account:${listed.server_id}`, "app"]);
    }, 5000);

    it("opens the PC this device opened last, by its saved pairing, once per tab", async () => {
      launch();
      await browser.accountStore.set("last_pc", "b".repeat(32));
      const went: string[] = [];
      const store = deviceStore(await pcs("a".repeat(32), "b".repeat(32)));
      await mountRelayShell(mountFor({ store, navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toEqual([`/s/${"b".repeat(32)}/`]);
      // only the wait for its answer was drawn, never the front page
      expect(rendered.map((element) => shellProps(element).state.kind)).toEqual(["connecting"]);
      // Back from that PC: the front page stays
      await mountRelayShell(mountFor({ store, navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toHaveLength(1);
      expect(rendered.length).toBeGreaterThan(0);
    });

    it("opens the PC where a join waits, never the one opened last, when a tapped ring of the account started the app", async () => {
      const [a, b, c] = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
      launch();
      await browser.accountStore.set("last_pc", b);
      const went: string[] = [];
      let ring = true;
      // the phone app, its ring tapped (src/lib/account/doorbell.ts); its notifications are off, so it puts no doorbell
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: {
        isNativePlatform: () => true, getPlatform: () => "android",
        PluginHeaders: [{ name: "OvisPush", methods: ["checkPermissions", "subscribeAccount", "unsubscribeAccount", "takeRing"].map((name) => ({ name })) }],
        nativePromise: async (_plugin: string, method: string, options?: Record<string, unknown>) => {
          if (method === "checkPermissions") return { notifications: "denied" };
          if (method === "takeRing") { const taken = ring; if (options?.keep !== true) ring = false; return { ring: taken }; }
          return {};
        },
      } });
      const joins: NonNullable<RelayShellMount["accountFetch"]> = async (input) => new URL(String(input)).pathname === "/v1/admissions"
        ? Response.json({ admissions: [{ key: "tablet-key", label: "Tablet", server_id: c, at: new Date().toISOString() }] })
        : directoryOf([])(input);
      try {
        await mountRelayShell(mountFor({ ...await registeredSignIn(), accountFetch: joins, store: deviceStore(await pcs(a, b, c)), navigate: (path) => { went.push(path); }, checkPc: answering() }));
        await until(() => went.length > 0 && !ring, "the ring's answer");
        await drain();
      } finally { Reflect.deleteProperty(globalThis, "Capacitor"); }
      expect(went).toEqual([`/s/${c}/`]);
    });

    it("opens only a finished pairing, never a row still waiting for one", async () => {
      launch();
      const went: string[] = [];
      const [unfinished, done] = await pcs("a".repeat(32), "b".repeat(32));
      await browser.accountStore.set("last_pc", "a".repeat(32));
      await mountRelayShell(mountFor({ store: deviceStore([{ ...unfinished!, device_id: null }, done!]), navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toEqual([`/s/${"b".repeat(32)}/`]);
    });

    it("opens the first saved PC when the one opened last is gone, and nothing with none saved", async () => {
      launch();
      await browser.accountStore.set("last_pc", "f".repeat(32));
      const went: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toEqual([`/s/${"a".repeat(32)}/`]);
      launch();
      await mountRelayShell(mountFor({ store: deviceStore([]), navigate: (path) => { went.push(path); } }));
      expect(went).toHaveLength(1);
    });

    it("opens the next saved PC that answers when the one opened last is off, and Add a PC when none answers", async () => {
      const [a, b, c] = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
      const went: string[] = [];
      launch();
      await browser.accountStore.set("last_pc", b);
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b, c)), navigate: (path) => { went.push(path); }, checkPc: answering([b]) }));
      expect(went).toEqual([`/s/${a}/`]);
      launch();
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b)), navigate: (path) => { went.push(path); }, checkPc: answering([a, b]) }));
      expect(went).toHaveLength(1);
      expect(last().state.kind).toBe("list");
    });

    it.each(["relay", "refused"] as const)("a cold tab does not open an unconfirmed saved PC when its check reports %s", async reason => {
      const went: string[] = [];
      launch();
      await browser.accountStore.set("last_pc", "b".repeat(32));
      await mountRelayShell(mountFor({ store: deviceStore(await pcs("a".repeat(32), "b".repeat(32))), navigate: (path) => { went.push(path); }, checkPc: async () => ({ kind: "offline", reason }) }));
      expect(went).toEqual([]);
      expect(last().state.kind).toBe("list");
      expect(last().state).not.toHaveProperty("noneOnline");
    });

    it("a cold tab stays on the list instead of opening each pending saved PC at the launch deadline", async () => {
      launch();
      jest.useFakeTimers();
      const ended = Promise.withResolvers<void>(), went: string[] = [], asked: string[] = [];
      const mounted = mountRelayShell(mountFor({ store: deviceStore(await pcs("a".repeat(32), "b".repeat(32))), navigate: path => went.push(path),
        checkPc: async pc => { asked.push(pc.server_id); await ended.promise; return { kind: "offline", reason: "pc" }; } }));
      await until(() => asked.length === 2, "both saved checks in flight");
      jest.advanceTimersByTime(8_000);
      await mounted;
      expect(last().state).not.toHaveProperty("noneOnline");
      ended.resolve();
      await drain();
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
    });

    it("a cold tab with no relay budget neither probes nor auto-opens a saved PC on kept evidence", async () => {
      launch();
      const id = "a".repeat(32), asked: string[] = [], went: string[] = [];
      localStorage.setItem("ovis-pc-check-opened", JSON.stringify(Array.from({ length: 8 }, (_, i) => [`pc${i}`, Date.now()])));
      keepFinding(id, { kind: "answered", route: "relay", rttMs: 1 }, null);
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(id)), navigate: path => went.push(path),
        checkPc: async pc => { asked.push(pc.server_id); return { kind: "answered", route: "relay", rttMs: 1 }; } }));
      expect({ asked, went }).toEqual({ asked: [], went: [] });
      expect(last().state.kind).toBe("list");
      expect(last().state).not.toHaveProperty("noneOnline");
    });

    it("a launch checks a saved PC on its budget even when this tab's list could skip the check", async () => {
      const pc = keyFor(), [saved] = await pcs(pc.server_id);
      keepFinding(pc.server_id, { kind: "answered", route: "relay", rttMs: 1 }, null);
      const probed: string[] = [], went: string[] = [];
      launch();
      await mountRelayShell(mountFor({ store: deviceStore([{ ...saved!, ...pc }]), navigate: path => went.push(path),
        checkPc: async target => { probed.push(target.server_id); return { kind: "offline", reason: "pc" }; } }));
      expect(probed).toEqual([pc.server_id]);
      expect(recentStarts().map(([id]) => id)).toEqual([pc.server_id]);
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
    });

    it("a fresh signed-out tab skips the PC whose own page reported a failure before closing, until Check again", async () => {
      const hung = keyFor(), off = keyFor();
      const [first, second] = await pcs(hung.server_id, off.server_id);
      const store = deviceStore([{ ...first!, ...hung }, { ...second!, ...off }]);
      await browser.accountStore.set("last_pc", hung.server_id);
      const previous = openPage(`https://app.ovis.sh/s/${hung.server_id}/`);
      // Two documents of one origin. Only profile storage is shared, not a tab marker, a hook or a live check.
      Object.defineProperty(previous.window, "localStorage", { configurable: true, value: localStorage });
      document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
      function FailedPc() {
        const local = { id: "local", state: "error" as const, error: "herdr session.snapshot timed out after 10000ms" };
        usePagePcWorking([local]);
        return null;
      }
      try { await previous.render(<FailedPc />); } finally { await previous.close(); }

      launch();
      const went: string[] = [];
      // The PC has recovered in between. Its probe would answer, but no person asked to retry it yet.
      await mountRelayShell(mountFor({ store, accountService: SERVICE, accountFetch: directoryOf([]),
        checkPc: answering([off.server_id]), navigate: path => went.push(path) }));
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true, account: { kind: "signed-out" } });
      last().onFindPc?.();
      await until(() => went.length > 0, "the recovered pairing after the person's Check again");
      expect(went).toEqual([`/s/${hung.server_id}/`]);
    });

    it("leaving during a transient roster error does not hold back the next tab's healthy pairing", async () => {
      const pc = keyFor(), [saved] = await pcs(pc.server_id);
      const previous = openPage(`https://app.ovis.sh/s/${pc.server_id}/`);
      Object.defineProperty(previous.window, "localStorage", { configurable: true, value: localStorage });
      document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
      function Restarting() {
        const local = { id: "local", state: "error" as const, error: "cannot reach herdr: connection refused" };
        usePagePcWorking([local]);
        return null;
      }
      try { await previous.render(<Restarting />); } finally { await previous.close(); }
      const went: string[] = [];
      launch();
      await mountRelayShell(mountFor({ store: deviceStore([{ ...saved!, ...pc }]), checkPc: answering(), navigate: path => went.push(path) }));
      expect({ failure: keptOpenFailure(pc.server_id), went }).toEqual({ failure: undefined, went: [`/s/${pc.server_id}/`] });
    });

    it("the failed row's Check again opens that PC and clears its failure only when its roster works", async () => {
      const pc = keyFor(), [saved] = await pcs(pc.server_id), went: string[] = [];
      const answer = Promise.withResolvers<void>();
      keepOpenFailure(pc.server_id, "pc-unresponsive");
      await mountRelayShell(mountFor({ store: deviceStore([{ ...saved!, ...pc }]), checkPc: async () => {
        await answer.promise; return { kind: "answered", route: "relay", rttMs: 1 };
      }, navigate: path => went.push(path) }));
      last().onCheckPc!(pc.server_id);
      await until(() => last().state.kind === "connecting", "the failed row being checked");
      expect(went).toEqual([]);
      answer.resolve();
      await until(() => went.length > 0, "the failed row opened after answering");
      expect(went).toEqual([`/s/${pc.server_id}/`]);
      expect(keptOpenFailure(pc.server_id)).toBe("pc-unresponsive");
      const opened = openPage(new URL(went[0]!, "https://app.ovis.sh").href);
      Object.defineProperty(opened.window, "localStorage", { configurable: true, value: localStorage });
      document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
      function Working() { usePagePcWorking([{ id: "local", state: "connected" }]); return null; }
      try { await opened.render(<Working />); } finally { await opened.close(); }
      expect(keptOpenFailure(pc.server_id)).toBeUndefined();
    });

    it("forgetting a launch candidate does not hide No PC is online for the remaining off PC", async () => {
      launch();
      const [a, b] = ["a".repeat(32), "b".repeat(32)];
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b)), checkPc: answering([a, b]) }));
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
      last().onForgetSaved!(a);
      await until(() => { const state = last().state; return state.kind === "list" && state.devices.length === 1; }, "the list without the forgotten pairing");
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true, devices: [{ server_id: b }] });
    });

    it("goes on to the front page when the PC a launch opened turns out off, and keeps the card for a PC a person opened", async () => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const scope = `https://app.ovis.sh/s/${server_id}/`;
      const off = async (): Promise<never> => { throw new RelayPcOfflineError(); };
      for (const [launched, expected] of [[true, ["/"]], [false, []]] as const) {
        const went: string[] = [];
        if (launched) await issueLaunch(browser.accountStore, { launchedPc: server_id });
        await mountRelayShell(mountFor({ entryUrl: scope, store: deviceStore([{ ...saved!, server_public_key }]), navigate: (path) => { went.push(path); }, open: off }));
        // the launch goes on at the front page with the account's PCs; a PC a person opened leaves nothing behind
        expect(shellRoute().resume).toBe(launched || undefined);
        expect(shellRoute().tried).toEqual(launched ? [server_id] : undefined);
        setShellRoute({ resume: undefined });
        setShellRoute({ tried: undefined });
        if (!launched) await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
        expect(went).toEqual([...expected]);
        expect((shellRoute().launchedPc !== undefined)).toBe(false);
      }
    });

    it("goes on with the saved PCs it did not try when the PC a launch opened turned out off on its own page", async () => {
      const [a, b, c] = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
      await issueLaunch(browser.accountStore, { resume: true });
      setShellRoute({ tried: [a] });
      await browser.accountStore.set("last_pc", a);
      const went: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b, c)), navigate: (path) => { went.push(path); }, checkPc: answering([b]) }));
      expect(went).toEqual([`/s/${c}/`]);
      expect(shellRoute().launchedPc).toBe(c);
    });

    it("never lands a launch that went on on a PC whose open another page saw fail, though its check answers", async () => {
      const [a, b, c] = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
      await issueLaunch(browser.accountStore, { resume: true });
      setShellRoute({ tried: [a] });
      await browser.accountStore.set("last_pc", a);
      // c answers its check (its relay sees it), but its herdr is hung: a page that opened it kept that it did not open
      keepOpenFailure(c, "pc-unresponsive");
      try {
        const went: string[] = [];
        await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b, c)), navigate: (path) => { went.push(path); }, checkPc: answering([b]) }));
        expect(went).toEqual([]);
        expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
      } finally { dropKeptPcFacts(); }
    });

    it("holds back no PC from the front page's Check again, though a page saw its open fail: a person's press checks and opens it", async () => {
      const [a, b] = ["a".repeat(32), "b".repeat(32)];
      keepOpenFailure(a, "pc-unresponsive");
      try {
        const went: string[] = [];
        launch();
        await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b)), navigate: (path) => { went.push(path); }, checkPc: answering([b]) }));
        // by itself the launch skips the PC whose open failed, and finds none other on
        expect(went).toEqual([]);
        expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
        last().onFindPc?.();
        await until(() => went.length > 0, "the PC Check again found answering");
        expect(went).toEqual([`/s/${a}/`]);
      } finally { dropKeptPcFacts(); }
    });

    it("My PCs Check again opens the failed account row only after that PC answers", async () => {
      const page = openPage("https://app.ovis.sh/#my-pcs");
      const row = accountRow();
      const signIn = await registeredSignIn();
      const asked = Promise.withResolvers<string>();
      const answer = Promise.withResolvers<void>();
      const went: string[] = [];
      const options = { ...signIn, store: deviceStore([]), accountFetch: directoryOf([row]) };
      try {
        keepOpenFailure(row.server_id, "pc-unresponsive");
        await mountRelayShell(mountFor({ ...options, entryUrl: window.location.href,
          navigate: path => { went.push(path); }, checkPc: async target => {
            asked.resolve(target.server_id);
            await answer.promise;
            return { kind: "answered", route: "relay", rttMs: 1 };
          } }));
        await page.render(rendered.at(-1));
        const button = page.one<HTMLButtonElement>(".my-pc button.my-pc-check");
        await act(async () => { button.click(); });
        expect(await asked.promise).toBe(row.server_id);
        expect(went).toEqual([]);
        await act(async () => { answer.resolve(); });
        expect(went).toEqual([`/s/${row.server_id}/`]);

        const opened: string[] = [];
        await mountRelayShell(mountFor({ ...options, entryUrl: new URL(went[0]!, window.location.origin).href,
          open: async offer => { opened.push(offer.server_id); throw new RelayPcOfflineError(); } }));
        expect(opened).toContain(row.server_id);
      } finally { answer.resolve(); await page.close(); }
    });

    it("My PCs row press starts before queued automatic checks without spending a sweep slot", async () => {
      const rows = Array.from({ length: 5 }, (_, i) => accountRow({ label: `PC ${i}` }));
      const chosen = rows[4]!.server_id;
      const starts: string[] = [], went: string[] = [];
      const first = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>();
      keepOpenFailure(chosen, "pc-unresponsive");
      try {
        await mountRelayShell(mountFor({ entryUrl: "https://app.ovis.sh/#my-pcs", store: deviceStore([]),
          ...await registeredSignIn(), accountFetch: directoryOf(rows), navigate: path => { went.push(path); },
          checkPc: async pc => {
            starts.push(pc.server_id);
            await (starts.length === 1 ? first : rest).promise;
            return { kind: "answered", route: "relay", rttMs: 1 };
          } }));
        await until(() => starts.length === 2, "both automatic checks running");
        last().onCheckPc?.(chosen);
        await until(() => last().state.kind === "connecting", "the person's retry");
        first.resolve();
        await until(() => starts.length === 3, "the next free slot");
        expect(starts[2]).toBe(chosen);
        expect(recentStarts().map(([id]) => id)).toEqual(starts.slice(0, 2));
        rest.resolve();
        await until(() => went.length > 0, "the chosen PC opened");
        expect(went).toEqual([`/s/${chosen}/`]);
      } finally { globalThis.dispatchEvent(new Event("pagehide")); first.resolve(); rest.resolve(); }
    });

    it("My PCs row press takes the next shared slot ahead of another tab's waiting automatic check", async () => {
      const page = openPage("https://app.ovis.sh/#my-pcs");
      Object.defineProperty(navigator, "locks", { configurable: true, value: sweepLocks() });
      const chosen = accountRow(), starts: string[] = [], went: string[] = [];
      const first = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>();
      const others = await Promise.all(["first", "second", "waiting"].map(async name => {
        const key = keyFor();
        return { ...(await pcs(key.server_id))[0]!, ...key, name };
      }));
      const tab = (devices: RelayDevice[]) => createPcSweep(deviceStore(devices), { active: () => true, redraw() {} }, {
        probe: async pc => {
          starts.push(pc.name!); await (pc.name === "first" ? first : rest).promise;
          return { kind: "answered", route: "relay", rttMs: 1 };
        },
      });
      const busy = tab(others.slice(0, 2)), waiting = tab(others.slice(2));
      const running = [busy.check()];
      try {
        await until(() => starts.length === 2, "the other tab's two running probes");
        running.push(waiting.check());
        keepOpenFailure(chosen.server_id, "pc-unresponsive");
        await mountRelayShell(mountFor({ entryUrl: window.location.href, ...await registeredSignIn(), store: deviceStore([]),
          accountFetch: directoryOf([accountRow(), accountRow(), chosen]), navigate: path => { went.push(path); },
          checkPc: async target => {
            starts.push(target.server_id);
            await rest.promise;
            return { kind: "answered", route: "relay", rttMs: 1 };
          } }));
        await page.render(rendered.at(-1));
        await act(async () => { page.one<HTMLButtonElement>(".my-pc-check").click(); });
        expect(starts).toEqual(["first", "second"]);
        await act(async () => {
          first.resolve(); await until(() => starts.length > 2, "the first newly available slot");
        });
        expect(starts[2]).toBe(chosen.server_id);
        expect(recentStarts().map(([id]) => id)).toEqual(others.slice(0, 2).map(pc => pc.server_id));
        await act(async () => {
          rest.resolve(); await until(() => went.length > 0, "the pressed PC opening");
        });
        expect(went).toEqual([`/s/${chosen.server_id}/`]);
      } finally {
        await act(async () => {
          globalThis.dispatchEvent(new Event("pagehide"));
          busy.stop(); waiting.stop(); first.resolve(); rest.resolve();
          await Promise.allSettled(running);
        });
        await page.close();
      }
    });

    it("My PCs row press starts while automatic checks wait to record a budget charge", async () => {
      const page = openPage("https://app.ovis.sh/#my-pcs");
      const locks = sweepLocks();
      Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
      const release = Promise.withResolvers<void>();
      const charging = locks.request("ovis-pc-check-opened", () => release.promise);
      const chosen = accountRow(), starts: string[] = [], went: string[] = [];
      try {
        keepOpenFailure(chosen.server_id, "pc-unresponsive");
        await mountRelayShell(mountFor({ entryUrl: window.location.href, ...await registeredSignIn(), store: deviceStore([]),
          accountFetch: directoryOf([accountRow(), accountRow(), chosen]), navigate: path => { went.push(path); },
          checkPc: async pc => { starts.push(pc.server_id); return { kind: "answered", route: "relay", rttMs: 1 }; } }));
        await page.render(rendered.at(-1));
        await act(async () => { page.one<HTMLButtonElement>(".my-pc-check").click(); });
        expect(starts).toEqual([chosen.server_id]);
        expect(went).toEqual([`/s/${chosen.server_id}/`]);
        expect(recentStarts()).toEqual([]);
      } finally {
        await act(async () => { globalThis.dispatchEvent(new Event("pagehide")); release.resolve(); await charging; });
        await page.close();
      }
    });

    it.each(["at press", "during check"] as const)("My PCs row press opens here when another tab recovers its live session: %s", async when => {
      const page = openPage("https://app.ovis.sh/#my-pcs");
      const chosen = accountRow(), went: string[] = [];
      const asked = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
      try {
        keepOpenFailure(chosen.server_id, "pc-unresponsive");
        await mountRelayShell(mountFor({ entryUrl: window.location.href, ...await registeredSignIn(), store: deviceStore([]),
          accountFetch: directoryOf([chosen]), navigate: path => { went.push(path); },
          checkPc: async () => {
            asked.resolve(); await answer.promise;
            return { kind: "answered", route: "relay", rttMs: 1 };
          } }));
        await page.render(rendered.at(-1));
        const button = page.one<HTMLButtonElement>(".my-pc-check");
        // The open tab receives its roster: usePagePcWorking clears the shared failure. Its storage
        // write can be visible even before this tab processes the event and redraws the failed row.
        await act(async () => {
          if (when === "at press") forgetOpenFailure(chosen.server_id);
          button.click();
        });
        await asked.promise;
        if (when === "during check") await act(async () => { forgetOpenFailure(chosen.server_id); });
        expect(went).toEqual([]);
        await act(async () => { answer.resolve(); });
        expect(went).toEqual([`/s/${chosen.server_id}/`]);
      } finally { answer.resolve(); await page.close(); }
    });

    it.each(["off", "navigate", "cancel"] as const)("My PCs failed row stays on the list without opening another PC: %s", async outcome => {
      const page = openPage("https://app.ovis.sh/#my-pcs");
      const chosen = accountRow(), other = accountRow({ label: "Available" });
      const release = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
      const probes: string[] = [], went: string[] = [];
      try {
        window.localStorage.setItem("ovis-pc-check-opened", JSON.stringify(Array.from({ length: CHECK_PCS }, (_, i) => [String(i), Date.now()])));
        keepOpenFailure(chosen.server_id, "pc-unresponsive");
        await mountRelayShell(mountFor({ entryUrl: window.location.href, store: deviceStore([]), ...await registeredSignIn(),
          accountFetch: directoryOf([other, chosen]), navigate: path => { went.push(path); },
          checkPc: async pc => {
            probes.push(pc.server_id);
            if (pc.server_id === chosen.server_id) {
              asked.resolve(); await release.promise;
              if (outcome === "off") return { kind: "offline", reason: "pc" };
            }
            return { kind: "answered", route: "relay", rttMs: 1 };
          } }));
        await page.render(rendered.at(-1));
        await act(async () => { page.one<HTMLButtonElement>(".my-pc-check").click(); });
        await asked.promise;
        if (outcome === "navigate") {
          page.window.history.pushState({}, "", "/#add");
          page.window.dispatchEvent(new page.window.Event("popstate"));
        } else if (outcome === "cancel") last().onCancel();
        await act(async () => { release.resolve(); });
        expect(probes).toEqual([chosen.server_id]);
        expect(went).toEqual([]);
        if (outcome === "off") {
          await page.render(rendered.at(-1));
          expect(page.one(`a[href="/s/${chosen.server_id}/"] .my-pc-state`).textContent).toBe("Off");
        }
      } finally { release.resolve(); await page.close(); }
    });

    it("keeps that the relay had nobody for a PC its own page could not open, so every list says Off over an answer kept before", async () => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      keepFinding(server_id, { kind: "answered", route: "relay", rttMs: 0 }, null);
      try {
        await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([{ ...saved!, server_public_key }]), open: async () => { throw new RelayPcOfflineError(); } }));
        await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
        expect(keptFinding(server_id, null)).toMatchObject({ kind: "offline", reason: "pc" });
      } finally { dropKeptPcFacts(); }
    });

    it("says no PC is online once every saved PC a launch may open is off, and Check again opens the first that answers then", async () => {
      const [a, b] = ["a".repeat(32), "b".repeat(32)];
      const off = new Set([a, b]);
      const went: string[] = [];
      launch();
      await browser.accountStore.set("last_pc", b);
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a, b)), navigate: (path) => { went.push(path); },
        checkPc: async (device) => off.has(device.server_id) ? { kind: "offline", reason: "pc" } : { kind: "answered", route: "relay", relay: AP, rttMs: 20 } }));
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
      off.delete(a);
      last().onFindPc?.();
      await until(() => went.length > 0, "the PC that answers now");
      expect(went).toEqual([`/s/${a}/`]);
    });

    it("leaves for no PC when the page moved to another fragment during Check again's checks", async () => {
      const a = "a".repeat(32);
      let answer: (() => void) | undefined;
      let held = false;
      const went: string[] = [];
      launch();
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a)), navigate: (path) => { went.push(path); },
        checkPc: async () => {
          if (!held) return { kind: "offline", reason: "pc" };
          await new Promise<void>((resolve) => { answer = resolve; });
          return { kind: "answered", route: "relay", relay: AP, rttMs: 20 };
        } }));
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
      held = true;
      last().onFindPc?.();
      await until(() => answer !== undefined, "Check again's check");
      Object.assign(window.location, { href: "https://app.ovis.sh/#settings", hash: "#settings" });
      window.dispatchEvent(new Event("hashchange"));
      answer!();
      await until(() => went.length > 0 || last().state.kind !== "connecting", "the check's end");
      expect(went).toEqual([]);
    });

    it("says no PC is online when a launch that went on finds every saved PC tried", async () => {
      const a = "a".repeat(32);
      await issueLaunch(browser.accountStore, { resume: true });
      setShellRoute({ tried: [a] });
      const went: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore(await pcs(a)), navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "list", noneOnline: true });
    });

    it("goes on with the other PCs when the phone app reopens by itself on a PC that is off, and keeps the card in a browser", async () => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const off = async (): Promise<never> => { throw new RelayPcOfflineError(); };
      for (const [nativeApp, expected] of [[true, ["/"]], [false, []]] as const) {
        const went: string[] = [];
        // a new web view, or a new tab, opened right on the PC's address: the first page of its session
        sessionStorage.removeItem("ovis-launched"); setShellRoute({ visited: undefined });
        if (nativeApp) Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true } });
        try {
          await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([{ ...saved!, server_public_key }]), navigate: (path) => { went.push(path); }, open: off }));
          if (!nativeApp) await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
        } finally { Reflect.deleteProperty(globalThis, "Capacitor"); }
        expect(went).toEqual([...expected]);
        expect(shellRoute().tried).toEqual(nativeApp ? [server_id] : undefined);
        setShellRoute({ tried: undefined });
      }
    });

    it("keeps the failure card of a PC the person picked on the phone app's connect screen (#picked) when it is off, and drops the marker", async () => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const off = async (): Promise<never> => { throw new RelayPcOfflineError(); };
      const went: string[] = [];
      sessionStorage.removeItem("ovis-launched"); setShellRoute({ visited: undefined });
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true } });
      try {
        // app/web/connect.js opens a saved PC the person tapped with #picked: the first page of a new web view, but chosen
        await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/#picked`, store: deviceStore([{ ...saved!, server_public_key }]), navigate: (path) => { went.push(path); }, open: off }));
        await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
      } finally { Reflect.deleteProperty(globalThis, "Capacitor"); }
      expect(went).toEqual([]);
      expect(shellRoute().tried).toBeUndefined();
    });

    it("keeps the card of a launched PC that answered but did not finish connecting in time: it is on, maybe busy", async () => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const went: string[] = [];
      await issueLaunch(browser.accountStore, { launchedPc: server_id });
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([{ ...saved!, server_public_key }]), navigate: (path) => { went.push(path); },
        open: async () => { throw new RelayAdmissionTimeoutError("welcome"); } }));
      await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
      expect([went, (last().state as { failure?: string }).failure, (shellRoute().resume !== undefined)]).toEqual([[], "pc-unresponsive", false]);
    });

    it.each(["auth_changed", "timeout"])("keeps the card of a launched PC that answered and refused (%s): it is on", async (code) => {
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const went: string[] = [];
      await issueLaunch(browser.accountStore, { launchedPc: server_id });
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore([{ ...saved!, server_public_key }]), navigate: (path) => { went.push(path); },
        open: async () => { throw new MuxProtocolError(code, "the PC refused"); } }));
      await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
      expect([went, (shellRoute().resume !== undefined)]).toEqual([[], false]);
    });

    it.each([
      ["account_readd_required", "a reload", false],
      ["account_readd_required", "a cold launch", true],
      ["account_unreachable", "a reload", false],
      ["internal_error", "a cold launch", true],
    ] as const)("waits and retries the same saved key after %s on %s", async (code, _when, launched) => {
      jest.useFakeTimers();
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const store = deviceStore([{ ...saved!, server_public_key, name: "Desk" }]);
      const went: string[] = [];
      const keys: (CryptoKey | undefined)[] = [];
      if (launched) await issueLaunch(browser.accountStore, { launchedPc: server_id });
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store, navigate: (path) => { went.push(path); },
        open: async (_offer, options) => {
          expect(options?.accountOpensAll).not.toBe(true);
          keys.push((await options?.store?.get(server_id))?.private_key);
          throw new MuxProtocolError(code, "the PC refused the saved pairing for now");
        } }));
      await drain();
      expect(last().state).toMatchObject({ kind: "connecting", waiting: true, name: "Desk" });
      jest.advanceTimersByTime(999);
      expect(keys).toHaveLength(1);
      jest.advanceTimersByTime(1);
      await drain();
      expect(keys).toHaveLength(2);
      expect(last().state).toMatchObject({ kind: "connecting", waiting: true });
      jest.advanceTimersByTime(1_999);
      expect(keys).toHaveLength(2);
      jest.advanceTimersByTime(1);
      await drain();
      expect(keys).toHaveLength(3);
      for (const key of keys) expect(key).toBe(saved!.private_key);
      expect([went, (await store.get(server_id))?.device_id]).toEqual([[], "paired"]);
      last().onCancel();
    });

    it("waits and reconnects automatically when the sign-in of an open saved PC is refused account_readd_required", async () => {
      jest.useFakeTimers();
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const store = deviceStore([{ ...saved!, server_public_key, name: "Desk" }]);
      class Admitted extends RelayTransport {
        override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
      }
      let fatal: ((error: Error) => void) | undefined, apps = 0;
      const opened: RelayTransport[] = [];
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store, shellVersion: "1.0.0", navigate() {},
        renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} },
        open: async (offer, options = {}) => { fatal = options.onFatal; const transport = new Admitted(offer); opened.push(transport); return transport; } }));
      await until(() => apps === 1, "the app");
      // the transport signed in again after the PC ended the session, and that sign-in was refused
      fatal!(new MuxProtocolError("account_readd_required", "the PC left its account"));
      expect(last().state).toMatchObject({ kind: "connecting", waiting: true, name: "Desk" });
      jest.advanceTimersByTime(999);
      expect(opened).toHaveLength(1);
      jest.advanceTimersByTime(1);
      await until(() => apps === 2, "the reopened app");
      expect(opened).toHaveLength(2);
      expect(await store.get(server_id)).toMatchObject({ device_id: "paired", private_key: saved!.private_key });
      for (const transport of opened) transport.close();
    });

    it("cancels the retry when the user leaves a saved PC that is held", async () => {
      jest.useFakeTimers();
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const store = deviceStore([{ ...saved!, server_public_key, name: "Desk" }]);
      const went: string[] = [];
      let opens = 0;
      await mountRelayShell(mountFor({ entryUrl: `https://app.ovis.sh/s/${server_id}/`, store, navigate: (path) => { went.push(path); },
        open: async () => {
          opens++;
          throw Object.assign(new MuxProtocolError("held", "the PC is catching up"), { hold: { reason: "catching_up" } });
        } }));
      await drain();
      expect(last().state).toMatchObject({ kind: "connecting", waiting: true, hold: { reason: "catching_up" } });
      expect(opens).toBe(1);
      last().onCancel();
      jest.advanceTimersByTime(30_000);
      await drain();
      expect(went).toEqual(["/"]);
      expect(opens).toBe(1);
      expect(await store.get(server_id)).toMatchObject({ device_id: "paired", private_key: saved!.private_key });
    });

    it("drops a launch's mark on a front page that comes back first, so a PC opened by a person later keeps its card", async () => {
      await issueLaunch(browser.accountStore, { launchedPc: "a".repeat(32) });
      await mountRelayShell(mountFor({ store: deviceStore([]), navigate: () => {} }));
      expect((shellRoute().launchedPc !== undefined)).toBe(false);
    });

    it.each(["#overview", "#pcs?filter=needs", "#devices", "#relay-dash-pcs"])("lands an old control page address (%s) on the app in a browser: the address loses it and the launch opens the PC", async (hash) => {
      const replaced: string[] = [];
      const update = window.history.replaceState.bind(window.history);
      window.history.replaceState = (state, title, url) => { update(state, title, url); if (url != null) replaced.push(String(url)); };
      const went: string[] = [];
      launch();
      await mountRelayShell(mountFor({ store: deviceStore(await pcs("a".repeat(32))), entryUrl: `https://app.ovis.sh/${hash}`, navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(replaced).toContain("/");
      expect(went).toEqual([`/s/${"a".repeat(32)}/`]);
    });

    it("drops an old control page address typed into an open front page from the address", async () => {
      const replaced: string[] = [];
      const update = window.history.replaceState.bind(window.history);
      window.history.replaceState = (state, title, url) => { update(state, title, url); if (url != null) replaced.push(String(url)); };
      await mountRelayShell(mountFor({ store: deviceStore([]), navigate: () => {} }));
      Object.assign(window.location, { href: "https://app.ovis.sh/#overview", hash: "#overview" });
      window.dispatchEvent(new Event("hashchange"));
      expect(replaced).toEqual(["/"]);
    });

    it("takes the phone app's #pcs as its way to the front page and opens no PC from it", async () => {
      const replaced: string[] = [];
      Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: { isNativePlatform: () => true } });
      const update = window.history.replaceState.bind(window.history);
      window.history.replaceState = (state, title, url) => { update(state, title, url); if (url != null) replaced.push(String(url)); };
      const went: string[] = [];
      launch();
      try {
        await mountRelayShell(mountFor({ store: deviceStore(await pcs("a".repeat(32))), entryUrl: "https://app.ovis.sh/#pcs", navigate: (path) => { went.push(path); }, checkPc: answering() }));
      } finally { Reflect.deleteProperty(globalThis, "Capacitor"); }
      expect(replaced).toEqual(["/", "/#my-pcs"]);
      expect(went).toEqual([]);
    });

    it("lets an address taken while the launch waits (the dashboard's) win over the PC that answers", async () => {
      const went: string[] = [];
      let navigated = false;
      const answer = Promise.withResolvers<void>();
      launch();
      const mounted = mountRelayShell(mountFor({
        store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => { went.push(path); }, navigatedSinceEntry: () => navigated,
        checkPc: async () => { await answer.promise; return { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; },
      }));
      await until(() => rendered.length > 0 && last().state.kind === "connecting", "the launch's wait");
      navigated = true;
      answer.resolve();
      await mounted;
      expect(went).toEqual([]);
      expect(last().state.kind).toBe("list");
    });

    it("list navigation: Back from a PC restores the list without a second launch, including from the browser cache", async () => {
      const reloads: string[] = [];
      const location = window.location as unknown as { reload: () => void };
      location.reload = () => { reloads.push("reload"); };
      launch();
      const went: string[] = [];
      const mount = mountFor({ store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => went.push(path), checkPc: answering() });
      await mountRelayShell(mount);
      expect(went).toEqual([`/s/${"a".repeat(32)}/`]);
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      expect(reloads).toEqual(["reload"]);
      // The restored document has no entry-local visit or ticket. Only the tab remembers the launch.
      window.history.replaceState(null, "", "/");
      await mountRelayShell(mount);
      expect(went).toHaveLength(1);
      expect(last().state.kind).toBe("list");
    });

    it("list navigation: Back or Forward within this document to another page's address loads that page, so the screen is the address's", async () => {
      const reloads: string[] = [];
      (window.location as unknown as { reload: () => void }).reload = () => { reloads.push(window.location.pathname); };
      const id = "a".repeat(32), store = deviceStore(await pcs(id));
      // a traversal of this document's history (goToShell pushes the PC's entry, then reloads into it)
      const traverse = (href: string): void => {
        const url = new URL(href);
        Object.assign(window.location, { href: url.href, pathname: url.pathname, hash: url.hash });
        window.dispatchEvent(new Event("popstate"));
      };
      // the PC's page, opened by a launch: Back to the list it left is not drawn here
      traverse(`https://app.ovis.sh/s/${id}/`);
      await mountRelayShell(mountFor({ entryUrl: window.location.href, store, checkPc: answering() }));
      // every popstate listener of the PC's app still hears each traversal, the one this page leaves on included
      const heard: string[] = [];
      window.addEventListener("popstate", () => { heard.push(window.location.pathname + window.location.hash); });
      traverse(`https://app.ovis.sh/s/${id}/#ws=1`);
      expect(reloads).toEqual([]);
      traverse("https://app.ovis.sh/#my-pcs");
      expect(reloads).toEqual(["/"]);
      expect(heard).toEqual([`/s/${id}/#ws=1`, "/#my-pcs"]);
      // the list that page loads: Forward to the PC is not drawn here either, its own fragments are
      await mountRelayShell(mountFor({ entryUrl: window.location.href, store, checkPc: answering() }));
      traverse("https://app.ovis.sh/#add");
      expect(reloads).toEqual(["/"]);
      traverse(`https://app.ovis.sh/s/${id}/`);
      expect(reloads).toEqual(["/", `/s/${id}/`]);
    });

    // the page a sign-in returns to (#code=…) opens the saved PC once its sign-in is read, as the launch it continues would
    const returned = async (store: ShellDeviceStore, went: string[], listed: unknown[] = [], checkPc: RelayShellMount["checkPc"] = answering()): Promise<void> => {
      const accountStore = memoryAccountStore();
      const entryUrl = await signInReturnUrl(accountStore);
      let exchanged = 0;
      await mountRelayShell(mountFor({
        entryUrl, store, navigate: (path) => { went.push(path); }, checkPc,
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => {
          if (new URL(String(input)).pathname === "/v1/pcs") return Response.json({ pcs: listed });
          if (["/v1/devices/challenge", "/v1/providers"].includes(new URL(String(input)).pathname)) return new Response(null, { status: 404 });
          exchanged++;
          return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, account: "acct-test", provider: "github" });
        },
      }));
      expect(exchanged).toBe(1);
      expect(await accountStore.get("session")).toMatchObject({ account: "acct-test" });
    };

    it("opens the saved PC once a sign-in's return is read, exactly once, and a reload after it stays on the front page", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const store = deviceStore(await pcs("a".repeat(32)));
      // the launch that started the sign-in already passed this tab's first front page
      await returned(store, went);
      expect(went).toEqual([`/s/${"a".repeat(32)}/`]);
      await mountRelayShell(mountFor({ store, navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toHaveLength(1);
    });

    it("opens the saved PC that answers a check already under way when a sign-in returns, and asks it once", async () => {
      const went: string[] = [];
      const asked: string[] = [];
      const answers: (() => void)[] = [];
      // a key that names its id, as a real pairing's does: the regular sweep checks it too, so its check is under way first
      const { server_id, server_public_key } = keyFor();
      const [saved] = await pcs(server_id);
      const store = deviceStore([{ ...saved!, server_public_key }]);
      const checking = Promise.withResolvers<void>();
      const checkPc: RelayShellMount["checkPc"] = (device) => {
        asked.push(device.server_id);
        checking.resolve();
        return new Promise((resolve) => { answers.push(() => resolve({ kind: "answered", route: "relay", relay: AP, rttMs: 20 })); });
      };
      const mounted = returned(store, went, [], checkPc);
      // the launch waits on the check the sweep started before it, which answers only now
      await checking.promise;
      await until(() => answers.length > 0 && rendered.length > 0 && last().state.kind === "connecting", "the launch's wait on the PC's check");
      for (const answer of answers.splice(0)) answer();
      await mounted;
      await until(() => went.length > 0, "the PC opened");
      expect(went).toEqual([`/s/${server_id}/`]);
      expect(asked).toHaveLength(1);
    });

    it("asks the saved PCs once a page: a sign-in landing after a launch that found none answering asks none again", async () => {
      const went: string[] = [];
      const asked: string[] = [];
      const store = deviceStore(await pcs("a".repeat(32)));
      await returned(store, went, [], async (device) => { asked.push(device.server_id); return { kind: "offline", reason: "pc" }; });
      expect(went).toEqual([]);
      expect(asked).toHaveLength(1);
      expect(last().state.kind).toBe("list");
    });

    it("opens nothing after a sign-in's return with no saved pairing, though the account lists PCs", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      await returned(deviceStore([]), went, [{ server_id: "b".repeat(32), label: "Desk PC", added_at: new Date().toISOString(), last_seen_at: null, public_key: null, relay: AP }]);
      expect(went).toEqual([]);
      expect(last().state.kind).toBe("empty");
    });

    it("#16: asks to join a PC new in the account after a sign-in too, at once: its page sends the request with no press", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const pair = generateKeyPair();
      const fresh = { server_id: deriveServerId(pair.publicKey), label: "Mac", added_at: new Date(Date.now() - 3_600_000).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP,
        new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date(Date.now() - 3_600_000).toISOString() };
      await returned(deviceStore([]), went, [fresh]);
      await until(() => went.length > 0, "the account's PC opened");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${fresh.server_id}/#offer=`))]);
      expect(await pending()).toMatchObject({ confirmed: true, sheet: { server_id: fresh.server_id } });
      expect(shellRoute().join).toBe(fresh.server_id);
      // its window, kept for its own page, which holds its sessions from any selection made without a tap (C3 pin 1)
      expect((await lastStore.get("new_windows"))?.[fresh.server_id]).toBe(Date.parse(fresh.new_until));
    });

    it("#16: the hosted web in a desktop browser (no phone app around it) asks the PC to let it in after a sign-in, as the app does", async () => {
      browser.setVisibility("hidden");
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      expect("Capacitor" in globalThis).toBe(false);
      const went: string[] = [];
      const pair = generateKeyPair();
      const mac = { server_id: deriveServerId(pair.publicKey), label: "hasang-uui-MacBookPro.local", added_at: new Date(Date.now() - 3_600_000).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP,
        new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date(Date.now() - 3_600_000).toISOString() };
      await returned(deviceStore([]), went, [mac]);
      await until(() => went.length > 0, "the Mac's own page");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${mac.server_id}/#offer=`))]);
      expect(await pending()).toMatchObject({ confirmed: true, sheet: { server_id: mac.server_id } });
      // no connect tabs, list or banner were left on screen for it: the front page was never drawn signed in
      expect(rendered.map((element) => shellProps(element).state).some((state) => (state.kind === "list" || state.kind === "empty") && state.account?.kind === "signed-in")).toBe(false);
    });

    it("#16: a device a PC already let in signs in again and opens that PC straight away, asking it nothing", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const { server_id, server_public_key } = keyFor();
      const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      // the pairing its first sign-in's approval saved here, kept through the sign-out
      const saved: RelayDevice = { server_id, server_public_key, relay: AP, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone", account: "acct-test" };
      const row = { server_id, label: "Mac", added_at: new Date(Date.now() - 3_600_000).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: null, relay: AP,
        new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date(Date.now() - 3_600_000).toISOString() };
      await returned(deviceStore([saved]), went, [row]);
      await until(() => went.length > 0, "the PC opened");
      expect(went).toEqual([`/s/${server_id}/`]);
      expect(((await pending())?.confirmed === true)).toBe(false);
      expect((shellRoute().join !== undefined)).toBe(false);
    });

    it("#16 (6): a reload of the page a launch's join waits on asks the PC again, with no press", async () => {
      const offer = { v: 1 as const, ...keyFor(), relay: AP, name: "Mac" };
      setShellRoute({ join: offer.server_id });
      setShellRoute({ handoff: await prepareHandoff(browser.accountStore, offer, { sheet: { mode: "join", server_id: offer.server_id, alone: true }, confirmed: true }) });
      const asked: string[] = [];
      await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]), navigate() {},
        open: async (opened) => { asked.push(opened.server_id); throw new MuxProtocolError("auth_failed", "fixture declined"); } }));
      await until(() => asked.length > 0, "the join asked again");
      expect(asked).toEqual([offer.server_id]);
    });

    it("#16: signed in with nothing saved and none of the account's PCs on, the front page says to turn one on, with no tabs", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const pair = generateKeyPair();
      const off = { server_id: deriveServerId(pair.publicKey), label: "Mac", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 864e5).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      await returned(deviceStore([]), went, [off]);
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "empty", waitPc: true, offPc: "Mac" });
    });

    it("#16: an account PC the directory saw lately that its relay check finds off is not asked: the front page says to turn one on", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const pair = generateKeyPair();
      const row = { server_id: deriveServerId(pair.publicKey), label: "Mac", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      await returned(deviceStore([]), went, [row], async () => ({ kind: "offline", reason: "pc" }));
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "empty", waitPc: true, offPc: "Mac" });
      expect(((await pending())?.confirmed === true)).toBe(false);
    });

    it("opens the account's PC this device is not in yet after a sign-in, to join it on its own page, the one seen last first", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const row = (label: string, seenAgo: number | null) => {
        const pair = generateKeyPair();
        return { server_id: deriveServerId(pair.publicKey), label, added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: seenAgo === null ? null : new Date(Date.now() - seenAgo).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      };
      const older = row("Older", 5 * 60_000), recent = row("Recent", 60_000), off = row("Off", null);
      await returned(deviceStore([]), went, [off, older, recent]);
      await until(() => went.length > 0, "the account's PC opened");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${recent.server_id}/#offer=`))]);
      // #16: its join is asked at once, with no press; only its approval lets this device in
      expect(await pending()).toMatchObject({ confirmed: true, sheet: { server_id: recent.server_id } });
    });

    it("stays on the signed-in list when tab storage is unreadable and only an account PC can open", async () => {
      launch();
      sessionStorage.getItem = () => { throw new DOMException("Storage is blocked", "SecurityError"); };
      const row = accountRow(), went: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore([]), ...await registeredSignIn(),
        accountFetch: directoryOf([row]), checkPc: answering(), navigate: (path) => went.push(path) }));
      await until(() => {
        if (went.length) return true;
        const state = last().state;
        return (state.kind === "empty" || state.kind === "list") && state.account?.kind === "signed-in"
          && state.account.pcs?.some((pc) => pc.server_id === row.server_id) === true;
      }, "the eligible PC is listed or opened");
      expect(went).toEqual([]);
      expect(account().pcs?.map((pc) => pc.server_id)).toContain(row.server_id);
    });

    it("opens the account's PC on a cold launch with a stored sign-in and nothing saved here, once both are read", async () => {
      browser.setVisibility("hidden");
      launch();
      const went: string[] = [];
      const pair = generateKeyPair();
      const listed = { server_id: deriveServerId(pair.publicKey), label: "Desk", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      await mountRelayShell(mountFor({
        store: deviceStore([]), navigate: (path) => { went.push(path); }, accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => {
          const path = new URL(String(input)).pathname;
          if (path === "/v1/pcs") return Response.json({ pcs: [listed] });
          return new Response(null, { status: 404 });
        },
      }));
      await until(() => went.length > 0, "the account's PC opened");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${listed.server_id}/#offer=`))]);
    });

    it("starts no join for an account PC when the page moved to another fragment during the launch's check of it", async () => {
      launch();
      const went: string[] = [];
      const pair = generateKeyPair();
      const listed = { server_id: deriveServerId(pair.publicKey), label: "Desk", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      const checking = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
      let navigated = false;
      // the mount waits on the launch, and so on the check this test holds
      const mounted = mountRelayShell(mountFor({
        store: deviceStore([]), navigate: (path) => { went.push(path); }, navigatedSinceEntry: () => navigated, accountStore, accountService: SERVICE, accountProviders: ["github"],
        checkPc: async () => { checking.resolve(); await answer.promise; return { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; },
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs" ? Response.json({ pcs: [listed] }) : new Response(null, { status: 404 }),
      }));
      await checking.promise;
      // a fragment or Back while the check runs, which leaves the screen as it was
      navigated = true;
      answer.resolve();
      await mounted;
      await until(() => went.length > 0 || last().state.kind !== "connecting", "the check's end");
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "empty" });
    });

    it("goes on to the join card of an account PC this device is not in yet when every saved PC is off", async () => {
      launch();
      const went: string[] = [];
      const pair = generateKeyPair();
      const listed = { server_id: deriveServerId(pair.publicKey), label: "Office", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      await mountRelayShell(mountFor({
        store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => { went.push(path); }, checkPc: answering(["a".repeat(32)]),
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs" ? Response.json({ pcs: [listed] }) : new Response(null, { status: 404 }),
      }));
      await until(() => went.length > 0, "the account PC's join card");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${listed.server_id}/#offer=`))]);
    });

    it("goes on to an account PC's join card when the saved PC a launch opened turned out off on its own page", async () => {
      // the tab's launch is past (ovis-launched): only the mark the off PC's page left sends the front page on
      setShellRoute({ tried: ["a".repeat(32)] });
      const went: string[] = [];
      const pair = generateKeyPair();
      const listed = { server_id: deriveServerId(pair.publicKey), label: "Office", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const accountStore = memoryAccountStore();
      await issueLaunch(accountStore, { resume: true });
      await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      await mountRelayShell(mountFor({
        store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => { went.push(path); },
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs" ? Response.json({ pcs: [listed] }) : new Response(null, { status: 404 }),
      }));
      await until(() => went.length > 0, "the account PC's join card");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${listed.server_id}/#offer=`))]);
      expect((shellRoute().resume !== undefined)).toBe(false);
    });

    it("takes a just-added account PC no device is in yet to its new-PC card, typing the number its screen shows", async () => {
      launch();
      const went: string[] = [];
      const pair = generateKeyPair();
      const fresh = { server_id: deriveServerId(pair.publicKey), label: "Fresh", added_at: new Date(Date.now() - 60_000).toISOString(), last_seen_at: null, public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const accountStore = memoryAccountStore();
      await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
      await mountRelayShell(mountFor({
        store: deviceStore([]), navigate: (path) => { went.push(path); }, accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => new URL(String(input)).pathname === "/v1/pcs" ? Response.json({ pcs: [fresh] }) : new Response(null, { status: 404 }),
      }));
      await until(() => went.length > 0, "the new PC's card");
      expect((await pending())?.sheet).toMatchObject({ mode: "new", server_id: fresh.server_id, alone: true });
      expect(((await pending())?.typed ? (await pending())?.sheet?.server_id : undefined)).toBe(fresh.server_id);
    });

    it("opens no account PC once Cancel was pressed on the launch's wait for the account's PCs", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const pair = generateKeyPair();
      const listed = { server_id: deriveServerId(pair.publicKey), label: "Desk", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const directory = Promise.withResolvers<Response>();
      const accountStore = memoryAccountStore();
      const entryUrl = await signInReturnUrl(accountStore);
      const mounted = mountRelayShell(mountFor({
        entryUrl, store: deviceStore([]), navigate: (path) => { went.push(path); },
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => {
          const path = new URL(String(input)).pathname;
          if (path === "/v1/pcs") return directory.promise;
          if (["/v1/devices/challenge", "/v1/providers"].includes(path)) return new Response(null, { status: 404 });
          return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, account: "acct-test", provider: "github" });
        },
      }));
      await until(() => rendered.length > 0 && last().state.kind === "connecting", "the launch's wait for the account's PCs");
      last().onCancel();
      directory.resolve(Response.json({ pcs: [listed] }));
      await mounted;
      await drain();
      expect(went).toEqual([]);
      expect(last().state.kind).not.toBe("connecting");
    });

    it("#16: a slow account read keeps the launch's card, never the connect tabs, and asks the PC once the read lands", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const pair = generateKeyPair();
      const listed = { server_id: deriveServerId(pair.publicKey), label: "Desk", added_at: new Date(Date.now() - 864e5).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(), public_key: Buffer.from(pair.publicKey).toString("hex"), relay: AP };
      const directory = Promise.withResolvers<Response>();
      const accountStore = memoryAccountStore();
      const entryUrl = await signInReturnUrl(accountStore);
      jest.useFakeTimers();
      const mounted = mountRelayShell(mountFor({
        entryUrl, store: deviceStore([]), navigate: (path) => { went.push(path); },
        accountStore, accountService: SERVICE, accountProviders: ["github"],
        accountFetch: async (input) => {
          const path = new URL(String(input)).pathname;
          if (path === "/v1/pcs") return directory.promise;
          if (["/v1/devices/challenge", "/v1/providers"].includes(path)) return new Response(null, { status: 404 });
          return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, account: "acct-test", provider: "github" });
        },
      }));
      await until(() => rendered.length > 0 && last().state.kind === "connecting", "the launch's wait for the account's PCs");
      jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS * 3);
      await drain();
      expect(last().state.kind).toBe("connecting");
      directory.resolve(Response.json({ pcs: [listed] }));
      await mounted;
      jest.useRealTimers();
      await until(() => went.length > 0, "the PC's own page");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${listed.server_id}/#offer=`))]);
    });

    const directoryRow = (server_id: string, newFor: number | null) => ({ server_id, label: "Desk PC", added_at: new Date().toISOString(), last_seen_at: null, public_key: null, relay: AP,
      new_until: newFor === null ? null : new Date(Date.now() + newFor).toISOString() });
    const signedInLaunch = async (store: ShellDeviceStore, last: string, accountFetch: NonNullable<RelayShellMount["accountFetch"]>, checkPc = answering()): Promise<string[]> => {
      launch();
      const accountStore = memoryAccountStore();
      await accountStore.set("last_pc", last);
      await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000, sign_in_id: "launch-test" });
      const went: string[] = [];
      await mountRelayShell(mountFor({ store, navigate: (path) => { went.push(path); }, accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch, checkPc }));
      return went;
    };

    // security-triage ruling (a): a launch reopens only a pairing this device made by hand, whatever the account service says
    it("C3: a launch never opens a PC that only an account introduction saved here, and still opens one paired by hand", async () => {
      const [introduced, byHand] = await pcs("c".repeat(32), "d".repeat(32));
      // the PC opened last is gone (forgotten): the fallback must not be the introduced one
      expect(await signedInLaunch(deviceStore([{ ...introduced!, introduced_at: Date.now() }]), "e".repeat(32), async () => new Response(null, { status: 503 }))).toEqual([]);
      expect(await signedInLaunch(deviceStore([{ ...introduced!, introduced_at: Date.now() }, byHand!]), "e".repeat(32), async () => new Response(null, { status: 503 }))).toEqual([`/s/${"d".repeat(32)}/`]);
    });

    it("C3: a launch whose account list read fails still reopens the PC this device paired with by hand", async () => {
      const id = "a".repeat(32), store = deviceStore(await pcs(id)), unavailable = async () => new Response(null, { status: 503 });
      expect(await signedInLaunch(store, id, unavailable)).toEqual([`/s/${id}/`]);
      expect(await signedInLaunch(store, id, unavailable, async () => ({ kind: "offline", reason: "relay" }))).toEqual([]);
    });

    it("C3: a launch never opens a PC this device reaches only through the account with no key it can check, the list read failing or not", async () => {
      // after a one-press add of PC X elsewhere, this device has no saved pairing for X: nothing makes one without a hand action here
      const account = "b".repeat(32);
      expect(await signedInLaunch(deviceStore([]), account, async (input) => new URL(String(input)).pathname === "/v1/pcs" ? Response.json({ pcs: [directoryRow(account, 3_600_000)] }) : new Response(null, { status: 404 }))).toEqual([]);
      expect(await signedInLaunch(deviceStore([]), account, async () => new Response(null, { status: 503 }))).toEqual([]);
      expect(last().state.kind).toBe("empty");
    });

    // security-triage ruling t13r (b): an account-only PC opens by itself only when its listing is confirmed, it is past its
    // new window, and it is not introduction-only
    const accountOnlyLaunch = async (row: ReturnType<typeof accountRow>, saved: RelayDevice[] = []) => {
      launch();
      const went: string[] = [], asked: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore(saved), navigate: (path) => { went.push(path); }, ...await registeredSignIn(), accountFetch: directoryOf([row]),
        checkPc: async (device) => { asked.push(device.server_id); return { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; } }));
      // the launch ends on a page it leaves for, or on the front page once the account's PCs are read
      await until(() => went.length > 0 || (rendered.length > 0 && ["list", "empty"].includes(last().state.kind)), "the launch's end");
      return { went, asked, bare: `/s/${row.server_id}/` };
    };

    it("puts up no join card for an account-only PC the launch's own check just found off", async () => {
      launch();
      const row = accountRow();
      const went: string[] = [], asked: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore([]), navigate: (path) => { went.push(path); }, ...await registeredSignIn(), accountFetch: directoryOf([row]),
        checkPc: async (device) => { asked.push(device.server_id); return { kind: "offline", reason: "pc" }; } }));
      await until(() => went.length > 0 || (rendered.length > 0 && ["list", "empty"].includes(last().state.kind)), "the launch's end");
      expect([went, asked]).toEqual([[], [row.server_id]]);
      expect((shellRoute().join !== undefined)).toBe(false);
    });

    it("pcOpenability stale_read: Check again opens no account-only PC by the account key from the rows a failed read of the account kept", async () => {
      launch();
      const row = accountRow();
      let failing = false, on = false;
      const went: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore([]), navigate: (path) => { went.push(path); }, ...await registeredSignIn(),
        accountFetch: async (input) => new URL(String(input)).pathname !== "/v1/pcs" ? new Response(null, { status: 404 }) : failing ? new Response(null, { status: 503 }) : Response.json({ pcs: [row] }),
        checkPc: async () => on ? { kind: "answered", route: "relay", relay: AP, rttMs: 20 } : { kind: "offline", reason: "pc" } }));
      await until(() => rendered.length > 0 && ["list", "empty"].includes(last().state.kind), "the front page");
      expect(went).toEqual([]);
      // the account's PCs are read again and that read fails: the rows from before stay listed, with the error
      failing = true;
      await last().onRefreshAccount?.();
      await until(() => { const state = last().state; return (state.kind === "list" || state.kind === "empty") && state.account?.kind === "signed-in" && state.account.error !== null; }, "the failed read");
      on = true;
      last().onFindPc?.();
      await drain();
      expect(went).not.toContain(`/s/${row.server_id}/`);
    });

    it("t13r: a launch opens an account-only PC whose listing is confirmed and whose new window has passed, through its own page", async () => {
      const row = accountRow();
      const { went, asked } = await accountOnlyLaunch(row);
      // its own page, which opens it through the account key: never the join card a press would need
      expect([went, asked]).toEqual([[`/s/${row.server_id}/`], [row.server_id]]);
      expect(shellRoute().launchedPc).toBe(row.server_id);
    });

    it.each([
      ["its listing is unconfirmed (the PC never pulled this account's mailbox)", () => ({ row: accountRow({ last_seen_at: null }), saved: [] as RelayDevice[] })],
      ["it is inside its new window", () => ({ row: accountRow({ new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date().toISOString() }), saved: [] as RelayDevice[] })],
      ["its new window does not parse (it may still be inside it)", () => ({ row: accountRow({ new_until: "not a date" }), saved: [] as RelayDevice[] })],
    ])("C3: a launch never opens an account-only PC when %s", async (_case, make) => {
      const { row, saved } = make();
      const { went, bare } = await accountOnlyLaunch(row, saved);
      // #16: it may be asked to let this device in (its join, on its own page), never opened by the account's key
      expect(went).not.toContain(bare);
      expect(went.every((path) => path.startsWith(`${bare}#offer=`))).toBe(true);
    });

    it("C3: a launch never opens an account-only PC the account still lists inside its new window, with this device's clock 48 hours ahead", async () => {
      const row = accountRow({ new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date().toISOString() });
      setSystemTime(new Date(Date.now() + 48 * 3_600_000));
      try {
        const { went, bare } = await accountOnlyLaunch(row);
        expect(went).not.toContain(bare);
        expect(went.every((path) => path.startsWith(`${bare}#offer=`))).toBe(true);
      } finally { setSystemTime(); }
    });

    it("puts up the sheet of a new PC this device may sign in to by the account's key and asks it nothing; one press there opens it by that key", async () => {
      launch();
      const row = accountRow({ new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date().toISOString() });
      const signIn = await registeredSignIn();
      const went: string[] = [], attempts: boolean[] = [];
      let apps = 0;
      class Admitted extends RelayTransport { override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; } }
      const load = (entryUrl: string) => mountRelayShell(mountFor({ entryUrl, store: deviceStore([]), shellVersion: "1.0.0", navigate: (path) => { went.push(path); }, ...signIn,
        accountFetch: directoryOf([row]), checkPc: answering(), pendingPush: { get: async () => undefined, clear: async () => {} },
        open: async (offer, options) => { attempts.push(options?.accountOpensAll === true); return new Admitted(offer); },
        renderApp: () => { apps++; return { render() {}, unmount() {} }; } }));
      /** what work that signs (the account's read) settles on, looked at again after each round of it */
      const settles = async (holds: () => boolean, what: string): Promise<void> => {
        for (let round = 0; round < 50 && !holds(); round++) await settleSigned();
        if (!holds()) throw new Error(`gave up waiting for ${what}`);
      };
      await load("https://app.ovis.sh/");
      await settles(() => went.length > 0, "the launch's end");
      expect(went).toEqual([expect.stringMatching(new RegExp(`^/s/${row.server_id}/#offer=`))]);
      // nothing asked by itself: no join its page would send at once, no launch card waiting on the PC's Allow
      expect({ attempts, confirmed: ((await pending())?.confirmed === true), card: (shellRoute().join !== undefined) }).toEqual({ attempts: [], confirmed: false, card: false });
      // the PC's own page: its sheet, which opens nothing and sends nothing by itself
      await load(`https://app.ovis.sh${went[0]}`);
      await settles(() => { const { state } = last(); return state.kind === "confirm" && state.account === "listed"; }, "the sheet, read");
      expect({ attempts, apps, launchJoin: last().launchJoin, sheet: last().sheetJoin }).toEqual({ attempts: [], apps: 0, launchJoin: false, sheet: expect.objectContaining({ mode: "join", server_id: row.server_id }) });
      last().onPair();
      await settles(() => apps === 1, "the app");
      expect(attempts).toEqual([true]);
    });

    it.each(["unconfirmed", "introduced_only"] as const)("new-PC launch: shows a press-only sheet without sending a join when %s", async (reason) => {
      launch();
      const row = accountRow({
        new_until: new Date(Date.now() + 3_600_000).toISOString(),
        ...(reason === "unconfirmed" ? { last_seen_at: null } : {}),
      });
      const [introduced] = reason === "introduced_only" ? await pcs(row.server_id) : [];
      const store = deviceStore(introduced === undefined ? [] : [{
        ...introduced, device_id: null, introduced_at: Date.now(),
        server_public_key: exportPublicKey(Buffer.from(row.public_key, "hex")),
      }]);
      const destination = Promise.withResolvers<string>();
      const signIn = await registeredSignIn();
      const attempts: RelayTransportOptions[] = [];
      const load = (entryUrl: string) => mountRelayShell(mountFor({
        entryUrl, store, ...signIn, accountFetch: directoryOf([row]), checkPc: answering(),
        navigate: destination.resolve,
        open: async (_offer, options) => { attempts.push(options ?? {}); throw new Error("no open before a press"); },
      }));
      await load("https://app.ovis.sh/");
      const path = await destination.promise;
      expect(path.startsWith(`/s/${row.server_id}/#offer=`)).toBe(true);
      expect(await pending()).toMatchObject({ sheet: { mode: "join", server_id: row.server_id } });
      expect((await pending())?.confirmed).toBeUndefined();
      expect(shellRoute().join).toBeUndefined();
      await load(`https://app.ovis.sh${path}`);
      expect(last().state.kind).toBe("confirm");
      expect(last().sheetJoin).toMatchObject({ mode: "join", server_id: row.server_id });
      expect(attempts).toEqual([]);
    }, 5_000);

    it("C3: a launch never opens an account-listed PC that only an account introduction saved here", async () => {
      const row = accountRow();
      const [introduced] = await pcs(row.server_id);
      const { went, asked, bare } = await accountOnlyLaunch(row, [{ ...introduced!, introduced_at: Date.now() }]);
      expect([asked, went.includes(bare)]).toEqual([[], false]);
    });

    it("t13r: a launch opens an account-only PC added before this device joined as it opens any other, with no notice to close first", async () => {
      const row = accountRow({ admitted_at: new Date(Date.now() - 3 * 864e5).toISOString(), admitted_before_you: true });
      const { went, asked, bare } = await accountOnlyLaunch(row);
      expect([went, asked]).toEqual([[bare], [row.server_id]]);
    });

    it("opens nothing after a refused or cancelled sign-in, whose reason the sign-in screen says", async () => {
      browser.setVisibility("hidden");
      const went: string[] = [];
      const accountStore = memoryAccountStore();
      const entryUrl = await signInReturnUrl(accountStore, "error=access_denied");
      await mountRelayShell(mountFor({
        entryUrl, store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => { went.push(path); },
        accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }),
      }));
      expect(went).toEqual([]);
      expect(last().state).toMatchObject({ kind: "list", account: { kind: "signed-out" } });
    });

    it("leaves a page that moved while the saved pairings were read where it was taken", async () => {
      launch();
      const went: string[] = [];
      await mountRelayShell(mountFor({ store: deviceStore(await pcs("a".repeat(32))), navigate: (path) => { went.push(path); }, navigatedSinceEntry: () => true }));
      expect(went).toEqual([]);
    });

    it("opens Add a PC for a front page entered at /#add, and never on a PC's own page", async () => {
      await mountRelayShell(mountFor({ store: deviceStore([]), entryUrl: "https://app.ovis.sh/#add" }));
      expect(last().addEntry).toBe(true);
      await mountRelayShell(mountFor({ store: deviceStore([]), entryUrl: "https://app.ovis.sh/" }));
      expect(last().addEntry).toBe(false);
    });

    it("stays on a front page that came with a fragment, or after a PC's own page in this tab", async () => {
      const went: string[] = [];
      const store = deviceStore(await pcs("a".repeat(32)));
      launch();
      await mountRelayShell(mountFor({ store, entryUrl: "https://app.ovis.sh/#pane=w1", navigate: (path) => { went.push(path); } }));
      launch();
      await mountRelayShell(mountFor({ store: deviceStore([]), entryUrl: `https://app.ovis.sh/s/${"a".repeat(32)}/` }));
      await mountRelayShell(mountFor({ store, navigate: (path) => { went.push(path); }, checkPc: answering() }));
      expect(went).toEqual([]);
    });
  });

  describe("a PC page whose PC goes away", () => {
    class Admitted extends RelayTransport {
      back = false;
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
      override get route() { return this.back ? "relay" as const : undefined; }
      override async fetch() { return Response.json({ managed: false }); }
    }
    /** this PC's page with its app open, and the PCs saved beside it */
    const opened = async (others: readonly string[], checkPc: RelayShellMount["checkPc"], { saved = (rows: RelayDevice[]) => rows, mount = {}, identity = keyFor() }: { saved?: (rows: RelayDevice[]) => RelayDevice[]; mount?: Partial<RelayShellMount>; identity?: ReturnType<typeof keyFor> } = {}) => {
      const { server_id, server_public_key } = identity;
      const [mine, ...rest] = await pcs(server_id, ...others);
      const transport = new Admitted({ v: 1, server_id, server_public_key, relay: AP });
      let options: RelayTransportOptions | undefined;
      const moves: string[] = [];
      let apps = 0;
      await mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${server_id}/`, store: deviceStore(saved([{ ...mine!, server_public_key }, ...rest])), shellVersion: "1.0.0", checkPc,
        open: async (_offer, given) => { options = given; return transport; }, replace: (path) => { moves.push(path); },
        renderApp: () => { apps++; return { render() {}, unmount() {} }; }, pendingPush: { get: async () => undefined, clear: async () => {} }, ...mount,
      }));
      await until(() => apps === 1, "the app");
      const away = options?.onPcAway;
      if (away === undefined) throw new Error("the transport was given no way to say its PC went away");
      return { server_id, transport, moves, away };
    };

    it("the native change-PC handoff carries the still-connected PC into Your PCs before a sweep", async () => {
      const page = await opened([], answering());
      try {
        // No fresh check is kept. Only the carrier that is up as the phone leaves is evidence.
        expect(keptFinding(page.server_id, null)).toBeUndefined();
        page.transport.back = true;
        window.dispatchEvent(new Event("ovis-page-leaving"));
        expect(keptFinding(page.server_id, null)).toMatchObject({ kind: "answered", route: "relay" });
      } finally { page.transport.close(); }
    });

    /** Open the account-only PC, then show the signed-in list in this tab. No probe supplies its session's answer. */
    const sessionToMyPcs = async (checkPc: NonNullable<RelayShellMount["checkPc"]>) => {
      const live = accountRow({ label: "Opened" }), other = accountRow({ label: "Unchecked" });
      const mount = { ...await registeredSignIn(), store: deviceStore([]), accountFetch: directoryOf([live, other]) };
      const pc = await opened([], answering(), { mount, identity: { server_id: live.server_id, server_public_key: exportPublicKey(Buffer.from(live.public_key, "hex")) } });
      pc.transport.back = true;
      window.dispatchEvent(new (window.Event ?? Event)("pagehide"));
      rendered.length = 0;
      await mountRelayShell(mountFor({ ...mount, entryUrl: "https://app.ovis.sh/#my-pcs", checkPc }));
      return { live, other, transport: pc.transport };
    };

    it("My PCs first shows this tab's answered relay session On even with no sweep budget left", async () => {
      const page = openPage("https://app.ovis.sh/#my-pcs");
      try {
        Object.defineProperty(navigator, "locks", { configurable: true, value: sweepLocks() });
        const spent: [string, number][] = Array.from({ length: CHECK_PCS }, (_, i) => [String(i), Date.now()]);
        window.localStorage.setItem("ovis-pc-check-opened", JSON.stringify(spent));
        const probes: string[] = [];
        const { live, transport } = await sessionToMyPcs(async pc => { probes.push(pc.server_id); return { kind: "offline", reason: "pc" }; });
        try {
          const first = rendered.find(element => {
            const { state } = shellProps(element);
            return (state.kind === "empty" || state.kind === "list") && state.account?.kind === "signed-in"
              && state.account.pcs?.some(pc => pc.server_id === live.server_id);
          });
          await page.render(first);
          expect(page.one(`.my-pcs a[href="/s/${live.server_id}/"] .my-pc-state`).textContent).toBe("On");
          expect(probes).toEqual([]);
          expect(recentStarts()).toEqual(spent);
        } finally { transport.close(); }
      } finally { await page.close(); }
    });

    it("My PCs sign-in sweep charges only the unchecked PC, not this tab's answered relay session", async () => {
      const { live, other, transport } = await sessionToMyPcs(async () => ({ kind: "answered", route: "relay", rttMs: 2 }));
      try {
        await until(() => last().pcStatus?.get(other.server_id)?.kind === "answered", "the sign-in sweep's unchecked PC");
        expect(recentStarts().map(([id]) => id)).toEqual([other.server_id]);
        expect(last().pcStatus?.get(live.server_id)?.kind).toBe("answered");
      } finally { transport.close(); }
    });

    it("moves to the first other saved PC that answers once the relay has nobody for this one, leaving the page as the app replaces it", async () => {
      const [b, c] = ["b".repeat(32), "c".repeat(32)];
      const seen: string[] = [];
      window.addEventListener("ovis-page-leaving", () => { seen.push("leaving"); });
      const page = await opened([b, c], answering([b]));
      page.away();
      await until(() => page.moves.length > 0, "the move");
      expect([...seen, ...page.moves]).toEqual(["leaving", `/s/${c}/`]);
      // the PC it lands on is opened as a launch would: off by then, the launch goes on without this one
      expect([shellRoute().launchedPc, shellRoute().tried]).toEqual([c, [page.server_id]]);
      page.transport.close();
    });

    it("keeps Off for this page's PC once the relay has nobody for it, over the answer kept while it was open, and moves on", async () => {
      const [b, c] = ["b".repeat(32), "c".repeat(32)];
      try {
        const page = await opened([b, c], answering([b]));
        // open, this page kept that its PC answered; it dies: every other page of this browser must not read it On
        keepFinding(page.server_id, { kind: "answered", route: "relay", rttMs: 0 }, null);
        page.away();
        await until(() => page.moves.length > 0, "the move");
        expect([page.moves, keptFinding(page.server_id, null)?.kind]).toEqual([[`/s/${c}/`], "offline"]);
        page.transport.close();
      } finally { dropKeptPcFacts(); }
    });

    it("never moves to a PC whose open a page of this browser saw fail, though its check answers, and stays when none is left", async () => {
      const [b, c] = ["b".repeat(32), "c".repeat(32)];
      keepOpenFailure(c, "pc-unresponsive");
      try {
        const asked: string[] = [];
        const page = await opened([b, c], async (device) => { asked.push(device.server_id); return device.server_id === b ? { kind: "offline", reason: "pc" } : { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; });
        page.away();
        await drain();
        expect([asked, page.moves]).toEqual([[b], []]);
        page.transport.close();
      } finally { dropKeptPcFacts(); }
    });

    it("never moves to a PC that only an account introduction saved here", async () => {
      const asked: string[] = [];
      const page = await opened(["b".repeat(32)], async (device) => { asked.push(device.server_id); return { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; },
        { saved: ([mine, other]) => [mine!, { ...other!, introduced_at: Date.now() }] });
      page.away();
      await drain();
      expect([asked, page.moves]).toEqual([[], []]);
      page.transport.close();
    });

    it("moves on when the account's read hangs: the move waits for it no longer than a read may take", async () => {
      const b = "b".repeat(32);
      let reads = 0;
      const page = await opened([b], answering(), { mount: { ...await registeredSignIn(), accountFetch: async (input) => {
        if (new URL(String(input)).pathname !== "/v1/pcs") return new Response(null, { status: 404 });
        reads++;
        return new Promise<Response>(() => {});
      } } });
      jest.useFakeTimers();
      page.away();
      await drain();
      expect(reads).toBeGreaterThan(0);
      expect(page.moves).toEqual([]);
      jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
      await until(() => page.moves.length > 0, "the move");
      expect(page.moves).toEqual([`/s/${b}/`]);
      page.transport.close();
    });

    it("moves to an account-only PC this device may open by itself, and never to one inside its new window", async () => {
      const fresh = accountRow({ new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: new Date().toISOString() }), old = accountRow();
      const asked: string[] = [];
      const page = await opened([], async (device) => { asked.push(device.server_id); return { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; },
        { mount: { ...await registeredSignIn(), accountFetch: directoryOf([fresh, old]) } });
      page.away();
      await until(() => page.moves.length > 0, "the move");
      expect([page.moves, asked]).toEqual([[`/s/${old.server_id}/`], [old.server_id]]);
      page.transport.close();
    });

    it("stays when no other PC answers, asks again only after a sweep's gap, and stays when its PC comes back during the checks", async () => {
      const [b, c] = ["b".repeat(32), "c".repeat(32)];
      const asked: string[] = [];
      const quiet = await opened([b, c], async (device) => { asked.push(device.server_id); return { kind: "offline", reason: "pc" }; });
      quiet.away();
      await until(() => asked.length === 2, "both checks");
      await drain();
      quiet.away();
      await drain();
      expect([asked, quiet.moves]).toEqual([[b, c], []]);
      quiet.transport.close();

      let page: Awaited<ReturnType<typeof opened>> | undefined;
      page = await opened([b], async () => { if (page) page.transport.back = true; return { kind: "answered", route: "relay", relay: AP, rttMs: 20 }; });
      page.away();
      await until(() => page?.transport.back === true, "the check");
      await drain();
      expect(page.moves).toEqual([]);
      page.transport.close();
    });
  });

  it("returns admitted version observations to the dashboard and clears outdated on newer admission", async () => {
    browser.setVisibility("hidden");
    const offer = { v: 1 as const, ...keyFor(), relay: AP };
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const store = deviceStore([{ ...offer, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" }]);
    const accountStore = memoryAccountStore();
    await accountStore.set("session", { service: SERVICE, account: "acct-test", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    class Admitted extends RelayTransport {
      version = "0.0.1";
      override get server() { return { version: this.version, relayProtocol: RELAY_PROTOCOL }; }
      override async fetch() { return Response.json({ managed: false }); }
    }
    const transport = new Admitted(offer);
    const front = mountFor({ store, accountStore, accountService: SERVICE, accountProviders: ["github"], accountFetch: async () => Response.json({ pcs: [] }) });
    await mountRelayShell(front);
    expect(account().pcs?.[0]).toMatchObject({ paired: true, offline: false, outdated: false });
    await mountRelayShell(mountFor({ store, entryUrl: `https://app.ovis.sh/s/${offer.server_id}/`, shellVersion: "1.0.0", open: async () => transport }));
    await mountRelayShell(front);
    expect(account().pcs?.[0]).toMatchObject({ paired: true, outdated: true });
    transport.version = "1.0.0";
    await mountRelayShell(mountFor({ store, entryUrl: `https://app.ovis.sh/s/${offer.server_id}/`, shellVersion: "1.0.0", open: async () => transport,
      renderApp: () => ({ render() {}, unmount() {} }), pendingPush: { get: async () => undefined, clear: async () => {} } }));
    await mountRelayShell(front);
    expect(account().pcs?.[0]).toMatchObject({ paired: true, offline: false, outdated: false });
    transport.close();
  });

  it("C3: a PC only an account introduction saved is never opened by a launch; opened here by hand once, the next launch reopens it", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP };
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const rows: RelayDevice[] = [{ ...offer, device_id: "introduced", private_key: key.privateKey, public_spki: "fixture", label: "Phone", introduced_at: Date.now() }];
    const store = deviceStore(rows);
    const launch = async (): Promise<string[]> => {
      sessionStorage.removeItem("ovis-launched"); setShellRoute({ visited: undefined });
      const went: string[] = [];
      await mountRelayShell(mountFor({ store, checkPc: answering(), navigate: (path) => { went.push(path); } }));
      return went;
    };
    expect(await launch()).toEqual([]);
    expect(last().state.kind).toBe("list");
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
      override async fetch() { return Response.json({ managed: false }); }
    }
    const transport = new Admitted(offer);
    // the person opens its page by hand (a tap on its row navigates there)
    await mountRelayShell(mountFor({ store, entryUrl: `https://app.ovis.sh/s/${offer.server_id}/`, shellVersion: "1.0.0", open: async () => transport,
      renderApp: () => ({ render() {}, unmount() {} }), pendingPush: { get: async () => undefined, clear: async () => {} } }));
    await untilStored(() => rows[0]?.introduced_at === undefined);
    expect(await launch()).toEqual([`/s/${offer.server_id}/`]);
    transport.close();
  });

  it("PADD-8: a Forget during the hand open of an introduced PC is not undone by marking it chosen", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP };
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const rows: RelayDevice[] = [{ ...offer, device_id: "introduced", private_key: key.privateKey, public_spki: "fixture", label: "Phone", introduced_at: Date.now() }];
    const base = deviceStore(rows);
    // the person forgets the PC right as its page opens: the read the marker write starts from still sees it
    const writes: string[] = [];
    const store: ShellDeviceStore = { ...base, async update(serverId, change, source) {
      const existing = rows.find((row) => row.server_id === serverId);
      const marks = existing?.introduced_at !== undefined && change(existing).introduced_at === undefined;
      if (!marks) return base.update(serverId, change, source);
      // the person forgets the PC right as the write that marks it chosen runs
      await base.remove(serverId);
      const next = change(undefined);
      writes.push(next.server_id);
      rows.push(next);
      return next;
    } };
    class Admitted extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
      override async fetch() { return Response.json({ managed: false }); }
    }
    const transport = new Admitted(offer);
    await mountRelayShell(mountFor({ store, entryUrl: `https://app.ovis.sh/s/${offer.server_id}/`, shellVersion: "1.0.0", open: async () => transport,
      renderApp: () => ({ render() {}, unmount() {} }), pendingPush: { get: async () => undefined, clear: async () => {} } }));
    await drain();
    await settleSigned();
    // nothing wrote the forgotten row back
    expect(rows).toEqual([]);
    expect(writes).toEqual([]);
    transport.close();
  });

  it("closes an admitted result that arrives after Cancel without rendering it", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP };
    const result = Promise.withResolvers<RelayTransport>();
    const began = Promise.withResolvers<void>();
    let closed = false;
    class Late extends RelayTransport { override close() { closed = true; super.close(); } }
    const opened = new Late(offer);
    await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store: deviceStore([]),
      navigate() {}, open: async () => { began.resolve(); return result.promise; } }));
    last().onPair();
    await began.promise;
    last().onCancel();
    const count = rendered.length;
    result.resolve(opened);
    await drain();
    expect(closed).toBe(true);
    expect(rendered).toHaveLength(count);
  });

  it("continues a confirmed typed-code offer in scope once without retaining its code", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP, code: "123456" };
    const paths: string[] = [];
    const settings = mountFor({ store: deviceStore([]), navigate: (path) => paths.push(path), findByCode: async () => offer });
    await mountRelayShell(settings);
    last().onCodeStart(); last().onCodeSubmit("typed-secret");
    await until(() => last().state.kind === "code-compare", "code comparison");
    last().onCodeMatch(); last().onCodeMatch();
    await until(() => paths.length === 1, "the confirmed offer handoff");
    expect(paths).toHaveLength(1);
    expect([...browser.sessionStore.values()].join()).not.toMatch(/typed-secret|123456/);
    let attempts = 0;
    await mountRelayShell({ ...settings, entryUrl: new URL(paths[0]!, window.location.origin).href, open: async () => { attempts++; throw new MuxProtocolError("auth_failed", "spent"); } });
    await drain();
    expect(attempts).toBe(1);
    await mountRelayShell({ ...settings, entryUrl: new URL(paths[0]!, window.location.origin).href });
    expect(last().state.kind).toBe("confirm");
  });

  it("offers a fresh approval request after a typed-code decline, without admitting the device", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP, code: "123456" };
    const store = deviceStore([]);
    setShellRoute({ handoff: await prepareHandoff(browser.accountStore, offer, { confirmed: true, codeTyped: true }) });
    const requests: AbortSignal[] = [];
    const reply = Promise.withResolvers<void>();
    await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store,
      open: async (_offer, options) => {
        requests.push(options!.signal!);
        options!.keyProof!("ABCD-EFGH");
        if (requests.length === 2) await reply.promise;
        throw new MuxProtocolError("auth_failed", KEY_APPROVAL_CAUSES.declined);
      },
    }));
    await until(() => last().state.kind === "failed", "PC declined");
    expect(last().state).toMatchObject({ kind: "failed", failure: "pair-declined" });
    expect(renderToStaticMarkup(<SettingsProvider><RelayShellCardContent props={last()} /></SettingsProvider>)).toMatch(/<button[^>]*>Try again<\/button>/);
    last().onRetry();
    await until(() => requests.length === 2, "second request reached the PC");
    expect(requests[0]?.aborted).toBe(true);
    expect(requests[1]?.aborted).toBe(false);
    expect(last().state).toMatchObject({ kind: "connecting", keyFingerprint: "ABCD-EFGH" });
    expect(await store.list()).toEqual([]);
    reply.resolve();
    await until(() => last().state.kind === "failed", "second refusal");
    expect(await store.list()).toEqual([]);
  });

  it("looks a typed code up on the relay its page's ovis-relay meta names, and on Ovis's own without one", async () => {
    const offer = { v: 1 as const, ...keyFor(), relay: AP, code: "123456" };
    const asked: (string | undefined)[] = [];
    const findByCode: typeof offerFromCode = async (_code, options) => { asked.push(options?.relay); return offer; };
    const page = globalThis.document as unknown as { querySelector: (selector: string) => unknown };
    for (const codeRelay of ["wss://relay.example.test", undefined]) {
      page.querySelector = (selector) => codeRelay !== undefined && selector === 'meta[name="ovis-relay"]' ? { getAttribute: (name: string) => name === "content" ? codeRelay : null } : null;
      await mountRelayShell(mountFor({ store: deviceStore([]), navigate() {}, findByCode }));
      last().onCodeStart(); last().onCodeSubmit("ABCDE-FGHJK");
      await until(() => last().state.kind === "code-compare", "code comparison");
    }
    expect(asked).toEqual(["wss://relay.example.test", undefined]);
  });

  it("returns from code entry in place without discarding the caller's view", async () => {
    const paths: string[] = [];
    await mountRelayShell(mountFor({ store: deviceStore([]), navigate: (path) => paths.push(path) }));
    last().onCodeStart();
    last().onCancel();
    await drain();
    expect(last().state.kind).toBe("empty");
    expect(paths).toEqual([]);
  });

  it("returns to the chosen list if Ask again cannot save its restart ticket", async () => {
    const identity = keyFor(), [row] = await pcs(identity.server_id);
    const base = memoryAccountStore(), paths: string[] = [];
    const accountStore: AccountStore = { ...base, async update(name, change) {
      if (name === "launch_commands") throw new Error("store unavailable");
      return base.update(name, change);
    } };
    await mountRelayShell(mountFor({ accountStore, store: deviceStore([{ ...row!, ...identity }]),
      entryUrl: `https://app.ovis.sh/s/${identity.server_id}/`, navigate: (path) => paths.push(path),
      open: async () => { throw new MuxProtocolError("auth_revoked", ""); },
    }));
    expect(last().state).toMatchObject({ kind: "failed", failure: "revoked" });
    await last().onAskAgain?.();
    expect(paths).toEqual(["/"]);
    // no resume ticket, and the tab's one launch is spent: the front page it goes to opens no PC
    expect(shellRoute().resume).toBeUndefined();
    expect(browser.sessionStore.get("ovis-launched")).toBe("1");
  }, 5000);

  it("keeps a PC that removed this device as a named removal when its first open forgets the pairing, so its row outlives the keys", async () => {
    const identity = keyFor(), [row] = await pcs(identity.server_id);
    const devices = [{ ...row!, ...identity, name: "Rm" }];
    await mountRelayShell(mountFor({ store: deviceStore(devices), entryUrl: `https://app.ovis.sh/s/${identity.server_id}/`, navigate() {},
      open: async () => { throw new MuxProtocolError("auth_revoked", ""); },
    }));
    expect(last().state).toMatchObject({ kind: "failed", failure: "revoked" });
    // the revoked pairing's keys are gone, and what every list builds the PC's row from is kept, its name included
    expect(devices).toEqual([]);
    expect(readRemovals().map(({ at: _at, ...kept }) => kept)).toEqual([{ server_id: identity.server_id, account: null, why: "revoked", name: "Rm" }]);
  }, 5000);

  it("a new sheet pairing replaces the previous admission's unused consent", async () => {
    const identity = keyFor(), offer = { v: 1 as const, ...identity, relay: AP, name: "Desk" };
    const [row] = await pcs(identity.server_id);
    const before = { ...row!, ...identity, pending_consent: { id: "earlier-confirm", owner: null } };
    const store = deviceStore([before]), saved = Promise.withResolvers<void>();
    setShellRoute({ handoff: await prepareHandoff(browser.accountStore, offer, { sheet: { mode: "join", server_id: identity.server_id } }) });
    await mountRelayShell(mountFor({ entryUrl: encodeOffer(offer, "https://app.ovis.sh"), store,
      open: async (_offer, options) => {
        // AUTH_OK preserves the current row's key and changes its admitted device id.
        await options!.store!.update(identity.server_id, (current) => ({ ...current!, device_id: "new-admission" }));
        saved.resolve(); throw new Error("Stop after admission");
      },
    }));
    last().onPair(); await saved.promise;
    const admitted = await store.get(identity.server_id);
    expect(admitted?.device_id).toBe("new-admission");
    expect(admitted?.pending_consent).toBeUndefined();
  }, 5000);

  it("clearing every cache preserves a sheet handoff for the exact offer, once", async () => {
    const pc = keyFor();
    const other = keyFor();
    const entryUrl = encodeOffer({ v: 1, server_id: pc.server_id, server_public_key: pc.server_public_key, relay: AP, name: "Desk PC" }, "https://app.ovis.sh");
    const offer = { v: 1 as const, server_id: pc.server_id, server_public_key: pc.server_public_key, relay: AP, name: "Desk PC" };
    for (const target of [other, pc]) {
      const ticket = await prepareHandoff(browser.accountStore, { ...offer, ...target }, { sheet: { mode: "join", server_id: target.server_id } });
      setShellRoute({ handoff: ticket });
      localStorage.clear(); sessionStorage.clear();
      await mountRelayShell(mountFor({ entryUrl }));
      expect(last().sheetJoin).toEqual(target === pc ? { mode: "join", server_id: pc.server_id } : null);
      setShellRoute({ handoff: ticket });
      localStorage.clear(); sessionStorage.clear();
      await mountRelayShell(mountFor({ entryUrl }));
      expect(last().sheetJoin).toBeNull();
    }
  }, 5000);

  it("sweeps joined account PCs on the front page even with no local pairings, and redraws account rows immediately after Forget", async () => {
    const row = accountRow({ label: "Cursor Box", last_seen_at: new Date().toISOString() });
    const asked: string[] = [];
    const { accountStore } = await registeredSignIn();
    await mountRelayShell(mountFor({
      store: deviceStore([]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      checkPc: async (device) => { asked.push(device.server_id); return { kind: "answered", route: "relay", relay: device.relay, rttMs: 14 }; },
    }));
    await until(() => last().pcStatus?.get(row.server_id)?.kind === "answered", "account PC probed on front page");
    expect(asked).toEqual([row.server_id]);

    // forgetting a locally paired PC that is still in the account redraws paired: false right away instead of hiding it until refresh
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id: row.server_id, server_public_key: exportPublicKey(Uint8Array.from(row.public_key.match(/../g)!, (p) => parseInt(p, 16))), name: row.label, relay: row.relay, device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
    const store = deviceStore([saved]);
    rendered = [];
    await mountRelayShell(mountFor({
      store,
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      checkPc: async (device) => ({ kind: "answered", route: "relay", relay: device.relay, rttMs: 14 }),
    }));
    const isPaired = (want: boolean): boolean => {
      const s = last().state;
      return (s.kind === "list" || s.kind === "empty") && s.account?.kind === "signed-in" && s.account.pcs?.some((pc) => pc.server_id === row.server_id && pc.paired === want) === true;
    };
    await until(() => last().state.kind === "list" && isPaired(true), "paired account PC drawn");
    last().onForgetSaved?.(row.server_id);
    await until(() => last().state.kind === "empty" && isPaired(false), "account row redrawn as unpaired after Forget");
    expect(isPaired(false)).toBe(true);
  });

  it("drops queued directory launch probes and discards their results when signed out mid-launch", async () => {
    const rows = Array.from({ length: 3 }, (_, index) => accountRow({ label: `Acct PC ${index}`, last_seen_at: new Date().toISOString() }));
    const { accountStore } = await registeredSignIn();
    const probed: string[] = [];
    const pending: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<NonNullable<RelayShellMount["checkPc"]>>>>>[] = [];
    const went: string[] = [];
    const mounted = mountRelayShell(mountFor({
      store: deviceStore([]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf(rows),
      navigate: (path) => { went.push(path); },
      checkPc: async (device) => {
        probed.push(device.server_id);
        const p = Promise.withResolvers<Awaited<ReturnType<NonNullable<RelayShellMount["checkPc"]>>>>();
        pending.push(p);
        return p.promise;
      },
    }));
    await until(() => pending.length === 2, "first two launch directory probes in flight");
    // Sign out while the first two directory probes are running and the third is queued
    shellAccountActions()?.signOut();
    pending[0]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
    pending[1]!.resolve({ kind: "answered", route: "relay", relay: AP, rttMs: 11 });
    await mounted;
    await until(() => {
      const s = last().state;
      return s.kind === "empty" && s.account?.kind === "signed-out";
    }, "signed-out empty page after mid-launch sign-out");
    expect(probed).toHaveLength(2);
    expect(last().pcStatus?.size ?? 0).toBe(0);
    expect(went).toEqual([]);
  });

  it("reports this device's relay outage instead of a kept absence on the PC's own page", async () => {
    const key = keyFor();
    const saved = (await pcs(key.server_id)).map(device => ({ ...device, ...key, name: "Desk" }));
    keepFinding(key.server_id, { kind: "offline", reason: "pc", at: Date.now() }, saved[0]!);
    await mountRelayShell(mountFor({ entryUrl: `http://127.0.0.1:7421/s/${key.server_id}/`, store: deviceStore(saved),
      open: async () => { throw new RelayUnreachableError(null); } }));
    await until(() => rendered.length > 0 && last().state.kind === "failed", "the PC's failure card");
    const html = renderToStaticMarkup(rendered.at(-1)!);
    expect(html).toContain(">Could not reach this machine</h1>");
    expect(html).toContain("This device could not reach the relay.");
    expect(html).not.toContain("The relay answered, but the PC did not.");
    expect(html).toContain(">Check again</button>");
  });

  it("reads Off on a reloaded PC page and in its list facts as soon as the last relay says no PC is there", async () => {
    jest.useFakeTimers();
    const key = keyFor();
    const saved = (await pcs(key.server_id)).map((device) => ({ ...device, ...key, name: "Desk" }));
    const sockets: RelayStub[] = [];
    const opening = mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${key.server_id}/`,
      store: deviceStore(saved),
      navigate() {},
      open: (offer, options) => openRelayTransport(offer, { ...options, socket: (url) => {
        const socket = new RelayStub(url, [], false);
        sockets.push(socket);
        return socket;
      } }),
    }));
    const absent = JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16), pc_online: false });
    try {
      await until(() => sockets.length === 2, "regional and global relay sockets");
      jest.advanceTimersByTime(1_000);
      for (const socket of sockets) socket.deliver(absent);
      await Promise.all(sockets.map((socket) => socket.pinged.promise));
      for (const socket of sockets) socket.pong();
      await until(() => sockets.length === 3, "the fallback carrier after the relay race");
      expect(sockets.map((socket) => socket.origin)).toEqual([AP, GLOBAL_RELAY, GLOBAL_RELAY]);
      expect(last().state.kind).toBe("connecting");
      const fallback = sockets[2];
      if (fallback === undefined) throw new Error("Missing fallback carrier");
      fallback.deliver(absent);
      await until(() => fallback.sent.length > 0, "the last relay's assignment processed");

      expect(last().state).toMatchObject({ kind: "failed", failure: "pc-offline" });
      const card = rendered.at(-1);
      if (card === undefined) throw new Error("Missing own page");
      const html = renderToStaticMarkup(card);
      expect(html).toContain(">Off</h1>");
      expect(html).toContain(">Check again</button>");
      expect(pcRow({ probe: last().pcStatus?.get(key.server_id), canRecheck: true }))
        .toMatchObject({ word: "off", actions: { recheck: true } });
      expect(fallback.closed).toBeNull();
      const afterOff = rendered.length;
      fallback.end(1013);
      await opening;
      expect(last().state).toMatchObject({ kind: "failed", failure: "pc-offline" });
      expect(rendered.slice(afterOff).map((element) => shellProps(element).state.kind)).not.toContain("connecting");
    } finally {
      last().onBack?.();
      await opening;
    }
  });

  it("admits a PC that comes back on the same socket while Off is shown, without replaying input", async () => {
    const restoreHerdr = unitHerdrOnly();
    const pc = relayFixture();
    const keys = generateKeyPair();
    const serverId = deriveServerId(keys.publicKey);
    const { keys: device, id, publicKey } = await relayDevice(pc);
    const saved: RelayDevice = {
      server_id: serverId, server_public_key: exportPublicKey(keys.publicKey), name: "Desk", relay: "wss://relay.example",
      device_id: id, private_key: device.privateKey, public_spki: publicKey, label: "Phone",
    };
    const socket = new class extends RelayStub {
      forward?: (data: string | ArrayBuffer) => void;
      override send(data: string | ArrayBuffer): void { super.send(data); this.forward?.(data); }
    }(saved.relay, [], false);
    let opens = 0, apps = 0;
    let transport: RelayTransport | undefined;
    let daemon: NoiseTransport | undefined;
    const opening = mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${serverId}/`, store: deviceStore([saved]), shellVersion: "0.5.15",
      navigate() {},
      pendingPush: { get: async () => undefined, clear: async () => {} },
      renderApp: () => { apps++; return { render() {}, unmount() {} }; },
      open: async (offer, options) => {
        transport = new RelayTransport(offer, { ...options, socket: () => {
          opens++;
          queueMicrotask(() => socket.deliver(JSON.stringify({ type: "assigned", connection_id: "ab".repeat(16), pc_online: false })));
          return socket;
        } });
        await transport.connect();
        return transport;
      },
    }));
    try {
      await until(() => socket.sent.length > 0, "the first Noise frame waiting at the relay");
      expect(last().state).toMatchObject({ kind: "failed", failure: "pc-offline" });
      expect(apps).toBe(0);
      const input = transport!.openSocket("/ws");
      const discarded = new Promise<void>((resolve) => input.addEventListener("close", () => resolve(), { once: true }));
      expect(() => input.send(JSON.stringify({ type: "input", pane_id: "old-pane", text: "do not replay" }))).toThrow();
      await bounded(discarded);

      const peer: NoiseTransport = daemon = { onmessage: null, onerror: null, onclose: null,
        send: (data) => socket.deliver(data), close: (code) => socket.close(code) };
      let session: RelaySession | undefined;
      const frames: number[] = [];
      // The handshake can deliver HELLO before the promise to construct the PC session settles.
      const early: ArrayBuffer[] = [];
      const secure = openDaemonSecureChannel(peer, { daemonKeyPair: keys, events: { onmessage: (data) => {
        if (typeof data === "string") throw new Error("Expected binary mux frame");
        frames.push(decodeFrame(new Uint8Array(data)).type);
        if (session) session.receive(data); else early.push(data);
      } } }).then((channel) => {
        session = new RelaySession({
          channel, services: pc.app.context.services, port: pc.app.port, serverId, serverVersion: "0.5.15",
          minSupportedClient: "0.5.15", routingOverhead: 0, maxWireMessageBytes: 65536,
          dispatch: async () => new Response(null, { status: 204 }),
        });
        for (const frame of early.splice(0)) session.receive(frame);
      });
      socket.forward = (data) => peer.onmessage?.({ data, isBinary: typeof data !== "string" });
      for (const frame of [...socket.sent]) socket.forward(frame);
      await bounded(secure);
      await bounded(opening);
      expect({ apps, opens, route: getTransport().route, closed: socket.closed }).toEqual({ apps: 1, opens: 1, route: "relay", closed: null });
      expect(frames).toContain(FrameType.AUTH);
      expect(frames).not.toContain(FrameType.WS_DATA);
    } finally {
      if (rendered.length > 0) last().onBack?.();
      transport?.close();
      daemon?.onclose?.(1000, "");
      await opening;
      pc.close();
      restoreHerdr();
    }
  });

  it("passes an eligible Ovis directory relay hint from the front page and on direct scoped open without overriding authenticated or self-hosted relays", async () => {
    const row = accountRow({ label: "Seoul Box", relay: AP, last_seen_at: new Date().toISOString() });
    const server_public_key = exportPublicKey(Uint8Array.from(row.public_key.match(/../g)!, (p) => parseInt(p, 16)));
    const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const savedGlobal: RelayDevice = { server_id: row.server_id, server_public_key, name: row.label, relay: "wss://relay.ovis.sh", device_id: "paired", private_key: ec.privateKey, public_spki: "fixture", label: "Phone" };
    const { accountStore } = await registeredSignIn();

    // 1. Front page sweeps saved global pairing using Seoul directory hint and records the tab hint
    const samePairing = deviceStore([savedGlobal]);
    await mountRelayShell(mountFor({
      store: samePairing,
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      checkPc: async () => ({ kind: "answered", route: "relay", relay: AP, rttMs: 12 }),
    }));
    await until(() => last().pcStatus?.get(row.server_id)?.kind === "answered", "front page answered on Seoul");

    // 2. Scoped open carries the eligible Ovis relay hint into openRelayTransport options
    const seenExtra: (readonly string[] | undefined)[] = [];
    await mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: samePairing,
      open: async (_offer, options) => { seenExtra.push(options?.extraRelays); throw new RelayPcOfflineError(); },
    }));
    expect(seenExtra).toEqual([[AP]]);

    // 3. Direct scoped open in a fresh tab (no sessionStorage hint) falls back once to the signed-in directory hint
    browser.sessionStore.clear(); window.history.replaceState(null, "");
    const directCalls: (readonly string[] | undefined)[] = [];
    await mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: deviceStore([savedGlobal]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      open: async (_offer, options) => { directCalls.push(options?.extraRelays); throw new RelayPcOfflineError(); },
    }));
    expect(directCalls).toEqual([undefined, [AP]]);

    // 4. Authenticated saved.relays is preserved and never overridden with a directory hint
    browser.sessionStore.clear(); window.history.replaceState(null, "");
    const authedSaved: RelayDevice = { ...savedGlobal, relays: ["wss://relay.ovis.sh"] };
    const authedCalls: (readonly string[] | undefined)[] = [];
    await mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: deviceStore([authedSaved]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      open: async (_offer, options) => { authedCalls.push(options?.extraRelays); throw new RelayPcOfflineError(); },
    }));
    expect(authedCalls).toEqual([undefined]);

    // 5. Self-hosted saved relay never gets an Ovis directory relay hint
    browser.sessionStore.clear(); window.history.replaceState(null, "");
    const selfSaved: RelayDevice = { ...savedGlobal, relay: "wss://self.example" };
    const selfCalls: (readonly string[] | undefined)[] = [];
    await mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: deviceStore([selfSaved]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      open: async (_offer, options) => { selfCalls.push(options?.extraRelays); throw new RelayPcOfflineError(); },
    }));
    expect(selfCalls).toEqual([undefined]);
  });

  it("does not let an overlapping directory refresh restore paired: true after forgetSaved completes", async () => {
    const row = accountRow({ label: "Overlap Box", last_seen_at: new Date().toISOString() });
    const server_public_key = exportPublicKey(Uint8Array.from(row.public_key.match(/../g)!, (p) => parseInt(p, 16)));
    const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const saved: RelayDevice = { server_id: row.server_id, server_public_key, name: row.label, relay: row.relay, device_id: "paired", private_key: ec.privateKey, public_spki: "fixture", label: "Phone" };
    const base = deviceStore([saved]);
    let holdNextList = false;
    const listEntered = Promise.withResolvers<void>();
    const listGate = Promise.withResolvers<void>();
    const store: ShellDeviceStore = {
      ...base,
      async list() {
        const snapshot = await base.list();
        if (holdNextList) {
          holdNextList = false;
          listEntered.resolve();
          await listGate.promise;
        }
        return snapshot;
      },
    };
    const { accountStore } = await registeredSignIn();
    await mountRelayShell(mountFor({
      store,
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      checkPc: async () => ({ kind: "answered", route: "relay", relay: row.relay, rttMs: 10 }),
    }));
    const rowState = () => {
      const s = last().state;
      return (s.kind === "list" || s.kind === "empty") && s.account?.kind === "signed-in" ? s.account.pcs?.find((pc) => pc.server_id === row.server_id) : undefined;
    };
    await until(() => rowState()?.paired === true, "initial paired account row");

    // Start an overlapping refresh that pauses right after capturing the pre-Forget store.list() snapshot
    holdNextList = true;
    const refreshing = last().onRefreshAccount?.();
    await listEntered.promise;
    // Forget the saved pairing while the refresh is holding the stale snapshot
    last().onForgetSaved?.(row.server_id);
    await until(() => rowState()?.paired === false, "redraw after forgetSaved shows unpaired row");
    // Resume the overlapping refresh: it must re-read devices and keep paired: false
    listGate.resolve();
    await refreshing;
    await drain();
    expect(last().state.kind).toBe("empty");
    expect(rowState()?.paired).toBe(false);
  });

  it("times out or cancels a stalled directory hint lookup on scoped open so failure and launch failover are never blocked", async () => {
    const row = accountRow({ label: "Stalled Dir Box", relay: AP, last_seen_at: new Date().toISOString() });
    const server_public_key = exportPublicKey(Uint8Array.from(row.public_key.match(/../g)!, (p) => parseInt(p, 16)));
    const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const savedGlobal: RelayDevice = { server_id: row.server_id, server_public_key, name: row.label, relay: "wss://relay.ovis.sh", device_id: "paired", private_key: ec.privateKey, public_spki: "fixture", label: "Phone" };
    const { accountStore } = await registeredSignIn();
    const stalled = Promise.withResolvers<Response>();
    const went: string[] = [];
    let openCalls = 0;
    let dirAsked = false;
    // Simulate a launch landing on the saved PC page while GET /v1/pcs hangs indefinitely
    await issueLaunch(accountStore, { launchedPc: row.server_id });
    jest.useFakeTimers();
    try {
      const mounted = mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
        store: deviceStore([savedGlobal]),
        accountStore,
        accountService: SERVICE,
        accountProviders: ["github"],
        navigate: (path) => { went.push(path); },
        accountFetch: async () => { dirAsked = true; return stalled.promise; },
        open: async () => { openCalls += 1; throw new RelayPcOfflineError(); },
      }));
      await until(() => dirAsked, "directory hint lookup started");
      expect(went).toEqual([]);
      // Advancing past DIRECTORY_HINT_WAIT_MS unblocks launch failover instead of stalling on Connecting
      jest.advanceTimersByTime(DIRECTORY_HINT_WAIT_MS);
      await mounted;
      expect(went).toEqual(["/"]);
      expect(openCalls).toBe(1);
      // Late directory resolution after timeout must not retry or touch the page
      stalled.resolve(Response.json({ pcs: [row] }));
      await drain();
      expect(openCalls).toBe(1);
    } finally {
      jest.useRealTimers();
    }

    // Cancelling during a stalled hint lookup aborts immediately without waiting for DIRECTORY_HINT_WAIT_MS
    const stalledCancel = Promise.withResolvers<Response>();
    let cancelOpenCalls = 0;
    let cancelDirAsked = false;
    const cancelNav: string[] = [];
    const mountedCancel = mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: deviceStore([savedGlobal]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      navigate: (path) => { cancelNav.push(path); },
      accountFetch: async () => { cancelDirAsked = true; return stalledCancel.promise; },
      open: async () => { cancelOpenCalls += 1; throw new RelayPcOfflineError(); },
    }));
    await until(() => cancelDirAsked, "cancel test directory hint lookup started");
    last().onCancel();
    await mountedCancel;
    expect(cancelNav).toEqual(["/"]);
    stalledCancel.resolve(Response.json({ pcs: [row] }));
    await drain();
    expect(cancelOpenCalls).toBe(1);

    // 3. Stalling or rejecting store.get inside the hint lookup is also bounded by DIRECTORY_HINT_WAIT_MS and never rejects mount
    let getCalls = 0;
    const baseStore = deviceStore([savedGlobal]);
    const stalledGetStore: ShellDeviceStore = {
      ...baseStore,
      async get(id) {
        getCalls += 1;
        // 1st get is scoped entry load, 2nd is connect() row lookup, 3rd is failed() hint lookup
        if (getCalls === 3) return new Promise(() => {});
        return baseStore.get(id);
      },
    };
    jest.useFakeTimers();
    try {
      const mountedStalledGet = mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
        store: stalledGetStore,
        accountStore,
        accountService: SERVICE,
        accountProviders: ["github"],
        open: async () => { throw new RelayPcOfflineError(); },
      }));
      await until(() => getCalls === 3, "hint lookup store.get reached");
      jest.advanceTimersByTime(DIRECTORY_HINT_WAIT_MS);
      await mountedStalledGet;
      expect(last().state.kind).toBe("failed");
    } finally {
      jest.useRealTimers();
    }

    let rejectGetCalls = 0;
    const rejectingGetStore: ShellDeviceStore = {
      ...baseStore,
      async get(id) {
        rejectGetCalls += 1;
        if (rejectGetCalls === 3) throw new DOMException("IDB error", "UnknownError");
        return baseStore.get(id);
      },
    };
    await mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: rejectingGetStore,
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      open: async () => { throw new RelayPcOfflineError(); },
    }));
    expect(last().state.kind).toBe("failed");

    // 4. After a stalled directory GET times out and aborts its signal, pressing Retry issues a fresh directory GET
    const signals: (AbortSignal | undefined)[] = [];
    let dirCalls = 0;
    const seenRetryExtra: (readonly string[] | undefined)[] = [];
    jest.useFakeTimers();
    try {
      const mountedRetry = mountRelayShell(mountFor({
        entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
        store: deviceStore([savedGlobal]),
        accountStore,
        accountService: SERVICE,
        accountProviders: ["github"],
        accountFetch: async (_input, init) => {
          dirCalls += 1;
          signals.push(init?.signal ?? undefined);
          if (dirCalls === 1) return new Promise(() => {});
          return Response.json({ pcs: [row] });
        },
        open: async (_offer, options) => {
          seenRetryExtra.push(options?.extraRelays);
          throw new RelayPcOfflineError();
        },
      }));
      await until(() => dirCalls === 1, "first stalled directory GET issued");
      jest.advanceTimersByTime(DIRECTORY_HINT_WAIT_MS);
      await mountedRetry;
      expect(signals[0]?.aborted).toBe(true);
      expect(last().state.kind).toBe("failed");
    } finally {
      jest.useRealTimers();
    }
    last().onRetry();
    await until(() => seenRetryExtra.length === 3, "Retry issued fresh directory GET and retried with Seoul hint");
    expect(dirCalls).toBe(2);
    expect(seenRetryExtra).toEqual([undefined, undefined, [AP]]);
  });

  it("skips a directory candidate removed during Check again instead of navigating to its scoped URL", async () => {
    const removedRow = accountRow({ label: "Soon Removed", relay: AP, last_seen_at: new Date().toISOString() });
    const keptRow = accountRow({ label: "Still Listed", relay: AP, last_seen_at: new Date().toISOString() });
    let holdNextPcs: ReturnType<typeof Promise.withResolvers<Response>> | null = null;
    let pcsHeld = false;
    const { accountStore } = await registeredSignIn();
    const probes = new Map<string, ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<NonNullable<RelayShellMount["checkPc"]>>>>>>();
    let probeInitial = true;
    const went: string[] = [];
    await mountRelayShell(mountFor({
      store: deviceStore([]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v1/pcs") {
          if (holdNextPcs !== null) {
            const gate = holdNextPcs;
            holdNextPcs = null;
            pcsHeld = true;
            return gate.promise;
          }
          return Response.json({ pcs: [removedRow, keptRow] });
        }
        return Response.json({ error: { code: "not_found" } }, { status: 404 });
      },
      navigate: (path) => { went.push(path); },
      checkPc: async (device) => {
        if (probeInitial) return { kind: "offline", reason: "pc", at: Date.now() };
        const p = Promise.withResolvers<Awaited<ReturnType<NonNullable<RelayShellMount["checkPc"]>>>>();
        probes.set(device.server_id, p);
        return p.promise;
      },
    }));
    await until(() => last().pcStatus?.get(removedRow.server_id)?.kind === "offline", "initial sweep finished");

    // Start a pending directory refresh while on the front page, then press Check again
    const pcsGate = Promise.withResolvers<Response>();
    holdNextPcs = pcsGate;
    const refreshing = last().onRefreshAccount?.();
    await until(() => pcsHeld, "pending directory refresh started");

    probeInitial = false;
    last().onFindPc?.();
    await until(() => probes.has(removedRow.server_id) && probes.has(keptRow.server_id), "both Check again probes running");

    // Complete the pending directory refresh removing the first candidate, then settle both probes
    pcsGate.resolve(Response.json({ pcs: [keptRow] }));
    await refreshing;
    probes.get(removedRow.server_id)!.resolve({ kind: "answered", route: "relay", relay: AP, rttMs: 10 });
    probes.get(keptRow.server_id)!.resolve({ kind: "answered", route: "relay", relay: AP, rttMs: 12 });
    await until(() => went.length > 0, "navigated to remaining candidate");
    // Must skip the removed PC and navigate to the still-listed candidate instead
    expect(went).toEqual([`/s/${keptRow.server_id}/`]);
  });

  it("re-probes the replacement relay when a Check again directory PC moves relays mid-flight", async () => {
    const { accountStore } = await registeredSignIn();
    const movedRow = accountRow({ label: "Relay Moved", relay: "wss://relay.ovis.sh", last_seen_at: new Date().toISOString() });
    let holdMovedPcs: ReturnType<typeof Promise.withResolvers<Response>> | null = null;
    let movedPcsHeld = false;
    const movedProbes = new Map<string, ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<NonNullable<RelayShellMount["checkPc"]>>>>>>();
    let movedInitial = true;
    const movedWent: string[] = [];
    await mountRelayShell(mountFor({
      store: deviceStore([]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v1/pcs") {
          if (holdMovedPcs !== null) {
            const gate = holdMovedPcs; holdMovedPcs = null; movedPcsHeld = true;
            return gate.promise;
          }
          return Response.json({ pcs: [movedRow] });
        }
        return Response.json({ error: { code: "not_found" } }, { status: 404 });
      },
      navigate: (path) => { movedWent.push(path); },
      checkPc: async (device) => {
        if (movedInitial) return { kind: "offline", reason: "pc", at: Date.now() };
        const p = Promise.withResolvers<Awaited<ReturnType<NonNullable<RelayShellMount["checkPc"]>>>>();
        movedProbes.set(`${device.server_id}@${device.relay}`, p);
        return p.promise;
      },
    }));
    await until(() => last().pcStatus?.get(movedRow.server_id)?.kind === "offline", "movedRow initial sweep finished");
    const movedGate = Promise.withResolvers<Response>();
    holdMovedPcs = movedGate;
    const movedRefresh = last().onRefreshAccount?.();
    await until(() => movedPcsHeld, "pending relay-move refresh started");
    movedInitial = false;
    last().onFindPc?.();
    await until(() => movedProbes.has(`${movedRow.server_id}@wss://relay.ovis.sh`), "initial global probe started");
    // Directory moves the single reachable PC from global to Seoul before its global probe settles
    movedGate.resolve(Response.json({ pcs: [{ ...movedRow, relay: AP }] }));
    await movedRefresh;
    movedProbes.get(`${movedRow.server_id}@wss://relay.ovis.sh`)!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
    // Stale global offline result must be discarded and a replacement Seoul probe started automatically
    await until(() => movedProbes.has(`${movedRow.server_id}@${AP}`), "replacement Seoul probe started");
    expect(movedWent).toEqual([]);
    movedProbes.get(`${movedRow.server_id}@${AP}`)!.resolve({ kind: "answered", route: "relay", relay: AP, rttMs: 11 });
    await until(() => movedWent.length > 0, "navigated to moved PC after replacement Seoul probe answered");
    expect(movedWent).toEqual([`/s/${movedRow.server_id}/`]);
  });

  it("reconsiders an initially offline saved PC on cold launch once directory supplies a Seoul hint, keeps regional fallback after a global answer, and re-probes directory route after Forget", async () => {
    const row = accountRow({ label: "Seoul Box", relay: AP, last_seen_at: new Date().toISOString() });
    const server_public_key = exportPublicKey(Uint8Array.from(row.public_key.match(/../g)!, (p) => parseInt(p, 16)));
    const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const savedGlobal: RelayDevice = { server_id: row.server_id, server_public_key, name: row.label, relay: "wss://relay.ovis.sh", device_id: "paired", private_key: ec.privateKey, public_spki: "fixture", label: "Phone" };
    const { accountStore } = await registeredSignIn();

    // 1. Cold launch: saved global check finishes offline BEFORE directory resolves with Seoul hint.
    //    Once directory resolves, cold launch MUST re-probe on Seoul and navigate into the PC instead of showing noneOnline!
    browser.sessionStore.clear(); window.history.replaceState(null, "");
    const dirGate = Promise.withResolvers<Response>();
    const went: string[] = [];
    const seenRelays: (readonly string[] | undefined)[] = [];
    let dirRequested = false;
    const coldMount = mountRelayShell(mountFor({
      store: deviceStore([savedGlobal]),
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v1/pcs") { dirRequested = true; return dirGate.promise; }
        return new Response(null, { status: 404 });
      },
      navigate: (path) => { went.push(path); },
      checkPc: async (device) => {
        seenRelays.push(device.relays);
        if (device.relays?.includes(AP)) return { kind: "answered", route: "relay", relay: AP, rttMs: 11 };
        return { kind: "offline", reason: "pc", at: Date.now() };
      },
    }));
    await until(() => dirRequested && seenRelays.length === 1 && last().state.kind === "connecting", "cold launch waiting on directory after global offline");
    expect(seenRelays).toEqual([undefined]);
    dirGate.resolve(Response.json({ pcs: [row] }));
    await coldMount;
    await until(() => went.length === 1, "cold launch navigated after directory Seoul hint");
    expect(seenRelays).toEqual([undefined, ["wss://relay.ovis.sh", AP]]);
    expect(went).toEqual([`/s/${row.server_id}/`]);

    // 2. Answering on global MUST NOT erase the eligible Seoul fallback hint from the directory
    localStorage.clear();
    browser.sessionStore.clear(); window.history.replaceState(null, "");
    setShellRoute({ visited: true });
    rendered = [];
    const samePairing = deviceStore([savedGlobal]);
    await mountRelayShell(mountFor({
      store: samePairing,
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      checkPc: async () => ({ kind: "answered", route: "relay", relay: "wss://relay.ovis.sh", rttMs: 15 }),
    }));
    await until(() => last().pcStatus?.get(row.server_id)?.kind === "answered", "answered on global relay");
    const extraOnOpen: (readonly string[] | undefined)[] = [];
    await mountRelayShell(mountFor({
      entryUrl: `https://app.ovis.sh/s/${row.server_id}/`,
      store: samePairing,
      open: async (_offer, options) => { extraOnOpen.push(options?.extraRelays); throw new RelayPcOfflineError(); },
    }));
    expect(extraOnOpen).toEqual([[AP]]);

    // 3. Forgetting an offline saved global-only pairing MUST clear its saved status and probe the remaining Seoul directory row
    localStorage.clear();
    browser.sessionStore.clear(); window.history.replaceState(null, "");
    setShellRoute({ visited: true });
    rendered = [];
    const savedGlobalOnly: RelayDevice = { ...savedGlobal, relays: ["wss://relay.ovis.sh"] };
    const store = deviceStore([savedGlobalOnly]);
    const forgetProbed: string[] = [];
    await mountRelayShell(mountFor({
      store,
      accountStore,
      accountService: SERVICE,
      accountProviders: ["github"],
      accountFetch: directoryOf([row]),
      checkPc: async (device) => {
        forgetProbed.push(device.relay);
        if (device.relay === AP) return { kind: "answered", route: "relay", relay: AP, rttMs: 9 };
        return { kind: "offline", reason: "pc", at: Date.now() };
      },
    }));
    await until(() => last().pcStatus?.get(row.server_id)?.kind === "offline", "initial saved global-only offline");
    last().onForgetSaved?.(row.server_id);
    await until(() => last().pcStatus?.get(row.server_id)?.kind === "answered", "directory Seoul row answered after Forget");
    expect(forgetProbed).toEqual(["wss://relay.ovis.sh", AP]);
  });
});
