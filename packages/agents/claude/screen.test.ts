import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Choice } from "../agent.ts";
import { UNREADABLE } from "../screen.ts";
import { claude } from "./agent.ts";
import { covers, input, press, question, readsNow, staysPut, suggestion, written } from "./screen.ts";

const FOLDER = new URL("recordings/", import.meta.url);
const recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(name, FOLDER), "utf8")).replaceAll("\r", "");
const dialogs = readdirSync(FOLDER).filter((name) => !name.endsWith(".json") && question(recorded(name))?.options.length);

/** What a key makes of a recorded dialog, as Claude Code 2.1.354 did it when it was tried. */
function after(screen: string, key: string, text = ""): string {
  const lines = screen.split("\n");
  const at = lines.findLastIndex((line) => /^\s*❯ /.test(line)), column = lines[at]!.indexOf("❯");
  const begins = (line: string): number => line.replace("❯", " ").search(/\S/);
  const plain = !/❯ +(?:Submit|Next)\n|\d\. /.test(screen.slice(screen.lastIndexOf("❯")));
  const isRow = (line: string): boolean => /^[ ❯]+(?:\d+\. |(?:Submit|Next)$)/.test(line) || (plain && begins(line) === begins(lines[at]!));
  const put = (row: number, sign: string): void => { lines[row] = lines[row]!.slice(0, column) + sign + lines[row]!.slice(column + 1); };
  if (key === "space") lines[at] = lines[at]!.replace(/\[(.)\]/, (_, tick) => tick === " " ? "[✔]" : "[ ]");
  else if (key === "text") lines[at] = lines[at]!.replace(/(?:Type something else|Tell Claude what to change)$/, text).replace("[ ]", "[✔]");
  else {
    const step = key === "up" ? -1 : 1;
    let next = at + step;
    while (!isRow(lines[next]!)) next += step;
    put(at, " ");
    put(next, "❯");
  }
  return lines.join("\n");
}

/** Answers as the server does, one press and one look, and says what was handed in: the ticks, or the row at `❯`. */
function handedIn(screen: string, choice: Choice): string | null {
  const asked = question(screen);
  for (let presses = 0; presses < 40; presses++) {
    // but for what is chosen in it
    expect({ ...question(screen), given: undefined }).toEqual({ ...asked!, given: undefined });
    const next = press(screen, choice);
    if (!next) return null;
    if ("text" in next) screen = after(screen, "text", next.text);
    else if (!next.last) screen = after(screen, next.key);
    else {
      // Enter in /model would change the default
      expect(next.key).toBe(asked!.text.endsWith("for this session") ? "s" : "enter");
      const row = screen.split("\n").findLast((line) => /^\s*❯ /.test(line))!.replace(/^\s*❯ +(?:\d+\. +)?/, "");
      return [...screen.matchAll(/\[✔\] (.*)/g)].map(([, label]) => label).join(", ") || row.split(/ {2,}| ✔$/)[0]!;
    }
  }
  throw new Error("It never handed the answer in");
}

it.each(dialogs.filter((name) => !/tabs-typed|auto-check|scrolled/.test(name)))("hands in the option that was chosen: %s", (name) => {
  const screen = recorded(name);
  for (const { id, label } of question(screen)!.options) {
    const given = handedIn(screen, { options: [id], text: null })!;
    expect(given.length).toBeGreaterThan(0);
    expect(label.startsWith(given.replace(/ ✔$/, ""))).toBe(true);
  }
  expect(press(screen, { options: ["99"], text: null })).toBeNull();
  expect(press(screen, { options: [], text: null })).toBeNull();
});

it("shows a table in a plan with its left side, and a quoted command without its bar", () => {
  const table = ["┌──────┬───────┐", "│ Part │ State │", "├──────┼───────┤", "│ Cart │ done  │", "└──────┴───────┘"];
  for (const name of ["2.1.356-plan.txt", "2.1.356-plan-tall.txt"]) {
    const screen = recorded(name).replace(/^ +3\. .*$/m, table.map((row) => `   ${row}`).join("\n"));
    expect(question(screen)?.about).toContain(`\n${table.join("\n")}`);
  }
  expect(question(recorded("2.1.356-approve-long-46.txt"))?.about).not.toContain("│");
});

