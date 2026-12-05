import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { autoTabLabel } from "./tabName.ts";

test("a numbered tab uses the agent's thread title even if an old label holds an attachment path (#2681)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 99 }), fc.integer({ min: 1, max: 9999 }), (number, task) => {
    const title = `Review task ${task}`;
    const pane = {
      pane_id: "w1:p2", terminal_id: "term_b", agent: "codex", cwd: "/work/app",
      terminal_title_stripped: `${title} | app`,
    };
    const labels = { "w1:p2|term_b": `@/work/app/paste-${task}.png` };
    expect(autoTabLabel({ label: String(number), number }, [pane], "local", labels)).toBe(title);
  }));
});
