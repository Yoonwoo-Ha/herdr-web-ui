/** A new tab whose row did not come by itself: which PC is asked for its roster, when, and how often (#6607). */
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act, createElement, useRef } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { installOtherPcs, OtherPcs, otherPcId, type OtherPcTransport } from "./relay/otherPcs.ts";
import { pagePcDeps } from "./relay/pagePcDeps.ts";
import { getTransport, setTransport, type EventSourceLike, type WebSocketLike } from "../../../../next/bridge/lib/transport.ts";
import { useMachinesRef, useRosterEvents, useRosterLoader, useRosterState } from "./useMachineRoster.ts";

const noop = () => {};
const loadHealth = async () => {};
const before = getTransport();
const desk = otherPcId("desk");

const roster = (...ids: string[]): Machine[] => {
  const panes = ids.map((id): HerdrPane => ({ workspace_id: "w", pane_id: id, tab_id: `t-${id}`, terminal_id: `term-${id}`, revision: 1, focused: false, agent_status: "idle" }));
  return [{ id: "local", name: "PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: { protocol: 22, version: "test", layouts: [], agents: [], panes,
    workspaces: [{ workspace_id: "w", number: 1, label: "Test", active_tab_id: "t-p1", tab_count: ids.length, pane_count: ids.length, focused: true, agent_status: "idle" }],
    tabs: panes.map((pane, i) => ({ tab_id: pane.tab_id, workspace_id: "w", label: "", number: i + 1, pane_count: 1, focused: false, agent_status: "idle" })) } }];
};

/** One PC as this page reaches it: its event stream, its roster and how often that was read. */
function pc() {
  const source: EventSourceLike & { readyState: number } = { readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener: noop, close: noop };
  const self = {
    source, reads: 0, now: roster("p1"),
    fetch: async (input: RequestInfo | URL): Promise<Response> => {
      if (!/^\/api\/machines(\?|$)/.test(input instanceof Request ? input.url : input.toString())) return Response.json({});
      self.reads += 1;
      return Response.json({ machines: self.now });
    },
    opens: () => act(async () => { source.readyState = 1; source.onopen?.(new Event("open")); }),
    refuses: () => act(async () => { source.readyState = 2; source.onerror?.(new Event("error")); }),
    pushes: () => act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines: self.now }) })); }),
  };
  return self;
}

