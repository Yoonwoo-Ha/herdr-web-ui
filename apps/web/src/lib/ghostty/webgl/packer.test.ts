import { expect, test } from "bun:test";
import { ShelfPacker } from "./packer.ts";

const overlaps = (a: { page: number; x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.page === b.page && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("glyphs of one size fill a shelf left to right, then open the next shelf", () => {
  const packer = new ShelfPacker(64, 1, 0);
  const slots = Array.from({ length: 5 }, () => packer.place(16, 20)!);
  expect(slots.map((slot) => [slot.x, slot.y])).toEqual([[0, 0], [16, 0], [32, 0], [48, 0], [0, 20]]);
});

test("no two slots overlap, whatever the order of sizes", () => {
  const packer = new ShelfPacker(128, 2);
  const slots = [];
  for (let i = 0; i < 200; i++) {
    const slot = packer.place(6 + (i * 7) % 20, 10 + (i * 5) % 14);
    if (!slot) break;
    slots.push(slot);
  }
  expect(slots.length).toBeGreaterThan(40);
  for (const [i, a] of slots.entries()) for (const b of slots.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
  for (const slot of slots) expect(slot.x + slot.w <= 128 && slot.y + slot.h <= 128).toBe(true);
});

test("a full packer opens pages up to its cap, then answers null until it is cleared", () => {
  const packer = new ShelfPacker(32, 2, 0);
  const placed = Array.from({ length: 8 }, () => packer.place(16, 16));
  expect(placed.every((slot) => slot !== null)).toBe(true);
  expect(new Set(placed.map((slot) => slot!.page))).toEqual(new Set([0, 1]));
  expect(packer.place(16, 16)).toBeNull();
  packer.clear();
  expect(packer.place(16, 16)).toEqual({ page: 0, x: 0, y: 0, w: 16, h: 16 });
});

test("a piece larger than a page never fits", () => {
  expect(new ShelfPacker(32, 4).place(40, 8)).toBeNull();
});

test("growing page height opens new shelves below existing slots without moving them", () => {
  const packer = new ShelfPacker(64, 1, 0, 32);
  expect(packer.height).toBe(32);
  const first = Array.from({ length: 4 }, () => packer.place(32, 16));
  expect(first).toEqual([
    { page: 0, x: 0, y: 0, w: 32, h: 16 },
    { page: 0, x: 32, y: 0, w: 32, h: 16 },
    { page: 0, x: 0, y: 16, w: 32, h: 16 },
    { page: 0, x: 32, y: 16, w: 32, h: 16 },
  ]);
  expect(packer.place(32, 16)).toBeNull();
  packer.grow(64);
  expect(packer.height).toBe(64);
  expect(packer.place(32, 16)).toEqual({ page: 0, x: 0, y: 32, w: 32, h: 16 });
  packer.clear(32);
  expect(packer.height).toBe(32);
  expect(packer.place(32, 16)).toEqual({ page: 0, x: 0, y: 0, w: 32, h: 16 });
});
