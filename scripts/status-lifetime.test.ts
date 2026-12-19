import { expect, it } from "bun:test";
import * as ts from "typescript/ast";
import { HerdrLifetime } from "../apps/host/herdr-host/herdr-lifetime.ts";
import { read } from "./source-scan.ts";
import { parseSourceFile } from "./ts-api.ts";

// Server-wide facilities, not pane stores. A new constructor or factory is not exempt
// by default, including a helper returning a Map under a type alias.
const serverFacilities = new Set(["createAlertWebhook", "preferences.subscribe", "hcMachine",
  "onChatSubmitted", "onServedStatus", "onPromptAnswering", "trackDesktopActivity",
  "startStatusCollector", "setInterval", "trackVerifiedOpenCodePanes"]);

function unowned(code: string): string[] {
  const source = parseSourceFile("status.ts", code);
  const hub = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "createStatusHub");
  if (!hub?.body) throw new Error("Missing status hub");
  const rejected: string[] = [];
  function inspect(node: ts.Node, name: string) {
    if (ts.isFunctionLike(node)) return; // per-call scratch, not hub state
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const factory = node.expression.getText(source);
      if (/^lifetime\.(?:map|set|store|register)$/.test(factory)) return;
      // SessionManager binds three read functions. Inspect their dependencies for hub-owned stores.
      if (factory === "sessions.snapshots" && ts.isCallExpression(node)) {
        node.arguments.forEach(argument => inspect(argument, name));
        return;
      }
      if (factory === "Finishes" && node.arguments?.[0]?.getText(source) === "lifetime") return;
      if (serverFacilities.has((ts.isNewExpression(node) ? "new " : "") + factory)) return;
      if (name === "stopCardTimer" && ts.isParenthesizedExpression(node.expression)) return;
      rejected.push(`${name}: ${factory}`);
      return;
    }
    node.forEachChild(child => inspect(child, name));
  }
  // Also inspect later assignments to a hub variable or a field of one, wherever they run (a lazily created store:
  // `cache = new Map()`, `cache ??= makeCache()`, `state.cache = makeCache()` in a callback). A name the hub's
  // `lifetime.onReplace` callback resets is registered, and a local of the same name is not the hub's.
  const names = new Set<string>();
  for (const stmt of [...source.statements, ...hub.body.statements]) if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      for (const name of bound(decl.name)) names.add(name);
      if (decl.initializer) inspect(decl.initializer, decl.name.getText(source));
    }
  }
  const reset = new Set<string>();
  function resets(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "lifetime.onReplace") {
      const mark = (inner: ts.Node): void => {
        const target = assigned(inner);
        if (target) reset.add(target.join("."));
        inner.forEachChild(mark);
      };
      node.arguments.forEach(mark);
    }
    node.forEachChild(resets);
  }
  resets(hub.body);
  function assignments(node: ts.Node, shadowed: ReadonlySet<string>) {
    if (node !== hub!.body) {
      const local = declared(node);
      if (local.length > 0) shadowed = new Set([...shadowed, ...local]);
    }
    // a reset covers what it assigns and the fields under it, never the rest of the object (`state.active = undefined`
    // leaves `state.cache` unregistered)
    const target = assigned(node);
    if (target && names.has(target[0]!) && !shadowed.has(target[0]!) && !target.some((_, end) => reset.has(target.slice(0, end + 1).join(".")))) {
      inspect((node as ts.BinaryExpression).right, target.join("."));
    }
    node.forEachChild(child => assignments(child, shadowed));
  }
  assignments(hub.body, new Set());
  return rejected;
}

const ASSIGNMENTS = new Set([ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken]);

/** The path an assignment writes, root variable first (`["cache"]` of `cache = …`, `["state", "cache"]` of
 * `state.cache ??= …`; a computed key is `[]`), if it writes a variable. */
function assigned(node: ts.Node): string[] | undefined {
  if (!ts.isBinaryExpression(node) || !ASSIGNMENTS.has(node.operatorToken.kind)) return undefined;
  const path: string[] = [];
  let left: ts.Expression = node.left;
  for (;;) {
    if (ts.isParenthesizedExpression(left)) left = left.expression;
    else if (ts.isPropertyAccessExpression(left)) { path.unshift(left.name.text); left = left.expression; }
    else if (ts.isElementAccessExpression(left)) { path.unshift("[]"); left = left.expression; }
    else break;
  }
  return ts.isIdentifier(left) ? [left.text, ...path] : undefined;
}

