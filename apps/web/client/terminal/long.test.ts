import { expect, it } from "bun:test";
import { tidied } from "./long.ts";

/** A screen of 24 cells across: the second one of a wide letter has nothing. */
const screen = (...rows: string[]): string[][] => rows.map((row) => { const cells = Array.from(row).flatMap((letter) => /\p{Script=Hangul}/u.test(letter) ? [letter, ""] : [letter]); return [...cells, ...Array<string>(24 - cells.length).fill(" ")]; });

it("takes the text of a long mark only where it was marked, and cuts off what was printed before the PC told the first time", () => {
  const cells = screen("$ bun test pay", "14 pass (it is done).", "테스트가 끝났다.", "$ ls"), up = (text: string, row = 1, col = 20): string | null => tidied({ from: { row, col }, cells }, true, text);
  const right = "an old line\n$ bun test pay\n14 pass (it is done).";
  expect(up(right)).toBe(right);
  // five more lines had come: the same place is further up, with the signs behind its last letter
  expect(up(`${right}\n테스트가 끝났다.\n$ ls\nsrc\ntests\n$`)).toBe(right);
  expect(up(`${right}\n테스트가 끝났다.\n$ ls`, 2, 15)).toBe(`${right}\n테스트가 끝났다.`);
  // also where only signs had come, however the PC ends its rows
  expect(up("an old line   \n$ bun test pay \n14 pass (it is done).  \n────────\n$")).toBe("an old line   \n$ bun test pay \n14 pass (it is done).");
  // it is not there any more, or twice
  expect(up("other lines\nfrom elsewhere")).toBeNull();
  expect(up(`${right}\n$ bun test pay\n14 pass (it is done).\n$ ls`)).toBeNull();
  // a mark that is shorter than what is compared
  expect(up("done).")).toBe("done).");
  // downwards it has to begin there
  const down = (text: string): string | null => tidied({ from: { row: 2, col: 0 }, cells }, false, text);
  expect([down("테스트가 끝났다.\n$ ls\nsrc"), down("$ ls\nsrc\ntests")]).toEqual(["테스트가 끝났다.\n$ ls\nsrc", null]);
  // lines that are all alike are told apart by what stands around them, or not at all
  const alike = screen("$ bun test pay", ...Array<string>(12).fill("the same line")), log = `$ bun test pay\n${Array<string>(12).fill("the same line").join("\n")}`;
  const from = (many: number, upwards: boolean, text: string, cells = alike): string | null => tidied({ from: { row: many, col: upwards ? 23 : 0 }, cells }, upwards, text);
  expect([from(12, true, `older\n${log}\nthe same line`), from(12, true, `older\n${log}`, alike.slice(1).concat(screen("the same line")))]).toEqual([`older\n${log}`, null]);
  expect([from(0, false, `${log}\nmore`), from(1, false, `${"the same line\n".repeat(11)}and another`)]).toEqual([`${log}\nmore`, null]);
  // nothing stood there that could be compared
  expect(tidied({ from: { row: 0, col: 3 }, cells: screen("", "") }, true, "a\nb")).toBe("a\nb");
});
