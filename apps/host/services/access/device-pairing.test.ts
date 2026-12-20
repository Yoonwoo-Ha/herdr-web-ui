/**
 * Pins of the pairing-code lifecycle on a real store over a temp dir: who may start a code and what it admits, the
 * issue and guess limits, the relay failure limits per path, the end of a code on the wall clock and the store's own,
 * the codes made for a PC in no account or for one account, and the order in which a code's end is told.
 */
import { describe, expect, it, spyOn } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deviceStoreRows } from "../../account/device-store-rows.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { TestClock } from "../../../../packages/protocol/time.test-helpers.ts";
import { readDeviceRegistry } from "./device-registry.ts";
import { CODE_TTL_MS, DeviceGoneError, DeviceReadOnlyError, DeviceStore, PAIRING_LINK_MS, PairingFinishingError, PairingGoneError, PairingRateLimitedError, PcInAccountError } from "./devices.ts";
import { useDeviceFiles } from "./device-store.fixture.ts";

const WINDOW = 10 * 60_000;
/** A code's ten minutes written out here, not read from the code under test, so a longer life turns the pins red. */
const TEN_MINUTES = 600_000;
const { folder, restores } = useDeviceFiles("ovis-device-pairing-");

/** A store with the account release flag off, on its own clock moved by hand. */
function plain(): { store: DeviceStore; clock: TestClock; dir: string } {
  const dir = folder();
  const store = new DeviceStore(dir);
  const clock = new TestClock();
  store.useClock(clock);
  return { store, clock, dir };
}

/** A store with the account release flag on (a code then ends on the store's clock by itself). */
function flagged(): { store: DeviceStore; clock: TestClock } {
  const dir = folder();
  const pc = PcAccountState.open(dir);
  const store = new DeviceStore(dir, null, null, { pc, joinedRows: devices => deviceStoreRows({ stateDir: dir, pc, serverId: () => null }, devices, () => false) });
  const clock = new TestClock();
  store.useClock(clock);
  return { store, clock };
}

async function relayKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64url");
}

/** A relay device paired with a code this PC showed. */
async function relayDevice(store: DeviceStore, label: string, now = Date.now()): Promise<{ id: string; key: string }> {
  const key = await relayKey();
  const paired = store.pairRelay(store.startPairing(now).code, label, key, now);
  if (paired === null) throw new Error(`${label} did not pair`);
  return { id: paired.device.id, key };
}

function thrown(run: () => unknown): unknown {
  try { run(); } catch (error) { return error; }
  throw new Error("nothing was thrown");
}

const stored = (dir: string, id: string) => {
  const registry = readDeviceRegistry(join(dir, "devices.json"));
  return registry.kind === "ok" ? registry.devices.find(row => row.id === id) : undefined;
};

describe("issuing codes", () => {
  it("issues ten codes in a sliding window, tells the seconds until the oldest leaves it, and counts no refused issue", () => {
    const { store } = plain();
    for (let i = 0; i < 10; i++) store.startPairing(1000 + i);
    const last = store.activePairing(1009);
    const refusals = [1010, 300000, 600999].map(now => (thrown(() => store.startPairing(now)) as PairingRateLimitedError));
    expect(refusals.map(error => [error instanceof PairingRateLimitedError, error.retryAfter])).toEqual([[true, 600], [true, 301], [true, 1]]);
    // a refused issue leaves the code pending as it was
    expect(store.activePairing(1009)).toEqual(last);
    expect(store.startPairing(601000).code).toMatch(/^\d{6}$/);
    const next = thrown(() => store.startPairing(601000)) as PairingRateLimitedError;
    expect([next instanceof PairingRateLimitedError, next.retryAfter]).toEqual([true, 1]);
  });

  it("replaces the code pending: the old one's end is heard before the new one is told, and the old digits pair nobody", () => {
    const { store } = plain();
    const log: string[] = [];
    const first = store.startPairing(1000);
    const firstId = store.pairingId();
    store.onPairingEnded(id => log.push(`ended ${id === firstId ? "first" : id}`));
    store.onPairingStarted(() => log.push("started"));
    const second = store.startPairing(1001);
    expect(log).toEqual(["ended first", "started"]);
    expect(store.pairingId()).not.toBe(firstId);
    expect(store.activePairing(1001)).toEqual(second);
    expect(first.expires_at).toBe(new Date(1000 + CODE_TTL_MS).toISOString());
    if (first.code !== second.code) expect(store.pair(first.code, "Old", "drive", 1002)).toBeNull();
  });

  it("refuses a start on a registry it cannot read", () => {
    const dir = folder();
    writeFileSync(join(dir, "devices.json"), "{", { mode: 0o600 });
    const store = new DeviceStore(dir);
    expect((thrown(() => store.startPairing(1000)) as Error).message).toBe(store.error!);
    expect((thrown(() => store.assertRelayPairing("code", 1000)) as Error).message).toBe(store.error!);
    expect(store.pairingId()).toBeNull();
  });
});

