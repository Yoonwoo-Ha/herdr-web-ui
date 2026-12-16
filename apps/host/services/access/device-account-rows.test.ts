/**
 * Pins of the PC's account binding and the account's rows on this PC, on a real store over a temp dir with this PC's
 * account state and a real account row source: which binding the store reads, what a clear removes and in which order
 * it writes, closes and announces, how a move carries the rows, which rows GET /api/devices lists, and that a write
 * that fails leaves the PC closed (P8, P12, S19, T44).
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, type PathLike, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { accountDeviceId, exportAccountKey } from "../../../../packages/crypto/account-records.ts";
import { RELAY_COMPAT_TAGS, tagTree } from "../../../../scripts/tag-tree.ts";
import { ADMISSION_FILE } from "../../account/admission-order.ts";
import type { AccountRowSource } from "../../account/account-devices.ts";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { DeviceStore } from "./devices.ts";
import type { StoredDevice } from "./device-registry.ts";

const SERVER = "0123456789abcdef0123456789abcdef";
const ACCOUNT = "acct_1";
const LISTING = "1".repeat(32);
const LISTED_AT = "2026-11-01T00:00:00.000Z";

const dirs: string[] = [];
const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Key { keys: CryptoKeyPair; spki: string }
async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

/** A relay AUTH proof by `signer` for this PC's server id. */
async function proof(signer: Key, nonce = crypto.getRandomValues(new Uint8Array(32))) {
  const message = Buffer.concat([Buffer.from("ovis-relay-auth/1"), nonce, Buffer.from(SERVER)]);
  const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer.keys.privateKey, message)).toString("base64url");
  return { nonce, signature, serverId: SERVER };
}

const pcFile = (dir: string) => JSON.parse(readFileSync(join(dir, ADMISSION_FILE), "utf8")) as {
  binding: { account: string; bind_id: string; service?: true; listing_id?: string; pending?: true; listing_due?: string } | null;
  clears: { bind_id: string; reason: string; by: string; admits?: number; former?: { id: string; key: string }[]; moved?: object }[];
  gen: number;
};
const registry = (dir: string) => (JSON.parse(readFileSync(join(dir, "devices.json"), "utf8")) as { devices: StoredDevice[] }).devices;

/** Every private-state write, by file, in order; a file in `fail` fails its write as a full disk would. */
function recordWrites(log: string[], fail: Set<string>): void {
  const rename = privateStateFs.renameSync;
  const spy = spyOn(privateStateFs, "renameSync").mockImplementation((from: PathLike, to: PathLike) => {
    const file = basename(String(to));
    if (fail.has(file)) {
      log.push(`fail ${file}`);
      throw Object.assign(new Error(`EIO: planted write failure, ${file}`), { code: "EIO" });
    }
    rename(from, to);
    log.push(`write ${file}`);
  });
  restores.push(() => spy.mockRestore());
}

/** The account events the store logs (logAccess), in order with the writes. */
function recordAccountLog(log: string[]): void {
  const info = console.info;
  const spy = spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    const event = accountEvent(args[0]);
    if (event !== null) log.push(`log ${event.event} ${String(event.reason ?? event.count)}`);
    else info(...args);
  });
  restores.push(() => spy.mockRestore());
}

function accountEvent(line: unknown): { event: string; reason?: unknown; count?: unknown } | null {
  if (typeof line !== "string") return null;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return null; }
  const event = typeof parsed === "object" && parsed !== null ? (parsed as { event?: unknown }).event : undefined;
  return typeof event === "string" && event.startsWith("account.") ? parsed as { event: string; reason?: unknown; count?: unknown } : null;
}

type Binding = "service" | "link" | "none";
type Name = "P" | "K" | "M" | "L1" | "L2" | "LE" | "LM";

interface World {
  dir: string; store: DeviceStore; pc: PcAccountState; log: string[]; fail: Set<string>;
  ids: Record<Name, string>; keys: Record<"P" | "K" | "M" | "L1" | "L2" | "LE", Key>; names: Map<string, string>;
  approvedIn: { V: { id: string; key: string }; A: { id: string; key: string } };
}

/**
 * A PC whose binding is `binding`, with a plain pairing P and, while bound, two members of the account: K, a pairing of
 * this PC that keeps its pairing when the account goes, and M, which a member added. The account's rows: L1 and L2 live
 * (L2 last used on 2026-11-20), LE expired and LM, of M's key. A session is open on every row, removals, listed changes
 * and account events are heard, and the log starts empty once all of that is set up. With `approved`, two more rows are
 * the account's by `member_approved_in` alone: V, a pairing of this PC that keeps its pairing, and A, which a member added.
 */
