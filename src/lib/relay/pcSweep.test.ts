import { afterEach, beforeEach, expect, it, jest, setSystemTime } from "bun:test";
import { createPcSweep as startPcSweep } from "./pcSweep.ts";
import type { RelayDevice, RelayDeviceStore } from "./device.ts";
import type { PcFinding as Found, ProbeTarget } from "./pcStatus.ts";
import { checkPc } from "./pcStatus.ts";
import { pcRow } from "./pcRow.ts";
import { OFFLINE_AFTER_MS } from "../account/myPcs.ts";
import { exportPublicKey, generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";

import { sweepLocks } from "./pcSweepLocks.fixture.ts";

const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: sweepLocks() });
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
});
const sweeps: ReturnType<typeof startPcSweep>[] = [];
const createPcSweep: typeof startPcSweep = (...args) => {
  const sweep = startPcSweep(...args);
  sweeps.push(sweep);
  return sweep;
};

afterEach(() => {
  for (const sweep of sweeps.splice(0)) sweep.stop();
  jest.useRealTimers();
  if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
  else Reflect.deleteProperty(navigator, "locks");
  if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

async function savedPcs(count: number): Promise<{ devices: RelayDevice[]; store: RelayDeviceStore }> {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const devices: RelayDevice[] = Array.from({ length: count }, (_, index) => {
    const pair = generateKeyPair();
    return { server_id: deriveServerId(pair.publicKey), device_id: String(index), private_key: key.privateKey, public_spki: "fixture",
      label: "Phone", server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay.ovis.sh" };
  });
  const store: RelayDeviceStore = {
    list: async () => devices, get: async (id) => devices.find((device) => device.server_id === id),
    remove: async () => {}, update: async () => { throw new Error("sweep cannot change pairings"); },
  };
  return { devices, store };
}

function heldProbe() {
  const pending: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const checked: string[] = [];
  const waiting = new Map<number, ReturnType<typeof Promise.withResolvers<void>>>();
  const arrived = (count: number): Promise<void> => {
    if (checked.length >= count) return Promise.resolve();
    const gate = waiting.get(count) ?? Promise.withResolvers<void>();
    waiting.set(count, gate);
    return gate.promise;
  };
  const probe = async (device: ProbeTarget): Promise<Found> => {
    checked.push(device.server_id);
    const result = Promise.withResolvers<Found>();
    pending.push(result);
    waiting.get(checked.length)?.resolve();
    return result.promise;
  };
  return { pending, checked, arrived, probe };
}

it("shows a page reloaded within the minute what this browser's last check found, by the same route only, and opens no check of its own", async () => {
  const { devices, store } = await savedPcs(2);
  const [off, on] = devices as [RelayDevice, RelayDevice];
  const found = (device: ProbeTarget): Found => device.server_id === off.server_id ? { kind: "offline", reason: "pc", at: Date.now() } : { kind: "answered", route: "relay", relay: "wss://relay.ovis.sh", rttMs: 5 };
  const before = createPcSweep(store, { active: () => true, redraw() {} }, { probe: async (device) => found(device) });
  await before.check();
  expect([before.status.get(off.server_id)?.kind, before.status.get(on.server_id)?.kind]).toEqual(["offline", "answered"]);
  before.stop();
  // the page loads again: its sweep's own checks wait for the minute the last sweep began
  const checked: string[] = [];
  const listed = Promise.withResolvers<void>();
  const reloaded = createPcSweep(store, { active: () => true, redraw: () => listed.resolve() }, { probe: async (device) => { checked.push(device.server_id); return found(device); } });
  await reloaded.check();
  // the first read lists this device's pairings, whose routes the kept findings are read for
  void reloaded.display;
  await listed.promise;
  expect(checked).toEqual([]);
  expect(reloaded.status.size).toBe(0);
  const shown = reloaded.display;
  expect([shown.get(off.server_id), shown.get(on.server_id)]).toEqual([{ kind: "offline", reason: "pc", at: expect.any(Number) }, { kind: "answered", route: "relay", rttMs: 5 }]);
  // a PC whose pairing names another key or relay now says nothing of what was found by the old one
  devices[1] = { ...on, relay: "wss://relay-ap.ovis.sh" };
  const relisted = Promise.withResolvers<void>();
  const moved = createPcSweep(store, { active: () => true, redraw: () => relisted.resolve() }, {});
  expect(moved.display.size).toBe(0);
  await relisted.promise;
  expect([...moved.display.keys()]).toEqual([off.server_id]);
});

it("a single checkOne does not hold a later list past its directory read or relay answer", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(2);
  const [own, twin] = devices as [RelayDevice, RelayDevice];
  const view = { active: () => true, redraw() {} };
  const held = heldProbe();
  const before = createPcSweep(store, view, { probe: held.probe });
  const checked = before.checkOne(own.server_id);
  await held.arrived(1);
  held.pending[0]?.resolve({ kind: "answered", route: "relay", rttMs: 2 });
  await checked;
  before.stop();
  const directory = Promise.withResolvers<RelayDevice[]>();
  const front = createPcSweep({ ...store, list: () => directory.promise }, view, { probe: held.probe });
  const sweep = front.check();
  jest.advanceTimersByTime(7_000);
  expect(held.checked).toEqual([own.server_id]);
  directory.resolve([twin]);
  await held.arrived(2);
  expect(held.checked).toEqual([own.server_id, twin.server_id]);
  jest.advanceTimersByTime(5_000);
  expect(front.status.get(twin.server_id)?.kind).toBe("checking");
  held.pending[1]?.resolve({ kind: "answered", route: "relay", rttMs: 5_000 });
  await sweep;
  expect(pcRow({ probe: front.status.get(twin.server_id) }).word).toBe("on");
});

it("keeps a reloaded web tree Off through inconclusive rechecks until the PC answers", async () => {
  const { devices, store } = await savedPcs(1);
  const id = devices[0]!.server_id;
  const view = { active: () => true, redraw() {} };
  const before = createPcSweep(store, view, { probe: async () => ({ kind: "offline", reason: "pc", at: Date.now() }) });
  await before.checkOne(id);
  before.stop();
  let found: Found = { kind: "offline", reason: "relay", relayAnswered: true };
  const listed = Promise.withResolvers<void>();
  const next = createPcSweep(store, { ...view, redraw: () => listed.resolve() }, { probe: async () => found });
  // The reloaded view first reads the pairings; it cannot match a kept fact to a route before that read.
  void next.display;
  await listed.promise;
  const session = { resting: false, errorState: false, state: "connecting" as const, away: null, update: false };
  for (let check = 0; check < 2; check++) {
    await next.checkOne(id);
    expect(pcRow({ session, probe: next.display.get(id), canRecheck: true })).toMatchObject({ word: "off", actions: { recheck: true } });
  }
  found = { kind: "offline", reason: "relay" };
  await next.checkOne(id);
  expect(pcRow({ probe: next.display.get(id), canRecheck: true })).toMatchObject({ word: "failed", reach: { kind: "unknown", reason: "relay" }, actions: { recheck: true } });
  found = { kind: "answered", route: "relay", rttMs: 1 };
  await next.checkOne(id);
  expect(pcRow({ probe: next.display.get(id) }).word).toBe("on");
});

it("a one-PC page leaves room for the list's first checks without giving reloads a new relay budget", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(32);
  const connections: string[] = [];
  const load = (rows: readonly RelayDevice[]) => createPcSweep({ ...store, list: async () => rows.map(pc => ({ ...pc, relay: "wss://relay-ap.ovis.sh" })) }, { active: () => true, redraw() {} }, {
    probe: (pc, sockets) => checkPc(pc, sockets, async (_offer, via) => {
      connections.push(pc.server_id);
      return "relay" in via && via.relay === "wss://relay.ovis.sh" ? { kind: "answered", ms: 10 } : { kind: "silent" };
    }),
  });
  const own = load(devices.slice(0, 1));
  await own.check();
  own.stop();
  jest.advanceTimersByTime(1_000);
  const front = load(devices.slice(0, 4));
  await front.check();
  expect(devices.slice(1, 4).map(pc => pcRow({ probe: front.status.get(pc.server_id) }).word)).toEqual(["on", "on", "on"]);
  front.stop();
  // Different lists, including the ones checked already; every PC needs both relay attempts.
  for (let i = 0; i < devices.length; i++) {
    const reload = load(devices.slice(i, i + 8));
    await reload.check();
    reload.stop();
  }
  expect(connections).toHaveLength(16);
  expect(new Set(connections).size).toBe(8);
});

it("uses the remaining six checks after navigation cuts the sign-in page's directory sweep", async () => {
  jest.useFakeTimers();
  const { store, devices } = await savedPcs(8);
  const held = heldProbe();
  const view = { active: () => true, redraw() {} };
  const signIn = createPcSweep({ ...store, list: async () => [] }, view, {
    extraOwner: () => "signed-in", extraTargets: () => devices, probe: held.probe,
  });
  const started = signIn.check();
  await held.arrived(2);
  globalThis.dispatchEvent(new Event("pagehide"));
  signIn.stop();
  const opened: string[] = [];
  const next = createPcSweep(store, view, { probe: async pc => {
    opened.push(pc.server_id);
    return { kind: "answered", route: "relay", rttMs: 1 };
  } });
  await next.check();
  expect(opened).toEqual(devices.slice(2).map(pc => pc.server_id));
  for (const pc of held.pending) pc.resolve({ kind: "offline", reason: "pc" });
  await started;
});

it("a page cut during a direct attempt spends none of the next list’s relay budget", async () => {
  const { store, devices } = await savedPcs(9);
  const [first, ...rest] = devices;
  if (!first) throw new Error("missing direct PC");
  const arrived = Promise.withResolvers<void>();
  const view = { active: () => true, redraw() {} };
  const native = createPcSweep({ ...store, list: async () => [{ ...first, direct: ["ws://192.168.1.2:7319"] }] }, view, {
    directSocket: () => {
      arrived.resolve();
      return { binaryType: "arraybuffer", readyState: 0, send() {}, close() {}, onmessage: null, onerror: null, onclose: null };
    },
  });
  const checking = native.check();
  await arrived.promise;
  native.stop();
  await checking;
  const checked: string[] = [];
  const next = createPcSweep({ ...store, list: async () => rest }, view, { probe: async device => {
    checked.push(device.server_id);
    return { kind: "offline", reason: "pc" };
  } });
  await next.check();
  expect(checked.sort()).toEqual(rest.map(device => device.server_id).sort());
});

it("honors a row recheck that joined a queued sweep before another tab spent the budget", async () => {
  const { devices, store } = await savedPcs(9);
  const chosen = devices[0];
  if (!chosen) throw new Error("missing chosen PC");
  const seen: string[] = [];
  let visible = true, folded = false;
  const queued = Promise.withResolvers<void>();
  const list = createPcSweep({ ...store, list: async () => [chosen] }, { active: () => visible, redraw() {
    if (!folded) { folded = true; visible = false; queued.resolve(); }
  } }, {
    pauseOutOfSight: true, probe: async pc => { seen.push(pc.server_id); return { kind: "answered", route: "relay", rttMs: 1 }; },
  });
  // The read finishes after the list folded: its target waits for the view to reopen, without a relay debit.
  const other = createPcSweep({ ...store, list: async () => devices.slice(1) }, { active: () => true, redraw() {} }, {
    probe: async () => ({ kind: "offline", reason: "pc" }),
  });
  const pending = list.check();
  await queued.promise;
  expect(list.status.get(chosen.server_id)?.kind).toBe("checking");
  await other.check();
  visible = true;
  await list.checkOne(chosen.server_id);
  await pending;
  expect(seen).toEqual([chosen.server_id]);
  expect(list.status.get(chosen.server_id)?.kind).toBe("answered");
});

it("shares a rolling eight starts between simultaneous tabs, releasing only the starts that aged out", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(20);
  const checked: string[] = [];
  const open = (from: number, count: number) => createPcSweep({ ...store, list: async () => devices.slice(from, from + count) }, { active: () => true, redraw() {} }, {
    probe: async pc => { checked.push(pc.server_id); return { kind: "offline", reason: "pc" }; },
  });
  const first = open(0, 2);
  await first.check(); first.stop();
  jest.advanceTimersByTime(30_000);
  const tabs = [open(2, 6), open(8, 6)];
  await Promise.all(tabs.map(tab => tab.check()));
  for (const tab of tabs) tab.stop();
  expect(checked).toHaveLength(8);
  jest.advanceTimersByTime(30_000);
  const next = open(14, 6);
  await next.check();
  expect(checked).toHaveLength(10);
  expect(new Set(checked).size).toBe(10);
});

