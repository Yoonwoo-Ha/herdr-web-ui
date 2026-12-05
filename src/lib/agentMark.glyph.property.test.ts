import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { fallbackInitial } from "./agentMark.ts";

test("prefixes drawn from any Unicode private-use plane do not change a fallback initial (#817)", () => {
  const glyph = fc.oneof(
    fc.integer({ min: 0xe000, max: 0xf8ff }),
    fc.integer({ min: 0xf0000, max: 0xffffd }),
    fc.integer({ min: 0x100000, max: 0x10fffd }),
  );
  fc.assert(fc.property(
    fc.array(glyph, { minLength: 1, maxLength: 12 }),
    fc.constantFrom("agent", "한글", "éclair", "ßeta", "owl"),
    (prefix, label) => {
      expect(fallbackInitial(` ${String.fromCodePoint(...prefix)} ${label}`)).toBe(label.slice(0, 1).toUpperCase());
    },
  ));
});
