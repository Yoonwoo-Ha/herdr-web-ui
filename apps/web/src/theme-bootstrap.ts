/**
 * The page's first script: a classic, blocking one in <head> (scripts/theme-bootstrap-build.ts puts
 * it there), so it runs before the stylesheet or the app can paint. It draws the saved theme's row
 * on the document the way the app will (lib/themeBoot.ts), so a cold launch shows that row from its
 * first frame instead of the stylesheet's default until React applies the settings. Where a PC opens
 * the new screens first, it goes on to those (lib/newScreens.ts), in that same colour.
 * Same-origin and external, never inline: the app's policy allows `script-src 'self'` only.
 */
import { openNext } from "../../../next/bridge/lib/nextShell.ts";
import { applyThemeEntry, savedMarkdownStyle, savedThemeEntry, SETTINGS_STORAGE_KEY } from "./lib/themeBoot.ts";
import { preloadDictionary } from "../../../next/bridge/lib/i18n/language.ts";
import { goOn } from "./lib/newScreens.ts";

openNext();
const root = document.documentElement;
const entry = savedThemeEntry(() => window.localStorage);
applyThemeEntry(root, entry);
root.style.backgroundColor = entry.bg;
root.dataset["markdownStyle"] = savedMarkdownStyle(() => window.localStorage);

// on its way to the new screens: what follows in this page, the app with it, is text to the browser and is not loaded
if (goOn()) document.write("<plaintext hidden>");

let savedLanguage: unknown = null;
try { savedLanguage = (JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "null") as { language?: unknown } | null)?.language; } catch { /* the app reads them again and repairs them */ }
preloadDictionary(document, savedLanguage, navigator.languages ?? []);