describe("guesses per code", () => {
  it("ends a code at its fifth wrong guess, heard once, and takes digits however they are spaced", () => {
    const { store } = plain();
    const ended: string[] = [];
    store.onPairingEnded(id => ended.push(id));
    const started = store.startPairing(1000);
    const { code } = started;
    const id = store.pairingId()!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let guess = 1; guess <= 4; guess++) {
      expect(store.pair(wrong, "Guess", "drive", 1000)).toBeNull();
      expect(store.activePairing(1000), `attempt ${guess}`).toEqual(started);
    }
    expect(ended).toEqual([]);
    expect(store.pair(wrong, "Guess", "drive", 1000)).toBeNull();
    expect([store.activePairing(1000), store.pairingId(), ended]).toEqual([null, null, [id]]);
    expect(store.pair(code, "Late", "drive", 1000)).toBeNull();
    const next = store.startPairing(1000);
    expect(store.activePairing(1000)).toEqual(next);
    expect(store.activePairing(1000 + TEN_MINUTES)).toEqual(next);
    expect(store.pair(`${next.code.slice(0, 3)}-${next.code.slice(3)}`, "Spaced", "drive", 1000)).not.toBeNull();
    expect(store.activePairing(1000)).toBeNull();
  });

  it("gives the LAN listener five guesses of its own, which never spend or end the code", () => {
    const { store } = plain();
    const { code } = store.startPairing(1000);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let guess = 1; guess <= 5; guess++) expect(store.pair(wrong, "Lan", "drive", 1000, [], true)).toBeNull();
    expect(store.activePairing(1000)?.code).toBe(code);
    // the LAN's guesses are spent: the right code is refused there, and still pairs elsewhere
    expect(store.pair(code, "Lan", "drive", 1000, [], true)).toBeNull();
    expect(store.pair(code, "Relay", "drive", 1000)).not.toBeNull();
  });

  it("lets the LAN listener pair with the right code after four wrong guesses", () => {
    const { store } = plain();
    const { code } = store.startPairing(1000);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let guess = 1; guess <= 4; guess++) store.pair(wrong, "Lan", "drive", 1000, [], true);
    for (let guess = 1; guess <= 4; guess++) store.pair(wrong, "Relay", "drive", 1000);
    expect(store.pair(code, "Lan", "drive", 1000, [], true)).not.toBeNull();
  });
});

