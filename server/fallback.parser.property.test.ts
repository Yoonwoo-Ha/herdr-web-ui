import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseFallbackPrompt } from "./prompt.ts";

const tick = fc.integer({ min: 1, max: 58 });
const menu = (question: string) => [question, "", "❯ 1. Yes", "  2. No", "", "Enter to select · ↑/↓ to navigate · Esc to cancel"];

test("an omp fallback card's identity ignores spinner and elapsed time, not the question (#3413)", () => {
  fc.assert(fc.property(tick, (seconds) => {
    const id = (question: string, spinner: string, elapsed: number) =>
      parseFallbackPrompt("omp", [...menu(question), "", ` ${spinner} 6m ${elapsed}s · ⬢ Ask fixture · 🗑 …PsA/home/fixture · ◫ 5.7%/131K ⟲`].join("\n")).id;
    expect(id("Run the tests?", "⠙", seconds + 1)).toBe(id("Run the tests?", "⠋", seconds));
    expect(id("Run the build?", "⠋", seconds)).not.toBe(id("Run the tests?", "⠋", seconds));
  }));
});

test("a Claude fallback card's identity survives progress ticks but distinguishes tasks (#377)", () => {
  fc.assert(fc.property(tick, (seconds) => {
    const id = (task: string, spinner: string, elapsed: number, tokens: number) =>
      parseFallbackPrompt("claude", [`${spinner} ${task}… (${elapsed}s · ↓ ${tokens} tokens)`, "", ...menu("Run the tests?")].join("\n")).id;
    expect(id("Checking", "✶", seconds + 1, seconds + 10)).toBe(id("Checking", "✢", seconds, seconds));
    expect(id("Building", "✢", seconds, seconds)).not.toBe(id("Checking", "✢", seconds, seconds));
  }));
});

test("a framed GJC question's identity depends on its content, not earlier terminal output (#1020)", () => {
  fc.assert(fc.property(tick, fc.integer({ min: 14, max: 70 }), (seconds, width) => {
    const rule = "─".repeat(width);
    const id = (topic: string, prior: number) => parseFallbackPrompt("gjc", [
      `Earlier output ${prior}`, `◷ 12h${prior}m`, rule, "", `Which ${topic}?`, "", rule,
      "│❯ First     │", "│  Second    │", rule, "", "up/down navigate  enter select  esc cancel", "", rule,
    ].join("\n")).id;
    expect(id("approach", seconds + 1)).toBe(id("approach", seconds));
    expect(id("workspace", seconds)).not.toBe(id("approach", seconds));
  }));
});
