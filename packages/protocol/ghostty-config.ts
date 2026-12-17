/**
 * A Ghostty config (https://ghostty.org/docs/config) read the way Ghostty reads it, for Settings → Terminal → Ghostty
 * config: the PC walks the files (apps/host/services/ghostty-config.ts) and the app maps what Ovis has a setting for
 * (apps/web/src/lib/ghosttyConfig.ts).
 *
 * Each line is trimmed; a blank line and a line that starts with `#` are skipped (a `#` later in a line is part of the
 * value, as in `background = #282c34`). The key is what comes before the first `=` and the value what comes after it,
 * both trimmed, and a value in double quotes loses them, nothing more. A key with an empty value goes back to its
 * default, and a later line wins.
 */

export interface GhosttyLine {
  readonly key: string;
  /** null for a line with no `=` */
  readonly value: string | null;
}

/** Ghostty's own limit for a line; a longer one is not read. */
const MAX_LINE = 4096;

/** `text` without the characters of `edge` at either end, in one pass each way (a regex end anchor can take quadratic time). */
function trim(text: string, edge: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && edge.includes(text[start]!)) start++;
  while (end > start && edge.includes(text[end - 1]!)) end--;
  return text.slice(start, end);
}

export function parseGhosttyConfig(text: string): GhosttyLine[] {
  const lines: GhosttyLine[] = [];
  for (const raw of text.replace(/^\ufeff/, "").split("\n")) {
    if (raw.length > MAX_LINE) continue;
    const line = trim(raw, " \t\r");
    if (line === "" || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at === -1) {
      lines.push({ key: line, value: null });
      continue;
    }
    const value = trim(line.slice(at + 1), " \t");
    const quoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"');
    lines.push({ key: trim(line.slice(0, at), " \t"), value: quoted ? value.slice(1, -1) : value });
  }
  return lines;
}

/** Ghostty's integer syntax (Zig's base-0 parse: decimal, 0x, 0o or 0b, `_` between digits); NaN for anything else. */
export function ghosttyInteger(written: string): number {
  const plain = written.trim().toLowerCase().replaceAll("_", "");
  return /^(?:\d+|0x[0-9a-f]+|0o[0-7]+|0b[01]+)$/.test(plain) ? Number(plain) : NaN;
}

/** The shape of every Ghostty key: a line whose key is not one is no setting, and its text is never kept. */
const GHOSTTY_KEY = /^[a-z][a-z0-9-]*$/;

export interface GhosttyColors {
  background?: string;
  foreground?: string;
  selectionBackground?: string;
  /** palette index (0 to 255, in decimal) → the color as written */
  palette: Record<string, string>;
}

/** What a Ghostty config sets of the keys Ovis has a setting for, values as written. */
export interface GhosttyValues {
  /** each `font-family` line in order: Ghostty's fallback list */
  fontFamily: string[];
  fontSize?: string;
  /** `scrollback-limit-bytes`, or `scrollback-limit` as Ghostty before 1.3 called it */
  scrollbackLimit?: string;
  theme?: string;
  colors: GhosttyColors;
  /** every other key-shaped key the files set, by name, in the order first met: their values never leave the PC */
  others: string[];
  /** lines whose key is no Ghostty key, counted: their text never leaves the PC */
  unparsed: number;
}

export interface GhosttyInclude {
  readonly path: string;
  /** a `?` before the path: a missing file is passed over */
  readonly optional: boolean;
}

/** Where a config file's `config-file` lines go: the one queue Ghostty loads after the files, each path made absolute. */
export interface GhosttyIncludes {
  readonly queue: GhosttyInclude[];
  readonly resolve: (path: string) => string;
}

export const emptyGhostty = (): GhosttyValues => ({ fontFamily: [], colors: { palette: {} }, others: [], unparsed: 0 });

type Scalar = "fontSize" | "scrollbackLimit" | "theme";
type Color = "background" | "foreground" | "selectionBackground";
const SCALARS = new Map<string, Scalar>([["font-size", "fontSize"], ["scrollback-limit", "scrollbackLimit"], ["scrollback-limit-bytes", "scrollbackLimit"], ["theme", "theme"]]);
const COLORS = new Map<string, Color>([["background", "background"], ["foreground", "foreground"], ["selection-background", "selectionBackground"]]);

