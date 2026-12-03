/**
 * Browser setups a script makes by itself, each held to its count by scripts/conventions.test.ts (the counts may only shrink):
 *
 * - Direct contexts, counted in scripts/direct-contexts.json: a call of `newContext` or `launchPersistentContext`, and
 *   `browser.newPage()`, for which Playwright makes a context of its own. Such a context has whatever the script thought
 *   of: one with the app's service worker and one without, one in the machine's language and one in English.
 *   `newContext(overrides)` of withDemoBrowser's session and `appContext(browser, overrides)` (scripts/app-context.ts)
 *   start every script from the same context instead.
 * - Demo launches, counted in scripts/demo-launches.json: a call of `launch` or `launchPersistentContext`, or of a
 *   harness that launches a browser (`launchBrowser` and `withBrowser` of scripts/browser-page.ts, the fixture and live
 *   harnesses), in a script that imports scripts/demo-build.ts or scripts/demo-browser.ts, under whatever name (a
 *   second browser beside withDemoBrowser's is a launch of its own). A `*.test.ts` file is not counted here: it tests the factory or the
 *   harness, and its browser is the one it tests them with. withDemoBrowser (scripts/demo-browser.ts) builds, serves
 *   and launches the same way for all.
 *
 * The calls are read from the parsed file, not matched in its text: `a.newContext()`, `a?.newContext?.()` and
 * `a["newContext"]()` are the same call, one inside a string, a comment or a regular expression is none, and no
 * backtick in a regular expression or a nested template hides the calls after it. Nothing here knows a variable's
 * type, so a page made on a browser is told by its receiver: one named as a browser, or a launch awaited in place.
 *
 * `bun scripts/direct-contexts.ts` prints the current counts of direct contexts, `--launches` those of demo launches.
 */
import { posix } from "node:path";
import ts from "typescript-api";
import { files, read } from "./source-scan.ts";

/** The factory and the harness make the one call of each kind the scripts share. */
const SHARED = ["scripts/app-context.ts", "scripts/demo-browser.ts"];

export const browserScriptFiles = (): string[] => files("scripts/**/*.{ts,tsx,mjs,js}").filter((file) => !SHARED.includes(file));

/** `node` without the parentheses, `!`, `as` and `await` around it. */
function inner(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isAwaitExpression(node)) node = node.expression;
  return node;
}

/** The method a call names and what it is called on: `on.name(…)`, `on?.name?.(…)`, `on["name"](…)`. Null for a plain `name(…)`. */
function method(call: ts.CallExpression): { name: string; at: ts.Node; on: ts.Expression } | null {
  const callee = inner(call.expression);
  if (ts.isPropertyAccessExpression(callee)) return { name: callee.name.text, at: callee.name, on: callee.expression };
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) return { name: callee.argumentExpression.text, at: callee.argumentExpression, on: callee.expression };
  return null;
}

function isBrowser(node: ts.Expression): boolean {
  const on = inner(node);
  if (ts.isCallExpression(on)) return method(on)?.name === "launch";
  const name = ts.isIdentifier(on) ? on.text : ts.isPropertyAccessExpression(on) ? on.name.text : null;
  return name !== null && /browser/i.test(name) && !/context/i.test(name);
}

const imported = (file: string, specifier: string): string | null =>
  specifier.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), specifier.replace(/\?.*$/, ""))) : null;

const isDemoSetup = (file: string, specifier: string): boolean =>
  ["scripts/demo-build.ts", "scripts/demo-browser.ts"].includes(imported(file, specifier) ?? "");

/** The harnesses that launch a browser of their own, by the module that exports them. */
const LAUNCHERS: Readonly<Record<string, readonly string[]>> = {
  "scripts/browser-page.ts": ["launchBrowser", "withBrowser"],
  "scripts/fixture-browser-harness.ts": ["withBunFixtureBrowser", "withViteFixtureBrowser"],
  "scripts/live-browser-harness.ts": ["withLiveBrowser"],
};

