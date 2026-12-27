import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FakeAccountService, WEB_REDIRECT } from "../../../../../packages/mux/account-service-fake.ts";
import type { HoldState } from "../../../../../packages/protocol/account-devices-api.ts";
import { accountDeviceId } from "../../../../../packages/crypto/account-records.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { encodeOffer } from "../../../../../packages/mux/relay-offer.ts";
import { LOCAL_MACHINE } from "../../../../../packages/protocol/machines.ts";
import type { TelemetryCountsChange, TelemetryOpenWay, TelemetryStatus } from "../../../../../packages/protocol/telemetry.ts";
import { createUsageCounters } from "../usageCounters.ts";
import { ACCOUNT_OPENS_ALL_FEATURE, encodeFrame, FrameType, MuxProtocolError, RELAY_PROTOCOL } from "../../../../../packages/mux/relay-mux.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { beginSignIn } from "../../../../../packages/account/signin.ts";
import { memoryAccountStore, newKey } from "../../../../../packages/account/store.ts";
import { SettingsProvider } from "../settings.ts";
import { nativeTransport, setTransport } from "../../../../../next/bridge/lib/transport.ts";
import * as accountController from "./accountController.ts";
import { accountOpenPeer, accountOpenRefusalFrame } from "./accountOpenPeer.fixture.ts";
import type { ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { MemoryDeviceStore } from "../../../../../next/bridge/lib/relay/device.fixture.ts";
import { noDevices as store, shellProps, until } from "./shellMount.fixture.ts";
import { createShellTestPage } from "./shell.fixture.ts";
import { AccountOpenUnsupportedError, RelayPcOfflineError, RelayUnreachableError, SecurityOfferChangedError, withServer } from "../../../../../packages/mux/relay-channel.ts";
import { readSeenPcs } from "../account/seenPcs.ts";
import { ACCOUNT_READ_WAIT_MS, mountRelayShell, type RelayShellMount } from "./shell.tsx";
import { markRemovedPc, removedPcs } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { markPcRemoved, readRemovals } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { keepOpenFailure } from "./keptPcFacts.ts";
import { shellAccountActions } from "../account/hostedSignIn.ts";
import { refreshConnectedPcs } from "../account/removeDevice.ts";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { currentOtherPcs, otherPcId } from "./otherPcs.ts";

/** Whether this device keeps the PC as removed, in any record of it (removedPcs.readRemovals). */
const removedMark = (serverId: string): "removed" | undefined => readRemovals().some((entry) => entry.server_id === serverId) ? "removed" : undefined;
import { openRelayTransport, RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";

const SERVICE = "https://account.ovis.sh";
const APP = "https://app.ovis.sh";
const RELAY = "wss://relay.ovis.sh";

let browser: ReturnType<typeof createShellTestPage>;
beforeEach(() => { browser = createShellTestPage(); browser.setVisibility("hidden"); });
afterEach(() => { jest.useRealTimers(); setTransport(nativeTransport); browser.dispose(); });

async function accountPc({ release = true, loseRegistrationReply = false, newUntil = null, seen = true, off = false, completed = false, addedAt = new Date().toISOString(), label, admits = false, saved, peerKey, countOpen, open, checkPc, reload }: {
  release?: boolean; loseRegistrationReply?: boolean; seen?: boolean; completed?: boolean;
  /** a pairing with the PC saved on this device: one that finished (its device id), or one that never did */
  saved?: "finished" | "unfinished" | "mismatch" | "pending";
  off?: boolean;
  peerKey?: Uint8Array;
  checkPc?: RelayShellMount["checkPc"];
  reload?: RelayShellMount["reload"];
  /** what else counts the way each open went (the test's own counter), beside `counted` */
  countOpen?: (way: TelemetryOpenWay) => void;
  /** the account service takes this device's join of the PC (POST /v1/admissions), so the join asks for the account */
  admits?: boolean;
  newUntil?: string | null; label?: string; addedAt?: string;
  open: (...args: [...Parameters<NonNullable<RelayShellMount["open"]>>, ReturnType<typeof generateKeyPair>]) => Promise<RelayTransport>;
}) {
  const identity = generateKeyPair();
  const serverId = deriveServerId(identity.publicKey);
  const entry = { server_id: serverId, label: "Desk", public_key: Buffer.from(identity.publicKey).toString("hex"), relay: RELAY, added_at: addedAt, last_seen_at: seen ? new Date(Date.now() - (off ? 3_600_000 : 0)).toISOString() : null, new_until: newUntil, ...(completed ? { completed_at: new Date().toISOString() } : {}) };
  const pcs = peerKey === undefined ? [entry] : [entry, {
    ...entry, server_id: deriveServerId(peerKey), public_key: Buffer.from(peerKey).toString("hex"), label: "Folded PC",
  }];
  const pairing = saved === undefined ? undefined : {
    server_id: serverId, server_public_key: exportPublicKey(saved === "mismatch" ? generateKeyPair().publicKey : identity.publicKey), relay: RELAY, name: "Desk", label: "Phone", public_spki: "fixture",
    device_id: saved === "unfinished" ? null : "paired-row",
    ...(saved === "pending" ? { pending_consent: { id: "unconsumed", owner: null } } : {}),
    private_key: (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey,
  };
  // the rows of the saved pairing this page forgot, as [PC, row]
  const forgotten: [string, string | null][] = [];
  // how each PC this page opened was opened (mount.countOpen), in order
  const counted: string[] = [];
  const pcStore: ShellDeviceStore = pairing === undefined ? store : {
    ...store, get: async (id) => (id === serverId ? pairing : undefined), list: async () => [pairing],
    removeRow: async (id, row) => { forgotten.push([id, row]); wake(); return true; },
  };
  const accountStore = memoryAccountStore();
  const service = new FakeAccountService();
  service.signInAs("github", "acct_1");
  const started = await beginSignIn("github", { store: accountStore, service: SERVICE, redirectUri: WEB_REDIRECT });
  const returned = (await service.fetch(started)).headers.get("location");
  if (returned === null) throw new TypeError("Missing OAuth return");
  const requests: string[] = [];
  let admissionPosts = 0;
  const registrationKeys: string[] = [];
  const registrationLabels: (string | undefined)[] = [];
  const navigations: string[] = [];
  const navigated = Promise.withResolvers<string>();
  const appOpened = Promise.withResolvers<void>();
  let props: RelayShellProps | undefined;
  let apps = 0;
  // woken by every screen drawn, navigation and app opened: `settled` looks again at each
  const waiting: (() => void)[] = [];
  const wake = (): void => { for (const resume of waiting.splice(0)) resume(); };
  const render = (node: ReactNode): void => {
    if (!isValidElement<{ readonly children?: ReactNode }>(node)) throw new TypeError("Missing shell");
    if (node.type === RelayShell && isValidElement<RelayShellProps>(node)) { props = node.props; wake(); return; }
    render(node.props.children);
  };
  const settled = async (holds: () => boolean): Promise<void> => {
    while (!holds()) await new Promise<void>((resolve) => { waiting.push(resolve); });
  };
  // each page's own fragment and leave listeners, by the load that added them: `land` takes a link the way the browser
  // does on the same document, where the page keeps the account's PCs it read, and `leave` leaves the last page loaded
  // alone, as a browser does, whose earlier pages were replaced
  // the account service's answer for its PCs waits while a test holds it (holdDirectory)
  let directoryHeld: Promise<void> = Promise.resolve();
  let directoryFails = false;
  const holdDirectory = (): (() => void) => {
    const held = Promise.withResolvers<void>();
    directoryHeld = held.promise;
    return () => { directoryHeld = Promise.resolve(); held.resolve(); };
  };
  const pageListeners: { readonly type: "hashchange" | "pagehide"; readonly load: number; readonly listener: EventListener }[] = [];
  let loads = 0;
  const listen = window.addEventListener.bind(window);
  window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if ((type === "hashchange" || type === "pagehide") && typeof listener === "function") { pageListeners.push({ type, load: loads, listener }); if (type === "pagehide") return; }
    listen(type, listener, options);
  }) as typeof window.addEventListener;
  const mountAt = (entryUrl: string) => { loads++; return mountRelayShell({
    container: Object.create(null), entryUrl, shellVersion: "1.0.0", store: pcStore, accountStore, countOpen: (way) => { counted.push(way); countOpen?.(way); }, ...(label === undefined ? {} : { label }),
    ...(reload === undefined ? {} : { reload }),
    // these read the account's rows on the front page: a launch that leaves it for the PC (shell.test.tsx) does not run
    ...(new URL(entryUrl).pathname === "/" ? { navigatedSinceEntry: () => true } : {}),
    accountService: SERVICE, accountFetch: async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      requests.push(path);
      switch (path) {
        case "/v1/pcs": await directoryHeld; return directoryFails ? new Response(null, { status: 503 }) : Response.json({ pcs });
        case "/v1/admissions":
          if ((init?.method ?? (input instanceof Request ? input.method : undefined)) === "POST") {
            admissionPosts++;
            if (admits) return Response.json({ id: "adm-1" });
          }
          return service.fetch(input, init);
        case "/v1/devices/challenge": return release
          ? Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" })
          : new Response(null, { status: 404 });
        case "/v1/devices": {
          const { key, label: named } = JSON.parse(String(init?.body)) as { key: string; label?: string };
          registrationKeys.push(key);
          registrationLabels.push(named);
          if (key !== registrationKeys[0]) return new Response(null, { status: 409 });
          if (loseRegistrationReply && registrationKeys.length === 1) throw new TypeError("Registration reply lost after commit");
          return Response.json({ no: 7, key });
        }
        default: return service.fetch(input, init);
      }
    },
    createRoot: () => ({ render, unmount() {} }),
    renderApp: () => { apps++; appOpened.resolve(); wake(); return { render() {}, unmount() {} }; },
    pendingPush: { get: async () => undefined, clear: async () => {} },
    checkPc: checkPc ?? (async () => ({ kind: "offline", reason: "relay" })),
    navigate: (path) => {
      navigations.push(path);
      navigated.resolve(path);
      wake();
    },
    open: (offer, options) => { const opening = open(offer, options, identity); wake(); return opening; },
  }); };
  /** `path` taken by the last page loaded, as a fragment change of its own document (joinPc's replace in a browser). */
  const land = (path: string): void => {
    const url = new URL(path, APP);
    Object.assign(window.location, { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash });
    for (const { type, load, listener } of pageListeners) if (type === "hashchange" && load === loads) listener(new Event("hashchange"));
  };
  /** The last page loaded is left (pagehide), as in a browser, where it is the only page of its document. */
  const leave = (): void => {
    for (const { type, load, listener } of pageListeners) if (type === "pagehide" && load === loads) listener(new Event("pagehide"));
  };
  await mountAt(`${APP}/${new URL(returned).hash}`);
  const current = (): RelayShellProps => { if (props === undefined) throw new TypeError("Missing shell props"); return props; };
  // what the account's row lets this device do with the PC: open it by the account's key, or ask to join it
  const action = (): "open" | "join" => {
    const { state } = current();
    if (state.kind !== "empty" || state.account?.kind !== "signed-in" || state.account.pcs === null) throw new TypeError("Missing signed-in directory");
    const row = state.account.pcs[0];
    return row?.accountOpen === true ? "open" : "join";
  };
  return { accountStore, serverId, forgotten, counted, endpoint: entry.public_key, requests, admissionPosts: () => admissionPosts, registrationKeys, registrationLabels, navigations, navigated: navigated.promise, appOpened: appOpened.promise, current, action, apps: () => apps, settled, land, leave, holdDirectory, failDirectoryRead: (fails = true) => { directoryFails = fails; }, reload: () => mountAt(`${APP}/`), openPage: () => mountAt(`${APP}/s/${serverId}/`), follow: (path: string) => mountAt(`${APP}${path}`) };
}

