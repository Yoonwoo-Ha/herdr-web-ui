import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { devin } from "./agent.ts";
import { compacts, input, leaves, press, question, queued, runs, stop, unsaid, waiting, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/3000.18.13-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string, ...options: string[]): Choice => ({ options, text });

it("allows a command by the number of how long, and goes to the other answers row by row", () => {
  expect(question(recorded("approve"))!.options.map(({ label }) => label)).toEqual(["Allow once", "Allow for this session", "Allow for this project", "Always allow", "Bypass mode", "Deny"]);
  expect(["1", "4"].map((id) => press(recorded("approve"), option(id)))).toMatchObject([{ key: "1", last: true }, { key: "4", last: true }]);
  expect(press(recorded("approve"), option("6"))).toMatchObject({ key: "down" });
  expect(press(recorded("approve-bypass"), option("6"))).toMatchObject({ key: "down" });
  expect(press(recorded("approve-bypass"), option("5"))).toMatchObject({ key: "enter", last: true });
  // a number gives its answer wherever the pointer is
  expect(press(recorded("approve-bypass"), option("2"))).toMatchObject({ key: "2", last: true });
  // a file has no numbers
  expect(press(recorded("approve-edit"), option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("approve-edit"), option("4"))).toMatchObject({ key: "down" });
  expect(press(recorded("approve"), own("no"))).toBeNull();
});

it("tells a long command as it was, whatever the width, and that it is only a part", () => {
  const [wide, narrow, slim] = ["approve-long", "approve-long-46", "approve-long-36"].map((name) => question(recorded(name))!);
  expect([wide!.cut, narrow!.cut, slim!.cut]).toEqual([true, true, true]);
  for (const { about } of [wide!, narrow!, slim!]) expect(about!.split("\n").slice(0, 3)).toEqual(["cat > c.txt <<'EOF'", ...[1, 2].map((n) => `row ${n} of the long list that goes on and on until the pane has no more room for it, and then some more of it`)]);
});

it("answers the plan and the folder by a number, also where an answer has no room for its words", () => {
  expect(question(recorded("plan-46"))!.options).toEqual(question(recorded("plan"))!.options);
  expect(press(recorded("plan-46"), option("3"))).toMatchObject({ key: "3", last: true });
  expect(press(recorded("trust-46"), option("2"))).toMatchObject({ key: "2", last: true });
});

