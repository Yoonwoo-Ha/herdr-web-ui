import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accountDeviceId, newRecordId, signAccountRecord } from "../../shared/account-records.ts";
import { parseAccountDevicesFile } from "../../shared/account-snapshot.ts";
import { createListedPc } from "./listed-pc.test-helpers.ts";
import { bounded, relayConnection, relayFixture } from "../relay/test-helpers.ts";
import { ACCOUNT_DEVICES_FILE } from "./account-devices.ts";
import { applyAccountRecords } from "./records.ts";

const account = "acct_1";
const at = "2026-01-01T00:00:00.000Z";
type Removal = (pc: Pick<Awaited<ReturnType<typeof createListedPc>>, "fixture" | "member">, target: string, serverId: string) => Promise<void>;

/** Obtain a fresh PC listing confirmation before disconnecting. Offline cache use alone cannot establish membership. */
async function expectRemoval(remove: Removal) {
  const releases: (() => void)[] = [];
  let offline = false;
  const pc = await createListedPc(fn => releases.push(fn), undefined, () => offline ? new Response(null, { status: 503 }) : undefined);
  const { fixture, serverId, device } = pc;
  try {
    const { id, publicKey } = device;
    const path = join(fixture.stateDir, ACCOUNT_DEVICES_FILE);
    const persisted = () => parseAccountDevicesFile(JSON.parse(readFileSync(path, "utf8"))).devices.map(row => row.id);
    offline = true;
    const link = await relayConnection(fixture, { serverId });
    expect(await link.auth(device)).toMatchObject({ device_id: id });
    const disksAtClose: string[][] = [];
    const { devices } = fixture.app.context.services;
    devices.onRevoke(id, () => disksAtClose.push(persisted()));

    await remove({ ...pc, fixture }, publicKey, serverId);

    expect(disksAtClose).toEqual([[]]);
    expect(await bounded(link.serverError)).toBe("auth_revoked");
    await bounded(link.closed);
    expect(devices.has(id)).toBe(false);
    expect(persisted()).toEqual([]);
    fixture.app.stop();
    const restarted = relayFixture(false, { stateDir: fixture.stateDir, accountService: { url: "off" } });
    try { expect(restarted.app.context.services.devices.has(id)).toBe(false); } finally { restarted.app.stop(); }
  } finally {
    for (const release of releases.reverse()) release();
  }
}

test("T19, T37, P8: revoking the account row by ID closes its session and survives restart", async () => {
  await expectRemoval(async ({ fixture }, key, serverId) => {
    const { devices } = fixture.app.context.services;
    expect(devices.revoke(accountDeviceId(serverId, key))).toBe(true);
    expect(devices.isTombstoned(key)).toBe(true);
  });
});

test("T36, P8: signed removal persists the drop before closing the account session and survives restart", async () => {
  await expectRemoval(async ({ fixture, member }, key, serverId) => {
    const record = await signAccountRecord({ v: 1, kind: "remove", account, key, signer: member.publicKey,
      id: newRecordId(), issued_at: at }, member.keys.privateKey);
    expect(await applyAccountRecords(fixture.app.context.services.devices, [record], serverId)).toMatchObject([{ outcome: "applied" }]);
  });
});
