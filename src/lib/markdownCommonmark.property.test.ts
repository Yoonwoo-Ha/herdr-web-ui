import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { parsePreviewMarkdown } from "./markdownCommonmark.ts";

test("A file preview resolves case-varied reference links like equivalent inline links (#4177)", () => {
  const key = fc.string({ unit: fc.constantFrom("a", "b", "m", "z", "3"), minLength: 1, maxLength: 12 });
  fc.assert(fc.property(key, key, fc.boolean(), fc.boolean(), (id, label, local, definitionFirst) => {
    const href = local ? `./${id}.md` : `https://example.com/${id}`;
    const definition = `[ref-${id}]: ${href} "Document ${label}"`;
    const reference = `[Read ${label}][REF-${id.toUpperCase()}]`;
    const source = definitionFirst ? `${definition}\n\n${reference}` : `${reference}\n\n${definition}`;
    expect(parsePreviewMarkdown(source)).toEqual(parsePreviewMarkdown(`[Read ${label}](${href} "Document ${label}")`));
  }));
});
