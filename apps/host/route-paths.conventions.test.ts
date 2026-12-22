import { describe, expect, it } from "bun:test";
import * as ts from "typescript/ast";
import { HOME, fail, isTestCode, ofRoles, read } from "../../scripts/source-scan.ts";
import { parseSourceFile } from "../../scripts/ts-api.ts";
import { RETIRED } from "./routes/served-routes.test-helpers.ts";
import { ROUTES as TABLE } from "./services/access/route-table.ts";

/**
 * The table of the host's routes is held to the code, both ways: every path under /api/ that the host's code or the
 * protocol it shares writes out has a row, and every row is written in the code. A path is found where it is a
 * string, a template (a constant in it is read by its value) or, in the handlers that take a whole prefix and tell its
 * routes apart by the words after it (BY_WORD), one of those words. A regular expression over /api/ paths hides which
 * paths there are, so PATTERNS counts the ones there are now and no new one gets in.
 */
const { host, shared } = HOME;
const ROUTES = Object.keys(TABLE);

/** OpenCode's own server, asked by the host, has an /api/ of its own. */
const NOT_OURS = [`${host}/agents/opencode/opencode-service.ts`];
/** The one place a retired path (RETIRED) is written, once each: where it is refused. Written anywhere else, it needs a row. */
const REFUSES_RETIRED = `${host}/routes/request-admission.ts`;

/** What each handler of a whole prefix compares with the words after it. */
const BY_WORD: Readonly<Record<string, { under: string; subject: RegExp }>> = {
  [`${host}/routes/machine-api.ts`]: { under: "machines", subject: /^(?:parts\[\d\]!?|path|route\.path)$/ },
  [`${host}/routes/ask-routes.ts`]: { under: "asks", subject: /^action$/ },
  [`${host}/routes/native-task-routes.ts`]: { under: "native-tasks", subject: /^action$/ },
  [`${host}/routes/browser-routes.ts`]: { under: "browser-panels", subject: /^rest\[\d\]!?$/ },
  [`${host}/services/access/portal.ts`]: { under: "portal", subject: /^action$/ },
};

/** How many regular expressions over /api/ paths each file has. */
const PATTERNS: Readonly<Record<string, number>> = {
  [`${host}/routes/machine-routes.ts`]: 1,
  [`${host}/services/access/audit-log.ts`]: 1,
  [`${host}/services/files/file-view.ts`]: 1,
  [`${host}/services/machines/machine-profile.ts`]: 1,
  [`${host}/services/machines/runtime-move.ts`]: 1,
  [`${shared}/machines.ts`]: 1,
};

interface Found {
  /** paths after /api/, each with every place it is written; a parameter is `:` whatever its name */
  readonly routes: Map<string, string[]>;
  /** what paths are made from or told by: `pane/`, `` for /api/ itself */
  readonly prefixes: Map<string, string>;
  /** by `<prefix>/<word>`: a word is known under its own handler's prefix alone */
  readonly words: Map<string, { word: string; under: string; at: string }>;
  readonly patterns: Map<string, number>;
}
const shape = (route: string): string => route.replace(/(^|\/):[^/]+/g, "$1:");

/** The strings `const NAME = "…"` gives, by name; one name with two values is left out. */
function constantsOf(sources: ReadonlyMap<string, string>): Map<string, string> {
  const values = new Map<string, string | null>();
  for (const code of sources.values()) for (const [, name, value] of code.matchAll(/^\s*(?:export )?const ([A-Z][A-Z0-9_]*) = "([^"\n]*)"(?: as const)?;/gm)) {
    values.set(name!, values.has(name!) && values.get(name!) !== value ? null : value!);
  }
  return new Map([...values].filter((entry): entry is [string, string] => entry[1] !== null));
}

