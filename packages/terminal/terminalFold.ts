import { DEFAULT_DARK_ANSI } from "./ghostty/ansiPalette.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import type { RendererTheme } from "./ghostty/renderer.ts";
import { fromLab, lab } from "./colorMath.ts";
import { type RowShape, shapeOf, sketch } from "./foldShape.ts";
import type { HeldCells } from "./terminalInput/composition.ts";
import { canPanTerminalGrid, forwardWheel } from "./terminalWheel.ts";
import { viewRows, type ScreenCell, type ScreenLine, type ScreenRows } from "./terminalScreen.ts";
import { GHOSTTY_DREW_EVENT } from "./ghostty/viewMoved.ts";
import { drawnGlyph } from "./ghostty/glyphBox.ts";
import { addressIn } from "./terminalSelection/webLinks.ts";

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
const CUBE = [0, 95, 135, 175, 215, 255];
const HEX_BYTE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const hex = (value: number): string => HEX_BYTE[value & 255]!;
// Precomputed sRGB channel linear luminance for 0..255 (eliminates Math.pow per contrast check).
const SRGB_LUM = Float64Array.from({ length: 256 }, (_, value) => {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
const COLOR_CACHE_MAX = 4096;
const readableCache = new Map<number, Map<string, Map<string, string>>>();
let readableCacheSize = 0;
const dimmedCache = new Map<number, Map<string, Map<string, string>>>();
let dimmedCacheSize = 0;

/** A 256-colour palette index as CSS: the theme's sixteen colours (DEFAULT_DARK_ANSI where it names none), then xterm's 6x6x6 cube and grey ramp. */
export function paletteColor(index: number, theme: RendererTheme): string {
  if (index < 16) return theme[ANSI[index]!] ?? DEFAULT_DARK_ANSI[index]!;
  if (index < 232) {
    const cube = index - 16;
    return `#${hex(CUBE[Math.floor(cube / 36)]!)}${hex(CUBE[Math.floor(cube / 6) % 6]!)}${hex(CUBE[cube % 6]!)}`;
  }
  return `#${hex(8 + (index - 232) * 10).repeat(3)}`;
}

type CellColor = { index: number } | { css: string } | null;
const colorOf = (isDefault: boolean, isRgb: boolean, value: number): CellColor =>
  isDefault ? null : isRgb ? { css: `#${value.toString(16).padStart(6, "0")}` } : { index: value };
const cssOf = (color: CellColor, theme: RendererTheme): string | null => color === null ? null : "css" in color ? color.css : paletteColor(color.index, theme);

type Rgb = [number, number, number];
const hexDigit = (code: number): number =>
  code >= 48 && code <= 57 ? code - 48 : code >= 97 && code <= 102 ? code - 87 : code >= 65 && code <= 70 ? code - 55 : -1;
const rgbOf = (color: string): Rgb | null => {
  const len = color.length;
  if (color.charCodeAt(0) !== 35) return null;
  if (len === 7) {
    const r1 = hexDigit(color.charCodeAt(1)), r2 = hexDigit(color.charCodeAt(2));
    const g1 = hexDigit(color.charCodeAt(3)), g2 = hexDigit(color.charCodeAt(4));
    const b1 = hexDigit(color.charCodeAt(5)), b2 = hexDigit(color.charCodeAt(6));
    if ((r1 | r2 | g1 | g2 | b1 | b2) < 0) return null;
    return [(r1 << 4) | r2, (g1 << 4) | g2, (b1 << 4) | b2];
  }
  if (len === 4) {
    const r = hexDigit(color.charCodeAt(1)), g = hexDigit(color.charCodeAt(2)), b = hexDigit(color.charCodeAt(3));
    if ((r | g | b) < 0) return null;
    return [(r << 4) | r, (g << 4) | g, (b << 4) | b];
  }
  return null;
};
// WCAG relative luminance and contrast ratio, as xterm's minimumContrastRatio measures them
const luminance = (rgb: Rgb): number => 0.2126 * SRGB_LUM[rgb[0]]! + 0.7152 * SRGB_LUM[rgb[1]]! + 0.0722 * SRGB_LUM[rgb[2]]!;
const contrastFromLum = (la: number, lb: number): number => la >= lb ? (la + 0.05) / (lb + 0.05) : (lb + 0.05) / (la + 0.05);
const contrast = (a: Rgb, b: Rgb): number => contrastFromLum(luminance(a), luminance(b));

export function contrastRatio(a: string, b: string): number | null {
  const first = rgbOf(a);
  const second = rgbOf(b);
  return first && second ? contrast(first, second) : null;
}

const isAchromatic = (c: Rgb): boolean => c[0] === c[1] && c[1] === c[2];
const rgbHex = (c: Rgb): string => `#${HEX_BYTE[c[0]]!}${HEX_BYTE[c[1]]!}${HEX_BYTE[c[2]]!}`;

/** Projects OKLab `(L, a, b)` into sRGB by preserving hue and maximizing in-gamut chroma at lightness `L`. */
function inGamutLab(L: number, a: number, b: number): Rgb {
  const fit = (scale: number) => fromLab([L, a * scale, b * scale]);
  const full = fit(1);
  if (full[0] >= 0 && full[0] <= 255 && full[1] >= 0 && full[1] <= 255 && full[2] >= 0 && full[2] <= 255) {
    return [Math.round(full[0]), Math.round(full[1]), Math.round(full[2])];
  }
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const c = fit(mid);
    if (c[0] >= 0 && c[0] <= 255 && c[1] >= 0 && c[1] <= 255 && c[2] >= 0 && c[2] <= 255) lo = mid;
    else hi = mid;
  }
  const c = fit(lo);
  return [
    Math.round(Math.max(0, Math.min(255, c[0]))),
    Math.round(Math.max(0, Math.min(255, c[1]))),
    Math.round(Math.max(0, Math.min(255, c[2]))),
  ];
}

export function readableColor(fg: string, bg: string, ratio: number): string {
  if (ratio <= 1) return fg;
  let byBg = readableCache.get(ratio);
  let byFg = byBg?.get(bg);
  if (byFg !== undefined) {
    const hit = byFg.get(fg);
    if (hit !== undefined) return hit;
  }
  const from = rgbOf(fg);
  const under = rgbOf(bg);
  let result: string;
  if (!from || !under) {
    result = fg;
  } else {
    const underLum = luminance(under);
    if (contrastFromLum(luminance(from), underLum) >= ratio) {
      result = fg;
    } else if (isAchromatic(from)) {
      const toward = (target: number): string | null => {
        const [r0, g0, b0] = from;
        for (let step = 1; step <= 10; step++) {
          const t = step / 10;
          const r = Math.round(r0 + (target - r0) * t);
          const g = Math.round(g0 + (target - g0) * t);
          const b = Math.round(b0 + (target - b0) * t);
          if (contrastFromLum(0.2126 * SRGB_LUM[r]! + 0.7152 * SRGB_LUM[g]! + 0.0722 * SRGB_LUM[b]!, underLum) >= ratio) {
            return `#${HEX_BYTE[r]!}${HEX_BYTE[g]!}${HEX_BYTE[b]!}`;
          }
        }
        return null;
      };
      const first = underLum < 0.5 ? 255 : 0;
      result = toward(first) ?? toward(255 - first)
        ?? (contrastFromLum(1, underLum) >= contrastFromLum(0, underLum) ? "#ffffff" : "#000000");
    } else {
      // Perceptual OKLab lightness search: preserves hue and vivid chroma instead of washing colors toward white/black.
      const [L0, a0, b0] = lab(from);
      const [bgL] = lab(under);
      const search = (lighter: boolean): string | null => {
        const endLum = lighter ? 1 : 0;
        if (contrastFromLum(endLum, underLum) < ratio) return null;
        let lo = lighter ? Math.max(L0, bgL) : Math.min(L0, bgL);
        let hi = lighter ? 1 : 0;
        let best: Rgb = lighter ? [255, 255, 255] : [0, 0, 0];
        for (let i = 0; i < 14; i++) {
          const mid = (lo + hi) / 2;
          const candidate = inGamutLab(mid, a0, b0);
          if (contrastFromLum(luminance(candidate), underLum) >= ratio) {
            best = candidate;
            hi = mid;
          } else {
            lo = mid;
          }
        }
        return rgbHex(best);
      };
      const firstLighter = underLum < 0.5;
      result = search(firstLighter) ?? search(!firstLighter)
        ?? (contrastFromLum(1, underLum) >= contrastFromLum(0, underLum) ? "#ffffff" : "#000000");
    }
  }
  if (readableCacheSize >= COLOR_CACHE_MAX) { readableCache.clear(); readableCacheSize = 0; byBg = undefined; byFg = undefined; }
  if (byBg === undefined) { byBg = new Map(); readableCache.set(ratio, byBg); }
  if (byFg === undefined) { byFg = new Map(); byBg.set(bg, byFg); }
  byFg.set(fg, result);
  readableCacheSize++;
  return result;
}

/** `fg` faded halfway toward `bg` (as SGR 2's 50% alpha draws it over `bg`, preserving perceptual hue in OKLab), then lifted to `ratio` against `bg`. */
export function dimmedColor(fg: string, bg: string, ratio = 4.5): string {
  let byBg = dimmedCache.get(ratio);
  let byFg = byBg?.get(bg);
  if (byFg !== undefined) {
    const hit = byFg.get(fg);
    if (hit !== undefined) return hit;
  }
  let normalizedBg = bg;
  // a background read back from an element's style comes serialized, as rgb(r, g, b)
  if (normalizedBg.charCodeAt(0) !== 35) {
    const serialized = /^rgba?\(\s*(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})(?:,\s*1(?:\.0+)?)?\s*\)$/i.exec(normalizedBg);
    if (serialized) normalizedBg = `#${hex(Math.min(Number(serialized[1]), 255))}${hex(Math.min(Number(serialized[2]), 255))}${hex(Math.min(Number(serialized[3]), 255))}`;
  }
  const from = rgbOf(fg);
  const under = rgbOf(normalizedBg);
  let result: string;
  if (!from || !under) {
    result = `color-mix(in srgb, ${fg} 50%, transparent)`;
  } else if (isAchromatic(from) && isAchromatic(under)) {
    const mid = Math.round((from[0] + under[0]) / 2);
    result = readableColor(`#${HEX_BYTE[mid]!}${HEX_BYTE[mid]!}${HEX_BYTE[mid]!}`, normalizedBg, ratio);
  } else {
    const [fL, fa, fb] = lab(from);
    const [bL, ba, bb] = lab(under);
    // Fade lightness halfway toward bg while softening chroma gently so dimmed hues remain distinct and non-muddy.
    const dimmed = inGamutLab((fL + bL) / 2, fa * 0.65 + ba * 0.35, fb * 0.65 + bb * 0.35);
    result = readableColor(rgbHex(dimmed), normalizedBg, ratio);
  }
  if (dimmedCacheSize >= COLOR_CACHE_MAX) { dimmedCache.clear(); dimmedCacheSize = 0; byBg = undefined; byFg = undefined; }
  if (byBg === undefined) { byBg = new Map(); dimmedCache.set(ratio, byBg); }
  if (byFg === undefined) { byFg = new Map(); byBg.set(bg, byFg); }
  byFg.set(fg, result);
  dimmedCacheSize++;
  return result;
}

