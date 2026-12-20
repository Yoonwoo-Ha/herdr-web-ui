/**
 * Pins of how a row is made, on a real store over a temp dir: a cookie paired by a code (its role, label, kind and
 * origin keys, a first pairing kept in memory against a gated one written, the code's guesses and who may start it),
 * a relay pairing by a code, by a code made for a PC in no account (a row that waits to link), by approved digits and
 * by a key confirmed on this PC's screen or by recover, an account's verified add, and for each: who is admitted, with
 * which account, key and number, what is written in which order, what is told, and what a failed write leaves.
 */
import { describe, expect, it } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accountDeviceId } from "../../../../packages/crypto/account-records.ts";
import type { AccountRowSource } from "../../account/account-devices.ts";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { TestClock } from "../../relay/test-helpers.ts";
import type { StoredDevice } from "./device-registry.ts";
import { CODE_TTL_MS, DeviceStore, PAIRING_LINK_MS, PAIRING_USES, PairingFinishingError, PairingRateLimitedError, type PairingFailurePath } from "./devices.ts";
import { useDeviceFiles, key, type Key, registry, hash, registryFile, rowOnDisk, unreadableRows } from "./device-store.fixture.ts";

const SERVER = "0123456789abcdef0123456789abcdef";
const ACCOUNT = "acct_1";
const LISTED_AT = "2026-11-01T00:00:00.000Z";
const T = Date.UTC(2026, 10, 2, 12);
const iso = (at: number) => new Date(at).toISOString();
const HEX64 = /^[0-9a-f]{64}$/;

const { folder, recordWrites } = useDeviceFiles("ovis-device-enrollment-");

function cookieRow(id: string, token: string, fields: Partial<StoredDevice> = {}): StoredDevice {
  return { id, label: id, role: "drive", token_hash: hash(token), created_at: iso(T - 86_400_000), last_seen_at: null, ...fields };
}

/**
 * Watches what a store tells and writes, in one order: every write by file, every code that ends, and every pairing
 * told, with its approver, its origin keys and the labels devices.json holds as it is told.
 */
function watch(store: DeviceStore, dir: string) {
  const log: string[] = [];
  const fail = new Set<string>();
  store.onPaired((event, origin) => {
    const disk = existsSync(join(dir, "devices.json")) ? registryFile(dir).devices.map(row => row.label).join(",") : "none";
    log.push(`paired ${event.label} id ${event.device_id === undefined ? "-" : "ok"} by ${event.approved_by?.label ?? "-"} at ${event.enrolled_at} origin ${origin.join("+") || "-"} disk ${disk}`);
  });
  store.onPairingEnded(() => log.push("code ended"));
  recordWrites({ log, fail });
  return { log, fail };
}

/** `path`'s relay failures one short of the block: whether the next call counted one shows as the block. */
function oneShort(store: DeviceStore, path: PairingFailurePath = "code"): void {
  for (let i = 0; i < 19; i++) store.noteRelayFailure(path, T);
}
function blocked(store: DeviceStore, path: PairingFailurePath = "code"): boolean {
  try { store.assertRelayPairing(path, T); return false; } catch (error) {
    if (error instanceof PairingRateLimitedError) return true;
    throw error;
  }
}

/** A code other than `code`: one wrong guess. */
const wrong = (code: string) => code.slice(0, 5) + String((Number(code[5]) + 1) % 10);

/** A store with the release flag on, in no account, numbering from a fresh account file. */
function flagOn(dir = folder()): { dir: string; store: DeviceStore; pc: PcAccountState } {
  const pc = PcAccountState.open(dir);
  return { dir, pc, store: new DeviceStore(dir, null, null, { pc }) };
}

type Name = "P" | "M" | "U";
interface AccountWorld {
  dir: string; pc: PcAccountState; store: DeviceStore; rows: AccountRowSource; log: string[]; fail: Set<string>;
  ids: Record<Name | "L1", string>; keys: Record<Name | "L1", Key>;
}

/**
 * A PC in ACCOUNT with the release flag on: P, a pairing made on this PC; M, a drive member the list names (an
 * approver); U, a drive member the list does not name. The account's list: L1 (no row here) and M.
 */
async function accountWorld(): Promise<AccountWorld> {
  const dir = folder();
  const pc = PcAccountState.open(dir);
  pc.migrate(ACCOUNT, true);
  const keys = { P: await key(), M: await key(), U: await key(), L1: await key() };
  const ids = { P: "a0a0a0a0a0a0a0a0", M: "b0b0b0b0b0b0b0b0", U: "d0d0d0d0d0d0d0d0", L1: accountDeviceId(SERVER, keys.L1.spki) };
  const made = (day: number) => iso(Date.UTC(2026, 9, day));
  const row = (name: Name, day: number, fields: Partial<StoredDevice>): StoredDevice => ({ id: ids[name], label: name, role: "drive",
    token_hash: hash(`t${name}`), relay_public_key: keys[name].spki, created_at: made(day), last_seen_at: null, ...fields });
  const member = (day: number) => ({ account: ACCOUNT, added_by: ids.P, origin: pc.admit("remote", "member", keys.P.spki, Date.parse(made(day))) });
  registry(dir, [
    row("P", 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
    row("M", 2, member(2)),
    row("U", 4, { ...member(4), held: "2".repeat(32) }),
  ], made(1));
  const listedRow = (k: Key, no: number, label: string) => ({
    id: accountDeviceId(SERVER, k.spki), key: k.spki, no, label,
    origin: { from: "remote", how: "list", by: null, admit_no: no, at: LISTED_AT }, confirmed_at: LISTED_AT, last_signin_day: null, state: "live", hold_until: null,
  });
  writeFileSync(join(dir, "account-devices.json"), JSON.stringify({ v: 1, account: ACCOUNT, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1,
    devices: [listedRow(keys.L1, 1, "L1"), listedRow(keys.M, 2, "LM")] }), { mode: 0o600 });
  let rows: AccountRowSource | null = null;
  const store = new DeviceStore(dir, null, null, { pc, joinedRows: devices => (rows = deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, devices, () => false)) });
  const { log, fail } = watch(store, dir);
  return { dir, pc, store, rows: rows!, log, fail, ids, keys };
}