class Admitted extends RelayTransport {
  override get server(): { version: string; relayProtocol: typeof RELAY_PROTOCOL } { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
}

it.each(["failed", "revoked", "off", "mismatch", "pending", "ready"] as const)(
  "Disconnect on the hosted list uses only an automatic open: %s", async condition => {
    const opened: string[] = [], reads: string[] = [];
    const run = await accountPc({
      ...(condition === "pending" || condition === "mismatch" ? { saved: condition } : {}),
      off: condition === "off",
      checkPc: async () => ({ kind: "answered", route: "relay", rttMs: 1 }),
      open: async offer => {
        opened.push(offer.server_id);
        return new class extends Admitted {
          override async fetch(path: RequestInfo | URL) { reads.push(String(path)); return new Response(null, { status: 404 }); }
        }(offer);
      },
    });
    if (condition === "failed") keepOpenFailure(run.serverId, "pc-unresponsive");
    if (condition === "revoked") markPcRemoved({ server_id: run.serverId, account: null, why: "revoked", at: Date.now() });
    await shellAccountActions()!.refreshPcs!("acct_1");
    expect(opened).toEqual(condition === "ready" ? [run.serverId] : []);
    expect(reads.length).toBe(condition === "ready" ? 1 : 0);
    expect(run.apps()).toBe(0);
  },
);

it("Disconnect on a PC page reaches a folded account PC and refreshes its own session only once", async () => {
  const peerKey = generateKeyPair().publicKey;
  const hints: string[] = [];
  const run = await accountPc({ peerKey, checkPc: async () => ({ kind: "answered", route: "relay", rttMs: 1 }), open: async offer => new class extends Admitted {
    override async fetch(input: RequestInfo | URL) {
      const path = String(input);
      if (path.includes("account/status?fresh=1&reason=disconnect")) hints.push(offer.server_id);
      return Response.json(path.includes("/api/machines") ? { machines: [] } : {});
    }
  }(offer) });
  await run.openPage();
  await run.appOpened;
  hints.length = 0;
  await shellAccountActions()!.refreshPcs!("acct_1");
  await refreshConnectedPcs();
  expect(hints.sort()).toEqual([run.serverId, deriveServerId(peerKey)].sort());
  expect(run.apps()).toBe(1);
});

it("Disconnect on a PC page hints a PC the sidebar holds open over that session and opens no second one", async () => {
  const indexed = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
  try {
    const peerKey = generateKeyPair().publicKey, peer = deriveServerId(peerKey);
    const opened: string[] = [], hints: string[] = [];
    const sidebarOpened = Promise.withResolvers<void>();
    const run = await accountPc({ peerKey, checkPc: async () => ({ kind: "answered", route: "relay", rttMs: 1 }), open: async offer => {
      opened.push(offer.server_id);
      if (offer.server_id === peer) sidebarOpened.resolve();
      return new class extends Admitted {
        override async fetch(input: RequestInfo | URL) {
          const path = String(input);
          if (path.includes("account/status?fresh=1&reason=disconnect")) hints.push(offer.server_id);
          // no roster stream for the sidebar tree: the session itself is what this test is about
          if (path.includes("/api/health")) return new Response(null, { status: 404 });
          return Response.json(path.includes("/api/machines") ? { machines: [] } : {});
        }
      }(offer);
    } });
    await run.openPage();
    await run.appOpened;
    browser.setVisibility("visible");
    const sidebar = currentOtherPcs()!;
    await sidebar.readAccount();
    sidebar.setCandidates([{ server_id: peer, name: "Folded PC", relay: RELAY }]);
    sidebar.setFolded(otherPcId(peer), false);
    await sidebarOpened.promise;
    await shellAccountActions()!.refreshPcs!("acct_1");
    expect(opened.filter(id => id === peer)).toHaveLength(1);
    expect(hints).toEqual([peer]);
  } finally {
    if (indexed) Object.defineProperty(globalThis, "indexedDB", indexed); else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

it.each([false, true])("a hosted account PC page distinguishes the absent wait from a later relay outage (outage: %s)", async outage => {
  const run = await accountPc({ open: async (_offer, options) => {
    options?.onAssigned?.(false);
    throw outage ? new RelayUnreachableError(null) : new RelayPcOfflineError();
  } });
  await run.openPage();
  const screen = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, run.current())));
  expect(screen).toContain(outage ? ">Could not reach this machine</h1>" : ">Off</h1>");
  expect(screen).toContain(outage ? "This device could not reach the relay." : "The relay answered, but the PC did not.");
  expect(screen).toContain(">Check again</button>");
  expect(screen).not.toContain("then try again");
});

const inADay = (): string => new Date(Date.now() + 23 * 60 * 60_000).toISOString();

it.each([
  { reason: "fresh and confirmed", seen: true, stale: false },
  { reason: "unconfirmed", seen: false, stale: false },
  { reason: "stale after a failed read", seen: true, stale: true },
])("own-page account key: automatic open when the row is $reason", async ({ seen, stale }) => {
  const attempts: boolean[] = [];
  const run = await accountPc({ seen, addedAt: new Date(Date.now() - 86_400_000).toISOString(), open: async (offer, options): Promise<RelayTransport> => {
    attempts.push(options?.accountOpensAll === true);
    return new Admitted(offer);
  } });
  const create = accountController.createAccountController;
  // Let the real controller finish a second read before the shell uses its first one. Its wire failure must retain the
  // previously confirmed row and registered key, so a missing row or key cannot make this case pass.
  const controller = stale ? jest.spyOn(accountController, "createAccountController").mockImplementation((...args) => {
    const account = create(...args);
    const load = account.load;
    account.load = async (...loadArgs) => {
      const result = await load(...loadArgs);
      run.failDirectoryRead();
      await account.reread();
      const view = account.state;
      expect(view?.kind === "signed-in" && view.error !== null && view.pcs?.some((row) => row.server_id === run.serverId)).toBe(true);
      expect(account.openKey).not.toBeNull();
      return result;
    };
    return account;
  }) : undefined;
  try {
    await run.openPage();
    expect({ attempts, apps: run.apps(), joins: run.navigations.length }).toEqual({ attempts: [true], apps: 1, joins: 0 });
  } finally {
    controller?.mockRestore();
  }
}, 5_000);

it.each(["future", "unreadable"] as const)("opens without a pairing sheet when the old service sends a %s window", async (kind) => {
  const attempts: boolean[] = [];
  const run = await accountPc({ newUntil: kind === "future" ? inADay() : "garbage", open: async (offer, options): Promise<RelayTransport> => {
    attempts.push(options?.accountOpensAll === true);
    return new Admitted(offer);
  } });
  expect(run.action()).toBe("open");
  await run.openPage();
  expect({ attempts, apps: run.apps(), navigations: run.navigations }).toEqual({ attempts: [true], apps: 1, navigations: [] });
});

it("after a completed add, the PC opens by key before its first heartbeat, with no join", async () => {
  const attempts: ("account" | "join")[] = [];
  const run = await accountPc({
    newUntil: inADay(), completed: true, seen: false, admits: true,
    open: async (offer, options) => {
      if (options?.accountOpensAll === true) { attempts.push("account"); return new Admitted(offer); }
      attempts.push("join");
      throw new RangeError("No join should be requested");
    },
  });
  expect(run.registrationKeys).toHaveLength(1);
  await run.openPage();
  await run.settled(() => run.apps() === 1 || run.current().state.kind === "failed");
  expect({ attempts, apps: run.apps(), admissionPosts: run.admissionPosts() }).toEqual({ attempts: ["account"], apps: 1, admissionPosts: 0 });
}, 5_000);

it("a new PC opens on a tap with no press, and again after a reload", async () => {
  const attempts: boolean[] = [];
  const run = await accountPc({ newUntil: inADay(), open: async (offer, options) => { attempts.push(options?.accountOpensAll === true); return new Admitted(offer); } });
  await run.follow(`/s/${run.serverId}/`);
  expect(run.navigations).toEqual([]);
  await run.settled(() => run.apps() === 1);
  expect(attempts).toEqual([true]);
  await run.openPage();
  expect(run.navigations).toEqual([]);
  await run.settled(() => run.apps() === 2);
  expect({ attempts, admissions: run.admissionPosts() }).toEqual({ attempts: [true, true], admissions: 0 });
}, 5_000);

it("keeps a prior admission as a restriction on refusal after sign-out", async () => {
  const run = await accountPc({ open: async () => { throw new MuxProtocolError("auth_failed", ""); } });
  const session = await run.accountStore.get("session"), key = await run.accountStore.get("signin_key");
  await run.accountStore.set("admitted_pcs", { acct_1: [run.endpoint] });
  await run.accountStore.clear();
  await run.accountStore.set("session", session); await run.accountStore.set("signin_key", key);
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "revoked" });
  expect(run.navigations).toEqual([]);
}, 5000);