it("tells which of its words are the command, with every sign in it that looks like one of Claude's own", () => {
  expect(question(recorded("2.1.357-approve-gaps.ansi"))).toMatchObject({ command: "cat > notes.txt <<EOF\nFirst part of the notes\n\nSecond part of the notes\nEOF\n\nrm -rf dist", about: expect.stringMatching(/^Bash command\nWrite the notes, then empty the output folder\n\ncat >/) });
  expect(question(recorded("2.1.357-approve-signs.ansi"))).toMatchObject({ command: "cat > a.txt <<EOF\none\n────────────\n╌╌╌╌╌╌╌╌╌╌╌╌\ntwo  ↑\n│ three\nEOF" });
  // what for is the agent's own word, with a command in it too
  expect(question(recorded("2.1.357-approve-said-twice.ansi"))).toMatchObject({ command: "npm view left-pad", about: "Bash command\nTidy\n\nnpm view left-pad\n\nAuto mode checked this: it only lists files\n\nnpm view left-pad" });
});

it("offers no yes without the no, or the row for own words, that a pane of few rows leaves out", () => {
  expect(recorded("2.1.357-approve-few-rows.ansi")).toContain("❯ 2. Yes, and don’t ask again for: npm view *\n ↑ 7 more lines");
  expect(question(recorded("2.1.357-approve-few-rows.ansi"))).toEqual(UNREADABLE);
  const whole = recorded("2.1.356-plan-30.txt"), plan = whole.slice(whole.search(/^ +Would you/m)), low = plan.replace(/^ +3\. [^]*?feedback$/m, " ↑ 9 more lines");
  expect(low).toMatch(/1\. Yes[^]*2\. Yes[^]*approve edits\n ↑ 9 more lines\n/);
  expect(question(low)).toEqual(UNREADABLE);
  // there the first line may be the agent's, and look like the title of another dialog
  const gaps = recorded("2.1.357-approve-gaps.ansi").replace(/^[^]*(?=\n─{8,}\n Bash command)/, "\n ↑ 3 more lines").replace(/\n─{8,}(?=\n Bash)/, "");
  for (const title of ["  Ask\n  Shall I list the files?", "   Ready to code?"]) expect(question(`${title}\n${gaps}`)).toMatchObject({ cut: true, write: false, options: [{ label: "Yes" }, { label: "No" }] });
});

it("tells how long it still waits before it denies a request by itself, and no word of that in what it asks", () => {
  const [wide, later, narrow] = ["", "-later", "-30"].map((name) => question(recorded(`2.1.357-approve-ends${name}.ansi`)));
  expect(wide).toEqual({
    text: "Do you want to proceed?", command: 'D=/home/x\nfor f in a b; do\n  rm "$D/$f.jsonl"\ndone', about: expect.stringMatching(/^Bash command\nDelete [^⚠]*use a literal path\)$/),
    left: 116, many: false, write: false, options: [{ id: "1", label: "Yes", detail: null }, { id: "2", label: "No", detail: null }],
  });
  expect(later).toEqual({ ...wide!, left: 112 });
  expect(narrow).toMatchObject({ command: wide!.command, about: expect.not.stringContaining("⚠"), left: 110 });
  // where somebody writes something else on that line, nothing of it is hidden
  expect(question(recorded("2.1.357-approve-ends.ansi").replace(", to avoid", "; and more, to avoid"))!.about).toContain("⚠ Claude Code");
});

it("tells that it asks where its pane has no room for all of the answers, and reads none of them", () => {
  for (const name of ["24-rows", "14-rows", "wide-14-rows", "moved", "narrow", "one", "headless", "headless-narrow"]) {
    const screen = recorded(`2.1.357-ask-folded-${name}.ansi`);
    expect([question(screen), press(screen, { options: ["1"], text: null })], name).toEqual([UNREADABLE, null]);
    // the same in an answer, over the line for messages
    expect(question(`${screen}\n${recorded("2.1.354-input-draft.ansi")}`), name).toBeNull();
  }
  // what an answer above it says of more is none of its own
  const whole = recorded("2.1.356-approve-bash.txt");
  expect(question(`● Two of them:\n  +2 more options\n\n${whole}`)).toEqual(question(whole));
});

