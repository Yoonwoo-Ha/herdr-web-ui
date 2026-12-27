import type { Language } from "../../../../../next/bridge/lib/i18n/language.ts";
import { DICTIONARIES } from "../../../../../next/bridge/lib/i18n/translate.ts";

/**
 * Brings the dictionaries (translate.ts reads them). Each language's comes on demand, so a page carries only the one it
 * shows; this module loads nothing of the app, so a test preload fills them without it.
 */
export { DICTIONARIES };

const LOADERS: Record<Exclude<Language, "en">, () => Promise<Record<string, string>>> = {
  ko: () => import("../i18n.ko.ts").then((module) => module.KO),
  ja: () => import("../i18n.ja.ts").then((module) => module.JA),
  zh: () => import("../i18n.zh.ts").then((module) => module.ZH),
};
const loading = new Map<Language, Promise<void>>();

export function languageLoaded(language: Language): boolean {
  return DICTIONARIES[language] !== undefined;
}

/** Fetches a language's dictionary once; a failed fetch is tried again on the next call. */
export function loadLanguage(language: Language): Promise<void> {
  if (language === "en" || languageLoaded(language)) return Promise.resolve();
  let pending = loading.get(language);
  if (pending === undefined) {
    pending = LOADERS[language]().then((dictionary) => { DICTIONARIES[language] = dictionary; }, (error: unknown) => {
      loading.delete(language);
      throw error;
    });
    loading.set(language, pending);
  }
  return pending;
}
