/**
 * Pins of what a DeviceStore does as it opens a state dir, on a real store over a temp dir: a removal or a pairing cut
 * off between its two writes is finished, a legacy pairing time ahead of the clock is quarantined, the rows of a PC
 * from before the upgrade are stamped and its binding migrated (or the PC fails closed), each with the writes it makes
 * in order; and the store's one sequence of times (nextStamp).
 */
import { describe, expect, it, spyOn } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountRow, AccountRowSource } from "../../account/account-devices.ts";
import { legacyOrigin, type RowOrigin } from "../../account/admission-order.ts";
import { type AccountClear, PcAccountState } from "../../account/pc-binding.ts";
import type { StoredDevice } from "./device-registry.ts";
import { DeviceStore } from "./devices.ts";
import { useDeviceFiles, publicKey as key, registryFile } from "./device-store.fixture.ts";

const ACCOUNT = "acct_1";
const DAY_MS = 24 * 60 * 60 * 1000;

const { folder, recordWrites, quiet, restores } = useDeviceFiles("ovis-device-registry-load-");

const day = (n: number) => new Date(Date.UTC(2026, 9, n)).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const numbered = (no: number, at = day(1)): RowOrigin => ({ from: "pc", how: "code", by: null, admit_no: no, at });

function row(id: string, fields: Partial<StoredDevice> = {}): StoredDevice {
  return { id, label: id.slice(0, 4), role: "drive", token_hash: "0".repeat(64), created_at: day(1), last_seen_at: null, ...fields };
}

function writeRegistry(dir: string, devices: StoredDevice[], gate: string | null = null): void {
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: gate, devices }), { mode: 0o600 });
}

function writeTombstones(dir: string, tombstones: { key: string; account: string; record_id: string; removed_at: string }[], name = "account-tombstones.json"): void {
  writeFileSync(join(dir, name), JSON.stringify({ v: 1, tombstones }), { mode: 0o600 });
}

const tombstoneFile = (dir: string) => JSON.parse(readFileSync(join(dir, "account-tombstones.json"), "utf8")) as { v: number; tombstones: { key: string }[] };
const othersEver = (dir: string) => (JSON.parse(readFileSync(join(dir, "account-pc.json"), "utf8")) as { others_ever: boolean }).others_ever;

/** An account-joined row source over `rows` that logs each removal it is asked for, with its reason and close. */
function joinedSource(rows: AccountRow[], log: string[]): AccountRowSource {
  const source: Partial<AccountRowSource> = {
    blocked: () => null, missing: () => false, account: () => ACCOUNT, rows: () => rows,
    row: id => rows.find(item => item.id === id) ?? null, rowsByKey: k => rows.filter(item => item.key === k),
    removeRows: (ids, reason, close, durable) => { log.push(`removeRows ${ids.join(",")} ${reason} close=${typeof close} durable=${String(durable)}`); },
  };
  return source as AccountRowSource;
}

function joined(id: string, rowKey: string, confirmedAt = day(1)): AccountRow {
  return { id, key: rowKey, no: 1, label: id, origin: { from: "remote", how: "list", by: null, admit_no: 1, at: confirmedAt }, confirmed_at: confirmedAt, last_signin_day: null, state: "live", hold_until: null } as AccountRow;
}

/** A PC that finished its one-time migration into `account` before this run. */
function establishedPc(dir: string, account: string | null = ACCOUNT): PcAccountState {
  PcAccountState.open(dir).migrate(account, true);
  return PcAccountState.open(dir);
}