/** A PC with the flag off whose registry holds M, a drive member of ACCOUNT (an approver here), and K, a relay row. */
async function flagOffMember() {
  const dir = folder();
  const m = await key();
  const k = await key();
  const mId = "b1b1b1b1b1b1b1b1";
  const kId = "c1c1c1c1c1c1c1c1";
  registry(dir, [
    { id: mId, label: "M", role: "drive", token_hash: hash("tM"), relay_public_key: m.spki, created_at: iso(T - 2 * 86_400_000), last_seen_at: null, account: ACCOUNT },
    { id: kId, label: "K", role: "drive", token_hash: hash("tK"), relay_public_key: k.spki, created_at: iso(T - 86_400_000), last_seen_at: null },
  ]);
  const store = new DeviceStore(dir);
  return { dir, store, m, k, mId, kId };
}

describe("pair: a cookie by a code", () => {
  it("keeps a first pairing in memory with its role, label, kind and origin keys, ends the code, and writes it only when its cookie comes back", () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const code = store.startPairing(T).code;
    const { log } = watch(store, dir);
    const a = store.pair(code, "A", "watch", T, ["k1", "k2"], false, "phone")!;
    expect(a.device).toEqual({ id: a.device.id, label: "A", role: "watch" });
    expect(a.token).toMatch(HEX64);
    expect(log).toEqual(["code ended"]);
    expect(existsSync(join(dir, "devices.json"))).toBe(false);
    expect(store.gated).toBe(false);
    expect(store.pairingId()).toBeNull();
    expect(store.match(a.token, T + 1)).toEqual({ id: a.device.id, label: "A", role: "watch" });
    expect(log).toEqual(["code ended", "write devices.json", `paired A id ok by - at ${iso(T + 1)} origin k1+k2 disk A`]);
    expect(registryFile(dir)).toEqual({ gate_closed_at: iso(T), devices: [{ id: a.device.id, label: "A", role: "watch", kind: "phone", token_hash: hash(a.token), created_at: iso(T), last_seen_at: iso(T + 1) }] });
  });

  it("keeps the latest eight first pairings: a ninth drops the oldest", () => {
    const store = new DeviceStore(folder());
    const made = Array.from({ length: 9 }, (_, i) => store.pair(store.startPairing(T + i).code, `F${i}`, "drive", T + i)!);
    expect(store.match(made[0]!.token, T + 20)).toBeNull();
    expect(store.match(made[1]!.token, T + 21)?.id).toBe(made[1]!.device.id);
  });

  it("writes a gated pairing at once with the gate as it was, ends the code, then tells it with its origin keys", () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA")], iso(T - 5000));
    const store = new DeviceStore(dir);
    const code = store.startPairing(T).code;
    const { log } = watch(store, dir);
    const b = store.pair(code, "B", "drive", T, ["k2"], false, "computer")!;
    expect(b.device).toEqual({ id: b.device.id, label: "B", role: "drive" });
    expect(log).toEqual(["write devices.json", "code ended", `paired B id ok by - at ${iso(T)} origin k2 disk a1a1a1a1a1a1a1a1,B`]);
    expect(registryFile(dir).gate_closed_at).toBe(iso(T - 5000));
    expect(rowOnDisk(dir, b.device.id)).toEqual({ id: b.device.id, label: "B", role: "drive", kind: "computer", token_hash: hash(b.token), created_at: iso(T), last_seen_at: null });
    expect(store.match(b.token, T + 1)?.id).toBe(b.device.id);
  });

  it("spends a guess on a wrong code and writes nothing; the fifth wrong guess ends the code", () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA")]);
    const store = new DeviceStore(dir);
    const code = store.startPairing(T).code;
    const { log } = watch(store, dir);
    for (let i = 0; i < 4; i++) expect(store.pair(wrong(code), "W", "drive", T)).toBeNull();
    expect(log).toEqual([]);
    expect(store.pair(code, "Right", "drive", T)).not.toBeNull();
    const next = store.startPairing(T + 1).code;
    log.length = 0;
    for (let i = 0; i < 5; i++) expect(store.pair(wrong(next), "W", "drive", T + 1)).toBeNull();
    expect(log).toEqual(["code ended"]);
    expect(store.pair(next, "Late", "drive", T + 1)).toBeNull();
  });

  it("on the LAN listener redeems no relay code and spends none of its guesses there; LAN guesses are counted apart", () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA")]);
    const store = new DeviceStore(dir);
    const remote = store.startPairing(T, { remote: true, startedBy: null, memberRequired: false }).code;
    for (let i = 0; i < 6; i++) expect(store.pair(remote, "Lan", "drive", T, [], true)).toBeNull();
    expect(store.pair(remote, "Here", "drive", T)?.device.label).toBe("Here");
    const local = store.startPairing(T + 1).code;
    for (let i = 0; i < 5; i++) expect(store.pair(wrong(local), "Lan", "drive", T + 1, [], true)).toBeNull();
    expect(store.pair(local, "Lan", "drive", T + 1, [], true)).toBeNull();
    expect(store.pair(local, "Relay", "drive", T + 1)?.device.label).toBe("Relay");
  });

  it("never redeems a code made for a PC in no account, and spends no guess of it", () => {
    const { dir, store } = flagOn();
    const code = store.pairingForNoAccount(null, T).code;
    const { log } = watch(store, dir);
    for (let i = 0; i < 5; i++) expect(store.pair(wrong(code), "C", "drive", T)).toBeNull();
    expect(store.pair(code, "C", "drive", T)).toBeNull();
    expect(log).toEqual([]);
    expect(store.activePairing(T)?.code).toBe(code);
  });

  it("redeems a member's code only while its starter is an account approver", async () => {
    const { dir, store, mId, kId } = await flagOffMember();
    const byOther = store.startPairing(T, { remote: true, startedBy: kId, memberRequired: true }).code;
    const { log } = watch(store, dir);
    expect(store.pair(byOther, "C", "drive", T)).toBeNull();
    expect(log).toEqual([]);
    const byMember = store.startPairing(T + 1, { remote: true, startedBy: mId, memberRequired: true }).code;
    expect(store.pair(byMember, "C", "drive", T + 1)?.device.label).toBe("C");
    expect(log.at(-1)).toBe(`paired C id ok by - at ${iso(T + 1)} origin - disk M,K,C`);
  });

  it("with the release flag on, numbers each row as this PC admits it, the account file before devices.json, and never a number twice", async () => {
    const { dir, store, pc } = flagOn();
    const k = await key();
    const first = pc.nextAdmission();
    const { log, fail } = watch(store, dir);
    const relay = store.pairRelay(store.startPairing(T).code, "R", k.spki, T)!.device;
    const cookie = store.pair(store.startPairing(T + 1).code, "C", "drive", T + 1)!;
    expect(log).toEqual([
      "write account-pc.json", "write devices.json", "code ended", `paired R id ok by - at ${iso(T)} origin - disk R`,
      "write account-pc.json", "write devices.json", "code ended", `paired C id ok by - at ${iso(T + 1)} origin - disk R,C`,
    ]);
    expect(store.originOf(relay.id)).toEqual({ from: "remote", how: "code", by: null, admit_no: first, at: iso(T) });
    expect(store.originOf(cookie.device.id)).toEqual({ from: "remote", how: "code", by: null, admit_no: first + 1, at: iso(T + 1) });
    // a write that fails after its number was taken leaves that number spent
    const code = store.startPairing(T + 2).code;
    fail.add("devices.json");
    expect(() => store.pair(code, "D", "drive", T + 2)).toThrow("EIO");
    fail.clear();
    const d = store.pair(code, "D", "drive", T + 3)!;
    expect(store.originOf(d.device.id)?.admit_no).toBe(first + 3);
  });

  it("names the member whose code it redeemed as its approver, by that member's key", async () => {
    const w = await accountWorld();
    const code = w.store.startPairing(T, { remote: true, startedBy: w.ids.M, memberRequired: true }).code;
    const c = w.store.pair(code, "C", "drive", T)!;
    expect(w.store.originOf(c.device.id)).toMatchObject({ from: "remote", how: "member", by: w.keys.M.spki });
    expect(w.log.at(-1)).toBe(`paired C id ok by - at ${iso(T)} origin - disk P,M,U,C`);
  });

  it("pairs nothing while the PC fails closed, and throws on a registry it cannot read", () => {
    const { dir, store } = flagOn();
    const code = store.startPairing(T).code;
    store.attachAccountRows(unreadableRows);
    const { log } = watch(store, dir);
    expect(store.pair(code, "C", "drive", T)).toBeNull();
    expect(log).toEqual([]);

    const bad = folder();
    writeFileSync(join(bad, "devices.json"), "{", { mode: 0o600 });
    const unreadable = new DeviceStore(bad);
    expect(() => unreadable.pair("123456", "C", "drive", T)).toThrow("Cannot read");
  });

  it("leaves the code and tells nothing when the write of a gated pairing fails; the same code pairs after", () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA")]);
    const store = new DeviceStore(dir);
    const code = store.startPairing(T).code;
    const id = store.pairingId();
    const { log, fail } = watch(store, dir);
    fail.add("devices.json");
    expect(() => store.pair(code, "B", "drive", T)).toThrow("EIO");
    expect(log).toEqual(["fail devices.json"]);
    expect(store.pairingId()).toBe(id);
    expect(registryFile(dir).devices.map(row => row.label)).toEqual(["a1a1a1a1a1a1a1a1"]);
    fail.clear();
    expect(store.pair(code, "B", "drive", T + 1)?.device.label).toBe("B");
    expect(log).toEqual(["fail devices.json", "write devices.json", "code ended", `paired B id ok by - at ${iso(T + 1)} origin - disk a1a1a1a1a1a1a1a1,B`]);
  });
});

