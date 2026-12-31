import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";
import { recordings } from "../recordings.ts";
import { UNREADABLE, upTo } from "../screen.ts";
import { wrapped } from "../shown.fixture.ts";

const claude = agentOf("claude")!;

/** A question of Claude's own as 2.1.340 and later draw it: `at` is the row of the pointer, where the one for own words follows the answers, and where several may be chosen the one that hands them in. */
interface Stands { asks: string; answers: { label: string; detail: string }[]; many: boolean; ticks: boolean[]; at: number; pane: number }
function drawn({ asks, answers, many, ticks, at, pane }: Stands): string {
  const text = wrapped(asks, pane - 6), inset = many ? 11 : 7, sign = (row: number): string => row === at ? "❯" : " ";
  return [
    "❯ 1. Build it, and ask me", "", "● I need to know something.", "", "─".repeat(pane), "  Ask · Database", "", ...text.map((row) => text.length > 1 ? `  │ ${row}`.trimEnd() : `  ${row}`),
    ...[...answers, { label: "Type something else", detail: "" }].flatMap(({ label, detail }, row) => [
      `  ${sign(row)} ${row + 1}. ${many ? `[${row < answers.length && ticks[row] ? "✔" : " "}] ` : ""}${label}`, ...detail.split("\n").filter(Boolean).flatMap((line) => wrapped(line, pane - 2 - inset)).map((line) => " ".repeat(inset) + line),
    ]),
    ...many ? [`  ${sign(answers.length + 1)}    Submit`] : [], "", `  ${many ? "space to toggle" : "enter to select"} · esc to cancel`,
  ].join("\n");
}
const word = fc.string({ unit: fc.constantFrom("a", "e", "R", "7", "한", ".", "-"), minLength: 1, maxLength: 9 }), words = fc.array(word, { minLength: 1, maxLength: 9 }).map((all) => all.join(" "));
/** Steps, or a line that has a number where it begins. */
const line = fc.oneof({ weight: 2, arbitrary: words }, { weight: 3, arbitrary: fc.tuple(fc.integer({ min: 1, max: 5 }), fc.constantFrom("", "[ ] ", "[✔] "), words).map(([number, box, words]) => `${number}. ${box}${words}`) });
const answer = fc.record({ label: words.map((words) => upTo(`Use ${words}`, 24)), detail: fc.array(line, { maxLength: 4 }).map((lines) => lines.join("\n")) });

test("Claude's question has all of its answers, and each takes its own row, whatever numbers stand in their descriptions (#517)", () => {
  const stands = fc.record({ asks: line, answers: fc.array(answer, { minLength: 2, maxLength: 4 }), many: fc.boolean(), ticks: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), at: fc.nat({ max: 5 }), pane: fc.integer({ min: 40, max: 150 }) })
    .map((now) => ({ ...now, at: now.at % (now.answers.length + (now.many ? 2 : 1)) }));
  fc.assert(fc.property(stands, fc.nat({ max: 3 }), (first, nth) => {
    const { asks, answers, many } = first, asked = claude.question!(drawn(first)) || null, id = nth % answers.length, bare = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, "");
    expect(asked?.options.map(({ label, detail }) => [label, bare(detail)])).toEqual(answers.map(({ label, detail }) => [label, bare(detail)]));
    expect([bare(asked!.text), asked!.many, asked!.write]).toEqual([bare(asks), many, true]);
    let now = { ...first, ticks: [...first.ticks] };
    for (let presses = 0; presses < 20; presses++) {
      const press = claude.press!(drawn(now), { options: [String(id + 1)], text: null });
      expect(press).toMatchObject({ key: expect.any(String) });
      const { key, last } = press as { key: string; last?: true };
      if (key === "space") now.ticks[now.at] = !now.ticks[now.at];
      else if (key === "up" || key === "down") now = { ...now, at: now.at + (key === "up" ? -1 : 1) };
      else {
        expect([key, last, now.at, many && now.ticks.slice(0, answers.length)]).toEqual(["enter", true, many ? answers.length + 1 : id, many && answers.map((_, row) => row === id)]);
        return;
      }
    }
    throw new Error("It never handed the answer in");
  }), { examples: [
    [{ asks: "Which database should the cart use?", answers: [{ label: "SQLite (Recommended)", detail: "Runs these steps:\n1. Install it\n2. Fill it" }, { label: "Postgres", detail: "Needs a server, scales further" }], many: false, ticks: [], at: 0, pane: 46 }, 0],
    [{ asks: "Which database should the cart use?", answers: [{ label: "SQLite (Recommended)", detail: "One file, nothing to run\n3. Fill it" }, { label: "Postgres", detail: "Needs a server" }, { label: "Redis", detail: "" }], many: false, ticks: [], at: 1, pane: 46 }, 2],
  ] });
});