describe("relay failures per path", () => {
  it("holds a path for ten minutes after twenty failures in the window, and no other path", () => {
    for (const path of ["code", "lan"] as const) {
      const { store } = plain();
      for (let i = 0; i < 19; i++) store.noteRelayFailure(path, 1000 + i);
      expect(() => store.assertRelayPairing(path, 1100)).not.toThrow();
      store.noteRelayFailure(path, 1019);
      const held = thrown(() => store.assertRelayPairing(path, 1100)) as PairingRateLimitedError;
      expect([held instanceof PairingRateLimitedError, held.retryAfter]).toEqual([true, 600]);
      expect((thrown(() => store.assertRelayPairing(path, 1019 + WINDOW - 1)) as PairingRateLimitedError).retryAfter).toBe(1);
      expect(() => store.assertRelayPairing(path, 1019 + WINDOW)).not.toThrow();
      for (const other of (["code", "lan"] as const).filter(each => each !== path)) {
        expect(() => store.assertRelayPairing(other, 1100)).not.toThrow();
      }
    }
  });

  it("counts a failure as the code path when none is named, and forgets failures older than the window", () => {
    const { store } = plain();
    for (let i = 0; i < 19; i++) store.noteRelayFailure(undefined, 0);
    store.noteRelayFailure(undefined, WINDOW);
    expect(() => store.assertRelayPairing(undefined, WINDOW)).not.toThrow();
    for (let i = 0; i < 18; i++) store.noteRelayFailure(undefined, WINDOW);
    expect(() => store.assertRelayPairing("code", WINDOW)).not.toThrow();
    store.noteRelayFailure(undefined, WINDOW);
    expect(() => store.assertRelayPairing("code", WINDOW)).toThrow(PairingRateLimitedError);
    expect(() => store.assertRelayPairing("lan", WINDOW)).not.toThrow();
  });
});

describe("a code's ten minutes", () => {
  it("ends on the wall clock and stays ended when that clock goes back", () => {
    const { store } = plain();
    const started = store.startPairing(1000);
    expect(store.activePairing(1000 + TEN_MINUTES)).toEqual(started);
    expect(store.activePairing(1001 + TEN_MINUTES)).toBeNull();
    expect(store.pair(started.code, "Late", "drive", 1001 + TEN_MINUTES)).toBeNull();
    expect(store.activePairing(1000)).toBeNull();
    expect(store.pair(started.code, "Late", "drive", 1000)).toBeNull();
    expect(store.pairingId()).toBeNull();
  });

  it("ends on the store's clock whatever the wall clock says, and stays ended", () => {
    const { store, clock } = plain();
    const now = Date.now();
    const started = store.startPairing(now);
    clock.advance(TEN_MINUTES);
    expect(store.activePairing(now)).toEqual(started);
    clock.advance(1);
    expect(store.activePairing(now)).toBeNull();
    expect(store.pair(started.code, "Late", "drive", now)).toBeNull();
  });

  it("with the flag off, waits for a look before the code goes", () => {
    const { store, clock } = plain();
    const ended: string[] = [];
    store.onPairingEnded(id => ended.push(id));
    store.startPairing(Date.now());
    clock.advance(CODE_TTL_MS + 5);
    expect([ended.length, store.pairingId() !== null]).toEqual([0, true]);
  });

  it("with the flag on, ends the code on the store's clock by itself, and a replaced code's timer ends nothing", () => {
    const { store, clock } = flagged();
    const ended: string[] = [];
    store.onPairingEnded(id => ended.push(id));
    store.startPairing(Date.now());
    const first = store.pairingId()!;
    clock.advance(CODE_TTL_MS / 2);
    store.startPairing(Date.now());
    const second = store.pairingId()!;
    expect(ended).toEqual([first]);
    clock.advance(CODE_TTL_MS / 2 + 1);
    expect([ended, store.pairingId()]).toEqual([[first], second]);
    clock.advance(CODE_TTL_MS / 2 - 1);
    expect(store.pairingId()).toBe(second);
    clock.advance(1);
    expect([ended, store.pairingId()]).toEqual([[first, second], null]);
  });
});

