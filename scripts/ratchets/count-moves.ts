// How a count ratchet tells a move of what it counts from a new item: the files moved since the ratchets' base, the
// counted items each changed file had there and has now (each by its move key), and which items a file took in from
// another file that gave them up in the same change. The conventions ratchets (suppressions, fixed sleeps and waits,
// direct contexts) and the lint ceilings (lint.ts) judge moves with these same functions, and their writers (moves.ts,
// `lint.ts --moves`) write a record's moves with `carried`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { repo, resolveSource } from "../source-scan.ts";

/** All that git says, however much: without a word of it Node ends whatever says more than 1 MB, and some files here are longer. */
export const gitIn = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: Infinity });

/** A git listing a move is told from that git could not give: what moved cannot be known, so nothing is judged from it. */
export class GitError extends Error {}

/** The NUL-separated fields git prints for `args` in `cwd`, raw paths unquoted; a GitError with git's stderr when it fails. */
function fields(cwd: string, ...args: string[]): string[] {
  const run = gitIn(cwd, ...args);
  if (run.status !== 0) throw new GitError(`git ${args.join(" ")} failed (exit ${run.status}): ${run.stderr.trim()}`);
  return run.stdout.split("\0").filter(Boolean);
}

/**
 * The text of the file at `path`, or null when there is no file there now: gone, or a folder in its place (a file that
 * became one, or a folder on its path that is a file now). Any other failure to read throws.
 */
export function fileText(path: string): string | null {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8") : null;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
}

/**
 * Whether the code file at `from` in the checkout at `cwd` loads `to` when it runs: a stub left at a moved file's old path.
 * Read by Bun's scanner, as the cycle rule reads imports: it lists only what loads, so a type import of any shape is left out.
 */
const loads = (cwd: string, from: string, to: string): boolean =>
  /\.[cm]?[jt]sx?$/.test(from) && existsSync(join(cwd, from))
  && new Bun.Transpiler({ loader: /x$/.test(from) ? "tsx" : "ts" }).scanImports(readFileSync(join(cwd, from), "utf8"))
    .some(({ path, kind }) => path.startsWith(".") && kind !== "require-resolve"
      && resolveSource(posix.normalize(posix.join(posix.dirname(from), path.replace(/\?.*$/, ""))), new Set([to])) === to);

/**
 * Each file moved since `base`, by its path now, to its path at `base`. A move is a rename, or one that leaves at the old
 * path a stub loading the new file, for what still runs the old path (an installed release): git sees that as a changed
 * file and a copy of it.
 */
export function renamesSince(base: string, cwd: string = repo): Map<string, string> {
  const changes = (...args: string[]): string[][] => {
    const listed = fields(cwd, "diff", "--name-status", "-z", ...args);
    const rows: string[][] = [];
    // a rename or a copy names two paths after its status, any other change one
    for (let at = 0; at < listed.length;) {
      const width = /^[RC]/.test(listed[at]!) ? 3 : 2;
      rows.push(listed.slice(at, at + width));
      at += width;
    }
    return rows;
  };
  const now = changes("-M", base);
  const moves = new Map(now.filter(([status]) => status!.startsWith("R")).map(([, from, to]) => [to!, from!]));
  const paths = (status: string): string[] => now.filter(([kind]) => kind === status).map(([, path]) => path!);
  const [added, changed] = [paths("A"), paths("M")];
  // a copy from a changed file to an added one: naming only those keeps the search small, so it runs with no rename limit
  if (added.length > 0 && changed.length > 0) {
    for (const [, from, to] of changes("-C", "-l0", "--diff-filter=C", base, "--", ...added, ...changed)) if (loads(cwd, from!, to!)) moves.set(to!, from!);
  }
  return moves;
}

/**
 * The ratchets' base: the commit RATCHET_BASE names, which must be in the checkout at `cwd`, or else where HEAD left
 * origin/main; null with neither.
 */
export function ratchetBase(env: Record<string, string | undefined> = process.env, cwd: string = repo): string | null {
  const named = env["RATCHET_BASE"];
  if (named) {
    if (gitIn(cwd, "cat-file", "-e", `${named}^{commit}`).status !== 0) throw new Error(`RATCHET_BASE ${named} is not in this checkout: fetch it first, as ci.yml's Fast checks does.`);
    return named;
  }
  const base = gitIn(cwd, "merge-base", "HEAD", "origin/main");
  if (base.status === 0) return base.stdout.trim();
  if (env["CI"]) console.log("No base for the ratchets here (no RATCHET_BASE, no origin/main): they compare with nothing.");
  return null;
}