export function cellStyle(cell: ScreenCell, theme: RendererTheme, minimumContrast = 4.5, decorated = true): string {
  const bold = cell.isBold() !== 0;
  let fgColor = colorOf(cell.isFgDefault(), cell.isFgRGB(), cell.getFgColor());
  let bgColor = colorOf(cell.isBgDefault(), cell.isBgRGB(), cell.getBgColor());
  // as xterm draws a cell: inverse swaps the colours first (a default one standing for the theme's), then bold
  // draws a foreground of the first eight colours in its bright form (drawBoldTextInBrightColors)
  if (cell.isInverse() !== 0) {
    [fgColor, bgColor] = [bgColor ?? (theme.background ? { css: theme.background } : null), fgColor ?? (theme.foreground ? { css: theme.foreground } : null)];
  }
  if (bold && fgColor !== null && "index" in fgColor && fgColor.index < 8) fgColor = { index: fgColor.index + 8 };
  let fg = cssOf(fgColor, theme);
  const bg = cssOf(bgColor, theme);
  const text = fg ?? theme.foreground;
  const under = bg ?? theme.background;
  if (fg !== null || bg !== null) {
    if (text && under) {
      const readable = readableColor(text, under, minimumContrast);
      if (fg !== null || readable !== text) fg = readable;
    }
  }
  let style = "";
  if (cell.isInvisible() !== 0) style += "color:transparent;";
  else if (cell.isDim() !== 0) {
    const baseFg = fg ?? theme.foreground;
    const dim = baseFg && under && (minimumContrast > 1 || theme.background !== undefined)
      ? dimmedColor(baseFg, under, Math.max(minimumContrast, 4.5))
      : `color-mix(in srgb, ${baseFg ?? "currentColor"} 50%, transparent)`;
    style += `color:${dim};`;
  }
  else if (fg) style += `color:${fg};`;
  if (bg) style += `background:${bg};`;
  if (bold) style += "font-weight:bold;";
  if (cell.isItalic() !== 0) style += "font-style:italic;";
  const lines = [cell.isUnderline() !== 0 ? "underline" : "", cell.isStrikethrough() !== 0 ? "line-through" : "", cell.isOverline() !== 0 ? "overline" : ""].filter(Boolean);
  if (decorated && lines.length > 0) style += `text-decoration:${lines.join(" ")};`;
  return style;
}

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isKittyPlaceholder = (text: string): boolean => text.startsWith("\u{10eeee}");
/** a cell's text as a folded row draws it: a Kitty graphics placeholder is the image layer's, a blank here */
const drawnText = (cell: ScreenCell): string => {
  const chars = cell.getChars();
  return isKittyPlaceholder(chars) ? " " : drawnGlyph(chars) || " ";
};
const run = (text: string, style: string): string => !text ? "" : style ? `<span style="${style}">${escapeHtml(text)}</span>` : escapeHtml(text);
const blank = (cell: ScreenCell): boolean => {
  const ch = cell.getChars();
  return (ch === "" || ch === " " || isKittyPlaceholder(ch)) && cell.isBgDefault() && cell.isInverse() === 0;
};

