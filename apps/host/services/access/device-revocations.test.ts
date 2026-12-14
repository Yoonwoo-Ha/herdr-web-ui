/**
 * Pins of who keeps access after a Revoke or a Revoke all, on a real store over a temp dir: what is written, in which
 * order, and when sessions close, listeners hear and removals are announced relative to those writes (P8, S19, T20).
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, type PathLike, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import { TestClock } from "../../relay/test-helpers.ts";
import { DeviceStore } from "./devices.ts";
import { TailnetNodes } from "./tailnet-nodes.ts";

const dirs: string[] = [];
const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function relayKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64url");
}

type Row = { id: string; label: string; key?: string; nodes?: string[] };

function fixture(rows: readonly Row[]): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-device-revocations-"));
  dirs.push(dir);
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: "2026-11-01T00:00:00.000Z", devices: rows.map((row, index) => ({
    id: row.id, label: row.label, role: "drive", token_hash: randomBytes(32).toString("hex"),
    ...(row.key === undefined ? {} : { relay_public_key: row.key }), ...(row.nodes === undefined ? {} : { tailnet_nodes: row.nodes }),
    created_at: new Date(Date.UTC(2026, 10, 1 + index)).toISOString(), last_seen_at: null,
  })) }), { mode: 0o600 });
  return dir;
}

function pcStore(dir: string): DeviceStore {
  const pc = PcAccountState.open(dir);
  return new DeviceStore(dir, null, null, { pc, joinedRows: devices => deviceStoreRows({ stateDir: dir, pc, serverId: () => null }, devices, () => false) });
}

const onDisk = (dir: string, labels: ReadonlyMap<string, string>): string => {
  const registry = JSON.parse(readFileSync(join(dir, "devices.json"), "utf8")) as { devices: { id: string }[] };
  return registry.devices.map(row => labels.get(row.id) ?? row.id).join(",") || "none";
};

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

type World = { dir: string; store: DeviceStore; log: string[]; fail: Set<string>; ids: Map<string, string>; labels: Map<string, string> };

/**
 * A store over `rows` with the tailnet nodes kept out on disk, a code held by `holder`, a session open on every row
 * and every listener the revoke group tells; the log starts empty once all of that is set up.
 */
function world(rows: readonly Row[], { pc, holder }: { pc: boolean; holder?: string }, keyNames: ReadonlyMap<string, string>): World {
  const dir = fixture(rows);
  const store = pc ? pcStore(dir) : new DeviceStore(dir);
  store.useClock(new TestClock());
  store.attachTailnetNodes(new TailnetNodes(dir));
  const ids = new Map(rows.map(row => [row.label, row.id]));
  const labels = new Map(rows.map(row => [row.id, row.label]));
  if (holder !== undefined) store.startPairing(Date.now(), { remote: true, startedBy: ids.get(holder)!, memberRequired: false });
  const log: string[] = [];
  for (const row of rows) store.onRevoke(row.id, () => log.push(`closed ${row.label}`));
  store.onRemoved((event, key) => log.push(`removed ${labels.get(event.device_id)} by ${typeof event.by === "object" ? event.by.label : event.by} key ${key === undefined ? "-" : keyNames.get(key)} disk ${onDisk(dir, labels)}`));
  store.onRevokeAll(() => log.push(`revoke-all heard, intent ${existsSync(join(dir, "revoke-all.json")) ? "on disk" : "absent"}, disk ${onDisk(dir, labels)}`));
  store.onGateClosed(() => log.push("gate closed"));
  store.onKeyRemoved((key, cause) => log.push(`key ${keyNames.get(key)} removed (${cause})`));
  store.onPairingEnded(() => log.push("code ended"));
  log.splice(0);
  const fail = new Set<string>();
  recordWrites(log, fail);
  return { dir, store, log, fail, ids, labels };
}

async function standardRows() {
  const [ka, kb] = [await relayKey(), await relayKey()];
  const rows: Row[] = [
    { id: "a1a1a1a1a1a1a1a1", label: "A1", key: ka, nodes: ["nodeA1"] },
    { id: "a2a2a2a2a2a2a2a2", label: "A2", key: ka, nodes: ["nodeA2"] },
    { id: "b0b0b0b0b0b0b0b0", label: "B", key: kb },
    { id: "c0c0c0c0c0c0c0c0", label: "C" },
  ];
  return { rows, keyNames: new Map([[ka, "KA"], [kb, "KB"]]) };
}

