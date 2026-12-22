/**
 * Pins of the signed records and member rows an account PC shows (/api/account/status): the `add`s kept on its rows,
 * the `remove`s behind its tombstones, and the member counts; on a real store over a temp dir, with stale rows left
 * out.
 */
import { describe, expect, it, spyOn } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as records from "../../../../packages/crypto/account-records.ts";
import { type AddRecord, exportAccountKey, newRecordId, type RemoveRecord, signAccountRecord } from "../../../../packages/crypto/account-records.ts";
import { legacyOrigin } from "../../account/admission-order.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import type { StoredDevice } from "./device-registry.ts";
import { DeviceStore } from "./devices.ts";
import { useDeviceFiles } from "./device-store.fixture.ts";

const ACCOUNT = "acct_1";

const { folder, restores } = useDeviceFiles("ovis-device-account-adds-");

interface Signer { readonly key: string; readonly privateKey: CryptoKey }

async function signer(): Promise<Signer> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { key: await exportAccountKey(keys.publicKey), privateKey: keys.privateKey };
}

const freshKey = async () => (await signer()).key;

const day = (n: number) => new Date(Date.UTC(2026, 9, n)).toISOString();

function add(by: Signer, key: string, account = ACCOUNT): Promise<AddRecord> {
  return signAccountRecord({ v: 1, kind: "add", account, key, label: "Phone", role: "drive", issued_at: day(4), id: newRecordId(), signer: by.key }, by.privateKey);
}

function remove(by: Signer, key: string, account = ACCOUNT): Promise<RemoveRecord> {
  return signAccountRecord({ v: 1, kind: "remove", account, key, issued_at: day(4), id: newRecordId(), signer: by.key }, by.privateKey);
}

function row(id: string, fields: Partial<StoredDevice> = {}): StoredDevice {
  return { id, label: id.slice(0, 4), role: "drive", token_hash: "0".repeat(64), created_at: day(1), last_seen_at: null, origin: legacyOrigin(day(1)), ...fields };
}

interface World { dir: string; store: DeviceStore }

/**
 * A PC migrated into `account` whose devices.json holds `devices`; `tombstones` go in account-tombstones.json, and
 * `staleKeys` get local Revokes in the pending file beside an unreadable main one, so their rows stay but are stale.
 */
function world(devices: StoredDevice[], options: { account?: string | null; tombstones?: unknown[]; staleKeys?: string[] } = {}): World {
  const dir = folder();
  PcAccountState.open(dir).migrate(options.account === undefined ? ACCOUNT : options.account, true);
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: day(1), devices }), { mode: 0o600 });
  if (options.staleKeys) {
    writeFileSync(join(dir, "account-tombstones.json"), "{", { mode: 0o600 });
    writeFileSync(join(dir, "account-tombstones.pending.json"), JSON.stringify({ v: 1, tombstones: options.staleKeys.map(key => ({ key, account: ACCOUNT, record_id: "local", removed_at: day(2) })) }), { mode: 0o600 });
  } else if (options.tombstones) writeFileSync(join(dir, "account-tombstones.json"), JSON.stringify({ v: 1, tombstones: options.tombstones }), { mode: 0o600 });
  const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
  return { dir, store };
}

