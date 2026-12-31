import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { byCells, gapsOf } from "./boxes.ts";

/** What an agent draws: words, a box with some of these below each other, or a table; and two of them beside each other. */
type Picture = string | { box: Picture[]; room: number; signs: string } | { rows: string[][]; room: number; signs: string } | { left: Picture; right: Picture; between: string };
const SIGNS = ["┌─┐│└┘├┤┬┴┼", "╭─╮│╰╯├┤┬┴┼", "╔═╗║╚╝╠╣╦╩╬", "┏━┓┃┗┛┣┫┳┻╋"];
/** Words with the letters in them that take one cell and those that take two, as a terminal has them: a flag, a sign with a colour of skin and one that is put together of several are one letter. */
const WORDS: Readonly<Record<string, readonly [narrow: number, wide: number]>> = { 주문: [0, 2], 확인: [0, 2], 결제: [0, 2], 완료: [0, 2], 알림: [0, 2], order: [5, 0], 完了: [0, 2], 注文: [0, 2], に: [0, 1], カート: [0, 3], 支付: [0, 2], ＯＫ: [0, 2], "✅": [0, 1], "🚀": [0, 1], "👍🏽": [0, 1], "🇰🇷": [0, 1], "🇺🇸🇯🇵": [0, 2], "👩\u200d💻": [0, 1], "⚠\ufe0f": [0, 1], "1\ufe0f\u20e3": [0, 1], "a.ts": [4, 0], 1: [1, 0], "e\u0301": [1, 0], "→": [1, 0] };
/** How many cells a row takes, where a wide letter is taken for `wide` cells. */
const cellsOf = (row: string, wide: number): number => row.split(" ").reduce((sum, word) => { const [narrow, many] = WORDS[word] ?? (/^[\u2500-\u257f]*$/.test(word) ? [word.length, 0] : fail(word)); return sum + 1 + narrow + many * wide; }, -1);
const fail = (word: string): never => { throw new Error(`Nobody has said how wide ${word} is`); };
/** The rows of a picture, all as wide as somebody thinks who takes a wide letter for `wide` cells. */
function drawn(picture: Picture, wide: number): string[] {
  if (typeof picture === "string") return [picture];
  const filled = (rows: string[], width: number): string[] => rows.map((row) => row + " ".repeat(width - cellsOf(row, wide)));
  if ("left" in picture) {
    const sides = [picture.left, picture.right].map((one) => { const rows = drawn(one, wide), width = widthOf(one); return [rows, width] as const; }), height = Math.max(...sides.map(([rows]) => rows.length));
    const [left, right] = sides.map(([rows, width]) => filled([...rows, ...Array<string>(height - rows.length).fill("")], width)) as [string[], string[]];
    return left.map((row, i) => row + picture.between + right[i]!);
  }
  const [tl, line, tr, side, bl, br, l, r, t, b, x] = picture.signs.split(""), widths = "box" in picture ? [widthOf(picture) - 4] : columnsOf(picture);
  const across = (first: string, between: string, last: string): string => first + widths.map((width) => line!.repeat(width + 2)).join(between) + last;
  const rows = "box" in picture ? picture.box.flatMap((one) => filled(drawn(one, wide), widths[0]!)).map((row) => [row]) : picture.rows.map((row) => row.map((cell, i) => filled([cell], widths[i]!)[0]!));
  const all = rows.map((row) => `${side} ${row.join(` ${side} `)} ${side}`);
  return [across(tl!, t!, tr!), ..."rows" in picture ? [all[0]!, across(l!, x!, r!), ...all.slice(1)] : all, across(bl!, b!, br!)];
}
const columnsOf = ({ rows, room }: { rows: string[][]; room: number }): number[] => rows[0]!.map((_, i) => room + Math.max(...rows.map((row) => cellsOf(row[i]!, 2))));
const widthOf = (picture: Picture): number => typeof picture === "string" ? cellsOf(picture, 2) : "left" in picture ? widthOf(picture.left) + picture.between.length + widthOf(picture.right)
  : "box" in picture ? 4 + picture.room + Math.max(0, ...picture.box.map(widthOf)) : columnsOf(picture).reduce((sum, width) => sum + width + 3, 1);

