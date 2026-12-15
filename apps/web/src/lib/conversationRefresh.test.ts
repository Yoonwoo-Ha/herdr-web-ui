import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { ConversationRefresh, INVALIDATION_MS, LIVE_INVALIDATION_MS } from "./conversationRefresh.ts";
import { READ_PENDING_QUIET_MS, ReadPendingRun } from "./readPending.ts";

interface FakeClock {
  advance(ms: number): void;
  pending(): number;
  now(): number;
}

const globals = globalThis as unknown as { window?: unknown };
let savedWindow: PropertyDescriptor | undefined;
let restorePerf: (() => void) | null = null;

function installClock(): FakeClock {
  // a second clock in one test replaces the first, and the window afterEach puts back stays the one before both
  if (restorePerf === null) savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  restorePerf?.();
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const perfSpy = spyOn(performance, "now").mockImplementation(() => now);
  restorePerf = () => { perfSpy.mockRestore(); };
  globals.window = {
    setTimeout(callback: () => void, delay: number): number {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, delay), callback });
      return id;
    },
    clearTimeout(id: number | undefined): void {
      if (id !== undefined) timers.delete(id);
    },
  };
  return {
    advance(ms: number): void {
      const target = now + ms;
      while (true) {
        let earliestId: number | null = null;
        let earliestAt = Infinity;
        for (const [id, entry] of timers) {
          if (entry.at <= target && entry.at < earliestAt) {
            earliestAt = entry.at;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const entry = timers.get(earliestId)!;
        timers.delete(earliestId);
        now = entry.at;
        entry.callback();
      }
      now = target;
    },
    pending(): number {
      return timers.size;
    },
    now(): number {
      return now;
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

afterEach(() => {
  restorePerf?.();
  restorePerf = null;
  if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
  else Reflect.deleteProperty(globalThis, "window");
  savedWindow = undefined;
});

describe("ConversationRefresh live streaming cadence", () => {
  it("defaults to live = false and preserves the 1000ms idle invalidation interval", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });

    refresh.refresh();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(100);
    refresh.invalidate();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(INVALIDATION_MS - 101);
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, INVALIDATION_MS]);

    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("uses LIVE_INVALIDATION_MS (250ms) for push invalidations while live is true", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    refresh.setLive(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });

    refresh.refresh();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(50);
    refresh.invalidate();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(LIVE_INVALIDATION_MS - 51);
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, 250]);

    // Sustained pushes during live streaming coalesce at 250ms intervals.
    for (let step = 0; step < 12; step += 1) {
      clock.advance(50);
      refresh.invalidate();
      await flushMicrotasks();
    }
    expect(starts).toEqual([0, 250, 500, 750]);

    clock.advance(150);
    await flushMicrotasks();
    expect(starts).toEqual([0, 250, 500, 750, 1000]);

    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("reschedules an already-waiting idle invalidation timer promptly when setLive(true) is called", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });

    refresh.refresh();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    // Push arrives while idle: scheduled for t = 1000ms.
    clock.advance(50);
    refresh.invalidate();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    // Turn becomes live at t = 100ms: timer must shorten to fire at t = 250ms.
    clock.advance(50);
    refresh.setLive(true);
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(149);
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, 250]);

    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("drains immediately if setLive(true) is called after LIVE_INVALIDATION_MS has already elapsed", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });

    refresh.refresh();
    await flushMicrotasks();

    // Push arrives while idle at t = 100ms (waiting until t = 1000ms).
    clock.advance(100);
    refresh.invalidate();
    await flushMicrotasks();
    expect(starts).toEqual([0]);

    // At t = 350ms (> 250ms since t = 0), setLive(true) should trigger immediately.
    clock.advance(250);
    refresh.setLive(true);
    await flushMicrotasks();
    expect(starts).toEqual([0, 350]);

    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("restores the 1000ms interval when setLive(false) is called", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    refresh.setLive(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });

    refresh.refresh();
    await flushMicrotasks();

    clock.advance(50);
    refresh.invalidate();
    clock.advance(200);
    await flushMicrotasks();
    expect(starts).toEqual([0, 250]);

    // Streaming ends: subsequent pushes wait the full 1000ms idle interval.
    refresh.setLive(false);
    clock.advance(50);
    refresh.invalidate();
    await flushMicrotasks();

    clock.advance(949);
    await flushMicrotasks();
    expect(starts).toEqual([0, 250]);

    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, 250, 1250]);

    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("keeps the normal read cadence while deltas arrive and resumes fast file reads once they stop", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    refresh.setLive(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });
    refresh.refresh();
    await flushMicrotasks();

    // A delta arrives even while the first fast read is already scheduled.
    clock.advance(50);
    refresh.invalidate();
    clock.advance(50);
    refresh.noteDelta();
    clock.advance(150);
    await flushMicrotasks();
    expect(starts).toEqual([0]);
    clock.advance(500);
    refresh.noteDelta();
    clock.advance(250);
    await flushMicrotasks();
    expect(starts).toEqual([0, 1000]);

    clock.advance(750);
    refresh.invalidate();
    await flushMicrotasks();
    expect(starts).toEqual([0, 1000, 1750]);
    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("keeps POLL_MS (2000ms) and BACKSTOP_MS (10000ms) untouched when live is true", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setLive(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); });

    // Without pushes, polling remains 2000ms even while live.
    refresh.refresh();
    await flushMicrotasks();
    clock.advance(1999);
    await flushMicrotasks();
    expect(starts).toEqual([0]);
    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, 2000]);

    // With pushes, the idle backstop remains 10000ms when no pushes arrive.
    refresh.setPushes(true);
    clock.advance(9999);
    await flushMicrotasks();
    expect(starts).toEqual([0, 2000]);
    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, 2000, 12_000]);

    // Waiting (back-off / stale) suppresses backstop timers even while live.
    refresh.setWaiting(true);
    clock.advance(30_000);
    await flushMicrotasks();
    expect(starts).toEqual([0, 2000, 12_000]);

    refresh.stop();
    expect(clock.pending()).toBe(0);
  });
});

