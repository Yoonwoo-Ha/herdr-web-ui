import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { codeIsFilePath, splitFilePaths } from "./filePaths.ts";

const cjk = fc.string({ unit: fc.constantFrom("한", "글", "字", "ね", "語", "路"), minLength: 1, maxLength: 8 });

test("non-Latin file names survive prose extraction and spaces work in code spans (#1271)", () => {
  fc.assert(fc.property(cjk, cjk, cjk, fc.integer({ min: 1, max: 500 }), (dir, stem, extra, line) => {
    const bare = `${dir}/${stem}.md:${line}`;
    expect(splitFilePaths(`see ${bare} now`)).toEqual(["see ", { path: bare }, " now"]);
    expect(codeIsFilePath(`${dir}/${stem} ${extra}.md:${line}`)).toBe(true);
  }));
});
