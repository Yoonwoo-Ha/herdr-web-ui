import { expect, it, spyOn } from "bun:test";
import { act, createElement, useEffect } from "react";
import { until, withGlobals } from "../test-helpers.ts";
import { openPage } from "../page.fixture.ts";
import { useRosterState } from "../useMachineRoster.ts";
import { memoryAccountStore, newKey } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { machinePath } from "../../../../../packages/protocol/machines.ts";
import { nativeTransport, setTransport, usesRelay } from "../../../../../next/bridge/lib/transport.ts";
import { installOtherPcs, OtherPcs, otherPcId, routedTransport } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { browserCandidates, browserPcOpen, migrateLegacyRelayPcs, resetLegacyRelayMigration, useBrowserTrees } from "./browserPcs.ts";
import { indexedDeviceStore, type ShellDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { MemoryDeviceStore } from "../../../../../next/bridge/lib/relay/device.fixture.ts";
import { failureOf } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { AccountOpenUnsupportedError, withServer } from "../../../../../packages/mux/relay-channel.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { toBase64Url } from "../../../../../packages/crypto/base64url.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";

const id = "d".repeat(32);
const peer: MyPc = { server_id: id, name: "Desk", offline: false, outdated: false, last_seen_at: null,
  added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
  join: { relay: "wss://relay.ovis.sh", server_public_key: "verified-key" } };
const candidates = (listed: Machine[]) => browserCandidates([peer], listed, "own", "acct", "signin", []);

it("projects one device tree for a verified peer, even if the server has an old watch link", () => {
  const saved: Machine = { id: "old", kind: "relay", relay: { server_id: id, relay: peer.join!.relay },
    name: peer.name, enabled: true, state: "connected", error: null, snapshot: null };
  expect(candidates([saved])).toEqual([]);
  expect(candidates([{ ...saved, view_only: true }, { ...saved, id: otherPcId(id) }])).toEqual(candidates([]));
  expect(candidates([])).toHaveLength(1);
  expect(browserCandidates([peer, peer], [], "own", "acct", "signin", [])).toHaveLength(1);
  expect(browserCandidates([peer], [], id, "acct", "signin", [])).toEqual([]);
  const { joined: _joined, ...pending } = peer;
  const { accountOpen: _accountOpen, ...unverified } = peer;
  expect(browserCandidates([pending, unverified], [], "own", "acct", "signin", [])).toEqual([]);
  expect(browserCandidates([peer], [], "own", "acct", "signin", [{ server_id: id, why: "here", account: "acct", at: 1 }])).toEqual([]);
});

it("a different sign-in even on the same account cannot open an old browser row", async () => {
  const store = memoryAccountStore();
  await store.set("session", { account: "acct", sign_in_id: "next", service: "https://account.test", provider: "github",
    access_token: "fixture", refresh_token: "fixture", expires_at: 1e12 });
  await store.set("signin_key", { account: "acct", sign_in_id: "next", key: await newKey(), no: 1 });
  let calls = 0;
  const open = browserPcOpen(store, async () => { calls++; throw new Error("unexpected open"); });
  await expect(open(id, new AbortController().signal, () => {}, candidates([])[0]!)).rejects.toBeInstanceOf(SignedOutError);
  expect(calls).toBe(0);
});

it("a browser tree without an open carrier never sends a peer request to its host", async () => {
  const transport = routedTransport(nativeTransport, { transportOf: () => undefined });
  const path = machinePath(otherPcId(id), "session");
  expect(usesRelay(path, transport)).toBe(true);
  expect(usesRelay(machinePath("local", "session"), transport)).toBe(false);
  expect(usesRelay(machinePath("saved", "session"), transport)).toBe(false);
  await expect(transport.fetch(path)).rejects.toThrow("Relay carrier is disconnected");
});

it.each(["drive", "watch"] as const)("shows the browser's %s tree once and restores the saved watch row on sign-out", async role => {
  const page = openPage();
  const saved: Machine = { id: "saved", kind: "relay", relay: { server_id: id, relay: peer.join!.relay },
    name: peer.name, enabled: true, state: "connected", error: null, view_only: true, snapshot: null };
  let failed!: (error: Error) => void;
  const others = new OtherPcs({
    ...pagePcDeps(),
    open: async (_id, _signal, onFatal) => {
      failed = onFatal;
      return { ...nativeTransport, kind: "relay", route: "relay", role, close: () => {}, fetch: async () => Response.json({}) };
    },
    events: (_id, _transport, events) => {
      events.live(true);
      events.machines([{ id: "local", kind: "local", name: peer.name, enabled: true, state: "connected", snapshot: null, error: null }]);
      return () => {};
    },
  });
  installOtherPcs(others);
  function Roster() {
    const { machines, setMachines } = useRosterState();
    // A second registration following the watch link makes a move to the bottom visible.
    useEffect(() => setMachines([saved, { kind: "address", id: "other", name: "Other", enabled: true, state: "connected", error: null, snapshot: null }]), []);
    return machines.map(machine => machine.id + (machine.view_only ? " watch" : " drive")).join(",");
  }
  try {
    await page.render(createElement(Roster));
    expect(page.container.textContent).toBe("saved watch,other drive");
    await act(async () => {
      others.setCandidates(candidates([saved]));
      others.setFolded(otherPcId(id), false);
    });
    expect(page.container.textContent).toBe(`${otherPcId(id)} ${role},other drive`);
    await act(async () => { failed(new Error("browser session ended")); });
    expect(others.failure(id)).toBeDefined();
    expect(page.container.textContent).toBe("saved watch,other drive");
    expect(others.folded(otherPcId(id))).toBe(false);
    await act(async () => { others.retry(id); });
    expect(page.container.textContent).toBe(`${otherPcId(id)} ${role},other drive`);
    await act(async () => { others.setCandidates([]); });
    expect(page.container.textContent).toBe("saved watch,other drive");
    expect(saved.view_only).toBe(true);
  } finally {
    installOtherPcs(null);
    await page.close();
  }
});

function server() {
  const { publicKey } = generateKeyPair();
  return { serverId: deriveServerId(publicKey), serverPublicKey: exportPublicKey(publicKey) };
}

async function savedDevice() {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { private_key: key.privateKey, public_spki: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey))) };
}

