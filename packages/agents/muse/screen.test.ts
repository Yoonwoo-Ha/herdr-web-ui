import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { UNREADABLE } from "../screen.ts";
import { asides, input, isBeside, press, question, queued, runs, takes, turn, unsaid, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/1.5.5-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string, ...ids: string[]): Choice => ({ options: ids, text });

it("answers whether something may be done by the number of a row, once that takes a key", () => {
  const screen = recorded("approve-bash");
  expect(press(screen, option("3"))).toEqual({ at: "", key: "3", last: true });
  expect(press(screen, own("no"))).toBeNull();
  // for its first moment it has another title, and passes over all keys: no two looks agree then
  const young = screen.replace("Would you like to run the following command?", "Approval request · keys active in a moment");
  expect(question(young)).toEqual(question(screen));
  expect(press(young, option("3"))!.at).not.toBe(press(young, option("3"))!.at);
});

it("shows each stage of a command as a question of its own, with all of the command", () => {
  for (const name of ["approve-argv", "approve-argv-46"]) expect(question(recorded(name))).toMatchObject({ place: "1/2", command: expect.stringMatching(/^git log .* && ls$/), about: expect.stringMatching(/\n\nCurrent argv: \["git",.*"packages\/agents\/muse"\]$/) });
});

it("says where a command is cut, and is not told by the bar of a further line", () => {
  expect(question(recorded("approve-long"))).not.toHaveProperty("cut");
  expect(question(recorded("approve-long"))).toMatchObject({ about: expect.stringContaining('\n  echo "line $n of the long script that nobody wants to read whole"\ndone\n') });
  expect(question(recorded("approve-long-46"))).toMatchObject({ cut: true });
  // only the key behind an answer had no room there
  expect(question(recorded("approve-second-46"))).toMatchObject({ place: "2/2", options: [{}, { label: "Always allow in this workspace: ls ..." }, {}] });
  expect(question(recorded("approve-second-46"))).not.toHaveProperty("cut");
});

it("goes to the row of a list, and takes it with Enter", () => {
  expect(press(recorded("trust-46"), option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("trust"), option("2"))).toMatchObject({ key: "down" });
  expect(press(recorded("colours"), option("3"))).toMatchObject({ key: "down" });
});

