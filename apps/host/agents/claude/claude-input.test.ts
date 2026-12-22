import { describe, expect, test } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import invisible from "../../fixtures/claude-invisible-rows.json";
import recorded from "../../fixtures/claude-paste-rows.json";
import { claudePasteEndMatches, claudePasteMatches, claudeReaderPasteMatches, claudeRestoredDraft, claudeSendAnywayMatches } from "./claude-input.ts";

// Claude Code 2.1.351 as herdr reads it: typed rows start `❯` and a no-break space, continuation rows two spaces, and
// no row reaches past two columns inside the rule. herdr's text read drops the spaces that end a row.
const WIDTH = 30;
const RULE = "\u001b[0m\u001b[38;2;136;136;136m" + "─".repeat(WIDTH) + "\u001b[0m";
const colored = (...rows: string[]) => ["\u001b[0m\u001b[38;2;255;255;255m● \u001b[0mdone", "", RULE, ...rows, RULE,
  "  \u001b[0m\u001b[38;2;153;153;153m? for shortcuts\u001b[0m"].join("\r\n");
const plain = (ansi: string) => stripVTControlCharacters(ansi);
const typed = (first: string, ...more: string[]) => colored(`❯ ${first}`, ...more.map((row) => row === "" ? "" : `  ${row}`));
const restoredForWrite = (screen: string, sent: string) => claudeRestoredDraft(plain(screen), screen, sent, true);

const boxOf = (width: number, rows: readonly string[], label = "") => {
  const rule = "─".repeat(width);
  return [label === "" ? rule : `${"─".repeat(width - label.length - 3)} ${label} ─`, ...rows, rule, "  ? for shortcuts"].join("\n");
};
const held = (screen: string, sent: string) => !claudePasteMatches(screen, sent) && !claudePasteEndMatches(screen, sent);

/**
 * Claude's rows for `text`, by wrap-ansi's `{ hard: true, trim: false }` algorithm written out here, so that the widths no
 * recording covers are not laid out by the code under test. The recordings below pin it to the real thing.
 */
function claudeDraws(text: string, width: number): string[] {
  const columns = width - 4;
  const rows: string[] = [];
  for (const line of text.replace(/\t/g, "    ").normalize("NFC").split("\n")) {
    let row = "";
    let used = 0;
    let wrapped = false;
    const end = () => {
      const shown = (wrapped ? row.trimStart() : row).trimEnd();
      rows.push(rows.length === 0 ? `❯\u00a0${shown}` : shown === "" ? "" : `  ${shown}`);
      row = "";
      used = 0;
      wrapped = true;
    };
    for (const [index, word] of line.split(" ").entries()) {
      if (index > 0) {
        if (used >= columns) end();
        row += " ";
        used++;
      }
      const size = Bun.stringWidth(word);
      if (size <= columns) {
        if (used + size > columns) end();
        row += word;
        used += size;
        continue;
      }
      // a word longer than a row starts on this one unless that costs a row more
      if (Math.floor((size - 1) / columns) < 1 + Math.floor((size - (columns - used) - 1) / columns)) end();
      for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(word)) {
        if (used + Bun.stringWidth(segment) > columns) end();
        row += segment;
        used += Bun.stringWidth(segment);
      }
    }
    end();
  }
  return rows;
}

/** The same numbers on every run (mulberry32). */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

const letters = (random: (below: number) => number, count: number, from: number, range: number): string =>
  Array.from({ length: count }, () => String.fromCodePoint(from + random(range))).join("");
const WORDS: Record<string, (random: (below: number) => number) => string> = {
  english: (random) => letters(random, 1 + random(11), 0x61, 26),
  "words longer than a row": (random) => letters(random, random(6) === 0 ? 40 + random(260) : 1 + random(9), 0x61, 26),
  korean: (random) => letters(random, 1 + random(7), 0xac00, 11_172),
  japanese: (random) => random(3) === 0 ? letters(random, 1 + random(8), 0x61, 26) : letters(random, 2 + random(50), 0x3042, 82),
  emoji: (random) => random(2) === 0 ? ["😀", "🚀", "👩\u200d💻", "👍🏽", "🇰🇷"][random(5)]!.repeat(1 + random(3)) : letters(random, 1 + random(9), 0x61, 26),
};
function message(random: (below: number) => number, word: (random: (below: number) => number) => string, spaces: number): string {
  const length = 60 + random(640);
  let text = word(random);
  while (text.length < length) text += " ".repeat(1 + random(spaces)) + word(random);
  return text;
}