async function legacyDevice() {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", key.privateKey)));
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey)));
  return { pkcs8, spki };
}

it("migrates legacy host relay PCs into the browser device store and opens them without an account", async () => {
  resetLegacyRelayMigration();
  const { serverId, serverPublicKey } = server();
  const { pkcs8, spki } = await legacyDevice();
  const store = new MemoryDeviceStore();
  const deleted: string[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    if (url === "/api/machines/legacy-relay" && (init?.method ?? "GET") === "GET") {
      return Response.json({
        pcs: [{
          id: "legacy-1",
          name: "Accountless Lab",
          server_id: serverId,
          server_public_key: serverPublicKey,
          relay: "wss://relay.ovis.sh",
          device_id: "0123456789abcdef",
          label: "Ovis on desktop",
          public_spki: spki,
          private_pkcs8: pkcs8,
          direct: ["ws://192.168.1.50:7319"],
        }],
      });
    }
    if (url === "/api/machines/legacy-relay/legacy-1" && init?.method === "DELETE") {
      expect(new Headers(init.headers).get("x-herdr-machine")).toBe("1");
      expect(new Headers(init.headers).get("x-herdr-update")).toBe("1");
      deleted.push(url);
      return Response.json({ removed: true, remaining: 0 });
    }
    return new Response(null, { status: 404 });
  };

  expect(await migrateLegacyRelayPcs(store, fetcher as never)).toBe(1);
  expect(deleted).toEqual(["/api/machines/legacy-relay/legacy-1"]);
  const migrated = await store.get(serverId);
  expect(migrated).toBeDefined();
  expect(migrated?.device_id).toBe("0123456789abcdef");
  expect(migrated?.public_spki).toBe(spki);
  expect(migrated?.private_key.extractable).toBe(false);

  // Accountless browser exposes the migrated PC and opens it using its saved pairing without any account sign-in.
  const list = browserCandidates([], [], "own-pc", "", "", [], await store.list());
  expect(list).toEqual([{
    server_id: serverId,
    name: "Accountless Lab",
    relay: "wss://relay.ovis.sh",
    saved: { deviceId: "0123456789abcdef", publicSpki: spki, relay: "wss://relay.ovis.sh", serverPublicKey, direct: ["ws://192.168.1.50:7319"] },
  }]);

  const openedOffers: string[] = [];
  const open = browserPcOpen(memoryAccountStore(), async (offer, options) => {
    openedOffers.push(offer.server_id);
    expect(options?.accountOpensAll).toBeUndefined();
    expect(await options?.store?.get(serverId)).toBe(migrated);
    return { ...nativeTransport, kind: "relay", route: "relay", close: () => {} } as never;
  }, store);
  await open(serverId, new AbortController().signal, () => {}, list[0]!);
  expect(openedOffers).toEqual([serverId]);
});

