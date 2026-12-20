/**
 * Pins of who a DeviceStore tells, on a real store over a temp dir: the gate closing to strangers (closeGate,
 * onGateClosed, endWithGate, told after the write and in a later turn), a durable enrollment (onPaired, with its event
 * and after its write), and the end of a row's authority (onRevoke, at once for an id no store holds).
 */
import { describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DevicePairedEvent } from "../../../../packages/protocol/protocol.ts";
import type { AccountRow, AccountRowSource } from "../../account/account-devices.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { TestClock } from "../../../../packages/protocol/time.test-helpers.ts";
import type { StoredDevice } from "./device-registry.ts";
import { DeviceStore } from "./devices.ts";
import { useDeviceFiles, publicKey as key, registryFile } from "./device-store.fixture.ts";

const { folder, recordWrites, quiet } = useDeviceFiles("ovis-device-listeners-");

const day = (n: number) => new Date(Date.UTC(2026, 9, n)).toISOString();

function row(id: string, fields: Partial<StoredDevice> = {}): StoredDevice {
  return { id, label: id.slice(0, 4), role: "drive", token_hash: "0".repeat(64), created_at: day(1), last_seen_at: null, ...fields };
}

describe("the gate closing to strangers (closeGate, onGateClosed, endWithGate)", () => {
  it("closes an open registry in one write, voids the open code and every unconfirmed first pair, then tells each listener in a later turn", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const first = store.pair(store.startPairing().code, "Phone", "drive")!;
    store.startPairing();
    const log: string[] = [];
    store.onGateClosed(() => log.push(`gate closed (gated ${String(store.gated)})`));
    const stop = store.onGateClosed(() => log.push("unsubscribed told"));
    stop();
    store.onGateClosed(() => { throw new Error("planted listener failure"); });
    store.onGateClosed(() => log.push("after a throwing listener"));
    let ended = 0;
    store.endWithGate(() => { ended++; });
    const warned = quiet("warn");
    recordWrites({ log });
    const before = Date.now();
    store.closeGate();
    log.push("closeGate returned");
    expect([store.gated, store.activePairing(), ended]).toEqual([true, null, 0]);
    await Promise.resolve();
    expect(log).toEqual(["write devices.json", "closeGate returned", "gate closed (gated true)", "after a throwing listener"]);
    expect([ended, warned.length]).toEqual([1, 1]);
    expect(warned[0]).toContain("planted listener failure");
    const disk = registryFile(dir);
    expect([disk.devices, Date.parse(disk.gate_closed_at!) >= before]).toEqual([[], true]);
    expect(store.match(first.token)).toBeNull();
  });

  it("writes and tells nothing for a gate that is closed already, or a registry that will not read", async () => {
    const closed = folder();
    writeFileSync(join(closed, "devices.json"), JSON.stringify({ gate_closed_at: day(1), devices: [] }), { mode: 0o600 });
    const bad = folder();
    writeFileSync(join(bad, "devices.json"), "{", { mode: 0o600 });
    quiet("error");
    const [a, b] = [new DeviceStore(closed), new DeviceStore(bad)];
    const log: string[] = [];
    a.onGateClosed(() => log.push("a told"));
    b.onGateClosed(() => log.push("b told"));
    let ended = 0;
    const stop = a.endWithGate(() => { ended++; });
    expect(ended).toBe(1);
    stop();
    recordWrites({ log });
    a.closeGate();
    b.closeGate();
    await Promise.resolve();
    expect([log, ended, a.gated, b.gated]).toEqual([[], 1, true, true]);
  });

  it("a close that cannot be written throws, leaves the gate open and its code alive, and tells nobody", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    store.startPairing();
    const log: string[] = [];
    store.onGateClosed(() => log.push("gate closed"));
    let ended = 0;
    store.endWithGate(() => { ended++; });
    recordWrites({ log, fail: new Set(["devices.json"]) });
    expect(() => store.closeGate()).toThrow("EIO: planted write failure");
    await Promise.resolve();
    expect([log, ended, store.gated, store.activePairing() === null]).toEqual([["fail devices.json"], 0, false, false]);
  });

  it("tells the listeners standing when its turn comes: one taken back after closeGate returns is not told, one added then is", async () => {
    const store = new DeviceStore(folder());
    const log: string[] = [];
    const stop = store.onGateClosed(() => log.push("taken back told"));
    store.onGateClosed(() => log.push("kept told"));
    store.closeGate();
    stop();
    store.onGateClosed(() => log.push("added late told"));
    expect(log).toEqual([]);
    await Promise.resolve();
    expect(log).toEqual(["kept told", "added late told"]);
  });

  it("an end taken back before the gate closes is never called, and a listener taken back is not told", async () => {
    const store = new DeviceStore(folder());
    let ended = 0, told = 0;
    store.endWithGate(() => { ended++; })();
    store.onGateClosed(() => { told++; })();
    store.closeGate();
    await Promise.resolve();
    expect([ended, told]).toEqual([0, 0]);
  });
});

