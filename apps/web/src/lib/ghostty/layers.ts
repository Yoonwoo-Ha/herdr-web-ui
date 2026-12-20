import type { LinkUnderline, Selection } from "../terminalSelection/index.ts";
import { themeColors, type RendererTheme } from "./renderer.ts";

/** the selection drawn on a row of the screen: the columns it covers there, or null */
export type RowSelection = (y: number) => readonly [number, number] | null;
type Cell = { readonly width: number; readonly height: number };

/**
 * xterm's structure and class names, which the page's styles and the browser scripts read: the viewport paints the
 * theme's background, the screen holds the grid, the selection is drawn under its rows
 */
export function terminalLayers(background: string): { element: HTMLElement; viewport: HTMLElement; screen: HTMLElement; selectionLayer: HTMLElement } {
  const element = document.createElement("div");
  element.className = "terminal xterm ovis-terminal";
  element.dir = "ltr";
  const viewport = document.createElement("div");
  viewport.className = "xterm-viewport";
  Object.assign(viewport.style, { position: "absolute", inset: "0", background });
  const screen = document.createElement("div");
  screen.className = "xterm-screen";
  const selectionLayer = document.createElement("div");
  selectionLayer.className = "xterm-selection";
  selectionLayer.setAttribute("aria-hidden", "true");
  Object.assign(selectionLayer.style, { position: "absolute", inset: "0", pointerEvents: "none" });
  screen.append(selectionLayer);
  screen.style.position = "relative";
  const helpers = document.createElement("div");
  helpers.className = "xterm-helpers";
  screen.append(helpers);
  element.append(viewport, screen);
  return { element, viewport, screen, selectionLayer };
}

/** the layer a link's underline is drawn in, over the screen's rows */
export function underlineLayer(screen: HTMLElement): HTMLElement {
  const underline = document.createElement("div");
  underline.className = "ghostty-link";
  underline.setAttribute("aria-hidden", "true");
  screen.append(underline);
  return underline;
}

/**
 * the selection's columns on each row of a view whose first row is `viewportY`, a line or a block (`column`) of them;
 * the renderer keeps it to repaint cached rows after a resize, so it reads the width at each call
 */
export function rowSelection(drawn: ReturnType<Selection["drawnSelection"]>, viewportY: number, cols: () => number): RowSelection {
  return (y) => {
    if (!drawn) return null;
    const line = viewportY + y;
    const { start, end, column } = drawn;
    if (line < Math.min(start[1], end[1]) || line > Math.max(start[1], end[1])) return null;
    const [from, to] = column
      ? [Math.min(start[0], end[0]), Math.max(start[0], end[0])]
      : [line === start[1] ? start[0] : 0, line === end[1] ? end[0] : cols()];
    return to > from ? [from, to] : null;
  };
}

/**
 * The selection's rectangles, one a row, in the selection's colour under the rows, as xterm's selection layer draws them;
 * a view `subRow` pixels between rows draws the strip of the row above it too. Returns the key of what the layer shows,
 * and draws nothing when it equals `drawnKey`.
 */
export function paintSelection(layer: HTMLElement, cell: Cell, rows: number, subRow: number, theme: RendererTheme, selected: RowSelection, hasSelection: boolean, drawnKey: string | null): string | null {
  if (!hasSelection) {
    if (drawnKey === "") return drawnKey;
    layer.replaceChildren();
    return "";
  }
  const spans: [number, number, number][] = [];
  const startY = subRow > 0 ? -1 : 0;
  for (let y = startY; y < rows; y++) {
    const columns = selected(y);
    if (columns) spans.push([y, columns[0], columns[1]]);
  }
  const partialKey = spans.length > 0 && spans[0]![0] === -1 ? `:${subRow}` : "";
  const key = spans.length === 0 ? "" : `${cell.width}:${cell.height}${partialKey}:${spans.map((s) => `${s[0]},${s[1]},${s[2]}`).join(";")}`;
  if (key === drawnKey) return drawnKey;
  if (spans.length === 0) {
    layer.replaceChildren();
    return key;
  }
  const colour = theme.selectionBackground ?? themeColors(theme).foreground;
  layer.replaceChildren(...spans.map(([y, from, to]) => {
    const box = document.createElement("div");
    const top = y === -1 ? -subRow : y * cell.height;
    const height = y === -1 ? subRow : cell.height;
    Object.assign(box.style, { position: "absolute", left: `${from * cell.width}px`, top: `${top}px`, width: `${(to - from) * cell.width}px`, height: `${height}px`, backgroundColor: colour });
    return box;
  }));
  return key;
}

/** under the native scroller, a selection drawn moves with the rows between them */
export function shiftNativeSelection(layer: HTMLElement | undefined, drawnKey: string | null, subRow: number): void {
  if (!layer) return;
  const transform = drawnKey !== "" && subRow > 0 ? `translateY(${subRow}px)` : "";
  if (layer.style.transform !== transform) layer.style.transform = transform;
}

/** a link's underline: one line, or the first row to its end, whole rows between, and the last row to the link's end */
export function paintUnderline(element: HTMLElement, cell: Cell, cols: number, range: LinkUnderline | null): void {
  if (!range) { element.style.display = "none"; return; }
  const rows = range.end[1] - range.start[1] + 1;
  element.replaceChildren(...Array.from({ length: rows }, (_, index) => {
    const y = range.start[1] + index;
    const from = index === 0 ? range.start[0] : 0;
    const to = index === rows - 1 ? range.end[0] : cols;
    const line = document.createElement("div");
    line.className = "ghostty-link-line";
    Object.assign(line.style, { position: "absolute", left: `${from * cell.width}px`, top: `${(y + 1) * cell.height - 1}px`, width: `${(to - from) * cell.width}px`, height: "1px" });
    return line;
  }));
  element.style.display = "block";
}
