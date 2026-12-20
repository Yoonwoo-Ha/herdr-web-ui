import { afterEach, describe, expect, jest, test } from "bun:test";
import { WriteQueue } from "./writeQueue.ts";

afterEach(() => {
  jest.useRealTimers();
});

describe("WriteQueue DEC 2026 synchronized output hold", () => {
  test("extends hold while new bytes are parsed during an active update, up to the 12s cap", () => {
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
      parse: (data, cb) => {
        if (data === "OPEN") {
          sync = true;
          queue.hold(true);
        } else if (data === "CLOSE") {
          sync = false;
          queue.hold(false);
        }
        cb?.();
      },
    });

    queue.push("OPEN", undefined);
    queue.drainWrites();
    expect(sync).toBe(true);

    // Bytes arrive every 600ms; the hold extends past the initial 1000ms without releasing.
    for (let i = 0; i < 4; i++) {
      jest.advanceTimersByTime(600);
      queue.push(`CHUNK-${i}`, undefined);
      queue.drainWrites();
      expect(sync).toBe(true);
      expect(released).toBe(0);
    }

    // Even under continuous chunks, the 12s hard cap eventually releases the hold.
    for (let i = 0; i < 20 && sync; i++) {
      jest.advanceTimersByTime(600);
      if (!sync) break;
      queue.push(`CAP-${i}`, undefined);
      queue.drainWrites();
    }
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
});