describe("ConversationRefresh: reads the server asks to repeat soon", () => {
  it("reads once soon after a read that asks it, then goes back to the backstop", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(true);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); if (starts.length === 1) refresh.soon(1_000); });
    refresh.refresh();
    await flushMicrotasks();
    clock.advance(1_000);
    await flushMicrotasks();
    expect(starts).toEqual([0, 1_000]);
    clock.advance(9_999);
    await flushMicrotasks();
    expect(starts).toEqual([0, 1_000]);
    clock.advance(1);
    await flushMicrotasks();
    expect(starts).toEqual([0, 1_000, 11_000]);
    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  /** a reader whose first read asks for the next one 1 s after it, as a first pending answer does */
  async function firstAsksSoon(setup: (refresh: ConversationRefresh) => void) {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    setup(refresh);
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); if (starts.length === 1) refresh.soon(1_000); });
    refresh.refresh();
    await flushMicrotasks();
    const at = async (ms: number): Promise<number[]> => {
      clock.advance(ms - clock.now());
      await flushMicrotasks();
      return [...starts];
    };
    return { clock, refresh, at };
  }

  it("keeps a soon read when pushes come on 0.1 s after it was asked (not 10.1 s), and the backstop after it", async () => {
    const { clock, refresh, at } = await firstAsksSoon((refresh) => refresh.setPushes(false));
    await at(100);
    refresh.setPushes(true);
    expect(await at(999)).toEqual([0]);
    expect(await at(1_000)).toEqual([0, 1_000]);
    expect(await at(10_999)).toEqual([0, 1_000]);
    expect(await at(11_000)).toEqual([0, 1_000, 11_000]);
    refresh.stop();
    expect(clock.pending()).toBe(0);
  });

  it("keeps a soon read when pushes go off 0.1 s after it was asked, and the 2 s poll after it", async () => {
    const { refresh, at } = await firstAsksSoon((refresh) => refresh.setPushes(true));
    await at(100);
    refresh.setPushes(false);
    expect(await at(1_000)).toEqual([0, 1_000]);
    expect(await at(3_000)).toEqual([0, 1_000, 3_000]);
    refresh.stop();
  });

  it("keeps a soon read asked while waiting when the wait ends 0.1 s after it (not 10.1 s), and the backstop after it", async () => {
    const { refresh, at } = await firstAsksSoon((refresh) => { refresh.setPushes(true); refresh.setWaiting(true); });
    await at(100);
    refresh.setWaiting(false);
    expect(await at(999)).toEqual([0]);
    expect(await at(1_000)).toEqual([0, 1_000]);
    expect(await at(11_000)).toEqual([0, 1_000, 11_000]);
    refresh.stop();
  });

  it("holds a soon read while waiting, as it holds the backstop, and reads at once when a wait ends past it", async () => {
    const { refresh, at } = await firstAsksSoon((refresh) => { refresh.setPushes(true); refresh.setWaiting(true); });
    expect(await at(5_000)).toEqual([0]);
    refresh.setWaiting(false);
    expect(await at(5_000)).toEqual([0, 5_000]);
    expect(await at(15_000)).toEqual([0, 5_000, 15_000]);
    refresh.stop();
  });

  it("keeps a soon read's time through a wait that begins and ends before it", async () => {
    const { refresh, at } = await firstAsksSoon((refresh) => refresh.setPushes(true));
    await at(100);
    refresh.setWaiting(true);
    await at(200);
    refresh.setWaiting(false);
    expect(await at(999)).toEqual([0]);
    expect(await at(1_000)).toEqual([0, 1_000]);
    refresh.stop();
  });

  it("drops a soon read with the reader: a new pane or a stop starts none", async () => {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    const starts: number[] = [];
    refresh.setRead(async () => { starts.push(performance.now()); refresh.soon(1_000); });
    refresh.refresh();
    await flushMicrotasks();
    refresh.stop();
    clock.advance(5_000);
    await flushMicrotasks();
    expect(starts).toEqual([0]);
    expect(clock.pending()).toBe(0);
  });

  /**
   * A run of 503 conversation_read_pending answers as the chat reads them (useConversationReads): each answer asks the
   * run (ReadPendingRun) for an early next read, and the chat alarms once the run stops waiting. `answerMs` is how long
   * each answer takes; `pushEvery` a push invalidation that often, `pushAt` one at each of those times; `early`
   * false reads as the chat did before, for the push-only count.
   */
  async function pendingRun({ pushes, live = false, answerMs = 0, pushEvery = null, pushAt = [], early = true, until, step = 10 }: { pushes: boolean; live?: boolean; answerMs?: number; pushEvery?: number | null; pushAt?: number[]; early?: boolean; until: number; step?: number }) {
    const clock = installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(pushes);
    refresh.setLive(live);
    const run = new ReadPendingRun();
    const reads: number[] = [];
    const seen: { alarmAt: number | null } = { alarmAt: null };
    // each answer comes `answerMs` after its read, on the fake clock
    const answers: { at: number; answer: () => void }[] = [];
    refresh.setRead(async () => {
      reads.push(performance.now());
      const epoch = run.epoch;
      if (answerMs > 0) await new Promise<void>((answer) => { answers.push({ at: performance.now() + answerMs, answer }); });
      const answer = run.failed(performance.now(), epoch);
      if (answer === null) return;
      if (early && answer.retryIn !== null) refresh.soon(answer.retryIn);
      if (seen.alarmAt === null && !answer.waits) seen.alarmAt = performance.now();
    });
    refresh.refresh();
    await flushMicrotasks();
    for (let at = 0; at < until; at += step) {
      if ((pushEvery !== null && at > 0 && at % pushEvery === 0) || pushAt.includes(at)) {
        refresh.invalidate();
        await flushMicrotasks();
      }
      clock.advance(step);
      for (const due of answers.filter((each) => each.at <= clock.now())) { answers.splice(answers.indexOf(due), 1); due.answer(); }
      await flushMicrotasks();
    }
    refresh.stop();
    return { reads, alarmAt: seen.alarmAt };
  }

  it("without pushes: early reads at 1 s and 2 s, then the 2 s poll (1 read more than before in a minute); the alarm as the run turns 2 s old with its third answer", async () => {
    const minute = 60_000 - 50;
    const { reads, alarmAt } = await pendingRun({ pushes: false, until: minute, step: 50 });
    expect(reads.slice(0, 5)).toEqual([0, 1_000, 2_000, 4_000, 6_000]);
    expect(reads.length).toBe(31);
    expect((await pendingRun({ pushes: false, until: minute, step: 50, early: false })).reads.length).toBe(30);
    expect(alarmAt).toBe(READ_PENDING_QUIET_MS);
  });

  it("with pushes and none arriving: early reads at 1 s and 2 s, then the 10 s backstop: 2 reads more than before in a minute", async () => {
    const minute = 60_000 - 50;
    const { reads, alarmAt } = await pendingRun({ pushes: true, until: minute, step: 50 });
    expect(reads.slice(0, 4)).toEqual([0, 1_000, 2_000, 12_000]);
    expect(reads.length).toBe(8);
    expect((await pendingRun({ pushes: true, until: minute, step: 50, early: false })).reads.length).toBe(6);
    expect(alarmAt).toBe(READ_PENDING_QUIET_MS);
  });

  it("with pushes at 0.26, 0.52 and 0.78 s that then stop: read again as the quiet time ends, not at the backstop (10.78 s)", async () => {
    const { reads, alarmAt } = await pendingRun({ pushes: true, live: true, pushAt: [260, 520, 780], until: 15_000 });
    // the read due at 2 s waits two live beats (0.5 s) after the one at 1.78 s
    expect(reads).toEqual([0, 260, 520, 780, 1_780, 2_280, 12_280]);
    expect(alarmAt).toBe(2_280);
  });

  it("with pushes every 250 ms that stop at 1.75 s: read again 0.5 s later, not at the backstop", async () => {
    const pushAt = Array.from({ length: 7 }, (_, n) => (n + 1) * 250);
    const { reads, alarmAt } = await pendingRun({ pushes: true, live: true, pushAt, until: 15_000 });
    expect(reads).toEqual([0, ...pushAt, 2_250, 12_250]);
    expect(alarmAt).toBe(2_250);
  });

  it("with pushes every 250 ms while live: the third answer at 0.5 s, the alarm still at 2 s, and not one read more than the pushes bring", async () => {
    const run = await pendingRun({ pushes: true, live: true, pushEvery: 250, until: 5_000 });
    expect(run.reads.slice(0, 3)).toEqual([0, 250, 500]);
    expect(run.alarmAt).toBe(READ_PENDING_QUIET_MS);
    expect(run.reads).toEqual((await pendingRun({ pushes: true, live: true, pushEvery: 250, until: 5_000, early: false })).reads);
  });

  it("with answers that take 3 s each: early reads 1 s after each answer until the third, which alarms", async () => {
    const { reads, alarmAt } = await pendingRun({ pushes: true, answerMs: 3_000, until: 20_000, step: 50 });
    expect(reads.slice(0, 3)).toEqual([0, 4_000, 8_000]);
    expect(alarmAt).toBe(11_000);
  });
});