describe("the signed adds kept on this PC's rows (accountAdds)", () => {
  it("lists the add of each row that names the row's key and this PC's account, in row order, leaving out any other or unreadable one", async () => {
    const s = await signer();
    const [k1, k2, k3, k4, k5] = [await freshKey(), await freshKey(), await freshKey(), await freshKey(), await freshKey()];
    const [a1, a5, other, elsewhere] = [await add(s, k1), await add(s, k5), await add(s, k1), await add(s, k3, "acct_2")];
    const { store } = world([
      row("s1", { relay_public_key: s.key, account: ACCOUNT }),
      row("m5", { relay_public_key: k5, account_add: a5 }),
      row("m1", { relay_public_key: k1, account: ACCOUNT, added_by: "s1", account_add: a1 }),
      row("m2", { relay_public_key: k2, account: ACCOUNT, account_add: other }),
      row("m3", { relay_public_key: k3, account: ACCOUNT, account_add: elsewhere }),
      row("m4", { relay_public_key: k4, account: ACCOUNT, account_add: { v: 1, kind: "add" } }),
    ]);
    expect(store.accountAdds()).toEqual([a5, a1]);
  });

  it("lists none on a PC in no account, and none for a stale row", async () => {
    const s = await signer();
    const [k1, k2] = [(await signer()).key, (await signer()).key];
    const [a1, a2] = [await add(s, k1), await add(s, k2)];
    const devices = [row("m1", { relay_public_key: k1, account_add: a1 }), row("m2", { relay_public_key: k2, account_add: a2 })];
    expect(world(devices, { account: null }).store.accountAdds()).toEqual([]);
    expect(world(devices, { staleKeys: [k1] }).store.accountAdds()).toEqual([a2]);
  });

  it("lets an error that is not a record's own through", async () => {
    const s = await signer();
    const k1 = (await signer()).key;
    const { store } = world([row("m1", { relay_public_key: k1, account_add: await add(s, k1) })]);
    const spy = spyOn(records, "parseAccountRecord").mockImplementation(() => { throw new TypeError("planted parse failure"); });
    restores.push(() => spy.mockRestore());
    expect(() => store.accountAdds()).toThrow(TypeError);
  });
});

describe("the signed removes behind this PC's tombstones (accountRemovals)", () => {
  it("lists each remove of a tombstone of this account that names its key and account, in order, and none on a PC in no account", async () => {
    const s = await signer();
    const [k1, k2, k3, k4, k5] = [await freshKey(), await freshKey(), await freshKey(), await freshKey(), await freshKey()];
    const [r1, r5] = [await remove(s, k1), await remove(s, k5)];
    const tombstones = [
      { key: k1, account: ACCOUNT, record_id: "r1", removed_at: day(2), records: [r1, { v: 1, kind: "remove" }, await remove(s, k2), await add(s, k1)] },
      { key: k2, account: "acct_2", record_id: "r2", removed_at: day(2), records: [await remove(s, k2, "acct_2")] },
      { key: k3, account: ACCOUNT, record_id: "r3", removed_at: day(2), records: [await remove(s, k3, "acct_2")] },
      { key: k4, account: ACCOUNT, record_id: "r4", removed_at: day(2) },
      { key: k5, account: ACCOUNT, record_id: "r5", removed_at: day(2), records: [r5] },
    ];
    expect(world([], { tombstones }).store.accountRemovals()).toEqual([r1, r5]);
    expect(world([], { account: null, tombstones }).store.accountRemovals()).toEqual([]);
    const spy = spyOn(records, "parseAccountRecord").mockImplementation(() => { throw new TypeError("planted parse failure"); });
    restores.push(() => spy.mockRestore());
    expect(() => world([], { tombstones }).store.accountRemovals()).toThrow(TypeError);
  });
});

describe("the member rows the owner is shown (accountRows)", () => {
  it("counts every member, and lists relay rows in no account and members on their own word", async () => {
    const [ks, kw, kv, kc, ku, ky] = [await freshKey(), await freshKey(), await freshKey(), await freshKey(), await freshKey(), await freshKey()];
    const { store } = world([
      row("s1", { relay_public_key: ks, account: ACCOUNT }),
      row("w1", { relay_public_key: kw, account: ACCOUNT, joined_by: "word" }),
      row("v1", { relay_public_key: kv, account: ACCOUNT, joined_by: "service" }),
      row("c1", { relay_public_key: kc, account: ACCOUNT, joined_by: "code" }),
      row("u1", { relay_public_key: ku }),
      row("x1"),
      row("y1", { relay_public_key: ky, account: ACCOUNT, joined_by: "later" as never }),
    ]);
    expect(store.accountRows()).toEqual({ members: 5, unlinked: ["u1"], own_word: ["w1", "y1"] });
  });
});