describe("a write cut off between its two writes, finished as the store opens", () => {
  it("a removal: its row goes in one write of devices.json, under the gate of the first row it held", async () => {
    const dir = folder();
    const [ka, kb] = [await key(), await key()];
    writeRegistry(dir, [row("a1", { relay_public_key: ka, created_at: day(1) }), row("b1", { relay_public_key: kb, created_at: day(2) }), row("c1", { created_at: day(3) })]);
    writeTombstones(dir, [{ key: ka, account: ACCOUNT, record_id: "r", removed_at: day(2) }]);
    const log = recordWrites();
    const store = new DeviceStore(dir);
    expect(log).toEqual(["write devices.json"]);
    expect(registryFile(dir)).toEqual({ gate_closed_at: day(1), devices: [row("b1", { relay_public_key: kb, created_at: day(2) }), row("c1", { created_at: day(3) })] });
    expect(tombstoneFile(dir).tombstones.map(t => t.key)).toEqual([ka]);
    expect(store.list(null).map(d => d.id)).toEqual(["b1", "c1"]);
    expect(store.isTombstoned(ka)).toBe(true);
    expect(store.error).toBeNull();
  });

  it("a pairing: its tombstone goes in one v1 write, even on an account PC, and the row stays; a tombstone of another account before a move stays", async () => {
    const dir = folder();
    const pc = establishedPc(dir);
    const [kp, km, kz] = [await key(), await key(), await key()];
    writeRegistry(dir, [
      row("p1", { relay_public_key: kp, account: ACCOUNT, created_at: day(3) }),
      row("m1", { relay_public_key: km, created_at: day(1), before_move: { account: "acct_old", at: day(1) } }),
    ], day(1));
    writeTombstones(dir, [
      { key: kp, account: ACCOUNT, record_id: "r", removed_at: day(2) },
      { key: km, account: "acct_other", record_id: "r", removed_at: day(2) },
      { key: kz, account: ACCOUNT, record_id: "r", removed_at: day(1) },
    ]);
    const log = recordWrites();
    const store = new DeviceStore(dir, null, null, { pc });
    expect(log).toEqual(["write account-tombstones.json"]);
    expect(tombstoneFile(dir)).toEqual({ v: 1, tombstones: [{ key: km, account: "acct_other", record_id: "r", removed_at: day(2) }, { key: kz, account: ACCOUNT, record_id: "r", removed_at: day(1) }] } as never);
    expect([store.hasKey(kp), store.hasKey(km), store.isTombstoned(kp), store.isTombstoned(km)]).toEqual([true, true, false, true]);
    expect(store.accountError).toBeNull();
  });

  it("the pending tombstones are merged first, then the tombstones settle, the listed rows of a removed key go, and devices.json is written last", async () => {
    const dir = folder();
    const [ka, kp, kq] = [await key(), await key(), await key()];
    writeRegistry(dir, [row("a1", { relay_public_key: ka, created_at: day(1) }), row("p1", { relay_public_key: kp, created_at: day(3) })], day(1));
    writeTombstones(dir, [{ key: ka, account: ACCOUNT, record_id: "r", removed_at: day(2) }, { key: kp, account: ACCOUNT, record_id: "r", removed_at: day(2) }]);
    writeTombstones(dir, [{ key: kq, account: ACCOUNT, record_id: "local", removed_at: day(2) }], "account-tombstones.pending.json");
    const log = recordWrites();
    const store = new DeviceStore(dir, null, null, { joinedRows: joinedSource([joined("j1", ka), joined("j2", kp), joined("j3", kq)], log) });
    expect(log).toEqual([
      "write account-tombstones.json", "write account-tombstones.json",
      "removeRows j1,j3 revoke close=undefined durable=true", "write devices.json",
    ]);
    expect(existsSync(join(dir, "account-tombstones.pending.json"))).toBe(false);
    expect(tombstoneFile(dir).tombstones.map(t => t.key)).toEqual([ka, kq]);
    expect(registryFile(dir)).toEqual({ gate_closed_at: day(1), devices: [row("p1", { relay_public_key: kp, created_at: day(3) })] });
    expect(store.list(null).map(d => d.id)).toEqual(["p1"]);
  });

  it("with the tombstone file unreadable nothing is finished: the row stays on disk, out of every session", async () => {
    const dir = folder();
    const ka = await key();
    writeRegistry(dir, [row("a1", { relay_public_key: ka, created_at: day(1) })], day(1));
    writeFileSync(join(dir, "account-tombstones.json"), "{", { mode: 0o600 });
    writeTombstones(dir, [{ key: ka, account: ACCOUNT, record_id: "r", removed_at: day(2) }], "account-tombstones.pending.json");
    const log = recordWrites();
    const store = new DeviceStore(dir);
    expect(log).toEqual([]);
    expect(registryFile(dir).devices.map(d => d.id)).toEqual(["a1"]);
    expect(store.hasKey(ka)).toBe(false);
    expect(store.isTombstoned(ka)).toBe(true);
    expect(store.accountError).toStartWith("Cannot read ");
  });
});