async function world(binding: Binding, { listedAccount = ACCOUNT, listed = true, approved = false }: { listedAccount?: string; listed?: boolean; approved?: boolean } = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), "ovis-device-account-rows-"));
  dirs.push(dir);
  const pc = PcAccountState.open(dir);
  pc.migrate(binding === "link" ? ACCOUNT : null, true);
  if (binding === "service") pc.bindByService(ACCOUNT, LISTING);
  const keys = { P: await key(), K: await key(), M: await key(), L1: await key(), L2: await key(), LE: await key() };
  const ids: Record<Name, string> = {
    P: "a0a0a0a0a0a0a0a0", K: "b0b0b0b0b0b0b0b0", M: "c0c0c0c0c0c0c0c0",
    L1: accountDeviceId(SERVER, keys.L1.spki), L2: accountDeviceId(SERVER, keys.L2.spki), LE: accountDeviceId(SERVER, keys.LE.spki), LM: accountDeviceId(SERVER, keys.M.spki),
  };
  const made = (day: number) => new Date(Date.UTC(2026, 9, day)).toISOString();
  const row = (name: "P" | "K" | "M", day: number, fields: Partial<StoredDevice>): StoredDevice => ({ id: ids[name], label: name, role: "drive",
    token_hash: randomBytes(32).toString("hex"), relay_public_key: keys[name].spki, created_at: made(day), last_seen_at: null, ...fields });
  const devices = [row("P", 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) })];
  if (binding !== "none") devices.push(
    row("K", 2, { account: ACCOUNT, linked_at: made(2), origin: pc.admit("remote", "code", null, Date.parse(made(2))) }),
    row("M", 3, { account: ACCOUNT, added_by: ids.K, origin: pc.admit("remote", "member", keys.K.spki, Date.parse(made(3))) }));
  const approvedIn = { V: { id: "d0d0d0d0d0d0d0d0", key: (await key()).spki }, A: { id: "e0e0e0e0e0e0e0e0", key: (await key()).spki } };
  if (approved) devices.push(
    { id: approvedIn.V.id, label: "V", role: "watch", token_hash: randomBytes(32).toString("hex"), relay_public_key: approvedIn.V.key, created_at: made(4), last_seen_at: null,
      member_approved_in: ACCOUNT, origin: pc.admit("remote", "code", null, Date.parse(made(4))) },
    { id: approvedIn.A.id, label: "A", role: "drive", token_hash: randomBytes(32).toString("hex"), relay_public_key: approvedIn.A.key, created_at: made(5), last_seen_at: null,
      member_approved_in: ACCOUNT, added_by: ids.K, origin: pc.admit("remote", "member", keys.K.spki, Date.parse(made(5))) });
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: made(1), devices }), { mode: 0o600 });
  const listedRow = (name: "L1" | "L2" | "LE" | "LM", no: number, state: "live" | "expired", day: string | null) => ({
    id: ids[name], key: name === "LM" ? keys.M.spki : keys[name].spki, no, label: name,
    origin: { from: "remote", how: "list", by: null, admit_no: no, at: LISTED_AT }, confirmed_at: LISTED_AT, last_signin_day: day, state, hold_until: null,
  });
  writeFileSync(join(dir, "account-devices.json"), JSON.stringify({ v: 1, account: listedAccount, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1,
    devices: listed ? [listedRow("L1", 1, "live", null), listedRow("L2", 2, "live", "2026-11-20"), listedRow("LE", 3, "expired", null), listedRow("LM", 4, "live", null)] : [] }), { mode: 0o600 });
  const store = new DeviceStore(dir, null, null, { pc, joinedRows: rows => deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, rows, () => false) });
  const watched: [string, string][] = [...Object.entries(ids), ...(approved ? [["V", approvedIn.V.id], ["A", approvedIn.A.id]] as [string, string][] : [])];
  const names = new Map(watched.map(([name, id]) => [id, name]));
  const log: string[] = [];
  for (const [name, id] of watched) store.onRevoke(id, () => { log.push(`closed ${name}`); store.noteRelayRevoked(); });
  store.onRemoved(event => log.push(`removed ${names.get(event.device_id)} by ${typeof event.by === "object" ? event.by.label : event.by}`));
  store.onListedChange(() => log.push("listed changed"));
  log.splice(0);
  const fail = new Set<string>();
  recordWrites(log, fail);
  recordAccountLog(log);
  return { dir, store, pc, log, fail, ids, keys, names, approvedIn };
}

