/** Whose terminal socket may have a PC asked anything (machine-events.ts viewer), from the device's cookie to the manager. */
import { expect, it, spyOn } from "bun:test";
import { setMachineEvents } from "../core/connections.ts";
import type { Client } from "../core/connections.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { DEVICE_COOKIE } from "../services/access/auth.ts";
import { handleRequest } from "./dispatch.ts";

it.each([["drive", 1], ["watch", 0]] as const)("a socket of a device paired to %s has the PCs looked at %d times", (role, times) =>
  withTestServer({ token: "configured", tailscaleOwner: null, machines: true, sidecar: false, accountService: { url: "off" } }, async ({ context }) => {
    const { devices, core } = context.services;
    const { token } = devices.pair(devices.startPairing().code, "Phone", role)!;
    let data: unknown;
    const response = await handleRequest(new Request(`http://127.0.0.1:${context.port}/ws`, { headers: { host: `127.0.0.1:${context.port}`, origin: `http://127.0.0.1:${context.port}`, cookie: `${DEVICE_COOKIE}=${token}` } }), {
      ...context, requestIP: () => ({ address: "127.0.0.1" }), timeout: () => {}, upgrade: (_request, options) => { data = options?.data; return true; },
    });
    expect(response).toBeUndefined();
    const shown = spyOn(core.machines!, "rosterShown");
    const client = { data, readyState: WebSocket.OPEN, send: () => 0, getBufferedAmount: () => 0 } as unknown as Client;
    try {
      setMachineEvents(client, true);
      expect(shown).toHaveBeenCalledTimes(times);
    } finally { setMachineEvents(client, false); shown.mockRestore(); }
  }));
