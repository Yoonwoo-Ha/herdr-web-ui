import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey } from "../../../packages/crypto/account-records.ts";
import { readDeviceRegistry, type StoredDevice } from "../services/access/device-registry.ts";
import { relayFixture } from "../relay/test-helpers.ts";
import { keyOf } from "./account-devices.test-helpers.ts";
import { ADMISSION_FILE } from "./admission-order.ts";
import { ACCOUNT, memberSnapshotPc } from "./listed-pc.test-helpers.ts";
import { PcAccountState } from "./pc-binding.ts";

/** account-pc.json as S2-04 writes it, its binding empty */
const accountState = (next_admit: number) => JSON.stringify({ v: 1, next_admit, binding: null, clears: [], first: null, others_ever: false });
const AT = "2026-10-01T00:00:00.000Z";
const dirs: string[] = [];
const fixtures: ReturnType<typeof relayFixture>[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dir(): string {
  const made = mkdtempSync(join(tmpdir(), "ovis-order-dirs-"));
  dirs.push(made);
  return made;
}
const row = (id: string, extra: Partial<StoredDevice> = {}): StoredDevice =>
  ({ id, label: "Phone", role: "drive", token_hash: "a".repeat(64), created_at: AT, last_seen_at: null, ...extra }) as StoredDevice;
const put = (at: string, devices: StoredDevice[]) => writeFileSync(join(at, "devices.json"), JSON.stringify({ gate_closed_at: AT, devices }), { mode: 0o600 });
const persisted = (at: string) => {
  const read = readDeviceRegistry(join(at, "devices.json"));
  return read.kind === "ok" ? Object.fromEntries(read.devices.map((d) => [d.id, d.origin])) : null;
};
function start(at: string, sibling: string | undefined, accountOpensAll: boolean) {
  const fixture = relayFixture(false, { stateDir: at, ...(sibling ? { siblingStateDir: sibling } : {}), accountOpensAll });
  fixtures.push(fixture);
  dirs.splice(dirs.indexOf(at), 1);
  return fixture;
}
/** Stops a server and keeps its folder, as a restart does. */
async function stop(fixture: ReturnType<typeof relayFixture>, at: string): Promise<void> {
  await fixture.app.stop();
  fixtures.splice(fixtures.indexOf(fixture), 1);
  dirs.push(at);
}

describe("a row's age is its own folder's word (P21, P22, T50)", () => {
  test("T50: only this folder's rows from before the upgrade are stamped legacy; a sibling's row keeps its own number there and none here", () => {
    const [a, b] = [dir(), dir()];
    put(a, [row("aaaaaaaaaaaaaaaa")]);
    writeFileSync(join(b, ADMISSION_FILE), accountState(2), { mode: 0o600 });
    put(b, [row("bbbbbbbbbbbbbbbb", { origin: { from: "remote", how: "code", by: null, admit_no: 1, at: AT } })]);
    start(a, b, true);
    expect(persisted(a)).toEqual({ aaaaaaaaaaaaaaaa: expect.objectContaining({ from: "legacy", admit_no: 0 }), bbbbbbbbbbbbbbbb: undefined });
    expect(persisted(b)).toEqual({ aaaaaaaaaaaaaaaa: undefined, bbbbbbbbbbbbbbbb: expect.objectContaining({ from: "remote", admit_no: 1 }) });
  });


  test("T50: a row copied into a folder that never started with the flag is no row of its own there at its first start", async () => {
    const [a, b] = [dir(), dir()];
    put(a, []);
    const first = start(a, undefined, true);
    const devices = first.app.context.services.devices;
    const key = exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const aLocal = devices.pairRelay(devices.startPairing().code, "A local", await key)!.device.id;
    await stop(first, a);
    await stop(start(a, b, true), a);
    expect(persisted(b)).toEqual({ [aLocal]: undefined });
    const second = start(b, a, true).app.context.services.devices;
    const bKey = exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const bLocal = second.pairRelay(second.startPairing().code, "B local", await bKey)!.device.id;
    expect(persisted(b)).toEqual({ [aLocal]: undefined, [bLocal]: expect.objectContaining({ from: "remote", admit_no: 1 }) });
  });

  test("P22: a twin keeps its own folder's origin across starts with a sibling: a copy with none erases nothing", async () => {
    const [a, b] = [dir(), dir()];
    put(a, [row("aaaaaaaaaaaaaaaa")]);
    put(b, []);
    const first = start(a, b, true);
    const devices = first.app.context.services.devices;
    const key = exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const paired = devices.pairRelay(devices.startPairing().code, "Phone", await key)!.device.id;
    await stop(first, a);
    for (let restart = 0; restart < 3; restart++) await stop(start(a, b, true), a);
    expect(persisted(a)).toEqual({ aaaaaaaaaaaaaaaa: expect.objectContaining({ from: "legacy", admit_no: 0 }), [paired]: expect.objectContaining({ from: "remote", admit_no: 1 }) });
    expect(persisted(b)).toEqual({ aaaaaaaaaaaaaaaa: undefined, [paired]: undefined });
  });


  test("T50: a key a merge brings to an old row on its first start is no key this folder held before the upgrade", async () => {
    const [a, b] = [dir(), dir()];
    const newKey = async () => exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const [oldKey, linkedKey] = [await newKey(), await newKey()];
    put(a, [row("aaaaaaaaaaaaaaaa", { relay_public_key: oldKey })]);
    writeFileSync(join(b, ADMISSION_FILE), accountState(5), { mode: 0o600 });
    put(b, [row("aaaaaaaaaaaaaaaa", { relay_public_key: linkedKey, account: "acct", linked_at: "2026-10-02T00:00:00.000Z", link_moved_key: true, origin: { from: "remote", how: "link", by: null, admit_no: 4, at: AT } })]);
    // A conflicting identity must never give an imported key the rights of the old one.
    await stop(start(a, b, false), a);
    start(a, b, true);
    expect(persisted(a)).toEqual({ aaaaaaaaaaaaaaaa: undefined });
    expect(persisted(b)).toEqual({});
  });

  test("P22: a link that moves a key names no approver, whoever approved the key before it", async () => {
    const [a, b] = [dir(), dir()];
    const newKey = async () => exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const memberKey = await newKey();
    put(a, [row("aaaaaaaaaaaaaaaa", { relay_public_key: memberKey, account: ACCOUNT, linked_at: AT })]);
    put(b, []);
    const { fixture, firstRead } = memberSnapshotPc({ stateDir: a, siblingStateDir: b });
    fixtures.push(fixture);
    await firstRead();
    const { devices } = fixture.app.context.services;
    const oldKey = await newKey();
    const id = devices.pairRelay(devices.startPairing(Date.now(), { remote: true, startedBy: "aaaaaaaaaaaaaaaa", memberRequired: true, by: null }).code, "Phone", oldKey)!.device.id;
    expect(persisted(a)?.[id]).toMatchObject({ how: "member", by: memberKey, admit_no: 1 });
    devices.linkAccountKey(id, oldKey, await newKey(), ACCOUNT);
    expect(persisted(a)?.[id]).toMatchObject({ how: "link", by: null, admit_no: 2 });
  });


  test("P21: a key this folder numbers on an imported row makes it its own, and the order is checked against it", async () => {
    const [a, b] = [dir(), dir()];
    const newKey = async () => exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const oldKey = await newKey();
    put(a, []);
    writeFileSync(join(b, ADMISSION_FILE), accountState(2), { mode: 0o600 });
    put(b, [row("bbbbbbbbbbbbbbbb", { relay_public_key: oldKey, origin: { from: "remote", how: "code", by: null, admit_no: 1, at: AT } })]);
    const first = start(a, b, true);
    first.app.context.services.devices.linkAccountKey("bbbbbbbbbbbbbbbb", oldKey, await newKey(), "acct");
    await stop(first, a);
    const linked = (readDeviceRegistry(join(a, "devices.json")) as { devices: StoredDevice[] }).devices[0]!;
    expect(linked).toMatchObject({ origin: { how: "link", admit_no: 1 } });
    expect(linked.imported).toBeUndefined();
    rmSync(join(a, ADMISSION_FILE));
    expect(start(a, b, true).app.context.services.devices.failsClosed).toBe(true);
  });

  for (const next of [null, 2, 1]) {
    test(`P21: neither folder merges a numbered row when its next number is ${next ?? "missing"}`, async () => {
      const [damaged, healthy] = [dir(), dir()];
      // A merge would discard both origins because the two copies disagree on the number.
      const numbered = (admit_no: number) => row("aaaaaaaaaaaaaaaa", { origin: { from: "remote", how: "code", by: null, admit_no, at: AT } });
      put(damaged, [numbered(2)]);
      put(healthy, [numbered(1)]);
      if (next !== null) writeFileSync(join(damaged, ADMISSION_FILE), accountState(next), { mode: 0o600 });
      writeFileSync(join(healthy, ADMISSION_FILE), accountState(2), { mode: 0o600 });
      const files = () => [damaged, healthy].flatMap(folder => ["devices.json", ADMISSION_FILE].map(name => {
        const path = join(folder, name);
        return existsSync(path) ? readFileSync(path, "utf8") : null;
      }));
      const before = files();
      for (const active of [healthy, damaged]) {
        const fixture = start(active, active === healthy ? damaged : healthy, true);
        const { devices, tailnetNodes } = fixture.app.context.services;
        expect(devices.failsClosed).toBe(true);
        expect(devices.accountError).toContain(join(damaged, ADMISSION_FILE));
        expect(tailnetNodes.problem).toContain(join(damaged, ADMISSION_FILE));
        expect(tailnetNodes.isBlocked("node")).toBe(true);
        expect(() => devices.startPairing()).toThrow();
        await stop(fixture, active);
        expect(files()).toEqual(before);
      }
      writeFileSync(join(damaged, ADMISSION_FILE), accountState(3), { mode: 0o600 });
      const repaired = start(healthy, damaged, true).app.context.services;
      expect(repaired.devices.failsClosed).toBe(false);
      expect(repaired.tailnetNodes.isBlocked("node")).toBe(false);
      expect(persisted(damaged)).toEqual({ aaaaaaaaaaaaaaaa: undefined });
    });
  }

  test("S29: pending legacy removals survive a shared local Revoke while the counter needs repair", async () => {
    const [at, sibling] = [dir(), dir()];
    const id = "aaaaaaaaaaaaaaaa";
    put(at, [row(id, { origin: { from: "remote", how: "code", by: null, admit_no: 1, at: AT } })]);
    const journal = join(at, "device-journal.json");
    writeFileSync(journal, JSON.stringify({ v: 1, entries: [{ row: id, kind: "remove" }] }), { mode: 0o600 });
    const path = join(at, "account-tombstones.json");
    const old = { key: keyOf("old"), account: ACCOUNT, record_id: "b".repeat(32), removed_at: AT };
    const revoke = { key: keyOf("revoked"), account: "", record_id: "local", removed_at: AT };
    writeFileSync(path, JSON.stringify({ v: 1, tombstones: [old] }), { mode: 0o600 });
    writeFileSync(join(sibling, "account-tombstones.json"), JSON.stringify({ v: 2, tombstones: [revoke] }), { mode: 0o600 });
    const first = start(at, sibling, true);
    expect(first.app.context.services.devices.failsClosed).toBe(true);
    expect(first.app.context.services.devices.isTombstoned(revoke.key)).toBe(true);
    await stop(first, at);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ v: 1, tombstones: [old, revoke] });
    expect(persisted(at)?.[id]?.admit_no).toBe(1);
    expect(existsSync(journal)).toBe(true);
    expect(existsSync(join(at, ADMISSION_FILE))).toBe(false);

    writeFileSync(join(at, ADMISSION_FILE), accountState(2), { mode: 0o600 });
    expect(start(at, undefined, true).app.context.services.devices.failsClosed).toBe(false);
    expect(persisted(at)).toEqual({});
    expect(existsSync(journal)).toBe(false);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ v: 2, tombstones: [revoke] });
  });

  test("P21: a folder opened by its real path and through a link to it is one order", () => {
    const at = dir();
    const linked = `${at}-link`;
    symlinkSync(at, linked);
    dirs.push(linked);
    expect(PcAccountState.open(linked)).toBe(PcAccountState.open(at));
  });

  test("P22: digits approved with no member name the path digits and no approver, whatever code is pending", async () => {
    const at = dir();
    const memberKey = exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    put(at, [row("aaaaaaaaaaaaaaaa", { relay_public_key: await memberKey, account: "acct", linked_at: AT })]);
    const devices = start(at, undefined, true).app.context.services.devices;
    devices.startPairing(Date.now(), { remote: true, startedBy: "aaaaaaaaaaaaaaaa", memberRequired: true, by: null });
    const key = exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const id = devices.pairRelayApproved("Digits", await key, { path: "code" })!.device.id;
    expect(persisted(at)?.[id]).toMatchObject({ how: "digits", by: null });
  });


  test("P21: one folder has one order handle, and no number is given twice", () => {
    const at = dir();
    const first = PcAccountState.open(at);
    const second = PcAccountState.open(at);
    expect(second).toBe(first);
    first.migrate(null, false);
    expect([first.admit("remote", "code", null, Date.now()).admit_no, second.admit("remote", "code", null, Date.now()).admit_no]).toEqual([1, 2]);
  });

  test("P21: an order file behind the numbers its rows carry is damage", () => {
    const at = dir();
    writeFileSync(join(at, ADMISSION_FILE), accountState(2), { mode: 0o600 });
    put(at, [row("aaaaaaaaaaaaaaaa", { origin: { from: "remote", how: "code", by: null, admit_no: 3, at: AT } })]);
    expect(start(at, undefined, true).app.context.services.devices.accountError).not.toBeNull();
  });

  test("P22: by names the member who approved, and only a member", async () => {
    const at = dir();
    mkdirSync(at, { recursive: true });
    const f = start(at, undefined, true);
    const devices = f.app.context.services.devices;
    const key = async () => exportAccountKey((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])).publicKey);
    const outsider = devices.pairRelay(devices.startPairing().code, "Outsider", await key())!.device.id;
    const added = devices.pairRelay(devices.startPairing(Date.now(), { remote: true, startedBy: outsider, memberRequired: false, by: null }).code, "By code", await key())!.device.id;
    expect(persisted(at)?.[added]).toMatchObject({ how: "code", by: null });
  });

});
