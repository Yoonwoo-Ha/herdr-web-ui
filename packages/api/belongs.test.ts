import { expect, it } from "bun:test";
import { belongs, holds, without } from "./belongs.ts";

const login = ["Fix the login", "npm test -- login", "**The login** works again, see [the test](login.test.ts)."];
const invoice = ["Write the invoice", "npm test -- login", "The invoice is in out/invoice.pdf."];
const PLAN = "Read the plan in ~/workspace/shop/plans/2026/december/the-";
const shown = (...lines: string[]): string => lines.join("\n");
const loginShown = ["❯ Fix the login", "● Bash(npm test -- login)", "  ⎿  2 pass", "● The login works", "  again, see the test."];

it.each([
  ["wrapped, marked and without its Markdown", loginShown, [invoice, login], 1],
  ["the one left before it stands further up", [...loginShown, "❯ Write the invoice", "● The invoice is in out/invoice.pdf."], [login, invoice], 1],
  ["a line that others said too is no evidence", ["● Bash(npm test -- login)"], [login, invoice], -1],
  ["a conversation of one line", ["❯ Write the invoice"], [login, invoice.slice(0, 1)], 1],
  ["short words only as a line of their own", ["❯ yes", "● ok", "yes, the token is okay"], [["on", "token"], ["yes", "ok"]], 1],
  ["one that ends the same but has more that is not there", ["❯ hi", "● Hello!"], [["Fix it", "Done.", "hi", "Hello!"], ["hi", "Hello!"]], 1],
  ["of two that begin alike the one that goes on as it does there", ["❯ Read the plan in ~/workspace/shop/plans/2026/december/the-", "  login.md and carry it out"], [[`${PLAN}invoice.md and carry it out`], [`${PLAN}login.md and carry it out`]], 1],
  ["also where both go on for long, and one ends sooner", ["❯ Read the plan in ~/workspace/shop/plans/2026/december/the-", "  login.md and carry it out"], [[`${PLAN}login.md`], [`${PLAN}login.md and carry it out`]], 1],
  ["on a small terminal by the few lines that have room there", ["● Step 11 is done and checked.", "● Step 12 is done and checked.", "❯", "⏸ manual mode on"], [login, Array.from({ length: 12 }, (_, at) => `Step ${at + 1} is done and checked.`)], 1],
  ["but not where there would be room for more of them", ["Step 10 is done and checked.", "Step 11 is done and checked.", ...Array.from({ length: 12 }, (_, at) => `Somebody else's line ${at}, as long as these.`)], [login, Array.from({ length: 12 }, (_, at) => `Step ${at + 1} is done and checked.`)], -1],
  ["below a diagram by its last lines alone", [...Array.from({ length: 12 }, (_, at) => `│ Some box of the diagram, number ${at} │`), "● Step 11 is done and checked.", "● Step 12 is done and checked."], [login, Array.from({ length: 12 }, (_, at) => `Step ${at + 1} is done and checked.`)], 1],
  ["or by its last one and what was asked before the diagram", ["› Draw the way of an order", "  See also src/app.ts and the report."], [login, ["Draw the way of an order", ...Array.from({ length: 12 }, (_, at) => `A -> B${at}`), "See also src/app.ts and the report."]], 1],
  ["a formula as a terminal draws it", ["Thus a² + b² = c² in each of them"], [login, ["Thus $a^2 + b^2 = c^2$ in each of them"]], 1],
  ["nothing to compare", ["Welcome back!"], [[], login], -1],
] as const)("knows a terminal's record: %s", (_, lines, records, expected) => {
  expect(belongs(shown(...lines), records).at).toBe(expected);
});

it("stays in a conversation where another, that began as it did, has the words said just now", () => {
  const own = ["Fix the button", "The button is fixed. All tests pass."], fork = [...own, "Go on", "The next button is fixed too."];
  const just = shown(...own, "❯ Go on");
  expect(belongs(just, [own, fork], 0, true)).toMatchObject({ at: 0, ahead: true });
  // nor are words that stand in the line, and are not sent yet, anybody's
  expect(belongs(just, [own, fork], 0, true, "Go on")).toMatchObject({ at: 0, ahead: false });
  expect(belongs(shown("❯ Go on"), [["Go on", "It goes on."]], 0, true, "Go on").at).toBe(-1);
  // it went on with the other one: just now, or while nobody looked
  expect(belongs(shown(...fork), [own, fork], 0, true).at).toBe(1);
  expect(belongs(just, [own, fork], 0).at).toBe(1);
  // one that only says "ok" too is no fork
  const other = ["ok", "Write the invoice", "The invoice is written.", "And the reminder", "One moment."];
  expect(belongs(shown("Fix it", ...other.slice(0, -1)), [["Fix it", "ok"], other], 0, true).at).toBe(1);
});

