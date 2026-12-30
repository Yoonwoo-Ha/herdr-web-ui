import { afterEach, describe, expect, jest, test } from "bun:test";
import { WriteQueue } from "./writeQueue.ts";

afterEach(() => {
  jest.useRealTimers();
});

describe("WriteQueue DEC 2026 synchronized output hold", () => {
  test("a close and a fresh open queued at the deadline give only the new block another second", () => {
    jest.useFakeTimers();
    let sync = false;
    let released = 0;
    const queue = new WriteQueue({
      parsing: () => true,
      syncOutput: () => sync,
      releaseHold: () => {
        sync = false;
        released++;
      },
      parse: (data) => {
        // The close and the next open can share one PTY read.
        if (data === "CLOSE OPEN") queue.hold(false);
        sync = true;
        queue.hold(true);
      },
    });

    queue.push("OPEN", undefined);
    queue.drainWrites();
    expect(sync).toBe(true);

    jest.advanceTimersByTime(999);
    queue.push("CLOSE OPEN", undefined);
    jest.advanceTimersByTime(1000);
    expect(sync).toBe(true);
    expect(released).toBe(0);
    jest.advanceTimersByTime(1);
    expect(sync).toBe(false);
    expect(released).toBe(1);
    queue.dispose();
  });

  test("defers once by one task when the hold timer fires >50ms late behind a main-thread stall", () => {
    const timers: { id: number; fn: () => void; delay: number }[] = [];
    let nextId = 1;
    let now = 1000;
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const origNow = performance.now.bind(performance);
    globalThis.setTimeout = ((fn: () => void, delay = 0) => {
      const id = nextId++;
      timers.push({ id, fn, delay });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      const index = timers.findIndex((t) => t.id === (id as unknown as number));
      if (index >= 0) timers.splice(index, 1);
    }) as typeof clearTimeout;
    performance.now = () => now;

    try {
      let sync = true;
      let released = 0;
      const queue = new WriteQueue({
        parsing: () => true,
        syncOutput: () => sync,
        releaseHold: () => {
          sync = false;
          released++;
        },
        parse: () => {},
      });

      queue.hold(true);
      expect(timers).toHaveLength(1);
      // Simulate a 200ms main-thread stall past the 1000ms deadline.
      now = 2200;
      const first = timers.shift()!;
      first.fn();
      // Re-deferred once by a 0ms task instead of releasing immediately.
      expect(released).toBe(0);
      expect(timers).toHaveLength(1);
      expect(timers[0]!.delay).toBe(0);

      // On the deferred task (still open), it now releases.
      const second = timers.shift()!;
      second.fn();
      expect(released).toBe(1);
      expect(sync).toBe(false);
      queue.dispose();
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      performance.now = origNow;
    }
  });

  test.each([
    // RTT, gap between redraws, number of redraws, time from the last redraw to release.
    ["extends the quiet window on a slow link", 800, 700, 4, 1250],
    ["caps a continuous redraw on a slow link at 20 s", 300, 500, 39, 500],
    ["keeps the 1 s deadline on a fast link", 40, 200, 4, 200],
  ] as const)("%s", (_case, rtt, gap, chunks, remaining) => {
    jest.useFakeTimers();
    let sync = false;
    let released = 0;
    const queue = new WriteQueue({
      parsing: () => true,
      syncOutput: () => sync,
      srttMs: () => rtt,
      releaseHold: () => {
        sync = false;
        released++;
      },
      parse: (data) => {
        if (data === "OPEN") {
          sync = true;
          queue.hold(true);
        }
      },
    });

    try {
      queue.push("OPEN", undefined);
      queue.drainWrites();
      expect(sync).toBe(true);
      for (let i = 0; i < chunks; i++) {
        jest.advanceTimersByTime(gap);
        queue.push(`CHUNK_${i}`, undefined);
        queue.drainWrites();
        expect(released).toBe(0);
        expect(sync).toBe(true);
      }
      jest.advanceTimersByTime(remaining - 1);
      expect(released).toBe(0);
      jest.advanceTimersByTime(1);
      expect(released).toBe(1);
      expect(sync).toBe(false);
    } finally {
      queue.dispose();
    }
  });
});
