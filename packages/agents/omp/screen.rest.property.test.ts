import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";

const unsaid = (terminal: string): string | null => agentOf("omp")!.unsaid?.(terminal) ?? null, recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8")).split("\n").map((row) => row.trimEnd()).join("\n").trimEnd();
/** Words in rows of so many columns. */
const rows = (words: string, columns: number): string[] => words.split(" ").reduce<string[]>((all, word) => all.length > 0 && Bun.stringWidth(`${all.at(-1)} ${word}`) <= columns ? all.with(-1, `${all.at(-1)} ${word}`) : [...all, word], []);

/** What stands in its line, a row each. `hint`: how its colour for hints is told a terminal. `docked`: the right end of the status stands on the rule over the line. */
interface Line { rows: readonly string[]; columns: number; hint?: string; docked?: boolean }
const status = ({ hint, docked }: Line): string => ` ${hint === undefined ? "π" : `${hint}π\x1b[0m`} · ⬢ stub · 📁 ~/proj${docked ? "" : " · ◫ 5.8%/131K"}`, rule = ({ columns }: Line): string => "─".repeat(columns);
const top = (line: Line): string => line.docked ? `${"─".repeat(line.columns - 18)} ◫ 5.8%/131K ⟲ ─` : rule(line), gutter = ({ rows: [first = "", ...more] }: Line, sign: string): string[] => [`${sign} ${first}`, ...more.map((row) => `${" ".repeat(sign.length + 1)}${row}`)];
const band = ({ columns, hint }: Line, before: string, after: string): string => `${before}${hint === undefined ? "π" : `${hint}π\x1b[0m`} > ⬢ stub > 📁 ~/proj ▶──10%`.padEnd(columns - 1, "─") + after;
/** The shapes of its line, by its setting `composer.shape`, as omp 18.13.2 and 19.4.5 draw them. */
const SHAPES: Readonly<Record<string, (line: Line) => string[]>> = {
  band: (line) => [band(line, " ", "─"), ...gutter(line, "╰─")],
  box: (line) => [band(line, "╭── ", "╮"), ...line.rows.slice(0, -1).map((row) => `│  ${row}${" ".repeat(line.columns)}│`), `╰─ ${line.rows.at(-1) ?? ""}${" ".repeat(line.columns)}─╯`],
  claude: (line) => [top(line), ...gutter(line, "❯"), rule(line), status(line)],
  pi: (line) => [rule(line), ...(line.rows.length > 0 ? line.rows : [""]).map((row) => ` ${row}`), rule(line), status({ ...line, docked: false })],
  borderless: (line) => [...gutter(line, "❯"), status({ ...line, docked: false })],
  rule: (line) => [top(line), ...gutter(line, "❯"), "", status(line)],
  field: (line) => [...(line.rows.length > 0 ? line.rows : [""]).map((row) => `▐ ${row}${" ".repeat(line.columns)}▌`), "", status({ ...line, docked: false })],
  rail: (line) => [...(line.rows.length > 0 ? line.rows : [""]).map((row) => `▎ ${row}`), "", status({ ...line, docked: false })],
};
const shape = fc.constantFrom(...Object.keys(SHAPES));

/** What an omp says under its head as it starts, and its line. */
interface Fresh { columns: number; version: string; tip: string | null; scope: string | null; news: string | null; newer: string | null; began: string | null; shape: string; draft: string[]; docked: boolean }
/** Its screen as omp draws it, with `said` under all that, before its line: right over that where it `isClose`, as a dialog is. */
function screen({ columns, version, tip, scope, news, newer, began, shape, draft, docked }: Fresh, said: readonly string[] = [], isClose = false): string {
  const indent = (row: string, by = 0): string => " ".repeat(Math.max(0, Math.floor((columns - 31) / 2) + by)) + row, rule = "─".repeat(columns);
  const logo = ["████████████", "   ██  ██       ▄▀▀▄ █▀▄▀▄ █▀▀▄", "   ██  ██       ▀▄▄▀ █ █ █ █▄▄▀", "   ▒▒  ██                  █", `       ██       v${version}`].map((row) => indent(row));
  const hint = [...tip === null ? [] : rows(`Tip: ${tip}`, Math.min(71, columns - 2))], wide = Math.max(0, ...hint.map((row) => Bun.stringWidth(row)));
  const parts = [
    hint.map((row) => " ".repeat(Math.max(1, Math.floor((columns - wide) / 2))) + row), scope === null ? [] : rows(`Model scope: ${scope}`, columns - 2).map((row) => ` ${row}`),
    news === null ? [] : [rule, " What's New", "", ` ${news}`, "", rule], newer === null ? [] : [rule, " Update Available", ...rows(`New version ${newer} is available. Run: omp update`, columns - 2).map((row) => ` ${row}`), rule],
    began === null ? [] : [` ${began} New session started`], said,
  ].filter((part) => part.length > 0);
  return ["", ...logo, "", ...parts.flatMap((part) => [...part, ...part === said && isClose ? [] : [""]]), ...SHAPES[shape]!({ rows: draft, columns, docked })].map((row) => row.trimEnd()).join("\n");
}

const word = fc.constantFrom("say", "drive", "the", "cart", "`/login`", "again", "—", "부엌", "10%", "v2.0.1"), words = fc.array(word, { minLength: 1, maxLength: 24 }).map((all) => all.join(" ")), or = <Value>(value: fc.Arbitrary<Value>): fc.Arbitrary<Value | null> => fc.option(value);
const number = fc.tuple(fc.integer({ min: 17, max: 20 }), fc.nat(20), fc.nat(9)).map((parts) => parts.join("."));
const draft = fc.array(fc.oneof({ arbitrary: words.map((all) => all.slice(0, 30).trim()), weight: 4 }, fc.constantFrom("", "❯ npm test", "50%/day")), { maxLength: 4 });
const fresh: fc.Arbitrary<Fresh> = fc.record({ columns: fc.integer({ min: 46, max: 180 }), version: number, tip: or(words), scope: or(words), news: or(words), newer: or(number), began: or(fc.constantFrom("✔", "[ok]", "\uf00c")), shape, draft, docked: fc.boolean() });
/** What comes on the screen with the first thing that somebody does there: their words, what it runs, that it works, the name it gives the conversation at the right, and what a later omp may say between two rules. */
const done = fc.oneof(words.map((all) => [` ${all}`]), words.map((all) => ["╭─── step 1 ───╮", `│   ${all}`, "╰─── read · ⏱ 6ms/5m ───╯"]), words.map((all) => ["─".repeat(46), ` ${all}`, "─".repeat(46)]), fc.constant([" ⡿ Working… (⎋ to interrupt)"]), fc.constant([" Error: No API key found"]), fc.constant([`${" ".repeat(40)}Shop work`]));

const DRAWN: Fresh = { columns: 119, version: "18.14.0", tip: "Use /tan to fork the current conversation into a background agent", scope: null, news: null, newer: "19.9.0", began: null, shape: "band", draft: [], docked: false };
test("an omp is new for as long as nothing stands between its own words and its line, in every width, with every tip, in each shape of its line and whatever is written there, and only from its last head on (#618, #7955)", () => {
  // the screens below are drawn as omp draws them: the whole of one, and its line in each shape, from under a dialog of a real one
  expect(screen(DRAWN).split("\n").map((row) => row.replace(/─.*/, "─")).join("\n")).toBe(`\n${recorded("18.14.0-start.ansi").split("\n").map((row) => row.replace(/⇧⇥ to change thinking effort$/, "").replace(/─.*/, "─").trimEnd()).join("\n")}`);
  const bones = (rows: readonly string[]): string[] => rows.map((row) => /\d%/.test(row) ? `status after ${row.search(/[^╭─ ]/) > 0 ? row.slice(0, 1) : ""}` : row.replace(/─+/g, "─").replace(/ {2,}/g, " ").trimEnd());
  for (const [name, draws] of Object.entries(SHAPES)) {
    const real = readFileSync(new URL(`../../../apps/host/fixtures/omp-approval-18.13.2-${name === "band" ? "unicode-wide" : `shape-${name}`}.txt`, import.meta.url), "utf8").trimEnd().split("\n").map((row) => row.trimEnd());
    expect([name, bones(draws({ rows: [""], columns: 119 }).map((row) => row.trimEnd()))]).toEqual([name, bones(real.slice(real.findLastIndex((row) => /^╰─+╯$/.test(row)) + 1))]);
  }
  fc.assert(fc.property(fresh, fc.option(done), fc.option(fc.tuple(fresh, done)), fc.boolean(), (now, does, before, isClose) => {
    // another omp may have run there before
    const above = before ? `${screen(...before)}\n$ omp` : "$ omp", own = screen(now, does ?? [], isClose);
    expect(agentOf("omp")!.input!(`${above}\n${own}`)).toBe(now.draft.some((row) => row.trim()) ? "draft" : "empty");
    expect(unsaid(`${above}\n${own}`)).toBe(does ? null : own.slice(own.indexOf(`       ██       v`) - Math.max(0, Math.floor((now.columns - 31) / 2))));
  }), { examples: [
    [DRAWN, null, null, false], [DRAWN, [" please do 60 steps"], null, false], [{ ...DRAWN, began: "✔" }, null, [DRAWN, [" please do 60 steps"]], false], [{ ...DRAWN, shape: "pi", draft: ["fix the cart"] }, null, null, false],
    ...Object.keys(SHAPES).flatMap((shape): [Fresh, string[] | null, null, boolean][] => [[{ ...DRAWN, shape, draft: ["fix the cart", "", "then the shop"], docked: true }, null, null, false], [{ ...DRAWN, shape, draft: ["fix the cart"] }, [" please do 60 steps"], null, true]]),
  ] });
  for (const name of ["18.14.0-start.ansi", "19.4.5-start.ansi", "18.14.0-draft.ansi"]) expect([name, unsaid(recorded(name)) !== null]).toEqual([name, true]);
  for (const name of ["19.4.5-commands-drawn.txt", "19.4.5-proposal.ansi", "19.4.5-queued.ansi", "18.8.7-context.ansi"]) expect([name, unsaid(recorded(name))]).toEqual([name, null]);
});

const color = fc.oneof(fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255)).map((rgb) => `38;2;${rgb.join(";")}`), fc.integer({ min: 16, max: 255 }).map((n) => `38;5;${n}`));
const suggestion = (screen: string): string | null => agentOf("omp")!.suggestion?.(screen) ?? null;

