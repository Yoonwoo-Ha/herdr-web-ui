import { expect, test } from "bun:test";
import { STYLE_STRIKE, STYLE_UNDERLINE_MASK } from "../vt.ts";
import { cellLines, lineGeometry, LINES_PER_CELL } from "./lines.ts";

test("a cell draws its underline and its strike", () => {
  expect(cellLines(STYLE_UNDERLINE_MASK | STYLE_STRIKE, false)).toEqual(["underline", "strike"]);
  expect(cellLines(0, false)).toEqual([]);
});

test("a guessed cell's faint underline takes the place of its own underline, so a cell never needs more than its slot holds", () => {
  expect(cellLines(STYLE_UNDERLINE_MASK | STYLE_STRIKE, true)).toEqual(["predicted", "strike"]);
  expect(cellLines(0, true)).toEqual(["predicted"]);
  for (const flags of [0, STYLE_UNDERLINE_MASK, STYLE_STRIKE, STYLE_UNDERLINE_MASK | STYLE_STRIKE]) {
    for (const predicted of [false, true]) expect(cellLines(flags, predicted).length).toBeLessThanOrEqual(LINES_PER_CELL);
  }
});

test("lineGeometry positions underlines below descenders and 받침 with crisp 1-device-px thickness, clamped within the cell", () => {
  // 1x DPR, standard 17px and airy 19px rows: baseline + 2, thickness 1
  expect(lineGeometry("underline", 17, 13, 1)).toEqual({ y: 15, thickness: 1 });
  expect(lineGeometry("underline", 19, 14, 1)).toEqual({ y: 16, thickness: 1 });
  // 2x DPR: baseline + round(2 * 2) = baseline + 4, crisp 1-device-px stroke
  expect(lineGeometry("underline", 34, 26, 2)).toEqual({ y: 30, thickness: 1 });
  // Tight cell bottom clamps cleanly within height - 1
  expect(lineGeometry("underline", 15, 14, 1)).toEqual({ y: 14, thickness: 1 });
  // Strike sits vertically centered with DPR-scaled thickness
  expect(lineGeometry("strike", 17, 13, 1)).toEqual({ y: 9, thickness: 1 });
  expect(lineGeometry("strike", 34, 26, 2)).toEqual({ y: 17, thickness: 2 });
  // Predicted typing underline matches the descender-clearing offset
  expect(lineGeometry("predicted", 17, 13, 1)).toEqual({ y: 15, thickness: 1 });
});
