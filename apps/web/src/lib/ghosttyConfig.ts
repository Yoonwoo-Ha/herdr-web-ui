/**
 * A Ghostty config as this PC read it (GET /api/ghostty-config, packages/protocol/ghostty-config.ts), turned into the
 * Ovis settings it has a counterpart for, and nothing Ovis has no setting for: the terminal font and its size, how
 * much history this device keeps, and the colors as an imported theme (customThemes.ts). Every other key is reported
 * as skipped, with why.
 */
import { ghosttyInteger, type GhosttyColors, type GhosttyConfigRead } from "../../../../packages/protocol/ghostty-config.ts";
import { customTheme, hexColor, type CustomTheme } from "../../../../packages/terminal/themes/customThemes.ts";
import { sanitizeFontFamily } from "./fontFamily.ts";
import type { Settings } from "./settings-model.ts";
import { TERMINAL_FONT_MAX, TERMINAL_FONT_MIN, TERMINAL_SCROLLBACK_MB_CHOICES } from "./settings-sanitize.ts";
import type { Base16Key } from "../../../../packages/terminal/themes/themeDerive.ts";

/** The name the colors are imported under: importing the config again replaces that theme (withImported). */
export const GHOSTTY_THEME_NAME = "Ghostty";

/** Ghostty's own colors where a config names none (its Config.zig). */
const GHOSTTY_BACKGROUND = "#282c34";
const GHOSTTY_FOREGROUND = "#ffffff";

/**
 * The palette entries a Base16 seed is taken from: the mapping Base16's terminal templates write, read back. Ovis
 * draws a dark theme's terminal in xterm's own sixteen colors (docs/themes.md), so the others have no place.
 */
const PALETTE_SEEDS: Readonly<Record<string, Base16Key>> = { "1": "base08", "2": "base0B", "3": "base0A", "4": "base0D", "5": "base0E", "6": "base0C", "8": "base03" };

export type GhosttySkip =
  | "not-number" | "not-color" | "not-font" | "history-herdr"
  | "unreadable" | "repeated" | "too-many"
  | "cursor" | "copy-on-select" | "theme-drawn" | "palette-ansi" | "font-style";

/** Keys Ovis has no setting for but a reason worth saying; any other is only listed as unused. */
const KNOWN_SKIPS: Readonly<Record<string, GhosttySkip>> = {
  "cursor-style": "cursor", "cursor-style-blink": "cursor",
  "copy-on-select": "copy-on-select",
  "cursor-color": "theme-drawn", "cursor-text": "theme-drawn", "cursor-opacity": "theme-drawn", "selection-foreground": "theme-drawn",
  "font-family-bold": "font-style", "font-family-italic": "font-style", "font-family-bold-italic": "font-style",
};

const COLOR_KEYS = [["background", "background"], ["foreground", "foreground"], ["selection-background", "selectionBackground"]] as const;

export type GhosttySetting = "terminal-font" | "terminal-size" | "scrollback" | "colors";

export interface GhosttyApplied { readonly key: string; readonly setting: GhosttySetting; readonly value: string }
export interface GhosttySkipped { readonly key: string; readonly reason: GhosttySkip; readonly detail?: string }

export interface GhosttyImport {
  readonly patch: Partial<Pick<Settings, "terminalFontFamily" | "terminalFontSize" | "terminalScrollbackMb">>;
  readonly theme: CustomTheme | null;
  readonly applied: GhosttyApplied[];
  readonly skipped: GhosttySkipped[];
  readonly unused: string[];
  /** more such keys than the PC names, counted */
  readonly moreUnused: number;
  /** lines that are no Ghostty setting at all, counted */
  readonly unparsed: number;
}

/** Indices as runs: [1, 2, 3, 7] → "1–3, 7". */
function runs(indices: readonly number[]): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let at = 0; at < sorted.length;) {
    let end = at;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
    out.push(end === at ? String(sorted[at]) : `${sorted[at]}–${sorted[end]}`);
    at = end + 1;
  }
  return out.join(", ");
}

/** A Ghostty byte limit: its integer syntax, or `unlimited`; NaN otherwise. */
const ghosttyBytes = (value: string): number => value.trim().toLowerCase() === "unlimited" ? Infinity : ghosttyInteger(value);

const nearestScrollback = (bytes: number): number => Number.isFinite(bytes)
  ? TERMINAL_SCROLLBACK_MB_CHOICES.reduce((best, mb) => Math.abs(mb * 1_000_000 - bytes) < Math.abs(best * 1_000_000 - bytes) ? mb : best)
  : Math.max(...TERMINAL_SCROLLBACK_MB_CHOICES);

/**
 * `read` as Ovis settings. `keepsHistory`: this device keeps the terminal history its Scrollback setting sizes, which
 * it does only for herdr-core's panes (herdr's TUI keeps its own).
 */