/** The text of `file` at the commit `base`, null when it has none. */
export const atBase = (base: string, file: string, cwd: string = repo): string | null => {
  const shown = gitIn(cwd, "show", `${base}:${file}`);
  return shown.status === 0 ? shown.stdout : null;
};

/**
 * The paths that changed from `base` to the checkout at `cwd`, one not yet committed included, by their path now or,
 * when gone, at the base; with the files `renames` (renamesSince) names by their path now.
 */
export function changedSince(base: string, cwd: string, renames: ReadonlyMap<string, string>): Set<string> {
  return new Set([...fields(cwd, "diff", "-z", "--name-only", "--no-renames", base), ...fields(cwd, "ls-files", "-z", "--others", "--exclude-standard"), ...renames.keys()]);
}

/**
 * The changed files' counted items, each by its move key: each file's at the base and now, with the base path it comes
 * from (its own, or the one it was renamed or copied from), and each base path's at the base, for every base path the
 * count read at the base (only those may give items).
 */
export type CountChanges = {
  files: ReadonlyMap<string, { before: readonly string[]; after: readonly string[]; source: string }>;
  sources: ReadonlyMap<string, readonly string[]>;
};

/** `from` less one of its lines for each line of `less`: a difference of multisets. */
export const without = (from: readonly string[], less: readonly string[]): string[] => {
  const left = [...from];
  for (const line of less) {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
  }
  return left;
};

/** How many times each line of `lines` comes. */
export const tally = (lines: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
};

/** The most flow from `source` to `sink` through `edges` (from, to, capacity) among `size` nodes: Edmonds-Karp, each augmenting path found breadth first. */
export function maxFlow(size: number, edges: readonly (readonly [number, number, number])[], source: number, sink: number): number {
  const left = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  for (const [from, to, capacity] of edges) left[from]![to]! += capacity;
  let flow = 0;
  for (;;) {
    const via = new Array<number>(size).fill(-1);
    via[source] = source;
    const queue = [source];
    while (queue.length > 0 && via[sink] === -1) {
      const at = queue.shift()!;
      for (let next = 0; next < size; next += 1) if (via[next] === -1 && left[at]![next]! > 0) {
        via[next] = at;
        queue.push(next);
      }
    }
    if (via[sink] === -1) return flow;
    let push = Infinity;
    for (let at = sink; at !== source; at = via[at]!) push = Math.min(push, left[via[at]!]![at]!);
    for (let at = sink; at !== source; at = via[at]!) {
      left[via[at]!]![at]! -= push;
      left[at]![via[at]!]! += push;
    }
    flow += push;
  }
}

/**
 * The files of `into` a move covers, each with the counted lines it took in. Every line such a file gained since the
 * base is, by its key, one that a base path of `changes` lost, each lost line given once. A base path is one donor
 * however many files now come from it (renamed, or copied out of it beside a stub): it loses what none of them still
 * has, and gives only when the count read it at the base and the base's record (`baseRecord`) had an entry for it, at
 * most as many lines as both its count over all of those files and their entries in `record` fell. Lines go to donors
 * by a maximum flow, so no order of reading rejects a valid move. A file with a line no donor can give takes nothing;
 * files drawing on a common donor are judged together, and when their lines cannot all be given, none of them takes anything.
 * With `partial`, a gained line whose key no donor lost at all is left out of what a file must cover, as a new item
 * the file's ceiling still holds, so a move beside one new item is credited the move and fails by the one.
 */