it("preserves conflicting legacy credentials on disk and retries failed cleanup without data loss", async () => {
  resetLegacyRelayMigration();
  const { serverId, serverPublicKey } = server();
  const existing = await savedDevice();
  const { pkcs8, spki } = await legacyDevice();

  // Conflicting existing row in IndexedDB: must neither overwrite it nor DELETE the legacy file from disk.
  const conflictingStore = new MemoryDeviceStore();
  await conflictingStore.update(serverId, () => ({
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Existing",
    device_id: "different-row", label: "Browser", ...existing,
  }));
  const deletes: string[] = [];
  const legacyPayload = {
    pcs: [{
      id: "legacy-conflict", name: "Legacy", server_id: serverId, server_public_key: serverPublicKey,
      relay: "wss://relay.ovis.sh", device_id: "legacy-row", label: "Host", public_spki: spki, private_pkcs8: pkcs8,
    }],
  };
  let deleteStatus = 200;
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    if (url === "/api/machines/legacy-relay") return Response.json(legacyPayload);
    if (init?.method === "DELETE") { deletes.push(url); return new Response(null, { status: deleteStatus }); }
    return new Response(null, { status: 404 });
  };
  expect(await migrateLegacyRelayPcs(conflictingStore, fetcher as never)).toBe(0);
  expect(deletes).toEqual([]);
  expect((await conflictingStore.get(serverId))?.device_id).toBe("different-row");

  // Failed DELETE on fresh import leaves retry possible, and retry cleans up the identical committed credential.
  const freshStore = new MemoryDeviceStore();
  deleteStatus = 500;
  expect(await migrateLegacyRelayPcs(freshStore, fetcher as never)).toBe(0);
  expect((await freshStore.get(serverId))?.device_id).toBe("legacy-row");
  expect(deletes).toEqual(["/api/machines/legacy-relay/legacy-conflict"]);
  deleteStatus = 200;
  expect(await migrateLegacyRelayPcs(freshStore, fetcher as never)).toBe(1);
  expect(deletes).toEqual(["/api/machines/legacy-relay/legacy-conflict", "/api/machines/legacy-relay/legacy-conflict"]);
});

it("retains failed browser-saved PCs in OtherPcs rows so retry and Settings removal remain available", async () => {
  const { serverId, serverPublicKey } = server();
  const device = await savedDevice();
  const savedCandidates = browserCandidates([], [], "own-pc", "", "", [], [{
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Offline Lab",
    device_id: "0123456789abcdef", label: "Desktop", ...device,
  }]);
  let failed!: (error: Error) => void;
  const others = new OtherPcs({
    open: async (_id, _signal, onFatal) => {
      failed = onFatal;
      return { ...nativeTransport, kind: "relay", route: "relay", role: "drive", close: () => {}, fetch: async () => Response.json({}) };
    },
    events: (_id, _transport, events) => {
      events.live(true);
      events.machines([{ id: "local", kind: "local", name: "Offline Lab", enabled: true, state: "connected", snapshot: null, error: null }]);
      return () => {};
    },
    hidden: () => false,
    onVisibility: () => () => {},
    setTimeout: () => () => {},
    storage: null,
    foldKey: (id) => id,
  });
  try {
    others.setCandidates(savedCandidates);
    others.setFolded(otherPcId(serverId), false);
    await until(() => others.rows().some((row) => row.state === "connected"), "the saved PC to connect");
    failed(new Error("revoked"));
    expect(others.failure(serverId)).toBeDefined();
    expect(others.rows().map((row) => row.id)).toContain(otherPcId(serverId));
  } finally { others.dispose(); }
});

