import { expect, spyOn, test } from "bun:test";
import { signAllow } from "../../shared/account-allow.ts";
import { accountDeviceId } from "../../shared/account-records.ts";
import { ACCOUNT_APPROVAL, ACCOUNT_OPENS_ALL_FEATURE, FrameType } from "../../shared/relay-mux.ts";
import { relayConnection } from "../relay/test-helpers.ts";
import { ACCOUNT, pressInto } from "./listed-pc.test-helpers.ts";
import { pairingPc, phone, type Pc, type Phone } from "./pairing.test-helpers.ts";
import { JOIN_HOLD_MS } from "./join-hold.ts";
import { AccountService } from "../../src/lib/account/service.ts";
import { memoryAccountStore, memoryLock } from "../../src/lib/account/store.ts";

async function connectListedBeforeSwitch(p: Pc, pc: string, device: Phone): Promise<void> {
  expect(await p.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const clock = spyOn(Date, "now").mockReturnValue(Date.now() + JOIN_HOLD_MS + 1);
  try {
    const id = accountDeviceId(pc, device.spki);
    const link = await relayConnection(p, { serverId: pc });
    expect(await link.auth({ id, keys: device.keys, publicKey: device.spki }, [ACCOUNT_OPENS_ALL_FEATURE])).toMatchObject({ device_id: id });
    link.stop();
  } finally { clock.mockRestore(); }
}

test("after a refused reply the waiting client gets a fresh request that an admitted client can approve", async () => {
  const p = await pairingPc({ server: { accountOpensAll: true } });
  try {
    const { services } = p.app.context;
    await pressInto(p.account, services);
    const pc = services.relay.currentIdentity()?.server_id;
    if (!pc) throw new Error("Missing PC identity");
    const client = async (label: string, skew = 0) => {
      const store = memoryAccountStore(), device = await phone();
      const key = { public_spki: device.spki, private_key: device.keys.privateKey };
      const token = p.account.issueToken(ACCOUNT), no = p.account.registerSessionKey(token, key.public_spki, label);
      await store.set("session", { service: "https://account.test", account: ACCOUNT, provider: "github", access_token: token,
        refresh_token: "unused", expires_at: Date.now()+3_600_000, sign_in_id: label });
      await store.set("signin_key", { key, account: ACCOUNT, no, sign_in_id: label });
      return { device, key: key.public_spki, service: new AccountService({ store, fetch: p.account.fetch, lock: memoryLock(), now: () => Date.now()+skew }) };
    };
    const older = await client("older", 2000);
    await connectListedBeforeSwitch(p, pc, older.device);
    p.devices.setListedApproval(true);
    const waiting = await client("waiting"), target = await client("phone"), newer = await client("newer");
    expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    const request = p.devices.listedApprovals().find(r => r.key === target.key)?.request;
    if (!request) throw new Error("Missing pending request");
    expect(p.devices.noticeReplay(accountDeviceId(pc, older.key))?.notices.find(r => r.key === target.key)).toMatchObject({ approval_required: true });
    await target.service.askListedApproval(pc, request, target.key, "android");
    const [card] = await older.service.listedApprovals();
    if (!card) throw new Error("No card for the older device");
    expect(card).toMatchObject({ request, server_id: pc, key: target.key, label: "phone", os: "android" });
    expect(await newer.service.listedApprovals()).toEqual([]);
    await expect(newer.service.allowRequest(card)).rejects.toMatchObject({ code: "older_device" });
    await waiting.service.allowRequest(card);
    expect(await older.service.listedApprovals()).toEqual([]);
    const id = accountDeviceId(pc, target.key);
    await services.accountMailbox.pull();
    expect(p.devices.sessionRow(id)).toBeNull();
    const reconnect = await relayConnection(p, { serverId: pc });
    let replacement = "";
    reconnect.onFrame = frame => {
      if (frame.type === FrameType.SESSION_ERROR && frame.payload.hold?.reason === "approval") replacement = frame.payload.hold.request;
    };
    await expect(reconnect.auth({ id, keys: target.device.keys, publicKey: target.key }, [ACCOUNT_OPENS_ALL_FEATURE, ACCOUNT_APPROVAL])).rejects.toThrow();
    expect(await reconnect.serverError).toBe("held");
    expect(replacement).toMatch(/^[a-f0-9]{32}$/);
    expect(replacement).not.toBe(request);
    await target.service.askListedApproval(pc, replacement, target.key, "android");
    const [fresh] = await older.service.listedApprovals();
    expect(fresh).toMatchObject({ request: replacement, server_id: pc, key: target.key });
    if (!fresh) throw new Error("Missing replacement request");
    await older.service.allowRequest(fresh);
    const release = p.devices.allowListed.bind(p.devices);
    const wait = spyOn(p.devices, "allowListed").mockImplementationOnce((key, request, signer) => {
      services.accountRows?.store()?.waitForRead(new Set([id]));
      return release(key, request, signer);
    });
    try { await services.accountMailbox.pull(); } finally { wait.mockRestore(); }
    expect(p.devices.sessionRow(id)).toBeNull();
    await services.accountMailbox.pull();
    expect(p.devices.sessionRow(id)).toMatchObject({ key: target.key, role: "drive" });
  } finally { await p.close(); }
});

test.each(["older", "older waiting", "paired here", "watch pairing", "newer", "unlisted", "expired", "another PC", "another key", "previous request", "bad signature", "own window", "decline"])(
  "a listed hold is released only by its own PC or a fresh scoped older-device signature: %s", async source => {
    let mail: unknown = null;
    const p = await pairingPc({ server: { accountOpensAll: true }, accountFetch: async (req, service) => {
      const mailbox = new URL(req.url).pathname === "/v1/pc/mailbox";
      const body = mailbox ? await req.clone().json() : null;
      const res = await service.fetch(req);
      if (!mailbox || mail === null || !res.ok) return res;
      if (body.ack !== null) { mail = null; return res; }
      return Response.json({ ...await res.json(), records: [{ seq: 1, record: mail }] });
    } });
    try {
      const { services } = p.app.context;
      await pressInto(p.account, services);
      const server_id = services.relay.currentIdentity()?.server_id;
      if (!server_id) throw new Error("missing PC ID");
      const admin = (body: unknown, headers = {}) => p.local("/api/account/approval", { method: "POST", headers: { "x-herdr-machine": "1", ...headers }, body });
      expect((await p.local("/api/account/approval")).body).toMatchObject({ required: false });
      const older = await phone(), target = await phone(), newer = await phone(), unlisted = await phone();
      p.account.registerDevice(ACCOUNT, older.spki, "Older");
      if (source === "paired here" || source === "watch pairing") {
        const pair = p.devices.pairRelayApproved("Older", older.spki, { path: "code" });
        if (!pair) throw new Error("Missing local pairing");
        if (source === "watch pairing") p.devices.update(pair.device.id, { role: "watch" });
      } else if (source !== "older waiting") await connectListedBeforeSwitch(p, server_id, older);
      expect((await admin({ required: true })).body).toMatchObject({ required: true });
      for (const [key, label] of [[target.spki,"Target"], [newer.spki,"Newer"]] as const) p.account.registerDevice(ACCOUNT, key, label);
      expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
      if (source === "older waiting") expect(p.devices.listedApprovals().map(r => r.key)).toContain(older.spki);
      if (source === "newer") {
        const own = p.devices.listedApprovals().find(r => r.key === newer.spki);
        if (!own) throw new Error("Missing approval for the newer signer");
        expect((await admin({ request: own.request, key: newer.spki })).status).toBe(200);
        expect(p.devices.sessionRow(accountDeviceId(server_id, newer.spki))?.role).toBe("drive");
      }
      const request = p.devices.listedApprovals().find(r => r.key === target.spki)?.request;
      if (!request) throw new Error("missing target approval");
      const id = accountDeviceId(server_id, target.spki);
      expect(p.devices.sessionRow(id)).toBeNull();
      if (source === "decline") {
        expect((await admin({ required: false })).body).toMatchObject({ required: false, requests: expect.arrayContaining([expect.objectContaining({ request })]) });
        const expired = spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 86_400_000);
        try {
          expect((await admin({ request, key: target.spki })).status).toBe(409);
          expect((await admin({ decline: request, key: target.spki })).status).toBe(409);
          expect(p.devices.isTombstoned(target.spki)).toBe(false);
        } finally { expired.mockRestore(); }
        expect((await admin({ decline: "stale", key: target.spki })).status).toBe(409);
        expect((await admin({ decline: request, key: target.spki }, { "x-forwarded-for": "10.0.0.9" })).status).toBe(401);
        expect(p.devices.isTombstoned(target.spki)).toBe(false);
        expect((await admin({ decline: request, key: target.spki })).status).toBe(200);
        expect(p.devices.isTombstoned(target.spki)).toBe(true);
        expect((await admin({ request, key: target.spki })).status).toBe(409);
        expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
        expect(p.devices.listedApprovals().map(r => r.key)).not.toContain(target.spki);
        expect(p.devices.isTombstoned(newer.spki)).toBe(false);
      } else if (source === "own window") {
        await admin({ required: false });
        expect((await admin({ request, key: target.spki }, { "x-forwarded-for": "10.0.0.9" })).status).toBe(401);
        expect(p.devices.sessionRow(id)).toBeNull();
        expect((await admin({ request, key: target.spki })).status).toBe(200);
      } else {
        const features = [ACCOUNT_OPENS_ALL_FEATURE, ACCOUNT_APPROVAL];
        const credentials = { id, publicKey: target.spki, keys: target.keys };
        if (source === "older") {
          const attempt = await relayConnection(p, { serverId: server_id });
          const errorFrame = Promise.withResolvers<unknown>();
          attempt.onFrame = frame => { if (frame.type === FrameType.SESSION_ERROR) errorFrame.resolve(frame.payload); };
          await Promise.all([expect(attempt.auth(credentials, features)).rejects.toThrow(), attempt.serverError]);
          expect(await errorFrame.promise).toMatchObject({ code: "held", hold: { reason: "approval", request } });
        }
        const signer = source === "newer" ? newer : source === "unlisted" ? unlisted : older;
        const record = await signAllow({ kind: "allow", account: ACCOUNT, signer: signer.spki, key: source === "another key" ? newer.spki : target.spki,
          request: source === "previous request" ? "f".repeat(32) : request, server_id: source === "another PC" ? "a".repeat(32) : server_id,
          issued_at: new Date(Date.now() - (source === "expired" ? 300_001 : 0)).toISOString() }, signer.keys.privateKey);
        mail = source === "bad signature" ? { ...record, signer: unlisted.spki } : record;
        if (source === "older") {
          const clock = spyOn(Date, "now").mockReturnValue(Date.now()+60_001);
          try {
            const retry = await relayConnection(p, { serverId: server_id });
            expect(await retry.auth(credentials, features)).toMatchObject({ device_id: id });
            retry.stop();
          } finally { clock.mockRestore(); }
        } else {
          await services.accountMailbox.pullForRefusedSignIn();
          if (source === "expired") {
            const renewed = p.devices.listedApprovals().find(r => r.key === target.spki);
            expect(renewed?.request).toMatch(/^[a-f0-9]{32}$/);
            expect(renewed?.request).not.toBe(request);
          } else if (["newer", "unlisted", "bad signature", "another PC", "another key", "previous request"].includes(source)) {
            expect(p.devices.listedApprovals().find(r => r.key === target.spki)?.request).toBe(request);
          }
        }
      }
      if (source === "older" || source === "paired here" || source === "own window") expect(p.devices.sessionRow(id)).toMatchObject({ key: target.spki, role: "drive" });
      else expect(p.devices.sessionRow(id)).toBeNull();
    } finally { await p.close(); }
  });