it("checks with a stored budget that does not parse, rather than never again", async () => {
  const { devices, store } = await savedPcs(2);
  localStorage.setItem("ovis-pc-check-opened", "{not json");
  const checked: string[] = [];
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe: async pc => { checked.push(pc.server_id); return { kind: "offline", reason: "pc" }; } });
  await sweep.check();
  expect(checked.sort()).toEqual(devices.map(pc => pc.server_id).sort());
});

it("checks at once after the clock is set back, not once it catches up with the starts it recorded", async () => {
  const { devices, store } = await savedPcs(16);
  const checked: string[] = [];
  const open = (from: number) => createPcSweep({ ...store, list: async () => devices.slice(from, from + 8) }, { active: () => true, redraw() {} }, {
    probe: async pc => { checked.push(pc.server_id); return { kind: "offline", reason: "pc" }; },
  });
  setSystemTime(new Date("2026-12-08T12:00:00Z"));
  try {
    const before = open(0);
    await before.check();
    before.stop();
    expect(checked).toHaveLength(8);
    setSystemTime(new Date("2026-12-08T11:00:00Z"));
    await open(8).check();
    expect(checked).toHaveLength(16);
  } finally { setSystemTime(); }
});

it("limits each rotating sweep to eight PCs and two simultaneous checks, including repeated requests", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(12);
  const { pending, checked, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const first = sweep.check();
  await arrived(2);
  await sweep.check();
  expect(pending).toHaveLength(2);
  for (let wave = 0; wave < 4; wave++) {
    pending[wave * 2]?.resolve({ kind: "answered", route: "relay", rttMs: 20 });
    pending[wave * 2 + 1]?.resolve({ kind: "offline", reason: "pc" });
    if (wave < 3) await arrived((wave + 2) * 2);
  }
  await first;
  expect(checked).toEqual(devices.slice(0, 8).map((device) => device.server_id));
  await sweep.check();
  expect(checked).toHaveLength(8);
  expect(sweep.status.get(devices[0]?.server_id ?? "")).toEqual({ kind: "answered", route: "relay", rttMs: 20 });
  jest.advanceTimersByTime(60_000);
  await arrived(10);
  expect(checked.slice(8)).toEqual(devices.slice(8, 10).map((device) => device.server_id));
  for (let wave = 4; wave < 8; wave++) {
    pending[wave * 2]?.resolve({ kind: "offline", reason: "pc" });
    pending[wave * 2 + 1]?.resolve({ kind: "offline", reason: "pc" });
    if (wave < 7) await arrived((wave + 2) * 2);
  }
  await arrived(16);
  expect(checked.slice(8)).toEqual([...devices.slice(8), ...devices.slice(0, 4)].map((device) => device.server_id));
});

