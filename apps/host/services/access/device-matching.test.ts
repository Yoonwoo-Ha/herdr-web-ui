/**
 * Pins of how a credential finds its row, on a real store over a temp dir: a cookie that comes back (its own row only,
 * a first pairing's cookie confirmed once with the gate closing in the same write, then told), the last-seen writes and
 * how often they happen, a relay sign-in of a row, of a row that waits to link and of an account row (current, stale,
 * held, out of its list, changed while the proof is checked), what a session's row shows, and that a PC that fails
 * closed lets no credential in (S14, S19, S22, T54, T66).
 */
import { describe, expect, it, spyOn } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accountDeviceId } from "../../../../packages/crypto/account-records.ts";
import type { AccountRowSource } from "../../account/account-devices.ts";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { TestClock } from "../../../../packages/protocol/time.test-helpers.ts";
import type { StoredDevice } from "./device-registry.ts";
import { CODE_TTL_MS, DeviceStore, PAIRING_LINK_MS } from "./devices.ts";
import { useDeviceFiles, key, type Key, registry, hash, registryFile, rowOnDisk, unreadableRows } from "./device-store.fixture.ts";

const SERVER = "0123456789abcdef0123456789abcdef";
const ACCOUNT = "acct_1";
const LISTED_AT = "2026-11-01T00:00:00.000Z";
const HOLD_UNTIL = "2026-11-20T00:00:00.000Z";
/** A fixed noon, so a day's throttle never meets a midnight. */
const T = Date.UTC(2026, 10, 2, 12);
const iso = (at: number) => new Date(at).toISOString();

const { folder, recordWrites, restores } = useDeviceFiles("ovis-device-matching-");

/** A relay AUTH proof: `signer`'s signature over a fresh nonce and `serverId`. */
async function proof(signer: Key, serverId = SERVER): Promise<{ nonce: Uint8Array; signature: string }> {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const message = Buffer.concat([Buffer.from("ovis-relay-auth/1"), nonce, Buffer.from(serverId)]);
  return { nonce, signature: Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer.keys.privateKey, message)).toString("base64url") };
}

/** A cookie row whose token is `token`, made a day before T. */
function cookieRow(id: string, token: string, fields: Partial<StoredDevice> = {}): StoredDevice {
  return { id, label: id, role: "drive", token_hash: hash(token), created_at: iso(T - 86_400_000), last_seen_at: null, ...fields };
}

/** Watches what a store tells and writes: pairings (with what devices.json holds as each is told), codes that end. */
function watch(store: DeviceStore, dir: string) {
  const log: string[] = [];
  const fail = new Set<string>();
  store.onPaired((event, origin) => {
    const disk = existsSync(join(dir, "devices.json")) ? registryFile(dir).devices.map(row => row.label).join(",") : "none";
    log.push(`paired ${event.label} at ${event.enrolled_at} origin ${origin.join("+") || "-"} disk ${disk}`);
  });
  store.onPairingEnded(() => log.push("code ended"));
  recordWrites({ log, fail });
  return { log, fail };
}

type Name = "P" | "M" | "H" | "U";

interface AccountWorld {
  dir: string; pc: PcAccountState; store: DeviceStore; rows: AccountRowSource; log: string[]; fail: Set<string>;
  ids: Record<Name | "L1" | "LX", string>; keys: Record<Name | "L1" | "LX", Key>;
}

/**
 * A PC in ACCOUNT with the release flag on: P, a pairing made on this PC (cookie token "tP"); M, a member the list
 * names (LM); H, a held member the list names (LH); U, a held member the list does not name. The account's rows: L1,
 * live, and LX, in its join hold until HOLD_UNTIL.
 */
