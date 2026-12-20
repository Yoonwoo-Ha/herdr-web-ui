/**
 * Pins of how a device or key loses its access, on a real store over a temp dir: what a drop writes and in which order
 * sessions close and removals are told, an account's signed removal of a key (who may sign it, the tombstone it leaves,
 * the listeners told and with which cause), a list that names keys as removed, the rows that wait to link and go, and
 * that a write that fails leaves the PC closed (P8, P13, S19, T8).
 */
import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accountDeviceId } from "../../../../packages/crypto/account-records.ts";
import type { DeviceRemovedEvent } from "../../../../packages/protocol/protocol.ts";
import { accountRowsFor } from "../../account/account-row-source.ts";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { TestClock } from "../../relay/test-helpers.ts";
import type { StoredDevice } from "./device-registry.ts";
import { CODE_TTL_MS, DeviceStore, PAIRING_LINK_MS, PAIRING_USES } from "./devices.ts";
import { TailnetNodes } from "./tailnet-nodes.ts";
import { useDeviceFiles, publicKey as key, registryFile } from "./device-store.fixture.ts";

const SERVER = "0123456789abcdef0123456789abcdef";
const ACCOUNT = "acct_1";
const LISTED_AT = "2026-11-01T00:00:00.000Z";
const RECORD = "a".repeat(32);

const { folder, recordWrites, quiet } = useDeviceFiles("ovis-device-removals-");

const tombstoneFile = (dir: string, name = "account-tombstones.json") =>
  existsSync(join(dir, name)) ? (JSON.parse(readFileSync(join(dir, name), "utf8")) as { tombstones: { key: string; account: string; record_id: string; records?: { signer: string }[] }[] }).tombstones : null;

interface Watch { log: string[]; fail: Set<string>; events: DeviceRemovedEvent[] }

/**
 * Hears what a removal tells, by name: every row's sessions (and whether it was a row that waited to link), each
 * removal with its signer, its key and what devices.json holds as it is told, each key a deny takes with its cause, a
 * code's end and a listed change; then every write. The log starts empty.
 */
function watch(store: DeviceStore, dir: string, names: Map<string, string>, ids: readonly string[]): Watch {
  const log: string[] = [];
  const events: DeviceRemovedEvent[] = [];
  const name = (value: string | undefined) => value === undefined ? "-" : names.get(value) ?? value;
  for (const id of ids) store.onRevoke(id, waiting => log.push(`closed ${name(id)}${waiting ? " (waiting)" : ""}`));
  store.onRemoved((event, removedKey) => {
    events.push(event);
    const by = event.by === undefined ? "none" : typeof event.by === "object" ? event.by.label : event.by;
    log.push(`removed ${name(event.device_id)} by ${by} key ${name(removedKey)} disk ${registryFile(dir).devices.map(row => name(row.id)).join(",") || "none"}`);
  });
  store.onKeyRemoved((removed, cause) => log.push(`key ${name(removed)} removed (${cause})`));
  store.onPairingEnded(() => log.push("code ended"));
  store.onListedChange(() => log.push("listed changed"));
  log.splice(0);
  const fail = new Set<string>();
  recordWrites({ log, fail });
  return { log, fail, events };
}

type Name = "P" | "K" | "M" | "Q" | "B" | "L1" | "LM";

interface AccountWorld extends Watch {
  dir: string; store: DeviceStore; pc: PcAccountState; ids: Record<Name, string>; keys: Record<"P" | "K" | "M" | "Q" | "B" | "L1", string>; names: Map<string, string>;
}

/**
 * A PC in ACCOUNT by a device's link, with the account release flag on: P, a pairing of this PC made first; K, the
 * member whose link bound the PC (a pairing of this PC too); M, a member K added, whose credential came from the
 * tailnet node nodeM; Q, a pairing of this PC made last; and B, a row carried from acct_old by a move. The account's
 * rows: L1, and LM of M's key. M holds a code started through the relay.
 */