test("what omp proposes to say next is told whole, and nothing that somebody typed, in each shape of its line and by any theme (#3697, #3714)", () => {
  const told = words.map((all) => all.slice(0, 40).trim()).filter((all) => /[\p{L}\p{N}]/u.test(all));
  // the one that was recorded
  const real = readFileSync(new URL("recordings/19.4.5-proposal.ansi", import.meta.url), "utf8");
  expect([suggestion(real), suggestion(real.replace("╰─ Understood:", "╰─ Understood…")), suggestion(real.replace("╰─ Understood:", "╰─ Queueing ➤"))]).toEqual(["Understood:", null, null]);
  fc.assert(fc.property(shape, told, color, color, fc.integer({ min: 46, max: 160 }), fc.constantFrom("proposed", "typed", "named", "begun", "more", "cut", "hint", "empty"), fc.constantFrom("", "▏", "\x1b[7m \x1b[0m"), fc.boolean(), (shape, text, faint, other, columns, how, cursor, docked) => {
    fc.pre(faint !== other);
    const hint = `\x1b[${faint}m`, own = `\x1b[${other}m`, line = {
      // omp may draw its cursor itself
      proposed: [`${cursor}${hint}${text}\x1b[0m`], typed: [`${own}${text}\x1b[0m`], begun: [`${own}${text}\x1b[0m${hint}el\x1b[0m`], more: [`${hint}${text}\x1b[0m`, `${own}${text}\x1b[0m`], cut: [`${cursor}${hint}${text}…\x1b[0m`], empty: [cursor],
      // a model that somebody names is bold, and may have the colour of a hint
      named: [`${hint}\x1b[1m◆ ${text}\x1b[0m`], hint: [`${" ".repeat(20)}${own}⇧⇥\x1b[0m ${hint}\x1b[3mto change thinking effort\x1b[0m`],
    }[how];
    expect(suggestion([" Done: the tests pass.", "", ...SHAPES[shape]!({ rows: line, columns, hint, docked })].join("\n"))).toBe(how === "proposed" ? text : null);
  }), { examples: [["band", "open the PR", "38;2;141;148;163", "38;2;229;229;231", 119, "proposed", "", false], ["claude", "open the PR", "38;5;242", "38;5;254", 119, "typed", "", false], ["pi", "| continue", "38;2;95;102;115", "38;2;229;229;231", 119, "proposed", "", false]] });
});
