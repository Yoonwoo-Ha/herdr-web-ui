import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { sameQuestion } from "../index.ts";
import { press, question, queued, stop } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/1.0.92-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });
const words = "by sea and then on foot over the hill and through the long tunnel to the shop where the parcels are weighed";

it("answers with the key before a row, which need not be its number", () => {
  expect(press(recorded("question"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("approve"), option("1"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("approve"), option("4"))).toMatchObject({ key: "down" });
});

it("hands ticks in with Enter", () => {
  expect(press(recorded("several-ticked"), option("1", "2"))).toMatchObject({ key: "2" });
  expect(press(recorded("several-ticked"), option("1", "3"))).toMatchObject({ key: "enter", last: true });
});

it("writes own words in their row, and hands in only those", () => {
  expect(press(recorded("question-56"), own(words))).toMatchObject({ key: "z" });
  expect(press(recorded("own-56"), own(words))).toMatchObject({ text: words });
  expect(press(recorded("own-written"), own(words))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("own-written"), own("by sea"))).toBeNull();
  expect(press(recorded("own-written"), option("1"))).toBeNull();
});

it("gives a card its keys back first", () => {
  expect(press(recorded("question-parked"), option("3"))).toMatchObject({ key: "tab" });
});

it("knows the question again when the pointer has left an answer and its end is gone", () => {
  expect(sameQuestion(question(recorded("question"))!, question(recorded("own-written"))!)).toBe(true);
  expect(sameQuestion(question(recorded("question"))!, question(recorded("question-parked"))!)).toBe(false);
  const named = (label: string) => ({ ...question(recorded("question"))!, options: [{ id: "1", label, detail: null }] });
  expect(sameQuestion(named("Boat trip"), named("Boat…"))).toBe(true);
  expect(sameQuestion(named("Boat"), named("Boat trip…"))).toBe(false);
});

it("reads no question without colours, which alone tell that answers are out of sight", () => {
  expect(question(Bun.stripANSI(recorded("question-parked")))).toBeNull();
  expect(question(Bun.stripANSI(recorded("approve")))).not.toBeNull();
});

it("counts the messages that wait where it draws no box, by its last line", () => {
  const minimal = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");
  expect(["1.0.77-minimal-queued.txt", "1.0.116-minimal-idle.ansi", "1.0.116-minimal-pasted-cancel.ansi"].map((name) => queued(minimal(name)))).toEqual([2, 0, 0]);
});

it("stops Grok only while it works, as the key quits it at rest", () => {
  expect(["queued", "approve"].map((name) => stop(recorded(name)))).toEqual(["ctrl+c", "ctrl+c"]);
  expect(["first", "draft", "suggestion", "resume"].filter((name) => stop(recorded(name)))).toEqual([]);
});
