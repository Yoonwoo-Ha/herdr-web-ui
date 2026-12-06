import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { ConversationRefresh, INVALIDATION_MS, LIVE_INVALIDATION_MS } from "./conversationRefresh.ts";

interface FakeClock {
  advance(ms: number): void;
  pending(): number;
  now(): number;
}

const globals = globalThis as unknown as { window?: unknown };
let savedWindow: PropertyDescriptor | undefined;
let restorePerf: (() => void) | null = null;

function installClock(): FakeClock {
  savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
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