describe("revoke on a PC with account state", () => {
  it("keeps the key's nodes out, writes the deny, closes the key's rows, then writes the registry and announces", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, ids, dir, labels } = world(rows, { pc: true, holder: "A2" }, keyNames);
    expect(store.revoke(ids.get("A1")!)).toBe(true);
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "write account-pc.json",
      "key KA removed (remove)",
      "code ended",
      "closed A1",
      "closed A2",
      "write devices.json",
      "removed A1 by pc key KA disk B,C",
      "removed A2 by pc key KA disk B,C",
    ]);
    expect(onDisk(dir, labels)).toBe("B,C");
    expect([store.failsClosed, store.revokeAllError]).toEqual([false, null]);
    expect(store.isTombstoned(rows[0]!.key!)).toBe(true);
    expect(store.sessionRow(ids.get("B")!)).not.toBeNull();
    expect(store.activePairing()).toBeNull();
  });

  it("revokes an unkeyed row alone: no deny file, the gen raised, then the registry and its announcement", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, ids, dir, labels } = world(rows, { pc: true }, keyNames);
    expect(store.revoke(ids.get("C")!)).toBe(true);
    expect(log).toEqual([
      "write account-pc.json",
      "closed C",
      "write devices.json",
      "removed C by pc key - disk A1,A2,B",
    ]);
    expect(onDisk(dir, labels)).toBe("A1,A2,B");
    expect(store.failsClosed).toBe(false);
  });

  it("an unknown row revokes nothing and writes nothing", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log } = world(rows, { pc: true }, keyNames);
    expect(store.revoke("ffffffffffffffff")).toBe(false);
    expect(log).toEqual([]);
  });

  it("fails closed when the deny cannot be written: the key's rows close and stay on disk, and the call throws", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, ids, dir, labels, fail } = world(rows, { pc: true, holder: "A2" }, keyNames);
    fail.add("account-tombstones.json");
    expect(() => store.revoke(ids.get("A1")!)).toThrow("planted write failure, account-tombstones.json");
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "fail account-tombstones.json",
      "key KA removed (remove)",
      "closed A1",
      "closed A2",
    ]);
    expect(onDisk(dir, labels)).toBe("A1,A2,B,C");
    expect(store.failsClosed).toBe(true);
    expect(store.revokeAllError).toContain("A removal could not be written");
    // until a deny is written nothing but this PC gets in, the other rows included (S19)
    expect(store.sessionRow(ids.get("B")!)).toBeNull();
    expect(store.sessionRow(ids.get("A1")!)).toBeNull();
    expect(store.activePairing()).not.toBeNull();
  });

  it("closes and keeps out the rows when the registry write fails after the deny, and announces nothing", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, ids, dir, labels, fail } = world(rows, { pc: true, holder: "A2" }, keyNames);
    fail.add("devices.json");
    expect(() => store.revoke(ids.get("A1")!)).toThrow("planted write failure, devices.json");
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "write account-pc.json",
      "key KA removed (remove)",
      "code ended",
      "closed A1",
      "closed A2",
      "fail devices.json",
    ]);
    expect(onDisk(dir, labels)).toBe("A1,A2,B,C");
    expect(store.failsClosed).toBe(true);
    expect(store.revokeAllError).toContain("A removal could not be written");
    // a later removal that lands opens the PC again only once the failed rows' own removal is written
    fail.clear();
    log.splice(0);
    expect(store.revoke(ids.get("C")!)).toBe(true);
    expect(store.failsClosed).toBe(true);
  });
});

describe("a store handed to its account-row factory while it is made", () => {
  it("keeps a revoke-all listener the factory registered, and tells it on a later revokeAll", async () => {
    const { rows } = await standardRows();
    const dir = fixture(rows);
    const heard: string[] = [];
    const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir), joinedRows: devices => {
      devices.onRevokeAll(() => heard.push(`revoke-all heard, disk ${onDisk(dir, new Map())}`));
      return null;
    } });
    expect(store.revokeAll()).toEqual(rows.map(row => row.id));
    expect(heard).toEqual(["revoke-all heard, disk none"]);
  });
});

