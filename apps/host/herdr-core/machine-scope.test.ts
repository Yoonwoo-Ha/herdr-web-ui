import { expect, it } from "bun:test";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { listHcMachines } from "./machine-bridge.ts";
import { MachineScopedConnection } from "./machine-scope.ts";

it("checks each remote core independently of its hub and refuses a downgrade before any write or attach", async () => {
  const peer = { id: "m-lab", name: "lab", host: "lab.local", target: "lab", state: "connected", version: "0.1.23" };
  const hub = new FakeHcCore({ machines: [peer] });
  const local = new HcConnection(() => hub.transport());
  const remote = new MachineScopedConnection(() => hub.transport(), peer.name, peer.id);
  try {
    expect(await listHcMachines(local)).toMatchObject([{ connected: true }]);
    await remote.call("terminal.list", {});
    peer.version = "0.1.22";
    expect(await listHcMachines(local)).toMatchObject([{ connected: false, why: expect.stringContaining("0.1.23") }]);
    const before = hub.calls().length;
    await expect(remote.call("terminal.run", { argv: ["sh"] })).rejects.toMatchObject({ kind: "bad_hello" });
    await expect(remote.open("terminal.attach", { terminal: "t1", cols: 80, rows: 24 }, { onData() {}, onClose() {} })).rejects.toMatchObject({ kind: "bad_hello" });
    expect(hub.calls().slice(before).map((call) => call.method)).toEqual(["machine.list", "machine.list"]);
    peer.version = "0.1.24";
    expect((await remote.call("terminal.list", {})).terminals).toEqual([]);
  } finally {
    remote.close();
    local.close();
  }
});