/**
 * Over the last row of a view stands that the question is out of sight. The view has quotes or a table alone, with a line in the same column of each row, whichever that is, or a dialog that is only quoted, under a rule of its own.
 * A table of tests has the sign that closes a panel in its last cell.
 */
const scrolled = fc.tuple(fc.constantFrom("quote", "table", "tests", "dialog"), fc.array(words, { minLength: 2, maxLength: 12 }), fc.integer({ min: 60, max: 170 }), fc.nat({ max: 120 }), fc.nat({ max: 8 })).map(([kind, said, pane, column, blanks]) => {
  const sign = "Waiting for your answer · fn+↓ to scroll", from = Math.floor((pane - sign.length) / 2);
  const rows = kind === "dialog" ? ["─".repeat(Math.max(8, from - column)), "  Ask · Database", "", `  ${said[0]}`, "  ❯ 1. SQLite", "    2. Postgres", "    3. Type something else", "", "  enter to select · esc to cancel", ""]
    : said.map((words, at) => {
      const cell = upTo(words, column), filled = `${cell}${" ".repeat(column - Bun.stringWidth(cell))}`;
      // its head stands over a rule that ends where the line is
      if (kind === "tests") return at === 1 && column >= 8 ? `${"─".repeat(column)}┼${"─".repeat(9)}` : `${filled}│${" ".repeat(blanks)}${at % 2 === 0 ? "✕" : "✔"}`;
      return kind === "quote" ? upTo(`${" ".repeat(column)}│ ${words}`, pane) : upTo(`  │ ${filled} │ ${words}`, pane - 3);
    });
  const last = upTo(rows.at(-1)!, from - 1);
  return [...rows.slice(0, -1), `${last}${" ".repeat(from - Bun.stringWidth(last))}${sign}`].join("\n");
});
test("a question of Claude's that is out of sight has one answer, which brings it back, whatever its view shows by then (#7093)", () => {
  const key = fc.constantFrom("fn+↓", "ctrl+end", "ctrl+End", "end", "pgdn"), sign = fc.tuple(key, fc.boolean()).map(([key, isShort]) => `Waiting for your answer ${isShort ? `(${key}) ↓` : `· ${key} to scroll`}`);
  // what stands there is any part of the conversation: lists, rules, and what looks like a dialog or its keys
  const row = fc.oneof(line, fc.constantFrom("", "  ❯ 1. Yes", "    2. No", "❯ go on", "─".repeat(60), "  enter to select · esc to cancel", "  Ask · Database", "● Done", "  waiting for your answer"));
  const under = fc.constantFrom("", "", `${"─".repeat(50)} my-session ─`, `${"─".repeat(50)} my-session ─ │ beside it`, "─".repeat(60));
  // it may stand over a rule too
  const begins = fc.constantFrom("  ", "  ", "─".repeat(24), "── ");
  fc.assert(fc.property(fc.array(row, { maxLength: 12 }), begins, words, sign, fc.constantFrom("", "   more of the row"), under, (rows, begins, before, sign, after, under) => {
    const screen = [...rows, `${begins}${before}          ${sign}${after}`, under, ""].join("\n");
    expect(claude.question!(screen)).toMatchObject({ away: true, about: null, options: [{ id: "1" }], many: false, write: false });
    expect(claude.press!(screen, { options: ["1"], text: null })).toMatchObject({ key: "ctrl+end", last: true });
    for (const other of [{ options: ["2"], text: null }, { options: [], text: "1" }, { options: ["1"], text: "yes" }]) expect(claude.press!(screen, other)).toBeNull();
    // the same words further up are only said
    expect(claude.question!(`${screen}\n${"─".repeat(60)}\n❯ \n${"─".repeat(60)}\n  ? for shortcuts\n`)).toBeNull();
  }), { examples: [[readFileSync(new URL("recordings/2.1.352-ask-scrolled-110.txt", import.meta.url), "utf8").split("\n").slice(0, -2), "  ", "75", "Waiting for your answer · fn+↓ to scroll", "", ""]] });
  fc.assert(fc.property(scrolled, (screen) => { expect(claude.question!(screen)).toMatchObject({ away: true }); }), { numRuns: 100, examples: [["  │ quoted output\n  │ more output       Waiting for your answer · fn+↓ to scroll"], ["  cart.test.ts  │ ✕\n  list.test.ts  │ ✔       Waiting for your answer · fn+↓ to scroll"]] });
});

