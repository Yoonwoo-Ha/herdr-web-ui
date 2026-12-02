import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { answerKeys, parseInteractivePrompt } from "../prompt.ts";

// Claude Code 2.1.330 in hc 0.1.23, after a Haiku 5.5 response and a Sonnet 5.5 pick in the composer (C10).
const screen = readFileSync(new URL("../fixtures/claude-model-switch-2.1.330-120.txt", import.meta.url), "utf8");

it("answers Claude's cached-conversation model confirmation through the card's selected row", () => {
  const cursorOnNo = screen.replace("❯ 1.", "  1.").replace("  2. No", "❯ 2. No");
  const card = parseInteractivePrompt("claude", cursorOnNo);
  expect(card?.options.map(({ label }) => label)).toEqual(["Yes, switch to Sonnet 5.5", "No, go back"]);
  if (card === null) throw new Error("The live model confirmation must be answerable");
  expect(answerKeys(card, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
});

it("reads the confirmation with Claude's task list drawn under it", () => {
  const card = parseInteractivePrompt("claude", `${screen.trimEnd()}\n\n  3 tasks (1 done, 1 in progress, 1 open)\n  ◼ 구현\n  ✔ 준비\n  ◻ 검증\n`);
  expect(card?.options.map(({ label }) => label)).toEqual(["Yes, switch to Sonnet 5.5", "No, go back"]);
});

it("does not offer model confirmation for stale output or when the warning and option name different models", () => {
  expect(parseInteractivePrompt("claude", `${screen}\n${"─".repeat(80)}\n❯\n${"─".repeat(80)}`)).toBeNull();
  expect(parseInteractivePrompt("claude", screen.replace("Yes, switch to Sonnet 5.5", "Yes, switch to Opus 5.5"))).toBeNull();
});
