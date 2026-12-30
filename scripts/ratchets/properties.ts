/**
 * A property (fast-check, `*.property.test.ts`) states the rule that a fixed bug broke, for every input of its kind, and
 * names the pull requests of the fix. When the screens were written anew for 0.6.0 more than a hundred fixed bugs came
 * back, and every test of theirs stayed green: it tested code that the new screens never load. So a change may neither
 * drop a property nor leave it behind: each tests something that the screens load, or that answers them. What is drawn, or
 * who has the keyboard, a walk through the built screens says instead (apps/web/ways), with the fix in its name too.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { type FileImports, importClosure } from "../import-closure.ts";
import { HOME, repo, stripComments } from "../source-scan.ts";
import { parseSourceFile } from "../ts-api.ts";
import { atBase, gitIn } from "./count-moves.ts";

export const PROPERTIES = `${HOME.scripts}/ratchets/properties.json`;

export type PropertyRecord = {
  /** The pages that ship, what their build puts in front of them, and what answers them under /v1. */
  screens: readonly string[];
  /** Properties of code that the screens do not load: the address under /api that the page asks and that this code answers, or null where nothing that the page asks comes to it. */
  others: Readonly<Record<string, string | null>>;
  /** Fixed bugs that cannot come back, each with the reason: what they were about is gone. */
  over: Readonly<Record<string, string>>;
};

export const PROPERTY_TEST = /\.property\.test\.tsx?$/;
/** The files of walks, as apps/web/ways/all.ts gathers them. */
export const WALKS = /^apps\/web\/ways\/ways[^/]*(?<!\.test)\.ts$/;
/** What only tests load: a property may come to its subject by way of it. */
const TEST_SIDE = /(?:[.-](?:test|fixture|fake|test-support|test-helpers)|^test-[\w-]+)\.tsx?$/;
const FIX = /#\d+|commit [\da-f]{7,40}/g;
const FIXES = /\((?:#\d+|commit [\da-f]{7,40})(?:, (?:#\d+|commit [\da-f]{7,40}))*\)/g;

/** Whether these words of a call never let its test run: `skipIf(true)` is `skip` in more letters. */
const NEVER: Readonly<Record<string, ts.SyntaxKind | null>> = { skip: null, todo: null, skipIf: ts.SyntaxKind.TrueKeyword, todoIf: ts.SyntaxKind.TrueKeyword, if: ts.SyntaxKind.FalseKeyword };

/** These take what a test is given, and the call behind them its name. */
const SETTING = new Set(["each", "skipIf", "todoIf", "if"]);

/** What `test.skipIf(…)("…")` calls, and whether it can run at all. */
function called(callee: ts.Node, given?: ts.Node): { word: string; runs: boolean } | null {
  if (ts.isIdentifier(callee)) return { word: callee.text, runs: true };
  if (ts.isCallExpression(callee)) return called(callee.expression, callee.arguments[0]);
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const { text } = callee.name, before = called(callee.expression), never = Object.hasOwn(NEVER, text) && (NEVER[text] === null || given?.kind === NEVER[text]);
  return before && { word: before.word, runs: before.runs && !never };
}

/** The names of a file's tests as they are written. One that is skipped, or still to be written, tests nothing. */
export function testNames(file: string, text: string): string[] {
  const source = parseSourceFile(file, text), names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const { word, runs } = called(node.expression) ?? {}, isSetting = ts.isPropertyAccessExpression(node.expression) && SETTING.has(node.expression.name.text);
      if (word === "describe" && !runs && !isSetting) return;
      if ((word === "test" || word === "it") && runs && !isSetting && node.arguments[0]) names.push(node.arguments[0].getText(source));
    }
    node.forEachChild(visit);
  };
  visit(source);
  return names;
}

/** The names of the walks that a file gives out, as they are written: each stands before an object with its `walk`. */
export function walkNames(file: string, text: string): string[] {
  const source = parseSourceFile(file, text), names: string[] = [];
  const isWalk = (node: ts.Node | undefined): boolean => node !== undefined && ts.isObjectLiteralExpression(node) && node.properties.some((one) => "name" in one && one.name?.getText(source) === "walk");
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && isWalk(node.initializer)) names.push(node.name.getText(source));
    if (ts.isArrayLiteralExpression(node) && isWalk(node.elements[1])) names.push(node.elements[0]!.getText(source));
    node.forEachChild(visit);
  };
  for (const one of source.statements) if (ts.isVariableStatement(one) && one.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
    for (const given of one.declarationList.declarations) if (/(?:^|_)WAYS$/.test(given.name.getText(source))) visit(given);
  }
  return names;
}

/** The fixes that these names hold, as `#4533` or `commit 8d5c8e0cb0`: only what stands in parentheses by itself says so. */
export const fixesIn = (names: readonly string[]): Set<string> => new Set(names.flatMap((name) => name.match(FIXES) ?? []).flatMap((group) => group.match(FIX)!));

export type Held = ReadonlyMap<string, readonly string[]>;
/** Each fix with the files whose properties hold it, or whose walks do. */
export function heldBy(texts: Iterable<readonly [file: string, text: string]>, names = testNames): Held {
  const held = new Map<string, string[]>();
  for (const [file, text] of texts) for (const fix of fixesIn(names(file, text))) held.set(fix, [...held.get(fix) ?? [], file]);
  return held;
}

