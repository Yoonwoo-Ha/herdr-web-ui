import { expect, test } from "bun:test";
import type { DrawnRun } from "../renderer.ts";
import { sameRuns } from "../textLayer.ts";
import { rowHash, sameText, textHash } from "./rows.ts";

const run = (cells: { text: string; wide: boolean }[]) => [{ x: 0, fg: null, bg: null, flags: 0, cells }];

test("rows that draw differently are never the same, whatever their cells' text holds", () => {
  // two cells, or one cell whose text runs the two together
  expect(sameRuns(run([{ text: "a", wide: false }, { text: "b", wide: false }]), run([{ text: "ab", wide: false }]))).toBe(false);
  // a wide cell and a narrow one with the same text
  expect(sameRuns(run([{ text: "한", wide: true }]), run([{ text: "한", wide: false }]))).toBe(false);
  // the same cells in another colour, at another column, or a guess against a written row
  const a = run([{ text: "a", wide: false }]);
  expect(sameRuns(a, [{ ...a[0]!, fg: "#ff0000" }])).toBe(false);
  expect(sameRuns(a, [{ ...a[0]!, x: 1 }])).toBe(false);
  const guessed: DrawnRun = { ...a[0]!, predicted: true };
  expect(sameRuns(a, [guessed])).toBe(false);
  expect(sameRuns(a, [{ ...a[0]!, bg: "#00ff00" }])).toBe(false);
  expect(sameRuns(a, [{ ...a[0]!, flags: 4 }])).toBe(false);
  expect(sameRuns(a, null)).toBe(false);
});

test("a run's cell count never runs into the length of its colour", () => {
  const narrow = (text: string) => ({ text, wide: false });
  const a = [{ x: 0, fg: "0:10:zzzzz", bg: null, flags: 0, cells: [narrow(`N${"0:N".repeat(9)}0:`)] }];
  const b = [{ x: 0, fg: null, bg: null, flags: 0, cells: [narrow("zzzzz0:30:"), ...Array.from({ length: 10 }, () => narrow(""))] }];
  expect(sameRuns(a, b)).toBe(false);
});

test("rows that draw alike are the same and hash alike, so a scrolled row keeps its slot", () => {
  const a = run([{ text: "a", wide: false }]), b = run([{ text: "a", wide: false }]);
  expect(sameRuns(a, b)).toBe(true);
  expect(rowHash(a)).toBe(rowHash(b));
  expect(sameRuns(null, null)).toBe(true);
  expect(rowHash(null)).toBe(rowHash(null));
});

test("the mirror's text: rows that read alike are the same text and hash alike, whatever their colours or cells", () => {
  const plain = run([{ text: "a", wide: false }, { text: "b", wide: false }]);
  const green: DrawnRun[] = [{ ...plain[0]!, fg: "#00ff00", flags: 4 }];
  const joined = run([{ text: "ab", wide: false }]);
  for (const other of [green, joined]) {
    expect(sameText(plain, other)).toBe(true);
    expect(textHash(plain)).toBe(textHash(other));
  }
  // a gap before a run reads as spaces, as rowText writes it
  const gapped = [{ x: 2, fg: null, bg: null, flags: 0, cells: [{ text: "a", wide: false }] }];
  const spaced = run([{ text: " ", wide: false }, { text: " ", wide: false }, { text: "a", wide: false }]);
  expect(sameText(gapped, spaced)).toBe(true);
  expect(textHash(gapped)).toBe(textHash(spaced));
  expect(sameText(plain, run([{ text: "a", wide: false }, { text: "c", wide: false }]))).toBe(false);
  expect(sameText(plain, run([{ text: "a", wide: false }]))).toBe(false);
  expect(sameText(null, run([]))).toBe(true);
});

test("the mirror compares a wide grapheme, a column gap and a Kitty placeholder as displayed", () => {
  const wide = { text: "👩‍💻", wide: true };
  const space = { text: " ", wide: false };
  const placeholder = { text: "\u{10eeee}\u0305", wide: false };
  const styled = [...run([wide]), { ...run([placeholder])[0]!, x: 3, flags: 1 }];
  const plain = run([wide, space, space]);
  expect(textHash(styled)).toBe(textHash(plain));
  expect(sameText(styled, plain)).toBe(true);
  expect(sameRuns(styled, plain)).toBe(false);
  expect(sameText(styled, run([wide, space]))).toBe(false);
});

test("a hash spreads rows that differ in one cell", () => {
  const hashes = new Set(Array.from({ length: 200 }, (_, i) => rowHash(run([{ text: String.fromCharCode(0x41 + (i % 26)), wide: false }, { text: String(i), wide: false }]))));
  expect(hashes.size).toBe(200);
});
