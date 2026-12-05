import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { insertMentionAt, placedMention, removeMention } from "./compose.ts";

test("an uploaded mention is inserted as a whole token at the caret's grapheme boundary and can be removed losslessly (#3980)", () => {
  const text = fc.string({ unit: fc.constantFrom("a", "b", "한", "界"), minLength: 1, maxLength: 12 });
  const cluster = fc.constantFrom("e\u0301", "😀", "👩‍💻");
  fc.assert(fc.property(text, cluster, text, fc.integer({ min: 0, max: 30 }), (left, glyph, right, offset) => {
    const before = `/ask ${left}`;
    const original = `${before}${glyph}${right}`;
    const mention = "@/tmp/image.png ";
    const inserted = insertMentionAt(original, mention, before.length + (offset % glyph.length));
    expect(inserted.text).toBe(`${before} ${mention}${glyph}${right}`);
    expect(removeMention(inserted.text, placedMention(inserted, mention)).text).toBe(original);
  }));
});