/** `N=COLOR`, N in Ghostty's integer syntax, 0 to 255; null for anything else. */
function paletteEntry(value: string): [index: string, color: string] | null {
  const at = value.indexOf("=");
  if (at === -1) return null;
  const index = ghosttyInteger(value.slice(0, at));
  const color = value.slice(at + 1).trim();
  return Number.isInteger(index) && index <= 255 && color !== "" ? [String(index), color] : null;
}

/**
 * One file's lines folded into `into` as Ghostty applies them: a later line wins, `font-family` and `palette` add up,
 * and an empty value clears. A config file's `config-file` lines join `includes`, the one queue Ghostty loads after
 * the files, which an empty one clears whole; a theme file (`includes` null) sets neither those nor `theme`.
 */
export function foldGhostty(into: GhosttyValues, lines: readonly GhosttyLine[], includes: GhosttyIncludes | null): void {
  for (const { key, value } of lines) {
    if (!GHOSTTY_KEY.test(key)) {
      into.unparsed += 1;
      continue;
    }
    const scalar = SCALARS.get(key);
    const color = COLORS.get(key);
    if (value === null) { if (!into.others.includes(key)) into.others.push(key); }
    else if (key === "font-family") into.fontFamily = value === "" ? [] : [...into.fontFamily, value];
    else if (scalar !== undefined) {
      if (scalar === "theme" && includes === null) continue;
      if (value === "") delete into[scalar];
      else into[scalar] = value;
    } else if (color !== undefined) {
      if (value === "") delete into.colors[color];
      else into.colors[color] = value;
    } else if (key === "palette") {
      if (value === "") into.colors.palette = {};
      const entry = paletteEntry(value);
      if (entry !== null) into.colors.palette[entry[0]] = entry[1];
    } else if (key === "config-file") {
      if (includes === null) continue;
      if (value === "") includes.queue.length = 0;
      else {
        const optional = value.startsWith("?");
        includes.queue.push({ path: includes.resolve(optional ? value.slice(1) : value), optional });
      }
    } else if (!into.others.includes(key)) into.others.push(key);
  }
}

/** `theme = name` or `theme = light:name,dark:name` (either order, both needed); null for a pair that is not one. */
export function ghosttyThemeNames(value: string): { name: string } | { dark: string; light: string } | null {
  if (!value.includes(":")) return { name: value };
  const sides: Record<string, string> = {};
  for (const part of value.split(",")) {
    const at = part.indexOf(":");
    const side = part.slice(0, at).trim();
    const name = part.slice(at + 1).trim();
    if (at === -1 || (side !== "dark" && side !== "light") || name === "" || side in sides) return null;
    sides[side] = name;
  }
  return sides["dark"] !== undefined && sides["light"] !== undefined ? { dark: sides["dark"], light: sides["light"] } : null;
}

export interface GhosttyTheme {
  readonly name: string;
  /** the side a `light:…,dark:…` pair named it for; none for a single theme */
  readonly side?: "dark" | "light";
  readonly colors: GhosttyColors;
}

export interface GhosttyUnread {
  readonly kind: "config-file" | "theme";
  /** a file's path, or a theme's name as written */
  readonly path: string;
  /** "unreadable": not there, refused by the PC's file policy, or no file a config can be; the three are not told apart */
  readonly reason: "unreadable" | "repeated" | "too-many";
}

/** GET /api/ghostty-config[?path=]: the Ghostty config of the PC serving the web UI, only what Ovis can take of it. */
export interface GhosttyConfigRead extends GhosttyValues {
  /** the files read, in the order Ghostty loads them: the configs, their includes, then the theme files */
  files: string[];
  unread: GhosttyUnread[];
  themes: GhosttyTheme[];
  /** key-shaped names past the first GHOSTTY_OTHERS_SHOWN of `others`, counted */
  moreOthers: number;
}

/** How many other key names the PC sends at most; the rest are counted in `moreOthers`. */
export const GHOSTTY_OTHERS_SHOWN = 50;
