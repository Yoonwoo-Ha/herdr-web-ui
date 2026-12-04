import { expect, test } from "bun:test";
import { pushPaneTitle } from "./notify-policy.ts";
import { fc } from "./property.test-helpers.ts";

const folder = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é"), minLength: 1, maxLength: 10 });

test("an unlabeled push title is the last folder of a path-shaped terminal title (#3291)", () => {
  fc.assert(fc.property(folder, folder, fc.constantFrom("/", "D:\\"), (parent, leaf, root) => {
    const separator = root.endsWith("/") ? "/" : "\\";
    const cwd = `${root}${parent}${separator}${leaf}`;
    const pane = { pane_id: "w1:p1", cwd, terminal_title: `fixture@pc:${cwd}`, terminal_title_stripped: cwd, agent: null, label: null };
    expect(pushPaneTitle(pane)).toBe(leaf);
  }));
});