describe("pairRelay: a relay key by a code", () => {
  it("writes a drive row bound to the key, seen as it pairs, closes the gate on it and ends every first-pair cookie", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const cookie = store.pair(store.startPairing(T).code, "Cookie", "drive", T)!;
    const k = await key();
    const code = store.startPairing(T + 1).code;
    const { log } = watch(store, dir);
    const paired = store.pairRelay(code, "  Phone   one ", k.spki, T + 1, undefined, "phone")!;
    expect(paired).toEqual({ device: { id: paired.device.id, label: "Phone one", role: "drive" } });
    expect(log).toEqual(["write devices.json", "code ended", `paired Phone one id ok by - at ${iso(T + 1)} origin - disk Phone one`]);
    const row = rowOnDisk(dir, paired.device.id)!;
    expect(row).toEqual({ id: paired.device.id, label: "Phone one", role: "drive", kind: "phone", token_hash: row.token_hash, relay_public_key: k.spki, created_at: iso(T + 1), last_seen_at: iso(T + 1) });
    expect(row.token_hash).toMatch(HEX64);
    expect(registryFile(dir).gate_closed_at).toBe(iso(T + 1));
    expect(store.match(cookie.token, T + 2)).toBeNull();
  });

  it("counts a wrong code and a key that is no relay key as failures, and makes nothing", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const code = store.startPairing(T).code;
    const { log } = watch(store, dir);
    oneShort(store);
    expect(store.pairRelay(wrong(code), "W", (await key()).spki, T)).toBeNull();
    expect(blocked(store)).toBe(true);

    const other = new DeviceStore(folder());
    const code2 = other.startPairing(T).code;
    oneShort(other);
    expect(other.pairRelay(code2, "W", "not a key", T)).toBeNull();
    expect(blocked(other)).toBe(true);
    expect(log).toEqual([]);
  });

  it("asks admit last and only for a key new to this PC: its no makes nothing, spends no code and counts nothing", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const k = await key();
    const code = store.startPairing(T).code;
    const { log } = watch(store, dir);
    oneShort(store);
    const asked: string[] = [];
    expect(store.pairRelay(code, "New", k.spki, T, () => { asked.push("new"); return false; })).toBeNull();
    expect(log).toEqual([]);
    expect(blocked(store)).toBe(false);
    expect(store.activePairing(T)?.code).toBe(code);
    expect(store.pairRelay(code, "New", k.spki, T, () => { asked.push("again"); return true; })?.device.label).toBe("New");
    expect(store.pairRelay(store.startPairing(T + 1).code, "Known", k.spki, T + 1, () => { asked.push("known"); return false; })?.device.label).toBe("Known");
    expect(asked).toEqual(["new", "again"]);
  });

  it("on a PC in no account, a code made here brings back a key this PC revoked: the row first, then the tombstone goes", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const k = await key();
    const first = store.pairRelay(store.startPairing(T).code, "Old", k.spki, T)!.device;
    expect(store.revoke(first.id)).toBe(true);
    expect(store.isTombstoned(k.spki)).toBe(true);
    const code = store.startPairing(T + 1).code;
    const { log } = watch(store, dir);
    const back = store.pairRelay(code, "Back", k.spki, T + 1)!.device;
    expect(log).toEqual(["write devices.json", "code ended", `paired Back id ok by - at ${iso(T + 1)} origin - disk Back`, "write account-tombstones.json"]);
    expect(store.isTombstoned(k.spki)).toBe(false);
    expect(rowOnDisk(dir, back.id)?.relay_public_key).toBe(k.spki);
  });

  it("on a PC in an account, a relay code never takes a key this PC removed, and counts the try", async () => {
    const { dir, mId } = await flagOffMember();
    const x = await key();
    writeFileSync(join(dir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: x.spki, account: ACCOUNT, record_id: "local", removed_at: iso(T - 1000) }] }), { mode: 0o600 });
    const reopened = new DeviceStore(dir);
    expect(reopened.isTombstoned(x.spki)).toBe(true);
    const code = reopened.startPairing(T, { remote: true, startedBy: mId, memberRequired: true }).code;
    const { log } = watch(reopened, dir);
    oneShort(reopened);
    expect(reopened.pairRelay(code, "X", x.spki, T)).toBeNull();
    expect(blocked(reopened)).toBe(true);
    expect(log).toEqual([]);
  });

  it("makes a device let in by a member's relay code that member's addition, approved in its account, and names it as approver", async () => {
    const { dir, store, mId } = await flagOffMember();
    const k = await key();
    const code = store.startPairing(T, { remote: true, startedBy: mId, memberRequired: true }).code;
    const { log } = watch(store, dir);
    const added = store.pairRelay(code, "Added", k.spki, T)!.device;
    expect(rowOnDisk(dir, added.id)).toMatchObject({ added_by: mId, member_approved_in: ACCOUNT, relay_public_key: k.spki, role: "drive" });
    expect(rowOnDisk(dir, added.id)?.account).toBeUndefined();
    expect(log).toEqual(["write devices.json", "code ended", `paired Added id ok by M at ${iso(T)} origin - disk M,K,Added`]);
  });

  it("refuses a member-only relay code whose starter approves nothing, and counts it", async () => {
    const { dir, store, kId } = await flagOffMember();
    const code = store.startPairing(T, { remote: true, startedBy: kId, memberRequired: true }).code;
    const { log } = watch(store, dir);
    oneShort(store);
    expect(store.pairRelay(code, "X", (await key()).spki, T)).toBeNull();
    expect(blocked(store)).toBe(true);
    expect(log).toEqual([]);
  });

  it("with the flag on, a member's relay code numbers the row as that member's approval, the account file first", async () => {
    const w = await accountWorld();
    const k = await key();
    const code = w.store.startPairing(T, { remote: true, startedBy: w.ids.M, memberRequired: true }).code;
    w.log.length = 0;
    const added = w.store.pairRelay(code, "Added", k.spki, T)!.device;
    expect(w.store.originOf(added.id)).toMatchObject({ from: "remote", how: "member", by: w.keys.M.spki, at: iso(T) });
    expect(rowOnDisk(w.dir, added.id)).toMatchObject({ added_by: w.ids.M, member_approved_in: ACCOUNT });
    expect(w.log).toEqual(["write account-pc.json", "write devices.json", "code ended", `paired Added id ok by M at ${iso(T)} origin - disk P,M,U,Added`]);
  });

  it("a code made here takes over a key the account lists: the list row goes after the device is written", async () => {
    const w = await accountWorld();
    const code = w.store.startPairing(T).code;
    w.log.length = 0;
    const here = w.store.pairRelay(code, "Here", w.keys.L1.spki, T)!.device;
    expect(rowOnDisk(w.dir, here.id)?.relay_public_key).toBe(w.keys.L1.spki);
    expect(w.rows.row(w.ids.L1)).toBeNull();
    expect(w.log.indexOf("write devices.json")).toBeLessThan(w.log.indexOf("write account-devices.json"));
    expect(w.log.at(-1)).toBe(`paired Here id ok by - at ${iso(T)} origin - disk P,M,U,Here`);
  });

  it("pairs nothing while the PC fails closed and counts nothing; a registry it cannot read throws", async () => {
    const { dir, store } = flagOn();
    const code = store.startPairing(T).code;
    store.attachAccountRows(unreadableRows);
    const { log } = watch(store, dir);
    oneShort(store);
    expect(store.pairRelay(code, "C", (await key()).spki, T)).toBeNull();
    expect(log).toEqual([]);
    expect(blocked(store)).toBe(false);
    const bad = folder();
    writeFileSync(join(bad, "devices.json"), "{", { mode: 0o600 });
    expect(() => new DeviceStore(bad).pairRelay("123456", "C", "x", T)).toThrow("Cannot read");
  });

  it("tells nothing and leaves the code when its write fails", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const code = store.startPairing(T).code;
    const k = await key();
    const { log, fail } = watch(store, dir);
    fail.add("devices.json");
    expect(() => store.pairRelay(code, "R", k.spki, T)).toThrow("EIO");
    expect(log).toEqual(["fail devices.json"]);
    expect(store.hasKey(k.spki)).toBe(false);
    expect(store.activePairing(T)?.code).toBe(code);
  });
});

