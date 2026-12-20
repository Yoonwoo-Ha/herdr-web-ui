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

  test("extends the quiet window while redraw chunks keep arriving and respects RTT", () => {
    jest.useFakeTimers();
    let sync = false;
    let released = 0;
    const queue = new WriteQueue({
      parsing: () => true,
      syncOutput: () => sync,
      srttMs: () => 800, // quiet window = max(1000, 1.5 * 800 + 50) = 1250ms
      releaseHold: () => {
        sync = false;
        released++;
      },
      parse: (data) => {
        if (data === "OPEN") {
          sync = true;
          queue.hold(true);
        } else if (data === "CLOSE") {
          sync = false;
          queue.hold(false);
        }
      },
    });

    queue.push("OPEN", undefined);
    queue.drainWrites();
    expect(sync).toBe(true);

    // Chunks arrive every 700ms across 2800ms (> 1000ms baseline) without tearing.
    for (let i = 0; i < 4; i++) {
      jest.advanceTimersByTime(700);
      queue.push(`CHUNK_${i}`, undefined);
      queue.drainWrites();
      expect(released).toBe(0);
      expect(sync).toBe(true);
    }

    // Silence past the 1250ms RTT-scaled quiet window still releases an abandoned block.
    jest.advanceTimersByTime(1249);
    expect(released).toBe(0);
    jest.advanceTimersByTime(1);
    expect(released).toBe(1);
    expect(sync).toBe(false);
    queue.dispose();
  });

  test("enforces the 20s hard ceiling on an endlessly streaming unclosed synchronized block over a slow link", () => {
    jest.useFakeTimers();
    let sync = false;
    let released = 0;
    const queue = new WriteQueue({
      parsing: () => true,
      syncOutput: () => sync,
      srttMs: () => 300,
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

    queue.push("OPEN", undefined);
    queue.drainWrites();
    for (let elapsed = 0; elapsed < 19_500; elapsed += 500) {
      jest.advanceTimersByTime(500);
      queue.push("MORE", undefined);
      queue.drainWrites();
      expect(released).toBe(0);
    }
    jest.advanceTimersByTime(500);
    expect(released).toBe(1);
    expect(sync).toBe(false);
    queue.dispose();
  });

  test("keeps the strict 1s deadline on fast links even while chunks keep arriving", () => {
    jest.useFakeTimers();
    let sync = false;
    let released = 0;
    const queue = new WriteQueue({
      parsing: () => true,
      syncOutput: () => sync,
      srttMs: () => 40,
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

    queue.push("OPEN", undefined);
    queue.drainWrites();
    for (let i = 0; i < 4; i++) {
      jest.advanceTimersByTime(200);
      queue.push("MORE", undefined);
      queue.drainWrites();
      expect(released).toBe(0);
    }
    jest.advanceTimersByTime(200);
    expect(released).toBe(1);
    expect(sync).toBe(false);
    queue.dispose();
  });
});
