/**
 * Pins of the admission and sign-in checks, on a real store over a temp dir: the admission guard's verdicts (closed,
 * revoked, untrusted) and who they spare, who may speak for a row (its own leave, a join hold, a catch-up wait, an
 * account the list does not name, a service binding not yet listed, an untrusted pairing time), which members still
 * get in (held members, members only the account's list stands behind, the cache older releases kept), vouched peer
 * PC sessions, who may revoke whom, the binding a first link writes, keeps or takes back, the number a row admitted
 * now carries, the account approvers, and that a PC that fails closed lets nobody speak, sign or be admitted.
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, type PathLike, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { accountDeviceId, exportAccountKey } from "../../../../packages/crypto/account-records.ts";
import type { AccessAnswer, AccountRow, AccountRowSource, ListCommit } from "../../account/account-devices.ts";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import type { Access } from "./access.ts";
import type { StoredDevice } from "./device-registry.ts";
import { type ConfirmProof, DeviceStore } from "./devices.ts";

const SERVER = "0123456789abcdef0123456789abcdef";
const ACCOUNT = "acct_1";
const OTHER = "acct_2";
const LISTED_AT = "2026-11-01T00:00:00.000Z";
const T = Date.UTC(2026, 10, 2, 12);
const iso = (at: number) => new Date(at).toISOString();
const made = (day: number) => iso(Date.UTC(2026, 9, day));
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

const dirs: string[] = [];
const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-device-admission-"));
  dirs.push(dir);
  return dir;
}

interface Key { spki: string }
async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { spki: await exportAccountKey(keys.publicKey) };
}

/** The real rename, taken before any spy. */
const rename = privateStateFs.renameSync;

/** Every private-state write, by file, in order; the write numbered n of a file in `failAt` fails as a full disk would. */
function recordWrites(failAt: ReadonlyMap<string, number> = new Map()): string[] {
  const log: string[] = [];
  const seen = new Map<string, number>();
  const spy = spyOn(privateStateFs, "renameSync").mockImplementation((from: PathLike, to: PathLike) => {
    const file = basename(String(to));
    const n = (seen.get(file) ?? 0) + 1;
    seen.set(file, n);
    if (failAt.get(file) === n) {
      log.push(`fail ${file}`);
      throw Object.assign(new Error(`EIO: planted write failure, ${file}`), { code: "EIO" });
    }
    rename(from, to);
    log.push(`write ${file}`);
  });
  restores.push(() => spy.mockRestore());
  return log;
}

const registryFile = (dir: string) => JSON.parse(readFileSync(join(dir, "devices.json"), "utf8")) as { gate_closed_at: string | null; devices: StoredDevice[] };
const rowOnDisk = (dir: string, id: string) => registryFile(dir).devices.find(row => row.id === id);
const registry = (dir: string, devices: StoredDevice[]) =>
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: devices[0]?.created_at ?? made(1), devices }), { mode: 0o600 });
const pcFile = (dir: string) => JSON.parse(readFileSync(join(dir, "account-pc.json"), "utf8")) as { binding: Record<string, unknown> | null; first: unknown; others_ever: boolean };

function row(id: string, k: Key | undefined, day: number, fields: Partial<StoredDevice> = {}): StoredDevice {
  return { id, label: id.slice(0, 2), role: "drive", token_hash: hash(id), ...(k === undefined ? {} : { relay_public_key: k.spki }), created_at: made(day), last_seen_at: null, ...fields };
}

/** An account-row source that says the account state cannot be read: the store fails closed with the flag on. */
const unreadableRows = { blocked: () => "account rows unreadable", missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [] } as unknown as AccountRowSource;

const listedRow = (k: Key, no: number, label: string, held = false) => ({
  id: accountDeviceId(SERVER, k.spki), key: k.spki, no, label,
  origin: { from: "remote", how: "list", by: null, admit_no: no, at: LISTED_AT }, confirmed_at: LISTED_AT, last_signin_day: null,
  state: held ? "hold" : "live", hold_until: held ? "2026-11-20T00:00:00.000Z" : null,
});

/**
 * A PC with the release flag on in `account` (none: in no account), its rows made by `rows` with numbers from its own
 * account file, and, when `listed` names an account, that account's list of `listedKeys` read through the real account rows.
 */
function world(account: string | null, rows: (pc: PcAccountState) => StoredDevice[], options: { listed?: string; listedKeys?: Key[]; heldKeys?: Key[]; accountBlocked?: string; sibling?: (row: StoredDevice) => boolean } = {}) {
  const dir = folder();
  const pc = PcAccountState.open(dir);
  pc.migrate(account, false);
  const devices = rows(pc);
  if (devices.length) registry(dir, devices);
  let source: AccountRowSource | null = null;
  if (options.listed !== undefined) {
    writeFileSync(join(dir, "account-devices.json"), JSON.stringify({ v: 1, account: options.listed, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1,
      devices: [...(options.listedKeys ?? []).map((k, i) => listedRow(k, i + 1, `L${i + 1}`)),
        ...(options.heldKeys ?? []).map((k, i) => listedRow(k, (options.listedKeys?.length ?? 0) + i + 1, `H${i + 1}`, true))] }), { mode: 0o600 });
  }
  const store = new DeviceStore(dir, null, options.accountBlocked ?? null, {
    pc, ...(options.listed === undefined ? {} : { joinedRows: (devices: DeviceStore) => (source = deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, devices, () => false)) }),
    ...(options.sibling === undefined ? {} : { siblingLegacyCredential: options.sibling }),
  });
  return { dir, pc, store, rows: source as AccountRowSource | null };
}

