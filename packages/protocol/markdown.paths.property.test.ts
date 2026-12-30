import { bareAddressAt, readBareAddress } from "./markdown.ts";
import { expect, test } from "bun:test";
import { markdownFileTarget } from "./markdownLinks.ts";
import { fc } from "./property.test-helpers.ts";

const name = fc.string({ unit: fc.constantFrom("A", "한", "字", "é", "👩‍💻", "#", "%"), minLength: 1, maxLength: 10 });

test("a percent-encoded Markdown destination decodes once and keeps its line reference (#2750)", () => {
  fc.assert(fc.property(name, name, fc.integer({ min: 1, max: 500 }), (folder, stem, line) => {
    const file = `${stem} %20.md`;
    const suffix = `#L${line}`;
    const href = `/docs/${encodeURIComponent(folder)}/${encodeURIComponent(file)}${suffix}`;
    expect(markdownFileTarget(href)).toBe(`/docs/${folder}/${file}${suffix}`);
  }));
});

test("an underscore can open emphasis on a sandbox address", () => {
  const words = "_sandbox:/mnt/data/report.md_";
  expect(bareAddressAt(words, 1)).toBeNull();
  const match = bareAddressAt(words, 1, true);
  expect(match).not.toBeNull();
  expect(readBareAddress(match!, true).node).toMatchObject({ type: "file", path: "/mnt/data/report.md" });
});
