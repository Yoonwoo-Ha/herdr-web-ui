import { expect, test } from "bun:test";
import { glyphBox } from "./glyphBox.ts";

test("narrows a Powerline separator without shrinking its height", () => {
  expect(glyphBox({ text: "\ue0b0", wide: false }, 16, 14, 8)).toEqual({ kind: "powerline", scaleX: 0.5 });
  expect(glyphBox({ text: "\ue000", wide: false }, 16, 14, 8)).toEqual({ kind: "icon", fontSize: 7 });
  expect(glyphBox({ text: "W", wide: false }, 16, 14, 8)).toBeNull();
});

test("uniformly scales narrow two-cell glyphs without horizontal stretch and leaves a full-width glyph alone", () => {
  const cell = { text: "한", wide: true };
  for (const text of ["한", "ㅎ"]) {
    expect(glyphBox({ text, wide: true }, 12, 14, 8.4)).toEqual({ kind: "wide", scale: 1.16, stretch: 1 });
  }
  for (const text of ["界", "あ", "🙂"]) {
    expect(glyphBox({ text, wide: true }, 12, 14, 8.4)).toEqual({ kind: "wide", scale: 1.08, stretch: 1 });
  }
  expect(glyphBox(cell, 16, 14, 8)).toEqual({ kind: "wide", scale: 1, stretch: 1 });
});

test("boxes a narrow glyph from another face to its one cell, and leaves the grid's own glyphs in the run", () => {
  expect(glyphBox({ text: "⎿", wide: false }, 13, 14, 7.8)).toEqual({ kind: "cell" });
  expect(glyphBox({ text: "─", wide: false }, 7.82, 14, 7.8)).toBeNull();
  expect(glyphBox({ text: "W", wide: false }, 13, 14, 7.8)).toBeNull();
  expect(glyphBox({ text: "⎿", wide: false }, 0, 14, 7.8)).toBeNull();
});
