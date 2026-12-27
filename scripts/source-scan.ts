import { existsSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";
import * as ts from "typescript/ast";
import roots from "./ratchets/roots.json";
import { parseDiagnostics, parseSourceFile } from "./ts-api.ts";

export const repo = join(import.meta.dir, "..");

export const read = (file: string): string => readFileSync(join(repo, file), "utf8");

const glob = (pattern: string, root: string): string[] =>
  [...new Bun.Glob(pattern).scanSync({ cwd: root })].map((file) => file.replaceAll(sep, "/")).filter((file) => !file.split("/").includes("node_modules"));

/** The repository's files matching `pattern`. A pattern that matches none throws: a check over no files passes without checking anything. */
export function files(pattern: string): string[] {
  const found = glob(pattern, repo).sort();
  if (found.length === 0) throw new Error(`No file matches ${pattern}: a check over it would pass without checking anything. Fix the pattern (Bun.Glob braces take no "/": write one pattern per folder), or drop the check if its files are gone.`);
  return found;
}

/** Each role's folders, keyed by its home: the first folder of its value in ratchets/roots.json, a folder or a list. */
export type Roles = ReadonlyMap<string, readonly string[]>;

/** The roles of `table`, as ratchets/roots.json writes them; a role that names no folder, or a folder of two roles, throws. */
export function rolesOf(table: Readonly<Record<string, string | readonly string[]>>): Roles {
  const lists = Object.entries(table).map(([role, value]) => {
    const list = [value].flat();
    if (list.length === 0 || list.some((folder) => typeof folder !== "string" || folder === "")) throw new Error(`${role} in ratchets/roots.json names no folder: give it a folder, or a list of them.`);
    return list;
  });
  const all = lists.flat();
  const twice = all.filter((folder, at) => all.indexOf(folder) !== at);
  if (twice.length) throw new Error(`ratchets/roots.json gives ${twice.join(", ")} to two roles: a folder belongs to one role.`);
  return new Map(lists.map((list) => [list[0]!, list]));
}

/**
 * The top-level folders by role. A role's first folder is its home: the checks name the role, and a file of it, by
 * that folder, and read every folder of the role. A folder may not be there yet, as a package before the move that
 * makes it: `under` passes over it.
 */
const ROLES = rolesOf(roots);

/** Each role's home, by its name in ratchets/roots.json. */
export const HOME = Object.fromEntries(Object.entries(roots).map(([role, value]) => [role, [value].flat()[0]!])) as { readonly [Role in keyof typeof roots]: string };

/** Every folder of every role. */
export const FOLDERS: readonly string[] = [...ROLES.values()].flat();

/** The folders of the role whose home is `role`. */
export function folders(role: string, roles: Roles = ROLES): readonly string[] {
  const list = roles.get(role);
  if (list === undefined) throw new Error(`${role} is the home of no role in ratchets/roots.json: name a role by its first folder.`);
  return list;
}

/** The deepest of `among` that holds `path`, the path itself or a path in it. */
export const folderOf = (path: string, among: readonly string[] = FOLDERS): string | undefined =>
  among.filter((folder) => path === folder || path.startsWith(`${folder}/`)).sort((a, b) => b.length - a.length)[0];

/** The home of the role whose folder holds `path` (the deepest), or undefined when none does. */
export function roleOf(path: string, roles: Roles = ROLES): string | undefined {
  const folder = folderOf(path, [...roles.values()].flat());
  return [...roles].find(([, list]) => folder !== undefined && list.includes(folder))?.[0];
}

/** The folders of `role` as a message names them: `apps/web/src/`, or `{apps/host,server}/` for several. */
export const named = (role: string): string => {
  const list = folders(role);
  return list.length === 1 ? `${list[0]}/` : `{${list.join(",")}}/`;
};

/**
 * The files matching `pattern` under every folder of each of `roles` (each named by its home), sorted as one list. A
 * folder that is not there is passed over, so a role may name one before it exists; but the files of the folders that
 * are there must not be none, or the check over them would pass without checking anything.
 */
export function under(roles: readonly string[], pattern: string, table: Roles = ROLES, root: string = repo): string[] {
  const present = roles.flatMap((role) => folders(role, table)).filter((folder) => existsSync(join(root, folder)));
  const found = present.flatMap((folder) => glob(`${folder}/${pattern}`, root)).sort();
  if (found.length === 0) throw new Error(`No file matches ${pattern} in a folder of ${roles.join(", ")} that is there (${present.join(", ") || "none"}): a check over them would pass without checking anything.`);
  return found;
}

/**
 * The files of `roles` (each named by its home) matching `pattern`, each once and sorted: a file in a folder of another
 * role nested in theirs, as the integrations sit in the host, is that role's and left out unless it is named too.
 */
export const ofRoles = (roles: readonly string[], pattern: string, table: Roles = ROLES, root: string = repo): string[] =>
  [...new Set(under(roles, pattern, table, root))].filter((file) => roles.includes(roleOf(file, table) ?? ""));

/**
 * The one path among a role's folders that holds `path` (a file or a folder), wherever the role's folders sit: a file
 * named by the place it lives in, as packages/protocol/protocol.ts becomes packages/protocol/protocol.ts. None, or two, throws.
 */
export function within(role: string, path: string, table: Roles = ROLES, root: string = repo): string {
  const found = folders(role, table).map((folder) => `${folder}/${path}`).filter((candidate) => existsSync(join(root, candidate)));
  if (found.length !== 1) throw new Error(`${path} is in ${found.length === 0 ? "no folder" : `more than one folder (${found.join(", ")})`} of the role ${role}: keep it in exactly one.`);
  return found[0]!;
}

/** Test code, which the structure rules leave out: tests, fakes, fixtures, test helpers and the folders that hold them. */
export const isTestCode = (file: string): boolean => /\.test\.tsx?$|[./-](?:fake|fixture|test-helpers|test-support)\.tsx?$|\/(?:fixtures|testing)\//.test(file);

/** What a source file may end in: Bun loads each of them. */
export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;

/**
 * The file among `known` that a relative import of `target` (a repository path, normalized) loads, as Bun resolves it:
 * the path itself, then `./b.js`, `./b.mjs` or `./b` as `b.ts`, `b.tsx`, `b.mts`…, then `./dir` as its index file.
 */
export function resolveSource(target: string, known: ReadonlySet<string>): string | undefined {
  const bare = target.replace(/\.[cm]?jsx?$/, "");
  if (known.has(target)) return target;
  for (const ext of SOURCE_EXTENSIONS) if (known.has(bare + ext)) return bare + ext;
  for (const ext of SOURCE_EXTENSIONS) if (known.has(`${target}/index${ext}`)) return `${target}/index${ext}`;
  return undefined;
}

export function fail(offenders: string[], instruction: string): void {
  if (offenders.length) throw new Error(`${instruction}\n  ${offenders.join("\n  ")}`);
}

/** The keys of an allowance table whose entry no longer holds in the code: each is to be taken out of the table. */
export const staleEntries = <T>(table: Readonly<Record<string, T>>, holds: (key: string, entry: T) => boolean): string[] =>
  Object.entries(table).filter(([key, entry]) => !holds(key, entry)).map(([key]) => key);

/** The last token before `out`'s end allows a regular expression literal there, not division: an operator or keyword. */
const regexMayStart = (out: string): boolean => {
  let end = out.length;
  while (end > 0 && /\s/.test(out[end - 1]!)) end -= 1;
  if (end === 0) return true;
  const last = out[end - 1]!;
  if (/[\w$]/.test(last)) {
    let start = end;
    while (start > 0 && /[\w$]/.test(out[start - 1]!)) start -= 1;
    // a keyword written as a property (`x.return / 2`) is a value; `of` is left out, as it names a variable as often
    return out[start - 1] !== "." && /^(?:return|typeof|case|do|else|in|new|delete|void|throw|yield|await)$/.test(out.slice(start, end));
  }
  // `x++ / 2` divides; `<` is left out, as `</` closes a TSX tag; and so is `}`: it ends an object, a JSX attribute or a
  // template's `${…}` (which this reader does not track) as often as a block
  if ((last === "+" || last === "-") && out[end - 2] === last) return false;
  return "(,=:[!&|?{;+-*%>~^".includes(last);
};

/** The end of the regular expression literal opening at `start`, flags included, or -1 when none closes on its line. */
function regexEnd(text: string, start: number): number {
  let inClass = false;
  for (let j = start + 1; j < text.length; j++) {
    const ch = text[j]!;
    if (ch === "\n") return -1;
    if (ch === "\\") j += 1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      let end = j + 1;
      while (end < text.length && /[a-z]/.test(text[end]!)) end += 1;
      return end;
    }
  }
  return -1;
}

