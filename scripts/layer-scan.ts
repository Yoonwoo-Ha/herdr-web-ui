import { existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { FILE_LAYER, FOLDERS, LAYERS, ONE_BY_ONE, PENDING, TOP_LEVEL, type Layer } from "../apps/host/layers.ts";
import { HOME, folderOf, folders, isTestCode, read, relativeImports, repo, resolveSource, under } from "./source-scan.ts";
import { parseDiagnostics, parseSourceFile } from "./ts-api.ts";

const { host, scripts } = HOME;
/** The server's folders: its home holds layers.ts, and each holds the layer folders and the entries at its top. */
const hostFolders = folders(host);

/** Every file of the server that Bun loads as code. */
const serverSources = (): string[] => under([host], "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");

/** A server file's path from the server's folder that holds it. */
const inServer = (file: string): string => {
  const folder = folderOf(file, hostFolders);
  return folder === undefined ? file : file.slice(folder.length + 1);
};

/** Whether a path from the server's folder names a file in any of them. */
const inAnyFolder = (path: string, exists: (file: string) => boolean): boolean => hostFolders.some((folder) => exists(`${folder}/${path}`));

/** The server's own code: a test, and what only tests load, may set up any layer. */
export const serverCode = (): string[] => serverSources().filter((file) => !isTestCode(file));

/** A table's own row for `key`: a folder or a file named `constructor` or `__proto__` is no row of every object. */
export const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined => Object.hasOwn(table, key) ? table[key] : undefined;

/** The layer of a folder under server/ ("" for the top level), or null when no row claims it. */
export function folderLayer(folder: string, folders: Record<string, Layer> = FOLDERS): Layer | null {
  // the top level's row is for the files at the top level alone, never a fallback for an unclaimed folder
  if (folder === "") return own(folders, "") ?? null;
  for (let at = folder; at !== "."; at = posix.dirname(at)) {
    const layer = own(folders, at);
    if (layer !== undefined) return layer;
  }
  return null;
}

/** The layer of a server file by its folder, or by the folder PENDING sends it to. */
export function layerOf(file: string): Layer | null {
  const path = inServer(file);
  return own(FILE_LAYER, path) ?? folderLayer(own(PENDING, path) ?? posix.dirname(path).replace(/^\.$/, ""));
}

export interface WrongWay { from: string; to: string; line: number; fromLayer: Layer; toLayer: Layer; typeOnly: boolean }
export interface TestImport { from: string; to: string; line: number }

const rank = (layer: Layer): number => LAYERS.indexOf(layer);

/**
 * Every import of the server's code that reaches a higher layer than its own, a type-only one too: it is knowledge of
 * that layer all the same. And every import of test code: a fake or a helper is no way around a layer.
 * `all` is every server source an import may load, test code included.
 */
export function scanImports(code: readonly string[] = serverCode(), source: (file: string) => string = read, all: readonly string[] = serverSources()): { wrongWay: WrongWay[]; testCode: TestImport[] } {
  const own = new Set(code);
  const known = new Set([...all, ...code]);
  const loads = (target: string): string => resolveSource(target, known) ?? target;
  const above = (from: Layer, to: string): Layer | null => {
    const toLayer = own.has(to) ? layerOf(to) : null;
    return toLayer !== null && rank(toLayer) > rank(from) ? toLayer : null;
  };
  const found = { wrongWay: [] as WrongWay[], testCode: [] as TestImport[] };
  // Skip files with neither import/export/require keywords nor unicode identifier escapes; everything else goes
  // straight through the TypeScript 7.1 AST parser in relativeImports so escaped specifiers and same-line literals
  // can never bypass the check.
  const mayImport = /\b(?:import|export|require)\b|\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/;
  for (const from of code) {
    const fromLayer = layerOf(from);
    const text = source(from);
    if (!mayImport.test(text)) continue;
    for (const { target, line, typeOnly, typeExpression } of relativeImports(from, text)) {
      const to = loads(target);
      const toLayer = fromLayer === null ? null : above(fromLayer, to);
      if (isTestCode(to)) found.testCode.push({ from, to, line });
      else if (fromLayer !== null && toLayer !== null) found.wrongWay.push({ from, to, line, fromLayer, toLayer, typeOnly: typeOnly || typeExpression });
    }
  }
  return found;
}

export const wrongWay = (...args: Parameters<typeof scanImports>): WrongWay[] => scanImports(...args).wrongWay;

export const say = (edge: WrongWay): string =>
  `${edge.from}:${edge.line} (${edge.fromLayer}) imports ${edge.to} (${edge.toLayer})${edge.typeOnly ? ", a type" : ""}`;

/** What to do about a wrong-way import, said once above the list. */
export const INSTEAD = `A server file imports its own layer or a lower one (${LAYERS.join(" < ")}; ${host}/layers.ts says what each is). For each line below, do one of these:
  - move the function, constant or type it needs down into the importing file's layer (or lower), and import it from there on both sides;
  - or let the higher layer hand it in: take it as a parameter or an option where the higher file calls or builds this one;
  - or, when the importing file really needs that layer, it is in the wrong folder: move it up by hand (git mv, then the imports that name it), and delete its PENDING row if it has one. \`bun ${scripts}/server-move.ts\` moves a file only to the folder its row names, which is the layer it is checked as already.
Never add to ${scripts}/ratchets/layer-violations.json, and never re-export through a third file.`;

/** Every file directly in a folder of the server that is there, of any kind, but a hidden one. */
const topFiles = (): string[] => hostFolders.filter((folder) => existsSync(join(repo, folder))).flatMap((folder) => readdirSync(join(repo, folder), { withFileTypes: true })
  .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && entry.name !== "package.json").map((entry) => `${folder}/${entry.name}`)).sort();

