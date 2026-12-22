// Lowers existing ratchet records from current measurements. Recorded line counts and byte sizes keep up to 10%
// headroom. Other entries tighten to their measurements. Nothing new is added and no entry rises.
// A pull request that cuts something can leave the records alone. This script tightens them in a separate pull
// request and prints its body.
//
//   bun scripts/ratchets/tighten.ts [--measured <out.json>] [--since <previous.json>] [--keep <files.txt>] [--floor <earlier.json>]
//     --measured  writes what each recorded entry measures now, for the next run's --since
//     --since     lists the entries that measure more than at that run (slack regained under the ceiling)
//     --keep      a file per line that an open pull request changes: its entries stay as they are this round
//     --floor     what an earlier --measured wrote on an older main: no entry comes down below it either
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { repo } from "../source-scan.ts";
import { lintCounts, lintReads, readCeilingRecord } from "./lint.ts";
import {
  AGENT_FOLDERS, CYCLES, LINT_CORRECTNESS, LONG_FILES, SUPPRESSIONS, VIOLATIONS, type FileLimit, type SizeRecord,
  agentFolderCrossings, countByFile, cycleGraph, fileLengths, importCycles, layerEdges, sizeLimit, suppressionCounts,
} from "./measure.ts";

const BYTES = `${LONG_FILES} bytes`;
type CountRecords = {
  violations: Record<string, number>; agentFolders: Record<string, number>;
  suppressions: Record<string, number>; lintCorrectness: Record<string, number>;
};
export type Records = CountRecords & { longFiles: SizeRecord; cycles: string[][] };
export type Measures = CountRecords & ReturnType<typeof fileLengths> & { cycles: readonly (readonly string[])[] };
/** What each recorded entry measures: a file's sizes and a file's count by record and entry, and the cycles each recorded cycle holds. */
export type Measured = { counts: Record<string, number>; cycles: Record<string, string[][]> };

/** Give a recorded line count or byte size 10% room for ordinary edits, rounded up to a whole line or byte. */
export const withHeadroom = (size: number): number => size + Math.ceil(size / 10);

/**
 * Drop an exception as soon as the default holds its file. Keep an explicitly stricter entry strict.
 * Apply headroom to the raw measurement, never to an earlier ceiling, and never raise that ceiling.
 */
export function tightenLongFiles(record: FileLimit, lengths: ReadonlyMap<string, number>): FileLimit {
  const files: Record<string, number> = {};
  for (const [file, entry] of Object.entries(record.files)) {
    const size = lengths.get(file);
    const limit = sizeLimit(record, file);
    if (entry <= limit) files[file] = Math.min(entry, size ?? entry);
    else if (size !== undefined && size > limit) files[file] = Math.min(entry, withHeadroom(size));
  }
  return { ...record, files };
}

/** Each recorded count at what its file makes now, a file that makes none left out. */
export function tightenCounts(record: Readonly<Record<string, number>>, now: Readonly<Record<string, number>>): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const [file, count] of Object.entries(record)) {
    const lowered = Math.min(count, now[file] ?? 0);
    if (lowered > 0) kept[file] = lowered;
  }
  return kept;
}

const holderOf = (record: readonly (readonly string[])[], cycle: readonly string[]): number =>
  record.findIndex((known) => cycle.every((file) => known.includes(file)));
const within = (cycle: readonly string[], groups: readonly (readonly string[])[]): boolean => holderOf(groups, cycle) >= 0;

/** The cycles found now that lie within a recorded one, each in the place of the first recorded cycle that holds it. */
export function tightenCycles(record: readonly (readonly string[])[], now: readonly (readonly string[])[]): string[][] {
  return now.filter((cycle) => within(cycle, record)).map((cycle) => [...cycle].sort())
    .sort((a, b) => holderOf(record, a) - holderOf(record, b) || a.join(" ").localeCompare(b.join(" ")));
}

