// What the ratchet records in ratchets/ measure, read one way for the conventions test, which holds each value at or
// below its record, and for tighten.ts, which lowers each record to the value measured.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { CATALOG_ENTRIES } from "../../packages/protocol/agent-catalog-entries.ts";
import { scanImports } from "../layer-scan.ts";
import * as ts from "typescript/ast";
import { HOME, SOURCE_EXTENSIONS, folders, isTestCode, lineOf, read, repo, resolveSource, roleOf, stripComments, under } from "../source-scan.ts";
import { parseSourceFile } from "../ts-api.ts";

const { web, host, shared, hc, relay, scripts } = HOME;

export const LONG_FILES = `${scripts}/ratchets/long-files.json`;
export const VIOLATIONS = `${scripts}/ratchets/layer-violations.json`;
export const AGENT_FOLDERS = `${scripts}/ratchets/agent-folders.json`;
export const CYCLES = `${scripts}/ratchets/import-cycles.json`;
export const SUPPRESSIONS = `${scripts}/ratchets/suppressions.json`;
export const LINT_CORRECTNESS = `${scripts}/ratchets/lint-correctness.json`;
/** The lint script's command: oxlint, run through the ceiling records of ratchets/lint.ts. */
export const LINT_COMMAND = `bun ${scripts}/ratchets/lint.ts`;
export const AGENTS = `${host}/agents`;

export type FileLimit = { limit: number; files: Record<string, number> };
export type LongFiles = FileLimit & { roles: string[] };
export type SizeRecord = LongFiles & { bytes: FileLimit };

// A declaration never runs on into the next `import`: one that no semicolon ends would otherwise take the import
// after it for its own `from`, and that import's specifier would go unread.
const SPECIFIER = /(?:^|[\s;])(?:import|export)\s(?:(?!\bimport\b)[^;])*?\sfrom\s*["']([^"']+)["']|(?:^|[\s;])import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;

export const specifiersIn = (code: string): { specifier: string; line: number }[] =>
  [...code.matchAll(SPECIFIER)].map((match) => {
    const specifier = match[1] ?? match[2] ?? match[3]!;
    return { specifier, line: lineOf(code, match.index + match[0].lastIndexOf(specifier)) };
  });

/**
 * The imports of `agents`' folders that reach into another agent's: an agent's folder (`agents/<name>/`) imports its own
 * folder and `agents/common/` only, `agents/common/` imports no agent's folder, and a table that names several agents (a
 * file directly in `agents/`) is for the layers above. Read as the repository resolves them (a `.js` spelling, a
 * folder's index), type-only imports, re-exports and `import()` included; test code is left out.
 */
export function agentFolderImports(sources: readonly string[], source: (file: string) => string, agents: string): { from: string; line: number; to: string }[] {
  const known = new Set(sources);
  /** The folder under `agents` that holds `file`, or null for a file directly in it. */
  const agentOf = (file: string): string | null => {
    const rest = file.slice(agents.length + 1);
    return rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : null;
  };
  return sources.filter((file) => file.startsWith(`${agents}/`) && agentOf(file) !== null && !isTestCode(file)).flatMap((file) =>
    specifiersIn(stripComments(source(file))).flatMap(({ specifier, line }) => {
      if (!specifier.startsWith(".")) return [];
      const to = resolveSource(posix.normalize(posix.join(posix.dirname(file), specifier.replace(/\?.*$/, ""))), known);
      if (to === undefined || !to.startsWith(`${agents}/`)) return [];
      const target = agentOf(to);
      return target === agentOf(file) || target === "common" ? [] : [{ from: file, line, to }];
    }));
}

/**
 * Each file's relative imports among `sources` that load the file they name, read by Bun's parser: `import type`,
 * an import of `type` names only and `import("./x.ts").T` load nothing, a dynamic import() does.
 */
export function valueImports(sources: readonly string[], source: (file: string) => string): Map<string, string[]> {
  const known = new Set(sources);
  const parsers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };
  return new Map(sources.map((file) => [file, parsers[file.endsWith(".tsx") ? "tsx" : "ts"].scanImports(source(file))
    .filter(({ path, kind }) => path.startsWith(".") && kind !== "require-resolve")
    .map(({ path }) => posix.normalize(posix.join(posix.dirname(file), path.replace(/\?.*$/, ""))))
    .map((target) => resolveSource(target, known))
    .filter((target): target is string => target !== undefined)]));
}

