import { expect, test } from "bun:test";
import { paneTitle } from "./notify-policy.ts";
import { fc } from "./property.test-helpers.ts";

test("introducing a blank title does not change an untitled pane's folder fallback (#3234)", () => {
  const blank = fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\u3000"), maxLength: 12 });
  fc.assert(fc.property(fc.string({ maxLength: 25 }), blank, (folder, title) => {
    const cwd = `/work/${folder}`;
    const pane = { pane_id: "w1:p1", cwd, terminal_title: title };
    expect(paneTitle({ ...pane, terminal_title_stripped: title })).toBe(cwd);
  }));
});