export function measuredEntries(records: Records, now: Measures): Measured {
  const counts: Record<string, number> = {};
  for (const file of Object.keys(records.longFiles.files)) counts[`${LONG_FILES} ${file}`] = now.lengths.get(file) ?? 0;
  for (const file of Object.keys(records.longFiles.bytes.files)) counts[`${BYTES} ${file}`] = now.bytes.get(file) ?? 0;
  for (const file of Object.keys(records.violations)) counts[`${VIOLATIONS} ${file}`] = now.violations[file] ?? 0;
  for (const file of Object.keys(records.agentFolders)) counts[`${AGENT_FOLDERS} ${file}`] = now.agentFolders[file] ?? 0;
  for (const file of Object.keys(records.suppressions)) counts[`${SUPPRESSIONS} ${file}`] = now.suppressions[file] ?? 0;
  for (const file of Object.keys(records.lintCorrectness)) counts[`${LINT_CORRECTNESS} ${file}`] = now.lintCorrectness[file] ?? 0;
  const cycles: Record<string, string[][]> = {};
  records.cycles.forEach((known, at) => {
    cycles[`${CYCLES} ${known.join(" ")}`] = now.cycles.filter((cycle) => holderOf(records.cycles, cycle) === at).map((cycle) => [...cycle].sort());
  });
  return { counts, cycles };
}

/** The entries that measure more now than at an earlier run: a larger count, or a cycle no earlier cycle of its record held. */
export function regained(before: Measured, now: Measured): string[] {
  const groups = (cycles: readonly (readonly string[])[]): string => cycles.map((cycle) => `[${cycle.join(", ")}]`).join(" ") || "none";
  return [
    ...Object.entries(now.counts).filter(([entry, value]) => entry in before.counts && value > before.counts[entry]!).map(([entry, value]) => `${entry}: ${before.counts[entry]} -> ${value}`),
    ...Object.entries(now.cycles).filter(([entry, cycles]) => entry in before.cycles && cycles.some((cycle) => !within(cycle, before.cycles[entry]!)))
      .map(([entry, cycles]) => `${entry}: ${groups(before.cycles[entry]!)} -> ${groups(cycles)}`),
  ];
}

/** The lines of a count record that tightening changed, each with its old and new value. */
export function lowered(path: string, before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>): string[] {
  return Object.entries(before).filter(([file, count]) => after[file] !== count).map(([file, count]) => `${path} ${file}: ${count} -> ${after[file] ?? "removed"}`);
}

/** The cycles with any two that share a file joined into one: two runs' cycles of one recorded group may overlap, and the record's groups share no file, so a joined cycle stays within its group. */
function joinOverlapping(cycles: readonly (readonly string[])[]): string[][] {
  const joined: string[][] = [];
  for (const cycle of cycles) {
    const merged = new Set(cycle);
    for (let at = joined.length - 1; at >= 0; at--) {
      if (joined[at]!.some((file) => merged.has(file))) { for (const file of joined[at]!) merged.add(file); joined.splice(at, 1); }
    }
    joined.push([...merged].sort());
  }
  return joined;
}

/**
 * The measures the records come down to. An entry comes down no lower than `floor` measured on an older main, so a
 * file that grew since (within its entry) keeps the room it had; a file in `keep`, which an open pull request changes,
 * measures at its entry, so the entry stays this round; a recorded cycle holding such a file stays whole.
 */
export function heldMeasures(records: Records, now: Measures, keep: ReadonlySet<string>, floor?: Measured): Measures {
  const atLeast = (path: string, file: string, value: number): number => Math.max(value, floor?.counts[`${path} ${file}`] ?? 0);
  const sizes = (path: string, record: FileLimit, found: ReadonlyMap<string, number>) => {
    const held = new Map(found);
    for (const [file, entry] of Object.entries(record.files)) {
      const size = keep.has(file) ? entry : atLeast(path, file, found.get(file) ?? 0);
      if (size > 0) held.set(file, size);
    }
    return held;
  };
  const counts = (path: string, record: Readonly<Record<string, number>>, found: Readonly<Record<string, number>>): Record<string, number> => {
    const held = { ...found };
    for (const [file, count] of Object.entries(record)) held[file] = keep.has(file) ? count : atLeast(path, file, found[file] ?? 0);
    return held;
  };
  const whole = records.cycles.filter((group) => group.some((file) => keep.has(file)));
  // an earlier cycle counts only within a group the record holds now: one the record has since split holds none of it
  const earlier = floor === undefined ? [] : Object.values(floor.cycles).flat().filter((cycle) => within(cycle, records.cycles));
  const found = [...now.cycles, ...earlier].filter((cycle) => !whole.some((group) => cycle.every((file) => group.includes(file))));
  return {
    lengths: sizes(LONG_FILES, records.longFiles, now.lengths),
    bytes: sizes(BYTES, records.longFiles.bytes, now.bytes),
    violations: counts(VIOLATIONS, records.violations, now.violations),
    agentFolders: counts(AGENT_FOLDERS, records.agentFolders, now.agentFolders),
    suppressions: counts(SUPPRESSIONS, records.suppressions, now.suppressions),
    lintCorrectness: counts(LINT_CORRECTNESS, records.lintCorrectness, now.lintCorrectness),
    cycles: [...joinOverlapping(found), ...whole.map((group) => [...group])],
  };
}