const I = { P: "a0a0a0a0a0a0a0a0", A: "a1a1a1a1a1a1a1a1", M: "b0b0b0b0b0b0b0b0", H: "c0c0c0c0c0c0c0c0", U: "d0d0d0d0d0d0d0d0", N: "e0e0e0e0e0e0e0e0", A2: "f0f0f0f0f0f0f0f0", V: "f1f1f1f1f1f1f1f1" } as const;
type Name = keyof typeof I;

/**
 * A PC in ACCOUNT with the account's list read: P, a pairing made here in no account; A, a pairing made here that is a
 * member; M, a member the list names; H, a held member the list names; U, a held member it does not; N, a member it
 * does not name; A2, a device a member approved for the account, in none; V, a PC a member vouched for (watch, by
 * digits). The list: L1 (no row here), M and H live, and N in its hold (listed, not live).
 */
async function accountWorld(options: { listed?: string; accountBlocked?: string } = {}) {
  const keys = { P: await key(), A: await key(), M: await key(), H: await key(), U: await key(), N: await key(), A2: await key(), V: await key(), L1: await key() };
  const w = world(ACCOUNT, pc => {
    const member = (day: number) => ({ account: ACCOUNT, added_by: I.P, origin: pc.admit("remote", "member", keys.P.spki, Date.parse(made(day))) });
    return [
      row(I.P, keys.P, 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
      row(I.A, keys.A, 2, { account: ACCOUNT, origin: pc.admit("pc", "code", null, Date.parse(made(2))) }),
      row(I.M, keys.M, 3, member(3)),
      row(I.H, keys.H, 4, { ...member(4), held: "1".repeat(32) }),
      row(I.U, keys.U, 5, { ...member(5), held: "2".repeat(32) }),
      row(I.N, keys.N, 6, member(6)),
      row(I.A2, keys.A2, 7, { added_by: I.M, member_approved_in: ACCOUNT, origin: pc.admit("remote", "member", keys.M.spki, Date.parse(made(7))) }),
      row(I.V, keys.V, 8, { role: "watch", member_approved_in: ACCOUNT, origin: pc.admit("remote", "digits", keys.M.spki, Date.parse(made(8))) }),
    ];
  }, { listed: options.listed ?? ACCOUNT, listedKeys: [keys.L1, keys.M, keys.H], heldKeys: [keys.N], ...(options.accountBlocked === undefined ? {} : { accountBlocked: options.accountBlocked }) });
  return { ...w, rows: w.rows!, keys, l1: accountDeviceId(SERVER, keys.L1.spki), lh: accountDeviceId(SERVER, keys.H.spki), ln: accountDeviceId(SERVER, keys.N.spki) };
}

const proofOf = (k: Key): ConfirmProof => ({ codeId: "c".repeat(32), key: k.spki, source: "screen" });

describe("the admission guard (admits, keptOut, admitsFromList)", () => {
  it("with the release flag off admits every key, a revoked one and a cookie included, while a list read never takes a revoked key", async () => {
    const dir = folder();
    const x = await key();
    const k = await key();
    writeFileSync(join(dir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: x.spki, account: ACCOUNT, record_id: "local", removed_at: iso(T - 1000) }] }), { mode: 0o600 });
    const store = new DeviceStore(dir);
    expect(store.isTombstoned(x.spki)).toBe(true);
    expect(store.keptOut(x.spki)).toBeNull();
    expect(store.admits(x.spki)).toBe(true);
    expect(store.admits(undefined)).toBe(true);
    expect(store.admitsFromList(x.spki)).toBe(false);
    expect(store.admitsFromList(k.spki)).toBe(true);
    // account state that cannot be trusted closes nothing while the flag is off
    const blocked = new DeviceStore(folder(), null, "a sibling's tombstones could not be merged");
    expect(blocked.accountError).not.toBeNull();
    expect(blocked.keptOut(k.spki)).toBeNull();
    expect(blocked.admits(k.spki)).toBe(true);
  });

  it("with the flag on keeps a revoked key out but for a pairing approved here, and a row's untrusted pairing time but for a confirm", async () => {
    const x = await key();
    const q = await key();
    const r = await key();
    const k = await key();
    const w = world(null, pc => [
      row(I.P, r, 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
      row(I.U, q, 2, { untrusted_created_at: made(2), origin: pc.admit("pc", "code", null, Date.parse(made(2))) }),
    ]);
    writeFileSync(join(w.dir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: [{ key: x.spki, account: "", record_id: "local", removed_at: iso(T - 1000) }] }), { mode: 0o600 });
    const store = new DeviceStore(w.dir, null, null, { pc: w.pc });
    expect(store.isTombstoned(x.spki)).toBe(true);
    expect(store.keptOut(x.spki)).toBe("revoked");
    expect(store.keptOut(x.spki, { pairingHere: true })).toBeNull();
    expect(store.admits(x.spki)).toBe(false);
    expect(store.admits(x.spki, proofOf(x))).toBe(false);
    expect(store.admits(x.spki, undefined, { pairingHere: true })).toBe(true);
    expect(store.admitsFromList(x.spki)).toBe(false);

    expect(store.keptOut(q.spki)).toBe("untrusted");
    expect(store.keptOut(q.spki, { pairingHere: true })).toBeNull();
    expect(store.admits(q.spki)).toBe(false);
    expect(store.admits(q.spki, proofOf(q))).toBe(true);
    expect(store.admitsFromList(q.spki)).toBe(true);

    expect(store.keptOut(k.spki)).toBeNull();
    expect(store.keptOut(r.spki)).toBeNull();
    expect(store.admits(k.spki)).toBe(true);
    expect(store.admits(undefined)).toBe(true);
    expect(store.admitsFromList(k.spki)).toBe(true);
  });

  it("retains a row only for the key it holds now, under the guard's own verdict", async () => {
    const q = await key();
    const r = await key();
    const k = await key();
    const { store } = world(null, pc => [
      row(I.P, r, 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
      row(I.U, q, 2, { untrusted_created_at: made(2), origin: pc.admit("pc", "code", null, Date.parse(made(2))) }),
    ]);
    expect(store.admits(r.spki, undefined, { retainId: I.P })).toBe(true);
    expect(store.admits(k.spki, undefined, { retainId: I.P })).toBe(false);
    expect(store.admits(r.spki, undefined, { retainId: "ffffffffffffffff" })).toBe(false);
    expect(store.admits(q.spki, undefined, { retainId: I.U })).toBe(false);
    expect(store.admits(q.spki, undefined, { retainId: I.U, pairingHere: true })).toBe(false);
    expect(store.admits(q.spki, proofOf(q), { retainId: I.U })).toBe(true);
  });

  it("while the PC fails closed keeps every key out, a pairing here, a confirm, a list read and a cookie included", async () => {
    const k = await key();
    const { store } = world(null, () => []);
    expect(store.keptOut(k.spki)).toBeNull();
    store.attachAccountRows(unreadableRows);
    expect(store.failsClosed).toBe(true);
    expect(store.keptOut(k.spki)).toBe("closed");
    expect(store.keptOut(k.spki, { pairingHere: true })).toBe("closed");
    expect(store.admits(k.spki, proofOf(k), { pairingHere: true })).toBe(false);
    expect(store.admits(undefined)).toBe(false);
    expect(store.admitsFromList(k.spki)).toBe(false);
    const blocked = world(null, () => [], { accountBlocked: "a sibling's tombstones could not be merged" });
    expect(blocked.store.keptOut(k.spki)).toBe("closed");
  });
});

