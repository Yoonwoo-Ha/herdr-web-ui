import { expect, test } from "bun:test";
import { localFindRects, localPaneFind } from "../paneFind.ts";
import { activeBuffer } from "./screenRows.ts";
import { selectionText } from "./selection.ts";
import { GhosttyVt } from "./vt.ts";

async function history(text: string, cols = 20, rows = 3) {
  const vt = await GhosttyVt.create(cols, rows);
  vt.setScrollback(1_000_000);
  vt.write(text);
  const buffer = activeBuffer(vt);
  return {
    cols, rows, buffer, searchRevision: 1, scrollOffsetPixels: 0,
    search: (query: string) => vt.search(query),
    scrollLines(amount: number) {
      const { baseY, viewportY } = buffer.active;
      vt.scrollFromBottom(Math.max(0, Math.min(baseY, baseY - viewportY - amount)));
    },
    write(data: string) { vt.write(data); this.searchRevision++; },
    [Symbol.dispose]() { vt.dispose(); },
  };
}

test("steps both ways through history, wraps and leaves the selection text intact", async () => {
  using term = await history("needle 1\r\n2\r\n3\r\n4\r\nneedle 5");
  const last = localPaneFind(term, "needle", "backward", null);
  expect(last).toMatchObject({ total: 2, current: 2, match: { start: { row: 4, col: 0 } } });
  const first = localPaneFind(term, "needle", "backward", last);
  expect(first.current).toBe(1);
  expect(term.buffer.active.viewportY).toBe(0);
  expect(localFindRects(term, first)).toEqual([{ row: 0, col: 0, width: 6, current: true }]);
  expect(selectionText(term.buffer.active, [0, 0], [8, 4], false, "\n")).toBe("needle 1\n2\n3\n4\nneedle 5");
  expect(localPaneFind(term, "needle", "backward", first).current).toBe(2);
  expect(term.buffer.active.viewportY).toBe(2);
  expect(localPaneFind(term, "needle", "forward", last).current).toBe(1);
  expect(term.buffer.active.viewportY).toBe(0);
});

test("matches literal text across soft wraps and includes the full width of Korean characters", async () => {
  using term = await history("abcdef한글검사\r\nx.y\r\nxay", 10, 4);
  const found = localPaneFind(term, "한글검사", "forward", null);
  expect(localFindRects(term, found)).toEqual([
    { row: 0, col: 6, width: 4, current: true }, { row: 1, col: 0, width: 4, current: true },
  ]);
  expect(localPaneFind(term, "검사x", "forward", null).total).toBe(0);
  expect(localPaneFind(term, "x.y", "forward", null).total).toBe(1);
});

test("matches smart case and invalidates hits after an in-place edit without jumping", async () => {
  using term = await history("Word word\r\nno\r\nno\r\nword");
  expect(localPaneFind(term, "Word", "refresh", null).total).toBe(1);
  const found = localPaneFind(term, "word", "backward", null);
  expect(found.total).toBe(3);
  term.write("\rnone");
  expect(localFindRects(term, found)).toEqual([]);
  const refreshed = localPaneFind(term, "word", "refresh", found);
  expect(refreshed.total).toBe(2);
  expect(term.buffer.active.viewportY).toBe(1);
  expect(localPaneFind(term, "missing", "forward", null).match).toBeNull();
  expect(term.buffer.active.viewportY).toBe(1);
});

test("keeps the newest hit highlighted past 1024 results and searches only the active screen", async () => {
  using term = await history("here\r\n".repeat(1100));
  let scans = 0;
  const search = term.search;
  term.search = query => { scans++; return search(query); };
  const found = localPaneFind(term, "here", "backward", null);
  expect(found.current).toBe(1100);
  expect(found.matches).toHaveLength(1024);
  expect(localFindRects(term, found).some(hit => hit.current)).toBeTrue();
  const next = localPaneFind(term, "here", "backward", found);
  expect(scans).toBe(1);
  term.scrollLines(-1100);
  expect(localFindRects(term, next).map(hit => hit.row)).toEqual([0, 1, 2]);
  expect(localPaneFind(term, "absent", "forward", next).total).toBe(0);
  term.scrollLines(1100);
  term.write("\x1b[?1049h\x1b[Hother");
  expect(localPaneFind(term, "here", "backward", null).total).toBe(0);
  expect(localPaneFind(term, "other", "backward", null).total).toBe(1);
  term.write("\x1b[?1049l");
  expect(localPaneFind(term, "here", "backward", null).total).toBe(1100);
});

test("a partially visible preceding row shares the scrolling highlight offset", async () => {
  using term = await history("hit\r\nhit\r\nhit\r\nhit");
  const result = localPaneFind(term, "hit", "refresh", null);
  const rows = () => localFindRects(term, result).map(hit => hit.row);
  expect(rows()).toEqual([0, 1, 2]);
  term.scrollOffsetPixels = 0.5;
  expect(rows()).toEqual([-1, 0, 1, 2]);
  term.scrollOffsetPixels = 0;
  expect(rows()).toEqual([0, 1, 2]);
});
