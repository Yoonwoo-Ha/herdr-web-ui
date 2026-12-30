import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { UNREADABLE } from "../screen.ts";
import { background, input, press, question, runs, unsaid, waiting, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/0.23.4-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null }), own = (text: string, ...ids: string[]): Choice => ({ options: ids, text });
const labels = (name: string): string[] | undefined => question(recorded(name))?.options.map(({ label }) => label);
/** What stands under the line that says what it runs: a dialog, or the line for messages. */
const under = (screen: string): string => { const lines = screen.split("\n"); return lines.slice(lines.findLastIndex((line) => Bun.stripANSI(line).startsWith(" ⬢ ")) + 1).join("\n"); };
const LONG = "Postgres, on a server of its own that someone has to look after and pay for every month, also when nobody buys";

it("tells each answer whole though its list shows only the one at the pointer so", () => {
  expect(labels("ask-one")).toEqual(["SQLite (Recommended)", LONG, "None"]);
  // two of them are out of sight, and either may be the one it recommends
  expect(labels("ask-one-46")).toEqual(["SQLite…", LONG, "None…"]);
  // without the call above it nobody knows them
  expect(question(under(recorded("ask-one-46")))).toMatchObject({ cut: true, options: [{ label: "…" }, { label: LONG }, { label: "…" }] });
  // one that takes all the room leaves none for how many there are
  expect(labels("ask-interview-46")).toEqual(["Yes, as said…", "Change it, as there is something else that somebody wanted to say about it before it can go on from here with the rest"]);
});

it("moves to an answer, or to the line for own words, and hands that in", () => {
  const one = recorded("ask-one"), second = recorded("ask-one-46");
  expect(press(one, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(one, option("3"))).toMatchObject({ key: "down" });
  expect(press(second, option("1"))).toMatchObject({ key: "up" });
  expect(press(recorded("ask-own-46"), own("by sea"))).toMatchObject({ text: "by sea" });
  expect(press(recorded("ask-own-typed"), own("A flat file, please\nand a second line"))).toMatchObject({ key: "enter", last: true });
  // other words stand there, which may be somebody's
  expect(press(recorded("ask-own-typed"), own("A flat file"))).toBeNull();
  expect(press(recorded("ask-own-typed"), option("1"))).toMatchObject({ key: "esc" });
});

it("ticks what is chosen before it is done, also what was out of sight at first", () => {
  expect(press(recorded("ask-many"), option("1"))).toMatchObject({ key: "enter" });
  expect(press(recorded("ask-many"), option("1"))).not.toHaveProperty("last");
  expect(press(recorded("ask-many-ticked"), option("2"))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-many-ticked"), option("1", "2"))).toMatchObject({ key: "up" });
  // the first one is out of sight, and has its tick for all anybody knows
  expect(press(recorded("ask-many-long"), option("3"))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-many-ascii"), option("1"))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-own-ticked"), own("x", "2"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("ask-own-ticked"), own("x", "1"))).toMatchObject({ key: "esc" });
});

it("goes to what can be done with a plan first, and reads none of which a part is out of sight", () => {
  expect(press(recorded("plan"), option("4"))).toMatchObject({ key: "tab" });
  expect(press(recorded("plan-actions"), option("4"))).toMatchObject({ key: "right" });
  expect(press(recorded("plan-actions"), option("1"))).toMatchObject({ key: "enter", last: true });
  // one line of its file wrapped at three places
  expect(question(recorded("plan-39"))?.about).toBe(question(recorded("plan"))?.about);
  expect(question(recorded("plan").replace("1-11/11", "1-11/40"))).toEqual(UNREADABLE);
});

it("asks nothing where such a dialog stands in what was said, or a list of its own is open", () => {
  const dialog = under(Bun.stripANSI(recorded("ask-one"))), line = under(Bun.stripANSI(recorded("new")));
  expect(question(dialog)).not.toBeNull();
  expect([question(`${dialog}\n${line}`), input(`${dialog}\n${line}`)]).toEqual([null, "empty"]);
  expect(["resume", "beside", "beside-46"].map((name) => [question(recorded(name)), input(recorded(name)), written(recorded(name))])).toEqual([[null, null, null], [null, null, null], [null, null, null]]);
});

it("knows its own words in the line from somebody's", () => {
  expect(written(recorded("draft-46"))).toBe("Two lines of a draft\nand the second that is much longer\nthan the pane is wide, so that it has\nto go on in another row of the box here\n\nlast");
  expect(["new", "empty-46", "working", "queued", "monitor", "draft", "draft-long", "ask-one", "plan"].map((name) => input(recorded(name)))).toEqual(["empty", "empty", "empty", "empty", "empty", "draft", "draft", null, null]);
  // more than there is room for, of which nobody sees the beginning
  expect([input(recorded("draft-tall")), written(recorded("draft-tall"))]).toEqual(["draft", null]);
  // the same words as somebody types them
  const words = "\u001b[38;2;111;71;67mType your message";
  expect(recorded("empty-46")).toContain(words);
  expect(input(recorded("empty-46").replace(words, "Type your message"))).toBe("draft");
});

it("tells what waits, what goes on beside its turns, and what it runs", () => {
  expect([waiting(recorded("queued")), waiting(recorded("working"))]).toEqual([["one waits here", "second waits"], []]);
  expect(["monitor", "new", "ask-one"].map((name) => background.shown(recorded(name)))).toEqual([true, false, null]);
  expect(runs(recorded("thinker"), { model: { id: "stub/thinker", name: "thinker" } })).toMatchObject({ model: { id: "stub/thinker" }, effort: "low", plans: false });
  expect(runs(recorded("thinker").replace("⬢ thinker", "⬢ no-model"), null)).toEqual({});
  // the line is still that of the model before
  expect(runs(recorded("thinker"), { model: { id: "stub/other", name: "other" } }).effort).toBeUndefined();
});

it("begins with an empty chat until somebody has said something", () => {
  const fresh = Bun.stripANSI(recorded("new"));
  expect(unsaid(fresh)).not.toBeNull();
  expect([unsaid(fresh.replace(" ✔ New session started", " user\n\n Hello")), unsaid(fresh.replace(" ✔ New session started", " Error: No key")), unsaid(Bun.stripANSI(recorded("draft")))]).toEqual([null, null, null]);
});
