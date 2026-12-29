import { bootRows, chosenTheme, customRow, type CustomTheme, type CustomThemes, MAX_CUSTOM_THEMES, MAX_THEME_FILE_BYTES, nameKey, readThemeFile, sanitizeCustomThemes, type ThemeFileError, withImported, withoutTheme } from "../../../packages/terminal/index.ts";
import type { SharedPreferencesDoc } from "../../../packages/wire/preferences.ts";
import { within } from "./outbox.ts";
import { remember } from "./remember.ts";
import { notifySettings, paint, pending, said } from "./settings.ts";
import type { ThemeEdit } from "./settings-sync.ts";
import { fetch } from "./way.ts";

/*
 * The themes somebody brought along in a file, by today's rules (packages/terminal/themes): what is kept of them, how
 * they are drawn, and what changes them. It is loaded once there is one, or somebody opens a file.
 */

type Side = "dark" | "light";
const SIDES: readonly Side[] = ["dark", "light"];
export const sidesOf = (theme: CustomTheme): Side[] => SIDES.filter((side) => theme[side]);

/** `themes` as an edit takes and gives them: the PC's document knows them as any record. */
const change = (run: (themes: CustomThemes) => CustomThemes | null, done: ThemeEdit["done"]): ThemeEdit => ({ brings: true, done, run: (themes) => { const now = run(sanitizeCustomThemes(themes)); return now && { ...now }; } });
const has = (themes: Record<string, unknown>, id: string): boolean => sanitizeCustomThemes(themes).themes.some((theme) => theme.id === id);
/** Brings `theme` along and chooses it; tried again after something else was chosen, that stays, but for one that this takes the place of. */
export const bring = (theme: CustomTheme): ThemeEdit => ({
  ...change((themes) => withImported(themes, theme), (themes) => has(themes, theme.id) && sidesOf(theme).every((side) => themes[side] === theme.id)),
  again: change((themes) => {
    const now = withImported(themes, theme), stays = (id: string | null): string | null => id === null || now?.themes.some((other) => other.id === id) ? id : theme.id;
    return now && { ...now, dark: stays(themes.dark), light: stays(themes.light) };
  }, (themes) => has(themes, theme.id)),
});
const takeAway = (id: string): ThemeEdit => change((themes) => withoutTheme(themes, id), (themes) => !has(themes, id));
const choose = (id: string, side: Side): ThemeEdit => ({ ...change((themes) => themes.themes.some((theme) => theme.id === id) ? { ...themes, [side]: id } : null, (themes) => themes[side] === id), side });

/** Keeps them where both clients read them, with what is worked out for the first picture of a page, and draws the page so. */
export function keep(themes: unknown): void {
  const all = sanitizeCustomThemes(themes), rows = bootRows(all);
  remember("ovis:custom-themes", JSON.stringify(all));
  remember("ovis:custom-theme-rows", Object.keys(rows).length > 0 ? JSON.stringify(rows) : null);
  void paint();
  notifySettings();
}
/** Asks the PC of this page for a theme it tells of and this device cannot draw yet. */
export async function fetchThemes(): Promise<void> {
  const asked = said.byPc, got = await fetch("/api/preferences", { signal: within(10_000) });
  if (!got.ok) throw new Error(`HTTP ${got.status}`);
  const { settings } = await got.json() as SharedPreferencesDoc, themes = sanitizeCustomThemes(settings["customThemes"]);
  // of one that it does not have itself there is nothing to be drawn, and what was saved or told since is newer than this answer
  if (said.byPc === asked && !pending.has("customThemes") && SIDES.some((side) => chosenTheme(themes, side))) keep(themes);
}

export interface OwnTheme {
  id: string;
  name: string;
  /** With what tells it from another of its name. */
  label: (words: Readonly<Record<Side, string>>) => string;
  sides: readonly Side[];
  /** As settings-screen.tsx has those of ours: ground, panel, raised, line, accent, text, dim, button. */
  colors: (side: Side) => readonly string[];
  choose: (side: Side) => ThemeEdit;
  away: ThemeEdit;
}
export function ownThemes(themes: unknown): OwnTheme[] {
  const all = sanitizeCustomThemes(themes).themes;
  return all.map((theme) => {
    const { id, name } = theme, sides = sidesOf(theme), twice = all.some((other) => other.id !== id && nameKey(other.name) === nameKey(name));
    return { id, name, sides, choose: (side) => choose(id, side), away: takeAway(id), label: (words) => twice ? `${name} · ${sides.map((side) => words[side]).join(" · ")}` : name, colors: (side) => {
      const { bg, bgPanel, preview: { elevated, border, accent, text, textDim, primary } } = customRow(theme, side);
      return [bg, bgPanel, elevated, border, accent, text, textDim, primary];
    } };
  });
}

export interface Refusal { error: ThemeFileError | "full"; what?: string | number }
export const FULL: Refusal = { error: "full", what: MAX_CUSTOM_THEMES };
/** Reads `file`: the theme in it, or why none is brought along; `themes` are those that are here. */
export async function read(file: File, themes: unknown): Promise<{ theme: CustomTheme } | Refusal> {
  if (file.size > MAX_THEME_FILE_BYTES) return { error: "too-large" };
  let text: string;
  try { text = await file.text(); } catch { return { error: "not-a-theme" }; }
  const result = readThemeFile(text, file.name.replace(/\.[^.]+$/, ""));
  if ("error" in result) return { error: result.error, ...result.key && { what: result.key } };
  return withImported(sanitizeCustomThemes(themes), result.theme) ? result : FULL;
}