it("records an admission for the account that opened the channel, not a later sign-in", async () => {
  const recorded = Promise.withResolvers<void>();
  const run = await accountPc({ open: async (offer, options) => {
    expect(options?.accountOpensAll).toBe(true);
    const session = await run.accountStore.get("session");
    if (!session) throw new Error("Missing sign-in");
    await run.accountStore.set("session", { ...session, account: "another", sign_in_id: "another-sign-in" });
    return new Admitted(offer);
  } });
  const update = run.accountStore.update.bind(run.accountStore);
  run.accountStore.update = async (name, change) => { await update(name, change); if (name === "admitted_pcs") recorded.resolve(); };
  await run.openPage(); await recorded.promise;
  expect(await run.accountStore.get("admitted_pcs")).toEqual({ acct_1: [run.endpoint] });
}, 5000);

const refusals = [
  ["not_listed, twice", () => refused("not_listed"), 2, "not-added-yet"],
  ["admission", () => refused("admission"), 1, "not-added-yet"],
] as const;

it.each(refusals)("an account-key refusal (%s) lands on its failure screen without pairing or removing the PC", async (_case, refusal, tries, failure) => {
  const attempts: boolean[] = [];
  const run = await accountPc({ newUntil: inADay(), open: async (_offer, options) => {
    attempts.push(options?.accountOpensAll === true);
    throw refusal();
  } });
  await run.openPage();
  expect({ attempts, navigations: run.navigations, apps: run.apps(), removed: removedMark(run.serverId), state: run.current().state }).toEqual({
    attempts: Array(tries).fill(true), navigations: [], apps: 0, removed: undefined,
    state: expect.objectContaining({ kind: "failed", failure, server_id: run.serverId }),
  });
});

it("a PC marked removed whose key is still refused opens no app and does not automatically pair", async () => {
  const attempts: boolean[] = [];
  const run = await accountPc({ newUntil: inADay(), open: async (_offer, options) => {
    attempts.push(options?.accountOpensAll === true);
    throw new MuxProtocolError("auth_failed", "");
  } });
  await run.accountStore.set("admitted_pcs", { acct_1: [run.endpoint] });
  markRemovedPc(run.serverId, "removed");
  expect(removedPcs()[run.serverId]).toBe("removed");
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "revoked" });
  expect({ attempts, apps: run.apps(), navigations: run.navigations, removed: removedMark(run.serverId) }).toEqual({ attempts: [true], apps: 0, navigations: [], removed: "removed" });
});

it("wire: a new PC receives an account-key attempt without a press and can refuse it", async () => {
  let auths = 0, joins = 0;
  const run = await accountPc({ newUntil: inADay(), open: (offer, options, identity) => {
    if (options?.accountOpensAll !== true) { joins++; throw new RangeError("Stop at the join"); }
    return openRelayTransport(offer, { ...options, socket: () => accountOpenPeer(identity, { features: [ACCOUNT_OPENS_ALL_FEATURE], auth: () => {
      auths++;
      return encodeFrame({ type: FrameType.SESSION_ERROR, stream_id: 0, flags: 0, payload: { code: "auth_failed", message: "" } });
    } }) });
  } });
  await run.openPage();
  expect(run.navigations).toEqual([]);
  await run.settled(() => {
    const { state } = run.current();
    return state.kind === "connecting" && state.unseenRetryAt !== undefined;
  });
  expect({ auths, joins, apps: run.apps(), removed: removedMark(run.serverId) }).toEqual({ auths: 1, joins: 0, apps: 0, removed: undefined });
});

/** A new PC whose answers to this device's account key are `answers` in turn (the last repeats); any codeless join counts in `joins`. */
async function unseenKeyPc(answers: readonly ("refuse" | "admit")[], newUntil: string | null = inADay()) {
  const keys: (string | undefined)[] = [];
  let joins = 0;
  const run = await accountPc({ newUntil, open: async (offer, options) => {
    if (options?.accountOpensAll !== true) { joins++; throw new MuxProtocolError("auth_failed", ""); }
    keys.push((await options.store?.get(offer.server_id))?.public_spki);
    // what a PC answers a key it has not read from the account yet (apps/host/relay/session.ts): a bare auth_failed
    if ((answers[keys.length - 1] ?? answers.at(-1)) === "refuse") throw new MuxProtocolError("auth_failed", "");
    return new Admitted(offer);
  } });
  return { run, keys, joins: () => joins };
}

const waitingForTheRead = (run: Awaited<ReturnType<typeof accountPc>>): boolean => {
  const { state } = run.current();
  return state.kind === "connecting" && state.unseenRetryAt !== undefined;
};

it.each(["new", "existing"])("%s PC retries only the account key once the PC has read its directory (D5)", async (age) => {
  const { run, keys, joins } = await unseenKeyPc(["refuse", "admit"], age === "new" ? inADay() : null);
  jest.useFakeTimers();
  await run.openPage();
  await run.settled(() => waitingForTheRead(run) || run.current().state.kind === "failed");
  expect(run.current().state).toMatchObject({ kind: "connecting", waiting: true, name: "Desk" });
  expect([waitingForTheRead(run), keys.length, joins()]).toEqual([true, 1, 0]);
  jest.advanceTimersByTime(65_000);
  await run.appOpened;
  expect([keys.length, joins(), run.apps(), run.navigations, removedMark(run.serverId)]).toEqual([2, 0, 1, [], undefined]);
});

it.each(["new", "existing"])("%s PC limits retries to six account reads and lets Try again start another (D5)", async (age) => {
  const { run, keys, joins } = await unseenKeyPc(["refuse"], age === "new" ? inADay() : null);
  jest.useFakeTimers();
  await run.openPage();
  for (let attempt = 1; attempt <= 5; attempt++) {
    await run.settled(() => waitingForTheRead(run) || run.current().state.kind === "failed");
    const waiting = run.current().state;
    expect(waiting.kind === "connecting" && waiting.unseenRetryAt).toBe(Date.now() + 65_000);
    if (attempt === 1) {
      const shown = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, run.current())));
      expect(shown).toContain("Desk may not have seen your sign-in yet. Trying again in 65 s.");
    }
    jest.advanceTimersByTime(64_999);
    expect(run.current().state).toBe(waiting);
    expect([keys.length, joins(), run.navigations]).toEqual([attempt, 0, []]);
    jest.advanceTimersByTime(1);
    await run.settled(() => keys.length === attempt + 1);
  }
  await run.settled(() => run.current().state.kind === "failed" || waitingForTheRead(run));
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "not-added-yet", server_id: run.serverId });
  expect([keys.length, joins(), run.navigations, removedMark(run.serverId)]).toEqual([6, 0, [], undefined]);
  run.current().onRetry();
  await run.settled(() => keys.length === 7 && waitingForTheRead(run));
  expect(joins()).toBe(0);
});

it("the account key tried again after a refusal is the one this device holds then, read again from the account", async () => {
  const { run, keys } = await unseenKeyPc(["refuse", "admit"]);
  jest.useFakeTimers();
  await run.openPage();
  await run.settled(() => waitingForTheRead(run));
  // the sign-in's key changed meanwhile (signed in again on this device): the PC lists only the new one
  const held = await run.accountStore.get("signin_key");
  if (held === undefined) throw new TypeError("Missing the sign-in's key");
  const replaced = { ...held, key: await newKey(), no: 8 };
  await run.accountStore.set("signin_key", replaced);
  jest.advanceTimersByTime(65_000);
  await run.appOpened;
  jest.useRealTimers();
  expect(keys).toEqual([held.key.public_spki, replaced.key.public_spki]);
});

it("Try again after a retry's account read did not answer reads the account again and signs in with the key held then", async () => {
  const { run, keys } = await unseenKeyPc(["refuse", "admit"]);
  jest.useFakeTimers();
  await run.openPage();
  await run.settled(() => waitingForTheRead(run));
  // the account does not answer the retry's read: the page says so
  const release = run.holdDirectory();
  jest.advanceTimersByTime(65_000);
  await run.settled(() => run.current().state.kind === "connecting" && !waitingForTheRead(run));
  jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
  await run.settled(() => run.current().state.kind === "failed");
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "account-silent" });
  // meanwhile this device signed in again: Try again reads the account and signs in with that sign-in's key
  const held = await run.accountStore.get("signin_key");
  if (held === undefined) throw new TypeError("Missing the sign-in's key");
  const replaced = { ...held, key: await newKey(), no: 8 };
  await run.accountStore.set("signin_key", replaced);
  release();
  run.current().onRetry();
  await run.appOpened;
  jest.useRealTimers();
  expect(keys).toEqual([held.key.public_spki, replaced.key.public_spki]);
});

it("a page left after its wait ended on a failure keeps that failure and its Try again", async () => {
  const { run, keys } = await unseenKeyPc(["refuse", "admit"]);
  jest.useFakeTimers();
  await run.openPage();
  await run.settled(() => waitingForTheRead(run));
  const release = run.holdDirectory();
  jest.advanceTimersByTime(65_000);
  await run.settled(() => run.current().state.kind === "connecting" && !waitingForTheRead(run));
  jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
  await run.settled(() => run.current().state.kind === "failed");
  // left once the failure is on screen: nothing of the wait is left to end, so Back finds the same failure
  run.leave();
  release();
  run.current().onRetry();
  await run.appOpened;
  jest.useRealTimers();
  expect({ tries: keys.length, apps: run.apps() }).toEqual({ tries: 2, apps: 1 });
});

