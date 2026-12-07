import { afterEach, describe, expect, it, jest, setSystemTime } from "bun:test";
import { NEWNESS_RECHECK_MS, pcHeld, setPcNewness } from "./newPcHere.ts";

const HOUR = 3_600_000;

afterEach(() => {
  setPcNewness(null);
  jest.useRealTimers();
  setSystemTime();
});

describe("the hold on a PC new in the account (security-triage C3 pin 1) reads the account service's word, never this device's clock", () => {
  it.each([
    ["48 hours ahead", 48 * HOUR],
    ["48 hours behind", -48 * HOUR],
  ])("stays held with this device's clock %s, until the account says the window passed", (_case, shift) => {
    const start = Date.now();
    setPcNewness({ until: start + HOUR });
    setSystemTime(new Date(start + shift));
    expect(pcHeld()).toBe(true);
    // an answered read of the account that no longer lists it as new
    setPcNewness(null);
    expect(pcHeld()).toBe(false);
  });

  it("asks the account again when its window ends on this clock, and stays held while it is asked", () => {
    jest.useFakeTimers();
    const asked: number[] = [];
    setPcNewness({ until: Date.now() + 2 * NEWNESS_RECHECK_MS }, () => { asked.push(Date.now()); });
    jest.advanceTimersByTime(2 * NEWNESS_RECHECK_MS - 1);
    expect(asked).toHaveLength(0);
    jest.advanceTimersByTime(1);
    expect(asked).toHaveLength(1);
    expect(pcHeld()).toBe(true);
  });

  it("asks no sooner than once a minute when this clock is already past the window the account still sends (a clock running fast)", () => {
    jest.useFakeTimers();
    let asked = 0;
    const recheck = (): void => { asked++; setPcNewness({ until: Date.now() - 48 * HOUR }, recheck); };
    setPcNewness({ until: Date.now() - 48 * HOUR }, recheck);
    jest.advanceTimersByTime(NEWNESS_RECHECK_MS - 1);
    expect(asked).toBe(0);
    jest.advanceTimersByTime(1);
    expect(asked).toBe(1);
    jest.advanceTimersByTime(NEWNESS_RECHECK_MS);
    expect(asked).toBe(2);
    expect(pcHeld()).toBe(true);
  });

  it("asks again a minute on while the account has not said yet (a read that failed)", () => {
    jest.useFakeTimers();
    let asked = 0;
    setPcNewness("unknown", () => { asked++; });
    jest.advanceTimersByTime(NEWNESS_RECHECK_MS - 1);
    expect(asked).toBe(0);
    jest.advanceTimersByTime(1);
    expect(asked).toBe(1);
    expect(pcHeld()).toBe(true);
  });

  it("never asks in a loop for a window that is not a time: after the longest a window lasts", () => {
    jest.useFakeTimers();
    let asked = 0;
    setPcNewness({ until: Number.NaN }, () => { asked++; });
    jest.advanceTimersByTime(NEWNESS_RECHECK_MS);
    expect(asked).toBe(0);
    jest.advanceTimersByTime(24 * HOUR);
    expect(asked).toBe(1);
  });

  it("asks nothing once the PC is no longer held", () => {
    jest.useFakeTimers();
    let asked = 0;
    setPcNewness({ until: Date.now() + NEWNESS_RECHECK_MS }, () => { asked++; });
    setPcNewness(null);
    jest.advanceTimersByTime(2 * NEWNESS_RECHECK_MS);
    expect(asked).toBe(0);
  });
});
