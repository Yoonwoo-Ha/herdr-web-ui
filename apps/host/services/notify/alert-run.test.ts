import { describe, expect, it } from "bun:test";

import { handClock } from "./alert-clock.fake.ts";
import { AlertRun, type AlertTry, type AlertTryNow, RETRY_AFTER_MAX_MS } from "./alert-run.ts";

function alert(options: { retries?: number[]; heldUntil?: number; answers?: (AlertTry<string> | ((now: AlertTryNow) => AlertTry<string>))[] } = {}) {
  const clock = handClock();
  const tries: { at: number; to: readonly string[]; first: boolean; overtime: boolean }[] = [];
  const state = { inUse: false, standing: true, about: "question" as unknown, over: 0, further: 0 };
  const answers = [...options.answers ?? []];
  const run = new AlertRun<string>({
    clock, retries: options.retries ?? [10, 20, 30], ...(options.heldUntil === undefined ? {} : { heldUntil: options.heldUntil }),
    inUse: () => state.inUse, standing: () => state.standing, about: () => state.about,
    send: (to, now) => {
      tries.push({ at: clock.now(), to, first: now.first, overtime: now.overtime });
      const answer = answers.shift() ?? [];
      return Promise.resolve(typeof answer === "function" ? answer(now) : answer);
    },
    track: () => { state.further += 1; },
    over: () => { state.over += 1; },
  });
  return { clock, tries, state, run, times: () => tries.map(({ at }) => at) };
}

const again = (to: string, after = 0) => ({ to, after });

describe("one alert's tries", () => {
  it("goes out after its delay, once, and is over", async () => {
    const { clock, run, state, times } = alert();
    void run.start(["a", "b"], 5);
    await clock.to(4);
    expect(times()).toEqual([]);
    await clock.to(1_000);
    expect(times()).toEqual([5]);
    expect([state.over, state.further, clock.waiting()]).toEqual([1, 0, 0]);
  });

  it("tries a device again after each delay in turn, then gives up", async () => {
    const { clock, run, state, tries } = alert({ answers: [[again("b")], [again("b")], [again("b")], [again("b")]] });
    void run.start(["a", "b"]);
    await clock.to(10_000);
    expect(tries).toEqual([
      { at: 0, to: ["a", "b"], first: true, overtime: false }, { at: 10, to: ["b"], first: false, overtime: false },
      { at: 30, to: ["b"], first: false, overtime: false }, { at: 60, to: ["b"], first: false, overtime: false },
    ]);
    expect(state.over).toBe(1);
  });

  it("resolves its start once the first try is over, and tells of each further one", async () => {
    const { clock, run, state } = alert({ answers: [[again("a")]] });
    let started = false;
    void run.start(["a"]).then(() => { started = true; });
    await clock.to(0);
    expect([started, state.over, state.further]).toEqual([true, 0, 0]);
    await clock.to(10);
    expect([state.over, state.further]).toEqual([1, 1]);
  });

  it("waits for each device as long as its own push service asks, and not beyond an hour", async () => {
    const { clock, run, tries } = alert({ answers: [[again("busy", 500), again("quick"), again("never", RETRY_AFTER_MAX_MS + 1)]] });
    void run.start(["busy", "quick", "never"]);
    await clock.to(10 * RETRY_AFTER_MAX_MS);
    expect(tries.slice(1).map(({ at, to }) => [at, ...to])).toEqual([[10, "quick"], [500, "busy"]]);
  });

  it("tries for an hour after the first failure at most, however often the push service asks for more", async () => {
    const half = RETRY_AFTER_MAX_MS / 2;
    const { clock, run, state, times } = alert({ answers: [[again("busy", half)], [again("busy", half)], [again("busy", half)]] });
    void run.start(["busy"], 5);
    await clock.to(10 * RETRY_AFTER_MAX_MS);
    expect(times()).toEqual([5, 5 + half, 5 + 2 * half]);
    expect([state.over, clock.waiting()]).toEqual([1, 0]);
  });

  it("does not repeat what is no longer so", async () => {
    const { clock, run, state, times } = alert({ answers: [[again("a")]] });
    void run.start(["a"]);
    await clock.to(5);
    state.about = "the next question";
    await clock.to(1_000);
    expect(times()).toEqual([0]);
    expect(state.over).toBe(1);
  });

  it("measures that from its first try, not from before it", async () => {
    const { clock, run, state, times } = alert({ answers: [[again("a")]] });
    void run.start(["a"], 5);
    state.about = "a queued turn that began meanwhile";
    await clock.to(1_000);
    expect(times()).toEqual([5, 15]);
  });

  it("stops at once when it is called off, whatever it waits for", async () => {
    for (const at of [2, 7]) {
      const { clock, run, state, times } = alert({ answers: [[again("a"), again("b", 100)]] });
      void run.start(["a", "b"], 5);
      await clock.to(at);
      run.cancel();
      expect(clock.waiting()).toBe(0);
      await clock.to(1_000);
      expect(times()).toEqual(at === 2 ? [] : [5]);
      expect(state.over).toBe(1);
    }
  });

  it("does not follow up on a try that was called off while it was under way", async () => {
    const { clock, run, times } = alert({ answers: [() => { run.cancel(); return [again("a")]; }] });
    void run.start(["a"]);
    await clock.to(1_000);
    expect(times()).toEqual([0]);
  });

  it("is over, not lost, when a try throws", async () => {
    const { clock, run, state } = alert({ answers: [() => { throw new Error("no key"); }] });
    await run.start(["a"]);
    await clock.to(1_000);
    expect([state.over, clock.waiting()]).toEqual([1, 0]);
  });
});

