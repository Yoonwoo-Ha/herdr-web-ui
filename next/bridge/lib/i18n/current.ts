import type { Language } from "./language.ts";

export const LOCALE_TAGS: Record<Language, string> = { en: "en-US", ko: "ko-KR", ja: "ja-JP", zh: "zh-CN" };

/** The language the UI shows now, read by `t()` outside a component; the settings set it (settings.ts). */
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
