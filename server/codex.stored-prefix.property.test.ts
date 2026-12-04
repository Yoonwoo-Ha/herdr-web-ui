import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { storedCwds } from "./codex.ts";

const folder = fc.string({ unit: fc.constantFrom("a", "Z", "7", "-", "한", "é"), minLength: 1, maxLength: 10 });

test("prefixed and plain Windows directory spellings find the same stored Codex cwd variants (#582)", () => {
  fc.assert(fc.property(folder, folder, fc.boolean(), (parent, child, unc) => {
    const tail = `${parent}\\${child}`;
    const plain = unc ? `\\\\host\\${tail}` : `d:\\${tail}`;
    const prefixed = unc ? `\\\\?\\UNC\\host\\${tail}` : `\\\\?\\${plain}`;
    expect(storedCwds(prefixed)).toEqual([plain, prefixed]);
    expect(storedCwds(plain)).toEqual([plain, prefixed]);
  }));
});
