import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { unwrapAgentRows } from "./agentCopy.ts";

test("Copying a wrapped reply restores soft breaks but keeps transcript-authored newlines (#2575)", () => {
  const word = fc.string({ unit: fc.constantFrom("a", "Z", "7"), minLength: 1, maxLength: 12 });
  const markers = fc.constantFrom("- ", "* ", "1. ", "23. ");
  fc.assert(fc.property(word, word, fc.integer({ min: 0, max: 5 }), markers, fc.constantFrom("\n", "\r\n"),
    (left, right, firstCol, marker, newline) => {
      const indent = " ".repeat(firstCol + marker.length);
      const rows = `${marker}${left}${newline}${indent}${right}`;
      const cols = firstCol + marker.length + left.length;
      expect(unwrapAgentRows(rows, cols, firstCol, [`${left} ${right}`])).toBe(`${marker}${left} ${right}`);
      expect(unwrapAgentRows(rows, cols, firstCol, [`${left}\n${right}`])).toBe(rows);
    }));
});