describe("pairProvisional: a code made for a PC in no account", () => {
  it("makes a watching row that waits to link, in memory only, for PAIRING_LINK_MS on the store's clock", async () => {
    const { dir, store } = flagOn();
    const clock = new TestClock();
    store.useClock(clock);
    const code = store.pairingForNoAccount(null, T).code;
    const k = await key();
    const { log } = watch(store, dir);
    const waiting = store.pairRelay(code, "  Tab  ", k.spki, T, undefined, "phone")!.device;
    expect(waiting).toEqual({ id: waiting.id, label: "Tab", role: "watch" });
    expect(waiting.id).toMatch(/^[0-9a-f]{16}$/);
    expect(log).toEqual([]);
    expect(store.sessionRow(waiting.id)).toEqual({ role: "watch", key: k.spki, provisional: true });
    expect(store.has(waiting.id)).toBe(false);
    // past the code's ten minutes, no new code is made while the row may still link: for the rest of its time
    let finishing: unknown;
    try { store.pairingForNoAccount(null, T + CODE_TTL_MS + 1); } catch (error) { finishing = error; }
    expect(finishing).toBeInstanceOf(PairingFinishingError);
    expect((finishing as PairingFinishingError).retryAfter).toBe(PAIRING_LINK_MS / 1000);
    clock.advance(PAIRING_LINK_MS - 1);
    expect(store.provisionalStands(waiting.id)).toBe(true);
    clock.advance(1);
    // its timer took it, before any look that reads the clock
    expect(store.sessionRow(waiting.id)).toBeNull();
    expect(store.provisionalStands(waiting.id)).toBe(false);
  });

  it("takes PAIRING_USES pairings; a right code past them makes nothing and counts nothing, a wrong one counts, admit's no spends no use", async () => {
    const { store } = flagOn();
    store.useClock(new TestClock());
    const code = store.pairingForNoAccount(null, T).code;
    expect(store.pairRelay(code, "No", (await key()).spki, T, () => false)).toBeNull();
    for (let i = 0; i < PAIRING_USES; i++) expect(store.pairRelay(code, `W${i}`, (await key()).spki, T)?.device.role).toBe("watch");
    oneShort(store);
    expect(store.pairRelay(code, "Over", (await key()).spki, T)).toBeNull();
    expect(blocked(store)).toBe(false);
    expect(store.pairRelay(wrong(code), "Wrong", (await key()).spki, T)).toBeNull();
    expect(blocked(store)).toBe(true);
  });

  it("once a key is confirmed under it, pairs no other key and counts nothing", async () => {
    const { dir, store } = flagOn();
    store.useClock(new TestClock());
    const code = store.pairingForNoAccount(null, T).code;
    const a = await key();
    const redeemed = store.redeemCode(code, "qr", a.spki, T);
    if (!redeemed.ok) throw new Error("not redeemed");
    expect(store.admitConfirmed({ codeId: redeemed.codeId, key: a.spki, label: "A", source: "screen" }, T)?.role).toBe("watch");
    const { log } = watch(store, dir);
    oneShort(store);
    expect(store.pairRelay(code, "B", (await key()).spki, T)).toBeNull();
    expect(blocked(store)).toBe(false);
    expect(log).toEqual([]);
  });
});

