import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { newRecordId, signAccountRecord } from "../../../packages/crypto/account-records.ts";
import { ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE } from "../../../packages/mux/relay-mux.ts";
import { writePrivateState } from "../platform/private-state.ts";
import { bounded, relayConnection, relayFixture, TestClock } from "../relay/test-helpers.ts";
import { mergeLocalRevokes } from "./legacy-state.ts";
import { LISTING_CONFIRMED_MS } from "./mailbox.ts";
import { ask } from "./pairing.test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";

test("a whole snapshot admits a proved eligible key immediately; its removal closes the session", async () => {
  const close: (() => void | Promise<void>)[] = [];
  const clock = spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    const { fixture, service, serverId, device } = await createListedPc(cleanup => close.push(cleanup));
    const link = await relayConnection(fixture, { serverId });
    expect(await bounded(Promise.race([link.auth(device, [ACCOUNT_OPENS_ALL_FEATURE]), link.serverError]))).toMatchObject({ device_id: device.id });
    service.removeDevice(ACCOUNT, device.publicKey);
    expect(await fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(await bounded(link.serverError)).toBe("auth_revoked");
    expect(fixture.app.context.services.devices.has(device.id)).toBe(false);
  } finally { clock.mockRestore(); for (const cleanup of close.reverse()) await cleanup(); }
});

test("an unreadable pending queue cannot replace the admitted cache or advance its cursor", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture, service, device } = await createListedPc(fn => close.push(fn));
    await fixture.app.stop();
    const path = join(fixture.stateDir, "account-pending.json");
    const cache = join(fixture.stateDir, "account-devices.json");
    const before = readFileSync(cache, "utf8");
    writeFileSync(path, "invalid JSON", { mode: 0o600 });
    const start = () => relayFixture(false, { stateDir: fixture.stateDir, accountService: { url: "https://account.test", fetch: service.fetch } });
    const broken = start();
    try {
      await broken.app.context.services.accountMailbox.pull();
      expect(await broken.app.context.services.accountMailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
      expect(readFileSync(cache, "utf8")).toBe(before);
    } finally { await broken.app.stop(); }
    writePrivateState(path, []);
    const fixed = start();
    try {
      expect(await fixed.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      expect(fixed.app.context.services.accountRows?.row(device.id)?.key).toBe(device.publicKey);
    } finally { await fixed.app.stop(); }
  } finally { for (const fn of close.reverse()) await fn(); }
});

test("a re-pair after removal 12 survives replay of 9 and 12 but not removal 13", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture, device } = await createListedPc(fn => close.push(fn));
    const { devices } = fixture.app.context.services;
    const removed = (no: number) => devices.dropListedRemoved({ account: ACCOUNT, snapshot: "a".repeat(32), version: 1, devices: [], removed: [{ key: device.publicKey, no }] });
    removed(12);
    const paired = devices.pairRelay(devices.startPairing().code, "Re-paired", device.publicKey);
    if (!paired) throw new Error("Missing local pairing");
    removed(9);
    removed(12);
    expect(devices.sessionRow(paired.device.id)?.key).toBe(device.publicKey);
    removed(13);
    expect(devices.sessionRow(paired.device.id)).toBeNull();
  } finally { for (const fn of close.reverse()) await fn(); }
});

test("a signed mailbox remove ends a live relay session before the pull is acknowledged", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture, service, serverId, device } = await createListedPc(cleanup => close.push(cleanup));
    const link = await relayConnection(fixture, { serverId });
    expect(await bounded(link.auth(device))).toMatchObject({ device_id: device.id });
    const record = await signAccountRecord({ v: 1, kind: "remove", id: newRecordId(), account: ACCOUNT,
      key: device.publicKey, signer: device.publicKey, issued_at: new Date().toISOString() }, device.keys.privateKey);
    const sent = await service.fetch(new Request("https://account.test/v1/records", { method: "POST",
      headers: { authorization: `Bearer ${service.issueToken(ACCOUNT)}` }, body: JSON.stringify({ server_ids: [serverId], record }) }));
    expect(sent.status).toBe(200);
    expect(service.mailbox(serverId, ACCOUNT)).toHaveLength(1);
    await fixture.app.context.services.accountMailbox.pull();
    expect(await bounded(link.serverError)).toBe("auth_revoked");
    expect(fixture.app.context.services.devices.has(device.id)).toBe(false);
    expect(service.mailbox(serverId, ACCOUNT)).toEqual([]);
  } finally { for (const cleanup of close.reverse()) await cleanup(); }
});

