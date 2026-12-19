// The lint script: `bun lint` (reading .oxlintrc.json) on the folders package.json names, with each file's diagnostics
// of a ceiling category (a category .oxlintrc.json turned on with old violations left) held to its count in that
// category's record. A file above its ceiling, a file the record leaves out with any, and every diagnostic of another
// rule fail the run. The records are ceilings: tighten.ts lowers them, and only a move raises one: a file's entry may
// rise by the violations it took in from files whose counts and entries fell by as many in the same change
// (count-moves.ts).
//
//   bun scripts/ratchets/lint.ts <lint flags> <folders>     what package.json's lint script runs
//   bun scripts/ratchets/lint.ts --measure <category>       prints each file's count in that category, as a record is written
//   bun scripts/ratchets/lint.ts --moves                    writes into each record the violations moved since the ratchets' base
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { repo } from "../source-scan.ts";
import { type CountChanges, GitError, atBase, carried, changedSince, fileText, movesInto, raisedAbove } from "./count-moves.ts";
import { LINT_CORRECTNESS, codeIn, lintArguments, lintFolderList } from "./measure.ts";

export type Diagnostic = { code: string; filename: string; message: string; severity: string; labels?: { span: { line: number; column: number; offset?: number; length?: number } }[] };
export type Rule = { scope: string; value: string; category: string | null };
export type Ceiling = { record: string; category: string };

/** The categories held by a record, each with the record that holds it. */
export const CEILINGS: readonly Ceiling[] = [{ record: LINT_CORRECTNESS, category: "correctness" }];

/** A rule as oxlint names it in a diagnostic's code: `eslint(no-unused-vars)`, `typescript(unbound-method)`. */
const codeOf = (scope: string, value: string): string => `${scope}(${value})`;

/** A rule as .oxlintrc.json names it (`typescript/no-floating-promises`, or a bare eslint rule) in a diagnostic's code. */
const configuredCode = (name: string): string => name.includes("/") ? codeOf(name.slice(0, name.indexOf("/")), name.slice(name.indexOf("/") + 1)) : codeOf("eslint", name);

/**
 * The diagnostic codes of the rules in `category`, less those .oxlintrc.json's `rules` names one by one: a rule turned
 * on by name has no old violations, and stays at none like the rest of lint.
 */
export function ceilingCodes(rules: readonly Rule[], category: string, configured: Iterable<string>): Set<string> {
  const named = new Set([...configured].map(configuredCode));
  return new Set(rules.filter((rule) => rule.category === category).map((rule) => codeOf(rule.scope, rule.value)).filter((code) => !named.has(code)));
}

/** How many of `diagnostics` each file makes among `codes`, a file that makes none left out. */
export function countCodes(diagnostics: readonly Diagnostic[], codes: ReadonlySet<string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { filename, code } of diagnostics) if (codes.has(code)) counts[filename] = (counts[filename] ?? 0) + 1;
  return counts;
}

export type Over = { file: string; count: number; ceiling: number; record: string; diagnostics: Diagnostic[] };

/**
 * What fails: the diagnostics no ceiling holds, and each file whose diagnostics of a held category outnumber its entry
 * in that category's record (no entry is a ceiling of none).
 */
export type Seed = { file: string; count: number; ceiling: number; record: string };
/**
 * A held category: its record's counts now and, once the base has the record, the base's (`before`), with what moved
 * into the files given (`moved`) with the record at `record`, which is all a raise above `before` may be. A file git
 * calls renamed or copied takes nothing by that: what it holds moved only as its violations did.
 */
export type Held = {
  record: string; codes: ReadonlySet<string>; counts: Readonly<Record<string, number>>; introduced?: boolean; exists?: (file: string) => boolean;
  before?: Readonly<Record<string, number>>;
  moved?: (files: readonly string[], record: Readonly<Record<string, number>>) => ReadonlyMap<string, number>;
  /** why some moves could not be told, once `moved` has been asked */
  notes?: () => readonly string[];
};
export type Raised = { record: string; line: string };

