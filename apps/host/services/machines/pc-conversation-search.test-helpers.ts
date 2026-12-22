/**
 * A chat on another PC searched from the server it was added to, for two real servers in one test: on herdr-core
 * (pc-conversation-search.test.ts) and on herdr with a real transcript (pc-conversation-search.contract.test.ts).
 */
import { expect } from "bun:test";
import type { ConversationSearchMatch, ConversationSearchResponse } from "../../../../packages/protocol/conversation-search.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { bounded } from "../../../../packages/protocol/time.test-helpers.ts";
import { createHttpTransport, createNativeClient } from "../../../../packages/sdk/core.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { withTestServer } from "../../server-test-helpers.ts";
import { DEVICE_COOKIE } from "../access/auth.ts";
import { hubEvent } from "./pc-browser-panels.test-helpers.ts";

export interface SearchedPc {
  readonly hub: string;
  readonly machineId: string;
  /** asks the hub for `path` of the PC, or the PC itself for its own, as `caller` */
  ask(caller: Caller, path: string, query: Record<string, string>): Promise<Response>;
  /** every match of `query` the hub gives the SDK's search of `paneId`, page after page */
  matches(paneId: string, query: string): Promise<ConversationSearchMatch[]>;
}
/** `pc`: the PC itself, asked without the hub; the others ask the hub. */
type Caller = "pc" | "owner" | "driving" | "watching" | "unpaired";

/** Runs `run` with a PC added by its address to another server, the hub, which has a driving and a watching device. */
export function withSearchedPc(run: (pc: SearchedPc) => Promise<void>): Promise<void> {
  const token = crypto.randomUUID();
  return withTestServer({ token, tailscaleOwner: null, registerBridge: false, prefix: "pc-search-pc-" }, (pcServer) =>
    withTestServer({ token: "", tailscaleOwner: null, registerBridge: false, prefix: "pc-search-hub-" }, async (hubServer) => {
      await pcServer.statusReady;
      const pc = `http://127.0.0.1:${pcServer.port}`;
      const hub = `http://127.0.0.1:${hubServer.port}`;
      const added = await fetch(`${hub}/api/machines/address`, {
        method: "POST", headers: { origin: hub, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
        body: JSON.stringify({ address: pc, code: pcServer.context.services.devices.startPairing().code, name: "Desk" }),
      });
      expect(added.status).toBe(201);
      const { machine } = await added.json() as { machine: Machine };
      await hubEvent(hub, (event) => event.type === "machines" && event.machines.some((row) => row.id === machine.id && row.state === "connected" && row.snapshot !== null)).event;
      const { devices } = hubServer.context.services;
      const paired = (role: "drive" | "watch"): string => {
        const device = devices.pair(devices.startPairing().code, role, role);
        // its first request, as a browser makes at once: the first device used voids the others that only paired
        if (device === null || devices.match(device.token) === null) throw new Error(`the ${role} device did not pair`);
        return `${DEVICE_COOKIE}=${device.token}`;
      };
      const headers: Record<Caller, Record<string, string>> = {
        pc: { authorization: `Bearer ${token}` }, owner: { origin: hub },
        // under a name that is not this PC's own: whoever asks a server with no token at 127.0.0.1 is its owner
        driving: { host: "hub.example", cookie: paired("drive") }, watching: { host: "hub.example", cookie: paired("watch") }, unpaired: { host: "hub.example" },
      };
      const sdk = createNativeClient({ transport: createHttpTransport({ url: hub }) }, machine.id);
      await run({
        hub, machineId: machine.id,
        ask: (caller, path, query) => fetch(`${caller === "pc" ? `${pc}/api/` : `${hub}/api/machines/${machine.id}/`}${path}?${new URLSearchParams(query)}`, { headers: headers[caller] }),
        async matches(paneId, query) {
          const found: ConversationSearchMatch[] = [];
          let page: ConversationSearchResponse = await sdk.files.searchConversation({ paneId, query });
          for (let asked = 1; ; asked++) {
            found.push(...page.matches);
            if (page.cursor === null) return found;
            expect(asked).toBeLessThan(5);
            page = await sdk.files.searchConversation({ paneId, query, before: page.cursor, historyId: page.history_id });
          }
        },
      });
    }));
}

/** What the PC's own connection through the hub says it can do: the app offers the search by this. */
export function featuresOf({ hub, machineId }: SearchedPc): Promise<readonly string[]> {
  const socket = authenticatedWebSocket(`${hub.replace("http:", "ws:")}/ws?machine_id=${encodeURIComponent(machineId)}`, "");
  return bounded(new Promise<readonly string[]>((resolve) => {
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === "features") resolve(message.features);
    };
  }), 10_000).finally(() => socket.close());
}

/** Whoever may read the PC's conversation through the hub may search it there, and no one else. */
export async function expectSearchedByItsReaders(pc: SearchedPc, paneId: string, q: string): Promise<void> {
  const callers = ["owner", "driving", "watching", "unpaired"] as const;
  const status = (path: string, query: Record<string, string>) => Promise.all(callers.map(async (caller) => [caller, (await pc.ask(caller, path, query)).status]));
  // what a device that only watches is refused through the hub
  expect(await status("sessions/history", {})).toContainEqual(["watching", 403]);
  const read = await status("pane/conversation", { pane_id: paneId });
  expect(read).toEqual([["owner", 200], ["driving", 200], ["watching", 200], ["unpaired", 401]]);
  expect(await status("pane/conversation/search", { pane_id: paneId, q })).toEqual(read);
}
