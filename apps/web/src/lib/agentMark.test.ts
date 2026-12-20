import { expect, test } from "bun:test";

import { fallbackInitial } from "./agentMark.ts";

test("private-use agent glyphs never become visible fallback text", () => {
  expect(fallbackInitial("")).toBe("?");
  expect(fallbackInitial("opencode")).toBe("O");
  // The lower and upper bounds of all three private-use ranges, including supplementary code points.
  const glyphs = String.fromCodePoint(0xe000, 0xf8ff, 0xf0000, 0xffffd, 0x100000, 0x10fffd);
  for (const label of ["agent", "한글", "éclair", "ßeta"]) {
    expect(fallbackInitial(` ${glyphs} ${label}`)).toBe(label[0]!.toUpperCase());
  }
});

test("fallback initials preserve ordinary agent labels", () => {
  expect(fallbackInitial("deepseek")).toBe("D");
  expect(fallbackInitial("  claude ")).toBe("C");
});