describe("revoke on a PC without account state", () => {
  it("writes the tombstone, then the registry, then closes and announces the key's stale rows", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, ids, dir, labels } = world(rows, { pc: false, holder: "A2" }, keyNames);
    expect(store.revoke(ids.get("A1")!)).toBe(true);
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "write devices.json",
      "code ended",
      "closed A1",
      "closed A2",
      "removed A1 by pc key KA disk B,C",
      "removed A2 by pc key KA disk B,C",
    ]);
    expect(onDisk(dir, labels)).toBe("B,C");
    expect(store.failsClosed).toBe(false);
  });

  it("revokes an unkeyed row with one registry write and its announcement", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, ids } = world(rows, { pc: false }, keyNames);
    expect(store.revoke(ids.get("C")!, { device_id: ids.get("B")!, label: "B" })).toBe(true);
    expect(log).toEqual(["write devices.json", "closed C", "removed C by B key - disk A1,A2,B"]);
  });
});

describe("revoke all without an intent file", () => {
  it("keeps the nodes out, writes tombstones and the empty registry, then ends codes, sessions, listeners, announcements", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, dir, labels } = world(rows, { pc: false, holder: "A2" }, keyNames);
    expect(store.revokeAll()).toEqual(rows.map(row => row.id));
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "key KA removed (revoke)",
      "key KB removed (revoke)",
      "write devices.json",
      "code ended",
      "closed A1",
      "closed A2",
      "closed B",
      "closed C",
      "revoke-all heard, intent absent, disk none",
      "removed A1 by pc key KA disk none",
      "removed A2 by pc key KA disk none",
      "removed B by pc key KB disk none",
      "removed C by pc key - disk none",
    ]);
    expect(onDisk(dir, labels)).toBe("none");
    expect(store.gated).toBe(true);
  });

  it("changes nothing past the tombstones when the registry write fails", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, dir, labels, fail, ids } = world(rows, { pc: false, holder: "A2" }, keyNames);
    fail.add("devices.json");
    expect(() => store.revokeAll()).toThrow("planted write failure, devices.json");
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "key KA removed (revoke)",
      "key KB removed (revoke)",
      "fail devices.json",
    ]);
    expect(onDisk(dir, labels)).toBe("A1,A2,B,C");
    expect(store.activePairing()).not.toBeNull();
    expect(store.list(null).map(row => row.label)).toEqual(["A1", "A2", "B", "C"]);
    expect(store.has(ids.get("B")!)).toBe(true);
  });

  it("closes an open gate with the empty registry, and tells it after the call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-device-revocations-open-"));
    dirs.push(dir);
    const store = new DeviceStore(dir);
    const candidate = store.pair(store.startPairing().code, "Candidate", "drive");
    if (!candidate) throw new Error("the first pairing failed");
    const log: string[] = [];
    store.onGateClosed(() => log.push("gate closed"));
    store.onRevokeAll(() => log.push("revoke-all heard"));
    recordWrites(log, new Set());
    expect(store.revokeAll()).toEqual([]);
    expect(log).toEqual(["write devices.json", "revoke-all heard"]);
    await Promise.resolve();
    expect(log).toEqual(["write devices.json", "revoke-all heard", "gate closed"]);
    expect(store.match(candidate.token)).toBeNull();
  });
});