const rowsOf = (screen: string): string[] => screen.split(/\r?\n/), plain = (row: string): string => Bun.stripANSI(row), width = (row: string): number => Bun.stringWidth(plain(row));
/** What goes across all of Claude's part of the screen. */
const ACROSS = /^(?:─|▔|╌){8,}/;
/** Every recorded screen of Claude's, but the one that has a panel already. */
const recorded = new Map(recordings().filter(({ agent, file }) => agent.id === "claude" && /\.(?:txt|ansi)$/.test(file) && !file.includes("diff-panel")).map(({ file }) => [basename(file), readFileSync(file, "utf8").trimEnd()]));
/** Under a dialog stands the lower rule of the line for messages where a session has a name. */
const named = (pane: number, name: string): string => `${"─".repeat(pane - Bun.stringWidth(name) - 3)} ${name} ─`;
/**
 * Claude's panel of changes, as high as the pane. Recorded are one with a line at its edge (2.1.303) and one with a blank there (2.1.319), and with both a `✕` ends one of its
 * first rows, which the line may do without. `more`: rows of the pane under Claude's last one. `room`: so much wider than its words its part is. `off`: a terminal draws a sign of
 * that row one column wider than it is measured, or narrower, and all behind it stands elsewhere. `paint`: its code has a colour that stands on the screen too, as that of what
 * somebody types.
 */
interface Panel { line: boolean; closes: number; wide: number; code: string[]; more: number; room: number; paint: number | null; off: { row: number; by: number } | null }
function beside(screen: string, { line, closes, wide, code, more, room, paint, off }: Panel): string {
  const colors = [...new Set(screen.split("\x1b[").flatMap((part) => /^(38;[\d;]+|3[0-7]|9[0-7])m/.exec(part)?.[1] ?? []))], color = paint === null || colors.length === 0 ? "" : `\x1b[${colors[paint % colors.length]}m`;
  const rows = [...rowsOf(screen), ...Array<string>(more).fill("")], own = Math.max(...rows.map(width)) + (rows.some((row) => ACROSS.test(plain(row))) ? 0 : room), first = line ? closes : closes % 3;
  return rows.map((row, at) => {
    const beside = at === first ? "✕".padStart(wide) : at === off?.row ? " 12 +let sum = 0;" : first < 3 && at < first ? "" : upTo(code[at % code.length]!, wide);
    return `${row}\x1b[0m${" ".repeat(Math.max(0, own - width(row) + (at === off?.row ? off.by : 0)))}${line ? "│" : " "}${color}${beside}\x1b[0m`;
  }).join("\n");
}
/** What stands in such a panel: code, what is about it, and what reads like a part of Claude's own. */
const like = ["❯ 1. Yes", "  2. No", " ❯ 3. Type something else", " Do you want to proceed?", "  Ask · Database", " Esc to cancel · Tab to amend", "  enter to select · esc to cancel", "↑ 5 more lines", " ↑ 5 more lines", "+3 more options", "  Planning: /home/me/plan.md", "Waiting for your answer · fn+↓ to scroll",
  "─".repeat(90), "▔".repeat(20), "╌".repeat(90), "──────────── my-session ─", " my-session ─", "▔▔▔▔ stop hook problem ▔", "123 +// ──── Tests ────", "│ one │ two │", "✕", "❯ ", "  2 shells still running", "2 tasks", "Continuing shortly", "Interrupted · What should Claude do instead?", "✻ Working… (9s · ↓ 3 tokens)", "1 file changed +2          source: Current ▾", "+5 files edited before this session (show)"];
