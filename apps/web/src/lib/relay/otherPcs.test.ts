import { expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage } from "../page.fixture.ts";
import { within } from "../../../../../packages/mux/relay-carrier.test-helpers.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { ACCOUNT_REREAD_MS, FOLD_CLOSE_MS, HIDDEN_CLOSE_MS, NO_ROSTER_MS, OtherPcs, otherPcId, RETRY_MS, useAccountOtherPcs, type AccountOtherPc, type OtherPcCandidate, type OtherPcEvents, type OtherPcsDeps, type OtherPcTransport } from "./otherPcs.ts";

it("reads the account's PCs again each minute while the list is in sight in a shown window, and stops once it is out of sight", async () => {
  let reads = 0;
  const none: readonly never[] = [];
  const pcs = { subscribe: () => () => {}, accountPcs: () => none, readAccount: async () => { reads += 1; } } as unknown as OtherPcs;
  function Probe({ shown }: { readonly shown: boolean }) {
    useAccountOtherPcs(pcs, shown);
    return null;
  }
  // the minute's timer, run by the test; every other timer runs as it would
  const minute = new Map<number, () => void>();
  const originalSet = globalThis.setInterval, originalClear = globalThis.clearInterval;
  const set = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== ACCOUNT_REREAD_MS) return originalSet(callback, ms, ...rest);
    minute.set(1e9 + minute.size, callback);
    return 1e9 + minute.size - 1;
  }) as unknown as typeof setInterval);
  const clear = spyOn(globalThis, "clearInterval").mockImplementation(((id?: number) => { if (!minute.delete(id!)) originalClear(id); }) as typeof clearInterval);
  const page = openPage();
  let hidden = false;
  Object.defineProperty(page.window.document, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
  try {
    await page.render(createElement(Probe, { shown: true }));
    expect({ reads, timers: minute.size }).toEqual({ reads: 1, timers: 1 });
    await act(async () => { [...minute.values()][0]!(); });
    expect(reads).toBe(2);
    hidden = true;
    await act(async () => { [...minute.values()][0]!(); });
    expect(reads).toBe(2);
    await page.render(createElement(Probe, { shown: false }));
    expect(minute.size).toBe(0);
  } finally {
    await page.close();
    set.mockRestore();
    clear.mockRestore();
  }
});

/** A list whose timers the test runs, and whose sessions to `pc1` open at once and stay silent until the test speaks for them. */
function silentSessions(browser?: OtherPcCandidate["browser"]) {
  let now = 0;
  const timers: { at: number; run: () => void; off: boolean }[] = [];
  // each session's events attach once its open settles: what a test waits for, never a turn of the event loop
  const sessions: { closed: number; events: OtherPcEvents | null; attached: Promise<void>; attach: () => void }[] = [];
  // the page hidden (the app in the background) and shown again, as the test says
  let hiddenNow = false;
  let visibility: (() => void) | null = null;
  const pcs = new OtherPcs({
    open: async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const session = { closed: 0, events: null as OtherPcEvents | null, attached: promise, attach: resolve };
      sessions.push(session);
      return { route: "relay", close: () => { session.closed += 1; }, fetch: async () => Response.json({}) } as unknown as OtherPcTransport;
    },
    events: (_machineId, _transport, events) => { const session = sessions.at(-1)!; session.events = events; session.attach(); return () => {}; },
    now: () => now, hidden: () => hiddenNow, onVisibility: (listener) => { visibility = listener; return () => {}; },
    setTimeout: (run, ms) => { const timer = { at: now + ms, run, off: false }; timers.push(timer); return () => { timer.off = true; }; },
    storage: null, foldKey: (machineId) => machineId,
  });
  // a session the list asked for has its events attached: the open it began has settled
  const attached = (index: number) => within(sessions[index]!.attached, "the PC session to attach", 3_000);
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((timer) => !timer.off && timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      now = due.at; due.off = true; due.run();
      // a retry the timer began: its session attaches before the next timer (its own deadline) is looked for
      await Promise.all(sessions.flatMap((session, index) => session.events === null ? [attached(index)] : []));
    }
    now = end;
  };
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", ...(browser && { browser }) }]);
  if (!browser) pcs.setInUse(otherPcId("pc1"));
  const setHidden = (hidden: boolean) => { hiddenNow = hidden; visibility?.(); };
  return { pcs, sessions, attached, advance, setHidden, freeze: (ms: number) => { now += ms; }, row: () => pcs.rows().find((row) => row.id === otherPcId("pc1")) };
}

