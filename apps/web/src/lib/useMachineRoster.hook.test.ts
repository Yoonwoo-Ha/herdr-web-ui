import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement, useCallback, useRef, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MACHINE_ACTIONS_QUERY, type Machine, type MachineEvent, type PendingKey } from "../../../../packages/protocol/machines.ts";
import { signPairProof } from "../../../../packages/protocol/pair-fingerprint.ts";
import { memberRow, pairingPc, phone } from "../../../host/account/pairing.test-helpers.ts";
import { bounded } from "../../../host/relay/test-helpers.ts";
import { PendingKeys } from "../components/PendingKeys.tsx";
import { declinePendingKey } from "./api.ts";
import { browserPanels } from "./browserPanels.ts";
import { observePaneSessions, paneSessionEvents } from "./liveSessions.ts";
import type { MachineEventSocket } from "./machineEventStream.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { openPage, type Page } from "./page.fixture.ts";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { SettingsProvider } from "./settings.ts";
import { CarrierDownError, getTransport, setTransport, type EventSourceLike } from "./transport.ts";
import { recentDirectories } from "./recent-directories.ts";
import { sameData, useRecentFolderMemory, useRosterEvents, useRosterLoader } from "./useMachineRoster.ts";
import { expandMachineEvent, UNASKED_ROSTER_WIRE, wireMachineEvent } from "../../../../packages/protocol/compact-agents.ts";
import { HerdrSocket } from "./ws.ts";

const ROSTER_READ = `/api/machines?compact_agents=1&${MACHINE_ACTIONS_QUERY}`;
const FULL_READ = `/api/machines?${MACHINE_ACTIONS_QUERY}`;

