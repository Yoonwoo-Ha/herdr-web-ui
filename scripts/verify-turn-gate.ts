/**
 * Targeted AST pin for `.claude/skills/verify-turn-gate`: hashes only the covered turn-gate
 * declarations in `apps/host/panes/pending-input.ts`, `apps/host/panes/turn-mark.ts`, `apps/host/agents/codex/codex-steering.ts`, `apps/host/panes/completion.ts`
 * and `apps/host/core/input.ts` plus the call sites and control-flow guards in
 * `apps/host/core/{pending,pending-dispatch,pending-frames,status,turn-looks,status-collector,status-raw-snapshot,server-core,session-manager,agent-controller}.ts` and `apps/host/herdr-host/collector.ts` that read or mutate the
 * turn gate, with comments stripped. Unrelated edits in those shared files leave the pin unchanged,
 * while an unverified turn-gate change fails `scripts/verify-turn-gate.test.ts` in `check fast`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recordVerified } from "./record-verified.ts";
import * as ts from "typescript/ast";
import * as factory from "typescript/ast/factory";
import { visitEachChild, type Visitor } from "typescript/ast/visitor";
import { repo } from "./source-scan.ts";
import { parseSourceFile, printNode } from "./ts-api.ts";

export const TURN_GATE_PINS_PATH = ".claude/skills/verify-turn-gate/pins.json";

const PENDING_INPUT_MEMBERS = new Set([
  "resend", "expireResends", "holdQueued", "finish", "enqueue", "next", "claim", "committing",
  "typedAtOnce", "settle", "confirmRecorded", "discard", "mark", "current", "status", "baseline",
  "observe", "read", "waiting", "forget", "apply", "hold", "holdItem", "rehold", "holdPane",
  "move", "replaced", "close", "expire", "blocksQueue", "awaitTurn", "turnOver", "finished",
  "heard", "toldNow", "wanted", "awaitSent", "sending", "sent", "look", "reread", "unanswered", "evidence",
]);

const PENDING_INPUT_VARS = new Set(["PENDING_START_TIMEOUT_MS", "LOOK_TIMEOUT_MS"]);

const CODEX_STEERING_DECLS = new Set([
  "codexSteeringPending", "agySteeringPending", "SEND_NOW", "interruptCodexSteering",
]);

const COMPLETION_MEMBERS = new Set([
  "observe", "replayed", "resync", "current", "readSnapshot", "readRoster", "supersede", "present", "project", "forget", "drop", "record", "settle", "newSession", "moved",
]);

const CALLER_FILES = [
  "apps/host/core/pending.ts",
  "apps/host/core/pending-dispatch.ts",
  "apps/host/core/pending-frames.ts",
  "apps/host/core/status.ts",
  "apps/host/core/turn-looks.ts",
  "apps/host/core/status-collector.ts",
  "apps/host/core/status-raw-snapshot.ts",
  "apps/host/core/server-core.ts",
  "apps/host/core/session-manager.ts",
  "apps/host/core/agent-controller.ts",
  "apps/host/herdr-host/collector.ts",
] as const;

const GATE_CALL_PATTERN = /\bpending\.(?:status|observe|baseline|mark|current|waiting|next|claim|committing|typedAtOnce|settle|confirmRecorded|discard|enqueue|hold|holdQueued|holdItem|rehold|holdPane|move|forget|expire|resend|close|awaitTurn|turnOver|heard|wanted|sending|sent|look|reread|unanswered)\b|\b(?:committing|behindCodexTurn|createPendingTextDispatch|createPendingFrames|interruptCodexSteering|pendingContext|holdPending|holdPendingPane|movePendingPane|drainPending|deliverySnapshot|clientSnapshot|reconcileCodexDeliveries|steerMark|enterMark)\b|\bhandlers\.onBaseline\b|\bonBaseline\b|\bdeps\.snapshot\b|\bgate\.(?:status|baseline|drain)\b|\bstatusCollectorArgs\b|\bcreateTurnLooks\b|\bturnLooks\.heard\b/;

const sha256 = (text: string): string => new Bun.CryptoHasher("sha256").update(text).digest("hex");

function parseSource(file: string, code: string): ts.SourceFile {
  return parseSourceFile(file, code, ts.ScriptKind.TS);
}

function elideBlockBodies<T extends ts.Node>(root: T): string {
  const visit: Visitor = (node) => {
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)) && node.body && ts.isBlock(node.body)) {
      const emptyBlock = factory.createBlock([]);
      if (ts.isArrowFunction(node)) {
        return factory.updateArrowFunction(node, node.modifiers, node.typeParameters, node.parameters, node.type, node.equalsGreaterThanToken, emptyBlock);
      }
      if (ts.isFunctionExpression(node)) {
        return factory.updateFunctionExpression(node, node.modifiers, node.asteriskToken, node.name, node.typeParameters, node.parameters, node.type, emptyBlock);
      }
      if (ts.isMethodDeclaration(node)) {
        return factory.updateMethodDeclaration(node, node.modifiers, node.asteriskToken, node.name, node.postfixToken, node.typeParameters, node.parameters, node.type, emptyBlock);
      }
    }
    return visitEachChild(node, visit);
  };
  return printNode(visitEachChild(root, visit)).replace(/\s+/g, " ").trim();
}

function containsNode(ancestor: ts.Node, target: ts.Node): boolean {
  return target.pos >= ancestor.pos && target.end <= ancestor.end;
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function isLogicalOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken
    || kind === ts.SyntaxKind.BarBarToken
    || kind === ts.SyntaxKind.QuestionQuestionToken;
}

/** The factories that hand a split-out part of createPendingDelivery its functions: what each returns is pinned whole,
 * so a wrapper returned in place of the part, passing other arguments, trips the pin, as does a write to it before. */
