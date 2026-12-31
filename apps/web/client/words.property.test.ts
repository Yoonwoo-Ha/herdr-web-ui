import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { LANGUAGES, parts, said } from "./words.fixture.ts";
import { words as en } from "./words/en.ts";
import { words as ja } from "./words/ja.ts";
import { words as ko } from "./words/ko.ts";
import { words as zh } from "./words/zh.ts";

const WORDS = { en, ko, ja, zh }, STATES = Object.keys(en.groups) as (keyof typeof en.groups)[];
/** Every word and sentence that somebody reads here, by where it stands. */
const ALL = parts.flatMap(({ name, at }) => {
  const calls = new Map<string, unknown[][]>(), first = said(at.en ?? at.ko!, null, calls), all = Object.fromEntries(LANGUAGES.flatMap((language) => at[language] ? [[language, said(at[language], calls, calls)]] : [])) as Partial<Record<typeof LANGUAGES[number], Map<string, string>>>;
  return [...first.keys()].map((key) => ({ where: `${name}: ${key}`, says: (language: typeof LANGUAGES[number]): string => all[language]?.get(key) ?? "" }));
});
/** What somebody says there by a button is no state. */
const BUTTONS = ["client/limits-words.ts: finish", "client/box/browser-words.ts: handDone"];
/** Without what says that it goes on. */
const bare = (words: string): string => words.replace(/…$/, "");
/** What is called in English as the state of an agent is. */
const PLACES = ALL.flatMap((one) => BUTTONS.includes(one.where) ? [] : STATES.filter((state) => en.groups[state] === bare(one.says("en"))).map((state) => ({ ...one, state })));

test("a state of an agent has one name in each language, wherever it is said: over its group in the list, by its sign, in its chat and of what Collie handed on (#5278, #5341)", () => {
  expect(new Set(PLACES.map(({ where }) => where.split(":")[0]!)).size).toBeGreaterThan(3);
  fc.assert(fc.property(fc.constantFrom(...PLACES), fc.constantFrom(...LANGUAGES), ({ state, where, says }, language) => {
    expect([where, bare(says(language))]).toEqual([where, WORDS[language].groups[state]]);
    // each of them once
  }), { examples: PLACES.flatMap((place) => LANGUAGES.map((language): [typeof place, typeof language] => [place, language])) });
  // nor does a sentence call one that works as it was called beside that
  expect(ALL.filter(({ says }) => says("ko").includes("일하는 중")).map(({ where }) => where)).toEqual([]);
});
