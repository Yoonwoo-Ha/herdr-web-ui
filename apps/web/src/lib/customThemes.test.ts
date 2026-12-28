import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { customRow, NO_CUSTOM_THEMES, readThemeFile, withoutTheme, withTheme, type CustomTheme } from "../../../../packages/terminal/themes/customThemes.ts";
import { drawnTheme } from "./themeFor.ts";
import { DEFAULT_SETTINGS } from "./settings-model.ts";
import { sanitizeSettings } from "./settings-sanitize.ts";
import { THEME_VARS } from "./themeBoot.ts";
import { rowFor } from "./themes.ts";

const GUIDE = readFileSync(new URL("../../../../docs/themes.md", import.meta.url), "utf8");
const EXAMPLE = /```json\n([\s\S]*?)```/.exec(GUIDE)![1]!;

const theme = (text: string, name?: string): CustomTheme => {
  const result = readThemeFile(text, name);
  if ("error" in result) throw new Error(`refused: ${result.error}`);
  return result.theme;
};

const both = theme(EXAMPLE);

test("settings keep the list, and a record without one has none", () => {
  const custom = withTheme(NO_CUSTOM_THEMES, both, "dark")!, other = theme(JSON.stringify({ name: "Other", base00: "#ffffff", base05: "#202020" }));
  for (const list of [custom, { themes: [both, other], dark: both.id, light: other.id }, withTheme(NO_CUSTOM_THEMES, both, "light")!, withoutTheme(custom, both.id), NO_CUSTOM_THEMES]) expect(JSON.stringify(sanitizeSettings({ customThemes: list }).customThemes)).toBe(JSON.stringify(list));
  expect(sanitizeSettings({ ...DEFAULT_SETTINGS, customThemes: custom }).customThemes).toEqual(custom);
  expect(sanitizeSettings({}).customThemes).toBe(NO_CUSTOM_THEMES);
  expect(DEFAULT_SETTINGS.customThemes).toBe(NO_CUSTOM_THEMES);
});

test("a row has no colour that the document does not know", () => {
  for (const side of ["dark", "light"] as const) expect(Object.keys(customRow(both, side).vars!).every((name) => THEME_VARS.includes(name))).toBe(true);
});

test("a side draws its imported theme, else its built-in one", () => {
  const settings = { darkTheme: "nord", lightTheme: "one-light", customThemes: withTheme(NO_CUSTOM_THEMES, both, "dark")! } as const;
  expect(drawnTheme(settings, "dark")).toBe(customRow(both, "dark"));
  expect(drawnTheme(settings, "light")).toBe(rowFor("one-light", "light"));
  expect(drawnTheme({ ...settings, customThemes: { themes: [], dark: both.id, light: null } }, "dark")).toBe(rowFor("nord", "dark"));
});
