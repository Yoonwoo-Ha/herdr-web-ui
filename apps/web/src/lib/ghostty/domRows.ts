import { followLateFaces } from "../terminalGlyphs.ts";
import { cellPaint, keepsGlyphColor } from "./cellPaint.ts";
import { glyphBox, mayBePrivateUse, mayMisfit } from "./glyphBox.ts";
import type { DrawnRun, RendererStyle } from "./renderer.ts";
import type { RowSelection, TextLayer } from "./textLayer.ts";
import { STYLE_BOLD, STYLE_ITALIC, STYLE_STRIKE, STYLE_UNDERLINE_MASK, type GhosttyColors, type GhosttyRun } from "./vt.ts";

const NEEDS_HTML_ESCAPE = /[&<>"]/;
const escapeHtml = (s: string): string =>
  NEEDS_HTML_ESCAPE.test(s) ? s.replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;")) : s;

/** Kitty graphics Unicode placeholder (U+10EEEE + row/col diacritics); drawn by the image layer, not as text */
const KITTY_PLACEHOLDER = "\u{10eeee}";
const KITTY_PLACEHOLDER_HI = KITTY_PLACEHOLDER.charCodeAt(0);
export const isKittyPlaceholder = (glyph: string): boolean => glyph.charCodeAt(0) === KITTY_PLACEHOLDER_HI && glyph.startsWith(KITTY_PLACEHOLDER);
/** distinct glyphs measured before the measures start over: a long session of ever new graphemes must not grow without end */
const MEASURED_MAX = 4096;

export interface DomRows extends TextLayer {
  clearMeasures(): void;
  setNativeScroll(enabled: boolean): void;
  buildRowHtml(runs: GhosttyRun[], selected: readonly [number, number] | null): string;
}

export function createDomRows(
  text: HTMLElement,
  edge: HTMLElement,
  currentStyle: () => RendererStyle,
  palette: () => GhosttyColors,
): DomRows {
  let rowCount = 0;
  let cellW = 0;
  let edgeRuns: GhosttyRun[] | null = null;
  let edgeHtml = "";
  let rowEls: HTMLDivElement[] = [];
  let rowHtml: string[] = [];
  const rowRuns: GhosttyRun[][] = [];
  const rowSelected: string[] = [];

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
  const fitBox = (cell: GhosttyRun["cells"][number], flags: number): ReturnType<typeof glyphBox> => {
    const { text: glyph, wide } = cell;
    if (!wide && !mayBePrivateUse(glyph) && !mayMisfit(glyph)) return null;
    if (!asked.has(glyph)) {
      if (asked.size >= MEASURED_MAX) asked.clear();
      asked.add(glyph);
      lateFaces.ask(currentStyle().fontFamily, glyph);
    }
    const width = glyphWidth(glyph, flags);
    return glyphBox(cell, width, currentStyle().fontSize, cellW);
  };
  const renderFitBox = (glyph: string, flags: number, box: NonNullable<ReturnType<typeof fitBox>>, own: string): string => {
    const bold = flags & STYLE_BOLD ? " xterm-bold" : "";
    const escaped = escapeHtml(glyph);
    if (box.kind === "powerline") {
      const styleAttr = own ? `transform:scaleX(${box.scaleX});transform-origin:0 0;${own}` : `transform:scaleX(${box.scaleX});transform-origin:0 0`;
      return `<span class="ghostty-icon${bold}"><span class="ghostty-fit${bold}" style="${styleAttr}">${escaped}</span></span>`;
    }
    // a run's text is laid out by the font, its span alone placed on the grid: a glyph whose advance is not one cell is
    // given exactly one, or every glyph after it in the run would sit off its cell
    if (box.kind === "cell") return `<span class="ghostty-cell${bold}"${own ? ` style="${own}"` : ""}>${escaped}</span>`;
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
    const paint = cellPaint(run, selected, currentStyle(), palette());
    const { flags } = run;
    const { background, fgAdjusted } = paint;
    let boxStyle = `left:calc(var(--ghostty-cw)*${run.x})`;
    if (background) boxStyle += `;background:${background}`;
    if (flags & STYLE_BOLD) boxStyle += ";font-weight:bold";

    let restStyle = "";
    if (flags & STYLE_ITALIC) restStyle = "font-style:italic";
    const hasUnderline = (flags & STYLE_UNDERLINE_MASK) !== 0;
    const hasStrike = (flags & STYLE_STRIKE) !== 0;
    if (hasUnderline || hasStrike) {
      const deco = hasUnderline && hasStrike ? "text-decoration:underline line-through" : hasUnderline ? "text-decoration:underline" : "text-decoration:line-through";
      restStyle = restStyle ? `${restStyle};${deco}` : deco;
    }
    const ink = paint.ink(paint.foreground);
    const fgCss = ink ? `color:${ink}` : "";
    const glyphStyle = fgCss && restStyle ? `${fgCss};${restStyle}` : fgCss || restStyle;
    const cells = run.cells;
    const n = cells.length;
    const marker = (run as DrawnRun).predicted ? ' class="ghostty-predicted"' : "";

    // Fast path: check whether any cell needs box fitting or preserved box/Powerline colour.
    let needsComplex = false;
    for (let i = 0; i < n; i++) {
      const cell = cells[i]!;
      const t = cell.text;
      if (cell.wide || mayBePrivateUse(t) || (fgAdjusted && keepsGlyphColor(t)) || (mayMisfit(t) && fitBox(cell, flags) !== null)) {
        needsComplex = true;
        break;
      }
    }
    if (!needsComplex) {
      let plain = "";
      for (let i = 0; i < n; i++) plain += cells[i]!.text;
      const outer = glyphStyle ? `${boxStyle};${glyphStyle}` : boxStyle;
      return `<span${marker} style="${outer}">${escapeHtml(plain)}</span>`;
    }

    const keptInk = fgAdjusted ? paint.ink(paint.original) : null;
    const keptCss = keptInk ? `color:${keptInk}` : "";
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
      const keeps = fgAdjusted && keepsGlyphColor(cell.text);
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
    return `<span${marker} style="${outer}">${body}</span>`;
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

  return {
    kind: "dom",
    element: text,
    buildRowHtml,
    clearMeasures() {
      widths.clear();
      asked.clear();
    },
    setNativeScroll(enabled) {
      if (enabled) {
        text.style.transform = "";
        edge.hidden = true;
        rowEls = [];
      } else {
        rowHtml = new Array<string>(rowCount).fill("");
        rowRuns.length = 0;
        rowSelected.length = 0;
        rebuildRows();
      }
    },
    fit(grid, nativeScrollActive) {
      rowCount = grid.rows;
      cellW = grid.cellW;
      rowRuns.length = Math.min(rowRuns.length, rowCount);
      if (nativeScrollActive) return;
      rebuildRows();
      redrawRows();
    },
    restyle(nativeScrollActive) {
      if (nativeScrollActive) return;
      // every row is painted again, and the cache keeps one entry per row
      rowHtml = new Array<string>(rowCount);
      redrawRows();
      paintEdge();
    },
    paint(frame, selection, onRow) {
      lastSelection = selection;
      const dirty: number[] = [];
      const nextHtml: (string | undefined)[] = [];
      const nextSel: string[] = [];
      const changed = frame((y, runs) => {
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
          onRow(y, rowRuns[y]!);
        }
      }
      return { changed, dirty };
    },
    repaint(row, selection, dirty) {
      let repainted = false;
      for (let y = 0; y < rowCount; y++) {
        if (dirty.has(y) || !rowEls[y]) continue;
        const runs = row(y);
        if (!runs) continue;
        // kept, as a frame's rows are: a later selection or restyle draws this row again from them
        rowRuns[y] = runs;
        paintRow(y, runs, selection);
        repainted = true;
      }
      return repainted;
    },
    redrawRows(ys, row, selection) {
      let drawn = false;
      for (const y of ys) {
        const runs = row(y);
        rowRuns[y] = runs;
        if (paintRow(y, runs, selection)) drawn = true;
      }
      return drawn;
    },
    reselect(selection, nativeScrollActive) {
      lastSelection = selection;
      if (nativeScrollActive) return;
      for (let y = 0; y < rowRuns.length; y++) {
        const runs = rowRuns[y];
        if (!runs) continue;
        const sel = selection(y);
        const selKey = sel === null ? "null" : `${sel[0]},${sel[1]}`;
        if (rowSelected[y] !== selKey) paintRow(y, runs, selection);
      }
    },
    paintAbove(pixels, rowAbove) {
      if (rowAbove !== undefined) {
        edgeRuns = rowAbove;
        paintEdge();
      }
      edge.hidden = pixels === 0 || edgeHtml === "";
    },
    dispose() {
      lateFaces.stop();
    },
  };
}