describe("an alert while a window is in use", () => {
  it("is dropped where nothing says how long to hold it", async () => {
    const { clock, run, state, times } = alert();
    state.inUse = true;
    void run.start(["a"], 5);
    await clock.to(1_000);
    expect(times()).toEqual([]);
    expect(state.over).toBe(1);
  });

  it("is held, then goes out in overtime", async () => {
    const { clock, run, state, tries } = alert({ heldUntil: 300 });
    state.inUse = true;
    void run.start(["a"], 5);
    await clock.to(299);
    expect(tries).toEqual([]);
    await clock.to(300);
    expect(tries).toEqual([{ at: 300, to: ["a"], first: true, overtime: true }]);
  });

  it("holds a further try as well, and knows when the time to hold is past", async () => {
    const { clock, run, state, tries } = alert({ heldUntil: 25, answers: [[again("a")], [again("a")]] });
    void run.start(["a"]);
    await clock.to(5);
    state.inUse = true;
    await clock.to(1_000);
    expect(tries.map(({ at, first, overtime }) => [at, first, overtime])).toEqual([[0, true, false], [25, false, true], [45, false, true]]);
  });

  it("drops what waits past its due time when a roster says it is over, and not the first wait", async () => {
    const early = alert({ answers: [[again("a")]] });
    void early.run.start(["a"], 5);
    early.run.dropLate();
    await early.clock.to(1_000);
    expect(early.times()).toEqual([5, 15]);

    const held = alert({ heldUntil: 300 });
    held.state.inUse = true;
    void held.run.start(["a"], 5);
    await held.clock.to(10);
    held.run.dropLate();
    await held.clock.to(1_000);
    expect(held.times()).toEqual([]);

    const failed = alert({ answers: [[again("a")]] });
    void failed.run.start(["a"], 5);
    await failed.clock.to(10);
    failed.run.dropLate();
    await failed.clock.to(1_000);
    expect(failed.times()).toEqual([5]);
  });

  it("tells a try in overtime that a roster ended it meanwhile, and lets the first one speak", async () => {
    const seen: boolean[] = [];
    const answer = (now: AlertTryNow): AlertTry<string> => { run.dropLate(); seen.push(now.stopped()); return []; };
    const { clock, run, state } = alert({ heldUntil: 300, answers: [answer, answer] });
    void run.start(["a"]);
    await clock.to(1);
    const late = alert({ heldUntil: 300, answers: [(now) => { late.run.dropLate(); seen.push(now.stopped()); return []; }] });
    late.state.inUse = true;
    void late.run.start(["a"]);
    await late.clock.to(300);
    expect(seen).toEqual([false, true]);
    expect(state.over).toBe(1);
  });
});
