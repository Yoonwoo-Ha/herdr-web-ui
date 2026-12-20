/**
 * Draws libghostty's rows into a terminal's screen (terminal.ts): one row element a grid row, each a run of styled
 * spans, its Kitty pictures above and below the text, the cursor, and the new lines told to a screen reader. The
 * styling follows the folded mirror's and xterm's own rows (contrast, faint, wide glyphs fitted to their cells).
 */
import { DEFAULT_DARK_ANSI } from "./ansiPalette.ts";
import { createDomRows, isKittyPlaceholder, type DomRows } from "./domRows.ts";
import { createNativeScroller, type NativeScrollSync } from "./nativeScroller.ts";
import type { RendererKind } from "./rendererPick.ts";
import type { RowSelection, TextLayer } from "./textLayer.ts";
import { WheelMotion } from "./wheelMotion.ts";
import { glHost, hostDropped, type GlHost } from "./webgl/host.ts";
import { createGlRows } from "./webgl/rows.ts";
import { STYLE_FAINT, STYLE_INVERSE, type GhosttyColors, type GhosttyImage, type GhosttyRun, type GhosttyVt } from "./vt.ts";
import { NO_PREDICTION, type PredictedCell, type PredictionPatch } from "../terminalInput/predict.ts";
import type { GhosttyRunCell } from "../../../../../packages/ghostty-wasm/types.ts";

const ANNOUNCED_LINES = 20;

const letterSpacingCache = new Map<string, string>();
let letterSpacingDoc: Document | undefined;
let letterSpacingFonts: FontFaceSet | undefined;
let letterSpacingFontEpoch = 0;

const onFontsLoadingDone = (): void => {
  letterSpacingFontEpoch++;
  letterSpacingCache.clear();
};

function syncLetterSpacingCacheEnv(): void {
  if (typeof document === "undefined") return;
  if (letterSpacingDoc !== document) {
    letterSpacingFonts?.removeEventListener("loadingdone", onFontsLoadingDone);
    letterSpacingDoc = document;
    letterSpacingFonts = undefined;
    letterSpacingFontEpoch = 0;
    letterSpacingCache.clear();
  }
  const fonts = document.fonts;
  if (fonts && typeof fonts.addEventListener === "function" && letterSpacingFonts !== fonts) {
    letterSpacingFonts?.removeEventListener("loadingdone", onFontsLoadingDone);
    letterSpacingFonts = fonts;
    letterSpacingFonts.addEventListener("loadingdone", onFontsLoadingDone);
  }
}

export interface RendererTheme {
  foreground?: string; background?: string; cursor?: string; cursorAccent?: string; selectionBackground?: string;
  black?: string; red?: string; green?: string; yellow?: string; blue?: string; magenta?: string; cyan?: string; white?: string;
  brightBlack?: string; brightRed?: string; brightGreen?: string; brightYellow?: string; brightBlue?: string; brightMagenta?: string; brightCyan?: string; brightWhite?: string;
}

export function themeColors(theme: RendererTheme | undefined): GhosttyColors {
  const t = theme ?? {};
  const ansi = [t.black, t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan, t.white,
    t.brightBlack, t.brightRed, t.brightGreen, t.brightYellow, t.brightBlue, t.brightMagenta, t.brightCyan, t.brightWhite]
    .map((color, index) => color || DEFAULT_DARK_ANSI[index]!);
  return { foreground: t.foreground ?? "#d4d4d4", background: t.background ?? "#1e1e1e", cursor: t.cursor ?? t.foreground ?? "#d4d4d4", ansi };
}

export interface RendererStyle {
  fontFamily: string;
  fontSize: number;
  fontWeight?: string | number | undefined;
  fontWeightBold?: string | number | undefined;
  cursorBlink?: boolean | undefined;
  theme?: RendererTheme;
  minimumContrastRatio: number;
}

/** Maps libghostty's GhosttyRenderStateCursorVisualStyle enum (0=bar, 1=block, 2=underline, 3=hollow) to `data-style`. */
export function cursorStyleName(style: number): "bar" | "block" | "underline" | "hollow" {
  return style === 0 ? "bar" : style === 2 ? "underline" : style === 3 ? "hollow" : "block";
}

