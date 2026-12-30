/**
 * scripts/conventions.test.ts counts direct browser contexts against scripts/direct-contexts.json.
 * Scripts share the defaults in appContext and pass their own overrides there.
 *
 * The calls are read from the parsed file, not matched in its text: `a.newContext()`, `a?.newContext?.()` and
 * `a["newContext"]()` are the same call, one inside a string, a comment or a regular expression is none, and no
 * backtick in a regular expression or a nested template hides the calls after it. Nothing here knows a variable's
 * type, so a page made on a browser is told by its receiver: one named as a browser, or a launch awaited in place.
 *
 * `bun scripts/direct-contexts.ts` prints the current counts of direct contexts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { HOME, read, repo, under } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";

// The scripts by their role (ratchets/roots.json), so a move of one of its folders changes roots.json and nothing here.
const { scripts } = HOME;

const SHARED = `${scripts}/app-context.ts`;

export const browserScriptFiles = (root: string = repo): string[] => under([scripts], "**/*.{ts,tsx,mjs,js}", undefined, root).filter((file) => file !== SHARED);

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

interface Found { contexts: string[]; contextKeys: string[] }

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
  const found: Found = { contexts: [], contextKeys: [] };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const called = method(node);
      if (called && (called.name === "newContext" || called.name === "launchPersistentContext" || (called.name === "newPage" && isBrowser(called.on)))) {
        found.contexts.push(where(called.at));
        found.contextKeys.push(callKey(node, source));
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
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
 * missing one), by that tree's own ratchets/roots.json: every folder of the scripts role, less the shared factory. Null when the tree has no roots.json.
 */
export function directContextScopeOf(text: (file: string) => string | null): ((file: string) => boolean) | null {
  const table = text(`${scripts}/ratchets/roots.json`);
  if (table === null) return null;
  const roots = JSON.parse(table) as Record<string, string | string[]>;
  const role = Object.keys(HOME).find((name) => HOME[name as keyof typeof HOME] === scripts)!;
  const roleFolders = [roots[role] ?? scripts].flat();
  const shared = `${roleFolders[0]}/app-context.ts`;
  const code = new Bun.Glob("**/*.{ts,tsx,mjs,js}");
  return (file) => roleFolders.some((folder) => file.startsWith(`${folder}/`)) && code.match(file)
    && !file.split("/").includes("node_modules") && file !== shared;
}

export function directContextCounts(root: string = repo): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of browserScriptFiles(root)) {
    const count = directContexts(file, readFileSync(join(root, file), "utf8")).length;
    if (count) counts[file] = count;
  }
  return counts;
}

if (import.meta.main) console.log(JSON.stringify(directContextCounts(), null, 2));
