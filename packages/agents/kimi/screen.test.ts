import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { sameQuestion } from "../index.ts";
import { UNREADABLE } from "../screen.ts";
import { background, input, isUp, press, question, queued, steady, turn, unsaid, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${/^2\./.test(name) ? "" : "2.11.1-"}${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string, ...ids: string[]): Choice => ({ options: ids, text });
const words = "on foot, over the hill and through the long tunnel to the shop";

it("takes an answer by its number, in both of its looks and both versions", () => {
  for (const name of ["approve", "approve-46", "approve-edit", "approve-lines", "regular-approve", "2.8.1-approve"]) {
    expect(press(recorded(name), option("1"))).toMatchObject({ key: "1", last: true });
    expect(press(recorded(name), option("3"))).toMatchObject({ key: "3", last: true });
    expect(press(recorded(name), own("only the tests"))).toMatchObject({ key: "4" });
  }
  expect(press(recorded("question"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("review"), option("1"))).toMatchObject({ key: "1", last: true });
  expect(press(recorded("approve"), option("4"))).toBeNull();
  expect(press(recorded("approve"), option())).toBeNull();
});

it("goes to an answer that has no number", () => {
  for (const name of ["goal", "regular-goal", "2.8.1-goal"]) {
    const { options } = question(recorded(name))!;
    expect(options.map(({ label }) => label)).toEqual(["Switch to Never Ask and start", "Switch to Ask When Needed and start", "Start in Always Ask", "Do not start"]);
    expect(press(recorded(name), option("4"))).toMatchObject({ key: "down" });
  }
  expect(press(recorded("trust"), option("1"))).toMatchObject({ key: "enter", last: true });
});

it("writes own words in their row, and hands in only those", () => {
  expect(press(recorded("question"), own(words))).toMatchObject({ key: "3" });
  expect(press(recorded("own-46"), own(words))).toMatchObject({ text: words });
  expect(press(recorded("own-46"), option("1"))).toMatchObject({ key: "up" });
  for (const name of ["own-typed", "own-typed-46"]) {
    expect(press(recorded(name), own(words))).toMatchObject({ key: "enter", last: true });
    expect(press(recorded(name), own("by sea"))).toBeNull();
    expect(press(recorded(name), { ...own("by sea"), over: own(words) })).toMatchObject({ key: "ctrl+u" });
  }
  expect(press(recorded("feedback"), own("only the\ntests"))).toMatchObject({ text: "only the tests" });
});

it("ticks what is chosen, and leaves what somebody else wrote beside it", () => {
  expect(press(recorded("several"), option("2"))).toMatchObject({ key: "2" });
  expect(press(recorded("several"), option())).toMatchObject({ key: "tab", last: true });
  const ticked = recorded("several-ticked-46");
  expect(question(ticked)).toMatchObject({ given: { options: ["1"], text: "a cat" } });
  expect(press(ticked, own("a cat", "1"))).toMatchObject({ key: "tab", last: true });
  expect(press(ticked, own("a cat", "2"))).toMatchObject({ key: "1" });
  expect(press(ticked, option("1"))).toBeNull();
  expect(press(ticked, { ...option("1"), over: own("a cat", "1") })).toMatchObject({ key: "4" });
  expect(press(recorded("several-own"), own("a cat", "1"))).toMatchObject({ key: "enter" });
});

it("knows a question again in another width, and while it is being answered", () => {
  for (const [one, other] of [["question", "question-46"], ["question", "own-46"], ["question-46", "own-typed"], ["approve", "approve-46"], ["approve", "feedback-typed-46"], ["plan", "plan-revise"], ["several", "several-ticked-46"]] as const) expect([one, other, sameQuestion(question(recorded(one))!, question(recorded(other))!)]).toEqual([one, other, true]);
  expect(sameQuestion(question(recorded("question"))!, question(recorded("several"))!)).toBe(false);
});

it("offers nothing where an answer is out of sight, and says where only words are", () => {
  expect(question(recorded("question-low"))).toEqual(UNREADABLE);
  expect(press(recorded("question-low"), option("1"))).toBeNull();
  expect(["approve", "approve-long", "plan", "plan-46", "plan-long", "goal", "goal-46"].filter((name) => question(recorded(name))!.cut)).toEqual(["approve-long", "plan-long", "goal-46"]);
  expect(question(recorded("goal-46"))!.options).toHaveLength(4);
  expect(question(" Trust this project?\n\n Enlarge terminal to review sources.\n")).toEqual(UNREADABLE);
});

it("takes a dialog that stands in an answer for words, and its own lists for no question", () => {
  for (const name of ["regular-quoted", "2.8.1-quoted"]) expect([question(recorded(name)), input(recorded(name))]).toEqual([null, "empty"]);
  for (const name of ["model", "model-46", "effort", "undo"]) expect([question(recorded(name)), input(recorded(name))]).toEqual([null, null]);
});

it("reads what stands in its line, but not what it proposes or has no room for", () => {
  expect(["first", "working", "stopped", "queued"].map((name) => written(recorded(name)))).toEqual(["", "", "", ""]);
  expect(written(recorded("completion"))).toBe("/com");
  expect(written(recorded("shell"))).toStartWith("!");
  expect(["shell", "btw", "approve"].map((name) => input(recorded(name)))).toEqual([null, null, null]);
  expect(input(recorded("draft-long"))).toBe("draft");
  expect(["draft-long", "btw", "question"].map((name) => written(recorded(name)))).toEqual([null, null, null]);
});

it("counts what waits, also where a low pane has room for one", () => {
  expect(["first", "working", "queued", "queued-46", "queued-draft", "queued-low"].map((name) => queued(recorded(name)) > 0)).toEqual([false, false, true, true, true, true]);
});

it("tells how long it works, that it was stopped, and what does not change by itself", () => {
  expect(turn(recorded("working"))).toMatchObject({ seconds: expect.any(Number), stops: 0, open: false });
  expect(turn(recorded("stopped"))).toMatchObject({ seconds: null, stops: 1 });
  expect(["btw", "completion", "approve"].map((name) => turn(recorded(name)).open)).toEqual([true, true, true]);
  const screen = Bun.stripANSI(recorded("working")), later = screen.replace(/^ {2}[\u2800-\u28ff] Working for .*$/m, "  ⠙ Working for 9m 59s");
  expect(later).not.toBe(screen);
  expect(steady(later)).toBe(steady(screen));
});

it("sees its tasks in the background, the end of the conversation and a talk that has not begun", () => {
  expect(["jobs", "jobs-46", "first", "approve"].map((name) => background.shown(recorded(name)))).toEqual([true, true, false, null]);
  expect(["up", "first", "working"].map((name) => isUp(Bun.stripANSI(recorded(name))))).toEqual([true, false, false]);
  expect(["first", "stopped", "working"].map((name) => unsaid(Bun.stripANSI(recorded(name))) !== null)).toEqual([true, false, false]);
});