/**
 * A regular expression literal is told from division by the token before it, so a quote or backtick in one opens no
 * string that would blank the code after it; `strings` blanks a regex's body as it does a string's.
 */
export function stripComments(text: string, { strings = false } = {}): string {
  let out = "";
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "/" && next !== "/" && next !== "*" && regexMayStart(out)) {
      const end = regexEnd(text, i);
      if (end > 0) {
        const close = text.lastIndexOf("/", end - 1);
        out += strings ? "/" + text.slice(i + 1, close).replace(/[^\n]/g, " ") + text.slice(close, end) : text.slice(i, end);
        i = end;
        continue;
      }
    }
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
export function relativeImports(file: string, code: string | ts.SourceFile) {
  const source = typeof code === "string" ? parseSourceFile(file, code) : code;
  const diagnostic = parseDiagnostics(file, source.text, source)[0];
  if (diagnostic) throw new Error(`${file}:${diagnostic.line}: ${diagnostic.message}`);
  const imports: { target: string; line: number; specifier: string; start: number; end: number; typeOnly: boolean; typeExpression: boolean }[] = [];
  function visit(node: ts.Node): void {
    let module: ts.Node | undefined;
    let typeOnly = false;
    const typeExpression = ts.isImportTypeNode(node);
    if (ts.isImportDeclaration(node)) {
      module = node.moduleSpecifier;
      const clause = node.importClause;
      // Only declaration-level named and namespace type imports qualify for the exception.
      typeOnly = clause?.phaseModifier === ts.SyntaxKind.TypeKeyword && clause.name === undefined && clause.namedBindings !== undefined;
    } else if (ts.isExportDeclaration(node)) {
      module = node.moduleSpecifier;
      typeOnly = node.isTypeOnly;
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      module = node.arguments[0];
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      module = node.argument.literal;
    }
    if (module && ts.isStringLiteralLikeNode(module) && module.text.startsWith(".")) {
      const specifier = module.text;
      const target = posix.normalize(posix.join(posix.dirname(file), specifier.replace(/\?.*$/, "")));
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      imports.push({ target, line, specifier, start: module.getStart(source) + 1, end: module.getEnd() - 1, typeOnly, typeExpression });
    }
    node.forEachChild(visit);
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
  source: (path: string) => string | ts.SourceFile | undefined,
  follow: (path: string) => boolean = () => true,
  ignoreTypeOnly?: (from: string, to: string, expression: boolean) => boolean,
): { reached: string[]; offenders: string[] } {
  const entries = typeof entry === "string" ? [entry] : entry;
  const reached = new Set(entries);
  const offenders: string[] = [];
  for (const queue = [...entries]; queue.length;) {
    const file = queue.shift()!;
    const code = /\.(?:ts|tsx|mjs|js)$/.test(file) ? source(file) : undefined;
    if (code === undefined) continue;
    for (const { target, line, specifier, typeOnly, typeExpression } of relativeImports(file, code)) {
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
