import { afterEach, describe, expect, test } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { key, type Key } from "../services/access/device-store.fixture.ts";
import { ACCOUNT, SERVER, member, paired } from "./account-devices.test-helpers.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newRecordId, signAccountRecord } from "../../../packages/crypto/account-records.ts";
import { DeviceStore } from "../services/access/devices.ts";
import { loadRelayIdentity } from "../relay/identity.ts";
import { AccountMailbox } from "./mailbox.ts";
import { PcAccountState } from "./pc-binding.ts";
import { applyAccountRecords } from "./records.ts";

const newDir = tempFolders("ovis-block-signer-");
afterEach(newDir.removeAll);

function open(dir: string) {
  return { devices: new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) }) };
}
function pc() {
  const dir = newDir();
  return { dir, ...open(dir) };
}

const remove = (target: string, by: Key) =>
  signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, key: target, issued_at: new Date().toISOString(), id: newRecordId(), signer: by.spki }, by.keys.privateKey);

describe("a block holds only while its signer is a member here (P16, P19, T73)", () => {
  test("T17: only an authorized waiting remove can hold a key and a full queue cannot gate the list", async () => {
    const { dir, devices } = pc();
    await member(devices);
    const [k, own, stranger] = [await key(), await key(), await key()];
    // a remove of another key from a signer that is no member here, and one a key signed of itself, both waiting
    writeFileSync(join(dir, "account-pending.json"), JSON.stringify([await remove(k.spki, stranger), await remove(own.spki, own)]), { mode: 0o600 });
    const mailbox = new AccountMailbox({ devices, identity: () => undefined, service: "https://account.test", pendingPath: join(dir, "account-pending.json") });
    expect(mailbox.gates().held(k.spki)).toBe(false);
    expect(mailbox.gates().held(own.spki)).toBe(true);
    expect(mailbox.listHeld(k.spki)).toBe(false);
    expect(mailbox.listHeld(own.spki)).toBe(true);
  });

  test("P19, T36: a waiting removal survives an unrelated Revoke and applies when its signer joins", async () => {
    const { dir, devices } = pc();
    const signer = await paired(devices);
    const target = await member(devices);
    const unrelated = await member(devices);
    const identity = loadRelayIdentity(dir);
    const mailbox = new AccountMailbox({ devices, identity: () => identity, service: "https://account.test", pendingPath: join(dir, "account-pending.json") });
    const removal = await remove(target.spki, signer);
    expect(await applyAccountRecords(devices, [removal], identity.server_id, Date.now(), mailbox.gates(), (record) => mailbox.wait(record)))
      .toEqual([{ id: removal.id, outcome: "refused", code: "signer_not_member" }]);
    expect(devices.revoke(unrelated.id)).toBe(true);

    expect(devices.linkAccountKey(signer.id, signer.spki, signer.spki, ACCOUNT)).not.toBeNull();
    expect(await mailbox.settle()).toBe(1);
    expect(devices.has(target.id)).toBe(false);
  });

  test("T36: a waiting removal takes effect when its signer joins, even after its target", async () => {
    const { dir, devices } = pc();
    const target = await member(devices);
    const signer = await key();
    const identity = loadRelayIdentity(dir);
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices, identity: () => identity, service: "https://account.test", pendingPath });
    const removal = await remove(target.spki, signer);
    expect(await applyAccountRecords(devices, [removal], identity.server_id, Date.now(), mailbox.gates(), (record) => mailbox.wait(record)))
      .toEqual([{ id: removal.id, outcome: "refused", code: "signer_not_member" }]);

    const pairing = devices.pairRelay(devices.startPairing().code, "Signer", signer.spki);
    if (pairing === null) throw new Error("Fixture pairing was refused");
    expect(devices.linkAccountKey(pairing.device.id, signer.spki, signer.spki, ACCOUNT)).not.toBeNull();
    expect(mailbox.waitingRemoveKeys()).toEqual([target.spki]);
    expect(await mailbox.settle()).toBe(1);
    expect(devices.has(target.id)).toBe(false);
    expect(mailbox.waitingRemoveKeys()).toEqual([]);
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual([]);
  });

  test("P19, T36: revoking the signer discards its pending removal (T18)", async () => {
    const { dir, devices } = pc();
    const signer = await member(devices);
    const k = await key();
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices, identity: () => undefined, service: "https://account.test", pendingPath });
    expect(mailbox.wait(await remove(k.spki, signer))).toBe(true);
    expect(mailbox.listHeld(k.spki)).toBe(true);
    expect(devices.revoke(signer.id)).toBe(true);
    expect(mailbox.listHeld(k.spki)).toBe(false);
    expect(mailbox.waitingRemoveKeys()).toEqual([]);
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual([]);
  });

  test("P19, T36: removing the signer during retry discards its draining removal only", async () => {
    const { dir, devices } = pc();
    const revoker = await member(devices);
    const signer = await member(devices);
    const target = await member(devices);
    const absent = await key();
    const identity = loadRelayIdentity(dir);
    const pendingPath = join(dir, "account-pending.json");
    const mailbox = new AccountMailbox({ devices, identity: () => identity, service: "https://account.test", pendingPath });
    const unrelated = await remove(target.spki, absent);
    expect(mailbox.wait(await remove(signer.spki, revoker))).toBe(true);
    expect(mailbox.wait(await remove(target.spki, signer))).toBe(true);
    expect(mailbox.wait(unrelated)).toBe(true);

    expect(await mailbox.settle()).toBe(1);
    expect(devices.has(signer.id)).toBe(false);
    expect(devices.has(target.id)).toBe(true);
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual([unrelated]);
  });

  test("T73: local signer removal preserves existing local Revokes", async () => {
    const { devices } = pc();
    const [signer, revoked] = [await member(devices), await member(devices)];
    devices.revoke(revoked.id);
    devices.revoke(signer.id);
    expect(devices.isTombstoned(revoked.spki)).toBe(true);
  });

  test("T73: a signed account removal applies to the named key", async () => {
    const { devices } = pc();
    const signer = await member(devices);
    const removal = await signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, key: signer.spki, id: newRecordId(), issued_at: new Date().toISOString(), signer: signer.spki }, signer.keys.privateKey);
    expect(await applyAccountRecords(devices, [removal], SERVER)).toEqual([{ id: removal.id, outcome: "applied" }]);
  });

  test("P23: Revoke all ends the local signer row", async () => {
    const { devices } = pc();
    const signer = await member(devices);
    expect(devices.revokeAll()).toContain(signer.id);
  });

});
