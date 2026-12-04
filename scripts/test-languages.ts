/**
 * Tests read every language's words at once (setCurrentLanguage, translate), where a page loads only the dictionary it
 * shows (src/lib/i18n/dictionaries.ts): every test starts with all of them in, as the page has its own before it draws.
 */
import { loadLanguage } from "../src/lib/i18n/dictionaries.ts";

await Promise.all((["ko", "ja", "zh"] as const).map((language) => loadLanguage(language)));