it("checks exactly the PC asked for, ahead of a sweep's remaining PCs and within its two checks at once, and never twice while its check runs", async () => {
  const { devices, store } = await savedPcs(12);
  const ids = devices.map((device) => device.server_id);
  const [queued, outside] = [ids[7] ?? "", ids[10] ?? ""];
  const { pending, checked, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const asked = sweep.checkOne(outside);
  await arrived(1);
  expect(checked).toEqual([outside]);
  expect(sweep.status.get(outside)).toEqual({ kind: "checking" });
  const first = sweep.check();
  await arrived(2);
  expect(checked).toEqual([outside, ids[0] ?? ""]);
  const movedUp = sweep.checkOne(queued);
  const another = sweep.checkOne(ids[11] ?? "");
  // asked again while its check runs: no second check, and it settles with that one
  const repeat = sweep.checkOne(outside);
  expect(checked).toHaveLength(2);
  pending[0]?.resolve({ kind: "answered", route: "lan", rttMs: 4 });
  await arrived(3);
  expect(checked[2]).toBe(ids[11]);
  await Promise.all([asked, repeat]);
  expect(sweep.status.get(outside)).toEqual({ kind: "answered", route: "lan", rttMs: 4 });
  pending[1]?.resolve({ kind: "answered", route: "relay", rttMs: 20 });
  await arrived(4);
  expect(checked[3]).toBe(queued);
  pending[2]?.resolve({ kind: "offline", reason: "pc" });
  await another;
  expect(sweep.status.get(ids[11] ?? "")).toEqual({ kind: "offline", reason: "pc" });
  pending[3]?.resolve({ kind: "offline", reason: "pc" });
  await movedUp;
  expect(sweep.status.get(queued)).toEqual({ kind: "offline", reason: "pc" });
  for (let turn = 4; turn < 10; turn++) {
    await arrived(turn + 1);
    pending[turn]?.resolve({ kind: "offline", reason: "pc" });
  }
  await first;
  expect(checked).toEqual([outside, ids[0], ids[11], queued, ...ids.slice(1, 7)].map((id) => id ?? ""));
});

it("lets an answer go once it is older than the directory's 15 minutes, while a newer answer for the PC stays", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(1);
  const id = devices[0]?.server_id ?? "";
  const { pending, arrived, probe } = heldProbe();
  let redraws = 0;
  const sweep = createPcSweep(store, { active: () => true, redraw() { redraws += 1; } }, { probe });
  const first = sweep.checkOne(id);
  await arrived(1);
  pending[0]?.resolve({ kind: "answered", route: "relay", rttMs: 20 });
  await first;
  jest.advanceTimersByTime(10 * 60_000);
  const second = sweep.checkOne(id);
  await arrived(2);
  pending[1]?.resolve({ kind: "answered", route: "lan", rttMs: 4 });
  await second;
  jest.advanceTimersByTime(5 * 60_000);
  expect(sweep.status.get(id)).toEqual({ kind: "answered", route: "lan", rttMs: 4 });
  const drawn = redraws;
  jest.advanceTimersByTime(10 * 60_000);
  expect(sweep.status.has(id)).toBe(false);
  expect(redraws).toBe(drawn + 1);
});

it("checks the list again every minute by itself, the PCs a relay refused first, until each of 20 PCs is checked, and calls a PC unanswered only when the relay refuses twice in a row", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(20);
  const ids = devices.map((device) => device.server_id);
  const { pending, checked, arrived, probe } = heldProbe();
  // a sweep started by its timer has no promise of its own: its end is the redraw after its last result
  const ends: { readonly count: number; readonly done: ReturnType<typeof Promise.withResolvers<void>> }[] = [];
  const swept = (count: number): Promise<void> => {
    const done = Promise.withResolvers<void>();
    ends.push({ count, done });
    return done.promise;
  };
  const sweep = createPcSweep(store, { active: () => true, redraw() {
    const idle = ids.every((id) => sweep.status.get(id)?.kind !== "checking");
    for (const end of ends) if (idle && checked.length === end.count) end.done.resolve();
  } }, { probe });
  const answer = { kind: "answered", route: "relay", rttMs: 20 } as const;
  const refusal = { kind: "offline", reason: "refused" } as const;
  const run = async (from: number, result: (turn: number) => Found): Promise<void> => {
    const done = swept(from + 8);
    for (let turn = from; turn < from + 8; turn++) {
      await arrived(turn + 1);
      pending[turn]?.resolve(result(turn));
    }
    await done;
  };
  // the cold open after a wave: the relay refuses all eight checks of the first sweep (429s)
  void sweep.check();
  await run(0, () => refusal);
  // a refused check says nothing of the PC: none of the eight says "No answer", they still read as not checked
  expect(ids.filter((id) => sweep.status.has(id))).toEqual([]);
  // a minute on, with nobody pressing anything, the refused eight go first; one is refused again and that is kept
  jest.advanceTimersByTime(60_000);
  await run(8, (turn) => turn === 8 ? refusal : answer);
  expect(checked.slice(8, 16)).toEqual(ids.slice(0, 8));
  expect(sweep.status.get(ids[0] ?? "")).toEqual(refusal);
  // the next two minutes take the twelve not checked yet, eight at a time, then the rotation goes round
  jest.advanceTimersByTime(60_000);
  await run(16, () => answer);
  jest.advanceTimersByTime(60_000);
  await run(24, () => answer);
  expect(checked.slice(16)).toEqual([...ids.slice(8, 20), ...ids.slice(0, 4)]);
  // three minutes after the cold open, every one of the 20 rows has its check's answer
  expect(ids.filter((id) => sweep.status.get(id)?.kind === "answered")).toHaveLength(20);
});

it("lets an answer lapse during a re-check the relay then refuses: the row neither keeps it meanwhile nor gets it back", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(1);
  const id = devices[0]?.server_id ?? "";
  const { pending, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const answered = sweep.checkOne(id);
  await arrived(1);
  pending[0]?.resolve({ kind: "answered", route: "relay", rttMs: 20 });
  await answered;
  jest.advanceTimersByTime(OFFLINE_AFTER_MS - 60_000);
  const refused = sweep.checkOne(id);
  await arrived(2);
  expect(sweep.status.get(id)).toEqual({ kind: "checking", previous: { kind: "answered", route: "relay", rttMs: 20 } });
  jest.advanceTimersByTime(60_000);
  expect(sweep.status.get(id)).toEqual({ kind: "checking" });
  pending[1]?.resolve({ kind: "offline", reason: "relay" });
  await refused;
  expect(sweep.status.has(id)).toBe(false);
});

it("sweeps again exactly a minute after the last sweep began, and a sweep that comes due while the page is hidden waits until it is shown", async () => {
  jest.useFakeTimers();
  const page = { visibilityState: "visible" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  try {
    const { store } = await savedPcs(1);
    const { pending, checked, arrived, probe } = heldProbe();
    const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
    const first = sweep.check();
    await arrived(1);
    pending[0]?.resolve({ kind: "offline", reason: "pc" });
    await first;
    jest.advanceTimersByTime(59_999);
    for (let turn = 0; turn < 500; turn++) await Promise.resolve();
    expect(checked).toHaveLength(1);
    jest.advanceTimersByTime(1);
    await arrived(2);
    // the next minute comes due while this sweep's check is still out: the sweep waits for it, and the page is hidden meanwhile
    jest.advanceTimersByTime(60_000);
    page.visibilityState = "hidden";
    pending[1]?.resolve({ kind: "offline", reason: "pc" });
    for (let turn = 0; turn < 500; turn++) await Promise.resolve();
    expect(checked).toHaveLength(2);
    page.visibilityState = "visible";
    jest.advanceTimersByTime(60_000);
    await arrived(3);
  } finally { Reflect.deleteProperty(globalThis, "document"); }
});

it("lets a tab that finds another tab's sweep this minute wait for the next one, and sweep then once that tab is gone", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(8);
  const ids = devices.map((device) => device.server_id);
  const { pending, checked, arrived, probe } = heldProbe();
  let aShown = true;
  const tabA = createPcSweep(store, { active: () => aShown, redraw() {} }, { probe });
  const tabB = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const first = tabA.check();
  await arrived(2);
  // B asks while A has both slots. Neither opens a third connection; as the slots free they share the rest.
  const second = tabB.check();
  expect(checked).toHaveLength(2);
  for (let turn = 0; turn < 8; turn++) {
    pending[turn]?.resolve({ kind: "offline", reason: "pc" });
    if (turn + 3 <= 8) await arrived(turn + 3);
  }
  await Promise.all([first, second]);
  expect([...checked].sort()).toEqual([...ids].sort());
  // A's tab is closed: B's own minute, armed when it found A's sweep, sweeps
  aShown = false;
  jest.advanceTimersByTime(60_000);
  await arrived(10);
  expect(ids.filter((id) => tabB.status.get(id)?.kind === "checking")).toEqual(ids);
  expect(checked).toHaveLength(10);
});

