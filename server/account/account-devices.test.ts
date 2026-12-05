import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, symlinkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "../devices.ts";
import { privateStateFs } from "../private-state.ts";
import { accountDeviceId } from "../../shared/account-records.ts";
import { PcAccountState } from "./pc-binding.ts";
import { migrateAccountState } from "./legacy-state.ts";
import { JOIN_HOLD_MS } from "./join-hold.ts";
import { ACCOUNT_DEVICES_FILE, AccountDeviceStore, type AccountRowPorts, accountRowsFor } from "./account-devices.ts";
import { keyOf, listOrigins, snapshotList as list, nameOf, SERVER } from "./account-devices.test-helpers.ts";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "s2-25-"));
  dirs.push(dir);
  return dir;
}

function fileKeys(dir: string): string[] {
  const path = join(dir, ACCOUNT_DEVICES_FILE);
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as { devices: { key: string }[] }).devices.map((row) => nameOf(row.key));
}

/** Ports that record their calls in order, with what the file held at each journal entry. */
const clock = { now: Date.UTC(2026, 0, 1) };

function ports(dir: string, over: Partial<AccountRowPorts> = {}) {
  const events: string[] = [];
  const base: AccountRowPorts = {
    admitListedRows: write => [...write()],
    journal: (entry) => { events.push(`journal ${entry.kind} ${nameOf(entry.key)} file=[${fileKeys(dir).join(",")}]`); },
    closeSessions: (rowId, reason) => { events.push(`close ${rowId} ${reason}`); },
    heldByDevicesJson: () => false,
    hasNoticeSlot: () => true,
    admits: () => true,
    publish: () => {},
    now: () => clock.now,
    admitOrigin: listOrigins(),
    firstDevice: { othersEver: () => true, setOthersEver: () => {}, listKey: () => null, otherRows: () => false },
  };
  return { events, ports: { ...base, ...over } };
}

