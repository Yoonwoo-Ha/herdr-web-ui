import { chosenTheme, customRow, type CustomThemes } from "../../../../packages/terminal/themes/customThemes.ts";
import { rowFor, type DrawnTheme, type Mode, type ThemeEntry, type ThemeId } from "./themes.ts";

export function themeFor(settings: { darkTheme: ThemeId; lightTheme: ThemeId }, resolved: Mode): ThemeEntry {
  return rowFor(resolved === "dark" ? settings.darkTheme : settings.lightTheme, resolved);
}

export function drawnTheme(settings: { darkTheme: ThemeId; lightTheme: ThemeId; customThemes: CustomThemes }, resolved: Mode): DrawnTheme {
  const theme = chosenTheme(settings.customThemes, resolved);
  return theme ? customRow(theme, resolved) : themeFor(settings, resolved);
}