async function accountWorld(accountBlocked: string | null = null, listedAccount = ACCOUNT): Promise<AccountWorld> {
  const dir = folder();
  const pc = PcAccountState.open(dir);
  pc.migrate(ACCOUNT, true);
  const keys = { P: await key(), M: await key(), H: await key(), U: await key(), L1: await key(), LX: await key() };
  const ids = { P: "a0a0a0a0a0a0a0a0", M: "b0b0b0b0b0b0b0b0", H: "c0c0c0c0c0c0c0c0", U: "d0d0d0d0d0d0d0d0", L1: accountDeviceId(SERVER, keys.L1.spki), LX: accountDeviceId(SERVER, keys.LX.spki) };
  const made = (day: number) => iso(Date.UTC(2026, 9, day));
  const row = (name: Name, day: number, fields: Partial<StoredDevice>): StoredDevice => ({ id: ids[name], label: name, role: "drive",
    token_hash: hash(`t${name}`), relay_public_key: keys[name].spki, created_at: made(day), last_seen_at: null, ...fields });
  const member = (day: number) => ({ account: ACCOUNT, added_by: ids.P, origin: pc.admit("remote", "member", keys.P.spki, Date.parse(made(day))) });
  registry(dir, [
    row("P", 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
    row("M", 2, member(2)),
    row("H", 3, { ...member(3), held: "1".repeat(32) }),
    row("U", 4, { ...member(4), held: "2".repeat(32) }),
  ], made(1));
  const listedRow = (k: Key, no: number, label: string, state: "live" | "hold", holdUntil: string | null) => ({
    id: accountDeviceId(SERVER, k.spki), key: k.spki, no, label,
    origin: { from: "remote", how: "list", by: null, admit_no: no, at: LISTED_AT }, confirmed_at: LISTED_AT, last_signin_day: null, state, hold_until: holdUntil,
  });
  writeFileSync(join(dir, "account-devices.json"), JSON.stringify({ v: 1, account: listedAccount, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1,
    devices: [listedRow(keys.L1, 1, "L1", "live", null), listedRow(keys.M, 2, "LM", "live", null), listedRow(keys.H, 3, "LH", "live", null), listedRow(keys.LX, 4, "LX", "hold", HOLD_UNTIL)] }), { mode: 0o600 });
  let rows: AccountRowSource | null = null;
  const store = new DeviceStore(dir, null, accountBlocked, { pc, joinedRows: devices => (rows = deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, devices, () => false)) });
  const log: string[] = [];
  const fail = new Set<string>();
  recordWrites({ log, fail });
  return { dir, pc, store, rows: rows!, log, fail, ids, keys };
}

const listedDay = (dir: string, id: string) =>
  (JSON.parse(readFileSync(join(dir, "account-devices.json"), "utf8")) as { devices: { id: string; last_signin_day: string | null }[] }).devices.find(row => row.id === id)?.last_signin_day;