const PIN_FACTORY_RETURNS: ReadonlySet<string> = new Set(["createPendingTextDispatch", "createPendingFrames"]);

/** What `node` returns, when it is a return statement of one of those factories' own bodies (not of a function inside). */
function factoryReturn(node: ts.Node): ts.Expression | undefined {
  if (!ts.isReturnStatement(node) || !node.expression) return undefined;
  let up: ts.Node | undefined = node.parent;
  while (up && !ts.isFunctionLike(up)) up = up.parent;
  return up && ts.isFunctionDeclaration(up) && up.name && PIN_FACTORY_RETURNS.has(up.name.text) ? node.expression : undefined;
}

/** Whether `node` writes to what one of those factories returns by name (`pendingFrames.submit = …`, `delete
 * pendingFrames.submit`, `Object.assign(pendingFrames, …)`), anywhere inside the factory: the return alone would not
 * show a handler replaced before it. */
function factoryWrite(node: ts.Node): boolean {
  let factory: ts.Node | undefined = node.parent;
  while (factory && !(ts.isFunctionDeclaration(factory) && factory.name && PIN_FACTORY_RETURNS.has(factory.name.text))) factory = factory.parent;
  const returned = factory && ts.isFunctionDeclaration(factory) ? factory.body?.statements.find(ts.isReturnStatement)?.expression : undefined;
  if (!returned || !ts.isIdentifier(returned)) return false;
  const rootIs = (expression: ts.Expression): boolean => {
    while (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression) || ts.isParenthesizedExpression(expression)) expression = expression.expression;
    return ts.isIdentifier(expression) && expression.text === returned.text;
  };
  if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) return !ts.isIdentifier(node.left) && rootIs(node.left);
  if (ts.isDeleteExpression(node)) return rootIs(node.expression);
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)
    && node.expression.expression.text === "Object" && node.arguments[0] !== undefined && rootIs(node.arguments[0]);
}

function controlContextPath(node: ts.Node, sf: ts.SourceFile): string {
  const parts: string[] = [];
  for (let cur: ts.Node | undefined = node.parent; cur && !ts.isSourceFile(cur); cur = cur.parent) {
    if ((ts.isFunctionDeclaration(cur) || ts.isMethodDeclaration(cur)) && cur.name && ts.isIdentifier(cur.name)) {
      parts.unshift(`fn:${cur.name.text}`);
    } else if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) {
      parts.unshift(`var:${cur.name.text}`);
    } else if (ts.isPropertyAssignment(cur) && (ts.isIdentifier(cur.name) || ts.isStringLiteral(cur.name))) {
      parts.unshift(`prop:${cur.name.text}`);
    } else if ((ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) && ts.isCallExpression(cur.parent) && cur.parent.arguments.includes(cur)) {
      // which callback of a call holds the node: a commit in target.send's checkPane is not one in its writing
      parts.unshift(`arg${cur.parent.arguments.indexOf(cur)}(${printNode(cur.parent.expression)})`);
    } else if (ts.isIfStatement(cur)) {
      if (containsNode(cur.thenStatement, node)) parts.unshift(`if(${elideBlockBodies(cur.expression)})`);
      else if (cur.elseStatement && containsNode(cur.elseStatement, node)) parts.unshift(`else(${elideBlockBodies(cur.expression)})`);
    } else if (ts.isConditionalExpression(cur)) {
      if (containsNode(cur.whenTrue, node)) parts.unshift(`?(${elideBlockBodies(cur.condition)})`);
      else if (containsNode(cur.whenFalse, node)) parts.unshift(`:(${elideBlockBodies(cur.condition)})`);
    } else if (ts.isBinaryExpression(cur) && isLogicalOperator(cur.operatorToken.kind) && containsNode(cur.right, node)) {
      parts.unshift(`${cur.operatorToken.getText(sf)}(${elideBlockBodies(cur.left)})`);
    } else if (ts.isForOfStatement(cur) && containsNode(cur.statement, node)) {
      parts.unshift(`forOf(${elideBlockBodies(cur.initializer)} of ${elideBlockBodies(cur.expression)})`);
    } else if (ts.isForInStatement(cur) && containsNode(cur.statement, node)) {
      parts.unshift(`forIn(${elideBlockBodies(cur.initializer)} in ${elideBlockBodies(cur.expression)})`);
    } else if ((ts.isWhileStatement(cur) || ts.isDoStatement(cur)) && containsNode(cur.statement, node)) {
      parts.unshift(`while(${elideBlockBodies(cur.expression)})`);
    } else if (ts.isCaseClause(cur) && !containsNode(cur.expression, node)) {
      parts.unshift(`case(${elideBlockBodies(cur.expression)})`);
    } else if (ts.isCatchClause(cur)) {
      parts.unshift("catch");
    }
  }
  return parts.join(" > ") || "<top>";
}