it("a page left while it waits for the PC's read tries nothing more after the wait", async () => {
  const { run, keys } = await unseenKeyPc(["refuse", "admit"]);
  jest.useFakeTimers();
  await run.openPage();
  await run.settled(() => waitingForTheRead(run));
  const reads = (): number => run.requests.filter((path) => path === "/v1/pcs").length;
  const before = reads();
  const armed = jest.getTimerCount();
  run.leave();
  expect(jest.getTimerCount()).toBeLessThan(armed);
  jest.advanceTimersByTime(10 * 65_000);
  // a wait still counting would read the account at once, before it signs in again
  jest.useRealTimers();
  expect({ reads: reads() - before, tries: keys.length, apps: run.apps() }).toEqual({ reads: 0, tries: 1, apps: 0 });
});

it("a new PC that holds an automatic account sign-in shows the PC hold and retries until admitted", async () => {
  const delay = 3_000;
  let until = "";
  const attempts: boolean[] = [];
  const run = await accountPc({ newUntil: inADay(), open: async (offer, options) => {
    attempts.push(options?.accountOpensAll === true);
    if (attempts.length === 1) throw refused("held", { reason: "join_hold", until });
    return new Admitted(offer);
  } });
  jest.useFakeTimers();
  until = new Date(Date.now() + delay).toISOString();
  await run.openPage();
  await run.settled(() => { const { state } = run.current(); return state.kind === "connecting" && state.hold !== undefined; });
  expect(attempts).toEqual([true]);
  jest.advanceTimersByTime(delay);
  await run.appOpened;
  expect({ attempts, apps: run.apps(), navigations: run.navigations.length }).toEqual({ attempts: [true, true], apps: 1, navigations: 0 });
});

it("clearing every cache does not turn a previously admitted PC's refusal into a first-time retry", async () => {
  const attempts: boolean[] = [];
  const run = await accountPc({ open: async (offer, options) => {
    attempts.push(options?.accountOpensAll === true);
    if (attempts.length === 1) return new Admitted(offer);
    throw new MuxProtocolError("auth_failed", "");
  } });
  await run.openPage();
  await run.appOpened;
  for (const clear of [false, true]) {
    if (clear) { localStorage.clear(); sessionStorage.clear(); }
    await run.openPage();
    expect(run.current().state).toMatchObject({ kind: "failed", failure: "revoked", server_id: run.serverId });
    expect(removedMark(run.serverId)).toBe("removed");
  }
  expect({ attempts, navigations: run.navigations }).toEqual({ attempts: [true, true, true], navigations: [] });
}, 5000);

it("Cancel ends the retry and clearing both caches does not restore it on reopening (D5)", async () => {
  const { run, keys, joins } = await unseenKeyPc(["refuse"], null);
  jest.useFakeTimers();
  await run.openPage();
  await run.settled(() => waitingForTheRead(run));
  run.current().onCancel();
  await run.settled(() => ["list", "empty"].includes(run.current().state.kind));
  jest.advanceTimersByTime(10 * 65_000);
  jest.useRealTimers();
  expect([keys.length, joins(), run.navigations]).toEqual([1, 0, []]);

  localStorage.clear();
  sessionStorage.clear();
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "not-added-yet" });
  expect([keys.length, joins(), run.navigations]).toEqual([2, 0, []]);
}, 5000);

it("a new PC that ends an account session with auth_failed says the device was removed without trying to pair", async () => {
  let fatal: ((error: Error) => void) | undefined;
  const attempts: boolean[] = [];
  const run = await accountPc({ newUntil: inADay(), open: async (offer, options) => {
    attempts.push(options?.accountOpensAll === true);
    fatal = options?.onFatal;
    return new Admitted(offer);
  } });
  await run.openPage();
  await run.appOpened;
  if (fatal === undefined) throw new TypeError("the open session was given no way to end");
  fatal(new MuxProtocolError("auth_failed", ""));
  await run.settled(() => run.current().state.kind === "failed" && removedMark(run.serverId) === "removed");
  expect({ attempts, state: run.current().state, navigations: run.navigations, removed: removedMark(run.serverId) }).toEqual({
    attempts: [true], state: expect.objectContaining({ kind: "failed", failure: "revoked", server_id: run.serverId }), navigations: [], removed: "removed",
  });
});

it("T34, P18: a normal sign-in opens a listed unpaired PC as its registered account row", async () => {
  const admissions: { feature: boolean | undefined; row: string | null | undefined; key: string | undefined }[] = [];
  class Admitted extends RelayTransport {
    override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
  }
  const run = await accountPc({ open: async (offer, options) => {
    const row = await options?.store?.get(offer.server_id);
    admissions.push({ feature: options?.accountOpensAll, row: row?.device_id, key: row?.public_spki });
    return new Admitted(offer);
  } });
  const key = await run.accountStore.get("signin_key");
  const action = run.action();
  await run.openPage();
  expect({
    number: key?.no, action,
    admissions, apps: run.apps(), navigations: run.navigations, approvalRequests: run.admissionPosts(),
  }).toEqual({
    number: 7, action: "open",
    admissions: key ? [{ feature: true, row: accountDeviceId(run.serverId, key.key.public_spki), key: key.key.public_spki }] : [],
    apps: 1, navigations: [], approvalRequests: 0,
  });
});

it("writes a session the PC let this device into in the device's own record of its PCs, by the PC's relay key, and nothing for one it refused", async () => {
  class Admitted extends RelayTransport {
    override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
  }
  let endpoint = "";
  const before = Math.floor(Date.now() / 1000);
  const run = await accountPc({ open: async (offer, _options, identity) => { endpoint = Buffer.from(identity.publicKey).toString("hex"); return new Admitted(offer); } });
  await run.openPage();
  await run.settled(() => Object.keys(readSeenPcs("acct_1").pcs).length > 0);
  const kept = readSeenPcs("acct_1");
  expect(Object.keys(kept.pcs)).toEqual([endpoint]);
  // a PC the directory named and the account key opened: nothing this device did itself
  expect(kept.pcs[endpoint]).toMatchObject({ how: "none" });
  expect(kept.pcs[endpoint]!.since).toBeGreaterThanOrEqual(before);
  expect(kept.pcs[endpoint]!.last).toBe(kept.pcs[endpoint]!.since!);
  // a PC that refused the sign-in leaves no row
  const refused = await accountPc({ open: async () => { throw new MuxProtocolError("auth_failed", ""); } });
  await refused.openPage();
  // the refusal settles as a failure or the wait for the PC to read this device's sign-in (D5)
  await refused.settled(() => { const { state } = refused.current(); return state.kind === "failed" || (state.kind === "connecting" && state.unseenRetryAt !== undefined); });
  expect(Object.keys(readSeenPcs("acct_1").pcs)).toEqual([endpoint]);
});

it("T34: a sign-in on the hosted page registers its key under this device's name, which the PC's notice and lists then show", async () => {
  const run = await accountPc({ label: "Chrome (Android)", open: () => { throw new TypeError("no PC opens in this test"); } });
  expect(run.registrationLabels).toEqual(["Chrome (Android)"]);
});

/**
 * A PC's own page with a pairing saved here: each way it tried, in order (`account key`, or the saved pairing's own row),
 * once the page opened the app, put up a join or said why it failed (`failed`). `refuse` turns a way down by the error a PC would answer with.
 */
async function waysTried(saved: "finished" | "unfinished", { refuse, newUntil = null }: { refuse?: (accountKey: boolean) => Error | null; newUntil?: string | null } = {}) {
  const ways: (string | null | undefined)[] = [];
  const run = await accountPc({ saved, newUntil, open: async (offer, options) => {
    const accountKey = options?.accountOpensAll === true;
    ways.push(accountKey ? "account key" : (await options?.store?.get(offer.server_id))?.device_id);
    const refusal = refuse?.(accountKey) ?? null;
    if (refusal !== null) throw refusal;
    return new Admitted(offer);
  } });
  await run.openPage();
  await run.settled(() => run.apps() > 0 || run.navigations.length > 0 || run.current().state.kind === "failed");
  return { ways, counted: run.counted, apps: run.apps(), navigations: run.navigations, failed: run.current().state.kind === "failed" };
}

// Record only the successful way, once, however many attempts it took.
const openedBy = (ways: (string | null)[], way: TelemetryOpenWay) =>
  ({ ways, counted: [way], apps: 1, navigations: [], failed: false });

// change 8: the account key first for a PC of the account; a pairing here that never finished no longer holds it back
it("change 8: a pairing here that never finished no longer keeps the account key from opening the PC on its page", async () => {
  expect(await waysTried("unfinished")).toEqual(openedBy(["account key"], "account_key"));
});

it("change 8: an old PC that does not take the account's way goes on with the pairing here that never finished, one try each", async () => {
  expect(await waysTried("unfinished", { refuse: (accountKey) => (accountKey ? new AccountOpenUnsupportedError() : null) }))
    .toEqual(openedBy(["account key", null], "saved_fallback"));
});

it.each([
  ["does not list this device's account key", "auth_failed"],
  ["says the account key was taken back", "auth_revoked"],
] as const)("change 8: a PC that %s goes on with the pairing here that never finished, with no wait, removal or join", async (_case, code) => {
  expect(await waysTried("unfinished", { refuse: (accountKey) => (accountKey ? new MuxProtocolError(code, "") : null) }))
    .toEqual(openedBy(["account key", null], "saved_fallback"));
});

it.each(["timeout", "resource_exhausted"] as const)("change 8: a session the account key could not finish (%s) is no refusal: the pairing here that never finished does not take over", async (code) => {
  const ways: (string | null | undefined)[] = [];
  const run = await accountPc({ saved: "unfinished", open: async (offer, options) => {
    const accountKey = options?.accountOpensAll === true;
    ways.push(accountKey ? "account key" : (await options?.store?.get(offer.server_id))?.device_id);
    throw accountKey ? new MuxProtocolError(code, "") : new RangeError("the pairing must not be tried");
  } });
  await run.openPage();
  await run.settled(() => run.apps() > 0 || run.navigations.length > 0 || run.current().state.kind === "failed" || ways.length > 1);
  expect(ways.filter((way) => way !== "account key")).toEqual([]);
});

