import { expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { newRecordId, signAccountRecord, signSafetyRecord } from "../../shared/account-records.ts";
import { ACCOUNT_LISTING_ERRORS, ACCOUNT_OPENS_ALL_FEATURE } from "../../shared/relay-mux.ts";
import { writePrivateState } from "../private-state.ts";
import { bounded, relayConnection, relayFixture, TestClock } from "../relay/test-helpers.ts";
import { localRevokeId, migrateAccountState } from "./legacy-state.ts";
import { LISTING_CONFIRMED_MS } from "./mailbox.ts";
import { ask } from "./pairing.test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";

test("a whole snapshot admits a proved eligible key immediately; its removal closes the session", async () => {
  const close: (() => void)[] = [];
  const clock = spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    const { fixture, service, serverId, device } = await createListedPc(cleanup => close.push(cleanup));
    const link = await relayConnection(fixture, { serverId });
    expect(await bounded(Promise.race([link.auth(device, [ACCOUNT_OPENS_ALL_FEATURE]), link.serverError]))).toMatchObject({ device_id: device.id });
    service.removeDevice(ACCOUNT, device.publicKey);
    expect(await fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(await bounded(link.serverError)).toBe("auth_revoked");
    expect(fixture.app.context.services.devices.has(device.id)).toBe(false);
  } finally { clock.mockRestore(); for (const cleanup of close.reverse()) cleanup(); }
});

test("an unreadable pending queue cannot replace the admitted cache or advance its cursor", async () => {
  const close: (() => void)[] = [];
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
  } finally { for (const fn of close.reverse()) fn(); }
});

test("a re-pair after removal 12 survives replay of 9 and 12 but not removal 13", async () => {
  const close: (() => void)[] = [];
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
  } finally { for (const fn of close.reverse()) fn(); }
});

test("a signed mailbox remove ends a live relay session before the pull is acknowledged", async () => {
  const close: (() => void)[] = [];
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
  } finally { for (const cleanup of close.reverse()) cleanup(); }
});

test("a legacy strict-mode lock, signed block, hold and account tombstone cannot override the next whole read", async () => {
  const close: (() => void)[] = [];
  try {
    const { fixture, service, serverId, device, member } = await createListedPc(cleanup => close.push(cleanup));
    fixture.app.stop();
    const file = join(fixture.stateDir, "account-devices.json");
    const before = JSON.parse(readFileSync(file, "utf8"));
    writePrivateState(file, { ...before, v: 1, devices: before.devices.map((row: object) => ({ ...row, state: "hold", hold_until: null })) });
    const retired = ["account-log.json", "account-order.json", "account-enrolling.json", "account-held.json", "device-journal.json", "account-removed.json"];
    const at = new Date().toISOString();
    const block = await signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target: device.publicKey,
      target_no: 2, signer: member.publicKey, signer_no: 1, signed_at: at, nonce: newRecordId() }, member.keys.privateKey);
    // an older release's safety log, holding that block and a lock of this PC
    const lock = { v: 1, id: randomBytes(16).toString("hex"), kind: "lock", account: ACCOUNT, target: null, signer: "pc", signed_at: at, signature: "" };
    writePrivateState(join(fixture.stateDir, "account-log.json"), { v: 1, next: 3, base: [], waiting: [], entries: [
      { n: 1, got: "handed", record: block, asof: { signer_no: 1, target_no: 2, after: 2, joined: 2, signer_removed: false } }, { n: 2, got: "pc", record: lock }] });
    writePrivateState(join(fixture.stateDir, "account-removed.json"), { v: 1, markers: [], revokes: [], unrevokes: [] });
    writePrivateState(join(fixture.stateDir, "account-held.json"), { keys: [device.publicKey], full: false });
    writePrivateState(join(fixture.stateDir, "account-tombstones.json"), { v: 1, tombstones: [{
      account: ACCOUNT, key: device.publicKey, record_id: newRecordId(), removed_at: at }] });
    writePrivateState(join(fixture.stateDir, "device-journal.json"), { v: 1, next_seq: 1, entries: [], seen: {}, open: [], trimmed: 0 });
    const reopened = relayFixture(false, { stateDir: fixture.stateDir, accountService: { url: "https://account.test", fetch: req => service.fetch(req) } });
    close.push(() => reopened.app.stop());
    expect(await reopened.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    const link = await relayConnection(reopened, { serverId });
    expect(await bounded(link.auth(device))).toMatchObject({ device_id: device.id });
    for (const name of retired) expect(existsSync(join(fixture.stateDir, name))).toBe(false);
    const cache = JSON.parse(readFileSync(file, "utf8"));
    expect(cache.v).toBe(2);
    expect(cache.devices.find((row: { id: string }) => row.id === device.id)).not.toHaveProperty("state");
  } finally { for (const cleanup of close.reverse()) cleanup(); }
});