export function extractPendingInputGateSlice(code: string): string {
  const sf = parseSource("apps/host/panes/pending-input.ts", code);
  const chunks: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === "TurnGate") {
      chunks.push(`interface:TurnGate\n${printNode(stmt)}`);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && PENDING_INPUT_VARS.has(decl.name.text)) {
          chunks.push(`var:${decl.name.text}\n${printNode(decl)}`);
        }
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name?.text === "PendingInputs") {
      for (const member of stmt.members) {
        const memberName = ts.getNameOfDeclaration(member);
        const name = memberName && ts.isIdentifier(memberName) ? memberName.text : null;
        if (name && PENDING_INPUT_MEMBERS.has(name)) {
          chunks.push(`PendingInputs.${name}\n${printNode(member)}`);
        }
      }
    }
  }
  return chunks.join("\n---\n");
}

export function extractCodexSteeringSlice(code: string): string {
  const sf = parseSource("apps/host/agents/codex/codex-steering.ts", code);
  const chunks: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && CODEX_STEERING_DECLS.has(stmt.name.text)) {
      chunks.push(`fn:${stmt.name.text}\n${printNode(stmt)}`);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && CODEX_STEERING_DECLS.has(decl.name.text)) {
          chunks.push(`var:${decl.name.text}\n${printNode(decl)}`);
        }
      }
    }
  }
  return chunks.join("\n---\n");
}

/** The two shared predicates that qualify evidence in the queue and completion tracker. */
export function extractAgentStatusSlice(code: string): string {
  const source = parseSource("packages/protocol/agent-status.ts", code);
  return source.statements.flatMap(node => ts.isFunctionDeclaration(node) && node.name
    && (node.name.text === "isAgentAtRest" || node.name.text === "isAgentBusy") ? [printNode(node)] : []).join("\n---\n");
}

export function extractCompletionSlice(code: string): string {
  const sf = parseSource("apps/host/panes/completion.ts", code);
  const chunks: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isClassDeclaration(stmt) && stmt.name?.text === "CompletionTracker") {
      for (const member of stmt.members) {
        const memberName = ts.getNameOfDeclaration(member);
        const name = memberName && ts.isIdentifier(memberName) ? memberName.text : null;
        if (name && COMPLETION_MEMBERS.has(name)) {
          chunks.push(`CompletionTracker.${name}\n${printNode(member)}`);
        }
      }
    }
  }
  return chunks.join("\n---\n");
}

export function extractInputSerializeSlice(code: string): string {
  const sf = parseSource("apps/host/core/input.ts", code);
  const chunks: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "serialize") {
      chunks.push(`fn:serialize\n${printNode(node)}`);
      return;
    }
    node.forEachChild(visit);
  }
  visit(sf);
  return chunks.join("\n---\n");
}

/** Properties that hand the gate a function: the baseline handler, and the snapshot a send's gate reads (AgentController.delivery) */
const GATE_PROPERTIES = new Set(["onBaseline", "clientSnapshot", "deliverySnapshot"]);

/** Pinned whole: who reads herdr again for the turn a wait is for, where the one await stands and what the answer is taken as */
const GATE_FUNCTIONS = new Set(["readTurnAgain", "queueReading", "turnMark"]);