function scan(sources: ReadonlyMap<string, string>): Found {
  const found: Found = { routes: new Map(), prefixes: new Map(), words: new Map(), patterns: new Map() };
  const constants = constantsOf(sources);
  const apiNames = [...constants].filter(([, value]) => value.startsWith("/api/")).map(([name]) => name);
  const names = new RegExp(`/api/|\\\\/api\\\\/${apiNames.map((name) => `|\\b${name}\\b`).join("")}`);
  for (const [file, code] of sources) {
    const byWord = BY_WORD[file];
    if (!names.test(code) && byWord === undefined) continue;
    const source = parseSourceFile(file, code, ts.ScriptKind.TS);
    const at = (node: ts.Node): string => `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    const take = (text: string, whole: boolean, node: ts.Node): void => {
      const [path = ""] = text.split("?");
      // a sentence that names a route is no route
      if (!path.startsWith("/api/") || /[\s*]/.test(path)) return;
      const cut = whole || path !== text ? path : path.slice(0, path.lastIndexOf("/") + 1);
      const key = shape(cut.slice("/api/".length));
      if (!cut.endsWith("/")) found.routes.set(key, [...found.routes.get(key) ?? [], at(node)]);
      else if (!found.prefixes.has(key)) found.prefixes.set(key, at(node));
    };
    /** A string's text, a constant's, or null. */
    const textOf = (node: ts.Node): string | null =>
      ts.isStringLiteralLikeNode(node) ? node.text : ts.isIdentifier(node) ? constants.get(node.text) ?? null : null;
    const word = (node: ts.Node): void => {
      const text = textOf(node)?.replace(/^\//, "");
      if (!text || byWord === undefined) return;
      const key = `${byWord.under}/${text}`;
      if (!found.words.has(key)) found.words.set(key, { word: text, under: byWord.under, at: at(node) });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLikeNode(node)) take(node.text, true, node);
      if (ts.isTemplateExpression(node)) {
        let text: string = node.head.text;
        let whole = true;
        for (const span of node.templateSpans) {
          const value = textOf(span.expression);
          if (value === null) { whole = false; break; }
          text += value + span.literal.text;
        }
        take(text, whole, node);
      }
      if (ts.isRegularExpressionLiteral(node) && node.text.includes("\\/api\\/")) found.patterns.set(file, (found.patterns.get(file) ?? 0) + 1);
      if (byWord !== undefined) {
        const isSubject = (side: ts.Node): boolean => byWord.subject.test(side.getText(source));
        if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) {
          if (isSubject(node.left)) word(node.right);
          if (isSubject(node.right)) word(node.left);
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "includes"
          && ts.isArrayLiteralExpression(node.expression.expression) && node.arguments.some(isSubject)) node.expression.expression.elements.forEach(word);
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return found;
}

/** What of `found` has no row among `routes`, as `where: what`. */
function unknown(found: Found, routes: readonly string[]): string[] {
  const known = new Set(routes.map(shape));
  const refusal = (at: string): boolean => at.startsWith(`${REFUSES_RETIRED}:`);
  const unexplained = ([route, places]: [string, string[]]): string[] => {
    if (known.has(route)) return [];
    const elsewhere = places.filter((at) => !refusal(at));
    const retired = (RETIRED as readonly string[]).includes(route) && places.length - elsewhere.length <= 1;
    return (retired ? elsewhere : places).slice(0, 1).map((at) => `${at}: /api/${route}`);
  };
  return [
    ...[...found.routes].flatMap(unexplained),
    ...[...found.prefixes].filter(([prefix]) => ![...known].some((route) => route.startsWith(prefix))).map(([prefix, at]) => `${at}: /api/${prefix}…`),
    ...[...found.words.values()].filter(({ word, under }) => !known.has(word) && !routes.some((route) => route.startsWith(`${under}/`) && `${route}/`.includes(`/${word}/`)))
      .map(({ word, at }) => `${at}: ${word}`),
    ...[...found.patterns].filter(([file, count]) => count > (PATTERNS[file] ?? 0)).map(([file, count]) => `${file}: ${count} regular expressions over /api/ paths`),
  ];
}

const sources = (): Map<string, string> => new Map([...ofRoles([host], "**/*.ts"), ...ofRoles([shared], "**/*.ts").filter((file) => file.startsWith(`${shared}/`))]
  .filter((file) => !isTestCode(file) && !NOT_OURS.includes(file)).map((file) => [file, read(file)]));

let scanned: Found | undefined;
const ofTheHost = (): Found => scanned ??= scan(sources());

describe("the table of host routes", () => {
  it("has a row for every path the code writes, and none it does not", () => {
    const found = ofTheHost();
    fail(unknown(found, ROUTES), `these have no row in ${host}/services/access/route-table.ts: add one that says who may read it and whether another PC is asked`);
    // a route told by words is written nowhere whole: its last word is
    const written = (route: string): boolean => found.routes.has(shape(route)) || found.words.has(`${route.split("/")[0]}/${route.split("/").at(-1)}`);
    fail(ROUTES.filter((route) => !written(route)), "no code writes these routes: take their rows out");
    expect(Object.fromEntries(found.patterns)).toEqual(PATTERNS);
  }, 30_000);

  it("fails for a new route with no row, and for a row taken out", () => {
    const planted = `${host}/routes/planted.ts`;
    expect(unknown(scan(new Map([[planted, `export const here = (pathname: string) => pathname === "/api/planted";`]])), ROUTES)).toEqual([`${planted}:1: /api/planted`]);
    const found = ofTheHost();
    expect(ROUTES.filter((route) => unknown(found, ROUTES.filter((other) => other !== route)).length === 0)).toEqual([]);
  }, 30_000);

  it("wants a row for a retired path once it is written anywhere but where it is refused", () => {
    expect(ROUTES.filter((route) => (RETIRED as readonly string[]).includes(route))).toEqual([]);
    const refused = `if (["/api/account/approval", "/api/account/lock", "/api/account/unlock"].includes(pathname)) refuse();`;
    const served = `if (pathname === "/api/account/lock") lock();`;
    const made = (...files: [string, string][]): string[] => unknown(scan(new Map(files)), ROUTES);
    expect(made([REFUSES_RETIRED, refused])).toEqual([]);
    const handler = `${host}/account/routes.ts`;
    expect(made([REFUSES_RETIRED, refused], [handler, served])).toEqual([`${handler}:1: /api/account/lock`]);
    expect(made([handler, served], [REFUSES_RETIRED, refused])).toEqual([`${handler}:1: /api/account/lock`]);
    expect(made([REFUSES_RETIRED, `${refused}\n${served}`])).toEqual([`${REFUSES_RETIRED}:1: /api/account/lock`]);
    // the real source: each is written once, where it is refused
    for (const route of RETIRED) expect([route, ofTheHost().routes.get(route)?.map((at) => at.replace(/:\d+$/, ""))]).toEqual([route, [REFUSES_RETIRED]]);
  }, 30_000);

  it("finds a path in each form it is written, and none in a sentence or another file's address", () => {
    const made = (code: string, file = "a.ts"): string[] => unknown(scan(new Map([[file, code], ["b.ts", `export const PANE_PATH = "/api/pane";`]])), ["pane", "pane/read", "machines/setup"]).map((line) => line.replace(/^\S+: /, ""));
    expect(made(`if (pathname === "/api/pane/new") go();`)).toEqual(["/api/pane/new"]);
    expect(made("if (pathname === `/api/pane/new`) go();")).toEqual(["/api/pane/new"]);
    expect(made("if (pathname === `${PANE_PATH}/new`) go();")).toEqual(["/api/pane/new"]);
    expect(made(`const paths = { read: "/api/pane/read", next: "/api/pane/next" };`)).toEqual(["/api/pane/next"]);
    expect(made(`if (pathname.startsWith("/api/new/")) go();`)).toEqual(["/api/new/…"]);
    expect(made("get(`/api/new/${id}`);")).toEqual(["/api/new/…"]);
    expect(made(`const NEW = /^\\/api\\/new$/;`)).toEqual(["1 regular expressions over /api/ paths"]);
    expect(made(`if (parts[0] === "new" && parts.length === 1) go();\nif (parts[0] === "setup") go();`, `${host}/routes/machine-api.ts`)).toEqual(["new"]);
    expect(made(`if (["", "/start"].includes(action)) go();`, `${host}/routes/native-task-routes.ts`)).toEqual(["start"]);
    // a word of one handler is not known by another's route
    expect(made(`if (action === "setup") go();`, `${host}/routes/native-task-routes.ts`)).toEqual(["setup"]);
    expect(made(`fail("Use GET /api/new"); say("/api/new is gone"); get(\`\${url}/api/new\`); get("/api/pane/read?x=1"); // "/api/new"`)).toEqual([]);
  }, 30_000);
});