const code = fc.oneof(fc.constant(""), fc.constantFrom(...like), line, fc.tuple(fc.nat({ max: 999 }), fc.string({ unit: fc.constantFrom("a", "x", "=", ">", "{", "}", " ", "\"", "│", "─", "❯", "…", "+", "-", "한", "🎉"), maxLength: 40 })).map(([number, text]) => ` ${number} +${text}`));
const panel: fc.Arbitrary<Panel> = fc.record({ line: fc.boolean(), closes: fc.nat({ max: 3 }), wide: fc.integer({ min: 20, max: 100 }), code: fc.array(code, { minLength: 1, maxLength: 12 }), more: fc.nat({ max: 3 }), room: fc.nat({ max: 3 }), paint: fc.option(fc.nat({ max: 30 })), off: fc.constant(null) });
const changes = ["1 file changed +2 -1", "src/cart.ts", "  12 + const total = 0;", "❯ 1. Yes"];

test("a question of Claude's beside its panel of changes is the same as without that, with the same keys, or the terminal's where nothing tells how wide its own part is, and never has a word of the panel in it (#1984)", () => {
  const session = fc.constantFrom(null, "shop", "my-session", "fix the cart"), asks = [...recorded.values()].filter((screen) => claude.input!(screen) === null);
  // its own words may have such a line too
  const parted = words.map((words) => `a ${words.replaceAll(" ", " │ ")}`), pane = fc.integer({ min: 40, max: 150 });
  const own = fc.record({ asks: parted, answers: fc.array(fc.record({ label: parted.map((words) => upTo(`Use ${words}`, 24)), detail: parted }), { minLength: 2, maxLength: 4 }), many: fc.boolean(), ticks: fc.constant<boolean[]>([]), at: fc.nat({ max: 2 }), pane }).map(drawn);
  // of an approval that is higher than the pane the rule is out of sight
  const higher = fc.tuple(words, pane, fc.constantFrom("", " │ echo ✕", " │ ls -la")).map(([words, pane, command]) => [command, "", " Do you want to proceed?", " ❯ 1. Yes", ...wrapped(`Yes, and ${words}`, pane - 7).map((row, at) => `   ${at === 0 ? "2. " : "   "}${row}`), "   3. No", " ↑ 15 more lines", " tab to amend · esc to cancel"].join("\n"));
  // the rule of a view may have a hint in it
  const hinted = fc.constantFrom(...asks.filter((screen) => /^▔{100,}$/m.test(plain(screen)))).map((screen) => screen.replace(/▔{100,}/, (rule) => `${rule.slice(0, 80)} ${"stop hook problem · ctrl+o to see".padStart(rule.length - 83, "x")} ▔`));
  const dialog = fc.tuple(fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...asks) }, { weight: 2, arbitrary: own }, higher, hinted, scrolled), session).map(([screen, name]) => {
    const rows = rowsOf(screen).map(plain), pane = Math.max(...rows.map((row) => Bun.stringWidth(row)));
    return name === null || pane < 40 || / ─$/.test(rows.at(-1)!) ? screen : `${screen}\n${named(pane, name)}`;
  });
  // what a program has written there before Claude was started
  const above = fc.array(fc.constantFrom("", "────────│ a", "─────────────┐", "a │ b", "cart.test.ts │ ✕", "not ok  ✕", "▔▔▔▔▔▔▔▔▔▔"), { maxLength: 3 });
  const AWAY = /Waiting for your answer/, off = fc.option(fc.record({ row: fc.nat({ max: 40 }), by: fc.constantFrom(-1, 1) }), { freq: 3 });
  fc.assert(fc.property(dialog, above, panel, off, (dialog, above, panel, off) => {
    const asked = claude.question!(dialog) || null, isHigher = /^ {0,2}↑ \d/m.test(plain(dialog)), alone = isHigher || asked?.away ? dialog : [...above, dialog].join("\n"), rows = rowsOf(alone).map(plain), opens = rows.findLastIndex((row) => /^(?:─{8,}$|▔{8,})/.test(row));
    if (opens >= 0) expect(claude.question!(alone) || null).toEqual(asked);
    // such a command says nothing of a panel
    if (/^ │ echo ✕\n/.test(alone)) expect(claude.question!(alone.replace(" ✕", " x"))).toEqual({ ...asked!, about: asked!.about!.replace(" ✕", " x") });
    // that a question is out of sight stands on the last row of the pane
    const screen = beside(alone, { ...panel, off, more: asked?.away ? 0 : panel.more }), now = claude.question!(screen) || null;
    const isTold = asked?.away || (isHigher ? rows.some((row) => /^╌{8,}/.test(row)) || (panel.line && panel.closes < 3) : opens >= 0);
    // without a line the last row of the panel may say that a question is out of sight as well as Claude's own, or the one over the name of a session
    if (now?.away && !panel.line && rowsOf(screen).map(plain).filter((row) => row.trim()).slice(-2).some((row) => AWAY.test(row))) return;
    // where nothing tells whose words those are, they may be that too. What is off over the dialog is none of it
    if ((!isTold || (off && (isHigher || off.row >= opens))) && (!now || now.away || JSON.stringify(now) === JSON.stringify(UNREADABLE))) return;
    expect(now).toEqual(asked);
    for (const { id } of now?.options ?? []) expect([id, claude.press!(screen, { options: [id], text: null })]).toEqual([id, claude.press!(alone, { options: [id], text: null })]);
  }), { numRuns: 250, examples: [...["2.1.340-ask-one-50.ansi", "2.1.340-ask-multi-120.ansi", "2.1.357-ask-in-plan-45.ansi", "2.1.357-ask-in-plan-88.ansi", "2.1.354-approve-write-tall.ansi", "2.1.357-approve-ends-low.ansi", "2.1.352-ask-scrolled-110.txt"].flatMap((name): [string, string[], Panel, Panel["off"]][] => [true, false].map((line) =>
    [recorded.get(name)!, ["────────│ a"], { line, closes: Number(!line), wide: 70, code: changes, more: 1, room: 0, paint: null, off: null }, null])),
    // a name in the only rule in sight, and a blank where that seems to end
    [[" Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and always allow access to /home/me/shop in this session", "   3. No", " ↑ 15 more lines", " tab to amend · esc to cancel", named(67, "my-session")].join("\n"), [], { line: false, closes: 0, wide: 70, code: [""], more: 0, room: 0, paint: null, off: null }, null],
    // nothing tells how wide this one is, and code stands beside one of its answers
    [recorded.get("2.1.357-approve-ends-low.ansi")!, [], { line: false, closes: 0, wide: 70, code: [...Array<string>(8).fill(""), "src/cart.ts", ...Array<string>(4).fill("")], more: 0, room: 0, paint: null, off: null }, null],
    // the words of one that is out of sight stand behind the divider of a table, and in the panel
    [`cart.tes│ ✕\n${"─".repeat(8)}┼───\nlist.tes│ Waiting for your answer · fn+↓ to scroll`, [], { line: false, closes: 0, wide: 70, code: [""], more: 0, room: 0, paint: null, off: null }, null],
    ["  │ one             │ two\n  │ three           │ Waiting for your answer · fn+↓ to scroll", [], { line: false, closes: 0, wide: 70, code: [""], more: 0, room: 0, paint: null, off: null }, null],
    ...[null, { row: 0, by: -1 }].map((off): [string, string[], Panel, Panel["off"]] => [recorded.get("2.1.356-model.txt")!, [], { line: true, closes: 0, wide: 70, code: ["Waiting for your answer · fn+↓ to scroll"], more: 0, room: 0, paint: null, off: null }, off]),
    // a command that ends in the sign, in a dialog higher than its pane, and no panel's
    [" │ echo ✕\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n ↑ 15 more lines\n tab to amend · esc to cancel", [], { line: true, closes: 0, wide: 70, code: ["src/cart.ts"], more: 0, room: 0, paint: null, off: null }, null] satisfies [string, string[], Panel, Panel["off"]]] });
});