describe("a cookie that comes back (match)", () => {
  it("confirms a first pairing's cookie in one write with the gate closed at its making, ends a code the open LAN started, then tells it; its siblings match nothing after", () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const a = store.pair(store.startPairing(T).code, "A", "drive", T, ["k1"])!;
    const b = store.pair(store.startPairing(T + 1).code, "B", "drive", T + 1)!;
    store.startPairing(T + 2, { remote: false, startedBy: null, memberRequired: false, open: true });
    const { log } = watch(store, dir);
    expect(store.gated).toBe(false);
    expect(store.match(a.token, T + 5)).toEqual({ id: a.device.id, label: "A", role: "drive" });
    expect(log).toEqual(["write devices.json", "code ended", `paired A at ${iso(T + 5)} origin k1 disk A`]);
    expect(registryFile(dir)).toEqual({ gate_closed_at: iso(T), devices: [{ id: a.device.id, label: "A", role: "drive", token_hash: hash(a.token), created_at: iso(T), last_seen_at: iso(T + 5) }] });
    expect(store.gated).toBe(true);
    expect(store.pairingId()).toBeNull();
    expect(store.match(b.token, T + 6)).toBeNull();
    // the cookie again, within a minute of its write: nothing more is written or told
    expect(store.match(a.token, T + 7)).toEqual({ id: a.device.id, label: "A", role: "drive" });
    expect(log).toHaveLength(3);
  });

  it("keeps a code this PC started when the first cookie comes back", () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const a = store.pair(store.startPairing(T).code, "A", "drive", T)!;
    const own = store.startPairing(T + 1);
    const { log } = watch(store, dir);
    expect(store.match(a.token, T + 2)?.id).toBe(a.device.id);
    expect(log).toEqual(["write devices.json", `paired A at ${iso(T + 2)} origin - disk A`]);
    expect(store.pairingId()).not.toBeNull();
    expect(store.gated).toBe(true);
    expect(store.pair(own.code, "Tablet", "drive", T + 3)).not.toBeNull();
  });

  it("matches nothing and writes nothing for a first cookie past its ten minutes, a wrong token, an empty one or none", () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const a = store.pair(store.startPairing(T).code, "A", "drive", T)!;
    const { log } = watch(store, dir);
    expect(store.match("f".repeat(64), T + 1)).toBeNull();
    expect(store.match("", T + 1)).toBeNull();
    expect(store.match(undefined, T + 1)).toBeNull();
    expect(store.match(a.token, T + CODE_TTL_MS + 1)).toBeNull();
    // once past its time it is gone, also at a time within it
    expect(store.match(a.token, T + 1)).toBeNull();
    expect(log).toEqual([]);
    expect(existsSync(join(dir, "devices.json"))).toBe(false);
    expect(store.gated).toBe(false);
    expect(store.list(null)).toEqual([]);
    expect(new DeviceStore(dir).gated).toBe(false);
  });

  it("lets a first cookie in only once its write landed: a failed write tells nothing and leaves the cookie to come back", () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const a = store.pair(store.startPairing(T).code, "A", "drive", T)!;
    const { log, fail } = watch(store, dir);
    fail.add("devices.json");
    expect(() => store.match(a.token, T + 1)).toThrow("EIO");
    expect(log).toEqual(["fail devices.json"]);
    expect(store.gated).toBe(false);
    fail.clear();
    expect(store.match(a.token, T + 2)?.id).toBe(a.device.id);
    expect(log).toEqual(["fail devices.json", "write devices.json", `paired A at ${iso(T + 2)} origin - disk A`]);
  });

  it("with the release flag on, numbers the first cookie as this PC admits it, and lets none in while the PC fails closed", () => {
    const dir = folder();
    const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
    const a = store.pair(store.startPairing(T).code, "A", "drive", T)!;
    expect(store.match(a.token, T + 1)?.id).toBe(a.device.id);
    // the first number this PC gives, at the moment the cookie came back
    expect(rowOnDisk(dir, a.device.id)?.origin).toEqual({ from: "remote", how: "code", by: null, admit_no: 1, at: iso(T + 1) });

    const closed = folder();
    const shut = new DeviceStore(closed, null, null, { pc: PcAccountState.open(closed) });
    const b = shut.pair(shut.startPairing(T).code, "B", "drive", T)!;
    const { log } = watch(shut, closed);
    shut.attachAccountRows(unreadableRows);
    expect(shut.match(b.token, T + 1)).toBeNull();
    expect(log).toEqual([]);
    expect(existsSync(join(closed, "devices.json"))).toBe(false);
  });

  it("matches a paired cookie to its own row only, writes its last seen at most once a minute, and lets it in when that write fails", () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA"), cookieRow("b1b1b1b1b1b1b1b1", "tB"), cookieRow("e1e1e1e1e1e1e1e1", "")]);
    const store = new DeviceStore(dir);
    const { log, fail } = watch(store, dir);
    // an empty cookie opens nothing, not even a row whose hash is of the empty string
    expect(store.match("", T)).toBeNull();
    expect(store.match("tA", T)).toEqual({ id: "a1a1a1a1a1a1a1a1", label: "a1a1a1a1a1a1a1a1", role: "drive" });
    expect(store.match("tB", T)).toEqual({ id: "b1b1b1b1b1b1b1b1", label: "b1b1b1b1b1b1b1b1", role: "drive" });
    expect(log).toEqual(["write devices.json", "write devices.json"]);
    expect(rowOnDisk(dir, "a1a1a1a1a1a1a1a1")?.last_seen_at).toBe(iso(T));
    expect(store.match("tA", T + 59_999)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log).toHaveLength(2);
    expect(store.match("tA", T + 60_000)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log).toHaveLength(3);
    expect(rowOnDisk(dir, "a1a1a1a1a1a1a1a1")?.last_seen_at).toBe(iso(T + 60_000));
    expect(rowOnDisk(dir, "b1b1b1b1b1b1b1b1")?.last_seen_at).toBe(iso(T));
    fail.add("devices.json");
    expect(store.match("tA", T + 200_000)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log.at(-1)).toBe("fail devices.json");
    expect(rowOnDisk(dir, "a1a1a1a1a1a1a1a1")?.last_seen_at).toBe(iso(T + 60_000));
  });

  it("writes no last seen on a store that may change nothing, and still lets its devices in", () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA")]);
    const store = new DeviceStore(dir, "blocked: another state dir could not be merged");
    const { log } = watch(store, dir);
    expect(store.match("tA", T)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log).toEqual([]);
  });

  it("matches nothing for a revoked cookie, a stale row's cookie or a held member's cookie its list does not name", async () => {
    const dir = folder();
    registry(dir, [cookieRow("a1a1a1a1a1a1a1a1", "tA"), cookieRow("b1b1b1b1b1b1b1b1", "tB")]);
    const store = new DeviceStore(dir);
    store.revoke("a1a1a1a1a1a1a1a1");
    expect(store.match("tA", T)).toBeNull();
    expect(store.match("tB", T)?.id).toBe("b1b1b1b1b1b1b1b1");

    // account records refused: the start leaves a row and its key's newer tombstone as they are, and the row is stale
    const staleDir = folder();
    const k = await key();
    registry(staleDir, [cookieRow("c1c1c1c1c1c1c1c1", "tK", { relay_public_key: k.spki }), cookieRow("d1d1d1d1d1d1d1d1", "tD")]);
    writeFileSync(join(staleDir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: k.spki, account: "", record_id: "local", removed_at: iso(T - 1000) }] }), { mode: 0o600 });
    const stale = new DeviceStore(staleDir, null, "account records refused");
    const { log } = watch(stale, staleDir);
    expect(stale.match("tK", T)).toBeNull();
    expect(stale.sessionRow("c1c1c1c1c1c1c1c1")).toBeNull();
    expect(log).toEqual([]);
    expect(stale.match("tD", T)?.id).toBe("d1d1d1d1d1d1d1d1");

    const world = await accountWorld();
    expect(world.store.match("tU", T)).toBeNull();
    expect(world.store.match("tH", T)?.id).toBe(world.ids.H);
    expect(world.store.match("tP", T)?.id).toBe(world.ids.P);
  });

  it("writes the last seen of a row carried from the account it left once a day, whatever the minute", () => {
    const dir = folder();
    registry(dir, [
      cookieRow("a1a1a1a1a1a1a1a1", "tA", { before_move: { account: "acct_old", at: iso(T - 86_400_000), listed: true } }),
      cookieRow("b1b1b1b1b1b1b1b1", "tB", { before_move: { account: "acct_old", at: iso(T - 86_400_000), listed: true, last_signin_day: "9999-12-31" } }),
      cookieRow("c1c1c1c1c1c1c1c1", "tC", { before_move: { account: "acct_old", at: iso(T - 86_400_000), listed: true } }),
    ]);
    const store = new DeviceStore(dir);
    const { log } = watch(store, dir);
    expect(store.match("tA", T)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log).toEqual(["write devices.json"]);
    expect(store.match("tA", T + 1000)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log).toHaveLength(1);
    expect(store.match("tA", T + 86_400_000)?.id).toBe("a1a1a1a1a1a1a1a1");
    expect(log).toHaveLength(2);
    expect(rowOnDisk(dir, "a1a1a1a1a1a1a1a1")?.last_seen_at).toBe(iso(T + 86_400_000));
    // a day its account already saw it is no new day
    expect(store.match("tB", T)?.id).toBe("b1b1b1b1b1b1b1b1");
    expect(log).toHaveLength(2);
    // each request of its session is its use too
    expect(store.sessionRow("c1c1c1c1c1c1c1c1")).toEqual({ role: "drive", key: undefined, provisional: false });
    expect(log).toHaveLength(3);
    expect(rowOnDisk(dir, "c1c1c1c1c1c1c1c1")?.last_seen_at).not.toBeNull();
  });
});

