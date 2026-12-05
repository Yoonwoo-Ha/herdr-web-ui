import type { Language } from "./language.ts";

/**
 * The dictionaries a page has loaded (lib/i18n.ts reads them). Each language's comes on demand, so a page carries only
 * the one it shows; this module imports nothing else, so a test preload fills it without loading the app.
 */
export const DICTIONARIES: Partial<Record<Language, Record<string, string>>> = { en: {} };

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