describe("who started a code and what it admits", () => {
  it("never redeems a code started through the relay on the LAN listener, nor spends its guesses there", async () => {
    const { store } = plain();
    const starter = await relayDevice(store, "Starter", 1000);
    const { code } = store.startPairing(1000, { remote: true, startedBy: starter.id, memberRequired: false });
    const wrong = code === "000000" ? "111111" : "000000";
    // fewer wrong guesses than the LAN's own five: only the code's start through the relay refuses the right one there
    for (let guess = 1; guess <= 4; guess++) expect(store.pair(wrong, "Lan", "drive", 1000, [], true)).toBeNull();
    expect(store.pair(code, "Lan", "drive", 1000, [], true)).toBeNull();
    expect(store.activePairing(1000)?.code).toBe(code);
    for (let guess = 1; guess <= 4; guess++) expect(store.pair(wrong, "Here", "drive", 1000)).toBeNull();
    expect(store.pair(code, "Here", "drive", 1000)).not.toBeNull();
  });

  it("redeems a code this PC showed on the LAN listener", () => {
    const { store } = plain();
    const { code } = store.startPairing(1000);
    expect(store.pair(code, "Lan", "drive", 1000, [], true)).not.toBeNull();
  });

  it("ends a code the open LAN started when the first cookie closes the gate, and keeps one this PC started", () => {
    for (const open of [true, false]) {
      const { store } = plain();
      const first = store.pair(store.startPairing(1000).code, "First", "drive", 1000)!;
      const { code } = store.startPairing(1000, { remote: false, startedBy: null, memberRequired: false, ...(open ? { open: true } : {}) });
      const changes: string[] = [];
      store.onPairingEnded(() => changes.push("ended"));
      store.onPairingStarted(() => changes.push("updated"));
      expect(store.match(first.token, 1000)).not.toBeNull();
      expect(store.gated).toBe(true);
      expect(changes).toEqual(open ? ["ended", "updated"] : []);
      expect(store.activePairing(1000)?.code ?? null).toBe(open ? null : code);
      if (open) {
        expect(store.pair(code, "Stranger", "drive", 1000)).toBeNull();
        expect(store.list(null).map(row => row.label)).toEqual(["First"]);
      }
      // A second match has no effect on a code started after the gate closed.
      const tablet = store.startPairing(1001).code;
      store.match(first.token, 1002);
      expect(changes).toEqual(open ? ["ended", "updated", "updated"] : ["ended", "updated"]);
      expect(store.pair(tablet, "Tablet", "drive", 1003)).not.toBeNull();
    }
  });

  it("lets a code that needs a member pair only when its starter is an account member, and names the account it approved in", async () => {
    const { store, dir } = plain();
    const member = await relayDevice(store, "Member", 1000);
    expect(store.linkAccountKey(member.id, member.key, member.key, "acct_1")).not.toBeNull();
    const outsider = await relayDevice(store, "Outsider", 1000);
    const refused = store.startPairing(1000, { remote: true, startedBy: outsider.id, memberRequired: true });
    expect(store.pairRelay(refused.code, "Refused", await relayKey(), 1000)).toBeNull();
    expect(store.pair(refused.code, "Refused", "drive", 1000)).toBeNull();
    expect(store.activePairing(1000)?.code).toBe(refused.code);
    const approved = store.startPairing(1000, { remote: true, startedBy: member.id, memberRequired: true });
    const added = store.pairRelay(approved.code, "Added", await relayKey(), 1000)!.device;
    expect(stored(dir, added.id)).toMatchObject({ added_by: member.id, member_approved_in: "acct_1" });
  });

  it("judges the starter's account as the code is made: one that joins later approved nothing", async () => {
    const { store, dir } = plain();
    const starter = await relayDevice(store, "Starter", 1000);
    const { code } = store.startPairing(1000, { remote: true, startedBy: starter.id, memberRequired: false });
    expect(store.linkAccountKey(starter.id, starter.key, starter.key, "acct_1")).not.toBeNull();
    const later = store.pairRelay(code, "Later", await relayKey(), 1000)!.device;
    expect(stored(dir, later.id)).toMatchObject({ added_by: starter.id });
    expect(stored(dir, later.id)).not.toHaveProperty("member_approved_in");
  });

  it("is held by the device that asked and the one that started it: either one's revoke ends it, another's does not", async () => {
    for (const how of ["by", "startedBy", "handed", "nobody"] as const) {
      const { store } = plain();
      const holder = await relayDevice(store, "Holder", 1000);
      const other = await relayDevice(store, "Other", 1000);
      const start = how === "by" ? { remote: false, startedBy: null, memberRequired: false, by: holder.id }
        : how === "startedBy" ? { remote: true, startedBy: holder.id, memberRequired: false } : undefined;
      const { code } = store.startPairing(1000, start);
      if (how === "handed") store.holdPairing(holder.id);
      expect(store.revoke(other.id)).toBe(true);
      expect(store.activePairing(1000)?.code).toBe(code);
      expect(store.revoke(holder.id)).toBe(true);
      expect(store.activePairing(1000)?.code ?? null).toBe(how === "nobody" ? code : null);
    }
  });

  it("starts or hands no code to a device that is gone or only watches, counts no issue, and leaves the code pending", async () => {
    const { store } = plain();
    const gone = await relayDevice(store, "Gone", 1000);
    const watcher = await relayDevice(store, "Watcher", 1000);
    store.update(watcher.id, { role: "watch" });
    expect(store.revoke(gone.id)).toBe(true);
    const own = store.startPairing(1000);
    for (let asked = 0; asked < 12; asked++) {
      expect(thrown(() => store.startPairing(1000, { remote: false, startedBy: null, memberRequired: false, by: gone.id }))).toBeInstanceOf(DeviceGoneError);
      expect(thrown(() => store.startPairing(1000, { remote: true, startedBy: gone.id, memberRequired: false }))).toBeInstanceOf(DeviceGoneError);
      expect(thrown(() => store.startPairing(1000, { remote: false, startedBy: null, memberRequired: false, by: watcher.id }))).toBeInstanceOf(DeviceReadOnlyError);
    }
    expect(thrown(() => store.holdPairing(gone.id))).toBeInstanceOf(DeviceGoneError);
    expect(thrown(() => store.holdPairing(watcher.id))).toBeInstanceOf(DeviceReadOnlyError);
    expect(store.activePairing(1000)).toEqual(own);
    // three issues so far (two pairings and the code pending): seven more are left in the window
    for (let i = 0; i < 7; i++) store.startPairing(1000);
    expect(() => store.startPairing(1000)).toThrow(PairingRateLimitedError);
  });

  it("ends the code a holder holds before the holder's sessions close and its removal is told", async () => {
    const { store } = plain();
    const holder = await relayDevice(store, "Holder", 1000);
    store.startPairing(1000, { remote: false, startedBy: null, memberRequired: false, by: holder.id });
    const log: string[] = [];
    store.onPairingEnded(() => log.push("code ended"));
    store.onPairingStarted(() => log.push("code told"));
    store.onRevoke(holder.id, () => log.push("closed"));
    store.onRemoved(() => log.push("removed"));
    store.revoke(holder.id);
    expect(log).toEqual(["code ended", "code told", "closed", "removed"]);
  });
});