/**
 * What fails: the diagnostics no ceiling holds, each file whose diagnostics of a held category outnumber its entry in
 * that category's record (no entry is a ceiling of none), and, for a record this change introduces (`introduced`: the
 * base has none), each entry not equal to its file's count, or given to a file with none: the first record is the
 * measure itself, so no ceiling starts with room for a new violation. An entry for a file the tree no longer has
 * (`exists`), which main took out since the record was measured, holds no violation and is left to tighten. Later, an
 * entry above its file's count is the tighten job's to lower. And each entry above the base's record by more than moved
 * into its file, or a total above the base's (`raised`).
 */
export function judge(diagnostics: readonly Diagnostic[], ceilings: readonly Held[]): { others: Diagnostic[]; over: Over[]; seed: Seed[]; raised: Raised[]; notes: string[] } {
  const others = diagnostics.filter(({ code }) => !ceilings.some(({ codes }) => codes.has(code)));
  const over = ceilings.flatMap(({ record, codes, counts }) => Object.entries(countCodes(diagnostics, codes))
    .filter(([file, count]) => count > (counts[file] ?? 0))
    .map(([file, count]) => ({ file, count, ceiling: counts[file] ?? 0, record, diagnostics: diagnostics.filter((found) => found.filename === file && codes.has(found.code)) })));
  const seed = ceilings.filter(({ introduced }) => introduced).flatMap(({ record, codes, counts, exists }) => {
    const found = countCodes(diagnostics, codes);
    return Object.entries(counts).filter(([file, ceiling]) => (exists?.(file) ?? true) && (ceiling > (found[file] ?? 0) || !found[file]))
      .map(([file, ceiling]) => ({ file, count: found[file] ?? 0, ceiling, record }));
  });
  const raised = ceilings.flatMap(({ record, counts, before, moved }) =>
    before === undefined ? [] : raisedAbove(counts, before, new Map(), moved && ((files) => moved(files, counts))).map((line) => ({ record, line })));
  return { others, over, seed, raised, notes: ceilings.flatMap(({ notes }) => notes?.() ?? []) };
}

/** What a line's indentation and leading `export` take up: a move between files and scopes may add, drop or change them. */
const MOVE_PREFIX = /^\s*(?:export\s+(?:default\s+)?)?/;

/** `text` as a move key reads it, each line less its indentation and leading `export`. */
const bare = (text: string): string => text.split("\n").map((line) => line.replace(MOVE_PREFIX, "")).join("\n");

/**
 * The move key of each of `found`, diagnostics in a file whose text is `text`: the rule, where the span lies in the whole
 * lines it touches, and those lines, so the same violation matches wherever the same lines go. The lines are byte for
 * byte but for each one's indentation and leading `export` (bare). A diagnostic without a span has a key no other
 * file's can match. `lines` gives each key's lines, bare.
 */
export function lintKeys(found: readonly Diagnostic[], text: string, lines: Map<string, string>): string[] {
  const bytes = Buffer.from(text);
  return found.map(({ code, filename, message, labels }) => {
    const span = labels?.[0]?.span;
    if (span?.offset === undefined || span.length === undefined) return `${code}\n${filename}\n${message}`;
    const start = bytes.lastIndexOf(0x0a, span.offset - 1) + 1;
    const newline = bytes.indexOf(0x0a, span.offset + span.length);
    const block = bytes.subarray(start, newline < 0 ? bytes.length : newline).toString();
    // the prefix is whitespace and ASCII, so its length in characters is its length in bytes
    const at = span.offset - start - MOVE_PREFIX.exec(block)![0].length;
    const key = `${code}\n${at}+${span.length}\n${bare(block)}`;
    lines.set(key, bare(block));
    return key;
  });
}

/** What lint found in files of the ratchets' base, each file's text there, and why a type-aware rule was left out, if it was. */
export type BaseLint = { found: Diagnostic[]; texts: ReadonlyMap<string, string>; note?: string };