describe("revoke all with an intent file", () => {
  it("writes the intent first, closes everything, announces, then writes tombstones and the registry and drops the intent", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, dir, labels } = world(rows, { pc: true, holder: "A2" }, keyNames);
    expect(store.revokeAll()).toEqual(rows.map(row => row.id));
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write revoke-all.json",
      "write account-pc.json",
      "code ended",
      "closed A1",
      "closed A2",
      "closed B",
      "closed C",
      "revoke-all heard, intent on disk, disk A1,A2,B,C",
      "removed A1 by pc key KA disk A1,A2,B,C",
      "removed A2 by pc key KA disk A1,A2,B,C",
      "removed B by pc key KB disk A1,A2,B,C",
      "removed C by pc key - disk A1,A2,B,C",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "key KA removed (revoke)",
      "key KB removed (revoke)",
      "write devices.json",
    ]);
    expect(onDisk(dir, labels)).toBe("none");
    expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
    expect([store.failsClosed, store.revokeAllError, store.gated]).toEqual([false, null, true]);
  });

  it("fails closed when the intent cannot be written: every row closes, stays on disk, and the call throws", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, dir, labels, fail, ids } = world(rows, { pc: true, holder: "A2" }, keyNames);
    fail.add("revoke-all.json");
    expect(() => store.revokeAll()).toThrow("planted write failure, revoke-all.json");
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "fail revoke-all.json",
      "closed A1",
      "closed A2",
      "closed B",
      "closed C",
      "code ended",
    ]);
    expect(onDisk(dir, labels)).toBe("A1,A2,B,C");
    expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
    expect(store.failsClosed).toBe(true);
    expect(store.revokeAllError).toContain("A removal could not be written");
    expect(store.sessionRow(ids.get("B")!)).toBeNull();
  });

  it("a Revoke all that began unbound cannot clear a binding made before restart", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, dir, fail } = world(rows, { pc: true }, keyNames);
    fail.add("devices.json");
    expect(() => store.revokeAll()).toThrow("planted write failure, devices.json");
    fail.clear();
    PcAccountState.open(dir).bindByService("acct_added");
    const reopened = pcStore(dir);
    expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
    expect(reopened.account()).toBe("acct_added");
    expect(reopened.list(null)).toEqual([]);
  });

  it("a missing listed registry cannot overwrite the clear another writer committed during revocation", () => {
    const dir = fixture([]);
    const store = pcStore(dir);
    store.bindByService("acct_old");
    store.onRevokeAll(() => {
      const other = Bun.spawnSync([process.execPath, "-e", `
        import { PcAccountState } from "../../account/pc-binding.ts";
        PcAccountState.open(process.argv[1]).clear("unlisted", "account");
      `, dir], { cwd: import.meta.dir });
      expect(other.exitCode, other.stderr.toString()).toBe(0);
    });
    store.revokeAll();
    expect(store.failsClosed).toBe(true);
    expect(PcAccountState.open(dir).clears().at(-1)).toMatchObject({ reason: "unlisted", by: "account" });
  });

  it("keeps the intent when the registry write fails, and the next start finishes it before serving", async () => {
    const { rows, keyNames } = await standardRows();
    const { store, log, dir, labels, fail, ids } = world(rows, { pc: true, holder: "A2" }, keyNames);
    fail.add("devices.json");
    expect(() => store.revokeAll()).toThrow("planted write failure, devices.json");
    expect(log).toEqual([
      "write tailnet-nodes.json",
      "write revoke-all.json",
      "write account-pc.json",
      "code ended",
      "closed A1",
      "closed A2",
      "closed B",
      "closed C",
      "revoke-all heard, intent on disk, disk A1,A2,B,C",
      "removed A1 by pc key KA disk A1,A2,B,C",
      "removed A2 by pc key KA disk A1,A2,B,C",
      "removed B by pc key KB disk A1,A2,B,C",
      "removed C by pc key - disk A1,A2,B,C",
      "write account-tombstones.json",
      "key KA removed (revoke)",
      "key KA removed (revoke)",
      "key KB removed (revoke)",
      "fail devices.json",
    ]);
    expect(onDisk(dir, labels)).toBe("A1,A2,B,C");
    expect(existsSync(join(dir, "revoke-all.json"))).toBe(true);
    expect(store.failsClosed).toBe(true);
    expect(store.revokeAllError).toContain("Revoke all could not be finished");
    expect(store.sessionRow(ids.get("B")!)).toBeNull();

    fail.clear();
    log.splice(0);
    const reopened = pcStore(dir);
    expect(log).toEqual(["write account-pc.json", "write devices.json"]);
    expect(onDisk(dir, labels)).toBe("none");
    expect(existsSync(join(dir, "revoke-all.json"))).toBe(false);
    expect([reopened.failsClosed, reopened.revokeAllError, reopened.gated]).toEqual([false, null, true]);
    expect(reopened.list(null)).toEqual([]);
    expect(rows.every(row => row.key === undefined || reopened.isTombstoned(row.key))).toBe(true);
  });
});