/** The groups of two files or more that reach each other through `graph` (its strongly connected components), each sorted. */
export function importCycles(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const cycles: string[][] = [];
  const visit = (file: string): void => {
    order.set(file, order.size);
    low.set(file, order.get(file)!);
    stack.push(file);
    open.add(file);
    for (const next of graph.get(file) ?? []) {
      if (!order.has(next)) visit(next);
      if (open.has(next)) low.set(file, Math.min(low.get(file)!, low.get(next)!));
    }
    if (low.get(file) !== order.get(file)) return;
    const cycle = stack.splice(stack.indexOf(file)).sort();
    for (const member of cycle) open.delete(member);
    if (cycle.length > 1) cycles.push(cycle);
  };
  for (const file of graph.keys()) if (!order.has(file)) visit(file);
  return cycles;
}

/** How many entries of `list` each file makes. */
export const countByFile = (list: readonly { from: string }[]): Record<string, number> => {
  const byFile: Record<string, number> = {};
  for (const { from } of list) byFile[from] = (byFile[from] ?? 0) + 1;
  return byFile;
};

/** The tests the structure rules recognize, plus native test targets and tests in the other supported script extensions. */
export const isTestFile = (file: string): boolean => isTestCode(file)
  || /\.test\.[cm]?[jt]sx?$|\/(?:androidTest|test|Tests)\/|Tests?\.(?:java|swift)$/.test(file);

/** Test files are measured for reporting and move safety, but have no blocking size ceiling. */
export const sizeLimit = (at: FileLimit, file: string): number => isTestFile(file) ? Infinity : at.limit;

const extensions = SOURCE_EXTENSIONS.map((ext) => ext.slice(1)).join(",");
const nativeOutput = /\/(?:dist|build|DerivedData|Pods|bundled-shell|www|App\/public|assets\/public)\//;
const sourcesIn = (roles: readonly string[], pattern: string, root: string) =>
  under(roles.map((role) => HOME[role as keyof typeof HOME]), pattern, undefined, root)
    // Leave out build outputs and the native shells' copies of the web app and dependencies.
    .filter((file) => !nativeOutput.test(file) || roleOf(file) !== HOME.native);

/** Count physical lines and UTF-8 bytes, including tests. A final newline ends the last line. */
export function fileLengths(roles: readonly string[], root: string = repo) {
  const lengths = new Map<string, number>(), bytes = new Map<string, number>();
  for (const file of sourcesIn(roles, `**/*.{${extensions},swift,java}`, root)) {
    const text = readFileSync(join(root, file), "utf8");
    lengths.set(file, text.split("\n").length - (text.endsWith("\n") || text === "" ? 1 : 0));
    bytes.set(file, Buffer.byteLength(text));
  }
  return { lengths, bytes };
}

const names = new Set([...CATALOG_ENTRIES.map(({ id }) => id), "dsh", "prime"]);
const aliases = new Map([["dsh-tui", "dsh"], ["prime-agent", "prime"]]);
const equality = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);
const registry = new Set([`${AGENTS}/agent-driver.ts`, `${shared}/agent-catalog.ts`, `${shared}/agent-catalog-entries.ts`]);
export type AgentSite = { from: string; line: number; agent: string; key: string };

function unwrapped(value: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value)
    || ts.isNonNullExpression(value) || ts.isTypeAssertion(value)) value = value.expression;
  return value;
}

/** Follow a local const array to its declaration, stopping at a nearer binding of the same name. */
function localInitializer(id: ts.Identifier): ts.Expression | undefined {
  const binds = (name: ts.BindingName): boolean => ts.isIdentifier(name) ? name.text === id.text
    : name.elements.some((element) => !ts.isOmittedExpression(element) && element.name !== undefined && binds(element.name));
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLikeDeclaration(scope) && scope.parameters.some((param) => binds(param.name))) return;
    if (ts.isCatchClause(scope) && scope.variableDeclaration && binds(scope.variableDeclaration.name)) return;
    if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer
      && ts.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some((decl) => binds(decl.name))) return;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      const list = statement.declarationList;
      const binding = list.declarations.find((decl) => binds(decl.name));
      if (binding) return ts.isIdentifier(binding.name) && (list.flags & ts.NodeFlags.Const) !== 0 ? binding.initializer : undefined;
    }
  }
}