describe("who may speak for a row (canSpeak), through accountSigner and the approver checks", () => {
  it("lets a member the list stands behind, or a pairing here that is a member, sign and approve; a held or unnamed member signs only its own leave", async () => {
    const w = await accountWorld();
    const s = w.store;
    const signer = (name: Name, anyRole = false) => s.accountSigner(w.keys[name].spki, ACCOUNT, anyRole)?.id ?? null;
    expect([signer("A"), signer("M"), signer("H"), signer("U"), signer("N"), signer("P")]).toEqual([I.A, I.M, I.H, null, null, null]);
    expect([signer("U", true), signer("N", true)]).toEqual([I.U, I.N]);
    expect(s.accountSigner(w.keys.M.spki, OTHER)).toBeNull();
    expect((["P", "A", "M", "H", "U", "N", "A2", "V"] as const).map(name => s.isAccountApprover(I[name]))).toEqual([false, true, true, true, false, false, false, false]);
    // a list row with no row here signs only its own leave
    expect(s.accountSigner(w.keys.L1.spki, ACCOUNT)).toBeNull();
    expect(s.accountSigner(w.keys.L1.spki, ACCOUNT, true)).toEqual({ id: w.l1, label: "L1", role: "drive" });
    expect(s.accountSigner(w.keys.L1.spki, OTHER, true)).toBeNull();
  });

  it("lets no member speak while the list read is another account's, but for its own leave", async () => {
    const w = await accountWorld({ listed: OTHER });
    expect(w.store.isAccountApprover(I.A)).toBe(false);
    expect(w.store.accountSigner(w.keys.A.spki, ACCOUNT)).toBeNull();
    expect(w.store.accountSigner(w.keys.A.spki, ACCOUNT, true)?.id).toBe(I.A);
    expect(w.store.hasAccountApprover()).toBe(false);
    // the other account's list names M: still no member of this one
    expect(w.store.sessionRow(I.M)).toBeNull();
    expect(w.store.sessionRow(I.A)).not.toBeNull();
  });

  it("lets nobody speak, not even for its own leave, while the account state cannot be trusted", async () => {
    const w = await accountWorld({ accountBlocked: "a sibling's tombstones could not be merged" });
    expect(w.store.isAccountApprover(I.A)).toBe(false);
    expect(w.store.isAccountApprover(I.M)).toBe(false);
    expect(w.store.accountSigner(w.keys.U.spki, ACCOUNT, true)).toBeNull();
    expect(w.store.accountSigner(w.keys.L1.spki, ACCOUNT, true)).toBeNull();
  });

  it("lets no member of a binding the service made speak until its listing is pinned", async () => {
    const a = await key();
    const dir = folder();
    const pc = PcAccountState.open(dir);
    pc.migrate(null, false);
    pc.bindByService(ACCOUNT);
    registry(dir, [row(I.A, a, 2, { account: ACCOUNT, origin: pc.admit("pc", "code", null, Date.parse(made(2))) })]);
    writeFileSync(join(dir, "account-devices.json"), JSON.stringify({ v: 1, account: ACCOUNT, server_id: SERVER, snapshot: "1".padStart(32, "0"), version: 1, devices: [] }), { mode: 0o600 });
    const store = new DeviceStore(dir, null, null, { pc, joinedRows: devices => deviceStoreRows({ stateDir: dir, pc, serverId: () => SERVER }, devices, () => false) });
    expect(store.serviceBinding()).not.toBeNull();
    expect(store.isAccountApprover(I.A)).toBe(false);
    expect(store.accountSigner(a.spki, ACCOUNT, true)?.id).toBe(I.A);
    store.pinServiceListing(store.serviceBinding()!, "9".repeat(32));
    expect(store.isAccountApprover(I.A)).toBe(true);
  });

  it("lets a row whose pairing time is untrusted speak only with the flag off", async () => {
    const a = await key();
    const flagged = world(ACCOUNT, pc => [row(I.A, a, 2, { account: ACCOUNT, untrusted_created_at: made(2), origin: pc.admit("pc", "code", null, Date.parse(made(2))) })]);
    expect(flagged.store.isAccountApprover(I.A)).toBe(false);
    expect(flagged.store.accountSigner(a.spki, ACCOUNT)).toBeNull();
    const dir = folder();
    registry(dir, [row(I.A, a, 2, { account: ACCOUNT, untrusted_created_at: made(2) })]);
    const plain = new DeviceStore(dir);
    expect(plain.isAccountApprover(I.A)).toBe(true);
    expect(plain.accountSigner(a.spki, ACCOUNT)?.id).toBe(I.A);
    expect(plain.holdsLocalKey(a.spki)).toBe(true);
  });

  it("lets a list row in its join hold sign its own leave, and none in a catch-up wait or out of the list", async () => {
    const j = await key();
    const listed: AccountRow = { ...listedRow(j, 1, "J"), origin: { from: "remote", how: "list", by: null, admit_no: 1, at: LISTED_AT } } as AccountRow;
    let answer: AccessAnswer = { ok: true };
    const source = { blocked: () => null, missing: () => false, account: () => ACCOUNT, rows: () => [listed], row: (id: string) => id === listed.id ? listed : null,
      rowsByKey: (k: string) => k === j.spki ? [listed] : [], access: () => answer, standing: () => true, seen: () => {}, removeRows: () => {} } as unknown as AccountRowSource;
    const { store } = world(ACCOUNT, () => []);
    store.attachAccountRows(source);
    const leave = () => store.accountSigner(j.spki, ACCOUNT, true);
    expect(leave()).toEqual({ id: listed.id, label: "J", role: "drive" });
    answer = { refused: "join_hold", seconds: 30 };
    expect(leave()).toEqual({ id: listed.id, label: "J", role: "drive" });
    answer = { refused: "catching_up" };
    expect(leave()).toBeNull();
    answer = { refused: "not_listed" };
    expect(leave()).toBeNull();
  });
});