async function accountWorld(rowFields: Partial<Record<"P" | "K" | "M" | "Q" | "B", Partial<StoredDevice>>> = {}): Promise<AccountWorld> {
  const dir = folder();
  const pc = PcAccountState.open(dir);
  pc.migrate(ACCOUNT, true);
  const keys = { P: await key(), K: await key(), M: await key(), Q: await key(), B: await key(), L1: await key() };
  const ids: Record<Name, string> = {
    P: "a0a0a0a0a0a0a0a0", K: "b0b0b0b0b0b0b0b0", M: "c0c0c0c0c0c0c0c0", Q: "d0d0d0d0d0d0d0d0", B: "e0e0e0e0e0e0e0e0",
    L1: accountDeviceId(SERVER, keys.L1), LM: accountDeviceId(SERVER, keys.M),
  };
  const made = (day: number) => new Date(Date.UTC(2026, 9, day)).toISOString();
  const row = (name: "P" | "K" | "M" | "Q" | "B", day: number, fields: Partial<StoredDevice>): StoredDevice => ({ id: ids[name], label: name, role: "drive",
    token_hash: randomBytes(32).toString("hex"), relay_public_key: keys[name], created_at: made(day), last_seen_at: null, ...fields, ...rowFields[name] });
  const devices = [
    row("P", 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
    row("K", 2, { account: ACCOUNT, linked_at: made(2), origin: pc.admit("remote", "code", null, Date.parse(made(2))) }),
    row("M", 3, { account: ACCOUNT, added_by: ids.K, tailnet_nodes: ["nodeM"], origin: pc.admit("remote", "member", keys.K, Date.parse(made(3))) }),
    row("Q", 4, { origin: pc.admit("pc", "code", null, Date.parse(made(4))) }),
    row("B", 5, { before_move: { account: "acct_old", at: made(5) }, origin: pc.admit("pc", "code", null, Date.parse(made(5))) }),
  ];
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: made(1), devices }), { mode: 0o600 });
  const listedRow = (name: "L1" | "LM", no: number) => ({
    id: ids[name], key: name === "LM" ? keys.M : keys.L1, no, label: name,
    origin: { from: "remote", how: "list", by: null, admit_no: no, at: LISTED_AT }, confirmed_at: LISTED_AT, last_signin_day: null, state: "live", hold_until: null,
  });
  writeFileSync(join(dir, "account-devices.json"), JSON.stringify({ v: 1, account: ACCOUNT, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1,
    devices: [listedRow("L1", 1), listedRow("LM", 2)] }), { mode: 0o600 });
  const store = new DeviceStore(dir, null, null, { pc, joinedRows: rows => deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, rows, () => false) });
  store.useClock(new TestClock());
  store.attachTailnetNodes(new TailnetNodes(dir));
  store.startPairing(Date.now(), { remote: true, startedBy: ids.M, memberRequired: false });
  const names = new Map<string, string>([...Object.entries(ids).map(([name, id]) => [id, name] as [string, string]), ...Object.entries(keys).map(([name, k]) => [k, `${name}key`] as [string, string])]);
  return { dir, store, pc, ids, keys, names, ...watch(store, dir, names, Object.values(ids)) };
}

