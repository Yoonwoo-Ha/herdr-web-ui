import { expect, test } from "bun:test";
import { clearTail, placeIn, readPaint, rowOfPlace, screenText, shows } from "./painted.ts";
import { ghosttyRows } from "./screenRows.ts";
import { GhosttyVt } from "./vt.ts";

const OVER = "\x1b[?1049h";
const rowsOf = (vt: GhosttyVt): string[] => { const all = ghosttyRows(vt); return Array.from({ length: all.length }, (_, row) => all.getLine(row)!.translateToString().trimEnd()); };
async function terminal(cols: number, rows: number): Promise<GhosttyVt> {
  const vt = await GhosttyVt.create(cols, rows);
  vt.setScrollback(10_000_000);
  return vt;
}
/** The screen as herdr-core paints it: each row for itself, though two may be one line. `above`: with the old lines first, as for one who comes. */
function paintOf(vt: GhosttyVt, above = false): string {
  const all = rowsOf(vt), { baseY, cursorX, cursorY } = ghosttyRows(vt), old = above && baseY > 0 ? `${all.slice(0, baseY).join("\r\n")}\x1b[0m\r\n${"\n".repeat(vt.rows)}` : "";
  return `\x18\x1b[!p\x1b[H\x1b[2J${old}\x1b[H\x1b[2J\x1b[H${all.slice(baseY).join("\r\n").trimEnd()}\x1b[${cursorY + 1};${cursorX + 1}H`;
}
/** Another size, as openTerminal does it. */
async function turn(vt: GhosttyVt, paint: string, cols: number, rows: number): Promise<void> {
  const painted = await readPaint(new TextEncoder().encode(paint), cols, rows);
  vt.resize(cols, rows, 8, 16);
  if (!shows(vt, painted)) {
    clearTail(vt, painted, (rows) => vt.resize(cols, rows, 8, 16));
    vt.write(paint);
  }
  expect(screenText(ghosttyRows(vt), rows)).toBe(painted.text);
}

const LINES = {
  "short lines": (i: number) => `#${i}#`,
  "lines of a few rows": (i: number) => `#${i}# ${"the quick brown fox jumps over the lazy dog ".repeat(i % 6)}end`,
  "wide letters and empty lines": (i: number) => i % 4 ? `#${i}# ${"한글로 된 긴 줄이 접힙니다 ".repeat(i % 5)}` : "",
  "rows with blanks up to the edge": (i: number) => `#${i}#`.padEnd(90),
};
for (const [what, line] of Object.entries(LINES)) test(`a terminal that is given other sizes has each of its lines once and in order: ${what}`, async () => {
  const runtime = await terminal(90, 30), letters = (vt: GhosttyVt): string => rowsOf(vt).join("").replace(/\s/g, "");
  runtime.write(`${Array.from({ length: 150 }, (_, i) => line(i + 1)).join("\r\n")}\r\n$ `);
  const viewer = await terminal(90, 30);
  viewer.write(paintOf(runtime, true));
  for (const [cols, rows] of [[53, 37], [200, 120], [40, 12], [118, 35], [90, 30]] as const) {
    runtime.resize(cols, rows, 8, 16);
    await turn(viewer, paintOf(runtime), cols, rows);
    expect(letters(viewer)).toBe(letters(runtime));
    for (const vt of [runtime, viewer]) vt.write(`printed at ${cols}\r\n$ `);
  }
  runtime.dispose();
  viewer.dispose();
});

