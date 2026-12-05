import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { buildSnapshot } from "./snapshot.ts";

const folder = fc.string({ unit: fc.constantFrom("a", "Z", "7", "_", "한", "é"), minLength: 1, maxLength: 10 });

test("an unnamed workspace uses the last folder of a Windows path regardless of slash spelling (#3046)", () => {
  fc.assert(fc.property(folder, folder, fc.boolean(), (parent, leaf, trailing) => {
    const cwd = `D:\\${parent}\\${leaf}${trailing ? "\\" : ""}`;
    const terminal = { address: "t1", cols: 120, rows: 40, cwd, state: "live", labels: { "herdr.space": "s1" } };
    const layout = { spaces: [{ id: "s1", name: "", folder: cwd, tabs: [{ id: "tab1", name: "", root: { type: "block", id: "p1", content: { terminal: "t1" } } }] }] };
    expect(buildSnapshot([terminal], layout, "0.1.17").workspaces[0]?.label).toBe(leaf);
    expect(buildSnapshot([terminal], { spaces: [{ ...layout.spaces[0], id: "s1", folder: cwd.replaceAll("\\", "/") }] }, "0.1.17").workspaces[0]?.label).toBe(leaf);
  }));
});