export function extractCallerGateSlice(file: string, code: string): string {
  const sf = parseSource(file, code);
  const hits: string[] = [];
  function visit(node: ts.Node): void {
    if (factoryWrite(node)) hits.push(`${controlContextPath(node, sf)} => write:${printNode(node)}`);
    const returned = factoryReturn(node);
    if (returned) hits.push(`${controlContextPath(node, sf)} => return:${printNode(returned)}`);
    if (ts.isCallExpression(node)) {
      const callee = printNode(node.expression);
      if (GATE_CALL_PATTERN.test(callee) || callee === "readRawSnapshot" || callee === "hub.completions.readRoster") {
        hits.push(`${controlContextPath(node, sf)} => call:${elideBlockBodies(node)}`);
      }
    } else if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const left = printNode(node.left);
      const right = ts.isCallExpression(node.right) ? "" : elideBlockBodies(node.right);
      if (GATE_CALL_PATTERN.test(left) || (right && GATE_CALL_PATTERN.test(right))) {
        hits.push(`${controlContextPath(node, sf)} => assign:${elideBlockBodies(node)}`);
      }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && GATE_CALL_PATTERN.test(node.name.text) && node.initializer && !ts.isCallExpression(node.initializer)) {
      hits.push(`${controlContextPath(node, sf)} => decl:${node.name.text} = ${elideBlockBodies(node.initializer)}`);
    } else if (ts.isFunctionDeclaration(node) && node.name && GATE_FUNCTIONS.has(node.name.text)) {
      hits.push(`${controlContextPath(node, sf)} => fn:${printNode(node)}`);
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && GATE_PROPERTIES.has(node.name.text)) {
      hits.push(`${controlContextPath(node, sf)} => prop:${elideBlockBodies(node)}`);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "gate" && node.initializer) {
      // the hub's gate the collector's handlers call through (status.ts), whole: an await or async added inside it would
      // split a baseline from the drain after it while every call stayed where it was
      hits.push(`${controlContextPath(node, sf)} => gate:${printNode(node.initializer)}`);
    }
    node.forEachChild(visit);
  }
  visit(sf);
  return hits.join("\n");
}

export function computeTurnGatePins(readText: (relPath: string) => string = (relPath) => readFileSync(join(repo, relPath), "utf8")): Record<string, string> {
  const pins: Record<string, string> = {
    "packages/protocol/agent-status.ts#evidence": sha256(extractAgentStatusSlice(readText("packages/protocol/agent-status.ts"))),
    "apps/host/panes/pending-input.ts#TurnGate": sha256(extractPendingInputGateSlice(readText("apps/host/panes/pending-input.ts"))),
    "apps/host/panes/turn-mark.ts#turnMark": sha256(extractCallerGateSlice("apps/host/panes/turn-mark.ts", readText("apps/host/panes/turn-mark.ts"))),
    "apps/host/agents/codex/codex-steering.ts#SEND_NOW": sha256(extractCodexSteeringSlice(readText("apps/host/agents/codex/codex-steering.ts"))),
    "apps/host/panes/completion.ts#readSnapshot": sha256(extractCompletionSlice(readText("apps/host/panes/completion.ts"))),
    "apps/host/core/input.ts#serialize": sha256(extractInputSerializeSlice(readText("apps/host/core/input.ts"))),
  };
  for (const file of CALLER_FILES) {
    pins[`${file}#gate-calls`] = sha256(extractCallerGateSlice(file, readText(file)));
  }
  return pins;
}

export function diffTurnGatePins(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>,
): string[] {
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  return keys.filter((key) => expected[key] !== actual[key]).map((key) => `${key}: expected ${expected[key] ?? "absent"}, got ${actual[key] ?? "absent"}`);
}

if (import.meta.main) {
  const record = process.argv.includes("--record");
  const target = join(repo, TURN_GATE_PINS_PATH);
  if (record) {
    recordVerified(TURN_GATE_PINS_PATH, computeTurnGatePins);
    console.log(`recorded ${TURN_GATE_PINS_PATH}`);
    process.exit(0);
  }
  const actual = computeTurnGatePins();
  const expected = JSON.parse(readFileSync(target, "utf8")) as Record<string, string>;
  const diffs = diffTurnGatePins(expected, actual);
  if (diffs.length > 0) {
    console.error(`Turn-gate pins drifted (${TURN_GATE_PINS_PATH}):\n  ${diffs.join("\n  ")}`);
    process.exit(1);
  }
  console.log("turn-gate pins match");
}
