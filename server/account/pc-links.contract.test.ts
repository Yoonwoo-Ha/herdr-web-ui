import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { relayConnection, relayDevice } from "../relay/test-helpers.ts";
import { createListedPc } from "./listed-pc.test-helpers.ts";
import { ask, pairingPc, setUpFor, signedInWith } from "./pairing.test-helpers.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

test("a profile without a usable target cannot put its endpoint in a cached map label", async () => {
  const { fixture } = await createListedPc(close => closes.push(close));
  const manager = fixture.app.context.services.core.machines;
  if (!manager) throw new Error("Fixture has no machine manager");
  const names = ["Build (ops@private.example)", "Desk private.example:2202", "Work private.example"];
  manager.syncHerdrProfiles(names.map((label, i) => ({ id: `profile-${i}`, label, target: null, enabled: true })));
  const response = await fetch(`http://127.0.0.1:${fixture.app.port}/api/pc-links`);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.links.map((l: { name: string }) => l.name)).toEqual(names.map(() => "SSH PC"));
  expect(JSON.stringify(body)).not.toContain("private.example");
});

test("an address PC named after its host gets a neutral name in the map", async () => {
  const { fixture } = await createListedPc(close => closes.push(close));
  const manager = fixture.app.context.services.core.machines;
  const local = manager?.list().find(row => row.id === "local");
  if (!manager || !local) throw new Error("Fixture has no local PC");
  const rows = spyOn(manager, "list").mockReturnValue([{ ...local, id: "desk", name: "Work (PRIVATE.example)",
    kind: "address", address: "https://private.example" }]);
  try {
    const response = await fetch(`http://127.0.0.1:${fixture.app.port}/api/pc-links`);
    expect(response.status).toBe(200);
    expect((await response.json()).links).toMatchObject([{ id: "desk", name: "Address PC" }]);
  } finally { rows.mockRestore(); }
});

test("a watching device reads the map but not other devices' live connections", async () => {
  const { fixture, serverId, member, device } = await createListedPc(close => closes.push(close));
  const watcher = await relayDevice(fixture, "watch");
  const link = await relayConnection(fixture, { serverId });
  expect(await link.auth(watcher)).toMatchObject({ role: "watch" });
  const connection = { route: "relay" as const, rtt_ms: 12, since: new Date().toISOString() };
  const live = spyOn(fixture.app.context.services.relay, "connections").mockReturnValue(new Map([[member.id, connection], [device.id, connection]]));
  try {
    const result = await ask(link, "/api/pc-links");
    expect(result.status).toBe(200);
    expect(result.body.devices).toEqual([]);
    expect(result.body.browsers).toEqual(expect.arrayContaining([expect.objectContaining({ id: member.id, connected: false })]));
  } finally { live.mockRestore(); }
});

test("paired and listed devices read only this PC's display facts, never connection material", async () => {
  const { fixture, device, member, serverId } = await createListedPc(close => closes.push(close));
  const { core, relay } = fixture.app.context.services;
  const manager = core.machines;
  const local = manager?.list().find(row => row.id === "local");
  if (!manager || !local) throw new Error("Fixture has no local PC");
  const hostname = "secret-host.example", destination = `devswha@${hostname}`, identity = "/private/test-identity";
  const address = { ...local, id: "address-id", kind: "address" as const, name: "Work", address: "https://private.example", token: "address-secret-token" };
  const rows = spyOn(manager, "list").mockReturnValue([local, address, { ...local, id: "ssh-id", name: destination, kind: "ssh",
    state: "reconnecting", failing_ms: 19_000, error: `ssh: connect to host ${hostname} port 2222: Connection refused`,
    target: { destination, port: 2222, identity_file: identity } }]);
  const paired = await relayDevice(fixture);
  const connection = { route: "relay" as const, relay: "wss://private-relay.example", since: new Date().toISOString(), rtt_ms: 10 };
  const live = spyOn(relay, "connections").mockReturnValue(new Map([[device.id, connection], [paired.id, connection], [member.id, connection]]));
  try {
    for (const credentials of [paired, device]) {
      const link = await relayConnection(fixture, { serverId });
      await link.auth(credentials);
      const result = await ask(link, "/api/pc-links");
      expect(result.status).toBe(200);
      const json = JSON.stringify(result.body);
      expect(json).not.toMatch(/(?<![0-9a-f])2222(?![0-9a-f])/i);
      expect(new Date(String(result.body.checked_at)).toISOString()).toBe(String(result.body.checked_at));
      expect(result.body).toMatchObject({ v: 1, links: [
        { id: "address-id", name: "Work", kind: "address" },
        { id: "ssh-id", name: "SSH PC", kind: "ssh", state: "reconnecting", failing_ms: 19_000, error_kind: "refused" },
      ] });
      expect(result.body.devices).toHaveLength(2);
      // a device's day too, the one its row here says (#5732 r3), where the row has one
      expect(result.body.devices).toEqual(expect.arrayContaining([device, member].map(d => expect.objectContaining({
        account_device_key: createHash("sha256").update(d.publicKey).digest("hex"), connected: true, route: "relay",
      }))));
      // display facts only: how it is reached now and whether it is the reader's own row (#5732 r3), never a key or an address
      expect(result.body.browsers).toEqual(expect.arrayContaining([{ id: paired.id, label: "Relay test", connected: true, last_seen_at: expect.any(String),
        route: "relay", ...(credentials === paired ? { current: true } : {}) }]));
      expect(JSON.stringify(result.body.browsers)).not.toContain(device.id);
      for (const secret of [destination, hostname, '"port":2222', "port 2222", identity, address.address, address.token,
        connection.relay, "snapshot", "Connection refused", paired.publicKey, device.publicKey, member.publicKey]) expect(json).not.toContain(secret);
    }
  } finally { rows.mockRestore(); live.mockRestore(); }
});

test("a PC lists its facts locally but refuses unpaired and link-only reads like its roster", async () => {
  const pc = await pairingPc({ server: { accountOpensAll: false } });
  try {
    await setUpFor(pc, "acct_1");
    const waiting = await signedInWith(pc, await pc.tabCode());
    for (const path of ["/api/machines", "/api/pc-links"]) {
      const refused = await ask(waiting.session, path);
      expect([refused.status, refused.body.error?.code]).toEqual([403, "link_required"]);
      expect((await pc.local(path)).status).toBe(200);
    }
    // The fixture's own loopback is trusted; a forwarded off-tailnet caller is not its own window.
    const paired = pc.devices.pair(pc.devices.startPairing().code, "Browser", "drive");
    if (!paired || !pc.devices.match(paired.token)) throw new Error("Fixture did not close its gate");
    const anonymous = (path: string) => pc.local(path, { headers: { "x-forwarded-for": "203.0.113.7", authorization: "Bearer wrong" } });
    const roster = await anonymous("/api/machines");
    expect([401, 403]).toContain(roster.status);
    const links = await anonymous("/api/pc-links");
    expect([links.status, links.body.error?.code]).toEqual([roster.status, roster.body.error?.code]);
    const browser = await pc.local("/api/pc-links", { headers: { authorization: `Device ${paired.token}` } });
    expect(browser.body.browsers).toMatchObject([{ label: "Browser", connected: true }]);
  } finally { await pc.close(); }
});
