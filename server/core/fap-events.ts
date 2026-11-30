import type { ClientMessage } from "../../shared/protocol.ts";
import { deviceFapEvents } from "../agent-tools/launch.ts";
import { type Client, connectionOf, send } from "./connections.ts";

/**
 * FAP's events on a device's WebSocket (FAP design 2.4, stage 4): one stream per connection, of every session's facts,
 * as long as the connection is open. The device is the person: it sees every pane already, and the facts carry no text.
 */
export function createFapEvents() {
  const streams = new Map<Client, AbortController>();
  const open = (client: Client): boolean => !connectionOf(client).closing && client.readyState === WebSocket.OPEN;
  const stop = (client: Client): void => { streams.get(client)?.abort(); streams.delete(client); };
  return {
    frames: {
      "fap-events"(client: Client, message: Extract<ClientMessage, { type: "fap-events" }>): void {
        const after = message.after;
        if (typeof message.enabled !== "boolean" || (after !== undefined && (typeof after !== "object" || after === null || typeof after.epoch !== "string" || !Number.isSafeInteger(after.seq)))) {
          send(client, { type: "error", code: "invalid_fap_events", message: "enabled must be a boolean, and after {epoch: string, seq: integer}" });
          return;
        }
        stop(client);
        if (!message.enabled) return;
        const controller = new AbortController();
        streams.set(client, controller);
        void deviceFapEvents(client.data.deviceId ?? "window", after, () => open(client), (line) => { if (open(client)) send(client, { type: "fap", line: line as Record<string, unknown> }); }, controller.signal)
          .finally(() => { if (streams.get(client) === controller) streams.delete(client); });
      },
    },
    drop: stop,
  };
}
