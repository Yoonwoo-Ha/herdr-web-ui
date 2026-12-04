import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountDeviceId, newRecordId, signSafetyRecord } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import { parseSnapshotPage } from "../../shared/account-snapshot.ts";
import { createServer } from "../index.ts";
import { relayIdentityPath, rotateRelayIdentity } from "../relay/identity.ts";
import { readDeviceRegistry } from "../devices.ts";
import { bounded, relayConnection, TestClock } from "../relay/test-helpers.ts";
import { provingDevice } from "./key-proof.test-helpers.ts";
import { askRecovery } from "./recovery.ts";
import { JOIN_HOLD_MS } from "./join-hold.ts";
import { ACCOUNT, registerSnapshotPc } from "./listed-pc.test-helpers.ts";
import { ask, phone } from "./pairing.test-helpers.ts";
import { credentialStatus, hasReleaseFixtures, v057Fixture } from "./step2-upgrade-v057.test-helpers.ts";

const root = mkdtempSync(join(tmpdir(), "upgrade-denial-"));
const available = hasReleaseFixtures();
let release: Awaited<ReturnType<typeof v057Fixture>>;
beforeAll(async () => { if (available) release = await v057Fixture(join(root, "release")); }, 30_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const day = 86_400_000;

async function fixture(history: "original" | "rollback", signer: "legacy" | "listed" = "legacy", siblingPhones: Awaited<ReturnType<typeof phone>>[] = []) {
  const stateDir = mkdtempSync(join(root, "pc-"));
  const sibling = siblingPhones.length ? mkdtempSync(join(root, "sibling-")) : undefined;
  const service = new FakeAccountService();
  service.opensAll = true;
  const serverId = await registerSnapshotPc(service, { stateDir }, rotateRelayIdentity(stateDir));
  const owner = await phone();
  const victim = await phone();
  const member = signer === "legacy" ? owner : await phone();
  service.registerDevice(ACCOUNT, owner.spki, "Older signer");
  service.registerDevice(ACCOUNT, victim.spki, "Legacy target");
  const now = Date.now();
  let online = false;
  let omitKey: string | undefined;
  const start = (desktopOwner?: { input: ReadableStream<Uint8Array>; write(line: string): void }) => createServer({
    stateDir, ...(sibling ? { siblingStateDir: sibling } : {}), port: 0, hostname: "127.0.0.1", token: "matrix-owner", tailscaleOwner: null, sidecar: false,
    accountOpensAll: true, ...(desktopOwner ? { platform: "linux", desktopOwner } : {}), accountService: { url: "https://account.test", fetch: async request => {
      if (!online) return Promise.reject(new TypeError("fixture offline"));
      const response = await service.fetch(request);
      if (omitKey && new URL(request.url).pathname === "/v1/pc/snapshot" && response.ok) {
        const page = parseSnapshotPage(await response.json());
        return Response.json({ ...page, devices: page.devices.filter(row => row.key !== omitKey) });
      }
      return response;
    } },
  });
  const initial = release(stateDir);
  let cookie: string;
  try {
    const { devices } = initial.context.services;
    const paired = devices.pairRelay(devices.startPairing(now - 3_000).code, "Local member", member.spki, now - 3_000);
    if (!paired || !devices.linkAccountKey(paired.device.id, member.spki, member.spki, ACCOUNT)) throw new Error("Release pairing failed");
    const browser = devices.pair(devices.startPairing(now - 1_000).code, "Unrelated browser", "drive", now - 1_000);
    if (!browser) throw new Error("Release browser pairing failed");
    cookie = browser.token;
    expect(await credentialStatus(initial.port, cookie)).toBe(200);
  } finally { await initial.stop(); }
  if (history === "rollback") await start().stop();
  const old = release(stateDir);
  let targetId: string;
  const closes: (() => void)[] = [];
  try {
    const { devices } = old.context.services;
    const ahead = now + 2 * day;
    const paired = devices.pairRelay(devices.startPairing(ahead).code, "Legacy target", victim.spki, ahead);
    if (!paired || !devices.linkAccountKey(paired.device.id, victim.spki, victim.spki, ACCOUNT)) throw new Error("Release target pairing failed");
    targetId = paired.device.id;
    const link = await relayConnection({ stateDir, app: old, closes, close: () => {} }, { serverId }, release.RelaySession);
    await link.auth({ id: targetId, keys: victim.keys, publicKey: victim.spki });
    expect((await ask(link, "/api/devices")).status).toBe(200);
    expect(await credentialStatus(old.port, cookie)).toBe(200);
  } finally {
    for (const close of closes) close();
    await old.stop();
  }
  const importedIds: string[] = [];
  if (sibling) {
    mkdirSync(join(sibling, "relay"), { recursive: true });
    copyFileSync(relayIdentityPath(stateDir), relayIdentityPath(sibling));
    const other = release(sibling);
    try {
      for (const key of siblingPhones) {
        const store = other.context.services.devices;
        const row = store.pairRelay(store.startPairing().code, "Sibling phone", key.spki);
        if (!row) throw new Error("Release sibling failed to pair");
        importedIds.push(row.device.id);
      }
    } finally { await other.stop(); }
    const merged = release(stateDir, { siblingStateDir: sibling });
    try {
      const registry = readDeviceRegistry(join(stateDir, "devices.json"));
      if (registry.kind !== "ok") throw new Error("No release-merged registry");
      expect(importedIds.map(id => registry.devices.find(row => row.id === id)?.imported)).toEqual(siblingPhones.map(() => true));
    } finally { await merged.stop(); }
  }
  const record = await signSafetyRecord({ v: 1, kind: "block", account: ACCOUNT, signer: owner.spki, signer_no: 1,
    target: victim.spki, target_no: 2, nonce: newRecordId(), signed_at: new Date(now).toISOString() }, owner.keys.privateKey);
  return { stateDir, service, serverId, owner, victim, targetId, importedIds, cookie, record, start,
    omit: (key: string) => { omitKey = key; },
    connect: () => { online = true; } };
}

test.skipIf(!available || process.platform !== "linux")("screen and recovery decisions admit the exact keys", async () => {
  const [approvedCopy, otherCopy] = await Promise.all([phone(), phone()]);
  const pc = await fixture("original", "legacy", [approvedCopy, otherCopy]);
  const [approvedId, otherId] = pc.importedIds;
  if (!approvedId || !otherId) throw new Error("Missing release import");
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const app = pc.start({ input: stream.readable, write() {} });
  const closes: (() => void)[] = [];
  const local = { stateDir: pc.stateDir, app, closes, close() {} };
  try {
    const { accountMailbox, devices, localConfirms } = app.context.services;
    const [relay, screen, newScreen, recovered, priorRecovery] = await Promise.all([phone(), phone(), phone(), phone(), phone()]);
    const confirm = async (key: typeof screen, via: "screen" | "recover") => {
      const pending = await provingDevice(local, devices.startPairing().code, { serverId: pc.serverId }, key);
      await pending.pending;
      const request = localConfirms?.pending().find(entry => entry.action.kind === "approve_key" && entry.action.fingerprint === pending.fingerprint);
      if (!request || request.action.kind !== "approve_key") throw new Error("No matching PC screen confirmation");
      if (via === "recover") {
        const answer = await askRecovery(pc.stateDir, { act: "admit", pending: request.action.pending, fingerprint: pending.fingerprint });
        expect(answer).toHaveProperty("admitted");
      } else {
        const answer = localConfirms?.answer(request.id);
        await writer.write(new TextEncoder().encode(`${JSON.stringify({ approve: request.id })}\n`));
        expect(await answer).toBe("approved");
      }
      const row = devices.list(null).find(row => devices.relayKeyOf(row.id) === key.spki);
      if (!row) throw new Error("Owner decision did not write a device row");
      expect(devices.originOf(row.id)?.from).toBe(via === "screen" ? "pc" : "recover");
      return row.id;
    };
    const signedStatus = async (key: typeof screen, id: string) => {
      const link = await relayConnection(local, { serverId: pc.serverId });
      const admitted = await bounded(link.auth({ id, keys: key.keys, publicKey: key.spki }).then(() => true, () => false));
      return admitted ? (await ask(link, "/api/devices")).status : 401;
    };
    const relayRow = devices.pairRelay(devices.startPairing().code, "Ordinary phone", relay.spki);
    if (!relayRow) throw new Error("Ordinary pairing failed");
    const screenId = await confirm(screen, "screen");
    const priorId = await confirm(priorRecovery, "recover");
    for (const key of [relay, screen, newScreen, recovered, priorRecovery, approvedCopy, otherCopy]) expect(pc.service.registerDevice(ACCOUNT, key.spki, "Numbered phone")).toBeGreaterThan(pc.record.target_no);
    pc.connect();
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(await signedStatus(relay, relayRow.device.id)).toBe(200);
    expect(await signedStatus(screen, screenId)).toBe(200);
    expect(await signedStatus(priorRecovery, priorId)).toBe(200);
    expect(await signedStatus(approvedCopy, approvedId)).toBe(200);
    expect(await signedStatus(otherCopy, otherId)).toBe(200);
    const newId = await confirm(newScreen, "screen");
    const recoverId = await confirm(recovered, "recover");
    expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect({ existingScreen: await signedStatus(screen, screenId), newScreen: await signedStatus(newScreen, newId),
      recovered: await signedStatus(recovered, recoverId), cookie: await credentialStatus(app.port, pc.cookie),
      approvedCopy: await signedStatus(approvedCopy, approvedId) })
      .toEqual({ existingScreen: 200, newScreen: 200, recovered: 200, cookie: 200, approvedCopy: 200 });
  } finally {
    for (const close of closes) close();
    await app.stop();
    writer.releaseLock();
  }
}, 20_000);

test.skipIf(!available).each(["proof-present", "proof-later"] as const)(
  "rollback target retains its session without acquiring authority: %s", async proof => {
    const pc = await fixture("rollback");
    const app = pc.start();
    try {
      const { devices, accountMailbox } = app.context.services;
      expect(devices.sessionRow(pc.targetId)?.key).toBe(pc.victim.spki);
      expect(devices.isAccountApproverSession(pc.targetId, pc.victim.spki)).toBe(false);
      if (proof === "proof-present") {
        pc.connect();
        expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      }
      expect(await credentialStatus(app.port, pc.cookie)).toBe(200);
    } finally { await app.stop(); }
  }, 15_000,
);

test.skipIf(!available).each(["hold", "expired", "service-off", "live"] as const)(
  "listed signer session checks its owning store: %s", async standing => {
    const pc = await fixture("original", "listed");
    const app = pc.start();
    const clock = new TestClock();
    const epoch = Date.now();
    const wall = spyOn(Date, "now").mockImplementation(() => epoch + clock.now());
    try {
      const { devices, accountMailbox } = app.context.services;
      devices.useClock(clock);
      pc.connect();
      expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      if (standing !== "hold") clock.advance(JOIN_HOLD_MS + 1);
      if (standing === "expired") {
        clock.advance(61 * day);
        expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      }
      if (standing === "service-off") {
        pc.service.opensAll = false;
        pc.service.reportsStep2Off = true;
        await accountMailbox.readSnapshot();
      }
      expect(devices.sessionRow(accountDeviceId(pc.serverId, pc.owner.spki))?.key ?? null)
        .toBe(standing === "live" ? pc.owner.spki : null);
      expect(await credentialStatus(app.port, pc.cookie)).toBe(200);
    } finally {
      wall.mockRestore();
      await app.stop();
    }
  }, 15_000,
);

test.skipIf(!available).each(["hold", "expired", "frozen"] as const)(
  "an owner sees a pending Not me only from a live member: %s", async standing => {
    const pc = await fixture("original", "listed");
    pc.omit(pc.victim.spki);
    const app = pc.start();
    const now = Date.now();
    const wall = spyOn(Date, "now").mockReturnValue(now);
    try {
      pc.connect();
      const { devices, accountMailbox } = app.context.services;
      expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      if (standing !== "hold") wall.mockReturnValue(now + JOIN_HOLD_MS + 1);
      if (standing === "expired") {
        wall.mockReturnValue(now + 61 * day);
        expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      }
      if (standing === "frozen") {
        expect(app.context.services.safetyLog?.append({ got: "snapshot", record: {
          v: 1, kind: "freeze", id: `f:${"c".repeat(64)}`, account: ACCOUNT, target: pc.owner.spki,
          after: 1, signer: "service", signed_at: new Date(now).toISOString(), signature: "",
        } }).outcome).toBe("applied");
      }
      expect((await devices.applyBlock(pc.record, "mailbox")).outcome).toBe("refused");
      expect([...devices.pendingNotMeRows()]).toEqual([]);
    } finally {
      wall.mockRestore();
      await app.stop();
    }
  }, 15_000,
);
