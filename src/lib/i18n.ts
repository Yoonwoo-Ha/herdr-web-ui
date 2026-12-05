/**
 * UI text in the user's language. The English string is the key: `t("Rename pane")`,
 * `t("Worked for {duration}", { duration })`. A key a dictionary (i18n.ko.ts, i18n.ja.ts,
 * i18n.zh.ts) lacks comes back in English, so a new string is never blank, and
 * src/lib/i18n.test.ts scans the code for every `t("…")` and fails when one is missing from
 * any dictionary. A page loads only the dictionary it shows (loadLanguage): main.tsx waits for it
 * before the first frame, and the settings show another language once its dictionary is in.
 */
import { useMemo } from "react";
import { DICTIONARIES } from "./i18n/dictionaries.ts";
import type { Language, LanguageSetting } from "./i18n/language.ts";
import { useSettings } from "./settings.ts";

export { languageLoaded, loadLanguage } from "./i18n/dictionaries.ts";
export { LANGUAGE_SETTINGS, resolveLanguage, type Language, type LanguageSetting } from "./i18n/language.ts";

export const LANGUAGE_NAMES: Record<LanguageSetting, string> = { system: "System", en: "English", ko: "한국어", ja: "日本語", zh: "简体中文" };

export const LOCALE_TAGS: Record<Language, string> = { en: "en-US", ko: "ko-KR", ja: "ja-JP", zh: "zh-CN" };


let current: Language = "en";

export function setCurrentLanguage(language: Language): void {
  current = language;
}

export function currentLanguage(): Language {
  return current;
}

export function currentLocale(): string {
  return LOCALE_TAGS[current];
}

export type Vars = Record<string, string | number>;

export function translate(language: Language, key: string, vars?: Vars): string {
  const text = DICTIONARIES[language]?.[key] ?? key.split("|", 1)[0]!;
  return vars === undefined ? text : text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export function t(key: string, vars?: Vars): string {
  return translate(current, key, vars);
}

export type Translate = (key: string, vars?: Vars) => string;

export function useT(): Translate {
  const { resolvedLanguage } = useSettings();
  return useMemo<Translate>(() => (key, vars) => translate(resolvedLanguage, key, vars), [resolvedLanguage]);
}

export function useLocale(): string {
  const { resolvedLanguage } = useSettings();
  return LOCALE_TAGS[resolvedLanguage];
}