it("reads what is asked in plan mode as it is asked in any other", () => {
  const [wide, ...others] = [110, 88, 45].map((columns) => question(recorded(`2.1.357-ask-in-plan-${columns}.ansi`)));
  expect(wide).toEqual({
    text: "The shop opens on Monday, and two ways to pay for a basket are ready.\n\nWhich of them should the new storefront have?", topic: "Paying", about: null, many: false, write: true, prose: true,
    options: [{ id: "1", label: "Guest checkout", detail: "People buy without an account." }, { id: "2", label: "Accounts only", detail: "People sign up first." }],
  });
  for (const other of others) expect(other).toEqual(wide!);
});

it("hands in one's own words, alone and beside ticks", () => {
  for (const name of ["2.1.340-ask-one-50.ansi", "2.1.356-plan.txt", "2.1.340-ask-multi-120.ansi"]) {
    expect(handedIn(recorded(name), { options: [], text: "only on Friday" })).toBe("only on Friday");
  }
  expect(handedIn(recorded("2.1.340-ask-multi-120.ansi"), { options: ["1", "3"], text: "docs" })).toBe("Lint, Unit, docs");
  expect(handedIn(recorded("2.1.356-approve-bash.txt"), { options: [], text: "only on Friday" })).toBeNull();
});

it("offers what its keys do where the safety check of auto mode does not get through", () => {
  const screen = recorded("2.1.356-auto-check.txt"), asked = question(screen)!;
  expect(asked).toMatchObject({ text: "Auto mode can't check actions in this session", many: false, write: false, options: [{ label: "Stay in auto mode" }, { label: "Leave for accept edits mode and stop" }] });
  expect(asked.about).toContain("These then run without asking: file edits and commands such as rm and cp in your working folders");
  expect(["1", "2"].map((id) => press(screen, { options: [id], text: null }))).toMatchObject([{ key: "enter", last: true }, { key: "shift+tab", last: true }]);
  expect(press(screen, { options: [], text: "stay" })).toBeNull();
  // the same one in a narrow pane, where the address in it has two rows
  expect(question(recorded("2.1.357-auto-check-47.txt"))).toEqual({ ...asked, about: asked.about!.replace("18461", "42815") });
});

/** Which tab is the open one, only its colour tells. */
const inColor = (name: string): string => readFileSync(new URL(name, FOLDER), "utf8"), colored = (name: string): string => inColor(`2.1.357-ask-back-${name}.ansi`);

it("says which one of several questions it is, also where their tabs take more than one row, and sends all answers with one", () => {
  const names = ["2.1.340-ask-tabs-first-50.ansi", "2.1.357-ask-second-34.ansi", "2.1.357-ask-second-24.ansi", "2.1.340-ask-tabs-review-120.ansi", "2.1.340-ask-multi-120.ansi"];
  expect(names.map((name) => { const { place, back, sends } = question(inColor(name))!; return [place, back, sends]; })).toEqual([["1/2", undefined, undefined], ["2/2", "left", undefined], ["2/2", "left", undefined], [undefined, "left", true], [undefined, undefined, undefined]]);
  // what stands beside Claude has no part in it
  const beside = inColor(names[1]!).split(/\r?\n/).map((line) => `${line}\x1b[0m${" ".repeat(Math.max(0, 36 - Bun.stringWidth(Bun.stripANSI(line))))}│  Files   \x1b[7m Notes \x1b[0m   Mail`).join("\n");
  expect(question(beside)).toEqual(question(inColor(names[1]!)));
  // Cancel stands under it, and would throw all of them away
  expect(question(inColor(names[3]!))!.options).toEqual([{ id: "1", label: "Submit answers", detail: null }]);
});