/**
 * `rows` with `held` in its cells, as the grid's renderer has it there (ghostty/renderer.ts withGuesses): each letter in
 * the look of the cell it covers, without what a program marks its own cursor or the hint in an empty field with.
 */
function withHeld(rows: ScreenRows, held: HeldCells): ScreenRows {
  return { ...rows, cursorX: held.cursor.x, cursorY: held.cursor.y, getLine: (at) => {
    const line = rows.getLine(at), cells = held.rows.get(at - rows.baseY);
    if (!line || !cells) return line;
    const letters = new Map<number, { text: string; width: number }>();
    for (const { x, text, wide } of cells) {
      letters.set(x, { text, width: wide ? 2 : 1 });
      if (wide) letters.set(x + 1, { text: "", width: 0 });
    }
    return { ...line, getCell: (x, into) => {
      const cell = line.getCell(x, into), letter = letters.get(x);
      return !cell || !letter ? cell : Object.assign(Object.create(cell) as ScreenCell, { getChars: () => letter.text, getWidth: () => letter.width, isDim: () => 0, isInverse: () => 0 });
    } };
  } };
}

export interface FoldCursor { x: number; shape: "block" | "outline" | "bar" | "underline" | "none" }

export const FOLD_CURSOR_CLASS = "terminal-fold-cursor";