describe("a relay sign-in of a row (matchRelay)", () => {
  async function keyed() {
    const dir = folder();
    const [r, s, other] = [await key(), await key(), await key()];
    registry(dir, [
      cookieRow("a2a2a2a2a2a2a2a2", "tR", { relay_public_key: r.spki }),
      cookieRow("b2b2b2b2b2b2b2b2", "tS", { relay_public_key: s.spki }),
      cookieRow("c2c2c2c2c2c2c2c2", "tC"),
    ]);
    const store = new DeviceStore(dir);
    return { dir, store, r, s, other, ...watch(store, dir) };
  }

  it("signs a row in by its own key and writes its last seen; a wrong key, another row's id, a cookie row, an unknown id or another server sign nothing in", async () => {
    const { dir, store, r, s, log } = await keyed();
    const signedR = await proof(r);
    expect(await store.matchRelay("a2a2a2a2a2a2a2a2", signedR.nonce, signedR.signature, SERVER, T)).toEqual({ id: "a2a2a2a2a2a2a2a2", label: "a2a2a2a2a2a2a2a2", role: "drive" });
    expect(log).toEqual(["write devices.json"]);
    expect(rowOnDisk(dir, "a2a2a2a2a2a2a2a2")?.last_seen_at).toBe(iso(T));
    const signedS = await proof(s);
    expect(await store.matchRelay("a2a2a2a2a2a2a2a2", signedS.nonce, signedS.signature, SERVER, T + 120_000)).toBeNull();
    const again = await proof(r);
    expect(await store.matchRelay("b2b2b2b2b2b2b2b2", again.nonce, again.signature, SERVER, T + 120_000)).toBeNull();
    expect(await store.matchRelay("c2c2c2c2c2c2c2c2", again.nonce, again.signature, SERVER, T + 120_000)).toBeNull();
    expect(await store.matchRelay("ffffffffffffffff", again.nonce, again.signature, SERVER, T + 120_000)).toBeNull();
    const elsewhere = await proof(r, "fedcba9876543210fedcba9876543210");
    expect(await store.matchRelay("a2a2a2a2a2a2a2a2", elsewhere.nonce, elsewhere.signature, SERVER, T + 120_000)).toBeNull();
    expect(log).toEqual(["write devices.json"]);
    // within a minute of the last write nothing is written
    const soon = await proof(r);
    expect(await store.matchRelay("a2a2a2a2a2a2a2a2", soon.nonce, soon.signature, SERVER, T + 30_000)).not.toBeNull();
    expect(log).toEqual(["write devices.json"]);
  });

  it("ends a sign-in whose row was revoked or given a new role while its proof was checked; a new label goes on", async () => {
    const { store, r, s } = await keyed();
    const signedR = await proof(r);
    const revoked = store.matchRelay("a2a2a2a2a2a2a2a2", signedR.nonce, signedR.signature, SERVER, T);
    store.revoke("a2a2a2a2a2a2a2a2");
    expect(await revoked).toBeNull();
    const signedS = await proof(s);
    const demoted = store.matchRelay("b2b2b2b2b2b2b2b2", signedS.nonce, signedS.signature, SERVER, T);
    store.update("b2b2b2b2b2b2b2b2", { role: "watch" });
    expect(await demoted).toBeNull();
    const renamedProof = await proof(s);
    const renamed = store.matchRelay("b2b2b2b2b2b2b2b2", renamedProof.nonce, renamedProof.signature, SERVER, T);
    store.update("b2b2b2b2b2b2b2b2", { label: "Renamed" });
    expect(await renamed).toEqual({ id: "b2b2b2b2b2b2b2b2", label: "Renamed", role: "watch" });
  });

  it("signs in no stale row, no held member its list does not name, and none while the PC fails closed, also when it turns so during the proof", async () => {
    const staleDir = folder();
    const k = await key();
    registry(staleDir, [cookieRow("c1c1c1c1c1c1c1c1", "tK", { relay_public_key: k.spki })]);
    writeFileSync(join(staleDir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: k.spki, account: "", record_id: "local", removed_at: iso(T - 1000) }] }), { mode: 0o600 });
    const stale = new DeviceStore(staleDir, null, "account records refused");
    const signedK = await proof(k);
    expect(await stale.matchRelay("c1c1c1c1c1c1c1c1", signedK.nonce, signedK.signature, SERVER, T)).toBeNull();

    const world = await accountWorld();
    const signedU = await proof(world.keys.U);
    expect(await world.store.matchRelay(world.ids.U, signedU.nonce, signedU.signature, SERVER, T)).toBeNull();
    const signedH = await proof(world.keys.H);
    expect(await world.store.matchRelay(world.ids.H, signedH.nonce, signedH.signature, SERVER, T)).toEqual({ id: world.ids.H, label: "H", role: "drive" });
    const signedP = await proof(world.keys.P);
    const turning = world.store.matchRelay(world.ids.P, signedP.nonce, signedP.signature, SERVER, T);
    world.store.attachAccountRows(unreadableRows);
    expect(await turning).toBeNull();
    expect(world.store.match("tP", T)).toBeNull();
    const again = await proof(world.keys.P);
    expect(await world.store.matchRelay(world.ids.P, again.nonce, again.signature, SERVER, T)).toBeNull();
    expect(world.store.sessionRow(world.ids.P)).toBeNull();
  });

  it("checks no proof on a PC that fails closed already, and checks one for the same key while it is open", async () => {
    const world = await accountWorld();
    const verify = spyOn(crypto.subtle, "verify");
    restores.push(() => verify.mockRestore());
    const open = await proof(world.keys.P);
    expect(await world.store.matchRelay(world.ids.P, open.nonce, open.signature, SERVER, T)).toEqual({ id: world.ids.P, label: "P", role: "drive" });
    expect(verify).toHaveBeenCalledTimes(1);
    world.store.attachAccountRows(unreadableRows);
    const closed = await proof(world.keys.P);
    expect(await world.store.matchRelay(world.ids.P, closed.nonce, closed.signature, SERVER, T)).toBeNull();
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("signs a row that waits to link in to watch by the key its pairing named, writing nothing; not once its time is over, also during the proof", async () => {
    const dir = folder();
    const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
    const clock = new TestClock();
    store.useClock(clock);
    const [w, other] = [await key(), await key()];
    const waiting = store.pairRelay(store.pairingForNoAccount().code, "Phone", w.spki)!.device;
    const { log } = watch(store, dir);
    expect(store.sessionRow(waiting.id)).toEqual({ role: "watch", key: w.spki, provisional: true });
    const signed = await proof(w);
    expect(await store.matchRelay(waiting.id, signed.nonce, signed.signature, SERVER, T)).toEqual({ id: waiting.id, label: "Phone", role: "watch" });
    const wrong = await proof(other);
    expect(await store.matchRelay(waiting.id, wrong.nonce, wrong.signature, SERVER, T)).toBeNull();
    expect(log).toEqual([]);
    const late = await proof(w);
    const timing = store.matchRelay(waiting.id, late.nonce, late.signature, SERVER, T);
    clock.advance(PAIRING_LINK_MS);
    expect(await timing).toBeNull();
    const after = await proof(w);
    expect(await store.matchRelay(waiting.id, after.nonce, after.signature, SERVER, T)).toBeNull();
    expect(store.sessionRow(waiting.id)).toBeNull();
  });
});