describe("which members still get in (memberAdmitted, snapshotOnlyMember), through sessionRow and holdsLocalKey", () => {
  it("admits a member only while the list names it, a held one included; a pairing here and a vouched PC stand on their own", async () => {
    const w = await accountWorld();
    const admitted = (["P", "A", "M", "H", "U", "N", "A2", "V"] as const).map(name => w.store.sessionRow(I[name]) !== null);
    expect(admitted).toEqual([true, true, true, true, false, false, false, true]);
    const local = (["P", "A", "M", "H", "U", "N", "A2", "V"] as const).map(name => w.store.holdsLocalKey(w.keys[name].spki));
    expect(local).toEqual([true, true, false, false, false, false, false, true]);
  });

  it("with no list read, keeps the cache older releases wrote: a member with no hold, notice or bad origin, and no copy but a verified sibling's", async () => {
    const k = { C: await key(), Cn: await key(), Ci: await key(), Ch: await key(), Cm: await key(), Cs: await key(), Cp: await key(), Cw: await key() };
    const ids = { C: "10101010101010a0", Cn: "10101010101010a1", Ci: "10101010101010a2", Ch: "10101010101010a3", Cm: "10101010101010a4", Cs: "10101010101010a5", Cp: "10101010101010a6", Cw: "10101010101010a7" };
    const { store } = world(ACCOUNT, pc => {
      const member = (day: number) => ({ account: ACCOUNT, added_by: ids.C, origin: pc.admit("remote", "member", k.C.spki, Date.parse(made(day))) });
      return [
        row(ids.C, k.C, 1, member(1)),
        row(ids.Cn, k.Cn, 2, { ...member(2), carried_notice: "3".repeat(32) }),
        row(ids.Ci, k.Ci, 3, { ...member(3), invalid_origin: true }),
        row(ids.Ch, k.Ch, 4, { ...member(4), held: "4".repeat(32) }),
        row(ids.Cm, k.Cm, 5, { ...member(5), imported: true }),
        row(ids.Cs, k.Cs, 6, { ...member(6), imported: true }),
        row(ids.Cp, k.Cp, 7, { account: ACCOUNT, held: "5".repeat(32), origin: pc.admit("pc", "code", null, Date.parse(made(7))) }),
        row(ids.Cw, k.Cw, 8, { ...member(8), role: "watch" }),
      ];
    }, { sibling: device => device.id === ids.Cs });
    expect((["C", "Cn", "Ci", "Ch", "Cm", "Cs", "Cp", "Cw"] as const).map(name => store.sessionRow(ids[name]) !== null)).toEqual([true, false, false, false, false, true, false, true]);
    expect(store.isAccountApprover(ids.C)).toBe(true);
    expect(store.isAccountApprover(ids.Cw)).toBe(false);
    expect(store.isAccountApprover(ids.Cn)).toBe(false);
  });
});

