import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { UNREADABLE } from "../screen.ts";
import { hasRow } from "./commands.ts";
import { runs } from "./models.ts";
import { covers, input, leaves, press, question, queued, steady, stop, takes, unsaid, WORKS, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/0.74.1-${name}.ansi`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string, ...ids: string[]): Choice => ({ options: ids, text });
const words = "by sea and then on foot over the hill and through the long tunnel to the shop where the parcels are weighed";

it("takes an answer by its number", () => {
  for (const name of ["approve", "approve-46", "edit", "approve-mcp", "plan", "trust-46", "allow-read", "ask", "approve-drawer"]) expect([name, press(recorded(name), option("2"))]).toMatchObject([name, { key: "2", last: true }]);
  expect(press(recorded("approve"), option("4"))).toBeNull();
  expect(press(recorded("approve"), own("no"))).toBeNull();
});

it("goes to the row for own words, writes them there and hands them in", () => {
  expect(press(recorded("ask"), own(words))).toMatchObject({ key: "3" });
  expect(press(recorded("ask-own"), own(words))).toMatchObject({ text: words });
  // a narrow pane shows only the end of them
  for (const name of ["ask-written", "ask-written-46"]) expect([name, press(recorded(name), own(words))]).toMatchObject([name, { key: "enter", last: true }]);
  expect(press(recorded("ask-written"), own("by sea"))).toBeNull();
  expect(press(recorded("plan"), own("Weigh them first"))).toMatchObject({ key: "3" });
  expect(press(recorded("text"), own("The Tunnel"))).toMatchObject({ text: "The Tunnel" });
  expect(press(recorded("text-written"), own("The long tunnel"))).toMatchObject({ key: "enter", last: true });
});

it("leaves the row for own words first, where a number is one of them, and nobody else's words in it", () => {
  expect(press(recorded("ask-own"), option("1"))).toMatchObject({ key: "up" });
  expect(press(recorded("ask-written"), option("1"))).toBeNull();
  expect(press(recorded("ask-written"), { ...option("1"), over: { options: [], text: words } })).toMatchObject({ key: "ctrl+u" });
  expect(press(recorded("text-written"), { ...own("The Tunnel"), over: { options: [], text: "The long tunnel" } })).toMatchObject({ key: "ctrl+u" });
});

it("ticks what was chosen, unticks the rest and goes on by the row under them", () => {
  const back = recorded("several-back-46");
  expect(question(back)).toMatchObject({ many: true, place: "1/3", topic: "Parts", given: { options: ["2"], text: null } });
  expect(press(back, option("1", "2"))).toMatchObject({ key: "1" });
  expect(press(back, option("1"))).toMatchObject({ key: "1" });
  expect(press(back, option("2"))).toMatchObject({ key: "6", last: true });
  expect(press(back, own("a bell", "2"))).toMatchObject({ key: "5" });
  // own words that somebody left there would go along
  expect(press(recorded("several-own"), option("2"))).toBeNull();
  expect(press(recorded("several-own"), own("a bell, a lamp", "2"))).toMatchObject({ key: "enter", last: true });
  expect(press(recorded("review-long"), option("1"))).toMatchObject({ key: "enter", last: true });
});

it("offers no answers of a list that has more than it shows", () => {
  expect(question(recorded("several"))).toEqual(UNREADABLE);
  expect(press(recorded("several"), option("1"))).toBeNull();
  // without colours nobody can tell which of the questions it is
  expect(question(Bun.stripANSI(recorded("several-open")))).toEqual(UNREADABLE);
});

it("knows that a part of a command is out of sight, also where the top of the dialog is", () => {
  for (const name of ["approve-long", "approve-low", "approve-mcp", "plan-low"]) expect([name, question(recorded(name))]).toMatchObject([name, { cut: true }]);
  // the top of any other one may say anything
  const low = recorded("ask").split("\n");
  expect(question(low.slice(low.findIndex((line) => line.includes("Which way should the parcels go to the shop?") && line.includes("│")) + 1).join("\n"))).toEqual(UNREADABLE);
});

it("takes no dialog for one that something stands under, nor any other box", () => {
  const box = recorded("approve");
  expect(question(`${box}\n✦ That was one.`)).toBeNull();
  expect(question(recorded("trust").replace(/$/, "\n Gemini CLI is restarting to apply the trust changes..."))).toBeNull();
  expect(question("╭──────────────────────────╮\n│ Select Model             │\n│                          │\n│ ● 1. Auto                │\n│   2. Manual              │\n╰──────────────────────────╯")).toBeNull();
  // what somebody pasted into the chat
  expect(question(`${Bun.stripANSI(box)}\n${recorded("draft-lines")}`)).toBeNull();
});

it("reads a new kind of approval as one that cannot be read", () => {
  expect(question(recorded("approve").replaceAll("Allow for this session", "Allow until tomorrow"))).toEqual(UNREADABLE);
});

it("types nothing where its line takes something else than a message", () => {
  for (const name of ["shell", "shell-focused", "approve", "approve-drawer", "trust"]) expect([name, input(recorded(name))]).toEqual([name, null]);
  for (const name of ["first", "first-46", "first-filled", "queued", "queued-46", "yolo", "shell-waits", "compressing"]) expect([name, input(recorded(name)), written(recorded(name))]).toEqual([name, "empty", ""]);
  for (const name of ["draft-lines", "minimal-draft", "no-color-draft", "plain-colors-draft", "slash"]) expect([name, input(recorded(name))]).toEqual([name, "draft"]);
  expect(["draft-lines", "minimal-draft", "no-color-draft", "plain-colors-draft"].map((name) => written(recorded(name)))).toEqual(["one\ntwo\n\nfour", "words here", "one\ntwo", "one\ntwo"]);
  // it shows ten rows of a longer one
  expect([input(recorded("draft-scrolled")), written(recorded("draft-scrolled"))]).toEqual(["draft", null]);
});

it("does not take what somebody said for its line", () => {
  const said = recorded("first").split("\n"), from = said.findIndex((line) => line.includes("▄▄▄▄▄▄▄▄")), message = said.slice(from, from + 3).join("\n").replaceAll("\x1b[7m", "");
  expect(input(message)).toBeNull();
  expect(input(`${message}\n✦ Yes.`)).toBeNull();
});

it("stops it while it works or asks, and never at the question about a folder", () => {
  for (const name of ["queued", "queued-46", "shell-waits", "working-thought", "approve", "ask"]) expect([name, stop(recorded(name))]).toEqual([name, "esc"]);
  for (const name of ["first", "draft-lines", "slash", "trust"]) expect([name, stop(recorded(name))]).toEqual([name, null]);
  // the command that waits for words has the keys
  expect(stop(recorded("shell-focused"))).toBe("shift+tab esc");
});

it("counts what waits by the rows and by the number under them", () => {
  expect(["queued", "queued-46", "first"].map((name) => queued(recorded(name)))).toEqual([4, 4, 0]);
});

it("stays the same while only its time goes on", () => {
  const now = recorded("queued"), later = now.replace(/\d+s\)/, "1m 7s)").replace(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/, "⠹");
  expect(later).not.toBe(now);
  expect(steady(later).replace(/ +/g, " ")).toBe(steady(now).replace(/ +/g, " "));
  expect(["⠧ Thinking... (esc to cancel, 1m 5s)   ? for shortcuts", "? for shortcuts parcels that go by sea (esc to canc", "I said (esc to cancel) it"].map((line) => WORKS.test(line))).toEqual([true, true, false]);
  expect([covers(recorded("slash")), covers(recorded("first"))]).toEqual([true, false]);
});

it("knows a conversation in which nobody has said anything, and the commands it left running", () => {
  const plain = (name: string): string => Bun.stripANSI(recorded(name));
  expect(["first", "first-46", "draft-lines"].map((name) => unsaid(plain(name)) !== null)).toEqual([true, true, true]);
  expect(["queued", "minimal-draft", "approve", "yolo"].map((name) => unsaid(plain(name)))).toEqual([null, null, null, null]);
  // its own line is gone where it asks right after the first words, or stands under what says that it works
  const trust = "╭──────────────╮\n│ Trust this?  │\n╰──────────────╯", top = " ▝▜▄     Gemini CLI v0.74.1\n\n", works = " ⠇ Thinking... (esc to cancel, 2s)";
  expect([plain("ask-filled"), `${top} > Look\n\n${works}`, `${top}${trust}`, `${top} > /model\n${trust}`, `${top}${works}\n > Look`].map((screen) => unsaid(screen) !== null)).toEqual([false, false, true, true, true]);
  const mode = " Shift+Tab to accept edits                             1 skill · 1 Background process";
  expect([leaves(mode), leaves(mode.replace(" · 1 Background process", "")), leaves("✦ I left 1 Background process")]).toEqual([true, false, false]);
});

it("tells its model by the last word under its line", () => {
  expect(runs(recorded("first"), { model: { id: "gemini-3.8-flash", name: "gemini-3.8-flash" }, context: { used: 9, window: 10 } })).toEqual({ model: { id: "auto", name: "Auto" }, context: { used: 9, window: 10 } });
  expect(runs(recorded("minimal-draft"), null)).toEqual({});
  expect(runs(recorded("first").replaceAll("Auto", "gemini-2.5-pro"), null)).toEqual({ model: { id: "gemini-2.5-pro", name: "gemini-2.5-pro" } });
});

it("tells which command its open list has chosen, by the ground of that row, and leaves alone what it has by any name", async () => {
  for (const file of readdirSync(new URL("recordings", import.meta.url)).filter((name) => name.endsWith(".ansi"))) expect([file, takes(readFileSync(new URL(`recordings/${file}`, import.meta.url), "utf8"), "cl", false)]).toEqual([file, file === "0.74.1-slash.ansi" ? 1 : null]);
  const open = recorded("slash"), ground = "\x1b[48;2;62;74;66m", other = "\x1b[38;2;92;99;112mcompress";
  // somebody's arrow may have chosen another one; without colours it is the first
  const moved = open.replaceAll(ground, "").replace(other, () => ground + other);
  expect([open, Bun.stripANSI(open), moved].map((screen) => ["clear", "compress", "clean"].map((name) => takes(screen, name, false)))).toEqual([[1, 0, 0], [1, 0, 0], [0, 1, 0]]);
  const running = { folder: "/none", processes: [], session: null };
  expect(await Promise.all(["compact", "exit", "Model", "summ", "nobodys"].map((name) => hasRow(name, running, true)))).toEqual(["own", "own", "own", "own", null]);
  expect([takes(open, "exit", true), takes(open, "home/me/plan.pdf", false)]).toEqual([null, null]);
});