async function fallbackPc(store: ShellDeviceStore) {
  const { serverId, serverPublicKey } = server();
  const accountStore = memoryAccountStore();
  await accountStore.set("session", { service: "https://account.ovis.sh", account: "acct", sign_in_id: "signin", provider: "github", access_token: "a", refresh_token: "r", expires_at: Date.now() + 60_000 });
  await accountStore.set("signin_key", { account: "acct", sign_in_id: "signin", key: await newKey(), no: 1 });
  const save = async (index: number, label: string) => {
    const device = await savedDevice();
    await store.update(serverId, () => ({
      server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
      device_id: `saved-row-${index}`, label, ...device,
    }));
  };
  await save(1, "First Pairing");
  const accountPc: MyPc = {
    server_id: serverId, name: "Desk", offline: false, outdated: false, last_seen_at: null,
    added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
    join: { relay: "wss://relay.ovis.sh", server_public_key: serverPublicKey },
  };
  const openedTransports: Array<{ label: string; closed: boolean; onClosed: ReturnType<typeof Promise.withResolvers<void>>; requests: string[] }> = [];
  const connected = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const attempts: Array<{ accountOpensAll: boolean | undefined; label: string | undefined }> = [];
  const opener = browserPcOpen(accountStore, (async (_offer: unknown, options?: { accountOpensAll?: boolean; label?: string; store?: ShellDeviceStore }) => {
    attempts.push({ accountOpensAll: options?.accountOpensAll, label: options?.label });
    if (options?.accountOpensAll) throw new AccountOpenUnsupportedError();
    // a device the PC does not know gets its WELCOME and no further (openRelayChannel)
    if (await options?.store?.get(serverId) === undefined) throw withServer(new MuxProtocolError("auth_failed", "Pair this device first"), { version: "0.5.18", relayProtocol: 1 });
    const record = { label: options?.label ?? "", closed: false, onClosed: Promise.withResolvers<void>(), requests: [] as string[] };
    openedTransports.push(record);
    return {
      ...nativeTransport,
      route: "relay",
      fetch: async (input: RequestInfo | URL) => {
        const path = new URL(String(input instanceof Request ? input.url : input), "http://localhost").pathname;
        record.requests.push(path);
        return Response.json({});
      },
      close() { record.closed = true; record.onClosed.resolve(); },
    } as never;
  }) as never, store);
  const others = new OtherPcs({
    open: opener,
    events: (_machineId, _transport, callbacks) => {
      callbacks.machines([{
        id: "local", kind: "local", name: "Desk", enabled: true, state: "connected", error: null,
        snapshot: { connected: true, workspaces: [], panes: [], sessions: [], tabs: [] } as never,
      }]);
      connected[openedTransports.length - 1]?.resolve();
      return () => {};
    },
    hidden: () => false,
    onVisibility: () => () => {},
    setTimeout: () => () => {},
    storage: null,
    foldKey: (value) => value,
  });
  const routed = routedTransport(nativeTransport, others);
  const route = otherPcId(serverId);
  const ping = () => routed.fetch(machinePath(route, "/api/ping"));
  async function expectConnected(index: number, label: string) {
    await connected[index]!.promise;
    expect(openedTransports).toHaveLength(index + 1);
    if (index > 0) expect(openedTransports[index - 1]!.closed).toBe(true);
    expect(openedTransports[index]).toMatchObject({ label, closed: false });
    expect((await ping()).status).toBe(200);
    expect(openedTransports[index]!.requests).toContain("/api/ping");
  }
  async function expectDisconnected() {
    expect(openedTransports[1]!.closed).toBe(true);
    await expect(ping()).rejects.toThrow();
    expect(openedTransports).toHaveLength(2);
    expect(openedTransports[1]!.requests.filter((path) => path === "/api/ping")).toHaveLength(1);
  }
  return { accountStore, accountPc, others, serverId, route, save, openedTransports, attempts, expectConnected, expectDisconnected, ping };
}

it("tries a saved pairing after account refusal, replacing and removing it immediately when candidates change", async () => {
  const store = new MemoryDeviceStore();
  const pc = await fallbackPc(store);
  const { others, accountPc, route } = pc;
  const readCandidates = async () => browserCandidates([accountPc], [], "own-pc", "acct", "signin", [], await store.list());
  try {
    const initial = await readCandidates();
    expect(initial).toHaveLength(1);
    expect(initial[0]!.browser).toBeDefined();
    expect(initial[0]!.saved).toBeDefined();
    others.setInUse(route);
    others.setCandidates(initial);
    await pc.expectConnected(0, "First Pairing");
    expect(pc.attempts).toEqual([
      { accountOpensAll: true, label: expect.any(String) },
      { accountOpensAll: undefined, label: "First Pairing" },
    ]);

    await pc.save(2, "Second Pairing");
    others.setCandidates(await readCandidates());
    await pc.expectConnected(1, "Second Pairing");

    // The account is still listed. Removal must close the saved transport synchronously.
    await store.remove(pc.serverId);
    others.setCandidates(await readCandidates());
    await pc.expectDisconnected();
    await expect(others.openingTransport(route)).rejects.toBeInstanceOf(AccountOpenUnsupportedError);
    expect(await others.openingTransport(route)).toBeUndefined();
    // with no pairing left to open it by, its row says why the account did not (#7322)
    expect(others.failures().get(pc.serverId)).toBe("not-in-account");
  } finally { others.dispose(); }
});