describe("a first link's binding (bindingWith) and the number a linked row carries", () => {
  it("binds a PC in no account with the link's row: the binding pending first, the row, then the binding made to stand", async () => {
    const k = await key();
    const w = world(null, () => []);
    const code = w.store.startPairing(T).code;
    const paired = w.store.pairRelay(code, "R", k.spki, T)!.device;
    const log = recordWrites();
    expect(w.store.linkAccountKey(paired.id, k.spki, k.spki, ACCOUNT)?.id).toBe(paired.id);
    expect(log).toEqual(["write account-pc.json", "write devices.json", "write account-pc.json"]);
    expect(w.pc.account()).toBe(ACCOUNT);
    expect(w.pc.first()).toEqual({ key: k.spki, list_key: null });
    expect(pcFile(w.dir).others_ever).toBe(false);
    const binding = pcFile(w.dir).binding!;
    expect(binding.account).toBe(ACCOUNT);
    expect(binding.pending).toBeUndefined();
    expect(typeof binding.listing_due).toBe("string");
    expect(rowOnDisk(w.dir, paired.id)?.account).toBe(ACCOUNT);
    // the device that bound the PC links again with the same key: nothing makes it a PC that had other devices
    log.length = 0;
    expect(w.store.linkAccountKey(paired.id, k.spki, k.spki, ACCOUNT)?.id).toBe(paired.id);
    expect(log).toEqual(["write devices.json"]);
    expect(pcFile(w.dir).others_ever).toBe(false);
  });

  it("takes the binding back when the row is not written, and the PC stays in no account", async () => {
    const k = await key();
    const w = world(null, () => []);
    const paired = w.store.pairRelay(w.store.startPairing(T).code, "R", k.spki, T)!.device;
    const log = recordWrites(new Map([["devices.json", 1]]));
    expect(() => w.store.linkAccountKey(paired.id, k.spki, k.spki, ACCOUNT)).toThrow("EIO");
    expect(log).toEqual(["write account-pc.json", "fail devices.json", "write account-pc.json"]);
    expect(w.pc.account()).toBeNull();
    expect(pcFile(w.dir).binding).toBeNull();
    expect(w.pc.strict).toBeNull();
    expect(rowOnDisk(w.dir, paired.id)?.account).toBeUndefined();
    expect(w.store.failsClosed).toBe(false);
  });

  it("fails closed when the row is written but its binding cannot be made to stand", async () => {
    const k = await key();
    const w = world(null, () => []);
    const paired = w.store.pairRelay(w.store.startPairing(T).code, "R", k.spki, T)!.device;
    const log = recordWrites(new Map([["account-pc.json", 2]]));
    expect(() => w.store.linkAccountKey(paired.id, k.spki, k.spki, ACCOUNT)).toThrow("EIO");
    expect(log).toEqual(["write account-pc.json", "write devices.json", "fail account-pc.json"]);
    expect(rowOnDisk(w.dir, paired.id)?.account).toBe(ACCOUNT);
    expect(w.pc.strict).not.toBeNull();
    expect(w.store.failsClosed).toBe(true);
    expect(w.store.keptOut(k.spki)).toBe("closed");
  });

  it("keeps the binding of a row that reached the disk when what follows its write throws", async () => {
    const k1 = await key();
    const k2 = await key();
    const w = world(null, () => []);
    const paired = w.store.pairRelay(w.store.startPairing(T).code, "R", k1.spki, T)!.device;
    const listed = { ...listedRow(k2, 1, "L"), origin: { from: "remote", how: "list", by: null, admit_no: 1, at: LISTED_AT } } as unknown as AccountRow;
    w.store.attachAccountRows({ blocked: () => null, missing: () => false, rows: () => [], row: () => null, rowsByKey: (key: string) => key === k2.spki ? [listed] : [],
      removeRows: () => { throw new Error("planted: the list row could not be retired"); } } as unknown as AccountRowSource);
    expect(() => w.store.linkAccountKey(paired.id, k1.spki, k2.spki, ACCOUNT)).toThrow("planted");
    expect(rowOnDisk(w.dir, paired.id)).toMatchObject({ relay_public_key: k2.spki, account: ACCOUNT });
    expect(w.pc.account()).toBe(ACCOUNT);
    expect(pcFile(w.dir).binding?.pending).toBeUndefined();
    expect(w.pc.strict).toBeNull();
  });

  it("numbers a link that moved the key as a link nobody approved, drops a copy's mark, and keeps the first link's key its own", async () => {
    const k1 = await key();
    const k2 = await key();
    const w = world(null, pc => [row(I.P, k1, 1, { imported: true, origin: pc.admit("remote", "code", null, Date.parse(made(1))) })]);
    const next = w.pc.nextAdmission();
    expect(w.store.linkAccountKey(I.P, k1.spki, k2.spki, ACCOUNT)?.id).toBe(I.P);
    const linked = rowOnDisk(w.dir, I.P)!;
    expect(linked.origin).toMatchObject({ from: "remote", how: "link", by: null, admit_no: next });
    expect(linked.imported).toBeUndefined();
    expect(linked.link_moved_key).toBe(true);
    expect(w.pc.first()?.key).toBe(k2.spki);
    expect(w.store.holdsLocalKey(k2.spki)).toBe(true);
    expect(w.store.sessionRow(I.P)?.key).toBe(k2.spki);
  });

  it("on a PC in an account, a member linking a key other than the first device's makes it a PC that had other devices", async () => {
    const m = await key();
    const w = world(ACCOUNT, pc => [row(I.M, m, 3, { account: ACCOUNT, origin: pc.admit("remote", "member", null, Date.parse(made(3))) })]);
    expect(pcFile(w.dir).others_ever).toBe(false);
    const log = recordWrites();
    expect(w.store.linkAccountKey(I.M, m.spki, m.spki, ACCOUNT)?.id).toBe(I.M);
    expect(log).toEqual(["write devices.json", "write account-pc.json"]);
    expect(pcFile(w.dir).others_ever).toBe(true);
    expect(w.pc.account()).toBe(ACCOUNT);
  });

  it("with the flag off, a link writes its row alone", async () => {
    const k = await key();
    const dir = folder();
    registry(dir, [row(I.P, k, 1)]);
    const store = new DeviceStore(dir);
    const log = recordWrites();
    expect(store.linkAccountKey(I.P, k.spki, k.spki, ACCOUNT)?.id).toBe(I.P);
    expect(log).toEqual(["write devices.json"]);
    expect(rowOnDisk(dir, I.P)?.account).toBe(ACCOUNT);
    expect(rowOnDisk(dir, I.P)?.origin).toBeUndefined();
    expect(existsSync(join(dir, "account-pc.json"))).toBe(false);
  });
});

