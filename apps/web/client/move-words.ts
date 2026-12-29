import { language } from "./words.ts";
import type { Sentence } from "./words/settings/move-en.ts";
import { words as ja } from "./words/settings/move-ja.ts";
import { words as ko } from "./words/settings/move-ko.ts";
import { words as zh } from "./words/settings/move-zh.ts";

const words: Partial<Record<string, Record<Sentence, string>>> = { ko, ja, zh };
export const say = (sentence: Sentence, given: Readonly<Record<string, string | number>> = {}): string =>
  (words[language]?.[sentence] ?? sentence).replace(/\{(\w+)\}/g, (all, name: string) => name in given ? String(given[name]) : all);