it("keeps a PC's earlier answer when the relay refuses its next check", async () => {
  const { devices, store } = await savedPcs(1);
  const id = devices[0]?.server_id ?? "";
  const { pending, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const answered = sweep.checkOne(id);
  await arrived(1);
  pending[0]?.resolve({ kind: "answered", route: "lan", rttMs: 4 });
  await answered;
  const refused = sweep.checkOne(id);
  await arrived(2);
  pending[1]?.resolve({ kind: "offline", reason: "relay" });
  await refused;
  expect(sweep.status.get(id)).toEqual({ kind: "answered", route: "lan", rttMs: 4 });
});

it("starts no sweep of its own while its page is hidden, and the first minute after it is shown again sweeps", async () => {
  jest.useFakeTimers();
  const page = { visibilityState: "visible" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  try {
    const { store } = await savedPcs(1);
    const { pending, checked, arrived, probe } = heldProbe();
    const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
    const first = sweep.check();
    await arrived(1);
    pending[0]?.resolve({ kind: "answered", route: "relay", rttMs: 20 });
    await first;
    page.visibilityState = "hidden";
    jest.advanceTimersByTime(180_000);
    // enough turns for a sweep wrongly started to reach the probe (it takes a few)
    for (let turn = 0; turn < 500; turn++) await Promise.resolve();
    expect(checked).toHaveLength(1);
    page.visibilityState = "visible";
    jest.advanceTimersByTime(60_000);
    await arrived(2);
    expect(checked).toHaveLength(2);
  } finally { Reflect.deleteProperty(globalThis, "document"); }
});

it("keeps draining its queue while the front page shows another screen, as it always did", async () => {
  const { store } = await savedPcs(4);
  const { pending, checked, arrived, probe } = heldProbe();
  let shown = true;
  const sweep = createPcSweep(store, { active: () => shown, redraw() {} }, { probe });
  const swept = sweep.check();
  await arrived(2);
  shown = false;
  pending[0]!.resolve({ kind: "offline", reason: "pc" });
  pending[1]!.resolve({ kind: "offline", reason: "pc" });
  await arrived(4);
  pending[2]!.resolve({ kind: "offline", reason: "pc" });
  pending[3]!.resolve({ kind: "offline", reason: "pc" });
  await swept;
  expect(new Set(checked).size).toBe(4);
});

it("starts no new check while a pausing view is out of sight, and its next check goes on with what waited", async () => {
  const { store } = await savedPcs(4);
  const { pending, checked, arrived, probe } = heldProbe();
  let shown = true;
  const sweep = createPcSweep(store, { active: () => shown, redraw() {} }, { probe, pauseOutOfSight: true });
  const swept = sweep.check();
  await arrived(2);
  shown = false;
  pending[0]!.resolve({ kind: "offline", reason: "pc" });
  pending[1]!.resolve({ kind: "offline", reason: "pc" });
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  expect(checked).toHaveLength(2);
  // the drawer opens again: the view asks for a check, as ShellPcs does, and the paused sweep goes on
  shown = true;
  void sweep.check();
  await arrived(4);
  pending[2]!.resolve({ kind: "offline", reason: "pc" });
  pending[3]!.resolve({ kind: "offline", reason: "pc" });
  await swept;
  expect(new Set(checked).size).toBe(4);
  expect([...sweep.status.values()].every((status) => status.kind === "offline")).toBe(true);
});

it("is over once stopped: a list still being read, a later check and a later checkOne start and keep nothing", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(4);
  const listed = Promise.withResolvers<RelayDevice[]>();
  const slow: RelayDeviceStore = { ...store, list: () => listed.promise };
  const { checked, probe } = heldProbe();
  const sweep = createPcSweep(slow, { active: () => true, redraw() {} }, { probe });
  const swept = sweep.check();
  sweep.stop();
  listed.resolve(devices);
  await swept;
  await sweep.check();
  await sweep.checkOne(devices[0]!.server_id);
  expect(checked).toEqual([]);
  expect(sweep.status.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
  expect(localStorage.getItem("ovis-pc-check-cursor")).toBeNull();
});

it("lets the next page sweep at once when a sweep stopped, or its page went, before it opened a connection", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(2);
  const checked: string[] = [];
  const answered = { probe: async (device: ProbeTarget): Promise<Found> => { checked.push(device.server_id); return { kind: "offline", reason: "pc" }; } };
  for (const leave of ["stop", "pagehide"] as const) {
    const listed = Promise.withResolvers<RelayDevice[]>();
    const gone = createPcSweep({ ...store, list: () => listed.promise }, { active: () => true, redraw() {} }, answered);
    const swept = gone.check();
    if (leave === "stop") gone.stop(); else globalThis.dispatchEvent(new Event("pagehide"));
    listed.resolve(devices);
    await swept;
    expect(checked).toEqual([]);
    const next = createPcSweep(store, { active: () => true, redraw() {} }, answered);
    await next.check();
    expect(checked).toEqual(devices.map((device) => device.server_id));
    next.stop();
    gone.stop();
    checked.length = 0;
    jest.advanceTimersByTime(60_000);
  }
});

it("never hands back the minute of another tab's sweep that began after its own", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(2);
  const { arrived, checked, probe } = heldProbe();
  const listed = Promise.withResolvers<RelayDevice[]>();
  const gone = createPcSweep({ ...store, list: () => listed.promise }, { active: () => true, redraw() {} }, { probe });
  void gone.check();
  jest.advanceTimersByTime(60_000);
  // another tab's sweep, a minute on, opens its connections
  const other = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  void other.check();
  await arrived(2);
  gone.stop();
  listed.resolve(devices);
  const next = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  await next.check();
  expect(checked).toHaveLength(2);
  for (const sweep of [other, next]) sweep.stop();
});

it("does not bring back an answer that lapsed while the check it queued waited, when its page goes", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(1);
  const id = devices[0]!.server_id;
  const { pending, arrived, probe } = heldProbe();
  let shown = true;
  const sweep = createPcSweep(store, { active: () => shown, redraw() {} }, { probe, pauseOutOfSight: true });
  const answered = sweep.checkOne(id);
  await arrived(1);
  pending[0]!.resolve({ kind: "answered", route: "relay", rttMs: 20 });
  await answered;
  shown = false;
  void sweep.check();
  for (let turn = 0; turn < 50 && sweep.status.get(id)?.kind !== "checking"; turn++) await Promise.resolve();
  expect(sweep.status.get(id)?.kind).toBe("checking");
  jest.advanceTimersByTime(OFFLINE_AFTER_MS);
  globalThis.dispatchEvent(new Event("pagehide"));
  expect(sweep.status.has(id)).toBe(false);
  sweep.stop();
});

it("keeps the minute of a sweep that opened a connection, though its page stopped it at once", async () => {
  jest.useFakeTimers();
  const { store } = await savedPcs(2);
  const { arrived, checked, probe } = heldProbe();
  const gone = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  void gone.check();
  await arrived(2);
  gone.stop();
  const next = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  await next.check();
  expect(checked).toHaveLength(2);
  next.stop();
});

it("lets the answers it was keeping go when stopped, with no timer left", async () => {
  jest.useFakeTimers();
  const { store } = await savedPcs(2);
  const { pending, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const swept = sweep.check();
  await arrived(2);
  for (const held of pending) held.resolve({ kind: "answered", route: "relay", rttMs: 10 });
  await swept;
  sweep.stop();
  expect(jest.getTimerCount()).toBe(0);
});

it("lets a check asked for while that PC's check is under way settle with that one's answer", async () => {
  const { devices, store } = await savedPcs(1);
  const id = devices[0]?.server_id ?? "";
  const { pending, checked, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe });
  const first = sweep.checkOne(id);
  await arrived(1);
  let settled = false;
  const again = sweep.checkOne(id).then(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  pending[0]?.resolve({ kind: "answered", route: "relay", rttMs: 20 });
  await Promise.all([first, again]);
  expect([checked.length, sweep.status.get(id)?.kind]).toEqual([1, "answered"]);
  sweep.stop();
});

it("sweeps immediately on visibilitychange back to visible once CHECK_GAP_MS has passed, unless deferred", async () => {
  jest.useFakeTimers();
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: "visible",
    addEventListener: (name: string, fn: () => void) => { if (name === "visibilitychange") listeners.add(fn); },
    removeEventListener: (name: string, fn: () => void) => { if (name === "visibilitychange") listeners.delete(fn); },
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  try {
    const { store } = await savedPcs(1);
    const { pending, checked, arrived, probe } = heldProbe();
    let defer = false;
    const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, deferOnVisible: () => defer });
    const first = sweep.check();
    await arrived(1);
    pending[0]!.resolve({ kind: "answered", route: "relay", rttMs: 20 });
    await first;
    page.visibilityState = "hidden";
    jest.advanceTimersByTime(90_000);
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    expect(checked).toHaveLength(1);
    defer = true;
    page.visibilityState = "visible";
    for (const fn of listeners) fn();
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    expect(checked).toHaveLength(1);
    defer = false;
    for (const fn of listeners) fn();
    await arrived(2);
    pending[1]!.resolve({ kind: "offline", reason: "pc" });
    expect(checked).toHaveLength(2);
    sweep.stop();
    expect(listeners.size).toBe(0);
  } finally { Reflect.deleteProperty(globalThis, "document"); }
});