test("the words that a question of Claude's is out of sight say so on the last row of its view alone, also where the rows under them are blank beside its panel of changes (#8953)", () => {
  // the view may have no rule, and then its `✕` alone says that it is a panel. Where nothing stands at its edge, only its code shows that a row is there
  const shows = panel.map((panel) => ({ ...panel, closes: panel.closes % 3, more: 0, code: panel.line ? panel.code : [...panel.code.filter((row) => row.trim() && !row.includes("Waiting")), "src/cart.ts"] }));
  fc.assert(fc.property(scrolled, fc.nat({ max: 6 }), fc.constantFrom(null, "shop", "my-session"), shows, (view, blanks, name, panel) => {
    const screen = [view, ...Array<string>(blanks).fill(""), ...name === null ? [] : [named(Math.max(...rowsOf(view).map(width)), name)]].join("\n");
    expect([blanks, (claude.question!(beside(screen, panel)) || null)?.away ?? false]).toEqual([blanks, blanks === 0]);
  }), { examples: [null, "my-session"].map((name): [string, number, string | null, Panel] => ["quoted status:\nWaiting for your answer · fn+↓ to scroll", 2, name, { line: true, closes: 0, wide: 21, code: [" panel content"], more: 0, room: 20, paint: null, off: null }]) });
});