const desk: Machine = { id: "local", name: "Desk", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };

it("publishes the actual sidebar carrier after handoffs without waiting for another roster", async () => {
  let route: OtherPcTransport["route"] = "relay";
  let ms: number | undefined = 32;
  const changes = new Set<() => void>(), measurements = new Set<() => void>();
  const joined = Promise.withResolvers<void>();
  const transport = {
    get route() { return route; },
    get answeredRoute() { return route === "direct" ? "tailscale" : route; },
    get activeRelay() { return route === "relay" ? "wss://relay-ap.ovis.sh" : undefined; },
    get rttMs() { return ms; },
    onRouteChange(fn: () => void) { changes.add(fn); return () => changes.delete(fn); },
    onLatencyChange(fn: () => void) { measurements.add(fn); return () => measurements.delete(fn); },
    close() {}, fetch: async () => Response.json({}),
  } as unknown as OtherPcTransport;
  const pcs = new OtherPcs({
    open: async () => transport,
    events: (_, __, events) => {
      events.live(true); events.machines([desk]); joined.resolve();
      return () => {};
    },
    hidden: () => false, onVisibility: () => () => {}, storage: null, foldKey: id => id, setTimeout: () => () => {},
  });
  const id = otherPcId("pc1");
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh" }]);
  pcs.setInUse(id);
  await within(joined.promise, "the sidebar session to attach");
  expect(pcs.rows()[0]?.relay?.relay).toBe("wss://relay-ap.ovis.sh");
  expect(pcs.latencies().get(id)).toBe(32);
  route = undefined;
  changes.forEach(fn => fn());
  expect(pcs.rows()[0]?.route).toBeUndefined();
  expect(pcs.latencies().has(id)).toBe(false);
  ms = undefined;
  route = "direct";
  changes.forEach(fn => fn());
  expect(pcs.rows()[0]).toMatchObject({ state: "connected", route: "direct", direct_via: "tailscale" });
  const before = pcs.rows();
  ms = 9;
  measurements.forEach(fn => fn());
  expect(pcs.latencies().get(id)).toBe(9);
  expect(pcs.rows()).toBe(before);
  pcs.dispose();
  expect([changes.size, measurements.size, pcs.latencies().size]).toEqual([0, 0, 0]);
});

it("ends a session whose place at its PC newer windows took, says so, and opens it again only at a press", async () => {
  let unreached: OtherPcTransport["unreached"];
  const changes = new Set<() => void>();
  const opened: PromiseWithResolvers<void>[] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let opens = 0, closed = 0;
  const pcs = new OtherPcs({
    open: async () => ({
      get route() { return unreached === undefined ? "relay" : undefined; }, get unreached() { return unreached; },
      onRouteChange(fn: () => void) { changes.add(fn); return () => changes.delete(fn); },
      close() { closed++; }, fetch: async () => Response.json({}),
    } as unknown as OtherPcTransport),
    events: (_, __, events) => { events.live(true); events.machines([desk]); opened[opens++]!.resolve(); return () => {}; },
    hidden: () => false, onVisibility: () => () => {}, storage: null, foldKey: (id) => id, setTimeout: () => () => {},
  });
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh" }]);
  pcs.setInUse(otherPcId("pc1"));
  await within(opened[0]!.promise, "the sidebar session to attach");
  unreached = "places";
  for (const change of [...changes]) change();
  expect([pcs.failures().get("pc1"), closed, changes.size]).toEqual(["too-many-windows", 1, 0]);
  // a newer check that finds the PC on is no reason to take another window's place
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", check: { kind: "answered" } }]);
  expect(opens).toBe(1);
  unreached = undefined;
  pcs.retry("pc1");
  await within(opened[1]!.promise, "the session a press opens");
  expect(pcs.failures().has("pc1")).toBe(false);
  pcs.dispose();
});

async function liveTree() {
  const run = silentSessions();
  await run.attached(0);
  const events = run.sessions[0]!.events!;
  events.live(true);
  events.machines([desk]);
  return { ...run, events };
}