it("keeps Add to this PC account-only across a rollback to v0.5.16 and a subsequent upgrade", async () => {
  const { dir, store, ids } = await world("service");
  const peer = await key();
  const id = store.pairRelayApproved("Other PC", peer.spki, { path: "vouched", vouchedIn: ACCOUNT })!.device.id;
  const local = store.pairRelayApproved("Phone", (await key()).spki, { path: "code" })!.device.id;
  const restart = () => new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
  const current = restart();
  expect(current.accountOnly(id)).toBe(true);
  expect(current.wasAddedByMember(peer.spki)).toBe(false);
  expect(current.isVouchedPeerPcSession(id, peer.spki)).toBe(true);

  const [tag, commit] = RELAY_COMPAT_TAGS.find(([version]) => version === "v0.5.16")!;
  const tree = await tagTree(tag, commit, ["server/devices.ts", "server/account/pc-binding.ts"]);
  try {
    const old: typeof import("./devices.ts") = await import(join(tree.root, "server/devices.ts"));
    const binding: typeof import("../../account/pc-binding.ts") = await import(join(tree.root, "server/account/pc-binding.ts"));
    const rollback = () => new old.DeviceStore(dir, null, null, { pc: binding.PcAccountState.open(dir) });
    const previous = rollback();
    expect(previous.accountOnly(id)).toBe(true);
    expect(previous.isVouchedPeerPcSession(id, peer.spki)).toBe(true);
    expect(previous.accountOnly(local)).toBe(false);
    const { nonce, signature } = await proof(peer);
    expect(await previous.matchRelay(id, nonce, signature, SERVER)).toMatchObject({ id, role: "watch" });
    expect(previous.update(id, { label: "Renamed PC" })?.label).toBe("Renamed PC");
    const newer = restart();
    expect(newer.accountOnly(id)).toBe(true);
    expect(newer.update(id, { label: "Other PC" })?.label).toBe("Other PC");
    expect(rollback().clearAccountBinding("unlisted", "account")).toBe(true);
  } finally { tree.remove(); }
  const upgraded = restart();
  expect(upgraded.hasKey(peer.spki)).toBe(false);
  expect(upgraded.has(local)).toBe(true);
  expect(upgraded.has(ids.P)).toBe(true);
});

it("never reports an account-vouched PC as added by a member, even in a sibling registry without the original admission order", async () => {
  const { dir, store } = await world("service");
  const peer = await key();
  const id = store.pairRelayApproved("Other PC", peer.spki, { path: "vouched", vouchedIn: ACCOUNT })!.device.id;
  const rows = registry(dir);
  const copy = rows.find(row => row.id === id)!;
  delete copy.origin;
  copy.imported = true;
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: LISTED_AT, devices: rows }));
  const imported = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
  expect(imported.accountOnly(id)).toBe(true);
  expect(imported.wasAddedByMember(peer.spki)).toBe(false);
});

