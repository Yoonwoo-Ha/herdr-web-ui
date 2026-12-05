import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { composerMessage } from "./compose.ts";

const text = fc.string({ unit: fc.constantFrom("a", "x", "한", "😀", " ", "\t"), minLength: 1, maxLength: 15 });

test("paste framing does not retain a nested paste delimiter, even when removing one exposes another (#1840)", () => {
  fc.assert(fc.property(text, text, fc.array(fc.constantFrom(0, 1), { minLength: 1, maxLength: 6 }), (left, right, ids) => {
    const nested = ids.reduce((inner, id) => `\x1b[20${inner}${id}~`, "");
    const message = composerMessage(left + nested + right);
    expect(message).toBe(left + right);
    expect(composerMessage(message)).toBe(message);
  }));
});