export function movesInto(into: readonly string[], changes: CountChanges, record: Readonly<Record<string, number>>, baseRecord: Readonly<Record<string, number>>, { partial = false }: { partial?: boolean } = {}): Map<string, number> {
  const { files, sources } = changes;
  const comeFrom = new Map<string, string[]>();
  for (const [file, { source }] of files) comeFrom.set(source, [...comeFrom.get(source) ?? [], file]);
  const lost = new Map<string, string[]>();
  const room = new Map<string, number>();
  for (const [source, before] of sources) {
    const entry = baseRecord[source] ?? 0;
    if (entry === 0) continue;
    const paths = new Set([source, ...comeFrom.get(source) ?? []]);
    const after = [...paths].flatMap((file) => files.get(file)?.after ?? []);
    const entryNow = [...paths].reduce((sum, file) => sum + (record[file] ?? 0), 0);
    const capacity = Math.min(before.length - after.length, entry - entryNow);
    if (capacity > 0) {
      lost.set(source, without(before, after));
      room.set(source, capacity);
    }
  }
  const sourceOf = (file: string): string => files.get(file)?.source ?? file;
  /** The lines of `lines` some donor other than `file`'s own base path lost, each kept as often as those donors lost it. */
  const givable = (file: string, lines: readonly string[]): string[] => {
    const lostElsewhere = tally([...lost].filter(([donor]) => donor !== sourceOf(file)).flatMap(([, gone]) => gone));
    return lines.filter((key) => {
      const left = lostElsewhere.get(key) ?? 0;
      lostElsewhere.set(key, left - 1);
      return left > 0;
    });
  };
  const gained = new Map(into.flatMap((file): [string, string[]][] => {
    const change = files.get(file);
    const all = change === undefined ? [] : without(change.after, change.before);
    const lines = partial ? givable(file, all) : all;
    return lines.length > 0 ? [[file, lines]] : [];
  }));
  const donorsOf = (file: string): string[] => [...lost].filter(([donor, lines]) => donor !== sourceOf(file) && gained.get(file)!.some((key) => lines.includes(key))).map(([donor]) => donor);
  const covers = (files: readonly string[]): boolean => {
    const ids = new Map<string, number>();
    const id = (...name: string[]): number => {
      const key = JSON.stringify(name);
      if (!ids.has(key)) ids.set(key, ids.size);
      return ids.get(key)!;
    };
    const [source, sink] = [id("source"), id("sink")];
    const edges: [number, number, number][] = [];
    let demand = 0;
    for (const file of files) for (const [key, count] of tally(gained.get(file)!)) {
      demand += count;
      edges.push([source, id("wants", file, key), count]);
      for (const [donor, lines] of lost) if (donor !== sourceOf(file) && lines.includes(key)) edges.push([id("wants", file, key), id("gives", donor, key), count]);
    }
    for (const [donor, lines] of lost) {
      for (const [key, count] of tally(lines)) edges.push([id("gives", donor, key), id("donor", donor), count]);
      edges.push([id("donor", donor), sink, room.get(donor)!]);
    }
    return maxFlow(ids.size, edges, source, sink) === demand;
  };
  let groups: { files: string[]; donors: Set<string> }[] = [];
  for (const file of [...gained.keys()].filter((one) => covers([one]))) {
    const donors = donorsOf(file);
    const joined = groups.filter((group) => donors.some((donor) => group.donors.has(donor)));
    groups = [...groups.filter((group) => !joined.includes(group)), { files: [file, ...joined.flatMap((group) => group.files)], donors: new Set([...donors, ...joined.flatMap((group) => [...group.donors])]) }];
  }
  const moved = new Map<string, number>();
  for (const { files } of groups) if (covers(files)) for (const file of files) moved.set(file, gained.get(file)!.length);
  return moved;
}

/** The files of those given that a move since the ratchets' base covers, each with how much it took in. */
export type MovedInto = (files: readonly string[]) => ReadonlyMap<string, number>;

/** What a move since the ratchets' base covers of the files given, against `record`, the count record that holds them now. */
export type MovesInto = (files: readonly string[], record: Readonly<Record<string, number>>) => ReadonlyMap<string, number>;

/**
 * How a count ratchet tells a move of what it counts: `keys`, the move key of each item it counts in a file's text, and
 * `scopeOf`, the files it reads in a tree whose files `text` gives (a checkout, or a commit; null for a file that is
 * missing), or null when that tree cannot say.
 */
export type MoveRule = {
  keys: (code: string, file: string) => string[];
  scopeOf: (text: (file: string) => string | null) => ((file: string) => boolean) | null;
  /** the files it reads in the checkout at `cwd`, checked as the count itself checks them; `scopeOf` the checkout's files when absent */
  checkout?: (cwd: string) => (file: string) => boolean;
};