describe("a durable enrollment told (onPaired)", () => {
  it("tells each listener after the write that made it durable, at that write's moment, with its origin, a new event id each, and no approver for a code", async () => {
    const dir = folder();
    const store = new DeviceStore(dir);
    const log: string[] = [];
    const events: DevicePairedEvent[] = [];
    store.onPaired((event, origin) => {
      events.push(event);
      log.push(`paired ${event.label} origin ${origin.join("+")} disk ${registryFile(dir).devices.map(d => d.label).join(",")}`);
    });
    store.onPaired(() => log.push("unsubscribed told"))();
    recordWrites({ log });
    const issuedAt = Date.UTC(2026, 10, 2, 3, 4, 5);
    const confirmedAt = issuedAt + 60_000;
    const laterAt = confirmedAt + 60_000;
    // a first-pair cookie is no enrollment until it comes back: issued at one moment, enrolled at a later one
    const issued = store.pair(store.startPairing(issuedAt).code, "Phone", "drive", issuedAt, ["key1", "key2"])!;
    expect([log, events]).toEqual([[], []]);
    expect(store.match(issued.token, confirmedAt)?.id).toBe(issued.device.id);
    expect(log).toEqual(["write devices.json", "paired Phone origin key1+key2 disk Phone"]);
    const second = store.pair(store.startPairing(laterAt).code, "Tablet", "drive", laterAt)!;
    expect(log.slice(2)).toEqual(["write devices.json", "paired Tablet origin  disk Phone,Tablet"]);
    const ids = events.map(event => event.event_id);
    expect(ids.every(id => /^[0-9a-f]{16}$/.test(id)) && ids[0] !== ids[1]).toBe(true);
    expect(events.map(({ event_id: _id, ...rest }) => rest)).toEqual([
      { type: "device-paired", device_id: issued.device.id, label: "Phone", enrolled_at: new Date(confirmedAt).toISOString() },
      { type: "device-paired", device_id: second.device.id, label: "Tablet", enrolled_at: new Date(laterAt).toISOString() },
    ]);
  });

  it("names the row that approved it, and a listener that throws fails the pairing after its write, telling no later listener", async () => {
    const dir = folder();
    const [ka, kb, kc] = [await key(), await key(), await key()];
    writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: day(1), devices: [row("a0a0a0a0a0a0a0a0", { label: "Laptop", relay_public_key: ka })] }), { mode: 0o600 });
    const store = new DeviceStore(dir);
    const events: DevicePairedEvent[] = [];
    store.onPaired(event => { events.push(event); });
    const approved = store.pairRelay(store.startPairing(Date.now(), { remote: true, startedBy: "a0a0a0a0a0a0a0a0", memberRequired: false }).code, "Tablet", kb)!;
    expect(events.map(e => [e.device_id, e.label, e.approved_by])).toEqual([[approved.device.id, "Tablet", { device_id: "a0a0a0a0a0a0a0a0", label: "Laptop" }]]);
    let later = 0;
    store.onPaired(() => { throw new Error("planted announce failure"); });
    store.onPaired(() => { later++; });
    expect(() => store.pairRelay(store.startPairing().code, "Watch", kc)).toThrow("planted announce failure");
    expect([later, registryFile(dir).devices.map(d => d.label)]).toEqual([0, ["Laptop", "Tablet", "Watch"]]);
  });
});

describe("the end of a row's authority (onRevoke)", () => {
  it("ends at once for an id no store holds, and is held for a device, an account row, or a row that waits to link", async () => {
    const dir = folder();
    const pc = PcAccountState.open(dir);
    const kd = await key();
    writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: day(1), devices: [row("d0d0d0d0d0d0d0d0", { relay_public_key: kd })] }), { mode: 0o600 });
    const listed = { id: "e0e0e0e0e0e0e0e0", key: await key(), no: 1, label: "L", origin: { from: "remote", how: "list", by: null, admit_no: 1, at: day(1) }, confirmed_at: day(1), last_signin_day: null, state: "live", hold_until: null } as AccountRow;
    const rows: Partial<AccountRowSource> = { blocked: () => null, missing: () => false, rows: () => [listed], row: id => id === listed.id ? listed : null, rowsByKey: () => [], removeRows: () => {} };
    const store = new DeviceStore(dir, null, null, { pc, joinedRows: rows as AccountRowSource });
    store.useClock(new TestClock());
    const waiting = store.pairRelay(store.pairingForNoAccount(null, Date.now()).code, "Waiting", await key(), Date.now())!;
    const log: string[] = [];
    const stopUnknown = store.onRevoke("f0f0f0f0f0f0f0f0", waitingRow => log.push(`unknown closed ${String(waitingRow)}`));
    log.push("registered");
    store.onRevoke("d0d0d0d0d0d0d0d0", waitingRow => log.push(`device closed ${String(waitingRow)}`));
    store.onRevoke("d0d0d0d0d0d0d0d0", () => log.push("device unsubscribed told"))();
    store.onRevoke(listed.id, () => log.push("listed closed"));
    store.onRevoke(waiting.device.id, waitingRow => log.push(`waiting closed ${String(waitingRow)}`));
    stopUnknown();
    expect(log).toEqual(["unknown closed undefined", "registered"]);
    store.turnAway(waiting.device.id, "unverified");
    store.update("d0d0d0d0d0d0d0d0", { role: "watch" });
    expect(log).toEqual(["unknown closed undefined", "registered", "waiting closed true", "device closed undefined"]);
    store.closeAccountSessions(listed.id);
    store.closeAccountSessions(listed.id);
    expect(log).toEqual(["unknown closed undefined", "registered", "waiting closed true", "device closed undefined", "listed closed"]);
  });
});
