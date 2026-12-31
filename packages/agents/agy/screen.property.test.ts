import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";

const agy = agentOf("agy")!, NOW = " (alt+m to send immediately)";
/** So narrow it has no room for what it says of the last one that it keeps. */
const NARROW = 40, MODEL = "Gemini 4 Neon · high";
/** Its screen, so many columns wide: what was said last, the messages that it keeps, and its line with the row under that. `cuts`: what stands where the end of a row had no room. */
function drawn({ said, keeps, wide, works, between, cuts, runs }: { said: readonly string[]; keeps: readonly string[]; wide: number; works: boolean; between: boolean; cuts: string; runs: number }): string {
  const cut = (text: string, room: number, sign = "..."): string => text.length > room ? `${text.slice(0, room - sign.length)}${sign}` : text, rule = "─".repeat(wide);
  const rows = keeps.map((text, at) => wide < NARROW ? cut(`▸ ${text}`, wide) : at < keeps.length - 1 ? `▸ ${cut(text, wide - 2)}` : `▸ ${cut(text, wide - 2 - NOW.length)}${NOW}`);
  const hint = `${keeps.length > 0 ? "  Press up to edit queued messages" : works ? "esc to cancel" : "? for shortcuts"}${runs > 0 ? ` · ${runs} task(s) · /tasks` : ""}`, gap = wide - hint.length - MODEL.length;
  // what stands at the right goes first
  return ["> Run the tests", "", ...said, "", ...rows, ...between ? ["  ● Subagent(Look at the door)  Running"] : [], rule, ">", rule, gap < 2 ? cut(hint, wide, cuts) : `${hint}${" ".repeat(gap)}${MODEL}`].join("\n");
}

const words = fc.string({ minLength: 1, maxLength: 160 }).map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean);
it("tells of the messages that Antigravity keeps until its turn or its jobs are over, whatever they say and however narrow it is, and of none where it keeps none (#5657)", () => {
  const one = { said: [], keeps: ["Then push it"], wide: 120, works: false, between: false, cuts: "", runs: 0 };
  fc.assert(fc.property(fc.record({
    said: fc.array(fc.oneof(words, fc.constantFrom("▸ Thought for 8s, 310 tokens", `▸ Say it twice${NOW}`, "Press up to edit queued messages")), { maxLength: 3 }),
    keeps: fc.array(words, { maxLength: 4 }), wide: fc.oneof(fc.integer({ min: 14, max: 60 }), fc.integer({ min: 60, max: 200 })), works: fc.boolean(), between: fc.boolean(), cuts: fc.constantFrom("", "…", "..."), runs: fc.nat({ max: 2 }),
  }), (screen) => {
    const { keeps, wide, between } = screen, count = agy.queued?.(drawn(screen));
    // with something else over its line, or in so little room, nobody sees how many
    expect(count).toBe(between || wide < NARROW ? Math.min(1, keeps.length) : keeps.length);
  }), { examples: [[{ ...one, said: ["They run in the background."] }], [{ ...one, wide: 24, cuts: "…" }], [{ ...one, between: true, runs: 1 }]] });
  expect(agy.queued?.(readFileSync(new URL("recordings/1.6.3-input-queued.ansi", import.meta.url), "utf8"))).toBe(1);
});
