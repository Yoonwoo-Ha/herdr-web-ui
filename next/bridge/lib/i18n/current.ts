import type { Language } from "./language.ts";

/** The language the UI shows now, read by `t()` outside a component; the settings set it (settings.ts). */
let current: Language = "en";

export function setCurrentLanguage(language: Language): void {
  current = language;
}

export function currentLanguage(): Language {
  return current;
}