describe("a long message in Claude's box (#6966)", () => {
  test("is read back from every recorded box", () => {
    expect(recorded.length).toBeGreaterThan(20);
    for (const { version, width, scrolled, sent, rows } of recorded) {
      const live = boxOf(width, rows);
      expect({ version, width, sent: !held(live, sent) }).toEqual({ version, width, sent: true });
      const drawn = claudeDraws(sent, width);
      const trimmed = rows.map((row) => row.trimEnd());
      expect(scrolled ? drawn.slice(-rows.length) : drawn).toEqual(trimmed);
    }
  });

  test.each(Object.keys(WORDS))("passes at every width from 40 to 250 columns, and an edit at a wrap does not: %s", (kind) => {
    const random = randomFrom(kind.length);
    let wraps = 0;
    for (let width = 40; width <= 250; width++) {
      for (const spaces of [1, 3]) {
        const words = message(random, WORDS[kind]!, spaces);
        const cut = words.indexOf(" ", random(words.lastIndexOf(" ")));
        // some of several lines, one of them ending in spaces or indented
        const sent = random(3) === 0 ? `${words.slice(0, cut)}${["\n", "  \n", "\n  ", "\n\n"][random(4)]}${words.slice(cut)}` : words;
        const rows = claudeDraws(sent, width);
        for (const label of ["", "my-session"]) {
          if (held(boxOf(width, rows, label), sent)) throw new Error(`held at ${width} columns: ${JSON.stringify(sent)}`);
        }
        if (rows.length < 2) continue;
        const at = random(rows.length - 1);
        const [above, below] = [rows[at]!, rows[at + 1]!];
        if (above.trim().length < 3 || below.trim() === "") continue;
        wraps++;
        const edits = [
          [`${above}x`, below], [above.slice(0, -1), below], [above, `  x${below.slice(2)}`], [above, `  ${below.slice(3)}`],
          [`${above.slice(0, -1)}\u00a7`, below], [above, `   ${below.slice(2)}`], [above, "", below], [`${above} ${below.trim()}`],
        ];
        for (const edit of edits) {
          const changed = [...rows.slice(0, at), ...edit, ...rows.slice(at + 2)];
          if (!held(boxOf(width, changed), sent)) throw new Error(`edit passed at ${width} columns: ${JSON.stringify({ sent, above, below, edit })}`);
        }
      }
    }
    expect(wraps).toBeGreaterThan(200);
  });

  test("takes a tab as the four spaces Claude shows, and an accent typed as two characters as one", () => {
    expect(held(boxOf(40, ["❯ a    b caf\u00e9"]), "a\tb cafe\u0301")).toBe(false);
    expect(held(boxOf(40, ["❯ a   b caf\u00e9"]), "a\tb cafe\u0301")).toBe(true);
  });

  test("lets a wrap only hidden spaces account for press the first Enter, and nothing later", () => {
    const strict = (screen: string, sent: string) => claudeRestoredDraft(screen, screen, sent, true) !== null;
    const full = `${"x".repeat(17)} ${"y".repeat(18)}`;
    const box = (...rows: string[]) => boxOf(40, rows.map((row, index) => `${index === 0 ? "❯" : " "} ${row}`));
    for (const [rows, sent] of [
      // the space after the full row takes a column of the next one: `next` would have fit after the 31 drawn
      [[full, "z".repeat(31), "next"], `${full} ${"z".repeat(31)} next`],
      [["x".repeat(30), "yyyyyyyyy"], `${"x".repeat(30)}  yyyyyyyyy`],
      // more spaces than the row has left, and one that a wrap puts on a row of its own: a blank row, as a line break draws
      [["one", "", "two"], `one${" ".repeat(40)}\ntwo`],
      [["x".repeat(36), "", "two"], `${"x".repeat(36)} \ntwo`],
      // not a space or a tab
      [["one", "two"], "one\u3000\ntwo"],
    ] as const) expect([held(box(...rows), sent), strict(box(...rows), sent)]).toEqual([false, false]);
    for (const [rows, sent] of [
      [["x".repeat(30), "yyyyyyyyy"], `${"x".repeat(30)} yyyyyyyyy`],
      [[full, "next"], `${full} next`],
      [["one", "two"], "one\ntwo"],
      // spaces and tabs that end a line hide no word
      [["one", "two"], "one  \ntwo"],
      [["one", "two"], "one \t\ntwo"],
      [["one", "", "two"], "one\n   \ntwo"],
      [[full, "next", "two"], `${full} next \ntwo`],
    ] as const) expect([held(box(...rows), sent), strict(box(...rows), sent)]).toEqual([false, true]);
    for (const [rows, sent] of [
      [["one x", "two"], "one  \ntwo"], [["one", "x", "two"], "one  \ntwo"], [["one", "", "two"], "one  \ntwo"], [["one two"], "one  \ntwo"],
      [["one", " two"], "one  \ntwo"], [["one", "two x"], "one  \ntwo"], [["one"], "one  \ntwo"], [["one", "two"], "one  \n\ntwo"],
    ] as const) expect([held(box(...rows), sent), strict(box(...rows), sent)]).toEqual([true, false]);
  });

  test("answers a withheld Enter over every recorded box whose lines end in spaces, until a character changes", () => {
    const boxes = recorded.filter(({ sent, scrolled }) => !scrolled && / \n/.test(sent));
    expect(boxes.map(({ version }) => version).sort()).toEqual(["2.1.330", "2.1.353", "2.1.354"]);
    for (const { version, width, sent, rows } of boxes) {
      const strict = (shown: readonly string[]) => claudeRestoredDraft(boxOf(width, shown), boxOf(width, shown), sent, true) !== null;
      expect({ version, strict: strict(rows) }).toEqual({ version, strict: true });
      for (const [at, row] of rows.entries()) {
        expect(strict(rows.with(at, `${row}x`))).toBe(false);
        expect(strict(rows.with(at, row.slice(0, -1)))).toBe(false);
        expect(strict(rows.toSpliced(at + 1, 0, ""))).toBe(false);
      }
    }
  });

  test("lays the text out after the pill of a connected editor", () => {
    const pill = "[⧉ 3 lines selected]";
    const sent = "one two three four five six seven eight";
    expect(claudeDraws(`${pill} ${sent}`, 40)).toEqual([`❯\u00a0${pill} one two three`, "  four five six seven eight"]);
    expect(held(boxOf(40, claudeDraws(`${pill} ${sent}`, 40)), sent)).toBe(false);
    expect(held(boxOf(40, [`❯\u00a0${pill} one two`, "  three four five six seven eight"]), sent)).toBe(true);
  });

  test("passes a Send anyway paste after any draft, at every width", () => {
    const random = randomFrom(3563);
    for (let width = 40; width <= 250; width++) {
      const text = message(random, WORDS[width % 2 ? "english" : "korean"]!, 1);
      let cut = 1 + random(text.length - 1);
      while (text[cut - 1] === " ") cut++;
      const [draft, pasted] = [text.slice(0, cut), text.slice(cut)];
      const over = claudeDraws(draft, width).join("\n");
      const rows = claudeDraws(text, width);
      if (!claudeSendAnywayMatches(boxOf(width, rows), over, pasted)) throw new Error(`held at ${width} columns: ${JSON.stringify({ draft, pasted })}`);
      expect(claudeSendAnywayMatches(boxOf(width, [...rows.slice(0, -1), `${rows.at(-1)}x`]), over, pasted)).toBe(false);
      expect(claudeSendAnywayMatches(boxOf(width, [`${rows[0]!.slice(0, 2)}x${rows[0]!.slice(3)}`, ...rows.slice(1)]), over, `${pasted}`)).toBe(rows[0]![2] === "x");
    }
  });

  test("reads the end of a paste in a scrolled box, and nothing else there", () => {
    const sent = message(randomFrom(1), WORDS["english"]!, 1);
    const rows = claudeDraws(sent, 45);
    const end = rows.slice(-7);
    const ends = (shown: readonly string[], text = sent) => claudePasteEndMatches(boxOf(45, shown), text);
    expect(rows.length).toBeGreaterThan(8);
    expect(ends(end)).toBe(true);
    // the end alone is never the whole paste, and a whole box is never only an end
    expect(claudePasteMatches(boxOf(45, end), sent)).toBe(false);
    expect(ends(rows)).toBe(false);
    // a `❯` says that nothing is above it: the start was deleted
    expect(ends([`❯ ${end[0]!.slice(2)}`, ...end.slice(1)])).toBe(false);
    // typed after it, taken from it, changed in it, scrolled up from its end, or too little of it
    expect(ends([...end.slice(0, -1), `${end.at(-1)}x`])).toBe(false);
    expect(ends([...end.slice(0, -1), end.at(-1)!.slice(0, -1)])).toBe(false);
    expect(ends([...end.slice(0, 3), end[3]!.replace(/\w/, "§"), ...end.slice(4)])).toBe(false);
    expect(ends(rows.slice(-8, -1))).toBe(false);
    expect(ends(rows.slice(-2))).toBe(false);
    // never what clears the box or answers a withheld Enter
    expect(claudeRestoredDraft(boxOf(45, end), boxOf(45, end), sent, true)).toBeNull();
  });
});

