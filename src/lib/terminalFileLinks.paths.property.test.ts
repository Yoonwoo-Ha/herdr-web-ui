import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { hyperlinkFilter } from "./terminalFileLinks.ts";

const linkId = fc.string({ unit: fc.constantFrom("a", "Z", "7", "-", "_"), minLength: 1, maxLength: 10 });

test("unsupported OSC 8 links add no underline when no visible link is open (#763)", () => {
  fc.assert(fc.property(fc.array(linkId, { minLength: 1, maxLength: 10 }), (ids) => {
    const filter = hyperlinkFilter();
    for (const id of ids) {
      expect(filter.handler(`id=${id};omo-panel:${id}`)).toBe(true);
      expect(filter.handler(";")).toBe(false);
    }
  }));
});