const cursorStyle = (shape: FoldCursor["shape"], theme: RendererTheme): string => {
  const color = theme.cursor ?? theme.foreground ?? "currentColor";
  if (shape === "block") return `background:${color};color:${theme.cursorAccent ?? theme.background ?? "inherit"};`;
  if (shape === "outline") return `box-shadow:inset 0 0 0 1px ${color};`;
  if (shape === "bar") return `box-shadow:inset 2px 0 0 ${color};`;
  if (shape === "underline") return `box-shadow:inset 0 -2px 0 ${color};`;
  return "";
};

/**
 * One grid row as HTML, its cells grouped in runs drawn alike, without the blank cells it ends with:
 * herdr pads every row to the grid's width, and folded those would add an empty line to each row.
 * `scratch` is a cell to read into (xterm reuses it for every getCell). `cursor`, on the cursor's row:
 * its cell is drawn on its own (FOLD_CURSOR_CLASS), the blank cells up to it included; past the last
 * column (a write that filled the row, waiting to wrap) it stands on the last cell, as xterm draws it.
 */
export function rowHtml(line: ScreenLine, cols: number, theme: RendererTheme, scratch: ScreenCell, minimumContrast = 1, cursor: FoldCursor | null = null): string {
  return cellsHtml(line, 0, endOf(line, cols, scratch, cursor), cols, theme, scratch, minimumContrast, cursor);
}

const cursorColumn = (cursor: FoldCursor | null, cols: number): number => cursor === null || cursor.x < 0 ? -1 : Math.min(cursor.x, cols - 1);

/** The column after the last cell that shows something. `goesOn`: the next row is the rest of this one, and a space between them counts. */
export function endOf(line: ScreenLine, cols: number, scratch: ScreenCell, cursor: FoldCursor | null, goesOn = false): number {
  let end = 0;
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x, scratch);
    if (!cell) break;
    if (!blank(cell) || (goesOn && cell.getChars())) end = x + Math.max(1, cell.getWidth());
  }
  return Math.max(end, cursorColumn(cursor, cols) + 1);
}

/** `aligned`: a wide letter is as wide as two of the others, whatever the font makes of it, for what stands behind it in a table. */
function cellsHtml(line: ScreenLine, from: number, end: number, cols: number, theme: RendererTheme, scratch: ScreenCell, minimumContrast: number, cursor: FoldCursor | null, aligned = false): string {
  const at = cursorColumn(cursor, cols);
  let html = "";
  let text = "";
  let style = "";
  for (let x = from; x < end; x++) {
    const cell = line.getCell(x, scratch);
    if (!cell) break;
    if (cell.getWidth() === 0) continue;
    const drawn = drawnText(cell);
    const next = cellStyle(cell, theme, minimumContrast, !isKittyPlaceholder(cell.getChars()));
    if (cursor !== null && x <= at && at < x + Math.max(1, cell.getWidth())) {
      html += run(text, style);
      const drawnStyle = next + cursorStyle(cursor.shape, theme);
      html += `<span class="${FOLD_CURSOR_CLASS}"${drawnStyle ? ` style="${drawnStyle}"` : ""}>${escapeHtml(drawn)}</span>`;
      text = "";
      style = next;
      continue;
    }
    if (aligned && cell.getWidth() === 2) {
      html += `${run(text, style)}<span class="terminal-fold-double"${next ? ` style="${next}"` : ""}>${escapeHtml(drawn)}</span>`;
      text = "";
      style = next;
      continue;
    }
    if (next !== style) {
      html += run(text, style);
      text = "";
      style = next;
    }
    text += drawn;
  }
  return html + run(text, style);
}

/** A row in its shape, with all its cells in their order. */
function shapedHtml(shape: RowShape, used: number, end: number, cells: (from: number, to: number) => string): string {
  if (shape.gives) {
    let html = "", at = 0;
    // a coloured row goes on to its end behind the last sign
    for (const [from, to] of end > used ? [...shape.gives, [used, end] as const] : shape.gives) {
      html += `<span>${cells(at, from)}</span><span class="gives" style="flex-grow:${to - from}">${cells(from, to)}</span>`;
      at = to;
    }
    return `<div class="terminal-fold-one">${html}<span>${cells(at, end)}</span></div>`;
  }
  const { hang = 0, until = end } = shape, rest = cells(hang, until) + (until < end ? `<span hidden>${cells(until, end)}</span>` : "");
  return hang ? `<div class="terminal-fold-hangs" style="--hang:${hang}"><span>${cells(0, hang)}</span>${rest}</div>` : rest;
}

const trimUrl = (url: string): string => {
  for (;;) {
    const last = url.at(-1);
    const extra = last === ")" && url.split(")").length > url.split("(").length;
    if (!extra && !(last !== undefined && ",.;:!?'\"]}".includes(last))) return url;
    url = url.slice(0, -1);
  }
};

