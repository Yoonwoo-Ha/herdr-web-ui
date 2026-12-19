import { afterEach, describe, expect, test } from "bun:test";
import { SETTLE_FALLBACK_MS, SettledCursor } from "./settledCursor.ts";

const gates: SettledCursor[] = [];
afterEach(() => { for (const gate of gates.splice(0)) gate.dispose(); });

function gate(state: { synchronizedOutput: boolean; cursorShown: boolean }) {
  let clock = 0;
  const made = new SettledCursor(state, () => {}, () => clock);
  gates.push(made);
  return { made, advance: (ms: number) => { clock += ms; } };
}

describe("SettledCursor", () => {
  test("follows a shown cursor outside a synchronized update", () => {
    expect(gate({ synchronizedOutput: false, cursorShown: true }).made.ready()).toBe(true);
  });

  test("never follows inside a synchronized update, even after the hidden-cursor wait", () => {
    const state = { synchronizedOutput: true, cursorShown: false };
    const { made, advance } = gate(state);
    expect(made.ready()).toBe(false);
    advance(SETTLE_FALLBACK_MS * 3);
    expect(made.ready()).toBe(false);
    state.synchronizedOutput = false;
    expect(made.ready()).toBe(true);
  });

  test("a cursor kept hidden is followed between redraws once the wait is over", () => {
    const state = { synchronizedOutput: false, cursorShown: false };
    const { made, advance } = gate(state);
    expect(made.ready()).toBe(false);
    advance(SETTLE_FALLBACK_MS);
    expect(made.ready()).toBe(true);
    state.synchronizedOutput = true;
    expect(made.ready()).toBe(false);
    state.synchronizedOutput = false;
    expect(made.ready()).toBe(true);
  });

  test("showing the cursor again restarts the wait for the next hide", () => {
    const state = { synchronizedOutput: false, cursorShown: false };
    const { made, advance } = gate(state);
    made.ready();
    advance(SETTLE_FALLBACK_MS);
    expect(made.ready()).toBe(true);
    state.cursorShown = true;
    expect(made.ready()).toBe(true);
    state.cursorShown = false;
    expect(made.ready()).toBe(false);
  });

  test("observe tracks hidden-cursor state without arming a timer and clears acceptance when cursor shows", () => {
    const scheduled: { fn: () => void; delay: number }[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: () => void, delay?: number) => {
      scheduled.push({ fn, delay: delay ?? 0 });
      return scheduled.length as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = (() => {}) as unknown as typeof clearTimeout;
    try {
      const state = { synchronizedOutput: false, cursorShown: false };
      const { made, advance } = gate(state);
      // Observing a hidden cursor (e.g. while keyboard is closed) arms no timer yet records hiddenSince
      made.observe();
      expect(scheduled).toHaveLength(0);
      advance(SETTLE_FALLBACK_MS);
      // Once the wait has elapsed, opening the view follows immediately without another 400ms wait
      expect(made.ready()).toBe(true);
      expect(scheduled).toHaveLength(0);

      // Showing the cursor while panned (observed without ready) clears hiddenAccepted
      state.cursorShown = true;
      made.observe();
      expect(scheduled).toHaveLength(0);

      // Hiding again restarts the wait
      state.cursorShown = false;
      expect(made.ready()).toBe(false);
      expect(scheduled.map((entry) => entry.delay)).toEqual([SETTLE_FALLBACK_MS]);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  test("schedules hidden-cursor retries for the remaining wait, not a full fallback again", () => {
    const scheduled: { fn: () => void; delay: number }[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: () => void, delay?: number) => {
      scheduled.push({ fn, delay: delay ?? 0 });
      return scheduled.length as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = (() => {}) as unknown as typeof clearTimeout;
    try {
      const state = { synchronizedOutput: false, cursorShown: false };
      let clock = 0;
      const made = new SettledCursor(state, () => { made.ready(); }, () => clock);
      gates.push(made);

      // Observed at t = 0, then ready() called at t = 250 -> only 150ms left
      made.observe();
      clock = 250;
      expect(made.ready()).toBe(false);
      expect(scheduled.map((entry) => entry.delay)).toEqual([SETTLE_FALLBACK_MS - 250]);

      // Wake up 1ms early (t = 399) -> retry schedules for 1ms, not another 400ms
      clock = SETTLE_FALLBACK_MS - 1;
      scheduled[0]?.fn();
      expect(scheduled.map((entry) => entry.delay)).toEqual([SETTLE_FALLBACK_MS - 250, 1]);

      // At t = 400, retry accepts the hidden cursor and schedules no more timers
      clock = SETTLE_FALLBACK_MS;
      scheduled[1]?.fn();
      expect(scheduled).toHaveLength(2);
      expect(made.ready()).toBe(true);

      // Inside a synchronized update after hiddenAccepted, fallback still uses the full SETTLE_FALLBACK_MS
      clock = 10_000;
      state.synchronizedOutput = true;
      expect(made.ready()).toBe(false);
      expect(scheduled[2]?.delay).toBe(SETTLE_FALLBACK_MS);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });
});
