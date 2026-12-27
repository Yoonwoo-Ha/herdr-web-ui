import { TestClock } from "../../../../../packages/protocol/time.test-helpers.ts";
import { afterEach, expect, it, spyOn } from "bun:test";
import { SecurityOfferChangedError } from "../../../../../packages/mux/relay-channel.ts";
import { clearPcRefusal, pcRefusal, refusePc } from "../../../../../next/bridge/lib/relay/pcRefusals.ts";
import { OtherPcs, otherPcId, type AccountOtherPc, type OtherPcTransport } from "./otherPcs.ts";

/**
 * DESIGN 2.3, the guard on 4012, on the sidebar's other PCs: a changed security offer is final for that PC (pcRefusals).
 * Nothing automatic opens or closes it again: no retry, fold or roster timer, newer check, account read or visibility
 * change; only Check again does.
 */

const restores: (() => void)[] = [];
afterEach(() => { for (const restore of restores.splice(0)) restore(); clearPcRefusal("pc1"); });

/** What the PC's transport records the moment its relay refuses for a changed offer, its one direct try still under way. */
const relayRefused = (): void => refusePc("pc1", new SecurityOfferChangedError("relay"));

const accountRow: AccountOtherPc = { server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", server_public_key: "key", open: true, off: false } as AccountOtherPc;

/** A sidebar whose timers the test runs, and whose opens of `pc1` do what `next` says, one by one. */
function sidebar(next: (fatal: (error: Error) => void, signal: AbortSignal) => Promise<OtherPcTransport>) {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  restores.push(() => warn.mockRestore());
  const clock = new TestClock();
  let opens = 0;
  let last: Promise<OtherPcTransport> | undefined;
  let hidden = false;
  let visibility: (() => void) | undefined;
  const pcs = new OtherPcs({
    open: (_serverId, signal, fatal) => { opens += 1; last = next(fatal, signal); return last; },
    events: () => () => {},
    hidden: () => hidden, onVisibility: (listener) => { visibility = listener; return () => {}; },
    setTimeout: (run, ms) => clock.setTimeout(run, ms),
    storage: null, foldKey: (machineId) => machineId,
    account: { rows: () => [accountRow], read: async () => true },
  });
  const failed = (): Promise<void> => new Promise((resolve) => {
    const stop = pcs.subscribe(() => { if (pcs.failure("pc1") !== undefined) { stop(); resolve(); } });
    if (pcs.failure("pc1") !== undefined) { stop(); resolve(); }
  });
  pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh" }]);
  pcs.setInUse(otherPcId("pc1"));
  // the list's own handler of an open is registered on its promise first: awaiting it after runs after that handler
  const setHidden = (now: boolean): void => { hidden = now; visibility?.(); };
  return { pcs, advance: (ms: number) => clock.advance(ms), failed, setHidden, opens: () => opens, opened: () => last! };
}

/** A session the sidebar holds, whose carrier the test drops and brings back (Transport route, onRouteChange). */
function heldSession() {
  let route: "relay" | undefined = "relay";
  let closed = 0;
  const listeners = new Set<() => void>();
  const transport = {
    get route() { return route; },
    onRouteChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    close: () => { closed += 1; }, fetch: async () => Response.json({}),
  } as unknown as OtherPcTransport;
  const carrier = (up: boolean): void => { route = up ? "relay" : undefined; for (const listener of [...listeners]) listener(); };
  return { transport, carrier, closed: () => closed };
}

/** Everything that offers a failed PC again by itself: its timers, a newer answered check, a newer account read. */
async function everyAutomaticWay(run: ReturnType<typeof sidebar>): Promise<void> {
  run.advance(120_000);
  run.pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", check: { kind: "answered" } }]);
  run.pcs.setCandidates([{ server_id: "pc1", name: "Desk", relay: "wss://relay.ovis.sh", check: { kind: "answered" } }]);
  await run.pcs.readAccount();
  await run.pcs.readAccount();
  run.advance(120_000);
}

it("never opens a PC again by itself after its open was refused for a changed security offer, and opens it on Check again", async () => {
  const run = sidebar(async () => { throw new SecurityOfferChangedError("relay"); });
  await run.failed();
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
  run.pcs.retry("pc1");
  expect({ opens: run.opens(), refused: pcRefusal("pc1") }).toEqual({ opens: 2, refused: undefined });
});

it("never opens a PC again by itself after a live session's reconnect was refused for a changed security offer", async () => {
  const session = heldSession();
  let fatal: ((error: Error) => void) | undefined;
  const run = sidebar(async (end) => { fatal = end; return session.transport; });
  await run.opened();
  expect(run.pcs.transportOf(otherPcId("pc1"))).toBe(session.transport);
  fatal!(new SecurityOfferChangedError("relay"));
  await run.failed();
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
});

it("keeps a first open whose relay refused, its one direct try under way, through hide and show, and its end stays final", async () => {
  const direct = Promise.withResolvers<OtherPcTransport>();
  let aborted = false;
  const run = sidebar((_fatal, signal) => {
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    relayRefused();
    return direct.promise;
  });
  run.setHidden(true);
  run.setHidden(false);
  run.setHidden(true);
  expect({ opens: run.opens(), aborted }).toEqual({ opens: 1, aborted: false });
  direct.reject(new SecurityOfferChangedError("relay"));
  await run.failed();
  run.setHidden(false);
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
});

// Sol, PR 11 final review: a reconnect of a session already up, not only a first open, keeps its one direct try
it("keeps a session whose reconnect's relay refused through hide and show, and its end stays final", async () => {
  const session = heldSession();
  let fatal: ((error: Error) => void) | undefined;
  const run = sidebar(async (end) => { fatal = end; return session.transport; });
  await run.opened();
  session.carrier(false);
  relayRefused();
  run.setHidden(true);
  run.setHidden(false);
  run.setHidden(true);
  expect({ opens: run.opens(), closed: session.closed() }).toEqual({ opens: 1, closed: 0 });
  fatal!(new SecurityOfferChangedError("relay"));
  await run.failed();
  run.setHidden(false);
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 1, failure: "offer-changed" });
});

