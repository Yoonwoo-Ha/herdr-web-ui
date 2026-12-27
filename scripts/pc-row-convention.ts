import { resolve } from "node:path";
import * as ast from "typescript/ast";
import {
  type APIRequestGenerator,
  JsxEmit,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
  SymbolFlags,
  type Symbol as TsSymbol,
  type Type,
  type UnionType,
} from "typescript/sync";
import { HOME, repo, under, within } from "./source-scan.ts";
import { getTsApi } from "./ts-api.ts";

// The top-level folders by role (ratchets/roots.json), so a move of one changes roots.json and nothing here.
const { web, shared } = HOME;
const MACHINES = within(shared, "machines.ts");

// The connection line formats its own LineState; the reason formatter translates an already-built PcReach.
// Neither exception permits inspecting a PcStatus, even inside those files.
const READERS = new Map<string, string | null>([
  [within(web, "lib/relay/pcStatus.ts"), null],
  [`${web}/components/ConnectionLine.tsx`, `${web}/components/ConnectionLine.tsx`],
  [`${web}/lib/relay/pcReachability.ts`, `${web}/components/relayPcState.tsx`],
]);
const FIELDS = new Set(["kind", "reason", "previous"]);
const GATES = new Set(["pcReachability", "pcOpenability", "accountOpenablePcs", "accountOtherRows"]);
const ACCOUNT_ROW = within(web, "lib/account/myPcs.ts");
const ACCOUNT_READERS = new Set([ACCOUNT_ROW, within(web, "lib/relay/pcOpenability.ts")]);
// one glob per directory: Bun.Glob matches nothing for a brace set whose entries hold a "/"
export const pcSurfaces = (): string[] => ["components", "lib/relay", "lib/account"].flatMap((dir) => under([web], `${dir}/**/*.{ts,tsx}`))
  .filter((file) => !file.includes(".test.")).map((file) => file.replaceAll("\\", "/"));

type ReportCheck = { readonly kind: "report"; readonly file: string; readonly source: ast.SourceFile; readonly node: ast.Node };
type FieldCheck = {
  readonly kind: "field";
  readonly file: string;
  readonly source: ast.SourceFile;
  readonly component: boolean;
  readonly receiver: ast.Node;
  readonly name: string;
  readonly node: ast.Node;
};
type ElementCheck = {
  readonly kind: "element";
  readonly file: string;
  readonly source: ast.SourceFile;
  readonly component: boolean;
  readonly receiver: ast.Node;
  readonly key: ast.Expression;
  readonly node: ast.Node;
};
type TypeRefCheck = { readonly kind: "typeRef"; readonly file: string; readonly source: ast.SourceFile; readonly node: ast.Node };
type CallCheck = { readonly kind: "call"; readonly file: string; readonly source: ast.SourceFile; readonly node: ast.CallExpression };
type Check = ReportCheck | FieldCheck | ElementCheck | TypeRefCheck | CallCheck;
type ResolvedCheck = Exclude<Check, ElementCheck>;

function batchById<T extends { readonly id: number }, R>(
  api: ReturnType<typeof getTsApi>,
  items: Iterable<T>,
  request: (item: T) => APIRequestGenerator<R>,
): Map<number, R> {
  const unique = new Map<number, T>();
  for (const item of items) {
    if (!unique.has(item.id)) unique.set(item.id, item);
  }
  const list = [...unique.values()];
  const result = new Map<number, R>();
  if (list.length === 0) return result;
  const resolved = api.batch(...list.map(request));
  for (let i = 0; i < list.length; i++) result.set(list[i]!.id, resolved[i]!);
  return result;
}

