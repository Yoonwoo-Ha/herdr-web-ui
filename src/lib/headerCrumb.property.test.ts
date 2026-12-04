import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { headerCrumb } from "./headerCrumb.ts";

test("a folder matching the PC is deduplicated only when the PC name is visible (#1227)", () => {
  const folder = fc.string({ unit: fc.constantFrom("a", "B", "-", "한", "é", "🦉"), minLength: 1, maxLength: 24 });
  fc.assert(fc.property(folder, fc.integer({ min: 2, max: 20 }), fc.boolean(), (machine, count, windows) => {
    const cwd = windows ? `C:\\work\\${machine}` : `/work/${machine}`;
    const input = { machine, workspace: "Workspace 1", title: "Pane 2", cwd };
    expect(headerCrumb({ ...input, machineCount: 1 }).folder).toBe(machine);
    expect(headerCrumb({ ...input, machineCount: count }).folder).toBeNull();
  }));
});