/** The fixes that had a property, or a walk, and have none now, but for those that are over. */
export const gone = (now: Held, before: Held, over: PropertyRecord["over"], what = "property"): string[] =>
  [...before].flatMap(([fix, files]) => now.has(fix) || Object.hasOwn(over, fix) ? [] : [`${fix}: its ${what} stood in ${files.join(", ")}`]);

const listed = (glob: string, root: string): string[] =>
  [...new Bun.Glob(glob).scanSync({ cwd: root })].map((file) => file.replaceAll("\\", "/")).filter((file) => !file.includes("node_modules/")).sort();
export const propertyTests = (root: string = repo): string[] => listed("{apps,packages}/**/*.property.test.{ts,tsx}", root);
export const walks = (root: string = repo): string[] => listed("apps/web/ways/ways*.ts", root).filter((file) => WALKS.test(file));
const textOf = (file: string, root: string): string => readFileSync(join(root, file), "utf8");

/** The property tests of a commit with their text, or its walks. One that did not change is not asked of git again. */
export function textsAt(base: string, which: RegExp = PROPERTY_TEST, root: string = repo): [string, string][] {
  const all = gitIn(root, "ls-tree", "-r", "-z", "--name-only", base), same = gitIn(root, "diff", "--name-only", "-z", "--no-renames", base);
  if (all.status !== 0 || same.status !== 0) throw new Error(`git could not list the properties of ${base}: ${all.stderr || same.stderr}`);
  const changed = new Set(same.stdout.split("\0"));
  return all.stdout.split("\0").filter((file) => which.test(file)).map((file) => {
    const text = changed.has(file) ? atBase(base, file, root) : textOf(file, root);
    // what it held would else be lost without a word
    if (text === null) throw new Error(`git could not show ${file} at ${base}`);
    return [file, text];
  });
}

/** The files of the repository that `file` loads by its own words. */
function imported(file: string, root: string): string[] {
  const found = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" }).scanImports(textOf(file, root));
  return found.flatMap(({ path }) => path.startsWith(".") ? [posix.normalize(posix.join(posix.dirname(file), path.replace(/[?#].*$/, "")))] : []).filter((path) => /\.tsx?$/.test(path) && existsSync(join(root, path)));
}

/** What a property tests: the code that it loads, also by way of a fixture. */
export function subjects(test: string, root: string = repo): string[] {
  const seen = new Set([test]), found = new Set<string>(), next = [test];
  for (let file = next.pop(); file !== undefined; file = next.pop()) for (const one of imported(file, root)) {
    if (seen.has(one)) continue;
    seen.add(one);
    if (TEST_SIDE.test(posix.basename(one))) next.push(one); else found.add(one);
  }
  return [...found];
}

/** What an entry loads first: a page its module scripts, any other file itself. */
function first(entry: string, root: string): string[] {
  if (!entry.endsWith(".html")) return [entry];
  const scripts = [...textOf(entry, root).matchAll(/<script type="module" src="([^"]+)"/g)].map(([, src]) => posix.join(posix.dirname(entry), src!));
  if (scripts.length === 0) throw new Error(`${entry} loads no script of its own: ${PROPERTIES} has to name the page that ships.`);
  return scripts;
}

/** Follows what files load, and reads each once. */
export function loader(root: string = repo): (entries: readonly string[]) => Set<string> {
  const known = new Map<string, FileImports>();
  return (entries) => new Set(entries.flatMap((entry) => first(entry, root)).flatMap((file) => [...importClosure(root, file, known).files]));
}

/** The properties that test nothing of what the screens load, or of what answers the page at the address that the record gives for them. */
export function idle(tests: readonly string[], record: PropertyRecord, root: string = repo): string[] {
  const loads = loader(root), screens = loads(record.screens), page = loads(record.screens.filter((entry) => !entry.startsWith(`${HOME.host}/`)));
  let server: Set<string> | undefined;
  const names = (files: Iterable<string>, address: string): string[] => [...files].filter((file) => /\.tsx?$/.test(file) && new RegExp(`["'\`]${address}(?![\\w-])`).test(stripComments(textOf(file, root))));
  return tests.flatMap((test) => {
    const about = subjects(test, root), listed = Object.hasOwn(record.others, test), address = record.others[test], shown = about.some((file) => screens.has(file));
    if (shown) return listed ? [`${test}: the screens load what it tests, so its entry can go`] : [];
    if (!listed) return [`${test}: no screen loads ${about.join(" or ") || "what it tests"}`];
    if (address == null) return [];
    if (names(page, address).length === 0) return [`${test}: the page asks ${address} no more`];
    // a route that the server loads no more answers nobody, though its file still stands there
    server ??= loads([`${HOME.host}/index.ts`]);
    const answers = loads(names([...server].filter((file) => file.startsWith(`${HOME.host}/routes/`)), address));
    return about.some((file) => answers.has(file)) ? [] : [`${test}: ${address} is not answered by ${about.join(" or ")}`];
  });
}

/** What the record may not take in: one more property of code that nothing the page asks comes to. */
export const left = (now: PropertyRecord, before: PropertyRecord): string[] =>
  Object.entries(now.others).flatMap(([test, address]) => address === null && before.others[test] !== null ? [test] : []);