it("change 8: an old service window does not stop the account key from opening a PC with an unfinished pairing", async () => {
  expect(await waysTried("unfinished", { newUntil: inADay() })).toEqual(openedBy(["account key"], "account_key"));
});

// #16: a PC's own page opens by a finished pairing at once; it never waits on the account to pick a way
it("change 8: a PC's own page opens by its finished pairing here at once, without the account's read", async () => {
  expect(await waysTried("finished")).toEqual(openedBy(["paired-row"], "saved_pairing"));
});

it.each([
  ["no longer knows (an old saved pairing)", "auth_failed"],
  ["took back", "auth_revoked"],
  ["holds", "held"],
  ["does not list", "not_listed"],
  ["has not admitted", "admission"],
] as const)("change 8: a finished pairing here that its PC %s tries the account key once before the page says why", async (_case, code) => {
  expect(await waysTried("finished", { refuse: (accountKey) => (accountKey ? null : new MuxProtocolError(code, "")) }))
    .toEqual(openedBy(["paired-row", "account key"], "account_key"));
});

it("change 8: a finished pairing turned down whose PC turns the account key down too shows the pairing's own refusal, after one try of each", async () => {
  expect(await waysTried("finished", { refuse: (accountKey) => (accountKey ? new AccountOpenUnsupportedError() : new MuxProtocolError("auth_revoked", "")) }))
    .toEqual({ ways: ["paired-row", "account key"], counted: [], apps: 0, navigations: [], failed: true });
});

/** Runs every pending microtask chain this page started (a forget is a store write the open does not wait for). */

// DESIGN 2.3, the guard on 4012: a changed offer the account key met is the word, never the turned-down pairing's refusal
it("change 8: a finished pairing turned down, whose account key then meets a changed security offer, shows that refusal and forgets nothing", async () => {
  const ways: (string | null | undefined)[] = [];
  const run = await accountPc({ saved: "finished", open: async (offer, options) => {
    const accountKey = options?.accountOpensAll === true;
    ways.push(accountKey ? "account key" : (await options?.store?.get(offer.server_id))?.device_id);
    throw accountKey ? new SecurityOfferChangedError("relay") : new MuxProtocolError("auth_revoked", "");
  } });
  await run.openPage();
  await run.settled(() => run.current().state.kind === "offer-changed" || run.current().state.kind === "failed");
  expect({ ways, state: run.current().state.kind, forgotten: run.forgotten, removed: removedMark(run.serverId) })
    .toEqual({ ways: ["paired-row", "account key"], state: "offer-changed", forgotten: [], removed: undefined });
});

it.each([
  ["took back", "auth_revoked", true],
  ["holds", "held", false],
] as const)("change 8: a finished pairing its PC %s, then opened by the account key, is forgotten only when that refusal ended it", async (_case, code, forgets) => {
  const ways: (string | null | undefined)[] = [];
  const run = await accountPc({ saved: "finished", open: async (offer, options) => {
    const accountKey = options?.accountOpensAll === true;
    ways.push(accountKey ? "account key" : (await options?.store?.get(offer.server_id))?.device_id);
    if (accountKey) return new Admitted(offer);
    throw new MuxProtocolError(code, "");
  } });
  await run.openPage();
  await run.appOpened;
  if (forgets) await run.settled(() => run.forgotten.length > 0);
  // the PC let this device in by the account key: it is not marked removed, whatever its pairing met
  expect({ ways, forgotten: run.forgotten, removed: removedMark(run.serverId) })
    .toEqual({ ways: ["paired-row", "account key"], forgotten: forgets ? [[run.serverId, "paired-row"]] : [], removed: undefined });
});

it("change 8: a session the account key opened in place of a pairing that never finished, ended by the PC, never goes back to that pairing", async () => {
  let fatal: ((error: Error) => void) | undefined;
  const ways: string[] = [];
  const run = await accountPc({ saved: "unfinished", open: async (offer, options) => {
    const accountKey = options?.accountOpensAll === true;
    ways.push(accountKey ? "account key" : "pairing");
    if (accountKey) fatal = options?.onFatal;
    return new Admitted(offer);
  } });
  await run.openPage();
  await run.appOpened;
  if (fatal === undefined) throw new TypeError("the open session was given no way to end");
  fatal(new MuxProtocolError("auth_revoked", ""));
  await run.settled(() => run.current().state.kind === "failed" || run.apps() > 1);
  expect({ ways, apps: run.apps() }).toEqual({ ways: ["account key"], apps: 1 });
});

it("change 8: a session the account key opened after a pairing was turned down, ended by the PC, says its own end, never that pairing's refusal again", async () => {
  let fatal: ((error: Error) => void) | undefined;
  const run = await accountPc({ saved: "finished", open: async (offer, options) => {
    if (options?.accountOpensAll !== true) throw new MuxProtocolError("auth_failed", "");
    fatal = options.onFatal;
    return new Admitted(offer);
  } });
  await run.openPage();
  await run.appOpened;
  if (fatal === undefined) throw new TypeError("the open session was given no way to end");
  // a session lost, not a refusal: nothing about it says this device was removed
  fatal(new MuxProtocolError("timeout", ""));
  await run.settled(() => run.current().state.kind === "failed" || run.apps() > 1);
  expect(removedMark(run.serverId)).toBeUndefined();
});

it("change 8: a finished pairing turned down tries the account key even with an old new-PC window", async () => {
  expect(await waysTried("finished", { newUntil: inADay(), refuse: (accountKey) => (accountKey ? null : new MuxProtocolError("auth_revoked", "")) }))
    .toEqual(openedBy(["paired-row", "account key"], "account_key"));
});

// PR 16: the counter only counts. The PC's page opens the PC whatever the counter knows: its server's word on counting
// is still out for the whole open, and the same open goes on with counting on or off; only what is sent afterwards differs
it.each([["on", true], ["off", false]] as const)("PR 16: an open goes the same way with counting %s, never waiting on the counter", async (_mode, enabled) => {
  const sent: TelemetryCountsChange[] = [];
  let asked = 0;
  const counters = createUsageCounters({
    on: true, status: () => { asked++; return new Promise<TelemetryStatus | null>(() => {}); },
    send: (batch) => { sent.push(batch); return Promise.resolve(null); },
    narrow: () => false, now: () => Date.now(), setTimer: () => () => {},
  });
  const ways: (string | null | undefined)[] = [];
  const run = await accountPc({ saved: "finished", countOpen: (way) => counters.countOpenWay(way, LOCAL_MACHINE), open: async (offer, options) => {
    ways.push(options?.accountOpensAll === true ? "account key" : (await options?.store?.get(offer.server_id))?.device_id);
    return new Admitted(offer);
  } });
  await run.openPage();
  await run.appOpened;
  // opened, with the counter's word still out: nothing asked of the PC by it, nothing sent
  expect({ ways, apps: run.apps(), counted: run.counted, asked, sent }).toEqual({ ways: ["paired-row"], apps: 1, counted: ["saved_pairing"], asked: 0, sent: [] });
  const status = { enabled, blocked_by_env: false, notice_seen: true, counts_generation: 1, next: null } as unknown as TelemetryStatus;
  counters.heard(status);
  counters.flush(false);
  expect(sent.map((batch) => batch.add)).toEqual(enabled ? [{ open_by_saved_pairing: 1 }] : []);
});

it("P18: an account service without the release only receives the challenge probe and opens nothing automatically", async () => {
  const run = await accountPc({ release: false, open: () => { throw new TypeError("Should not open without a registered key"); } });
  expect(run.action()).toBe("join");
  expect(run.requests.filter((path) => path.startsWith("/v1/devices"))).toEqual(["/v1/devices/challenge"]);
  expect(await run.accountStore.get("signin_key")).toBeUndefined();
  await run.openPage();
  expect(run.navigations).toEqual([]);
  expect(run.current().state.kind).toBe("empty");
});

const refused = (code: string, hold?: HoldState) =>
  Object.assign(new MuxProtocolError("protocol_error", "PC refused"), { code, ...(hold === undefined ? {} : { hold }) });

it.each([
  ["account_unreachable", undefined, "The Ovis account service did not answer Desk. This page keeps trying."],
  ["account_readd_required", undefined, "Add Desk to your account again: on Desk, open Settings → Account."],
  ["internal_error", undefined, null],
  ["held", { reason: "frozen", block: "b".repeat(64) }, null],
] as const)("account refusal: %s waits, says why where the PC said it, and retries with the same key", async (code, hold, why) => {
  let attempts = 0;
  const run = await accountPc({ open: async (offer) => {
    if (++attempts === 1) throw refused(code, hold);
    return new class extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }(offer);
  } });
  const key = await run.accountStore.get("signin_key");
  jest.useFakeTimers();
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "connecting", waiting: true });
  const screen = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, run.current())));
  expect(screen).toContain("Waiting for Desk…");
  expect(screen).not.toMatch(/Not me|Approve|was removed/);
  if (why === null) expect(screen).not.toMatch(/account service|to your account again/);
  else expect(screen).toContain(why);
  jest.advanceTimersByTime(999);
  expect(attempts).toBe(1);
  jest.advanceTimersByTime(1);
  // the reason stays on screen while the page tries again: it does not blink out with every try
  const trying = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, run.current())));
  if (why !== null) expect([run.current().state.kind, trying.includes(why)]).toEqual(["connecting", true]);
  await run.appOpened;
  expect({ attempts, navigations: run.navigations, key: await run.accountStore.get("signin_key") }).toEqual({ attempts: 2, navigations: [], key });
});

it.each(["account_unreachable", "account_readd_required"] as const)("listing confirmation wire: %s in answer to AUTH reaches a client that offered the feature", async (code) => {
  const offered: boolean[] = [];
  const run = await accountPc({ open: (offer, options, identity) => openRelayTransport(offer, {
    ...options, socket: () => accountOpenPeer(identity, { features: [ACCOUNT_OPENS_ALL_FEATURE],
      hello: (frame) => { offered.push(frame.payload.features.includes("account-listing-errors-1")); },
      auth: () => accountOpenRefusalFrame(code, code) }),
  }) });
  jest.useFakeTimers();
  await run.openPage();
  const state = run.current().state;
  expect<object>({ offered, state, navigations: run.navigations }).toEqual({ offered: [true], state: expect.objectContaining({ kind: "connecting", waiting: true }), navigations: [] });
});