it("sweeps verified unpaired account targets, merges Ovis directory relay hints onto saved pairings, and hands back empty sweeps", async () => {
  jest.useFakeTimers();
  const { devices, store } = await savedPcs(1);
  const pair = generateKeyPair();
  const accountPc: ProbeTarget = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay-ap.ovis.sh", name: "Account PC" };
  const forged: ProbeTarget = { server_id: "f".repeat(32), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay-ap.ovis.sh", name: "Forged" };
  let extras: ProbeTarget[] = [];
  const seenTargets: ProbeTarget[] = [];
  const emptyStore: RelayDeviceStore = { ...store, list: async () => [] };
  const probe = async (target: ProbeTarget): Promise<Found> => { seenTargets.push(target); return { kind: "answered", route: "relay", relay: target.relay, rttMs: 12 }; };

  const emptySweep = createPcSweep(emptyStore, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras });
  await emptySweep.check();
  expect(seenTargets).toEqual([]);
  extras = [accountPc, forged];
  await emptySweep.check();
  expect(seenTargets.map((target) => target.server_id)).toEqual([accountPc.server_id]);
  emptySweep.stop();

  seenTargets.length = 0;
  jest.advanceTimersByTime(60_000);
  const savedDirectoryHint: ProbeTarget = { server_id: devices[0]!.server_id, server_public_key: devices[0]!.server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Desk" };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => [savedDirectoryHint, accountPc] });
  await sweep.check();
  expect(seenTargets).toHaveLength(2);
  expect(seenTargets[0]!.server_id).toBe(devices[0]!.server_id);
  expect(seenTargets[0]!.relays).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);
  expect(seenTargets[1]!.server_id).toBe(accountPc.server_id);
  sweep.stop();
});

it("never lets an ineligible or unauthenticated directory hint suppress fallback or override an authenticated relay list", async () => {
  const { devices } = await savedPcs(2);
  const regionalSaved: RelayDevice = { ...devices[0]!, relay: "wss://relay-ap.ovis.sh" };
  const authedGlobal: RelayDevice = { ...devices[1]!, relay: "wss://relay.ovis.sh", relays: ["wss://relay.ovis.sh"] };
  const store: RelayDeviceStore = {
    list: async () => [regionalSaved, authedGlobal],
    get: async (id) => [regionalSaved, authedGlobal].find((d) => d.server_id === id),
    remove: async () => {},
    update: async () => { throw new Error("sweep cannot change pairings"); },
  };
  const seenTargets: ProbeTarget[] = [];
  const probe = async (target: ProbeTarget): Promise<Found> => { seenTargets.push(target); return { kind: "offline", reason: "pc" }; };
  const extras: ProbeTarget[] = [
    { server_id: regionalSaved.server_id, server_public_key: regionalSaved.server_public_key, relay: "wss://self-hosted.example", name: "SelfHostedDir" },
    { server_id: authedGlobal.server_id, server_public_key: authedGlobal.server_public_key, relay: "wss://relay-ap.ovis.sh", name: "RegionalDir" },
  ];
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras });
  await sweep.check();
  expect(seenTargets).toHaveLength(2);
  expect(seenTargets[0]!.relays).toBeUndefined();
  expect(seenTargets[1]!.relays).toEqual(["wss://relay.ovis.sh"]);
  sweep.stop();
});

it("drops queued directory probes and ignores late answers when the account signs out or switches", async () => {
  const { store } = await savedPcs(0);
  const directoryTargets: ProbeTarget[] = Array.from({ length: 8 }, (_, index) => {
    const pair = generateKeyPair();
    return { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay-ap.ovis.sh", name: `PC ${index}` };
  });
  let owner: string | null = "acct-a";
  let extras: ProbeTarget[] = [...directoryTargets];
  const { pending, checked, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => owner });
  const swept = sweep.check();
  await arrived(2);
  // sign out while first 2 checks are pending: remaining 6 queued checks must never start, and late answers must be discarded
  owner = null;
  extras = [];
  pending[0]!.resolve({ kind: "answered", route: "relay", rttMs: 10 });
  pending[1]!.resolve({ kind: "offline", reason: "pc" });
  await swept;
  expect(checked).toHaveLength(2);
  expect(sweep.status.size).toBe(0);
  sweep.stop();
});

it("drops queued directory checkOne probes and ignores late answers after sign-out", async () => {
  const { store } = await savedPcs(0);
  const targets: ProbeTarget[] = Array.from({ length: 3 }, (_, index) => {
    const pair = generateKeyPair();
    return { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay-ap.ovis.sh", name: `Launch ${index}` };
  });
  let owner: string | null = "acct-a";
  let listed = new Set(targets.map((target) => target.server_id));
  const { pending, checked, arrived, probe } = heldProbe();
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraOwner: () => owner });
  const runs = targets.map((target) => sweep.checkOne(target.server_id, "back", target, { owner, stillListed: () => listed.has(target.server_id) }));
  await arrived(2);
  owner = null;
  listed = new Set();
  pending[0]!.resolve({ kind: "answered", route: "relay", rttMs: 12 });
  pending[1]!.resolve({ kind: "offline", reason: "pc" });
  await Promise.all(runs);
  // third queued directory probe never started and none of the three entered status cache
  expect(checked).toEqual([targets[0]!.server_id, targets[1]!.server_id]);
  expect(sweep.status.size).toBe(0);
  sweep.stop();
});

it("probes a verified joined directory PC when its local pairing is unfinished with matching key, but excludes identity mismatches", async () => {
  const { devices } = await savedPcs(2);
  const unfinishedMatch: RelayDevice = { ...devices[0]!, device_id: null };
  const wrongKey = generateKeyPair();
  const unfinishedMismatch: RelayDevice = { ...devices[1]!, device_id: null, server_public_key: exportPublicKey(wrongKey.publicKey) };
  const store: RelayDeviceStore = {
    list: async () => [unfinishedMatch, unfinishedMismatch],
    get: async (id) => [unfinishedMatch, unfinishedMismatch].find((d) => d.server_id === id),
    remove: async () => {},
    update: async () => { throw new Error("sweep cannot change pairings"); },
  };
  const extras: ProbeTarget[] = [
    { server_id: unfinishedMatch.server_id, server_public_key: unfinishedMatch.server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Unfinished Match" },
    { server_id: unfinishedMismatch.server_id, server_public_key: devices[1]!.server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Unfinished Mismatch" },
  ];
  const probed: string[] = [];
  const probe = async (target: ProbeTarget): Promise<Found> => { probed.push(target.server_id); return { kind: "answered", route: "relay", relay: target.relay, rttMs: 9 }; };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });
  await sweep.check();
  expect(probed).toEqual([unfinishedMatch.server_id]);
  expect(sweep.status.get(unfinishedMatch.server_id)?.kind).toBe("answered");
  expect(sweep.status.has(unfinishedMismatch.server_id)).toBe(false);
  sweep.stop();
});

it("discards a stale directory relay probe when the row's relay changes in flight and probes the replacement relay", async () => {
  const { store } = await savedPcs(0);
  const pair = generateKeyPair();
  const server_id = deriveServerId(pair.publicKey);
  const server_public_key = exportPublicKey(pair.publicKey);
  const globalTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay.ovis.sh", name: "Moved Box" };
  const seoulTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Moved Box" };
  let extras: ProbeTarget[] = [globalTarget];
  const probedRelays: string[] = [];
  const pending: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const probe = async (target: ProbeTarget): Promise<Found> => {
    probedRelays.push(target.relay);
    const p = Promise.withResolvers<Found>();
    pending.push(p);
    return p.promise;
  };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });
  const swept = sweep.check();
  for (let turn = 0; turn < 20 && pending.length < 1; turn += 1) await Promise.resolve();
  expect(probedRelays).toEqual(["wss://relay.ovis.sh"]);

  // Directory moves this PC from global to Seoul while the global probe is in flight
  extras = [seoulTarget];
  pending[0]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  await swept;

  // Global's offline answer must NOT be published; instead a replacement probe on Seoul starts automatically
  for (let turn = 0; turn < 20 && pending.length < 2; turn += 1) await Promise.resolve();
  expect(probedRelays).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);
  expect(sweep.status.get(server_id)?.kind).toBe("checking");
  pending[1]!.resolve({ kind: "answered", route: "relay", relay: "wss://relay-ap.ovis.sh", rttMs: 11 });
  for (let turn = 0; turn < 20 && sweep.status.get(server_id)?.kind !== "answered"; turn += 1) await Promise.resolve();
  expect(sweep.status.get(server_id)).toEqual({ kind: "answered", route: "relay", relay: "wss://relay-ap.ovis.sh", rttMs: 11 });
  sweep.stop();
});