describe("pairRelayApproved: digits approved", () => {
  it("on this PC: a drive row numbered as digits, seen as it pairs, the code pending kept, the tombstone of its key cleared after the row", async () => {
    const { dir, store, pc } = flagOn();
    const k = await key();
    const first = store.pairRelay(store.startPairing(T).code, "Old", k.spki, T)!.device;
    store.revoke(first.id);
    expect(store.isTombstoned(k.spki)).toBe(true);
    const pending = store.startPairing(T + 1).code;
    const no = pc.nextAdmission();
    const { log } = watch(store, dir);
    const id = "e1e1e1e1e1e1e1e1";
    const paired = store.pairRelayApproved(" Dig ", k.spki, { path: "code", id, kind: "phone" }, T + 1)!;
    expect(paired).toEqual({ device: { id, label: "Dig", role: "drive" } });
    expect(rowOnDisk(dir, id)).toEqual({ id, label: "Dig", role: "drive", kind: "phone", token_hash: rowOnDisk(dir, id)!.token_hash, relay_public_key: k.spki, created_at: iso(T + 1), last_seen_at: iso(T + 1),
      origin: { from: "remote", how: "digits", by: null, admit_no: no, at: iso(T + 1) } });
    expect(log[0]).toBe("write account-pc.json");
    expect(log[1]).toBe("write devices.json");
    expect(log[2]).toBe(`paired Dig id ok by - at ${iso(T + 1)} origin - disk Dig`);
    expect(log.slice(3).every(line => line.startsWith("write ") && !line.includes("devices.json"))).toBe(true);
    expect(log.length).toBeGreaterThan(3);
    expect(store.isTombstoned(k.spki)).toBe(false);
    expect(store.activePairing(T + 1)?.code).toBe(pending);
    // approved again for the row that stands: let in, nothing written
    log.length = 0;
    expect(store.pairRelayApproved("Again", k.spki, { path: "code", id }, T + 2)).toEqual({ device: { id, label: "Dig", role: "drive" } });
    expect(log).toEqual([]);
  });

  it("counts a key that is no relay key and an id another row holds, and makes nothing; admit's no counts nothing", async () => {
    const { dir, store } = flagOn();
    const k = await key();
    store.pairRelay(store.startPairing(T).code, "Held", k.spki, T);
    const { log } = watch(store, dir);
    oneShort(store);
    expect(store.pairRelayApproved("Bad", "not a key", { path: "code" }, T)).toBeNull();
    expect(blocked(store)).toBe(true);
    expect(log).toEqual([]);
    const second = flagOn();
    second.store.pairRelay(second.store.startPairing(T).code, "Held", k.spki, T);
    const id = second.store.list(null)[0]!.id;
    oneShort(second.store);
    expect(second.store.pairRelayApproved("Clash", (await key()).spki, { path: "code", id }, T)).toBeNull();
    expect(blocked(second.store)).toBe(true);
    const third = flagOn();
    oneShort(third.store);
    expect(third.store.pairRelayApproved("No", (await key()).spki, { path: "code" }, T, () => false)).toBeNull();
    expect(blocked(third.store)).toBe(false);
    expect(third.store.list(null)).toEqual([]);
    expect(second.store.list(null).map(row => row.label)).toEqual(["Held"]);
  });

  it("by a member for another PC of the account: a watching computer row, approved in the account, numbered by the member's key", async () => {
    const w = await accountWorld();
    const k = await key();
    const no = w.pc.nextAdmission();
    w.log.length = 0;
    const peer = w.store.pairRelayApproved("Peer", k.spki, { path: "vouched", addedBy: w.ids.M, kind: "phone" }, T)!.device;
    expect(peer).toEqual({ id: peer.id, label: "Peer", role: "watch" });
    expect(rowOnDisk(w.dir, peer.id)).toMatchObject({ role: "watch", kind: "computer", added_by: w.ids.M, member_approved_in: ACCOUNT, relay_public_key: k.spki,
      origin: { from: "remote", how: "digits", by: w.keys.M.spki, admit_no: no, at: iso(T) } });
    expect(w.log).toEqual(["write account-pc.json", "write devices.json", `paired Peer id ok by M at ${iso(T)} origin - disk P,M,U,Peer`]);
  });

  it("by a member for a key the account lists: the list row's id, numbered as promoted by the member's key", async () => {
    const w = await accountWorld();
    w.log.length = 0;
    const made = w.store.pairRelayApproved("Listed", w.keys.L1.spki, { path: "account", addedBy: w.ids.M }, T)!.device;
    expect(made).toEqual({ id: w.ids.L1, label: "Listed", role: "drive" });
    expect(rowOnDisk(w.dir, w.ids.L1)).toMatchObject({ added_by: w.ids.M, member_approved_in: ACCOUNT, origin: { from: "remote", how: "promoted", by: w.keys.M.spki } });
    expect(w.log.slice(0, 2)).toEqual(["write account-pc.json", "write devices.json"]);
    expect(w.log.at(-1)).toBe(`paired Listed id ok by M at ${iso(T)} origin - disk P,M,U,Listed`);
  });

  it("refuses an approver who is no member (counted), a key the account does not list (not counted), and anything while the PC fails closed", async () => {
    const w = await accountWorld();
    w.log.length = 0;
    oneShort(w.store, "account");
    expect(w.store.pairRelayApproved("X", (await key()).spki, { path: "account", addedBy: w.ids.U }, T)).toBeNull();
    expect(blocked(w.store, "account")).toBe(true);
    expect(w.log).toEqual([]);
    const v = await accountWorld();
    oneShort(v.store, "account");
    expect(v.store.pairRelayApproved("X", (await key()).spki, { path: "account", addedBy: v.ids.M }, T)).toBeNull();
    expect(blocked(v.store, "account")).toBe(false);
    v.store.attachAccountRows(unreadableRows);
    expect(v.store.pairRelayApproved("X", (await key()).spki, { path: "code" }, T)).toBeNull();
    expect(v.log).toEqual([]);
  });

  it("with the flag off, a member never approves a key this PC removed, and the try is counted", async () => {
    const { dir, store, mId, k, kId } = await flagOffMember();
    store.revoke(kId);
    expect(store.isTombstoned(k.spki)).toBe(true);
    const { log } = watch(store, dir);
    oneShort(store, "vouched");
    expect(store.pairRelayApproved("Back", k.spki, { path: "vouched", addedBy: mId }, T)).toBeNull();
    expect(blocked(store, "vouched")).toBe(true);
    expect(log).toEqual([]);
  });
});