/** Inspect the read, not how its result gets compared: this also covers switches, includes and destructuring. */
export function pcRowOffenders(surfaces: readonly string[] = pcSurfaces(), sourceRoot = repo): string[] {
  const api = getTsApi();
  const paths = surfaces.map((file) => resolve(sourceRoot, file));
  using program = api.createProgram(paths, {
    target: ScriptTarget.Latest,
    module: ModuleKind.ESNext,
    moduleResolution: ModuleResolutionKind.Bundler,
    jsx: JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  });
  const checker = program.getProject().checker;
  const canonical = (file: string): string => program.getCanonicalFileName(resolve(repo, file).replaceAll("\\", "/"));
  const machinesPath = canonical(MACHINES);
  const accountRowPath = canonical(ACCOUNT_ROW);
  const pcSessionPath = canonical(`${web}/lib/relay/pcSession.ts`);
  const readerPaths = new Map<string, string | null>(
    [...READERS].map(([path, allowed]) => [canonical(path), allowed]),
  );

  const sources = paths.length > 0 ? api.batch(...paths.map((file) => program.getSourceFile.gen(file))) : [];
  const pushField = (
    target: { push(item: ReportCheck | FieldCheck): unknown },
    file: string,
    source: ast.SourceFile,
    component: boolean,
    receiver: ast.Node,
    name: string,
    node: ast.Node,
  ): void => {
    // Includes a gate taken from a namespace or destructured under another name.
    if (component && GATES.has(name)) { target.push({ kind: "report", file, source, node }); return; }
    if (name === "accountOpen") {
      if (!ACCOUNT_READERS.has(file)) target.push({ kind: "field", file, source, component, receiver, name, node });
      return;
    }
    if (component && (name === "state" || FIELDS.has(name))) {
      target.push({ kind: "field", file, source, component, receiver, name, node });
    }
  };

  // Phase 1: Pure local AST walk over all surface files, recording checks in traversal order.
  const checks: Check[] = [];
  for (let i = 0; i < surfaces.length; i++) {
    const file = surfaces[i]!;
    const source = sources[i];
    if (!source) throw new Error(`Missing PC surface source: ${file}`);
    const component = file.startsWith(`${web}/components/`);
    const elementField = (receiver: ast.Node, key: ast.Expression, node: ast.Node): void => {
      if (ast.isStringLiteralLikeNode(key)) { pushField(checks, file, source, component, receiver, key.text, node); return; }
      checks.push({ kind: "element", file, source, component, receiver, key, node });
    };
    const visit = (node: ast.Node): void => {
      if (ast.isPropertyAccessExpression(node)) pushField(checks, file, source, component, node.expression, node.name.text, node);
      else if (ast.isElementAccessExpression(node)) elementField(node.expression, node.argumentExpression, node);
      else if (ast.isBindingElement(node) && ast.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (key !== undefined) {
          if (ast.isIdentifier(key) || ast.isStringLiteralLikeNode(key)) pushField(checks, file, source, component, node.parent, key.text, node);
          else if (ast.isComputedPropertyName(key)) elementField(node.parent, key.expression, node);
        }
      }
      if (component && file !== `${web}/components/relayPcState.tsx` && ast.isTypeReferenceNode(node)) {
        checks.push({ kind: "typeRef", file, source, node: node.typeName });
      }
      if (component && file !== `${web}/components/relayPcState.tsx` && ast.isImportTypeNode(node) && node.qualifier !== undefined) {
        checks.push({ kind: "typeRef", file, source, node: node.qualifier });
      }
      // A generic property getter can return the same MachineState without reading a property at the call site.
      if (component && ast.isCallExpression(node)) checks.push({ kind: "call", file, source, node });
      if (component && ast.isImportSpecifier(node) && !ast.isTypeOnlyImportDeclaration(node) && GATES.has((node.propertyName ?? node.name).text)) {
        checks.push({ kind: "report", file, source, node });
      }
      if (component && ast.isCallExpression(node) && ast.isIdentifier(node.expression) && GATES.has(node.expression.text)) {
        checks.push({ kind: "report", file, source, node: node.expression });
      }
      node.forEachChild(visit);
    };
    visit(source);
  }

  // Phase 2: Batched TypeChecker queries, deduplicated by Type.id and Symbol.id.
  const elementChecks = checks.filter((check): check is ElementCheck => check.kind === "element");
  const callChecks = checks.filter((check): check is CallCheck => check.kind === "call");
  const typeRefChecks = checks.filter((check): check is TypeRefCheck => check.kind === "typeRef");

  const elementKeyTypes = elementChecks.length > 0 ? checker.getTypeAtLocation(elementChecks.map((c) => c.key)) : [];
  const callTypes = callChecks.length > 0 ? checker.getTypeAtLocation(callChecks.map((c) => c.node)) : [];
  const typeRefSymbols = typeRefChecks.length > 0 ? checker.getSymbolAtLocation(typeRefChecks.map((c) => c.node)) : [];

  const keyUnionParts = batchById(api, elementKeyTypes.filter((type): type is UnionType => type.isUnionType()), (type) => type.getTypes.gen());
  const elementKeyByCheck = new Map(elementChecks.map((check, i) => [check, elementKeyTypes[i]!]));
  const expandedChecks: ResolvedCheck[] = [];
  for (const check of checks) {
    if (check.kind !== "element") {
      expandedChecks.push(check);
      continue;
    }
    const keyType = elementKeyByCheck.get(check)!;
    const parts = keyType.isUnionType() ? keyUnionParts.get(keyType.id)! : [keyType];
    for (const part of parts) {
      if (part.isStringLiteralType()) {
        pushField(expandedChecks, check.file, check.source, check.component, check.receiver, part.value, check.node);
      }
    }
  }

  const callAliasByTypeId = batchById(api, callTypes, (type) => type.getAliasSymbol.gen());
  const resolvedAliases = batchById(
    api,
    [...typeRefSymbols, ...callAliasByTypeId.values()].filter((sym): sym is TsSymbol => sym !== undefined && (sym.flags & SymbolFlags.Alias) !== 0),
    (sym) => checker.getAliasedSymbol.gen(sym),
  );
  const machineStateType = (symbol: TsSymbol | undefined): boolean => {
    if (symbol === undefined) return false;
    const target = (symbol.flags & SymbolFlags.Alias) !== 0 ? (resolvedAliases.get(symbol.id) ?? symbol) : symbol;
    return target.name === "MachineState" && target.declarations.some((decl) => String(decl.path) === machinesPath);
  };

  const fieldChecks = expandedChecks.filter((check): check is FieldCheck => check.kind === "field");
  const receiverTypes = fieldChecks.length > 0 ? checker.getTypeAtLocation(fieldChecks.map((c) => c.receiver)) : [];
  const nonNullableById = batchById(api, receiverTypes, (type) => type.getNonNullableType.gen());
  const receiverPartsById = batchById(
    api,
    [...nonNullableById.values()].filter((type): type is UnionType => type.isUnionType()),
    (type) => type.getTypes.gen(),
  );

  const receiverTypeByCheck = new Map(fieldChecks.map((check, i) => [check, receiverTypes[i]!]));
  const partsOf = (check: FieldCheck): readonly Type[] => {
    const nonNullable = nonNullableById.get(receiverTypeByCheck.get(check)!.id)!;
    return nonNullable.isUnionType() ? receiverPartsById.get(nonNullable.id)! : [nonNullable];
  };

  const propRequests = new Map<string, { readonly part: Type; readonly name: string }>();
  for (const check of fieldChecks) {
    for (const part of partsOf(check)) {
      const key = `${part.id}:${check.name}`;
      if (!propRequests.has(key)) propRequests.set(key, { part, name: check.name });
    }
  }
  const propKeys = [...propRequests.keys()];
  const propByKey = new Map<string, TsSymbol | undefined>();
  if (propKeys.length > 0) {
    const resolved = api.batch(...propKeys.map((key) => {
      const req = propRequests.get(key)!;
      return req.part.getProperty.gen(req.name);
    }));
    for (let i = 0; i < propKeys.length; i++) propByKey.set(propKeys[i]!, resolved[i]);
  }

  // Phase 3: Emit offenders in exact AST traversal order; resolve handles only for Machine.state.
  const typeRefSymbolByCheck = new Map(typeRefChecks.map((check, i) => [check, typeRefSymbols[i]]));
  const callTypeByCheck = new Map(callChecks.map((check, i) => [check, callTypes[i]!]));
  const isRetryKeyRead = (file: string, source: ast.SourceFile, node: ast.Node): boolean => {
    if (file !== `${web}/components/MachineStats.tsx` || !ast.isTemplateSpan(node.parent)) return false;
    const tpl: ast.Node | undefined = node.parent.parent;
    const conditional: ast.Node | undefined = tpl?.parent;
    const variable: ast.Node | undefined = conditional?.parent;
    return conditional !== undefined && ast.isConditionalExpression(conditional)
      && variable !== undefined && ast.isVariableDeclaration(variable)
      && variable.name.getText(source) === "retryKey";
  };

  const offenders: string[] = [];
  const report = (file: string, source: ast.SourceFile, node: ast.Node): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    offenders.push(`${file}:${line + 1}: ${node.getText(source)}`);
  };

  for (const check of expandedChecks) {
    if (check.kind === "report") {
      report(check.file, check.source, check.node);
    } else if (check.kind === "typeRef") {
      if (machineStateType(typeRefSymbolByCheck.get(check))) report(check.file, check.source, check.node);
    } else if (check.kind === "call") {
      if (machineStateType(callAliasByTypeId.get(callTypeByCheck.get(check)!.id))) report(check.file, check.source, check.node);
    } else {
      const forbidden = partsOf(check).some((part) => propByKey.get(`${part.id}:${check.name}`)?.declarations.some((decl) => {
        const path = String(decl.path);
        // Attempt.accountOpen is a key already chosen by the gate, not a directory admission flag.
        if (check.name === "accountOpen") return path === accountRowPath && !ACCOUNT_READERS.has(check.file);
        if (check.name === "state" && path === pcSessionPath) return true;
        if (check.name === "state" && path === machinesPath) {
          const resolved = decl.resolve();
          if (resolved !== undefined && ast.isInterfaceDeclaration(resolved.parent) && resolved.parent.name.text === "Machine") {
            // The stats retry key invalidates a fetch; it is never shown.
            return !isRetryKeyRead(check.file, check.source, check.node);
          }
        }
        return FIELDS.has(check.name) && readerPaths.has(path) && readerPaths.get(path) !== check.file;
      }));
      if (forbidden) report(check.file, check.source, check.node);
    }
  }
  return offenders;
}
