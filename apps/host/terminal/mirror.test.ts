import { afterEach, describe, expect, it, jest } from "bun:test";
import { HerdrError } from "../herdr/client.ts";
import { MIRROR_MAX_CONCURRENT, MirrorReadScheduler, MirrorSession } from "./mirror.ts";

const sessions: MirrorSession[] = [];
const deferredReleases: (() => void)[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.kill();
  for (const release of deferredReleases.splice(0)) release();
  jest.useRealTimers();
});

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await flushMicrotasks();
}

describe("MirrorSession backpressure, pause, and recovery (#5616)", () => {
  it("bounds concurrent in-flight reads across 32 slow mirrored panes and recovers cleanly once latency drops", async () => {
    jest.useFakeTimers();
    const paneCount = 32;
    let inFlight = 0;
    let peakInFlight = 0;
    let slow = true;
    const screens = Array.from({ length: paneCount }, (_, i) => `pane-${i}-initial`);
    const latest = Array.from({ length: paneCount }, () => "");
    const pendingReads: { resolve: () => void }[] = [];

    for (let i = 0; i < paneCount; i++) {
      const session = new MirrorSession({
        paneId: `pane-${i}`,
        cols: 80,
        rows: 24,
        activeMs: 15,
        idleMs: 40,
        read: async () => {
          inFlight++;
          if (inFlight > peakInFlight) peakInFlight = inFlight;
          try {
            if (slow) {
              const gate = Promise.withResolvers<void>();
              const release = () => gate.resolve();
              pendingReads.push({ resolve: release });
              deferredReleases.push(release);
              await gate.promise;
            }
            return screens[i]!;
          } finally {
            inFlight--;
          }
        },
        write: async () => {},
        mark: () => 0,
        onData: (frame) => { latest[i] = frame; },
        onExit: () => {},
      });
      sessions.push(session);
    }

    await flushMicrotasks();
    expect(inFlight).toBe(MIRROR_MAX_CONCURRENT);
    expect(peakInFlight).toBe(MIRROR_MAX_CONCURRENT);

    // Event-loop macrotasks are not starved while slow mirror reads are queued and draining.
    let macrotaskRan = false;
    setTimeout(() => { macrotaskRan = true; }, 0);

    for (let step = 0; step < 64 && !latest.every((frame, i) => frame.includes(`pane-${i}-initial`)); step++) {
      for (const item of pendingReads.splice(0)) item.resolve();
      await flushMicrotasks();
      await advance(0);
    }

    expect(macrotaskRan).toBe(true);
    expect(latest.every((frame, i) => frame.includes(`pane-${i}-initial`))).toBe(true);
    expect(peakInFlight).toBeLessThanOrEqual(MIRROR_MAX_CONCURRENT);

    // Drop latency and update every pane: all 32 panes recover and deliver fresh screens.
    slow = false;
    for (const item of pendingReads.splice(0)) item.resolve();
    for (let i = 0; i < paneCount; i++) screens[i] = `pane-${i}-recovered`;

    for (let step = 0; step < 40 && !latest.every((frame, i) => frame.includes(`pane-${i}-recovered`)); step++) {
      await advance(25);
    }

    expect(latest.every((frame, i) => frame.includes(`pane-${i}-recovered`))).toBe(true);
    expect(peakInFlight).toBeLessThanOrEqual(MIRROR_MAX_CONCURRENT);
  });

  it("never stacks concurrent reads on one slow pane across repeated pokes and delivers the follow-up screen", async () => {
    jest.useFakeTimers();
    let inFlight = 0;
    let peak = 0;
    let reads = 0;
    const firstGate = Promise.withResolvers<void>();
    deferredReleases.push(() => firstGate.resolve());
    let screen = "before";
    const frames: string[] = [];

    const session = new MirrorSession({
      paneId: "single-pane",
      cols: 80,
      rows: 24,
      activeMs: 20,
      idleMs: 60,
      echoMs: 5,
      read: async () => {
        reads++;
        inFlight++;
        if (inFlight > peak) peak = inFlight;
        try {
          if (reads === 1) await firstGate.promise;
          return screen;
        } finally {
          inFlight--;
        }
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    await flushMicrotasks();
    expect(reads).toBe(1);
    expect(peak).toBe(1);

    screen = "after-pokes";
    session.poke();
    session.poke();
    session.poke();
    await advance(50);
    expect(reads).toBe(1);
    expect(peak).toBe(1);

    firstGate.resolve();
    await flushMicrotasks();
    await advance(5);
    expect(frames.some((frame) => frame.includes("after-pokes"))).toBe(true);
    expect(peak).toBe(1);
  });

  it("stops issuing pane reads while paused and resumes screen delivery immediately on resume", async () => {
    jest.useFakeTimers();
    let reads = 0;
    let screen = "initial";
    const frames: string[] = [];

    const session = new MirrorSession({
      paneId: "pause-pane",
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 30,
      echoMs: 5,
      read: async () => {
        reads++;
        return screen;
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    await flushMicrotasks();
    expect(frames.some((frame) => frame.includes("initial"))).toBe(true);
    session.pause();
    const readsAtPause = reads;
    screen = "updated-while-paused";
    session.poke();
    await advance(300);
    expect(reads).toBe(readsAtPause);

    session.resume();
    await flushMicrotasks();
    expect(frames.some((frame) => frame.includes("updated-while-paused"))).toBe(true);
    expect(reads).toBeGreaterThan(readsAtPause);
  });

  it("backs off on transient timeout errors and recovers cleanly once reads succeed again", async () => {
    jest.useFakeTimers();
    let reads = 0;
    let fail = true;
    let exited = false;
    const readTimes: number[] = [];
    const frames: string[] = [];

    const session = new MirrorSession({
      paneId: "timeout-pane",
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 25,
      echoMs: 5,
      read: async () => {
        reads++;
        readTimes.push(Date.now());
        if (fail) throw new HerdrError("timeout", "herdr pane.read timed out");
        return "recovered-after-timeout";
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => { exited = true; },
    });
    sessions.push(session);

    await flushMicrotasks();
    expect(reads).toBe(1);
    await advance(24);
    expect(reads).toBe(1);
    await advance(1);
    expect(reads).toBe(2);
    // Second retry backs off exponentially (50ms > 25ms).
    await advance(49);
    expect(reads).toBe(2);
    await advance(1);
    expect(reads).toBe(3);
    expect(exited).toBe(false);
    expect(readTimes[2]! - readTimes[1]!).toBeGreaterThan(readTimes[1]! - readTimes[0]!);

    fail = false;
    session.poke();
    await advance(5);
    expect(frames.some((frame) => frame.includes("recovered-after-timeout"))).toBe(true);
    expect(exited).toBe(false);
  });

  it("issues zero pane reads for unwatched panes (startPaused / hasViewers) and delivers immediately once a viewer returns", async () => {
    jest.useFakeTimers();
    let watching = false;
    let reads = 0;
    let screen = "first-viewer";
    const frames: string[] = [];

    const session = new MirrorSession({
      paneId: "unwatched-pane",
      startPaused: true,
      hasViewers: () => watching,
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 30,
      echoMs: 5,
      read: async () => {
        reads++;
        return screen;
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    // Calling resume() while hasViewers() is still false must not start polling.
    session.resume();
    session.poke();
    await advance(300);
    expect(reads).toBe(0);
    expect(frames).toEqual([]);

    // Viewer attaches and resumes.
    watching = true;
    session.resume();
    await flushMicrotasks();
    expect(frames.some((frame) => frame.includes("first-viewer"))).toBe(true);

    // Viewer disappears: polling stops automatically with zero further reads.
    watching = false;
    const readsAfterLeaving = reads;
    screen = "after-reconnect";
    await advance(500);
    expect(reads).toBe(readsAfterLeaving);

    // Reconnecting viewer joins and resumes delivery immediately.
    watching = true;
    session.resume();
    await flushMicrotasks();
    expect(frames.some((frame) => frame.includes("after-reconnect"))).toBe(true);
    expect(reads).toBeGreaterThan(readsAfterLeaving);
  });

  it("reschedules polling if resume() runs while a started read is skipped after pause()", async () => {
    jest.useFakeTimers();
    let sizeStarted = false;
    let reads = 0;
    const sizeGate = Promise.withResolvers<{ cols: number; rows: number } | null>();
    deferredReleases.push(() => sizeGate.resolve(null));
    const frames: string[] = [];

    const session = new MirrorSession({
      paneId: "skip-resume-race",
      cols: 80,
      rows: 24,
      activeMs: 15,
      idleMs: 30,
      sizeMs: 0,
      size: async () => {
        sizeStarted = true;
        return await sizeGate.promise;
      },
      read: async () => {
        reads++;
        return "after-skip-resume";
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { frames.push(frame); },
      onExit: () => {},
    });
    sessions.push(session);

    await flushMicrotasks();
    expect(sizeStarted).toBe(true);
    expect(reads).toBe(0);

    // Pause while the started work callback is awaiting size(), so the callback returns { skipped: true }.
    session.pause();
    sizeGate.resolve({ cols: 80, rows: 24 });
    // Let size() resolve and the work callback hit `if (this.paused) return { skipped: true }`, then resume()
    // before readOnce()'s handle.promise continuation settles.
    await Promise.resolve();
    session.resume();

    await advance(0);
    expect(reads).toBe(1);
    expect(frames.some((frame) => frame.includes("after-skip-resume"))).toBe(true);
  });

  it("promotes a still-queued read to urgent priority on poke() ahead of normal panes", async () => {
    jest.useFakeTimers();
    const scheduler = new MirrorReadScheduler({ maxConcurrent: 1 });
    const blockerGate = Promise.withResolvers<string>();
    deferredReleases.push(() => blockerGate.resolve("blocker"));
    const order: string[] = [];
    let pokedReads = 0;
    const pokedFrames: string[] = [];

    const blocker = new MirrorSession({
      paneId: "blocker",
      scheduler,
      cols: 80,
      rows: 24,
      activeMs: 50,
      idleMs: 100,
      read: async () => {
        order.push("blocker");
        return await blockerGate.promise;
      },
      write: async () => {},
      mark: () => 0,
      onData: () => {},
      onExit: () => {},
    });
    const normal = new MirrorSession({
      paneId: "normal",
      scheduler,
      cols: 80,
      rows: 24,
      activeMs: 50,
      idleMs: 100,
      read: async () => {
        order.push("normal");
        return "normal-screen";
      },
      write: async () => {},
      mark: () => 0,
      onData: () => {},
      onExit: () => {},
    });
    const poked = new MirrorSession({
      paneId: "poked",
      scheduler,
      cols: 80,
      rows: 24,
      activeMs: 50,
      idleMs: 100,
      echoMs: 5,
      read: async () => {
        pokedReads++;
        order.push("poked");
        return "poked-screen";
      },
      write: async () => {},
      mark: () => 0,
      onData: (frame) => { pokedFrames.push(frame); },
      onExit: () => {},
    });
    sessions.push(blocker, normal, poked);

    await flushMicrotasks();
    expect(scheduler.inFlight).toBe(1);
    expect(scheduler.queued).toBe(2);

    // Poke while poked's read is still waiting in normalQueue behind normal.
    poked.poke();

    blockerGate.resolve("blocker-done");
    await flushMicrotasks();
    await advance(0);
    await advance(0);

    expect(order).toEqual(["blocker", "poked", "normal"]);
    expect(pokedFrames.some((frame) => frame.includes("poked-screen"))).toBe(true);
    // Because the queued read was promoted before running, it must not schedule an extra echo read at 5ms.
    await advance(10);
    expect(pokedReads).toBe(1);
  });

  it("cancels queued reads when paused before a scheduler slot opens and prioritizes urgent pokes", async () => {
    const scheduler = new MirrorReadScheduler({ maxConcurrent: 1 });
    const blocker = Promise.withResolvers<string>();
    deferredReleases.push(() => blocker.resolve("released"));
    const order: string[] = [];

    const first = scheduler.enqueue(async () => {
      order.push("first");
      return await blocker.promise;
    }, { key: "p1" });

    const cancelled = scheduler.enqueue(async () => {
      order.push("cancelled");
      return "should-not-run";
    }, { key: "p2" });

    const normal = scheduler.enqueue(async () => {
      order.push("normal");
      return "normal-done";
    }, { key: "p3" });

    // Coalescing a duplicate key while queued cancels the earlier queued entry and inherits urgency.
    const coalescedOld = scheduler.enqueue(async () => {
      order.push("coalesced-old");
      return "stale";
    }, { key: "p4" });
    const coalescedNew = scheduler.enqueue(async () => {
      order.push("urgent-p4");
      return "fresh";
    }, { key: "p4", urgent: true });

    expect(scheduler.inFlight).toBe(1);
    expect(cancelled.cancelQueued()).toBe(true);
    expect(await cancelled.promise).toEqual({ cancelled: true });
    expect(await coalescedOld.promise).toEqual({ cancelled: true });

    blocker.resolve("first-done");
    expect(await first.promise).toEqual({ cancelled: false, value: "first-done" });
    expect(await coalescedNew.promise).toEqual({ cancelled: false, value: "fresh" });
    expect(await normal.promise).toEqual({ cancelled: false, value: "normal-done" });
    expect(order).toEqual(["first", "urgent-p4", "normal"]);
    expect(scheduler.inFlight).toBe(0);
    expect(scheduler.queued).toBe(0);
    expect(MIRROR_MAX_CONCURRENT).toBe(4);
  });
});
