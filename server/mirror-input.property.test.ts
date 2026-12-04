import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { mirrorInput } from "./mirror-input.ts";

test("a multilined mirror paste gets exactly one enclosing frame only when an agent is present (#290)", async () => {
  const line = fc.string({ unit: fc.constantFrom("a", "x", "한", "😀", " ", "\t"), minLength: 1, maxLength: 15 });
  await fc.assert(fc.asyncProperty(fc.array(line, { minLength: 2, maxLength: 8 }), fc.constantFrom("\r", "\n", "\r\n"), fc.boolean(),
    async (lines, separator, hasAgent) => {
      const raw = lines.join(separator);
      const agent = async () => hasAgent ? "gjc" : null;
      // Before the fix, the second argument told the bridge whether the mirror was on Windows.
      const encode = (text: string): Promise<string> => mirrorInput.length === 3
        ? Reflect.apply(mirrorInput, undefined, [text, false, agent])
        : mirrorInput(text, agent);
      const framed = await encode(raw);
      expect(framed).toBe(hasAgent ? `\x1b[200~${raw}\x1b[201~` : raw);
      expect(await encode(framed)).toBe(framed);
    }));
});
