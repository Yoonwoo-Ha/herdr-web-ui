import { expect, it, spyOn } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage } from "../page.fixture.ts";
import { useRosterState } from "../useMachineRoster.ts";
import { memoryAccountStore, newKey } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { machinePath } from "../../../../../packages/protocol/machines.ts";
import { nativeTransport, setTransport, usesRelay } from "../transport.ts";
import { installOtherPcs, OtherPcs, otherPcId, routedTransport } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { browserCandidates, browserPcOpen, migrateLegacyRelayPcs, resetLegacyRelayMigration, SAVED_PCS_CHANGED_EVENT, useBrowserTrees } from "./browserPcs.ts";
import { indexedDeviceStore } from "../relay/device.ts";
import { MemoryDeviceStore } from "../relay/device.fixture.ts";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { AccountOpenUnsupportedError } from "../../../../../packages/mux/relay-channel.ts";
import { toBase64Url } from "../../../../../packages/crypto/base64url.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import type { MyPc } from "./myPcs.ts";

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
    useEffect(() => setMachines([saved, { kind: "ssh", id: "other", name: "Other", enabled: true, state: "connected", error: null, snapshot: null }]), []);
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

it("migrates legacy host relay PCs into the browser device store and opens them without an account", async () => {
  resetLegacyRelayMigration();
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const deviceKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", deviceKey.privateKey)));
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", deviceKey.publicKey)));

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
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const existingKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const existingSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", existingKey.publicKey)));
  const legacyKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const legacyPkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", legacyKey.privateKey)));
  const legacySpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", legacyKey.publicKey)));

  // Conflicting existing row in IndexedDB: must neither overwrite it nor DELETE the legacy file from disk.
  const conflictingStore = new MemoryDeviceStore();
  await conflictingStore.update(serverId, () => ({
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Existing",
    device_id: "different-row", label: "Browser", private_key: existingKey.privateKey, public_spki: existingSpki,
  }));
  const deletes: string[] = [];
  const legacyPayload = {
    pcs: [{
      id: "legacy-conflict", name: "Legacy", server_id: serverId, server_public_key: serverPublicKey,
      relay: "wss://relay.ovis.sh", device_id: "legacy-row", label: "Host", public_spki: legacySpki, private_pkcs8: legacyPkcs8,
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
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const deviceKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", deviceKey.publicKey)));
  const savedCandidates = browserCandidates([], [], "own-pc", "", "", [], [{
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Offline Lab",
    device_id: "0123456789abcdef", label: "Desktop", private_key: deviceKey.privateKey, public_spki: spki,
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
  others.setCandidates(savedCandidates);
  others.setFolded(otherPcId(serverId), false);
  for (let i = 0; i < 20 && others.rows().every((row) => row.state !== "connected"); i++) await Promise.resolve();
  failed(new Error("revoked"));
  expect(others.failure(serverId)).toBeDefined();
  expect(others.rows().map((row) => row.id)).toContain(otherPcId(serverId));
});

it("falls back to a browser-saved pairing when an eligible browser account open is refused", async () => {
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const savedKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const savedSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", savedKey.publicKey)));
  const accountStore = memoryAccountStore();
  await accountStore.set("session", { service: "https://account.ovis.sh", account: "acct", sign_in_id: "signin", provider: "github", access_token: "a", refresh_token: "r", expires_at: Date.now() + 60_000 });
  await accountStore.set("signin_key", { account: "acct", sign_in_id: "signin", key: await newKey(), no: 1 });
  const deviceStore = new MemoryDeviceStore();
  await deviceStore.update(serverId, () => ({
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
    device_id: "saved-row-1", label: "Migrated host", private_key: savedKey.privateKey, public_spki: savedSpki,
  }));
  const accountPc: MyPc = {
    server_id: serverId, name: "Desk", offline: false, outdated: false, last_seen_at: null,
    added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
    join: { relay: "wss://relay.ovis.sh", server_public_key: serverPublicKey },
  };
  const candidates = browserCandidates([accountPc], [], "own-pc", "acct", "signin", [], await deviceStore.list());
  expect(candidates).toHaveLength(1);
  expect(candidates[0]!.browser).toBeDefined();
  expect(candidates[0]!.saved).toBeDefined();
  const attempts: Array<{ accountOpensAll: boolean | undefined; label: string | undefined }> = [];
  const opener = browserPcOpen(accountStore, (async (_offer: unknown, options?: { accountOpensAll?: boolean; label?: string }) => {
    attempts.push({ accountOpensAll: options?.accountOpensAll, label: options?.label });
    if (options?.accountOpensAll) throw new AccountOpenUnsupportedError();
    return { ...nativeTransport, route: "relay", close() {} } as never;
  }) as never, deviceStore);
  const opened = await opener(serverId, new AbortController().signal, () => {}, candidates[0]!);
  expect(opened).toBeDefined();
  expect(attempts).toEqual([
    { accountOpensAll: true, label: expect.any(String) },
    { accountOpensAll: undefined, label: "Migrated host" },
  ]);
});

it("closes an active saved-fallback OtherPcs transport when the saved pairing is removed or replaced", async () => {
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const firstKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const firstSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", firstKey.publicKey)));
  const secondKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const secondSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", secondKey.publicKey)));
  const accountStore = memoryAccountStore();
  await accountStore.set("session", { service: "https://account.ovis.sh", account: "acct", sign_in_id: "signin", provider: "github", access_token: "a", refresh_token: "r", expires_at: Date.now() + 60_000 });
  await accountStore.set("signin_key", { account: "acct", sign_in_id: "signin", key: await newKey(), no: 1 });
  const deviceStore = new MemoryDeviceStore();
  await deviceStore.update(serverId, () => ({
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
    device_id: "saved-row-1", label: "First Pairing", private_key: firstKey.privateKey, public_spki: firstSpki,
  }));
  const accountPc: MyPc = {
    server_id: serverId, name: "Desk", offline: false, outdated: false, last_seen_at: null,
    added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
    join: { relay: "wss://relay.ovis.sh", server_public_key: serverPublicKey },
  };
  const openedTransports: Array<{ label: string; closed: boolean; requests: string[] }> = [];
  const connected = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const opener = browserPcOpen(accountStore, (async (_offer: unknown, options?: { accountOpensAll?: boolean; label?: string }) => {
    if (options?.accountOpensAll) throw new AccountOpenUnsupportedError();
    const record = { label: options?.label ?? "", closed: false, requests: [] as string[] };
    openedTransports.push(record);
    return {
      ...nativeTransport,
      route: "relay",
      fetch: async (input: RequestInfo | URL) => {
        const path = new URL(String(input instanceof Request ? input.url : input), "http://localhost").pathname;
        record.requests.push(path);
        return Response.json({});
      },
      close() { record.closed = true; },
    } as never;
  }) as never, deviceStore);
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
  try {
    others.setInUse(otherPcId(serverId));
    others.setCandidates(browserCandidates([accountPc], [], "own-pc", "acct", "signin", [], await deviceStore.list()));
    await connected[0]!.promise;
    expect(openedTransports).toHaveLength(1);
    expect(openedTransports[0]).toMatchObject({ label: "First Pairing", closed: false });
    expect((await routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).status).toBe(200);
    expect(openedTransports[0]!.requests).toContain("/api/ping");

    // Replacing the saved pairing invalidates and closes the first fallback transport, then reconnects on the replacement.
    await deviceStore.update(serverId, () => ({
      server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
      device_id: "saved-row-2", label: "Second Pairing", private_key: secondKey.privateKey, public_spki: secondSpki,
    }));
    others.setCandidates(browserCandidates([accountPc], [], "own-pc", "acct", "signin", [], await deviceStore.list()));
    await connected[1]!.promise;
    expect(openedTransports[0]!.closed).toBe(true);
    expect(openedTransports[1]).toMatchObject({ label: "Second Pairing", closed: false });
    expect((await routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).status).toBe(200);
    expect(openedTransports[1]!.requests).toContain("/api/ping");

    // Removing the saved pairing while the account candidate stays present closes the active fallback transport immediately
    // and stops routed requests from continuing on the removed pairing.
    await deviceStore.remove(serverId);
    others.setCandidates(browserCandidates([accountPc], [], "own-pc", "acct", "signin", [], await deviceStore.list()));
    expect(openedTransports[1]!.closed).toBe(true);
    await expect(routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).rejects.toThrow();
    await expect(others.openingTransport(otherPcId(serverId))).rejects.toBeInstanceOf(AccountOpenUnsupportedError);
    expect(await others.openingTransport(otherPcId(serverId))).toBeUndefined();
    expect(openedTransports).toHaveLength(2);
    expect(openedTransports[1]!.requests.filter((path) => path === "/api/ping")).toHaveLength(1);
  } finally {
    others.dispose();
  }
});

it("does not resurrect an explicitly removed PC when failed legacy cleanup retries on visibility return", async () => {
  resetLegacyRelayMigration();
  const page = openPage();
  const idbDescriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const legacyKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const legacyPkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", legacyKey.privateKey)));
  const legacySpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", legacyKey.publicKey)));
  let deleteCalls = 0;
  const firstDelete = Promise.withResolvers<void>();
  const secondDelete = Promise.withResolvers<void>();
  const legacyPayload = {
    pcs: [{
      id: "legacy-removed-1", name: "Removed Box", server_id: serverId, server_public_key: serverPublicKey,
      relay: "wss://relay.ovis.sh", device_id: "legacy-dev-removed", label: "Old Host", public_spki: legacySpki, private_pkcs8: legacyPkcs8,
    }],
  };
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input instanceof Request ? input.url : input), "http://localhost").pathname;
    if (path === "/api/machines/legacy-relay") return Response.json(deleteCalls >= 2 ? { pcs: [] } : legacyPayload);
    if (path === "/api/machines/legacy-relay/legacy-removed-1" && init?.method === "DELETE") {
      deleteCalls++;
      if (deleteCalls === 1) {
        firstDelete.resolve();
        return Response.json({ removed: false, remaining: 1, failed: true, error: { code: "delete_failed", message: "EACCES" } }, { status: 500 });
      }
      secondDelete.resolve();
      return Response.json({ removed: true, remaining: 0 }, { status: 200 });
    }
    return new Response(null, { status: 404 });
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fakeFetch as typeof fetch);
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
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
  const rowShown = Promise.withResolvers<void>();
  const unsub = others.subscribe(() => {
    if (others.rows().some((row) => row.id === otherPcId(serverId))) rowShown.resolve();
  });
  function Host() {
    useBrowserTrees(others, null, [], "own-pc", [], true, () => {});
    return null;
  }
  try {
    await page.render(createElement(Host));
    await firstDelete.promise;
    await rowShown.promise;
    expect(deleteCalls).toBe(1);
    expect((await indexedDeviceStore.get(serverId))?.device_id).toBe("legacy-dev-removed");

    // Owner explicitly removes the migrated PC (SettingsDevicesPage flow) while the legacy file still sits on disk.
    await indexedDeviceStore.remove(serverId);
    await act(async () => { page.window.dispatchEvent(new page.window.Event(SAVED_PCS_CHANGED_EVENT)); });
    expect(await indexedDeviceStore.get(serverId)).toBeUndefined();

    // Returning to visibility retries disk cleanup without re-importing the removed credential.
    hidden = true;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    hidden = false;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    await secondDelete.promise;
    await act(async () => { await Promise.resolve(); });
    expect(deleteCalls).toBe(2);
    expect(await indexedDeviceStore.get(serverId)).toBeUndefined();
    expect(others.rows().map((row) => row.id)).not.toContain(otherPcId(serverId));
  } finally {
    unsub();
    others.dispose();
    setTransport(nativeTransport);
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
    await page.close();
    if (idbDescriptor) Object.defineProperty(globalThis, "indexedDB", idbDescriptor);
    else Reflect.deleteProperty(globalThis, "indexedDB");
    resetLegacyRelayMigration();
  }
});

it("retries failed legacy migration cleanup through the useBrowserTrees lifecycle on return", async () => {
  resetLegacyRelayMigration();
  const page = openPage();
  const idbDescriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const legacyKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const legacyPkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", legacyKey.privateKey)));
  const legacySpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", legacyKey.publicKey)));
  let deleteCalls = 0;
  const firstDelete = Promise.withResolvers<void>();
  const secondDelete = Promise.withResolvers<void>();
  const legacyPayload = {
    pcs: [{
      id: "legacy-tree-1", name: "Migrated Box", server_id: serverId, server_public_key: serverPublicKey,
      relay: "wss://relay.ovis.sh", device_id: "legacy-dev-1", label: "Old Host", public_spki: legacySpki, private_pkcs8: legacyPkcs8,
    }],
  };
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input instanceof Request ? input.url : input), "http://localhost").pathname;
    if (path === "/api/machines/legacy-relay") return Response.json(deleteCalls >= 2 ? { pcs: [] } : legacyPayload);
    if (path === "/api/machines/legacy-relay/legacy-tree-1" && init?.method === "DELETE") {
      deleteCalls++;
      if (deleteCalls === 1) {
        firstDelete.resolve();
        return Response.json({ removed: false, remaining: 1, failed: true, error: { code: "delete_failed", message: "EACCES" } }, { status: 500 });
      }
      secondDelete.resolve();
      return Response.json({ removed: true, remaining: 0 }, { status: 200 });
    }
    return new Response(null, { status: 404 });
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fakeFetch as typeof fetch);
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  setTransport({ ...nativeTransport, fetch: fakeFetch });
  const others = new OtherPcs({
    open: async () => ({ ...nativeTransport, route: "relay", close() {} }),
    events: () => () => {},
    hidden: () => false,
    onVisibility: () => () => {},
    setTimeout: () => () => {},
    storage: null,
    foldKey: (id) => id,
  });
  let hidden = false;
  Object.defineProperty(page.window.document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  const rowShown = Promise.withResolvers<void>();
  const unsub = others.subscribe(() => {
    if (others.rows().some((row) => row.id === otherPcId(serverId))) rowShown.resolve();
  });
  function Host() {
    useBrowserTrees(others, null, [], "own-pc", [], true, () => {});
    return null;
  }
  try {
    await page.render(createElement(Host));
    await firstDelete.promise;
    await rowShown.promise;
    expect(deleteCalls).toBe(1);
    expect(others.rows().map((row) => row.id)).toContain(otherPcId(serverId));
    // Returning to visibility retries cleanup automatically because failed DELETE reset legacyMigrationStarted.
    hidden = true;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    hidden = false;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    await secondDelete.promise;
    expect(deleteCalls).toBe(2);
  } finally {
    unsub();
    setTransport(nativeTransport);
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
    await page.close();
    if (idbDescriptor) Object.defineProperty(globalThis, "indexedDB", idbDescriptor);
    else Reflect.deleteProperty(globalThis, "indexedDB");
    resetLegacyRelayMigration();
  }
});

it("retains cleanup markers across an incomplete host snapshot so transient read errors never resurrect a removed PC", async () => {
  resetLegacyRelayMigration();
  const page = openPage();
  const idbDescriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const legacyKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const legacyPkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", legacyKey.privateKey)));
  const legacySpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", legacyKey.publicKey)));
  let phase: "initial" | "unreadable" | "recovered" | "deleted" = "initial";
  let deleteCalls = 0;
  let unreadableGets = 0;
  const firstDelete = Promise.withResolvers<void>();
  const unreadableSeen = Promise.withResolvers<void>();
  const secondDelete = Promise.withResolvers<void>();
  const legacyItem = {
    id: "legacy-transient-1", name: "Transient Box", server_id: serverId, server_public_key: serverPublicKey,
    relay: "wss://relay.ovis.sh", device_id: "legacy-dev-transient", label: "Old Host", public_spki: legacySpki, private_pkcs8: legacyPkcs8,
  };
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input instanceof Request ? input.url : input), "http://localhost").pathname;
    if (path === "/api/machines/legacy-relay") {
      if (phase === "unreadable") {
        unreadableGets++;
        unreadableSeen.resolve();
        return Response.json({ pcs: [], complete: false });
      }
      if (phase === "deleted") return Response.json({ pcs: [], complete: true });
      return Response.json({ pcs: [legacyItem], complete: true });
    }
    if (path === "/api/machines/legacy-relay/legacy-transient-1" && init?.method === "DELETE") {
      deleteCalls++;
      if (deleteCalls === 1) {
        firstDelete.resolve();
        return Response.json({ removed: false, remaining: 1, failed: true, error: { code: "delete_failed", message: "EACCES" } }, { status: 500 });
      }
      phase = "deleted";
      secondDelete.resolve();
      return Response.json({ removed: true, remaining: 0 }, { status: 200 });
    }
    return new Response(null, { status: 404 });
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fakeFetch as typeof fetch);
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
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
  const rowShown = Promise.withResolvers<void>();
  const unsub = others.subscribe(() => {
    if (others.rows().some((row) => row.id === otherPcId(serverId))) rowShown.resolve();
  });
  function Host() {
    useBrowserTrees(others, null, [], "own-pc", [], true, () => {});
    return null;
  }
  try {
    // 1. Initial migration imports the PC, but DELETE fails with 500.
    await page.render(createElement(Host));
    await firstDelete.promise;
    await rowShown.promise;
    expect(deleteCalls).toBe(1);
    expect((await indexedDeviceStore.get(serverId))?.device_id).toBe("legacy-dev-transient");

    // 2. Owner explicitly removes the imported pairing.
    await indexedDeviceStore.remove(serverId);
    expect(await indexedDeviceStore.get(serverId)).toBeUndefined();

    // 3. A subsequent migration runs while the legacy file is temporarily unreadable ({ pcs: [], complete: false }).
    phase = "unreadable";
    hidden = true;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    hidden = false;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    await unreadableSeen.promise;
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(unreadableGets).toBe(1);
    expect(deleteCalls).toBe(1);

    // 4. File access recovers. The retained cleanup marker deletes the legacy file without resurrecting it in IndexedDB.
    phase = "recovered";
    hidden = true;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    hidden = false;
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    await secondDelete.promise;
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(deleteCalls).toBe(2);
    expect(await indexedDeviceStore.get(serverId)).toBeUndefined();
    expect(others.rows().map((row) => row.id)).not.toContain(otherPcId(serverId));
  } finally {
    unsub();
    others.dispose();
    setTransport(nativeTransport);
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
    await page.close();
    if (idbDescriptor) Object.defineProperty(globalThis, "indexedDB", idbDescriptor);
    else Reflect.deleteProperty(globalThis, "indexedDB");
    resetLegacyRelayMigration();
  }
});

