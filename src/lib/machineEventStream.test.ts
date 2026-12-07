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

it("stays on the roster reads a PC named across its socket's reconnects: no new subscription to overflow, no loss told", () => {
  const listeners = new Set<(message: ServerMessage) => void>();
  const disconnects = new Set<() => void>();
  let available: boolean | null = true;
  const subscriptions: boolean[] = [];
  const socket: MachineEventSocket = {
    get machineEventsAvailable() { return available; }, outputStopped: false, connect: () => {},
    setMachineEvents: (enabled) => { subscriptions.push(enabled); },
    on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onDisconnect: (listener) => { disconnects.add(listener); return () => { disconnects.delete(listener); }; },
  };
  const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
  const said: string[] = [];
  const fallbacks: (string | undefined)[] = [];
  let stops = 0;
  const noop = (): void => {};
  const stop = keepMachineEvents(socket, { opened: () => said.push("opened"), lost: () => said.push("lost"), closed: noop, message: noop, previous: () => undefined, unreadable: noop },
    (_handlers, use) => { fallbacks.push(use); return () => { stops += 1; }; });
  expect(subscriptions).toEqual([true]);
  tell({ type: "machine-events-ended", use: "poll" } as ServerMessage);
  expect({ said, fallbacks, subscriptions }).toEqual({ said: ["opened", "lost"], fallbacks: ["poll"], subscriptions: [true] });
  // the socket drops and comes back, as a slow carrier's does: the reads stay, and the roster is not pushed again to overflow it
  available = null;
  for (const disconnect of [...disconnects]) disconnect();
  available = true;
  tell({ type: "features", features: ["machine-events"] } as unknown as ServerMessage);
  expect({ said, fallbacks, subscriptions, stops }).toEqual({ said: ["opened", "lost"], fallbacks: ["poll"], subscriptions: [true], stops: 0 });
  stop();
  expect(stops).toBe(1);
});

it("subscribes again after a reconnect when the PC named the stream, or nothing (a PC from before the roster read was named)", () => {
  for (const ended of [{ type: "machine-events-ended", use: "sse" }, { type: "machine-events-ended" }] as ServerMessage[]) {
    const listeners = new Set<(message: ServerMessage) => void>();
    const disconnects = new Set<() => void>();
    let available: boolean | null = true;
    const subscriptions: boolean[] = [];
    let stops = 0;
    const noop = (): void => {};
    const socket: MachineEventSocket = {
      get machineEventsAvailable() { return available; }, outputStopped: false, connect: noop,
      setMachineEvents: (enabled) => { subscriptions.push(enabled); },
      on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      onDisconnect: (listener) => { disconnects.add(listener); return () => { disconnects.delete(listener); }; },
    };
    const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
    const stop = keepMachineEvents(socket, { opened: noop, lost: noop, closed: noop, message: noop, previous: () => undefined, unreadable: noop },
      () => () => { stops += 1; });
    tell(ended);
    available = null;
    for (const disconnect of [...disconnects]) disconnect();
    available = true;
    tell({ type: "features", features: ["machine-events"] } as unknown as ServerMessage);
    // the socket carries the events again, in place of the fallback the end had opened
    expect({ subscriptions, stops }).toEqual({ subscriptions: [true, true], stops: 1 });
    stop();
  }
});
