import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { firstLetter } from "./first-letter.ts";

/** Letters of many scripts, among them some that are two signs or more, or become so when they are large. */
const letter = fc.constantFrom("a", "Z", "é", "e\u0301", "한", "\u1112\u1161\u11ab", "あ", "が", "日", "ß", "ŉ", "ΐ", "कि", "ж", "א", "𝒜", "𐐨", "7");
/** What stands in names and is no letter: signs that only the font of a terminal has, from all three places for those, pictures, dots and what nobody sees. */
const sign = fc.oneof(fc.constantFrom("\uf489", "\ue000", "\uf8ff", "\u{f0000}", "\u{10fffd}", "🚀", "👩‍💻", "✳", "⠋", "·", "@", "/", "-", " ", "\u200b", "\u0000", "\ud83d", "\udc00"), fc.integer({ min: 0xe000, max: 0xf8ff }).map((code) => String.fromCodePoint(code)));

test("The sign of an agent that nobody knows is the first letter of its name, whole and one alone, whatever stands before it (#817)", () => {
  fc.assert(fc.property(fc.array(sign, { maxLength: 4 }), letter, fc.array(fc.oneof(letter, sign), { maxLength: 4 }), (before, first, rest) => {
    const shown = firstLetter([...before, first, ...rest].join(""));
    expect(shown).toMatch(/^[\p{L}\p{N}]\p{M}*$/u);
    expect(shown.toLowerCase().normalize("NFC")).toStartWith(String.fromCodePoint(first.normalize("NFC").toLowerCase().codePointAt(0)!));
  }), { examples: [[["\uf489", " "], "c", ["ustom"]], [[], "ß", ["eta"]]] });
});

test("A name without a letter has no broken sign for one (#817)", () => {
  fc.assert(fc.property(fc.array(sign, { maxLength: 6 }), (name) => expect(firstLetter(name.join(""))).toBe("?")));
});