function bound(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap(element => ts.isOmittedExpression(element) || element.name === undefined ? [] : bound(element.name));
}

/** The names a function's parameters, a block or a loop header declare for the code inside it. */
function declared(node: ts.Node): string[] {
  const names = ts.isFunctionLikeDeclaration(node) ? node.parameters.flatMap(parameter => bound(parameter.name)) : [];
  const lists = ts.isBlock(node) ? node.statements.filter(ts.isVariableStatement).map(stmt => stmt.declarationList)
    : (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) && node.initializer && ts.isVariableDeclarationList(node.initializer) ? [node.initializer]
    : [];
  for (const list of lists) for (const decl of list.declarations) names.push(...bound(decl.name));
  if (ts.isCatchClause(node) && node.variableDeclaration) names.push(...bound(node.variableDeclaration.name));
  return names;
}

it("registers every persistent collection and tracker allocated by the status hub", () => {
  const source = read("apps/host/core/status.ts");
  expect(unowned(source)).toEqual([]);
  expect(unowned(source.replace("lifetime.map<string, AgentStatus>()", "new Map<string, AgentStatus>()"))).toContain("lettaTitled: Map");
});

it("catches a store the hub creates later, in a callback or a closure", () => {
  const hub = (body: string) => unowned(`function createStatusHub() {\n  let cache: Map<string, number> | undefined;\n  const state: { cache?: Map<string, number> } = {};\n${body}\n}`);
  const planted: [string, string][] = [
    ["const reads = sessions.snapshots({ cache: new Map() });", "reads: Map"],
    ["onChange(() => { cache = new Map(); });", "cache: Map"],
    ["onChange(() => { cache = makeCache(); });", "cache: makeCache"],
    ["const lookup = () => (cache ??= makeCache());", "cache: makeCache"],
    ["onChange(() => { cache ||= new Map(); });", "cache: Map"],
    ["onChange(() => { cache = ready ? makeCache() : undefined; });", "cache: makeCache"],
    ["onChange(() => { state.cache = makeCache(); });", "state.cache: makeCache"],
    ["const remember = (() => { const seen = new Map<string, number>(); return (id: string) => seen.get(id); })();", "remember: (() => { const seen = new Map<string, number>(); return (id: string) => seen.get(id); })"],
    ["function remembering() { const seen = new Map<string, number>(); return (id: string) => seen.get(id); }\n  const remember = remembering();", "remember: remembering"],
  ];
  for (const [body, found] of planted) expect(hub(body)).toEqual([found]);
  // registered, reset by the boundary, or a local that only shares the name
  expect(hub("onChange(() => { cache = lifetime.map(); });")).toEqual([]);
  expect(hub("onChange(() => { cache = makeCache(); });\n  lifetime.onReplace(() => { cache = undefined; });")).toEqual([]);
  expect(hub("onChange((cache: Map<string, number>) => { cache = new Map(); });\n  onChange(() => { let cache; cache = makeCache(); });")).toEqual([]);
});

it("exempts only the fields the replacement resets, not the rest of their object", () => {
  const hub = (body: string) => unowned(`function createStatusHub() {\n  const state: { active?: Map<string, number>; cache?: Map<string, number> } = {};\n${body}\n}`);
  expect(hub("onChange(() => { state.cache ??= makeCache(); });\n  lifetime.onReplace(() => { state.active = undefined; });"))
    .toEqual(["state.cache: makeCache"]);
  expect(hub("onChange(() => { state.cache ??= makeCache(); state.active = makeCache(); });\n  lifetime.onReplace(() => { state.active = undefined; state.cache = undefined; });"))
    .toEqual([]);
});

it("retires the actual store, its outstanding work and its timer exactly once per lifetime", () => {
  let identity = "a";
  const lifetime = new HerdrLifetime(() => identity);
  const retired: number[] = [];
  const timers = lifetime.set<number>(id => retired.push(id));
  const byPane = lifetime.map<string, number>();
  type Work = { value: number; finish(): void };
  let active: Work = lifetime.store(current => {
    const work = { value: 0, finish() { if (current()) work.value++; } };
    return work;
  }, next => { active = next; });
  timers.add(12); byPane.set("p", 1);
  const old = active;
  identity = "b";
  old.finish();
  expect(active).not.toBe(old);
  expect([old.value, active.value, byPane.size, timers.size, retired]).toEqual([0, 0, 0, 0, [12]]);
  active.finish();
  expect(active.value).toBe(1);
});