// Claude takes invisible characters out of a message at its Enter, and until then only does not draw them. What Herdr 1 and
// herdr-core read in its box, character by character, from 2.1.330, 2.1.353 and 2.1.354
describe("a message with invisible characters", () => {
  const whole = (sent: string, shown: string) => claudePasteMatches(boxOf(80, [`❯ <${shown}>`]), `<${sent}>`);
  const reader = (sent: string, shown: string) => claudeReaderPasteMatches(`Claude Code v2.1.354\nmanual mode on\n$  <${shown}>`, `<${sent}>`);
  /** Names a test by code points: a raw U+009F in the output hides all that follows it from what counts the results. */
  const named = (...sents: string[]) => sents.map((sent) => [Array.from(sent, (char) => char.codePointAt(0)!.toString(16)).join(" "), sent] as const);
  const between = (points: string) => points.split(" ").map((point) => [point, `q${String.fromCodePoint(parseInt(point, 16))}z`] as const);
  const FAMILY = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";

  test.each(between("1 8 b c e 1f 7f 80 85 9f 1160 180e 200b 200e 200f 2060 2065 206a 206f feff 1bca0 1bca3 1d173 1d17a e0000 e0001 e001f"))("is matched by the box, and by the prompt without one, that leaves %s out", (_points, sent) => {
    expect([whole(sent, "qz"), reader(sent, "qz")]).toEqual([true, true]);
    // a box that does draw it shows somebody else's text, or a Claude that keeps it
    expect(whole(sent, sent)).toBe(false);
  });

  test.each([
    ...between("ad 600 605 6dd 70f 8e2 200d fe0f fe0e"), ...named("\ud55c\u200d\uae00", "\u06cc\u200d\u062e", "\u0915\u200d\u0937", "1\u200d2", "\u{1f468}\u200d", "\u{1f468}\u200dz"),
  ])("is matched by the box that leaves out what is invisible in %s, which the prompt without one draws", (_points, sent) => {
    const shown = sent.replace(/\p{Cf}|\p{Variation_Selector}/gu, "");
    expect([whole(sent, shown), whole(sent, sent)]).toEqual([true, false]);
    expect([reader(sent, shown), reader(sent, sent)]).toEqual([false, true]);
  });

  test.each(named(
    FAMILY, "\u2764\ufe0f", "\u2764\ufe0e", "\u2764\ufe0f\u200d\u{1f525}", "\u{1f3f3}\ufe0f\u200d\u{1f308}", "1\ufe0f\u20e3", "\u{1f469}\u{1f3fd}\u200d\u{1f4bb}", "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
    "\u0915\u094d\u200d\u0937", "\u0915\u094d\u200d", "\u0dc1\u0dca\u200d\u0dbb", "\u0645\u06cc\u200c\u062e", "q\u200cz", "q\u034fz",
  ))("keeps %s, which Claude draws: it never equals its parts", (_points, sent) => {
    expect([whole(sent, sent), reader(sent, sent)]).toEqual([true, true]);
    const parts = sent.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
    expect([whole(sent, parts), whole(parts, sent), reader(sent, parts), reader(parts, sent)]).toEqual([false, false, false, false]);
  });

  test("shows a mark that turns the direction of writing as a replacement character", () => {
    for (const [, sent] of between("61c 202a 202e 2066 2069")) {
      expect([whole(sent, "q\ufffdz"), reader(sent, "q\ufffdz"), whole(sent, "qz"), reader(sent, "qz")]).toEqual([true, true, false, false]);
    }
  });

  test("never makes another message ours", () => {
    expect(whole("first\u200bmessage", "first message")).toBe(false);
    expect(whole("first\u200bmessage", "firstmessagex")).toBe(false);
    expect(whole("first\u200bmessage", "firstmessag")).toBe(false);
  });

  test.each(invisible.map((paste) => [paste.kind, paste.version, paste.width, paste.scrolled ? "scrolled" : "whole", paste] as const))("is read back from a recorded box: %s on %s, %i columns, %s", (kind, _version, width, _how, { scrolled, sent, rows }) => {
    const matches = (shown: readonly string[], text = sent) => (scrolled ? claudePasteEndMatches : claudePasteMatches)(boxOf(width, shown), text);
    // with a direction mark Claude cuts a message of several rows to one, and nothing shows what follows
    expect(matches(rows)).toBe(kind !== "direction");
    if (kind === "direction") return;
    const middle = Math.floor(rows.length / 2);
    expect(matches([...rows.slice(0, middle), `${rows[middle]}x`, ...rows.slice(middle + 1)])).toBe(false);
    expect(matches([...rows.slice(0, middle), ...rows.slice(middle + 1)])).toBe(false);
    expect(matches(rows, `${sent}x`)).toBe(false);
  });
});

