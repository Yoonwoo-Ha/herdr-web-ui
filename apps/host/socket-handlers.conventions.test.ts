import { describe, expect, it } from "bun:test";
import * as ts from "typescript/ast";
import { HOME, fail, isTestCode, ofRoles, read, stripComments } from "../../scripts/source-scan.ts";
import { parseSourceFile } from "../../scripts/ts-api.ts";

/**
 * Bun ends the whole process when a handler of a WebSocket it opened as a client throws or rejects (Bun 1.4.4: a
 * throw in `onmessage`, or in an async handler's promise, exits with code 1). On the host one bad frame from another
 * PC's Ovis, a relay or an agent's daemon would then stop this PC's Ovis for every device on it. So every
 * `onopen`/`onmessage`/`onclose`/`onerror` a host file sets on a socket it opens, and every `addEventListener` for
 * those events, is a `socketHandler(...)` call (apps/host/platform/socket-handler.ts), which turns a throw into the end
 * of that one connection. A file counts when it opens a WebSocket client: `new WebSocket(`, `authenticatedWebSocket(`
 * or Bun's header-taking constructor (`WebSocket as unknown as new`). Test code is left out (isTestCode).
 */
const { host } = HOME;
const EVENTS = new Set(["open", "message", "close", "error"]);
const OPENS_CLIENT = /\bnew\s+WebSocket\s*\(|\bauthenticatedWebSocket\s*\(|\bWebSocket\s+as\s+unknown\s+as\s+new\b/;

const isGuarded = (node: ts.Expression | undefined): boolean =>
  node !== undefined && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "socketHandler";

/** The handlers `code` sets on WebSocket clients without socketHandler, as `file:line: text`. */
function unguardedHandlers(file: string, code: string): string[] {
  if (!OPENS_CLIENT.test(stripComments(code))) return [];
  const source = parseSourceFile(file, code, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const offenders: string[] = [];
  const offend = (node: ts.Node): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    offenders.push(`${file}:${line + 1}: ${code.split("\n")[line]!.trim().slice(0, 160)}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)
      && node.left.name.text.startsWith("on") && EVENTS.has(node.left.name.text.slice(2))
      && node.right.kind !== ts.SyntaxKind.NullKeyword && !isGuarded(node.right)) offend(node);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "addEventListener") {
      const [event, listener] = node.arguments;
      if (event !== undefined && ts.isStringLiteralLikeNode(event) && EVENTS.has(event.text) && !isGuarded(listener)) offend(node);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return offenders;
}

describe("WebSocket clients the host opens", () => {
  it("set every handler through socketHandler, so a throw ends one connection and never this PC's Ovis", () => {
    const code = ofRoles([host], "**/*.{ts,mjs,js}").filter((file) => !isTestCode(file));
    expect(code.length).toBeGreaterThan(0);
    const offenders = code.flatMap((file) => unguardedHandlers(file, read(file)));
    fail(offenders, `wrap the handler in socketHandler(handler, failed) from ${host}/platform/socket-handler.ts, with a failed callback that ends this connection (for another PC: marks it lost)`);
  });

  it("finds an unguarded handler of each form, and leaves guarded ones, cleared ones and other files alone", () => {
    const opened = "const ws = new WebSocket(url);\n";
    expect(unguardedHandlers("a.ts", `${opened}ws.onmessage = (event) => use(event);\nws.onclose = end;\nws.addEventListener("error", () => {});\nws.addEventListener("message", (event) => use(event), { once: true });`)
      .map((offender) => offender.split(": ")[0])).toEqual(["a.ts:2", "a.ts:3", "a.ts:4", "a.ts:5"]);
    const header = "const ws = new (WebSocket as unknown as new (url: string, o: object) => WebSocket)(url, {});\nws.onopen = () => go();";
    expect(unguardedHandlers("b.ts", header)).toEqual(["b.ts:2: ws.onopen = () => go();"]);
    expect(unguardedHandlers("c.ts", "this.socket = authenticatedWebSocket(url, token);\nthis.socket.onerror = () => this.end();")).toHaveLength(1);
    expect(unguardedHandlers("d.ts", `${opened}ws.onmessage = socketHandler((event) => use(event), lost);\nws.addEventListener("close", socketHandler(() => end(), lost), { once: true });\nws.onmessage = null;\nws.addEventListener("ping", () => {});`)).toEqual([]);
    expect(unguardedHandlers("e.ts", "worker.addEventListener(\"message\", (event) => use(event));\nself.onmessage = (event) => use(event);")).toEqual([]);
    expect(unguardedHandlers("f.ts", "// new WebSocket(url) is opened elsewhere\nworker.onmessage = (event) => use(event);")).toEqual([]);
  });
});
