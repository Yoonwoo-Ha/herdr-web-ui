import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey } from "../../shared/account-records.ts";
import { DeviceStore, PairingRateLimitedError } from "../devices.ts";
import { relayFixture, TestClock } from "../relay/test-helpers.ts";
import { PcAccountState } from "./pc-binding.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function dir(): string {
  const made = mkdtempSync(join(tmpdir(), "ovis-redeem-"));
  dirs.push(made);
  return made;
}
function store(at: string, opensAll = true): DeviceStore {
  if (!opensAll) return new DeviceStore(at);
  return new DeviceStore(at, null, null, { pc: PcAccountState.open(at) });
}
async function key(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return exportAccountKey(pair.publicKey);
}

describe("a code redeemed now, its key admitted on the PC's screen later (S2-13 seams, T5, T72)", () => {
  test("T72: a reservation binds one code to one named key and commits only through every guard", async () => {
    const devices = store(dir());
    const [named, other] = [await key(), await key()];
    const { code } = devices.startPairing();
    // a wrong code spends a guess like today's pairing, and reserves nothing
    expect(devices.redeemCode(code === "000000" ? "000001" : "000000", "code", named)).toMatchObject({ ok: false });
    const redeemed = devices.redeemCode(code, "code", named);
    expect(redeemed).toMatchObject({ ok: true });
    const codeId = (redeemed as { codeId: string }).codeId;
    // nothing is written by the redemption; another key reserves a use of its own (T71: up to five at once)
    expect(devices.list(null)).toHaveLength(0);
    expect(devices.redeemCode(code, "code", other)).toMatchObject({ ok: true, codeId });
    // a key never reserved, or another code id, admits nobody
    expect(devices.admitConfirmed({ codeId, key: await key(), label: "Other", source: "screen" })).toBeNull();
    expect(devices.admitConfirmed({ codeId: "f".repeat(32), key: named, label: "Phone", source: "screen" })).toBeNull();
    // the confirmed key gets the row, with an origin the store sets from where the confirm came from
    const admitted = devices.admitConfirmed({ codeId, key: named, label: "Phone", source: "screen" });
    expect(admitted).not.toBeNull();
    expect(devices.list(null).map((row) => row.id)).toEqual([admitted!.id]);
    // the use is spent: the same reservation admits nobody again, nor does the other key's, shown on screen or not
    expect(devices.admitConfirmed({ codeId, key: named, label: "Phone", source: "screen" })).toBeNull();
    expect(devices.admitConfirmed({ codeId, key: other, label: "Other", source: "screen" })).toBeNull();
    // a late release of a reservation already taken frees nothing: the next code is the only way in again
    devices.releaseRedemption(codeId, named);
    expect(devices.redeemCode(code, "code", other)).toMatchObject({ ok: false });
    // a release must name both the code and the key; a second release of the same one is a no-op
    const next = devices.startPairing();
    const { codeId: nextId } = devices.redeemCode(next.code, "code", other) as { codeId: string };
    devices.releaseRedemption(nextId, named);
    expect(devices.redeemCode(next.code, "code", named)).toMatchObject({ ok: true });
    devices.releaseRedemption(nextId, named);
    devices.releaseRedemption(nextId, other);
    devices.releaseRedemption(nextId, other);
    const third = await key();
    const { codeId: thirdId } = devices.redeemCode(next.code, "code", third) as { codeId: string };
    devices.releaseRedemption(nextId, other);
    expect(devices.admitConfirmed({ codeId: thirdId, key: third, label: "Tablet", source: "screen" })).not.toBeNull();
  });

  test("T72: a released or restarted reservation admits nobody, and a removed key is refused at commit", async () => {
    const at = dir();
    const devices = store(at);
    const named = await key();
    const { code } = devices.startPairing();
    const { codeId } = devices.redeemCode(code, "code", named) as { codeId: string };
    devices.releaseRedemption(codeId, named);
    expect(devices.admitConfirmed({ codeId, key: named, label: "Phone", source: "screen" })).toBeNull();
    // a restart ends every reservation
    const second = store(at);
    const fresh = second.startPairing();
    const { codeId: id2 } = second.redeemCode(fresh.code, "code", named) as { codeId: string };
    expect(store(at).admitConfirmed({ codeId: id2, key: named, label: "Phone", source: "screen" })).toBeNull();
    // a key removed between the redemption and the confirm is refused in the commit turn
    const removed: string[] = [];
    second.onKeyRemoved((gone) => removed.push(gone));
    second.removeAccountKey(named, "acct_1", { id: "a".repeat(32), issuedAt: new Date().toISOString() });
    expect(removed).toEqual([named]);
    expect(second.admitConfirmed({ codeId: id2, key: named, label: "Phone", source: "screen" })).toBeNull();
  });

  test("P22: with the release flag off the seams take no code and pairRelay is today's", async () => {
    const devices = store(dir(), false);
    const named = await key();
    const { code } = devices.startPairing();
    expect(devices.redeemCode(code, "code", named)).toMatchObject({ ok: false });
    expect(devices.pairRelay(code, "Phone", named)).not.toBeNull();
  });

  test("T71: a code takes five reservations at once, a sixth key is refused, and a release frees its place", async () => {
    const devices = store(dir());
    const { code } = devices.startPairing();
    const keys = await Promise.all(Array.from({ length: 6 }, () => key()));
    const ids = keys.slice(0, 5).map((k) => (devices.redeemCode(code, "code", k) as { ok: boolean; codeId: string }));
    expect(ids.every((r) => r.ok)).toBe(true);
    expect(devices.redeemCode(code, "code", keys[5]!)).toMatchObject({ ok: false, reason: "in_use" });
    devices.releaseRedemption(ids[0]!.codeId, keys[0]!);
    expect(devices.redeemCode(code, "code", keys[5]!)).toMatchObject({ ok: true });
  });

  test("T71, T72: a first-link code is redeemed; a proved key unconfirmed gets no row and no binding, and a confirmed one waits to link", async () => {
    const devices = store(dir());
    const { code } = devices.startAccountPairing("acct_1");
    const k = await key();
    const redeemed = devices.redeemCode(code, "qr", k);
    expect(redeemed).toMatchObject({ ok: true });
    expect(devices.list(null)).toHaveLength(0);
    expect(devices.account()).toBeNull();
    const waiting = devices.admitConfirmed({ codeId: (redeemed as { codeId: string }).codeId, key: k, label: "Phone", source: "screen" });
    expect(waiting).toMatchObject({ role: "watch" });
    // the confirm makes no member: the row waits for its link, which the first-link rules take as today
    expect(devices.list(null)).toHaveLength(0);
    expect(devices.account()).toBeNull();
  });

  test("T5: the relay code cooldown refuses redemption of a valid code", async () => {
    const devices = store(dir());
    const named = await key();
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      const { code } = devices.startPairing(now);
      const wrong = code === "000000" ? "000001" : "000000";
      for (let j = 0; j < 5; j++) {
        expect(devices.redeemCode(wrong, "code", named, now)).toEqual({ ok: false, reason: "invalid_code" });
      }
    }
    const { code } = devices.startPairing(now);
    expect(() => devices.redeemCode(code, "code", named, now)).toThrow(PairingRateLimitedError);
  });

  test("T72: first-link confirmation reserves the join for the selected key", async () => {
    const devices = store(dir());
    const [named, other] = await Promise.all([key(), key()]);
    const { code, pairing } = devices.startAccountPairing("acct_1");
    const redeemed = devices.redeemCode(code, "qr", named);
    if (!redeemed.ok) throw new Error("Selected key did not reserve the code");
    const prior = devices.pairRelay(code, "Other", other);
    if (prior === null) throw new Error("Other key did not get a provisional row");
    const waiting = devices.admitConfirmed({ codeId: redeemed.codeId, key: named, label: "Phone", source: "screen" });
    if (waiting === null) throw new Error("Selected key was not confirmed");

    expect(devices.redeemCode(code, "qr", other)).toMatchObject({ ok: false });
    expect(devices.pairRelay(code, "Other", other)).toBeNull();
    expect(devices.linkAccountKey(prior.device.id, other, other, "acct_1", "", true)).toBeNull();
    expect(devices.linkAccountKey(waiting.id, named, named, "acct_1", "", true)).toMatchObject({ id: waiting.id, role: "drive" });
    expect(devices.accountPairingState(pairing.id)).toMatchObject({ state: "ended", ended: { why: "joined" }, joined: { device_id: waiting.id } });
  });

  test("T13: a first link can retry after its admission counter write fails", async () => {
    const at = dir();
    const devices = store(at);
    const named = await key();
    const { code, pairing } = devices.startAccountPairing("acct_1");
    const redeemed = devices.redeemCode(code, "qr", named);
    if (!redeemed.ok) throw new Error("Key did not reserve the code");
    const waiting = devices.admitConfirmed({ codeId: redeemed.codeId, key: named, label: "Phone", source: "screen" });
    if (waiting === null) throw new Error("Screen confirmation did not create a waiting row");
    const path = join(at, "account-pc.json");
    renameSync(path, `${path}.saved`);
    mkdirSync(path);
    try {
      expect(() => devices.linkAccountKey(waiting.id, named, named, "acct_1", "", true)).toThrow();
    } finally {
      rmSync(path, { recursive: true });
      renameSync(`${path}.saved`, path);
    }

    expect(devices.account()).toBeNull();
    expect(devices.accountPairingState(pairing.id)).toMatchObject({ state: "live", waiting: [{ id: waiting.id }] });
    expect(devices.linkAccountKey(waiting.id, named, named, "acct_1", "", true)).toMatchObject({ id: waiting.id, role: "drive" });
  });

  test("T71: every end of a code is heard, and a reservation it dropped is never confirmed after", async () => {
    const ends: string[] = [];
    const devices = store(dir());
    devices.onPairingEnded((codeId) => ends.push(codeId));
    const cancelled = devices.startPairing();
    const k = await key();
    const { codeId } = devices.redeemCode(cancelled.code, "code", k) as { codeId: string };
    devices.endPairing();
    expect(ends).toEqual([codeId]);
    expect(devices.admitConfirmed({ codeId, key: k, label: "Phone", source: "screen" })).toBeNull();
    const admittedCode = devices.startPairing();
    const { codeId: second } = devices.redeemCode(admittedCode.code, "code", k) as { codeId: string };
    devices.admitConfirmed({ codeId: second, key: k, label: "Phone", source: "screen" });
    expect(ends).toEqual([codeId, second]);
    const revoked = devices.startPairing();
    const { codeId: third } = devices.redeemCode(revoked.code, "code", await key()) as { codeId: string };
    devices.revokeAll();
    expect(ends).toEqual([codeId, second, third]);
  });

  test("T71: a relay identity reset ends the open code, and the hook hears it", async () => {
    const ends: string[] = [];
    const f = relayFixture(false, { accountOpensAll: true });
    try {
      const devices = f.app.context.services.devices;
      devices.onPairingEnded((codeId) => ends.push(codeId));
      const k = await key();
      const { codeId } = devices.redeemCode(devices.startPairing().code, "code", k) as { codeId: string };
      await f.app.context.services.relay.resetIdentity();
      expect(ends).toEqual([codeId]);
      expect(devices.admitConfirmed({ codeId, key: k, label: "Phone", source: "screen" })).toBeNull();
    } finally { f.close(); }
  });

  test("T71: a code that runs out its ten minutes ends on the store's own clock, and the hook hears it with nobody looking", async () => {
    const ends: string[] = [];
    const devices = store(dir());
    const clock = new TestClock();
    devices.useClock(clock);
    devices.onPairingEnded((codeId) => ends.push(codeId));
    const k = await key();
    const { codeId } = devices.redeemCode(devices.startPairing().code, "code", k) as { codeId: string };
    clock.advance(10 * 60 * 1000 + 1);
    expect(ends).toEqual([codeId]);
    expect(devices.admitConfirmed({ codeId, key: k, label: "Phone", source: "screen" })).toBeNull();
  });

  test("with the flag off, an expired code is recorded as main records it", () => {
    const devices = store(dir(), false);
    const clock = new TestClock();
    devices.useClock(clock);
    const { pairing: { id } } = devices.startAccountPairing("acct_1");
    clock.advance(10 * 60 * 1000 + 1);

    const cancelled = devices.endPairing({ id });
    expect(devices.accountPairingState(id)).toMatchObject({ state: "ended", ended: { why: "cancelled" } });
    expect(cancelled).toBe(true);
  });

  test("P13, T26: a key confirmed on the screen while the clock ran ahead, then revoked after it stepped back, stays out after a stop", async () => {
    const at = dir();
    const k = await key();
    try {
      setSystemTime(new Date("2026-10-01T00:00:05.000Z"));
      const devices = store(at);
      const { codeId } = devices.redeemCode(devices.startPairing().code, "code", k) as { codeId: string };
      const id = devices.admitConfirmed({ codeId, key: k, label: "Phone", source: "screen" })!.id;
      const kept = readFileSync(join(at, "devices.json"));
      setSystemTime(new Date("2026-10-01T00:00:00.000Z"));
      devices.revoke(id);
      writeFileSync(join(at, "devices.json"), kept, { mode: 0o600 });
      expect(store(at).has(id)).toBe(false);
    } finally { setSystemTime(); }
  });

});
