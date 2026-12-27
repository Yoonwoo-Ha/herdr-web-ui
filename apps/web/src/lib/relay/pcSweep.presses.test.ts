import { afterEach, beforeEach, expect, it } from "bun:test";
import { createPcSweep as startPcSweep } from "./pcSweepOpen.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import type { PcFinding, ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { stubGlobals, stubProperties } from "../test-helpers.ts";
import { sweepLocks } from "./pcSweepLocks.fixture.ts";

const ACCOUNTING = "ovis-pc-check-opened";
const SEATS = [`${ACCOUNTING}:0`, `${ACCOUNTING}:1`];
const ANSWERED: PcFinding = { kind: "answered", route: "relay", rttMs: 1 };
const visible = { active: () => true, redraw() {} };

let locks: ReturnType<typeof sweepLocks>;
/** Called as a check asks whether the accounting lock is free. */
let accountingAsked: () => void;
let restore: (() => void)[];
const sweeps: ReturnType<typeof startPcSweep>[] = [];
const createPcSweep: typeof startPcSweep = (...args) => {
  const sweep = startPcSweep(...args);
  sweeps.push(sweep);
  return sweep;
};

beforeEach(() => {
  locks = sweepLocks();
  accountingAsked = () => {};
  const request: typeof locks.request = (name, options, grant) => {
    if (name === ACCOUNTING && typeof options !== "function" && options.ifAvailable) accountingAsked();
    return locks.request(name, options, grant);
  };
  const storage = new Map<string, string>();
  restore = [
    stubProperties(navigator, { locks: { request } }),
    stubGlobals({ localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    } }),
  ];
});
afterEach(() => {
  for (const sweep of sweeps.splice(0)) sweep.stop();
  for (const undo of restore) undo();
});

/** Enough turns for everything that waits for no lock, read or answer of the test. */
async function settled(): Promise<void> { for (let turn = 0; turn < 200; turn++) await Promise.resolve(); }

/** Another tab holds the lock until the test lets it go. */
function heldElsewhere(name: string): () => void {
  const over = Promise.withResolvers<void>();
  void locks.request(name, {}, () => over.promise);
  return over.resolve;
}

function pc(relay = "wss://relay.example"): ProbeTarget {
  const pair = generateKeyPair();
  return { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay };
}

const savedAs = (target: ProbeTarget): RelayDevice => ({ ...target, device_id: "1", label: "Phone", public_spki: "fixture", private_key: {} as CryptoKey });

function store(devices: RelayDevice[] = [], reads: Partial<RelayDeviceStore> = {}): RelayDeviceStore {
  return { list: async () => devices, get: async (id) => devices.find((device) => device.server_id === id), remove: async () => {}, update: async () => { throw new Error("no write"); }, ...reads };
}

/** Every check answers when the test says so. */
function heldProbe() {
  const checked: string[] = [];
  const answers = new Map<string, (found: PcFinding) => void>();
  return {
    checked,
    answer: (target: ProbeTarget, found = ANSWERED) => { answers.get(target.server_id)?.(found); },
    probe: (target: ProbeTarget): Promise<PcFinding> => {
      checked.push(target.server_id);
      return new Promise((resolve) => { answers.set(target.server_id, resolve); });
    },
  };
}

it("starts a pressed check at once though another tab holds the accounting its automatic start asked for", async () => {
  const target = pc();
  const { checked, probe, answer } = heldProbe();
  const sweep = createPcSweep(store(), visible, { probe, extraTargets: () => [target], extraOwner: () => "account" });
  const accounted = heldElsewhere(ACCOUNTING);
  let pressed: Promise<PcFinding | void> | undefined;
  accountingAsked = () => { pressed ??= sweep.checkOne(target.server_id, "front", { devices: [] }); };
  void sweep.check();
  await settled();
  expect(pressed).toBeDefined();
  expect(checked).toEqual([target.server_id]);
  answer(target);
  expect(await pressed).toEqual(ANSWERED);
  accounted();
});

it("checks a PC pressed again after its account went and came back while an earlier check of it waited", async () => {
  const target = pc(), busy = [pc(), pc()];
  let owner: string | null = "account";
  const { checked, probe, answer } = heldProbe();
  const sweep = createPcSweep(store(), visible, { probe, extraTargets: () => [target], extraOwner: () => owner });
  for (const other of busy) void sweep.checkOne(other.server_id, "front", other);
  void sweep.check();
  await settled();
  expect(checked).toHaveLength(2);
  owner = null;
  expect(sweep.status.has(target.server_id)).toBe(false);
  owner = "account";
  const pressed = sweep.checkOne(target.server_id, "front", { devices: [] });
  expect(sweep.status.get(target.server_id)?.kind).toBe("checking");
  for (const other of busy) answer(other);
  await settled();
  answer(target);
  expect(await pressed).toEqual(ANSWERED);
  expect(checked).toContain(target.server_id);
});

