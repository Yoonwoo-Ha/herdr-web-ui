import { expect, it } from "bun:test";
import type { ServerMessage } from "../../shared/protocol.ts";
import { keepMachineEvents, type MachineEventSocket } from "./machineEventStream.ts";

it("hands the fallback the roster read the PC named when it ended the socket's events, and none when it named nothing", () => {
  const listeners = new Set<(message: ServerMessage) => void>();
  const socket: MachineEventSocket = {
    machineEventsAvailable: true, outputStopped: false, connect: () => {}, setMachineEvents: () => {},
    on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onDisconnect: () => () => {},
  };
  const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
  const fallbacks: (string | undefined)[] = [];
  const noop = (): void => {};
  for (const ended of [{ type: "machine-events-ended", use: "poll" }, { type: "machine-events-ended", use: "sse" }, { type: "machine-events-ended" }] as ServerMessage[]) {
    const stop = keepMachineEvents(socket, { opened: noop, lost: noop, closed: noop, message: noop, previous: () => undefined, unreadable: noop },
      (_handlers, use) => { fallbacks.push(use); return noop; });
    tell(ended);
    stop();
  }
  expect(fallbacks).toEqual(["poll", "sse", undefined]);
});
