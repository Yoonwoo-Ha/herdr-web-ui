import { describe, expect, it } from "bun:test";
import { TestClock } from "../protocol/time.test-helpers.ts";
import { elapsedClock, startWakeDetector, WAKE_CHECK_MS, WAKE_JUMP_MS } from "./relay-wake.ts";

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

  it("onTick runs on every tick, after onWake when the tick found a sleep, and never after stop", () => {
    const clock = new TestClock();
    let wall = 1_000_000;
    const seen: string[] = [];
    const detector = startWakeDetector({ clock, wallNow: () => wall, onWake: () => { seen.push("wake"); }, onTick: () => { seen.push("tick"); } });
    wall += WAKE_CHECK_MS;
    clock.advance(WAKE_CHECK_MS);
    // a jump under the threshold: a tick, no wake
    wall += WAKE_CHECK_MS + 9_900;
    clock.advance(WAKE_CHECK_MS);
    wall += WAKE_CHECK_MS + 30_000;
    clock.advance(WAKE_CHECK_MS);
    expect(seen).toEqual(["tick", "tick", "wake", "tick"]);
    detector.stop();
    clock.advance(WAKE_CHECK_MS);
    expect(seen).toHaveLength(4);
  });

  it("elapsedClock counts the more of the two clocks between readings: a pause under the detector's threshold, a monotonic clock that ran on, and never a wall clock set back", () => {
    const base = new TestClock();
    let wall = 1_000_000;
    const elapsed = elapsedClock(base, () => wall);
    expect(elapsed.now()).toBe(0);
    base.advance(1_000); wall += 1_000;
    expect(elapsed.now()).toBe(1_000);
    // 7 s only the wall clock counted: under WAKE_JUMP_MS, and counted all the same
    wall += 7_000;
    expect(elapsed.now()).toBe(8_000);
    // the monotonic clock ran on while the wall clock was set back: the monotonic time counts
    base.advance(2_000); wall -= 60_000;
    expect(elapsed.now()).toBe(10_000);
    // from there the wall clock moves with the monotonic one again: nothing is counted twice
    base.advance(500); wall += 500;
    expect(elapsed.now()).toBe(10_500);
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