const words = fc.array(fc.constantFrom(...Object.keys(WORDS)), { maxLength: 4 }).map((all) => all.join(" "));
const signs = fc.constantFrom(...SIGNS), room = fc.integer({ min: 0, max: 5 });
const { picture } = fc.letrec<{ picture: Picture; closed: Picture }>((tie) => ({
  picture: fc.oneof({ weight: 4, arbitrary: tie("closed") }, { weight: 1, arbitrary: fc.record({ left: tie("closed"), right: tie("closed"), between: fc.constantFrom(" ", "   ", "    ") }) }),
  closed: fc.oneof({ maxDepth: 3 }, fc.record({ box: fc.array(words, { minLength: 1, maxLength: 4 }), room, signs }),
    fc.record({ rows: fc.integer({ min: 1, max: 4 }).chain((columns) => fc.array(fc.array(words, { minLength: columns, maxLength: columns }), { minLength: 2, maxLength: 4 })), room, signs }),
    fc.record({ box: fc.array(fc.oneof(words, tie("closed")), { minLength: 1, maxLength: 3 }), room, signs })),
}));
/** A text as it stands there, with the room that its blanks are given. */
const shown = (text: string): string => { let at = 0, all = ""; for (const gap of gapsOf(text)) { all += text.slice(at, gap.at) + " ".repeat(gap.cells); at = gap.at + gap.blanks; } return all + text.slice(at); };

it("closes each box in one column, whatever stands in it and however its writer counted the cells of a letter (#7357)", () => {
  const around = fc.constantFrom("", "So it goes:\n", "순서:\n\n"), behind = fc.constantFrom("", "\n", "\n      │\n      ▼\n그 뒤", "\n├── a.ts\n└── 나.ts");
  // most take a wide letter for one cell, and some for as much as it is in their own letters
  fc.assert(fc.property(picture, fc.constantFrom(1, 1, 1.5), around, behind, fc.integer({ min: 0, max: 6 }), (picture, wide, before, behind, indent) => {
    // nobody sees the blanks at the end of a row
    const text = (wide: number): string => before + drawn(picture, wide).map((row) => " ".repeat(indent) + row.trimEnd()).join("\n") + behind;
    expect(shown(text(wide))).toBe(text(2));
    expect(gapsOf(text(2))).toEqual([]);
  }), { examples: [[{ box: ["주문 확인", "order", "결제 완료 알림"], room: 2, signs: SIGNS[0]! }, 1, "", "", 0]] });
});

it("keeps each wide letter in one piece, for which the page has a room of two cells (#7357)", () => {
  expect(Object.keys(WORDS).map((word) => [word, byCells(word).filter((_, i) => i % 2).length])).toEqual(Object.entries(WORDS).map(([word, [, wide]]) => [word, wide]));
});

it("leaves a box alone in which a tab stands: how wide that is tells its place (#7357)", () => {
  fc.assert(fc.property(fc.record({ box: fc.array(words, { minLength: 1, maxLength: 4 }), room, signs }), fc.nat(), fc.constantFrom(1, 2), (picture, at, wide) => {
    const rows = drawn(picture, wide), row = 1 + at % (rows.length - 2);
    rows[row] = rows[row]!.replace(" ", "\t");
    expect(gapsOf(rows.join("\n"))).toEqual([]);
  }), { examples: [[{ box: ["a.ts", "주문"], room: 2, signs: SIGNS[0]! }, 0, 2]] });
});

it("leaves a box as it was drawn whose corners do not stand under each other, and what is no box (#7357)", () => {
  for (const text of ["┌──────┐\n│ 가나   │\n└────────┘", "┌──────┐\n│ 가나   │", "src\n├── 가나\n│   ├── a.ts\n│   └── 나.ts\n└── b.ts", "│ 가 │\n│ 나나 │", "가\n나"]) expect(gapsOf(text)).toEqual([]);
  // one without room for it stands out by itself, and the others close
  expect(shown("┌────┐\n│ 가나다 │\n│ 가   │\n└────┘")).toBe("┌────┐\n│ 가나다 │\n│ 가 │\n└────┘");
});
