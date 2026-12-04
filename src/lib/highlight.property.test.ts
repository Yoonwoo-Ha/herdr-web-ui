import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { normalizeCode } from "./highlight.ts";

test("Code selection normalizes line endings without dropping any terminal whitespace (#710)", () => {
  const line = fc.string({ unit: fc.constantFrom("a", "7", " ", "\t", "한", "😀"), maxLength: 12 });
  const ending = fc.constantFrom("\n", "\r\n");
  fc.assert(fc.property(fc.array(fc.tuple(line, ending), { minLength: 1, maxLength: 20 }), (lines) => {
    const source = lines.map(([text, newline]) => text + newline).join("");
    const expected = lines.map(([text]) => `${text}\n`).join("");
    expect(normalizeCode(source)).toBe(expected);
  }));
});