interface Found { contexts: string[]; launches: string[] }
const scanned = new Map<string, { text: string; found: Found }>();

function scan(file: string, text: string): Found {
  const last = scanned.get(file);
  if (last?.text === text) return last.found;
  // Bun runs every script as a module, where a top-level `await (…)` is an await; a file with no import or export
  // would be parsed as a script, where it is a call of a function named await: the export at the end makes it a module
  const source = ts.createSourceFile(file, `${text}\nexport {};`, ts.ScriptTarget.Latest);
  const lines = text.split("\n");
  const where = (node: ts.Node): string => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${file}:${line + 1}: ${lines[line]!.trim().slice(0, 160)}`;
  };
  const found: Found = { contexts: [], launches: [] };
  let setsUpDemo = false;
  // the names a launcher is bound to here, however it was imported: `{ launchBrowser as open }`, `* as page`, `await import(…)`
  const launchers = new Set<string>();
  const namespaces = new Map<string, readonly string[]>();
  const bind = (specifier: string, binding: ts.NamedImportBindings | ts.BindingName | undefined): void => {
    const names = LAUNCHERS[imported(file, specifier) ?? ""];
    if (names === undefined || binding === undefined) return;
    if (ts.isNamespaceImport(binding) || ts.isIdentifier(binding)) {
      namespaces.set(ts.isIdentifier(binding) ? binding.text : binding.name.text, names);
      return;
    }
    if (ts.isArrayBindingPattern(binding)) return;
    for (const element of binding.elements) {
      const exported = element.propertyName ?? element.name;
      if (ts.isIdentifier(element.name) && (ts.isIdentifier(exported) || ts.isStringLiteral(exported)) && names.includes(exported.text)) launchers.add(element.name.text);
    }
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteralLike(node.moduleSpecifier)) {
      setsUpDemo ||= isDemoSetup(file, node.moduleSpecifier.text);
      if (ts.isImportDeclaration(node)) bind(node.moduleSpecifier.text, node.importClause?.namedBindings);
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      const init = inner(node.initializer);
      const [first] = ts.isCallExpression(init) ? init.arguments : [];
      if (ts.isCallExpression(init) && init.expression.kind === ts.SyntaxKind.ImportKeyword && first !== undefined && ts.isStringLiteralLike(first)) bind(first.text, node.name);
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && first !== undefined && ts.isStringLiteralLike(first)) setsUpDemo ||= isDemoSetup(file, first.text);
      const called = method(node);
      const callee = inner(node.expression);
      if (ts.isIdentifier(callee) && launchers.has(callee.text)) found.launches.push(where(callee));
      const on = called === null ? null : inner(called.on);
      if (called !== null && on !== null && ts.isIdentifier(on) && namespaces.get(on.text)?.includes(called.name)) found.launches.push(where(called.at));
      if (called !== null) {
        const { name } = called;
        if (name === "newContext" || name === "launchPersistentContext" || (name === "newPage" && isBrowser(called.on))) found.contexts.push(where(called.at));
        if (name === "launch" || name === "launchPersistentContext") found.launches.push(where(called.at));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // a unit test that drives the factory or the harness from a browser of its own is not a demo script
  if (!setsUpDemo || file.endsWith(".test.ts")) found.launches = [];
  scanned.set(file, { text, found });
  return found;
}

export const directContexts = (file: string, text = read(file)): string[] => scan(file, text).contexts;

export const demoLaunches = (file: string, text = read(file)): string[] => scan(file, text).launches;

function countsOf(find: (file: string) => string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of browserScriptFiles()) {
    const count = find(file).length;
    if (count) counts[file] = count;
  }
  return counts;
}

export const directContextCounts = (): Record<string, number> => countsOf(directContexts);

export const demoLaunchCounts = (): Record<string, number> => countsOf(demoLaunches);

if (import.meta.main) console.log(JSON.stringify(process.argv.includes("--launches") ? demoLaunchCounts() : directContextCounts(), null, 2));