export type { RowSelection } from "./textLayer.ts";

/** a run as drawn: `predicted` marks typing drawn ahead of its echo (terminalInput/predict.ts), underlined by PaneTerminal.css */
export type DrawnRun = GhosttyRun & { readonly predicted?: true };
const PLAIN = { fg: null, bg: null, flags: 0 } as const;
// At the input position, pi-tui uses inverse video for its cursor and Codex dims its placeholder.
const HELD_TEXT_EXCLUDED_FLAGS = STYLE_INVERSE | STYLE_FAINT;

type CellStyle = Omit<GhosttyRun, "x" | "cells">;

/**
 * `runs` with the guessed cells in place of the cells under them, each in the style of the cell it covers (a blank
 * cell's where no run covers it), so a guess looks like the echo that replaces it; `mark` sets them apart. Held cells
 * (text the pty has yet to echo) take every column they cover, a wide one both: a cell of the screen under any of them
 * gives way whole, both halves of a wide glyph.
 */
function withGuesses(runs: readonly GhosttyRun[], guesses: readonly PredictedCell[], mark: boolean): DrawnRun[] {
  const held = guesses.filter((cell) => cell.held === true);
  const taken = new Set(held.flatMap((cell) => cell.wide ? [cell.x, cell.x + 1] : [cell.x]));
  const left = new Map(guesses.filter((cell) => cell.held !== true && !taken.has(cell.x)).map((cell) => [cell.x, cell.text]));
  const styles = new Map<number, CellStyle>();
  const cells: { x: number; style: CellStyle; cell: GhosttyRunCell; guessed: boolean }[] = [];
  for (const run of runs) {
    let x = run.x;
    for (const cell of run.cells) {
      const width = cell.wide ? 2 : 1;
      for (let column = x; column < x + width; column++) styles.set(column, run);
      if (!taken.has(x) && !(cell.wide && taken.has(x + 1))) {
        const text = left.get(x);
        left.delete(x);
        // a wide glyph's trailing column is the glyph's own: no guess is painted over its right half
        if (cell.wide) left.delete(x + 1);
        cells.push(text === undefined ? { x, style: run, cell, guessed: false } : { x, style: run, cell: { text, wide: false }, guessed: mark });
      }
      x += width;
    }
  }
  for (const [x, text] of left) cells.push({ x, style: PLAIN, cell: { text, wide: false }, guessed: mark });
  for (const cell of held) {
    const style = styles.get(cell.x) ?? PLAIN;
    cells.push({ x: cell.x, style: { fg: style.fg, bg: style.bg, flags: style.flags & ~HELD_TEXT_EXCLUDED_FLAGS }, cell: { text: cell.text, wide: cell.wide === true }, guessed: false });
  }
  cells.sort((a, b) => a.x - b.x);
  const out: DrawnRun[] = [];
  let end = -1;
  for (const { x, style, cell, guessed } of cells) {
    const last = out[out.length - 1];
    if (last && end === x && last.fg === style.fg && last.bg === style.bg && last.flags === style.flags && (last.predicted === true) === guessed) {
      (last.cells as GhosttyRunCell[]).push(cell);
    } else {
      out.push({ x, fg: style.fg, bg: style.bg, flags: style.flags, cells: [cell], ...(guessed ? { predicted: true as const } : {}) });
    }
    end = x + (cell.wide ? 2 : 1);
  }
  return out;
}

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
  readonly wheelMotion: WheelMotion;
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
  /**
   * typing drawn ahead of its echo over the rows, and the cursor where it leaves it: the next draw paints the rows whose
   * guesses changed, even with nothing new from libghostty. A screen reader is told the rows' own text only.
   */
  setPatch(patch: PredictionPatch, mark: boolean): void;
  /** draws rows whose selected columns changed, the text being the same */
  redrawSelection(selection: RowSelection): void;
  /**
   * moves the drawing down `pixels` (under a row), showing that much of the row over the view's first: `above`, or the
   * one given last when it is left out
   */
  shift(pixels: number, above?: GhosttyRun[] | null): void;
  /** draws with DOM from now on, for good (a terminal that asked for the native scroller) */
  useDom(): void;
  dispose(): void;
}