/** Files of the server no layer claims, a file at the top level that is no entry, and rows of the tables that name nothing. */
export function unplaced(code: readonly string[] = serverCode(), exists: (file: string) => boolean = (file) => existsSync(join(repo, file)), top: readonly string[] = topFiles()): string[] {
  const problems: string[] = [];
  const entries = new Set(TOP_LEVEL);
  for (const file of code) {
    if (layerOf(file) === null) problems.push(`${file}: no layer claims its folder. Add the folder to FOLDERS in ${host}/layers.ts with its layer, or move the file into a folder that has one.`);
  }
  // any file at all, test code too: only a test may sit beside the entries it tests
  for (const file of top) {
    const name = inServer(file);
    if (/\.test\.tsx?$/.test(name) || own(PENDING, name) !== undefined || entries.has(name)) continue;
    problems.push(`${file}: the top level of ${posix.dirname(file)}/ holds entries only (${TOP_LEVEL.join(", ")}), and tests. ${isTestCode(file) ? "Put this test code beside the code it serves" : `Put this file in the folder of its layer, the highest layer it imports from (${host}/layers.ts says what each is)`}.`);
  }
  for (const [path, folder] of Object.entries(PENDING)) {
    if (!inAnyFolder(path, exists)) problems.push(`${host}/layers.ts PENDING names ${path}, which is not there: delete the row (${scripts}/server-move.ts does when it moves a file).`);
    if (folderLayer(folder) === null) problems.push(`${host}/layers.ts PENDING sends ${path} to ${folder}/, a folder no layer claims.`);
  }
  for (const path of Object.keys(FILE_LAYER)) {
    if (!ONE_BY_ONE.some((folder) => path.startsWith(`${folder}/`))) problems.push(`${host}/layers.ts FILE_LAYER names ${path}: only files of ${ONE_BY_ONE.map((folder) => `${folder}/`).join(" and ")} are placed one by one. Move the file to its layer's folder instead.`);
    if (!inAnyFolder(path, exists)) problems.push(`${host}/layers.ts FILE_LAYER names ${path}, which is not there: delete the row.`);
  }
  const targets = Object.values(PENDING);
  for (const folder of Object.keys(FOLDERS)) {
    if (folder !== "" && !code.some((file) => inServer(file).startsWith(`${folder}/`)) && !targets.some((to) => to === folder || to.startsWith(`${folder}/`)))
      problems.push(`${host}/layers.ts FOLDERS names ${folder}/, which holds no code and is no PENDING target: delete the row.`);
  }
  for (const name of TOP_LEVEL) {
    if (!inAnyFolder(name, exists) && !Object.entries(PENDING).some(([path, to]) => to === "" && posix.basename(path) === name)) problems.push(`${host}/layers.ts TOP_LEVEL names ${name}, which is not at ${host}/'s top and is not on its way there: delete the row.`);
  }
  return problems;
}

export interface PendingRow { path: string; folder: string; start: number; end: number }

/**
 * The rows of PENDING in a text of apps/host/layers.ts as TypeScript reads the object, whatever its quotes, spacing or
 * comments, with where each sits; `unread` lists what in it is no `"file": "folder"` row, and what does not parse.
 */
export function pendingTable(text: string): { rows: PendingRow[]; unread: string[] } {
  const source = parseSourceFile(`${host}/layers.ts`, text);
  const lineAt = (at: number): number => source.getLineAndCharacterOfPosition(at).line + 1;
  const unread = parseDiagnostics(`${host}/layers.ts`, text, source)
    .map((diagnostic) => `line ${diagnostic.line}: ${diagnostic.message}`);
  const rows: PendingRow[] = [];
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== "PENDING" || declaration.initializer === undefined) continue;
      let value = declaration.initializer;
      while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression;
      if (!ts.isObjectLiteralExpression(value)) { unread.push(`line ${lineAt(value.getStart(source))}: PENDING is no object literal`); continue; }
      for (const row of value.properties) {
        if (ts.isPropertyAssignment(row) && (ts.isStringLiteral(row.name) || ts.isIdentifier(row.name)) && ts.isStringLiteralLikeNode(row.initializer))
          rows.push({ path: row.name.text, folder: row.initializer.text, start: row.getStart(source), end: row.getEnd() });
        else unread.push(`line ${lineAt(row.getStart(source))}: ${row.getText(source)}`);
      }
    }
  }
  return { rows, unread };
}
