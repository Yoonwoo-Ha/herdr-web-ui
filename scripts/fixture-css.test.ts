import { describe, expect, it } from "bun:test";

import { compileFixtureTailwind, extractTailwindCandidates } from "./fixture-css.ts";

describe("fixture-css", () => {
  it("extracts arbitrary variants and quoted values inside brackets alongside plain utilities", () => {
    const source = `
      <div className="[&>svg]:size-4 size-4 bg-(--my-color) z-[calc(var(--z-modal)+4)]" />
      <span className='[content:"a>b"] before:content-["a_b"] data-[armed]:text-[max(var(--fs-input),var(--field-fs))]' />
      const list = ["flex","gap-2"];
    `;
    const candidates = extractTailwindCandidates([source]);
    expect(candidates).toContain("[&>svg]:size-4");
    expect(candidates).toContain("size-4");
    expect(candidates).toContain("bg-(--my-color)");
    expect(candidates).toContain("z-[calc(var(--z-modal)+4)]");
    expect(candidates).toContain('[content:"a>b"]');
    expect(candidates).toContain('before:content-["a_b"]');
    expect(candidates).toContain("data-[armed]:text-[max(var(--fs-input),var(--field-fs))]");
    expect(candidates).toContain("flex");
    expect(candidates).toContain("gap-2");
  });

  it("compiles arbitrary SVG-child variants beside plain utilities", async () => {
    const css = await compileFixtureTailwind({
      sources: ['<div className="[&>svg]:size-4 size-4" />'],
    });
    expect(css).toContain("\\[\\&\\>svg\\]\\:size-4");
    expect(css).toContain(".size-4");
  });
});
