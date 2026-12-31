import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { pickedIn } from "./picked.ts";

/** Signs that a page draws like these: Cyrillic, Greek, Armenian and other letters, digits, and the wide and bold ones that Unicode has beside the plain. */
const LIKE: Record<string, readonly string[]> = {
  a: ["\u0430", "\u0251", "\uff41", "\u{1d41a}"], c: ["\u0441"], e: ["\u0435", "\uff45"], h: ["\u04bb", "\u0570"], i: ["\u0456", "\u0131"], j: ["\u0458"], l: ["1", "|", "\u04cf"], n: ["\u0578"], o: ["\u043e", "\u03bf", "\u0585", "0", "\u{1d428}"],
  p: ["\u0440", "\u03c1"], q: ["\u051b"], s: ["\u0455", "\uff53"], u: ["\u057d"], v: ["\u03bd", "\u0475"], w: ["\u051d"], x: ["\u0445"], y: ["\u0443"],
  A: ["\u0410", "\u0391"], B: ["\u0412", "\u0392"], C: ["\u0421"], E: ["\u0415", "\u0395"], H: ["\u041d", "\u0397"], I: ["l", "|", "1", "\u0406", "\u0399"], K: ["\u041a", "\u039a"], M: ["\u041c", "\u039c"], N: ["\u039d"], O: ["0", "\u041e", "\u039f"], P: ["\u0420", "\u03a1"],
  S: ["\u0405"], T: ["\u0422", "\u03a4"], X: ["\u0425", "\u03a7"], Y: ["\u04ae", "\u03a5"], Z: ["\u0396"], "'": ["\u2019", "\u2018"], "-": ["\u2013", "\u2010", "\u2212"], "\u53e3": ["\u30ed"], "\u529b": ["\u30ab"], "\u4e8c": ["\u30cb"],
};
/** What a page does not draw, or nobody sees: also between letters, or where a name ends. */
const UNSEEN = ["\u200b", "\u2060", "\u00ad", "\u034f", "\ufe0f", "\u200d", "\u007f"], ENDS = ["", "", ".", " ", "\u2800", "\u00a0"];
/** Names of which none looks like another. */
const NAMES = ["2", "4", "8", "1", "12", "Keep production", "Use local socket", "main", "Index", "Phone", "Don't ask", "opt-in", "C", "C++", "v1.5", "v15", "NEXT", "Straße", "Нет", "프로덕션", "입구 口", "力", "二つ", "3 7", "Lint, Types", "Ask", "iOS", "Safari", "iOS Safari", "local"];
const isNumber = (name: string): boolean => /^[\d ]+$/.test(name), wide = (digits: string): string => digits.replace(/\d/g, (digit) => String.fromCharCode(digit.charCodeAt(0) + 0xfee0));
/** Another spelling that reads the same. One that is a number has none but the wide one: what only looks like a number may be a place. */
const spelled = (name: string): fc.Arbitrary<string> => isNumber(name) ? fc.constantFrom(name, wide(name))
  : fc.tuple(fc.constantFrom(name, name, name.toLowerCase(), name.toUpperCase()), fc.array(fc.nat({ max: 99 }), { minLength: name.length * 4, maxLength: name.length * 4 }), fc.constantFrom(...ENDS), fc.boolean()).map(([cased, picks, end, isPlain]) => isPlain ? cased
    : Array.from(cased, (sign, at) => { const likes = LIKE[sign] ?? [], unseen = UNSEEN[picks[at * 2 + 1]!] ?? ""; return (likes[picks[at * 2]! % (likes.length + 2)] ?? sign) + unseen; }).join("") + end);
interface Named { root: string; name: string }
const one = (roots: readonly string[]): fc.Arbitrary<Named> => fc.constantFrom(...roots).chain((root) => spelled(root).map((name): Named => ({ root, name })));
/** Answers with a few names, so that some of them read the same, and words that may be one more spelling of these. */
const asked = fc.uniqueArray(fc.constantFrom(...NAMES), { minLength: 1, maxLength: 4 }).chain((roots) => fc.tuple(fc.array(one(roots), { minLength: 1, maxLength: 5 }), one(roots)));
const given = (all: readonly Named[]): { id: string; name: string }[] => all.map(({ name }, i) => ({ id: `o${i + 1}`, name })), plain = (...names: string[]): Named[] => names.map((name) => ({ root: name, name }));
/** What an answer in these words is by the rule: that of the name, where one alone reads so. */
const named = (all: readonly Named[], root: string): string[] | "unclear" | null => { const ids = all.flatMap((one, i) => one.root === root ? [`o${i + 1}`] : []); return ids.length === 0 ? null : ids.length === 1 ? ids : "unclear"; };