describe("a legacy pairing time ahead of the clock", () => {
  it("marks each future legacy or unnumbered row of this dir as untrusted in one write, and no other row", async () => {
    const dir = folder();
    const pc = establishedPc(dir);
    const future = ahead(3);
    const rows = [
      row("f1", { created_at: future, origin: legacyOrigin(future) }),
      row("g1", { created_at: future }),
      row("i1", { created_at: future, imported: true, origin: legacyOrigin(future) }),
      row("n1", { created_at: future, origin: pc.admit("pc", "code", null, Date.now()) }),
      row("h1", { created_at: future, untrusted_created_at: future }),
      row("o1", { created_at: day(1), origin: legacyOrigin(day(1)) }),
      row("s1", { created_at: ahead(0.5), origin: legacyOrigin(ahead(0.5)) }),
    ];
    writeRegistry(dir, rows, day(1));
    const log = recordWrites();
    const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
    expect(pc.strict).toBeNull();
    expect(log).toEqual(["write devices.json"]);
    expect(registryFile(dir).devices).toEqual(rows.map(r => r.id === "f1" || r.id === "g1" ? { ...r, untrusted_created_at: future } : r));
    expect(["f1", "g1", "i1", "n1", "h1", "o1", "s1"].map(id => store.pairedAt(id) === undefined)).toEqual([true, true, true, false, true, false, false]);
    expect(store.accountError).toBeNull();
  });

  it("writes nothing when every such row is marked already, and nothing with the release flag off", async () => {
    const future = ahead(3);
    const marked = folder();
    const pc = establishedPc(marked);
    writeRegistry(marked, [row("h1", { created_at: future, origin: legacyOrigin(future), untrusted_created_at: future })], day(1));
    const off = folder();
    writeRegistry(off, [row("f1", { created_at: future, origin: legacyOrigin(future) })], day(1));
    const log = recordWrites();
    new DeviceStore(marked, null, null, { pc });
    const flagOff = new DeviceStore(off);
    expect(log).toEqual([]);
    expect(flagOff.pairedAt("f1")).toBe(future);
  });

  it("a mark that cannot be written stays in memory, refuses account records, and finishes no cut-off write", async () => {
    const dir = folder();
    const pc = establishedPc(dir);
    const future = ahead(3);
    const ka = await key();
    const rows = [row("f1", { created_at: future, origin: legacyOrigin(future) }), row("a1", { relay_public_key: ka, created_at: day(1), origin: legacyOrigin(day(1)) })];
    writeRegistry(dir, rows, day(1));
    writeTombstones(dir, [{ key: ka, account: ACCOUNT, record_id: "r", removed_at: day(2) }]);
    const log = recordWrites({ fail: new Set(["devices.json"]) });
    const store = new DeviceStore(dir, null, null, { pc });
    expect(log).toEqual(["fail devices.json"]);
    expect(store.accountError).toStartWith("Cannot record an untrusted pairing time: EIO: planted write failure, devices.json");
    expect(store.failsClosed).toBe(true);
    expect(store.pairedAt("f1")).toBeUndefined();
    expect(registryFile(dir).devices).toEqual(rows);
    expect(tombstoneFile(dir).tombstones.map(t => t.key)).toEqual([ka]);
  });
});

