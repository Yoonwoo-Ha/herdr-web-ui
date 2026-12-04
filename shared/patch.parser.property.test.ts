import { expect, test } from "bun:test";
import { patchText } from "./patch.ts";
import { fc } from "./property.test-helpers.ts";

test("a patch round trips through a script literal even when it contains megabytes of edits (#4517)", () => {
  fc.assert(fc.property(fc.integer({ min: 30_000, max: 38_000 }), fc.boolean(), (rows, backtick) => {
    const line = '+const path = "C:\\\\tmp\\\\a.txt"; // line of a large edit\n';
    const patch = `*** Begin Patch\n*** Add File: big.ts\n${line.repeat(rows)}*** End Patch\n`;
    const literal = backtick ? `\`${patch}\`` : JSON.stringify(patch);
    expect(patchText(`await tools.apply_patch(  ${literal});`)).toBe(patch);
  }), { numRuns: 16 });
});