it("takes what stands in the line for messages for no evidence, however much of it is in sight", () => {
  const PLEASE = "Please look at the payments service in this shop and tell me about", end = "✻ Worked for 2s", said = `❯ ${PLEASE} invoices`;
  const own = [`${PLEASE} invoices`, "Done."], other = [`${PLEASE} refunds`, "Done."];
  const typed = `${PLEASE} receipts\nand then, without a hurry, about each of the reminders`, screen = (...line: string[]): string => shown(said, "⏺ Done.", end, "────", ...line, "────", "  auto mode on");
  const rows = (terminal: string): string[] => terminal.split("\n").filter((row) => /\w/.test(row));
  for (const line of [["❯ Please look at the payments service in", "  this shop and tell me about receipts", "", "  and then, without a hurry, about each of the reminders"], ["┃ and then, without a hurry, about each of", "┃ the reminders"]]) {
    expect(rows(without(screen(...line), typed))).toEqual(rows(screen()));
    for (const just of [true, false]) expect(belongs(without(screen(...line), typed), [other, own], 1, just).at).toBe(1);
  }
  // before it stands what an editor has selected
  expect(rows(without(screen(`❯ [⧉ 3 lines selected] ${own[0]}`), own[0]!))).toEqual(rows(screen()));
  // the lowest of several, and nothing where it is not there or there is nothing
  expect(rows(without(screen(said), own[0]!))).toEqual(rows(screen()));
  // the same twice is cut out once
  expect(rows(without(shown("● Shall I put it live now, yes or", "  no?", "❯ no"), "no", "No"))).toEqual(["● Shall I put it live now, yes or", "  no?"]);
  for (const [line, words] of [["❯ [Pasted text #1 +30 lines]", typed], ["❯", ""], ["❯ on", "Go on and on"]] as const) expect(without(screen(line), words)).toBe(screen(line));
});

it("tells two agents that gave the same long answer apart by what was said before it, and by what is known, or likelier, where nothing else is there", () => {
  const same = Array.from({ length: 14 }, (_, at) => `Step ${at + 1} is done and checked.`), one = ["Build the shop", ...same, ...same], two = ["Build the blog", ...same];
  for (const [known, just] of [[-1, false], [0, true], [1, true]] as const) {
    expect(belongs(shown(...two, "❯"), [one, two], known, just)).toMatchObject({ at: 1, ahead: false });
    // the last line is drawn otherwise than it was written
    expect(belongs(shown(...same.slice(0, -1), "Step fourteen"), [one, two], known, just)).toMatchObject({ at: Math.max(known, 0), ahead: false });
  }
  // nor do words that stand in the line, and are not sent yet
  expect(belongs(shown(...same, "❯ Go on"), [["Build the shop", ...same], ["Go on", ...same]], 0, true, "Go on").at).toBe(0);
  // one that has all that is there, and less besides, is no more this pane's than the known one
  const three = ["Read the plan", "Build the shop"], more = [...three, "The door is drawn otherwise", "And so is the window"];
  expect(belongs(shown(...three), [[...three, "Something that is not there"], more], 1, true)).toEqual({ at: 1, ahead: false, thin: true });
});

it("takes no row that anybody may have for a conversation where its newest line alone has no room", () => {
  const long = Array.from({ length: 90 }, (_, at) => `word${at}`).join(" "), others = Array.from({ length: 10 }, (_, at) => `Step ${at + 1} is done and checked.`);
  const small = shown("word70 word71 word72", "yes", "commit it", "word73 word74");
  expect(belongs(small, [[...others, "yes", "commit it", long]]).at).toBe(-1);
  expect(belongs(small, [[...others, "yes", long]], 0).at).toBe(-1);
  // the known one is there by its last line alone where that is a long one, and that is little where the program itself says otherwise
  const end = "All ten steps are done, checked and written down in the plan.";
  expect(belongs(end, [[...others, end], login], 0)).toEqual({ at: 0, ahead: false, thin: true });
  expect(belongs(shown("Draw the way of an order", "│ a box │", "Done."), [[...others, "Done."], ["Draw the way of an order", ...others.map((line) => `${line} -> `), "Done."]], 0).at).toBe(1);
  expect(belongs(shown(...others), [others, login], 0).thin).toBe(false);
});