describe("the code made for a PC in no account", () => {
  it("is the same code while asked again under the same account name, and a fresh one under another", () => {
    const { store } = plain();
    let told = 0;
    store.onPairingStarted(() => { told++; });
    store.startPairing(1000);
    const plainId = store.pairingId();
    const qr = store.pairingForNoAccount(null, 1000);
    const id = store.pairingId();
    expect(id).not.toBe(plainId);
    expect(store.activePairing(1000)).toEqual(qr);
    expect(store.pairingForNoAccount(null, 1000)).toEqual(qr);
    expect([store.pairingId(), told]).toEqual([id, 2]);
    store.pairingForNoAccount(null, 1000, "acct_a");
    const named = store.pairingId();
    expect(named).not.toBe(id);
    store.pairingForNoAccount(null, 1000, "acct_a");
    expect([store.pairingId(), told]).toEqual([named, 3]);
    store.pairingForNoAccount(null, 1000, "acct_b");
    expect(store.pairingId()).not.toBe(named);
    store.startPairing(1000);
    store.pairingForNoAccount(null, 1000);
    expect(told).toBe(6);
  });

  it("is never made on a PC in an account: the code pending stays and nothing is told", async () => {
    const { store } = plain();
    const member = await relayDevice(store, "Member", 1000);
    expect(store.linkAccountKey(member.id, member.key, member.key, "acct_1")).not.toBeNull();
    const own = store.startPairing(1000);
    let told = 0;
    store.onPairingStarted(() => { told++; });
    for (const ask of [() => store.pairingForNoAccount(null, 1000), () => store.startAccountPairing("acct_x", null, 1000), () => store.pairingForAccount("acct_x", null, 1000)]) {
      expect(thrown(ask)).toBeInstanceOf(PcInAccountError);
    }
    // Refusals do not consume any of the ten issues in the window.
    for (let i = 0; i < 12; i++) expect(() => store.pairingForNoAccount(null, 1000)).toThrow(PcInAccountError);
    expect([store.activePairing(1000), told]).toEqual([own, 0]);
    expect(store.revoke(member.id)).toBe(true);
    expect(store.pairingForNoAccount(null, 1000).code).toMatch(/^\d{6}$/);
  });

  it("is held by the device that asked for it and goes with it; it is never handed to one that is gone", async () => {
    const { store } = plain();
    const laptop = await relayDevice(store, "Laptop", 1000);
    const qr = store.pairingForNoAccount(laptop.id, 1000);
    expect(store.revoke(laptop.id)).toBe(true);
    expect(store.pairingId()).toBeNull();
    expect(store.activePairing(1000)).toBeNull();
    expect(store.pairRelay(qr.code, "Too late", await relayKey(), 1000)).toBeNull();
    expect(thrown(() => store.pairingForNoAccount(laptop.id, 1000))).toBeInstanceOf(DeviceGoneError);
    expect(store.pairingId()).toBeNull();
  });

  it("ends when the PC joins an account, and a waiting device's sessions close after the code's end is heard", async () => {
    const { store } = plain();
    const laptop = await relayDevice(store, "Laptop", 1000);
    const qr = store.pairingForNoAccount(null, 1000);
    const waiting = store.pairRelay(qr.code, "Waiting", await relayKey(), 1000)!.device;
    const log: string[] = [];
    store.onPairingEnded(() => log.push("code ended"));
    store.onPairingStarted(() => log.push("code told"));
    store.onRevoke(waiting.id, (wasWaiting) => log.push(`waiting closed ${wasWaiting === true}`));
    expect(store.linkAccountKey(laptop.id, laptop.key, laptop.key, "acct_1")).not.toBeNull();
    expect(log).toEqual(["code ended", "waiting closed true", "code told"]);
    expect(store.pairingId()).toBeNull();
  });

  it("waits for a phone that scanned in time to link or expire before replacing the code", async () => {
    const expired = 1001 + TEN_MINUTES;
    for (const links of [true, false]) {
      const { store, clock } = plain();
      const qr = store.pairingForNoAccount(null, 1000);
      const key = await relayKey();
      const phone = store.pairRelay(qr.code, "Phone", key, 1000)!.device;
      const retry = () => {
        const error = thrown(() => store.pairingForNoAccount(null, expired)) as PairingFinishingError;
        expect(error).toBeInstanceOf(PairingFinishingError);
        return error.retryAfter;
      };
      clock.advance(5_000);
      expect(retry()).toBe(25);
      if (links) {
        expect(store.linkAccountKey(phone.id, key, key, "acct_1")).not.toBeNull();
        expect(() => store.pairingForNoAccount(null, expired + 1)).toThrow(PcInAccountError);
      } else {
        const closedAt: number[] = [];
        store.onRevoke(phone.id, () => closedAt.push(clock.now()));
        clock.advance(PAIRING_LINK_MS - 5_000 - 1_500);
        expect(retry()).toBe(2);
        clock.advance(1_499);
        expect(retry()).toBe(1);
        expect(closedAt).toEqual([]);
        clock.advance(1);
        // Reading the code also expires old rows. Its timer must close the session without that read.
        expect(closedAt).toEqual([30_000]);
        const next = store.pairingForNoAccount(null, expired);
        expect(next.code).toMatch(/^\d{6}$/);
        expect(store.activePairing(expired)).toEqual(next);
      }
    }
  });

  it("is ended by endNoAccountPairing, which leaves a code made for an account or any other code", () => {
    const { store } = plain();
    store.startPairing(1000);
    expect([store.endNoAccountPairing(), store.pairingId() !== null]).toEqual([false, true]);
    store.startAccountPairing("acct_x", null, 1000);
    expect([store.endNoAccountPairing(), store.pairingId() !== null]).toEqual([false, true]);
    store.pairingForNoAccount(null, 1000);
    expect([store.endNoAccountPairing(), store.pairingId()]).toEqual([true, null]);
  });
});

