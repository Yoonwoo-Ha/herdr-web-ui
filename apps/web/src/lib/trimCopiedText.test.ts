import { describe, expect, test } from "bun:test";
import { trimCopiedText } from "./trimCopiedText.ts";

describe("trimCopiedText", () => {
  test("strips trailing spaces and tabs on each line while preserving leading indentation", () => {
    expect(trimCopiedText("  first line   \n\tsecond line\t \nthird")).toBe("  first line\n\tsecond line\nthird");
  });

  test("strips trailing blank lines while keeping internal blank lines", () => {
    expect(trimCopiedText("alpha   \n\nbeta  \n   \n\n")).toBe("alpha\n\nbeta");
  });

  test("preserves CRLF line endings while trimming spaces before CR and trailing CRLF runs", () => {
    expect(trimCopiedText("one   \r\ntwo\t\r\n   \r\n\r\n")).toBe("one\r\ntwo");
  });

  test("handles empty strings and whitespace-only input", () => {
    expect(trimCopiedText("")).toBe("");
    expect(trimCopiedText("   \n\t \n")).toBe("");
  });

  test("runs in linear time on long internal whitespace and newline runs without backtracking", () => {
    const longSpaces = `a${" ".repeat(32_000)}b`;
    const longNewlines = `x${"\n".repeat(32_000)}y`;
    const t0 = performance.now();
    expect(trimCopiedText(longSpaces)).toBe(longSpaces);
    expect(trimCopiedText(longNewlines)).toBe(longNewlines);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