describe("admitConfirmed: a key confirmed on this PC's screen or by recover", () => {
  async function redeemed(at = T) {
    const f = flagOn();
    const k = await key();
    const code = f.store.startPairing(at).code;
    const r = f.store.redeemCode(code, "qr", k.spki, at);
    if (!r.ok) throw new Error(`not redeemed: ${r.reason}`);
    return { ...f, k, code, codeId: r.codeId };
  }

  it("on the screen: a drive row numbered pc by qr, the account file first, the code ended, then told", async () => {
    const f = await redeemed();
    const no = f.pc.nextAdmission();
    const { log } = watch(f.store, f.dir);
    const made = f.store.admitConfirmed({ codeId: f.codeId, key: f.k.spki, label: " Ph ", kind: "phone", source: "screen" }, T)!;
    expect(made).toEqual({ id: made.id, label: "Ph", role: "drive" });
    expect(rowOnDisk(f.dir, made.id)).toEqual({ id: made.id, label: "Ph", role: "drive", kind: "phone", token_hash: rowOnDisk(f.dir, made.id)!.token_hash, relay_public_key: f.k.spki, created_at: iso(T), last_seen_at: null,
      origin: { from: "pc", how: "qr", by: null, admit_no: no, at: iso(T) } });
    expect(log).toEqual(["write account-pc.json", "write devices.json", "code ended", `paired Ph id ok by - at ${iso(T)} origin - disk Ph`]);
  });

  it("by recover: numbered recover, over nothing", async () => {
    const f = await redeemed();
    const made = f.store.admitConfirmed({ codeId: f.codeId, key: f.k.spki, label: "Rec", source: "recover" }, T)!;
    expect(rowOnDisk(f.dir, made.id)).toMatchObject({ origin: { from: "recover", how: "qr", by: null }, recovered_over: [] });
  });

  it("refuses a code that is not the one reserved, a key it did not reserve, a recover of a removed key, and a store with the flag off", async () => {
    const f = await redeemed();
    const { log } = watch(f.store, f.dir);
    expect(f.store.admitConfirmed({ codeId: "f".repeat(32), key: f.k.spki, label: "X", source: "screen" }, T)).toBeNull();
    expect(f.store.admitConfirmed({ codeId: f.codeId, key: (await key()).spki, label: "X", source: "screen" }, T)).toBeNull();
    expect(log).toEqual([]);

    const g = flagOn();
    const k = await key();
    const old = g.store.pairRelay(g.store.startPairing(T).code, "Old", k.spki, T)!.device;
    g.store.revoke(old.id);
    const r = g.store.redeemCode(g.store.startPairing(T + 1).code, "code", k.spki, T + 1);
    if (!r.ok) throw new Error("not redeemed");
    expect(g.store.admitConfirmed({ codeId: r.codeId, key: k.spki, label: "Rec", source: "recover" }, T + 1)).toBeNull();
    expect(g.store.hasKey(k.spki)).toBe(false);

    const off = new DeviceStore(folder());
    off.startPairing(T);
    expect(off.admitConfirmed({ codeId: off.pairingId()!, key: k.spki, label: "X", source: "screen" }, T)).toBeNull();
  });

  it("on the screen, brings back a key this PC revoked: the row first, then its tombstone goes", async () => {
    const g = flagOn();
    const k = await key();
    const old = g.store.pairRelay(g.store.startPairing(T).code, "Old", k.spki, T)!.device;
    g.store.revoke(old.id);
    const r = g.store.redeemCode(g.store.startPairing(T + 1).code, "code", k.spki, T + 1);
    if (!r.ok) throw new Error("not redeemed");
    const { log } = watch(g.store, g.dir);
    const made = g.store.admitConfirmed({ codeId: r.codeId, key: k.spki, label: "Back", source: "screen" }, T + 1)!;
    expect(g.store.originOf(made.id)).toMatchObject({ from: "pc", how: "code" });
    expect(log.slice(0, 4)).toEqual(["write account-pc.json", "write devices.json", "code ended", `paired Back id ok by - at ${iso(T + 1)} origin - disk Back`]);
    expect(log.length).toBeGreaterThan(4);
    expect(g.store.isTombstoned(k.spki)).toBe(false);
  });

  it("a key a row holds already gives that row the new origin, makes no second row and tells no pairing", async () => {
    const g = flagOn();
    const k = await key();
    const row = g.store.pairRelay(g.store.startPairing(T).code, "Held", k.spki, T)!.device;
    const r = g.store.redeemCode(g.store.startPairing(T + 1).code, "qr", k.spki, T + 1);
    if (!r.ok) throw new Error("not redeemed");
    const no = g.pc.nextAdmission();
    const { log } = watch(g.store, g.dir);
    expect(g.store.admitConfirmed({ codeId: r.codeId, key: k.spki, label: "Other", kind: "phone", source: "screen" }, T + 1)).toEqual({ id: row.id, label: "Held", role: "drive" });
    expect(registryFile(g.dir).devices).toHaveLength(1);
    expect(rowOnDisk(g.dir, row.id)).toMatchObject({ label: "Held", kind: "phone", origin: { from: "pc", how: "qr", by: null, admit_no: no } });
    expect(log).toEqual(["write account-pc.json", "write devices.json", "code ended"]);
  });

  it("under a code made for a PC in no account: the confirmed key waits to link, and the code's other reservations end", async () => {
    const g = flagOn();
    g.store.useClock(new TestClock());
    const code = g.store.pairingForNoAccount(null, T).code;
    const a = await key();
    const b = await key();
    const ra = g.store.redeemCode(code, "qr", a.spki, T);
    const rb = g.store.redeemCode(code, "code", b.spki, T);
    if (!ra.ok || !rb.ok) throw new Error("not redeemed");
    const { log } = watch(g.store, g.dir);
    const waiting = g.store.admitConfirmed({ codeId: ra.codeId, key: a.spki, label: "A", source: "screen" }, T)!;
    expect(waiting).toEqual({ id: waiting.id, label: "A", role: "watch" });
    expect(g.store.sessionRow(waiting.id)).toEqual({ role: "watch", key: a.spki, provisional: true });
    expect(g.store.admitConfirmed({ codeId: rb.codeId, key: b.spki, label: "B", source: "screen" }, T)).toBeNull();
    expect(log).toEqual([]);
  });

  it("a failed write leaves the reservation and spends the number; a retry takes the next one", async () => {
    const f = await redeemed();
    const no = f.pc.nextAdmission();
    const { log, fail } = watch(f.store, f.dir);
    fail.add("devices.json");
    expect(() => f.store.admitConfirmed({ codeId: f.codeId, key: f.k.spki, label: "Ph", source: "screen" }, T)).toThrow("EIO");
    expect(log).toEqual(["write account-pc.json", "fail devices.json"]);
    fail.clear();
    const made = f.store.admitConfirmed({ codeId: f.codeId, key: f.k.spki, label: "Ph", source: "screen" }, T + 1)!;
    expect(f.store.originOf(made.id)?.admit_no).toBe(no + 1);
  });
});

