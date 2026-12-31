/** Signs that stand together, those that are left of them, and whether they may begin or end words of a look of their own. */
interface Run { sign: string; size: number; from: number; to: number; opens: boolean; closes: boolean }
/** Words between two such: where they end, and how many signs stand on each side of them. */
export interface Pair { to: number; size: number }

const isBlank = (sign: string): boolean => !/\S/.test(sign), isMark = (sign: string): boolean => /[\p{P}\p{S}]/u.test(sign);
/** Letters and marks of Korean, Japanese and Chinese. */
const FAR = /[\u1100-\u11ff\u20a9\u2329\u232a\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97c\uac00-\ud7fb\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uffee\u{16fe0}-\u{1b2fb}\u{20000}-\u{3fffd}]/u;
/**
 * What stands on both sides of a run tells what it may do, by the rules of CommonMark but for two things. Beside a letter of Korean, Japanese or Chinese
 * a bracket takes nothing from it: `**가(나)**는`. And where all of its words are struck out, they stand right at it all the same: `**~~a~~**b`.
 */
function runOf(line: string, from: number, to: number): Run {
  const sign = line[from]!;
  let start = from, end = to;
  if (sign === "*") { while (line[start - 1] === "~") start--; while (line[end] === "~") end++; }
  // a sign that only says how the one before it looks is none by itself
  const before = (at: number): string => /(.)[\ufe00-\ufe0e]?$/su.exec(line.slice(Math.max(0, at - 3), at))?.[1] ?? "", after = (at: number): string => String.fromCodePoint(line.codePointAt(at) ?? 0x20);
  const left = before(from), right = after(to), isFar = FAR.test(left) || FAR.test(right);
  /** Whether words begin at `inner`, or end there, with this on the other side of the run. */
  const isAt = (inner: string, outer: string): boolean => !isBlank(inner) && (!isMark(inner) || isBlank(outer) || isMark(outer) || isFar);
  // within a word it is a letter
  const isPart = (outer: string): boolean => sign === "_" && !isBlank(outer) && !isMark(outer);
  return { sign, size: to - from, from, to, opens: !isPart(left) && (isAt(right, left) || isAt(after(end), left)), closes: !isPart(right) && (isAt(left, right) || isAt(before(start), right)) };
}

/**
 * Where in a line words begin that are strong, slanted or struck out, by the rules of CommonMark. All of it is looked through once: where each run that
 * begins some looks for its own end, thousands that have none take seconds. `nameAt` gives the end of a name that begins with such signs.
 */
export function pairsOf(line: string, nameAt: (at: number) => number): ReadonlyMap<number, Pair> {
  const pairs = new Map<number, Pair>(), open: Run[] = [], floors = new Map<string, number>(), runs = /\*+|_+|~+/g;
  for (let found = runs.exec(line); found; found = runs.exec(line)) {
    const run = runOf(line, found.index, runs.lastIndex), { sign, size } = run, name = nameAt(found.index), kind = `${sign}${run.opens}${size % 3}`;
    if (name > 0) { runs.lastIndex = name; continue; }
    // only two strike out: with one, Korean and Japanese write from where to where ("3~6개를 300~800줄")
    if (sign === "~" && size !== 2) continue;
    while (run.closes && run.from < run.to) {
      const floor = floors.get(kind) ?? 0;
      let at = open.length - 1;
      // where one of the two may do both, their signs together are no multiple of three, or each of them is one
      while (at >= floor && !(open[at]!.sign === sign && (sign === "~" || !(run.opens || open[at]!.closes) || (open[at]!.size + size) % 3 > 0 || size % 3 === 0))) at--;
      // from there down there is none for one of its kind
      if (at < floor) { floors.set(kind, open.length); break; }
      const other = open[at]!, both = Math.min(2, other.to - other.from, run.to - run.from);
      pairs.set(other.to -= both, { to: run.from += both, size: both });
      open.length = other.from < other.to ? at + 1 : at;
      for (const [kind, floor] of floors) if (floor > open.length) floors.set(kind, open.length);
    }
    if (run.opens && run.from < run.to) open.push(run);
  }
  return pairs;
}
