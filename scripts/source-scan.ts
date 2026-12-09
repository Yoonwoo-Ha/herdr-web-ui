import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript-api";

export const repo = join(import.meta.dir, "..");

export const read = (file: string): string => readFileSync(join(repo, file), "utf8");

/** The repository's files matching `pattern`. A pattern that matches none throws: a check over no files passes without checking anything. */
export function files(pattern: string): string[] {
  const found = [...new Bun.Glob(pattern).scanSync({ cwd: repo })].filter((file) => !file.split("/").includes("node_modules")).sort();
  if (found.length === 0) throw new Error(`No file matches ${pattern}: a check over it would pass without checking anything. Fix the pattern (Bun.Glob braces take no "/": write one pattern per folder), or drop the check if its files are gone.`);
  return found;
}

export function fail(offenders: string[], instruction: string): void {
  if (offenders.length) throw new Error(`${instruction}\n  ${offenders.join("\n  ")}`);
}

/**
 * A `/` that starts a regular expression literal is not told apart from division, which only
 * matters for a regex holding a quote or `//`; the files these tests read have none that matter.
 */
export function stripComments(text: string, { strings = false } = {}): string {
  let out = "";
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "/" && (next === "/" || next === "*")) {
      const close = next === "/" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : next === "/" ? close : close + 2;
      out += text.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && (ch === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      out += strings ? ch + text.slice(i + 1, j).replace(/[^\n]/g, " ") + text.slice(j, j + 1) : text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export const lineOf = (text: string, index: number): number => text.slice(0, index).split("\n").length;

/**
 * Each literal relative import or re-export, as the repository path it names and its line.
 * `typeExpression` marks an `import("./y.ts")` used in a type, which compiles away.
 */
export function relativeImports(file: string, code: string): { target: string; line: number; specifier: string; typeOnly: boolean; typeExpression: boolean }[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  // SourceFile carries parser diagnostics at runtime, but its public type omits them.
  const diagnostic = (source as ts.SourceFile & { readonly parseDiagnostics: readonly ts.DiagnosticWithLocation[] }).parseDiagnostics[0];
  if (diagnostic) {
    const line = source.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
    throw new Error(`${file}:${line}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
  }
  const imports: { target: string; line: number; specifier: string; typeOnly: boolean; typeExpression: boolean }[] = [];
  function visit(node: ts.Node): void {
    let module: ts.Node | undefined;
    let typeOnly = false;
    const typeExpression = ts.isImportTypeNode(node);
    if (ts.isImportDeclaration(node)) {
      module = node.moduleSpecifier;
      const clause = node.importClause;
      // Only declaration-level named and namespace type imports qualify for the exception.
      typeOnly = clause?.isTypeOnly === true && clause.name === undefined && clause.namedBindings !== undefined;
    } else if (ts.isExportDeclaration(node)) {
      module = node.moduleSpecifier;
      typeOnly = node.isTypeOnly;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      module = node.arguments[0];
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      module = node.argument.literal;
    }
    if (module && ts.isStringLiteralLike(module) && module.text.startsWith(".")) {
      const specifier = module.text;
      const target = posix.normalize(posix.join(posix.dirname(file), specifier.replace(/\?.*$/, "")));
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      imports.push({ target, line, specifier, typeOnly, typeExpression });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

/**
 * The repository files `entry` (one file or several) reaches through relative imports, followed
 * transitively through every code file `follow` accepts, and each import of a file it does not
 * accept. A file that `source` cannot read is not followed: a listed file its row has not written
 * yet is simply not reached. `ignoreTypeOnly` can omit specific declaration-level type edges from
 * this walk, and type expressions when it accepts them (`expression` is true for those).
 */
export function importClosure(
  entry: string | readonly string[],
  source: (path: string) => string | undefined,
  follow: (path: string) => boolean = () => true,
  ignoreTypeOnly?: (from: string, to: string, expression: boolean) => boolean,
): { reached: string[]; offenders: string[] } {
  const entries = typeof entry === "string" ? [entry] : entry;
  const reached = new Set(entries);
  const offenders: string[] = [];
  for (const queue = [...entries]; queue.length;) {
    const file = queue.shift()!;
    const text = /\.(?:ts|tsx|mjs|js)$/.test(file) ? source(file) : undefined;
    if (text === undefined) continue;
    for (const { target, line, specifier, typeOnly, typeExpression } of relativeImports(file, text)) {
      if ((typeOnly || typeExpression) && ignoreTypeOnly?.(file, target, typeExpression)) continue;
      if (!follow(target)) offenders.push(`${file}:${line}: ${specifier} (${target})`);
      else if (!reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }
  return { reached: [...reached], offenders };
}