describe("S2-25 account-joined rows in their own file (T34, T35, T44, T49)", () => {
  test("a whole read immediately admits eligible keys only after a successful write", () => {
    const dir = stateDir();
    const { events, ports: p } = ports(dir, { admits: (key) => key !== keyOf("k-guarded"), heldByDevicesJson: (key) => key === keyOf("k-paired") });
    const store = new AccountDeviceStore(dir, SERVER, p);
    const result = store.commitList(list(["k-1", "k-guarded", "k-paired"]));
    expect(result).toEqual({ admitted: [keyOf("k-1")], dropped: [] });
    expect(events).toEqual(["journal admit k-1 file=[]"]);
    expect(fileKeys(dir)).toEqual(["k-1"]);
    const [row] = store.rows();
    expect(row).toMatchObject({ key: keyOf("k-1"), no: 1, label: "k-1", state: "live" });
    expect(store.access(row!.id)).toEqual({ ok: true });
    expect(new AccountDeviceStore(dir, SERVER, p).live(row!.id)).toBe(true);

    // A failed registry write cannot grant a new key in memory.
    const failing = stateDir();
    const broken = new AccountDeviceStore(failing, SERVER, ports(failing).ports);
    const fault = spyOn(privateStateFs, "renameSync").mockImplementation(() => { throw new Error("disk full"); });
    try { expect(() => broken.commitList(list(["k-1"]))).toThrow("disk full"); }
    finally { fault.mockRestore(); }
    expect(broken.rows()).toEqual([]);
    expect(fileKeys(failing)).toEqual([]);

    // Every eligible key survives the old 100-device cutoff.
    const capped = stateDir();
    const many = Array.from({ length: 103 }, (_, index) => `k-${index}`);
    const full = new AccountDeviceStore(capped, SERVER, ports(capped).ports);
    expect(full.commitList(list(many)).admitted).toHaveLength(many.length);
    expect(fileKeys(capped)).toHaveLength(many.length);
    const reloaded = new AccountDeviceStore(capped, SERVER, ports(capped).ports);
    expect(reloaded.access(full.rows()[102]!.id)).toEqual({ ok: true });
  });

  test("older and partial reads retain the highest removal per key across restart", () => {
    const dir = stateDir(), p = ports(dir).ports;
    const store = new AccountDeviceStore(dir, SERVER, p);
    const key = keyOf("removed"), other = keyOf("also-removed");
    store.commitList({ ...list([]), removed: [{ key, no: 12 }, { key: other, no: 3 }] });
    store.rememberRemoved({ ...list([]), removed: [{ key, no: 9 }] });
    store.commitList({ ...list([], [], 2), removed: [{ key, no: 9 }] });
    const reopened = new AccountDeviceStore(dir, SERVER, p);
    expect([reopened.observedRemoval(key), reopened.observedRemoval(other)]).toEqual(["acct_1:12", "acct_1:3"]);
  });

  test("a complete same-version read fills an all-live legacy cache even after an interim write and restart", () => {
    const dir = stateDir(), p = ports(dir).ports, file = join(dir, ACCOUNT_DEVICES_FILE);
    const original = new AccountDeviceStore(dir, SERVER, p);
    original.commitList(list(["present"]));
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), v: 1, devices: original.rows() }), { mode: 0o600 });
    expect(migrateAccountState(dir)).toBeNull();
    const migrated = new AccountDeviceStore(dir, SERVER, p);
    migrated.seen(original.rows()[0]!.id);
    const restarted = new AccountDeviceStore(dir, SERVER, p);
    expect(restarted.commitList(list(["present", "eligible"])).admitted).toEqual([keyOf("eligible")]);
    expect(JSON.parse(readFileSync(file, "utf8")).v).toBe(2);
  });

  test("remove replay preserves a listed twin of a later local pairing, but a newer remove drops both", () => {
    const dir = stateDir(), key = keyOf("repaired"), account = "acct_1";
    const devices = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
    devices.bindByService(account);
    const id = accountDeviceId(SERVER, key), now = Date.now();
    expect(devices.pairRelayApproved("Phone", key, { path: "code", id }, now)?.device.id).toBe(id);
    const listed = new AccountDeviceStore(dir, SERVER, ports(dir).ports);
    listed.commitList(list(["repaired"]));
    devices.attachAccountRows(listed);
    const remove = (time: number) => devices.removeAccountKey(key, account, { id: "a".repeat(32), issuedAt: new Date(time).toISOString() });
    expect(remove(now - 1000)).toBe(false);
    expect(listed.row(id)?.key).toBe(key);
    expect(devices.sessionRow(id)?.key).toBe(key);
    expect(remove(now + 1000)).toBe(true);
    expect(listed.row(id)).toBeNull();
    expect(devices.sessionRow(id)).toBeNull();
  });

  test("failure to replace the cache cannot restore a removed credential on restart", () => {
    const dir = stateDir();
    const closed: string[] = [];
    const p = ports(dir, { closeSessions: id => closed.push(id) }).ports;
    const store = new AccountDeviceStore(dir, SERVER, p);
    store.commitList(list(["old"]));
    const id = store.rows()[0]!.id;
    const fault = spyOn(privateStateFs, "renameSync").mockImplementation(() => { throw new Error("disk full"); });
    try { expect(() => store.commitList(list(["new"], ["old"], 2))).toThrow("disk full"); }
    finally { fault.mockRestore(); }
    expect(closed).toEqual([id]);
    expect(store.live(id)).toBe(false);
    expect(new AccountDeviceStore(dir, SERVER, p).live(id)).toBe(false);
  });

  test("T35: a well-formed list drop closes only account-joined rows with no new marker and cannot give authority by account order", () => {
    const dir = stateDir();
    const { events, ports: p } = ports(dir);
    const store = new AccountDeviceStore(dir, SERVER, p);
    store.commitList(list(["k-1", "k-2", "k-3"]));
    clock.now += JOIN_HOLD_MS;
    for (const row of store.rows()) store.access(row.id);
    events.length = 0;

    const [one, two, three] = store.rows();
    const result = store.commitList({ ...list(["k-1", "k-3"], ["k-2"], 2, (name) => name !== "k-3") });
    expect(result).toEqual({ admitted: [], dropped: [keyOf("k-2"), keyOf("k-3")] });
    // sessions first, then the journal, then the file
    expect(events).toEqual([
      `close ${two!.id} list`, `close ${three!.id} list`,
    ]);
    expect(fileKeys(dir)).toEqual(["k-1"]);
    expect(store.live(one!.id)).toBe(true);
    for (const file of ["account-tombstones.json", "account-removed.json", "devices.json"]) expect({ file, exists: existsSync(join(dir, file)) }).toEqual({ file, exists: false });

    // named again by a later list: a new row with a new admission and a new hold, whatever its order says
    events.length = 0;
    expect(store.commitList(list(["k-1", "k-2"], [], 3)).admitted).toEqual([keyOf("k-2")]);
    expect(events).toEqual(["journal admit k-2 file=[k-1]"]);
    expect(store.live(two!.id)).toBe(true);
  });

  test("T35: a failed drop journal cannot keep omitted rows or their sessions", () => {
    const dir = stateDir();
    const closed: string[] = [];
    const store = new AccountDeviceStore(dir, SERVER, ports(dir, {
      closeSessions: id => { closed.push(id); },
      journal: entry => { if (entry.kind === "drop") throw new Error("journal unavailable"); },
    }).ports);
    store.commitList(list(["k-1", "k-2", "k-3"]));
    const omitted = store.rows().filter(row => row.key !== keyOf("k-2")).map(row => row.id);

    store.commitList(list(["k-2"], [], 2));
    expect({ closed, memory: store.rows().map(row => nameOf(row.key)), disk: fileKeys(dir) })
      .toEqual({ closed: omitted, memory: ["k-2"], disk: ["k-2"] });
  });

  test("T44: clearing binding or resetting identity drops account rows, but the last member leaving does not", () => {
    for (const reason of ["remove", "revoke_all", "identity_reset"] as const) {
      const dir = stateDir();
      const { events, ports: p } = ports(dir);
      const store = new AccountDeviceStore(dir, SERVER, p);
      store.commitList(list(["k-1", "k-2"]));
      events.length = 0;
      const ids = store.rows().map((row) => row.id);
      store.clear(reason);
      expect({ reason, events }).toEqual({ reason, events: [...(reason === "identity_reset" ? [] : ["journal drop k-1 file=[k-1,k-2]", "journal drop k-2 file=[k-1,k-2]"]), `close ${ids[0]} ${reason}`, `close ${ids[1]} ${reason}`] });
      expect(fileKeys(dir)).toEqual([]);
      expect(new AccountDeviceStore(dir, SERVER, p).rows()).toEqual([]);
    }

    // devices.json losing its last member row is no clear: the account rows stay
    const dir = stateDir();
    const { ports: p } = ports(dir);
    const store = new AccountDeviceStore(dir, SERVER, p);
    store.commitList(list(["k-1"]));
    rmSync(join(dir, "devices.json"), { force: true });
    expect(new AccountDeviceStore(dir, SERVER, p).rows().map((row) => nameOf(row.key))).toEqual(["k-1"]);
  });

  test("T49: an old binary ignores the separate account file", () => {
    const dir = stateDir();
    const store = new AccountDeviceStore(dir, SERVER, ports(dir).ports);
    store.commitList(list(["k-1"]));
    expect(existsSync(join(dir, "devices.json"))).toBe(false);
    const devices = new DeviceStore(dir);
    expect(devices.list(null, true)).toEqual([]);
    expect(devices.hasKey(keyOf("k-1"))).toBe(false);
  });

  test.if(process.platform !== "win32")("a link to a valid cache is refused rather than loaded or replaced", () => {
    const dir = stateDir(), other = stateDir();
    new AccountDeviceStore(other, SERVER, ports(other).ports).commitList(list(["linked"]));
    symlinkSync(join(other, ACCOUNT_DEVICES_FILE), join(dir, ACCOUNT_DEVICES_FILE));
    const store = new AccountDeviceStore(dir, SERVER, ports(dir).ports);
    expect(store.blocked()).not.toBeNull();
    expect(store.rows()).toEqual([]);
    expect(() => store.commitList(list([]))).toThrow();
    expect(fileKeys(other)).toEqual(["linked"]);
  });

  test("T34: a file for another relay identity or one that will not parse admits and serves nobody", () => {
    const dir = stateDir();
    new AccountDeviceStore(dir, SERVER, ports(dir).ports).commitList(list(["k-1"]));
    expect(new AccountDeviceStore(dir, "f".repeat(32), ports(dir).ports).rows()).toEqual([]);

    const bad = stateDir();
    writeFileSync(join(bad, ACCOUNT_DEVICES_FILE), "{not json");
    const broken = new AccountDeviceStore(bad, SERVER, ports(bad).ports);
    expect(broken.error).not.toBeNull();
    expect(() => broken.commitList(list(["k-1"]))).toThrow();
    expect(readFileSync(join(bad, ACCOUNT_DEVICES_FILE), "utf8")).toBe("{not json");
  });

  test("T34: the store answers Track A's deny path for its rows: by id, by key, and a removal that only persists and journals", () => {
    const dir = stateDir();
    const { events, ports: p } = ports(dir);
    const store = new AccountDeviceStore(dir, SERVER, p);
    store.commitList(list(["k-1", "k-2"]));
    events.length = 0;
    const [one, two] = store.rows();
    expect(store.row(one!.id)).toEqual(one!);
    expect(store.row("0".repeat(16))).toBeNull();
    expect(store.rowsByKey(keyOf("k-2"))).toEqual([two!]);
    expect(store.rowsByKey(keyOf("k-none"))).toEqual([]);
    store.removeRows([two!.id], "block");
    // the deny turn already closed the sessions: the store journals and writes, and closes nothing
    expect(events).toEqual(["journal drop k-2 file=[k-1,k-2]"]);
    expect(fileKeys(dir)).toEqual(["k-1"]);
    expect(store.row(two!.id)).toBeNull();
  });

  test("T44: a new relay identity ends the rows of the old one: their sessions close and the file holds none", () => {
    const dir = stateDir();
    const { ports: p } = ports(dir);
    const closed: string[] = [];
    let serverId: string | null = SERVER;
    const source = accountRowsFor(dir, () => serverId, { ...p, closeSessions: (id: string) => { closed.push(id); } });
    source.store()!.commitList(list(["k-1"]));
    const [row] = source.rows();
    serverId = "f".repeat(32);
    expect(source.rows()).toEqual([]);
    expect(closed).toEqual([row!.id]);
    expect(fileKeys(dir)).toEqual([]);
  });

  test("T44: a reader called back from the old rows' clear, as an identity changes, sees no rows and does not open the store again", () => {
    const dir = stateDir();
    let serverId: string | null = SERVER;
    const seen: (string | null)[] = [];
    let rowId: string | null = null;
    // what DeviceStore.listsAccountRow does when a write settles a waiting list notice (JoinNotices.settleListed)
    let read: () => void = () => {};
    const { ports: p } = ports(dir, { closeSessions: () => { read(); } });
    const source = accountRowsFor(dir, () => serverId, p);
    source.store()!.commitList(list(["k-1"]));
    rowId = source.rows()[0]!.id;
    read = () => { if (rowId !== null) seen.push(source.row(rowId)?.id ?? null); };
    serverId = "f".repeat(32);
    expect(source.rows()).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((id) => id === null)).toBe(true);
    expect(fileKeys(dir)).toEqual([]);
  });

  test("T44: a store opened for another relay identity empties the file at once", () => {
    const dir = stateDir();
    const { ports: p } = ports(dir);
    new AccountDeviceStore(dir, SERVER, p).commitList(list(["k-1"]));
    new AccountDeviceStore(dir, "f".repeat(32), p);
    expect(fileKeys(dir)).toEqual([]);
  });

});

describe("the names of the rows", () => {
  test("a row keeps the name it came in with: a later whole read of the snapshot names nothing anew", () => {
    const dir = stateDir();
    const store = new AccountDeviceStore(dir, SERVER, ports(dir).ports);
    const named = (label: string) => ({ ...list(["k-1"]), devices: list(["k-1"]).devices.map((entry) => ({ ...entry, label })) });
    store.commitList(named("Device"));
    expect(store.rows()[0]?.label).toBe("Device");
    store.commitList(named("Dana's tablet"));
    expect(store.rows()[0]?.label).toBe("Device");
  });
});

