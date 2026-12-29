import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { omo } from "./agent.ts";
import { input, press, question } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/5.1.188-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("answers a question with its number, and hands several in together", () => {
  expect(press(recorded("one-56"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("several"), option("1", "3"))).toMatchObject({ key: "1" });
  expect(press(recorded("several-ticked"), option("1", "3"))).toMatchObject({ key: "tab", last: true });
  expect(press(recorded("several-ticked"), option("1"))).toMatchObject({ key: "3" });
  expect(press(recorded("review-56"), option("1"))).toMatchObject({ key: "enter", last: true });
});

it("says which one of several questions it is, also where the open one's tab begins a row", () => {
  const several = recorded("several-ticked"), row = several.split(/\r?\n/).find((line) => /→ .* Submit/.test(Bun.stripANSI(line)))!;
  expect([several, several.replace(row, " Checks ✓\n → Route    Submit"), recorded("one-56"), recorded("review-56")].map((screen) => question(screen)?.place)).toEqual(["1/2", "2/2", undefined, undefined]);
});

it("writes own words in their line only, and hands in what stands there", () => {
  expect(press(recorded("one-56"), own("by sea"))).toMatchObject({ key: "down" });
  expect(press(recorded("own-56"), own("by sea"))).toMatchObject({ text: "by sea" });
  // a number would be one of the words
  expect(press(recorded("own-56"), option("1"))).toBeNull();
  const long = recorded("own-long-56");
  expect(press(long, own("by sea, then on foot over the hill and through the long tunnel"))).toMatchObject({ key: "enter", last: true });
  expect(press(long, own("by sea"))).toBeNull();
});

it("begins with an empty chat, also where it warns of something as it starts, and shows what went wrong", () => {
  const start = (words: string): string => `${words}\n${"─".repeat(60)}\n❯ \n${"─".repeat(60)}\n~/shop • 0/128K (0.0%) (auto)  stub-small\n`;
  expect(["", " Warning: No network. Models are from the last time.", " Error: No key for stub"].map((words) => omo.unsaid!(start(words)) !== null)).toEqual([true, true, false]);
});

it("finds its input line while it works", () => {
  expect(["working-56", "queued", "pending-56", "draft-56", "one-56"].map((name) => input(recorded(name)))).toEqual(["empty", "empty", "empty", "draft", null]);
  expect(["queued", "working-56"].map((name) => omo.queued!(recorded(name)))).toEqual([1, 0]);
  // an answer may begin a line with the same word
  expect(omo.queued!(recorded("working-56").replace(/^/, " Follow-up: write the tests\n\n"))).toBe(0);
  expect(omo.queued!(recorded("queued").replace(/^/, " Follow-up: write the tests\n\n"))).toBe(1);
});
