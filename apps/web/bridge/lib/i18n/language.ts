/** Which language a page shows, with nothing else imported. */
export const LANGUAGE_SETTINGS = ["system", "en", "zh", "ja", "ko"] as const;
export type LanguageSetting = (typeof LANGUAGE_SETTINGS)[number];
export type Language = Exclude<LanguageSetting, "system">;

export function resolveLanguage(setting: LanguageSetting, languages: readonly string[] = typeof navigator !== "undefined" ? navigator.languages : []): Language {
  if (setting !== "system") return setting;
  for (const tag of languages) {
    const match = /^(en|ko|ja|zh)\b/i.exec(tag);
    if (match) return match[1]!.toLowerCase() as Language;
  }
  return "en";
}