export function ghosttyImport(read: GhosttyConfigRead, keepsHistory: boolean): GhosttyImport {
  const patch: { -readonly [K in keyof GhosttyImport["patch"]]: GhosttyImport["patch"][K] } = {};
  const applied: GhosttyApplied[] = [];
  const skipped: GhosttySkipped[] = [];

  if (read.fontFamily.length > 0) {
    const family = sanitizeFontFamily(read.fontFamily.join(", "));
    if (family === "") skipped.push({ key: "font-family", reason: "not-font", detail: read.fontFamily.join(", ") });
    else {
      patch.terminalFontFamily = family;
      applied.push({ key: "font-family", setting: "terminal-font", value: family });
    }
  }
  if (read.fontSize !== undefined) {
    const points = Number(read.fontSize);
    if (!Number.isFinite(points) || points <= 0) skipped.push({ key: "font-size", reason: "not-number", detail: read.fontSize });
    else {
      patch.terminalFontSize = Math.min(TERMINAL_FONT_MAX, Math.max(TERMINAL_FONT_MIN, Math.round(points)));
      applied.push({ key: "font-size", setting: "terminal-size", value: String(patch.terminalFontSize) });
    }
  }
  if (read.scrollbackLimit !== undefined) {
    const bytes = ghosttyBytes(read.scrollbackLimit);
    if (!keepsHistory) skipped.push({ key: "scrollback-limit-bytes", reason: "history-herdr" });
    else if (Number.isNaN(bytes)) skipped.push({ key: "scrollback-limit-bytes", reason: "not-number", detail: read.scrollbackLimit });
    else {
      patch.terminalScrollbackMb = nearestScrollback(bytes);
      applied.push({ key: "scrollback-limit-bytes", setting: "scrollback", value: String(patch.terminalScrollbackMb) });
    }
  }

  // what is not written as a color is left out, the config's and its theme's alike, and said so
  const readable = (colors: GhosttyColors): GhosttyColors => {
    const kept: GhosttyColors = { palette: {} };
    for (const [key, field] of COLOR_KEYS) {
      const written = colors[field];
      if (written === undefined) continue;
      const hex = hexColor(written);
      if (hex === null) skipped.push({ key, reason: "not-color", detail: written });
      else kept[field] = hex;
    }
    for (const [index, written] of Object.entries(colors.palette)) {
      const hex = hexColor(written);
      if (hex === null) skipped.push({ key: "palette", reason: "not-color", detail: `${index}=${written}` });
      else kept.palette[index] = hex;
    }
    return kept;
  };
  // the config's own colors win over its theme's, as in Ghostty
  const own = readable(read.colors);
  for (const [key, field] of COLOR_KEYS) if (own[field] !== undefined) applied.push({ key, setting: "colors", value: own[field] });
  const blocks = read.themes.map((block) => ({ ...block, colors: readable(block.colors) }));
  const seeded = (index: string): boolean => Object.hasOwn(PALETTE_SEEDS, index);
  const palettes = [own.palette, ...blocks.map((block) => block.colors.palette)];
  const used = palettes.flatMap((palette) => Object.keys(palette).filter(seeded)).map(Number);
  const unusedPalette = palettes.flatMap((palette) => Object.keys(palette).filter((index) => !seeded(index))).map(Number);
  if (used.length > 0) applied.push({ key: "palette", setting: "colors", value: runs(used) });
  if (unusedPalette.length > 0) skipped.push({ key: "palette", reason: "palette-ansi", detail: runs(unusedPalette) });
  for (const block of blocks) applied.push({ key: "theme", setting: "colors", value: block.name });

  const hasOwn = COLOR_KEYS.some(([, field]) => own[field] !== undefined) || Object.keys(own.palette).some(seeded);
  let theme: CustomTheme | null = null;
  if (blocks.length > 0 || hasOwn) {
    const seedsOf = (theirs: GhosttyColors | undefined): Partial<Record<Base16Key, string>> => {
      const pick = (field: "background" | "foreground" | "selectionBackground"): string | undefined => own[field] ?? theirs?.[field];
      const palette = { ...theirs?.palette, ...own.palette };
      const selection = pick("selectionBackground");
      return {
        base00: pick("background") ?? GHOSTTY_BACKGROUND, base05: pick("foreground") ?? GHOSTTY_FOREGROUND,
        ...selection === undefined ? {} : { base02: selection },
        ...Object.fromEntries(Object.entries(PALETTE_SEEDS).flatMap(([index, seed]) => palette[index] === undefined ? [] : [[seed, palette[index]]])),
      };
    };
    const dark = blocks.find((block) => block.side === "dark");
    const light = blocks.find((block) => block.side === "light");
    theme = customTheme(GHOSTTY_THEME_NAME, dark && light ? { dark: seedsOf(dark.colors), light: seedsOf(light.colors) } : { dark: seedsOf(blocks[0]?.colors) });
  }

  for (const { kind, path, reason } of read.unread) skipped.push({ key: kind, reason, detail: path });

  const unused: string[] = [];
  for (const key of read.others) {
    const reason = Object.hasOwn(KNOWN_SKIPS, key) ? KNOWN_SKIPS[key] : undefined;
    if (reason === undefined) unused.push(key);
    else skipped.push({ key, reason });
  }
  return { patch, theme, applied, skipped, unused, moreUnused: read.moreOthers, unparsed: read.unparsed };
}
