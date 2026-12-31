/** What takes two cells of a terminal: Hangul, Chinese, Japanese, full-width signs and emoji, also one that is put together of several, as a flag is of two letters. */
const WIDE = /((?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}\ufe0f|[\d#*]\ufe0f\u20e3|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation})(?:\ufe0f|\p{Emoji_Modifier}|\u200d\p{Extended_Pictographic})*)/u;
/** The parts of a text: each second one takes two cells. */
export const byCells = (text: string): string[] => text.split(WIDE);
/** Whether `text` is drawn with lines and blocks, so that its columns have to stand under each other. */
export const isDrawing = (text: string): boolean => /[\u2500-\u259f]/.test(text);

/** Blanks in a drawing, from `at` on, and how many cells they take so that what is behind them stands in its column. */
export interface Gap { at: number; blanks: number; cells: number }
/** Signs from which a line goes down, and those to which one comes from above. */
const DOWN = "┌┏╔╭┐┓╗╮┬┳╦├┣╠┤┫╣┼╋╬│┃║", UP = "└┗╚╰┘┛╝╯┴┻╩├┣╠┤┫╣┼╋╬│┃║", LOOSE = "│┃║", ROW = /^ *[│┃║].*[│┃║] *$/;
/** Longer ones are what a program printed, and no picture. So often the rest is looked at once more as some lines turn out to be crooked. */
const MOST = 20_000, ROUNDS = 4;
/** A line down a drawing, and the column it stands in. Where one that is not `isDone` goes nobody knows, and a crooked one ends in another column than it begins in. */
interface Line { column: number; isDone: boolean; isCrooked: boolean }
/** Such a sign, with its column and the blanks right before it, and the line that it is of: `begins` one there. */
interface Edge { sign: string; at: number; column: number; blanks: number; line?: Line | undefined; begins: boolean }

/** Those of a row, which begins `at` there. */
function edgesIn(row: string, at: number): Edge[] {
  const edges: Edge[] = [];
  let column = 0, blanks = 0;
  byCells(row).forEach((part, i) => {
    if (i % 2) { at += part.length; column += 2; blanks = 0; } else for (const sign of part) {
      if (DOWN.includes(sign) || UP.includes(sign)) edges.push({ sign, at, column, blanks, begins: false });
      blanks = sign === " " ? blanks + 1 : 0;
      at += sign.length;
      // a mark over a letter has no cell of its own
      column += /[\p{M}\u200b-\u200f]/u.test(sign) ? 0 : 1;
    }
  });
  return edges;
}
/** Those of a whole drawing, row by row. The lines down it keep their order, whatever columns they were drawn in. */
function edgesOf(text: string): Edge[][] {
  let open: Line[] = [], start = 0;
  return text.split("\n").map((row) => {
    const at = start;
    start += row.length + 1;
    // how wide a tab is tells its place, which would be another one: the lines that go through there stay as they are
    if (row.includes("\t")) { for (const line of open) line.isCrooked = true; return []; }
    const edges = edgesIn(row, at), from = edges.filter(({ sign }) => UP.includes(sign));
    if (from.length === open.length) from.forEach((edge, i) => { edge.line = open[i]; });
    // where a cell goes over several columns, or has such a sign among its words, only the outer ones are known
    else if (from.length > 1 && open.length > 1 && ROW.test(row)) { from[0]!.line = open[0]; from.at(-1)!.line = open.at(-1); return edges; }
    for (const { sign, line } of from) if (line && !DOWN.includes(sign)) line.isDone = true;
    open = edges.filter(({ sign }) => DOWN.includes(sign)).map((edge) => { edge.begins = !edge.line; return edge.line ??= { column: 0, isDone: false, isCrooked: false }; });
    return edges;
  });
}

/**
 * An agent often fills up the rows of a box as if a letter of Korean took one cell, as any other: then their edges stand beside it, in a terminal too. The corners
 * tell where these belong, in a box within a box and in the columns of a table as well, and the blanks before them take as much less, or more. A box whose corners
 * do not stand under each other tells nothing, and stays as it is.
 */
export function gapsOf(text: string): Gap[] {
  if (text.length > MOST || !isDrawing(text)) return [];
  const rows = edgesOf(text).map((row) => row.filter((edge): edge is Edge & { line: Line } => edge.line !== undefined));
  for (let round = 0; round < ROUNDS; round++) {
    const gaps: Gap[] = [];
    let isStraight = true;
    for (const row of rows) {
      let moved = 0;
      for (const [i, { sign, at, column, blanks, line, begins }] of row.entries()) {
        const off = column + moved - line.column;
        if (begins) line.column += off;
        if (begins || off === 0 || !line.isDone || line.isCrooked) continue;
        // a line across is as long as it is, and one at the beginning of a row stands where it stands
        if (!LOOSE.includes(sign) && (blanks === 0 || i === 0)) { line.isCrooked = true; isStraight = false; }
        if (i === 0) break;
        const cells = Math.max(1, blanks - off);
        if (blanks === 0 || cells === blanks) continue;
        gaps.push({ at: at - blanks, blanks, cells });
        moved += cells - blanks;
      }
    }
    if (isStraight) return gaps;
  }
  return [];
}
