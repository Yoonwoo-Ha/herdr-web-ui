import { afterEach, expect, spyOn, test } from "bun:test";
import type { DeviceConnection, PairedDevice } from "../../shared/protocol.ts";
import { handleDeviceRequest } from "../devices.ts";
import { relayConnection, relayDevice } from "../relay/test-helpers.ts";
import { createListedPc } from "./listed-pc.test-helpers.ts";
import { ask } from "./pairing.test-helpers.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });
const listedPc = () => createListedPc(close => closes.push(close));
type Pc = Awaited<ReturnType<typeof listedPc>>;

/** GET /api/devices from this PC's own window (loopback). */
async function ownList(port: number): Promise<PairedDevice[]> {
  const response = await fetch(`http://127.0.0.1:${port}/api/devices`);
  expect(response.status).toBe(200);
  return (await response.json() as { devices: PairedDevice[] }).devices;
}

/** The same read at the handler, as this PC's own window, with the relay sessions `live` up. */
async function handlerList(pc: Pc, live = new Map<string, DeviceConnection>()): Promise<PairedDevice[]> {
  const response = await handleDeviceRequest(new Request("http://127.0.0.1/api/devices"), "/api/devices", pc.fixture.app.context.services.devices,
    { level: "full", via: "local", role: "drive" }, null, undefined, false, { list: () => live, check: async () => {} }, true);
  expect(response.status).toBe(200);
  return (await response.json() as { devices: PairedDevice[] }).devices;
}

test("GET /api/devices lists an account-joined row once, marked through_account, while list(null) keeps devices.json alone", async () => {
  const { fixture, device, member } = await listedPc();
  const { devices } = fixture.app.context.services;
  expect(devices.list(null).map(row => row.id)).toEqual([member.id]);
  const rows = await ownList(fixture.app.port);
  expect(rows.map(row => row.id).sort()).toEqual([member.id, device.id].sort());
  const joined = rows.find(row => row.id === device.id);
  expect(joined).toMatchObject({ label: "Laptop", role: "drive", current: false, via_relay: true, through_account: true });
  // account fields stay with devices.json members: an account-joined key signs no remove of another device
  expect(joined?.account).toBeUndefined();
  expect(joined?.account_key).toBeUndefined();
  expect(rows.find(row => row.id === member.id)?.through_account).toBeUndefined();
  expect(devices.list(null).map(row => row.id)).toEqual([member.id]);
});

test("the account-joined row's own session sees itself as this device, and the PC's window sees its connection", async () => {
  const { fixture, device, member, serverId } = await listedPc();
  const link = await relayConnection(fixture, { serverId });
  await link.auth(device);
  const answer = await ask(link, "/api/devices");
  expect(answer.status).toBe(200);
  const seen = (answer.body as unknown as { devices: PairedDevice[] }).devices;
  expect(seen.find(row => row.id === device.id)).toMatchObject({ current: true, through_account: true, remote_revoke: "allowed" });
  // an older member of the same account: an account device may Revoke any row of its account here, whatever their order
  expect(seen.find(row => row.id === member.id)).toMatchObject({ current: false, remote_revoke: "allowed" });
  expect(seen.filter(row => row.current)).toHaveLength(1);
  expect((await ownList(fixture.app.port)).some(row => row.current)).toBe(false);
});

test("the PC's own window sees how an account-joined row's session reaches it, by the row's id", async () => {
  const pc = await listedPc();
  const connection: DeviceConnection = { route: "relay", relay: "wss://relay.ovis.sh", rtt_ms: 40, since: new Date().toISOString() };
  const rows = await handlerList(pc, new Map([[pc.device.id, connection]]));
  expect(rows.find(row => row.id === pc.device.id)).toMatchObject({ through_account: true, connection });
  expect(rows.find(row => row.id === pc.member.id)?.connection).toBeUndefined();
});

test("only a caller that may manage devices is told an account-joined row's account device key", async () => {
  const { fixture, device } = await listedPc();
  expect((await ownList(fixture.app.port)).find(row => row.id === device.id)?.account_device_key).toBe(device.publicKey);
  // a device that only watches reads the list without it
  const watcher = await relayDevice(fixture, "watch");
  const link = await relayConnection(fixture);
  await link.auth(watcher);
  const answer = await ask(link, "/api/devices");
  expect(answer.status).toBe(200);
  const seen = (answer.body as unknown as { devices: PairedDevice[] }).devices.find(row => row.id === device.id);
  expect(seen?.through_account).toBe(true);
  expect(seen?.account_device_key).toBeUndefined();
});


test("an account-joined row this PC never saw used is last seen on the day the account says another PC used it", async () => {
  const { fixture, device, service } = await listedPc();
  const rowOf = async () => (await ownList(fixture.app.port)).find(row => row.id === device.id);
  expect((await rowOf())?.last_seen_at).toBeNull();
  service.reportUsedDay("acct_1", device.publicKey, "2026-12-05");
  expect(await fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect((await rowOf())?.last_seen_at).toBe("2026-12-05T00:00:00.000Z");
  // the PC's own day this key last signed in stays its own, kept for its report to the account
  expect(fixture.app.context.services.accountRows?.row(device.id)?.last_signin_day).toBeNull();
});

test("device list still shows a snapshot-admitted key after 61 days without use", async () => {
  const { fixture, device } = await listedPc();
  const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 86_400_000);
  try { expect((await ownList(fixture.app.port)).some(row => row.id === device.id)).toBe(true); }
  finally { clock.mockRestore(); }
});


test("the PC's own window renames and revokes an account-joined row by its id, through the routes every row uses", async () => {
  const pc = await listedPc();
  const { devices, accountRows } = pc.fixture.app.context.services;
  const call = (method: string, body?: unknown) => handleDeviceRequest(new Request(`http://127.0.0.1/api/devices/${pc.device.id}`, {
    method, headers: { origin: "http://127.0.0.1", "x-herdr-machine": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), `/api/devices/${pc.device.id}`, devices, { level: "full", via: "local", role: "drive" }, null, undefined, false, undefined, true);
  const renamed = await call("PATCH", { label: "Work laptop" });
  expect(renamed.status).toBe(200);
  expect(await renamed.json()).toMatchObject({ id: pc.device.id, label: "Work laptop", through_account: true, current: false });
  expect((await handlerList(pc)).find(row => row.id === pc.device.id)).toMatchObject({ label: "Work laptop", through_account: true });
  expect((await call("DELETE")).status).toBe(204);
  expect(accountRows?.row(pc.device.id)).toBeNull();
  expect((await handlerList(pc)).map(row => row.id)).toEqual([pc.member.id]);
  expect(devices.list(null).map(row => row.id)).toEqual([pc.member.id]);
});
