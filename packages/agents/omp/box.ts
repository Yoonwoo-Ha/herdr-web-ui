/** omp draws all it asks in a box: with lines, with signs of a Nerd Font, or with letters only. */
export interface Box {
  title: string;
  /** Its rows, parted where a line goes across. */
  parts: string[][];
  /** Rows go on above or below: a bar at the right says so. */
  scrolls: boolean;
  /** How wide a row may be. */
  columns: number;
}

const TOP = /^(?:╭─|\+-) (\S.*?) (?:─+╮|-+\+)$/;
const END = /^(?:╰─+╯|\+-+\+)$/;
const ACROSS = /^(?:├─+┤|\+-+\+)$/;

/** The box that has the keys: under it are only omp's own lines. */
export function boxOn(lines: readonly string[]): Box | null {
  const end = lines.findLastIndex((line) => END.test(line));
  const top = lines.findLastIndex((line, at) => at < end && TOP.test(line));
  const [, title] = TOP.exec(lines[top] ?? "") ?? [];
  if (!title || lines.slice(end + 1).filter(Boolean).length > 8) return null;
  const parts: string[][] = [[]];
  for (const line of lines.slice(top + 1, end)) {
    if (ACROSS.test(line)) parts.push([]);
    else if (/^[│|] .* ?[│|]$/.test(line)) parts.at(-1)!.push(line.slice(2, -1).replace(/ $/, ""));
    else return null;
  }
  const scrolls = parts.length === 1 && parts[0]!.every((row) => /[█│|]$/.test(row));
  return {
    title, scrolls, columns: Bun.stringWidth(lines[end]!) - 4 - Number(scrolls),
    parts: parts.map((rows) => rows.map((row) => (scrolls ? row.slice(0, -1) : row).trimEnd())),
  };
}

/** The pointer, and the marks of an answer that is taken or not. */
export const POINTER = "[❯>\\uf054]";
const TAKEN = ["◉", "●", "\uf192", "(o)", "☑", "\uf14a", "[x]"], FREE = ["○", "\uf10c", "( )", "☐", "\uf096", "[ ]"], MANY = ["☑", "\uf14a", "[x]", "☐", "\uf096", "[ ]"];
const ANSWER = new RegExp(`^(${POINTER}| ) (◉|●|○|\\uf192|\\uf10c|\\(o\\)|\\( \\)|☑|☐|\\uf14a|\\uf096|\\[x\\]|\\[ \\]) (.*)$`);

export interface Row { pointer: boolean; taken: boolean; many: boolean; label: string; more: string[] }

/** The answers among these rows, each with the lines under it, and what stands before the first. */
export function answersIn(lines: readonly string[]): { head: string[]; rows: Row[]; tail: string[] } {
  const rows: Row[] = [], head: string[] = [], tail: string[] = [];
  for (const line of lines) {
    const [, pointer, mark, label] = ANSWER.exec(line) ?? [];
    if (mark && tail.length === 0 && [...TAKEN, ...FREE].includes(mark)) rows.push({ pointer: pointer !== " ", taken: TAKEN.includes(mark), many: MANY.includes(mark), label: label!, more: [] });
    else if (rows.length === 0) head.push(line);
    else if (tail.length === 0 && /^ {4,}\S/.test(line)) rows.at(-1)!.more.push(line);
    else tail.push(line);
  }
  return { head, rows, tail };
}
