import { cellPaint, keepsGlyphColor } from "../cellPaint.ts";
import { isKittyPlaceholder } from "../domRows.ts";
import { glyphBox, mayBePrivateUse } from "../glyphBox.ts";
import type { DrawnRun, RendererFallback, RendererStyle } from "../renderer.ts";
import { sameRuns, type Grid, type RowSelection, type TextLayer } from "../textLayer.ts";
import { STYLE_BOLD, STYLE_ITALIC, type GhosttyColors, type GhosttyRun } from "../vt.ts";
import { MAX_WHEEL_ROWS, type WheelFrame } from "../wheelMotion.ts";
import { isProceduralBoxGlyph, type GlyphAtlas } from "./atlas.ts";
import { backgroundPieces, coveredFrom, glyphSelection, overhangGlyph, selectionSpans, shownCells, wideGlyph } from "./cells.ts";
import { cellLines, lineGeometry } from "./lines.ts";
import { orderMoves, RowSlots } from "./slots.ts";
import { PASSES, PER_CELL, type BackdropPane, type GlHost, type Pass, type PaneBuffers } from "./host.ts";
import { PanePlace } from "./place.ts";
import { GLYPH_FLOATS, RECT_FLOATS } from "./shaders.ts";

type Rgba = readonly [number, number, number, number];

/** what a grid row's GPU slot was written from: its runs and its selected columns (-1 when none) */
interface RowContent { readonly runs: readonly GhosttyRun[] | null; readonly from: number; readonly to: number; readonly hash: number }

const sameContent = (a: RowContent, b: RowContent): boolean => a.from === b.from && a.to === b.to && sameRuns(a.runs, b.runs);
/** the predicted-typing underline of PaneTerminal.css: 45% of the ink, 2 CSS pixels under the baseline */
const PREDICTED_ALPHA = 0.45;
const TRANSPARENT: Rgba = [0, 0, 0, 0];
/** A colour glyph keeps its own pixels, including alpha (GLYPH_FRAGMENT). */
const COLOUR_GLYPH_BACKGROUND: Rgba = [-1, -1, -1, 0];
/** A glyph over more than one background needs ordinary alpha blending against the actual pixels. */
const MIXED_BACKGROUND: Rgba = [-2, -2, -2, 0];

/** How long output must stay quiet before mirror DOM text catches up with GPU-painted rows. */
const TEXT_SYNC_IDLE_MS = 400;
/** Max staleness for a focused pane under continuous output so a11y/find stays current. */
const TEXT_SYNC_MAX_MS = 5000;
/** Page-wide per-rAF time budget for draining deferred mirror DOM syncs across panes. */
const TEXT_SYNC_FRAME_BUDGET_MS = 8;
/** Fallback timer when rAF is throttled/paused (e.g. hidden tab). */
const TEXT_SYNC_FALLBACK_MS = 250;
const INTERACT_FLUSH_EVENTS = ["pointerdown", "mousedown", "touchstart", "focusin"] as const;

const mirrorSyncQueue = new Set<() => void>();
let mirrorSyncFrame: number | null = null;
let mirrorSyncFallback: ReturnType<typeof setTimeout> | null = null;

function scheduleMirrorDrain(): void {
  if (mirrorSyncFrame !== null || mirrorSyncFallback !== null || mirrorSyncQueue.size === 0) return;
  if (typeof requestAnimationFrame === "function") {
    mirrorSyncFrame = requestAnimationFrame(drainMirrorQueue);
  }
  mirrorSyncFallback = setTimeout(drainMirrorQueue, TEXT_SYNC_FALLBACK_MS);
}