describe("the number a row admitted now carries (admitted) and the approver it names", () => {
  it("numbers a code's row as a code, approved digits as digits, a member's code as that member's approval, and a non-member's as a plain code", async () => {
    const w = await accountWorld();
    const s = w.store;
    const k = { c: await key(), d: await key(), m: await key(), p: await key() };
    let next = w.pc.nextAdmission();
    const byCode = s.pairRelay(s.startPairing(T).code, "C", k.c.spki, T)!.device;
    expect(s.originOf(byCode.id)).toEqual({ from: "remote", how: "code", by: null, admit_no: next, at: iso(T) });
    next = w.pc.nextAdmission();
    const byDigits = s.pairRelayApproved("D", k.d.spki, { path: "code" }, T + 1)!.device;
    expect(s.originOf(byDigits.id)).toEqual({ from: "remote", how: "digits", by: null, admit_no: next, at: iso(T + 1) });
    next = w.pc.nextAdmission();
    const byMember = s.pairRelay(s.startPairing(T + 2, { remote: true, startedBy: I.M, memberRequired: true }).code, "Mm", k.m.spki, T + 2)!.device;
    expect(s.originOf(byMember.id)).toEqual({ from: "remote", how: "member", by: w.keys.M.spki, admit_no: next, at: iso(T + 2) });
    expect(rowOnDisk(w.dir, byMember.id)).toMatchObject({ added_by: I.M, member_approved_in: ACCOUNT });
    next = w.pc.nextAdmission();
    const byPlain = s.pairRelay(s.startPairing(T + 3, { remote: true, startedBy: I.P, memberRequired: false }).code, "Pp", k.p.spki, T + 3)!.device;
    expect(s.originOf(byPlain.id)).toEqual({ from: "remote", how: "code", by: null, admit_no: next, at: iso(T + 3) });
    const plain = rowOnDisk(w.dir, byPlain.id)!;
    expect(plain.added_by).toBe(I.P);
    expect(plain.member_approved_in).toBeUndefined();
  });

  it("with the flag off, numbers nothing", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const paired = store.pairRelay(store.startPairing(T).code, "R", (await key()).spki, T)!.device;
    expect(rowOnDisk(dir, paired.id)?.origin).toBeUndefined();
    expect(store.originOf(paired.id)).toBeNull();
  });

  it("counts only usable drivers of this account for peer PCs without recording a sign-in", async () => {
    const k = await key();
    const listed = { listed: ACCOUNT, listedKeys: [k] };
    const { store, rows } = world(ACCOUNT, () => [], listed);
    expect(store.hasAccountPcDriver(() => false)).toBe(true);
    expect(store.hasAccountPcDriver(key => key === k.spki)).toBe(false);
    expect(rows!.rows()[0]!.last_signin_day).toBeNull();
    expect(store.hasAccountApprover()).toBe(false);
    expect(world(ACCOUNT, () => [], { ...listed, listed: OTHER }).store.hasAccountPcDriver(() => false)).toBe(false);
    expect(world(ACCOUNT, () => [], { listed: ACCOUNT, heldKeys: [k] }).store.hasAccountPcDriver(() => false)).toBe(false);
    expect(world(ACCOUNT, () => [], { ...listed, accountBlocked: "unreadable" }).store.hasAccountPcDriver(() => false)).toBe(false);
    const watch = world(ACCOUNT, () => [row(I.M, k, 1, { role: "watch", account: ACCOUNT })], listed);
    expect(watch.store.hasAccountPcDriver(() => false)).toBe(false);
  });

  it("names the account approvers: drive members that may speak, each only with its own current key", async () => {
    const w = await accountWorld();
    const s = w.store;
    expect(s.hasAccountApprover()).toBe(true);
    expect(s.isAccountApproverSession(I.M, w.keys.M.spki)).toBe(true);
    expect(s.isAccountApproverSession(I.M, "")).toBe(false);
    expect(s.isAccountApproverSession(I.M, w.keys.H.spki)).toBe(false);
    expect(s.isAccountApproverSession(I.U, w.keys.U.spki)).toBe(false);
    expect(s.isAccountApproverSession(I.P, w.keys.P.spki)).toBe(false);
    const lone = world(ACCOUNT, pc => [row(I.P, undefined, 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) })]);
    expect(lone.store.hasAccountApprover()).toBe(false);
  });
});