it("P18, T34: reloading after a lost registration reply opens the PC with the same sign-in key", async () => {
  const run = await accountPc({ loseRegistrationReply: true, open: async (offer) => new class extends RelayTransport {
    override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
  }(offer) });
  const pending = await run.accountStore.get("signin_key");
  if (pending === undefined) throw new TypeError("Missing pending registration");
  expect(pending.no).toBeNull();
  await run.reload();
  expect(run.action()).toBe("open");
  await run.openPage();
  expect(run.apps()).toBe(1);
  expect(run.registrationKeys).toEqual([pending.key.public_spki, pending.key.public_spki]);
});

it("P18, T34: refreshing the same shell after a lost registration reply opens the PC with the same key", async () => {
  const run = await accountPc({ loseRegistrationReply: true, open: async (offer) => new class extends RelayTransport {
    override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
  }(offer) });
  const pending = await run.accountStore.get("signin_key");
  if (pending === undefined) throw new TypeError("Missing pending registration");
  expect(pending.no).toBeNull();

  await run.current().onRefreshAccount?.();

  expect(run.action()).toBe("open");
  expect(run.registrationKeys).toEqual([pending.key.public_spki, pending.key.public_spki]);
});

/** A PC that turns the account's sign-in down, over the real wire: each hello it got, and every credential sent to it. */
async function refusingPc(peer: { readonly version: string; readonly provisional?: boolean }, second?: (signal: AbortSignal | undefined) => Promise<never>) {
  const hellos: { readonly features: readonly string[]; readonly required: readonly string[] }[] = [];
  const credentials: string[] = [];
  const reply = (code: "auth_failed") => encodeFrame({ type: FrameType.SESSION_ERROR, stream_id: 0, flags: 0, payload: { code, message: "" } });
  const run = await accountPc({ open: (offer, options, identity) => options?.accountOpensAll !== true && second ? second(options?.signal) : openRelayTransport(offer, {
    ...options, socket: () => accountOpenPeer(identity, { features: [], ...peer,
      hello: ({ payload }) => { hellos.push({ features: payload.features, required: payload.required_features }); },
      auth: () => { credentials.push("AUTH"); return reply("auth_failed"); },
      pair: () => { credentials.push("PAIR"); return reply("auth_failed"); },
    }),
  }) });
  return { run, hellos, credentials };
}

// #7322: such a PC is in no account, however new it is; only one from before 0.5.9 is too old for the account's sign-in
it.each([
  ["0.5.18 on, which refuses before it names its version", { version: "0.5.18" }, "not-in-account", 2],
  ["0.5.17, which names its version first", { version: "0.5.17", provisional: true }, "not-in-account", 1],
  ["0.5.9, the first to take the account's sign-in", { version: "0.5.9", provisional: true }, "not-in-account", 1],
  ["0.5.8, from before it", { version: "0.5.8", provisional: true }, "pc-older", 1],
  ["0.5.6 with its QR code open, which names no version either", { version: "0.5.6" }, "pc-older", 2],
] as const)("#7322: a PC that refuses the account's sign-in is asked its version only when it named none (%s)", async (_case, peer, failure, asked) => {
  const { run, hellos, credentials } = await refusingPc(peer);
  await run.openPage();
  await run.settled(() => run.current().state.kind === "failed");
  expect({ state: run.current().state, navigation: run.navigations, removed: removedMark(run.serverId), credentials }).toEqual({
    state: expect.objectContaining({ kind: "failed", failure, name: "Desk", server_id: run.serverId }), navigation: [], removed: undefined, credentials: [],
  });
  expect(hellos.map(({ required }) => required)).toEqual([[ACCOUNT_OPENS_ALL_FEATURE], []].slice(0, asked));
  // the question names nothing of the account
  if (asked === 2) expect(hellos[1]!.features).not.toContain(ACCOUNT_OPENS_ALL_FEATURE);
});

it("#7322: a PC whose version stays unknown is told no cause", async () => {
  const { run } = await refusingPc({ version: "0.5.18" }, () => Promise.reject(new RelayUnreachableError(1006)));
  await run.openPage();
  await run.settled(() => run.current().state.kind === "failed");
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "account-refused", server_id: run.serverId });
});

it("#7322: leaving while the PC is asked its version ends the question, and draws no failure", async () => {
  const asked = Promise.withResolvers<AbortSignal>();
  const { run } = await refusingPc({ version: "0.5.18" }, (signal) => new Promise((_resolve, reject) => {
    if (!signal) throw new TypeError("The question must end with the attempt");
    signal.addEventListener("abort", () => reject(signal.reason));
    asked.resolve(signal);
  }));
  const opened = run.openPage();
  const signal = await asked.promise;
  expect(run.current().state.kind).toBe("connecting");
  run.current().onCancel();
  expect(signal.aborted).toBe(true);
  await opened;
  expect(run.current().state.kind).not.toBe("failed");
});

// the page under test is 1.0.0 (shellVersion)
it.each([
  ["0.9.0", { kind: "failed", failure: "pc-older" }],
  ["1.0.0", { kind: "failed", failure: "needs-update" }],
  ["1.1.0", { kind: "app-outdated", platform: null }],
  [undefined, { kind: "failed", failure: "needs-update" }],
] as const)("#7322: a PC on %s that does not speak this app's protocol names the side that is old, or neither", async (version, shown) => {
  let opens = 0, reloads = 0;
  const run = await accountPc({ reload: async () => { reloads++; }, open: async () => {
    opens++;
    const error = new MuxProtocolError("unsupported_version", "");
    throw version === undefined ? error : withServer(error, { version, relayProtocol: 2 });
  } });
  await run.openPage();
  await run.settled(() => run.current().state.kind !== "connecting" && run.current().state.kind !== "list");
  expect({ opens, reloads, state: run.current().state }).toEqual({ opens: 1, reloads: 0, state: expect.objectContaining({ ...shown, name: "Desk" }) });
  if (shown.kind !== "app-outdated") return;
  // its button loads the page anew; opening again from this copy would only fail again
  run.current().onRetry();
  expect({ opens, reloads }).toEqual({ opens: 1, reloads: 1 });
});

it("#7322: a session whose PC left the account shows that it is asked again, then why", async () => {
  let fatal: ((error: Error) => void) | undefined, asks = 0;
  const run = await accountPc({ open: async (offer, options) => {
    if (options?.accountOpensAll === true) { fatal = options.onFatal; return new Admitted(offer); }
    asks++;
    throw new RelayUnreachableError(1006);
  } });
  await run.openPage();
  await run.settled(() => run.apps() === 1);
  fatal?.(new AccountOpenUnsupportedError());
  await run.settled(() => run.current().state.kind === "failed");
  expect({ asks, state: run.current().state }).toEqual({ asks: 1, state: expect.objectContaining({ failure: "account-refused", server_id: run.serverId }) });
});

// the open that got the session in is over by then: the question needs an end of its own, or it runs beside what comes next
it.each([
  ["Cancel", (run: Awaited<ReturnType<typeof accountPc>>) => run.current().onCancel()],
  ["another link", (run: Awaited<ReturnType<typeof accountPc>>) => {
    const pc = generateKeyPair().publicKey, link = new URL(encodeOffer({ v: 1, server_id: deriveServerId(pc), server_public_key: exportPublicKey(pc), relay: RELAY, name: "Other", code: "123456" }, APP));
    run.land(`${link.pathname}${link.hash}`);
  }],
] as const)("#7322: %s ends the question to a PC that refused an open session", async (_way, leave) => {
  let fatal: ((error: Error) => void) | undefined;
  const asked = Promise.withResolvers<AbortSignal | undefined>();
  const run = await accountPc({ open: async (offer, options) => {
    if (options?.accountOpensAll === true) { fatal = options.onFatal; return new Admitted(offer); }
    asked.resolve(options?.signal);
    return new Promise((_resolve, reject) => { options?.signal?.addEventListener("abort", () => reject(options.signal!.reason)); });
  } });
  await run.openPage();
  await run.settled(() => run.apps() === 1);
  fatal?.(new AccountOpenUnsupportedError());
  const signal = await asked.promise;
  expect({ state: run.current().state.kind, ended: signal?.aborted }).toEqual({ state: "connecting", ended: false });
  leave(run);
  expect(signal?.aborted).toBe(true);
});

it.each([
  ["not_listed", [true, true]],
  ["admission", [true]],
] as const)("T34, G5: %s lands on not-added-yet after the allowed account attempts", async (code, expected) => {
  const attempts: (boolean | undefined)[] = [];
  const run = await accountPc({ open: async (_offer, options) => {
    attempts.push(options?.accountOpensAll);
    throw refused(code);
  } });
  await run.openPage();
  expect({ attempts, navigation: run.navigations, apps: run.apps(), state: run.current().state }).toEqual({
    attempts: [...expected], navigation: [], apps: 0,
    state: expect.objectContaining({ kind: "failed", failure: "not-added-yet", server_id: run.serverId }),
  });
});

it("T34, T53, P17: the held device shows a neutral wait and retries when the PC's deadline expires", async () => {
  const delay = 4_321;
  const expired = Promise.withResolvers<boolean | undefined>();
  let attempts = 0;
  let until = "";
  const run = await accountPc({ open: async (_offer, options) => {
    if (++attempts === 1) throw refused("held", { reason: "join_hold", until });
    expired.resolve(options?.accountOpensAll);
    throw refused("admission");
  } });
  jest.useFakeTimers();
  until = new Date(Date.now() + delay).toISOString();
  await run.openPage();
  expect(run.current().state.kind).toBe("connecting");
  const screen = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, run.current())));
  expect(screen).toContain('role="status">Waiting for Desk…');
  expect(screen).not.toMatch(/<button[^>]*>\s*(?:Not me|Approve|Allow|It's me)\s*<\/button>/i);
  jest.advanceTimersByTime(delay - 1);
  expect(attempts).toBe(1);
  jest.advanceTimersByTime(1);
  expect(await expired.promise).toBe(true);
});