function drainMirrorQueue(): void {
  if (mirrorSyncFrame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(mirrorSyncFrame);
  if (mirrorSyncFallback !== null) clearTimeout(mirrorSyncFallback);
  mirrorSyncFrame = null;
  mirrorSyncFallback = null;
  const start = performance.now();
  for (const flush of mirrorSyncQueue) {
    mirrorSyncQueue.delete(flush);
    flush();
    if (performance.now() - start >= TEXT_SYNC_FRAME_BUDGET_MS) break;
  }
  scheduleMirrorDrain();
}

/** CSS colours to straight RGBA in 0..1, normalised by a 2D context's fillStyle (a string, no pixel read back) */
const colourCache = new Map<string, Rgba>();
let normaliser: OffscreenCanvasRenderingContext2D | null = null;
function rgba(css: string | null): Rgba {
  if (css === null || css === "transparent") return TRANSPARENT;
  const known = colourCache.get(css);
  if (known) return known;
  normaliser ??= new OffscreenCanvas(1, 1).getContext("2d")!;
  normaliser.fillStyle = "#000000";
  normaliser.fillStyle = css;
  const out = String(normaliser.fillStyle);
  let value: Rgba = TRANSPARENT;
  if (out.startsWith("#")) value = [parseInt(out.slice(1, 3), 16) / 255, parseInt(out.slice(3, 5), 16) / 255, parseInt(out.slice(5, 7), 16) / 255, 1];
  else {
    const parts = out.slice(out.indexOf("(") + 1, -1).split(",").map((part) => Number.parseFloat(part));
    value = [parts[0]! / 255, parts[1]! / 255, parts[2]! / 255, parts[3] ?? 1];
  }
  if (colourCache.size > 4096) colourCache.clear();
  colourCache.set(css, value);
  return value;
}

/**
 * a row's plain text at its columns, for the mirror a screen reader and a script read: a gap between runs is spaces by
 * columns (a wide cell takes two), and a Kitty placeholder is a blank, as the DOM rows show it
 */
function rowText(runs: readonly GhosttyRun[]): string {
  let text = "";
  let column = 0;
  for (const run of runs) {
    if (column < run.x) { text += " ".repeat(run.x - column); column = run.x; }
    for (const cell of run.cells) {
      text += isKittyPlaceholder(cell.text) ? " " : cell.text || " ";
      column += cell.wide ? 2 : 1;
    }
  }
  return text;
}

/**
 * what a row draws, as a number made without allocating (a scroll hashes every row of the screen): two rows that draw
 * alike hash alike, so a row that moved keeps the slot it was written into. Rows that hash alike are compared with
 * `sameRuns` before one is drawn from the other's slot
 */
export function rowHash(runs: readonly GhosttyRun[] | null, plainTextHash = textHash(runs)): number {
  if (!runs) return 0;
  let h = plainTextHash;
  for (const run of runs) {
    h = mixNumber(mixNumber(mixNumber(h, run.x), run.flags), (run as DrawnRun).predicted ? 1 : 0);
    h = mixNumber(mixText(mixText(h, run.fg ?? ""), run.bg ?? ""), run.cells.length);
  }
  return h | 0;
}

export function textHash(runs: readonly GhosttyRun[] | null): number {
  let h = FNV_OFFSET;
  if (!runs) return h;
  let column = 0;
  for (const run of runs) {
    for (; column < run.x; column++) h = mixNumber(h, 32);
    for (const cell of run.cells) {
      const text = cell.text;
      if (text.length === 1) h = mixNumber(h, text.charCodeAt(0));
      else if (text === "" || isKittyPlaceholder(text)) h = mixNumber(h, 32);
      else for (let i = 0; i < text.length; i++) h = mixNumber(h, text.charCodeAt(i));
      column += cell.wide ? 2 : 1;
    }
  }
  return h;
}

export function sameText(a: readonly GhosttyRun[] | null, b: readonly GhosttyRun[] | null): boolean {
  return a === b || rowText(a ?? []) === rowText(b ?? []);
}

const FNV_OFFSET = 0x811c9dc5 | 0;
const mixNumber = (h: number, value: number): number => Math.imul(h ^ value, 0x01000193);
const mixText = (h: number, text: string): number => {
  let out = mixNumber(h, text.length);
  for (let i = 0; i < text.length; i++) out = mixNumber(out, text.charCodeAt(i));
  return out;
};

class RowScratch {
  data = new Float32Array(0);
  length = 0;
  reset(size: number): void {
    if (this.data.length !== size) this.data = new Float32Array(size);
    this.length = 0;
  }
  push4(a: number, b: number, c: number, d: number): void {
    const { data } = this;
    data[this.length] = a; data[this.length + 1] = b; data[this.length + 2] = c; data[this.length + 3] = d;
    this.length += 4;
  }
  push2(a: number, b: number): void {
    this.data[this.length++] = a;
    this.data[this.length++] = b;
  }
  pushRgb(rgb: Rgba): void {
    this.data[this.length++] = rgb[0];
    this.data[this.length++] = rgb[1];
    this.data[this.length++] = rgb[2];
  }
}

/**
 * The WebGL2 text layer: the pane's rows drawn on the page's backdrop (host.ts) in the pane's own box, and in the pane a
 * mirror of the rows as plain text (transparent, clipped from paint) so screen readers, copy and scripts that read row
 * text keep working. The picture has one row more on top, where the row over the first is drawn while the view sits
 * between rows.
 *
 * A scroll hands every row over as changed, though most only moved. Each grid row is drawn from a GPU slot (RowSlots):
 * a changed row whose content a slot already holds is drawn from that slot where the row is now (the slot's place,
 * shaders.ts), and only new content is encoded. Hidden/covered panes skip `prepare()` and stay marked dirty until they
 * become visible again (`host.compose()` / `PanePlace` observers / `visibilitychange`). Mirror DOM mutations are
 * deferred until output goes quiet (TEXT_SYNC_IDLE_MS) or a pointer/focus interacts with the pane, and drained across
 * panes under a page-wide 8 ms/rAF budget.
 */
export function createGlRows(text: HTMLElement, host: GlHost, currentStyle: () => RendererStyle, palette: () => GhosttyColors, fallback: (reason: RendererFallback) => void): TextLayer {
  /** asks for this pane alone to draw with DOM, after the call that found it returns (this layer is then disposed) */
  // nothing is asked once the layer is gone: its terminal may have been closed, or swapped to DOM, in between
  let gone = false;
  const leave = (reason: RendererFallback): void => queueMicrotask(() => { if (!gone) fallback(reason); });
  text.classList.add("is-mirror");
  /** how far the view sits down into the row over the first, in CSS pixels (shift) */
  let shift = 0;
  const dprNow = (): number => (typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1);
  const place = new PanePlace(text.parentElement ?? text, host);
  // the pane's frame lets the backdrop show through it; the attribute is the layer's, React writes the frame's class
  const frame = text.closest(".pane-frame");
  const paneRoot = text.closest(".pane-terminal") ?? text.parentElement ?? text;
  frame?.setAttribute("data-backdrop-pane", "");
  /** true whenever GPU buffers or row places need encoding/uploading before the next draw */
  let gpuDirty = true;
  let motion: WheelFrame | null = null;
  // Allocate the outgoing strip only for panes that have actually scrolled an application.
  let extra = 0;
  let leavingWritten: WheelFrame["leaving"] | undefined;
  const backdropPane: BackdropPane = {
    drawn: null,
    place: () => {
      // a peek over the chat lies on the chat's own surfaces, which cover the backdrop: seen whenever the pane is placed,
      // output or not (the stack's class is watched, place.ts)
      if (text.closest(".terminal-stack.is-peek")) { leave("chat-peek"); return null; }
      return place.read(dprNow());
    },
    forgetPlace: () => place.invalidate(),
    drawAt(at) {
      // a hidden pane that skipped prepare(), or an idle pane whose shared atlas moved: prepare right before drawing
      if (!fresh() && !prepare()) return;
      if (!host.current(pane, grid.rows + extra, grid.cols)) return;
      const dpr = dprNow();
      const width = Math.round(grid.cols * grid.cellW * dpr), height = Math.round((grid.rows + 1) * grid.cellH * dpr);
      const area = { x: at.x, y: at.y - rowTop(0, dpr) + Math.round(shift * dpr), width, height };
      if (host.drawPane(pane, area, at.clip)) backdropPane.drawn = at.clip;
    },
  };
  const forgetPane = host.addPane(backdropPane);
  let grid: Grid = { cols: 0, rows: 0, cellW: 0, cellH: 0 };
  const rowRuns: (readonly GhosttyRun[] | undefined)[] = [];
  let pane: PaneBuffers | null = null;
  /** grid row to GPU slot; the row over the first has slot `grid.rows` of its own */
  let gpuSlots = new RowSlots<RowContent>(0, sameContent);
  /** the runs and selection each row was last given a slot for: a row that still has both is not looked at again */
  const seen: (RowContent | undefined)[] = [];
  let edgeWritten: { readonly runs: readonly GhosttyRun[] | null; readonly from: number; readonly to: number; readonly epoch: number; readonly pane: PaneBuffers } | null = null;
  let places = new Float32Array(0);
  const rowHashes: number[] = [];
  /** each grid row's text hash (textHash): the mirror holds text only, so a row recoloured keeps its mirror row */
  const textHashes: number[] = [];
  const sameMirrored = (a: readonly GhosttyRun[] | null, b: readonly GhosttyRun[] | null): boolean =>
    sameRuns(a, b) || sameText(a, b);
  let textSlots = new RowSlots(0, sameMirrored);
  let mirrorRows: HTMLDivElement[] = [];
  let mirrorText: Text[] = [];
  /** the mirror rows in their order in the page */
  let mirrorOrder: HTMLDivElement[] = [];
  /** deferred mirror DOM sync state */
  const mirrorDirty = new Set<number>();
  let mirrorAllDirty = false;
  let mirrorTimer: ReturnType<typeof setTimeout> | null = null;
  let mirrorStaleSince: number | null = null;
  const scratch: Record<Pass, RowScratch> = { under: new RowScratch(), glyphs: new RowScratch(), over: new RowScratch() };
  /** the piece painting each column's background (cells.ts backgroundPieces), for a row with italic text in it */
  let cover = new Int32Array(0);
  let edgeRuns: readonly GhosttyRun[] | null = null;
  let showEdge = false;
  let lastSelection: RowSelection = () => null;
  /** a row's selected columns as two numbers, -1 when none: compared and hashed without making a string */
  const selFrom = (y: number): number => lastSelection(y)?.[0] ?? -1;
  const selTo = (y: number): number => lastSelection(y)?.[1] ?? -1;
  const setRow = (y: number, runs: readonly GhosttyRun[] | null | undefined): void => {
    rowRuns[y] = runs ?? undefined;
    const hash = textHash(runs ?? null);
    textHashes[y] = hash;
    rowHashes[y] = rowHash(runs ?? null, hash);
  };

  /** everything on the GPU is stale (new buffers, an atlas or a style started over): every row is encoded again */
  /** the atlas generation and the scale every slot on the GPU was written with */
  const written = { epoch: -1, dpr: 0 };
  const forgetGpu = (): void => {
    written.epoch = -1;
    gpuDirty = true;
    gpuSlots.reset();
    seen.length = 0;
    edgeWritten = null;
    leavingWritten = undefined;
  };

  const isFocused = (): boolean => {
    const active = text.ownerDocument?.activeElement;
    return !!active && (paneRoot.contains(active) || (frame !== null && frame.contains(active)));
  };

  /** the mirror shows the rows `changed` (in row order): rows whose content a mirror row holds take that element; only
   * the rest have their text made and written */
  const mirror = (changed: readonly number[]): void => {
    if (changed.length === 0) return;
    for (const [y, slot] of textSlots.assign(changed, (row) => textHashes[row] ?? 0, (row) => rowRuns[row] ?? null)) {
      const runs = rowRuns[y];
      mirrorText[slot]!.data = runs ? rowText(runs) : "";
      host.counts.mirrorWrites++;
    }
    if (!changed.some((y) => mirrorRows[textSlots.slotOf(y)] !== mirrorOrder[y])) return;
    const expected = mirrorOrder.slice();
    for (const y of changed) expected[y] = mirrorRows[textSlots.slotOf(y)]!;
    for (const [row, before] of orderMoves(mirrorOrder, expected)) text.insertBefore(row, before);
    mirrorOrder = expected;
  };

  const flushMirror = (): void => {
    if (mirrorTimer !== null) {
      clearTimeout(mirrorTimer);
      mirrorTimer = null;
    }
    mirrorSyncQueue.delete(flushMirror);
    mirrorStaleSince = null;
    if (gone || (!mirrorAllDirty && mirrorDirty.size === 0)) return;
    let changed: number[];
    if (mirrorAllDirty) {
      mirrorAllDirty = false;
      mirrorDirty.clear();
      changed = Array.from({ length: grid.rows }, (_, y) => y);
    } else {
      changed = [...mirrorDirty];
      mirrorDirty.clear();
    }
    mirror(changed);
  };

  const scheduleMirrorSync = (): void => {
    if (gone || (!mirrorAllDirty && mirrorDirty.size === 0)) return;
    const now = performance.now();
    mirrorStaleSince ??= now;
    const due = isFocused() ? mirrorStaleSince + TEXT_SYNC_MAX_MS : Number.POSITIVE_INFINITY;
    if (mirrorTimer !== null) {
      if (now >= due) return;
      clearTimeout(mirrorTimer);
    }
    const delay = Math.max(0, Math.min(TEXT_SYNC_IDLE_MS, due - now));
    mirrorTimer = setTimeout(() => {
      mirrorTimer = null;
      mirrorStaleSince = null;
      if (gone) return;
      mirrorSyncQueue.add(flushMirror);
      scheduleMirrorDrain();
    }, delay);
  };

  const markMirrorDirty = (rows: readonly number[]): void => {
    if (rows.length === 0) return;
    if (!mirrorAllDirty) {
      for (const y of rows) {
        if (y >= 0 && y < grid.rows) mirrorDirty.add(y);
      }
    }
    scheduleMirrorSync();
  };

  const flushOnInteract = (): void => { flushMirror(); };
  for (const event of INTERACT_FLUSH_EVENTS) paneRoot.addEventListener(event, flushOnInteract, { capture: true, passive: true });

  const rebuildMirror = (): void => {
    if (mirrorTimer !== null) {
      clearTimeout(mirrorTimer);
      mirrorTimer = null;
    }
    mirrorSyncQueue.delete(flushMirror);
    mirrorStaleSince = null;
    mirrorDirty.clear();
    text.textContent = "";
    textSlots = new RowSlots(grid.rows, sameMirrored);
    mirrorRows = [];
    mirrorText = [];
    for (let y = 0; y < grid.rows; y++) {
      const row = document.createElement("div");
      row.className = "ghostty-row";
      const span = document.createElement("span");
      const node = document.createTextNode("");
      span.append(node);
      row.append(span);
      text.append(row);
      mirrorRows.push(row);
      mirrorText.push(node);
    }
    mirrorOrder = [...mirrorRows];
    if (rowRuns.some((runs) => runs !== undefined)) {
      mirrorAllDirty = true;
      scheduleMirrorSync();
    } else {
      mirrorAllDirty = false;
    }
  };

  /**
   * encodes `runs` into the scratch of each pass and writes them to `slot`, from the top of the row: where the row is
   * drawn is the slot's place. A background is as tall as the row it is drawn in (height -1, shaders.ts)
   */
  const writeRow = (target: PaneBuffers, slot: number, runs: readonly GhosttyRun[] | null, spans: ReturnType<typeof selectionSpans>, height: number, atlas: GlyphAtlas, dpr: number, baseline: number): void => {
    const { rect, cells: selected } = spans;
    const cols = target.cols;
    scratch.under.reset(cols * PER_CELL.under * RECT_FLOATS);
    scratch.glyphs.reset(cols * PER_CELL.glyphs * GLYPH_FLOATS);
    scratch.over.reset(cols * PER_CELL.over * RECT_FLOATS);
    const { under, glyphs, over } = scratch;
    const style = currentStyle();
    const colors = palette();
    const paper = rgba(colors.background);
    const selection = rect ? rgba(style.theme?.selectionBackground ?? colors.foreground) : paper;
    const left = (x: number): number => Math.round(x * grid.cellW * dpr);
    const selectedPixels = rect && [left(rect[0]), left(Math.min(rect[1], cols))] as const;
    // the selection under the row's text, one rectangle over its columns in the selection's colour, as the DOM selection
    // layer draws it (layers.ts paintSelection); a selected cell leaves its own background out (cellPaint)
    if (selectedPixels) {
      const [r, g, b, a] = selection;
      const [x0, x1] = selectedPixels;
      if (x1 > x0) { under.push4(x0, 0, x1 - x0, -1); under.push4(r, g, b, a); }
    }
    // a leaning letter's ink is covered where a later piece paints its own background (the DOM rows draw that box over
    // it), and the row draws every background before every glyph: the columns a later background covers are found first
    const leaning = runs !== null && runs.some((run) => (run.flags & STYLE_ITALIC) !== 0);
    if (leaning) {
      if (cover.length < cols) cover = new Int32Array(cols);
      backgroundPieces(runs, cols, selected, (i, inside) => Boolean(cellPaint(runs[i]!, inside, style, colors).background), cover);
    }
    let runIndex = -1;
    for (const run of runs ?? []) {
      runIndex++;
      const lines = cellLines(run.flags, (run as DrawnRun).predicted === true);
      const bold = (run.flags & STYLE_BOLD) !== 0, italic = (run.flags & STYLE_ITALIC) !== 0;
      let selectedInk: boolean | undefined;
      let background: Rgba | null = null, foreground = TRANSPARENT, original: Rgba | null = null;
      let x = run.x;
      for (const cell of run.cells) {
        const cells = cell.wide ? 2 : 1;
        const shown = shownCells(x, cells, cols);
        if (shown === 0) break;
        // a wide cell is selected by its first column alone, as a copy takes it
        const inside = selected !== null && x >= selected[0] && x < selected[1];
        if (inside !== selectedInk) {
          selectedInk = inside;
          const paint = cellPaint(run, inside, style, colors);
          background = paint.background ? rgba(paint.background) : null;
          foreground = rgba(paint.ink(paint.foreground) ?? colors.foreground);
          original = paint.fgAdjusted ? rgba(paint.ink(paint.original)) : null;
        }
        if (!background && !lines.length && cell.text === " ") { x += cells; continue; }
        const x0 = left(x), x1 = left(x + shown);
        x += cells;
        if (background) {
          const [r, g, b, a] = background;
          under.push4(x0, 0, x1 - x0, -1); under.push4(r, g, b, a);
        }
        if (isKittyPlaceholder(cell.text)) continue;
        const [r, g, b, a] = original && keepsGlyphColor(cell.text) ? original : foreground;
        if (!cell.wide && isProceduralBoxGlyph(cell.text)) {
          const box = atlas.boxGlyph(cell.text, x1 - x0, height, dpr);
          if (box) {
            // Negative height keeps the source mask size while filling the rounded row on screen.
            glyphs.push4(x0, 0, box.w, -box.h);
            glyphs.push2(box.x, box.y);
            glyphs.push4(r, g, b, a);
            glyphs.pushRgb(MIXED_BACKGROUND);
          }
        } else if (cell.text.trim() !== "") {
          // a glyph is fitted to its cells as the DOM rows fit it (glyphBox): a Powerline separator is narrowed to its
          // cell, an icon drawn smaller on the baseline, and a wide glyph centred in its two cells, grown and widened
          // where its font draws it narrower than them; anything else, or a wide glyph wider than its cells, is clipped.
          // The atlas draws the glyph at that fit, so the row reads its slot texel for pixel
          const fitted = cell.wide || mayBePrivateUse(cell.text);
          const natural = fitted ? atlas.natural(cell.text, bold, italic) : 0;
          const fit = fitted ? glyphBox(cell, natural / dpr, style.fontSize, grid.cellW) : null;
          let scaleX = 1, scaleY = 1;
          if (fit?.kind === "powerline") scaleX = (x1 - x0) / natural;
          else if (fit?.kind === "icon") scaleX = scaleY = fit.fontSize / style.fontSize;
          else if (fit?.kind === "wide") { scaleY = fit.scale; scaleX = fit.scale * fit.stretch; }
          // an italic letter leans out of its advance (the ascender of a d over the next cell): the DOM rows draw a run's
          // text whole, so its slot keeps that ink and the row draws all of it. A fitted glyph is boxed to its cells
          const leans = italic && fit === null;
          const glyph = atlas.glyph(cell.text, bold, italic, cells, scaleX, scaleY, leans);
          // the slot is the glyph's box at its fit, drawn on the row's baseline and, but for a leaning letter, clipped to
          // its cells as the DOM rows clip it: ink past the cell's rounded edge would cross into the next
          if (glyph) {
            // never past its slot (the packer's gutter is not cleared when it starts over)
            let at = x0, width = Math.min(glyph.w, x1 - x0), sourceLeft = 0;
            if (leans) {
              // up to the grid's edge, or the first column a later piece's background covers
              const reach = Math.min(cols, Math.ceil((x0 - glyph.inkLeft + glyph.w) / (grid.cellW * dpr)));
              const covered = coveredFrom(cover, runIndex * 2 + (inside ? 1 : 0), x, reach);
              ({ at, width, sourceLeft } = overhangGlyph(x0, glyph.inkLeft, glyph.w, left(covered < 0 ? cols : covered)));
            } else if (fit?.kind === "wide") {
              const box = wideGlyph(natural * scaleX, glyph.w, left(x) - x0, x1 - x0);
              at = x0 + box.left;
              width = box.width;
              sourceLeft = box.sourceLeft;
            }
            glyphs.push4(at, baseline - glyph.baseline, width, glyph.h);
            glyphs.push2(glyph.x + sourceLeft, glyph.y);
            glyphs.push4(r, g, b, a);
            // A selection can run under an unselected glyph. An explicit cell background covers it.
            // A later painted cell already clipped the right lean above, but the left may cover earlier ink.
            const coverage = background ? "none" : glyphSelection(at, at + width, selectedPixels);
            const surface = background ?? (coverage === "full" ? selection : paper);
            const mixed = coverage === "partial" || surface[3] < 1 || at < x0 || (background !== null && at + width > x1);
            glyphs.pushRgb(glyph.coloured ? COLOUR_GLYPH_BACKGROUND : mixed ? MIXED_BACKGROUND : surface);
          }
        }
        for (const kind of lines) {
          const { y, thickness } = lineGeometry(kind, height, baseline, dpr);
          over.push4(x0, y, x1 - x0, thickness);
          over.push4(r, g, b, kind === "predicted" ? a * PREDICTED_ALPHA : a);
        }
      }
    }
    for (const pass of PASSES) host.writeRow(target, pass, slot, scratch[pass].data, scratch[pass].length);
    host.counts.encoded++;
  };

  /** whether the rows on the GPU are up to date with our grid, atlas generation, and device scale */
  const fresh = (): boolean => !gpuDirty && host.atlas !== null && written.epoch === host.atlas.epoch && written.dpr === dprNow();

  /**
   * asks the backdrop to draw this pane: `host.show()` checks visibility (`place.read(dpr)`) BEFORE invoking
   * `drawAt()` -> `prepare()`, so hidden/background/chat-covered panes skip glyph rasterization and VBO uploads
   * and stay marked `gpuDirty` until they become visible again
   */
  const render = (): void => {
    if (grid.cols === 0 || grid.rows === 0) return;
    if (typeof document !== "undefined" && document.hidden) return;
    host.show(backdropPane);
  };

  /**
   * brings the rows on the GPU up to date (the changed ones, or all of them when the atlas or the scale moved since they
   * were written); false when there is nothing to draw
   */
  const prepare = (): boolean => {
    const atlas = host.atlas;
    if (!atlas || grid.cols === 0 || grid.rows === 0) return false;
    const dpr = dprNow();
    const style = currentStyle();
    const [r, g, b] = rgba(palette().foreground);
    atlas.use({ family: style.fontFamily, size: style.fontSize * dpr, weight: style.fontWeight, weightBold: style.fontWeightBold, darkInk: 0.299 * r + 0.587 * g + 0.114 * b < 0.5 });
    if (motion) extra = MAX_WHEEL_ROWS;
    if (!host.current(pane, grid.rows + extra, grid.cols)) {
      pane = host.paneBuffers(grid.rows + extra, grid.cols, pane);
      gpuSlots = new RowSlots<RowContent>(grid.rows, sameContent);
      forgetGpu();
      if (!pane) return false;
    }
    // the slots hold glyph places of the atlas generation, and pixel boxes of the scale, they were written with: the
    // atlas is the page's, so another pane (a font of its own, a full atlas) can have started it over since
    if (written.epoch !== atlas.epoch || written.dpr !== dpr) forgetGpu();
    // a frame samples one generation of the atlas: when it filled while rows were written, every row is written again
    // from an empty atlas, and a frame that fills an empty atlas cannot be drawn this way
    for (let attempt = 0; attempt < 2; attempt++) {
      const epoch = atlas.epoch;
      writeChanged(pane, atlas, dpr);
      if (atlas.epoch === epoch) {
        written.epoch = epoch;
        written.dpr = dpr;
        gpuDirty = false;
        host.placeRows(pane, placed(dpr));
        return true;
      }
      // rows encoded across the reset hold slots of both generations: none of them is kept, and the retry starts empty
      forgetGpu();
      atlas.clear();
    }
    // its glyphs do not fit even an empty atlas: this pane draws with DOM, the others keep the backdrop
    leave("atlas-full");
    return false;
  };

  const rowTop = (y: number, dpr: number): number => Math.round((y + 1) * grid.cellH * dpr);

  /** each slot's top and height on the canvas: a grid row's where the row is now, the row over the first's above it */
  const placed = (dpr: number): Float32Array => {
    const length = (grid.rows + 1 + extra) * 4;
    if (places.length !== length) places = new Float32Array(length);
    const offset = Math.round((motion?.offset ?? 0) * dpr);
    const top = motion ? rowTop(motion.top, dpr) : 0;
    const end = motion ? rowTop(motion.end, dpr) : 0;
    const bottom = rowTop(grid.rows, dpr);
    const put = (slot: number, y: number, moving: boolean) => {
      const start = rowTop(y, dpr);
      places[slot * 4] = start + (moving ? offset : 0);
      places[slot * 4 + 1] = rowTop(y + 1, dpr) - start;
      places[slot * 4 + 2] = moving ? top : 0;
      places[slot * 4 + 3] = moving ? end : bottom;
    };
    for (let y = 0; y < grid.rows; y++) {
      put(gpuSlots.slotOf(y), y, !!motion && y >= motion.top && y < motion.end);
    }
    put(grid.rows, showEdge ? -1 : -3, false);
    if (extra) places.fill(0, (grid.rows + 1) * 4);
    if (motion) {
      const first = motion.offset > 0 ? motion.top - motion.leaving.length : motion.end;
      for (let i = 0; i < motion.leaving.length; i++) put(grid.rows + 1 + i, first + i, true);
    }
    return places;
  };

  /** writes the rows whose content (with their selection) is in no slot yet; rows that only moved keep their slot */
  const changedRows: number[] = [];
  const writeChanged = (target: PaneBuffers, atlas: GlyphAtlas, dpr: number): void => {
    const height = Math.round(grid.cellH * dpr);
    // the row's baseline as its line box puts it: the font's line box centred in the cell's height
    const baseline = Math.round((grid.cellH * dpr - atlas.glyphHeight) / 2) + atlas.baselinePx;
    // the row over the first shows its strip of the selection too while the view sits between rows (paintSelection)
    const edgeFrom = showEdge ? selFrom(-1) : -1, edgeTo = showEdge ? selTo(-1) : -1;
    if (!edgeWritten || edgeWritten.runs !== edgeRuns || edgeWritten.from !== edgeFrom || edgeWritten.to !== edgeTo || edgeWritten.epoch !== atlas.epoch || edgeWritten.pane !== target) {
      writeRow(target, grid.rows, edgeRuns, selectionSpans(-1, showEdge ? lastSelection(-1) : null), height, atlas, dpr, baseline);
      edgeWritten = { runs: edgeRuns, from: edgeFrom, to: edgeTo, epoch: atlas.epoch, pane: target };
    }
    if (motion?.leaving !== leavingWritten) {
      const count = Math.max(motion?.leaving.length ?? 0, leavingWritten?.length ?? 0);
      for (let i = 0; i < count; i++) {
        writeRow(target, grid.rows + 1 + i, motion?.leaving[i] ?? null, selectionSpans(-1, null), height, atlas, dpr, baseline);
      }
      leavingWritten = motion?.leaving;
    }
    changedRows.length = 0;
    for (let y = 0; y < grid.rows; y++) {
      const selected = lastSelection(y), runs = rowRuns[y] ?? null, from = selected?.[0] ?? -1, to = selected?.[1] ?? -1, was = seen[y];
      if (was && was.runs === runs && was.from === from && was.to === to) continue;
      seen[y] = { runs, from, to, hash: mixNumber(mixNumber(rowHashes[y] ?? 0, from), to) | 0 };
      changedRows.push(y);
    }
    // Keep the held run reference on identity-matching GPU slots so subsequent frames (and deferred mirror syncs)
    // compare runs by reference identity even while mirror() is deferred.
    const keepGpu = (row: number, held: RowContent): void => {
      rowRuns[row] = held.runs ?? undefined;
      const current = seen[row];
      if (current && current.runs !== held.runs) {
        seen[row] = { ...current, runs: held.runs };
      }
    };
    for (const [y, slot] of gpuSlots.assign(changedRows, (row) => seen[row]!.hash, (row) => seen[row]!, keepGpu)) {
      writeRow(target, slot, rowRuns[y] ?? null, selectionSpans(y, lastSelection(y)), height, atlas, dpr, baseline);
    }
  };

  const stopRepaint = host.onRepaint(() => { forgetGpu(); render(); });
  // a resized backdrop is empty: every pane draws again, where it is now

  return {
    kind: "webgl2",
    element: text,
    fit(next) {
      grid = next;
      rowRuns.length = Math.min(rowRuns.length, grid.rows);
      rowHashes.length = rowRuns.length;
      textHashes.length = rowRuns.length;
      // the cells' size moved every instance: nothing on the GPU holds
      forgetGpu();
      place.invalidate();
      rebuildMirror();
      render();
    },
    restyle() {
      forgetGpu();
      render();
    },
    moveRows(next) {
      motion = next;
      gpuDirty = true;
      render();
    },
    paint(frame, selection, nextMotion) {
      lastSelection = selection;
      const dirty: number[] = [];
      const changed = frame((y, runs) => {
        if (y < 0 || y >= grid.rows) return;
        setRow(y, runs);
        dirty.push(y);
      });
      if (dirty.length > 0) {
        if (nextMotion) motion = nextMotion();
        markMirrorDirty(dirty);
        gpuDirty = true;
        render();
      }
      return { changed, dirty };
    },
    repaint(row, selection, dirty) {
      lastSelection = selection;
      const given: number[] = [];
      for (let y = 0; y < grid.rows; y++) {
        if (dirty.has(y)) continue;
        const runs = row(y);
        if (!runs) continue;
        setRow(y, runs);
        given.push(y);
      }
      if (given.length > 0) {
        markMirrorDirty(given);
        gpuDirty = true;
        render();
      }
      return given.length > 0;
    },
    redrawRows(ys, row, selection) {
      lastSelection = selection;
      const given: number[] = [];
      for (const y of ys) {
        if (y < 0 || y >= grid.rows) continue;
        setRow(y, row(y));
        given.push(y);
      }
      if (given.length > 0) {
        markMirrorDirty(given);
        gpuDirty = true;
        render();
      }
      return given.length > 0;
    },
    reselect(selection) {
      lastSelection = selection;
      // against the selection each row was last written with: a frame with no output has already taken the new one
      if (rowRuns.some((runs, y) => runs && (seen[y]?.from !== selFrom(y) || seen[y]?.to !== selTo(y)))) {
        gpuDirty = true;
        render();
      }
    },
    paintAbove(pixels, above) {
      if (above !== undefined) edgeRuns = above;
      const show = pixels > 0 && edgeRuns !== null;
      // the backdrop is not moved with the pane's layer parts: the view's offset is drawn into the picture
      if (show || showEdge || pixels !== shift) {
        showEdge = show;
        shift = pixels;
        gpuDirty = true;
        render();
      }
    },
    dispose() {
      gone = true;
      for (const event of INTERACT_FLUSH_EVENTS) paneRoot.removeEventListener(event, flushOnInteract, { capture: true });
      if (mirrorTimer !== null) {
        clearTimeout(mirrorTimer);
        mirrorTimer = null;
      }
      mirrorSyncQueue.delete(flushMirror);
      stopRepaint();
      // the backdrop composes the panes left: nothing of this one stays on it
      forgetPane();
      place.dispose();
      host.freePane(pane);
      pane = null;
      text.classList.remove("is-mirror");
      // the frame stays see-through while another layer in it still draws on the backdrop
      if (!frame?.querySelector(".ghostty-text.is-mirror")) frame?.removeAttribute("data-backdrop-pane");
    },
  };
}
