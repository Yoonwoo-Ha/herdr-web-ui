import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { ONE_SIDED } from "./one-sided.ts";
import { words } from "./words/settings/en.ts";

const read = (file: string): Promise<string> => Bun.file(new URL(file, import.meta.url)).text(), [codex, others, brought] = await Promise.all(["./themes.css", "./palettes.css", "./own-theme.css"].map(read)) as [string, string, string];
type Names = ReadonlyMap<string, string>;
const namesIn = (rule: string): Names => new Map([...rule.matchAll(/--([\w-]+):\s*((?:[^;()]|\((?:[^()]|\([^()]*\))*\))+);/g)].map(([, name, value]) => [name!, value!.trim()]));
/** What stands in the braces behind `head`, in any of these files. */
const ruleOf = (head: string): Names => { const all = codex + others + brought, at = all.indexOf(`${head} {`); if (at < 0) throw new Error(`no rule for ${head}`); return namesIn(all.slice(all.indexOf("{", at) + 1, all.indexOf("}", at))); };

type Colour = readonly [number, number, number, number];
/** The colour of a name, with all that it is worked out of. One that needs itself has none, as in a browser. */
function colourOf(value: string, names: Names, asked: readonly string[] = []): Colour | null {
  if (value === "transparent") return [0, 0, 0, 0];
  const [hex] = /^#[0-9a-f]{3,8}$/i.exec(value) ?? [], short = hex && hex.length < 6 ? hex.replace(/[0-9a-f]/gi, "$&$&") : hex;
  if (short) return [1, 3, 5, 7].map((at) => parseInt(short.slice(at, at + 2) || "ff", 16) / 255) as unknown as Colour;
  const [, name, other] = /^var\(--([\w-]+)(?:, (.+))?\)$/s.exec(value) ?? [];
  if (name) return asked.includes(name) ? null : names.has(name) ? colourOf(names.get(name)!, names, [...asked, name]) : other ? colourOf(other, names, asked) : null;
  const [, first, share, second] = /^color-mix\(in srgb, (.+?) (\d+)%, (.+)\)$/s.exec(value) ?? [], a = first ? colourOf(first, names, asked) : null, b = second ? colourOf(second, names, asked) : null;
  if (!a || !b) return null;
  const part = Number(share) / 100, alpha = a[3] * part + b[3] * (1 - part);
  return [...[0, 1, 2].map((i) => alpha && (a[i]! * a[3] * part + b[i]! * b[3] * (1 - part)) / alpha), alpha] as unknown as Colour;
}
const over = (one: Colour, ground: Colour): Colour => [...[0, 1, 2].map((i) => one[i]! * one[3] + ground[i]! * (1 - one[3])), 1] as unknown as Colour;
const light = (colour: Colour): number => [.2126, .7152, .0722].reduce((sum, share, i) => { const part = colour[i]!; return sum + share * (part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4); }, .05);
const apart = (one: Colour, other: Colour): number => { const [a, b] = [light(one), light(other)]; return Math.max(a, b) / Math.min(a, b); };

const LINES = ["line", "line-strong", "hair", "hair-strong"], GROUNDS = ["bg", "chrome", "panel", "raised", "pop", "box", "input", "well", "frame", "hover", "tab", "row"];
/** How well a line is told from a ground, seen on the page; 0 where it has no colour. */
function seen(line: string, ground: string, names: Names): number {
  const of = (name: string): Colour | null => colourOf(`var(--${name})`, names), page = of("panel"), under = page && of(ground), own = of(line);
  return !under || !own ? 0 : apart(over(own, over(under, page)), over(under, page));
}
/** With what the page adds for who asks for more contrast. */
const withMore = (names: Names): Names => new Map([...names, ...ruleOf(":root:root:root")]);
const namesOf = (rules: readonly string[]): Names => new Map(rules.flatMap((rule) => [...ruleOf(rule)]));
/** Every theme that the settings offer, by the rules that make it, one over the other. */
const THEMES = Object.keys(words.themes).flatMap((name) => (ONE_SIDED[name] ? [ONE_SIDED[name]] : ["dark", "light"]).map((mode) =>
  [":root", ...mode === "light" ? [`[data-theme="light"]`] : [], ...name === "codex" ? [] : [`[data-theme="${mode}"][data-palette="${name.replace(/-(?:latte|day)$/, "")}"]`]]));

test("Who asks for more contrast sees every line on every ground, in every theme (#5416)", () => {
  const faint = THEMES.flatMap((rules) => { const names = withMore(namesOf(rules)); return LINES.flatMap((line) => GROUNDS.filter((ground) => seen(line, ground, names) < 3).map((ground) => `${rules.at(-1)}: ${line} on ${ground}`)); });
  expect(faint).toEqual([]);
});

test("In a theme that somebody brought along each line has a colour for them, and is seen no worse than without (#5416)", () => {
  const part = fc.integer({ min: 0, max: 40 }), hex = (parts: readonly number[]): string => `#${parts.map((one) => Math.round(one).toString(16).padStart(2, "0")).join("")}`;
  fc.assert(fc.property(fc.constantFrom("dark", "light"), fc.tuple(part, part, part), fc.integer({ min: 18, max: 40 }), fc.integer({ min: 60, max: 90 }), (mode, tint, edge, dim) => {
    // words are held to a contrast there, and a line that is drawn stands between them and the page
    const at = (share: number): string => hex(tint.map((one) => { const far = 255 - one / 4, value = one + (far - one) * share / 100; return mode === "dark" ? value : 255 - value; }));
    const own = new Map([["own-bg", at(0)], ["own-bg-panel", at(2)], ["own-bg-elevated", at(5)], ["own-bg-hover", at(9)], ["own-bg-input", at(1)], ["own-border", at(edge / 2)], ["own-border-strong", at(edge)], ["own-text-dim", at(dim)], ["own-text", at(92)], ["own-text-strong", at(100)]]);
    const names = new Map([...namesOf([":root", `[data-palette^="own-"]`, `[data-theme="${mode}"][data-palette^="own-"]`]), ...own]), more = withMore(names);
    for (const line of LINES) expect([line, seen(line, "panel", more) > 0 && seen(line, "panel", more) >= seen(line, "panel", names)]).toEqual([line, true]);
  }), { examples: [["dark", [30, 30, 36], 30, 70]] });
});