/** Runs `command` in `cwd` and throws a LintSetupError naming `what` unless it exits 0. */
function mustRun(command: readonly string[], cwd: string, what: string): void {
  const run = Bun.spawnSync([...command], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new LintSetupError(`${what} failed (exit ${run.exitCode}):\n${run.stderr.toString()}`);
}

/** Whether the real path `path` lies in the folder whose real path is `folder`. */
const inFolder = (folder: string, path: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};

/**
 * A node_modules of its own for the base's checkout at `at`, from `root`'s: a real folder whose every package links to
 * `root`'s installed one, but a workspace package (a name the root package.json's `workspaces` give, or an entry whose
 * real path lies in `root` outside its node_modules) links to the base's own copy of that package in `at`, so an import
 * by package name reads the base's sources. Throws when any entry still leads into `root` outside its node_modules.
 */
function baseModules(root: string, at: string): void {
  const shared = join(root, "node_modules");
  if (!existsSync(shared)) return;
  const [realRoot, realShared] = [realpathSync(root), realpathSync(shared)];
  const workspaces = new Map<string, string>();
  const manifest = JSON.parse(text(root, "package.json")) as { workspaces?: unknown };
  for (const folder of Array.isArray(manifest.workspaces) ? manifest.workspaces.filter((one): one is string => typeof one === "string") : []) {
    const own = join(root, folder, "package.json");
    const name = existsSync(own) ? (JSON.parse(readFileSync(own, "utf8")) as { name?: unknown }).name : undefined;
    if (typeof name === "string") workspaces.set(name, folder);
  }
  const ownCopy = (name: string): string | undefined => {
    const folder = workspaces.get(name);
    if (folder !== undefined) return join(at, folder);
    let real: string;
    try {
      real = realpathSync(join(shared, name));
    } catch {
      return undefined;
    }
    return inFolder(realRoot, real) && !inFolder(realShared, real) ? join(at, relative(realRoot, real)) : undefined;
  };
  const modules = join(at, "node_modules");
  const link = (name: string): void => {
    const target = ownCopy(name) ?? join(shared, name);
    const folder = existsSync(target) ? statSync(target).isDirectory() : true;
    symlinkSync(target, join(modules, name), folder ? "junction" : "file");
  };
  mkdirSync(modules);
  const names = readdirSync(shared).flatMap((name) => name.startsWith("@") && lstatSync(join(shared, name)).isDirectory()
    ? (mkdirSync(join(modules, name)), readdirSync(join(shared, name)).map((inner) => `${name}/${inner}`)) : [name]);
  for (const name of names) link(name);
  const leaks = names.filter((name) => {
    try {
      const real = realpathSync(join(modules, name));
      return inFolder(realRoot, real) && !inFolder(realShared, real);
    } catch {
      // a workspace package the base has not: nothing to read there
      return false;
    }
  });
  if (leaks.length > 0) throw new LintSetupError(`the base's node_modules still leads into this checkout's sources: ${leaks.join(", ")}`);
}

/**
 * `bun lint` with `flags` on each of `files` that the commit `base` has, in a checkout of that commit of its own: a
 * fresh folder in `parent` that `git archive` fills from the checkout at `root`, taken out again whether the run passes
 * or throws. Its imports and its project's settings are the base's. A type-aware rule reads the base's packages and
 * source files directly through Bun's built-in type checker: the base shares `root`'s installed packages only when its
 * bun.lock is the same, its workspace packages its own (baseModules); when that cannot be had, the run leaves
 * --type-aware out and says why in `note`, so no violation of a type-aware rule is found there to be moved.
 */
export function lintAtBase(base: string, root: string, flags: readonly string[], files: readonly string[], parent: string = tmpdir()): BaseLint {
  const at = mkdtempSync(join(parent, "ovis-lint-base-"));
  try {
    const tar = join(at, ".base.tar");
    mustRun(["git", "archive", "--format=tar", "-o", tar, base], root, `git archive ${base}`);
    mustRun(["tar", "-xf", tar], at, `unpacking ${base}`);
    rmSync(tar);
    const texts = new Map(files.filter((file) => existsSync(join(at, file))).map((file) => [file, readFileSync(join(at, file), "utf8")]));
    let note: string | undefined;
    if (flags.includes("--type-aware")) {
      const lock = (folder: string): string | null => existsSync(join(folder, "bun.lock")) ? readFileSync(join(folder, "bun.lock"), "utf8") : null;
      if (lock(at) !== lock(root)) note = "bun.lock changed since the ratchets' base, so the base's packages are not these";
      else baseModules(root, at);
    }
    const used = note === undefined ? flags : flags.filter((flag) => flag !== "--type-aware");
    return { found: texts.size > 0 ? oxlintReport([...used, ...texts.keys()], at) : [], texts, ...note === undefined ? {} : { note } };
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

/**
 * The lint violations of `codes` in each file that changed since `base` in the checkout at `root`, by their move keys
 * (lintKeys), as movesInto reads them: now `diagnostics`, and at the base what `atBaseLint` (lintAtBase) finds in the
 * files `worth` names (those a move could take from or into), each its own base path. A file git calls renamed or
 * copied is a file taken out or kept and a new one: what moves is only the violations its diagnostics match.
 * `readsNow` and `readsAtBase` tell the files the lint run reads now and read at the base, and only a base path read
 * there may give a violation.
 */
export function lintChanges(base: string, root: string, diagnostics: readonly Diagnostic[], codes: ReadonlySet<string>,
  readsNow: (file: string) => boolean, readsAtBase: (file: string) => boolean, worth: (file: string) => boolean, atBaseLint: (files: readonly string[]) => BaseLint): CountChanges {
  const lines = new Map<string, string>();
  const keysIn = (found: readonly Diagnostic[], file: string, text: string): string[] => lintKeys(found.filter((one) => one.filename === file && codes.has(one.code)), text, lines);
  const textNow = (file: string): string => fileText(join(root, file)) ?? "";
  const changed = [...changedSince(base, root, new Map())].sort().filter((file) => readsAtBase(file) || readsNow(file));
  const linted = changed.filter((file) => readsAtBase(file) && worth(file));
  const { found: foundAtBase, texts } = linted.length > 0 ? atBaseLint(linted) : { found: [], texts: new Map<string, string>() };
  const before = (file: string): string[] => texts.has(file) ? keysIn(foundAtBase, file, texts.get(file)!) : [];
  const files = new Map<string, { before: string[]; after: string[]; source: string }>();
  const sources = new Map<string, string[]>();
  for (const file of changed) {
    const was = before(file);
    files.set(file, { before: was, after: keysIn(diagnostics, file, textNow(file)), source: file });
    if (readsAtBase(file)) sources.set(file, was);
  }
  return { files, sources };
}

/**
 * A lint run that cannot be judged: oxlint did not finish as it does when it lints (a crash, a signal, an exit code it
 * does not give for findings, a report cut short), or a ceiling record is not a record. The lint script exits 2 on
 * one, and no measure is taken from it, so tighten.ts never lowers a record from an incomplete run.
 */
export class LintSetupError extends Error {}

export type OxlintRun = { stdout: string; stderr: string; exitCode: number | null; signalCode: string | null };

/** Runs Bun's built-in linter (`bun lint --no-script --flavor=oxlint`) in `cwd`. */
function oxlint(args: readonly string[], cwd: string): OxlintRun {
  const run = Bun.spawnSync([process.execPath, "lint", "--no-script", "--flavor=oxlint", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { stdout: run.stdout.toString(), stderr: run.stderr.toString(), exitCode: run.exitCode, signalCode: run.signalCode ? String(run.signalCode) : null };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const ended = (run: Pick<OxlintRun, "exitCode" | "signalCode">): string => run.signalCode ? `signal ${run.signalCode}` : `exit ${run.exitCode}`;

/** Every rule `bun lint` knows, with its category (or null for uncategorized built-in rules), from `--rules --format json`. */
export function readRules(run: OxlintRun): Rule[] {
  if (run.signalCode || run.exitCode !== 0) throw new LintSetupError(`bun lint --rules failed (${ended(run)}):\n${run.stderr}`);
  let rules: unknown;
  try {
    rules = JSON.parse(run.stdout);
  } catch {
    throw new LintSetupError(`bun lint --rules printed no list of rules:\n${run.stdout.slice(0, 2000)}`);
  }
  if (!Array.isArray(rules) || rules.length === 0 || !rules.every((rule) =>
    isObject(rule) && typeof rule["scope"] === "string" && typeof rule["value"] === "string"
    && (typeof rule["category"] === "string" || rule["category"] === null),
  ))
    throw new LintSetupError("bun lint --rules gave no list of rules, each with its scope, name and category");
  return rules as Rule[];
}

export const oxlintRules = (): Rule[] => readRules(oxlint(["--rules", "--format", "json"], repo));

/**
 * The diagnostics of a finished `--format json` run. `bun lint` exits 0 with no error and 1 with findings; any other end
 * (a signal, another code, 1 with nothing found, 0 with an error found) and a report that is not whole (no file read,
 * a diagnostic without its file, rule or message) throw, though the report holds diagnostics a ceiling allows.
 */
export function readReport(run: OxlintRun): Diagnostic[] {
  const fail = (why: string): never => { throw new LintSetupError(`bun lint did not finish its run (${ended(run)}): ${why}\n${run.stderr}`); };
  if (run.signalCode || (run.exitCode !== 0 && run.exitCode !== 1)) fail("that is no end bun lint gives for a lint run");
  let report: unknown;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    fail(`it printed no whole report:\n${run.stdout.slice(0, 2000)}`);
  }
  if (!isObject(report) || !Array.isArray(report["diagnostics"]) || typeof report["number_of_files"] !== "number" || typeof report["number_of_rules"] !== "number") fail("the report lacks its diagnostics, file count or rule count");
  const { diagnostics, number_of_files: files } = report as { diagnostics: unknown[]; number_of_files: number };
  if (files <= 0) fail("it read no file");
  if (!diagnostics.every((found) => isObject(found) && ["filename", "code", "message", "severity"].every((key) => typeof found[key] === "string"))) fail("a diagnostic lacks its file, rule, message or severity");
  const found = diagnostics as Diagnostic[];
  if (run.exitCode === 1 && found.length === 0) fail("it exited 1 with nothing found");
  if (run.exitCode === 0 && found.some(({ severity }) => severity === "error")) fail("it exited 0 with an error found");
  return found;
}

/**
 * Runs `command`, a type check lint needs done first, in the checkout at `root`. One that fails throws, in one line:
 * `what`, how it ended, and its first error (`error TS`), or its first line when it names none.
 */
function mustCompile(command: readonly string[], root: string, env: Record<string, string | undefined>, what: string): void {
  const run = Bun.spawnSync([...command], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode === 0) return;
  const output = `${run.stdout.toString()}${run.stderr.toString()}`.split("\n").map((line) => line.trim()).filter(Boolean);
  const first = output.find((line) => /\berror TS\d+:/.test(line)) ?? output[0] ?? "it printed nothing";
  throw new LintSetupError(`${what} (${ended({ exitCode: run.exitCode, signalCode: run.signalCode ? String(run.signalCode) : null })}): ${first}`);
}

/** The diagnostics of a finished `bun lint` run with `args` in the checkout at `root` (readReport). */
const oxlintReport = (args: readonly string[], root: string): Diagnostic[] => readReport(oxlint([...args, "--format", "json"], root));

/**
 * `bun lint`'s diagnostics for `args` in the checkout at `root`, from a run that finished (readReport).
 * Type-aware rules read referenced projects directly from source through Bun's built-in checker without needing
 * emitted declaration files.
 */
export function lintDiagnostics(args: readonly string[], root: string = repo): Diagnostic[] {
  return oxlintReport(args, root);
}

/**
 * A ceiling record's counts from its text: one JSON object whose every value is a non-negative safe integer and whose
 * every key is a code file the lint run reads (`reads`, given), named from the repository's root with forward slashes.
 * Anything else throws: a count that is no number would compare as neither above nor below, and allow without limit.
 */
export function readCeilingRecord(text: string, path: string, reads?: (file: string) => boolean): Record<string, number> {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    throw new LintSetupError(`${path} is not JSON`);
  }
  if (!isObject(record)) throw new LintSetupError(`${path} is not one object of file paths and counts`);
  const wrong = Object.entries(record).flatMap(([file, count]) => [
    ...Number.isSafeInteger(count) && (count as number) >= 0 ? [] : [`${file}: ${JSON.stringify(count)} is no count (a whole number, 0 or more)`],
    ...file !== posix.normalize(file) || file.startsWith("/") || file.startsWith("../") || file.includes("\\") || file === "." ? [`${file}: no path from the repository's root`]
      : reads && !reads(file) ? [`${file}: no code file the lint run reads`] : [],
  ]);
  if (wrong.length) throw new LintSetupError(`${path} holds entries that are no ceilings:\n${wrong.join("\n")}`);
  return record as Record<string, number>;
}

const text = (root: string, file: string): string => {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch (error) {
    throw new LintSetupError(`cannot read ${file}: ${(error as Error).message}`);
  }
};

const configuredRules = (root: string): string[] =>
  Object.keys((JSON.parse(text(root, ".oxlintrc.json")) as { rules?: Record<string, unknown> }).rules ?? {});

/**
 * Whether a path from the repository's root is a code file the lint run reads, from package.json's and .oxlintrc.json's
 * text: in a folder the lint script names, matching none of the ignore patterns. Every reader of a ceiling record
 * (lint, tighten) holds its keys to it.
 */
export const lintReads = (manifest: string, oxlintrc: string): ((file: string) => boolean) => codeIn(lintFolderList(manifest), oxlintrc);

export type Git = (...args: string[]) => { status: number | null; stdout: string; stderr: string };

/** git in the checkout at `root`. */
export const gitAt = (root: string): Git => (...args) => {
  const run = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  return { status: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
};

/** A ceiling record at the ratchets' base: its counts, "introduced" when the base's tree has none, null when there is no base. */
export type BaseRecord = Record<string, number> | "introduced" | null;

/**
 * The ratchets' base: RATCHET_BASE, or where HEAD left origin/main; null with neither. A named base that is not in the
 * checkout throws.
 */
export function ratchetBase(env: Record<string, string | undefined> = process.env, git: Git = gitAt(repo)): string | null {
  const named = env["RATCHET_BASE"];
  if (named) {
    if (git("cat-file", "-e", `${named}^{commit}`).status !== 0) throw new LintSetupError(`RATCHET_BASE ${named} is not in this checkout: fetch it first`);
    return named;
  }
  const found = git("merge-base", "HEAD", "origin/main");
  return found.status === 0 ? found.stdout.trim() : null;
}

/**
 * The ceiling record at `path` as the ratchets' base holds it (ratchetBase). With no base to compare with it is null. A
 * tree or record git cannot read throws: only a successful listing that names no record is an introduction.
 */
export function baseRecord(path: string, env: Record<string, string | undefined> = process.env, git: Git = gitAt(repo)): BaseRecord {
  const at = ratchetBase(env, git);
  return at === null ? null : recordAt(at, path, git);
}

/** The ceiling record at `path` in the commit `at`: "introduced" when its tree has none. */
export function recordAt(at: string, path: string, git: Git): Exclude<BaseRecord, null> {
  const listed = git("ls-tree", "--name-only", at, "--", path);
  if (listed.status !== 0) throw new LintSetupError(`git ls-tree ${at} failed: ${listed.stderr}`);
  if (listed.stdout.trim() === "") return "introduced";
  const shown = git("show", `${at}:${path}`);
  if (shown.status !== 0) throw new LintSetupError(`git show ${at}:${path} failed: ${shown.stderr}`);
  return readCeilingRecord(shown.stdout, `${path} at ${at}`);
}

/**
 * The ceilings of the checkout at `root`, each with the codes it holds, its record's counts (read by readCeilingRecord),
 * whether this change introduces the record, which `base` tells, and else the base's record.
 */
export function ceilingsAt(root: string, rules: readonly Rule[] = oxlintRules(), base: (record: string) => BaseRecord = (record) => baseRecord(record, process.env, gitAt(root))): Held[] {
  const configured = configuredRules(root);
  const reads = lintReads(text(root, "package.json"), text(root, ".oxlintrc.json"));
  return CEILINGS.map(({ record, category }) => {
    const before = base(record);
    return {
      record, codes: ceilingCodes(rules, category, configured), counts: readCeilingRecord(text(root, record), record, reads), introduced: before === "introduced",
      exists: (file) => existsSync(join(root, file)), ...typeof before === "object" && before !== null ? { before } : {},
    };
  });
}

/**
 * `ceilings`, each with the base's record, given what moved into a file of those it is asked about since the ratchets'
 * base `since` in the checkout at `root`, as movesInto tells it from `diagnostics` (asked for once a move is judged:
 * every file's the lint script reads, which a run of fewer folders has to lint again) and, at the base, from oxlint run
 * with `flags` on the base's text (lintAtBase) of the changed files a move could take from (an entry at the base) or
 * into (a violation now).
 */
export function withMoves(ceilings: readonly Held[], since: string, root: string, found: () => readonly Diagnostic[], flags: readonly string[]): Held[] {
  let all: readonly Diagnostic[] | undefined;
  const diagnostics = (): readonly Diagnostic[] => all ??= found();
  const readsNow = lintReads(text(root, "package.json"), text(root, ".oxlintrc.json"));
  const [manifest, oxlintrc] = [atBase(since, "package.json", root), atBase(since, ".oxlintrc.json", root)];
  const readsAtBase = manifest === null || oxlintrc === null ? () => false : lintReads(manifest, oxlintrc);
  return ceilings.map((held) => {
    const before = held.before;
    if (before === undefined) return held;
    const worth = (file: string): boolean => (before[file] ?? 0) > 0 || countCodes(diagnostics(), held.codes)[file] !== undefined;
    let changes: CountChanges | undefined;
    const notes: string[] = [];
    const atBaseLint = (files: readonly string[]): BaseLint => {
      const linted = lintAtBase(since, root, flags, files);
      if (linted.note !== undefined) notes.push(`${held.record}: ${linted.note}, so no violation of a type-aware rule counts as moved in this change.`);
      return linted;
    };
    const changesNow = (): CountChanges => changes ??= lintChanges(since, root, diagnostics(), held.codes, readsNow, readsAtBase, worth, atBaseLint);
    return { ...held, moved: (files, record) => movesInto(files, changesNow(), record, before, { partial: true }), notes: () => notes };
  });
}

/**
 * Each record of `ceilings` (withMoves gave them the base's) with the moves since `since` written into it, as count-moves.ts's
 * `carried` writes every count record's, and sorted: a renamed file's entry moves only with its violations, since git's
 * renames are not passed. A record this change introduces, or one with no base, stays as it is.
 */
export function movedRecords(ceilings: readonly Held[], since: string, root: string, diagnostics: readonly Diagnostic[]): Map<string, Record<string, number>> {
  const records = new Map<string, Record<string, number>>();
  for (const { record, codes, counts, before, moved } of ceilings) {
    if (before === undefined) continue;
    const next = carried(counts, before, countCodes(diagnostics, codes), changedSince(since, root, new Map()), moved ?? (() => new Map()));
    records.set(record, Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))));
  }
  return records;
}

/** The failure report of a lint run, one line per diagnostic; empty when the run passes. */
export function report({ others, over, seed, raised, notes }: ReturnType<typeof judge>): string[] {
  const line = (found: Diagnostic): string => {
    const at = found.labels?.[0]?.span;
    return `${found.filename}${at ? `:${at.line}:${at.column}` : ""} ${found.code} ${found.message}`;
  };
  const failures = [
    ...others.map(line),
    ...over.flatMap(({ file, count, ceiling, record, diagnostics }) => [
      `${file}: ${count} diagnostics its ceiling in ${record} holds, ceiling ${ceiling}. Fix the one this change added (the file's list follows); never raise ${record} by hand. Violations moved here byte for byte, with their whole lines, from a file that drops them in this change move its entry along: \`bun scripts/ratchets/lint.ts --moves\` after typecheck.`,
      ...diagnostics.map((found) => `  ${line(found)}`),
    ]),
    ...seed.map(({ file, count, ceiling, record }) => `${file}: ${record}, which this change introduces, gives it ${ceiling} where it has ${count}. A new record is the measure itself: write it with \`bun scripts/ratchets/lint.ts --measure <category>\` after typecheck.`),
    ...raised.map(({ record, line }) => `${record} may only fall: ${line}. An entry rises only by the violations its file took in, byte for byte with their whole lines, from files whose counts and entries fell by as many in this change (\`bun scripts/ratchets/lint.ts --moves\` writes that); fix a new violation instead.`),
  ];
  return failures.length > 0 ? [...failures, ...notes] : failures;
}

/**
 * Lints the checkout at `root` with `args` and gives what fails. `since` is the ratchets' base, which tells the moves
 * and, unless `base` tells it, each record there.
 */
export function lint(args: readonly string[], root: string = repo, base?: (record: string) => BaseRecord,
  since: string | null = base === undefined ? ratchetBase(process.env, gitAt(root)) : null): string[] {
  const diagnostics = lintDiagnostics(args, root);
  const held = ceilingsAt(root, oxlintRules(), base ?? ((record) => since === null ? null : recordAt(since, record, gitAt(root))));
  // a run of other folders than the lint script's sees only some files' violations, and a move is judged from all of them
  const whole = foldersOf(args).join("\n") === foldersOf(scriptArguments(root)).join("\n");
  const found = (): readonly Diagnostic[] => whole ? diagnostics : lintDiagnostics(scriptArguments(root), root);
  return report(judge(diagnostics, since === null ? held : withMoves(held, since, root, found, flagsOf(args))));
}

/** The oxlint flags of `args`, less the folders it lints. */
const flagsOf = (args: readonly string[]): string[] => args.filter((arg) => arg.startsWith("-"));

/** The folders `args` lints, sorted. */
const foldersOf = (args: readonly string[]): string[] => args.filter((arg) => !arg.startsWith("-")).sort();

/**
 * Writes into each record of the checkout at `root` the moves since the ratchets' base `since`, as movedRecords tells
 * them from `diagnostics` of a run with `args`, and gives the records it wrote.
 */
export function carryMoves(root: string, since: string, diagnostics: readonly Diagnostic[], args: readonly string[]): string[] {
  const held = withMoves(ceilingsAt(root, oxlintRules(), (record) => recordAt(since, record, gitAt(root))), since, root, () => diagnostics, flagsOf(args));
  const written: string[] = [];
  for (const [record, counts] of movedRecords(held, since, root, diagnostics)) {
    const next = `${JSON.stringify(counts, null, 2)}\n`;
    if (next === text(root, record)) continue;
    writeFileSync(join(root, record), next);
    written.push(record);
  }
  return written;
}

/**
 * The diagnostics of the lint script in the checkout at `root` for a command that writes a record (--measure, --moves,
 * the tighten measure): after the checkout's whole typecheck (scripts/typecheck.ts). Its projects reach files the
 * declaration build leaves out, the scripts and the tests among them, where a type the checker cannot resolve is an
 * error type the type-aware rules would count into a record. A typecheck that fails throws, in one line, and nothing is
 * written. A plain lint only judges (lintDiagnostics).
 */
function typedDiagnostics(root: string): Diagnostic[] {
  mustCompile([process.execPath, join("scripts", "typecheck.ts")], root, process.env, "typecheck failed, so lint writes no record (bun scripts/typecheck.ts)");
  return lintDiagnostics(scriptArguments(root), root);
}

/** The oxlint arguments of the lint script of the checkout at `root`. */
const scriptArguments = (root: string): string[] => lintArguments(readFileSync(join(root, "package.json"), "utf8"));

/**
 * Writes into each record of the checkout at `root` the moves since the ratchets' base (ratchetBase, from `env`), as
 * carryMoves tells them from the lint script's diagnostics (typedDiagnostics), and gives the records it wrote.
 */
export function writeMoves(root: string = repo, env: Record<string, string | undefined> = process.env): string[] {
  const since = ratchetBase(env, gitAt(root));
  if (since === null) throw new LintSetupError("no base to tell a move from: set RATCHET_BASE or fetch origin/main");
  return carryMoves(root, since, typedDiagnostics(root), scriptArguments(root));
}

/** Each file's count in `category` as the lint script reads the checkout at `root` (typedDiagnostics). */
export function lintCounts(category: string, root: string = repo): Record<string, number> {
  const counts = countCodes(typedDiagnostics(root), ceilingCodes(oxlintRules(), category, configuredRules(root)));
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  /** What `run` gives, or exit 2 when the run cannot be judged. */
  const judged = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof LintSetupError) && !(error instanceof GitError)) throw error;
      console.error(`lint: ${error.message}`);
      process.exit(2);
    }
  };
  if (args[0] === "--measure") {
    if (!CEILINGS.some(({ category }) => category === args[1])) throw new Error(`--measure takes a held category: ${CEILINGS.map(({ category }) => category).join(", ")}`);
    console.log(JSON.stringify(judged(() => lintCounts(args[1]!)), null, 2));
  } else if (args[0] === "--moves") {
    const written = judged(() => writeMoves());
    console.log(written.length ? `lint: wrote the moves into ${written.join(", ")}` : "lint: no record changed");
  } else {
    const failures = judged(() => lint(args));
    for (const failure of failures) console.error(failure);
    console.log(failures.length ? `lint: ${failures.length} lines of failures` : "lint: clean (each file at or under its ceiling)");
    process.exit(failures.length ? 1 : 0);
  }
}
