import { expect, test } from "bun:test";
import { fields, first } from "./protobuf.ts";

test("reads repeated fields and nested bytes past fixed-width fields in a slice", () => {
  const bytes = Uint8Array.of(0xff, 8, 150, 1, 17, 0, 0, 0, 0, 0, 0, 0, 0, 29, 0, 0, 0, 0, 34, 3, 10, 1, 42, 8, 2, 0xff).subarray(1, -1);
  expect(fields(bytes)).toEqual([
    { number: 1, bytes: null, integer: 150 }, { number: 2, bytes: null }, { number: 3, bytes: null },
    { number: 4, bytes: Uint8Array.of(10, 1, 42) }, { number: 1, bytes: null, integer: 2 },
  ]);
  expect(first(bytes, 4, 1)).toEqual(Uint8Array.of(42));
});

test("skips an imprecise integer without losing later fields and rejects incomplete or overflowing fields", () => {
  const continuation = 0x80;
  expect(fields(Uint8Array.of(8, ...Array(9).fill(0xff), 1, 16, 3))).toEqual([
    { number: 1, bytes: null }, { number: 2, bytes: null, integer: 3 },
  ]);
  for (const invalid of [
    [0], [8, continuation], [9, 0], [13, 0], [10, 2, 1], [11, 12], [8, ...Array(9).fill(continuation), 2],
    [10, continuation, continuation, continuation, continuation, 16], [0x88, continuation, continuation, continuation, 16, 1],
  ]) expect(fields(Uint8Array.from(invalid))).toBeNull();
});

test("bounds the number of fields", () => {
  const bytes = new Uint8Array(200_002).fill(8);
  expect(fields(bytes.subarray(0, 200_000))).toHaveLength(100_000);
  expect(fields(bytes)).toBeNull();
});