describe("a list read's members (reconcileSnapshotMembers)", () => {
  const commit = (account: string, devices: { key: string; no: number; eligible: boolean }[], removed: { key: string; no: number }[] = []) =>
    ({ account, snapshot: "2".padStart(32, "0"), version: 2, devices: devices.map(d => ({ ...d, label: "L", two_step: "unknown" })), removed }) as unknown as ListCommit;

  it("drops the members only the list stood behind that it no longer makes eligible, their list rows too, and keeps the rest", async () => {
    const w = await accountWorld();
    const removed: string[] = [];
    w.store.onRemoved(event => removed.push(event.device_id));
    const log = recordWrites();
    w.store.reconcileSnapshotMembers(commit(ACCOUNT, [{ key: w.keys.M.spki, no: 2, eligible: true }, { key: w.keys.H.spki, no: 3, eligible: false }, { key: w.keys.L1.spki, no: 1, eligible: true }]));
    expect(registryFile(w.dir).devices.map(d => d.id)).toEqual([I.P, I.A, I.M, I.V]);
    expect(removed).toEqual([I.H, I.U, I.N, I.A2]);
    expect(w.rows.row(w.lh)).toBeNull();
    expect(w.rows.row(w.ln)).toBeNull();
    expect(w.rows.row(w.l1)).not.toBeNull();
    expect(log).toEqual(["write account-devices.json", "write devices.json"]);
  });

  it("drops nothing for another account's list, and nothing when every member stays eligible", async () => {
    const w = await accountWorld();
    const log = recordWrites();
    w.store.reconcileSnapshotMembers(commit(OTHER, []));
    const all = (["M", "H", "U", "N", "A2"] as const).map(name => ({ key: w.keys[name].spki, no: 2, eligible: true }));
    w.store.reconcileSnapshotMembers(commit(ACCOUNT, all));
    expect(log).toEqual([]);
    expect(registryFile(w.dir).devices).toHaveLength(8);
  });

  it("first takes out the list rows whose keys the read names as removed", async () => {
    const w = await accountWorld();
    const all = (["M", "H", "U", "N", "A2"] as const).map(name => ({ key: w.keys[name].spki, no: 2, eligible: true }));
    w.store.reconcileSnapshotMembers(commit(ACCOUNT, all, [{ key: w.keys.L1.spki, no: 1 }]));
    expect(w.rows.row(w.l1)).toBeNull();
    expect(registryFile(w.dir).devices).toHaveLength(8);
  });
});