test("a local Revoke survives snapshot refresh and restart until local re-pairing", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture, service, serverId, device } = await createListedPc(cleanup => close.push(cleanup));
    expect(fixture.app.context.services.devices.revoke(device.id)).toBe(true);
    await fixture.app.stop();
    const reopened = relayFixture(false, { stateDir: fixture.stateDir, accountService: { url: "https://account.test", fetch: req => service.fetch(req) } });
    close.push(() => reopened.app.stop());
    const { devices, accountMailbox } = reopened.app.context.services;
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(devices.isTombstoned(device.publicKey)).toBe(true);
    const rejected = await relayConnection(reopened, { serverId });
    expect(await bounded(rejected.auth(device).then(() => "admitted", () => rejected.serverError))).toBe("auth_failed");
    const paired = devices.pairRelay(devices.startPairing().code, "Re-paired here", device.publicKey);
    expect(paired).not.toBeNull();
    expect(devices.isTombstoned(device.publicKey)).toBe(false);
    const again = await relayConnection(reopened, { serverId });
    expect(await bounded(again.auth({ ...device, id: paired!.device.id }))).toMatchObject({ device_id: paired!.device.id });
    devices.revokeAll();
    expect(devices.gated).toBe(true);
  } finally { for (const cleanup of close.reverse()) await cleanup(); }
});


test("a device-linked PC grants its cached keys offline only within its own listing confirmation", async () => {
  const close: (() => void | Promise<void>)[] = [];
  const clock = new TestClock();
  let offline = false;
  try {
    const { fixture, serverId, device } = await createListedPc(fn => close.push(fn), clock,
      () => offline ? new Response(null, { status: 503 }) : undefined);
    expect(fixture.app.context.services.devices.linkBinding()).not.toBeNull();
    offline = true;
    const fresh = await relayConnection(fixture, { serverId });
    expect(await bounded(fresh.auth(device))).toMatchObject({ device_id: device.id });
    clock.advance(LISTING_CONFIRMED_MS + 1);
    const stale = await relayConnection(fixture, { serverId });
    expect(await bounded(Promise.race([stale.auth(device, [ACCOUNT_OPENS_ALL_FEATURE, ACCOUNT_LISTING_ERRORS]), stale.serverError]))).toBe("account_unreachable");
  } finally { for (const fn of close.reverse()) await fn(); }
});

test("a snapshot in flight cannot renew a listing after a newer direct check failed", async () => {
  const close: (() => void | Promise<void>)[] = [], clock = new TestClock();
  const reached = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  try {
    const { fixture, service } = await createListedPc(fn => close.push(fn), clock);
    const { devices, accountMailbox } = fixture.app.context.services;
    const binding = devices.linkBinding();
    if (!binding) throw new Error("Missing linked binding");
    clock.advance(LISTING_CONFIRMED_MS + 1);
    const send = service.fetch.bind(service);
    let unavailable = false;
    const gate = spyOn(service, "fetch").mockImplementation(async (req, init) => {
      const path = new URL(req instanceof Request ? req.url : String(req)).pathname;
      if (path === "/v1/pc/snapshot") { reached.resolve(); await resume.promise; }
      if (unavailable && path === "/v1/pc/mailbox") return new Response(null, { status: 503 });
      return send(req, init);
    });
    try {
      const reading = accountMailbox.readSnapshot();
      await bounded(reached.promise);
      unavailable = true;
      expect(await accountMailbox.confirmsListing(binding)).toBe("unreachable");
      resume.resolve();
      expect(await reading).toMatchObject({ committed: true });
      expect(accountMailbox.listingFresh(binding)).toBe(false);
    } finally { resume.resolve(); gate.mockRestore(); }
  } finally { for (const fn of close.reverse()) await fn(); }
});

test("a linked PC can renew its own confirmation while the device snapshot is unavailable", async () => {
  const close: (() => void | Promise<void>)[] = [];
  const clock = new TestClock();
  let outage = false;
  try {
    const { fixture, serverId, device } = await createListedPc(fn => close.push(fn), clock,
      req => outage && new URL(req.url).pathname === "/v1/pc/snapshot" ? new Response(null, { status: 503 }) : undefined);
    outage = true;
    clock.advance(LISTING_CONFIRMED_MS + 1);
    const link = await relayConnection(fixture, { serverId });
    expect(await bounded(Promise.race([link.auth(device, [ACCOUNT_LISTING_ERRORS]), link.serverError]))).toMatchObject({ device_id: device.id });
  } finally { for (const fn of close.reverse()) await fn(); }
});

