import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { toolPathLabel, toolPathRoot } from "./workspacePath.ts";

const segment = fc.string({ unit: fc.constantFrom("a", "Z", "7", "-", "한"), minLength: 1, maxLength: 8 });

test("a forward-slash UNC workspace does not shorten the path displayed in a tool result (#2195)", () => {
  fc.assert(fc.property(segment, segment, segment, segment, (host, share, folder, stem) => {
    const root = `//${host}/${share}/${folder}`;
    const file = `${root}/${stem}.ts`;
    expect(toolPathLabel(file, toolPathRoot(`${root}/`))).toBe(file);
  }));
});
