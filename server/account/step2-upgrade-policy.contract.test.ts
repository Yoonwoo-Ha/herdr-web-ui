import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountDeviceId } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import { createServer } from "../index.ts";
import { writePrivateState } from "../private-state.ts";
import { rotateRelayIdentity } from "../relay/identity.ts";
import { bounded, relayConnection } from "../relay/test-helpers.ts";
import { ACCOUNT, registerSnapshotPc } from "./listed-pc.test-helpers.ts";
import { ask, phone } from "./pairing.test-helpers.ts";
import { credentialStatus, hasReleaseFixtures, v057Fixture } from "./step2-upgrade-v057.test-helpers.ts";

const root = mkdtempSync(join(tmpdir(), "upgrade-policy-"));
const available = hasReleaseFixtures();
let release: Awaited<ReturnType<typeof v057Fixture>>;
beforeAll(async () => { if (available) release = await v057Fixture(join(root, "release")); }, 30_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A lock of this PC, appended to the release's safety log (`account-log.json`) as that release appends one. */
function appendReleaseLock(stateDir: string, account: string): void {
  const path = join(stateDir, "account-log.json");
  const log = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as { next: number; entries: unknown[] } : { v: 1, next: 1, base: [], entries: [], waiting: [] };
  const record = { v: 1, id: randomBytes(16).toString("hex"), kind: "lock", account, target: null, signer: "pc", signed_at: new Date().toISOString(), signature: "" };
  writePrivateState(path, { ...log, next: log.next + 1, entries: [...log.entries, { n: log.next, got: "pc", record }] });
}

test.skipIf(!available).each(["lock", "held-key"] as const)(
  "a real release’s %s no longer refuses an eligible phone after upgrade and restart", async policy => {
    const stateDir = mkdtempSync(join(root, "pc-"));
    const service = new FakeAccountService();
    service.opensAll = true;
    const serverId = await registerSnapshotPc(service, { stateDir }, rotateRelayIdentity(stateDir));
    const owner = await phone();
    const target = await phone();
    const listed = await phone();
    service.registerDevice(ACCOUNT, owner.spki, "Owner");
    service.registerDevice(ACCOUNT, target.spki, "Target");
    service.registerDevice(ACCOUNT, listed.spki, "Listed phone");
    const epoch = Date.now();
    const wall = spyOn(Date, "now").mockReturnValue(epoch);
    let online = true;
    const accountService = { url: "https://account.test", fetch: (request: Request) =>
      online ? service.fetch(request) : Promise.reject(new TypeError("fixture offline")) };
    const old = release(stateDir);
    let cookie: string;
    let olderCookie: string;
    let targetId: string;
    try {
      const { devices } = old.context.services;
      const member = devices.pairRelay(devices.startPairing(epoch - 3_000).code, "Owner", owner.spki, epoch - 3_000);
      if (!member || !devices.linkAccountKey(member.device.id, owner.spki, owner.spki, ACCOUNT)) throw new Error("Release member failed");
      const older = devices.pair(devices.startPairing(epoch - 4_000).code, "Older browser", "drive", epoch - 4_000);
      if (!older) throw new Error("Release older browser failed");
      olderCookie = older.token;
      const targetRow = devices.pairRelay(devices.startPairing(epoch - 2_000).code, "Target", target.spki, epoch - 2_000);
      if (!targetRow || !devices.linkAccountKey(targetRow.device.id, target.spki, target.spki, ACCOUNT)) throw new Error("Release target failed");
      targetId = targetRow.device.id;
      const paired = devices.pair(devices.startPairing(epoch - 1_000).code, "Newer browser", "drive", epoch - 1_000);
      if (!paired) throw new Error("Release browser failed");
      cookie = paired.token;
      expect(await credentialStatus(old.port, cookie)).toBe(200);
      expect(await credentialStatus(old.port, olderCookie)).toBe(200);
    } finally { await old.stop(); }
    const startRelease = () => release(stateDir, { accountOpensAll: true, accountService });
    let released = startRelease();
    const listedId = accountDeviceId(serverId, listed.spki);
    let baseline: number[] = [];
    try {
      expect(await released.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      switch (policy) {
        case "lock": {
          await released.stop();
          appendReleaseLock(stateDir, ACCOUNT);
          // The released server enforces its standing lock, including the old registry teardown.
          released = startRelease();
          break;
        }
        case "held-key":
          expect(released.context.services.devices.sessionRow(listedId)).toBeNull();
          break;
      }
      baseline = [await credentialStatus(released.port, cookie), await credentialStatus(released.port, olderCookie)];
      expect(baseline[0]).toBe(policy === "held-key" ? 200 : 401);
      if (policy === "lock") expect(baseline[1]).toBe(401);
    } finally {
      await released.stop();
    }
    const expected = baseline;
    const start = () => createServer({ stateDir, port: 0, hostname: "127.0.0.1", token: "matrix-owner",
      tailscaleOwner: null, sidecar: false, accountOpensAll: true, accountService });
    online = false;
    const upgraded = start();
    try {
      expect([await credentialStatus(upgraded.port, cookie), await credentialStatus(upgraded.port, olderCookie)]).toEqual(expected);
      if (policy === "held-key") expect(upgraded.context.services.devices.sessionRow(listedId)).toBeNull();
    } finally {
      await upgraded.stop();
    }
    const restarted = createServer({ stateDir, port: 0, hostname: "127.0.0.1", token: "matrix-owner",
      tailscaleOwner: null, sidecar: false, accountOpensAll: true, accountService });
    try {
      const statuses = async () => [await credentialStatus(restarted.port, cookie), await credentialStatus(restarted.port, olderCookie)];
      expect(await statuses()).toEqual(expected);
      online = true;
      expect(await restarted.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      expect(await statuses()).toEqual(expected);
      if (policy === "lock" && targetId) expect(restarted.context.services.devices.sessionRow(targetId)).toBeNull();
      expect(restarted.context.services.devices.sessionRow(listedId)?.key).toBe(listed.spki);
      const closes: (() => void)[] = [];
      try {
        const link = await relayConnection({ stateDir, app: restarted, closes, close: () => {} }, { serverId });
        await bounded(link.auth({ id: listedId, publicKey: listed.spki, keys: listed.keys }));
        expect((await ask(link, "/api/devices")).status).toBe(200);
      } finally { for (const close of closes) close(); }
    } finally {
      await restarted.stop();
      wall.mockRestore();
    }
  }, 20_000,
);