it("reuses a healthy sidebar relay across short app switches and closes it once after a longer one", async () => {
  const { pcs, sessions, row, setHidden, advance, attached } = await liveTree();
  try {
    for (let i = 0; i < 3; i++) {
      setHidden(true);
      await advance(HIDDEN_CLOSE_MS - 1);
      setHidden(false);
      await advance(1);
      expect(row()?.state).toBe("connected");
      expect(sessions.map(s => s.closed)).toEqual([0]);
    }
    setHidden(true);
    await advance(HIDDEN_CLOSE_MS - 1);
    setHidden(true);
    await advance(1);
    expect(sessions.map(s => s.closed)).toEqual([1]);
    await advance(60_000);
    expect(sessions).toHaveLength(1);
    setHidden(false);
    await attached(1);
    expect(sessions.map(s => s.closed)).toEqual([1, 0]);
  } finally { pcs.dispose(); }
});

it("checks elapsed time on return if the phone froze its background timer", async () => {
  const { pcs, sessions, setHidden, freeze, attached } = await liveTree();
  try {
    setHidden(true);
    freeze(HIDDEN_CLOSE_MS + 1);
    setHidden(false);
    await attached(1);
    expect(sessions.map(s => s.closed)).toEqual([1, 0]);
  } finally { pcs.dispose(); }
});

for (const end of ["removed", "lost", "disposed", "folded"] as const) {
  it(`a background grace period never delays a sidebar relay being ${end}`, async () => {
    const { pcs, sessions, events, setHidden, advance } = await liveTree();
    if (end === "folded") {
      pcs.setInUse(null);
      pcs.setFolded(otherPcId("pc1"), true);
      await advance(FOLD_CLOSE_MS - 1);
    }
    setHidden(true);
    expect(sessions[0]!.closed).toBe(0);
    if (end === "folded") await advance(1);
    else if (end === "removed") pcs.setCandidates([]);
    else if (end === "lost") events.live(false);
    else pcs.dispose();
    expect(sessions[0]!.closed).toBe(1);
    await advance(HIDDEN_CLOSE_MS + 1);
    expect(sessions.map(s => s.closed)).toEqual([1]);
    if (end !== "disposed") pcs.dispose();
  });
}

it("filters a late remote status before alert listeners see it, including within one paint", async () => {
  const { pcs, sessions, attached, row } = silentSessions();
  const heard: string[] = [];
  pcs.onMachineMessage(({ message }) => {
    if (message.type === "pane-status") heard.push(message.agent_status);
  });
  try {
    await attached(0);
    const events = sessions[0]!.events!;
    events.live(true);
    events.machines([{ ...desk, snapshot: {
      protocol: 22, version: "test", finish_epoch: "one", workspaces: [], tabs: [], agents: [], layouts: [],
      panes: [{ pane_id: "p", terminal_id: "terminal", workspace_id: "w", tab_id: "t", revision: 0,
        agent: "codex", focused: true, agent_status: "working", finish_id: 1 }],
    } }]);
    const send = (agent_status: string, finish_id: number) => events.message({
      type: "machine-message", machine_id: "local",
      message: { type: "pane-status", pane_id: "p", agent_status, finish_epoch: "one", finish_id },
    });
    send("done", 2);
    send("blocked", 1);
    send("working", 2);
    expect(heard).toEqual(["done", "working"]);
    expect(row()?.snapshot?.panes[0]).toMatchObject({ agent_status: "working", finish_id: 2 });
  } finally { pcs.dispose(); }
});

