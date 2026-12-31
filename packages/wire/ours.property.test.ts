import { expect, test } from "bun:test";
import { fc } from "../protocol/property.test-helpers.ts";
import { inOwn, type Ours, type OwnWords } from "./ours.ts";

/** Words of a language that has each of them otherwise. */
const OWN: OwnWords = {
  text: { " for this session": "（この間）", Model: "モデル", "Thinking level": "思考" }, about: { "Now: ": "現在：" }, detail: { "It may read them for as long as it runs": "いつでも", "Shows first what that allows": "先に", " It may allow more than you see here. Answer it in the terminal.": "（続きは端末で）" },
  label: { "Show all choices": "すべて", "Allow once": "今回", "Allow for this session": "この間は", "Allow for this project": "ここでは", "Always allow": "常に" },
};
const PLACES = Object.keys(OWN) as (keyof Ours)[], ALL = PLACES.flatMap((where) => Object.entries(OWN[where]).map(([one, said]) => ({ where, one, said })));

test("whoever reads a card has what Ovis wrote on it in their language, and each word of the agent and of its command as it is, though it may be one that Ovis uses too (#1979)", () => {
  // an agent may well say "Always allow", and a command have it in a string
  const word = fc.oneof(fc.constantFrom(...ALL.map(({ one }) => one.trim())), fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 12 }).filter((text) => text.trim() !== "")), theirs = fc.array(word, { minLength: 1, maxLength: 4 }).map((words) => words.join(" ").trim());
  fc.assert(fc.property(fc.constantFrom(...ALL), theirs, fc.constantFrom(...PLACES), fc.subarray(ALL), ({ where, one, said }, words, other, more) => {
    const ours = [one, ...more.filter((each) => each.where !== where).map(({ one }) => one)], put = (own: string): string => one.startsWith(" ") ? words + own : one.endsWith(" ") ? own + words : own;
    expect(inOwn(OWN, ours, where, put(one))).toBe(put(said));
    // what an agent says there itself is named as nobody's
    expect(inOwn(OWN, undefined, where, put(one))).toBe(put(one));
    if (!ALL.some((each) => each.where === other && ours.includes(each.one) && (words === each.one || words.endsWith(each.one) || words.startsWith(each.one)))) expect(inOwn(OWN, ours, other, words)).toBe(words);
  }), { examples: [[ALL[0]!, "Select model", "about", []], [ALL.find(({ one }) => one === "Always allow")!, 'echo "Always allow" >> flags', "about", []]] });
});