it.each(["kept", "removed", "removed before an incomplete scan"] as const)(
  "retries a failed migration cleanup on visibility return with the pairing %s", async (pairing) => {
    const incomplete = pairing === "removed before an incomplete scan";
    const { serverId, serverPublicKey } = server();
    const { spki, pkcs8 } = await legacyDevice();
    const item = {
      id: "legacy-tree-1", name: "Migrated Box", server_id: serverId, server_public_key: serverPublicKey,
      relay: "wss://relay.ovis.sh", device_id: "legacy-dev-1", label: "Old Host", public_spki: spki, private_pkcs8: pkcs8,
    };
    let unreadable = false;
    let scans = 0;
    let deletes = 0;
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = new URL(String(input instanceof Request ? input.url : input), "http://localhost").pathname;
      if (path === "/api/machines/legacy-relay") {
        scans++;
        if (unreadable) return Response.json({ pcs: [], complete: false });
        // Older hosts omit complete. A newer host confirms a full scan after the outage.
        return Response.json({ pcs: deletes >= 2 ? [] : [item], complete: incomplete ? true : undefined });
      }
      if (path === `/api/machines/legacy-relay/${item.id}` && init?.method === "DELETE") {
        deletes++;
        return deletes === 1
          ? Response.json({ removed: false, remaining: 1, failed: true, error: { code: "delete_failed", message: "EACCES" } }, { status: 500 })
          : Response.json({ removed: true, remaining: 0 });
      }
      return new Response(null, { status: 404 });
    };
    const page = openPage();
    page.setGlobals({ indexedDB: fakeIndexedDB().factory });
    resetLegacyRelayMigration();
    using _fetch = spyOn(globalThis, "fetch").mockImplementation(fakeFetch as typeof fetch);
    using _warn = spyOn(console, "warn").mockImplementation(() => {});
    setTransport({ ...nativeTransport, fetch: fakeFetch });
    const others = new OtherPcs({
      open: async () => ({ ...nativeTransport, route: "relay", close() {} }),
      events: () => () => {},
      hidden: () => false,
      onVisibility: () => () => {},
      setTimeout: () => () => {},
      storage: null,
      foldKey: (value) => value,
    });
    let hidden = false;
    Object.defineProperty(page.window.document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
    const listed = () => others.rows().some((row) => row.id === otherPcId(serverId));
    const rowShown = Promise.withResolvers<void>();
    const unsub = others.subscribe(() => { if (listed()) rowShown.resolve(); });
    function Host() {
      useBrowserTrees(others, null, [], "own-pc", [], true, () => {});
      return null;
    }
    async function returnToPage() {
      for (const next of [true, false]) {
        hidden = next;
        await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
      }
    }
    try {
      await page.render(createElement(Host));
      await rowShown.promise;
      expect(deletes).toBe(1);
      expect(listed()).toBe(true);
      expect((await indexedDeviceStore.get(serverId))?.device_id).toBe(item.device_id);

      if (pairing !== "kept") {
        // remove() issues the saved-PC notification itself. The row must disappear before any retry.
        await act(async () => { await indexedDeviceStore.remove(serverId); });
        expect(await indexedDeviceStore.get(serverId)).toBeUndefined();
        expect(listed()).toBe(false);
      }
      if (incomplete) {
        unreadable = true;
        await returnToPage();
        expect(scans).toBe(2);
        expect(deletes).toBe(1);
        unreadable = false;
      }

      await returnToPage();
      expect(scans).toBe(incomplete ? 3 : 2);
      expect(deletes).toBe(2);
      const saved = await indexedDeviceStore.get(serverId);
      if (pairing === "kept") expect(saved?.device_id).toBe(item.device_id);
      else expect(saved).toBeUndefined();
      expect(listed()).toBe(pairing === "kept");
    } finally {
      unsub();
      others.dispose();
      setTransport(nativeTransport);
      resetLegacyRelayMigration();
      await page.close();
    }
  },
);