/**
 * The tightened records, the pull request's body and what each recorded entry measures, from the records and the
 * measures; `hold` keeps the entries of the files open pull requests change and an earlier run's measures as a floor.
 */
export function tighten(records: Records, now: Measures, previous?: Measured, hold: { keep?: ReadonlySet<string>; floor?: Measured | undefined } = {}): { records: Records; body: string; measured: Measured } {
  const keep = hold.keep ?? new Set<string>();
  const lowest = heldMeasures(records, now, keep, hold.floor);
  const tight: Records = {
    longFiles: {
      ...records.longFiles,
      files: tightenLongFiles(records.longFiles, lowest.lengths).files,
      bytes: tightenLongFiles(records.longFiles.bytes, lowest.bytes),
    },
    violations: tightenCounts(records.violations, lowest.violations),
    agentFolders: tightenCounts(records.agentFolders, lowest.agentFolders),
    suppressions: tightenCounts(records.suppressions, lowest.suppressions),
    lintCorrectness: tightenCounts(records.lintCorrectness, lowest.lintCorrectness),
    cycles: tightenCycles(records.cycles, lowest.cycles),
  };
  const entries = [records.longFiles.files, records.longFiles.bytes.files,
    records.violations, records.agentFolders, records.suppressions, records.lintCorrectness];
  const heldFiles = [...keep].filter((file) => entries.some((record) => file in record) || records.cycles.some((group) => group.includes(file))).sort();
  const kept = new Set(tight.cycles.map((cycle) => cycle.join(" ")));
  const changes = [
    ...lowered(LONG_FILES, records.longFiles.files, tight.longFiles.files),
    ...lowered(BYTES, records.longFiles.bytes.files, tight.longFiles.bytes.files),
    ...lowered(VIOLATIONS, records.violations, tight.violations),
    ...lowered(AGENT_FOLDERS, records.agentFolders, tight.agentFolders),
    ...lowered(SUPPRESSIONS, records.suppressions, tight.suppressions),
    ...lowered(LINT_CORRECTNESS, records.lintCorrectness, tight.lintCorrectness),
    ...records.cycles.filter((cycle) => !kept.has(cycle.join(" "))).map((cycle) => `${CYCLES} ${cycle.join(" ")}: ${tight.cycles.filter((left) => within(left, [cycle])).map((left) => left.join(" ")).join("; ") || "cut"}`),
  ];
  const measured = measuredEntries(records, now);
  const slack = previous === undefined ? undefined : regained(previous, measured);
  const body = [
    "Lowers the ratchet records from current measurements (`bun scripts/ratchets/tighten.ts`). Recorded line counts and byte sizes keep up to 10% headroom. No entry rises.",
    "",
    "## Lowered",
    "",
    ...changes.length ? changes.map((line) => `- ${line}`) : ["No entries need lowering."],
    ...heldFiles.length ? ["", "## Held this round (an open pull request changes the file)", "", ...heldFiles.map((file) => `- ${file}`)] : [],
    ...slack === undefined ? [] : ["", "## Regained slack since the previous tighten", "", ...slack.length ? slack.map((line) => `- ${line}`) : ["None."]],
  ].join("\n");
  return { records: tight, body, measured };
}

/**
 * The options, refused when one is unknown or has no value, or when --measured would write inside the repository
 * (`inRepo` sees through a symlink): every ratchet record lives there, and the measures belong outside it.
 */
const OPTIONS = { "--measured": "measured", "--since": "since", "--keep": "keep", "--floor": "floor" } as const;
type Options = { -readonly [K in keyof typeof OPTIONS as (typeof OPTIONS)[K]]?: string };

