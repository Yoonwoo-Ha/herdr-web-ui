import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { buildSnapshot, type HcTerminal } from "./snapshot.ts";

test("a pane's fixed pixel extent leaves the rest of the tab to its weighted sibling (#4011)", () => {
  const terminal = (address: string): HcTerminal => ({ address, cols: 120, rows: 40, cwd: "/work", state: "live" });
  fc.assert(fc.property(fc.integer({ min: 110, max: 890 }), fc.integer({ min: 1, max: 40 }), fc.boolean(), (px, weight, row) => {
    const root = {
      type: row ? "row" : "column", id: "root",
      children: [
        { type: "block", id: "fixed", content: { terminal: "t1" }, size: { px } },
        { type: "block", id: "weighted", content: { terminal: "t2" }, size: { weight } },
      ],
    };
    const layout = { spaces: [{ id: "s1", name: "work", tabs: [{ id: "tab1", name: "", root }] }] };
    const snapshot = buildSnapshot([terminal("t1"), terminal("t2")], layout, "0.1.17");
    expect(snapshot.layouts[0]?.panes.map(({ rect }) => row ? rect.width : rect.height)).toEqual([px, 1000 - px]);
  }));
});