it("closes and refuses an active saved-fallback transport across visible windows when another window removes or replaces the pairing, and also rereads on focus/visibility", async () => {
  resetLegacyRelayMigration();
  const pageA = openPage("http://localhost/");
  const idbDescriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const firstKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const firstSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", firstKey.publicKey)));
  const secondKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const secondSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", secondKey.publicKey)));
  const thirdKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const thirdSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", thirdKey.publicKey)));
  const accountStore = memoryAccountStore();
  await accountStore.set("session", { service: "https://account.ovis.sh", account: "acct", sign_in_id: "signin", provider: "github", access_token: "a", refresh_token: "r", expires_at: Date.now() + 60_000 });
  await accountStore.set("signin_key", { account: "acct", sign_in_id: "signin", key: await newKey(), no: 1 });
  await indexedDeviceStore.update(serverId, () => ({
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
    device_id: "saved-win-1", label: "First Pairing", private_key: firstKey.privateKey, public_spki: firstSpki,
  }));
  const accountPc: MyPc = {
    server_id: serverId, name: "Desk", offline: false, outdated: false, last_seen_at: null,
    added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
    join: { relay: "wss://relay.ovis.sh", server_public_key: serverPublicKey },
  };
  const openedTransports: Array<{ label: string; closed: boolean; onClosed: ReturnType<typeof Promise.withResolvers<void>>; requests: string[] }> = [];
  const connected = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const opener = browserPcOpen(accountStore, (async (_offer: unknown, options?: { accountOpensAll?: boolean; label?: string }) => {
    if (options?.accountOpensAll) throw new AccountOpenUnsupportedError();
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
  }) as never, indexedDeviceStore);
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
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: windowB });
    try { await fn(); }
    finally {
      if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
      await (windowB as unknown as { happyDOM: { close: () => Promise<void> } }).happyDOM.close();
    }
  };
  try {
    others.setInUse(otherPcId(serverId));
    await pageA.render(createElement(WindowA));
    await connected[0]!.promise;
    expect(openedTransports).toHaveLength(1);
    expect(openedTransports[0]).toMatchObject({ label: "First Pairing", closed: false });
    expect((await routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).status).toBe(200);
    expect(openedTransports[0]!.requests).toContain("/api/ping");

    // Window B replaces the saved pairing while Window A remains visible (no focus/visibilitychange on Window A).
    await runInOtherWindow(async () => {
      await indexedDeviceStore.update(serverId, () => ({
        server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
        device_id: "saved-win-2", label: "Second Pairing", private_key: secondKey.privateKey, public_spki: secondSpki,
      }));
    });
    await connected[1]!.promise;
    expect(openedTransports[0]!.closed).toBe(true);
    expect(openedTransports[1]).toMatchObject({ label: "Second Pairing", closed: false });
    expect((await routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).status).toBe(200);
    expect(openedTransports[1]!.requests).toContain("/api/ping");

    // Window B removes the saved pairing while Window A remains visible: BroadcastChannel delivers the invalidation immediately.
    await runInOtherWindow(async () => {
      await indexedDeviceStore.remove(serverId);
    });
    await openedTransports[1]!.onClosed.promise;
    expect(openedTransports[1]!.closed).toBe(true);
    await expect(routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).rejects.toThrow();
    expect(openedTransports).toHaveLength(2);
    expect(openedTransports[1]!.requests.filter((path) => path === "/api/ping")).toHaveLength(1);

    // Fallback when BroadcastChannel is unavailable: focus / visibility return rereads IndexedDB and closes a removed transport.
    await indexedDeviceStore.update(serverId, () => ({
      server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Desk",
      device_id: "saved-win-3", label: "Third Pairing", private_key: thirdKey.privateKey, public_spki: thirdSpki,
    }));
    await connected[2]!.promise;
    expect(openedTransports[2]).toMatchObject({ label: "Third Pairing", closed: false });
    const bcDescriptor = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
    Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: undefined });
    try {
      await runInOtherWindow(async () => {
        await indexedDeviceStore.remove(serverId);
      });
      // Without BroadcastChannel, focus on Window A rereads IndexedDB and closes the stale fallback transport.
      await act(async () => { pageA.window.dispatchEvent(new pageA.window.Event("focus")); });
      await openedTransports[2]!.onClosed.promise;
      expect(openedTransports[2]!.closed).toBe(true);
      await expect(routed.fetch(machinePath(otherPcId(serverId), "/api/ping"))).rejects.toThrow();
      expect(openedTransports).toHaveLength(3);
    } finally {
      if (bcDescriptor) Object.defineProperty(globalThis, "BroadcastChannel", bcDescriptor);
      else Reflect.deleteProperty(globalThis, "BroadcastChannel");
    }
  } finally {
    others.dispose();
    setTransport(nativeTransport);
    fetchSpy.mockRestore();
    await pageA.close();
    if (idbDescriptor) Object.defineProperty(globalThis, "indexedDB", idbDescriptor);
    else Reflect.deleteProperty(globalThis, "indexedDB");
    resetLegacyRelayMigration();
  }
});