/**
 * Why a terminal asked to draw with WebGL2 draws with DOM: it lies outside the pane grid the backdrop is under, the
 * page's context was lost for good, the browser cannot draw WebGL2 this way, it asked for the native scroller, it shows
 * a picture under its text, which the backdrop (under the pane) cannot put between text and backgrounds, it is peeked
 * over the chat, whose surfaces cover the backdrop, or its glyphs overflow even an empty atlas. Each is that pane's
 * alone, and one way.
 */
export type RendererFallback = "outside-pane-grid" | "context-lost" | "unsupported" | "native-scroll" | "pictures-below-text" | "chat-peek" | "atlas-full";

/**
 * `kind` is the text layer asked for: WebGL2 where the page's host can draw, else DOM. `onKind` is told the kind in use
 * when the layer is made and when it drops to DOM, with the reason (`fallback`) when WebGL2 was asked for, one way:
 * nothing switches back.
 */
export function createRowsRenderer(screen: HTMLElement, vt: GhosttyVt, style: () => RendererStyle, kind: RendererKind = "dom", onKind: (kind: RendererKind, fallback?: RendererFallback) => void = () => {}): RowsRenderer {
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
  let lastCursorStyle = "block";
  let lastCursorBlink = "";
  cursor.setAttribute("data-style", lastCursorStyle);
  const edge = document.createElement("div");
  edge.className = "ghostty-edge";
  edge.hidden = true;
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
  const rowText: string[] = [];
  let bottomText: string[] = [];
  let primed = false;
  let needsFullPaint = false;
  let patch = NO_PREDICTION;
  let markGuesses = true;
  /** rows whose guesses changed since the last draw, and whether the guessed cursor moved */
  const patchDirty = new Set<number>();
  let patchMoved = false;
  /** native scroller: the kept lines a guess was painted on, by patch row: cleaned there, whatever the history did since */
  const guessedLines = new Map<number, number>();
  /** each row's runs as libghostty gave them, before the guesses: the text layer draws them with the guesses in place */
  const ownRuns: (GhosttyRun[] | undefined)[] = [];
  const guessed = (y: number, runs: GhosttyRun[]): GhosttyRun[] => {
    const guesses = patch.rows.get(y);
    return guesses === undefined ? runs : withGuesses(runs, guesses, markGuesses);
  };
  const decoded = new Map<string, HTMLCanvasElement>();

  /** Only the latest message stays in the region: NVDA read a growing log whole, every earlier message again */
  const announce = (lines: string[]): void => {
    if (lines.length === 0) return;
    announcer.textContent = lines.slice(-ANNOUNCED_LINES).join("\n");
  };

  const measureLetterSpacing = (invalidate = false): void => {
    syncLetterSpacingCacheEnv();
    const dpr = typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
    const key = `${cachedStyle.fontFamily}\u0000${cachedStyle.fontSize}\u0000${dpr}\u0000${cellW}\u0000${letterSpacingFontEpoch}`;
    if (invalidate) letterSpacingCache.delete(key);
    const cached = letterSpacingCache.get(key);
    if (cached !== undefined) {
      if (layer.style.letterSpacing !== cached) layer.style.letterSpacing = cached;
      return;
    }
    // each cell is the grid's width: a font whose advance differs is spaced to it. The probe measures the font's own
    // advance, not the spacing the last fit gave the layer, which would flip sign at every fit and never heal
    const probe = document.createElement("span");
    probe.textContent = "W".repeat(50);
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;letter-spacing:0";
    textLayer.element.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    const value = `${cellW - width / 50}px`;
    if (width > 0) {
      if (letterSpacingCache.size >= 256) letterSpacingCache.clear();
      letterSpacingCache.set(key, value);
    }
    if (layer.style.letterSpacing !== value) layer.style.letterSpacing = value;
  };

  let cachedStyle = style();
  let cachedPalette = themeColors(cachedStyle.theme);
  const currentStyle = (): RendererStyle => cachedStyle;

  let programBlinks = false;
  const updateBlink = (): void => {
    const nextBlink = cachedStyle.cursorBlink === true && programBlinks ? "true" : "false";
    if (nextBlink !== lastCursorBlink) {
      lastCursorBlink = nextBlink;
      cursor.setAttribute("data-blink", nextBlink);
    }
  };

  const applyStyle = (): void => {
    cachedStyle = style();
    const { fontFamily, fontSize, fontWeight, theme } = cachedStyle;
    cachedPalette = themeColors(theme);
    vt.setColors(cachedPalette);
    layer.style.color = cachedPalette.foreground;
    cursor.style.setProperty("--ghostty-cursor-color", cachedPalette.cursor);
    updateBlink();
    Object.assign(layer.style, {
      fontFamily,
      fontSize: `${fontSize}px`,
      fontWeight: fontWeight !== undefined ? String(fontWeight) : "",
    });
  };

  // the backdrop lies under one pane grid: a terminal outside it (or in another grid) draws with DOM
  const backdropHost = (): GlHost | null => {
    const page = glHost();
    const grid = page ? screen.closest(".pane-canvas") : null;
    return page && grid instanceof HTMLElement && page.mount(grid) ? page : null;
  };
  const host = kind === "webgl2" ? backdropHost() : null;
  let dom: DomRows | null = host ? null : createDomRows(text, edge, currentStyle, () => cachedPalette);
  // the WebGL2 layer drops this pane to DOM itself when it meets what it cannot draw (a peek over the chat, glyphs
  // that overflow even an empty atlas), after the call that found it returns
  let textLayer: TextLayer = dom ?? createGlRows(text, host!, currentStyle, () => cachedPalette, (reason) => domLayer(reason));
  /** true when this pane switched to DOM temporarily while the WebGL2 context is lost >1s and waiting for restore */
  let suspendedToDom = false;
  const motion = new WheelMotion((frame) => textLayer.moveRows(frame));
  /** the DOM layer, swapped in where WebGL2 was drawing: its rows are filled by the next draw's full paint */
  const domLayer = (fallback: RendererFallback, temporary = false): DomRows => {
    if (dom) {
      if (!temporary && suspendedToDom) {
        suspendedToDom = false;
        onKind("dom", fallback);
      }
      return dom;
    }
    motion.stop();
    suspendedToDom = temporary;
    textLayer.dispose();
    text.textContent = "";
    dom = createDomRows(text, edge, currentStyle, () => cachedPalette);
    textLayer = dom;
    if (cols > 0) dom.fit({ cols, rows: rowCount, cellW, cellH }, false);
    needsFullPaint = true;
    onKind("dom", fallback);
    return dom;
  };
  const restoreGl = (): void => {
    if (!suspendedToDom || !host || host.dropped || host.suspended || nativeScroller.active) return;
    suspendedToDom = false;
    motion.stop();
    dom?.dispose();
    dom = null;
    text.textContent = "";
    textLayer = createGlRows(text, host, currentStyle, () => cachedPalette, (reason) => domLayer(reason));
    if (cols > 0) textLayer.fit({ cols, rows: rowCount, cellW, cellH }, false);
    needsFullPaint = true;
    onKind("webgl2");
  };
  const stopDrop = host?.onDrop(() => domLayer("context-lost", false));
  const stopSuspend = host?.onSuspend(() => domLayer("context-lost", true));
  const stopRestore = host?.onRestore(() => restoreGl());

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
    if (images.length > 0) motion.stop();
    // a picture under the text cannot go between the backdrop's text and the pane: this pane draws with DOM from now on
    if ((dom === null || suspendedToDom) && images.some((image) => image.layer < 2)) domLayer("pictures-below-text");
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
      programBlinks = c.blinking;
      updateBlink();
      const { x, y } = patch.cursor ?? c;
      const nextStyle = cursorStyleName(c.style);
      if (nextStyle !== lastCursorStyle) {
        lastCursorStyle = nextStyle;
        cursor.setAttribute("data-style", nextStyle);
      }
      Object.assign(cursor.style, {
        display: "block",
        left: `${x * cellW}px`,
        top: `${y * cellH + (c.style === 2 ? cellH - 2 : 0)}px`,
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
    container: textLayer.element,
    readRow: (screenY) => vt.rowRuns(screenY),
    buildRowHtml: (runs, selected) => domLayer("native-scroll").buildRowHtml(runs, selected),
    onUserScroll: (fromBottom, subRow) => userScrollHandler?.(fromBottom, subRow),
  });

  try {
    applyStyle();
  } catch (error) {
    // the engine refused the palette (its module trapped): nothing of this layer stays on the screen
    nativeScroller.dispose();
    stopDrop?.();
    stopSuspend?.();
    stopRestore?.();
    textLayer.dispose();
    layer.remove();
    throw error;
  }
  onKind(textLayer.kind, kind === "webgl2" && !host ? (glHost() ? "outside-pane-grid" : hostDropped() ? "context-lost" : "unsupported") : undefined);
  return {
    layer,
    wheelMotion: motion,
    get nativeScrollActive() { return nativeScroller.active; },
    setNativeScroll(enabled, onUserScroll) {
      motion.stop();
      userScrollHandler = onUserScroll ?? null;
      if (enabled) {
        if (nativeScroller.active) return;
        // the native scroller scrolls DOM rows: a terminal that asks for it draws with DOM for the rest of its life
        domLayer("native-scroll").setNativeScroll(true);
        needsFullPaint = false;
        nativeScroller.activate();
      } else {
        if (!nativeScroller.active) return;
        nativeScroller.deactivate();
        needsFullPaint = true;
        domLayer("native-scroll").setNativeScroll(false);
      }
    },
    resetNative() {
      motion.stop();
      nativeScroller.reset();
    },
    fit(nextCols, nextRows, nextCellW, nextCellH, engineCell) {
      motion.stop();
      cols = nextCols;
      rowCount = nextRows;
      cellW = nextCellW;
      cellH = nextCellH;
      engineCellW = engineCell?.width ?? nextCellW;
      engineCellH = engineCell?.height ?? nextCellH;
      ownRuns.length = Math.min(ownRuns.length, rowCount);
      rowText.length = rowCount;
      Object.assign(layer.style, { width: `${cellW * cols}px`, height: `${cellH * rowCount}px` });
      layer.style.setProperty("--ghostty-cw", `${cellW}px`);
      layer.style.setProperty("--ghostty-ch", `${cellH}px`);
      measureLetterSpacing();
      textLayer.fit({ cols, rows: rowCount, cellW, cellH }, nativeScroller.active);
      if (nativeScroller.active) nativeScroller.reset();
    },
    restyle() {
      motion.stop();
      dom?.clearMeasures();
      applyStyle();
      if (cellW > 0) measureLetterSpacing(true);
      textLayer.restyle(nativeScroller.active);
      if (nativeScroller.active) nativeScroller.reset();
    },
    draw(selection, atBottom, announceNew) {
      if (motion.watching && (!vt.alternate() || needsFullPaint || decoded.size > 0)) motion.stop();
      const before = motion.watching ? rowText.slice(0, rowCount) : null;
      const old = before && ownRuns.slice(0, rowCount);
      const { changed, dirty } = textLayer.paint((visit) => vt.frame((y, runs) => {
        ownRuns[y] = runs;
        rowText[y] = runsPlainText(runs);
        visit(y, guessed(y, runs));
      }), selection, before && old ? () => motion.update(before, rowText, old, cellH) : undefined);
      let repainted = false;
      if (needsFullPaint) {
        needsFullPaint = false;
        if (typeof vt.rowRuns === "function" && typeof vt.history === "function") {
          const dirtySet = new Set(dirty);
          const viewportTop = vt.history().viewportTop;
          repainted = textLayer.repaint((y) => {
            const runs = vt.rowRuns(viewportTop + y);
            if (!runs) return null;
            // kept, as a dirty row's are: a guess painted here is erased from them when it goes
            ownRuns[y] = runs;
            return guessed(y, runs);
          }, selection, dirtySet);
        }
      }
      textLayer.reselect(selection, false);
      const drawnNow = new Set(dirty);
      const guessRows = [...patchDirty].filter((y) => !drawnNow.has(y) && ownRuns[y] !== undefined);
      const guessesDrawn = textLayer.redrawRows(guessRows, (y) => guessed(y, ownRuns[y]!), selection) || patchMoved;
      patchDirty.clear();
      patchMoved = false;
      announceBottom(atBottom, announceNew);
      // these rows move with the view, so the cursor stays on its row while that row is in a view scrolled back
      if (changed || repainted || guessesDrawn) paintCursor(true);
      const images = vt.placedImages();
      if (images) drawImages(images);
      return changed || repainted || guessesDrawn;
    },
    drawNative(selection, atBottom, announceNew, state) {
      textLayer.reselect(selection, true);
      const frameRows = new Map<number, GhosttyRun[]>();
      const changed = vt.frame((y, runs) => {
        if (y < 0 || y >= rowCount) return;
        frameRows.set(y, runs);
        rowText[y] = runsPlainText(runs);
      });
      const guessesDrawn = patchDirty.size > 0 || patchMoved;
      // the patch is the live screen's: at the bottom its rows are the view's; scrolled back, the rows it covered are
      // kept lines painted again from the engine
      const live = state.fromBottom === 0 && state.subRow === 0;
      const covered: number[] = [];
      for (const y of patchDirty) {
        const line = guessedLines.get(y);
        if (line !== undefined && (!live || line !== state.baseY + y)) covered.push(line);
        guessedLines.delete(y);
      }
      if (live) {
        for (const y of new Set([...patchDirty, ...patch.rows.keys()])) {
          const runs = frameRows.get(y) ?? (typeof vt.rowRuns === "function" ? vt.rowRuns(state.baseY + y) : null);
          if (runs && y >= 0 && y < rowCount) frameRows.set(y, guessed(y, runs));
          if (patch.rows.has(y)) guessedLines.set(y, state.baseY + y);
        }
      }
      patchDirty.clear();
      patchMoved = false;
      nativeScroller.sync({ ...state, rows: rowCount, cellH, selection, frameRows });
      nativeScroller.redrawLines(covered);
      announceBottom(atBottom, announceNew);
      if (changed || state.syncScrollTop || guessesDrawn) paintCursor(atBottom);
      const images = vt.placedImages();
      if (images) drawImages(images);
      return changed || guessesDrawn;
    },
    syncNativeScroll(atBottom, subRow, rowChanged) {
      // a view that leaves the bottom, by part of a row too, with no output to draw keeps no guess in the rows it scrolled
      if ((!atBottom || subRow !== 0) && guessedLines.size > 0) {
        const covered = [...guessedLines.values()];
        guessedLines.clear();
        patch = NO_PREDICTION;
        patchDirty.clear();
        nativeScroller.redrawLines(covered);
      }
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
    setPatch(next, mark) {
      if (next === patch && mark === markGuesses) return;
      const key = (p: PredictionPatch, y: number): string => JSON.stringify(p.rows.get(y) ?? null);
      for (const y of new Set([...patch.rows.keys(), ...next.rows.keys()])) {
        if (mark !== markGuesses || key(patch, y) !== key(next, y)) patchDirty.add(y);
      }
      if (patch.cursor?.x !== next.cursor?.x || patch.cursor?.y !== next.cursor?.y) patchMoved = true;
      patch = next;
      markGuesses = mark;
    },
    redrawSelection(selection) {
      textLayer.reselect(selection, nativeScroller.active);
      if (nativeScroller.active) nativeScroller.redrawSelection(selection);
    },
    shift(pixels, rowAbove) {
      if (nativeScroller.active) {
        const subTransform = pixels > 0 ? `translateY(${pixels}px)` : "";
        for (const part of [below, above, cursor]) {
          if (part.style.transform !== subTransform) part.style.transform = subTransform;
        }
        return;
      }
      textLayer.paintAbove(pixels, rowAbove);
      const transform = pixels > 0 ? `translateY(${pixels}px)` : "";
      for (const part of [below, edge, textLayer.element, above, cursor]) part.style.transform = transform;
    },
    useDom() {
      domLayer("native-scroll");
    },
    dispose() {
      motion.stop();
      suspendedToDom = false;
      stopDrop?.();
      stopSuspend?.();
      stopRestore?.();
      nativeScroller.dispose();
      textLayer.dispose();
      layer.remove();
      decoded.clear();
    },
  };
}
