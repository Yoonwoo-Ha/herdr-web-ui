/**
 * UI text in the user's language. The English string is the key: `t("Rename pane")`,
 * `t("Worked for {duration}", { duration })`. A key a dictionary (i18n.ko.ts, i18n.ja.ts,
 * i18n.zh.ts) lacks comes back in English, so a new string is never blank, and
 * apps/web/src/lib/i18n.test.ts scans the code for every `t("…")` and fails when one is missing from
 * any dictionary. A page loads only the dictionary it shows (loadLanguage): main.tsx waits for it
 * before the first frame, and the settings show another language once its dictionary is in.
 */
import { useMemo } from "react";
import type { LanguageSetting } from "../../../../next/bridge/lib/i18n/language.ts";
import { LOCALE_TAGS } from "../../../../next/bridge/lib/i18n/current.ts";
import { translate, type Translate } from "../../../../next/bridge/lib/i18n/translate.ts";
import { useResolvedLanguage } from "./settingsSelectors.ts";

export { languageLoaded, loadLanguage } from "./i18n/dictionaries.ts";
export { LANGUAGE_SETTINGS, resolveLanguage, type Language, type LanguageSetting } from "../../../../next/bridge/lib/i18n/language.ts";
export { currentLanguage, currentLocale, LOCALE_TAGS, setCurrentLanguage } from "../../../../next/bridge/lib/i18n/current.ts";
export { t, translate, type Translate, type Vars } from "../../../../next/bridge/lib/i18n/translate.ts";

export const LANGUAGE_NAMES: Record<LanguageSetting, string> = { system: "System", en: "English", ko: "한국어", ja: "日本語", zh: "简体中文" };

export function useT(): Translate {
  const resolvedLanguage = useResolvedLanguage();
  return useMemo<Translate>(() => (key, vars) => translate(resolvedLanguage, key, vars), [resolvedLanguage]);
}

export function useLocale(): string {
  const resolvedLanguage = useResolvedLanguage();
  return LOCALE_TAGS[resolvedLanguage];
}