describe("a tab made on a PC", () => {
  let page: Page;
  let here: ReturnType<typeof pc>, there: ReturnType<typeof pc>;
  let afterTabCreate: ReturnType<typeof useRosterLoader>["afterTabCreate"];
  let machinesRef: ReturnType<typeof useMachinesRef>["machinesRef"];
  const shows = (machineId: string, paneId: string): boolean => machinesRef.current.find((machine) => machine.id === machineId)?.snapshot?.panes.some((pane) => pane.pane_id === paneId) === true;
  const created = (machineId: string, paneId: string) => act(async () => afterTabCreate(() => !shows(machineId, paneId), machineId));
  const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

  function Probe() {
    const { machines, store, setMachines } = useRosterState();
    ({ machinesRef } = useMachinesRef({ machines, store }));
    const lockedRef = useRef<boolean | null>(false);
    const loader = useRosterLoader({ locked: false, healthFailing: false, lockedRef, refetchTimer: useRef<number | null>(null), loadHealth, rosterIn: noop, setMachines,
      setMachineRosterLoaded: noop, setLocked: noop, setError: noop, setCarrierLost: noop });
    ({ afterTabCreate } = loader);
    const ref = <T,>(current: T) => ({ current });
    const socket = { machineEventsAvailable: false, machineEventsNotify: false, outputStopped: false, connect: noop, setMachineEvents: noop, on: () => noop, onDisconnect: () => noop };
    const sessions = useRef({ get: () => ({ socket }), closeAll: noop } as unknown as MachineSessionRegistry);
    useRosterEvents({
      ...loader, locked: false, machineSessions: sessions.current, onPaneMoved: noop, onRosterOpened: noop, receivePreferencesRef: ref(noop), onRoster: noop, onPcRoster: noop,
      setMachines, rosterIn: noop, setMachineRosterLoaded: noop, machinesRef, setRemovedNotices: noop, onPaneStatus: noop, onPaneExited: noop, onTerminalsLost: noop,
      followFocusRef: ref(false), selectionRef: ref({ machineId: "local", paneId: null, generation: 0 }), splitShownRef: ref(false), splitRef: ref(null), pendingLink: ref(null),
      selectionHint: ref(null), setSelectedPaneId: noop, setNotificationViewTarget: noop, setTerminalPeek: noop, setAutoSelected: noop, preferencesResubscribedRef: ref(noop),
      preferencesDisconnectedRef: ref(noop), preferencesClosedRef: ref(noop), dropIn: noop, chime: noop, setPairedNotices: noop, getTakeNotificationTargetRef: () => ref(noop),
    });
    return null;
  }

  beforeEach(async () => {
    page = openPage();
    jest.useFakeTimers();
    here = pc(); there = pc();
    const silent = { readyState: 0, bufferedAmount: 0, binaryType: "arraybuffer", send: noop, close: noop, addEventListener: noop, removeEventListener: noop } as unknown as WebSocketLike;
    setTransport({ ...before, openSocket: () => silent, openEventSource: () => here.source, fetch: here.fetch });
    const pcs = new OtherPcs({ ...pagePcDeps(), storage: null,
      open: async () => ({ route: "relay", close: noop, openSocket: () => silent, openEventSource: () => there.source, fetch: there.fetch }) as unknown as OtherPcTransport });
    pcs.setCandidates([{ server_id: "desk", name: "Desk", relay: "https://relay.example" }]);
    installOtherPcs(pcs);
    await page.render(createElement(Probe));
    await act(async () => { pcs.setFolded(desk, false); });
    // the socket brings no events: after its settle time that PC's stream carries them
    await pass(5_000);
    await here.opens();
    await here.pushes();
    here.reads = there.reads = 0;
  });
  afterEach(async () => {
    installOtherPcs(null);
    await page.close();
    jest.useRealTimers();
    setTransport(before);
  });

  it("on another PC of the account asks that PC for the row its push did not bring, never this one", async () => {
    await there.opens();
    await there.pushes();
    expect([shows(desk, "p1"), shows(desk, "p2")]).toEqual([true, false]);
    there.now = roster("p1", "p2");
    await created(desk, "p2");
    await pass(499);
    expect([here.reads, there.reads]).toEqual([0, 0]);
    await pass(1);
    expect([here.reads, there.reads, shows(desk, "p2")]).toEqual([0, 1, true]);
  });

  it("on another PC asks nobody once that PC's push brought the row", async () => {
    await there.opens();
    await there.pushes();
    there.now = roster("p1", "p2");
    await created(desk, "p2");
    await pass(100);
    await there.pushes();
    await pass(900);
    expect([here.reads, there.reads, shows(desk, "p2")]).toEqual([0, 0, true]);
  });

  it("on another PC whose roster is only read now and then is read there at once, not at the next turn", async () => {
    await there.refuses();
    await pass(1);
    expect(shows(desk, "p1")).toBe(true);
    here.reads = there.reads = 0;
    there.now = roster("p1", "p2");
    await created(desk, "p2");
    expect([here.reads, there.reads, shows(desk, "p2")]).toEqual([0, 1, true]);
  });

  it("gives each of two tabs made in a row the time its push takes", async () => {
    await created("local", "p2");
    await pass(490);
    await created("local", "p3");
    here.now = roster("p1", "p2");
    await here.pushes();
    await pass(300);
    here.now = roster("p1", "p2", "p3");
    await here.pushes();
    await pass(2_000);
    expect(here.reads).toBe(0);
    await created("local", "p4");
    await pass(490);
    await created("local", "p5");
    await pass(10);
    expect(here.reads).toBe(1);
    await pass(489);
    expect(here.reads).toBe(1);
    await pass(1);
    expect(here.reads).toBe(2);
  });
});
