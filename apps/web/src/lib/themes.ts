import { SUPPORTED_ENTRIES, THEME_IDS } from "./themes.generated.ts";
import type { ThemeId } from "./themes.generated.ts";
import type { Mode, TerminalColors } from "../../../../packages/terminal/themes/themeRoles.ts";

export { SUPPORTED_ENTRIES, THEME_IDS };
export { ROLES, SHADOW_GEOMETRY, type DrawnTheme, type Mode, type TerminalColors } from "../../../../packages/terminal/themes/themeRoles.ts";
export type { ThemeId };

export type ThemeEntry = (typeof SUPPORTED_ENTRIES)[number];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}

export const DEFAULT_THEME: ThemeId = "codex";
const FORMER_DEFAULT: ThemeId = "amber";

const DEFAULT_ROWS: Record<Mode, ThemeEntry> = {
  dark: SUPPORTED_ENTRIES.find((entry) => entry.id === DEFAULT_THEME && entry.mode === "dark")!,
  light: SUPPORTED_ENTRIES.find((entry) => entry.id === DEFAULT_THEME && entry.mode === "light")!,
};

export function rowFor(id: string, side: Mode): ThemeEntry {
  const rows = SUPPORTED_ENTRIES.filter((entry) => entry.id === id);
  return rows.find((entry) => entry.mode === side) ?? (rows.length === 1 ? rows[0] : undefined) ?? DEFAULT_ROWS[side];
}

export function themeColor(id: string, mode: Mode): string {
  return rowFor(id, mode).bgPanel;
}

export function terminalColors(id: string, mode: Mode): TerminalColors {
  return rowFor(id, mode).terminal;
}

const SIBLING_PAIRS: readonly (readonly [dark: ThemeId, light: ThemeId])[] = [
  ["catppuccin", "catppuccin-latte"],
  ["tokyo-night", "tokyo-night-day"],
  ["gruvbox", "gruvbox-light"],
  ["one-dark", "one-light"],
  ["solarized", "solarized-light"],
  ["kanagawa", "kanagawa-lotus"],
  ["rose-pine", "rose-pine-dawn"],
];

export function siblingFor(id: string, targetSide: Mode): ThemeId | undefined {
  const pair = SIBLING_PAIRS.find(([dark, light]) => targetSide === "light" ? id === dark : id === light);
  return pair?.[targetSide === "light" ? 1 : 0];
}

const SIDE_KEY = { dark: "darkTheme", light: "lightTheme" } as const;

export function pickTheme(current: { readonly darkTheme: string; readonly lightTheme: string }, side: Mode, id: ThemeId): Partial<Record<"darkTheme" | "lightTheme", ThemeId>> {
  const other: Mode = side === "dark" ? "light" : "dark";
  const sibling = siblingFor(id, other);
  const untouched = current[SIDE_KEY[other]] === DEFAULT_THEME || current[SIDE_KEY[other]] === FORMER_DEFAULT || current[SIDE_KEY[other]] === siblingFor(current[SIDE_KEY[side]], other);
  return sibling !== undefined && untouched ? { [SIDE_KEY[side]]: id, [SIDE_KEY[other]]: sibling } : { [SIDE_KEY[side]]: id };
}
