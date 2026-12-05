import { describe, expect, it } from "bun:test";
import { TestClock } from "../server/relay/test-helpers.ts";
import { startWakeDetector, WAKE_CHECK_MS, WAKE_JUMP_MS } from "./relay-wake.ts";

describe("relay OS sleep/wake detector", () => {
  it("fires when wall time jumps ahead of monotonic time past the jump threshold", () => {
    const clock = new TestClock();
    let wall = 1_000_000;
    let wakes = 0;
    const detector = startWakeDetector({ clock, wallNow: () => wall, onWake: () => { wakes++; } });

    // Normal ticks advance both clocks together: no wake fired.
    for (let i = 0; i < 4; i++) {
      wall += WAKE_CHECK_MS;
      clock.advance(WAKE_CHECK_MS);
    }
    expect(wakes).toBe(0);

    // Monotonic clock pauses during OS sleep while wall clock jumps 30 s.
    wall += 30_000;
    clock.advance(WAKE_CHECK_MS);
    expect(wakes).toBe(1);

    // Subsequent normal tick does not fire again.
    wall += WAKE_CHECK_MS;
    clock.advance(WAKE_CHECK_MS);
    expect(wakes).toBe(1);

    detector.stop();
    expect(clock.tasks.size).toBe(0);
  });

  it("fires when a single check timer oversleeps on a monotonic clock that runs during sleep", () => {
    let mono = 0;
    let wall = 1_000_000;
    let pending: (() => void) | undefined;
    const clock = {
      now: () => mono,
      setTimeout: (callback: () => void) => { pending = callback; return () => { pending = undefined; }; },
    };
    let wakes = 0;
    const detector = startWakeDetector({ clock, wallNow: () => wall, onWake: () => { wakes++; } });

    // Simulate OS sleep where both monotonic and wall time advance 25 s before the 5 s timer fires.
    mono += WAKE_CHECK_MS + WAKE_JUMP_MS + 10_000;
    wall += WAKE_CHECK_MS + WAKE_JUMP_MS + 10_000;
    pending?.();
    expect(wakes).toBe(1);

    detector.stop();
    expect(pending).toBeUndefined();
  });

  it("ignores backwards wall-clock adjustments and stops cleanly", () => {
    const clock = new TestClock();
    let wall = 1_000_000;
    let wakes = 0;
    const detector = startWakeDetector({ clock, wallNow: () => wall, onWake: () => { wakes++; } });

    wall -= 60_000;
    clock.advance(WAKE_CHECK_MS);
    expect(wakes).toBe(0);

    // Jumping by exactly the threshold (not strictly greater) does not trigger.
    wall += WAKE_CHECK_MS + WAKE_JUMP_MS;
    clock.advance(WAKE_CHECK_MS);
    expect(wakes).toBe(0);

    detector.stop();
    wall += 60_000;
    clock.advance(WAKE_CHECK_MS);
    expect(wakes).toBe(0);
    expect(clock.tasks.size).toBe(0);
  });
});
