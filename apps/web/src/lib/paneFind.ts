import type { PaneFindMatch, PaneFindResponse } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { viewRows } from "./terminalScreen.ts";
import { sameFindMatch, type FindCellRect } from "./terminalViewport.ts";

/** A stale native range must not be used for the user's next search. */
export function findResultAfterError(result: PaneFindResponse | null, cause: unknown): PaneFindResponse | null {
  return cause instanceof ApiError && cause.code === "stale_content" ? null : result;
}

type LocalTerminal = Pick<GhosttyTerminal, "search" | "searchRevision" | "scrollOffsetPixels" | "rows" | "cols" | "buffer" | "scrollLines">;
type Direction = "forward" | "backward" | "refresh";
const MATCH_WINDOW = 1024;

// Only the live viewer owns this index. Keep four coordinates per result, with no terminal text,
// and release the index when the bar clears the result. The protocol window stays bounded.
interface SearchIndex {
  owner: LocalTerminal;
  revision: number;
  query: string;
  coordinates: Uint32Array;
}
const indexes = new WeakMap<PaneFindResponse, SearchIndex>();

function indexMatches(term: LocalTerminal, query: string): SearchIndex {
  const found = term.search(query);
  const coordinates = new Uint32Array(found.length * 4);
  for (let i = 0; i < found.length; i++) {
    const { start, end } = found[found.length - 1 - i]!;
    coordinates[i * 4] = start.y;
    coordinates[i * 4 + 1] = start.x;
    coordinates[i * 4 + 2] = end.y;
    coordinates[i * 4 + 3] = end.x;
  }
  return { owner: term, revision: term.searchRevision, query, coordinates };
}

function rangeAt(coords: Uint32Array, i: number): PaneFindMatch {
  return { start: { row: coords[i * 4]!, col: coords[i * 4 + 1]! }, end: { row: coords[i * 4 + 2]!, col: coords[i * 4 + 3]! } };
}

// The first match ending on or after row, or the first starting after it.
function boundary(coords: Uint32Array, row: number, after: boolean): number {
  let lo = 0, hi = coords.length / 4;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (after ? coords[mid * 4]! <= row : coords[mid * 4 + 2]! < row) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Ghostty joins soft wraps. A refresh after output never moves the user's view. */
export function localPaneFind(term: LocalTerminal, query: string, direction: Direction, previous: PaneFindResponse | null): PaneFindResponse {
  const revision = term.searchRevision;
  const rows = viewRows(term);
  const step = direction === "backward" ? -1 : 1;
  const last = previous && indexes.get(previous);
  if (last?.owner !== term || last.query !== query) previous = null;
  const search = previous && last?.revision === revision ? last : indexMatches(term, query);
  const { coordinates } = search;
  const total = coordinates.length / 4;
  const at = (i: number) => rangeAt(coordinates, i);
  if (!total) return { total, match: null, current: null, content_revision: revision, matches: [] };
  let index = -1;
  if (previous?.match && previous.current !== null && previous.current <= total && sameFindMatch(previous.match, at(previous.current - 1))) {
    index = previous.current - 1;
    if (direction !== "refresh") index = (index + step + total) % total;
  }
  if (index < 0) {
    // Begin at the visible edge and wrap around if all matches are behind it.
    index = step > 0 ? boundary(coordinates, rows.viewportY, false) : boundary(coordinates, rows.viewportY + term.rows - 1, true) - 1;
    if (index === total) index = 0;
    if (index < 0) index = total - 1;
  }
  const match = at(index);
  if (direction !== "refresh" && (match.start.row < rows.viewportY || match.end.row >= rows.viewportY + term.rows)) {
    const top = Math.min(rows.baseY, Math.max(0, match.start.row - Math.floor(term.rows / 2)));
    term.scrollLines(top - rows.viewportY);
  }
  const from = Math.max(0, Math.min(index - MATCH_WINDOW / 2, total - MATCH_WINDOW));
  const matches = Array.from({ length: Math.min(total, MATCH_WINDOW) }, (_, i) => at(from + i));
  const result = { total, current: index + 1, match, content_revision: revision, matches };
  indexes.set(result, search);
  return result;
}

export function localFindRects(term: LocalTerminal, result: PaneFindResponse): FindCellRect[] {
  if (term.searchRevision !== result.content_revision) return [];
  const rows = viewRows(term);
  const top = rows.viewportY, bottom = top + term.rows - 1;
  // A fractional upward scroll exposes the bottom of the previous row. Keep row zero
  // at the viewport origin so the shared pixel translation also positions row -1.
  const first = term.scrollOffsetPixels > 0 ? Math.max(0, top - 1) : top;
  const rects: FindCellRect[] = [];
  const search = indexes.get(result);
  if (!search || search.owner !== term) return [];
  const { coordinates } = search;
  const limit = boundary(coordinates, bottom, true);
  for (let i = boundary(coordinates, first, false); i < limit; i++) {
    const match = rangeAt(coordinates, i);
    const current = sameFindMatch(result.match, match);
    for (let row = Math.max(first, match.start.row); row <= Math.min(bottom, match.end.row); row++) {
      const col = row === match.start.row ? match.start.col : 0;
      const end = row === match.end.row ? match.end.col + (rows.getLine(row)?.getCell(match.end.col)?.getWidth() || 1) : term.cols;
      rects.push({ row: row - top, col, width: Math.min(term.cols, end) - col, current });
    }
  }
  return rects;
}