describe("the pasted text read back from Claude's box", () => {
  test("matches Claude 2.1.330's narrow paste only at the exact column breaks", () => {
    const narrow = claudePasteMatches;
    const rule = "─".repeat(41);
    const first = "meets the edge" + " x".repeat(11);
    const second = "x ".repeat(18) + "x";
    const third = "x ".repeat(17) + "x";
    const last = "x x x x x x";
    const sent = [first, second, third, last].join(" ");
    const live = [rule, "❯ " + first, "  " + second, "  " + third, "  " + last, rule, "  ⏸ manual mode on"].join("\n");
    expect(narrow(live, sent)).toBe(true);
    expect(narrow(live, sent.replace("edge ", "edge  "))).toBe(false);
    expect(narrow(live, sent.replace("edge ", "edge\n"))).toBe(false);
    expect(narrow(live, sent + "x")).toBe(false);
    expect(narrow(live.replace("edge", "edit"), sent)).toBe(false);
    expect(narrow(live.replace("  " + last + "\n", "   " + last + "\n"), sent)).toBe(false);
    expect(narrow(live.replace("  " + third + "\n", "  " + third.slice(2) + "\n"), sent)).toBe(false);
    expect(narrow(live.replaceAll(rule, rule + "─"), sent)).toBe(false);
    expect(narrow(live.slice(rule.length + 1), sent)).toBe(false);
  });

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
    // recorded on 2.1.330 and 2.1.354: a word the paste makes too long for its row goes to the next one whole
    const hangul = "가".repeat(10);
    for (const more of ["가", "🏳️‍🌈"]) {
      expect(claudeSendAnywayMatches(box("! echo", `  ${hangul}${more}`), `! echo ${hangul}`, more)).toBe(true);
      expect(claudeSendAnywayMatches(box(`! echo ${hangul}`, `  ${more}`), `! echo ${hangul}`, more)).toBe(false);
    }
    expect(claudeSendAnywayMatches(box(`! echo ${hangul}b`), `! echo ${hangul}`, "b")).toBe(true);
    expect(claudeSendAnywayMatches(box(`! echo ${"가".repeat(10)}`, "  b"), `! echo ${"가".repeat(10)}`, "b")).toBe(false);
  });
});
