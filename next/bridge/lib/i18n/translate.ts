import { currentLanguage } from "./current.ts";
import type { Language } from "./language.ts";

/** The dictionaries a page has loaded (dictionaries.ts brings them). Where none is, `t()` gives the English key. */
export const DICTIONARIES: Partial<Record<Language, Record<string, string>>> = { en: {} };

export type Vars = Record<string, string | number>;

export function translate(language: Language, key: string, vars?: Vars): string {
  const text = DICTIONARIES[language]?.[key] ?? key.split("|", 1)[0]!;
  return vars === undefined ? text : text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export function t(key: string, vars?: Vars): string {
  return translate(currentLanguage(), key, vars);
}

export type Translate = (key: string, vars?: Vars) => string;
