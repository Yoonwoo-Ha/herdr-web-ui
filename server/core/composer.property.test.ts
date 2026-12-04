import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { closeBackslash } from "./composer.ts";

const text = fc.string({ unit: fc.constantFrom("a", " ", "한", "😀", "\\", "\t", "\r"), maxLength: 35 });

for (const [agent, pr] of [["claude", "2278"], ["pi", "4100"]] as const) {
  test(`a final backslash is separated from Enter without changing framing for ${agent} (#${pr})`, () => {
    fc.assert(fc.property(text, fc.integer({ min: 1, max: 7 }), fc.boolean(), (before, slashes, framed) => {
      const body = before + "\\".repeat(slashes);
      const wrap = (value: string) => framed ? `\x1b[200~${value}\x1b[201~` : value;
      const closed = closeBackslash(agent, wrap(body));
      expect(closed).toBe(wrap(body + " "));
      expect(closeBackslash(agent, closed)).toBe(closed);
      expect(closeBackslash(agent, wrap(body + "x"))).toBe(wrap(body + "x"));
    }));
  });
}
