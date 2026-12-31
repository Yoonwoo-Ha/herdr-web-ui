import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { linesOf } from "./compared.ts";

const has = (told: ReturnType<typeof linesOf>, sign: string): string[] => told.filter((line) => line[0] === sign || line[0] === "").map(([, line]) => line);
const count = (told: ReturnType<typeof linesOf>, sign: string): number => told.filter((line) => line[0] === sign).length;

it("tells a few changed lines of a long file as so many lines, wherever they stand and whatever else is in it (#6773, #6686)", () => {
  /** `kinds`: so many lines a file is made of, over and over, as with brackets and empty lines; 0 where each stands there once. */
  const file = fc.record({ length: fc.integer({ min: 1, max: 4_000 }), kinds: fc.constantFrom(0, 0, 2, 5, 40), step: fc.integer({ min: 1, max: 97 }) })
    .map(({ length, kinds, step }) => Array.from({ length }, (_, i) => kinds === 0 ? `line ${i}` : `kind ${(i * step + (i >> 3)) % kinds}`));
  const change = fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), how: fc.constantFrom("other", "new", "gone"), words: fc.constantFrom("first", "", "}", "kind 1", "last") });
  fc.assert(fc.property(file, fc.array(change, { maxLength: 12 }), (before, changes) => {
    const after = [...before];
    let came = 0, went = 0;
    for (const { at, how, words } of changes) {
      const place = Math.min(after.length - 1, Math.floor(at * after.length));
      if (how === "new" || place < 0) { after.splice(place + 1, 0, words); came++; } else if (how === "gone") { after.splice(place, 1); went++; } else { after[place] = words; came++; went++; }
    }
    const told = linesOf(before.map((line) => `${line}\n`).join(""), after.map((line) => `${line}\n`).join(""));
    expect([has(told, "-"), has(told, "+")]).toEqual([before, after]);
    expect([count(told, "+") <= came, count(told, "-") <= went]).toEqual([true, true]);
  }), { numRuns: 100, examples: [[Array.from({ length: 800 }, (_, i) => `line ${i}`), [{ at: 0, how: "other", words: "first" }, { at: 1, how: "other", words: "last" }]]] });
});

it("keeps as many lines of two texts as they have in one order, and tells all of both however much they differ (#6686)", () => {
  const text = fc.array(fc.constantFrom("a", "b", "c", "d", ""), { maxLength: 14 });
  fc.assert(fc.property(text, text, (before, after) => {
    // the plain way: by how many lines the rest of both have in common
    const common = Array.from({ length: before.length + 1 }, () => Array<number>(after.length + 1).fill(0));
    for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) common[i]![j] = before[i] === after[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    const told = linesOf(before.map((line) => `${line}\n`).join(""), after.map((line) => `${line}\n`).join(""));
    expect([has(told, "-"), has(told, "+"), count(told, "")]).toEqual([before, after, common[0]![0]!]);
  }), { numRuns: 500 });
  const long = Array.from({ length: 5_000 }, (_, i) => `line ${i}`), turned = long.toReversed(), told = linesOf(long.join("\n"), turned.join("\n"));
  expect([has(told, "-"), has(told, "+")]).toEqual([long, turned]);
});
