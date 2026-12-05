import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { testTerminal } from "./ghostty/testTerminal.test-support.ts";

test("erasing a complete row breaks the following row's soft wrap without erasing its text (#4828)", async () => {
  const cols = fc.integer({ min: 4, max: 20 });
  const tail = fc.string({ unit: fc.constantFrom("x", "y", "z"), minLength: 1, maxLength: 3 });
  await fc.assert(fc.asyncProperty(cols, tail, fc.boolean(), fc.boolean(), async (width, suffix, wide, selective) => {
    const term = await testTerminal({ cols: width, rows: 2 });
    try {
      const last = wide ? "界" : "a";
      const cursorColumn = width - (wide ? 1 : 0);
      term.write(`${"a".repeat(cursorColumn - 1)}${last}${suffix}`);
      expect(term.buffer.active.getLine(1)?.isWrapped).toBe(true);
      term.write(`\x1b[1;${cursorColumn}H\x1b[${selective ? "?" : ""}1J`);
      const following = term.buffer.active.getLine(1);
      expect([following?.isWrapped, following?.translateToString(true)]).toEqual([false, suffix]);
    } finally { term.dispose(); }
  }));
});
