import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { leftOf } from "../../wire/context.ts";
import type { Runs } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";

const unsaid = (terminal: string): string | null => agentOf("omp")!.unsaid?.(terminal) ?? null, recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8")).split("\n").map((row) => row.trimEnd()).join("\n").trimEnd();
/** Words in rows of so many columns. */
const rows = (words: string, columns: number): string[] => words.split(" ").reduce<string[]>((all, word) => all.length > 0 && Bun.stringWidth(`${all.at(-1)} ${word}`) <= columns ? all.with(-1, `${all.at(-1)} ${word}`) : [...all, word], []);

/**
 * What stands in its line, a row each. `hint`: how its colour for hints is told a terminal. `docked`: how full the conversation is stands at the right, behind its `name`,
 * as in all presets of the status but the usual one; claude and rule have that side on the rule over the line. `full`: how full that is. `whose`: a helper that somebody looks at. `waits`: for how long a form of omp 19 has waited, behind the name of a profile.
 */
interface Line { rows: readonly string[]; columns: number; hint?: string; docked?: boolean; full?: Full; whose?: string; name?: string; waits?: string }
/** Of a window of so many tokens; no percent is known of a conversation yet that omp has just opened. */
interface Full { percent: number | null; window: number; compacted?: number }
const FULL: Full = { percent: 5.8, window: 131_072 };
const trimmed = (number: number): string => number.toFixed(1).replace(/\.0$/, ""), short = (tokens: number): string => tokens < 1_000 ? `${tokens}` : tokens < 10_000 ? `${trimmed(tokens / 1_000)}K` : tokens < 1_000_000 ? `${Math.round(tokens / 1_000)}K` : `${tokens < 10_000_000 ? trimmed(tokens / 1_000_000) : Math.round(tokens / 1_000_000)}M`;
const chip = ({ full: { percent, window } = FULL }: Line): string => `◫ ${window === 0 ? "1.5K/?" : percent === null ? short(window) : `${percent.toFixed(1)}%/${short(window)}`} ⟲`;
/** The right side of its status in so many columns: the name gets shorter there, and then what stands last goes. */
function side(line: Line, sign: string, columns: number): string {
  const { name, docked } = line, parts = [...name === undefined ? [] : [name], ...docked ? [chip(line)] : []], over = (): number => Bun.stringWidth(parts.join(sign)) - columns;
  if (name !== undefined && over() > 0) { const room = Math.max(8, Bun.stringWidth(name) - over()); while (Bun.stringWidth(parts[0]!) >= room) parts[0] = parts[0]!.slice(0, -1); parts[0] += "…"; }
  while (parts.length > 0 && over() > 0) parts.pop();
  return parts.join(sign);
}
/** Its gauge in so many cells, as `gauge` in omp's `ui/styles/status/top.ts` draws it, with the marks of where it will be shortened. Without the room it has no numbers. */
function gauge({ percent, window, compacted }: Full, width: number): string {
  const over = percent !== null && percent > 100, used = percent === null ? "" : `${percent > 0 && percent < 1 ? percent.toFixed(1) : Math.round(percent)}%`, size = `${short(window)}${compacted ? ` ×${compacted}` : ""}`;
  if (window === 0 || width < (used ? used.length + 2 : 0) + size.length + 2) return "─".repeat(width);
  const end = width - size.length - (over ? used.length + 1 : 1), cell = (percent: number): number => Math.min(end - 1, Math.max(0, Math.round(percent / 100 * end))), cells = Array.from({ length: width }, () => "─");
  const marks = width < 8 ? [] : [[cell(74), "╎"], [cell(85), "┃"]] as const, last = end - used.length - 1, first = Math.min(last, Math.max(1, Math.min(end, Math.round(Math.min(100, percent ?? 0) / 100 * end))));
  for (const [at, sign] of marks) cells[at] = sign;
  cells.splice(end, size.length, ...size.split(""));
  const free = (at: number): boolean => at >= 1 && at <= last && !marks.some(([mark]) => mark >= at && mark < at + used.length);
  const at = over ? width - used.length : Array.from({ length: Math.max(0, last) + 1 }, (_, far) => [first - far, first + far]).flat().find(free);
  if (used && at !== undefined) cells.splice(at, used.length, ...used.split(""));
  return cells.join("");
}
const own = ({ hint, whose, waits }: Line): string => waits !== undefined ? `❓${waits}` : whose !== undefined ? `👻 ${whose}` : hint === undefined ? "π" : `${hint}π\x1b[0m`;
const left = (line: Line): string => ` ${own(line)} · ⬢ stub · 📁 ~/proj${line.docked ? "" : ` · ${chip(line)}`}`, rule = ({ columns }: Line): string => "─".repeat(columns);
const status = (line: Line): string => { const own = left(line), right = side(line, " · ", line.columns - Bun.stringWidth(own) - 4); return right ? `${own}${" ".repeat(line.columns - Bun.stringWidth(own + right) - 1)}${right}` : own; };
const top = (line: Line): string => { const right = side(line, " · ", line.columns - 8); return right ? `${"─".repeat(line.columns - Bun.stringWidth(right) - 4)} ${right} ─` : rule(line); }, gutter = ({ rows: [first = "", ...more] }: Line, sign: string): string[] => [`${sign} ${first}`, ...more.map((row) => `${" ".repeat(sign.length + 1)}${row}`)];
/** Where it is told in words here too, as of a window that nobody knows, there is but a rule for the gauge. */
const band = (line: Line, before: string, after: string): string => {
  const { docked, columns, full = FULL } = line, isBare = docked || full.window === 0, left = `${before}${own(line)} > ⬢ stub > 📁 ~/proj${isBare && !docked ? ` > ${chip(line)}` : ""} ▶`;
  const named = side(line, " < ", columns - Bun.stringWidth(left + after) - 4), right = `${named && `◀ ${named} `}${after}`;
  return left + gauge(isBare ? { ...full, window: 0 } : full, Math.max(1, columns - Bun.stringWidth(left + right))) + right;
};
/** The shapes of its line, by its setting `composer.shape`, as omp 18.13.2 and 19.4.5 draw them. */
const SHAPES: Readonly<Record<string, (line: Line) => string[]>> = {
  band: (line) => [band(line, " ", ""), ...gutter(line, "╰─")],
  box: (line) => [band(line, "╭── ", "──╮"), ...line.rows.slice(0, -1).map((row) => `│  ${row}${" ".repeat(line.columns)}│`), `╰─ ${line.rows.at(-1) ?? ""}${" ".repeat(line.columns)}─╯`],
  claude: (line) => [top(line), ...gutter(line, "❯"), rule(line), left(line)],
  pi: (line) => [rule(line), ...(line.rows.length > 0 ? line.rows : [""]).map((row) => ` ${row}`), rule(line), status(line)],
  borderless: (line) => [...gutter(line, "❯"), status(line)],
  rule: (line) => [top(line), ...gutter(line, "❯"), "", left(line)],
  field: (line) => [...(line.rows.length > 0 ? line.rows : [""]).map((row) => `▐ ${row}${" ".repeat(line.columns)}▌`), "", status(line)],
  rail: (line) => [...(line.rows.length > 0 ? line.rows : [""]).map((row) => `▎ ${row}`), "", status(line)],
};
const shape = fc.constantFrom(...Object.keys(SHAPES));
/** What it draws in place of these signs, by the setting `symbolPreset`: those of a Nerd Font, with a round end before a band, or plain ones for the frame of a box, the rules and all in the status, by which a later one parts that as well. The signs before a line are ever the same. */
const PLAIN = { "─": "-", "│": "|", "╭": "+", "╮": "+", "╰": "+", "╯": "+", "╎": ":", "┃": "|", "▶": ">", "◀": "<", "◫": "ctx:", "⟲": "[A]", "π": "pi", "⬢": "[M]", "📁": "[D]", "👻": "@", "❓": "?" };
const SIGNS: Readonly<Record<string, Readonly<Record<string, string>>>> = { usual: {}, nerd: { "╎": "\u{f055d}", "┃": "\u{f0068}", "▶": "\ue0b0", "◀": "\ue0b2", "◫": "\ue70f", "⟲": "\u{f0068}", "⬢": "\uec19", "📁": "\uf115", "👻": "\u{f02a0}", "π": "\u{f0d57}", "❓": "\uf059" }, plain: PLAIN, later: { ...PLAIN, "·": "-" } };
const signs = fc.constantFrom(...Object.keys(SIGNS));
const drawn = (shape: string, line: Line, signs = "usual"): string[] => SHAPES[shape]!(line).map((row, at) => (shape !== "band" ? row.replace(/./gu, (sign) => SIGNS[signs]![sign] ?? sign) : at > 0 ? row : `${signs === "nerd" ? "\ue0b6" : ""}${row.replace(/./gu, (sign) => SIGNS[signs]![sign] ?? sign)}`).trimEnd());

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
const draft = fc.array(fc.oneof({ arbitrary: words.map((all) => all.slice(0, 30).trim()), weight: 4 }, fc.constantFrom("", "❯ npm test", "50%/day")), { maxLength: 4 })
  // whether nothing but empty rows is a draft nobody has to say
  .filter((rows) => rows.length < 2 || rows.some((row) => row.trim()));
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
    expect(unsaid(`${above}\n${own}`)).toBe(does ? null : own.slice(own.indexOf(`       ██       v`) - Math.max(0, Math.floor((now.columns - 31) / 2))).trimEnd());
  }), { examples: [
    [DRAWN, null, null, false], [DRAWN, [" please do 60 steps"], null, false], [{ ...DRAWN, began: "✔" }, null, [DRAWN, [" please do 60 steps"]], false], [{ ...DRAWN, shape: "pi", draft: ["fix the cart"] }, null, null, false],
    ...Object.keys(SHAPES).flatMap((shape): [Fresh, string[] | null, null, boolean][] => [[{ ...DRAWN, shape, draft: ["fix the cart", "", "then the shop"], docked: true }, null, null, false], [{ ...DRAWN, shape, draft: ["fix the cart"] }, [" please do 60 steps"], null, true]]),
    // the first row of what is written there may be empty, or the last one
    ...Object.keys(SHAPES).flatMap((shape) => [["", "fix the cart"], ["fix the cart", ""]].map((draft): [Fresh, null, null, boolean] => [{ ...DRAWN, shape, draft }, null, null, false])),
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

const full: fc.Arbitrary<Full> = fc.record({
  percent: fc.option(fc.oneof(fc.double({ min: 0, max: 100, noNaN: true }), fc.constantFrom(0, 0.02, 0.96, 99.6, 100.4, 120)), { freq: 8 }),
  window: fc.constantFrom(0, 8_192, 128_000, 131_072, 200_000, 272_000, 1_000_000, 1_048_576, 2_000_000), compacted: fc.constantFrom(0, 0, 2, 12),
}, { requiredKeys: ["percent", "window"] });
/** What says the same of another conversation, or of nothing: in an answer, and in what somebody writes. */
const other = fc.constantFrom("The bar says ◫ 48.1%/1M ⟲", "π > ◒ stub ▶────48%──╎──┃──1M─", "is 10%-5 of 200K right?", "done");
/** Names of conversations that speak of the like. One that has such a word in full, with its sign and between two others, only its colour could tell from it. */
const name = fc.constantFrom("Shop work", "📁 DIR: List current directory", "Is 10%-5 of 200K right?", "장바구니 50%/1M", "Shop 5.8%/200K", "5.8%/200K in the shop", "5.8%/200K", "Is ◫ 5.8%/200K right?", "It was ◫ 5.8%/200K", "ctx: 5.8%/200K was it", "Compare -20%-35%", "Between -20-135%", "Price -20%+5", "From 128K─120% on");

test("how full an omp is, its chat says as its status does, in each shape of its line and every width, and nothing where that says nothing or is a helper's (#4794)", () => {
  // the gauge is drawn here as omp draws it
  for (const [name, percent, window, width] of [["18.14.0-draft.ansi", 5.6, 128_000, 10], ["19.4.5-approval-long.ansi", 0.02, 128_000, 12], ["19.1.0-form-note.txt", 5.6, 131_072, 29], ["19.4.5-queued.ansi", 20.6, 200_000, 152]] as const) expect([name, recorded(name).split("▶").at(-1)!.split("\n")[0]]).toEqual([name, gauge({ percent, window }, width)]);
  const model = { id: "stub/stub-large", name: "stub-large" }, runs = (screen: string, known: Runs | null): Runs => agentOf("omp")!.runs?.(screen, known) ?? known ?? {};
  fc.assert(fc.property(shape, full, fc.integer({ min: 46, max: 180 }), fc.boolean(), fc.option(name, { nil: undefined }), fc.array(other, { maxLength: 18 }), other, fc.constantFrom(undefined, undefined, undefined, "Kim"), fc.boolean(), signs, (shape, full, columns, docked, name, draft, above, whose, isWhole, signs) => {
    const line = { rows: draft, columns, docked, full, ...name !== undefined && { name }, ...whose !== undefined && { whose } }, known = isWhole ? { model, effort: "high" } : null;
    const { context = null, ...rest } = runs([` ${above}`, "", ...drawn(shape, line, signs)].join("\n"), known);
    expect<unknown>(rest).toEqual(known ?? {});
    // in a narrow pane, or beside a long name, there is no room for its numbers
    const isTold = whose === undefined && full.percent !== null && full.window > 0 && /\d%/.test(drawn(shape, { ...line, rows: [], ...name !== undefined && { name: name.replace(/./gu, (sign) => Bun.stringWidth(sign) > 1 ? "가" : "x") } }).join("\n"));
    const isSame = context !== null && Math.abs(leftOf(context) - Math.max(0, 100 - (full.percent ?? 0))) <= 1 && Math.abs(context.window / full.window - 1) < 0.05;
    expect([context, isSame]).toEqual([isTold ? context : null, isTold]);
  }), { examples: [
    ["band", FULL, 119, false, undefined, [], "done", undefined, true, "usual"], ["claude", FULL, 119, true, undefined, [], "done", undefined, true, "plain"], ["box", { percent: 120, window: 200_000, compacted: 2 }, 119, false, "Shop work", [], "done", undefined, false, "usual"],
    // a mark stands right before the size of its window
    ["band", { percent: 120, window: 200_000 }, 49, false, "Shop work", [], "done", undefined, false, "usual"],
    // there is room for the name alone, or for the numbers of the gauge no more
    ["pi", FULL, 50, true, "Shop 5.8%/200K", [], "done", undefined, false, "usual"], ["box", FULL, 60, false, "Compare -20%-35%", [], "done", undefined, false, "usual"], ["claude", { percent: null, window: 131_072 }, 119, true, "Is ◫ 5.8%/200K right?", [], "done", undefined, false, "usual"],
    // the name is cut right behind that
    ["box", { percent: null, window: 128_000 }, 51, false, "ctx: 5.8%/200K was it", [], "done", undefined, false, "usual"],
  ] });
  // what it does not say any more is not what it was
  expect(runs(SHAPES["band"]!({ rows: [], columns: 119, full: { ...FULL, percent: null } }).join("\n"), null)).toEqual({ context: null });
  // the real ones, in every shape
  const real = (name: string): unknown => runs(readFileSync(new URL(name, import.meta.url), "utf8"), null).context, of = (percent: number, window: number): object => ({ used: Math.round(percent * window / 100), window });
  for (const [name, percent] of [...["claude", "pi", "borderless", "rule", "field", "rail"].map((shape) => [shape, 5.8] as const), ...["box", "box-ascii", "box-narrow", "box-minimal", "band-minimal"].map((shape) => [shape, 6] as const), ["claude-ascii", 5.8] as const]) expect([name, real(`../../../apps/host/fixtures/omp-approval-18.13.2-shape-${name}.txt`)]).toEqual([name, of(percent, 131_000)]);
  expect(["18.14.0-start.ansi", "18.8.7-context.ansi", "19.4.5-queued.ansi", "19.4.5-commands-drawn.txt"].map((name) => real(`recordings/${name}`))).toEqual([of(8, 100_000), of(1, 1_000_000), of(21, 200_000), of(1, 100_000)]);
});

test("a message goes to an omp in each shape of its line, drawn with any signs and however full it is, also where nobody knows that, and none over what somebody has typed there, or while a form of it waits (#8914, #8951)", () => {
  // the plain ones are drawn as the real ones are, from under a dialog
  const under = (name: string): string[] => { const rows = readFileSync(new URL(`../../../apps/host/fixtures/omp-approval-18.13.2-shape-${name}.txt`, import.meta.url), "utf8").trimEnd().split("\n").map((row) => row.trimEnd()); return rows.slice(rows.findLastIndex((row, at) => at < rows.length - 1 && /^\+-{8,}\+$/.test(row)) + 1); };
  const bones = (rows: readonly string[]): string[] => rows.map((row) => row.replace(/\[[A-Z]\].*?(?= (?:>|ctx:)|$)/, "…").replace(/^( ?)pi [>·] /, "$1").replace(/-+/g, "-").replace(/ {2,}/g, " ").trimEnd());
  for (const [shape, line] of [["box", {}], ["claude", { docked: true }]] as const) expect([shape, bones(drawn(shape, { rows: [""], columns: 119, full: { percent: 6, window: 131_072 }, ...line }, "plain")).at(-1)]).toEqual([shape, bones(under(`${shape}-ascii`)).at(-1)]);
  const input = (rows: readonly string[]): unknown => agentOf("omp")!.input!([" Done: the tests pass.", "", ...rows].join("\n"));
  for (const name of ["box-ascii", "claude-ascii"]) expect([name, input(under(name))]).toEqual([name, "empty"]);
  fc.assert(fc.property(shape, fc.integer({ min: 46, max: 160 }), draft, fc.boolean(), fc.oneof(signs, fc.constant("bare")), full, fc.option(name, { nil: undefined }), (shape, columns, draft, docked, signs, full, name) => {
    // a theme may have no sign for how full it is, which then is known by the percent alone
    if (signs === "bare") fc.pre(full.percent !== null && full.window > 0);
    const line = { rows: draft, columns, docked, full, ...name !== undefined && { name } }, inSigns = (line: Line): string[] => signs === "bare" ? drawn(shape, line).map((row) => row.replace("◫ ", "")) : drawn(shape, line, signs), rows = inSigns(line);
    // without the room for it there, nothing in a status that is no part of a frame says whose it is
    fc.pre(/^b(?:and|ox)$/.test(shape) || SHAPES[shape]!(line).some((row) => row.includes(chip(line))));
    expect(input(rows)).toBe(draft.some((row) => row.trim()) ? "draft" : "empty");
    // what omp proposes to say there, in the faint colour of its sign, nobody has typed
    const hint = "\x1b[38;2;141;148;163m";
    expect(input(inSigns({ ...line, hint, rows: [`${hint}open the PR\x1b[0m`] }))).toBe("empty");
    // a box of omp's that asks nothing may stand right over it, and one that asked further up
    const box = (name: string): string[] => [`╭─ ${name} ───╮`, `│ ${"Fix the cart".padEnd(name.length + 4)} │`, `╰${"─".repeat(name.length + 6)}╯`].map((row) => row.replace(/./gu, (sign) => SIGNS[signs]?.[sign] ?? sign));
    expect(input([...box("Session so far"), ...rows])).toBe(input(rows));
    expect(input([...box("Allow tool: bash"), "", ...Array.from({ length: 9 }, () => " It ran."), "", ...rows])).toBe(input(rows));
    // one that is over what is in sight, or hidden, has the keys too
    for (const waits of [" 3s", "-work 12m", " 1h"]) expect([waits, input(inSigns({ ...line, waits }))]).toEqual([waits, null]);
  }), { examples: [
    ["box", 119, [], false, "plain", FULL, undefined], ["claude", 119, [], true, "plain", FULL, undefined], ["pi", 119, ["fix the cart"], false, "plain", FULL, undefined], ["field", 119, ["", "fix the cart"], false, "usual", FULL, undefined], ["rail", 119, ["", `${" ".repeat(10)}fix the cart`], false, "usual", FULL, undefined],
    ["claude", 119, [], false, "bare", FULL, undefined], ["claude", 119, [], true, "bare", FULL, undefined],
    // omp has just opened it, or its model says nothing of its window
    ...["usual", "nerd", "plain", "later"].flatMap((signs) => [{ percent: null, window: 131_072 }, { percent: null, window: 0 }].map((full): [string, number, string[], boolean, string, Full, undefined] => ["claude", 119, [], false, signs, full, undefined])),
  ] });
});