it.each<HoldState>([
  { reason: "catching_up" }, { reason: "join_hold", until: null }, { reason: "approval", request: "a".repeat(32) },
])("P7, T53: a temporary hold retries without notifying other devices: $reason", async (hold) => {
  let attempts = 0;
  const run = await accountPc({ open: async (offer) => {
    if (++attempts === 1) throw refused("held", hold);
    return new class extends RelayTransport {
      override get server() { return { version: "1.0.0", relayProtocol: RELAY_PROTOCOL }; }
    }(offer);
  } });
  jest.useFakeTimers();
  await run.openPage();
  jest.advanceTimersByTime(999);
  expect({ kind: run.current().state.kind, attempts }).toEqual({ kind: "connecting", attempts: 1 });
  const screen = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(RelayShell, run.current())));
  expect(screen).toContain('role="status">Waiting for Desk…');
  expect(screen).not.toMatch(/<button[^>]*>\s*(?:Not me|Approve|Allow|It's me)\s*<\/button>/i);
  jest.advanceTimersByTime(1);
  await run.appOpened;
  expect({ attempts, apps: run.apps(), navigations: run.navigations }).toEqual({ attempts: 2, apps: 1, navigations: [] });
  expect(run.requests).not.toContain("/v1/approval-requests");
});

it("T53: a hold deadline already past on this clock backs off rather than reconnecting immediately", async () => {
  let attempts = 0;
  let until = "";
  const run = await accountPc({ open: async () => {
    if (++attempts <= 2) throw refused("held", { reason: "join_hold", until });
    throw refused("admission");
  } });
  jest.useFakeTimers();
  until = new Date(Date.now() - 1_000).toISOString();
  await run.openPage();

  for (const [attempt, delay] of [[1, 1_000], [2, 2_000]] as const) {
    const waiting = run.current().state;
    expect(waiting).toMatchObject({ kind: "connecting", waiting: true });
    jest.advanceTimersByTime(delay - 1);
    expect(run.current().state).toBe(waiting);
    expect(attempts).toBe(attempt);
    jest.advanceTimersByTime(1);
    await run.settled(() => {
      const next = run.current().state;
      return next !== waiting && (next.kind === "failed" || (next.kind === "connecting" && next.hold !== undefined));
    });
    expect(attempts).toBe(attempt + 1);
  }
});

it.each([
  { code: "not_listed", auths: 2, screen: "not-added-yet" },
  { code: "admission", auths: 1, screen: "not-added-yet" },
  { code: "held", hold: { reason: "catching_up" }, auths: 1, screen: "connecting" },
  { code: "held", hold: { reason: "frozen", block: "b".repeat(64) }, auths: 1, screen: "connecting" },
  { code: "auth_revoked", auths: 1, screen: "revoked" },
] as const)("T34, G5, P7 wire: $code follows the decoded code, not the message 'held'", async (scenario) => {
  let auths = 0;
  const run = await accountPc({ open: (offer, options, identity) => openRelayTransport(offer, {
    ...options, socket: () => accountOpenPeer(identity, { features: [ACCOUNT_OPENS_ALL_FEATURE], auth: () => {
      auths++;
      return accountOpenRefusalFrame(scenario.code, "held", "hold" in scenario ? scenario.hold : undefined);
    } }),
  }) });
  jest.useFakeTimers();
  await run.openPage();
  const state = run.current().state;
  expect({ auths, screen: state.kind === "failed" ? state.failure : state.kind, navigation: run.navigations }).toEqual({
    auths: scenario.auths, screen: scenario.screen, navigation: [],
  });
});

it("T53, P17 wire: a held refusal whose notice is not published yet reaches the shell as a hold with no deadline", async () => {
  const run = await accountPc({ open: (offer, options, identity) => openRelayTransport(offer, {
    ...options, socket: () => accountOpenPeer(identity, { features: [ACCOUNT_OPENS_ALL_FEATURE], auth: () => accountOpenRefusalFrame("held", "", { reason: "join_hold", until: null }) }),
  }) });
  jest.useFakeTimers();
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "connecting", hold: { reason: "join_hold", until: null } });
});

it("OD3, T53, P17 wire: a held device asks again within a second, so when the PC lets it in early (It's me) the app opens before the deadline", async () => {
  const rows: string[] = [];
  let until = "";
  const run = await accountPc({ open: (offer, options, identity) => openRelayTransport(offer, {
    ...options, socket: () => accountOpenPeer(identity, { features: [ACCOUNT_OPENS_ALL_FEATURE], auth: (frame) => {
      const device_id = frame.payload.device_id;
      rows.push(device_id);
      return rows.length === 1
        ? accountOpenRefusalFrame("held", "", { reason: "join_hold", until })
        : encodeFrame({ type: FrameType.AUTH_OK, stream_id: 0, flags: 0, payload: { device_id, session_id: "cd".repeat(16), role: "drive" } });
    } }),
  }) });
  const key = await run.accountStore.get("signin_key");
  if (key === undefined) throw new TypeError("Missing registered key");
  const row = accountDeviceId(run.serverId, key.key.public_spki);
  jest.useFakeTimers();
  until = new Date(Date.now() + 10_000).toISOString();
  await run.openPage();
  expect({ rows, apps: run.apps() }).toEqual({ rows: [row], apps: 0 });
  jest.advanceTimersByTime(999);
  expect({ rows, apps: run.apps() }).toEqual({ rows: [row], apps: 0 });
  expect(run.current().state).toMatchObject({ kind: "connecting", hold: { reason: "join_hold", until } });
  jest.advanceTimersByTime(1);
  await run.appOpened;
  expect({ rows, apps: run.apps(), navigations: run.navigations }).toEqual({ rows: [row, row], apps: 1, navigations: [] });
});

it("T34 wire: the shell stays Connecting until the decoded hold deadline, then retries AUTH", async () => {
  const delay = 900;
  let until = "";
  const rows: string[] = [];
  const run = await accountPc({ open: (offer, options, identity) => openRelayTransport(offer, {
    ...options, socket: () => accountOpenPeer(identity, { features: [ACCOUNT_OPENS_ALL_FEATURE], auth: (frame) => {
      rows.push(frame.payload.device_id);
      return rows.length === 1
        ? accountOpenRefusalFrame("held", "", { reason: "join_hold", until })
        : accountOpenRefusalFrame("admission", "");
    } }),
  }) });
  jest.useFakeTimers();
  until = new Date(Date.now() + delay).toISOString();
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "connecting", hold: { reason: "join_hold", until } });
  jest.advanceTimersByTime(delay - 1);
  expect(rows).toHaveLength(1);
  jest.advanceTimersByTime(1);
  await run.settled(() => run.current().state.kind === "failed");
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "not-added-yet", server_id: run.serverId });
  const key = await run.accountStore.get("signin_key");
  if (key === undefined) throw new TypeError("Missing registered key");
  expect(rows).toEqual(Array(2).fill(accountDeviceId(run.serverId, key.key.public_spki)));
});

// a bare auth_failed to the account key means a removal only for a PC this account opened before: a record of those that
// cannot be read says the account did not answer, and opens, waits for or joins nothing
it("says the account did not answer when the record of PCs this account opened cannot be read after a bare refusal", async () => {
  const attempts: boolean[] = [];
  const run = await accountPc({ open: async (_offer, options) => { attempts.push(options?.accountOpensAll === true); throw new MuxProtocolError("auth_failed", ""); } });
  const get = run.accountStore.get.bind(run.accountStore);
  run.accountStore.get = async (name) => { if (name === "admitted_pcs") throw new DOMException("The store is gone", "UnknownError"); return get(name); };
  await run.openPage();
  expect(run.current().state).toMatchObject({ kind: "failed", failure: "account-silent", server_id: run.serverId });
  expect({ attempts, apps: run.apps(), navigations: run.navigations }).toEqual({ attempts: [true], apps: 0, navigations: [] });
});

/** One browser tab with a shared device store and its own render and connection events. */
function pairingTab(store: MemoryDeviceStore, entryUrl: string, open: NonNullable<RelayShellMount["open"]>) {
  let shown: RelayShellProps | undefined;
  let apps = 0;
  const ready = Promise.withResolvers<void>();
  const mounted = mountRelayShell({
    container: Object.create(null), entryUrl, shellVersion: "1.0.0", store, accountStore: memoryAccountStore(), accountService: null, open,
    createRoot: () => ({
      render(node) { if (isValidElement(node)) shown = shellProps(node); },
      unmount() {},
    }),
    renderApp: () => { apps++; ready.resolve(); return { render() {}, unmount() {} }; },
  });
  return {
    mounted, ready: ready.promise, apps: () => apps,
    async pair() {
      await until(() => shown?.state.kind === "confirm", "the pairing confirmation");
      shown!.onPair();
    },
    async revoked() {
      await until(() => shown?.state.kind === "failed", "the old session's refusal");
      expect(shown!.state).toMatchObject({ kind: "failed", failure: "revoked" });
    },
  };
}

async function savedPairing(deviceId: string) {
  const { publicKey } = generateKeyPair();
  const serverId = deriveServerId(publicKey);
  const initial = await newKey();
  const pending = await newKey();
  const device = { server_id: serverId, server_public_key: exportPublicKey(publicKey), relay: RELAY, name: "Desk", label: "Phone" };
  const store = new MemoryDeviceStore();
  const rows = store.devices;
  rows.set(serverId, { ...device, device_id: deviceId, private_key: initial.private_key, public_spki: initial.public_spki,
    pending_key: { private_key: pending.private_key, public_spki: pending.public_spki } });
  const promoted = () => {
    expect(rows.get(serverId)).toMatchObject({ device_id: deviceId, public_spki: pending.public_spki });
    expect(rows.get(serverId)?.pending_key).toBeUndefined();
  };
  return { serverId, device, initial, pending, store, rows, promoted, url: `${APP}/s/${serverId}/` };
}

