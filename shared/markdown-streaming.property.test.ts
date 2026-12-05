import { expect, test } from "bun:test";
import { healStreamingMarkdown, parseMarkdown } from "./markdown.ts";
import { fc } from "./property.test-helpers.ts";

test("An open streaming mark draws the same structure as the completed mark (#5200)", () => {
  const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é"), minLength: 2, maxLength: 14 });
  const mark = fc.constantFrom("`", "**", "__", "~~", "*", "_");
  const quote = fc.constantFrom("", "> ", "> > ");
  fc.assert(fc.property(word, word, mark, quote, (left, right, delimiter, prefix) => {
    const partial = `intro\n\n${prefix}label ${delimiter}${left} ${right}`;
    expect(parseMarkdown(healStreamingMarkdown(partial))).toEqual(parseMarkdown(`${partial}${delimiter}`));
  }));
});
