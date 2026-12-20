import { expect, test } from "bun:test";
import type { GhosttyRun } from "./vt.ts";
import { MAX_WHEEL_ROWS, wheelFrame, wheelShift } from "./wheelMotion.ts";

const before = ["header", "one", "two", "", "three", "four", "five", "six", "prompt", "status"];
const after = ["header", "", "three", "four", "five", "six", "seven", "eight", "prompt", "busy"];

test("moves just the shifted transcript between a fixed header and a changing footer", () => {
  // The blank row is the leading edge of the overlap. The next four lines establish the shift.
  expect(wheelShift(before, after, 120)).toEqual({ top: 1, end: 8, rows: 2 });
  expect(wheelShift(after, before, -120)).toEqual({ top: 1, end: 8, rows: -2 });
});

test("ignores unrelated output, stationary rows, direction mismatches and unbounded jumps", () => {
  expect(wheelShift(before, after, -1)).toBeNull();
  expect(wheelShift(before, after, 0)).toBeNull();
  expect(wheelShift(before, before, 1)).toBeNull();
  expect(wheelShift(before, after.slice(1), 1)).toBeNull();
  expect(wheelShift(before, [...before.slice(0, -1), "busy"], 1)).toBeNull();
  expect(wheelShift(["", "a", "", "", "b"], ["a", "", "", "b", ""], 1)).toBeNull();
  const lines = Array.from({ length: 30 }, (_, i) => String(i));
  expect(wheelShift(lines, lines.map((_, i) => String(i + MAX_WHEEL_ROWS + 1)), 1)).toBeNull();
});

test("carries the outgoing strip through a burst and returns its nearest row on reversal", () => {
  const runs = Array.from({ length: 12 }, (_, y) => [{ x: y }] as GhosttyRun[]);
  const shift = { top: 1, end: 10, rows: 3 };
  const first = wheelFrame(shift, runs, 20, null)!;
  expect(first.leaving).toEqual(runs.slice(1, 4));
  expect(first.offset).toBeGreaterThan(20);
  expect(first.offset).toBeLessThan(60);
  const reverse = wheelFrame({ ...shift, rows: -1 }, runs, 20, first)!;
  expect(reverse.leaving).toEqual(runs.slice(1, 3));
  expect(reverse.offset).toBeGreaterThan(0);
  expect(reverse.offset).toBeLessThan(first.offset - 20);
  const down = wheelFrame({ ...shift, rows: -3 }, runs, 20, reverse)!;
  expect(down.leaving).toEqual(runs.slice(7, 10));
  expect(down.offset).toBeLessThan(0);
  let next = first;
  for (let i = 0; i < 10; i++) next = wheelFrame(shift, runs, 20, next)!;
  expect(next.leaving).toHaveLength(MAX_WHEEL_ROWS);
  expect(next.offset).toBeLessThanOrEqual(MAX_WHEEL_ROWS * 20);
});