it("knows the conversation it is in, or that is named, by the rest of a long line that began above the terminal", () => {
  const letter = (of: string): string => `Look at the ${of} and ${Array.from({ length: 90 }, (_, at) => `keep to rule ${at}${at === 80 ? " in [the rules](/home/me/rules.md)" : ""}`).join(", ")}, as ${of} asks`, rest = (line: string): string => line.replace(/\[(.+?)\]\(.+?\)/g, "$1").slice(-900).match(/.{1,60}/g)!.join("\n");
  const [one, two] = [letter("shop"), letter("blog")], exchange = ["Now run the tests", "They pass."], short = ["hi", ...exchange], where = (terminal: string, records: string[][], known: number, named = false): number => belongs(terminal, records, known, false, "", named).at;
  // where nothing else has room, below what was asked, and where others had the same words since
  expect(where(rest(one), [[...login, one], [...login, two]], 0)).toBe(0);
  for (const [known, named] of [[0, false], [-1, true], [0, true]] as const) {
    expect(where(shown("› Write the letter", rest(one), "• Done."), [[...login, one, "Done."], ["Done."], [...login, two, "Done."]], known, named)).toBe(0);
    expect(where(shown(rest(one), ...exchange), [[...invoice, one, ...exchange], short, [...invoice, two, ...exchange]], known, named)).toBe(0);
  }
  // but not one that ends otherwise, nor any that nothing else speaks for: another may have been told the same but for its first words
  expect(where(shown(rest(two), "Done."), [[...login, one, "Done."]], 0)).toBe(-1);
  expect(where(rest(one).replace(/, as shop asks$/, ""), [[...login, one], [...login, two]], -1)).toBe(-1);
  // nor a fork whose own words are not there: somebody went back to where it began
  for (const named of [true, false]) expect(where(shown(rest(one), ...exchange), [[one, ...exchange, "Go on", "The next part is written too."], [one, ...exchange]], 0, named)).toBe(1);
});

it("stays in a conversation in which the same short words are said again and again, also once nothing else is in sight", () => {
  const before = Array.from({ length: 12 }, (_, at) => [`Now look at place ${at + 1} of the shop, please`, `In place ${at + 1} of the shop the amounts were rounded too early. ${at + 3} tests pass.`]).flat();
  const drawn = (lines: readonly string[]): string[] => lines.flatMap((line, at) => at % 2 ? [`• ${line}`, "", "  Worked for 3s • 9:00 AM", ""] : [`› ${line}`, ""]);
  for (const [says, answers] of [["Go on", "Nothing is left to do."], ["?", "How can I help?"], ["ok", "Fine."]] as const) for (const height of [16, 24, 40]) for (let n = 1; n < 10; n++) {
    const lines = [...before, ...Array.from({ length: n }, () => [says, answers]).flat()], on = (line: string): string => shown(...[...drawn(lines), "", `› ${line}`, "", "  gpt-5 medium · ~/shop"].slice(-height));
    expect([says, height, n, belongs(on("Ask Codex to do anything"), [lines], 0).at, belongs(on(says), [lines], 0, true, says).at]).toEqual([says, height, n, 0, 0]);
  }
  // but not where it went on since, and that is not there: another says the same
  const same = ["Go on", "Nothing is left to do."], often = shown(...drawn([...same, ...same, ...same]), ...Array.from({ length: 12 }, (_, at) => `Somebody else's line ${at}, as long as these.`));
  expect(belongs(often, [[...before, ...same, ...same, ...same, "And the door", "It is shut."]], 0).at).toBe(-1);
});

