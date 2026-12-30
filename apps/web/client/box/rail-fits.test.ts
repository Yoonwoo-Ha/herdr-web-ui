import { expect, test } from "bun:test";
import { endOf, inRow } from "./rail-fits.ts";

test("all tabs stand in the row while they have room, and the one in sight always does", () => {
  expect(inRow(3, 2, 408)).toEqual([0, 3]);
  expect(inRow(3, 2, 407)).toEqual([1, 3]);
  expect(inRow(1, 0, 0)).toEqual([0, 1]);
  for (let wide = 0; wide < 1200; wide += 7) for (let front = 0; front < 8; front++) {
    const [from, to] = inRow(8, front, wide);
    expect(from >= 0 && to <= 8 && from <= front && front < to).toBe(true);
  }
});

test("another tab of the same row leaves the row as it is", () => {
  for (const front of [2, 3, 4]) expect(inRow(8, front, 500, 2)).toEqual([2, 5]);
  expect(inRow(8, 5, 500, 2)).toEqual([3, 6]);
  expect(inRow(8, 1, 500, 2)).toEqual([1, 4]);
  // tabs were closed since
  expect(inRow(4, 3, 500, 5)).toEqual([1, 4]);
});

test("a long name keeps its ending, and none loses a letter", () => {
  expect(endOf("compare-t3code.png")).toEqual(["compare-t3c", "ode.png"]);
  expect(endOf("README.md")).toEqual(["README.md", ""]);
  expect(endOf("abcdefghijkl👨‍👩‍👧‍👦.txt")).toEqual(["abcdefghij", "kl👨‍👩‍👧‍👦.txt"]);
  expect(endOf("a-long-folder-name").join("")).toBe("a-long-folder-name");
  expect(endOf("회의록-정리본-최종-수정.md".normalize("NFD"))).toEqual(["회의록-정리본-최종", "-수정.md"]);
});
