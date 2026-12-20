import { afterEach, describe, expect, test } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { type Key } from "../services/access/device-store.fixture.ts";
import { ACCOUNT, SERVER, listOrigins, member } from "./account-devices.test-helpers.ts";
import { newRecordId, signSafetyRecord, type BlockRecord } from "../../../packages/crypto/account-records.ts";
import type { AccountSnapshotPage } from "../../../packages/protocol/account-snapshot.ts";
import { DeviceStore } from "../services/access/devices.ts";
import { AccountDeviceStore } from "./account-devices.ts";
import { PcAccountState } from "./pc-binding.ts";
import { snapshotPorts } from "./snapshot-ports.ts";
import { readSnapshot, type PageAnswer } from "./snapshot-read.ts";

const newDir = tempFolders("s2-24-ports-");
afterEach(newDir.removeAll);

function pc(dir = newDir(), serverId = SERVER) {
  const pcAccount = PcAccountState.open(dir);
  const devices = new DeviceStore(dir, null, null, { pc: pcAccount });
  const rows = new AccountDeviceStore(dir, serverId, {
    now: Date.now, admitOrigin: listOrigins(), heldByDevicesJson: () => false, admits: () => true,
    closeSessions: () => {},
  });
  const ports = snapshotPorts({ devices, pc: pcAccount, serverId: () => serverId,
    lastVersion: () => rows.lastVersion(pcAccount.account()), commitList: snapshot => { rows.commitList(snapshot); } });
  return { dir, devices, ports };
}

const block = (target: string, by: Key, claims = { target_no: 9, signer_no: 1 }): Promise<BlockRecord> =>
  signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, target, ...claims, signer: by.spki, signed_at: new Date().toISOString(), nonce: newRecordId() }, by.keys.privateKey) as Promise<BlockRecord>;
let snapshots = 0;
function page(over: Partial<AccountSnapshotPage>): { page: AccountSnapshotPage } {
  snapshots++;
  return { page: { v: 1, snapshot: snapshots.toString(16).padStart(32, "0"), account: ACCOUNT, server_id: SERVER, version: snapshots, methods_version: 0, page: 0, last: true, devices: [], removed: [], blocks: [], lifts: [], freezes: [], ...over } };
}
const read = (ports: ReturnType<typeof pc>["ports"], answer: PageAnswer) => readSnapshot(async () => answer, ports);

describe("S2-24 a whole read applied to this PC's real state (G1, T15, T52, T58)", () => {
  test("T52: a forged block in a snapshot page is not applied and raises nothing", async () => {
    const { devices, ports } = pc();
    const [older, target] = [await member(devices), await member(devices)];
    const good = await block(target.spki, older);
    const forged = { ...good, signature: (await block(older.spki, target)).signature };
    expect(await read(ports, page({ blocks: [forged] }))).toMatchObject({ committed: true });
    expect(devices.has(target.id)).toBe(true);
  });

  test("G1, P6: restarting preserves the snapshot watermark for this relay identity only", async () => {
    const first = pc();
    await member(first.devices);
    expect(await read(first.ports, page({ version: 9 }))).toMatchObject({ committed: true });
    const reopened = pc(first.dir);
    expect(reopened.devices.accountError).toBeNull();
    expect(await read(reopened.ports, page({ version: 8 }))).toMatchObject({ committed: false, reason: "stale" });
    const rotated = "a".repeat(32);
    expect(await read(pc(first.dir, rotated).ports, page({ version: 1, server_id: rotated }))).toMatchObject({ committed: true });
  });

  test("G1: a snapshot older than the last one applied is refused", async () => {
    const { devices, ports } = pc();
    await member(devices);
    const newer = page({});
    const older = page({});
    older.page = { ...older.page, version: 1 };
    newer.page = { ...newer.page, version: 5 };
    expect(await read(ports, newer)).toMatchObject({ committed: true });
    expect(await read(ports, older)).toEqual({ committed: false, reason: "stale" });
  });

});
