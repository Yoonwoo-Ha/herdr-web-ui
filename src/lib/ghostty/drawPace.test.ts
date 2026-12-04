import { expect, test } from "bun:test";
import { DrawPace, FLOOD_CHARS, FLOOD_FRAMES, FLOOD_GAP_MAX_MS, FLOOD_GAP_MIN_MS } from "./drawPace.ts";

/** frames 16 ms apart, `chars` written before each, each costing `cost` ms; the wait asked for after the last */
function frames(pace: DrawPace, count: number, chars: number, cost: number, start = 0): { waits: number[]; at: number } {
  const waits: number[] = [];
  let at = start;
  for (let i = 0; i < count; i++) {
    pace.wrote(chars);
    if (pace.drawing(at)) pace.drawn(cost);
    at += 16;
    waits.push(pace.wait(at));
  }
  return { waits, at };
}

test("typing and a TUI redrawing a screen at a time are drawn in the next frame, however long they go on", () => {
  const pace = new DrawPace();
  expect(frames(pace, 500, 3, 40).waits.every((wait) => wait === 0)).toBe(true);
  expect(frames(pace, 500, FLOOD_CHARS, 40).waits.every((wait) => wait === 0)).toBe(true);
});

test("a flood is paced from its third frame: three times a frame's cost, between the floor and the cap", () => {
  for (const [cost, gap] of [[10, FLOOD_GAP_MIN_MS], [60, 180], [400, FLOOD_GAP_MAX_MS]] as const) {
    const pace = new DrawPace();
    const { waits } = frames(pace, FLOOD_FRAMES, 30 * 1024, cost);
    expect(waits.slice(0, FLOOD_FRAMES - 1)).toEqual(Array<number>(FLOOD_FRAMES - 1).fill(0));
    expect(waits.at(-1)).toBe(gap - 16);
  }
});

test("a key typed during a flood, and output after the pause, are drawn in the next frame", () => {
  const pace = new DrawPace();
  const { at } = frames(pace, FLOOD_FRAMES, 30 * 1024, 60);
  expect(pace.wait(at)).toBeGreaterThan(0);
  expect(pace.wait(at - 16 + 180)).toBe(0);
  pace.typed();
  expect(pace.wait(at)).toBe(0);
  // the echo's frame is a small one: the flood is over until FLOOD_FRAMES heavy frames come again
  expect(frames(pace, 1, 3, 60, at).waits).toEqual([0]);
});