describe("the binding the store reads", () => {
  it("reads a binding a device's link made: its id as the link binding, no listing, no wait, and pins a listing once for that binding only", async () => {
    const { store, dir, log } = await world("link");
    const bindId = pcFile(dir).binding!.bind_id;
    expect(store.standingAccountBinding()).toEqual({ account: ACCOUNT, bind_id: bindId });
    expect([store.linkBinding(), store.serviceBinding(), store.serviceListing(), store.awaitsFirstListing()]).toEqual([bindId, null, undefined, false]);
    expect([store.account(), store.accountPolicyActive(), store.accountClears()]).toEqual([ACCOUNT, true, []]);
    store.pinServiceListing("f".repeat(32), LISTING);
    expect([log, store.serviceListing()]).toEqual([[], undefined]);
    store.pinServiceListing(bindId, LISTING);
    expect([log, store.serviceListing(), store.linkBinding()]).toEqual([["write account-pc.json"], LISTING, bindId]);
    store.pinServiceListing(bindId, "2".repeat(32));
    expect([log, store.serviceListing()]).toEqual([["write account-pc.json"], LISTING]);
  });

  it("reads a binding on the service's word as the service binding with its listing, never as a link binding", async () => {
    const { store, dir } = await world("service");
    const bindId = pcFile(dir).binding!.bind_id;
    expect(store.standingAccountBinding()).toEqual({ account: ACCOUNT, bind_id: bindId, service: true, listing_id: LISTING });
    expect([store.serviceBinding(), store.linkBinding(), store.serviceListing(), store.awaitsFirstListing()]).toEqual([bindId, null, LISTING, false]);
  });

  it("binds a PC in no account by one press, once, and refuses a second press before anything is written", async () => {
    const { store, dir, log } = await world("none");
    expect([store.account(), store.accountPolicyActive(), store.serviceBinding(), store.linkBinding(), store.standingAccountBinding()]).toEqual([null, false, null, null, null]);
    store.bindByService(ACCOUNT, LISTING);
    const bindId = pcFile(dir).binding!.bind_id;
    expect(log).toEqual(["write account-pc.json"]);
    expect([store.account(), store.accountPolicyActive(), store.serviceBinding(), store.serviceListing(), store.linkBinding()]).toEqual([ACCOUNT, true, bindId, LISTING, null]);
    expect(() => store.bindByService("acct_2")).toThrow("This PC is already in an account");
    expect(log).toEqual(["write account-pc.json"]);
  });

  it("reads a first link's binding as no link binding while it is pending, then as one that waits for its first listing until a listing is pinned", async () => {
    const { store, pc, keys } = await world("none");
    const { commit } = pc.bind(ACCOUNT, keys.P.spki);
    expect([store.linkBinding(), store.awaitsFirstListing(), store.standingAccountBinding()?.pending]).toEqual([null, false, true]);
    commit();
    const bindId = pc.binding()!.bind_id;
    expect([store.linkBinding(), store.serviceBinding(), store.awaitsFirstListing(), store.serviceListing()]).toEqual([bindId, null, true, undefined]);
    store.pinServiceListing(bindId, LISTING);
    expect([store.linkBinding(), store.awaitsFirstListing(), store.serviceListing()]).toEqual([bindId, false, LISTING]);
  });

  it("learns a clear another server wrote only when the standing binding is asked for", async () => {
    const { store, dir } = await world("service");
    const path = join(dir, ADMISSION_FILE);
    const disk = JSON.parse(readFileSync(path, "utf8")) as { gen: number; binding: { bind_id: string }; clears: unknown[] };
    const bindId = disk.binding.bind_id;
    writeFileSync(path, JSON.stringify({ ...disk, gen: disk.gen + 2, binding: null, clears: [...disk.clears, { bind_id: bindId, reason: "revoke_all", by: "pc" }] }));
    const later = new Date(Date.now() + 60_000);
    utimesSync(path, later, later);
    expect(store.serviceBinding()).toBe(bindId);
    expect(store.standingAccountBinding()).toBeNull();
    expect([store.serviceBinding(), store.account(), store.accountClears().at(-1)?.reason]).toEqual([null, null, "revoke_all"]);
  });

  it("reads no binding and binds nothing on a store without account state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-device-account-rows-off-"));
    dirs.push(dir);
    const store = new DeviceStore(dir);
    expect([store.standingAccountBinding(), store.serviceBinding(), store.linkBinding(), store.serviceListing(), store.awaitsFirstListing(), store.accountClears(), store.accountPolicyActive()])
      .toEqual([null, null, null, undefined, false, [], false]);
    expect(() => store.bindByService(ACCOUNT)).toThrow("One press needs OVIS_ACCOUNT_OPENS_ALL");
    expect(() => store.rebindAccount("f".repeat(32), { account: ACCOUNT, listing_id: LISTING, at: LISTED_AT })).toThrow("An account move needs OVIS_ACCOUNT_OPENS_ALL");
    expect(store.clearAccountBinding("unlisted", "account")).toBe(false);
  });

  it("holds the account policy on a PC in no account while its account state cannot be trusted", async () => {
    const { store, fail, ids } = await world("none");
    fail.add("account-tombstones.json");
    expect(() => store.revoke(ids.P)).toThrow("planted write failure, account-tombstones.json");
    expect([store.account(), store.accountPolicyActive()]).toEqual([null, true]);
  });
});