describe("who may revoke whom from afar (remoteRevoke)", () => {
  it("lets a member revoke the account's rows, a row itself, and an older row the newer one; a newer row is told it is newer", async () => {
    const w = await accountWorld();
    const s = w.store;
    expect(s.remoteRevoke(I.H, I.M)).toBe("allowed");
    expect(s.remoteRevoke(I.M, w.l1)).toBe("allowed");
    expect(s.remoteRevoke(I.P, I.P)).toBe("allowed");
    expect(s.remoteRevoke(I.P, I.A2)).toBe("allowed");
    expect(s.remoteRevoke(I.A2, I.P)).toBe("older");
    expect(s.remoteRevoke(I.M, I.P)).toBe("older");
    expect(s.remoteRevoke(I.A2, I.M)).toBe("older");
    expect(s.remoteRevoke(null, I.P)).toBe("unorderable");
    expect(s.remoteRevoke(I.P, "ffffffffffffffff")).toBe("unorderable");
    expect(s.remoteRevoke("ffffffffffffffff", I.P)).toBe("unorderable");
  });

  it("orders nothing for a caller whose time is untrusted, a key two rows hold, a row with no number, or untrusted account state", async () => {
    const k = { P: await key(), Q: await key(), X: await key() };
    const { store } = world(null, pc => [
      row(I.P, k.P, 1, { origin: pc.admit("pc", "code", null, Date.parse(made(1))) }),
      row(I.A, k.P, 2, { origin: pc.admit("pc", "code", null, Date.parse(made(2))) }),
      row(I.U, k.Q, 3, { untrusted_created_at: made(3), origin: pc.admit("pc", "code", null, Date.parse(made(3))) }),
      row(I.N, k.X, 4, { origin: pc.admit("pc", "code", null, Date.parse(made(4))) }),
      row(I.H, undefined, 5),
    ]);
    expect(store.remoteRevoke(I.U, I.N)).toBe("unorderable");
    expect(store.remoteRevoke(I.N, I.U)).toBe("unorderable");
    expect(store.remoteRevoke(I.U, I.U)).toBe("unorderable");
    expect(store.remoteRevoke(I.P, I.P)).toBe("unorderable");
    expect(store.remoteRevoke(I.P, I.N)).toBe("allowed");
    expect(store.remoteRevoke(I.N, I.H)).toBe("unorderable");
    expect(store.remoteRevoke(I.H, I.H)).toBe("allowed");
    const w = await accountWorld({ accountBlocked: "a sibling's tombstones could not be merged" });
    expect(w.store.remoteRevoke(I.P, I.P)).toBe("unorderable");
    expect(w.store.remoteRevoke(I.H, I.M)).toBe("unorderable");
  });
});

describe("a vouched peer PC's session (isVouchedPeerPcSession)", () => {
  it("is only a watching row a member's digits let in, with no account or add, whose session proved its own key", async () => {
    const k = { V: await key(), D: await key(), N: await key(), C: await key(), Ad: await key(), Ac: await key() };
    const ids = { V: "20202020202020a0", D: "20202020202020a1", N: "20202020202020a2", C: "20202020202020a3", Ad: "20202020202020a4", Ac: "20202020202020a5" };
    const by = (await key()).spki;
    const { store } = world(ACCOUNT, pc => {
      const peer = (day: number, how: "digits" | "code" = "digits") => ({ role: "watch" as const, member_approved_in: ACCOUNT, origin: pc.admit("remote", how, by, Date.parse(made(day))) });
      return [
        row(ids.V, k.V, 1, peer(1)),
        row(ids.D, k.D, 2, { ...peer(2), role: "drive" }),
        row(ids.N, k.N, 3, (({ member_approved_in: _in, ...rest }) => rest)(peer(3))),
        row(ids.C, k.C, 4, peer(4, "code")),
        row(ids.Ad, k.Ad, 5, { ...peer(5), account_add: { kind: "add" } }),
        row(ids.Ac, k.Ac, 6, { ...peer(6), account: ACCOUNT }),
      ];
    });
    expect(store.isVouchedPeerPcSession(ids.V, k.V.spki)).toBe(true);
    expect(store.isVouchedPeerPcSession(ids.V, "")).toBe(false);
    expect(store.isVouchedPeerPcSession(ids.V, k.D.spki)).toBe(false);
    expect(store.isVouchedPeerPcSession("ffffffffffffffff", k.V.spki)).toBe(false);
    expect((["D", "N", "C", "Ad", "Ac"] as const).map(name => store.isVouchedPeerPcSession(ids[name], k[name].spki))).toEqual([false, false, false, false, false]);
  });
});

describe("who may revoke as this PC (canRevokeAsPc)", () => {
  it("is this PC's own window always, and its token or owner's login only while the account state can be trusted", async () => {
    const access = (via: string, role = "drive") => ({ level: "full", via, role }) as Access;
    const sound = world(null, () => []).store;
    const shut = world(null, () => [], { accountBlocked: "a sibling's tombstones could not be merged" }).store;
    for (const [store, trusted] of [[sound, true], [shut, false]] as const) {
      expect(store.canRevokeAsPc(access("local"))).toBe(true);
      expect(store.canRevokeAsPc(access("token"))).toBe(trusted);
      expect(store.canRevokeAsPc(access("tailscale"))).toBe(trusted);
      expect(store.canRevokeAsPc(access("relay"))).toBe(false);
      expect(store.canRevokeAsPc(access("open"))).toBe(false);
      expect(store.canRevokeAsPc(access("portal"))).toBe(false);
      expect(store.canRevokeAsPc(access("local", "watch"))).toBe(false);
      expect(store.canRevokeAsPc({ level: "none", reason: "pairing_required" } as Access)).toBe(false);
    }
  });
});
