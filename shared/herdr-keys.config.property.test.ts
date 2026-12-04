import { expect, test } from "bun:test";
import { parseHerdrBinding, resolveHerdrKeys } from "./herdr-keys.ts";
import { fc } from "./property.test-helpers.ts";

test("prefix lists keep distinct chords in their first configured order (#3113)", () => {
  const chord = fc.integer({ min: 1, max: 24 }).map((key) => `ctrl+f${key}`);
  const list = fc.array(chord, { minLength: 1, maxLength: 8 });
  fc.assert(fc.property(chord, list, list, (first, more, extra) => {
    const primary = [first, ...more];
    const result = resolveHerdrKeys({ prefix: primary, extra_prefixes: extra });
    expect(result.prefix).toBe(first);
    expect(result.prefixes).toEqual([...new Set([...primary, ...extra])]);
  }));
});

test("the literal plus and its named alias denote the same chord with any modifier order (#3113)", () => {
  const modifiers = fc.uniqueArray(fc.constantFrom("ctrl", "alt", "shift", "cmd", "hyper"));
  fc.assert(fc.property(modifiers, fc.boolean(), (parts, prefixed) => {
    const start = [...(prefixed ? ["prefix"] : []), ...parts];
    const named = parseHerdrBinding([...start, "plus"].join("+"));
    expect(named?.chord.key).toBe("+");
    expect(parseHerdrBinding([...start, "+"].join("+"))).toEqual(named);
  }));
});
