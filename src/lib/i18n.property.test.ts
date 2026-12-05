import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { resolveLanguage } from "./i18n.ts";

test("adding lower-priority supported languages cannot override a preferred English variant (#496)", () => {
  fc.assert(fc.property(
    fc.array(fc.constantFrom("fr", "de-DE", "es-MX", "ar"), { maxLength: 8 }),
    fc.constantFrom("en", "en-GB", "EN-au", "en-Latn-CA"),
    fc.array(fc.constantFrom("ja-JP", "ko", "zh-TW"), { minLength: 1, maxLength: 8 }),
    (unsupported, english, later) => {
      expect(resolveLanguage("system", [...unsupported, english, ...later])).toBe("en");
    },
  ));
});
