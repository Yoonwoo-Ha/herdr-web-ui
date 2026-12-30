import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";

const unsaid = (terminal: string): string | null => agentOf("hermes")!.unsaid?.(terminal) ?? null;
const recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8")).split("\n").map((row) => row.trimEnd()).join("\n").trimEnd();
/** Words in rows of so many columns. */
const rows = (words: string, columns: number): string[] => words.split(" ").reduce<string[]>((all, word) => all.length > 0 && Bun.stringWidth(`${all.at(-1)} ${word}`) <= columns ? all.with(-1, `${all.at(-1)} ${word}`) : [...all, word], []);

/** What a Hermes says as it starts, or after /clear, and what stands in its line: words of its own, or somebody's. `modern`: its line as 0.23 draws that. */
interface Fresh { columns: number; cleared: boolean; tip: string | null; newer: boolean; line: string; modern: boolean }
function screen({ columns, cleared, tip, newer, line, modern }: Fresh, said: readonly string[] = []): string {
  const rule = "─".repeat(columns), hint = tip === null ? [] : rows(`✦ Tip: ${tip}`, columns), status = " ☤ stub │ ctx -- │ 2s";
  return [
    ...cleared ? ["  ✨ (◕‿◕)✨ Fresh start! Screen cleared and conversation reset.", "", ...hint] : [...rows("Welcome to Hermes Agent! Type your message or /help for commands.", columns), ...hint], "",
    ...newer ? ["⚠ update available", ""] : [], ...said, ...modern ? [rule, `❯ ${line}`, rule, status] : [status, rule, `❯ ${line}`, rule],
  ].join("\n");
}

const words = fc.array(fc.constantFrom("say", "the", "cart", "/history", "again", "—", "부엌", "10%", "profile:"), { minLength: 1, maxLength: 20 }).map((all) => all.join(" "));
const fresh: fc.Arbitrary<Fresh> = fc.record({ columns: fc.integer({ min: 34, max: 160 }), cleared: fc.boolean(), tip: fc.option(words), newer: fc.boolean(), line: words.map((all) => all.slice(0, 20).trim()), modern: fc.boolean() });
/** What comes on the screen with the first thing that somebody does there: their words as 0.21 and 0.23 draw them, an answer, a tool, or why there is none. */
const done = fc.oneof(
  words.map((all) => ["─".repeat(40), `● ${all}`, "Initializing agent...", "─".repeat(40), ""]), words.map((all) => ["─".repeat(40), `❯ ${all}`, "─".repeat(40), ""]),
  words.map((all) => ["╭─ ☤ Hermes ─────╮", all, "╰────────────────╯"]), fc.constant(["  ┊ 💻 preparing terminal…"]), fc.constant(["⚠ No API key is set. Run hermes setup.", ""]), fc.constant(["(^_^)v New session started!", ""]),
);

const DRAWN: Fresh = { columns: 119, cleared: false, tip: "/history prints the current conversation in-line without leaving the CLI — useful for a quick re-read.", newer: true, line: "Plan a feature, then build it step by step", modern: false };
test("a Hermes is new for as long as nothing stands between its own words and its line, in every width and both layouts, and only from its last welcome on (#618, #7955)", () => {
  // the screens below are drawn as Hermes draws them
  const real = recorded("0.21.5-start.ansi"), own = real.slice(real.indexOf("Welcome to Hermes"));
  expect(screen(DRAWN).replace("available\n\n", "available\n").replace(/ ☤ .*/, "")).toBe(own.replace(/ ☤ .*/, ""));
  expect(unsaid(real)).toBe(own);
  fc.assert(fc.property(fresh, fc.option(done), fc.option(fc.tuple(fresh, done)), (now, does, before) => {
    const own = screen(now, does ?? []);
    expect(unsaid(`${before ? screen(...before) : "$ hermes"}\n${own}`)).toBe(does ? null : own);
  }), { examples: [[DRAWN, null, null], [DRAWN, ["─".repeat(40), "● please do 60 steps", "─".repeat(40)], null], [{ ...DRAWN, cleared: true }, null, [DRAWN, ["─".repeat(40), "● please do 60 steps", "─".repeat(40)]]]] });
  for (const name of ["0.21.5-idle.ansi", "0.23.6-idle-49.ansi", "0.23.6-working.ansi", "0.21.5-question.ansi"]) expect([name, unsaid(recorded(name))]).toEqual([name, null]);
});