it("closes a session that sends no roster in time, tries twice more with longer waits, then leaves the PC to its link with the reason", async () => {
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const { pcs, sessions, attached, advance, row } = silentSessions();
  await attached(0);
  expect(sessions.length).toBe(1);
  await advance(NO_ROSTER_MS - 1);
  expect(sessions.map((session) => session.closed)).toEqual([0]);
  await advance(1);
  // the session is closed and its slot given back, as for one that did not open
  expect(sessions.map((session) => session.closed)).toEqual([1]);
  // each try waits longer for its roster, so a big one on a slow link still gets through on a later try
  await advance(RETRY_MS[0]);
  await advance(2 * NO_ROSTER_MS - 1);
  expect(sessions.map((session) => session.closed)).toEqual([1, 0]);
  await advance(1);
  await advance(RETRY_MS[1]);
  await advance(3 * NO_ROSTER_MS - 1);
  expect(sessions.map((session) => session.closed)).toEqual([1, 1, 0]);
  await advance(1);
  expect(sessions.map((session) => session.closed)).toEqual([1, 1, 1]);
  expect({ row: row(), failure: pcs.failure("pc1") }).toEqual({ row: undefined, failure: "pc-unresponsive" });
  // nothing opens it again by itself: not time, nor a newer check that it answered (it answers its checks)
  await advance(60_000);
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", check: { kind: "answered" } }]);
  expect({ sessions: sessions.length, failure: pcs.failure("pc1") }).toEqual({ sessions: 3, failure: "pc-unresponsive" });

  // Check again: a session that sends its roster in time keeps it
  pcs.retry("pc1");
  await attached(3);
  expect({ sessions: sessions.length, failure: pcs.failure("pc1") }).toEqual({ sessions: 4, failure: undefined });
  sessions[3]!.events!.live(true);
  sessions[3]!.events!.machines([desk]);
  await advance(3 * NO_ROSTER_MS);
  expect({ closed: sessions[3]!.closed, state: row()?.state }).toEqual({ closed: 0, state: "connected" });
});

// herdr on the PC is away (its socket gone: 502) or hung: the PC's server still sends its roster, its own entry carrying the error
const herdrAway: Machine = { ...desk, state: "error", error: "Remote herdr unavailable (502)" };

it("fails a session whose PC sends only a roster with an error as one that sends none, and leaves the PC to its link with the reason", async () => {
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const { pcs, sessions, attached, advance, row } = silentSessions();
  for (const [index, wait] of [NO_ROSTER_MS, 2 * NO_ROSTER_MS, 3 * NO_ROSTER_MS].entries()) {
    await attached(index);
    sessions[index]!.events!.live(true);
    sessions[index]!.events!.machines([herdrAway]);
    await advance(wait - 1);
    expect(sessions[index]!.closed).toBe(0);
    await advance(1);
    expect(sessions[index]!.closed).toBe(1);
    if (index < RETRY_MS.length) await advance(RETRY_MS[index]!);
  }
  expect({ sessions: sessions.length, row: row(), failure: pcs.failure("pc1") }).toEqual({ sessions: 3, row: undefined, failure: "pc-unresponsive" });
});

it("keeps saying a PC's herdr is away through its tries, never Connecting or Disconnected between them, and opens it now on Check again", async () => {
  const { pcs, sessions, attached, advance, row } = silentSessions();
  await attached(0);
  sessions[0]!.events!.live(true);
  sessions[0]!.events!.machines([herdrAway]);
  expect({ state: row()?.state, error: row()?.error }).toEqual({ state: "error", error: herdrAway.error });
  await advance(NO_ROSTER_MS);
  // closed for the next try: its row is still the PC whose herdr is away, not a resting or a connecting one
  expect({ closed: sessions[0]!.closed, state: row()?.state, error: row()?.error }).toEqual({ closed: 1, state: "error", error: herdrAway.error });
  await advance(RETRY_MS[0]);
  await attached(1);
  expect({ sessions: sessions.length, state: row()?.state }).toEqual({ sessions: 2, state: "error" });
  // Check again does not wait for the try's own deadline: it opens the PC anew at once
  pcs.retry("pc1");
  expect(sessions.map((session) => session.closed)).toEqual([1, 1, 0]);
  await attached(2);
  sessions[2]!.events!.live(true);
  sessions[2]!.events!.machines([desk]);
  expect(row()?.state).toBe("connected");
  // a PC whose tree is up is left to its session: Check again opens nothing more
  pcs.retry("pc1");
  expect(sessions.length).toBe(3);
});