export function webLinkAt(text: string, offset: number): { url: string; start: number; end: number } | null {
  const search = /https?:\/\/[^\s<>"'`]+/gi;
  for (let match = search.exec(text); match; match = search.exec(text)) {
    const url = trimUrl(addressIn(trimUrl(match[0])));
    if (url.length < match[0].length && url.length > 0) search.lastIndex = match.index + url.length;
    if (offset >= match.index && offset < match.index + url.length) return { url, start: match.index, end: match.index + url.length };
  }
  return null;
}

export function columnAt(line: ScreenLine, cols: number, offset: number, scratch: ScreenCell): number {
  let at = 0;
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x, scratch);
    if (!cell) break;
    if (cell.getWidth() === 0) continue;
    at += drawnText(cell).length;
    if (offset < at) return x;
  }
  return -1;
}

export interface TerminalFold {
  readonly active: boolean;
  sync(): void;
  cursorBottom(): number | null;
  /** The lower edges of the line the cursor is on, which may be one of several of its row, and of another row. */
  edges(row: number): { cursor: number; row: number } | null;
  /** Where the cells `from` up to `to` of a row of the screen are drawn: a box for each line they were broken into. `reveal`: a table that shows others moves to them. */
  boxesOf(row: number, from: number, to: number, reveal: boolean): DOMRect[];
  dispose(): void;
}

export type FoldLinkTarget = { url: string } | { row: number; col: number };

export interface TerminalFoldOptions {
  /** the grid is not this browser's to size: a mirror, a grid it watches, or one held at another device's size */
  foreign: () => boolean;
  wrap: () => boolean;
  onWide: (wide: boolean) => void;
  onDrawn: () => void;
  onTap: () => void;
  onLink: (target: FoldLinkTarget, event: MouseEvent) => boolean;
  onPan: () => void;
  /** Rules, boxes, lists, bars and tables are drawn for the width there is (foldShape.ts), and not broken as text. */
  shapes?: boolean;
}

const element = (name: string): HTMLDivElement => Object.assign(document.createElement("div"), { className: name });
const hasOnly = (parent: HTMLElement, children: readonly HTMLElement[]): boolean => parent.children.length === children.length && children.every((child, i) => parent.children[i] === child);

type CaretDocument = Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
const caretAt = (x: number, y: number): { node: Node; offset: number } | null => {
  const doc = document as CaretDocument;
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
};

