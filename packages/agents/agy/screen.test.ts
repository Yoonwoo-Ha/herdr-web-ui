import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { runs } from "./models.ts";
import { activity, input, pasted, press, question, typed, unsaid, written } from "./screen.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}.txt`, import.meta.url), "utf8");
const option = (...ids: string[]): Choice => ({ options: ids, text: null });
const own = (text: string): Choice => ({ options: [], text });

it("goes to the chosen answer and takes it there", () => {
  const screen = recorded("1.5.19-command-review");
  expect(press(screen, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(screen, option("4"))).toMatchObject({ key: "down" });
  expect(press(screen, own("only once"))).toBeNull();
  expect(press(screen, option("5"))).toBeNull();
});

it("ticks what was chosen and nothing else before it hands several in", () => {
  const screen = recorded("1.5.6-ask-multi");
  expect(press(screen, option("1"))).toMatchObject({ key: "space" });
  expect(press(screen, option("2"))).toMatchObject({ key: "down" });
  const ticked = screen.replace("1. [ ]", "1. [x]");
  expect(press(ticked, option("1"))).toMatchObject({ key: "enter", last: true });
  expect(press(ticked, option("2"))).toMatchObject({ key: "space" });
  // Enter on the row for own words would open it
  expect(press(ticked.replace("> 1.", "  1.").replace("  4. Write-in", "> 4. Write-in"), option("1"))).toMatchObject({ key: "up" });
});

it("hands in one's own words, and none that somebody else typed", () => {
  const empty = recorded("1.5.19-writein-empty"), long = recorded("1.5.19-writein-long");
  const words = "a long answer that should wrap across more than one row of the pane so we can see how agy 1.5.19 draws the continuation rows of its write-in field ok";
  expect(question(empty)).toEqual(question(recorded("1.5.19-ask"))!);
  expect(press(recorded("1.5.19-ask"), own("a\nb"))).toMatchObject({ key: "down" });
  expect(press(empty, own("a\nb"))).toMatchObject({ text: "a b" });
  expect(press(long, own(words))).toMatchObject({ key: "enter", last: true });
  expect(press(long, own("others"))).toBeNull();
  expect(press(long, option("1"))).toBeNull();
});

it("reads no dialog where another program has the terminal by now", () => {
  expect(question(`${recorded("1.5.19-command-review").trimEnd()}\nme@pc:~$ \n`)).toBeNull();
});

it("marks a command that the pane cuts, and none that ends with dots of its own", () => {
  const command = recorded("1.5.19-command-review");
  expect(question(command.replace("touch r1.flag", "go test ./..."))).toMatchObject({ about: "go test ./..." });
  expect(question(command.replace("touch r1.flag", "go test ./..."))).not.toHaveProperty("cut");
  expect(question(command.replace("   touch r1.flag", "   touch a\nb\nc..."))).toMatchObject({ about: "touch a\nb\nc", cut: true });
});

it("tells an empty line from a draft", () => {
  const screen = recorded("1.5.32-input-idle-60");
  expect(input(screen)).toBe("empty");
  expect(input(screen.replace(/^>$/m, "> 한글"))).toBe("draft");
});

it("takes what the empty line says of the mode for nothing typed, and the same words from somebody for a draft", () => {
  const says = "Auto mode: edits & safe commands auto-approved (shift+tab to cycle)", grey = "\x1b[38;2;95;99;104m", off = "\x1b[0m";
  const [before, after] = readFileSync(new URL("recordings/1.6.3-input-idle-46.ansi", import.meta.url), "utf8").split(`>${off}`) as [string, string];
  const line = (words: string): string => `${before}>${off} ${words}${after}`;
  expect(input(line(`${grey}${says}${off}`))).toBe("empty");
  for (const typed of [says, `${grey}Auto mode: edits${off} and mine`, `${grey}[Pasted text #1]${off}`]) expect([typed, input(line(typed))]).toEqual([typed, "draft"]);
});

it("finds its line over the commands that go on in the background", () => {
  // as 1.5.31 draws it
  const rule = "─".repeat(60), screen = (words: string): string => ["● Started the evaluation in the background.", rule, `>${words}`, rule, "  ● [15:32:48] python3 -u evaluate.py running", rule, "? for shortcuts            auto · Gemini 4 Neon · high · 1 task(s) · /tasks", ""].join("\n");
  expect(["", " half a thou"].map((words) => input(screen(words)))).toEqual(["empty", "draft"]);
});

it("finds its line over whatever goes on under that, and what it does, and types nothing while the pointer is there", () => {
  const reads = (...names: string[]): unknown[] => names.map((name) => readFileSync(new URL(`recordings/1.6.4-${name}.ansi`, import.meta.url), "utf8")).map((screen) => [input(screen), activity(screen)?.working]);
  expect(reads("tray-swarm-130", "tray-swarm-46", "tray-focus-130", "tray-focus-46", "menu-over-tray-130")).toEqual([["empty", false], ["empty", false], [null, false], [null, false], ["draft", undefined]]);
  // rows of a kind that nobody has seen, in as many parts as there may be; and what is not indented lies over the line
  const rule = "─".repeat(60), screen = (...under: string[]): string => ["  ok", rule, ">", rule, ...under, "? for shortcuts            Gemini 4 Neon · high", ""].join("\n");
  expect([["  ◆ Workflow(Release) step 2 of 5", rule], ["  ⏺ one", "    goes on here", rule, "  two", rule]].map((under) => input(screen(...under)))).toEqual(["empty", "empty"]);
  expect([["  ◆ one", "> ◆ two", rule], ["  ◆ one", rule, "> ◆ two", rule], [rule, "> ◆ two", rule], ["Choose one", "  1. Yes", rule]].map((under) => input(screen(...under)))).toEqual([null, null, null, null]);
  // in a pane that was made as narrow as the rule over what somebody said
  expect(input([rule, "> Build it", screen()].join("\n"))).toBe("empty");
  // what it lists for a command it lists for the lowest line, and nobody has tried yet what takes that out
  const lists = [rule, "> Build it", "", "  ok", rule, "> /mo", rule, "> /model   Switch model", "  /mode    Switch mode", "", "  ↑/↓ Navigate · enter Select · tab Complete", "esc to cancel      Gemini 4 Neon · high"].join("\n");
  expect([input(lists), typed(lists), written(lists)]).toEqual(["draft", "/mo", null]);
  // nobody asks a new conversation for a swarm
  const banner = "  ▀▀ Antigravity CLI 1.6.4";
  expect([screen(), screen("  Waiting for p… · alt+s board", rule)].map((shown) => unsaid([banner, "", ...shown.split("\n").slice(1)].join("\n")) !== null)).toEqual([true, false]);
});

it("reads the model alongside the queue hint and ignores a hint by itself", () => {
  const footer = (row: string): string => ["────────", ">", "────────", row].join("\n");
  const reading = { model: { id: "Gemini Neon", name: "Gemini Neon" }, effort: "high" };
  expect(runs(footer("    Press up to edit queued messages   Gemini Neon · high"), null)).toEqual(reading);
  expect(runs(footer("Press up to edit queued messages    Gemini Neon · high"), null)).toEqual(reading);
  expect(runs(footer("    Press up to edit queued messages"), null)).toEqual({});
});

it("recognizes a paste only at the previously empty AGY prompt with the same surroundings", () => {
  const rule = "─".repeat(80), words = "한글  test";
  const screen = (draft: string, ...tray: string[]) => [
    rule, ">", "[1]+ Stopped", "$ agy", rule, draft ? "> " + draft : ">", rule, ...tray,
    (draft ? "" : "? for shortcuts").padEnd(60) + "Gemini Neon · medium",
  ].join("\n");
  const idle = screen(""), ready = screen(words);
  expect(input(idle)).toBe("empty");
  expect(input(ready)).toBeNull();
  expect(pasted(idle, ready, words)).toBe(true);
  expect(pasted(idle, ready.replace(words, "\x1b[37m" + words + "\x1b[0m"), words)).toBe(true);
  expect(pasted(ready, ready, words)).toBe(false);
  const tray = ["  ● task", rule];
  expect(pasted(screen("", ...tray), screen(words, ...tray), words)).toBe(true);
  for (const other of [
    screen("한글 test"), screen(words + "!"), screen(words + "\nmore"), ready.replace("> " + words, "! " + words),
    ready.replace("Stopped", "Changed"), ready.replace("medium", "high"), ready.replace(rule, ""),
    screen(words, "> ● task", rule), screen(words, "Choose one", "  1. Yes", rule), screen(words, ...tray),
    recorded("1.5.19-command-review"),
  ]) expect(pasted(idle, other, words)).toBe(false);
  expect(pasted(idle, "a long message\n" + words, words)).toBeUndefined();
});

it("checks the indentation of every AGY continuation row without accepting edits or a new divider", () => {
  const rule = "─".repeat(80), bar = "─".repeat(12);
  const frame = (rows: string[]) => [
    rule, ">", "Stopped", rule, ...rows, rule,
    (rows.length === 1 ? "? for shortcuts" : "").padEnd(60) + "Gemini Neon · medium",
  ].join("\n");
  const idle = frame([">"]), words = ["Check", bar, "", "  끝"].join("\n");
  const ready = frame(["> Check", "  " + bar, "", "    끝"]);
  expect(pasted(idle, ready, words)).toBe(true);
  expect(pasted(idle, ready, words.replaceAll("\n", "\r\n"))).toBe(true);
  for (const changed of [
    ready.replace("    끝", "  끝"), ready.replace("  " + bar, rule), ready.replace(bar + "\n\n", bar + "\n"),
    ready.replace("    끝", ">   끝"), ready.replace("    끝", "    끝!"), ready.replace("    끝", "    끝\n  more"),
  ]) expect(pasted(idle, changed, words)).toBe(false);
});