it("leaves a session whose direct try came up after the refusal open through hide and show, and opens it anew only on Check again", async () => {
  const session = heldSession();
  const run = sidebar(async () => session.transport);
  await run.opened();
  session.carrier(false);
  relayRefused();
  session.carrier(true);
  run.setHidden(true);
  run.setHidden(false);
  expect({ opens: run.opens(), closed: session.closed() }).toEqual({ opens: 1, closed: 0 });
  run.pcs.retry("pc1");
  expect({ opens: run.opens(), closed: session.closed() }).toEqual({ opens: 2, closed: 1 });
});

// Sol, PR 11 final check: timers armed before the refusal stand down when they fire after it
it("lets a fold's grace timer armed before the refusal fire after it with no close and no open", async () => {
  const session = heldSession();
  const run = sidebar(async () => session.transport);
  await run.opened();
  run.pcs.setInUse(null);
  run.pcs.setFolded(otherPcId("pc1"), true);
  session.carrier(false);
  relayRefused();
  run.advance(10 * 60_000);
  expect({ opens: run.opens(), closed: session.closed(), refused: pcRefusal("pc1") !== undefined }).toEqual({ opens: 1, closed: 0, refused: true });
});

it("lets the first-roster deadline fire while the direct try after the refusal is pending, with no close and no open", async () => {
  const session = heldSession();
  const run = sidebar(async () => session.transport);
  await run.opened();
  session.carrier(false);
  relayRefused();
  run.advance(10 * 60_000);
  // the refusal is said on its row at once; its session waits for the direct try, and nothing opens again
  expect({ opens: run.opens(), closed: session.closed(), failure: run.pcs.failure("pc1"), refused: pcRefusal("pc1") !== undefined })
    .toEqual({ opens: 1, closed: 0, failure: "offer-changed", refused: true });
});

// one refusal record for the app (pcRefusals): a PC another opener of this app found refusing (the page's own open of
// it) is neither opened by the sidebar nor shown there as anything but refused, until Check again
it("opens no PC another opener of this app found refusing for a changed offer, says why, and opens it on Check again", async () => {
  relayRefused();
  const run = sidebar(async () => { throw new SecurityOfferChangedError("relay"); });
  await everyAutomaticWay(run);
  expect({ opens: run.opens(), failure: run.pcs.failure("pc1") }).toEqual({ opens: 0, failure: "offer-changed" });
  run.pcs.retry("pc1");
  expect(run.opens()).toBe(1);
});

// the list every row reads (failures, through useOtherPcFailures) says a refusal another opener of this app recorded,
// as it is recorded
it("says in the failures every row reads that a PC another opener found refusing is refused, as it is recorded", () => {
  const run = sidebar(() => new Promise<OtherPcTransport>(() => {}));
  const before = run.pcs.failures();
  let told = 0;
  const stop = run.pcs.subscribe(() => { told += 1; });
  relayRefused();
  stop();
  expect({ told: told > 0, changed: run.pcs.failures() !== before, failure: run.pcs.failures().get("pc1") })
    .toEqual({ told: true, changed: true, failure: "offer-changed" });
});

it("closes the session of a refused PC the list no longer has, and keeps the refusal", async () => {
  const session = heldSession();
  const run = sidebar(async () => session.transport);
  await run.opened();
  session.carrier(false);
  relayRefused();
  session.carrier(true);
  run.pcs.setCandidates([]);
  expect({ closed: session.closed(), transport: run.pcs.transportOf(otherPcId("pc1")), refused: pcRefusal("pc1") !== undefined })
    .toEqual({ closed: 1, transport: undefined, refused: true });
});
