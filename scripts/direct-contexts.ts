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
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { HOME, read, repo, under } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";

// The scripts by their role (ratchets/roots.json), so a move of one of its folders changes roots.json and nothing here.
const { scripts } = HOME;

/** The factory and the harness make the one call of each kind the scripts share. */
const SHARED = [`${scripts}/app-context.ts`, `${scripts}/demo-browser.ts`];

export const browserScriptFiles = (root: string = repo): string[] => under([scripts], "**/*.{ts,tsx,mjs,js}", undefined, root).filter((file) => !SHARED.includes(file));

/** `node` without the parentheses, `!`, `as` and `await` around it. */
function inner(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isAwaitExpression(node)) node = node.expression;
  return node;
}

/** The method a call names and what it is called on: `on.name(…)`, `on?.name?.(…)`, `on["name"](…)`. Null for a plain `name(…)`. */
function method(call: ts.CallExpression): { name: string; at: ts.Node; on: ts.Expression } | null {
  const callee = inner(call.expression);
  if (ts.isPropertyAccessExpression(callee)) return { name: callee.name.text, at: callee.name, on: callee.expression };
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLikeNode(callee.argumentExpression)) return { name: callee.argumentExpression.text, at: callee.argumentExpression, on: callee.expression };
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
  [`${scripts}/demo-build.ts`, `${scripts}/demo-browser.ts`].includes(imported(file, specifier) ?? "");

/** The harnesses that launch a browser of their own, by the module that exports them. */
const LAUNCHERS: Readonly<Record<string, readonly string[]>> = {
  [`${scripts}/browser-page.ts`]: ["launchBrowser", "withBrowser"],
  [`${scripts}/fixture-browser-harness.ts`]: ["withBunFixtureBrowser", "withViteFixtureBrowser"],
  [`${scripts}/live-browser-harness.ts`]: ["withLiveBrowser"],
};

interface Found { contexts: string[]; launches: string[]; contextKeys: string[] }

/**
 * A call's text with each line's indentation trimmed outside its string and template literals, whose text stays as
 * written: a move may indent the call anew, and any other change (inside a literal too) makes it another call.
 */
function callKey(call: ts.CallExpression, source: ts.SourceFile): string {
  const literals: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) literals.push(node);
    else node.forEachChild(visit);
  };
  visit(call);
  const trimmed = (text: string): string => text.split("\n").map((line) => line.trim()).join("\n");
  let key = "";
  let at = call.getStart(source);
  for (const literal of literals) {
    key += trimmed(source.text.slice(at, literal.getStart(source))) + literal.getText(source);
    at = literal.end;
  }
  return key + trimmed(source.text.slice(at, call.end));
}
const scanned = new Map<string, { text: string; found: Found }>();

function scan(file: string, text: string): Found {
  const last = scanned.get(file);
  if (last?.text === text) return last.found;
  // Bun runs every script as a module, where a top-level `await (…)` is an await; a file with no import or export
  // would be parsed as a script, where it is a call of a function named await: the export at the end makes it a module
  const source = parseSourceFile(file, `${text}\nexport {};`);
  const lines = text.split("\n");
  const where = (node: ts.Node): string => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${file}:${line + 1}: ${lines[line]!.trim().slice(0, 160)}`;
  };
  const found: Found = { contexts: [], launches: [], contextKeys: [] };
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
      if (element.name !== undefined && exported !== undefined && ts.isIdentifier(element.name) && (ts.isIdentifier(exported) || ts.isStringLiteral(exported)) && names.includes(exported.text)) launchers.add(element.name.text);
    }
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteralLikeNode(node.moduleSpecifier)) {
      setsUpDemo ||= isDemoSetup(file, node.moduleSpecifier.text);
      if (ts.isImportDeclaration(node)) bind(node.moduleSpecifier.text, node.importClause?.namedBindings);
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      const init = inner(node.initializer);
      const [first] = ts.isCallExpression(init) ? init.arguments : [];
      if (ts.isCallExpression(init) && init.expression.kind === ts.SyntaxKind.ImportKeyword && first !== undefined && ts.isStringLiteralLikeNode(first)) bind(first.text, node.name);
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && first !== undefined && ts.isStringLiteralLikeNode(first)) setsUpDemo ||= isDemoSetup(file, first.text);
      const called = method(node);
      const callee = inner(node.expression);
      if (ts.isIdentifier(callee) && launchers.has(callee.text)) found.launches.push(where(callee));
      const on = called === null ? null : inner(called.on);
      if (called !== null && on !== null && ts.isIdentifier(on) && namespaces.get(on.text)?.includes(called.name)) found.launches.push(where(called.at));
      if (called !== null) {
        const { name } = called;
        if (name === "newContext" || name === "launchPersistentContext" || (name === "newPage" && isBrowser(called.on))) {
          found.contexts.push(where(called.at));
          found.contextKeys.push(callKey(node, source));
        }
        if (name === "launch" || name === "launchPersistentContext") found.launches.push(where(called.at));
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  // a unit test that drives the factory or the harness from a browser of its own is not a demo script
  if (!setsUpDemo || file.endsWith(".test.ts")) found.launches = [];
  scanned.set(file, { text, found });
  return found;
}

export const directContexts = (file: string, text = read(file)): string[] => scan(file, text).contexts;

/**
 * The move key of each direct context in `code`: the whole call, arguments and all, each of its lines trimmed, so that
 * one cut out of a file into another (scripts/conventions.test.ts tells such a move) keeps its key however the new file
 * indents it, and a call changed on the way is another call.
 */
export const directContextKeys = (code: string, file: string): string[] => scan(file, code).contextKeys;

/**
 * The files the count of direct contexts reads in a tree whose files `text` gives (a checkout or a commit; null for a
 * missing one), by that tree's own ratchets/roots.json: every folder of the scripts role, less the shared factory and
 * harness. Null when the tree has no roots.json.
 */
export function directContextScopeOf(text: (file: string) => string | null): ((file: string) => boolean) | null {
  const table = text(`${scripts}/ratchets/roots.json`);
  if (table === null) return null;
  const roots = JSON.parse(table) as Record<string, string | string[]>;
  const role = Object.keys(HOME).find((name) => HOME[name as keyof typeof HOME] === scripts)!;
  const roleFolders = [roots[role] ?? scripts].flat();
  const shared = SHARED.map((file) => file.replace(`${scripts}/`, `${roleFolders[0]}/`));
  const code = new Bun.Glob("**/*.{ts,tsx,mjs,js}");
  return (file) => roleFolders.some((folder) => file.startsWith(`${folder}/`)) && code.match(file)
    && !file.split("/").includes("node_modules") && !shared.includes(file);
}

export const demoLaunches = (file: string, text = read(file)): string[] => scan(file, text).launches;

/** Each browser script's count of what `find` finds in it, in the checkout at `root`, a script with none left out. */
function countsOf(find: (file: string, text: string) => string[], root: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of browserScriptFiles(root)) {
    const count = find(file, readFileSync(join(root, file), "utf8")).length;
    if (count) counts[file] = count;
  }
  return counts;
}

export const directContextCounts = (root: string = repo): Record<string, number> => countsOf(directContexts, root);

export const demoLaunchCounts = (root: string = repo): Record<string, number> => countsOf(demoLaunches, root);

if (import.meta.main) console.log(JSON.stringify(process.argv.includes("--launches") ? demoLaunchCounts() : directContextCounts(), null, 2));