it("never restores a completed answer from an older directory relay when the replacement relay probe is refused", async () => {
  const { store } = await savedPcs(0);
  const pair = generateKeyPair();
  const server_id = deriveServerId(pair.publicKey);
  const server_public_key = exportPublicKey(pair.publicKey);
  const globalTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay.ovis.sh", name: "Moved Box" };
  const seoulTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Moved Box" };
  let extras: ProbeTarget[] = [globalTarget];
  const probe = async (target: ProbeTarget): Promise<Found> =>
    target.relay === "wss://relay.ovis.sh"
      ? { kind: "answered", route: "relay", relay: target.relay, rttMs: 10 }
      : { kind: "offline", reason: "refused", at: Date.now() };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });
  await sweep.check();
  expect(sweep.status.get(server_id)?.kind).toBe("answered");

  // Directory moves the PC from global to Seoul; Seoul refuses the probe: global's old answer must NOT survive
  extras = [seoulTarget];
  await sweep.checkOne(server_id);
  expect(sweep.status.has(server_id)).toBe(false);
  sweep.stop();
});

it("keeps checkOne waiting across replacement relay probes even when joining a background sweep entry", async () => {
  const { store } = await savedPcs(0);
  const pair = generateKeyPair();
  const server_id = deriveServerId(pair.publicKey);
  const server_public_key = exportPublicKey(pair.publicKey);
  const globalTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay.ovis.sh", name: "Moved Box" };
  const seoulTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Moved Box" };
  let extras: ProbeTarget[] = [globalTarget];
  const probedRelays: string[] = [];
  const pending: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const probe = async (target: ProbeTarget): Promise<Found> => {
    probedRelays.push(target.relay);
    const p = Promise.withResolvers<Found>();
    pending.push(p);
    return p.promise;
  };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });
  const swept = sweep.check();
  for (let turn = 0; turn < 20 && pending.length < 1; turn += 1) await Promise.resolve();

  // Launch calls checkOne while background sweep is probing global; checkOne joins that background entry
  let checkOneDone = false;
  const waited = sweep.checkOne(server_id, "back", globalTarget, {
    owner: "acct-a",
    stillListed: () => extras.some((t) => t.server_id === server_id && t.relay === globalTarget.relay),
    replacement: () => extras.find((t) => t.server_id === server_id),
  }).then(() => { checkOneDone = true; });

  // Directory moves the PC to Seoul while the shared probe is in flight
  extras = [seoulTarget];
  pending[0]!.resolve({ kind: "answered", route: "relay", relay: "wss://relay.ovis.sh", rttMs: 12 });
  await swept;
  for (let turn = 0; turn < 20 && pending.length < 2; turn += 1) await Promise.resolve();

  // Background sweep ticket settled, but checkOne MUST STILL wait until Seoul's replacement probe finishes!
  expect(probedRelays).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);
  expect(checkOneDone).toBe(false);
  expect(sweep.status.get(server_id)?.kind).toBe("checking");

  pending[1]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  await waited;
  expect(checkOneDone).toBe(true);
  expect(sweep.status.get(server_id)).toMatchObject({ kind: "offline", reason: "pc" });
  sweep.stop();
});

it("immediately prunes completed statuses when a directory relay moves during cooldown or a saved pairing gains a new relay hint", async () => {
  const { store, devices } = await savedPcs(1);
  const saved = devices[0]!;
  const dirPair = generateKeyPair();
  const dirId = deriveServerId(dirPair.publicKey);
  const dirKey = exportPublicKey(dirPair.publicKey);
  const dirGlobal: ProbeTarget = { server_id: dirId, server_public_key: dirKey, relay: "wss://relay.ovis.sh", name: "Dir Box" };
  const dirSeoul: ProbeTarget = { server_id: dirId, server_public_key: dirKey, relay: "wss://relay-ap.ovis.sh", name: "Dir Box" };
  let extras: ProbeTarget[] = [dirGlobal];
  let nextSavedResult: Found = { kind: "offline", reason: "pc", at: Date.now() };
  const probe = async (target: ProbeTarget): Promise<Found> =>
    target.server_id === saved.server_id ? nextSavedResult : { kind: "offline", reason: "pc", at: Date.now() };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });
  await sweep.check();
  expect(sweep.status.get(dirId)).toMatchObject({ kind: "offline", reason: "pc" });
  expect(sweep.status.get(saved.server_id)).toMatchObject({ kind: "offline", reason: "pc" });

  // During the cooldown (no new sweep starts):
  // 1. Directory PC moves relays -> old offline result disappears immediately from sweep.status
  // 2. Saved pairing gains a regional relay hint -> old global-only offline result disappears immediately
  extras = [
    dirSeoul,
    { server_id: saved.server_id, server_public_key: saved.server_public_key, relay: "wss://relay-ap.ovis.sh", name: saved.name },
  ];
  await sweep.checkIfDue();
  expect(sweep.status.has(dirId)).toBe(false);
  expect(sweep.status.has(saved.server_id)).toBe(false);

  // 3. When the saved pairing's hinted check gets a refusal, the old global-only offline result must NOT be restored
  nextSavedResult = { kind: "offline", reason: "refused", at: Date.now() };
  await sweep.checkOne(saved.server_id);
  expect(sweep.status.has(saved.server_id)).toBe(false);
  sweep.stop();
});

it("keeps a launch checkOne waiting when a competing sweep supersedes its running probe with a same-owner replacement relay", async () => {
  const { store } = await savedPcs(0);
  const pair = generateKeyPair();
  const server_id = deriveServerId(pair.publicKey);
  const server_public_key = exportPublicKey(pair.publicKey);
  const globalTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay.ovis.sh", name: "Moved Box" };
  const seoulTarget: ProbeTarget = { server_id, server_public_key, relay: "wss://relay-ap.ovis.sh", name: "Moved Box" };
  let extras: ProbeTarget[] = [globalTarget];
  const probedRelays: string[] = [];
  const pending: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const probe = async (target: ProbeTarget): Promise<Found> => {
    probedRelays.push(target.relay);
    const p = Promise.withResolvers<Found>();
    pending.push(p);
    return p.promise;
  };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });

  // 1. Launch starts checkOne on global
  let launchDone = false;
  const launchWait = sweep.checkOne(server_id, "back", globalTarget, {
    owner: "acct-a",
    stillListed: () => extras.some((t) => t.server_id === server_id && t.relay === globalTarget.relay),
    replacement: () => extras.find((t) => t.server_id === server_id),
  }).then(() => { launchDone = true; });
  for (let turn = 0; turn < 20 && pending.length < 1; turn += 1) await Promise.resolve();
  expect(probedRelays).toEqual(["wss://relay.ovis.sh"]);

  // 2. Directory moves the PC to Seoul and a competing background sweep enqueues the Seoul replacement BEFORE global finishes
  extras = [seoulTarget];
  const competingSweep = sweep.check();
  for (let turn = 0; turn < 20 && pending.length < 2; turn += 1) await Promise.resolve();
  expect(probedRelays).toEqual(["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]);

  // 3. Old global probe finishes (latest !== next mismatch branch): launch MUST STILL wait for Seoul's replacement!
  pending[0]!.resolve({ kind: "answered", route: "relay", relay: "wss://relay.ovis.sh", rttMs: 9 });
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(launchDone).toBe(false);
  expect(sweep.status.get(server_id)?.kind).toBe("checking");

  // 4. Once Seoul finishes offline, launch wakes up and sees the replacement's offline status
  pending[1]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  await Promise.all([launchWait, competingSweep]);
  expect(launchDone).toBe(true);
  expect(sweep.status.get(server_id)).toMatchObject({ kind: "offline", reason: "pc" });
  sweep.stop();
});

