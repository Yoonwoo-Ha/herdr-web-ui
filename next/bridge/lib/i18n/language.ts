/**
 * Which language a page shows, with nothing else imported: the theme boot script (apps/web/src/theme-bootstrap.ts) reads it
 * before the app's bundle has loaded, to fetch the page's dictionary beside that bundle.
 */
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

/** The build names each dictionary chunk here (scripts/theme-bootstrap-build.ts): `{"ko": "/assets/i18n.ko-….js", …}`. */
export const DICTIONARY_META = "ovis-dictionaries";

/**
 * Starts fetching the dictionary of the language the page will show, as a module preload the app's later import
 * reuses, so it comes with the app's bundle instead of one round trip after it. Returns the URL, or null for English,
 * a page without the build's list (the dev server) or one that cannot be read.
 */
export function preloadDictionary(doc: Document, saved: unknown, languages: readonly string[]): string | null {
  const meta = doc.querySelector<HTMLMetaElement>(`meta[name="${DICTIONARY_META}"]`);
  if (meta === null) return null;
  let urls: unknown;
  try { urls = JSON.parse(meta.content); } catch { return null; }
  const setting = (LANGUAGE_SETTINGS as readonly unknown[]).includes(saved) ? saved as LanguageSetting : "system";
  const href = urls !== null && typeof urls === "object" ? (urls as Record<string, unknown>)[resolveLanguage(setting, languages)] : undefined;
  if (typeof href !== "string") return null;
  const link = doc.createElement("link");
  link.rel = "modulepreload";
  link.crossOrigin = "";
  link.href = href;
  doc.head.appendChild(link);
  return href;
}