it("goes back, says what a question was answered with, and takes another answer in its place", () => {
  const own = colored("own"), many = colored("many");
  expect(question(colored("option"))).toMatchObject({ options: [{ label: "Postgres (Recommended)" }, { label: "SQLite" }], given: { options: ["2"], text: null } });
  expect(question(own)).toMatchObject({ given: { options: [], text: "mongo, please" } });
  expect(question(many)).toMatchObject({ back: "left", given: { options: ["1"], text: null } });
  // the key would lead to the last one from the first
  for (const name of ["option", "own"]) expect(question(colored(name))!.back).toBeUndefined();
  expect(handedIn(recorded("2.1.357-ask-back-many.ansi"), { options: ["2"], text: null })).toBe("Checkout");
  expect(press(own, { options: ["1"], text: null })).toMatchObject({ key: "enter", last: true });
  // own words go only as what they were said to be
  expect(press(own, { options: [], text: "redis", over: { options: [], text: "mongo, please" } })).toMatchObject({ key: "down" });
  expect(press(recorded("2.1.340-ask-tabs-typed-120.ansi"), { options: [], text: "others", over: { options: [], text: "docs" } })).toMatchObject({ key: "ctrl+u" });
  expect(press(own, { options: [], text: "redis" })).toBeNull();
});

it("changes own words that take several rows, and no others", () => {
  const over = "mongo, on the machine of the team that has it already, as nobody wants to look after another one of those, and then there is the matter of the backups, which somebody has to look after too, so ask them first and write down what they say";
  const rows = colored("own-rows"), writing = recorded("2.1.357-ask-back-own-rows-writing.ansi"), redis = { options: [], text: "redis", over: { options: [], text: over } };
  expect(question(rows)).toMatchObject({ given: { options: [], text: over } });
  // with the pointer in them somebody may be writing: nobody says then that they may go
  expect(question(colored("own-rows-writing"))!.given).toBeUndefined();
  expect(press(rows, redis)).toMatchObject({ key: "down" });
  expect(press(writing, { options: [], text: over })).toMatchObject({ key: "enter", last: true });
  // the key takes one row at a time
  for (const left of [writing, writing.replace(/\n +write down what they say.*/, ""), writing.replace(/\n +and then there[^]*?they say.*/, "")]) expect(press(left, redis)).toMatchObject({ key: "ctrl+u" });
  expect(press(writing.replace("they say", "they say, please"), redis)).toBeNull();
  // one of them may be empty
  const parted = "the bills\n\nand the letters";
  expect(press(recorded("2.1.357-ask-back-own-parted.ansi"), { options: [], text: parted })).toMatchObject({ key: "enter", last: true });
  // as the last one is before it goes
  const many = recorded("2.1.340-ask-tabs-typed-120.ansi"), line = many.replace("] docs", "] docs\n");
  expect(question(line)!.options).toEqual(question(many)!.options);
  expect(press(line, { options: ["1"], text: "others", over: { options: [], text: "docs\nand more" } })).toMatchObject({ key: "ctrl+u" });
  // the sign is not theirs, but words may end so
  for (const label of ["mongo ✔", "mongo ✔ ✔"]) {
    const checked = recorded("2.1.357-ask-back-own.ansi").replace("❯ 1.", "  1.").replace("  3. mongo, please ✔", `❯ 3. ${label}`);
    expect(press(checked, { options: [], text: "mongo ✔" })).toMatchObject({ key: "enter", last: true });
  }
});

it("leaves alone what somebody typed into the dialog in the terminal", () => {
  expect(handedIn(recorded("2.1.340-ask-one-typed-120.ansi"), { options: [], text: "onlythenewestmonth" })).toBeNull();
  for (const answer of [{ options: ["2"], text: null }, { options: [], text: "others" }]) expect(press(recorded("2.1.340-ask-tabs-typed-120.ansi"), answer)).toBeNull();
});