describe("a clear of the binding", () => {
  it.each([
    ["unlisted", "account", true],
    ["revoke_all", "pc", false],
    ["identity_reset", "pc", false],
  ] as const)("%s by %s: ends the account rows, then the members' rows, then writes the clear, and logs the sessions it closed", async (reason: "unlisted" | "revoke_all" | "identity_reset", by: string, keepsFormer: boolean) => {
    const { store, dir, log, ids, keys } = await world("service");
    const bindId = pcFile(dir).binding!.bind_id;
    expect(store.clearAccountBinding(reason, by)).toBe(true);
    expect(log).toEqual([
      "write account-devices.json",
      "closed L1",
      "closed L2",
      "closed LE",
      "closed LM",
      "write account-devices.json",
      "write devices.json",
      "listed changed",
      "closed M",
      "removed M by pc",
      "write account-sibling-strips.json",
      "write devices.json",
      "listed changed",
      "write account-pc.json",
      `log account.binding.cleared ${reason}`,
      "log account.sessions.closed 5",
    ]);
    const former = [
      { id: ids.L1, key: keys.L1.spki }, { id: ids.L2, key: keys.L2.spki }, { id: ids.LE, key: keys.LE.spki }, { id: ids.LM, key: keys.M.spki },
      { id: ids.K, key: keys.K.spki }, { id: ids.M, key: keys.M.spki },
    ];
    expect(pcFile(dir)).toMatchObject({ binding: null, clears: [{ bind_id: bindId, reason, by, admits: expect.any(Number), ...(keepsFormer ? { former } : {}) }] });
    if (!keepsFormer) expect(pcFile(dir).clears[0]!.former).toBeUndefined();
    expect<unknown>(store.accountClears()).toEqual(pcFile(dir).clears);
    expect(registry(dir).map(row => [row.label, row.account, row.linked_at])).toEqual([["P", undefined, undefined], ["K", undefined, undefined]]);
    expect(JSON.parse(readFileSync(join(dir, "account-sibling-strips.json"), "utf8"))).toEqual({ v: 1, strips: [
      { account: ACCOUNT, id: ids.K, relay_public_key: keys.K.spki, token_hash: registry(dir)[1]!.token_hash }] });
    expect(JSON.parse(readFileSync(join(dir, "account-devices.json"), "utf8"))).toMatchObject({ account: null, devices: [] });
    expect([store.account(), store.serviceBinding(), store.linkBinding(), store.isAccountRow(ids.L1), store.listAccountJoined(null), store.failsClosed]).toEqual([null, null, null, false, [], false]);
  });

  it("takes a row the account approved, and nothing else made a member, as a member: the kept one loses that mark, the added one goes", async () => {
    const { store, dir, log, ids, keys, approvedIn } = await world("service", { approved: true });
    expect([store.accountOnly(approvedIn.V.id), store.accountOnly(approvedIn.A.id)]).toEqual([false, true]);
    expect(store.clearAccountBinding("unlisted", "account")).toBe(true);
    expect(log).toEqual([
      "write account-devices.json", "closed L1", "closed L2", "closed LE", "closed LM", "write account-devices.json",
      "write devices.json", "listed changed", "closed M", "closed A", "removed M by pc", "removed A by pc",
      "write account-sibling-strips.json", "write devices.json", "listed changed",
      "write account-pc.json", "log account.binding.cleared unlisted", "log account.sessions.closed 6",
    ]);
    expect(pcFile(dir).clears[0]!.former).toEqual([
      { id: ids.L1, key: keys.L1.spki }, { id: ids.L2, key: keys.L2.spki }, { id: ids.LE, key: keys.LE.spki }, { id: ids.LM, key: keys.M.spki },
      { id: ids.K, key: keys.K.spki }, { id: ids.M, key: keys.M.spki }, { id: approvedIn.V.id, key: approvedIn.V.key }, { id: approvedIn.A.id, key: approvedIn.A.key },
    ]);
    const rows = registry(dir);
    expect(rows.map(row => [row.label, row.account, row.member_approved_in, row.linked_at])).toEqual([
      ["P", undefined, undefined, undefined], ["K", undefined, undefined, undefined], ["V", undefined, undefined, undefined]]);
    expect(JSON.parse(readFileSync(join(dir, "account-sibling-strips.json"), "utf8"))).toEqual({ v: 1, strips: [
      { account: ACCOUNT, id: ids.K, relay_public_key: keys.K.spki, token_hash: rows[1]!.token_hash },
      { account: ACCOUNT, id: approvedIn.V.id, relay_public_key: approvedIn.V.key, token_hash: rows[2]!.token_hash }] });
  });

  it("clears nothing and writes nothing for a PC in no account, or for one without account state and no account file", async () => {
    const { store, log } = await world("none");
    expect(store.clearAccountBinding("unlisted", "account")).toBe(false);
    expect(log).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "ovis-device-account-rows-bare-"));
    dirs.push(dir);
    expect(new DeviceStore(dir).clearAccountBinding("identity_reset", "pc")).toBe(false);
  });

  it("is written from the folder's own account file by a store made without account state", async () => {
    const { dir } = await world("service");
    const bindId = pcFile(dir).binding!.bind_id;
    expect(new DeviceStore(dir).clearAccountBinding("identity_reset", "pc")).toBe(true);
    expect(pcFile(dir)).toMatchObject({ binding: null, clears: [{ bind_id: bindId, reason: "identity_reset", by: "pc" }] });
  });

  it("fails closed when the account rows' write fails: their sessions close, nothing else is written, and a later clear writes nothing", async () => {
    const { store, dir, log, fail } = await world("service");
    fail.add("account-devices.json");
    expect(() => store.clearAccountBinding("unlisted", "account")).toThrow("planted write failure, account-devices.json");
    expect(log).toEqual(["fail account-devices.json", "closed L1", "closed L2", "closed LE", "closed LM", "log account.sessions.closed 4"]);
    expect(store.failsClosed).toBe(true);
    expect(store.accountError).toContain("This PC could not finish clearing its account");
    expect(pcFile(dir).binding?.account).toBe(ACCOUNT);
    expect(registry(dir).map(row => row.label)).toEqual(["P", "K", "M"]);
    fail.clear();
    log.splice(0);
    expect(store.clearAccountBinding("unlisted", "account")).toBe(false);
    expect(log).toEqual([]);
  });

  it("fails closed when the members' registry write fails: the account rows are gone, the members stay, and no clear is written", async () => {
    const { store, dir, log, fail } = await world("service");
    fail.add("devices.json");
    expect(() => store.clearAccountBinding("unlisted", "account")).toThrow("planted write failure, devices.json");
    expect(log).toEqual(["write account-devices.json", "closed L1", "closed L2", "closed LE", "closed LM", "write account-devices.json", "fail devices.json", "log account.sessions.closed 4"]);
    expect(store.failsClosed).toBe(true);
    expect(pcFile(dir).binding?.account).toBe(ACCOUNT);
    expect(registry(dir).map(row => row.label)).toEqual(["P", "K", "M"]);
  });

  it("fails closed when the clear itself cannot be written, after every row it ends is gone", async () => {
    const { store, dir, log, fail } = await world("service");
    fail.add(ADMISSION_FILE);
    expect(() => store.clearAccountBinding("unlisted", "account")).toThrow(`planted write failure, ${ADMISSION_FILE}`);
    expect(log).toEqual([
      "write account-devices.json", "closed L1", "closed L2", "closed LE", "closed LM", "write account-devices.json",
      "write devices.json", "listed changed", "closed M", "removed M by pc", "write account-sibling-strips.json", "write devices.json", "listed changed",
      `fail ${ADMISSION_FILE}`, "log account.sessions.closed 5",
    ]);
    expect(store.failsClosed).toBe(true);
    expect(store.accountError).toContain("This PC could not finish clearing its account");
    expect(pcFile(dir).binding?.account).toBe(ACCOUNT);
  });

  it("counts only the relay sessions that close while it runs", async () => {
    const { store, log } = await world("service");
    store.noteRelayRevoked();
    expect(store.clearAccountBinding("revoke_all", "pc")).toBe(true);
    expect(log.at(-1)).toBe("log account.sessions.closed 5");
    store.noteRelayRevoked();
    expect(log.at(-1)).toBe("log account.sessions.closed 5");
  });

  it("finishes a Revoke all left half way first, unless the clear is that Revoke all's own", async () => {
    const halfWay = async () => {
      for (const restore of restores.splice(0)) restore();
      const made = await world("service", { listed: false });
      made.fail.add("devices.json");
      expect(() => made.store.revokeAll()).toThrow("planted write failure, devices.json");
      expect(existsSync(join(made.dir, "revoke-all.json"))).toBe(true);
      made.fail.clear();
      made.log.splice(0);
      return made;
    };
    const own = await halfWay();
    expect(own.store.clearAccountBinding("revoke_all", "pc")).toBe(true);
    expect(own.log).not.toContain("write devices.json");
    expect(existsSync(join(own.dir, "revoke-all.json"))).toBe(true);
    expect(registry(own.dir).map(row => row.label)).toEqual(["P", "K", "M"]);
    expect(pcFile(own.dir).clears.map(clear => [clear.reason, clear.by])).toEqual([["revoke_all", "pc"]]);

    const other = await halfWay();
    expect(other.store.clearAccountBinding("unlisted", "account")).toBe(false);
    expect(other.log).toContain("write devices.json");
    expect(existsSync(join(other.dir, "revoke-all.json"))).toBe(false);
    expect(registry(other.dir)).toEqual([]);
    expect(pcFile(other.dir).clears.map(clear => [clear.reason, clear.by])).toEqual([["revoke_all", "pc"]]);
  });
});