describe("a relay sign-in of an account row (matchAccountRelay)", () => {
  it("signs a listed row in to drive and notes its use; a wrong key, a short nonce or a malformed signature learn nothing", async () => {
    const world = await accountWorld();
    const { store, ids, keys, dir } = world;
    expect(listedDay(dir, ids.L1)).toBeNull();
    const signed = await proof(keys.L1);
    expect(await store.matchAccountRelay(ids.L1, signed.nonce, signed.signature, SERVER)).toEqual({ match: { id: ids.L1, label: "L1", role: "drive" } });
    expect(listedDay(dir, ids.L1)).not.toBeNull();
    const wrong = await proof(keys.M);
    expect(await store.matchAccountRelay(ids.L1, wrong.nonce, wrong.signature, SERVER)).toBeNull();
    const good = await proof(keys.L1);
    expect(await store.matchAccountRelay(ids.L1, good.nonce.slice(0, 31), good.signature, SERVER)).toBeNull();
    expect(await store.matchAccountRelay(ids.L1, good.nonce, `${good.signature.slice(0, 85)}!`, SERVER)).toBeNull();
    expect(await store.matchAccountRelay("ffffffffffffffff", good.nonce, good.signature, SERVER)).toBeNull();
  });

  it("refuses a row in its join hold, with its hold time, once its key is proved, and tells a wrong key nothing", async () => {
    const { store, ids, keys } = await accountWorld();
    const signed = await proof(keys.LX);
    expect(await store.matchAccountRelay(ids.LX, signed.nonce, signed.signature, SERVER)).toEqual({ refused: { refused: "not_listed" }, holdUntil: HOLD_UNTIL });
    expect(store.sessionRow(ids.LX)).toBeNull();
    const wrong = await proof(keys.L1);
    expect(await store.matchAccountRelay(ids.LX, wrong.nonce, wrong.signature, SERVER)).toBeNull();
  });

  it("signs in a held member while its list names its key, and no member out of its hold, nor a held one the list does not name", async () => {
    const { store, ids, keys } = await accountWorld();
    const signedH = await proof(keys.H);
    expect(await store.matchAccountRelay(ids.H, signedH.nonce, signedH.signature, SERVER)).toEqual({ match: { id: ids.H, label: "H", role: "drive" } });
    const signedU = await proof(keys.U);
    expect(await store.matchAccountRelay(ids.U, signedU.nonce, signedU.signature, SERVER)).toBeNull();
    const signedM = await proof(keys.M);
    expect(await store.matchAccountRelay(ids.M, signedM.nonce, signedM.signature, SERVER)).toBeNull();
    const signedP = await proof(keys.P);
    expect(await store.matchAccountRelay(ids.P, signedP.nonce, signedP.signature, SERVER)).toBeNull();
  });

  it("checks no proof for a listed row of an account this PC is not in, on a PC that is otherwise open, and checks one for a live row", async () => {
    const other = await accountWorld(null, "acct_other");
    expect(other.store.accountError).toBeNull();
    expect(other.store.failsClosed).toBe(false);
    const verify = spyOn(crypto.subtle, "verify");
    restores.push(() => verify.mockRestore());
    const stale = await proof(other.keys.L1);
    expect(await other.store.matchAccountRelay(other.ids.L1, stale.nonce, stale.signature, SERVER)).toBeNull();
    expect(verify).toHaveBeenCalledTimes(0);
    expect(listedDay(other.dir, other.ids.L1)).toBeNull();
    const live = await accountWorld();
    const signed = await proof(live.keys.L1);
    expect(await live.store.matchAccountRelay(live.ids.L1, signed.nonce, signed.signature, SERVER)).toEqual({ match: { id: live.ids.L1, label: "L1", role: "drive" } });
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("signs in no row removed while its proof is checked, none while account records are refused, and none without account rows", async () => {
    const world = await accountWorld();
    const signed = await proof(world.keys.L1);
    const removed = world.store.matchAccountRelay(world.ids.L1, signed.nonce, signed.signature, SERVER);
    world.rows.removeRows([world.ids.L1], "remove");
    expect(await removed).toBeNull();

    const refused = await accountWorld("account records refused");
    const signedL = await proof(refused.keys.L1);
    expect(await refused.store.matchAccountRelay(refused.ids.L1, signedL.nonce, signedL.signature, SERVER)).toBeNull();
    const signedH = await proof(refused.keys.H);
    expect(await refused.store.matchAccountRelay(refused.ids.H, signedH.nonce, signedH.signature, SERVER)).toBeNull();

    const bare = await accountWorld();
    bare.store.attachAccountRows(null);
    const signedBare = await proof(bare.keys.H);
    expect(await bare.store.matchAccountRelay(bare.ids.H, signedBare.nonce, signedBare.signature, SERVER)).toBeNull();
  });
});

describe("a session's row (sessionRow)", () => {
  it("shows a device and a listed row with their role and key and notes the listed row's use; no held member its list does not name, no row out of its list, no unknown row", async () => {
    const { store, ids, keys, dir, log } = await accountWorld();
    expect(store.sessionRow(ids.P)).toEqual({ role: "drive", key: keys.P.spki, provisional: false });
    expect(store.sessionRow(ids.M)).toEqual({ role: "drive", key: keys.M.spki, provisional: false });
    expect(store.sessionRow(ids.H)).toEqual({ role: "drive", key: keys.H.spki, provisional: false });
    expect(store.sessionRow(ids.U)).toBeNull();
    expect(log).toEqual([]);
    expect(listedDay(dir, ids.L1)).toBeNull();
    expect(store.sessionRow(ids.L1)).toEqual({ role: "drive", key: keys.L1.spki, provisional: false });
    expect(listedDay(dir, ids.L1)).not.toBeNull();
    expect(store.sessionRow(ids.LX)).toBeNull();
    expect(store.sessionRow("ffffffffffffffff")).toBeNull();
  });

  it("shows no row while the PC fails closed", async () => {
    const { store, ids } = await accountWorld("account records refused");
    for (const id of Object.values(ids)) expect(store.sessionRow(id)).toBeNull();
  });
});