it("checks a PC pressed again after its account went and came back while an earlier check of it ran", async () => {
  const target = pc();
  let owner: string | null = "account";
  const { checked, probe, answer } = heldProbe();
  const sweep = createPcSweep(store(), visible, { probe, extraTargets: () => [target], extraOwner: () => owner });
  void sweep.check();
  await settled();
  expect(checked).toEqual([target.server_id]);
  owner = null;
  expect(sweep.status.has(target.server_id)).toBe(false);
  owner = "account";
  const pressed = sweep.checkOne(target.server_id, "front", { devices: [] });
  answer(target);
  await settled();
  answer(target);
  await settled();
  expect(await Promise.race([pressed, Promise.resolve("no answer")])).toEqual(ANSWERED);
  expect(sweep.status.get(target.server_id)).toEqual(ANSWERED);
});

it("checks an account's PC after its pairing was forgotten while the pairing's check waited for accounting", async () => {
  const target = pc();
  let listed: ProbeTarget[] = [];
  const { checked, probe, answer } = heldProbe();
  const sweep = createPcSweep(store([savedAs(target)]), visible, { probe, extraTargets: () => listed, extraOwner: () => "account" });
  const accounted = heldElsewhere(ACCOUNTING);
  accountingAsked = () => { sweep.forget(target.server_id); };
  void sweep.check();
  await settled();
  accountingAsked = () => {};
  listed = [target];
  const pressed = sweep.checkOne(target.server_id, "front", { devices: [] });
  await settled();
  expect(checked).toEqual([target.server_id]);
  answer(target);
  expect(await pressed).toEqual(ANSWERED);
  accounted();
});

it("checks a pressed PC though a sweep that began while its pairing was read asked for it first", async () => {
  const target = pc();
  const { checked, probe, answer } = heldProbe();
  const read = Promise.withResolvers<undefined>();
  const sweep = createPcSweep(store([], { get: () => read.promise }), visible, { probe, extraTargets: () => [target], extraOwner: () => "account" });
  const freed = SEATS.map(heldElsewhere);
  const pressed = sweep.checkOne(target.server_id);
  void sweep.check();
  await settled();
  read.resolve(undefined);
  await settled();
  // another tab spends the browser's automatic checks while this one waits for a seat
  localStorage.setItem(ACCOUNTING, JSON.stringify(Array.from({ length: 8 }, (_, index) => [String(index), Date.now()])));
  for (const free of freed) free();
  await settled();
  expect(checked).toEqual([target.server_id]);
  answer(target);
  expect(await pressed).toEqual(ANSWERED);
});

it("asks for a seat for each pressed check in turn, so another tab's automatic check cannot take the second one's", async () => {
  const mine = [pc(), pc()], theirs = pc();
  const { checked, probe } = heldProbe();
  const sweep = createPcSweep(store(), visible, { probe });
  const freed = SEATS.map(heldElsewhere);
  await settled();
  // the other tab's own automatic check waits for a seat too
  const other = createPcSweep(store(), visible, { probe, extraTargets: () => [theirs], extraOwner: () => "account" });
  void other.check();
  await settled();
  for (const target of mine) void sweep.checkOne(target.server_id, "front", target);
  await settled();
  freed[0]!();
  await settled();
  freed[1]!();
  await settled();
  expect([...checked].sort()).toEqual(mine.map((target) => target.server_id).sort());
});

it("keeps the place of a pressed check that a sweep replaces because the PC moved to another relay", async () => {
  const pressedPc = pc("wss://old.example"), others = [pc(), pc()];
  let listed = [pressedPc];
  const { checked, probe, answer } = heldProbe();
  const sweep = createPcSweep(store(), visible, { probe, extraTargets: () => listed, extraOwner: () => "account" });
  for (const other of others) void sweep.checkOne(other.server_id, "front", other);
  await settled();
  const pressed = sweep.checkOne(pressedPc.server_id, "front", { devices: [] });
  const moved = { ...pressedPc, relay: "wss://new.example" };
  listed = [moved];
  void sweep.check();
  await settled();
  // another tab spends the browser's automatic checks meanwhile
  localStorage.setItem(ACCOUNTING, JSON.stringify(Array.from({ length: 8 }, (_, index) => [String(index), Date.now()])));
  for (const other of others) answer(other);
  await settled();
  expect(checked).toEqual([...others.map((other) => other.server_id), pressedPc.server_id]);
  answer(moved);
  expect(await pressed).toEqual(ANSWERED);
});

it("ends a Check again of a PC forgotten while its pairing was read, and checks nothing more", async () => {
  const target = pc();
  const { checked, probe } = heldProbe();
  const read = Promise.withResolvers<undefined>();
  const sweep = createPcSweep(store([], { get: () => read.promise }), visible, { probe });
  const first = sweep.checkOne(target.server_id);
  void sweep.checkOne(target.server_id, "front", savedAs(target));
  await settled();
  sweep.forget(target.server_id);
  read.resolve(undefined);
  expect(await first).toBeUndefined();
  expect(checked).toHaveLength(1);
  expect(sweep.status.size).toBe(0);
});
