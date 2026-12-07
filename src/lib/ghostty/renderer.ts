/**
 * Draws libghostty's rows into a terminal's screen (terminal.ts): one row element a grid row, each a run of styled
 * spans, its Kitty pictures above and below the text, the cursor, and the new lines told to a screen reader. The
 * styling follows the folded mirror's and xterm's own rows (contrast, faint, wide glyphs fitted to their cells).
 */
import { followLateFaces, glyphFit, iconScale, oversizedIcon } from "../terminalGlyphs.ts";
import { dimmedColor, readableColor } from "../terminalFold.ts";
import { isBoxGlyph } from "../terminalBoxGlyphs.ts";
import { STYLE_BOLD, STYLE_FAINT, STYLE_INVERSE, STYLE_INVISIBLE, STYLE_ITALIC, STYLE_STRIKE, STYLE_UNDERLINE_MASK, type GhosttyColors, type GhosttyImage, type GhosttyRun, type GhosttyVt } from "./vt.ts";
import { createNativeScroller, type NativeScrollSync } from "./nativeScroller.ts";

const NEEDS_HTML_ESCAPE = /[&<>"]/;
const escapeHtml = (s: string): string =>
  NEEDS_HTML_ESCAPE.test(s) ? s.replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;")) : s;

/** Nerd Font icons and the like, which a font means to fill one cell (terminalGlyphs.ts oversizedIcon) */
const PRIVATE_USE = /[\ue000-\uf8ff\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/u;
/** Fast code-unit check before running the PUA regex: BMP PUA starts at U+E000 and supplementary PUA uses surrogate pairs (>= 0xD800). */
const mayBePrivateUse = (glyph: string): boolean => {
  const c = glyph.charCodeAt(0);
  if (c >= 0xd800) return PRIVATE_USE.test(glyph);
  return glyph.length > 1 && PRIVATE_USE.test(glyph);
};
/** Kitty graphics Unicode placeholder (U+10EEEE + row/col diacritics); drawn by the image layer, not as text */
const KITTY_PLACEHOLDER = "\u{10eeee}";
const KITTY_PLACEHOLDER_HI = KITTY_PLACEHOLDER.charCodeAt(0);
const isKittyPlaceholder = (glyph: string): boolean => glyph.charCodeAt(0) === KITTY_PLACEHOLDER_HI && glyph.startsWith(KITTY_PLACEHOLDER);
/** Powerline's separators run from the top of the row to the bottom: made smaller, a prompt's coloured segments would not join, so they are only narrowed */
const POWERLINE = /^[\ue0b0-\ue0d7]$/u;
/** Powerline glyphs drawn in their own colour whatever the contrast (xterm's isPowerlineGlyph) */
const POWERLINE_GLYPH = /^[\ue0a4-\ue0d6]$/u;
/** distinct glyphs measured before the measures start over: a long session of ever new graphemes must not grow without end */
const MEASURED_MAX = 4096;
const ANNOUNCED_LINES = 20;

/** the ANSI colours xterm.js 6 draws with wherever the theme names none (the dark palettes name none) */
const DEFAULT_ANSI = ["#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf",
  "#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec"];

export interface RendererTheme {
  foreground?: string; background?: string; cursor?: string; cursorAccent?: string; selectionBackground?: string;
  black?: string; red?: string; green?: string; yellow?: string; blue?: string; magenta?: string; cyan?: string; white?: string;
  brightBlack?: string; brightRed?: string; brightGreen?: string; brightYellow?: string; brightBlue?: string; brightMagenta?: string; brightCyan?: string; brightWhite?: string;
}

export function themeColors(theme: RendererTheme | undefined): GhosttyColors {
  const t = theme ?? {};
  const ansi = [t.black, t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan, t.white,
    t.brightBlack, t.brightRed, t.brightGreen, t.brightYellow, t.brightBlue, t.brightMagenta, t.brightCyan, t.brightWhite]
    .map((color, index) => color || DEFAULT_ANSI[index]!);
  return { foreground: t.foreground ?? "#d4d4d4", background: t.background ?? "#1e1e1e", cursor: t.cursor ?? t.foreground ?? "#d4d4d4", ansi };
}

export interface RendererStyle {
  fontFamily: string;
  fontSize: number;
  fontWeight?: string | number;
  fontWeightBold?: string | number;
  theme?: RendererTheme;
  minimumContrastRatio: number;
}

/** the columns of view row `y` a selection covers, end excluded, or null */
export type RowSelection = (y: number) => readonly [number, number] | null;

/** the lines that are new on `after`, the screen now, against `before`, the screen last told: the shift that matches most rows is the scroll between */
export function newLines(before: readonly string[], after: readonly string[]): string[] {
  const rows = after.length;
  let best = 0;
  let bestMatches = -1;
  for (let shift = 0; shift < rows; shift++) {
    let matches = 0;
    for (let y = 0; y + shift < rows; y++) if (after[y] && before[y + shift] === after[y]) matches++;
    if (matches > bestMatches) { best = shift; bestMatches = matches; }
  }
  return after.filter((line, y) => line && (y >= rows - best || before[y + best] !== line));
}

export interface RowsRenderer {
  readonly layer: HTMLElement;
  /** True while the virtualized native `overflow-y: auto` scroller owns `.ghostty-text`. */
  readonly nativeScrollActive: boolean;
  /** Toggles browser-native compositor scrolling for touch local history. */
  setNativeScroll(enabled: boolean, onUserScroll?: (fromBottom: number, subRow: number) => void): void;
  /** Invalidates pooled native rows (called on terminal reset so previous pane content never lingers). */
  resetNative(): void;
  /**
   * the grid and cell size changed: rows are made again and redrawn. `engineCell` is the cell libghostty was given
   * (device pixels, terminal.ts pixelCell), the unit its picture placements come in; the CSS cell when left out
   */
  fit(cols: number, rows: number, cellW: number, cellH: number, engineCell?: { width: number; height: number }): void;
  /** the font or theme changed: measures start over and every row is drawn again */
  restyle(): void;
  /** draws what changed; true when a row did. `atBottom`: the view shows the screen a program writes to */
  draw(selection: RowSelection, atBottom: boolean, announceNew: boolean): boolean;
  /** Draws into the virtualized native scroller and updates cursor/images. */
  drawNative(
    selection: RowSelection,
    atBottom: boolean,
    announceNew: boolean,
    state: Omit<NativeScrollSync, "rows" | "cellH" | "selection" | "frameRows">,
  ): boolean;
  /** Updates cursor, Kitty image overlays, and fractional sub-row transforms on native scroll events. */
  syncNativeScroll(atBottom: boolean, subRow: number, rowChanged: boolean): void;
  /** draws rows whose selected columns changed, the text being the same */
  redrawSelection(selection: RowSelection): void;
  /**
   * moves the drawing down `pixels` (under a row), showing that much of the row over the view's first: `above`, or the
   * one given last when it is left out
   */
  shift(pixels: number, above?: GhosttyRun[] | null): void;
  dispose(): void;
}

export function createRowsRenderer(screen: HTMLElement, vt: GhosttyVt, style: () => RendererStyle): RowsRenderer {
  const layer = document.createElement("div");
  layer.className = "ghostty-layer";
  const below = document.createElement("div");
  below.className = "ghostty-images";
  const text = document.createElement("div");
  text.className = "ghostty-text";
  const above = document.createElement("div");
  above.className = "ghostty-images is-above";
  const cursor = document.createElement("div");
  cursor.className = "ghostty-cursor";
  const edge = document.createElement("div");
  edge.className = "ghostty-edge";
  edge.hidden = true;
  let edgeRuns: GhosttyRun[] | null = null;
  let edgeHtml = "";
  for (const decoration of [below, above, cursor]) decoration.setAttribute("aria-hidden", "true");
  const announcer = document.createElement("div");
  announcer.className = "visually-hidden";
  announcer.setAttribute("aria-live", "polite");
  // the row over the first sits beside the rows, not among them: the grid's rows are the text's children
  layer.append(below, text, above, cursor, announcer, edge);
  screen.append(layer);

  let cols = 0;
  let rowCount = 0;
  let cellW = 0;
  let cellH = 0;
  let engineCellW = 0;
  let engineCellH = 0;
  let rowEls: HTMLDivElement[] = [];
  const rowText: string[] = [];
  let rowHtml: string[] = [];
  const rowRuns: GhosttyRun[][] = [];
  const rowSelected: string[] = [];
  let bottomText: string[] = [];
  let primed = false;
  let needsFullPaint = false;
  const decoded = new Map<string, HTMLCanvasElement>();

  /** Only the latest message stays in the region: NVDA read a growing log whole, every earlier message again */
  const announce = (lines: string[]): void => {
    if (lines.length === 0) return;
    announcer.textContent = lines.slice(-ANNOUNCED_LINES).join("\n");
  };

  const measureLetterSpacing = (): void => {
    // each cell is the grid's width: a font whose advance differs is spaced to it. The probe measures the font's own
    // advance, not the spacing the last fit gave the layer, which would flip sign at every fit and never heal
    const probe = document.createElement("span");
    probe.textContent = "W".repeat(50);
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;letter-spacing:0";
    text.append(probe);
    const advance = probe.getBoundingClientRect().width / 50;
    probe.remove();
    layer.style.letterSpacing = `${cellW - advance}px`;
  };

  let cachedStyle = style();
  let cachedPalette = themeColors(cachedStyle.theme);
  const currentStyle = (): RendererStyle => cachedStyle;

  const applyStyle = (): void => {
    cachedStyle = style();
    const { fontFamily, fontSize, theme } = cachedStyle;
    cachedPalette = themeColors(theme);
    vt.setColors(cachedPalette);
    layer.style.color = cachedPalette.foreground;
    cursor.style.background = cachedPalette.cursor;
    Object.assign(layer.style, { fontFamily, fontSize: `${fontSize}px` });
  };

  const rebuildRows = (): void => {
    text.textContent = "";
    rowEls = [];
    // the cache holds exactly one entry per row, the HTML that row shows: recycleScrolledRows splices it beside the rows,
    // and a shorter cache (after the grid grew) clamped a moved row to the wrong index, leaving a row blank
    rowHtml.length = rowCount;
    for (let y = 0; y < rowCount; y++) {
      const row = document.createElement("div");
      row.className = "ghostty-row";
      const html = rowHtml[y] ?? "";
      rowHtml[y] = html;
      row.innerHTML = html;
      text.append(row);
      rowEls.push(row);
    }
  };

  // glyphs are fitted to their cells as xterm's rows are (terminalGlyphs.ts): a wide glyph that leaves its two cells
  // half empty is drawn larger (Hangul on a 0.6em Latin cell), an icon wider than its one cell smaller
  let measure: CanvasRenderingContext2D | null | undefined;
  let lastMeasureFont = "";
  const widths = new Map<string, number>();
  const asked = new Set<string>();
  const glyphWidth = (glyph: string, flags: number): number => {
    const styleKey = flags & (STYLE_BOLD | STYLE_ITALIC);
    const key = styleKey === 0 ? glyph : `${styleKey}\0${glyph}`;
    let width = widths.get(key);
    if (width === undefined) {
      measure ??= document.createElement("canvas").getContext("2d");
      if (!measure) return 0;
      const { fontFamily, fontSize, fontWeight, fontWeightBold } = currentStyle();
      const font = `${flags & STYLE_ITALIC ? "italic " : ""}${flags & STYLE_BOLD ? fontWeightBold ?? "bold" : fontWeight ?? "normal"} ${fontSize}px ${fontFamily}`;
      if (font !== lastMeasureFont) {
        measure.font = font;
        lastMeasureFont = font;
      }
      width = measure.measureText(glyph).width;
      if (widths.size >= MEASURED_MAX) widths.clear();
      widths.set(key, width);
    }
    return width;
  };
  const lateFaces = followLateFaces(document.fonts as Iterable<FontFace> | undefined, (callback) => requestAnimationFrame(callback), () => {
    widths.clear();
    redrawRows();
  });
  /** Pre-computed glyph layout box (independent of inherited colour CSS, so fittedCell never runs twice per cell). */
  const fitBox = (cell: GhosttyRun["cells"][number], flags: number): { kind: "powerline"; scaleX: number } | { kind: "icon"; fontSize: number } | { kind: "wide"; scale: number; stretch: number } | null => {
    const { text: glyph, wide } = cell;
    if (!wide && !mayBePrivateUse(glyph)) return null;
    if (!asked.has(glyph)) {
      if (asked.size >= MEASURED_MAX) asked.clear();
      asked.add(glyph);
      lateFaces.ask(currentStyle().fontFamily, glyph);
    }
    const width = glyphWidth(glyph, flags);
    const size = currentStyle().fontSize;
    if (!wide) {
      if (!oversizedIcon(glyph, width, cellW)) return null;
      if (POWERLINE.test(glyph)) return { kind: "powerline", scaleX: cellW / width };
      return { kind: "icon", fontSize: size * iconScale([width], cellW) };
    }
    const fit = glyphFit(2 * cellW - width, width, cellW);
    return fit ? { kind: "wide", scale: fit.scale, stretch: fit.stretch } : { kind: "wide", scale: 1, stretch: 1 };
  };
  const renderFitBox = (glyph: string, flags: number, box: NonNullable<ReturnType<typeof fitBox>>, own: string): string => {
    const bold = flags & STYLE_BOLD ? " xterm-bold" : "";
    const escaped = escapeHtml(glyph);
    if (box.kind === "powerline") {
      const styleAttr = own ? `transform:scaleX(${box.scaleX});transform-origin:0 0;${own}` : `transform:scaleX(${box.scaleX});transform-origin:0 0`;
      return `<span class="ghostty-icon${bold}"><span class="ghostty-fit${bold}" style="${styleAttr}">${escaped}</span></span>`;
    }
    if (box.kind === "icon") {
      const styleAttr = own ? `font-size:${box.fontSize}px;${own}` : `font-size:${box.fontSize}px`;
      return `<span class="ghostty-icon${bold}" style="${styleAttr}">${escaped}</span>`;
    }
    if (box.scale === 1 && box.stretch === 1) {
      return `<span class="ghostty-wide${bold}"${own ? ` style="${own}"` : ""}>${escaped}</span>`;
    }
    const size = currentStyle().fontSize;
    let inner = "";
    if (box.scale !== 1) inner = `font-size:${size * box.scale}px`;
    if (box.stretch !== 1) inner = inner ? `${inner};transform:scaleX(${box.stretch})` : `transform:scaleX(${box.stretch})`;
    if (own) inner = inner ? `${inner};${own}` : own;
    return `<span class="ghostty-wide${bold}"><span class="ghostty-fit${bold}" style="${inner}">${escaped}</span></span>`;
  };

  const pieceHtml = (run: GhosttyRun, selected: boolean): string => {
    let fg = run.fg, bg = run.bg;
    const { theme, minimumContrastRatio } = currentStyle();
    const colors = cachedPalette;
    const flags = run.flags;
    if (flags & STYLE_INVERSE) [fg, bg] = [bg ?? colors.background, fg ?? colors.foreground];
    // the selection is drawn under the rows (terminal.ts): a selected cell leaves its background out so it shows, and its
    // text is made readable on it, as xterm's rows make it
    const under = selected ? theme?.selectionBackground ?? colors.background : bg ?? colors.background;
    const drawn = fg;
    if (fg !== null || bg !== null || selected) {
      const ink = fg ?? colors.foreground;
      const readable = readableColor(ink, under, minimumContrastRatio);
      if (fg !== null || readable !== ink) fg = readable;
    }
    const fgAdjusted = fg !== drawn;
    let boxStyle = `left:calc(var(--ghostty-cw)*${run.x})`;
    if (bg && !selected) boxStyle += `;background:${bg}`;
    if (flags & STYLE_BOLD) boxStyle += ";font-weight:bold";

    const colorCss = (colour: string | null): string => {
      if (flags & STYLE_INVISIBLE) return "color:transparent";
      if (flags & STYLE_FAINT) return `color:${dimmedColor(colour ?? colors.foreground, under, minimumContrastRatio)}`;
      return colour ? `color:${colour}` : "";
    };
    let restStyle = "";
    if (flags & STYLE_ITALIC) restStyle = "font-style:italic";
    const hasUnderline = (flags & STYLE_UNDERLINE_MASK) !== 0;
    const hasStrike = (flags & STYLE_STRIKE) !== 0;
    if (hasUnderline || hasStrike) {
      const deco = hasUnderline && hasStrike ? "text-decoration:underline line-through" : hasUnderline ? "text-decoration:underline" : "text-decoration:line-through";
      restStyle = restStyle ? `${restStyle};${deco}` : deco;
    }
    const fgCss = colorCss(fg);
    const glyphStyle = fgCss && restStyle ? `${fgCss};${restStyle}` : fgCss || restStyle;
    const cells = run.cells;
    const n = cells.length;

    // Fast path: check whether any cell needs box fitting or preserved box/Powerline colour.
    let needsComplex = false;
    for (let i = 0; i < n; i++) {
      const cell = cells[i]!;
      const t = cell.text;
      if (cell.wide || mayBePrivateUse(t) || (fgAdjusted && (isBoxGlyph(t) || POWERLINE_GLYPH.test(t)))) {
        needsComplex = true;
        break;
      }
    }
    if (!needsComplex) {
      let plain = "";
      for (let i = 0; i < n; i++) plain += cells[i]!.text;
      const outer = glyphStyle ? `${boxStyle};${glyphStyle}` : boxStyle;
      return `<span style="${outer}">${escapeHtml(plain)}</span>`;
    }

    const keptCss = fgAdjusted ? colorCss(drawn ?? colors.foreground) : "";
    const boxes: (ReturnType<typeof fitBox>)[] = new Array(n);
    let allBoxed = glyphStyle !== "";
    for (let i = 0; i < n; i++) {
      const box = fitBox(cells[i]!, flags);
      boxes[i] = box;
      if (box === null) allBoxed = false;
    }
    // a run that is only boxed cells gives the inherited values to the innermost box: an element under a parent with a
    // colour of its own misses the browser's style cache (a screen of coloured Korean recalculated styles many times over)
    const leafKept = keptCss && restStyle ? `${keptCss};${restStyle}` : keptCss || restStyle;
    let body = "";
    let plain = "";
    for (let i = 0; i < n; i++) {
      const cell = cells[i]!;
      const box = boxes[i]!;
      const keeps = fgAdjusted && (isBoxGlyph(cell.text) || POWERLINE_GLYPH.test(cell.text));
      if (box !== null) {
        if (plain) { body += escapeHtml(plain); plain = ""; }
        const own = allBoxed ? (keeps ? leafKept : glyphStyle) : (keeps ? keptCss : "");
        body += renderFitBox(cell.text, flags, box, own);
      } else if (keeps) {
        if (plain) { body += escapeHtml(plain); plain = ""; }
        body += `<span style="${keptCss}">${escapeHtml(cell.text)}</span>`;
      } else {
        plain += cell.text;
      }
    }
    if (plain) body += escapeHtml(plain);
    const outer = allBoxed ? boxStyle : (glyphStyle ? `${boxStyle};${glyphStyle}` : boxStyle);
    return `<span style="${outer}">${body}</span>`;
  };

  // a placeholder cell is drawn as a blank cell of its style (inverse and selection included), undecorated: the image
  // layer paints the placement
  const placeholderHtml = (run: GhosttyRun, selected: boolean): string =>
    pieceHtml({ ...run, flags: run.flags & ~(STYLE_UNDERLINE_MASK | STYLE_STRIKE), cells: run.cells.map((cell) => ({ ...cell, text: " " })) }, selected);

  const runHtml = (run: GhosttyRun, selected: readonly [number, number] | null): string => {
    const cells = run.cells;
    let hasPlaceholder = false;
    for (let i = 0; i < cells.length; i++) {
      if (isKittyPlaceholder(cells[i]!.text)) { hasPlaceholder = true; break; }
    }
    if (!selected && !hasPlaceholder) return pieceHtml(run, false);
    const pieces: { run: Omit<GhosttyRun, "cells"> & { cells: GhosttyRun["cells"][number][] }; inside: boolean; placeholder: boolean }[] = [];
    let x = run.x;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!;
      // a wide cell is selected by its first column alone, as a copy takes it
      const inside = selected !== null && x >= selected[0] && x < selected[1];
      const placeholder = hasPlaceholder && isKittyPlaceholder(cell.text);
      const last = pieces[pieces.length - 1];
      if (last && last.inside === inside && last.placeholder === placeholder) last.run.cells.push(cell);
      else pieces.push({ run: { ...run, x, cells: [cell] }, inside, placeholder });
      x += cell.wide ? 2 : 1;
    }
    let out = "";
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      out += piece.placeholder ? placeholderHtml(piece.run, piece.inside) : pieceHtml(piece.run, piece.inside);
    }
    return out;
  };

  const buildRowHtml = (runs: GhosttyRun[], selected: readonly [number, number] | null): string => {
    let html = "";
    for (let i = 0; i < runs.length; i++) html += runHtml(runs[i]!, selected);
    return html;
  };

  const paintRow = (y: number, runs: GhosttyRun[], selection: RowSelection): boolean => {
    const row = rowEls[y];
    if (!row) return false;
    const selected = selection(y);
    rowSelected[y] = selected === null ? "null" : `${selected[0]},${selected[1]}`;
    const html = buildRowHtml(runs, selected);
    if (rowHtml[y] === html) return false;
    row.innerHTML = html;
    rowHtml[y] = html;
    return true;
  };

  /**
   * When scrolling shifts existing viewport rows up or down, rotate the existing `.ghostty-row` DOM nodes in place
   * so unchanged scrolled rows keep their DOM subtrees with zero `innerHTML` reparsing or layout rebuild.
   */
  const recycleScrolledRows = (dirty: number[], nextHtml: (string | undefined)[]): boolean => {
    if (typeof text.insertBefore !== "function" || dirty.length < 3 || rowEls.length !== rowCount || rowHtml.length !== rowCount || rowCount < 3) return false;
    // Only rotate a single contiguous dirty range [top..bottom] (covers full-screen scroll and DECSTBM scroll regions).
    let top = rowCount, bottom = -1;
    for (let i = 0; i < dirty.length; i++) {
      const y = dirty[i]!;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
    const span = bottom - top + 1;
    if (span !== dirty.length || span < 3) return false;
    let stayMatches = 0;
    const oldPos = new Map<string, number>();
    for (let y = top; y <= bottom; y++) {
      const oldH = rowHtml[y];
      if (nextHtml[y] === oldH) stayMatches++;
      if (oldH !== undefined && oldH !== "") oldPos.set(oldH, oldPos.has(oldH) ? -2 : y);
    }
    // Never rotate if staying in place already matches almost every row.
    if (stayMatches >= span - 2) return false;
    // Gather a bounded set of candidate shifts (unique matched rows first, then small +/-1, +/-2 shifts) so verification is strictly O(span).
    const candidates: number[] = [];
    const addCandidate = (shift: number): void => {
      if (shift === 0 || shift >= span || shift <= -span || candidates.length >= 4) return;
      for (let i = 0; i < candidates.length; i++) if (candidates[i] === shift) return;
      candidates.push(shift);
    };
    const mid = top + (span >> 1);
    for (let offset = 0; offset < span && candidates.length < 4; offset++) {
      const y = offset & 1 ? mid - ((offset + 1) >> 1) : mid + (offset >> 1);
      if (y < top || y > bottom) continue;
      const h = nextHtml[y];
      if (h === undefined || h === "" || h === rowHtml[y]) continue;
      const pos = oldPos.get(h);
      if (pos !== undefined && pos >= 0) addCandidate(pos - y);
    }
    if (candidates.length < 4) {
      addCandidate(1);
      addCandidate(-1);
      addCandidate(2);
      addCandidate(-2);
    }
    let bestShift = 0;
    let bestScore = 0;
    let bestMatches = stayMatches + 2;
    for (let i = 0; i < candidates.length; i++) {
      const shift = candidates[i]!;
      const absShift = shift < 0 ? -shift : shift;
      // Moving absShift DOM nodes must preserve more extra rows than it moves and clear the reuse floor.
      if (span - absShift <= stayMatches + 2 || span - absShift - stayMatches <= absShift) continue;
      let matches = 0;
      for (let y = top; y <= bottom; y++) {
        const src = y + shift;
        if (src >= top && src <= bottom && nextHtml[y] === rowHtml[src]) matches++;
      }
      const gained = matches - stayMatches;
      if (matches > stayMatches + 2 && gained > absShift) {
        const score = gained - absShift;
        if (score > bestScore || (score === bestScore && matches > bestMatches)) {
          bestScore = score;
          bestMatches = matches;
          bestShift = shift;
        }
      }
    }
    if (bestShift === 0) return false;
    if (bestShift > 0) {
      // Scrolled up by `bestShift` rows within [top..bottom]: move top `bestShift` elements to end of region.
      const afterRegion = rowEls[bottom + 1] ?? null;
      const movedEls = rowEls.splice(top, bestShift);
      rowEls.splice(bottom + 1 - bestShift, 0, ...movedEls);
      const movedHtml = rowHtml.splice(top, bestShift);
      rowHtml.splice(bottom + 1 - bestShift, 0, ...movedHtml);
      const movedSel = rowSelected.splice(top, bestShift);
      rowSelected.splice(bottom + 1 - bestShift, 0, ...movedSel);
      for (let i = 0; i < movedEls.length; i++) text.insertBefore(movedEls[i]!, afterRegion);
    } else {
      // Scrolled down by `k = -bestShift` rows within [top..bottom]: move bottom `k` elements to start of region.
      const k = -bestShift;
      const beforeRegion = rowEls[top]!;
      const movedEls = rowEls.splice(bottom + 1 - k, k);
      rowEls.splice(top, 0, ...movedEls);
      const movedHtml = rowHtml.splice(bottom + 1 - k, k);
      rowHtml.splice(top, 0, ...movedHtml);
      const movedSel = rowSelected.splice(bottom + 1 - k, k);
      rowSelected.splice(top, 0, ...movedSel);
      for (let i = 0; i < movedEls.length; i++) text.insertBefore(movedEls[i]!, beforeRegion);
    }
    return true;
  };
  let lastSelection: RowSelection = () => null;
  const paintEdge = (): void => {
    const html = edgeRuns ? edgeRuns.map((run) => runHtml(run, null)).join("") : "";
    if (html !== edgeHtml) { edge.innerHTML = html; edgeHtml = html; }
  };
  const redrawRows = (): void => { rowRuns.forEach((runs, y) => paintRow(y, runs, lastSelection)); };

  const picture = (image: GhosttyImage): HTMLCanvasElement | null => {
    const key = `${image.id}:${image.generation}`;
    let source = decoded.get(key);
    if (!source) {
      const pixels = vt.imagePixels(image.id);
      if (!pixels) return null;
      for (const old of decoded.keys()) if (old.startsWith(`${image.id}:`)) decoded.delete(old);
      source = document.createElement("canvas");
      source.width = pixels.width;
      source.height = pixels.height;
      source.getContext("2d")?.putImageData(pixels, 0, 0);
      decoded.set(key, source);
    }
    return source;
  };

  const drawImages = (images: GhosttyImage[]): void => {
    below.textContent = "";
    above.textContent = "";
    const live = new Set(images.map((image) => `${image.id}:${image.generation}`));
    for (const key of decoded.keys()) if (!live.has(key)) decoded.delete(key);
    for (const image of [...images].sort((a, b) => a.z - b.z)) {
      const source = picture(image);
      if (!source || image.width === 0 || image.height === 0) continue;
      // the engine places pictures in the pixels of the cell it was given, the grid is in CSS pixels
      const scaleX = engineCellW > 0 ? cellW / engineCellW : 1;
      const scaleY = engineCellH > 0 ? cellH / engineCellH : 1;
      const canvas = document.createElement("canvas");
      canvas.className = "ghostty-image";
      canvas.width = Math.max(1, Math.round(image.width));
      canvas.height = Math.max(1, Math.round(image.height));
      Object.assign(canvas.style, {
        left: `${image.col * cellW + image.offsetX * scaleX}px`, top: `${image.row * cellH + image.offsetY * scaleY}px`,
        width: `${image.width * scaleX}px`, height: `${image.height * scaleY}px`,
      });
      const { x, y, width, height } = image.source;
      canvas.getContext("2d")?.drawImage(source, x, y, width || source.width, height || source.height, 0, 0, canvas.width, canvas.height);
      (image.layer === 2 ? above : below).append(canvas);
    }
  };

  const runsPlainText = (runs: GhosttyRun[]): string => {
    let line = "";
    for (let r = 0; r < runs.length; r++) {
      const cells = runs[r]!.cells;
      for (let j = 0; j < cells.length; j++) {
        const t = cells[j]!.text;
        line += isKittyPlaceholder(t) ? " " : t;
      }
    }
    return line.trimEnd();
  };

  const paintCursor = (atBottom: boolean): void => {
    if (!atBottom) {
      if (cursor.style.display !== "none") cursor.style.display = "none";
      return;
    }
    const c = vt.cursor();
    if (c.visible) {
      Object.assign(cursor.style, {
        display: "block",
        left: `${c.x * cellW}px`,
        top: `${c.y * cellH + (c.style === 2 ? cellH - 2 : 0)}px`,
        width: `${c.style === 0 ? 2 : cellW}px`,
        height: `${c.style === 2 ? 2 : cellH}px`,
      });
    } else if (cursor.style.display !== "none") {
      cursor.style.display = "none";
    }
  };

  const announceBottom = (atBottom: boolean, announceNew: boolean): void => {
    // lines are told from the screen at the bottom, the one a program writes to: a view scrolled back holds a
    // write until it is back there, and a frame that only moved the view tells nothing (#2963)
    if (!atBottom) return;
    const screenText = rowText.slice(0, rowCount);
    if (primed && announceNew) {
      const before = Array.from({ length: rowCount }, (_, y) => bottomText[bottomText.length - rowCount + y] ?? "");
      announce(newLines(before, screenText));
    }
    if (announceNew) primed = true;
    bottomText = screenText;
  };

  let userScrollHandler: ((fromBottom: number, subRow: number) => void) | null = null;
  const nativeScroller = createNativeScroller({
    container: text,
    readRow: (screenY) => vt.rowRuns(screenY),
    buildRowHtml: (runs, selected) => buildRowHtml(runs, selected),
    onUserScroll: (fromBottom, subRow) => userScrollHandler?.(fromBottom, subRow),
  });

  applyStyle();
  return {
    layer,
    get nativeScrollActive() { return nativeScroller.active; },
    setNativeScroll(enabled, onUserScroll) {
      userScrollHandler = onUserScroll ?? null;
      if (enabled) {
        if (nativeScroller.active) return;
        text.style.transform = "";
        edge.hidden = true;
        rowEls = [];
        needsFullPaint = false;
        nativeScroller.activate();
      } else {
        if (!nativeScroller.active) return;
        nativeScroller.deactivate();
        rowHtml = new Array<string>(rowCount).fill("");
        rowRuns.length = 0;
        rowSelected.length = 0;
        needsFullPaint = true;
        rebuildRows();
      }
    },
    resetNative() {
      nativeScroller.reset();
    },
    fit(nextCols, nextRows, nextCellW, nextCellH, engineCell) {
      cols = nextCols;
      rowCount = nextRows;
      cellW = nextCellW;
      cellH = nextCellH;
      engineCellW = engineCell?.width ?? nextCellW;
      engineCellH = engineCell?.height ?? nextCellH;
      Object.assign(layer.style, { width: `${cellW * cols}px`, height: `${cellH * rowCount}px` });
      layer.style.setProperty("--ghostty-cw", `${cellW}px`);
      layer.style.setProperty("--ghostty-ch", `${cellH}px`);
      measureLetterSpacing();
      rowRuns.length = Math.min(rowRuns.length, rowCount);
      if (nativeScroller.active) {
        nativeScroller.reset();
        return;
      }
      rebuildRows();
      redrawRows();
    },
    restyle() {
      widths.clear();
      asked.clear();
      applyStyle();
      if (cellW > 0) measureLetterSpacing();
      if (nativeScroller.active) {
        nativeScroller.reset();
        return;
      }
      // every row is painted again, and the cache keeps one entry per row
      rowHtml = new Array<string>(rowCount);
      redrawRows();
      paintEdge();
    },
    draw(selection, atBottom, announceNew) {
      lastSelection = selection;
      const dirty: number[] = [];
      const nextHtml: (string | undefined)[] = [];
      const nextSel: string[] = [];
      const changed = vt.frame((y, runs) => {
        if (!rowEls[y]) return;
        rowRuns[y] = runs;
        const selected = selection(y);
        dirty.push(y);
        nextSel[y] = selected === null ? "null" : `${selected[0]},${selected[1]}`;
        nextHtml[y] = buildRowHtml(runs, selected);
      });
      if (dirty.length > 0) {
        recycleScrolledRows(dirty, nextHtml);
        for (let i = 0; i < dirty.length; i++) {
          const y = dirty[i]!;
          const html = nextHtml[y]!;
          rowSelected[y] = nextSel[y]!;
          if (rowHtml[y] !== html) {
            rowEls[y]!.innerHTML = html;
            rowHtml[y] = html;
          }
          rowText[y] = runsPlainText(rowRuns[y]!);
        }
      }
      let repainted = false;
      if (needsFullPaint) {
        needsFullPaint = false;
        if (typeof vt.rowRuns === "function" && typeof vt.history === "function") {
          const dirtySet = new Set(dirty);
          const viewportTop = vt.history().viewportTop;
          for (let y = 0; y < rowCount; y++) {
            if (dirtySet.has(y) || !rowEls[y]) continue;
            const runs = vt.rowRuns(viewportTop + y);
            if (!runs) continue;
            paintRow(y, runs, selection);
            repainted = true;
          }
        }
      }
      for (let y = 0; y < rowRuns.length; y++) {
        const runs = rowRuns[y];
        if (!runs) continue;
        const sel = selection(y);
        const selKey = sel === null ? "null" : `${sel[0]},${sel[1]}`;
        if (rowSelected[y] !== selKey) paintRow(y, runs, selection);
      }
      announceBottom(atBottom, announceNew);
      // these rows move with the view, so the cursor stays on its row while that row is in a view scrolled back
      if (changed || repainted) paintCursor(true);
      const images = vt.placedImages();
      if (images) drawImages(images);
      return changed || repainted;
    },
    drawNative(selection, atBottom, announceNew, state) {
      lastSelection = selection;
      const frameRows = new Map<number, GhosttyRun[]>();
      const changed = vt.frame((y, runs) => {
        if (y < 0 || y >= rowCount) return;
        frameRows.set(y, runs);
        rowText[y] = runsPlainText(runs);
      });
      nativeScroller.sync({ ...state, rows: rowCount, cellH, selection, frameRows });
      announceBottom(atBottom, announceNew);
      if (changed || state.syncScrollTop) paintCursor(atBottom);
      const images = vt.placedImages();
      if (images) drawImages(images);
      return changed;
    },
    syncNativeScroll(atBottom, subRow, rowChanged) {
      paintCursor(atBottom);
      const subTransform = subRow > 0 ? `translateY(${subRow}px)` : "";
      for (const part of [below, above, cursor]) {
        if (part.style.transform !== subTransform) part.style.transform = subTransform;
      }
      if (rowChanged && typeof vt.refreshPlacedImages === "function") {
        const images = vt.refreshPlacedImages();
        if (images) drawImages(images);
      }
    },
    redrawSelection(selection) {
      lastSelection = selection;
      if (nativeScroller.active) {
        nativeScroller.redrawSelection(selection);
        return;
      }
      for (let y = 0; y < rowRuns.length; y++) {
        const runs = rowRuns[y];
        if (!runs) continue;
        const sel = selection(y);
        const selKey = sel === null ? "null" : `${sel[0]},${sel[1]}`;
        if (rowSelected[y] !== selKey) paintRow(y, runs, selection);
      }
    },
    shift(pixels, rowAbove) {
      if (nativeScroller.active) {
        const subTransform = pixels > 0 ? `translateY(${pixels}px)` : "";
        for (const part of [below, above, cursor]) {
          if (part.style.transform !== subTransform) part.style.transform = subTransform;
        }
        return;
      }
      if (rowAbove !== undefined) {
        edgeRuns = rowAbove;
        paintEdge();
      }
      edge.hidden = pixels === 0 || edgeHtml === "";
      const transform = pixels > 0 ? `translateY(${pixels}px)` : "";
      for (const part of [below, edge, text, above, cursor]) part.style.transform = transform;
    },
    dispose() {
      nativeScroller.dispose();
      lateFaces.stop();
      layer.remove();
      decoded.clear();
    },
  };
}