test("what somebody has written in Claude's line, what stands under that, how long it has worked, how often it was stopped, and whether anybody has said anything yet is the same beside its panel of changes (#1984)", () => {
  const texts = (screen: string): (string | null)[] => [claude.written!(screen), claude.typed!(screen), claude.unsaid!(screen), claude.steady!(screen)].map((text) => text === null ? null : plain(text).replace(/\s+$/gm, "").trimEnd());
  const reads = (screen: string): unknown[] => [claude.input!(screen), claude.suggestion!(screen), claude.background!.shown!(screen), claude.staysPut!(screen), claude.readsNow!(screen, ["Bash"]), claude.turn!(screen), ...texts(screen)];
  // in a theme of one's own what somebody types may have a colour. Over it may lie a list of files, in the grey of Claude's own words, or words that read like one
  const grey = "38;2;168;168;168", white = "38;2;255;255;255", typed = (words: string, over: string, color: string): string =>
    ["❯ Look", "", `\x1b[${color}m${over}\x1b[0m`, "─".repeat(90), `❯ \x1b[${white}m${words}\x1b[0m`, "─".repeat(90), `\x1b[${grey}m  ⏵⏵ accept edits on (shift+tab to cycle)\x1b[0m`].join("\n");
  const more: [string, string][] = [["a draft", typed("run the tests", "● Done", white)], ["a list of files", typed("@", "    + README.md", grey)], ["no list", typed("@", "    + README.md", white)]];
  expect(more.map(([, screen]) => [claude.input!(screen), claude.turn!(screen)?.open])).toEqual([["draft", false], ["draft", true], ["draft", false]]);
  const all = new Map([...[...recorded].filter(([, screen]) => claude.input!(screen) !== null), ...more]);
  fc.assert(fc.property(fc.constantFrom(...all.keys()), fc.boolean(), panel, (name, isNamed, panel) => {
    // the rule under it may have the name of the session in it
    const rows = rowsOf(all.get(name)!), at = rows.findLastIndex((row) => /^─{20,}$/.test(plain(row))), alone = (isNamed ? rows.with(at, named(width(rows[at]!), "my-session")) : rows).join("\n");
    expect([name, ...reads(beside(alone, panel))]).toEqual([name, ...reads(alone)]);
  }), { numRuns: 100, examples: [["2.1.354-input-draft.ansi", false, { line: false, closes: 0, wide: 90, code: ["─".repeat(90)], more: 0, room: 0, paint: null, off: null }], ["2.1.354-input-draft.ansi", true, { line: true, closes: 0, wide: 90, code: [""], more: 0, room: 0, paint: null, off: null }],
    ["2.1.354-input-draft.ansi", false, { line: false, closes: 0, wide: 90, code: ["2 tasks"], more: 2, room: 0, paint: null, off: null }],
    ["a draft", false, { line: true, closes: 0, wide: 90, code: ["src/cart.ts"], more: 0, room: 0, paint: 0, off: null }]] });
});