it("says that it is a guess where two conversations end in the same short words, and takes none where another has gone on below them", () => {
  const lines = (what: string): string[] => Array.from({ length: 12 }, (_, at) => `Line ${at}, ${what}`), times = (count: number, ...said: string[]): string[] => Array.from({ length: count }, () => said).flat();
  // left for the other: only the agent itself can tell
  for (const says of ["Go on", "👍"]) expect(belongs(shown(...times(5, `❯ ${says}`, "● Done.", "  Worked for 3s • 9:00 AM")), [[...lines("blog"), ...times(5, says, "Done.")], [...lines("shop"), ...times(4, says, "Done.")]], 1)).toMatchObject({ thin: true });
  const on = shown(...times(4, "› 👍", "• Done.", "  Worked for 3s • 9:00 AM"), "› Deploy the blog now", "• Explored", "  └ Read a.ts, b.ts");
  // it is there with too little of its own, so it is nobody's
  expect(belongs(on, [[...lines("blog"), ...times(4, "👍", "Done."), "Deploy the blog now", "git status -sb"], [...lines("shop"), ...times(4, "👍", "Done.")]], 1).at).toBe(-1);
});

it("follows into a fork in which the last words are said again", () => {
  const long = Array.from({ length: 90 }, (_, at) => `rule ${at} of the shop`).join(", "), fork = ["Go on", "Step three is done."];
  for (const before of [["Build the shop", "The door is done."], ["Build the shop", long]]) for (const just of [true, false])
    expect(belongs(shown(...before[1] === long ? [long.slice(-600)] : before, "Go on", "Step two is done.", ...fork), [[...before, "Go on", "Step two is done."], fork], 0, just, "", true).at).toBe(1);
  // but words that are not sent yet, or an answer drawn otherwise, are not another one's that ends so
  const own = ["Build the shop", "The door is done.", "And the window", "Done."], other = [...invoice, "The bill", "It is paid.", "And the stamp", "Done.", "Go on"];
  for (const just of [true, false]) expect(belongs(shown(...own, "❯ Go on"), [own, other], 0, just, "", true).at).toBe(0);
  expect(belongs(shown(...own, "Go on", "• Ran git status", "Done"), [[...own, "Go on", "git status"], [...other, "Done."]], 0, false, "", true).at).toBe(0);
});

it("takes the known one where it is named too and another agrees alike, and none for its name alone", () => {
  const steps = ["Fix it", "I look at it.", "Go on", "It is fixed."], drawn = ["│ a diagram that no record has │", "› Go on", "• It is fixed."], other = ["Go on", "It is fixed."];
  const of = (terminal: readonly string[], records: readonly (readonly string[])[], known: number, named: boolean): number => belongs(shown(...terminal), records, known, false, "", named).at;
  expect([of(drawn, [steps, other], 0, true), of(drawn, [steps, other], 0, false), of(other, [other, other], -1, true)]).toEqual([0, 1, 0]);
  // what is named is the one before for a while, or for good after a fork: the screen knows better, and so does what is known
  const before = Array.from({ length: 12 }, (_, at) => `Step ${at + 1} is done and checked.`), reads = Array.from({ length: 13 }, (_, at) => `sed -n 1,200p src/${at}.ts`), long = "All ten steps are done, checked and written down in the plan.";
  expect([of(steps, [before, steps], -1, true), of([...before, ...other], [before, [...before, ...other]], -1, true), of(drawn, [[...steps, "And the door", "It is shut."], steps], -1, true)]).toEqual([1, 1, 1]);
  expect(of([...other, "› Go on", "• Explored", "  └ Read 0.ts"], [[...before, ...other], [...before, ...other, "Go on", reads[0]!]], 1, true)).toBe(1);
  expect(of([long, "› Go on", "• Explored", "  └ Read 0.ts, 1.ts"], [[...before, long], [...before, long, "Go on", ...reads]], 1, true)).toBe(-1);
  // nor is it the one where another's words stand below its last
  expect(of([long, "› Write the invoice"], [[...before, long], ["Write the invoice"]], 0, true)).toBe(1);
  expect(of(drawn, [before], -1, true)).toBe(-1);
});