describe("a code made for an account", () => {
  it("is carried for the same account and the id it names, and a fresh one otherwise; an id it cannot carry starts none", () => {
    const { store } = plain();
    const first = store.pairingForAccount("acct_x", null, 1000);
    expect(first.expect_account).toBe("acct_x");
    expect(first.pairing.id).toBe(store.pairingId()!);
    expect(store.pairingForAccount("acct_x", null, 1000)).toEqual(first);
    expect(store.pairingForAccount("acct_x", null, 1000, first.pairing.id)).toEqual(first);
    expect(thrown(() => store.pairingForAccount("acct_x", null, 1000, "f".repeat(32)))).toBeInstanceOf(PairingGoneError);
    expect(thrown(() => store.pairingForAccount("acct_y", null, 1000, first.pairing.id))).toBeInstanceOf(PairingGoneError);
    expect(store.pairingId()).toBe(first.pairing.id);
    const fresh = store.pairingForAccount("acct_x", null, 1000, "new");
    expect(fresh.pairing.id).not.toBe(first.pairing.id);
    const other = store.pairingForAccount("acct_y", null, 1000);
    expect([other.expect_account, other.pairing.id === fresh.pairing.id]).toEqual(["acct_y", false]);
  });

  it("reads live with its waiting rows, and ended with why once it is over, for the latest eight codes", async () => {
    const { store } = plain();
    const made = store.pairingForAccount("acct_x", null, 1000);
    const waiting = store.pairRelay(made.code, "Waiting", await relayKey(), 1000)!.device;
    expect(store.accountPairingState(made.pairing.id, 1000)).toEqual({ state: "live", id: made.pairing.id, expect_account: "acct_x",
      expires_at: made.expires_at, waiting: [{ id: waiting.id, label: "Waiting", link: "not_sent" }], turned_away: [] });
    expect(store.endPairing({ id: made.pairing.id }, "revoked")).toBe(true);
    expect(store.accountPairingState(made.pairing.id, 1000)).toMatchObject({ state: "ended", id: made.pairing.id, expect_account: "acct_x", ended: { why: "revoked" },
      turned_away: [{ n: 1, id: waiting.id, label: "Waiting", why: "code_ended", link: "not_sent" }] });
    const ids = [made.pairing.id];
    for (let i = 0; i < 9; i++) ids.push(store.startAccountPairing("acct_x", null, 1000).pairing.id);
    expect(store.accountPairingState(ids[0]!, 1000)).toEqual({ state: "unknown" });
    expect(store.accountPairingState(ids[1]!, 1000)).toMatchObject({ state: "ended", ended: { why: "replaced" } });
    expect(store.accountPairingState(ids[9]!, 1000)).toMatchObject({ state: "live" });
    expect(store.accountPairingState(ids[9]!, 1001 + CODE_TTL_MS)).toMatchObject({ state: "ended", ended: { why: "expired" } });
    expect(store.pairingId()).toBeNull();
  });

  it("ends as revoked when the device holding it is revoked", async () => {
    const { store } = plain();
    const holder = await relayDevice(store, "Holder", 1000);
    const made = store.pairingForAccount("acct_x", holder.id, 1000);
    store.revoke(holder.id);
    expect(store.accountPairingState(made.pairing.id, 1000)).toMatchObject({ state: "ended", ended: { why: "revoked" } });
  });

  it("ends as guessed at the fifth wrong guess", () => {
    const { store } = plain();
    const made = store.pairingForAccount("acct_x", null, 1000);
    const wrong = made.code === "000000" ? "111111" : "000000";
    for (let guess = 0; guess < 5; guess++) store.pairRelay(wrong, "Guess", "x", 1000);
    expect(store.accountPairingState(made.pairing.id, 1000)).toMatchObject({ state: "ended", ended: { why: "guessed" } });
  });
});

