import { expect, test } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { ghosttyRows } from "../ghostty/screenRows.ts";
import { GhosttyVt } from "../ghostty/vt.ts";
import { terminalFileLinks } from "./fileLinks.ts";
import { labelLinksAt } from "./labelLinks.ts";

const BLUE = "\x1b[38;5;12m", END = "\x1b[0m";
/** The links on every row of a screen that shows `text`, and the words they lie on. */
async function shown(text: string, said: readonly string[], columns = 80): Promise<{ words: string; uri: string }[]> {
  const vt = await GhosttyVt.create(columns, 8);
  try {
    vt.write(text);
    const rows = ghosttyRows(vt);
    return Array.from({ length: 8 }, (_, y) => labelLinksAt(rows, y + 1, said, () => {}).links
      .map(({ range, text: uri }) => ({ words: rows.getLine(y)!.translateToString(false, range.start.x - 1, range.end.x), uri }))).flat();
  } finally { vt.dispose(); }
}
const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "맥", "화", "면"), minLength: 2, maxLength: 6 });
const page = fc.webUrl({ validSchemes: ["https"] }).filter((uri) => !/[()\s<>]/.test(uri));

test("the coloured words of a link that lost its target lead where the message says, and the same words elsewhere nowhere (#8922)", async () => {
  await fc.assert(fc.asyncProperty(word, word, word, word, page, async (before, first, second, after, uri) => {
    const label = `${first} ${second}`, said = [`${before} [${label}](${uri})${after}`];
    expect(await shown(`${before} ${BLUE}${label}${END}${after}`, said)).toEqual([{ words: label, uri }]);
    // plain, or in a message that says nothing of a link
    expect(await shown(`${before} ${label}${after}`, said)).toEqual([]);
    expect(await shown(`${before} ${BLUE}${label}${END}${after}`, [`${before} ${label}${after}`])).toEqual([]);
  }), { numRuns: 40, examples: [["남았습니다.", "맥", "화면", "에 아직", "https://macmini.example.ts.net"]] });
});

test("words that an agent breaks over two lines are one link (#8922)", async () => {
  await fc.assert(fc.asyncProperty(word, word, page, async (first, second, uri) => {
    expect(await shown(`see ${BLUE}${first}${END}\r\n  ${BLUE}${second}${END} now`, [`see [${first} ${second}](${uri}) now`])).toEqual([{ words: first, uri }, { words: second, uri }]);
  }), { numRuns: 40 });
});

test("of links with the same words each leads to its own page, and none where that cannot be told (#8922)", async () => {
  const said = ["- shop [PR](https://a.example/1)\n- stock [PR](https://a.example/2)"];
  expect(await shown(`- shop ${BLUE}PR${END}\r\n- stock ${BLUE}PR${END}`, said)).toEqual([{ words: "PR", uri: "https://a.example/1" }, { words: "PR", uri: "https://a.example/2" }]);
  expect(await shown(`${BLUE}PR${END}`, said)).toEqual([]);
  expect(await shown(`the branch ${BLUE}PR${END} of yesterday`, said)).toEqual([]);
});

test("a file's path ends before the Korean particle right behind it (#8922)", async () => {
  const name = fc.string({ unit: fc.constantFrom("a", "Z", "문", "-"), minLength: 1, maxLength: 6 }).map((name) => `x${name}`);
  await fc.assert(fc.asyncProperty(name, name, fc.constantFrom("", ":12", ":12:3"), fc.constantFrom("부터", "를", "에서", "은", "입니다"), async (folder, file, line, particle) => {
    const vt = await GhosttyVt.create(80, 2);
    try {
      const path = `${folder}/${file}.md${line}`;
      vt.write(`see ${path}${particle} now`);
      expect(terminalFileLinks(ghosttyRows(vt), 1, () => {}).map(({ text }) => text)).toEqual([path]);
    } finally { vt.dispose(); }
  }), { numRuns: 40 });
});