test("who types the name of an answer, in any spelling that reads the same, means that one before any place it may be, and none where another one looks the same (#2220, #2320)", () => {
  fc.assert(fc.property(asked, fc.boolean(), fc.constantFrom("", "", " ", "\n"), fc.boolean(), ([all, { root, name }], many, around, tells) => {
    // a number that no answer is called is a place
    if (isNumber(root) && named(all, root) === null) return;
    expect(pickedIn(given(all), many, `${around}${name}${tells && !isNumber(root) ? " (Recommended)" : ""}${around}`)).toEqual(named(all, root));
  }), { examples: [
    [[plain("2", "4", "8"), { root: "2", name: "2" }], false, "", false], [[plain("2", "4", "8"), { root: "4", name: "4" }], true, "", false],
    [[[{ root: "Keep production", name: "Keep pr\u043eduction" }, { root: "Keep production", name: "Keep production" }], { root: "Keep production", name: "Keep production" }], false, "", false],
    // a capital may be drawn like a Latin one where its small letter is not
    [[[{ root: "Нет", name: "НЕТ." }], { root: "Нет", name: "нет" }], false, "", false], [[[{ root: "NEXT", name: "\u039d\u0415\u0425\u0422" }], { root: "NEXT", name: "next" }], false, "", false],
  ] });
  // what stands beside a name on the card is a word of another one here
  expect(["Postgres", "Postgres (Recommended)"].map((words) => pickedIn(given(plain("Postgres", "Postgres (Recommended)")), false, words))).toEqual([["o1"], ["o2"]]);
  expect(pickedIn(given(plain("SQLite", "Postgres (Recommended)")), false, "postgres")).toEqual(["o2"]);
});

/** All the ways to read these words as names, one behind the other. */
const readings = (all: readonly Named[], words: readonly string[]): string[][] => words.length === 0 ? [[]] : words.flatMap((_, i) => {
  const root = words.slice(0, i + 1).join(" ");
  return all.some((one) => one.root === root) ? readings(all, words.slice(i + 1)).map((rest) => [root, ...rest]) : [];
});

test("of several answers somebody may type some by their names, with commas or blanks between them, and it is none of them where these words read in two ways (#2220, #2320, #8957)", () => {
  fc.assert(fc.property(asked, fc.array(fc.nat(), { minLength: 1, maxLength: 3 }), fc.constantFrom(", ", ",", " ", "\n"), ([all], which, between) => {
    const typed = which.map((at) => all[at % all.length]!), words = typed.flatMap(({ root }) => root.split(" "));
    // one that has a comma is no list
    fc.pre(!typed.some(({ root }) => root.includes(",") || isNumber(root)));
    // all that is typed may be the name of one
    const ways = between.includes(",") ? [typed.map(({ root }) => root)] : all.some(({ root }) => root === words.join(" ")) ? [[words.join(" ")]] : readings(all, words), each = ways[0]!.map((root) => named(all, root));
    expect(pickedIn(given(all), true, typed.map(({ name }) => name).join(between))).toEqual(ways.length > 1 || each.includes("unclear") ? "unclear" : [...new Set(each.flat() as string[])]);
  }), { examples: [[[plain("Use local socket", "Phone", "main"), { root: "Phone", name: "Phone" }], [0, 2, 0], ", "], [[plain("iOS", "Safari", "iOS Safari", "Phone"), { root: "iOS", name: "iOS" }], [2, 3], " "], [[plain("Use local socket", "Phone"), { root: "Phone", name: "Phone" }], [0, 1], " "]] });
});

test("a capital that is drawn like one answer's name, and is the small letter that another one is called by, names neither, and each letter by itself its own (#2320, #8957)", () => {
  // Cyrillic and Greek ones whose small letter is drawn otherwise
  const pair = fc.constantFrom(...(["BВ", "HН", "KК", "MМ", "TТ", "HΗ", "KΚ", "MΜ", "NΝ", "TΤ"] as const)).map(([latin, other]) => [latin!, other!] as const);
  fc.assert(fc.property(pair, fc.boolean(), fc.boolean(), fc.constantFrom("", " Phone", ", Phone"), ([latin, other], many, isTurned, more) => {
    const names = [latin, other.toLowerCase(), "Phone"], all = given(plain(...isTurned ? names.toReversed() : names)), ids = (...called: string[]): string[] => called.map((name) => all.find((one) => one.name === name)!.id), behind = many && more ? ["Phone"] : [];
    const said = [other, latin, other.toLowerCase()].map((word) => pickedIn(all, many, word + (many ? more : "")));
    expect(said).toEqual(["unclear", ids(latin, ...behind), ids(other.toLowerCase(), ...behind)]);
  }), { examples: [[["H", "Н"], true, false, " Phone"]] });
});

test("a number that no answer is called is its place on the card, several name several answers, and what may be a name or a place is neither (#2220)", () => {
  const number = fc.integer({ min: 1, max: 9 }).map(String), names = fc.array(fc.oneof(number, fc.constantFrom("Phone", "main", "28", "l")), { minLength: 1, maxLength: 7 });
  fc.assert(fc.property(names, fc.array(number, { minLength: 1, maxLength: 3 }), fc.boolean(), fc.constantFrom(" ", ",", ", ", "\n"), fc.boolean(), (names, typed, many, between, isWide) => {
    const all = plain(...names), words = many ? typed : typed.slice(0, 1), said = words.join(between), each = words.map((word) => named(all, word)), places = words.map((word) => Number(word) <= all.length ? `o${word}` : null), once = (ids: readonly string[]): string[] => [...new Set(ids)];
    // "l" reads as 1 where that is the name of another
    fc.pre(!(names.includes("l") && names.includes("1")));
    const expected = !each.includes(null) ? each.includes("unclear") ? "unclear" : once(each.flat() as string[])
      : places.includes(null) ? null : each.every((ids, i) => ids === null || String(ids) === places[i]) ? once(places as string[]) : "unclear";
    expect(pickedIn(given(all), many, isWide ? wide(said) : said)).toEqual(expected);
  }), { examples: [[["2", "4", "8"], ["2"], false, " ", false], [["2", "4", "8"], ["2", "8"], true, " ", false], [["28", "2", "8"], ["2", "8"], true, " ", false], [["Phone", "main"], ["1", "2"], true, ", ", false]] });
});
