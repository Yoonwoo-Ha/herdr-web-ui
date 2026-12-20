import type { DrawnRun } from "./renderer.ts";
import type { GhosttyRun } from "./vt.ts";
import type { WheelFrame } from "./wheelMotion.ts";

/** Rows with the same text can still differ in column placement, style or predicted input. */
export function sameRuns(a: readonly GhosttyRun[] | null, b: readonly GhosttyRun[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ra = a[i]!, rb = b[i]!;
    if (ra.x !== rb.x || ra.flags !== rb.flags || ra.cells.length !== rb.cells.length) return false;
    if (((ra as DrawnRun).predicted ?? false) !== ((rb as DrawnRun).predicted ?? false)) return false;
    if ((ra.fg ?? null) !== (rb.fg ?? null) || (ra.bg ?? null) !== (rb.bg ?? null)) return false;
    for (let c = 0; c < ra.cells.length; c++) {
      const ca = ra.cells[c]!, cb = rb.cells[c]!;
      if (ca !== cb && (ca.text !== cb.text || ca.wide !== cb.wide)) return false;
    }
  }
  return true;
}

/** the columns of view row `y` a selection covers, end excluded, or null */
export type RowSelection = (y: number) => readonly [number, number] | null;

/** the grid a text layer draws, cells in CSS pixels */
export interface Grid { readonly cols: number; readonly rows: number; readonly cellW: number; readonly cellH: number }

type FrameRows = (visit: (y: number, runs: GhosttyRun[]) => void) => boolean;

export interface TextLayer {
  readonly kind: "dom" | "webgl2";
  readonly element: HTMLElement;
  fit(grid: Grid, nativeScrollActive: boolean): void;
  restyle(nativeScrollActive: boolean): void;
  /** Prepare each dirty row during the frame and commit the writes after the frame returns. */
  paint(frame: FrameRows, selection: RowSelection, motion?: () => WheelFrame | null): { changed: boolean; dirty: number[] };
  moveRows(frame: WheelFrame | null): void;
  /** Fill the viewport rows the frame did not supply when leaving native scrolling. */
  repaint(row: (y: number) => GhosttyRun[] | null, selection: RowSelection, dirty: ReadonlySet<number>): boolean;
  reselect(selection: RowSelection, nativeScrollActive: boolean): void;
  /** Draws the rows `ys` from `row` again (their guessed typing changed); true when one of them looks different. */
  redrawRows(ys: readonly number[], row: (y: number) => GhosttyRun[], selection: RowSelection): boolean;
  /** Prepare the partial row before the shell applies the shared sub-row transform. */
  paintAbove(pixels: number, above?: GhosttyRun[] | null): void;
  dispose(): void;
}