it("opens a PC whose herdr is away at once on Check again while its next try waits, and forgets that roster once the tree is folded away", async () => {
  const { pcs, sessions, attached, advance, row } = silentSessions();
  await attached(0);
  sessions[0]!.events!.live(true);
  sessions[0]!.events!.machines([herdrAway]);
  await advance(NO_ROSTER_MS);
  // closed, its next try waiting: Check again does not wait for it
  expect({ sessions: sessions.length, state: row()?.state }).toEqual({ sessions: 1, state: "error" });
  pcs.retry("pc1");
  expect(sessions.length).toBe(2);
  await attached(1);
  // folded away (and closed) while its herdr was away, then unfolded: a new open, which says nothing yet of that herdr
  pcs.setInUse(null);
  pcs.setFolded(otherPcId("pc1"), true);
  await advance(FOLD_CLOSE_MS);
  expect(sessions[1]!.closed).toBe(1);
  pcs.setFolded(otherPcId("pc1"), false);
  await attached(2);
  expect({ state: row()?.state, error: row()?.error }).toEqual({ state: "connecting", error: null });
});

it("says a herdr-away error only for the tries that roster began: not after a try that found nothing, nor once the page was hidden", async () => {
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const { sessions, attached, advance, setHidden, row } = silentSessions();
  await attached(0);
  sessions[0]!.events!.live(true);
  sessions[0]!.events!.machines([herdrAway]);
  await advance(NO_ROSTER_MS);
  await advance(RETRY_MS[0]);
  await attached(1);
  // the next try's session, no roster yet: still the herdr that was away
  expect({ state: row()?.state, error: row()?.error }).toEqual({ state: "error", error: herdrAway.error });
  // hidden while that try is open, then shown: a new open, which says nothing yet of that herdr
  setHidden(true);
  expect(sessions[1]!.closed).toBe(1);
  setHidden(false);
  await attached(2);
  expect({ state: row()?.state, error: row()?.error }).toEqual({ state: "connecting", error: null });
  // a try that ends with no roster at all says nothing of the herdr either: the next wait is just connecting
  sessions[2]!.events!.live(true);
  sessions[2]!.events!.machines([herdrAway]);
  await advance(NO_ROSTER_MS);
  await advance(RETRY_MS[0]);
  await attached(3);
  await advance(2 * NO_ROSTER_MS);
  expect({ closed: sessions[3]!.closed, state: row()?.state, error: row()?.error }).toEqual({ closed: 1, state: "connecting", error: null });
});

it("gives a PC whose roster turns to an error the same deadline, and keeps it when the roster is good again in time", async () => {
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const { pcs, sessions, attached, advance } = silentSessions();
  await attached(0);
  const events = sessions[0]!.events!;
  events.live(true);
  events.machines([desk]);
  // herdr hangs after the tree was shown: the roster turns to an error, and the deadline starts again
  events.machines([herdrAway]);
  await advance(NO_ROSTER_MS - 1);
  events.machines([desk]);
  await advance(NO_ROSTER_MS);
  expect({ closed: sessions[0]!.closed, failure: pcs.failure("pc1") }).toEqual({ closed: 0, failure: undefined });
  events.machines([herdrAway]);
  await advance(NO_ROSTER_MS);
  expect(sessions[0]!.closed).toBe(1);
});

it("counts tries afresh once a session brought its roster, and forgets a try left waiting when the row is folded", async () => {
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const { pcs, sessions, attached, advance } = silentSessions();
  const id = otherPcId("pc1");
  await attached(0);
  await advance(NO_ROSTER_MS);
  await advance(RETRY_MS[0]);
  // the second try brings its roster: the next session's wait is the first try's again
  sessions[1]!.events!.live(true);
  sessions[1]!.events!.machines([desk]);
  pcs.setInUse(null);
  pcs.setFolded(id, true);
  await advance(FOLD_CLOSE_MS);
  expect(sessions[1]!.closed).toBe(1);
  pcs.setFolded(id, false);
  expect(sessions.length).toBe(3);
  await attached(2);
  await advance(NO_ROSTER_MS);
  expect(sessions[2]!.closed).toBe(1);
  // folded while its next try waits: that try is called off, and unfolding starts from the first try's wait
  pcs.setFolded(id, true);
  await advance(RETRY_MS[0]);
  expect(sessions.length).toBe(3);
  pcs.setFolded(id, false);
  expect(sessions.length).toBe(4);
  await attached(3);
  await advance(NO_ROSTER_MS);
  expect(sessions[3]!.closed).toBe(1);
});

