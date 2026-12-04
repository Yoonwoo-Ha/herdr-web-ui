import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { viewedPanes } from "./lastViewedPane.ts";

test("after a reload each PC, tab and workspace opens its own last viewed pane (#1150)", () => {
  const view = fc.record({
    scope: fc.constantFrom("tab" as const, "workspace" as const),
    machine: fc.nat(2), parent: fc.nat(4), pane: fc.nat(9),
  });
  fc.assert(fc.property(fc.array(view, { minLength: 1, maxLength: 50 }), (history) => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
    const active = viewedPanes(() => storage);
    for (const { scope, machine, parent, pane } of history) active.remember(scope, `pc-${machine}`, `parent-${parent}`, `pane-${pane}`);
    const reloaded = viewedPanes(() => storage);
    for (const { scope, machine, parent } of history) {
      const last = history.filter((view) => view.scope === scope && view.machine === machine && view.parent === parent).at(-1);
      if (!last) throw new Error("Expected a visit from the generated history");
      expect(reloaded.get(scope, `pc-${machine}`, `parent-${parent}`)).toBe(`pane-${last.pane}`);
    }
  }));
});
