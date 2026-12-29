import type { Ways } from "./ways.ts";

export type Engine = "chromium" | "webkit";
/** Every file of ways beside this one, by what it gives out under a name that ends in WAYS: a new file needs no line here. */
const files = [...new Bun.Glob("ways*.ts").scanSync(import.meta.dir)].filter((file) => !file.endsWith(".test.ts")).sort();
const ALL = (await Promise.all(files.map((file) => import(`./${file}`) as Promise<Record<string, unknown>>)))
  .flatMap((given) => Object.entries(given).flatMap(([named, ways]) => /(?:^|_)WAYS$/.test(named) ? Object.entries(ways as Ways) : [])).map(([name, way]) => ({ name, way }));

interface One { name: string; way: Ways[string] }

/**
 * `part` is such as 1/2, the first of two. By name they take turns: ways that are about the same take about as long, so
 * each part has its share of the long ones. And only the names are alike on all machines that walk a part each: the
 * recordings come in the order in which a disk has them (ways.recorded.ts).
 */
export function partOf(ways: readonly One[], part: string): One[] {
  const [turn = 0, parts = 0] = /^[1-9]\/[1-9]$/.test(part) ? part.split("/").map(Number) : [];
  if (turn < 1 || turn > parts) throw new Error(`OVIS_WAYS_PART is 1/2, 2/2 or the like, not ${part}`);
  return [...ways].sort((one, other) => one.name < other.name ? -1 : 1).filter((_, i) => i % parts === turn - 1);
}

/** The ways of `engine` whose name has all `words`, or a part of them. */
export const waysOf = (engine: Engine, words: readonly string[] = [], part = "1/1"): One[] =>
  partOf(ALL.filter(({ name, way: { on } }) => (on ?? engine) === engine && words.every((word) => name.includes(word))), part);