test("a local Revoke hidden by an old account tombstone survives refresh and restart until local re-pairing", async () => {
  const close: (() => void)[] = [];
  try {
    const { fixture, service, serverId, device } = await createListedPc(cleanup => close.push(cleanup));
    fixture.app.stop();
    const time = new Date().toISOString();
    writePrivateState(join(fixture.stateDir, "account-tombstones.json"), { v: 1, tombstones: [{ key: device.publicKey,
      account: ACCOUNT, record_id: newRecordId(), removed_at: time }] });
    writePrivateState(join(fixture.stateDir, "account-removed.json"), { v: 1, markers: [], unrevokes: [], revokes: [{
      id: localRevokeId(device.publicKey, ACCOUNT, time), key: device.publicKey, account: ACCOUNT, at: time }] });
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
  } finally { for (const cleanup of close.reverse()) cleanup(); }
});


test("a device-linked PC grants its cached keys offline only within its own listing confirmation", async () => {
  const close: (() => void)[] = [];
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
  } finally { for (const fn of close.reverse()) fn(); }
});

test("a snapshot in flight cannot renew a listing after a newer direct check failed", async () => {
  const close: (() => void)[] = [], clock = new TestClock();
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
  } finally { for (const fn of close.reverse()) fn(); }
});

test("a linked PC can renew its own confirmation while the device snapshot is unavailable", async () => {
  const close: (() => void)[] = [];
  const clock = new TestClock();
  let outage = false;
  try {
    const { fixture, serverId, device } = await createListedPc(fn => close.push(fn), clock,
      req => outage && new URL(req.url).pathname === "/v1/pc/snapshot" ? new Response(null, { status: 503 }) : undefined);
    outage = true;
    clock.advance(LISTING_CONFIRMED_MS + 1);
    const link = await relayConnection(fixture, { serverId });
    expect(await bounded(Promise.race([link.auth(device, [ACCOUNT_LISTING_ERRORS]), link.serverError]))).toMatchObject({ device_id: device.id });
  } finally { for (const fn of close.reverse()) fn(); }
});

test.each([false, true])("a snapshot that cannot widen closes removed sessions (locally paired=%s)", async local => {
  const close: (() => void)[] = [];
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
  } finally { for (const fn of close.reverse()) fn(); }
});


test.if(process.platform !== "win32")("migration skips nonregular retired entries and a sibling that is not a real directory", async () => {
  const close: (() => void)[] = [];
  try {
    const { fixture } = await createListedPc(fn => close.push(fn));
    fixture.app.stop();
    const other = join(fixture.stateDir, "fixture-folder");
    const alias = join(fixture.stateDir, "fixture-alias");
    mkdirSync(other, { mode: 0o700 });
    symlinkSync(other, alias, "dir");
    const keep = join(other, "account-log.json");
    writePrivateState(keep, { preserve: true });
    symlinkSync(keep, join(fixture.stateDir, "restamp.json"));
    const next = relayFixture(false, { stateDir: fixture.stateDir, siblingStateDir: alias });
    close.push(() => next.app.stop());
    expect(JSON.parse(readFileSync(keep, "utf8"))).toEqual({ preserve: true });
    expect(lstatSync(join(fixture.stateDir, "restamp.json")).isSymbolicLink()).toBe(true);
    expect(migrateAccountState(alias)).toContain("Not a real state directory");
  } finally { for (const fn of close.reverse()) fn(); }
});

test("a malformed legacy Revoke date becomes a valid local Revoke across two starts", async () => {
  const close: (() => void)[] = [];
  try {
    const { fixture, device } = await createListedPc(fn => close.push(fn));
    fixture.app.stop();
    writePrivateState(join(fixture.stateDir, "account-removed.json"), { v: 1, markers: [], unrevokes: [], revokes: [{
      id: localRevokeId(device.publicKey, ACCOUNT, "bad date"), key: device.publicKey, account: ACCOUNT, at: "bad date" }] });
    const before = Date.now();
    for (let boot = 0; boot < 2; boot++) {
      const next = relayFixture(false, { stateDir: fixture.stateDir });
      try {
        const { devices } = next.app.context.services;
        expect(devices.accountError).toBeNull();
        expect(devices.isTombstoned(device.publicKey)).toBe(true);
        const file = JSON.parse(readFileSync(join(fixture.stateDir, "account-tombstones.json"), "utf8"));
        expect(Date.parse(file.tombstones[0].removed_at)).toBeGreaterThanOrEqual(before);
        expect(Date.parse(file.tombstones[0].removed_at)).toBeLessThanOrEqual(Date.now());
      } finally { next.app.stop(); }
    }
  } finally { for (const fn of close.reverse()) fn(); }
});

test("retired lock and approval endpoints are not found for a snapshot-admitted relay device", async () => {
  const close: (() => void)[] = [];
  try {
    const { fixture, serverId, device } = await createListedPc(fn => close.push(fn));
    const conn = await relayConnection(fixture, { serverId });
    await bounded(conn.auth(device));
    for (const path of ["approval", "lock", "unlock"]) for (const method of ["GET", "POST"] as const) {
      expect((await ask(conn, `/api/account/${path}`, { method })).status).toBe(404);
    }
  } finally { for (const fn of close.reverse()) fn(); }
});
