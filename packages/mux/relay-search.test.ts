import { expect, it } from "bun:test";
import { ASK_AGAIN_MS, ASK_NEXT_MS, searchRelays, type RelayLane, type RelayLaneEnd } from "./relay-search.ts";

const NEAR = "near", FAR = "far";

/** One search over two relays, with its lanes, a clock moved by hand and what it told. */
function search(options: { readonly mayAsk?: () => boolean } = {}) {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  const lanes: { relay: string; lane: RelayLane; open(value: string): void; end(end: RelayLaneEnd): void }[] = [];
  const told = { away: 0, dropped: [] as string[] };
  const found = searchRelays<string>({
    relays: [NEAR, FAR],
    open: (relay, lane) => {
      const opened = Promise.withResolvers<string>();
      lanes.push({ relay, lane, open: opened.resolve, end: (end) => opened.reject(end) });
      return opened.promise;
    },
    endOf: (error) => error as RelayLaneEnd,
    mayAsk: options.mayAsk ?? (() => true),
    onAway: () => { told.away++; },
    drop: (value) => told.dropped.push(value),
    clock: { now: () => now, setTimeout: (run, ms) => { const timer = { at: now + ms, run }; timers.add(timer); return () => { timers.delete(timer); }; } },
    random: () => 0.5,
  });
  let outcome: unknown = "searching";
  found.then((value) => { outcome = value; }, (error: unknown) => { outcome = { failed: error }; });
  const pass = async (ms: number): Promise<void> => {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      timers.delete(due);
      due.run();
      await settle();
    }
    now = end;
  };
  const settle = async (): Promise<void> => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); };
  return { lanes, told, pass, settle, timers, outcome: () => outcome, asked: () => lanes.map(({ relay }) => relay) };
}

it("does not ask another relay while the first one brings the PC", async () => {
  const f = search();
  await f.pass(ASK_NEXT_MS - 1);
  f.lanes[0]!.lane.reached();
  await f.pass(60_000);
  f.lanes[0]!.open("channel");
  await f.settle();
  expect(f.outcome()).toEqual({ opened: "channel", relay: NEAR });
  expect({ asked: f.asked(), timers: f.timers.size, away: f.told.away }).toEqual({ asked: [NEAR], timers: 0, away: 0 });
});

it("asks the next relay beside one that answers nothing at all, as a relay whose machine is gone does", async () => {
  const f = search();
  await f.pass(ASK_NEXT_MS);
  expect(f.asked()).toEqual([NEAR, FAR]);
  f.lanes[1]!.lane.reached();
  expect(f.lanes[0]!.lane.signal.aborted).toBe(true);
  f.lanes[1]!.open("channel");
  await f.settle();
  expect(f.outcome()).toEqual({ opened: "channel", relay: FAR });
});

it("asks a relay that could not be reached again while the other one waits for the PC, and finds the PC there", async () => {
  const f = search();
  f.lanes[0]!.end("again");
  await f.settle();
  f.lanes[1]!.lane.absent();
  // no relay has the PC and none is left to answer
  expect(f.told.away).toBe(1);
  await f.pass(ASK_AGAIN_MS[0]);
  expect(f.asked()).toEqual([NEAR, FAR, NEAR]);
  f.lanes[2]!.end("again");
  await f.settle();
  await f.pass(ASK_AGAIN_MS[1] - 1);
  expect(f.asked()).toHaveLength(3);
  await f.pass(1);
  f.lanes[3]!.lane.reached();
  f.lanes[3]!.open("channel");
  await f.settle();
  expect(f.outcome()).toEqual({ opened: "channel", relay: NEAR });
  expect({ away: f.told.away, timers: f.timers.size, otherEnded: f.lanes[1]!.lane.signal.aborted }).toEqual({ away: 1, timers: 0, otherEnded: true });
});

it("ends with the wait of the relay that was given it whole, and leaves nothing behind", async () => {
  const f = search();
  f.lanes[0]!.lane.absent();
  f.lanes[1]!.end("again");
  await f.settle();
  f.lanes[0]!.end("away");
  await f.settle();
  expect(f.outcome()).toEqual({ failed: "away" });
  await f.pass(60_000);
  expect({ asked: f.asked(), timers: f.timers.size }).toEqual({ asked: [NEAR, FAR], timers: 0 });
});

it("fails at once when no relay can be reached, so the caller's own pause decides", async () => {
  const f = search();
  f.lanes[0]!.end("again");
  await f.settle();
  f.lanes[1]!.end("again");
  await f.settle();
  expect(f.outcome()).toEqual({ failed: "again" });
  expect(f.timers.size).toBe(0);
});

it("takes what the PC itself answered on one relay as the outcome, and asks no other", async () => {
  const f = search();
  f.lanes[0]!.lane.reached();
  f.lanes[0]!.end("again");
  await f.settle();
  expect(f.outcome()).toEqual({ failed: "again" });
  expect(f.asked()).toEqual([NEAR]);
});

it("asks only the first relay when it may ask no other, and says at once that the PC is away", async () => {
  const f = search({ mayAsk: () => false });
  f.lanes[0]!.lane.absent();
  await f.pass(60_000);
  expect({ asked: f.asked(), away: f.told.away, outcome: f.outcome() }).toEqual({ asked: [NEAR], away: 1, outcome: "searching" });
});

it("lets go of a channel that opened on a relay after another one brought the PC", async () => {
  const f = search();
  f.lanes[0]!.lane.absent();
  f.lanes[1]!.lane.reached();
  f.lanes[0]!.open("late");
  await f.settle();
  expect({ outcome: f.outcome(), dropped: f.told.dropped }).toEqual({ outcome: "searching", dropped: ["late"] });
});
