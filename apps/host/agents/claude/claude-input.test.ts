import { describe, expect, test } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import { claudeRestoredDraft, claudeSendAnywayMatches } from "./claude-input.ts";

// Claude Code 2.1.351 as herdr reads it: typed rows start `❯` and a no-break space, continuation rows two spaces, and
// no row reaches past two columns inside the rule. herdr's text read drops the spaces that end a row.
const WIDTH = 30;
const RULE = "\u001b[0m\u001b[38;2;136;136;136m" + "─".repeat(WIDTH) + "\u001b[0m";
const colored = (...rows: string[]) => ["\u001b[0m\u001b[38;2;255;255;255m● \u001b[0mdone", "", RULE, ...rows, RULE,
  "  \u001b[0m\u001b[38;2;153;153;153m? for shortcuts\u001b[0m"].join("\r\n");
const plain = (ansi: string) => stripVTControlCharacters(ansi);
const typed = (first: string, ...more: string[]) => colored(`❯ ${first}`, ...more.map((row) => row === "" ? "" : `  ${row}`));
const restoredForWrite = (screen: string, sent: string) => claudeRestoredDraft(plain(screen), screen, sent, true);

describe("the pasted text read back from Claude's box", () => {
  test("wraps a word at Claude's right margin, two columns inside the rule", () => {
    expect(restoredForWrite(typed("one two three four five", "six"), "one two three four five six")).not.toBeNull();
  });

  test("splits a word longer than a row at Claude's right margin", () => {
    const word = "x".repeat(30);
    expect(restoredForWrite(typed(word.slice(0, 26), word.slice(26)), word)).not.toBeNull();
  });

  test("takes the empty row Claude moves its cursor to after a full row", () => {
    expect(restoredForWrite(typed("abcdefghij klmnopqrst uvwx", ""), "abcdefghij klmnopqrst uvwx ")).not.toBeNull();
  });

  test("takes an empty row after a row one column short only when whitespace the read dropped fills it", () => {
    const short = "abcdefghij klmnopqrst uvw";
    expect(restoredForWrite(typed(short, ""), `${short} `)).not.toBeNull();
    expect(restoredForWrite(typed(short, ""), `${short}\t`)).not.toBeNull();
    expect(restoredForWrite(typed(short, ""), short)).toBeNull();
  });

  test("wraps a row one column short of the margin before a wide character that did not fit the last column", () => {
    // `❯ a` and twelve wide characters end at column 27, one short of the margin (28): the next `가` needs two
    const wide = `a${"가".repeat(14)}`;
    expect(restoredForWrite(typed(wide.slice(0, 13), wide.slice(13)), wide)).not.toBeNull();
    // multi-codepoint wide ZWJ emoji clusters (`🏳️‍🌈`, `❤️‍🔥`) also fill two columns as one grapheme
    for (const emoji of ["🏳️‍🌈", "❤️‍🔥"]) {
      const prefix = `a${"가".repeat(12)}`;
      expect(restoredForWrite(typed(prefix, `${emoji}x`), `${prefix}${emoji}x`)).not.toBeNull();
    }
    // a narrow character would have fit there: the break before it was typed
    const narrow = `a${"가".repeat(12)}b`;
    expect(restoredForWrite(typed(narrow.slice(0, 13), "b"), narrow)).toBeNull();
    expect(restoredForWrite(typed(narrow.slice(0, 13), " b"), `${narrow.slice(0, 13)} b`)).toBeNull();
  });

  test("takes the continuation indent off once, as layout", () => {
    expect(restoredForWrite(typed("abc", "  def"), "abc\n  def")).not.toBeNull();
    expect(restoredForWrite(typed("abc", "def"), "abc\n  def")).toBeNull();
    expect(restoredForWrite(typed("abc", "def"), "abc\ndef")).not.toBeNull();
  });

  test("takes whitespace that ends the text, which the read drops at the row's end", () => {
    for (const sent of ["run the tests ", "run the tests   ", "run the tests\t", "run the tests\n\n", "please read @README.md ", "ends in a backslash\\ "]) {
      expect(restoredForWrite(typed(sent.trimEnd()), sent)).not.toBeNull();
    }
  });

  test("still refuses an edit", () => {
    // a row cut short before the margin is a line break nobody sent
    expect(restoredForWrite(typed("run the", "tests"), "run the tests")).toBeNull();
    expect(restoredForWrite(typed("run the tests x"), "run the tests")).toBeNull();
    expect(restoredForWrite(typed("run  the tests"), "run the tests")).toBeNull();
    expect(restoredForWrite(typed("run the"), "run the tests")).toBeNull();
    expect(restoredForWrite(typed("abcdefghij klmnopqrst uvwx", "", "more"), "abcdefghij klmnopqrst uvwx ")).toBeNull();
    // only a full row moves the cursor on: an empty row after a short one is a new line typed
    expect(restoredForWrite(typed("run the tests", ""), "run the tests")).toBeNull();
  });

  test("matches a Send anyway paste the same way", () => {
    const box = (...rows: string[]) => plain(colored(...rows));
    expect(claudeSendAnywayMatches(box("! echo one two three four", "  six"), "! echo one two three four", " six")).toBe(true);
    expect(claudeSendAnywayMatches(box("! echo one two three four", "  six"), "! echo one two three four", " six ")).toBe(true);
    expect(claudeSendAnywayMatches(box("! echo one", "  six"), "! echo one", " six")).toBe(false);
    expect(claudeSendAnywayMatches(box(`! echo ${"가".repeat(10)}`, "  가"), `! echo ${"가".repeat(10)}`, "가")).toBe(true);
    expect(claudeSendAnywayMatches(box(`! echo ${"가".repeat(10)}`, "  🏳️‍🌈"), `! echo ${"가".repeat(10)}`, "🏳️‍🌈")).toBe(true);
    expect(claudeSendAnywayMatches(box(`! echo ${"가".repeat(10)}`, "  b"), `! echo ${"가".repeat(10)}`, "b")).toBe(false);
  });
});