/**
 * Each file the count `rule` tells reads, at the base or now, that changed from `base` to the checkout at `cwd` (one not
 * yet committed included), by its path now or, when it is gone, at the base. A file renamed since the base, or moved out
 * leaving a stub that loads it, comes from its old path: its keys at the base are the old path's, and a stub's own are
 * none. A path that is no file now (a folder) is gone. A base path may give lines only when the count read it at the
 * base, under the base's own scope.
 */
export function countChanges(base: string, rule: MoveRule, cwd: string = repo): CountChanges {
  const renames = renamesSince(base, cwd);
  const renamedFrom = new Set(renames.values());
  const keys = (code: string | null, file: string): string[] => code === null ? [] : rule.keys(code, file);
  const now = (file: string): string | null => fileText(join(cwd, file));
  const readNow = rule.checkout?.(cwd) ?? rule.scopeOf(now) ?? (() => false);
  const readAtBase = rule.scopeOf((file) => atBase(base, file, cwd)) ?? (() => false);
  const changed = changedSince(base, cwd, renames);
  const baseKeys = new Map<string, string[]>();
  const keysAtBase = (source: string): string[] => baseKeys.get(source) ?? baseKeys.set(source, keys(atBase(base, source, cwd), source)).get(source)!;
  const files = new Map<string, { before: string[]; after: string[]; source: string }>();
  const sources = new Map<string, string[]>();
  for (const file of [...changed].sort()) {
    const source = renames.get(file) ?? file;
    const sourceRead = readAtBase(source);
    if (!sourceRead && !readNow(file)) continue;
    files.set(file, { before: renamedFrom.has(file) && !renames.has(file) ? [] : keysAtBase(source), after: keys(now(file), file), source });
    if (sourceRead) sources.set(source, keysAtBase(source));
  }
  return { files, sources };
}

/**
 * `record`, a count record now, with the moves since the ratchets' base written in, as every writer of moves writes
 * them. Each entry of a file the change touches (`changed`, above its entry, or one the record raises above the base,
 * though its file is gone since and git lists no change of it) is written again from the base, never from what an
 * earlier run wrote: its entry at the base (`before`; a file renamed or copied since, by `renames`, the
 * one of the path it came from, less what the files before it that take that entry hold, its own path first) and what
 * `moved` says moved into it, never above its count (`now`). The record that comes out passes raisedAbove, and with
 * `oneTaker` lets no two files take one base entry (claimedTwice): a file whose credit or share the check refuses keeps
 * only its own base entry, one the record already raised (an earlier run's move) after a file it newly raises. So a
 * second run writes the same record, a new item gets no room, and a move already written is not spent again. The
 * entries keep the record's order, a new one last.
 */
export function carried(record: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>, now: Readonly<Record<string, number>>,
  changed: Iterable<string>, moved: MovesInto, { renames = new Map(), oneTaker = false }: { renames?: ReadonlyMap<string, string>; oneTaker?: boolean | undefined } = {}): Record<string, number> {
  const from = (file: string): string => renames.get(file) ?? file;
  const count = (file: string): number => now[file] ?? 0;
  const touched = new Set([...changed].filter((file) => file in record || count(file) > 0));
  for (const file of Object.keys(now)) if (count(file) > (record[file] ?? 0)) touched.add(file);
  for (const [file, entry] of Object.entries(record)) if (entry > (before[from(file)] ?? 0)) touched.add(file);
  const order = [...touched].sort((x, y) => Number(from(x) !== x) - Number(from(y) !== y) || (x < y ? -1 : x > y ? 1 : 0));
  const claimed = new Set(order.filter((file) => (record[file] ?? 0) > (before[from(file)] ?? 0)));
  const refused = new Set<string>();
  for (;;) {
    const next: Record<string, number> = Object.fromEntries(Object.entries(record).filter(([file]) => !touched.has(file)));
    for (const file of order) {
      const others = Object.keys(next).filter((other) => other !== file && from(other) === from(file)).reduce((sum, other) => sum + next[other]!, 0);
      next[file] = Math.min(count(file), refused.has(file) ? before[file] ?? 0 : Math.max(0, (before[from(file)] ?? 0) - others));
    }
    const gainers = order.filter((file) => !refused.has(file) && count(file) > next[file]!);
    // the moves the record already holds are asked first, so a new claim on the same items is the one refused
    for (const tier of [gainers.filter((file) => claimed.has(file)), gainers.filter((file) => !claimed.has(file))]) {
      const credit = tier.length > 0 ? moved(tier, next) : new Map<string, number>();
      for (const file of tier) next[file] = Math.min(count(file), next[file]! + (credit.get(file) ?? 0));
    }
    const kept = Object.fromEntries(Object.entries(next).filter(([, entry]) => entry > 0));
    const failing = [...raises(kept, before, renames, (files) => moved(files, kept)), ...oneTaker ? takenTwice(kept, before, renames) : []];
    const named = [...new Set(failing.flatMap(({ files }) => files))].filter((file) => touched.has(file) && !refused.has(file));
    const fresh = named.filter((file) => !claimed.has(file));
    if (named.length === 0) return Object.fromEntries([...new Set([...Object.keys(record), ...order])].filter((file) => file in kept).map((file) => [file, kept[file]!]));
    for (const file of fresh.length > 0 ? fresh : named) refused.add(file);
  }
}