test("lines that fit in each size stand row for row as they do in the runtime, empty ones and blanks too", async () => {
  const runtime = await terminal(90, 30), viewer = await terminal(90, 30);
  runtime.write(`${Array.from({ length: 150 }, (_, i) => i % 5 < 2 ? "" : `  #${i}#   a  b`).join("\r\n")}\r\n$ `);
  viewer.write(paintOf(runtime, true));
  // the paint of an attachment leaves an empty row over the screen
  const own = (vt: GhosttyVt): string[] => rowsOf(vt).slice(0, 100);
  for (const [cols, rows] of [[53, 37], [200, 120], [40, 12], [118, 35]] as const) {
    runtime.resize(cols, rows, 8, 16);
    await turn(viewer, paintOf(runtime), cols, rows);
    expect(own(viewer)).toEqual(own(runtime));
  }
  runtime.dispose();
  viewer.dispose();
});

test("a wide letter where the old lines end is cut from the screen whole and stays above it whole", async () => {
  const viewer = await terminal(40, 6), line = `${"a".repeat(58)}한${"b".repeat(200)}`;
  viewer.write(line.match(/.{1,40}/g)!.join("\r\n"));
  await turn(viewer, `\x1b[H\x1b[2J${"b".repeat(60)}\r\n${"b".repeat(60)}\r\n${"b".repeat(60)}\r\n${"b".repeat(20)}`, 60, 4);
  expect(rowsOf(viewer).join("")).toBe(line);
  viewer.dispose();
});

test("what somebody reads is found again in lines that came anew, broken at another width and with more behind them", async () => {
  const lines = Array.from({ length: 300 }, (_, i) => `#${i}# the quick brown fox jumps over the lazy dog and on`), before = await terminal(40, 20), after = await terminal(70, 30);
  before.write(lines.join("\r\n"));
  expect(placeIn(ghosttyRows(before))).toBeNull();
  before.scrollFromBottom(200);
  const first = rowsOf(before)[ghosttyRows(before).viewportY]!, place = placeIn(ghosttyRows(before))!;
  after.write([...lines, ...lines.slice(0, 30)].join("\r\n"));
  expect(rowsOf(after)[rowOfPlace(ghosttyRows(after), place)!]).toContain(first.trim());
  after.write("\x1bc");
  expect(rowOfPlace(ghosttyRows(after), place)).toBeNull();
  before.dispose();
  after.dispose();
});

test("among lines that are all alike, and from an empty one, somebody reads on at the same row", async () => {
  const vt = await terminal(40, 20), at = (rows: string[]): string => `first\r\n${rows.join("\r\n")}`, alike = Array.from({ length: 300 }, () => "progress");
  vt.write(at(alike));
  vt.scrollFromBottom(200);
  const row = ghosttyRows(vt).viewportY, place = placeIn(ghosttyRows(vt))!;
  vt.write("\r\nprogress".repeat(50));
  expect(rowOfPlace(ghosttyRows(vt), place)).toBe(row);
  // the oldest ones are gone, and nothing but a line further down tells where it was
  const late = await terminal(40, 20), marked = alike.map((line, i) => i === 110 ? "checkpoint" : line), long = await terminal(40, 20);
  long.write(marked.join("\r\n"));
  long.scrollFromBottom(180);
  late.write(marked.slice(20).join("\r\n"));
  expect(rowOfPlace(ghosttyRows(late), placeIn(ghosttyRows(long))!)).toBe(ghosttyRows(long).viewportY - 20);
  for (const vt of [long, late]) vt.write("\x1bc");
  long.write(alike.join("\r\n"));
  long.scrollFromBottom(180);
  late.write(alike.slice(20).join("\r\n"));
  expect(rowOfPlace(ghosttyRows(late), placeIn(ghosttyRows(long))!)).toBe(ghosttyRows(long).viewportY - 20);
  long.dispose();
  late.dispose();
  const other = await terminal(40, 20);
  other.write(at(alike.map((line, i) => i % 4 ? "" : `${line} ${i}`)));
  other.scrollFromBottom(200);
  while (rowsOf(other)[ghosttyRows(other).viewportY] !== "") other.scrollFromBottom(ghosttyRows(other).baseY - ghosttyRows(other).viewportY + 1);
  expect(rowOfPlace(ghosttyRows(other), placeIn(ghosttyRows(other))!)).toBe(ghosttyRows(other).viewportY);
  vt.dispose();
  other.dispose();
});

test("of lines that stand there several times somebody reads on at the one they read, and at none where that is gone", async () => {
  const same = "the same line of more than thirty letters", vt = await terminal(80, 20), lines = Array.from({ length: 300 }, (_, i) => i % 10 ? `step ${i}` : same);
  vt.write(lines.join("\r\n"));
  while (rowsOf(vt)[ghosttyRows(vt).viewportY] !== same || ghosttyRows(vt).viewportY > 150) vt.scrollFromBottom(ghosttyRows(vt).baseY - ghosttyRows(vt).viewportY + 1);
  const row = ghosttyRows(vt).viewportY, place = placeIn(ghosttyRows(vt))!, more = Array.from({ length: 120 }, (_, i) => i % 10 ? `later ${i}` : same);
  for (const [gone, wanted] of [[0, row], [70, row - 70], [row, 0], [row + 5, null]] as const) {
    const now = await terminal(80, 20);
    now.write([...lines, ...more].slice(gone).join("\r\n"));
    expect(rowOfPlace(ghosttyRows(now), place)).toBe(wanted);
    now.dispose();
  }
  // a program that printed it anew has changed a line of it: only its surroundings tell, and they are there once
  const anew = await terminal(80, 20);
  anew.write([...lines.slice(0, row + 12), "changed", ...lines.slice(row + 13)].slice(30).join("\r\n"));
  expect(rowOfPlace(ghosttyRows(anew), place)).toBe(row - 30);
  anew.dispose();
  vt.dispose();
});

test("a full-screen program that is given another size leaves the lines under it", async () => {
  const runtime = await terminal(90, 30), all = Array.from({ length: 80 }, (_, i) => `#${i + 1}#`);
  runtime.write(`${all.join("\r\n")}\r\n$ `);
  const viewer = await terminal(90, 30), program = `${OVER}\x1b[H\x1b[2Jan editor`;
  viewer.write(paintOf(runtime, true) + program);
  runtime.resize(120, 50, 8, 16);
  await turn(viewer, paintOf(runtime) + program, 120, 50);
  expect(viewer.alternate()).toBe(true);
  viewer.write("\x1b[?1049l");
  expect(rowsOf(viewer).filter((row) => row.startsWith("#"))).toEqual(all);
  runtime.dispose();
  viewer.dispose();
});

test("the lines under a full-screen program take the new size though the program shows the same", async () => {
  const runtime = await terminal(40, 6), viewer = await terminal(40, 6), program = `${OVER}\x1b[H\x1b[2Jan editor`;
  runtime.write(Array.from({ length: 10 }, (_, i) => `${i} `.padEnd(71, "x")).join("\r\n"));
  viewer.write(paintOf(runtime, true) + program);
  runtime.resize(80, 8, 8, 16);
  await turn(viewer, paintOf(runtime) + program, 80, 8);
  viewer.write("\x1b[?1049l");
  expect(rowsOf(viewer).slice(-8)).toEqual(rowsOf(runtime).slice(-8));
  expect(rowsOf(viewer).join("").replace(/\s/g, "")).toBe(rowsOf(runtime).join("").replace(/\s/g, ""));
  runtime.dispose();
  viewer.dispose();
});

test("what the old lines do not reach is painted as it is", async () => {
  const viewer = await terminal(40, 10);
  viewer.write("one\r\ntwo");
  await turn(viewer, "\x1b[H\x1b[2Jsomething else\r\nthat is longer than all that stood there", 60, 12);
  expect(rowsOf(viewer).join(" ").trim()).toBe("something else that is longer than all that stood there");
  viewer.dispose();
});
