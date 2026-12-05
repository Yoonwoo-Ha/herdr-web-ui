import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { testTerminal } from "./ghostty/testTerminal.test-support.ts";
import { columnAt, rowHtml } from "./terminalFold.ts";

test("Kitty placeholders are equivalent to blank cells in folded text and character-to-column mapping (#4878)", async () => {
  const term = await testTerminal({ cols: 50, rows: 2 });
  try {
    const marks = fc.string({ unit: fc.constantFrom("\u0305", "\u030d", "\u030e"), minLength: 1, maxLength: 4 });
    const letters = fc.string({ unit: fc.constantFrom("a", "b", "x"), minLength: 1, maxLength: 8 });
    fc.assert(fc.property(letters, marks, letters, (left, diacritics, right) => {
      term.reset();
      term.write(left + "\u{10eeee}" + diacritics + right);
      const line = term.buffer.active.getLine(0);
      const scratch = line?.getCell(0);
      if (!line || !scratch) throw new Error("the printed terminal row must have cells");
      expect(rowHtml(line, term.cols, {}, scratch)).toBe(`${left} ${right}`);
      expect(columnAt(line, term.cols, left.length + 1, scratch)).toBe(left.length + 1);
    }));
  } finally { term.dispose(); }
});