/** The base entries two entries of `now` both take, each with the files that take it, a renamed file's under its old path. */
function takenTwice(now: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>, renames: ReadonlyMap<string, string>): { from: string; files: string[] }[] {
  const takers = new Map<string, string[]>();
  for (const file of Object.keys(now)) {
    const from = renames.get(file) ?? file;
    if (from in before) takers.set(from, [...takers.get(from) ?? [], file]);
  }
  return [...takers].filter(([, files]) => files.length > 1).map(([from, files]) => ({ from, files }));
}

/** The base entries two entries of `now` both take, a renamed file's under its old path: a rename moves an entry, it never copies one. */
export const claimedTwice = (now: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>, renames: ReadonlyMap<string, string>): string[] =>
  takenTwice(now, before, renames).map(({ from, files }) => `${files.join(" and ")}: both take the base's entry for ${from}`);

/**
 * The entries of `record` above the base's `before` (a renamed file's under its old path) by more than `movedInto`
 * says moved into them, and a total above the base's. Entries that take one base entry (a file and a copy of it git
 * finds beside a stub or a runtime import, under the path it came from) share it: together they may rise above it only
 * by what moved into them.
 */
export const raisedAbove = (record: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>, renames: ReadonlyMap<string, string>, movedInto?: MovedInto): string[] =>
  raises(record, before, renames, movedInto).map(({ line }) => line);

/** What raisedAbove refuses, each with the files it names (none for the total). */
function raises(record: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>, renames: ReadonlyMap<string, string>, movedInto?: MovedInto): { files: string[]; line: string }[] {
  const was = (file: string): number => before[file] ?? before[renames.get(file) ?? ""] ?? 0;
  const total = (counts: Readonly<Record<string, number>>) => Object.values(counts).reduce((sum, count) => sum + count, 0);
  const takers = new Map<string, string[]>();
  for (const file of Object.keys(record)) {
    const from = renames.get(file) ?? file;
    if (from in before) takers.set(from, [...takers.get(from) ?? [], file]);
  }
  const shared = [...takers].filter(([, files]) => files.length > 1).map(([from, files]) => ({ from, files, count: files.reduce((sum, file) => sum + record[file]!, 0) }))
    .filter(({ from, count }) => count > before[from]!);
  const sharing = new Set([...takers].filter(([, files]) => files.length > 1).flatMap(([, files]) => files));
  const raised = Object.entries(record).filter(([file, count]) => !sharing.has(file) && count > was(file));
  const asked = [...raised.map(([file]) => file), ...shared.flatMap(({ files }) => files)];
  const moved = asked.length > 0 && movedInto ? movedInto(asked) : new Map<string, number>();
  return [
    ...raised.filter(([file, count]) => count - was(file) > (moved.get(file) ?? 0)).map(([file, count]) => ({ files: [file], line: `${file}: ${count}, the base has ${was(file)}` })),
    ...shared.filter(({ from, files, count }) => count - before[from]! > files.reduce((sum, file) => sum + (moved.get(file) ?? 0), 0))
      .map(({ from, files, count }) => ({ files, line: `${files.join(" and ")}: ${count} together, the base has ${before[from]} for ${from}` })),
    ...total(record) > total(before) ? [{ files: [], line: `total: ${total(record)}, the base has ${total(before)}` }] : [],
  ];
}