describe("a move into another account", () => {
  it("rebinds in one write and marks the rows moving, then carries the account's rows as pairings and retires them from the account file", async () => {
    const { store, dir, log, ids } = await world("service");
    const bindId = pcFile(dir).binding!.bind_id;
    const at = "2026-12-01T00:00:00.000Z";
    expect(store.accountRowsMoving()).toBe(false);
    store.rebindAccount(bindId, { account: "acct_2", listing_id: "2".repeat(32), at });
    expect(log).toEqual(["write account-pc.json"]);
    expect(store.accountRowsMoving()).toBe(true);
    expect(store.standingAccountBinding()).toMatchObject({ account: "acct_2", listing_id: "2".repeat(32), service: true });
    expect(store.accountClears()).toEqual([{ bind_id: bindId, reason: "unlisted", by: "move", admits: expect.any(Number), moved: { from: ACCOUNT, into: "acct_2", at } }]);
    log.splice(0);
    store.settleMovedRows({ from: ACCOUNT, at });
    expect(log).toEqual(["write devices.json", "listed changed", "write account-devices.json"]);
    expect(store.accountRowsMoving()).toBe(false);
    const rows = registry(dir);
    expect(rows.map(row => [row.label, row.id, row.account, row.before_move])).toEqual([
      ["P", ids.P, undefined, undefined],
      ["K", ids.K, undefined, { account: ACCOUNT, at }],
      ["M", ids.M, undefined, { account: ACCOUNT, at }],
      ["L1", ids.L1, undefined, { account: ACCOUNT, at, listed: true, origin_day: "2026-11-01", last_signin_day: null }],
      ["L2", ids.L2, undefined, { account: ACCOUNT, at, listed: true, origin_day: "2026-11-01", last_signin_day: "2026-11-20" }],
    ]);
    expect(JSON.parse(readFileSync(join(dir, "account-devices.json"), "utf8"))).toMatchObject({ account: ACCOUNT, devices: [] });
  });

  it("carries the rows of the source that stands once the source is asked its account, and retires them from that source", async () => {
    const { store, dir, log, pc } = await world("service");
    const at = "2026-12-01T00:00:00.000Z";
    store.rebindAccount(pcFile(dir).binding!.bind_id, { account: "acct_2", listing_id: "2".repeat(32), at });
    const retired = deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, store, () => false);
    const removed: string[] = [];
    const replacement: AccountRowSource = { ...retired, rows: () => [], row: () => null, rowsByKey: () => [], standing: () => false,
      removeRows: ids => { removed.push(`replacement ${ids.length}`); } };
    store.attachAccountRows({ ...retired, account: () => { store.attachAccountRows(replacement); return retired.account(); },
      removeRows: (ids, reason) => { removed.push(`retired ${ids.length} ${reason}`); } });
    log.splice(0);
    store.settleMovedRows({ from: ACCOUNT, at });
    expect(registry(dir).map(row => [row.label, row.before_move?.listed])).toEqual([["P", undefined], ["K", undefined], ["M", undefined]]);
    expect(removed).toEqual([]);
    expect(log).toEqual(["write devices.json", "listed changed"]);
    expect(JSON.parse(readFileSync(join(dir, "account-devices.json"), "utf8")).devices).toHaveLength(4);
    expect(store.accountRowsMoving()).toBe(false);
  });

  it("refuses a move of a binding that no longer stands, writing nothing and marking nothing", async () => {
    const { store, log } = await world("service");
    expect(() => store.rebindAccount("f".repeat(32), { account: "acct_2", listing_id: "2".repeat(32), at: LISTED_AT })).toThrow("the binding to move no longer stands");
    expect([log, store.accountRowsMoving(), store.account()]).toEqual([[], false, ACCOUNT]);
  });
});

