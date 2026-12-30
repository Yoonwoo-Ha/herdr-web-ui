import { laidOut } from "./cellMetrics.ts";
import { followLateFaces } from "../terminalGlyphs.ts";
import { cellPaint, keepsGlyphColor } from "./cellPaint.ts";
import { drawnGlyph, glyphBox, mayBePrivateUse, mayMisfit } from "./glyphBox.ts";
import type { RendererStyle } from "./renderer.ts";
import { sameRuns, type RowSelection, type TextLayer } from "./textLayer.ts";
import type { WheelFrame } from "./wheelMotion.ts";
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
const MAX_SHIFTS_PER_DIRECTION = 2;
/** Purely horizontal box-drawing glyphs that must not be scaled vertically when lineHeight > 1. */
const HORIZONTAL_BOX = new Set([0x2500, 0x2501, 0x2504, 0x2505, 0x2508, 0x2509, 0x254c, 0x254d, 0x2550, 0x2574, 0x2576, 0x2578, 0x257a, 0x257c, 0x257e]);

/** Box-drawing and block glyphs that connect vertically across rows and leave gaps when cellH exceeds the font line box. */
function needsVerticalFill(glyph: string): boolean {
  if (glyph.length !== 1) return false;
  const code = glyph.charCodeAt(0);
  if (code >= 0x2580 && code <= 0x259f) return true;
  return code >= 0x2500 && code <= 0x257f && !HORIZONTAL_BOX.has(code) && (code < 0x2571 || code > 0x2573);
}

interface DomRow {
  readonly element: HTMLDivElement;
  runs: GhosttyRun[] | null;
  html: string;
  from: number;
  to: number;
}

export interface DomRows extends TextLayer {
  clearMeasures(): void;
  setNativeScroll(enabled: boolean): void;
  buildRowHtml(runs: GhosttyRun[], selected: readonly [number, number] | null): string;
}

const columnsOf = ({ cells }: Pick<GhosttyRun, "cells">): number => cells.reduce((sum, { wide }) => sum + (wide ? 2 : 1), 0);