it("knows a first answer whose links are drawn as nothing but their words, where herdr names that conversation", () => {
  // as Codex 0.179 draws them
  const all = [
    ["I changed [src/app.ts](/home/me/shop/src/app.ts:2) as you asked, and nothing else.", "I changed src/app.ts as you asked, and nothing else."],
    ["See [the plan](</home/me/shop/docs/my plan.md>) for it.", "See the plan for it."],
    ["See [the guide](https://example.com/guide \"The Guide\") for it.", "See the guide (https://example.com/guide) for it."],
    ["**Done**: see [`src/app.ts`](src/app.ts), [app.ts:2](/home/me/shop/src/app.ts:2).", "Done: see src/app.ts, app.ts:2."],
    // in code it is no link
    ["Write `[the plan](docs/plan.md)` and see [src/app.ts](/home/me/shop/src/app.ts:2).", "Write [the plan](docs/plan.md) and see src/app.ts."],
  ] as const;
  for (const [says, draws] of all) {
    const terminal = shown("› Fix it", `• ${draws}`, "  Worked for <1s • 2:38 PM", "› Ask Codex to do anything"), own = ["Fix it", says];
    const at = (known: number, named: boolean, ...others: string[][]): number => belongs(terminal, [own, login, ...others], known, false, "", named).at;
    expect([draws, at(-1, true), at(0, true), at(-1, true, own)]).toEqual([draws, 0, 0, 0]);
    // another may have been told the same but for where the link goes, and so has a fork
    expect([at(-1, false), at(1, true), at(-1, true, [...own, "Do the same for shipping"])]).toEqual([-1, -1, -1]);
    if (says.includes("/home/me")) expect(at(-1, true, ["Fix it", says.replaceAll("/home/me", "/home/you")])).toBe(-1);
    const since = ["Do the same for shipping", "I changed [src/shipping.ts](/home/me/shop/src/shipping.ts:7) the same way."], on = shown("› Fix it", `• ${draws}`, "› Do the same for shipping");
    for (const known of [-1, 0]) for (const [screen, fork] of [[on, since.slice(0, 1)], [`${on}\n• I changed src/shipping.ts the same way.`, since]] as const)
      expect(belongs(screen, [own, [...own, ...fork]], known, false, "", true).at).not.toBe(0);
  }
  // nor is a file's name anywhere on the screen a line that is nothing but a link to it
  const files = ["Which files?", "- [src/cart.ts](/home/me/workspace/shop/packages/src/cart.ts:12)", "- [src/bill.ts](/home/me/workspace/shop/packages/src/bill.ts:3)"];
  expect(belongs(shown("• Ran git show --stat --name-only", "  └ src/cart.ts", "    src/bill.ts", "• Both are fine"), [files, login], 0, false, "", true).at).toBe(-1);
});

it("stays in the conversation that is named where a low terminal has room for nothing but its short last answer", () => {
  const before = Array.from({ length: 6 }, (_, at) => [`Look at part ${at}`, `Part ${at} is fine.`]).flat(), own = [...before, "And the door", "The door is shut."];
  const low = shown("• The door", "  is shut.", "  Worked for <1s • 2:38 PM", "› Ask Codex to do anything", "  gpt-5 medium · ~/shop · Look at part 0", "  ← for agents · ? for shortcuts");
  const at = (terminal: string, known: number, named: boolean, other = login): number => belongs(terminal, [own, other], known, false, "", named).at;
  expect([at(low, 0, true), at(shown("› And the door", low), 0, true), at(low, 0, false), at(low, -1, true)]).toEqual([0, 0, -1, -1]);
  // but not once its last answer is another, stands within or below another's words, or is another's too, nor where there is room for more
  for (const other of [low.replace("is shut", "is open"), low.replace("The door", "I looked. The door"), shown("• The window is fixed.", low), shown(low, "a", "b", "c")]) expect(at(other, 0, true)).toBe(-1);
  for (const other of [[...own, "And the window"], [...login, "The door is shut."]]) expect(at(low, 0, true, other)).toBe(-1);
});

it("knows the call that a dialog shows a part of", () => {
  const whole = "command: cd shop &&\ntouch part-40 && \\\ntouch part-41\ndescription: Create the parts";
  expect(holds(whole, "touch part-40 && \\\ntouch part-41\n\nCreate the parts")).toBe(true);
  expect(holds("file_path: a.ts\ncontent:\nexport const a = 1;\nexport const b = 2;", "60 export const a = 1;\n61 export const b = 2;")).toBe(true);
  expect(holds(whole, "rm -r build\nrm -r dist")).toBe(false);
  expect(holds(whole, "")).toBe(false);
});