it("promotes pending_key before account fallback without resurrecting a forgotten or replaced pairing", async () => {
  for (const scenario of ["promote", "forgotten", "repaired"] as const) {
    const pc = await savedPairing("old-row");
    const { serverId, initial, pending, rows } = pc;
    const replacement = scenario === "repaired" ? await newKey() : undefined;
    const tried: string[] = [];
    const tab = pairingTab(pc.store, pc.url, async (offer, options) => {
      const current = await options?.store?.get(offer.server_id);
      tried.push(current?.public_spki ?? "missing");
      if (tried.length > 1) return new Admitted(offer);
      if (scenario === "forgotten") rows.delete(serverId);
      if (replacement) {
        rows.set(serverId, { ...pc.device, device_id: "new-row", private_key: replacement.private_key, public_spki: replacement.public_spki });
      }
      throw new MuxProtocolError("auth_failed", "revoked");
    });
    await tab.mounted;
    if (scenario === "promote") {
      await tab.ready;
      expect(tab.apps()).toBe(1);
      expect(tried).toEqual([initial.public_spki, pending.public_spki]);
      pc.promoted();
    } else {
      await tab.revoked();
      expect(tab.apps()).toBe(0);
      expect(tried).toEqual([initial.public_spki]);
      if (replacement) expect(rows.get(serverId)).toMatchObject({ device_id: "new-row", public_spki: replacement.public_spki });
      else expect(rows.get(serverId)).toBeUndefined();
    }
  }
});

it("keeps a promotion when a second tab's refusal for the old key arrives late", async () => {
  const pc = await savedPairing("same-row");
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const tried: (string | undefined)[][] = [[], []];
  const first = pairingTab(pc.store, pc.url, async (offer, options) => {
    tried[0]!.push((await options?.store?.get(offer.server_id))?.public_spki);
    if (tried[0]!.length > 1) return new Admitted(offer);
    await started.promise;
    throw new MuxProtocolError("auth_failed", "revoked");
  });
  const second = pairingTab(pc.store, pc.url, async (offer, options) => {
    tried[1]!.push((await options?.store?.get(offer.server_id))?.public_spki);
    started.resolve();
    await release.promise;
    throw new MuxProtocolError("auth_failed", "revoked");
  });
  await first.ready;
  pc.promoted();
  release.resolve();
  await Promise.all([first.mounted, second.mounted]);
  await second.revoked();
  expect([first.apps(), second.apps()]).toEqual([1, 0]);
  expect(tried).toEqual([[pc.initial.public_spki, pc.pending.public_spki], [pc.initial.public_spki]]);
  pc.promoted();
  expect(removedMark(pc.serverId)).toBeUndefined();
});

it("fresh QR admission carries deviceKey so a stale revocation cannot delete a promoted key", async () => {
  const { publicKey } = generateKeyPair();
  const serverId = deriveServerId(publicKey);
  const initial = await newKey();
  const promoted = await newKey();
  const store = new MemoryDeviceStore();
  const pc = { server_id: serverId, server_public_key: exportPublicKey(publicKey), relay: RELAY, name: "Fresh" };
  const url = encodeOffer({ v: 1, ...pc, code: "123456" }, APP);
  let onFatal: ((error: Error) => void) | undefined;
  const tab = pairingTab(store, url, async (offer, options) => {
    onFatal = options?.onFatal;
    await store.update(serverId, () => ({ ...pc, label: "Phone", device_id: "fresh-row", private_key: initial.private_key, public_spki: initial.public_spki }));
    return new class extends Admitted {
      override get deviceId() { return "fresh-row"; }
      override get deviceKey() { return initial.public_spki; }
    }(offer);
  });
  await tab.mounted;
  await tab.pair();
  await tab.ready;

  // Another tab promotes a new key on the same row before the first tab hears the revocation.
  await store.update(serverId, () => ({ ...pc, label: "Phone", device_id: "fresh-row", private_key: promoted.private_key, public_spki: promoted.public_spki }));
  if (!onFatal) throw new Error("No handler for the paired session");
  onFatal(new MuxProtocolError("auth_revoked", "revoked"));
  await tab.revoked();
  expect(store.devices.get(serverId)).toMatchObject({ device_id: "fresh-row", public_spki: promoted.public_spki });
  expect(removedMark(serverId)).toBeUndefined();
});

/** Another tab signed out and in again: this browser's sign-in and its key are new ones, of the same account. */
async function signInAgainElsewhere(accountStore: Awaited<ReturnType<typeof accountPc>>["accountStore"]): Promise<void> {
  const session = await accountStore.get("session"), key = await accountStore.get("signin_key");
  if (session === undefined || key === undefined) throw new TypeError("Missing the sign-in");
  await accountStore.set("session", { ...session, sign_in_id: "signed-in-again" });
  await accountStore.set("signin_key", { ...key, sign_in_id: "signed-in-again", no: 8, key: await newKey() });
}

it("Check again after another tab signed in again asks the PC with the new sign-in's key", async () => {
  const keys: (string | undefined)[] = [];
  const run = await accountPc({ open: async (offer, options) => {
    keys.push((await options?.store?.get(offer.server_id))?.public_spki);
    throw new RelayPcOfflineError();
  } });
  await run.openPage();
  await signInAgainElsewhere(run.accountStore);
  run.current().onRetry();
  await run.settled(() => keys.length === 2 && run.current().state.kind === "failed");
  expect(run.current().state).toMatchObject({ failure: "pc-offline" });
  expect(keys[1]).toBe((await run.accountStore.get("signin_key"))?.key.public_spki);
  expect(keys[1]).not.toBe(keys[0]);
}, 5000);

it("Check again after another tab signed out offers the sign-in, and says nothing of the network", async () => {
  let asked = 0;
  const run = await accountPc({ open: async () => { asked++; throw new RelayPcOfflineError(); } });
  await run.openPage();
  await run.accountStore.set("session", undefined);
  run.current().onRetry();
  await run.settled(() => run.current().scoped && run.current().state.kind === "empty");
  expect(run.current().state).toMatchObject({ kind: "empty", account: { kind: "signed-out" } });
  expect(asked).toBe(1);
}, 5000);

it("an account PC's page whose account does not answer says so after the wait, and opens the PC once it answers", async () => {
  const opened: boolean[] = [];
  const run = await accountPc({ open: async (offer, options) => { opened.push(options?.accountOpensAll === true); return new Admitted(offer); } });
  const release = run.holdDirectory();
  jest.useFakeTimers();
  void run.openPage();
  await run.settled(() => run.current().state.kind === "connecting");
  jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
  await run.settled(() => run.current().state.kind !== "connecting");
  expect(run.current().state).toMatchObject({ kind: "empty", account: { kind: "signed-in", pcs: null, error: expect.stringContaining("could not be reached") } });
  jest.useRealTimers();
  release();
  await run.settled(() => run.apps() === 1);
  expect(opened).toEqual([true]);
}, 5000);

it("an account PC's page whose account could not be read opens the PC once Try again reads it", async () => {
  const opened: boolean[] = [];
  const run = await accountPc({ open: async (offer, options) => { opened.push(options?.accountOpensAll === true); return new Admitted(offer); } });
  run.failDirectoryRead();
  await run.openPage();
  expect({ scoped: run.current().scoped, state: run.current().state }).toMatchObject({ scoped: true, state: { kind: "empty", account: { kind: "signed-in", error: expect.stringContaining("could not be reached") } } });
  run.failDirectoryRead(false);
  void run.current().onRefreshAccount?.();
  await run.settled(() => run.apps() === 1);
  expect(opened).toEqual([true]);
}, 5000);

describe("a PC's page that failed for want of a network", () => {
  const failing = async (error: () => Error) => {
    let tries = 0;
    const run = await accountPc({ open: async () => { tries++; throw error(); } });
    await run.openPage();
    await run.settled(() => run.current().state.kind === "failed");
    return { run, tries: () => tries };
  };
  // a try draws Connecting before the event that made it returns
  const shows = (run: { current: () => RelayShellProps }): string => run.current().state.kind;

  it("opens it again once when the network comes back", async () => {
    browser.setVisibility("visible");
    const { run, tries } = await failing(() => new RelayUnreachableError(null));
    expect(tries()).toBe(1);
    window.dispatchEvent(new Event("online"));
    expect(shows(run)).toBe("connecting");
    await run.settled(() => tries() === 2 && shows(run) === "failed");
    // that return of the network is used: the page tries no more by itself
    document.dispatchEvent(new Event("visibilitychange"));
    expect(shows(run)).toBe("failed");
  }, 5000);

  it("waits until the page is shown when the network came back behind a locked screen", async () => {
    const { run, tries } = await failing(() => new RelayUnreachableError(null));
    window.dispatchEvent(new Event("online"));
    expect(shows(run)).toBe("failed");
    browser.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await run.settled(() => tries() === 2);
  }, 5000);

  // the account read before the open is part of the attempt: a return of the network from before it is used up by it
  it.each(["a press of Try again", "the wait's own next try"])("says after one wait that the account did not answer, when the network came back before %s", async (begun) => {
    browser.setVisibility("visible");
    const pressed = begun === "a press of Try again";
    const run = await accountPc({ open: async () => { throw new MuxProtocolError(pressed ? "admission" : "auth_failed", ""); } });
    jest.useFakeTimers();
    await run.openPage();
    await run.settled(() => pressed ? shows(run) === "failed" : waitingForTheRead(run));
    window.dispatchEvent(new Event("online"));
    run.holdDirectory();
    if (pressed) run.current().onRetry(); else jest.advanceTimersByTime(65_000);
    expect([shows(run), waitingForTheRead(run)]).toEqual(["connecting", false]);
    jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS);
    await run.settled(() => shows(run) === "failed");
    await Promise.resolve();
    expect(run.current().state).toMatchObject({ kind: "failed", failure: "account-silent" });
    // a return after the attempt began still gets its one try
    window.dispatchEvent(new Event("online"));
    expect(shows(run)).toBe("connecting");
  }, 5000);

  it("leaves a PC that is off to Check again", async () => {
    browser.setVisibility("visible");
    const { run } = await failing(() => new RelayPcOfflineError());
    window.dispatchEvent(new Event("online"));
    expect(shows(run)).toBe("failed");
  }, 5000);
});