describe("an account's signed removal of a key, with the release flag on", () => {
  it("reads the list again after asking its account: a list attached by that call is the one whose rows go, and the deny is written", async () => {
    const w = await accountWorld();
    const listedRow = (id: string, rowKey: string, no: number) => ({ id, key: rowKey, no, label: id.slice(0, 4),
      origin: { from: "remote", how: "list", by: null, admit_no: no, at: LISTED_AT }, confirmed_at: LISTED_AT, last_signin_day: null, state: "live", hold_until: null });
    const oldDir = folder();
    writeFileSync(join(oldDir, "account-devices.json"), JSON.stringify({ v: 1, account: ACCOUNT, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1,
      devices: [listedRow(w.ids.L1, w.keys.L1, 1)] }), { mode: 0o600 });
    const lp = accountDeviceId(SERVER, w.keys.P);
    writeFileSync(join(w.dir, "account-devices.json"), JSON.stringify({ v: 1, account: ACCOUNT, server_id: SERVER, snapshot: "2".padStart(32, "0"), version: 2,
      devices: [listedRow(w.ids.L1, w.keys.L1, 1), listedRow(lp, w.keys.P, 3)] }), { mode: 0o600 });
    const old = deviceStoreRows({ stateDir: oldDir, pc: w.pc, serverId: () => SERVER }, w.store, () => false);
    // a list made elsewhere, which does not leave out a key devices.json here holds as this PC's own source does
    const fresh = accountRowsFor(w.dir, () => SERVER, { closeSessions: id => w.store.closeAccountSessions(id), heldByDevicesJson: () => false,
      admits: () => true, now: Date.now, admitOrigin: at => w.pc.admit("remote", "list", null, at) });
    let swap = true;
    w.store.attachAccountRows(new Proxy(old, { get(target, prop) {
      if (prop === "account") return () => { if (swap) { swap = false; w.store.attachAccountRows(fresh); } return target.account(); };
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    } }));
    w.log.splice(0);
    // P here is a pairing made after the removal was signed: only the attached list's row of its key can go
    expect(w.store.removeAccountKey(w.keys.P, ACCOUNT, { id: RECORD, issuedAt: "2026-09-01T00:00:00.000Z" })).toBe(true);
    expect(w.log.slice(0, 3)).toEqual(["write account-tombstones.pending.json", "write account-pc.json", "key Pkey removed (remove)"]);
    expect(w.log).toContain("write account-devices.json");
    const listed = (JSON.parse(readFileSync(join(w.dir, "account-devices.json"), "utf8")) as { devices: { id: string }[] }).devices.map(row => row.id);
    expect([listed.includes(lp), listed.includes(w.ids.L1)]).toEqual([false, true]);
    expect(w.store.sessionRow(w.ids.P)).not.toBeNull();
  });

  it("closes the sessions of the key's listed rows on a failed deny even when a key listener detached the list", async () => {
    const w = await accountWorld();
    w.store.onKeyRemoved(() => w.store.attachAccountRows(null));
    w.fail.add("account-tombstones.pending.json");
    expect(() => w.store.removeAccountKey(w.keys.L1, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toThrow("planted write failure, account-tombstones.pending.json");
    expect(w.log).toEqual([
      "fail account-tombstones.pending.json",
      "key L1key removed (remove)",
      "listed changed",
      "closed L1",
    ]);
    expect(w.store.failsClosed).toBe(true);
  });

  it("writes the deny first, takes the key, keeps the node out, closes the rows and their listed rows, writes the registry, then tells the removal", async () => {
    const w = await accountWorld();
    expect(w.store.removeAccountKey(w.keys.M, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString(), by: { device_id: w.ids.K, label: "K" } })).toBe(true);
    expect(w.log).toEqual([
      "write account-tombstones.pending.json",
      "write account-pc.json",
      "key Mkey removed (remove)",
      "write tailnet-nodes.json",
      "code ended",
      "write account-devices.json",
      "closed LM",
      "closed M",
      "write devices.json",
      "listed changed",
      "removed M by K key Mkey disk P,K,Q,B",
    ]);
    expect(w.events[0]).toMatchObject({ type: "device-removed", device_id: w.ids.M, label: "M", by: { device_id: w.ids.K, label: "K" } });
    expect(w.events[0]!.event_id).toMatch(/^[0-9a-f]{16}$/);
    expect(existsSync(join(w.dir, "account-tombstones.pending.json"))).toBe(false);
    expect([w.store.failsClosed, w.store.sessionRow(w.ids.M), w.store.sessionRow(w.ids.LM), w.store.activePairing()]).toEqual([false, null, null, null]);
    expect(w.store.sessionRow(w.ids.K)).not.toBeNull();
  });

  it("tells a removal with no signer without one, and keeps a pending file's own entries", async () => {
    const w = await accountWorld();
    const other = await key();
    writeFileSync(join(w.dir, "account-tombstones.pending.json"), JSON.stringify({ v: 1, tombstones: [{ key: other, account: ACCOUNT, record_id: "b".repeat(32), removed_at: LISTED_AT }] }), { mode: 0o600 });
    expect(w.store.removeAccountKey(w.keys.Q, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toBe(true);
    expect(w.log).toEqual([
      "write account-tombstones.pending.json",
      "write account-pc.json",
      "key Qkey removed (remove)",
      "closed Q",
      "write devices.json",
      "listed changed",
      "removed Q by none key Qkey disk P,K,M,B",
      "write account-tombstones.pending.json",
    ]);
    expect("by" in w.events[0]!).toBe(false);
    expect(tombstoneFile(w.dir, "account-tombstones.pending.json")!.map(t => t.key)).toEqual([other]);
  });

  it("leaves a pairing made on this PC after the removal was signed, and writes nothing", async () => {
    const w = await accountWorld();
    expect(w.store.removeAccountKey(w.keys.P, ACCOUNT, { id: RECORD, issuedAt: "2026-09-01T00:00:00.000Z" })).toBe(false);
    expect(w.log).toEqual([]);
    expect(w.store.sessionRow(w.ids.P)).not.toBeNull();
  });

  it("takes a listed row of the key alone when no row here holds it", async () => {
    const w = await accountWorld();
    expect(w.store.removeAccountKey(w.keys.L1, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toBe(true);
    expect(w.log).toEqual([
      "write account-tombstones.pending.json",
      "write account-pc.json",
      "key L1key removed (remove)",
      "write account-devices.json",
      "closed L1",
      "write devices.json",
      "listed changed",
    ]);
    expect(w.store.sessionRow(w.ids.L1)).toBeNull();
  });

  it("refuses to read a pending file it cannot parse, and writes nothing", async () => {
    const w = await accountWorld();
    writeFileSync(join(w.dir, "account-tombstones.pending.json"), "{", { mode: 0o600 });
    expect(() => w.store.removeAccountKey(w.keys.M, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toThrow("Cannot read pending device removals");
    expect(w.log).toEqual([]);
  });

  it("fails closed when the deny cannot be written: the rows and their listed rows close, nothing else is written, and the call throws", async () => {
    const w = await accountWorld();
    w.fail.add("account-tombstones.pending.json");
    expect(() => w.store.removeAccountKey(w.keys.M, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toThrow("planted write failure, account-tombstones.pending.json");
    expect(w.log).toEqual([
      "fail account-tombstones.pending.json",
      "key Mkey removed (remove)",
      "closed L1",
      "closed LM",
      "listed changed",
      "closed M",
    ]);
    expect(registryFile(w.dir).devices.map(row => w.names.get(row.id))).toEqual(["P", "K", "M", "Q", "B"]);
    expect(w.store.failsClosed).toBe(true);
    expect(w.store.sessionRow(w.ids.K)).toBeNull();
  });

  it("fails closed when the registry write fails after the deny: the rows close, nothing is told, and the deny stays pending on disk", async () => {
    const w = await accountWorld();
    w.fail.add("devices.json");
    expect(() => w.store.removeAccountKey(w.keys.M, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toThrow("planted write failure, devices.json");
    expect(w.log).toEqual([
      "write account-tombstones.pending.json",
      "write account-pc.json",
      "key Mkey removed (remove)",
      "write tailnet-nodes.json",
      "code ended",
      "write account-devices.json",
      "closed LM",
      "closed M",
      "fail devices.json",
    ]);
    expect(tombstoneFile(w.dir, "account-tombstones.pending.json")!.map(t => [w.names.get(t.key), t.record_id])).toEqual([["Mkey", RECORD]]);
    expect(w.store.failsClosed).toBe(true);
  });

  it("goes on when the dropped row's node cannot be kept out, and says so", async () => {
    const w = await accountWorld();
    const errors = quiet("error");
    w.fail.add("tailnet-nodes.json");
    expect(w.store.removeAccountKey(w.keys.M, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toBe(true);
    expect(w.log.slice(0, 5)).toEqual([
      "write account-tombstones.pending.json",
      "write account-pc.json",
      "key Mkey removed (remove)",
      "fail tailnet-nodes.json",
      "code ended",
    ]);
    expect(w.log.at(-1)).toBe("removed M by none key Mkey disk P,K,Q,B");
    expect(errors.some(line => line.includes("the Tailscale devices of a dropped row could not be kept out") && line.includes("planted write failure"))).toBe(true);
  });
});

describe("who may sign a removal", () => {
  it("lets a key remove itself, a member remove its account's rows, an older member remove a later pairing, and refuses the rest", async () => {
    const w = await accountWorld();
    const unknown = await key();
    expect([
      w.store.removeRefusal(w.keys.P, w.keys.P, ACCOUNT),
      w.store.removeRefusal(w.keys.K, w.keys.M, ACCOUNT),
      w.store.removeRefusal(w.keys.K, w.keys.L1, ACCOUNT),
      w.store.removeRefusal(w.keys.K, w.keys.Q, ACCOUNT),
      w.store.removeRefusal(w.keys.K, w.keys.P, ACCOUNT),
      w.store.removeRefusal(w.keys.P, w.keys.M, ACCOUNT),
      w.store.removeRefusal(w.keys.L1, w.keys.M, ACCOUNT),
      w.store.removeRefusal(w.keys.K, unknown, ACCOUNT),
      w.store.removeRefusal(w.keys.K, w.keys.M, "acct_other"),
    ]).toEqual([null, null, null, null, "older_device", "record_invalid", "record_invalid", "record_invalid", "record_invalid"]);
    expect(w.log).toEqual([]);
  });

  it("counts a member that only watches as no signer", async () => {
    const w = await accountWorld({ M: { role: "watch" } });
    expect([w.store.removeRefusal(w.keys.M, w.keys.Q, ACCOUNT), w.store.removeRefusal(w.keys.K, w.keys.Q, ACCOUNT)]).toEqual(["record_invalid", null]);
  });

  it("names a row carried from the account it left as that account's signer, and no other", async () => {
    const w = await accountWorld();
    expect(w.store.beforeMoveSigner(w.keys.B, "acct_old")).toEqual({ id: w.ids.B, label: "B", role: "drive" });
    expect(w.store.beforeMoveSigner(w.keys.B, ACCOUNT)).toBeNull();
    expect(w.store.beforeMoveSigner(w.keys.K, ACCOUNT)).toBeNull();
  });
});

describe("a list that names keys as removed", () => {
  it("drops the rows of those keys but a pairing made over a later removal, keeps their nodes out, closes them, then remembers the list", async () => {
    const w = await accountWorld({ K: { paired_over: [`${ACCOUNT}:7`] } });
    w.store.dropListedRemoved({ account: ACCOUNT, snapshot: "2".padStart(32, "0"), version: 2, devices: [], removed: [{ key: w.keys.M, no: 5 }, { key: w.keys.K, no: 5 }, { key: w.keys.L1, no: 6 }] });
    expect(w.log).toEqual([
      "write tailnet-nodes.json",
      "code ended",
      "write account-devices.json",
      "closed L1",
      "closed LM",
      "closed M",
      "write devices.json",
      "listed changed",
      "removed M by pc key Mkey disk P,K,Q,B",
      "write account-devices.json",
    ]);
    expect(w.store.sessionRow(w.ids.K)).not.toBeNull();
  });

  it("drops a pairing made over an earlier removal than the list names", async () => {
    const w = await accountWorld({ K: { paired_over: [`${ACCOUNT}:4`] } });
    w.store.dropListedRemoved({ account: ACCOUNT, snapshot: "2".padStart(32, "0"), version: 2, devices: [], removed: [{ key: w.keys.K, no: 5 }] });
    expect(w.log.filter(line => line.startsWith("removed") || line.startsWith("closed"))).toEqual(["closed K", "removed K by pc key Kkey disk P,M,Q,B"]);
  });

  it("keeps a pairing made over the very removal the list names", async () => {
    const w = await accountWorld({ K: { paired_over: [`${ACCOUNT}:5`] } });
    w.store.dropListedRemoved({ account: ACCOUNT, snapshot: "2".padStart(32, "0"), version: 2, devices: [], removed: [{ key: w.keys.K, no: 5 }] });
    expect(w.log.filter(line => line.startsWith("removed") || line.startsWith("closed"))).toEqual([]);
    expect(w.store.sessionRow(w.ids.K)).not.toBeNull();
  });

  it("does nothing for another account's list or one that removes nothing", async () => {
    const w = await accountWorld();
    w.store.dropListedRemoved({ account: "acct_other", snapshot: "2".padStart(32, "0"), version: 2, devices: [], removed: [{ key: w.keys.M, no: 5 }] });
    w.store.dropListedRemoved({ account: ACCOUNT, snapshot: "2".padStart(32, "0"), version: 2, devices: [], removed: [] });
    expect(w.log).toEqual([]);
  });
});

interface PlainWorld extends Watch { dir: string; store: DeviceStore; clock: TestClock; ids: Record<string, string>; keys: Record<string, string>; names: Map<string, string> }

/**
 * A PC with the release flag off over `rows` (a row with no key is a cookie row), devices.json's gate as `gate`, on a
 * store clock moved by hand, a tailnet node kept per keyed row.
 */
async function plainWorld(rows: readonly { name: string; keyOf?: string; addedBy?: string; day: number }[], gate: string | null = "2026-10-01T00:00:00.000Z"): Promise<PlainWorld> {
  const dir = folder();
  const keys: Record<string, string> = {};
  for (const row of rows) if (row.keyOf !== undefined) keys[row.keyOf] ??= await key();
  const ids = Object.fromEntries(rows.map((row, index) => [row.name, `${index + 1}`.repeat(16)]));
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: gate, devices: rows.map(row => ({
    id: ids[row.name], label: row.name, role: "drive", token_hash: randomBytes(32).toString("hex"),
    ...(row.keyOf === undefined ? {} : { relay_public_key: keys[row.keyOf], tailnet_nodes: [`node${row.name}`] }), ...(row.addedBy === undefined ? {} : { added_by: ids[row.addedBy] }),
    created_at: new Date(Date.UTC(2026, 9, row.day)).toISOString(), last_seen_at: null,
  })) }), { mode: 0o600 });
  const store = new DeviceStore(dir);
  const clock = new TestClock();
  store.useClock(clock);
  store.attachTailnetNodes(new TailnetNodes(dir));
  const names = new Map<string, string>([...Object.entries(ids).map(([name, id]) => [id, name] as [string, string]), ...Object.entries(keys).map(([name, k]) => [k, name] as [string, string])]);
  return { dir, store, clock, ids, keys, names, ...watch(store, dir, names, Object.values(ids)) };
}

describe("a drop, with the release flag off", () => {
  it("drops a cookie row: the registry first, then its code, its sessions, and its removal told", async () => {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 1 }, { name: "C", day: 2 }]);
    w.store.startPairing(Date.now(), { remote: false, startedBy: null, memberRequired: false, by: w.ids.C! });
    w.log.splice(0);
    expect(w.store.revoke(w.ids.C!)).toBe(true);
    expect(w.log).toEqual([
      "write devices.json",
      "code ended",
      "closed C",
      "removed C by pc key - disk A",
    ]);
  });

  it("drops a keyed row after its tombstone, and keeps the gate's time when the last row goes from a registry that had none", async () => {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 3 }], null);
    expect(w.store.revoke(w.ids.A!)).toBe(true);
    expect(w.log).toEqual([
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "write devices.json",
      "closed A",
      "removed A by pc key KA disk none",
    ]);
    expect(registryFile(w.dir)).toEqual({ gate_closed_at: "2026-10-03T00:00:00.000Z", devices: [] });
    expect(w.store.gated).toBe(true);
  });

  it("tells every key listener even when one throws, and stops telling one that unsubscribed", async () => {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 1 }, { name: "B", keyOf: "KB", day: 2 }]);
    const warnings = quiet("warn");
    const heard: string[] = [];
    const stop = w.store.onKeyRemoved(() => heard.push("stopped listener"));
    w.store.onKeyRemoved(() => { throw new Error("planted listener failure"); });
    w.store.onKeyRemoved(removedKey => heard.push(`after the throw: ${w.names.get(removedKey)}`));
    const stopRemoved = w.store.onRemoved(() => heard.push("stopped removal listener"));
    w.store.revoke(w.ids.A!);
    stop();
    stopRemoved();
    w.store.revoke(w.ids.B!);
    expect(heard).toEqual(["stopped listener", "after the throw: KA", "stopped removal listener", "after the throw: KB"]);
    expect(w.log.filter(line => line.startsWith("key"))).toEqual(["key KA removed (revoke)", "key KB removed (revoke)"]);
    expect(warnings.filter(line => line.includes("a key removal listener failed: planted listener failure"))).toHaveLength(2);
  });
});

describe("an account's signed removal of a key, with the release flag off", () => {
  it("writes the tombstone first, takes the key, then revokes every row of it", async () => {
    const w = await plainWorld([{ name: "A1", keyOf: "KA", day: 1 }, { name: "A2", keyOf: "KA", day: 2 }, { name: "B", keyOf: "KB", day: 3 }]);
    expect(w.store.removedByAccount(w.keys.KA!)).toBe(false);
    expect(w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString(), by: { device_id: w.ids.B!, label: "B" } })).toBe(true);
    expect(w.log).toEqual([
      "write account-tombstones.json",
      "key KA removed (remove)",
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "write devices.json",
      "closed A1",
      "closed A2",
      "removed A1 by B key KA disk B",
      "removed A2 by B key KA disk B",
    ]);
    expect(tombstoneFile(w.dir)!.map(t => [w.names.get(t.key), t.account, t.record_id])).toEqual([["KA", ACCOUNT, RECORD], ["KA", "", "local"]]);
    expect(w.store.removedByAccount(w.keys.KA!)).toBe(true);
  });

  it("leaves a pairing made on this PC after the removal was signed and drops only the key's other rows, writing no tombstone", async () => {
    const w = await plainWorld([{ name: "A1", keyOf: "KA", addedBy: "B", day: 1 }, { name: "A2", keyOf: "KA", day: 20 }, { name: "B", keyOf: "KB", day: 3 }]);
    expect(w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: RECORD, issuedAt: "2026-10-10T00:00:00.000Z" })).toBe(true);
    expect(w.log).toEqual([
      "write tailnet-nodes.json",
      "write devices.json",
      "closed A1",
      "removed A1 by none key KA disk A2,B",
    ]);
    expect([tombstoneFile(w.dir), w.store.isTombstoned(w.keys.KA!)]).toEqual([null, false]);
  });

  it("drops nothing when the node of a row it would drop cannot be kept out", async () => {
    const w = await plainWorld([{ name: "A1", keyOf: "KA", addedBy: "B", day: 1 }, { name: "A2", keyOf: "KA", day: 20 }, { name: "B", keyOf: "KB", day: 3 }]);
    w.fail.add("tailnet-nodes.json");
    expect(() => w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: RECORD, issuedAt: "2026-10-10T00:00:00.000Z" })).toThrow("planted write failure, tailnet-nodes.json");
    expect(w.log).toEqual(["fail tailnet-nodes.json"]);
    expect(registryFile(w.dir).devices).toHaveLength(3);
  });

  it("turns this PC's own revoke of a key into the account's removal, and keeps a second signer's record beside the first", async () => {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 1 }, { name: "B", keyOf: "KB", day: 2 }]);
    w.store.revoke(w.ids.A!);
    expect([w.store.isTombstoned(w.keys.KA!), w.store.removedByAccount(w.keys.KA!)]).toEqual([true, false]);
    w.log.splice(0);
    const signed = (signer: string) => ({ signer }) as never;
    expect(w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString(), signed: signed("s1") })).toBe(false);
    expect(w.log).toEqual(["write account-tombstones.json", "key KA removed (remove)"]);
    expect(tombstoneFile(w.dir)!.map(t => [t.record_id, t.records?.map(r => r.signer)])).toEqual([[RECORD, ["s1"]]]);
    expect(w.store.removedByAccount(w.keys.KA!)).toBe(true);
    w.log.splice(0);
    w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: "c".repeat(32), issuedAt: new Date().toISOString(), signed: signed("s2") });
    w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: "d".repeat(32), issuedAt: new Date().toISOString(), signed: signed("s1") });
    w.store.removeAccountKey(w.keys.KA!, "acct_other", { id: "e".repeat(32), issuedAt: new Date().toISOString(), signed: signed("s3") });
    expect(w.log).toEqual(["write account-tombstones.json", "key KA removed (remove)", "key KA removed (remove)", "key KA removed (remove)"]);
    expect(tombstoneFile(w.dir)!.map(t => [t.record_id, t.account, t.records?.map(r => r.signer)])).toEqual([[RECORD, ACCOUNT, ["s1", "s2"]]]);
  });

  it("keeps at most eight signers' records on one tombstone", async () => {
    const w = await plainWorld([{ name: "B", keyOf: "KB", day: 2 }]);
    const removed = await key();
    for (let n = 0; n < 10; n++) w.store.removeAccountKey(removed, ACCOUNT, { id: `${n}`.repeat(32), issuedAt: new Date().toISOString(), signed: ({ signer: `s${n}` }) as never });
    expect(tombstoneFile(w.dir)![0]!.records!.map(r => r.signer)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  });

  it("removes nothing when the tombstone cannot be written, and throws", async () => {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 1 }]);
    w.fail.add("account-tombstones.json");
    expect(() => w.store.removeAccountKey(w.keys.KA!, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toThrow("planted write failure, account-tombstones.json");
    expect(w.log).toEqual(["fail account-tombstones.json"]);
    expect([registryFile(w.dir).devices.length, w.store.isTombstoned(w.keys.KA!), w.store.sessionRow(w.ids.A!) !== null]).toEqual([1, false, true]);
  });
});