export function parseOptions(argv: readonly string[], inRepo: (path: string) => boolean): Options {
  const options: Options = {};
  for (let at = 0; at < argv.length; at += 2) {
    const [name, value] = [argv[at]!, argv[at + 1]];
    if (!Object.hasOwn(OPTIONS, name)) throw new Error(`unknown option ${name}: use --measured <out.json>, --since <previous.json>, --keep <files.txt> or --floor <earlier.json>`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a file`);
    options[OPTIONS[name as keyof typeof OPTIONS]] = value;
  }
  if (options.measured !== undefined && inRepo(options.measured)) throw new Error(`--measured ${options.measured} is inside the repository, where the ratchet records live: write the measures outside it`);
  return options;
}

/** A record as the records are written: two-space JSON, long-files.json's roles on one line. */
export function recordText(value: unknown): string {
  return `${JSON.stringify(value, null, 2).replace(/"roles": \[[^\]]*\]/, () => `"roles": ${JSON.stringify((value as SizeRecord).roles).replaceAll(",", ", ")}`)}\n`;
}

/** What the command line touches: files by path (records relative to the repository), the measuring, and where a path really lands. */
export type Io = { read: (path: string) => string; write: (path: string, text: string) => void; measure: (records: Records) => Measures; inRepo: (path: string) => boolean };

/**
 * The command line: checks the options and reads --since, --floor and --keep before it writes anything, then writes the records that
 * changed and --measured, and gives the pull request's body.
 */
export function runCli(argv: readonly string[], io: Io): string {
  const options = parseOptions(argv, io.inRepo);
  const earlier = (name: string, path: string | undefined): Measured | undefined => {
    if (path === undefined) return undefined;
    const read = JSON.parse(io.read(path)) as Measured;
    if (typeof read?.counts !== "object" || typeof read?.cycles !== "object") throw new Error(`${name} ${path} holds no measures of an earlier run`);
    return read;
  };
  const previous = earlier("--since", options.since);
  const floor = earlier("--floor", options.floor);
  const keep = new Set(options.keep === undefined ? [] : io.read(options.keep).split("\n").map((line) => line.trim()).filter(Boolean));
  const records: Records = {
    longFiles: JSON.parse(io.read(LONG_FILES)), violations: JSON.parse(io.read(VIOLATIONS)), agentFolders: JSON.parse(io.read(AGENT_FOLDERS)),
    suppressions: JSON.parse(io.read(SUPPRESSIONS)), cycles: JSON.parse(io.read(CYCLES)),
    lintCorrectness: readCeilingRecord(io.read(LINT_CORRECTNESS), LINT_CORRECTNESS, lintReads(io.read("package.json"), io.read(".oxlintrc.json"))),
  };
  const result = tighten(records, io.measure(records), previous, { keep, floor });
  const tight = result.records;
  for (const [path, value] of [
    [LONG_FILES, tight.longFiles], [VIOLATIONS, tight.violations], [AGENT_FOLDERS, tight.agentFolders],
    [SUPPRESSIONS, tight.suppressions], [LINT_CORRECTNESS, tight.lintCorrectness], [CYCLES, tight.cycles],
  ] as const) {
    if (io.read(path) !== recordText(value)) io.write(path, recordText(value));
  }
  if (options.measured !== undefined) io.write(options.measured, `${JSON.stringify(result.measured, null, 2)}\n`);
  return result.body;
}

/** The command line with each file the caller names resolved against the caller's folder `cwd`. */
export function callerPaths(argv: readonly string[], cwd: string): string[] {
  return argv.map((arg, at) => Object.hasOwn(OPTIONS, argv[at - 1] ?? "") && !arg.startsWith("--") ? resolve(cwd, arg) : arg);
}

/** Whether `target` is `root` or lies under it, by the platform's own separators. */
export function contains(root: string, target: string): boolean {
  const rest = relative(root, target);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
}

if (import.meta.main) {
  const realRepo = realpathSync(repo);
  const real = (path: string): string => existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path));
  const at = (path: string): string => isAbsolute(path) ? path : join(repo, path);
  console.log(runCli(callerPaths(process.argv.slice(2), process.cwd()), {
    read: (path) => readFileSync(at(path), "utf8"),
    // a new file, made under a name nothing holds yet, renamed over the old replaces its entry: a link elsewhere keeps its bytes
    write: (path, text) => {
      const temp = join(dirname(at(path)), `.${basename(path)}.${randomUUID()}.tmp`);
      try {
        writeFileSync(temp, text, { flag: "wx" });
        renameSync(temp, at(path));
      } catch (error) {
        // EEXIST: "wx" found the name taken, by something not this call's, which stays; any other failure left this call's own file
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") rmSync(temp, { force: true });
        throw error;
      }
    },
    measure: ({ longFiles }) => ({
      ...fileLengths(longFiles.roles),
      violations: countByFile(layerEdges()), agentFolders: countByFile(agentFolderCrossings()), suppressions: suppressionCounts(),
      lintCorrectness: lintCounts("correctness"), cycles: importCycles(cycleGraph()),
    }),
    inRepo: (path) => contains(realRepo, real(at(path))),
  }));
}
