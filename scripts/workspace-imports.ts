import { availableParallelism } from "node:os";
import { posix } from "node:path";
import * as ts from "typescript/ast";
import { read } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";

export interface WorkspaceImport { readonly file: string; readonly line: number; readonly target?: string }

// Conservative prefilter: allow unicode identifier escapes (e.g. `requ\u0069re(...)`) to reach AST parsing.
const MAY_IMPORT = /\b(?:import|export|require)\b|\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/;

/** Each workspace import, with no target for a name computed at run time. */
export function workspaceImports(file: string, source: ts.SourceFile, dirOf: ReadonlyMap<string, string>): WorkspaceImport[] {
  if (!MAY_IMPORT.test(source.text)) return [];
  const found: WorkspaceImport[] = [];
  const at = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const name = (node: ts.Node, specifier: string): void => {
    const pkg = /^(@ovis\/[^/]+)(\/.*)?$/.exec(specifier);
    if (specifier.startsWith(".")) found.push({ file, line: at(node), target: posix.normalize(posix.join(posix.dirname(file), specifier.replace(/\?.*$/, ""))) });
    else if (pkg) {
      const [, packageName = "", subpath = ""] = pkg;
      const dir = dirOf.get(packageName);
      if (dir !== undefined) found.push({ file, line: at(node), target: dir + subpath });
    }
  };
  const literal = (node: ts.Node | undefined): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && literal(node.moduleSpecifier)) name(node, node.moduleSpecifier.text);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && literal(node.argument.literal)) name(node, node.argument.literal.text);
    // `import x = require("…")` (and `import type x = …`): a declaration, not a require() call
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && literal(node.moduleReference.expression)) name(node, node.moduleReference.expression.text);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")
        || (ts.isPropertyAccessExpression(callee) && /^resolve(?:Sync)?$/.test(callee.name.text) && ts.isMetaProperty(callee.expression));
      const argument = node.arguments[0];
      if (loads && argument !== undefined) literal(argument) ? name(node, argument.text) : found.push({ file, line: at(node) });
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

export function scanWorkspaceBatch(files: readonly string[], dirOf: ReadonlyMap<string, string>): WorkspaceImport[] {
  return files.flatMap((file) => {
    const text = read(file);
    return MAY_IMPORT.test(text) ? workspaceImports(file, parseSourceFile(file, text), dirOf) : [];
  });
}

export async function scanWorkspaceFiles(
  code: readonly string[],
  dirOf: ReadonlyMap<string, string>,
  sharedSource: (file: string) => ts.SourceFile | undefined,
): Promise<WorkspaceImport[]> {
  // The main thread already has the parser loaded. Leave CPU capacity for other test files.
  const batches = Array.from({ length: Math.min(4, Math.ceil(availableParallelism() / 2)) }, (): string[] => []);
  const workers: Worker[] = [];
  const byFile = new Map<string, WorkspaceImport[]>();
  let next = 0;
  for (const file of new Set(code)) {
    const source = sharedSource(file);
    if (source) byFile.set(file, workspaceImports(file, source, dirOf));
    else batches[next++ % batches.length]?.push(file);
  }
  const local = batches.shift() ?? [];
  try {
    const pending = batches.filter((batch) => batch.length > 0).map(async (files) => {
      const worker = new Worker(new URL("./workspace-import-worker.ts", import.meta.url), { ref: false });
      workers.push(worker);
      return new Promise<WorkspaceImport[]>((resolve, reject) => {
        worker.addEventListener("message", (event: MessageEvent<WorkspaceImport[]>) => resolve(event.data), { once: true });
        worker.addEventListener("error", (event) => reject(event.error ?? new Error(event.message)), { once: true });
        worker.addEventListener("messageerror", () => reject(new Error("Could not receive workspace imports")), { once: true });
        // a worker that exits with no answer would otherwise leave this pending until the test times out
        worker.addEventListener("close", () => reject(new Error("A workspace import worker exited without an answer")), { once: true });
        worker.postMessage({ files, dirOf });
      });
    });
    const scanned = await Promise.all([...pending, Promise.resolve().then(() => scanWorkspaceBatch(local, dirOf))]);
    for (const item of scanned.flat()) {
      const imports = byFile.get(item.file);
      if (imports) imports.push(item);
      else byFile.set(item.file, [item]);
    }
    // Preserve diagnostic order, regardless of which worker finishes first.
    return code.flatMap((file) => byFile.get(file) ?? []);
  } finally {
    for (const worker of workers) worker.terminate();
  }
}
