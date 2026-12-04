import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { stripPaneChrome } from "./paneName.ts";

test("only the final folder is removed from a Codex row, preserving earlier separators in the thread (#989)", () => {
  const fragment = fc.string({ unit: fc.constantFrom("a", "B", "한", "é", "🦉"), minLength: 1, maxLength: 16 });
  fc.assert(fc.property(fc.array(fragment, { minLength: 2, maxLength: 8 }), fragment, (parts, folder) => {
    const thread = parts.join(" | ");
    const title = `${thread} | ${folder}`;
    expect(stripPaneChrome(title, "codex")).toBe(thread);
    expect(stripPaneChrome(title, "codex", true)).toBe(title);
    expect(stripPaneChrome(title, "claude")).toBe(title);
  }));
});