it("reads extraTargets only once per sweep.status prune pass across multiple completed origins", async () => {
  const { store } = await savedPcs(0);
  const targets = Array.from({ length: 6 }, (_, i) => {
    const pair = generateKeyPair();
    return { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay-ap.ovis.sh", name: `Box ${i}` };
  });
  let targetReads = 0;
  const sweep = createPcSweep(
    store,
    { active: () => true, redraw() {} },
    {
      probe: async (target) => ({ kind: "answered", route: "relay", relay: target.relay, rttMs: 5 }),
      extraTargets: () => { targetReads += 1; return targets; },
      extraOwner: () => "acct-a",
    },
  );
  await sweep.check();
  targetReads = 0;
  expect(sweep.status.size).toBe(6);
  expect(targetReads).toBe(1);
  sweep.stop();
});

it("chains a saved-pairing replacement probe when a new regional directory hint arrives while a negative probe is in flight", async () => {
  const { store, devices } = await savedPcs(1);
  const saved = devices[0]!;
  let extras: ProbeTarget[] = [];
  const seenRelays: (readonly string[] | undefined)[] = [];
  const pending: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const probe = async (target: ProbeTarget): Promise<Found> => {
    seenRelays.push(target.relays);
    const p = Promise.withResolvers<Found>();
    pending.push(p);
    return p.promise;
  };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });

  // 1. checkOne starts probing saved pairing on global relay alone (no directory hint yet)
  let checkDone = false;
  const checking = sweep.checkOne(saved.server_id, "front", saved).then(() => { checkDone = true; });
  for (let turn = 0; turn < 20 && pending.length < 1; turn += 1) await Promise.resolve();
  expect(seenRelays).toEqual([undefined]);

  // 2. Directory loads a Seoul relay hint while the global-only probe is running
  extras = [{ server_id: saved.server_id, server_public_key: saved.server_public_key, relay: "wss://relay-ap.ovis.sh", name: saved.name }];

  // 3. Global-only probe finishes offline: sweep MUST enqueue a replacement probe with Seoul and keep checkOne waiting
  pending[0]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  for (let turn = 0; turn < 20 && pending.length < 2; turn += 1) await Promise.resolve();
  expect(seenRelays).toEqual([undefined, ["wss://relay.ovis.sh", "wss://relay-ap.ovis.sh"]]);
  expect(checkDone).toBe(false);
  expect(sweep.status.get(saved.server_id)?.kind).toBe("checking");

  // 4. Replacement probe answers on Seoul: checkOne resolves with answered status!
  pending[1]!.resolve({ kind: "answered", route: "relay", relay: "wss://relay-ap.ovis.sh", rttMs: 14 });
  await checking;
  expect(checkDone).toBe(true);
  expect(sweep.status.get(saved.server_id)).toEqual({ kind: "answered", route: "relay", relay: "wss://relay-ap.ovis.sh", rttMs: 14 });
  sweep.stop();
});

it("retains a conclusive saved-pairing offline/pc result when a regional hint is withdrawn mid-flight, and clears saved status on forget", async () => {
  const { store, devices } = await savedPcs(1);
  const saved = devices[0]!;
  let extras: ProbeTarget[] = [{ server_id: saved.server_id, server_public_key: saved.server_public_key, relay: "wss://relay-ap.ovis.sh", name: saved.name }];
  const pending: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const probe = async (): Promise<Found> => {
    const p = Promise.withResolvers<Found>();
    pending.push(p);
    return p.promise;
  };
  const sweep = createPcSweep(store, { active: () => true, redraw() {} }, { probe, extraTargets: () => extras, extraOwner: () => "acct-a" });

  // 1. Saved probe starts covering [global, seoul]; Seoul hint is withdrawn while the probe runs
  const checking = sweep.checkOne(saved.server_id, "front", saved);
  for (let turn = 0; turn < 20 && pending.length < 1; turn += 1) await Promise.resolve();
  extras = [];

  // 2. Probe finishes offline/pc (every relay including global was silent): conclusive offline result MUST survive pruning!
  pending[0]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  await checking;
  expect(sweep.status.get(saved.server_id)).toMatchObject({ kind: "offline", reason: "pc" });

  // 3. Forgetting the saved pairing immediately clears the old saved status so a directory row won't inherit it
  sweep.forget(saved.server_id);
  expect(sweep.status.has(saved.server_id)).toBe(false);
  sweep.stop();
});

it.each(["sweep list", "single pairing read"])("does not replace a newer Check again result after the old %s resolves", async (source) => {
  const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const pair = generateKeyPair();
  const old: RelayDevice = {
    server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey),
    relay: "wss://old.example", device_id: "old", private_key: signing.privateKey, public_spki: "fixture", label: "Test",
  };
  const next = { ...old, relay: "wss://new.example", device_id: "new" };
  const requested = Promise.withResolvers<void>();
  const oldRead = Promise.withResolvers<RelayDevice>();
  const store: RelayDeviceStore = {
    get: () => { requested.resolve(); return oldRead.promise; },
    list: () => { requested.resolve(); return oldRead.promise.then((device) => [device]); },
    remove: async () => {},
    update: async () => { throw new Error("probe cannot replace a pairing"); },
  };
  const sweep = createPcSweep(store, { active: () => true, redraw: () => {} }, {
    probe: async (device) => device.relay === next.relay
      ? { kind: "answered", route: "relay", relay: device.relay, rttMs: 1 }
      : { kind: "offline", reason: "pc" },
  });
  const pending = source === "sweep list" ? sweep.check() : sweep.checkOne(old.server_id);
  await requested.promise;
  await sweep.checkOne(next.server_id, "front", next);
  expect(sweep.status.get(next.server_id)?.kind).toBe("answered");
  oldRead.resolve(old);
  await pending;
  expect(sweep.status.get(next.server_id)?.kind).toBe("answered");
});

it("probes a Check again's new route when an older sweep's list read lands first", async () => {
  const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const pair = generateKeyPair();
  const old: RelayDevice = {
    server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey),
    relay: "wss://old.example", device_id: "old", private_key: signing.privateKey, public_spki: "fixture", label: "Test",
  };
  const next = { ...old, relay: "wss://new.example", device_id: "new" };
  const listAsked = Promise.withResolvers<void>(), listed = Promise.withResolvers<RelayDevice[]>();
  const getAsked = Promise.withResolvers<void>(), got = Promise.withResolvers<RelayDevice>();
  const store: RelayDeviceStore = {
    list: () => { listAsked.resolve(); return listed.promise; },
    get: () => { getAsked.resolve(); return got.promise; },
    remove: async () => {},
    update: async () => { throw new Error("probe cannot replace a pairing"); },
  };
  const probed: string[] = [];
  const sweep = createPcSweep(store, { active: () => true, redraw: () => {} }, {
    probe: async (device) => {
      probed.push(device.relay);
      return device.relay === next.relay ? { kind: "answered", route: "relay", relay: device.relay, rttMs: 1 } : { kind: "offline", reason: "pc" };
    },
  });
  // the sweep reads the old pairing; the PC is paired again on a new relay and Check again reads that one
  const sweeping = sweep.check();
  await listAsked.promise;
  const again = sweep.checkOne(old.server_id);
  await getAsked.promise;
  listed.resolve([old]);
  got.resolve(next);
  await Promise.all([sweeping, again]);
  expect(probed).toContain(next.relay);
  expect(sweep.status.get(old.server_id)?.kind).toBe("answered");
});

it("lets a launch whose queued check a newer ask replaced end with that ask's check", async () => {
  const target = (relay: string, pair = generateKeyPair()): ProbeTarget =>
    ({ server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay });
  const pair = generateKeyPair();
  const oldRoute = target("wss://old.example", pair), newRoute = target("wss://new.example", pair);
  const busy = [target("wss://busy.example"), target("wss://busy.example")];
  const workersFree = Promise.withResolvers<void>();
  const getAsked = Promise.withResolvers<void>(), got = Promise.withResolvers<RelayDevice | undefined>();
  const store: RelayDeviceStore = {
    list: async () => [],
    get: () => { getAsked.resolve(); return got.promise; },
    remove: async () => {},
    update: async () => { throw new Error("probe cannot replace a pairing"); },
  };
  let moved = false;
  const sweep = createPcSweep(store, { active: () => true, redraw: () => {} }, {
    extraOwner: () => "account", extraTargets: () => [moved ? newRoute : oldRoute],
    probe: async (device) => {
      if (device.relay === "wss://busy.example") { await workersFree.promise; return { kind: "offline", reason: "pc" }; }
      return device.relay === newRoute.relay ? { kind: "answered", route: "relay", relay: device.relay, rttMs: 1 } : { kind: "offline", reason: "pc" };
    },
  });
  // both workers are busy, so the launch's check of the old route waits in the queue
  const others = busy.map((pc) => sweep.checkOne(pc.server_id, "back", pc, { owner: "account" }));
  const launch = sweep.checkOne(oldRoute.server_id, "back", oldRoute, { owner: "account", stillListed: () => !moved });
  // the PC moves: a Check again by its id drops the stale queued check and reads the pairing; meanwhile the account's
  // new route is asked for
  moved = true;
  const again = sweep.checkOne(oldRoute.server_id);
  await getAsked.promise;
  const replacement = sweep.checkOne(newRoute.server_id, "back", newRoute, { owner: "account" });
  const seen = launch.then(() => sweep.status.get(oldRoute.server_id)?.kind);
  got.resolve(undefined);
  workersFree.resolve();
  await Promise.all([...others, launch, again, replacement]);
  expect(await seen).toBe("answered");
});

