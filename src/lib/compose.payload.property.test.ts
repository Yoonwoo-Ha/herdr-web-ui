import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { composerPayload } from "./compose.ts";

test("composer payload contains the normalized text only, leaving Enter to a separate key (commit 9e29809583)", () => {
  const text = fc.string({ unit: fc.constantFrom("a", "x", "한", "😀", " ", "\t"), minLength: 1, maxLength: 15 });
  const newline = fc.constantFrom("\r", "\n", "\r\n");
  fc.assert(fc.property(text, text, newline, newline, fc.boolean(), (left, right, separator, trailing, framed) => {
    const body = `${left}\r${right}`;
    expect(composerPayload(left + separator + right + trailing, framed)).toBe(framed ? `\x1b[200~${body}\x1b[201~` : body);
  }));
});