describe("the account's rows GET /api/devices lists", () => {
  it("lists the live rows no devices.json key holds, marks the caller's own, and shows keys only when asked", async () => {
    const { store, ids, keys } = await world("service");
    const entry = (name: "L1" | "L2", lastSeen: string | null, current = false): PairedDevice => ({ id: ids[name], label: name, role: "drive", created_at: LISTED_AT,
      last_seen_at: lastSeen, current, via_relay: true, through_account: true });
    expect(store.listAccountJoined(null)).toEqual([entry("L1", null), entry("L2", "2026-11-20T00:00:00.000Z")]);
    expect(store.listAccountJoined(ids.L2)).toEqual([entry("L1", null), entry("L2", "2026-11-20T00:00:00.000Z", true)]);
    expect(store.listAccountJoined(null, true).map(row => row.account_device_key)).toEqual([keys.L1.spki, keys.L2.spki]);
    const each = <T>(read: (id: string) => T) => Object.fromEntries([...Object.entries(ids), ["none", "ffffffffffffffff"] as const].map(([name, id]) => [name, read(id)]));
    expect(each(id => store.listsAccountRow(id))).toEqual({ P: false, K: false, M: false, L1: true, L2: true, LE: false, LM: false, none: false });
    expect(each(id => store.isAccountRow(id))).toEqual({ P: false, K: false, M: false, L1: true, L2: true, LE: true, LM: true, none: false });
    expect(each(id => store.accountOnly(id))).toEqual({ P: false, K: false, M: true, L1: true, L2: true, LE: true, LM: true, none: false });
  });

  it("lists none of another account's rows, and a recheck closes every one of their sessions", async () => {
    const { store, log, ids } = await world("service", { listedAccount: "acct_other" });
    expect([store.listAccountJoined(null), store.listsAccountRow(ids.L1), store.isAccountRow(ids.L1)]).toEqual([[], false, true]);
    store.recheckListedSessions();
    expect(log).toEqual(["closed L1", "closed L2", "closed LE", "closed LM", "listed changed"]);
  });

  it("lists none while the PC's account state cannot be trusted", async () => {
    const { store, fail, ids } = await world("service");
    fail.add("account-tombstones.json");
    expect(() => store.revoke(ids.P)).toThrow("planted write failure, account-tombstones.json");
    expect([store.listAccountJoined(null), store.listsAccountRow(ids.L1), store.accountPolicyActive()]).toEqual([[], false, true]);
  });

  it("lists none on a PC in no account, even from a source that names no account either", async () => {
    const { store, ids, dir, pc } = await world("none");
    expect([store.listAccountJoined(null), store.listsAccountRow(ids.L1), store.isAccountRow(ids.L1)]).toEqual([[], false, true]);
    const source = deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, store, () => false);
    store.attachAccountRows({ ...source, account: () => null });
    expect([store.account(), store.listAccountJoined(null), store.listsAccountRow(ids.L1), store.isAccountRow(ids.L1)]).toEqual([null, [], false, true]);
  });

  it("closes a row's sessions once: its listeners are told and forgotten", async () => {
    const { store, log, ids } = await world("service");
    store.closeAccountSessions(ids.L1);
    store.closeAccountSessions(ids.L1);
    store.closeAccountSessions(ids.P);
    expect(log).toEqual(["closed L1", "closed P"]);
  });
});