it("ticks answers one after the other, and hands them in on a row of its own", () => {
  const screen = recorded("ask-ticked");
  expect(press(screen, option("2", "3"))).toMatchObject({ key: "up" });
  expect(press(screen, option("1"))).toMatchObject({ key: "enter" });
  expect(press(screen, option("1"))).not.toHaveProperty("last");
  expect(press(screen, option("1", "2"))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-submit"), option("1", "2"))).toMatchObject({ key: "enter", last: true });
});

it("writes own words beside the row for none of the answers, and hands in only those", () => {
  expect(press(recorded("ask-three-1"), own("The old mill"))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-three-3-note"), own("The old mill"))).toMatchObject({ key: "enter", last: true });
  // somebody writes there in the terminal
  expect(press(recorded("ask-three-3-note"), own("A new mill"))).toBeNull();
  expect(press(recorded("ask-three-3-note"), { ...own("A new mill"), over: { options: [], text: "The old mill" } } as Choice)).toMatchObject({ key: "tab" });
  expect(press(recorded("ask-instead"), option("1"))).toBeNull();
});

it("knows the words of a note over several rows of a narrow pane", () => {
  const words = "only while the sea is calm and nobody else needs the boat, else let them wait a week or ask the harbour for another one that is bigger";
  expect(press(recorded("ask-long-note-46"), own(words))).toMatchObject({ key: "down" });
  expect(press(recorded("ask-long-note-46"), own(`${words} than ours`))).toBeNull();
});

it("shows the answers once more before they go, and a way back to each question", () => {
  expect(question(recorded("ask-review-46"))).toMatchObject({ sends: true, back: "esc", about: "Store: A server\nDays: Monday, Friday\nName: Store" });
  expect(press(recorded("ask-review"), option("1"))).toMatchObject({ key: "enter", last: true });
  expect(question(recorded("ask-three-1"))).not.toHaveProperty("back");
  expect(question(recorded("ask-ticked"))).toMatchObject({ place: "2/3", back: "left", given: { options: ["1", "2"] } });
});

it("answers no question of which a low pane shows only a part", () => {
  for (const name of ["ask-single-46", "ask-low-46x20", "ask-short-60x11"]) {
    expect(question(recorded(name))).toBe(UNREADABLE);
    expect(press(recorded(name), option("1"))).toBeNull();
  }
});

it("takes no question for one that somebody only writes about", () => {
  for (const name of ["quoted", "quoted-46"]) expect([question(recorded(name)), input(recorded(name))]).toEqual([null, "empty"]);
});

it("goes on with a turn beside questions that wait for nobody", () => {
  expect([asides(recorded("ask-async")), question(recorded("ask-async")), input(recorded("ask-async"))]).toEqual([2, false, "empty"]);
  expect(asides(recorded("hint"))).toBe(0);
  expect(question(recorded("ask-async-open"))).toBe(UNREADABLE);
});

it("tells a tip in its line from words, by its colour alone", () => {
  for (const name of ["hint", "hint-46"]) {
    expect([input(recorded(name)), written(recorded(name))]).toEqual(["empty", ""]);
    expect(input(Bun.stripANSI(recorded(name)))).toBeNull();
  }
  expect([input(recorded("draft-shell")), written(recorded("draft-shell"))]).toEqual(["draft", "!ls -l | wc"]);
});

it("tells the words in its line without what / and @ offer under them", () => {
  expect(written(recorded("menu-slash"))).toBe("/");
  expect(written(recorded("menu-at"))).toBe("look at @pri");
  // one key takes out only one of several lines
  expect([input(recorded("draft-lines")), written(recorded("draft-lines"))]).toEqual(["draft", null]);
});

it("has no line for messages under a list, in a side chat, or while a question has the keys", () => {
  for (const name of ["list", "list-open", "history", "side-chat", "ask-single", "approve-bash", "trust", "colours"]) expect(input(recorded(name))).toBeNull();
  expect([isBeside(recorded("side-chat")), isBeside(recorded("hint"))]).toEqual([true, false]);
});

it("counts what waits over its line, by whole messages", () => {
  expect(["queued-enter", "queued-tab", "queued-long-46", "working", "hint"].map((name) => queued(recorded(name)))).toEqual([1, 2, 2, 0, 0]);
});

it("reads the clock of a turn, and how many were stopped", () => {
  expect(turn(recorded("queued-long-46"))).toEqual({ seconds: 5, stops: 0 });
  expect(turn(recorded("clock"))).toEqual({ seconds: 60, stops: 0 });
  expect(turn(recorded("interrupted"))).toEqual({ seconds: null, stops: 2 });
});

it("reads the model by the name that people have for it, and the effort", () => {
  const ran = { model: { id: "muse-spark-1.3", name: "Muse Spark 1.3" }, over: false };
  expect(runs(recorded("hint"), null)).toEqual({ model: ran.model, effort: "low", recap: null });
  // a narrow pane cuts the name, and leaves the folder out
  expect(runs(recorded("queued-long-46"), ran)).toEqual({ ...ran, effort: "low", recap: null });
  for (const name of ["recap", "recap-46"]) expect(runs(recorded(name), null).recap).toStartWith("You said: The user stepped away and is coming back. Return exactly two plain-text lines.");
});

it("knows a conversation in which nobody said anything", () => {
  expect(unsaid(Bun.stripANSI(recorded("first")))).toBeString();
  for (const name of ["quoted", "approve-bash", "ask-single"]) expect(unsaid(Bun.stripANSI(recorded(name)))).toBeNull();
});

it("tells which command its open list has chosen, and leaves alone what it has itself", () => {
  for (const file of readdirSync(new URL("recordings", import.meta.url)).filter((name) => name.endsWith(".ansi"))) expect([file, takes(readFileSync(new URL(`recordings/${file}`, import.meta.url), "utf8"), "go", false)]).toEqual([file, file === "1.5.5-menu-slash.ansi" ? 1 : null]);
  expect(["goal", "model", "goals"].map((name) => takes(recorded("menu-slash"), name, false))).toEqual([1, 0, 0]);
  // somebody's arrow may have chosen another one
  const moved = recorded("menu-slash").replace("\x1b[1m\x1b[38;2;90;160;255m/goal", "\x1b[38;2;204;211;219m/goal").replace("\x1b[38;2;204;211;219m/model", "\x1b[1m\x1b[38;2;90;160;255m/model");
  expect(["goal", "model"].map((name) => takes(moved, name, false))).toEqual([0, 1]);
  expect(takes(recorded("menu-slash"), "clear", true)).toBeNull();
});