export function createTerminalFold(term: GhosttyTerminal, host: HTMLElement, { foreign, wrap, onWide, onDrawn, onTap, onLink, onPan, shapes = false }: TerminalFoldOptions): TerminalFold {
  const view = element("terminal-fold");
  view.setAttribute("aria-hidden", "true");
  const rows: HTMLDivElement[] = [];
  const drawn: string[] = [];
  // the rows of a table move sideways together, and it stays where it was moved to while other rows come and go
  let wide: readonly boolean[] = [];
  const tables: HTMLDivElement[] = [];
  let held: string[][] = [];
  const probe = element("terminal-fold-probe");
  probe.innerHTML = `<span>${"0".repeat(16)}</span>`;
  // the rows drawn: libghostty's while it holds the screen (terminalScreen.ts viewRows), and what is typed into them
  const reader = (): ScreenRows => term.heldCells ? withHeld(viewRows(term), term.heldCells) : viewRows(term);
  let active = false;

  const screen = (): HTMLElement | null => term.element?.querySelector<HTMLElement>(".xterm-screen") ?? null;
  const wider = (): boolean => {
    const grid = screen();
    if (!grid || !term.element || host.clientWidth === 0) return false;
    const style = getComputedStyle(term.element);
    return grid.offsetWidth + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) > host.clientWidth + 1;
  };
  const cursorRow = (): HTMLDivElement | undefined => rows[Math.min(viewRows(term).cursorY, rows.length - 1)];
  const cursorBottom = (): number | null => {
    const row = cursorRow();
    return active && row ? view.offsetTop + row.offsetTop + row.offsetHeight : null;
  };
  // The hidden grid holds xterm's input: its helper textarea, and an IME's preedit where the rows do not draw
  // it, stand at the grid's cursor, and the input bounds keep them inside the part of the grid in view. Folded
  // rows are taller than the grid, so the grid moves down with them until its cursor's row lies on the folded
  // one: an input method opens its window where the text it adds will show. It never reaches past the folded
  // rows' end. Where the cursor's cell is drawn the grid moves down to the folded line it is on and sideways to
  // its column, so the input stands on it even in an earlier part of a long folded row. A cursor that is hidden
  // counts too: agents that draw one of their own keep it on that cell. Sideways it scrolls within .xterm
  // (overflow hidden, as wide as the mount) as far as that goes, and moves by `left` for the rest: moved by
  // `left` alone, .xterm's box would leave the input outside its own clip, and the browser would scroll it back.
  // It moves by `top` (.xterm is relative), not a transform: a transform would make the grid a stacking
  // context, and the preedit (xterm's helpers, z-index 5) would go under the folded rows drawn after it.
  /** the lower edge of the folded line the cursor is on */
  let cursorLine = 0;
  const align = (): void => {
    const xterm = term.element;
    const grid = screen();
    const row = cursorRow();
    if (!xterm || !grid || !row || term.rows === 0 || term.cols === 0) return;
    const gridRect = grid.getBoundingClientRect();
    const line = grid.offsetHeight / term.rows;
    // the preedit and xterm's helper textarea stand at xterm's own cursor
    const { cursorX, cursorY } = term.buffer.active;
    const gridCursorBottom = gridRect.top - xterm.getBoundingClientRect().top + (cursorY + 1) * line;
    let target = view.offsetTop + row.offsetTop + row.offsetHeight;
    let scroll = 0;
    let left = 0;
    // xterm's input stands on the last column while the cursor waits to wrap past it
    const column = Math.min(cursorX, term.cols - 1);
    const [rect] = boxesOf(cursorY, column, column + 1, false);
    if (rect) {
      const foldLine = parseFloat(view.style.getPropertyValue("--fold-line")) || line;
      const segment = Math.max(0, Math.floor((rect.top + rect.height / 2 - row.getBoundingClientRect().top) / foldLine));
      target = view.offsetTop + row.offsetTop + Math.min(row.offsetHeight, (segment + 1) * foldLine);
      const needed = gridRect.left - (parseFloat(xterm.style.left) || 0) + xterm.scrollLeft + column * grid.offsetWidth / term.cols - rect.left;
      scroll = Math.max(0, Math.min(needed, xterm.scrollWidth - xterm.clientWidth));
      left = scroll - needed;
    }
    cursorLine = target;
    const base = xterm.offsetTop - (parseFloat(xterm.style.top) || 0);
    const most = view.offsetTop + view.offsetHeight - (base + xterm.offsetHeight);
    const shift = Math.max(0, Math.min(most, target - (base + gridCursorBottom)));
    xterm.style.top = shift > 0 ? `${Math.round(shift)}px` : "";
    if (Math.abs(xterm.scrollLeft - scroll) >= 1) xterm.scrollLeft = scroll;
    xterm.style.left = Math.round(left) !== 0 ? `${Math.round(left)}px` : "";
  };
  /** Puts the rows of each table in a box of its own, and takes them out again. */
  const gather = (texts: readonly string[]): void => {
    const parts: HTMLElement[] = [probe], inside: HTMLElement[][] = [], before = held;
    held = [];
    for (const [y, row] of rows.entries()) {
      if (!wide[y]) { parts.push(row); continue; }
      if (!wide[y - 1]) { parts.push(tables[inside.length] ??= element("terminal-fold-table")); inside.push([]); held.push([]); }
      inside.at(-1)!.push(row);
      held.at(-1)!.push(texts[y]!);
    }
    if (hasOnly(view, parts) && inside.every((children, i) => hasOnly(tables[i]!, children))) return;
    const moved = tables.map(({ scrollLeft }) => scrollLeft);
    view.replaceChildren(...parts);
    for (const [i, children] of inside.entries()) {
      tables[i]!.replaceChildren(...children);
      // the one it has most rows in common with: another may have the same lines, and the same head
      const common = before.map((texts) => texts.filter((text) => /[\p{L}\p{N}]/u.test(text) && held[i]!.includes(text)).length), most = Math.max(0, ...common);
      tables[i]!.scrollLeft = most ? moved[common.indexOf(most)]! : 0;
    }
  };
  const draw = (start: number, end: number): void => {
    const theme = term.options.theme ?? {};
    const grid = screen();
    view.style.fontFamily = term.options.fontFamily ?? "";
    view.style.fontSize = `${term.options.fontSize ?? 14}px`;
    if (grid && term.rows > 0) view.style.setProperty("--fold-line", `${grid.offsetHeight / term.rows}px`);
    view.style.color = theme.foreground ?? "";
    view.style.background = theme.background ?? "";
    while (rows.length < term.rows) {
      const row = element("terminal-fold-row");
      view.append(row);
      rows.push(row);
      drawn.push("");
    }
    while (rows.length > term.rows) {
      rows.pop()!.remove();
      drawn.pop();
    }
    const buffer = reader();
    const scratch = buffer.getNullCell();
    const shape = term.cursorShape();
    const cursorY = buffer.baseY + buffer.cursorY - buffer.viewportY;
    const lineAt = (y: number): ScreenLine | undefined => buffer.getLine(buffer.viewportY + y);
    const cursorAt = (y: number): FoldCursor | null => shape !== null && y === cursorY ? { x: buffer.cursorX, shape } : null;
    const contrast = term.options.minimumContrastRatio ?? 1;
    let texts: string[] = [], shaped: RowShape[] = [];
    if (shapes) {
      if (!probe.isConnected) view.prepend(probe);
      const cell = probe.firstElementChild!.getBoundingClientRect().width / 16;
      view.style.setProperty("--fold-cell", `${cell}px`);
      // nothing is measured in a box that is not shown
      const room = Math.floor(probe.getBoundingClientRect().width / cell + 0.01) || term.cols;
      texts = rows.map((_, y) => { const line = lineAt(y); return line ? sketch(line, term.cols, scratch, cursorAt(y)?.x) : ""; });
      shaped = texts.map((text, y) => shapeOf(text, term.cols, room, texts[y - 1], texts[y + 1]));
      wide = shaped.map((shape) => shape.wide === true);
      // what stands above and under a row is part of its shape
      [start, end] = [0, term.rows - 1];
    }
    for (let y = Math.max(0, start); y <= Math.min(end, term.rows - 1); y++) {
      const line = lineAt(y), cursor = cursorAt(y);
      const html = !line ? "" : !shapes ? rowHtml(line, term.cols, theme, scratch, contrast, cursor)
        : shapedHtml(shaped[y]!, texts[y]!.trimEnd().length, endOf(line, term.cols, scratch, cursor, lineAt(y + 1)?.isWrapped), (from, to) => cellsHtml(line, from, to, term.cols, theme, scratch, contrast, cursor, wide[y]));
      if (html === drawn[y]) continue;
      drawn[y] = html;
      rows[y]!.innerHTML = html;
    }
    if (shapes) gather(texts);
    align();
    onDrawn();
  };
  const sync = (): void => {
    const wide = foreign() && wider();
    onWide(wide);
    const next = wide && wrap();
    if (next === active) {
      if (active) draw(0, term.rows - 1);
      return;
    }
    active = next;
    host.toggleAttribute("data-folded", active);
    if (active) {
      host.scrollLeft = 0;
      host.append(view);
      draw(0, term.rows - 1);
      return;
    }
    view.remove();
    view.replaceChildren();
    rows.length = 0;
    drawn.length = 0;
    if (term.element) { term.element.style.top = ""; term.element.style.left = ""; term.element.scrollLeft = 0; }
    // the grid is what the screen shows again
    onDrawn();
  };
  // xterm draws only the rows a write changed: those are redrawn here too, after it
  const rendered = term.onRender(({ start, end }) => {
    if (!active) return;
    if (!foreign() || !wrap()) sync();
    else draw(start, end);
  });
  // libghostty's rows change where it says, not where xterm's write did (a resize lays the two out apart): the fold
  // draws every row again after a frame of libghostty's, writing only those whose HTML changed
  const ghosttyDrew = (): void => { if (active && foreign() && wrap()) draw(0, term.rows - 1); };
  host.addEventListener(GHOSTTY_DREW_EVENT, ghosttyDrew);
  const resized = term.onResize(() => sync());
  const measured = new ResizeObserver(() => sync());
  const grid = screen();
  if (grid) measured.observe(grid);
  // how much fits is the shapes' own business; text wraps by itself
  if (shapes) measured.observe(probe);
  const textAt = (x: number, y: number): { row: number; offset: number; text: string; node: Text } | null => {
    const caret = caretAt(x, y);
    if (!caret || !(caret.node instanceof Text)) return null;
    const row = caret.node.parentElement?.closest(".terminal-fold-row");
    const index = row ? rows.indexOf(row as HTMLDivElement) : -1;
    if (!row || index < 0) return null;
    // the caret falls between characters: on a glyph's right half it is after it, so the glyph is the one before
    const node = caret.node;
    const holds = (at: number): boolean => {
      if (at < 0 || at >= node.data.length) return false;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, Math.min(node.data.length, at + (/[\uD800-\uDBFF]/.test(node.data[at]!) ? 2 : 1)));
      return [...range.getClientRects()].some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
    };
    const at = holds(caret.offset) ? caret.offset : holds(caret.offset - 1) ? caret.offset - 1 : caret.offset;
    let offset = 0;
    for (let walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), text = walker.nextNode(); text && text !== node; text = walker.nextNode()) offset += (text as Text).data.length;
    return { row: index, offset: offset + at, text: row.textContent ?? "", node };
  };
  const rangeIn = (row: HTMLElement, start: number, end: number): Range | null => {
    const range = document.createRange();
    let at = 0;
    let started = false;
    for (let walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      if (!started && start < at + text.data.length) { range.setStart(text, start - at); started = true; }
      if (started && end <= at + text.data.length) { range.setEnd(text, end - at); break; }
      at += text.data.length;
    }
    return started ? range : null;
  };
  const onText = (row: number, start: number, end: number, x: number, y: number): boolean =>
    [...rangeIn(rows[row]!, start, end)?.getClientRects() ?? []].some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
  const tap = (event: MouseEvent): void => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode && view.contains(selection.anchorNode)) return;
    const hit = textAt(event.clientX, event.clientY);
    if (hit) {
      const buffer = reader();
      const scratch = buffer.getNullCell();
      const line = buffer.getLine(buffer.viewportY + hit.row);
      const col = line ? columnAt(line, term.cols, hit.offset, scratch) : -1;
      if (col >= 0 && onText(hit.row, hit.offset, hit.offset + 1, event.clientX, event.clientY) && onLink({ row: hit.row, col }, event)) return;
      let { text, offset } = hit;
      // an address the program's own width broke is whole again
      const goesOn = (y: number): boolean => shapes && buffer.getLine(buffer.viewportY + y)?.isWrapped === true;
      for (let y = hit.row; y > 0 && goesOn(y); y--) { const before = rows[y - 1]!.textContent ?? ""; text = before + text; offset += before.length; }
      for (let y = hit.row + 1; y < rows.length && goesOn(y); y++) text += rows[y]!.textContent ?? "";
      const web = webLinkAt(text, offset);
      if (web && onText(hit.row, hit.offset, hit.offset + 1, event.clientX, event.clientY) && onLink({ url: web.url }, event)) return;
    }
    onTap();
  };
  const boxesOf = (y: number, from: number, to: number, reveal: boolean): DOMRect[] => {
    const buffer = reader(), scratch = buffer.getNullCell(), line = buffer.getLine(buffer.viewportY + y), row = rows[y];
    if (!line || !row) return [];
    const offsetOf = (column: number): number => {
      let at = 0;
      for (let x = 0; x < column; x++) {
        const cell = line.getCell(x, scratch);
        if (cell && cell.getWidth() > 0) at += drawnText(cell).length;
      }
      return at;
    };
    const range = rangeIn(row, offsetOf(from), offsetOf(to)), table = row.closest(".terminal-fold-table");
    if (!range || !table) return [...range?.getClientRects() ?? []];
    // a table shows only a part of its rows
    const { left, right, width } = table.getBoundingClientRect(), [first] = range.getClientRects();
    if (reveal && first && (first.left < left || first.right > right)) table.scrollLeft += first.left - left - width / 4;
    return [...range.getClientRects()].map((box) => new DOMRect(Math.max(left, box.left), box.top, Math.min(right, box.right) - Math.max(left, box.left), box.height)).filter(({ width }) => width > 0);
  };
  // xterm's wheel handler is on the grid, which the view covers: the folded rows pan in the host while
  // they can, and past their edge the wheel goes on to xterm, which scrolls the mirror's history
  const wheel = (event: WheelEvent): void => {
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && (event.target as Element).closest(".terminal-fold-table")) return;
    if (canPanTerminalGrid(host, event.deltaY)) {
      onPan();
      return;
    }
    event.preventDefault();
    if (term.element) forwardWheel(term.element, event);
  };
  /** Maps a DOM selection inside a folded row back to original buffer text when paint-time U+FE0E was added. */
  const offsetIn = (row: HTMLElement, target: Node, offset: number): number => {
    const probe = document.createRange();
    probe.setStart(row, 0);
    probe.setEnd(target, offset);
    return probe.toString().length;
  };
  const copiedRow = (row: HTMLElement, part: Range, line: ScreenLine | undefined, scratch: ScreenCell): string => {
    const text = part.toString();
    if (!text.includes("\ufe0e") || !line) return text;
    const start = offsetIn(row, part.startContainer, part.startOffset), end = start + text.length;
    let at = 0, out = "";
    for (let x = 0; x < term.cols && at < end; x++) {
      const cell = line.getCell(x, scratch);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars(), orig = isKittyPlaceholder(chars) ? " " : chars || " ", drawn = drawnGlyph(orig);
      if (at + drawn.length > start) out += orig === drawn ? drawn.slice(Math.max(0, start - at), Math.min(drawn.length, end - at)) : orig;
      at += drawn.length;
    }
    return out;
  };
  /** What is marked in the rows, as they are in the grid: a row the program broke itself is one line again. */
  const copy = (event: ClipboardEvent): void => {
    const selection = document.getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!active || !range || range.collapsed || !view.contains(range.commonAncestorContainer)) return;
    if (!shapes && !range.toString().includes("\ufe0e")) return;
    const buffer = reader(), scratch = buffer.getNullCell(), lines: string[] = [];
    for (const [y, row] of rows.entries()) {
      if (!range.intersectsNode(row)) continue;
      const part = document.createRange();
      part.selectNodeContents(row);
      if (row.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
      if (row.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
      const line = buffer.getLine(buffer.viewportY + y), goesOn = lines.length > 0 && line?.isWrapped === true;
      // the mark ends before this row
      if (lines.length > 0 && part.collapsed && row.textContent) continue;
      lines.push((goesOn ? lines.pop()! : "") + copiedRow(row, part, line, scratch));
    }
    event.clipboardData?.setData("text/plain", lines.map((line) => line.trimEnd()).join("\n"));
    event.preventDefault();
  };
  host.addEventListener("copy", copy);
  view.addEventListener("click", tap);
  view.addEventListener("wheel", wheel, { passive: false });
  return {
    get active() { return active; },
    sync,
    cursorBottom,
    edges: (of) => {
      const row = rows[Math.min(of, rows.length - 1)];
      return active && row ? { cursor: cursorLine, row: view.offsetTop + row.offsetTop + row.offsetHeight } : null;
    },
    boxesOf,
    dispose() {
      rendered.dispose();
      host.removeEventListener(GHOSTTY_DREW_EVENT, ghosttyDrew);
      resized.dispose();
      measured.disconnect();
      view.removeEventListener("click", tap);
      view.removeEventListener("wheel", wheel);
      host.removeEventListener("copy", copy);
      view.remove();
      host.removeAttribute("data-folded");
      if (term.element) { term.element.style.top = ""; term.element.style.left = ""; term.element.scrollLeft = 0; }
    },
  };
}