/** Each literal agent ID in a comparison, case label, array.includes or Set initializer outside that agent's own folder. */
export function agentNameSites(file: string, code: string): AgentSite[] {
  if (isTestFile(file) || registry.has(file) || !/(?:[!=]=|\b(?:case|includes|Set)\b)/.test(code)) return [];
  // A backslash after a possible ID prefix can spell a character of the name. Let the parser decode it.
  const escaped = /["'`][\w-]*\\(?![bfnrtv"'`\\])/.test(code);
  if (!escaped && ![...code.matchAll(/["'`]([\w-]+)(?=["'`])/g)].some((match) => names.has(match[1]!))) return [];
  const source = parseSourceFile(file, code);
  const found: AgentSite[] = [];
  const take = (expression: ts.Expression, comparison: ts.Node): void => {
    const value = unwrapped(expression);
    if (!ts.isStringLiteralLikeNode(value) || !names.has(value.text)) return;
    const agent = value.text;
    if (file.startsWith(`${AGENTS}/${aliases.get(agent) ?? agent}/`)) return;
    // Like suppressions, a move takes the entire physical span, including a multiline comparison's other operand.
    // Include the ID because moving between two agents' folders can change which literal on the same line is exempt.
    const start = code.lastIndexOf("\n", comparison.getStart(source) - 1) + 1;
    const end = code.indexOf("\n", comparison.getEnd());
    const key = agent + "\n" + code.slice(start, end < 0 ? code.length : end).replace(/^\s+/, "");
    found.push({ from: file, line: source.getLineAndCharacterOfPosition(value.getStart(source)).line + 1, agent, key });
  };
  const seen = new Set<ts.Node>();
  const members = (expression: ts.Expression, comparison: ts.Node): void => {
    const receiver = unwrapped(expression);
    const initializer = ts.isIdentifier(receiver) ? localInitializer(receiver) : undefined;
    const array = initializer ? unwrapped(initializer) : receiver;
    if (!ts.isArrayLiteralExpression(array) || seen.has(array)) return;
    seen.add(array);
    for (const item of array.elements) take(item, initializer ?? comparison);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCaseClause(node)) take(node.expression, node.expression);
    if (ts.isBinaryExpression(node) && equality.has(node.operatorToken.kind)) {
      take(node.left, node);
      take(node.right, node);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "includes")
      members(node.expression.expression, node);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Set" && node.arguments?.[0])
      members(node.arguments[0], node);
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

export const agentNameKeys = (code: string, file: string): string[] => agentNameSites(file, code).map(({ key }) => key);

/** Sites in `now` that do not match an existing base site, allowing edits and splits to keep their agent check. */
export function newAgentSites(now: readonly AgentSite[], before: readonly AgentSite[], renames: ReadonlyMap<string, string>): AgentSite[] {
  const left = new Set(before);
  const home = (site: AgentSite): string => renames.get(site.from) ?? site.from;
  const unmatched = (sites: readonly AgentSite[], same: (now: AgentSite, was: AgentSite) => boolean): AgentSite[] => sites.filter((site) => {
    for (const was of left) if (same(site, was)) { left.delete(was); return false; }
    return true;
  });
  const here = unmatched(now, (now, was) => now.key === was.key && home(now) === was.from);
  const moved = unmatched(here, (now, was) => now.key === was.key);
  return unmatched(moved, (now, was) => now.agent === was.agent && home(now) === was.from);
}

const agentSource = (file: string): boolean => !isTestFile(file) && !file.startsWith(`${scripts}/`) && SOURCE_EXTENSIONS.some((ext) => file.endsWith(ext));

export const agentComparisons = (roles: readonly string[], root: string = repo): AgentSite[] =>
  sourcesIn(roles, `**/*.{${extensions}}`, root).filter(agentSource)
    .flatMap((file) => agentNameSites(file, readFileSync(join(root, file), "utf8")));

/** Agent comparisons as they existed at a commit, without checking out or mutating another worktree. */
export function agentComparisonsAt(base: string, roles: readonly string[], root: string = repo): AgentSite[] {
  const roots = roles.flatMap((role) => folders(HOME[role as keyof typeof HOME])).map((folder) => `${folder}/`);
  const listed = Bun.spawnSync(["git", "ls-tree", "-r", "--name-only", base], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-tree ${base} failed: ${listed.stderr.toString()}`);
  const files = listed.stdout.toString().split("\n").filter((file) => roots.some((folder) => file.startsWith(folder)) && agentSource(file));
  if (files.length === 0) return [];
  const batch = Bun.spawnSync(["git", "cat-file", "--batch"], {
    cwd: root,
    stdin: Buffer.from(files.map((file) => `${base}:${file}`).join("\n") + "\n"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (batch.exitCode !== 0) throw new Error(`git cat-file ${base} failed: ${batch.stderr.toString()}`);
  const bytes = batch.stdout;
  const decoder = new TextDecoder();
  const sites: AgentSite[] = [];
  let at = 0;
  for (const file of files) {
    const headerEnd = bytes.indexOf(10, at);
    if (headerEnd < 0) throw new Error(`git cat-file ${base} returned no header for ${file}`);
    const header = decoder.decode(bytes.slice(at, headerEnd)).split(" ");
    const size = Number(header[2]);
    at = headerEnd + 1;
    sites.push(...agentNameSites(file, decoder.decode(bytes.slice(at, at + size))));
    at += size + 1;
  }
  return sites;
}

/** The server's imports of a higher layer. */
export const layerEdges = () => scanImports().wrongWay;

/** The imports of one agent's folder into another's. */
export const agentFolderCrossings = () =>
  agentFolderImports(under([host], `**/*.{${extensions}}`), read, AGENTS);

/** The graph of value imports among the folders the cycle check reads. */
export const cycleGraph = () => valueImports(under([host, web, shared, hc, relay], "**/*.{ts,tsx}").filter((file) => !isTestCode(file)), read);

const MENTIONS = /oxlint-disable|eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore/i;
const DIRECTIVE = /^(oxlint-disable(?:-next-line|-line)?|eslint-disable(?:-next-line|-line)?|@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore(?:-all|-start)?)(?![\w-])/i;

/**
 * The comments in `code` that turn a lint or type check off: `oxlint-disable`, `eslint-disable` (each with its
 * `-next-line` and `-line` forms), `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` and `biome-ignore`, at the start of
 * a `//` comment or of a line of a block comment (after its `*`). Each comment counts once. Only real comments are read:
 * the file is parsed and every comment beside its tokens taken, so a directive inside a string, a template, a regular
 * expression or the text of another comment is no suppression. Each is given by the lines its comment opens and
 * ends on.
 */
export function suppressions(code: string, file: string): { line: number; end: number; kind: string }[] {
  // most files name no directive at all: only those that do are parsed
  if (!MENTIONS.test(code)) return [];
  // the kind follows the extension (.js, .jsx, .ts, .tsx and their m/c forms), as the compiler reads them
  const source = parseSourceFile(file, code);
  // JSX text is no trivia, though a raw scan from an element's end reads "//" in it as a comment
  const jsxText: [number, number][] = [];
  const seen = new Map<number, { line: number; end: number; kind: string }>();
  const take = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      if (seen.has(range.pos)) continue;
      if (jsxText.some(([from, to]) => range.pos < to && range.end > from)) continue;
      const text = code.slice(range.pos, range.end);
      // a line comment's third slash is allowed, as the compiler allows it for its directives
      const lines = range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? [text.slice(2).replace(/^\//, "")] : text.slice(2, -2).split("\n").map((line) => line.replace(/^\s*\*?/, ""));
      const kind = lines.map((line) => DIRECTIVE.exec(line.trimStart())?.[1]).find((found) => found !== undefined);
      if (kind) seen.set(range.pos, { line: lineOf(code, range.pos), end: lineOf(code, range.end), kind: kind.toLowerCase() });
    }
  };
  const collect = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push([node.pos, node.end]);
    node.forEachChild(collect);
  };
  collect(source);
  const visit = (node: ts.Node): void => {
    take(ts.getLeadingCommentRanges(code, node.pos));
    take(ts.getTrailingCommentRanges(code, node.end));
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return [...seen.values()].sort((a, b) => a.line - b.line);
}

/**
 * The move keys of `code`'s suppressions: each comment's whole physical span, every line it touches with the code and
 * indentation on them, so a block comment matches only when all of it does.
 */
export function suppressionKeys(code: string, file: string): string[] {
  const lines = code.split("\n");
  return suppressions(code, file).map(({ line, end }) => lines.slice(line - 1, end).join("\n"));
}

type SuppressionScope = { lintFolders: string[]; folders: string[]; reads: (file: string) => boolean };

/**
 * The flags and folders the lint script in `manifest` (package.json's text) gives oxlint. The script is
 * `bun scripts/ratchets/lint.ts <flags> <folders>`, or `oxlint <flags> <folders>` as it was before the ceiling records.
 */
export function lintArguments(manifest: string): string[] {
  const lint = (JSON.parse(manifest) as { scripts: Record<string, string> }).scripts["lint"]!.trim();
  const command = [LINT_COMMAND, "oxlint"].find((known) => lint === known || lint.startsWith(`${known} `));
  if (command === undefined) throw new Error(`the lint script is not \`${LINT_COMMAND} <flags> <folders>\`: ${lint}`);
  return lint.slice(command.length).split(/\s+/).filter(Boolean);
}

/**
 * Where the suppression count reads: every code file oxlint reads (the folders the lint script names) and every
 * role's folder from ratchets/roots.json (the typechecked relay, which lint skips), less the ignore patterns of
 * .oxlintrc.json, test code included. `text` gives those files' text, from a checkout or a commit; null when one is
 * missing. `reads` tells a path from the repository's root, there or since taken out. The lint script must stay
 * as lintArguments reads it: a word that is no folder stops the count rather than widening or narrowing it unseen.
 */
export function suppressionScopeOf(text: (file: string) => string | null): SuppressionScope | null {
  const [manifest, oxlintrc, roots] = [text("package.json"), text(".oxlintrc.json"), text(`${scripts}/ratchets/roots.json`)];
  if (manifest === null || oxlintrc === null || roots === null) return null;
  const lintFolders = lintFolderList(manifest);
  const folders = [...new Set([...lintFolders, ...Object.values(JSON.parse(roots) as Record<string, string | string[]>).flat()])];
  return { lintFolders, folders, reads: codeIn(folders, oxlintrc) };
}

/** The folders the lint script in `manifest` (package.json's text) names. */
export const lintFolderList = (manifest: string): string[] => lintArguments(manifest).filter((word) => !word.startsWith("-"));

/**
 * Whether a path from the repository's root is a code file in one of `folders` that oxlint reads: not under
 * node_modules, and matching none of the ignore patterns of `oxlintrc` (.oxlintrc.json's text).
 */
export function codeIn(folders: readonly string[], oxlintrc: string): (file: string) => boolean {
  const ignored = ((JSON.parse(oxlintrc) as { ignorePatterns?: string[] }).ignorePatterns ?? []).map((pattern) => new Bun.Glob(pattern));
  const code = new Bun.Glob(`**/*.{${extensions}}`);
  return (file) => folders.some((folder) => file.startsWith(`${folder}/`)) && code.match(file)
    && !file.split("/").includes("node_modules") && !ignored.some((glob) => glob.match(file));
}

/** The suppression count's scope in the checkout at `root`, whose lint script must name folders that are there. */
export function suppressionScope(root: string = repo): SuppressionScope {
  const scope = suppressionScopeOf((file) => readFileSync(join(root, file), "utf8"))!;
  for (const folder of scope.lintFolders)
    if (!existsSync(join(root, folder)) || !statSync(join(root, folder)).isDirectory()) throw new Error(`the lint script names ${folder}, which is no folder: give suppressionFiles its roots another way`);
  return scope;
}

/** The files the suppression count reads in the checkout at `root`, as suppressionScope gives them. */
export function suppressionFiles(root: string = repo): string[] {
  const { folders, reads } = suppressionScope(root);
  const all = new Set(folders.flatMap((folder) => [...new Bun.Glob(`${folder}/**/*.{${extensions}}`).scanSync({ cwd: root })]));
  return [...all].filter(reads).sort();
}

/** Each code file's suppression comments in the checkout at `root`, a file with none left out. */
export function suppressionCounts(root: string = repo): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of suppressionFiles(root)) {
    const found = suppressions(readFileSync(join(root, file), "utf8"), file).length;
    if (found > 0) counts[file] = found;
  }
  return counts;
}