it("closes and refuses an active saved-fallback transport across visible windows when another window removes or replaces the pairing, and also rereads on focus/visibility", async () => {
  resetLegacyRelayMigration();
  const pageA = openPage("http://localhost/");
  pageA.setGlobals({ indexedDB: fakeIndexedDB().factory });
  const pc = await fallbackPc(indexedDeviceStore);
  const { accountStore, accountPc, serverId, others, openedTransports } = pc;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ pcs: [], complete: true }), { preconnect: globalThis.fetch.preconnect }));
  setTransport({ ...nativeTransport, fetch: async () => Response.json({ pcs: [], complete: true }) });
  const check = {
    account: "acct",
    source: { store: accountStore },
    pcs: { browserSignInId: "signin", directory: [accountPc] },
  } as unknown as Parameters<typeof useBrowserTrees>[1];
  const noMachines: Machine[] = [];
  const noRemovals: never[] = [];
  const noop = () => {};
  function WindowA() {
    useBrowserTrees(others, check, noMachines, "own-pc", noRemovals, true, noop);
    return null;
  }
  // Simulate a separate same-origin window B committing to shared IndexedDB so Window A never sees window B's local Event.
  const runInOtherWindow = async (fn: () => Promise<void>): Promise<void> => {
    const windowB = new (pageA.window.constructor as new (opts: { url: string }) => Window)({ url: "http://localhost/" });
    try { await withGlobals({ window: windowB }, fn); }
    finally {
      await (windowB as unknown as { happyDOM: { close: () => Promise<void> } }).happyDOM.close();
    }
  };
  try {
    others.setInUse(otherPcId(serverId));
    await pageA.render(createElement(WindowA));
    await pc.expectConnected(0, "First Pairing");

    // Window A stays visible as B replaces the pairing. No focus or visibility event helps it.
    await runInOtherWindow(() => pc.save(2, "Second Pairing"));
    await pc.expectConnected(1, "Second Pairing");

    // Window B removes the saved pairing while Window A remains visible: BroadcastChannel delivers the invalidation immediately.
    await runInOtherWindow(async () => {
      await indexedDeviceStore.remove(serverId);
    });
    await openedTransports[1]!.onClosed.promise;
    await pc.expectDisconnected();

    // Fallback when BroadcastChannel is unavailable: focus / visibility return rereads IndexedDB and closes a removed transport.
    await pc.save(3, "Third Pairing");
    await pc.expectConnected(2, "Third Pairing");
    await withGlobals({ BroadcastChannel: undefined }, async () => {
      await runInOtherWindow(async () => {
        await indexedDeviceStore.remove(serverId);
      });
      // Without BroadcastChannel, focus on Window A rereads IndexedDB and closes the stale fallback transport.
      await act(async () => { pageA.window.dispatchEvent(new pageA.window.Event("focus")); });
      await openedTransports[2]!.onClosed.promise;
      expect(openedTransports[2]!.closed).toBe(true);
      await expect(pc.ping()).rejects.toThrow();
      expect(openedTransports).toHaveLength(3);
    });
  } finally {
    others.dispose();
    setTransport(nativeTransport);
    fetchSpy.mockRestore();
    await pageA.close();
    resetLegacyRelayMigration();
  }
});

it.each([
  ["auth_failed", "not-added-yet"], ["not_listed", "not-added-yet"], ["auth_revoked", "revoked"],
] as const)("an account PC that answers the account key with %s reads %s", async (code, said) => {
  const { serverId, serverPublicKey } = server();
  const store = memoryAccountStore();
  await store.set("session", { service: "https://account.ovis.sh", account: "acct", sign_in_id: "signin", provider: "github", access_token: "a", refresh_token: "r", expires_at: Date.now() + 60_000 });
  await store.set("signin_key", { account: "acct", sign_in_id: "signin", key: await newKey(), no: 1 });
  const open = browserPcOpen(store, async () => { throw new MuxProtocolError(code, ""); }, new MemoryDeviceStore());
  const pc = { server_id: serverId, name: "Desk", relay: "wss://relay.ovis.sh", browser: { account: "acct", signInId: "signin", serverPublicKey } };
  const error = await open(serverId, new AbortController().signal, () => undefined, pc).then(() => null, (refusal: unknown) => refusal);
  expect(failureOf(error, { code: false, paired: true })).toBe(said);
});
