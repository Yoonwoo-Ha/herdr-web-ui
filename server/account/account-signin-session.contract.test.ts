import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { privateStateFs } from "../private-state.ts";
import { ACCOUNT_DEVICES_FILE } from "./account-devices.ts";
import { parseAccountDevicesFile } from "../../shared/account-snapshot.ts";
import { exportAccountKey, newRecordId, signAccountRecord } from "../../shared/account-records.ts";
import { applyAccountRecords } from "./records.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { relayFixture } from "../relay/test-helpers.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

const listedPc = () => createListedPc(close => closes.push(close));


describe("S2-25 an account-joined sign-in over the relay (S25)", () => {

  test.each(["revoke", "remove", "revoke_all"] as const)("offline restart preserves %s after the listed cache cannot be replaced", async act => {
    const { fixture, device, member, serverId } = await listedPc();
    const { devices } = fixture.app.context.services;
    const { stateDir } = fixture;
    const rename = privateStateFs.renameSync;
    const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
      if (to === join(stateDir, ACCOUNT_DEVICES_FILE)) throw new Error("replacement failed");
      rename(from, to);
    });
    try {
      switch (act) {
        case "revoke": expect(() => devices.revoke(device.id)).toThrow("replacement failed"); break;
        case "revoke_all": expect(() => devices.revokeAll()).toThrow("replacement failed"); break;
        case "remove": {
          const record = await signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, signer: device.publicKey,
            key: device.publicKey, id: newRecordId(), issued_at: new Date().toISOString() }, device.keys.privateKey);
          await expect(applyAccountRecords(devices, [record], serverId)).rejects.toThrow("replacement failed");
          break;
        }
      }
    } finally { fault.mockRestore(); }
    expect(devices.has(device.id)).toBe(false);
    const registry = () => parseAccountDevicesFile(JSON.parse(readFileSync(join(stateDir, ACCOUNT_DEVICES_FILE), "utf8"))).devices;
    expect(registry().map(row => row.id)).toEqual([device.id]);
    fixture.app.stop();
    const recovered = relayFixture(false, { stateDir, accountOpensAll: true, accountService: { url: "off" } });
    try {
      const restarted = recovered.app.context.services.devices;
      expect(restarted.isTombstoned(device.publicKey)).toBe(act !== "remove");
      expect(restarted.has(member.id)).toBe(act !== "revoke_all");
      expect(restarted.has(device.id)).toBe(false);
      expect(registry()).toEqual([]);
      expect(existsSync(join(stateDir, "device-journal.json"))).toBe(false);
    } finally { recovered.app.stop(); }
  });

  test("T20, P8: revoke-all intent and all session closes survive a failed account registry write", async () => {
    const { fixture, device, member } = await listedPc();
    const { devices } = fixture.app.context.services;
    const intent = join(fixture.stateDir, "revoke-all.json");
    const closedWithDeny: string[] = [];
    for (const id of [member.id, device.id]) devices.onRevoke(id, () => { if (existsSync(intent)) closedWithDeny.push(id); });
    const replace = privateStateFs.renameSync;
    const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
      if (to === join(fixture.stateDir, ACCOUNT_DEVICES_FILE)) throw new Error("cache unavailable");
      replace(from, to);
    });
    try { expect(() => devices.revokeAll()).toThrow("cache unavailable"); } finally { fault.mockRestore(); }
    expect(closedWithDeny.sort()).toEqual([member.id, device.id].sort());
    expect(devices.has(member.id)).toBe(false);
    expect(existsSync(intent)).toBe(true);
    fixture.app.stop();
    const recovered = relayFixture(false, { stateDir: fixture.stateDir, accountOpensAll: true, accountService: { url: "off" } });
    try {
      expect(recovered.app.context.services.devices.account()).toBeNull();
      expect(recovered.app.context.services.devices.has(device.id)).toBe(false);
      expect(existsSync(intent)).toBe(false);
    } finally { recovered.app.stop(); }
  });

  for (const deny of ["local revoke", "account removal"] as const) {
    test(`T34, G6: a valid list cannot restore a key covered by its ${deny}`, async () => {
      const { fixture, device, serverId } = await listedPc();
      const { services } = fixture.app.context;
      if (deny === "local revoke") {
        expect(services.devices.revoke(device.id)).toBe(true);
      } else {
        const record = await signAccountRecord({ v: 1, kind: "remove", account: ACCOUNT, signer: device.publicKey, key: device.publicKey,
          id: newRecordId(), issued_at: "2026-11-01T00:00:00.000Z" }, device.keys.privateKey);
        expect(await applyAccountRecords(services.devices, [record], serverId)).toMatchObject([{ outcome: "applied" }]);
      }
      expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      expect(services.devices.isTombstoned(device.publicKey)).toBe(deny === "local revoke");
      expect(services.devices.has(device.id)).toBe(false);
    });
  }

  test("a pending signed removal cannot be overridden by an older device list", async () => {
    const { fixture, service, member } = await listedPc();
    const { accountMailbox } = fixture.app.context.services;
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const key = await exportAccountKey(keys.publicKey);
    service.registerDevice(ACCOUNT, key, "Arrived while a removal waited");
    expect(accountMailbox.wait(await signAccountRecord({ v: 1, kind: "remove", id: newRecordId(), account: ACCOUNT,
      key, signer: member.publicKey, issued_at: new Date().toISOString() }, member.keys.privateKey))).toBe(true);
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(fixture.app.context.services.accountRows?.rowsByKey(key)).toEqual([]);
  });



});