it("probes a Check again's new pairing though an older sweep's check of the old one queued a relay-hint follow-up meanwhile", async () => {
  const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const pair = generateKeyPair();
  const old: RelayDevice = {
    server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey),
    relay: "wss://relay.ovis.sh", device_id: "old", private_key: signing.privateKey, public_spki: "fixture", label: "Test",
  };
  const next = { ...old, relay: "wss://self.example", device_id: "new" };
  const listAsked = Promise.withResolvers<void>(), listed = Promise.withResolvers<RelayDevice[]>();
  const getAsked = Promise.withResolvers<void>(), got = Promise.withResolvers<RelayDevice>();
  const store: RelayDeviceStore = {
    list: () => { listAsked.resolve(); return listed.promise; },
    get: () => { getAsked.resolve(); return got.promise; },
    remove: async () => {},
    update: async () => { throw new Error("probe cannot replace a pairing"); },
  };
  let extras: ProbeTarget[] = [];
  const probed: string[] = [];
  // the old pairing's checks wait for the test; the new pairing's relay answers
  const held: ReturnType<typeof Promise.withResolvers<Found>>[] = [];
  const heldArrived = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const sweep = createPcSweep(store, { active: () => true, redraw: () => {} }, {
    extraTargets: () => extras, extraOwner: () => "account",
    probe: async (device) => {
      probed.push(device.relay);
      if (device.relay === next.relay) return { kind: "answered", route: "relay", relay: device.relay, rttMs: 1 };
      const answer = Promise.withResolvers<Found>();
      heldArrived[held.length]?.resolve();
      held.push(answer);
      return answer.promise;
    },
  });
  const sweeping = sweep.check();
  await listAsked.promise;
  const again = sweep.checkOne(old.server_id);
  await getAsked.promise;
  listed.resolve([old]);
  await heldArrived[0]!.promise;
  // a regional hint arrives while the old pairing's check runs: its follow-up checks that same old pairing again
  extras = [{ server_id: old.server_id, server_public_key: old.server_public_key, relay: "wss://relay-ap.ovis.sh" }];
  held[0]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  await heldArrived[1]!.promise;
  got.resolve(next);
  held[1]!.resolve({ kind: "offline", reason: "pc", at: Date.now() });
  await Promise.all([sweeping, again]);
  expect(probed).toContain(next.relay);
  expect(sweep.status.get(old.server_id)?.kind).toBe("answered");
});

it("lets a launch follow its PC's replacements across a second Check again that displaced the first one's", async () => {
  const target = (relay: string, pair = generateKeyPair()): ProbeTarget =>
    ({ server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay });
  const pair = generateKeyPair();
  const [a, b, c] = ["wss://a.example", "wss://b.example", "wss://c.example"].map((relay) => target(relay, pair)) as [ProbeTarget, ProbeTarget, ProbeTarget];
  const busy = [target("wss://busy.example"), target("wss://busy.example")];
  const workersFree = Promise.withResolvers<void>();
  const gets = [Promise.withResolvers<RelayDevice | undefined>(), Promise.withResolvers<RelayDevice | undefined>()];
  const getsAsked = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let reads = 0;
  const store: RelayDeviceStore = {
    list: async () => [],
    get: () => { const read = reads++; getsAsked[read]!.resolve(); return gets[read]!.promise; },
    remove: async () => {},
    update: async () => { throw new Error("probe cannot replace a pairing"); },
  };
  let route = a;
  const sweep = createPcSweep(store, { active: () => true, redraw: () => {} }, {
    extraOwner: () => "account", extraTargets: () => [route],
    probe: async (device) => {
      if (device.relay === "wss://busy.example") { await workersFree.promise; return { kind: "offline", reason: "pc" }; }
      return device.relay === c.relay ? { kind: "answered", route: "relay", relay: device.relay, rttMs: 1 } : { kind: "offline", reason: "pc" };
    },
  });
  // both workers are busy, so every check of the PC waits in the queue
  const others = busy.map((pc) => sweep.checkOne(pc.server_id, "back", pc, { owner: "account" }));
  const launch = sweep.checkOne(a.server_id, "back", a, { owner: "account", stillListed: () => route === a });
  // it moves to b: Check again X drops the launch's check and reads the pairing, and b's check is queued meanwhile
  route = b;
  const first = sweep.checkOne(a.server_id);
  await getsAsked[0]!.promise;
  const toB = sweep.checkOne(b.server_id, "back", b, { owner: "account", stillListed: () => route === b });
  // it moves to c: Check again Y drops b's check and reads the pairing
  route = c;
  const second = sweep.checkOne(a.server_id);
  await getsAsked[1]!.promise;
  const seen = launch.then(() => sweep.status.get(a.server_id)?.kind);
  gets[0]!.resolve(undefined);
  gets[1]!.resolve(undefined);
  workersFree.resolve();
  await Promise.all([...others, launch, first, toB, second]);
  expect(await seen).toBe("answered");
});

it("lets a launch follow its PC's newest check when a Check again gives up its own stale route", async () => {
  const target = (relay: string, pair = generateKeyPair()): ProbeTarget =>
    ({ server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay });
  const pair = generateKeyPair();
  const [a, b, c, d] = ["wss://a.example", "wss://b.example", "wss://c.example", "wss://d.example"].map((relay) => target(relay, pair)) as [ProbeTarget, ProbeTarget, ProbeTarget, ProbeTarget];
  const busy = [target("wss://busy.example"), target("wss://busy.example")];
  const workersFree = Promise.withResolvers<void>();
  const dAnswer = Promise.withResolvers<Found>();
  const listAsked = Promise.withResolvers<void>(), listed = Promise.withResolvers<RelayDevice[]>();
  const gets = [Promise.withResolvers<RelayDevice | undefined>(), Promise.withResolvers<RelayDevice | undefined>()];
  const getsAsked = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let reads = 0;
  const store: RelayDeviceStore = {
    list: () => { listAsked.resolve(); return listed.promise; },
    get: () => { const read = reads++; getsAsked[read]!.resolve(); return gets[read]!.promise; },
    remove: async () => {},
    update: async () => { throw new Error("probe cannot replace a pairing"); },
  };
  let route = a;
  const sweep = createPcSweep(store, { active: () => true, redraw: () => {} }, {
    extraOwner: () => "account", extraTargets: () => [route],
    probe: async (device) => {
      if (device.relay === "wss://busy.example") { await workersFree.promise; return { kind: "offline", reason: "pc" }; }
      // the PC's current route answers once the test says so
      return device.relay === d.relay ? dAnswer.promise : { kind: "offline", reason: "pc" };
    },
  });
  const others = busy.map((pc) => sweep.checkOne(pc.server_id, "back", pc, { owner: "account" }));
  const launch = sweep.checkOne(a.server_id, "back", a, { owner: "account", stillListed: () => route === a });
  // moved to b: Check again X drops the launch's check and reads the pairing; b's check is queued meanwhile
  route = b;
  const first = sweep.checkOne(a.server_id);
  await getsAsked[0]!.promise;
  const toB = sweep.checkOne(b.server_id, "back", b, { owner: "account", stillListed: () => route === b });
  // a sweep starts reading the pairings; moved to c: Check again Y drops b's check and reads the pairing for c
  const sweeping = sweep.check();
  await listAsked.promise;
  route = c;
  const second = sweep.checkOne(a.server_id);
  await getsAsked[1]!.promise;
  const seen = launch.then(() => sweep.status.get(a.server_id)?.kind);
  // X gives way to b's check; moved to d, the sweep queues d's check; Y's c is no longer the account's route
  gets[0]!.resolve(undefined);
  route = d;
  listed.resolve([]);
  gets[1]!.resolve(undefined);
  workersFree.resolve();
  dAnswer.resolve({ kind: "answered", route: "relay", relay: d.relay, rttMs: 1 });
  await Promise.all([...others, launch, first, toB, second, sweeping]);
  expect(await seen).toBe("answered");
});