const local = (state: Machine["state"] = "connected"): Machine => ({ id: "local", name: "This PC", kind: "local", enabled: true, state, error: null, snapshot: null });
const noop = () => {};
let said: string | null = null;
let saids: (string | null)[] = [];
let errorShown: string | null = null;
let carrierLost: number | null = null;
let pendingShown: readonly PendingKey[] = [];
let shown: Machine[] = [];
let machineCommits = 0;
let paneStatusCalls = 0;
describe("roster and health polling beside the event stream", () => {
  const transport = getTransport();
  let page: Page;
  let source: EventSourceLike & { readyState: number };
  let locked: boolean;
  let visibility: DocumentVisibilityState;
  let now: number;
  let next: number;
  let timers: Map<number, { at: number; every: number; run(): void }>;
  let reads: string[];
  let socketEvents: boolean | null;
  let socketListeners: Set<(message: ServerMessage) => void>;
  let disconnectListeners: Set<() => void>;
  const socket = {
    get machineEventsAvailable() { return socketEvents; }, machineEventsNotify: false, outputStopped: false, connect: noop, setMachineEvents: noop,
    on(listener: (message: ServerMessage) => void) { socketListeners.add(listener); return () => { socketListeners.delete(listener); }; },
    onDisconnect(listener: () => void) { disconnectListeners.add(listener); return () => { disconnectListeners.delete(listener); }; },
  };
  let eventSocket: MachineEventSocket;
  let afterTabCreate: ReturnType<typeof useRosterLoader>["afterTabCreate"];
  let pendingChanged: (pending: readonly PendingKey[]) => void;
  const machineSessions = { get: () => ({ socket: eventSocket }), closeAll: noop } as unknown as MachineSessionRegistry;
  let healthUp: boolean;
  let readState: Machine["state"];
  let carrierUp: boolean;
  function Probe() {
    const lockedRef = useRef(locked); lockedRef.current = locked;
    const refetchTimer = useRef<number | null>(null);
    const [healthFailing, setHealthFailing] = useState(false);
    const loadHealth = useCallback(async () => {
      await getTransport().fetch("/api/health?scope=bridge");
      setHealthFailing(!(await getTransport().fetch("/api/health")).ok);
    }, []);
    const [machines, rawSetMachines] = useState<Machine[]>([]);
    const setMachines = useCallback((value: Parameters<typeof rawSetMachines>[0]) => {
      machineCommits += 1;
      rawSetMachines(value);
    }, []);
    const machinesRef = useRef(machines); machinesRef.current = machines; shown = machines;
    const loader = useRosterLoader({ locked, healthFailing, lockedRef, refetchTimer, loadHealth, rosterIn: noop, setMachines, setMachineRosterLoaded: noop, setLocked: noop,
      setError: (value) => { errorShown = typeof value === "function" ? value(errorShown) : value; },
      setCarrierLost: (value) => { carrierLost = typeof value === "function" ? value(carrierLost) : value; } });
    afterTabCreate = loader.afterTabCreate;
    said = loader.rosterConnection; saids.push(said);
    useRosterEvents({
      ...loader, locked, machineSessions, onPaneMoved: noop, receivePreferencesRef: { current: noop }, onRoster: noop,
      setMachines, rosterIn: noop, setMachineRosterLoaded: noop, machinesRef, setRemovedNotices: noop,
      onPaneStatus: () => { paneStatusCalls += 1; }, onPaneExited: noop, onTerminalsLost: noop, followFocusRef: { current: false },
      selectionRef: { current: { machineId: "local", paneId: null, generation: 0 } },
      splitShownRef: { current: false }, splitRef: { current: null }, pendingLink: { current: null },
      selectionHint: { current: null }, setSelectedPaneId: noop, setNotificationViewTarget: noop,
      setTerminalPeek: noop, setAutoSelected: noop, preferencesResubscribedRef: { current: noop },
      preferencesDisconnectedRef: { current: noop }, preferencesClosedRef: { current: noop },
      dropIn: noop, chime: noop, setPairedNotices: noop, setRelayPairings: noop, setRemotePairings: noop, getTakeNotificationTargetRef: () => ({ current: noop }),
      setPendingKeys: (pending) => { pendingShown = pending; pendingChanged(pending); },
    });
    return null;
  }
  beforeEach(async () => {
    page = openPage();
    locked = false; visibility = "visible"; now = 0; next = 1; timers = new Map(); reads = [];
    socketEvents = false; socketListeners = new Set(); disconnectListeners = new Set(); healthUp = true; readState = "connected"; carrierUp = true; errorShown = null; carrierLost = null; saids = [];
    eventSocket = socket; pendingShown = []; pendingChanged = noop; machineCommits = 0; paneStatusCalls = 0;
    Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
    Object.defineProperties(page.window, {
      setInterval: { configurable: true, value: (run: () => void, every: number) => { const id = next++; timers.set(id, { at: now + every, every, run }); return id; } },
      clearInterval: { configurable: true, value: (id: number) => { timers.delete(id); } },
      setTimeout: { configurable: true, value: (run: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, every: 0, run }); return id; } },
      clearTimeout: { configurable: true, value: (id: number) => { timers.delete(id); } },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => visibility });
    source = { readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener: noop, close: noop };
    setTransport({ ...transport, openEventSource: () => source, async fetch(input) {
      const path = String(input); reads.push(path);
      if (!carrierUp && path.startsWith("/api/machines")) throw new CarrierDownError();
      if (path === ROSTER_READ || path === FULL_READ) return Response.json({ machines: [local(readState)] });
      return path === "/api/health" && !healthUp ? Response.json({ error: { code: "down" } }, { status: 500 }) : Response.json({ ok: true });
    } });
    await page.render(createElement(Probe));
    reads.length = 0;
  });
  afterEach(async () => {
    try { await page.close(); } finally {
      // The simulated PC is gone, including any session changes still waiting for its next roster.
      observePaneSessions([{ id: "local", snapshot: { panes: [] } }], paneSessionEvents());
      setTransport(transport);
    }
  });
  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      if (due[1].every === 0) timers.delete(due[0]);
      else due[1].at += due[1].every;
      await act(async () => { due[1].run(); });
    }
    now = end;
  }
  async function stream(update: "opened" | "lost" | "closed" | Machine[]) {
    await act(async () => {
      if (Array.isArray(update)) source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines: update }) }));
      else if (update === "opened") { source.readyState = 1; source.onopen?.(new Event("open")); }
      else { source.readyState = update === "lost" ? 0 : 2; source.onerror?.(new Event("error")); }
    });
  }
  async function onSocket(message: ServerMessage | "disconnect") {
    await act(async () => {
      if (message === "disconnect") for (const listener of [...disconnectListeners]) listener();
      else for (const listener of [...socketListeners]) listener(message);
    });
  }
  async function healthyStream() { await stream("opened"); await stream([local()]); }
  const counts = () => [ROSTER_READ, "/api/health", "/api/health?scope=bridge"].map((path) => reads.filter((read) => read === path).length);

  it("reads a new tab immediately without a stream, and only if still missing after a push had time to arrive", async () => {
    await act(async () => afterTabCreate(() => true));
    expect(counts()[0]).toBe(1);
    await healthyStream();
    const before = counts()[0]!;
    let missing = true;
    afterTabCreate(() => missing);
    await advance(100);
    missing = false;
    await advance(400);
    expect(counts()[0]).toBe(before);
    afterTabCreate(() => true);
    afterTabCreate(() => false);
    await advance(499);
    expect(counts()[0]).toBe(before);
    await advance(1);
    expect(counts()[0]).toBe(before + 1);
  });

  describe("a resume reconnect of the relay carrier", () => {
    const rosterReads = () => reads.filter((read) => read === ROSTER_READ).length;
    async function dropCarrier() {
      await healthyStream();
      saids = [];
      carrierUp = false;
      const before = rosterReads();
      await stream("lost");
      // the read the loss starts fails on the carrier
      expect(rosterReads()).toBe(before + 1);
    }
    async function carrierBack(name: string) {
      carrierUp = true;
      readState = "connected";
      const before = rosterReads();
      await stream("opened");
      // the read that failed is read again as soon as the carrier is back, not at the next poll
      expect(rosterReads()).toBe(before + 1);
      expect(shown.map((machine) => machine.name)).toEqual([name]);
      await stream([local()]);
    }

    it("names nothing when it is over within a second: no card, no Reconnecting, no Connected", async () => {
      await dropCarrier();
      await advance(999);
      await carrierBack("This PC");
      await advance(5_000);
      expect(errorShown).toBeNull();
      expect(saids.filter((value) => value !== null)).toEqual([]);
    });

    it("says only Reconnecting from its first second to its tenth, keeping the last roster shown", async () => {
      await dropCarrier();
      await advance(999);
      expect(said).toBeNull();
      await advance(1);
      expect(said).toBe("reconnecting");
      await advance(2_000);
      expect(said).toBe("reconnecting");
      expect(errorShown).toBeNull();
      expect(shown.map((machine) => machine.name)).toEqual(["This PC"]);
      await carrierBack("This PC");
      expect(said).toBe("connected");
      await advance(15_000);
      expect(errorShown).toBeNull();
    });

    it("clears the row's word on a roster pushed over the carrier, though no read has got through yet", async () => {
      await dropCarrier();
      await advance(10_000);
      expect(carrierLost).not.toBeNull();
      // on a busy PC every read is overtaken by the PC's own news (RosterLedger), and this read still fails: the
      // roster that came over the carrier is proof enough it is back
      await stream("opened");
      expect(carrierLost).not.toBeNull();
      await stream([local()]);
      expect(carrierLost).toBeNull();
      await advance(15_000);
      expect(carrierLost).toBeNull();
    });

    it("tells the PC's row, not the list, once it has failed for ten seconds, and clears it when the carrier is back", async () => {
      await dropCarrier();
      await advance(9_999);
      expect(carrierLost).toBeNull();
      await advance(1);
      expect(carrierLost).not.toBeNull();
      expect(errorShown).toBeNull();
      await carrierBack("This PC");
      expect([carrierLost, errorShown]).toEqual([null, null]);
    });

    it("still shows another failure's message at once", async () => {
      setTransport({ ...transport, openEventSource: () => source, async fetch(input) {
        if (String(input).startsWith("/api/machines")) throw new TypeError("Load failed");
        return Response.json({ ok: true });
      } });
      await advance(5_000);
      expect(errorShown).toBe("Load failed");
    });
  });

  it("keeps the socket's roster and shows no card when a PC from before account roster reads refuses the read as local_only", async () => {
    let refused = false;
    setTransport({ ...transport, openEventSource: () => source, async fetch(input) {
      const path = String(input); reads.push(path);
      if (path.startsWith("/api/machines") && !refused) throw new TypeError("Load failed");
      if (path.startsWith("/api/machines")) return Response.json({ error: { code: "local_only", message: "An account-joined device cannot do this from afar" } }, { status: 403 });
      return Response.json({ ok: true });
    } });
    await advance(5_000);
    expect(errorShown).toBe("Load failed");
    refused = true;
    await stream("opened");
    await stream([{ ...local(), name: "Pushed" }]);
    const before = reads.filter((read) => read.startsWith("/api/machines")).length;
    await advance(35_000);
    expect(reads.filter((read) => read.startsWith("/api/machines")).length).toBeGreaterThan(before);
    expect(errorShown).toBeNull();
    expect(shown.map((machine) => machine.name)).toEqual(["Pushed"]);
  });

  it("T71: keeps the PC's list of keys waiting for its screen as each change comes", async () => {
    await healthyStream();
    const key: PendingKey = { id: "p1", label: "Pixel 9", fingerprint: "AB12-CD34", via: "relay", redeemed_at: "2026-11-20T04:00:00.000Z", slots: { used: 1, of: 5 } };
    await act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "pending-redemptions", pending: [key] }) })); });
    expect(pendingShown).toEqual([key]);
    await act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "pending-redemptions", pending: [] }) })); });
    expect(pendingShown).toEqual([]);
  });

  it.each(["SSE", "WebSocket"])("T71: a real %s subscription replaces the list with the keys already waiting on the PC", async (carrier) => {
    const made = await pairingPc({ rows: [(await memberRow("acct_1")).row], server: { accountOpensAll: true } });
    const base = `http://127.0.0.1:${made.app.port}`;
    const ws = new HerdrSocket(`ws://127.0.0.1:${made.app.port}/ws`);
    const abort = new AbortController();
    const waiting = Promise.withResolvers<readonly PendingKey[]>();
    try {
      const { pendingRedemptions: pending, relay, core } = made.app.context.services;
      const serverId = relay.currentIdentity()?.server_id;
      if (!pending || !serverId || !core.machines) throw new Error("The PC has no pending-key store, relay identity, or roster");
      core.machines.list = () => [local()];
      const device = await phone();
      const { challenge } = pending.name(await made.offerCode(), "Waiting phone", device.spki, "relay");
      const key = await pending.prove(challenge, await signPairProof(serverId, challenge, device.spki, device.keys.privateKey));
      if (!key) throw new Error("Could not seed a proved key on the PC");

      await page.render(null);
      pendingShown = [{ ...pending.view()[0]!, id: "stale", label: "Old phone" }];
      pendingChanged = waiting.resolve;
      if (carrier === "WebSocket") eventSocket = ws;
      const fixtureTransport = getTransport();
      setTransport({ ...fixtureTransport,
        fetch: (input, init) => String(input) !== "/api/devices/pending/decline" ? fixtureTransport.fetch(input, init) : fetch(new URL(String(input), base), {
          ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), origin: base },
        }),
        openEventSource: (url) => {
          if (carrier !== "SSE") {
            waiting.reject(new Error("WebSocket unexpectedly fell back to SSE"));
            return source;
          }
          const stream: EventSourceLike = { readyState: 1, onopen: null, onmessage: null, onerror: null, addEventListener: noop, close: () => abort.abort() };
          void (async () => {
            const response = await fetch(new URL(url, base), { signal: abort.signal });
            if (!response.ok || !response.body) throw new Error(`SSE returned ${response.status}`);
            stream.onopen?.(new Event("open"));
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            let buffer = "";
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                buffer += value;
                for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
                  const block = buffer.slice(0, end);
                  buffer = buffer.slice(end + 2);
                  if (block.startsWith("data: ")) stream.onmessage?.(new MessageEvent("message", { data: block.slice(6) }));
                }
              }
            } finally { reader.releaseLock(); }
          })().catch((error: unknown) => { if (!abort.signal.aborted) waiting.reject(error); });
          return stream;
        },
      });
      await page.render(createElement(Probe));
      await act(async () => { await bounded(waiting.promise, 2_000); });
      expect(pendingShown).toEqual(pending.view());
      const markup = renderToStaticMarkup(createElement(SettingsProvider, null, createElement(PendingKeys, { pending: pendingShown, onDecline: noop })));
      expect(markup).toContain(key.fingerprint);
      expect(markup).toContain(">Decline</button>");
      expect(markup).not.toContain("Old phone");

      const changed = Promise.withResolvers<readonly PendingKey[]>();
      pendingChanged = changed.resolve;
      await act(async () => {
        expect(await declinePendingKey(key.id)).toEqual([]);
        expect(await bounded(changed.promise, 2_000)).toEqual([]);
      });
    } finally {
      await page.render(null);
      ws.close();
      abort.abort();
      await made.close();
    }
  });

  it("reads the roster in full, once, after a pushed compact snapshot that cannot be read", async () => {
    await stream("opened");
    const unreadable = { ...local(), snapshot: { version: "test", protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [], agent_refs: [{ pane_id: "gone" }] } };
    await act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines: [unreadable] }) })); });
    await act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines: [unreadable] }) })); });
    expect(reads).not.toContain(FULL_READ);
    await advance(500);
    expect(reads.filter((read) => read === FULL_READ)).toHaveLength(1);
  });

  it("shows the full read's snapshot for a PC whose compact ones cannot be read, while such events come every 100 ms for 5 s", async () => {
    const remote = (version: string): Machine => ({ id: "remote", name: "Away", kind: "ssh", enabled: true, state: "connected", error: null,
      snapshot: { version, protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [], agents: [] } });
    const fullReads: { promise: Promise<void>; resolve: () => void }[] = [];
    setTransport({ ...transport, openEventSource: () => source, async fetch(input) {
      const path = String(input); reads.push(path);
      if (path === FULL_READ) {
        const answer = Promise.withResolvers<void>();
        fullReads.push(answer);
        await answer.promise;
        return Response.json({ machines: [local(), remote("full read")] });
      }
      if (path === ROSTER_READ) return Response.json({ machines: [local(), remote("polled")] });
      return Response.json({ ok: true });
    } });
    await stream("opened");
    await stream([local(), remote("pushed")]);
    const remoteShown = () => shown.find((machine) => machine.id === "remote")?.snapshot?.version;
    expect(remoteShown()).toBe("pushed");
    const unreadable = { ...remote("pushed"), snapshot: { version: "unreadable", protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [], agent_refs: [{ pane_id: "gone" }] } };
    for (let at = 0; at < 5_000; at += 100) {
      const out = fullReads.splice(0);
      await act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines: [local(), unreadable] }) })); });
      await act(async () => { for (const read of out) read.resolve(); });
      await advance(100);
    }
    expect(reads).not.toContain(ROSTER_READ);
    expect(reads.filter((read) => read === FULL_READ).length).toBeGreaterThan(0);
    expect(remoteShown()).toBe("full read");
  });

  function recoveryFixture() {
    const remote = (version: string, status: "idle" | "working" = "idle") => ({ id: "remote", name: "Away", kind: "ssh", enabled: true, state: "connected", error: null,
      snapshot: { version, protocol: 22, workspaces: [], tabs: [], layouts: [], agents: [],
        panes: [{ pane_id: "r1", terminal_id: "t1", workspace_id: "w", tab_id: "w:t", focused: false, revision: 1, agent_status: status }] } }) as Machine;
    const fullReads: { promise: Promise<void>; resolve: () => void }[] = [];
    const answer = { machine: remote("full read") };
    setTransport({ ...transport, openEventSource: () => source, async fetch(input) {
      const path = String(input); reads.push(path);
      if (path === FULL_READ) {
        const gate = Promise.withResolvers<void>();
        fullReads.push(gate);
        await gate.promise;
        return Response.json({ machines: [local(), answer.machine] });
      }
      return Response.json(path === ROSTER_READ ? { machines: [local(), remote("polled")] } : { ok: true });
    } });
    const unreadable = { ...remote("pushed"), snapshot: { version: "unreadable", protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [], agent_refs: [{ pane_id: "gone" }] } } as unknown as Machine;
    const shownRemote = () => shown.find((machine) => machine.id === "remote")?.snapshot;
    return { remote, fullReads, answer, unreadable, shownRemote };
  }

  it("keeps a newer readable roster for a PC over the full read that was out when it came", async () => {
    const { remote, fullReads, unreadable, shownRemote } = recoveryFixture();
    await stream("opened");
    await stream([local(), remote("pushed")]);
    await stream([local(), unreadable]);
    await advance(500);
    expect(fullReads).toHaveLength(1);
    await stream([local(), remote("newer")]);
    await stream([local(), unreadable]);
    expect(shownRemote()?.version).toBe("newer");
    await act(async () => { fullReads[0]!.resolve(); });
    expect(shownRemote()?.version).toBe("newer");
  });

  it("keeps a pane status that came while a PC's full read was out on top of that read, which ends the PC's recovery", async () => {
    const { remote, fullReads, unreadable, shownRemote } = recoveryFixture();
    await stream("opened");
    await stream([local(), remote("pushed")]);
    await stream([local(), unreadable]);
    await advance(500);
    expect(fullReads).toHaveLength(1);
    await act(async () => { source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machine-message", machine_id: "remote",
      message: { type: "pane-status", pane_id: "r1", agent_status: "working", finish_epoch: "e", finish_id: 1 } }) })); });
    expect(shownRemote()?.panes[0]?.agent_status).toBe("working");
    await act(async () => { fullReads[0]!.resolve(); });
    expect(shownRemote()?.version).toBe("full read");
    expect(shownRemote()?.panes[0]?.agent_status).toBe("working");
    await advance(5_000);
    expect(fullReads).toHaveLength(1);
  });

  it("shows a PC's first full read with the pane statuses that came while it was out on top, and the ones after it", async () => {
    const { remote, fullReads, answer, unreadable, shownRemote } = recoveryFixture();
    const status = (agent_status: string, finish_id: number) => act(async () => {
      source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machine-message", machine_id: "remote",
        message: { type: "pane-status", pane_id: "r1", agent_status, finish_epoch: "e", finish_id } }) }));
    });
    await stream("opened");
    await stream([local(), remote("pushed")]);
    await stream([local(), unreadable]);
    await advance(500);
    expect(fullReads).toHaveLength(1);
    await status("working", 1);
    await status("blocked", 2);
    answer.machine = remote("read 1");
    await act(async () => { fullReads[0]!.resolve(); });
    expect(shownRemote()?.version).toBe("read 1");
    expect(shownRemote()?.panes[0]?.agent_status).toBe("blocked");
    await status("idle", 3);
    await advance(5_000);
    expect(fullReads).toHaveLength(1);
    expect(shownRemote()?.panes[0]?.agent_status).toBe("idle");
  });

  it("reduces an idle minute from 36 GETs to 6 only after an open stream pushes a connected local PC", async () => {
    await advance(60_000);
    expect(counts()).toEqual([12, 12, 12]);
    reads.length = 0;
    await healthyStream();
    await advance(60_000);
    expect(counts()).toEqual([2, 2, 2]);
  });

  it("does not trust an open stream or a successful REST roster without a pushed local PC", async () => {
    await stream("opened");
    await advance(10_000);
    expect(counts()).toEqual([2, 2, 2]);
    await stream([{ ...local(), id: "remote", kind: "ssh" }]);
    await advance(5_000);
    expect(counts()).toEqual([3, 3, 3]);
  });

  it("does not postpone the half-open backstop when identical rosters keep arriving", async () => {
    await healthyStream();
    for (let i = 0; i < 6; i++) { await advance(5_000); await stream([local()]); }
    expect(counts()).toEqual([1, 1, 1]);
    await advance(30_000); // no more pushes: EventSource cannot detect a missing heartbeat
    expect(counts()).toEqual([2, 2, 2]);
  });

  it("reads the roster at once and every five seconds through the feed when the stream is closed, its own reads slowed to the backstop", async () => {
    await healthyStream();
    await advance(1_000);
    reads.length = 0;
    // the page's own read and the feed's first, at once; then the feed's every five seconds, which stand in for the
    // stream (one feed: rosterFeed.ts), and the page's read and health check every thirty
    await stream("closed");
    expect(counts()).toEqual([2, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([3, 1, 1]);
    await advance(25_000);
    expect(counts()).toEqual([9, 2, 2]);
    expect(said).toBeNull();
  });

  for (const failure of ["lost", "away", "missing"] as const) {
    it(`reads immediately and every five seconds when the stream is ${failure}`, async () => {
      await healthyStream();
      await advance(1_000);
      await stream(failure === "away" ? [local("disconnected")] : failure === "missing" ? [] : failure);
      expect(counts()).toEqual([1, 1, 1]);
      await advance(5_000);
      expect(counts()).toEqual([2, 2, 2]);
      await stream("opened");
      if (failure === "lost") {
        await advance(5_000);
        expect(counts()).toEqual([3, 3, 3]);
      }
      await stream([local()]);
      reads.length = 0;
      await advance(29_999);
      expect(counts()).toEqual([0, 0, 0]);
      await advance(1);
      expect(counts()).toEqual([1, 1, 1]);
    });
  }

  it("slows down the same way when the local terminal socket carries the events, and reads at once when it drops", async () => {
    socketEvents = true;
    await onSocket({ type: "features", features: ["machine-events"] } as ServerMessage);
    await onSocket({ type: "machine-event", event: { type: "machines", machines: [local()] } satisfies MachineEvent } as ServerMessage);
    await advance(60_000);
    expect(counts()).toEqual([2, 2, 2]);
    reads.length = 0;
    socketEvents = null;
    await onSocket("disconnect");
    expect(counts()).toEqual([1, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([2, 2, 2]);
  });

  it("reads every five seconds and never asks for the event stream when the PC ends the socket's events saying to poll", async () => {
    let streams = 0;
    setTransport({ ...getTransport(), openEventSource: () => { streams += 1; return source; } });
    socketEvents = true;
    await onSocket({ type: "features", features: ["machine-events"] } as ServerMessage);
    await onSocket({ type: "machine-event", event: { type: "machines", machines: [local()] } satisfies MachineEvent } as ServerMessage);
    reads.length = 0;
    await onSocket({ type: "machine-events-ended", use: "poll" } as ServerMessage);
    expect(counts()).toEqual([2, 1, 1]);
    // the feed's reads every five seconds, beside the page's own read and health check every thirty
    await advance(60_000);
    expect(counts()).toEqual([16, 3, 3]);
    expect(streams).toBe(0);
  });

  it("does not keep the slow backstop on SSE's roster once the terminal socket takes over", async () => {
    await healthyStream();
    await advance(1_000);
    socketEvents = true;
    await onSocket({ type: "features", features: ["machine-events"] } as ServerMessage);
    expect(counts()).toEqual([1, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([2, 2, 2]);
    await onSocket({ type: "machine-event", event: { type: "machines", machines: [local()] } satisfies MachineEvent } as ServerMessage);
    reads.length = 0;
    await advance(29_999);
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("watches health every five seconds after a failed read while the stream stays healthy, and slows again once it answers", async () => {
    await healthyStream();
    healthUp = false;
    await advance(30_000);
    expect(counts()).toEqual([1, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([2, 2, 2]);
    healthUp = true;
    await advance(5_000);
    expect(counts()).toEqual([3, 3, 3]);
    await advance(29_999);
    expect(counts()).toEqual([3, 3, 3]);
    await advance(1);
    expect(counts()).toEqual([4, 4, 4]);
  });

  it("returns to five seconds when a roster read shows this PC away under a silent open stream", async () => {
    await healthyStream();
    readState = "disconnected";
    await advance(30_000);
    expect(counts()).toEqual([1, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([2, 2, 2]);
    readState = "connected";
    await advance(30_000);
    expect(counts()).toEqual([8, 8, 8]);
  });

  it("says Reconnecting while the stream that feeds the roster is lost after it was had, and Connected when it is back", async () => {
    expect(said).toBeNull();
    await healthyStream();
    expect(said).toBeNull();
    await stream("lost");
    expect(said).toBeNull();
    await advance(1_000);
    expect(said).toBe("reconnecting");
    await stream([local()]);
    expect(said).toBe("reconnecting");
    await stream("opened");
    expect(said).toBe("connected");
  });

  it("has every paired PC's own browser panels read again when the stream opens anew: a change told while it was down is not lost", async () => {
    const told = spyOn(browserPanels, "changedOnPcs");
    try {
      await healthyStream();
      const before = told.mock.calls.length;
      await stream("lost");
      await stream("opened");
      expect(told.mock.calls.length).toBe(before + 1);
    } finally { told.mockRestore(); }
  });

  it("says nothing of a stream the PC turns away while its roster reads work in its place", async () => {
    await healthyStream();
    // refused for good (an account's device on a PC from before it named the roster read): the reads take over
    await stream("closed");
    await advance(15_000);
    expect(said).toBeNull();
  });

  it("says the same of the local terminal socket when it carries the roster's events", async () => {
    socketEvents = true;
    await onSocket({ type: "features", features: ["machine-events"] } as ServerMessage);
    expect(said).toBeNull();
    socketEvents = null;
    await onSocket("disconnect");
    await advance(1_000);
    expect(said).toBe("reconnecting");
    socketEvents = true;
    await onSocket({ type: "features", features: ["machine-events"] } as ServerMessage);
    expect(said).toBe("connected");
  });

  it("watches health immediately and every five seconds while locked, without reading the roster", async () => {
    await healthyStream();
    locked = true;
    await page.render(createElement(Probe));
    expect(counts()).toEqual([0, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([0, 2, 2]);
    locked = false;
    await page.render(createElement(Probe));
    await advance(5_000);
    expect(counts()).toEqual([1, 3, 3]);
    await healthyStream();
    reads.length = 0;
    await advance(30_000);
    expect(counts()).toEqual([1, 1, 1]);
  });

  it("reads nothing through the feed while hidden either, and reads at once when shown", async () => {
    await healthyStream();
    reads.length = 0;
    visibility = "hidden";
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    // the stream is refused while the page is hidden: the reads that stand in for it wait for the page too
    await stream("closed");
    await advance(60_000);
    expect(counts()).toEqual([0, 0, 0]);
    visibility = "visible";
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    // the page's own catch-up and the feed's first read
    expect(counts()).toEqual([2, 1, 1]);
  });

  it("polls nothing hidden, catches up once on return and removes its timer on unmount", async () => {
    await healthyStream();
    visibility = "hidden";
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    await advance(60_000);
    await stream("lost");
    await advance(5_000);
    expect(counts()).toEqual([0, 0, 0]);
    visibility = "visible";
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    expect(counts()).toEqual([1, 1, 1]);
    await advance(5_000);
    expect(counts()).toEqual([2, 2, 2]);
    await page.render(null);
    expect(timers.size).toBe(0);
    reads.length = 0;
    await advance(60_000);
    expect(reads).toEqual([]);
  });

  describe("pane-status burst coalescing", () => {
    const withPanes = (statuses: Record<string, "idle" | "working" | "done" | "blocked">): Machine => ({
      ...local(),
      snapshot: {
        version: "test",
        protocol: 22,
        finish_epoch: "e1",
        workspaces: [],
        tabs: [],
        layouts: [],
        agents: Object.entries(statuses).map(([pane_id, agent_status]) => ({
          pane_id, terminal_id: `t:${pane_id}`, workspace_id: "w1", tab_id: "w1:t1", focused: false, revision: 1, agent: "claude", agent_status,
        })),
        panes: Object.entries(statuses).map(([pane_id, agent_status]) => ({
          pane_id, terminal_id: `t:${pane_id}`, workspace_id: "w1", tab_id: "w1:t1", focused: false, revision: 1, agent: "claude", agent_status,
        })),
      },
    });

    const emitPaneStatus = (pane_id: string, agent_status: "idle" | "working" | "done" | "blocked", finish_id?: number) => {
      source.onmessage?.(new MessageEvent("message", {
        data: JSON.stringify({
          type: "machine-message",
          machine_id: "local",
          message: { type: "pane-status", pane_id, agent_status, finish_epoch: "e1", ...(finish_id === undefined ? {} : { finish_id }) },
        }),
      }));
    };

    const installFakeRaf = () => {
      const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
      const prevCancel = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
      let nextFrame = 1;
      const frames = new Map<number, FrameRequestCallback>();
      Object.defineProperty(globalThis, "requestAnimationFrame", {
        configurable: true,
        value: (cb: FrameRequestCallback) => { const id = nextFrame++; frames.set(id, cb); return id; },
      });
      Object.defineProperty(globalThis, "cancelAnimationFrame", {
        configurable: true,
        value: (id: number) => { frames.delete(id); },
      });
      return {
        frames,
        flush: async () => {
          const queued = [...frames.entries()];
          frames.clear();
          await act(async () => { for (const [, cb] of queued) cb(0); });
        },
        restore: () => {
          if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
          else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
          if (prevCancel) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancel);
          else Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
        },
      };
    };

    it("batches rapid pane-status bursts into one setMachines commit per animation frame while firing alerts immediately", async () => {
      const raf = installFakeRaf();
      try {
        await stream("opened");
        await stream([withPanes({ p1: "idle", p2: "idle", p3: "idle" })]);
        machineCommits = 0;
        paneStatusCalls = 0;

        await act(async () => {
          emitPaneStatus("p1", "working");
          emitPaneStatus("p2", "working");
          emitPaneStatus("p3", "blocked");
          emitPaneStatus("p1", "done", 2);
        });

        expect(paneStatusCalls).toBe(4);
        expect(machineCommits).toBe(0);
        expect(raf.frames.size).toBe(1);

        await raf.flush();
        expect(machineCommits).toBe(1);
        const panes = shown[0]?.snapshot?.panes ?? [];
        expect(panes.map((p) => [p.pane_id, p.agent_status, p.finish_id])).toEqual([
          ["p1", "done", 2],
          ["p2", "working", undefined],
          ["p3", "blocked", undefined],
        ]);
      } finally {
        raf.restore();
      }
    });

    it("rejects a stale alert even if the newer finish has not been painted yet", async () => {
      const raf = installFakeRaf();
      try {
        await stream("opened");
        await stream([withPanes({ p1: "working", p2: "idle" })]);
        paneStatusCalls = 0;
        await act(async () => {
          emitPaneStatus("p1", "done", 3);
          emitPaneStatus("p2", "working", 1);
          emitPaneStatus("p1", "blocked", 2);
        });
        expect(paneStatusCalls).toBe(2);
        await raf.flush();
        expect(shown[0]?.snapshot?.panes[0]).toMatchObject({ agent_status: "done", finish_id: 3 });
        await act(async () => {
          emitPaneStatus("p1", "blocked", 2);
          emitPaneStatus("p1", "working", 3);
        });
        expect(paneStatusCalls).toBe(3);
        await raf.flush();
        expect(shown[0]?.snapshot?.panes[0]?.agent_status).toBe("working");
      } finally { raf.restore(); }
    });

    it("coalesces hidden-tab pane-status bursts on a 250ms timer and flushes immediately when returning to visible", async () => {
      await stream("opened");
      await stream([withPanes({ p1: "idle", p2: "idle" })]);
      visibility = "hidden";
      await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
      machineCommits = 0;

      await act(async () => {
        emitPaneStatus("p1", "working");
        emitPaneStatus("p2", "done", 1);
      });
      expect(machineCommits).toBe(0);
      await advance(249);
      expect(machineCommits).toBe(0);
      await advance(1);
      expect(machineCommits).toBe(1);
      expect(shown[0]?.snapshot?.panes.map((p) => [p.pane_id, p.agent_status])).toEqual([["p1", "working"], ["p2", "done"]]);

      // Returning to visible while a hidden batch is waiting flushes synchronously without waiting for 250ms.
      const pendingFetch = Promise.withResolvers<Response>();
      setTransport({ ...getTransport(), fetch: () => pendingFetch.promise });
      machineCommits = 0;
      await act(async () => { emitPaneStatus("p1", "done", 2); });
      expect(machineCommits).toBe(0);
      visibility = "visible";
      await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
      expect(machineCommits).toBe(1);
      expect(shown[0]?.snapshot?.panes.find((p) => p.pane_id === "p1")?.agent_status).toBe("done");
      // The cancelled 250ms timer must not commit again.
      await advance(250);
      expect(machineCommits).toBe(1);
      await page.render(null);
      pendingFetch.resolve(Response.json({ ok: true }));
    });

    it("flushes queued pane-status updates synchronously before non-pane-status frames and on unmount", async () => {
      const raf = installFakeRaf();
      try {
        await stream("opened");
        await stream([withPanes({ p1: "idle", p2: "idle" })]);
        machineCommits = 0;

        await act(async () => {
          emitPaneStatus("p1", "working");
          source.onmessage?.(new MessageEvent("message", {
            data: JSON.stringify({ type: "machine-message", machine_id: "local", message: { type: "session-changed", pane_id: "p2" } }),
          }));
        });
        expect(raf.frames.size).toBe(0);
        expect(machineCommits).toBe(1);
        expect(shown[0]?.snapshot?.panes.find((p) => p.pane_id === "p1")?.agent_status).toBe("working");

        // An unreadable compact snapshot arriving mid-batch preserves queued pane-status patches via previous().
        await act(async () => {
          emitPaneStatus("p1", "done", 3);
          const unreadable = { ...local(), snapshot: { version: "unreadable", protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [], agent_refs: [{ pane_id: "gone" }] } };
          source.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines: [unreadable] }) }));
        });
        expect(raf.frames.size).toBe(0);
        expect(shown[0]?.snapshot?.panes.find((p) => p.pane_id === "p1")?.agent_status).toBe("done");

        // Stream loss flushes queued pane-status updates synchronously before handling the disconnect.
        carrierUp = false;
        machineCommits = 0;
        await act(async () => { emitPaneStatus("p2", "blocked"); });
        expect(raf.frames.size).toBe(1);
        expect(machineCommits).toBe(0);
        await stream("lost");
        expect(raf.frames.size).toBe(0);
        expect(machineCommits).toBe(1);
        expect(shown[0]?.snapshot?.panes.find((p) => p.pane_id === "p2")?.agent_status).toBe("blocked");

        // Unmounting cancels the pending RAF frame cleanly with no leaked callbacks.
        await act(async () => { emitPaneStatus("p1", "blocked"); });
        expect(raf.frames.size).toBe(1);
        await page.render(null);
        expect(raf.frames.size).toBe(0);
      } finally {
        raf.restore();
      }
    });
  });
});

describe("sameData", () => {
  it("takes a roster restored from compact rows, its keys in another order, for the full roster it equals", () => {
    const pane = { pane_id: "w1:p1", terminal_id: "terminal", workspace_id: "w1", tab_id: "w1:t1", focused: true, revision: 1,
      agent: "codex", agent_status: "working" as const, cwd: "/work/project/with/a/long/path", terminal_title: "An agent working on the project" };
    const machines: Machine[] = [{ ...local(), snapshot: { version: "test", protocol: 22, workspaces: [], tabs: [], layouts: [], panes: [pane], agents: [{ ...pane, state_change_seq: 3 }] } }];
    const event = expandMachineEvent(JSON.parse(JSON.stringify(wireMachineEvent({ type: "machines", machines }, { ...UNASKED_ROSTER_WIRE, compact: true }))));
    const restored = event.type === "machines" ? event.machines : [];
    expect(JSON.stringify(restored)).not.toBe(JSON.stringify(machines));
    expect(sameData(machines, restored)).toBe(true);
    restored[0]!.snapshot!.agents[0]!.state_change_seq = 4;
    expect(sameData(machines, restored)).toBe(false);
  });
});

describe("useRecentFolderMemory", () => {
  it("does not promote panes from initial empty/hydrating snapshots or late cwd, promotes real new opens, and scopes seen IDs to herdr_lifetime", async () => {
    const page = openPage();
    try {
      const machineId = "pc-recent-hydrate";
      recentDirectories.remember(machineId, ["/older/one"], true);
      const snap = (
        workspaces: { workspace_id: string }[],
        panes: { pane_id: string; workspace_id: string; cwd?: string | null }[],
        herdr_lifetime = "life-1",
      ): Machine[] => [{
        ...local(),
        id: machineId,
        snapshot: {
          version: "test", protocol: 22, herdr_lifetime,
          workspaces: workspaces.map((w) => ({ ...w, label: w.workspace_id })),
          tabs: [], layouts: [], agents: [],
          panes: panes.map((p) => ({ tab_id: "t1", focused: false, revision: 1, ...p })),
        } as unknown as NonNullable<Machine["snapshot"]>,
      }];
      function Harness({ machines }: { machines: Machine[] }) {
        useRecentFolderMemory({ machines });
        return null;
      }
      // 1. Cached empty snapshot on initial load -> baseline not initialized yet
      await page.render(createElement(Harness, { machines: snap([], []) }));
      expect(recentDirectories.read(machineId)).toEqual(["/older/one"]);
      // 2. First real snapshot: ws-alpha present without its pane yet, p-null present with cwd: null, p-beta ready
      await page.render(createElement(Harness, {
        machines: snap(
          [{ workspace_id: "ws-alpha" }, { workspace_id: "ws-beta" }],
          [{ pane_id: "p-beta", workspace_id: "ws-beta", cwd: "/projects/beta" }, { pane_id: "p-null", workspace_id: "ws-beta", cwd: null }],
        ),
      }));
      expect(recentDirectories.read(machineId)[0]).toBe("/older/one");
      // 3. Hydration completes: ws-alpha's pane arrives & p-null's cwd fills in -> neither promotes ahead of /older/one
      await page.render(createElement(Harness, {
        machines: snap(
          [{ workspace_id: "ws-alpha" }, { workspace_id: "ws-beta" }],
          [
            { pane_id: "p-alpha", workspace_id: "ws-alpha", cwd: "/projects/alpha" },
            { pane_id: "p-beta", workspace_id: "ws-beta", cwd: "/projects/beta" },
            { pane_id: "p-null", workspace_id: "ws-beta", cwd: "/projects/late" },
          ],
        ),
      }));
      expect(recentDirectories.read(machineId)[0]).toBe("/older/one");
      // 4. Real newly opened pane -> promotes to front
      await page.render(createElement(Harness, {
        machines: snap(
          [{ workspace_id: "ws-alpha" }, { workspace_id: "ws-beta" }],
          [
            { pane_id: "p-alpha", workspace_id: "ws-alpha", cwd: "/projects/alpha" },
            { pane_id: "p-beta", workspace_id: "ws-beta", cwd: "/projects/beta" },
            { pane_id: "p-null", workspace_id: "ws-beta", cwd: "/projects/late" },
            { pane_id: "p-new", workspace_id: "ws-beta", cwd: "/projects/irophoto" },
          ],
        ),
      }));
      expect(recentDirectories.read(machineId)[0]).toBe("/projects/irophoto");
      // 5. herdr restarts under a new herdr_lifetime reusing old pane ID "p-alpha" for /projects/reused
      await page.render(createElement(Harness, {
        machines: snap([{ workspace_id: "ws-1" }], [{ pane_id: "p-beta", workspace_id: "ws-1", cwd: "/projects/beta" }], "life-2"),
      }));
      expect(recentDirectories.read(machineId)[0]).toBe("/projects/irophoto");
      await page.render(createElement(Harness, {
        machines: snap(
          [{ workspace_id: "ws-1" }],
          [
            { pane_id: "p-beta", workspace_id: "ws-1", cwd: "/projects/beta" },
            { pane_id: "p-alpha", workspace_id: "ws-1", cwd: "/projects/reused" },
          ],
          "life-2",
        ),
      }));
      expect(recentDirectories.read(machineId)[0]).toBe("/projects/reused");
    } finally {
      await page.close();
    }
  });
});