it("marks a row whose roster comes from reads rather than a live stream, and drops the mark when the stream is back", async () => {
  const { sessions, attached, row } = silentSessions();
  await attached(0);
  const events = sessions[0]!.events!;
  events.live(true);
  events.machines([desk]);
  expect(row()?.polling).toBeUndefined();
  events.polling(true);
  expect({ state: row()?.state, polling: row()?.polling }).toEqual({ state: "connected", polling: true });
  events.polling(false);
  expect(row()?.polling).toBeUndefined();
});

it("tells its subscribers once the account's PCs were first read, an empty read and a failed one too, so a list waiting on them goes on", async () => {
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  for (const fails of [false, true]) {
    const pcs = new OtherPcs({
      open: async () => { throw new Error("no session in this test"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
      setTimeout: () => () => {}, storage: null, foldKey: (machineId) => machineId,
      account: { rows: () => [], read: async () => { if (fails) throw new Error("the account service did not answer"); return true; } },
    });
    let told = 0;
    pcs.subscribe(() => { told += 1; });
    expect(pcs.accountSettled()).toBe(false);
    await pcs.readAccount();
    expect({ settled: pcs.accountSettled(), told }).toEqual({ settled: true, told: 1 });
  }
});

/** One account PC whose sessions the test opens, with no timers, events or storage of its own. */
const officeRow: AccountOtherPc = { server_id: "office", name: "Desk", relay: "wss://relay.example", server_public_key: "fixture", open: true, off: false };
const quietDeps = {
  events: () => () => {}, hidden: () => false, onVisibility: () => () => {}, setTimeout: () => () => {}, storage: null,
  foldKey: (machineId: string) => machineId,
} satisfies Omit<OtherPcsDeps, "account" | "open">;

it("does not consume a new sidebar failure using an older directory read that was superseded", async () => {
  const first = Promise.withResolvers<boolean>();
  let readCount = 0;
  // whether the adapter applies a read's answer (false: a newer read overtook it)
  let applies = true;
  const opened = Promise.withResolvers<(error: Error) => void>();
  const pcs = new OtherPcs({
    ...quietDeps,
    account: { rows: () => [officeRow], read: () => ++readCount === 1 ? first.promise : Promise.resolve(applies) },
    open: (_id, _signal, fatal) => { opened.resolve(fatal); return new Promise(() => {}); },
  });
  try {
    pcs.setCandidates([officeRow]);
    pcs.setInUse(otherPcId(officeRow.server_id));
    const fail = await opened.promise;
    const stale = pcs.readAccount();
    await pcs.readAccount();
    fail(new MuxProtocolError("auth_revoked", ""));
    expect(pcs.failure(officeRow.server_id)).toBe("revoked");
    // begun before the failure: its rows are older than the refusal, whether or not it was applied
    first.resolve(true);
    await stale;
    expect(pcs.failure(officeRow.server_id)).toBe("revoked");
    // begun after it but overtaken by a newer read: its rows are the ones from before
    applies = false;
    await pcs.readAccount();
    expect(pcs.failure(officeRow.server_id)).toBe("revoked");
    // a read begun after the failure and applied is newer evidence, as before
    applies = true;
    await pcs.readAccount();
    expect(pcs.failure(officeRow.server_id)).toBeUndefined();
  } finally {
    pcs.dispose();
  }
});

it("does not replace the current sidebar role with health from a closed connection", async () => {
  const inOldBody = Promise.withResolvers<void>();
  const oldBody = Promise.withResolvers<{ auth: { role: string } }>();
  const newRoleShown = Promise.withResolvers<void>();
  let opens = 0;
  const pcs = new OtherPcs({
    ...quietDeps,
    open: async () => {
      const old = ++opens === 1;
      const response = Response.json({ auth: { role: "watch" } });
      const json = response.json.bind(response);
      response.json = () => {
        if (old) { inOldBody.resolve(); return oldBody.promise; }
        return json();
      };
      return { route: "relay", close: () => {}, fetch: async () => response } as unknown as OtherPcTransport;
    },
  });
  const unsubscribe = pcs.subscribe(() => {
    if (pcs.rows()[0]?.view_only === true) newRoleShown.resolve();
  });
  try {
    pcs.setInUse(otherPcId(officeRow.server_id));
    pcs.setCandidates([officeRow]);
    await inOldBody.promise;
    pcs.setCandidates([]);
    pcs.setCandidates([officeRow]);
    await newRoleShown.promise;
    oldBody.resolve({ auth: { role: "control" } });
    await oldBody.promise;
    expect(pcs.rows()[0]?.view_only).toBe(true);
  } finally {
    unsubscribe();
    pcs.dispose();
  }
});

const browser = { account: "account", signInId: "first", serverPublicKey: "verified" };

it("a browser account PC opens on expand and stays up while selected, then releases its idle session", async () => {
  const { pcs, sessions, attached, advance } = silentSessions(browser);
  const id = otherPcId("pc1");
  try {
    expect(pcs.folded(id)).toBe(true);
    expect(sessions).toHaveLength(0);
    pcs.setFolded(id, false);
    await attached(0);
    sessions[0]!.events!.machines([desk]);
    pcs.setInUse(id);
    pcs.setFolded(id, true);
    await advance(FOLD_CLOSE_MS);
    expect(sessions[0]!.closed).toBe(0);
    pcs.setInUse(null);
    await advance(FOLD_CLOSE_MS - 1);
    expect(sessions[0]!.closed).toBe(0);
    await advance(1);
    expect(sessions[0]!.closed).toBe(1);
    expect(pcs.transportOf(id)).toBeUndefined();
  } finally { pcs.dispose(); }
});

it("the same PC after a change of browser sign-in has no previous transport or terminal snapshot", async () => {
  const { pcs, sessions, attached, row } = silentSessions(browser);
  const id = otherPcId("pc1");
  try {
    pcs.setFolded(id, false);
    await attached(0);
    const previous = sessions[0]!.events!;
    const snapshot = { panes: [], workspaces: [], tabs: [], agents: [], layouts: [], version: "test", protocol: 1 };
    previous.machines([{ ...desk, snapshot }]);
    expect(row()?.snapshot).toBe(snapshot);
    pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", browser: { ...browser, signInId: "second" } }]);
    expect(sessions[0]!.closed).toBe(1);
    await attached(1);
    previous.machines([{ ...desk, snapshot }]);
    expect(row()?.snapshot).toBeNull();
    pcs.setCandidates([]);
    expect(sessions[1]!.closed).toBe(1);
    expect(pcs.rows()).toHaveLength(0);
  } finally { pcs.dispose(); }
});

it("keeps a browser tree in place through a failed open and retry", async () => {
  const { pcs, sessions, attached, advance, row } = silentSessions(browser);
  const id = otherPcId("pc1");
  try {
    pcs.setFolded(id, false);
    await attached(0);
    await advance(6 * NO_ROSTER_MS + RETRY_MS[0] + RETRY_MS[1]);
    expect(pcs.failure("pc1")).toBe("pc-unresponsive");
    expect(row()?.id).toBe(id);
    expect(pcs.folded(id)).toBe(false);
    expect(pcs.transportOf(id)).toBeUndefined();
    pcs.retry("pc1");
    await attached(3);
    sessions[3]!.events!.live(true);
    sessions[3]!.events!.machines([desk]);
    expect(row()).toMatchObject({ id, state: "connected" });
    expect(pcs.failure("pc1")).toBeUndefined();
  } finally { pcs.dispose(); }
});

it("keeps the session of a saved PC whose open wrote the relay it came through into its pairing, and tries a new relay with none open", async () => {
  const list = silentSessions();
  const saved = (relay: string): OtherPcCandidate => ({ server_id: "pc1", name: "Desk", relay, saved: { deviceId: "row", publicSpki: "key", serverPublicKey: "server", relay } });
  const id = otherPcId("pc1");
  try {
    list.pcs.setCandidates([saved("wss://relay.ovis.sh")]);
    list.pcs.setInUse(id);
    await list.attached(0);
    list.pcs.setCandidates([saved("wss://relay-eu.ovis.sh")]);
    expect({ opened: list.sessions.length, closed: list.sessions[0]!.closed }).toEqual({ opened: 1, closed: 0 });
    // another pairing of the same PC is not that: its session is a new one
    list.pcs.setCandidates([{ ...saved("wss://relay-eu.ovis.sh"), saved: { ...saved("wss://relay-eu.ovis.sh").saved!, deviceId: "another-row" } }]);
    expect({ opened: list.sessions.length, closed: list.sessions[0]!.closed }).toEqual({ opened: 2, closed: 1 });
  } finally { list.pcs.dispose(); }
});