describe("the one-time migration of a PC from before the upgrade", () => {
  it("stamps every unnumbered row legacy before the account file binds the PC to the rows' one account", async () => {
    const dir = folder();
    const pc = PcAccountState.open(dir);
    const ka = await key();
    const future = ahead(3);
    const rows = [row("a1", { relay_public_key: ka, account: ACCOUNT, created_at: day(1) }), row("b1", { created_at: day(2) }), row("f1", { created_at: future }), row("i1", { created_at: day(3), imported: true })];
    writeRegistry(dir, rows, day(1));
    const log = recordWrites();
    const store = new DeviceStore(dir, null, null, { pc });
    expect(log).toEqual(["write devices.json", "write devices.json", "write account-pc.json"]);
    expect(registryFile(dir).devices).toEqual([
      { ...rows[0]!, origin: legacyOrigin(day(1)) }, { ...rows[1]!, origin: legacyOrigin(day(2)) },
      { ...rows[2]!, untrusted_created_at: future, origin: legacyOrigin(future) }, rows[3]!,
    ]);
    expect([pc.account(), othersEver(dir), pc.migrating, pc.strict]).toEqual([ACCOUNT, true, false, null]);
    expect(store.originOf("a1")).toEqual(legacyOrigin(day(1)));
  });

  it("a PC whose gate closed with no row left had other devices; one that never closed had none", async () => {
    const closed = folder();
    writeRegistry(closed, [], day(1));
    const fresh = folder();
    const log = recordWrites();
    const [a, b] = [PcAccountState.open(closed), PcAccountState.open(fresh)];
    new DeviceStore(closed, null, null, { pc: a });
    new DeviceStore(fresh, null, null, { pc: b });
    expect(log).toEqual(["write account-pc.json", "write account-pc.json"]);
    expect([othersEver(closed), a.account(), othersEver(fresh), b.account()]).toEqual([true, null, false, null]);
  });

  it("fails closed and writes nothing for rows of two accounts, rows this dir numbered, or a registry that will not read", async () => {
    const two = folder();
    writeRegistry(two, [row("a1", { account: "acct_1" }), row("b1", { account: "acct_2" })], day(1));
    const counted = folder();
    writeRegistry(counted, [row("a1", { origin: numbered(1) })], day(1));
    const bad = folder();
    writeFileSync(join(bad, "devices.json"), "{", { mode: 0o600 });
    quiet("error");
    const log = recordWrites();
    const [p2, pn, pb] = [PcAccountState.open(two), PcAccountState.open(counted), PcAccountState.open(bad)];
    const s2 = new DeviceStore(two, null, null, { pc: p2 });
    new DeviceStore(counted, null, null, { pc: pn });
    const sb = new DeviceStore(bad, null, null, { pc: pb });
    expect(log).toEqual([]);
    expect(p2.strict).toContain("devices name 2 accounts");
    expect(pn.strict).toContain("is missing beside rows this PC numbered");
    expect([pb.strict, pb.migrating, sb.error === null]).toEqual([null, true, false]);
    expect(s2.originOf("a1")).toBeNull();
    for (const dir of [two, counted, bad]) expect(existsSync(join(dir, "account-pc.json"))).toBe(false);
  });

  it("a stamp that cannot be written leaves the rows unstamped and the PC strict, with no account file", async () => {
    const dir = folder();
    const pc = PcAccountState.open(dir);
    writeRegistry(dir, [row("a1", { account: ACCOUNT })], day(1));
    const log = recordWrites({ fail: new Set(["devices.json"]) });
    const store = new DeviceStore(dir, null, null, { pc });
    expect(log).toEqual(["fail devices.json"]);
    expect(pc.strict).toContain("The rows from before the upgrade could not be migrated");
    expect(store.originOf("a1")).toBeNull();
    expect(existsSync(join(dir, "account-pc.json"))).toBe(false);
  });

  it("a counter-only file migrates the binding alone, unless a row is numbered at or past its next number", async () => {
    const ok = folder();
    const behind = folder();
    for (const dir of [ok, behind]) writeFileSync(join(dir, "account-pc.json"), JSON.stringify({ v: 1, next_admit: 5 }), { mode: 0o600 });
    writeRegistry(ok, [row("a1", { account: ACCOUNT, origin: numbered(2) }), row("b1", { created_at: day(2) })], day(1));
    writeRegistry(behind, [row("a1", { account: ACCOUNT, origin: numbered(5) })], day(1));
    const log = recordWrites();
    const [po, pb] = [PcAccountState.open(ok), PcAccountState.open(behind)];
    const store = new DeviceStore(ok, null, null, { pc: po });
    new DeviceStore(behind, null, null, { pc: pb });
    expect(log).toEqual(["write account-pc.json"]);
    expect([po.account(), po.upgrading, po.strict]).toEqual([ACCOUNT, false, null]);
    expect(store.originOf("b1")).toBeNull();
    expect(pb.strict).toContain("is behind the number 5");
    expect(pb.account()).toBeNull();
  });

  it("on a migrated PC: a row numbered past the file, or a member of another account, makes it strict; nothing is written", async () => {
    const past = folder();
    const other = folder();
    const [pp, po] = [establishedPc(past), establishedPc(other)];
    writeRegistry(past, [row("a1", { account: ACCOUNT, origin: numbered(9) })], day(1));
    writeRegistry(other, [row("a1", { account: "acct_2", origin: legacyOrigin(day(1)) })], day(1));
    const log = recordWrites();
    new DeviceStore(past, null, null, { pc: pp });
    new DeviceStore(other, null, null, { pc: po });
    expect(log).toEqual([]);
    expect(pp.strict).toContain("is behind the number 9");
    expect(po.strict).toContain("this PC's devices name acct_2");
  });

  it("on a migrated PC each clear that moved rows from another account settles them, in order; one that throws makes the PC strict", async () => {
    const clears = [
      { bind_id: "1", reason: "unlisted", by: "pc", moved: { from: "acct_old", into: ACCOUNT, at: day(1) } },
      { bind_id: "2", reason: "unlisted", by: "pc" },
      { bind_id: "3", reason: "unlisted", by: "pc", moved: { from: ACCOUNT, into: ACCOUNT, at: day(2) } },
      { bind_id: "4", reason: "unlisted", by: "pc", moved: { from: "acct_older", into: ACCOUNT, at: day(3) } },
    ] as unknown as AccountClear[];
    const settled: string[] = [];
    let fail = false;
    const clearsSpy = spyOn(PcAccountState.prototype, "clears").mockImplementation(() => clears);
    const settle = spyOn(DeviceStore.prototype, "settleMovedRows").mockImplementation((moved: { readonly from: string; readonly at: string }) => {
      settled.push(`${moved.from}@${moved.at}`);
      if (fail) throw new Error("planted settle failure");
    });
    restores.push(() => { clearsSpy.mockRestore(); settle.mockRestore(); });
    const dir = folder();
    const pc = establishedPc(dir);
    writeRegistry(dir, [row("a1", { account: ACCOUNT, origin: legacyOrigin(day(1)) })], day(1));
    new DeviceStore(dir, null, null, { pc });
    expect(settled).toEqual([`acct_old@${day(1)}`, `acct_older@${day(3)}`]);
    expect(pc.strict).toBeNull();
    fail = true;
    settled.splice(0);
    const failing = folder();
    const pf = establishedPc(failing);
    writeRegistry(failing, [row("a1", { account: ACCOUNT, origin: legacyOrigin(day(1)) })], day(1));
    new DeviceStore(failing, null, null, { pc: pf });
    expect(settled).toEqual([`acct_old@${day(1)}`]);
    expect(pf.strict).toContain("Could not settle rows from a previous account");
  });

  it("a first link's pending binding stands when its row is on disk, and binds nothing when it is not", async () => {
    const results: [string | null, boolean | undefined, string | null][] = [];
    for (const withRow of [true, false]) {
      const dir = folder();
      const ka = await key();
      const pc = establishedPc(dir, null);
      pc.bind(ACCOUNT, ka);
      const origin = pc.admit("remote", "code", null, Date.parse(day(1)));
      writeRegistry(dir, withRow ? [row("a1", { relay_public_key: ka, account: ACCOUNT, origin })] : [row("b1", { origin })], day(1));
      const reopened = PcAccountState.open(dir);
      new DeviceStore(dir, null, null, { pc: reopened });
      results.push([reopened.account(), reopened.binding()?.pending, reopened.strict]);
    }
    expect(results).toEqual([[ACCOUNT, undefined, null], [null, undefined, null]]);
  });
});

describe("the store's one sequence of times (nextStamp)", () => {
  it("is never before now and always after this PC's own rows and the account rows it confirmed, never after a copied or untrusted time", async () => {
    const dir = folder();
    writeRegistry(dir, [
      row("a1", { created_at: day(5) }), row("i1", { created_at: day(9), imported: true }),
      row("u1", { created_at: day(8), untrusted_created_at: day(8) }),
    ], day(1));
    const plain = new DeviceStore(dir);
    expect(plain.nextStamp(Date.parse(day(1)))).toBe(new Date(Date.parse(day(5)) + 1).toISOString());
    expect(plain.nextStamp(Date.parse(day(10)))).toBe(day(10));
    const withJoined = new DeviceStore(dir, null, null, { joinedRows: joinedSource([joined("j1", await key(), day(7))], []) });
    expect(withJoined.nextStamp(Date.parse(day(1)))).toBe(new Date(Date.parse(day(7)) + 1).toISOString());
    expect(withJoined.nextStamp(Date.parse(day(7)))).toBe(new Date(Date.parse(day(7)) + 1).toISOString());
  });
});