test.each([false, true])("a snapshot that cannot widen closes removed sessions (locally paired=%s)", async local => {
  const close: (() => void | Promise<void>)[] = [];
  let noMailbox = false;
  try {
    const { fixture, service, serverId, device } = await createListedPc(fn => close.push(fn), undefined,
      req => noMailbox && new URL(req.url).pathname === "/v1/pc/mailbox" ? new Response(null, { status: 503 }) : undefined);
    const { devices, accountMailbox } = fixture.app.context.services;
    const id = local ? devices.pairRelay(devices.startPairing().code, "Paired here", device.publicKey)!.device.id : device.id;
    const conn = await relayConnection(fixture, { serverId });
    expect(await bounded(conn.auth({ ...device, id }))).toMatchObject({ device_id: id });
    service.removeDevice(ACCOUNT, device.publicKey);
    noMailbox = true;
    expect(await accountMailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
    expect(await bounded(conn.serverError)).toBe("auth_revoked");
    expect(devices.has(id)).toBe(false);
    if (local) {
      const again = devices.pairRelay(devices.startPairing().code, "Re-paired here", device.publicKey)!;
      expect(await accountMailbox.readSnapshot()).toEqual({ committed: false, reason: "unconfirmed" });
      const retained = await relayConnection(fixture, { serverId });
      expect(await bounded(retained.auth({ ...device, id: again.device.id }))).toMatchObject({ device_id: again.device.id });
    }
  } finally { for (const fn of close.reverse()) await fn(); }
});


test.if(process.platform !== "win32")("merging local Revokes refuses a sibling that is not a real directory", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture } = await createListedPc(fn => close.push(fn));
    await fixture.app.stop();
    const other = join(fixture.stateDir, "fixture-folder");
    const alias = join(fixture.stateDir, "fixture-alias");
    mkdirSync(other, { mode: 0o700 });
    symlinkSync(other, alias, "dir");
    expect(mergeLocalRevokes(fixture.stateDir, alias, { migrationDeferred: false })).toContain("Not a real state directory");
  } finally { for (const fn of close.reverse()) await fn(); }
});

test("retired lock and approval endpoints are not found for a snapshot-admitted relay device", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture, serverId, device } = await createListedPc(fn => close.push(fn));
    const conn = await relayConnection(fixture, { serverId });
    await bounded(conn.auth(device));
    for (const path of ["approval", "lock", "unlock"]) for (const method of ["GET", "POST"] as const) {
      expect((await ask(conn, `/api/account/${path}`, { method })).status).toBe(404);
    }
  } finally { for (const fn of close.reverse()) await fn(); }
});

test("upgrading from v0.5.15 preserves a local Revoke shadowed in account-removed.json and blocks snapshot re-admission", async () => {
  const close: (() => void | Promise<void>)[] = [];
  try {
    const { fixture, service, serverId, device } = await createListedPc(fn => close.push(fn));
    const dir = fixture.stateDir;
    await fixture.app.stop();
    const at = "2026-10-01T00:00:00.000Z";
    // Simulate a v0.5.15 folder where an account removal shadowed the PC's own local revoke in account-tombstones.json v1
    writePrivateState(join(dir, "account-tombstones.json"), {
      v: 1,
      tombstones: [{ key: device.publicKey, account: ACCOUNT, record_id: "a".repeat(32), removed_at: at }],
    });
    writePrivateState(join(dir, "account-removed.json"), {
      v: 1,
      markers: [],
      revokes: [{ id: "b".repeat(32), key: device.publicKey, account: ACCOUNT, at }],
      unrevokes: [],
    });
    writePrivateState(join(dir, "device-journal.json"), { v: 1, entries: [{ row: device.id, kind: "remove" }] });

    const upgraded = relayFixture(false, { stateDir: dir, accountService: { url: "https://account.test", fetch: req => service.fetch(req) } });
    close.push(() => upgraded.app.stop());
    const { devices, accountMailbox } = upgraded.app.context.services;
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(devices.isTombstoned(device.publicKey)).toBe(true);
    expect(existsSync(join(dir, "account-removed.json"))).toBe(false);
    expect(existsSync(join(dir, "device-journal.json"))).toBe(false);
    const rejected = await relayConnection(upgraded, { serverId });
    expect(await bounded(rejected.auth(device).then(() => "admitted", () => rejected.serverError))).toBe("auth_failed");
  } finally { for (const fn of close.reverse()) await fn(); }
});
