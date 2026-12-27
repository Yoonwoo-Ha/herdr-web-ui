import { expect, it } from "bun:test";
import { act, createElement, useRef, useState } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { openPage } from "./page.fixture.ts";
import { getTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { useRosterEvents, useRosterLoader } from "./useMachineRoster.ts";

const local = (state: Machine["state"]): Machine => ({
  id: "local", name: "Desk", kind: "local", enabled: true, state, error: null, snapshot: null,
});
const noop = () => {};
const offline = () => Response.json({ machines: [local("disconnected")] });
const online = () => Response.json({ machines: [local("connected")] });

it("keeps a newer page roster when a notice-triggered online-state read answers late", async () => {
  const page = openPage();
  const previous = getTransport();
  const listeners = new Set<(message: ServerMessage) => void>();
  const socket = {
    machineEventsAvailable: true, machineEventsNotify: true, outputStopped: false, connect: noop, setMachineEvents: noop,
    on(listener: (message: ServerMessage) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onDisconnect: () => noop,
  };
  const machineSessions = { get: () => ({ socket }), closeAll: noop } as unknown as MachineSessionRegistry;
  let shown: Machine[] = [];
  let load = async () => {};
  let nextRead: () => Response | Promise<Response> = online;
  const requested = Promise.withResolvers<void>();
  const old = Promise.withResolvers<Response>();
  setTransport({ ...previous, fetch: async (input) => String(input).startsWith("/api/machines") ? nextRead() : Response.json({}) });
  function Probe() {
    const [machines, setMachines] = useState<Machine[]>([]);
    const machinesRef = useRef(machines); machinesRef.current = machines;
    shown = machines;
    const loader = useRosterLoader({
      locked: false, healthFailing: false, lockedRef: useRef(false), refetchTimer: useRef<number | null>(null),
      loadHealth: idle, rosterIn: noop, setMachines, setMachineRosterLoaded: noop, setError: noop, setCarrierLost: noop, setLocked: noop,
    });
    load = loader.load;
    useRosterEvents({
      ...loader, locked: false, machineSessions, onPaneMoved: noop, onRosterOpened: noop, receivePreferencesRef: { current: noop }, onRoster: noop, onPcRoster: noop,
      setMachines, rosterIn: noop, setMachineRosterLoaded: noop, machinesRef, setRemovedNotices: noop,
      onPaneStatus: noop, onPaneExited: noop, onTerminalsLost: noop, followFocusRef: { current: false },
      selectionRef: { current: { machineId: "local", paneId: null, generation: 0 } },
      splitShownRef: { current: false }, splitRef: { current: null }, pendingLink: { current: null },
      selectionHint: { current: null }, setSelectedPaneId: noop, setNotificationViewTarget: noop,
      setTerminalPeek: noop, setAutoSelected: noop, preferencesResubscribedRef: { current: noop },
      preferencesDisconnectedRef: { current: noop }, preferencesClosedRef: { current: noop },
      dropIn: noop, chime: noop, setPairedNotices: noop,
      getTakeNotificationTargetRef: () => ({ current: noop }),
    });
    return null;
  }
  try {
    await page.render(createElement(Probe));
    nextRead = () => { requested.resolve(); return old.promise; };
    await act(async () => {
      for (const listener of listeners) listener({ type: "machines-changed", revision: 1 });
      await requested.promise;
    });
    nextRead = online;
    await act(async () => { await load(); });
    expect(shown[0]?.state).toBe("connected");
    await act(async () => { old.resolve(offline()); await old.promise; });
    expect(shown[0]?.state).toBe("connected");
  } finally {
    await page.close();
    setTransport(previous);
  }
});

const idle = async () => {};
