import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { sameQuestion } from "../index.ts";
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

it("takes own words beside the answers of a question that takes several, and hands both in", () => {
  const both = (text: string | null, ...options: string[]): Choice => ({ options, text, many: true }), ticked = recorded("several-ticked"), row = "   Type your own answer...";
  const at = (screen: string): string => screen.replace(/ → 1\. /, "   1. ").replace(row, " → Type your own answer...");
  const [plain, several] = [ticked, recorded("several")].map((screen) => Bun.stripANSI(screen)) as [string, string];
  expect(question(plain)).toMatchObject({ many: true, write: true });
  // the ticks first: its line takes numbers for words
  expect([press(several, both("문서도", "1", "3")), press(plain, both("문서도", "1", "3")), press(at(plain), both("문서도", "1", "3"))]).toMatchObject([{ key: "1" }, { key: "down" }, { key: "enter" }]);
  expect(press(plain, both("문서도"))).toMatchObject({ key: "1" });
  const line = (words: string, before = ""): string => plain.replace(/ → 1\. /, "   1. ").replace(row, `${row}${before && `: ${before}`}\n Your answer (enter to save, ↑↓ back to options, esc to discard)\n> ${words}`).replace(/ ↑↓ move .*/, " enter save and next  ↑↓ back to options  tab next question  esc discard");
  expect([press(line(""), both("문서도", "1", "3")), press(line("문서도"), both("문서도", "1", "3"))]).toMatchObject([{ text: "문서도" }, { key: "enter", last: true }]);
  // other ticks, or words that somebody is writing there, are not handed in; those from before give way
  expect([press(line(""), both("문서도", "2")), press(line("not"), both("문서도", "1", "3"))]).toEqual([null, null]);
  expect(press(line("before", "before"), both("문서도", "1", "3"))).toMatchObject({ key: "ctrl+u" });
  const suffix = "a".repeat(60);
  expect(press(line(suffix, "hidden " + suffix), both("new", "1", "3"))).toBeNull();
  // and none of them go along with ticks alone
  const left = plain.replace(row, `${row}: before`);
  expect([question(left), press(left, both(null, "1", "3"))]).toMatchObject([{ many: true, write: true }, { key: "backspace" }]);
  // with its line open it does not say that it takes several, and is the question it was
  expect([question(line("")), sameQuestion(question(plain)!, question(line(""))!), sameQuestion(question(line(""))!, question(plain)!)]).toMatchObject([{ many: false, writing: true }, true, false]);
});

it("reads a question for own words alone", () => {
  const form = Bun.stripANSI(recorded("one-56")).replace(/\n → 1\. [^]*?\n {3}Type your own/, "\n → Type your own");
  expect(question(form)).toMatchObject({ many: false, write: true, options: [] });
  expect([press(form, own("배로")), press(form, option("1"))]).toMatchObject([{ key: "enter" }, null]);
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