export function createDomRows(
  text: HTMLElement,
  edge: HTMLElement,
  currentStyle: () => RendererStyle,
  palette: () => GhosttyColors,
  /** a font came after rows were drawn that it has letters of: those drawn with `buildRowHtml` do not fit any more */
  faceArrived: () => void,
  /** its rows and their parts stand in the flow (terminal.css, data-flow) */
  flows: boolean,
): DomRows {
  let rowCount = 0;
  let cellW = 0;
  let cellH = 0;
  let lineBoxPx: number | null = null;
  let edgeRuns: GhosttyRun[] | null = null;
  let edgeHtml = "";
  const rows: DomRow[] = [];

  const rebuildRows = (): void => {
    text.textContent = "";
    rows.length = Math.min(rows.length, rowCount);
    for (let y = 0; y < rowCount; y++) {
      if (!rows[y]) {
        const element = document.createElement("div");
        element.className = "ghostty-row";
        rows.push({ element, runs: null, html: "", from: -1, to: -1 });
      }
      text.append(rows[y]!.element);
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
  const verticalBoxScale = (): number => {
    if (cellH <= 0) return 1;
    if (lineBoxPx === null) {
      measure ??= document.createElement("canvas").getContext("2d");
      if (!measure) {
        lineBoxPx = 0;
      } else {
        const { fontFamily, fontSize, fontWeight } = currentStyle();
        const font = `${fontWeight ?? "normal"} ${fontSize}px ${fontFamily}`;
        if (font !== lastMeasureFont) {
          measure.font = font;
          lastMeasureFont = font;
        }
        const metrics = measure.measureText("W");
        const box = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
        lineBoxPx = Number.isFinite(box) && box > 0 ? Math.ceil(box) : 0;
      }
    }
    return lineBoxPx > 0 && cellH > lineBoxPx + 0.5 ? +(cellH / lineBoxPx).toFixed(4) : 1;
  };
  const lateFaces = followLateFaces(document.fonts as Iterable<FontFace> | undefined, (callback) => requestAnimationFrame(callback), () => {
    widths.clear();
    lineBoxPx = null;
    redrawRows();
    faceArrived();
  });
  const fitBox = (cell: GhosttyRun["cells"][number], flags: number): ReturnType<typeof glyphBox> => {
    const { text, wide } = cell;
    if (!wide && !mayBePrivateUse(text) && !mayMisfit(text)) return null;
    const glyph = drawnGlyph(text);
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
    const escaped = escapeHtml(drawnGlyph(glyph));
    if (glyph === "\ue0b0" || glyph === "\ue0b2") {
      // Keep the original character in the row while joining the two prompt backgrounds edge to edge.
      const points = glyph === "\ue0b0" ? "0 0,100% 50%,0 100%" : "100% 0,0 50%,100% 100%";
      return `<span class="ghostty-icon${bold}" style="background:currentColor;clip-path:polygon(${points});${own}">${escaped}</span>`;
    }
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

  /** Where a run stands: behind the one before it, `gap` empty columns between them and as wide as its cells (`flows`), or at its column. */
  const placeOf = (run: GhosttyRun, gap: number): string => {
    if (!flows) return `left:calc(var(--ghostty-cw)*${run.x})`;
    const left = laidOut(run.x * cellW), width = `width:${laidOut((run.x + columnsOf(run)) * cellW) - left}px`;
    return gap > 0 ? `${width};margin-left:${left - laidOut((run.x - gap) * cellW)}px` : width;
  };

  const pieceHtml = (run: GhosttyRun, selected: boolean, gap: number): string => {
    const style = currentStyle();
    const paint = cellPaint(run, selected, style, palette());
    const { flags } = run;
    const { background, fgAdjusted } = paint;
    let boxStyle = placeOf(run, gap);
    if (background) boxStyle += `;background:${background}`;
    if (flags & STYLE_BOLD) {
      const boldWeight = style.fontWeightBold;
      boxStyle += `;font-weight:${boldWeight !== undefined ? escapeHtml(String(boldWeight)) : "bold"}`;
    }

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
    const vScale = verticalBoxScale();

    // Fast path: check whether any cell needs box fitting, vertical box fill, or preserved box/Powerline colour.
    let needsComplex = false;
    for (let i = 0; i < n; i++) {
      const cell = cells[i]!;
      const t = cell.text;
      if (cell.wide || mayBePrivateUse(t) || (fgAdjusted && keepsGlyphColor(t)) || (vScale > 1 && needsVerticalFill(t)) || (mayMisfit(t) && fitBox(cell, flags) !== null)) {
        needsComplex = true;
        break;
      }
    }
    if (!needsComplex) {
      let plain = "";
      for (let i = 0; i < n; i++) plain += drawnGlyph(cells[i]!.text);
      const outer = glyphStyle ? `${boxStyle};${glyphStyle}` : boxStyle;
      return `<span style="${outer}">${escapeHtml(plain)}</span>`;
    }

    const keptInk = fgAdjusted ? paint.ink(paint.original) : null;
    const keptCss = keptInk ? `color:${keptInk}` : "";
    const vFillStyle = vScale > 1 ? `transform:scaleY(${vScale})` : "";
    const boxes: (ReturnType<typeof fitBox>)[] = new Array(n);
    const vFills: boolean[] = new Array(n);
    let allBoxed = glyphStyle !== "";
    for (let i = 0; i < n; i++) {
      const cell = cells[i]!;
      const box = fitBox(cell, flags);
      const vFill = vScale > 1 && !cell.wide && (box === null || box.kind === "cell") && needsVerticalFill(cell.text);
      boxes[i] = box;
      vFills[i] = vFill;
      if (box === null && !vFill) allBoxed = false;
    }
    // a run that is only boxed cells gives the inherited values to the innermost box: an element under a parent with a
    // colour of its own misses the browser's style cache (a screen of coloured Korean recalculated styles many times over)
    const leafKept = keptCss && restStyle ? `${keptCss};${restStyle}` : keptCss || restStyle;
    let body = "";
    let plain = "";
    for (let i = 0; i < n; i++) {
      const cell = cells[i]!;
      const box = boxes[i]!;
      const vFill = vFills[i]!;
      const keeps = fgAdjusted && keepsGlyphColor(cell.text);
      if (box !== null || vFill) {
        if (plain) { body += escapeHtml(plain); plain = ""; }
        const baseOwn = allBoxed ? (keeps ? leafKept : glyphStyle) : (keeps ? keptCss : "");
        const own = vFill ? (baseOwn ? `${vFillStyle};${baseOwn}` : vFillStyle) : baseOwn;
        body += renderFitBox(cell.text, flags, box ?? { kind: "cell" }, own);
      } else if (keeps) {
        if (plain) { body += escapeHtml(plain); plain = ""; }
        body += `<span style="${keptCss}">${escapeHtml(drawnGlyph(cell.text))}</span>`;
      } else {
        plain += drawnGlyph(cell.text);
      }
    }
    if (plain) body += escapeHtml(plain);
    const outer = allBoxed ? boxStyle : (glyphStyle ? `${boxStyle};${glyphStyle}` : boxStyle);
    return `<span style="${outer}">${body}</span>`;
  };

  // a placeholder cell is drawn as a blank cell of its style (inverse and selection included), undecorated: the image
  // layer paints the placement
  const placeholderHtml = (run: GhosttyRun, selected: boolean, gap: number): string =>
    pieceHtml({ ...run, flags: run.flags & ~(STYLE_UNDERLINE_MASK | STYLE_STRIKE), cells: run.cells.map((cell) => ({ ...cell, text: " " })) }, selected, gap);

  const runHtml = (run: GhosttyRun, selected: readonly [number, number] | null, gap: number): string => {
    const cells = run.cells;
    let hasPlaceholder = false;
    for (let i = 0; i < cells.length; i++) {
      if (isKittyPlaceholder(cells[i]!.text)) { hasPlaceholder = true; break; }
    }
    if (!selected && !hasPlaceholder) return pieceHtml(run, false, gap);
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
      const before = i === 0 ? gap : 0;
      out += piece.placeholder ? placeholderHtml(piece.run, piece.inside, before) : pieceHtml(piece.run, piece.inside, before);
    }
    return out;
  };

  const buildRowHtml = (runs: GhosttyRun[], selected: readonly [number, number] | null): string => {
    let html = "", end = 0;
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]!;
      html += runHtml(run, selected, flows ? run.x - end : 0);
      if (flows) end = run.x + columnsOf(run);
    }
    return html;
  };

  const paintRow = (row: DomRow, runs: GhosttyRun[], selected: ReturnType<RowSelection>, force = false): boolean => {
    const from = selected?.[0] ?? -1, to = selected?.[1] ?? -1;
    const previous = row.runs;
    row.runs = runs;
    if (!force && row.from === from && row.to === to && sameRuns(previous, runs)) return false;
    row.from = from;
    row.to = to;
    const html = buildRowHtml(runs, selected);
    if (row.html === html) return false;
    row.element.innerHTML = html;
    row.html = html;
    return true;
  };

  // A scroll marks the entire region dirty. Find the shift before making HTML so the rows that
  // only moved keep both their DOM subtrees and the work of fitting and styling their glyphs.
  const recycleScrolledRows = (dirty: number[], next: GhosttyRun[][]): void => {
    if (dirty.length < 4 || typeof text.insertBefore !== "function") return;
    let top = rowCount, bottom = -1;
    for (const y of dirty) {
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
    const span = bottom - top + 1;
    if (span !== dirty.length) return;
    let stay = 0, first = -1, last = -1;
    for (let y = top; y <= bottom; y++) {
      if (!next[y]) return;
      if (sameRuns(rows[y]!.runs, next[y]!)) { stay++; continue; }
      if (first < 0) first = y;
      last = y;
    }
    if (stay >= span - 2) return;
    let bestShift = 0, bestScore = 0;
    for (const direction of [1, -1]) {
      const anchor = direction > 0 ? first : last;
      let tried = 0;
      for (let distance = 1; tried < MAX_SHIFTS_PER_DIRECTION; distance++) {
        const possibleMatches = span - distance;
        if (possibleMatches - stay - distance <= bestScore) break;
        const shift = direction * distance;
        const old = anchor + shift;
        if (old < top || old > bottom) break;
        if (!sameRuns(rows[old]!.runs, next[anchor]!)) continue;
        tried++;
        let matches = 0;
        for (let y = Math.max(top, top - shift); y <= Math.min(bottom, bottom - shift); y++) {
          if (sameRuns(rows[y + shift]!.runs, next[y]!)) matches++;
        }
        const score = matches - stay - distance;
        if (matches > stay + 2 && score > bestScore) {
          bestScore = score;
          bestShift = shift;
        }
      }
    }
    if (bestShift === 0) return;
    const up = bestShift > 0;
    const count = Math.abs(bestShift);
    const before = rows[up ? bottom + 1 : top]?.element ?? null;
    const moved = rows.splice(up ? top : bottom + 1 - count, count);
    rows.splice(up ? bottom + 1 - count : top, 0, ...moved);
    for (const row of moved) text.insertBefore(row.element, before);
  };
  let lastSelection: RowSelection = () => null;
  const paintEdge = (): void => {
    const html = edgeRuns ? buildRowHtml(edgeRuns, null) : "";
    if (html !== edgeHtml) { edge.innerHTML = html; edgeHtml = html; }
  };
  const redrawRows = (): void => {
    rows.forEach((row, y) => { if (row.runs) paintRow(row, row.runs, lastSelection(y), true); });
  };

  // The real rows stay in grid order for copy and accessibility. Only the departing strip is extra.
  const moved = new Set<HTMLElement>();
  const leaving: HTMLDivElement[] = [];
  let previous: WheelFrame | null = null;
  const moveRows = (frame: WheelFrame | null): void => {
    if (previous?.leaving !== frame?.leaving) {
      for (const node of moved) {
        node.style.transform = "";
        node.style.clipPath = "";
      }
      moved.clear();
      for (const node of leaving) node.remove();
      leaving.length = 0;
      for (const runs of frame?.leaving ?? []) {
        const node = document.createElement("div");
        node.className = "ghostty-edge";
        node.setAttribute("aria-hidden", "true");
        node.innerHTML = buildRowHtml(runs, null);
        text.after(node);
        leaving.push(node);
      }
    }
    previous = frame;
    if (!frame) return;
    const { offset, top, end } = frame;
    const position = (node: HTMLElement, y: number) => {
      const cropTop = Math.max(0, (top - y) * cellH - offset);
      const cropBottom = Math.max(0, (y + 1 - end) * cellH + offset);
      node.style.transform = `translateY(${offset}px)`;
      node.style.clipPath = cropTop || cropBottom ? `inset(${cropTop}px 0 ${cropBottom}px)` : "";
    };
    for (let y = top; y < end; y++) {
      const node = rows[y]!.element;
      moved.add(node);
      position(node, y);
    }
    const first = offset > 0 ? top - leaving.length : end;
    leaving.forEach((node, i) => {
      node.style.top = `${(first + i) * cellH}px`;
      position(node, first + i);
    });
  };

  return {
    kind: "dom",
    element: text,
    buildRowHtml,
    clearMeasures() {
      widths.clear();
      asked.clear();
      lineBoxPx = null;
    },
    setNativeScroll(enabled) {
      if (enabled) {
        text.style.transform = "";
        edge.hidden = true;
        rows.length = 0;
      } else {
        rebuildRows();
      }
    },
    fit(grid, nativeScrollActive) {
      rowCount = grid.rows;
      cellW = grid.cellW;
      cellH = grid.cellH;
      if (nativeScrollActive) return;
      rebuildRows();
      redrawRows();
    },
    restyle(nativeScrollActive) {
      if (nativeScrollActive) return;
      redrawRows();
      paintEdge();
    },
    moveRows,
    paint(frame, selection, motion) {
      lastSelection = selection;
      const dirty: number[] = [];
      const next: GhosttyRun[][] = [];
      const changed = frame((y, runs) => {
        if (!rows[y]) return;
        next[y] = runs;
        dirty.push(y);
      });
      recycleScrolledRows(dirty, next);
      for (const y of dirty) paintRow(rows[y]!, next[y]!, selection(y));
      if (motion && dirty.length) moveRows(motion());
      return { changed, dirty };
    },
    repaint(row, selection, dirty) {
      let repainted = false;
      for (let y = 0; y < rowCount; y++) {
        if (dirty.has(y) || !rows[y]) continue;
        const runs = row(y);
        if (!runs) continue;
        paintRow(rows[y]!, runs, selection(y));
        repainted = true;
      }
      return repainted;
    },
    redrawRows(ys, row, selection) {
      let drawn = false;
      for (const y of ys) {
        const cached = rows[y];
        if (cached && paintRow(cached, row(y), selection(y))) drawn = true;
      }
      return drawn;
    },
    reselect(selection, nativeScrollActive) {
      lastSelection = selection;
      if (nativeScrollActive) return;
      for (let y = 0; y < rows.length; y++) {
        const row = rows[y]!;
        if (row.runs) paintRow(row, row.runs, selection(y));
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
      moveRows(null);
      lateFaces.stop();
    },
  };
}