it("takes an answered dialog, or one that is only quoted, for none", () => {
  const screen = recorded("2.1.356-approve-bash.txt").trimEnd();
  for (const gap of ["\n", "\n\n"]) expect(question(`${screen}${gap}● Done. The tests pass.\n`)).toBeNull();
  const box = `${"─".repeat(119)}\n❯ \n${"─".repeat(119)}\n  ? for shortcuts\n`;
  expect(question(`${screen}\n\n${box}`)).toBeNull();
});

it("knows that Claude makes its conversation shorter by its own line, and not by what an answer says of that", () => {
  // Claude Code 2.1.357 at `/compact`
  const at = (line: string): string => `❯ /compact\n\n${line}\n  ⎿  Tip: ← to see all your sessions, on an empty prompt\n\n${"─".repeat(119)}\n❯ \n${"─".repeat(119)}\n  ⏵⏵ bypass permissions on · 1 shell · esc to interrupt · ↓ to manage\n`;
  expect(["\x1b[38;2;215;119;87m✶ Compacting conversation…\x1b[39m (4s · ↓ 3 tokens)", "· Compacting conversation… (6s · ↓ 3 tokens)", "✻ Working… (4s · ↓ 3 tokens)", "✻ Worked for 0s · done 4:00 PM", "● ✻ Compacting conversation… stands there", "  ✻ Compacting conversation… (4s)"].map((line) => claude.compacts!(at(line)))).toEqual([true, true, false, false, false, false]);
});

it("tells Claude's own words from typed ones by their colour and by the cursor", () => {
  const on = (letter: string): string => `\x1b[7m${letter}\x1b[0m`, grey = (words: string): string => `\x1b[38;2;95;95;95m${words}\x1b[0m`;
  const boxOf = (name: string) => (line: string): string => readFileSync(new URL(`${name}.ansi`, FOLDER), "utf8").replace(/^❯.*$/m, `❯ ${line}`);
  const light = boxOf("2.1.357-light-tip"), plain = boxOf("2.1.357-no-color");
  for (const line of [on("r") + grey("un the tests"), grey("run the tests")]) expect([line, input(light(line)), suggestion(light(line))]).toEqual([line, "empty", "run the tests"]);
  // how to get at the messages that wait is no message
  const waits = on("P") + grey("ress up to edit queued messages, Enter to send them now");
  expect([input(light(waits)), suggestion(light(waits))]).toEqual(["empty", null]);
  // with the cursor at the beginning of what somebody typed, behind it, or none on the screen
  for (const line of [`${on("r")}un the tests`, `${on("T")}ry "bun test"`, 'Try "bun test"', on("/") + grey("clear"), grey("/clear"), grey("run the tests") + on(" ")]) expect([line, input(light(line))]).toEqual([line, "draft"]);
  for (const line of [`${on("T")}ry "bun test"`, 'Try "bun test"']) expect([line, input(plain(line))]).toEqual([line, "empty"]);
  for (const line of [`${on("T")}ry "bun test" first`, `Try "bun test"${on(" ")}`]) expect([line, input(plain(line))]).toEqual([line, "draft"]);
});

it("knows from under its box alone that Claude goes on by itself once a limit is over", () => {
  const plain = (name: string): string => recorded(`2.1.357-limit-${name}.ansi`), waits = plain("waits"), own = "Continuing automatically at 12am · esc to cancel";
  expect([waits, plain("waits-draft"), waits.replace(own, "Continuing shortly"), waits.replace(own, ""), waits.replace(own, "").replace("\n\n", `\n${own}\n`), own].map(staysPut)).toEqual(["esc", "esc", "esc", null, null, null]);
});

it("offers to read what waits only while nothing but commands runs, for as long as its record has them", () => {
  const [runs, soon] = ["runs", "soon"].map((name) => recorded(`2.1.357-queued-${name}.ansi`)), keys = "ctrl+x ctrl+s";
  for (const [screen, calls, reads] of [[runs, ["Bash"], keys], [runs, ["Bash", "Bash"], keys], [runs, [], null], [runs, ["Bash", "Agent"], null], [soon, ["Bash"], null], [runs!.replace("Queued · ", ""), ["Bash"], null]] as const) expect([calls, readsNow(screen!, calls)]).toEqual([calls, reads]);
});