describe("the rows that wait to link", () => {
  async function waitingWorld() {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 1 }]);
    const code = w.store.startAccountPairing("acct_x", null, Date.now()).code;
    const codeId = w.store.pairingId()!;
    const waiting: { id: string; key: string }[] = [];
    for (let n = 0; n < 3; n++) {
      const k = await key();
      const paired = w.store.pairRelay(code, `W${n}`, k)!;
      waiting.push({ id: paired.device.id, key: k });
      w.names.set(paired.device.id, `W${n}`);
      w.names.set(k, `W${n}key`);
      w.store.onRevoke(paired.device.id, was => w.log.push(`closed W${n}${was ? " (waiting)" : ""}`));
    }
    w.log.splice(0);
    return { ...w, code, codeId, waiting };
  }

  it("goes with its key's removal, its sessions told it waited, before anything is written for the rows", async () => {
    const w = await waitingWorld();
    expect(w.store.removeAccountKey(w.waiting[1]!.key, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() })).toBe(true);
    expect(w.log).toEqual(["write account-tombstones.json", "key W1key removed (remove)", "closed W1 (waiting)"]);
    expect(w.store.sessionRow(w.waiting[1]!.id)).toBeNull();
    expect(w.store.sessionRow(w.waiting[0]!.id)?.provisional).toBe(true);
    expect(w.store.accountPairingState(w.codeId)).toMatchObject({ state: "live" });
  });

  it("is turned away and timed out with why, in the code's history, and the code ends as the last one goes with no use left", async () => {
    const w = await waitingWorld();
    w.store.turnAway(w.waiting[0]!.id, "account_mismatch", "acct_z");
    for (let n = 0; n <= 5; n++) w.store.linkArrived(w.waiting[1]!.id);
    for (let n = 3; n < PAIRING_USES; n++) {
      const k = await key();
      w.store.pairRelay(w.code, `W${n}`, k);
    }
    w.log.splice(0);
    w.clock.advance(PAIRING_LINK_MS);
    expect(w.log).toEqual(["closed W2 (waiting)", "code ended"]);
    const state = w.store.accountPairingState(w.codeId) as { state: string; ended?: { why: string }; turned_away?: unknown[] };
    expect(state).toMatchObject({ state: "ended", ended: { why: "overused" } });
    expect(JSON.stringify(state)).toContain("account_mismatch");
    expect(JSON.stringify(state)).toContain("acct_z");
    expect(JSON.stringify(state)).toContain("link_refused");
    expect(JSON.stringify(state)).toContain("link_timeout");
  });

  it("ends the code as expired when the last row goes past the code's ten minutes", async () => {
    const w = await plainWorld([{ name: "A", keyOf: "KA", day: 1 }]);
    const now = Date.now();
    const code = w.store.startAccountPairing("acct_x", null, now).code;
    const codeId = w.store.pairingId()!;
    w.clock.advance(CODE_TTL_MS - 1_000);
    const paired = w.store.pairRelay(code, "Late", await key(), now)!;
    w.store.onRevoke(paired.device.id, was => w.log.push(`closed Late${was ? " (waiting)" : ""}`));
    w.log.splice(0);
    w.clock.advance(PAIRING_LINK_MS);
    expect(w.log).toEqual(["closed Late (waiting)", "code ended"]);
    expect(w.store.accountPairingState(codeId)).toMatchObject({ state: "ended", ended: { why: "expired" } });
  });

  it("ends a key's reservation of a code as the key is removed", async () => {
    const dir = folder();
    const pc = PcAccountState.open(dir);
    const store = new DeviceStore(dir, null, null, { pc, joinedRows: devices => deviceStoreRows({ stateDir: dir, pc, serverId: () => null }, devices, () => false) });
    store.useClock(new TestClock());
    const reserved = await key();
    const code = store.startPairing(Date.now()).code;
    const redeemed = store.redeemCode(code, "code", reserved);
    expect(redeemed.ok).toBe(true);
    store.removeAccountKey(reserved, ACCOUNT, { id: RECORD, issuedAt: new Date().toISOString() });
    expect(store.admitConfirmed({ codeId: (redeemed as { codeId: string }).codeId, key: reserved, label: "Phone", source: "screen" })).toBeNull();
  });
});