describe("the code of any other offer", () => {
  it("is the code pending unless that one is for a PC in no account; an id it cannot carry starts none", () => {
    const { store } = plain();
    const own = store.startPairing(1000);
    const id = store.pairingId()!;
    expect(store.pairingForOffer(null, 1000)).toEqual(own);
    expect(store.pairingForOffer(null, 1000, id)).toEqual(own);
    expect(thrown(() => store.pairingForOffer(null, 1000, "f".repeat(32)))).toBeInstanceOf(PairingGoneError);
    expect(store.pairingId()).toBe(id);
    store.pairingForOffer(null, 1000, "new");
    expect(store.pairingId()).not.toBe(id);
    store.pairingForNoAccount(null, 1000);
    const qr = store.pairingId();
    store.pairingForOffer(null, 1000);
    expect(store.pairingId()).not.toBe(qr);
  });
});

describe("ending a code", () => {
  it("ends only the code its code and id name, tells the end and then the start listeners, and reports what it did", () => {
    const { store } = plain();
    const { code } = store.startPairing(1000);
    const id = store.pairingId()!;
    const log: string[] = [];
    store.onPairingEnded(ended => log.push(`ended ${ended === id}`));
    store.onPairingStarted(() => log.push("told"));
    const wrong = code === "000000" ? "111111" : "000000";
    expect(store.endPairing({ code: wrong })).toBe(false);
    expect(store.endPairing({ id: "f".repeat(32) })).toBe(false);
    expect(store.endPairing({ code, id: "f".repeat(32) })).toBe(false);
    expect([store.pairingId(), log]).toEqual([id, []]);
    expect(store.endPairing({ code, id })).toBe(true);
    expect([store.pairingId(), log]).toEqual([null, ["ended true", "told"]]);
    expect(store.endPairing({ id })).toBe(false);
    expect(store.endPairing()).toBe(true);
    expect(log).toEqual(["ended true", "told", "told"]);
  });

  it("ends by code alone and by id alone", () => {
    const { store } = plain();
    const { code } = store.startPairing(1000);
    expect(store.endPairing({ code })).toBe(true);
    store.startPairing(1000);
    expect(store.endPairing({ id: store.pairingId()! })).toBe(true);
    expect(store.pairingId()).toBeNull();
  });

  it("tells every end listener even when one throws", () => {
    const { store } = plain();
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    restores.push(() => warned.mockRestore());
    const heard: string[] = [];
    store.onPairingEnded(() => { throw new Error("planted"); });
    store.onPairingEnded(id => heard.push(id));
    store.startPairing(1000);
    const id = store.pairingId()!;
    expect(store.endPairing()).toBe(true);
    expect(heard).toEqual([id]);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it("stops telling a listener once it unsubscribed", () => {
    const { store } = plain();
    let ended = 0;
    let started = 0;
    const offEnded = store.onPairingEnded(() => { ended++; });
    const offStarted = store.onPairingStarted(() => { started++; });
    const { code } = store.startPairing(1000);
    offEnded();
    offStarted();
    let heard = 0;
    store.onPairingStarted(() => { heard++; });
    expect(store.endPairing()).toBe(true);
    expect([ended, started, heard]).toEqual([0, 1, 1]);
    expect(store.activePairing(1000)).toBeNull();
    expect(store.pair(code, "Too late", "drive", 1000)).toBeNull();
  });
});

describe("first-pair cookies", () => {
  it("a cookie returns within the code's ten minutes, to the millisecond", () => {
    for (const late of [0, 1]) {
      const { store } = plain();
      const first = store.pair(store.startPairing(1000).code, "First", "drive", 1000)!;
      expect(store.match(first.token, 1000 + CODE_TTL_MS + late) === null).toBe(late === 1);
    }
  });

  it("a code started after a cookie's ten minutes drops it", () => {
    const { store } = plain();
    const first = store.pair(store.startPairing(1000).code, "First", "drive", 1000)!;
    store.startPairing(1001 + CODE_TTL_MS);
    expect(store.match(first.token, 1000)).toBeNull();
  });
});