it("recognises Claude's @ file list as covering the screen, and not a + or * in somebody's words or an answer", () => {
  const rule = `\x1b[0m\x1b[38;2;136;136;136m${"─".repeat(90)}\x1b[0m`, grey = (line: string): string => `\x1b[0m\x1b[38;2;168;168;168m${line}\x1b[0m`;
  const at = (rows: readonly string[], typed: string, under = grey("  ⏵⏵ accept edits on (shift+tab to cycle)")): string =>
    ["❯ HOLD x", "", ...rows, rule, `❯ ${typed}`, rule, under].join("\r\n");
  // real rows of Claude Code 2.1.355's @ list (grey, right above the box's upper rule, no ❯ until an arrow is pressed)
  const files = [grey("    + 옛-글/"), grey("    + README.md"), grey("    * Explore (agent)   Fast agent for exploring codebases")];
  expect(covers(at(files, "@"))).toBe(true);
  expect(covers(at(files, "check @"))).toBe(true);
  // matched letters may be bold while the rest of the row stays in the same grey
  expect(covers(at([`${grey("    + ")}\x1b[1mRE\x1b[0m${grey("ADME.md")}`], "@RE"))).toBe(true);
  // wrapped description line in the same grey, dim styling, and plain uncolored screen
  expect(covers(at([...files, grey("                        codebase search")], "@"))).toBe(true);
  expect(covers(at(["\x1b[2m    + README.md\x1b[0m", "\x1b[2m    * Explore (agent)\x1b[0m"], "@", "  ⏵⏵ accept edits on"))).toBe(true);
  expect(covers(["❯ HOLD x", "", "    + 옛-글/", "    + README.md", "─".repeat(90), "❯ @", "─".repeat(90), "  ⏵⏵ accept edits on"].join("\r\n"))).toBe(true);
  // a + or * in somebody's own words or in an answer must not count as such a list
  expect(covers(at(files, ""))).toBe(false);
  expect(covers(at(files, "hello"))).toBe(false);
  expect(covers(at(files, "mail a@b.test"))).toBe(false);
  expect(covers(at(files, `\x1b[7mT\x1b[0m${grey("ry @README.md")}`))).toBe(false);
  expect(covers(at(["● Here are the files:", "    + README.md", "    * Explore (agent)"], "@"))).toBe(false);
  expect(covers(at(["    + README.md", "    * Explore (agent)"], "@"))).toBe(false);
  expect(covers(at(["\x1b[38;2;255;255;255m\x1b[48;2;50;50;50m    + README.md\x1b[0m"], "@"))).toBe(false);
  expect(covers(at(["\x1b[38;2;100;220;100m    + README.md\x1b[0m"], "@"))).toBe(false);
  expect(covers(at([grey("  + README.md"), grey("  * Explore (agent)")], "@"))).toBe(false);
  expect(covers(at(["✶ Shimmying…"], "@"))).toBe(false);
  expect(covers(at([], "+ README.md"))).toBe(false);
  expect(covers(at([], "* Explore"))).toBe(false);
});

it("tells no draft of which the first rows have scrolled out of its box", () => {
  const rule = "─".repeat(61), box = (...rows: string[]): string => ["● Hello", "", rule, ...rows, rule, "  ⏵⏵ auto mode on (shift+tab to cycle)"].join("\n");
  // the last rows of a long one, as 2.1.354 drew them on the whole screen
  const end = ["  xoetotxflzu auxipyyov ebjf iflnmfivpnv p vq cyqiicwgvfi", "  wwhiiwbqe s ig    fnhrbqscn oj fokowpl zrjq hcusyaafj htg", "  owwaj    advvvjazukt vuubtweky f o t gafc gxwef kb", "  yuocdazqyhl eqgocwl unioxsfg"];
  expect([written(box(...end)), written(box("❯ gcziszkmkrl gvlf", ...end))]).toEqual([null, `gcziszkmkrl gvlf\n${end.join("\n")}`]);
});
