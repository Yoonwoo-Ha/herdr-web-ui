import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { input, isUp, press, question, takes } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });
/** What the question was answered with before. */
const was = (text: string, ...options: string[]): Choice["over"] => ({ options, text });

it("goes to a button only where the colours tell which one the keys are on", () => {
  const screen = recorded("2.2.2-permission.ansi"), plain = Bun.stripANSI(screen);
  expect(press(screen, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(screen, option("2"))).toMatchObject({ key: "right" });
  expect(press(screen, option("3"))).toMatchObject({ key: "left" });
  expect(press(plain, option("1"))).toBeNull();
  // Escape is always the last one
  expect(press(plain, option("3"))).toMatchObject({ key: "escape", last: true });
});

it("answers a question by number, ticks before it goes on, and writes own words behind the last one", () => {
  const one = recorded("1.2.27-question-narrow.txt"), ticked = recorded("2.2.2-question-ticked.ansi"), writing = recorded("2.2.2-question-writing.ansi");
  expect(press(one, option("2"))).toMatchObject({ key: "2", last: true });
  expect(press(one, own("green"))).toMatchObject({ key: "3" });
  expect(press(ticked, option("1"))).toMatchObject({ key: "tab", last: true });
  expect(press(ticked, option("1", "3"))).toMatchObject({ key: "3" });
  expect(press(ticked, option("2"))).toMatchObject({ key: "1" });
  expect(press(writing, own("by hand"))).toMatchObject({ text: "by hand" });
  // a number would be one more word there
  expect(press(writing, option("1"))).toBeNull();
});

it("goes on without an answer where its tool asks several, and takes nothing out for that but what was said to be there", () => {
  const field = recorded("2.2.2-question-field.ansi"), one = recorded("2.2.2-question-narrow.ansi"), ticked = recorded("2.2.2-question-ticked.ansi"), long = recorded("2.2.2-question-long.ansi");
  expect([field, one, ticked, long].map((screen) => question(screen)!.optional)).toEqual([true, true, true, undefined]);
  for (const screen of [field, one]) expect(press(screen, option())).toMatchObject({ key: "tab", last: true });
  // the tick goes first
  expect(press(ticked, option())).toMatchObject({ key: "1" });
  // one question alone has no key for it, one answer of several no key that takes it out, and somebody writes there
  for (const screen of [long, recorded("2.2.2-question-back-option.ansi"), recorded("2.2.2-question-writing.ansi")]) expect(press(screen, option())).toBeNull();
  // a form of something else may ask for an answer, and says so only at its end
  expect(question(field.replace("Questions", "Deployment"))?.optional).toBeUndefined();
  expect(press(field.replace("Questions", "Deployment"), option())).toBeNull();
});

it("goes back, says what a question was answered with, and takes another answer in its place", () => {
  const words = "mongo, on the machine of the team that has it already, as nobody wants to look after another one of those";
  const first = recorded("2.2.2-question-back-option.ansi"), typed = recorded("2.2.2-question-back-own.ansi"), many = recorded("2.2.2-question-back-many.ansi");
  expect(question(first)).toMatchObject({ write: true, options: [{ label: "Postgres (Recommended)" }, { label: "SQLite" }], given: { options: ["2"], text: words } });
  expect(question(typed)).toMatchObject({ write: true, given: { options: [], text: words } });
  expect(question(many)).toMatchObject({ back: "left", many: true, write: true, given: { options: ["1"], text: "the invoices" } });
  for (const screen of [first, typed]) expect(question(screen)!.back).toBeUndefined();
  expect(press(first, option("1"))).toMatchObject({ key: "1", last: true });
  // where the pointer is on own words, a number would be one more of them
  expect(press(typed, option("1"))).toMatchObject({ key: "up" });
  expect(press(many, { options: ["1"], text: "the invoices" })).toMatchObject({ key: "tab", last: true });
  // own words go only as what they were said to be
  for (const [screen, key] of [[first, "3"], [typed, "up"]] as const) expect([press(screen, { ...own("redis"), over: was(words) }), press(screen, own("redis"))]).toMatchObject([{ key }, null]);
  expect([press(many, { ...option("1"), over: was("the invoices") }), press(many, option("1"))]).toMatchObject([{ key: "up" }, null]);
  // the same question while they are open to be written, or its id would be another one
  const writing = recorded("2.2.2-question-back-writing.ansi");
  expect(question(writing)!.options).toEqual(question(first)!.options);
  expect(press(writing, { ...own("by hand"), over: was(words) })).toMatchObject({ key: "ctrl+u" });
  expect(press(writing, own("by hand"))).toBeNull();
});

it("takes own words that are let go out of their line, or the next ones would stand behind them", () => {
  const words = "4the invoices, and the letters that go with them to everybody", go = { ...option("2", "3"), over: was(words) };
  const without = recorded("2.2.2-question-back-let-go.ansi"), open = recorded("2.2.2-question-back-let-go-open.ansi"), clean = recorded("2.2.2-question-back-emptied.ansi");
  expect(question(without)!.given).toEqual({ options: ["2", "3"], text: null });
  expect(press(without, go)).toMatchObject({ key: "up" });
  expect(press(open, go)).toMatchObject({ key: "ctrl+u" });
  expect(press(open.replace(words, "4the invoices, and"), go)).toMatchObject({ key: "ctrl+u" });
  expect(press(open.replace(words, "Type your own answer"), go)).toMatchObject({ key: "enter" });
  expect(question(clean)!.given).toEqual({ options: ["2", "3"], text: null });
  expect(press(clean, go)).toMatchObject({ key: "tab", last: true });
  // the pointer is there still
  expect(press(clean, { ...go, options: ["2"] })).toMatchObject({ key: "up" });
  // who has gone on writing there keeps it, and so does who let go of other words
  expect(press(open.replace(words, `${words}, too`), go)).toBeNull();
  expect(press(open, option("2", "3"))).toBeNull();
  expect(press(without, option("2", "3"))).toMatchObject({ key: "tab", last: true });
});

it("reads own words of several lines, one of them empty, and leaves those that were there before", () => {
  const over = "the bills and the letters", writing = recorded("2.2.2-question-back-parted.ansi"), given = recorded("2.2.2-question-back-parted-given.ansi");
  expect(press(writing, own("the bills\n\nand the letters"))).toMatchObject({ key: "enter", last: true });
  expect(question(given)).toMatchObject({ options: [{ label: "Postgres (Recommended)" }, { label: "SQLite" }], given: { options: [], text: over } });
  // the key takes out one line only, and half of them would stay
  for (const screen of [writing, given]) expect(press(screen, { ...own("short"), over: was(over) })).toBeNull();
  expect(press(given, { ...option("1"), over: was(over) })).toMatchObject({ key: "up" });
  // nor does one key go in before that is known, or half of an answer would stand there
  const parted = recorded("2.2.2-question-back-many.ansi").replace(/^.*the invoices.*$/m, (row) => `${row}\n${row.replace("4.", "  ").replace("[✓]", "   ").replace("the invoices", "the letters ")}`);
  expect(question(parted)!.given).toEqual({ options: ["1"], text: "the invoices the letters" });
  expect(press(parted, { options: ["2"], text: "short", over: was("the invoices the letters", "1") })).toBeNull();
});

it("tells own words of several lines from an answer also where the first one has two rows, or something has no description", () => {
  // the pointer is on another line
  const given = recorded("2.2.2-question-back-parted-given.ansi").replace(/250;178;131(m\S*?(?:3\.|the bills|and the letters))/g, "238;238;238$1");
  const rows = given.split("\n"), at = rows.findIndex((row) => row.includes("Postgres (Recommended)"));
  const label = rows[at]!.replace(/Postgres \(Recommended\)(\S+?)( +)/, (_, codes, blanks) => { const long = "Postgres, " + "as it is ".repeat(10).trim(); return long + codes + blanks.slice(long.length - 22); });
  const more = rows[at + 1]!.replace("128;128;128", "238;238;238").replace(/The one the .* runs\./, (words) => "everywhere on the machine that has it".padEnd(words.length));
  expect(question(rows.toSpliced(at, 1, label, more).join("\n"))).toMatchObject({ options: [{ label: expect.stringMatching(/machine that has it$/) }, { label: "SQLite" }], given: { options: [], text: "the bills and the letters" } });
  expect(question(rows.toSpliced(at + 1, 1).join("\n"))).toBeNull();
});

it("hands in no reason that somebody has only begun in the terminal", () => {
  expect(press(recorded("2.2.2-reject.ansi"), option("1"))).toMatchObject({ key: "enter", last: true });
  // in a narrow terminal, where the words and the keys have rows of their own
  const why = (words: string): string => "\n" + ["", "△ Reject permission", "", "Tell OpenCode what to do differently", "", words, "", "enter confirm  esc cancel", ""].map((line) => `  ┃  ${line}`).join("\n");
  expect(question(why("use the staging key ins"))).toMatchObject({ options: [{ label: "Reject" }] });
  expect(press(why("use the staging key ins"), option("1"))).toBeNull();
  expect(press(why("use another key"), own("use another key"))).toMatchObject({ key: "enter", last: true });
});

it("takes no message where the shell would get it, or a list lies over the line", () => {
  expect(input(recorded("2.2.2-draft.ansi"))).toBe("draft");
  for (const name of ["2.2.2-shell.ansi", "2.2.2-sessions.ansi"]) expect(input(recorded(name))).toBeNull();
});

it("tells which command the chosen row of its open list is, by any of its names, and whether such a list is open at all", () => {
  const all = readdirSync(new URL("recordings", import.meta.url)).filter((name) => name.endsWith(".ansi"));
  expect(all.filter((name) => name.includes("-slash")).length).toBeGreaterThan(1);
  // that behind an `@` has no command, and is gone once a row of it was taken
  for (const name of all) expect([name, takes(recorded(name), "models")]).toEqual([name, name.includes("-slash") ? 1 : /-mention-\d+(?:-second|-third)?\.ansi$/.test(name) ? 0 : null]);
  const open = recorded("2.4.3-slash.ansi"), [first, second] = ["/models", "/effort"].map((name) => open.split("\n").find((row) => row.includes(name))!) as [string, string];
  const taken = (screen: string): string[] => ["models", "Models", "mo", "effort", "clean", "1"].filter((name) => takes(screen, name, true));
  // somebody's mouse may have chosen another one; without colours it is the first
  const moved = open.replace(first, first.replaceAll("35;52;75", "32;32;32")).replace(second, second.replaceAll("32;32;32", "35;52;75"));
  expect([open, Bun.stripANSI(open), moved].map(taken)).toEqual([["models", "Models", "mo"], ["models", "Models", "mo"], ["effort"]]);
  // a name that somebody has only begun is taken as in the terminal
  expect([takes(open, "model", true), takes(open, "model"), takes(open, "odels")]).toEqual([0, 1, 0]);
  const chosen = (row: string): string => open.replace("/models       Switch model", (all) => row + " ".repeat(all.length - Bun.stringWidth(row)));
  expect([takes(chosen("/deploy…tion"), "deploy", true), takes(chosen("/exit"), "quit", true), takes(chosen("No matching commands"), "clean")]).toEqual([0, 1, 0]);
  // of a name that is cut both ends count, and one that has only an end is none
  expect(["deploy-to-production", "deploy-to-production-now", "undo-production"].map((name) => takes(chosen("/deploy-to-pro…tion"), name))).toEqual([1, 0, 0]);
  expect(takes(chosen("/…tion"), "deploy-to-production")).toBe(0);
  // the folder of a skill on a Mac may have the letters of its name in parts
  expect([takes(chosen("/정리".normalize("NFD")), "정리", true), takes(chosen("/정리"), "정리".normalize("NFD"), true), takes(chosen("/정리"), "정돈", true)]).toEqual([1, 1, 0]);
  // two are called so where somebody has added one of a name that is its own, by whichever of its names it shows that
  const two = (one: string, other: string): string => chosen(one).replace("/effort ", `${other} `.padEnd(8));
  expect([takes(two("/status", "/status"), "status", true), takes(two("/new", "/clear"), "clear", true), takes(two("/models", "/status"), "status", true), takes(two("/a…e", "/a…e"), "aide", true)]).toEqual([2, 2, 0, 1]);
});

it("tells a conversation that is scrolled up from words like its sign", () => {
  const sign = "                 Jump to latest ↓", line = "  ┃\n  ┃  Build · Stub\n  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n  ~/shop";
  for (const up of [`Done.\n${sign}\n${line}`, `Done.\n${sign}       What is left      \n${line}`]) expect(isUp(up)).toBe(true);
  for (const other of [`It draws\n${sign}\n\n${line}`, `It draws\n${sign}\n  ┃  Go on\n\nDone.\n${line}`, `Done.\n${line}`]) expect(isUp(other)).toBe(false);
});