describe("a key this PC knew as the account's when it left", () => {
  it("is proved only after an unlisting, by a former row's own key, for its id either way, and never once revoked here", async () => {
    const { store, ids, keys } = await world("service");
    expect(await store.provedFormerAccountKey(ids.L1, await proof(keys.L1))).toBe(false);
    expect(store.clearAccountBinding("unlisted", "account")).toBe(true);
    expect(await store.provedFormerAccountKey(ids.L1, await proof(keys.L1))).toBe(true);
    expect(await store.provedFormerAccountKey(ids.K, await proof(keys.K))).toBe(true);
    expect(await store.provedFormerAccountKey(accountDeviceId(SERVER, keys.K.spki), await proof(keys.K))).toBe(true);
    expect(await store.provedFormerAccountKey(ids.L1, await proof(keys.L2))).toBe(false);
    expect(await store.provedFormerAccountKey(ids.P, await proof(keys.P))).toBe(false);
    expect(await store.provedFormerAccountKey(ids.L1, await proof(keys.L1, crypto.getRandomValues(new Uint8Array(31))))).toBe(false);
    expect(await store.provedFormerAccountKey(ids.L1, { ...await proof(keys.L1), signature: "A".repeat(86) })).toBe(false);
    expect(store.revoke(ids.K)).toBe(true);
    expect(await store.provedFormerAccountKey(ids.K, await proof(keys.K))).toBe(false);
  });

  it("is never proved after a clear for another reason", async () => {
    const { store, ids, keys } = await world("service");
    expect(store.clearAccountBinding("revoke_all", "pc")).toBe(true);
    expect(await store.provedFormerAccountKey(ids.L1, await proof(keys.L1))).toBe(false);
  });
});