describe("addAccountDevice: an add that verified", () => {
  it("a member row of the account, added by its approver, kind from its label, numbered by the approver's key, then told", async () => {
    const w = await accountWorld();
    const k = await key();
    const id = "e0e0e0e0e0e0e0e0";
    w.log.length = 0;
    expect(w.store.addAccountDevice({ id, key: k.spki, label: " Work  iPhone ", role: "drive", account: ACCOUNT, addedBy: w.ids.M }, T)).toEqual({ id, label: "Work iPhone", role: "drive" });
    expect(rowOnDisk(w.dir, id)).toMatchObject({ id, label: "Work iPhone", kind: "phone", role: "drive", relay_public_key: k.spki, account: ACCOUNT, added_by: w.ids.M, created_at: iso(T), last_seen_at: null,
      origin: { from: "remote", how: "member", by: w.keys.M.spki } });
    expect(w.log.filter(line => line.includes("devices.json"))).toEqual(["write devices.json"]);
    expect(w.log[0]).toBe("write account-pc.json");
    expect(w.log.at(-1)).toBe(`paired Work iPhone id ok by M at ${iso(T)} origin - disk P,M,U,Work iPhone`);
  });

  it("a key the account lists keeps the list row's id and is numbered as promoted", async () => {
    const w = await accountWorld();
    w.log.length = 0;
    expect(w.store.addAccountDevice({ id: w.ids.L1, key: w.keys.L1.spki, label: "L1", role: "watch", account: ACCOUNT, addedBy: w.ids.M }, T)).toEqual({ id: w.ids.L1, label: "L1", role: "watch" });
    expect(rowOnDisk(w.dir, w.ids.L1)).toMatchObject({ account: ACCOUNT, role: "watch", origin: { from: "remote", how: "promoted", by: null } });
  });

  it("throws for a removed key, an id another row holds and an account state it cannot trust, writing nothing", async () => {
    const w = await accountWorld();
    const [x, y] = [await key(), await key()];
    w.store.revoke(w.ids.U);
    w.log.length = 0;
    expect(() => w.store.addAccountDevice({ id: "e0e0e0e0e0e0e0e0", key: w.keys.U.spki, label: "U", role: "drive", account: ACCOUNT, addedBy: w.ids.M }, T)).toThrow("tombstoned key");
    expect(() => w.store.addAccountDevice({ id: w.ids.P, key: x.spki, label: "X", role: "drive", account: ACCOUNT, addedBy: w.ids.M }, T)).toThrow("device id in use");
    w.store.attachAccountRows(unreadableRows);
    expect(() => w.store.addAccountDevice({ id: "e0e0e0e0e0e0e0e0", key: y.spki, label: "X", role: "drive", account: ACCOUNT, addedBy: w.ids.M }, T)).toThrow("account rows unreadable");
    expect(w.log).toEqual([]);
  });

  it("a write that fails tells nothing and leaves no row", async () => {
    const w = await accountWorld();
    const k = await key();
    w.log.length = 0;
    w.fail.add("devices.json");
    expect(() => w.store.addAccountDevice({ id: "e0e0e0e0e0e0e0e0", key: k.spki, label: "X", role: "drive", account: ACCOUNT, addedBy: w.ids.M }, T)).toThrow("EIO");
    expect(w.log.some(line => line.startsWith("paired"))).toBe(false);
    expect(w.store.hasKey(k.spki)).toBe(false);
  });
});
