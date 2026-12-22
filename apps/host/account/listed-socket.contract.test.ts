import { afterEach, expect, spyOn, test } from "bun:test";
import { accountDeviceId } from "../../../packages/crypto/account-records.ts";
import { ACCOUNT_OPENS_ALL_FEATURE } from "../../../packages/mux/relay-mux.ts";
import * as herdr from "../herdr/client.ts";
import { privateStateFs } from "../platform/private-state.ts";
import { bounded, relayConnection } from "../relay/test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { phone } from "./pairing.test-helpers.ts";

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });

async function listedSocketPc() {
  const { fixture: pc, service, serverId, member } = await createListedPc(close => closes.push(close));
  const newer = await phone();
  service.registerDevice(ACCOUNT, newer.spki, "Tablet");
  const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
    panes: [], agents: [], workspaces: [], tabs: [], layouts: [], version: "fixture", protocol: 22,
  });
  closes.push(() => snapshot.mockRestore());
  const services = pc.app.context.services;
  expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const device = { id: accountDeviceId(serverId, newer.spki), keys: newer.keys, publicKey: newer.spki };
  return { pc, services, device, service, member, serverId };
}

test.each(["removal", "failed deny"] as const)(
  "a live listed drive row receives machine events; %s closes its socket with 1008", async change => {
    const { pc, services, device, service, member, serverId } = await listedSocketPc();
    const { core, devices, accountMailbox } = services;
    const link = await relayConnection(pc, { serverId, websocket: core.socketHandlers });
    expect((await link.auth(device, [ACCOUNT_OPENS_ALL_FEATURE])).role).toBe("drive");
    const socket = link.openSocket();
    await socket.opened;
    await socket.until(message => message.type === "features");
    socket.send({ type: "machine-events", enabled: true });
    expect((await socket.until(message => message.type === "machine-event")).type).toBe("machine-event");
    switch (change) {
      case "removal":
        service.removeDevice(ACCOUNT, device.publicKey);
        expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
        break;
      case "failed deny": {
        const rename = privateStateFs.renameSync;
        const fault = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
          if (String(to).endsWith("/account-tombstones.json")) throw new Error("evidence unavailable");
          rename(from, to);
        });
        try { expect(() => devices.revoke(member.id)).toThrow("evidence unavailable"); }
        finally { fault.mockRestore(); }
        expect(devices.failsClosed).toBe(true);
        expect(devices.canDrive(device.id)).toBe(false);
        break;
      }
    }
    expect(await bounded(socket.closed)).toMatchObject({ code: 1008 });
    expect(devices.sessionRow(device.id)).toBeNull();
    expect(devices.canDrive(device.id)).toBe(false);
    const retry = await relayConnection(pc, { serverId, websocket: core.socketHandlers });
    expect(await bounded(Promise.race([retry.auth(device, [ACCOUNT_OPENS_ALL_FEATURE]), retry.serverError]))).toBe(change === "removal" ? "auth_failed" : "internal_error");
  },
);