it("answers each of several questions, with ticks and own words", () => {
  expect(press(recorded("question"), option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(recorded("question-many"), option("1", "3"))).toMatchObject({ key: "1" });
  expect(press(recorded("question-many-ticked"), option("1", "3"))).toMatchObject({ key: "3" });
  expect(press(recorded("question-many-ticked"), option("1"))).toMatchObject({ key: "enter", last: true });
  // at the row for own words a number is one of them
  expect(press(recorded("question-many-own"), option("1", "3"))).toMatchObject({ key: "up" });
  expect(press(recorded("question-own"), option("1"))).toMatchObject({ key: "up" });
  expect(press(recorded("question"), own("green"))).toMatchObject({ key: "down" });
  expect(press(recorded("question-own"), own("green,\nor blue"))).toMatchObject({ text: "green, or blue" });
  const words = "green, like the hills behind the shop and the old door of my grandmother, with a small white line around it, please";
  for (const name of ["question-own-written", "question-own-written-46"]) expect(press(recorded(name), own(words))).toMatchObject({ key: "enter", last: true });
  // somebody else's
  expect(press(recorded("question-own-written"), own("green"))).toBeNull();
  expect(press(recorded("question-many-own"), own("Syrup", "1", "2"))).toMatchObject({ text: "Syrup" });
  expect(press(recorded("question-many-own-written"), own("Syrup", "1", "2"))).toMatchObject({ key: "up" });
  expect(press(recorded("question-many-own-left"), own("Syrup", "1", "2"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("question-many-own-left"), option("1", "2"))).toBeNull();
});

it("tells which of its questions it is by its colour alone", () => {
  expect(["question", "question-46", "question-many", "question-one"].map((name) => question(recorded(name))!).map(({ topic, place }) => [topic, place])).toEqual([["Door color", "1/2"], ["Door color", "1/2"], ["Toppings", "2/2"], ["Size", undefined]]);
  expect(question(Bun.stripANSI(recorded("question")))).toMatchObject({ text: "Which color should the shop door have?" });
  expect(question(Bun.stripANSI(recorded("question")))?.place).toBeUndefined();
});

it("takes none of these for a question: a list somebody opened, a command being changed, or such words in an answer", () => {
  expect(["revert", "menu", "btw", "approve-changed", "idle"].map((name) => question(recorded(name)))).toEqual([null, null, null, null, null]);
  const said = Bun.stripANSI(recorded("approve")).trimEnd().split("\n").slice(-9), idle = Bun.stripANSI(recorded("idle"));
  expect(question(idle.replace(/^ ● .*$/m, said.join("\n")))).toBeNull();
});

it("types only where a message is one, and sees what somebody wrote", () => {
  expect(["idle", "working-again", "working-46", "queued", "plan-mode"].map((name) => input(recorded(name)))).toEqual(Array(5).fill("empty"));
  expect(["draft", "working-draft", "menu", "bash", "handoff"].map((name) => input(recorded(name)))).toEqual(Array(5).fill("draft"));
  expect(["btw", "revert", "approve", "question", "trust", "login"].map((name) => input(recorded(name)))).toEqual(Array(6).fill(null));
  expect([written(recorded("draft")), written(recorded("bash")), written(recorded("handoff")), written(Bun.stripANSI(recorded("idle"))), written(Bun.stripANSI(recorded("draft")))]).toEqual(["hello there", "!", "&", "", "hello there"]);
});

it("stops with Esc twice, or with the second one where the first is still counted", () => {
  expect(["working-draft", "working-46", "queued", "working-shell"].map((name) => stop(recorded(name)))).toEqual(Array(4).fill("esc esc"));
  expect(stop(recorded("working-again"))).toBe("esc");
  expect(["idle", "stopped", "approve", "btw"].map((name) => stop(recorded(name)))).toEqual([null, null, null, null]);
});

it("tells what waits, what was left running, the mode, and whether anybody has said something", () => {
  expect([queued(recorded("queued")), waiting(recorded("queued")), queued(recorded("working-draft"))]).toEqual([1, ["Say only: queued"], 0]);
  expect(["working-shell", "working-46", "idle"].map((name) => leaves(Bun.stripANSI(recorded(name))))).toEqual([true, true, false]);
  expect(["compacting", "working-46"].map((name) => compacts(recorded(name)))).toEqual([true, false]);
  expect(["idle", "draft"].map((name) => unsaid(Bun.stripANSI(recorded(name))) !== null)).toEqual([true, true]);
  expect(["plan-mode", "stopped", "approve"].map((name) => unsaid(Bun.stripANSI(recorded(name))))).toEqual([null, null, null]);
  const model = { id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" };
  expect(["plan-mode", "accept-edits", "working-shell"].map((name) => runs(recorded(name), { model }))).toEqual([{ model, plans: true }, { model, plans: false }, { model, plans: false }]);
  // it was changed since the last answer
  expect(runs(recorded("idle"), { model: { id: "swe-1-6-slow", name: "SWE-1.6 Slow" } })).toEqual({ model: { id: "SWE-2 Flash Medium", name: "SWE-2 Flash Medium" }, plans: false });
  expect(runs(recorded("question"), { model })).toEqual({ model });
});

it("begins with words behind two dashes, and calls a conversation by its name alone", () => {
  expect([...devin.start!({ model: "swe-2" }), ...devin.first!, "-h"]).toEqual(["devin", "--model", "swe-2", "--", "-h"]);
  expect([devin.topic!("devin: Run ls command"), devin.clears!("/clear"), devin.clears!("/clear up the shop")]).toEqual(["Run ls command", true, false]);
});
