import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "typescript/ast";
import { HOME, SOURCE_EXTENSIONS, fail, folders, importClosure, isTestCode, lineOf, ofRoles, read, relativeImports, repo, staleEntries, stripComments, under, within } from "../../scripts/source-scan.ts";
import { parseSourceFile } from "../../scripts/ts-api.ts";

// The top-level folders, by role (scripts/ratchets/roots.json), each named by its home: a move of a folder changes
// roots.json and nothing here. A file of a role with several folders is found with within().
const { host, hc, web, shared, scripts, site, telemetry, integrations, tui, native, relay, crates } = HOME;
/** herdr-core's socket transport, in whichever folder of hc holds it. */
const SOCKET_TRANSPORT = within(hc, "socket-transport.ts");
/** `path` in each folder of `role` that has it: the plugin's launcher stays in scripts/ for the installs that start it there. */
const everywhere = (role: string, path: string): string[] => folders(role).map((folder) => `${folder}/${path}`).filter((file) => existsSync(join(repo, file)));

/** The server's code: the host's own files (the integrations nested in it are a role of their own), hc's and the CLI's entry. */
const serverCode = (): string[] => [...ofRoles([host, hc], "**/*.{ts,mjs,js}"), within(scripts, "main.ts")].sort().filter((file) => !/\.test\.ts$|\.fake\.ts$/.test(file));

/** Every match of `pattern` in `text` with its comments removed. */
function matchesIn(file: string, text: string, pattern: RegExp): { file: string; at: string; index: number; code: string }[] {
  const code = stripComments(text);
  return [...code.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))].map((match) => {
    const line = lineOf(code, match.index);
    return { file, index: match.index, code, at: `${file}:${line}: ${code.split("\n")[line - 1]!.trim().slice(0, 160)}` };
  });
}

const matches = (fileList: string[], pattern: RegExp) => fileList.flatMap((file) => matchesIn(file, read(file), pattern));

/**
 * A rule that allows `pattern` only where `keeps` says: the uses of it in `files` (read through `source`) that it
 * rejects, and how many each file holds. The rules below run it on the code and on the files their plants make up.
 */
function scan(files: readonly string[], source: (file: string) => string, pattern: RegExp, keeps: (file: string, count: number) => boolean = () => false) {
  const found = files.flatMap((file) => matchesIn(file, source(file), pattern));
  const counts = new Map<string, number>();
  for (const use of found) counts.set(use.file, (counts.get(use.file) ?? 0) + 1);
  return { offenders: found.filter((use) => !keeps(use.file, counts.get(use.file)!)).map((use) => use.at), counts };
}

/** The files of `offenders` (each `file:line: text`), once each, in order. */
const filesOf = (offenders: readonly string[]): string[] => [...new Set(offenders.map((offender) => offender.slice(0, offender.indexOf(":"))))];

const SEND_NOTIFICATION = /\bsendNotification\b/;
const FAKE_IMPORT = /(?:from|import)\s*\(?\s*["'][^"']*account-service-fake(?:\.ts)?["']/;
const RAW_JSON = /\bResponse\.json\s*\(|new Response\s*\(\s*JSON\.stringify/;
const HERDR_RPC = /\bherdrRpc\b/;
const SUBSCRIBE = /\bsubscribeEvents\b/;
const RAW_SUBSCRIBE = /["']events\.subscribe["']/;
const FOCUS_SEND = /["']pane\.focus["']/;
const FOCUS_CALL = /\bpaneFocus\s*\(/;

describe("PTY sidecar boundary", () => {
  // node-pty panics Bun (oven-sh/bun#18546); terminals run on the Rust PTY host instead
  const LOAD = /\bfrom\s*["'](?:@lydell\/)?node-pty[^"']*["']|\bimport\s*\(?\s*["'](?:@lydell\/)?node-pty[^"']*["']|\b(?:require|createRequire\s*\([^()]*(?:\([^()]*\))?[^()]*\))\s*\(\s*["'](?:@lydell\/)?node-pty[^"']*["']/;

  // every folder that runs under Bun, by role, so a move of the host, the hc package or the plugin keeps them scanned
  const scanned = (): string[] => [...under([host, hc, web, shared, scripts, site, telemetry, tui], "**/*.{ts,tsx,mjs,cjs,js}"), `${posix.dirname(web)}/vite.config.ts`]
    .filter((file) => file !== `${host}/conventions.test.ts`);

  it("reads the PTY host's code and the plugin wherever they sit", () => {
    const code = scanned();
    expect([`${host}/pty/session.ts`, ...everywhere(scripts, "plugin-launch.ts")].filter((file) => !code.includes(file))).toEqual([]);
  });

  it("never loads node-pty", () => {
    const code = scanned();
    const loads = matches(code, LOAD);
    fail(loads.map((load) => load.at),
      `node-pty must never load inside Bun: it panics the runtime (oven-sh/bun#18546). PTY work goes through PtySession (${host}/pty/session.ts) on the Rust PTY host (${crates}/pty-sidecar).`);
  });

  it("knows an import from a mention", () => {
    expect(LOAD.test("import * as pty from \"@lydell/node-pty\";")).toBe(true);
    expect(LOAD.test("Bun.resolveSync(\"@lydell/node-pty\", import.meta.dir);")).toBe(false);
  });
});

describe("web push", () => {
  // web-push's sendNotification goes through node:https, which Bun does not carry the way it
  // needs; push.ts builds each request with generateRequestDetails and sends it with fetch.
  const sendsNotification = (files: readonly string[], source: (file: string) => string) =>
    scan(files, source, SEND_NOTIFICATION, (file) => file.endsWith(".test.ts")).offenders;

  it("never calls sendNotification", () => {
    fail(sendsNotification([...new Set(under([host, hc, web, shared, scripts, telemetry], "**/*.{ts,tsx,mjs,js}"))], read),
      `Web push requests are built with webpush.generateRequestDetails and sent with fetch (${host}/services/notify/push.ts); never call sendNotification.`);
  });

  it("refuses a sendNotification in shipped code, and lets a test name it", () => {
    expect(filesOf(sendsNotification([`${host}/push.ts`, `${host}/push.test.ts`], () => "await webpush.sendNotification(subscription, body);"))).toEqual([`${host}/push.ts`]);
  });
});

describe("usage", () => {
  // Claude, Codex, Cursor and Grok rotate refresh tokens: a refresh this server made would sign
  // the user's CLI out. An expired sign-in is reported as `expired` and left to the CLI (apps/host/services/usage/usage.ts).
  const GRANT = /\brefresh_token\b|\bgrant_type\b|\brefreshToken\b/;

  it("reads a sign-in and never refreshes it", () => {
    fail(matches(under([host], "services/usage/usage*.ts").filter((file) => !file.endsWith(".test.ts")), GRANT).map((match) => match.at),
      "Usage is read with the token the CLI already holds. Never send a refresh grant: the CLIs rotate refresh tokens, so ours signs the user's CLI out. Report `expired` and let the CLI refresh its own file.");
  });

  it("knows a refresh grant from the word refresh", () => {
    expect(GRANT.test("body: new URLSearchParams({ grant_type: \"refresh_token\", refresh_token: token })")).toBe(true);
    expect(GRANT.test("if (!refresh || this.pendingRefresh) return this.pending;")).toBe(false);
  });
});

describe("account service fake", () => {
  const fake = within(shared, "account-service-fake.ts");
  const importsFake = (files: readonly string[], source: (file: string) => string) =>
    scan(files, source, FAKE_IMPORT, (file) => /\.test\.tsx?$|\.test-helpers\.ts$/.test(file) || file === fake).offenders;

  it("is imported by tests and their helpers only", () => {
    const code = [...ofRoles([host, hc, web, shared, native], "**/*.{ts,tsx,mjs,js}"), within(scripts, "main.ts")].sort().filter((file) => !file.includes("/node_modules/"));
    fail(importsFake(code, read),
      `${fake} is test support: import it from a test or a *.test-helpers.ts file only.`);
  });

  it("refuses the fake in shipped code, statically or not, and lets a test helper import it", () => {
    const sources: Record<string, string> = {
      [`${host}/x.ts`]: "import { startFake } from \"../account/account-service-fake.ts\";\nconst later = await import(\"./account-service-fake\");",
      [`${host}/x.test-helpers.ts`]: "import { startFake } from \"../account/account-service-fake.ts\";",
    };
    expect(importsFake(Object.keys(sources), (file) => sources[file]!).map((offender) => offender.split(":").slice(0, 2).join(":"))).toEqual([`${host}/x.ts:1`, `${host}/x.ts:2`]);
  });
});

function braces(code: string, open: number): string {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === "\"" || ch === "'" || ch === "`") {
      for (i += 1; i < code.length && code[i] !== ch; i += code[i] === "\\" ? 2 : 1);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return code.slice(open, i + 1);
  }
  return code.slice(open);
}

describe("error bodies", () => {
  const rawJson = (files: readonly string[], source: (file: string) => string) =>
    scan(files, source, RAW_JSON, (file) => file === `${host}/platform/http.ts`).offenders;

  it(`builds JSON answers only through ${host}/platform/http.ts`, () => {
    fail(rawJson(serverCode(), read),
      `Answer JSON with jsonResponse, badRequest or conflictResponse from ${host}/platform/http.ts, or errorResponse from ${host}/herdr/worded-errors.ts, not Response.json or new Response(JSON.stringify(…)).`);
  });

  it("refuses a JSON answer built without the http helpers, outside platform/http.ts", () => {
    const code = "return Response.json({ ok: true });\nreturn new Response(JSON.stringify(body));";
    expect(rawJson([`${host}/platform/http.ts`, `${host}/routes/x.ts`], () => code)).toHaveLength(2);
    expect(filesOf(rawJson([`${host}/platform/http.ts`, `${host}/routes/x.ts`], () => code))).toEqual([`${host}/routes/x.ts`]);
  });

  const ANSWER = /\b(?:jsonResponse|reply|fail)\s*\(\s*\{/;
  const errorValue = (object: string): string | null => {
    for (let i = 1, depth = 0; i < object.length; i++) {
      const ch = object[i]!;
      if ("{[(".includes(ch)) depth += 1;
      else if ("}])".includes(ch)) depth -= 1;
      else if (depth === 0 && /^(?<![\w$.])error\s*:/.test(object.slice(i)) && !/[\w$.]/.test(object[i - 1]!)) {
        return object.slice(i).replace(/^error\s*:\s*/, "");
      }
    }
    return null;
  };
  const malformed = (code: string, at: number): boolean => {
    const blank = stripComments(code.slice(at), { strings: true });
    const object = braces(blank, blank.indexOf("{"));
    const value = errorValue(object);
    if (value === null) return false;
    if (!value.startsWith("{")) return true;
    const body = braces(value, 0);
    return !/\bcode\s*[:,}]/.test(body) || !/\bmessage\s*[:,}]/.test(body);
  };

  it("gives every error body both a code and a message", () => {
    const bodies = matches(serverCode(), ANSWER).filter((match) => errorValue(braces(stripComments(match.code.slice(match.index), { strings: true }), match.code.indexOf("{", match.index) - match.index)) !== null);
    expect(bodies.length).toBeGreaterThan(30);
    fail(bodies.filter((match) => malformed(match.code, match.index)).map((match) => match.at),
      `An error body is { error: { code, message } } with a snake_case code: use badRequest(code, message) or conflictResponse(code, message) from ${host}/platform/http.ts, errorResponse(error) (${host}/herdr/worded-errors.ts) for a thrown error, or jsonResponse({ error: { code, message } }, status) for another status.`);
  });

  it("reads an error body's shape", () => {
    expect(malformed("return jsonResponse({ error: \"nope\" }, 400);", 7)).toBe(true);
    expect(malformed("return reply({ error: { code: \"x\" } }, 400);", 7)).toBe(true);
    expect(malformed("return jsonResponse({ error: { code, message: a ? b : \"c\" } }, 503);", 7)).toBe(false);
    expect(malformed("return jsonResponse({ error: { message: \"invalid pairing code\" } }, 400);", 7)).toBe(true);
    expect(malformed("return jsonResponse({ ok: false, error: \"nope\" }, 400);", 7)).toBe(true);
    expect(malformed("return jsonResponse({ ok: true, data: { error: \"kept\" } });", 7)).toBe(false);
    expect(ANSWER.test("this.patch({ phase: \"error\", error: \"failed\" });")).toBe(false);
  });
});

function unixConnects(file: string, code: string): { file: string; at: string; bun: boolean }[] {
  const at = (index: number) => `${file}:${lineOf(code, index)}: ${code.split("\n")[lineOf(code, index) - 1]!.trim().slice(0, 160)}`;
  const argument = (open: number): string => {
    const rest = code.slice(open).trimStart();
    return rest.startsWith("{") ? braces(rest, 0) : /^[^,)]*/.exec(rest)![0].trim();
  };
  const found: { file: string; at: string; bun: boolean }[] = [];
  for (const match of code.matchAll(/\bBun\.connect\s*(?:<[^>]*>)?\s*\(/g)) {
    const arg = argument(match.index + match[0].length);
    if (!arg.startsWith("{") || /\bunix\s*:/.test(arg)) found.push({ file, at: at(match.index), bun: true });
  }
  const names: string[] = [];
  for (const match of code.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*["'](?:node:)?net["']/g)) {
    for (const item of match[1]!.matchAll(/\b(connect|createConnection)\b(?:\s+as\s+(\w+))?/g)) names.push(item[2] ?? item[1]!);
  }
  for (const match of code.matchAll(/\bimport\s+(?:\*\s*as\s+)?(\w+)\s*(?:,\s*\{[^}]*\}\s*)?from\s*["'](?:node:)?net["']|\b(?:const|let|var)\s+(\w+)\s*=\s*(?:require|await\s+import)\s*\(\s*["'](?:node:)?net["']\s*\)/g)) {
    const space = match[1] ?? match[2]!;
    names.push(`${space}.connect`, `${space}.createConnection`);
  }
  if (!names.length) return found;
  for (const match of code.matchAll(new RegExp(`(?<![\\w.])(?:${names.map((name) => name.replace(".", "\\.")).join("|")})\\s*\\(`, "g"))) {
    const arg = argument(match.index + match[0].length);
    if (arg.startsWith("{") ? /\bpath\s*:/.test(arg) : !/^\d|port/i.test(arg)) found.push({ file, at: at(match.index), bun: false });
  }
  return found;
}

describe("herdr-core's socket transport", () => {
  // The terminal screen reaches herdr-core through this file so that no core is ever started (hc
  // connect starts one when none runs). A PATH stand-in sees only a spawn by name; this rule also
  // sees one by absolute path, and every file the transport imports, however deep.
  const ENTRY = SOCKET_TRANSPORT;
  const RUNS_HC_OR_HERDR = new Set([`${host}/herdr-core/hc-connect.ts`, `${host}/herdr-core/discovery.ts`, `${host}/herdr/client.ts`]);
  /**
   * child_process, and any value import of "bun" (named, default, namespace, re-export or dynamic), spaces or none
   * around the braces and `from`: only `import type` passes
   */
  const PROCESS_START = /["'](?:node:)?child_process["']|(?<![\w$.])(?:import|export)(?![\w$])(?!\s*type(?:\s*[{*]|\s+(?!from[\s"'])[\w$]))[^;]*?(?<![\w$])from\s*["']bun["']|\b(?:import|require)\s*\(\s*["']bun["']\s*\)/g;
  /** the global Bun's members the closure uses; any other use of `Bun` (Bun.spawn, Bun.$, Bun["spawn"], `const B = Bun`) could start a process */
  const BUN_MEMBERS = ["connect", "Socket", "TOML"];
  const OTHER_BUN = new RegExp(`(?<![\\w$])Bun(?![\\w$])(?!\\s*\\.\\s*(?:${BUN_MEMBERS.join("|")})(?![\\w$]))`, "g");
  const repoSource = (path: string) => (existsSync(join(repo, path)) ? read(path) : undefined);

  /** Each import of a file that runs hc or herdr in `entry`'s import closure, and each process start there, as `file:line: text`. */
  function processStarts(entry: string, source: (path: string) => string | undefined): string[] {
    const { reached, offenders } = importClosure(entry, source, (path) => !RUNS_HC_OR_HERDR.has(path));
    const starts = reached.filter((file) => /\.(?:ts|tsx|mjs|js)$/.test(file)).flatMap((file) => {
      const code = stripComments(source(file) ?? "");
      // `Bun` inside a string counts too: a template literal's `${...}` is code
      const offsets = [...code.matchAll(PROCESS_START), ...code.matchAll(OTHER_BUN)].map((match) => match.index + match[0].search(/\S/));
      return [...new Set(offsets.map((at) => lineOf(code, at)))].sort((a, b) => a - b).map((line) => `${file}:${line}: ${code.split("\n")[line - 1]!.trim().slice(0, 160)}`);
    });
    return [...offenders, ...starts];
  }

  it("starts no process anywhere in its import closure", () => {
    expect(importClosure(ENTRY, repoSource).reached).toContain(within(hc, "connection.ts"));
    fail(processStarts(ENTRY, repoSource),
      `${ENTRY} must never start a core: nothing in its import closure may start a process (Bun.spawn, Bun.spawnSync, Bun.$, child_process, a value import of "bun", or Bun used as anything but Bun.connect, Bun.Socket or Bun.TOML) or import hc-connect.ts, discovery.ts or ${host}/herdr/client.ts, which run hc or herdr. Take the process start out of the file named, or import what the transport needs from a file that starts nothing.`);
  });

  it("finds a process start in a transitive import but not a socket connection", () => {
    // a file beside the entry, and one of shared, wherever their roles sit
    const connection = posix.join(posix.dirname(ENTRY), "connection.ts");
    const x = `${shared}/x.ts`;
    const graph: Record<string, string> = {
      [ENTRY]: "import { open } from \"./connection.ts\";",
      [connection]: `import "${posix.relative(posix.dirname(connection), x)}";\nBun.connect({ unix: path, socket });`,
      [x]: "Bun.spawn([\"hc\"]);",
    };
    expect(processStarts(ENTRY, (path) => graph[path])).toEqual([
      `${x}:1: Bun.spawn(["hc"]);`,
    ]);
  });
});

describe("herdr socket", () => {
  // herdr closes the socket after each answer, so every RPC opens its own connection in
  // apps/host/herdr/legacy/socket.ts (no pooling), and only apps/host/herdr-host/collector.ts holds a status
  // subscription: a second subscribe on an open one is ignored, so it reopens with the full set.
  const UNIX_CONNECT_ALLOWED: Record<string, string> = {
    [`${host}/herdr/legacy/socket.ts`]: "the one client of herdr's socket, behind client.ts's wrappers: one connection per call, plus subscribeEvents",
    [`${host}/account/recovery.ts`]: "ovis recover's own private recovery socket in this PC's state folder, not herdr's",
    [SOCKET_TRANSPORT]: "herdr-core's socket, not herdr's: a line that never starts a core, for a client that must not",
    [`${host}/agents/prime/prime.ts`]: "Prime Agent's daemon socket, not herdr's: one read-only `list` per connection, named by the kernel as the pane's TUI's peer",
  };
  const NET_CONNECT_ALLOWED: Record<string, string> = {
    [`${host}/ssh-askpass.ts`]: "the SSH askpass helper's own private socket, not herdr's",
    [`${host}/approvals/relay.ts`]: "an agent's approval hook reaching the approval hub's own socket or pipe, not herdr's",
    [`${host}/approvals/extension.ts`]: "the generated pi, omp and omo extension reaching the approval hub's own socket or pipe for live stream deltas, not herdr's",
    [`${host}/platform/presence.ts`]: "a liveness probe of herdr-core's presence (or a previous version's adapter) before startup: sends no request",
    [within(hc, "core-socket.ts")]: "a liveness probe of herdr-core's socket, not herdr's: connects and closes, sends nothing",
    [`${host}/services/machines/runtime-move-lock.ts`]: "the herdr-core move's own lock socket, not herdr's: asks which Ovis server holds it",
    [`${host}/agents/omo/omo-control.ts`]: "OmO's own terminal-control socket, the one the pane's OmO process listens on, not herdr's: one request per connection",
    [`${host}/pane-models/pi-model.ts`]: "Ovis's pi extension's own socket in the pane's pi process, not herdr's: one model change per connection, told to the ledger once connected",
  };

  it(`opens herdr's socket only in ${host}/herdr/legacy/socket.ts`, () => {
    const uses = serverCode().flatMap((file) => unixConnects(file, stripComments(read(file))));
    expect(uses.map((use) => use.file)).toContain(`${host}/herdr/legacy/socket.ts`);
    fail(uses.filter((use) => !(use.file in (use.bun ? UNIX_CONNECT_ALLOWED : NET_CONNECT_ALLOWED))).map((use) => use.at),
      `Call herdr through the typed wrappers in ${host}/herdr/client.ts: one connection per call, never a pooled or second client. A unix socket that is not herdr's gets an entry with its reason in UNIX_CONNECT_ALLOWED (Bun.connect) or NET_CONNECT_ALLOWED (node:net) in ${host}/conventions.test.ts. A TCP connection (\`{ host, port }\`) is not flagged.`);
  });

  // herdr-core's answers are served in this process (the host's herdr/wire.ts): nothing of herdr-core listens for
  // another process, on a unix socket, a pipe or a port. A presence a peer checks lives outside it (the host's
  // platform/presence.ts) and speaks nothing
  // read off the code's calls, never its strings or comments: a call of `createServer`, of `listen` on anything, or of
  // Bun's `serve`, written plainly, generic (`Bun.listen<State>(…)`), on a member (`net.createServer()`) or by a
  // computed name (`server["listen"](…)`)
  const LISTEN_NAMES = new Set(["listen", "createServer"]);
  // what a call names: `(0, net.createServer)()` and `(net.createServer)()` call what is last in the parentheses
  const callee = (expression: ts.Expression): ts.Expression => {
    if (ts.isParenthesizedExpression(expression)) return callee(expression.expression);
    if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.CommaToken) return callee(expression.right);
    return expression;
  };
  // the object a method is called on, by its last name: `Bun` in `Bun.serve` and in `globalThis.Bun.serve`
  const lastName = (expression: ts.Expression): string => {
    const inner = callee(expression);
    if (ts.isIdentifier(inner)) return inner.text;
    if (ts.isPropertyAccessExpression(inner)) return inner.name.text;
    if (ts.isElementAccessExpression(inner) && ts.isStringLiteralLikeNode(inner.argumentExpression)) return inner.argumentExpression.text;
    return "";
  };
  const calledName = (called: ts.Expression): { name: string; on: string | null } | null => {
    if (ts.isIdentifier(called)) return { name: called.text, on: null };
    if (ts.isPropertyAccessExpression(called)) return { name: called.name.text, on: lastName(called.expression) };
    if (ts.isElementAccessExpression(called) && ts.isStringLiteralLikeNode(called.argumentExpression)) return { name: called.argumentExpression.text, on: lastName(called.expression) };
    return null;
  };
  const listens = (file: string, code: string): string[] => {
    const source = parseSourceFile(file, code);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const called = calledName(callee(node.expression));
        if (called && (LISTEN_NAMES.has(called.name) || (called.name === "serve" && called.on === "Bun"))) {
          found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
      }
      node.forEachChild(visit);
    };
    visit(source);
    return found;
  };
  const sources = `{${SOURCE_EXTENSIONS.map((extension) => extension.slice(1)).join(",")}}`;
  const herdrCoreCode = (): string[] => [...ofRoles([host], `herdr-core/**/*.${sources}`), ...ofRoles([hc], `**/*.${sources}`)].filter((file) => !isTestCode(file));

  it("listens on nothing in herdr-core", () => {
    expect(herdrCoreCode()).toContain(`${host}/herdr-core/runtime.ts`);
    fail(herdrCoreCode().flatMap((file) => listens(file, read(file))),
      `herdr-core answers herdr's calls in this process (serveWire in ${host}/herdr/wire.ts): it listens on no socket, pipe or port. A peer that needs something to find at the address checks ${host}/platform/presence.ts, which speaks nothing.`);
  });

  it("knows a listen from a mention", () => {
    const found = (code: string) => listens("example.ts", code).length;
    expect(found("Bun.listen({ unix: path, socket })")).toBe(1);
    expect(found("Bun.serve({ unix: path, fetch })")).toBe(1);
    expect(found("globalThis.Bun.serve({ unix: path, fetch });\nglobalThis.Bun[\"serve\"]({ unix: path, fetch });")).toBe(2);
    expect(found("import net from \"node:net\";\n(0, net.createServer)();")).toBe(1);
    expect(found("import { createServer } from \"node:net\";\ncreateServer().listen(path);")).toBe(2);
    expect(found("const server = net[\"createServer\"]();\nserver['listen'](path);")).toBe(2);
    // the adapter's own listen, before this rule removed it
    expect(found("const server = Bun.listen<ConnectionState>({ unix: socketPath, socket: {} });")).toBe(1);
    expect(found("import net from \"node:net\";\nnet.createServer().listen(path);")).toBe(2);
    expect(found("// Bun.listen({ unix }) was the adapter\nconst listening = herdrMayListen(path);")).toBe(0);
    expect(found("const hint = \"Bun.listen({ unix: path })\";\nconst also = `server.listen(${path})`;")).toBe(0);
  });

  it("tells a unix socket from a TCP one", () => {
    const found = (code: string) => unixConnects("example.ts", code).length;
    expect(found("Bun.connect({ unix: path, socket })")).toBe(1);
    expect(found("Bun.connect({ hostname: \"127.0.0.1\", port, socket })")).toBe(0);
    expect(found("import net from \"node:net\";\nnet.createConnection({ path: socketPath });")).toBe(1);
    expect(found("import { connect as tcpConnect, createServer } from \"node:net\";\ntcpConnect({ host, port });\ntcpConnect(port, host);")).toBe(0);
  });

  const rpcOutsideHerdr = (files: readonly string[], source: (file: string) => string) =>
    scan(files, source, HERDR_RPC, (file) => file.startsWith(`${host}/herdr/`)).offenders;
  // packages/hc/core.fake.ts is the tests' stand-in for hc, answering the method as hc does
  // packages/hc/event-stream.ts opens that hc stream for the adapter (and the terminal screen)
  const HC_STREAM_TYPES = [`${host}/herdr-core/core-wire.ts`, ...["event-stream.ts", "hc-api.generated.ts", "connection.ts", "core.fake.ts"].map((name) => within(hc, name)), `${scripts}/hc-types.ts`, `${host}/herdr-core/pin-label.ts`, `${host}/herdr-core/machine-scope.ts`];
  // subscribeEvents, and its two ways to the runtime: herdr's socket, and a runtime served in this process
  const SENT_BY_SUBSCRIBE_EVENTS = [`${host}/herdr/client.ts`, `${host}/herdr/legacy/socket.ts`, `${host}/herdr/wire.ts`];
  /** Each status subscription in `serverFiles`, and each raw `events.subscribe` in `files`, outside the files that may hold one. */
  const statusSubscriptions = (serverFiles: readonly string[], files: readonly string[], source: (file: string) => string): string[] => [
    ...scan(serverFiles, source, SUBSCRIBE, (file) => file === `${host}/herdr/client.ts` || file === `${host}/herdr-host/collector.ts`).offenders,
    ...scan(files, source, RAW_SUBSCRIBE, (file) => file.endsWith(".test.ts") || SENT_BY_SUBSCRIBE_EVENTS.includes(file) || HC_STREAM_TYPES.includes(file)).offenders,
  ];

  it(`calls herdrRpc only inside ${host}/herdr/`, () => {
    fail(rpcOutsideHerdr(serverCode(), read),
      `Do not call herdrRpc outside ${host}/herdr/: add a typed wrapper in ${host}/herdr/client.ts (its method in HerdrMethods, ${host}/herdr/methods.ts) and call that; for pane status use the ${host}/herdr-host/collector.ts listeners.`);
  });

  it(`subscribes to status only in ${host}/herdr-host/collector.ts`, () => {
    fail(statusSubscriptions(serverCode(), ofRoles([host, hc, web, shared, scripts], "**/*.{ts,tsx,mjs,js}"), read),
      `${host}/herdr-host/collector.ts is the only status subscription (startStatusCollector), and \`events.subscribe\` is sent only by subscribeEvents in ${host}/herdr/client.ts: take pane status from the collector's callbacks (onStatus, onPaneEnded, onBaseline) in ${host}/index.ts instead of subscribing again.`);
  });

  it("refuses herdrRpc outside herdr/, and a status subscription outside its two files", () => {
    expect(filesOf(rpcOutsideHerdr([`${host}/herdr/client.ts`, `${host}/routes/x.ts`], () => "const panes = await herdrRpc(\"pane.list\", {});"))).toEqual([`${host}/routes/x.ts`]);
    const sources: Record<string, string> = {
      [`${host}/herdr-host/collector.ts`]: "subscribeEvents(socket, onEvent);",
      [`${host}/routes/x.ts`]: "subscribeEvents(socket, onEvent);",
      [`${host}/herdr/client.ts`]: "send({ method: \"events.subscribe\" });",
      [`${host}/routes/y.ts`]: "send({ method: \"events.subscribe\" });",
    };
    const files = Object.keys(sources);
    expect(filesOf(statusSubscriptions(files, files, (file) => sources[file]!))).toEqual([`${host}/routes/x.ts`, `${host}/routes/y.ts`]);
  });
});

describe("runtime gates", () => {
  const NAMED = /[!=]== ?"herdr-core"|\bcase "herdr-core"\s*:|\bcapabilities\(\)\.runtime\b|\bruntime\(\)\s*[!=]==/;

  const RUNTIME_NAMED: Record<string, string> = {
    [`${host}/services/machines/runtime-move.ts`]: "the move goes from herdr to herdr-core",
    [`${host}/services/machines/runtime-move-journal.ts`]: "the move goes from herdr to herdr-core: its journal settles by the runtime it came back to",
    [`${host}/services/machines/runtime-move-service.ts`]: "the move goes from herdr to herdr-core",
    [`${host}/services/machines/prepare-run.ts`]: "a remote PC's own Ovis is taken by the runtime its identity names",
    [`${host}/agents/claude/transcript-claude.ts`]: "the name of hc's program in an attach client's argv",
    [`${host}/core/agent-controller.ts`]: "herdr itself starts two agent kinds without a manifest",
    [`${host}/services/updates/herdr-update.ts`]: "`herdr update` updates herdr, no other runtime",
  };

  const runtimeNames = (files: readonly string[], source: (file: string) => string) => {
    const { offenders, counts } = scan(files, source, NAMED, (file) => file in RUNTIME_NAMED);
    return { offenders, stale: staleEntries(RUNTIME_NAMED, (file) => counts.has(file)) };
  };

  it("asks the runtime for an ability, never for its name", () => {
    // herdr-core is the runtime itself, wherever its files sit while they move: the host's folder or the hc package's
    const herdrCore = folders(host).map((folder) => `${folder}/herdr-core/`);
    const { offenders, stale } = runtimeNames([...serverCode(), ...under([shared], "**/*.ts")].filter((file) => (!file.startsWith(`${hc}/`) || file === `${hc}/agent-identity.ts`) && !herdrCore.some((folder) => file.startsWith(folder)) && file !== `${host}/runtime/capabilities.ts`), read);
    fail(offenders,
      `Do not branch on the runtime's name: read the ability the code needs from capabilities() (${host}/runtime/capabilities.ts), adding a field to RuntimeCapabilities and to each runtime's record when none fits.`);
    fail(stale,
      `These files no longer compare the runtime's name: remove them from RUNTIME_NAMED in ${host}/conventions.test.ts.`);
  });

  it("knows a gate on the runtime's name from another use of the word", () => {
    expect(NAMED.test('if (runtime() === "herdr-core") start();')).toBe(true);
    expect(NAMED.test('if (capabilities().attach === "pty-cli") watch();')).toBe(false);
  });

  it("refuses a gate on the name outside RUNTIME_NAMED, and takes out an entry whose file no longer has one", () => {
    const [listed, other] = Object.keys(RUNTIME_NAMED);
    const { offenders, stale } = runtimeNames([listed!, `${host}/routes/x.ts`], () => 'if (runtime() === "herdr-core") start();');
    expect(filesOf(offenders)).toEqual([`${host}/routes/x.ts`]);
    expect([stale.includes(listed!), stale.includes(other!)]).toEqual([false, true]);
  });
});

describe("conversations told by their text", () => {
  // a pane's conversation chosen by matching what it shows (codexTranscriptPath's `inferred`) is a guess: these may
  // be named where they are now, and fewer times, never more or anywhere else. Every mention counts (a definition, an
  // import, an alias, `?.(`, `["..."]`), so none reaches a new caller unseen
  const TEXT_MATCHED = /\b(?:matchCodexTranscript|matchCodexFirstExchange|loadedConversation|matchShortCodexAnswers|lastTurnConversation|opencodeTitled|opencodeSessionsTitled)\b/;
  const NAMED: Record<string, number> = {
    // local patch 15: +1, screenVerdict, which only lets a binding go on another conversation shown for certain, never binds one
    [`${host}/agents/codex/codex.ts`]: 22,
    [`${host}/herdr-core/core-wire.ts`]: 3,
    [`${host}/index.ts`]: 3,
    [`${host}/agents/opencode/opencode.ts`]: 1,
  };

  const textMatchers = (files: readonly string[], source: (file: string) => string) => {
    const { offenders, counts } = scan(files, source, TEXT_MATCHED, (file, count) => count <= (NAMED[file] ?? 0));
    return { offenders, stale: staleEntries(NAMED, (file, pinned) => (counts.get(file) ?? 0) >= pinned) };
  };

  it("names the text matchers no more often and nowhere new", () => {
    const { offenders, stale } = textMatchers(serverCode(), read);
    fail(offenders,
      "Do not tie a pane to a conversation by its text: take what the agent or the pane's own process tells (served or held in codexTranscriptPath), or open the terminal.");
    fail(stale,
      `These files name the text matchers less often now: lower their count in NAMED in ${host}/conventions.test.ts.`);
  });

  it("refuses a matcher in a new file and one past a file's count, and takes out a count the file no longer reaches", () => {
    const sources: Record<string, string> = {
      [`${host}/agents/opencode/opencode.ts`]: "opencodeTitled(a);\nconst again = agents[\"opencodeTitled\"];",
      [`${host}/index.ts`]: "loadedConversation(a);\nloadedConversation(b);\nimport { lastTurnConversation } from \"./x.ts\";",
      [`${host}/routes/x.ts`]: "import { matchCodexTranscript } from \"../agents/codex/codex.ts\";",
    };
    const { offenders, stale } = textMatchers(Object.keys(sources), (file) => sources[file]!);
    expect(filesOf(offenders)).toEqual([`${host}/agents/opencode/opencode.ts`, `${host}/routes/x.ts`]);
    expect(stale).toEqual([`${host}/agents/codex/codex.ts`, `${host}/herdr-core/core-wire.ts`]);
  });
});

describe("remote PC bundle boundary", () => {
  // scripts/build-remote-bundle.ts ships server/, shared/ and apps/host/integrations/ but not apps/web/src/ or relay/: code
  // there that imports either loads from a checkout, where every check runs, and not on a remote PC (#2220)
  // every import that climbs out of its folder; leavesBundle then decides by role whether it leaves the bundle
  const SRC_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:\.\.\/)+[^"']+)["']/;
  const outsideBundle = [...folders(web), ...folders(relay)];
  const leavesBundle = (file: string, spec: string) => {
    const path = posix.normalize(posix.join(posix.dirname(file), spec));
    return outsideBundle.some((folder) => path === folder || path.startsWith(`${folder}/`));
  };

  it(`never imports ${web}/ or ${relay}/ from code the remote bundle carries`, () => {
    const shipped = [...serverCode(), ...under([shared, integrations], "**/*.{ts,mjs,js}").filter((file) => !file.endsWith(".test.ts"))];
    fail(matches(shipped, SRC_IMPORT).filter((found) => leavesBundle(found.file, SRC_IMPORT.exec(found.code.slice(found.index))![1]!)).map((found) => found.at),
      `The remote PC bundle (${scripts}/build-remote-bundle.ts) carries ${host}/, ${shared}/ and ${integrations}/, not ${web}/ or ${relay}/: move what this code needs into ${shared}/, as ${within(shared, "markdown.ts")} was.`);
  });

  it(`knows an import of ${web}/ from a mention`, () => {
    expect(SRC_IMPORT.test(`import { parseInline } from "../${web}/lib/markdown.ts";`)).toBe(true);
    expect(SRC_IMPORT.test("import { a } from \"./markdown.ts\";")).toBe(false);
    // from the integrations' folder, wherever it sits, to the browser code is out of the bundle; to the shared code is not
    expect(leavesBundle(`${integrations}/pi-ask.ts`, posix.relative(integrations, `${web}/lib/markdown.ts`))).toBe(true);
    expect(leavesBundle(`${integrations}/pi-ask.ts`, posix.relative(integrations, `${shared}/markdown.ts`))).toBe(false);
    // the specifier from the host's relay/ folder to the top-level relay/, however deep the host sits
    expect(leavesBundle(`${host}/relay/routes.ts`, posix.relative(`${host}/relay`, `${relay}/pair-room.ts`))).toBe(true);
    expect(leavesBundle(`${host}/account/mailbox.ts`, posix.relative(`${host}/account`, `${host}/relay/identity.ts`))).toBe(false);
  });
});

describe("server entries", () => {
  // The compiled binary (scripts/build-server.ts) has no .ts files: a child started by a source file's
  // path works only from a checkout.
  const START_BY_PATH = /\bprocess\.execPath\s*,\s*\[?\s*(?:join\s*\(|resolve\s*\(|["'`][^"'`\n]*\.(?:ts|tsx|js|mjs)["'`])/;
  const ALLOWED: Record<string, string> = {
    [`${host}/services/updates/rust-host-install.ts`]: "installs the Rust PTY host with the script of a release checked out from source, which only the source updater makes",
    [`${host}/services/updates/updater.ts`]: "builds a release checked out from source with that release's own scripts",
  };

  const startsByPath = (files: readonly string[], source: (file: string) => string) => {
    const { offenders, counts } = scan(files, source, START_BY_PATH, (file) => file in ALLOWED);
    return { offenders, stale: staleEntries(ALLOWED, (file) => counts.has(file)) };
  };

  it("starts the server's own entries only through entryCommand", () => {
    // a *.test-helpers.ts is test support, as a test is: it runs from a checkout, never in the compiled binary
    const { offenders, stale } = startsByPath([...serverCode(), ...everywhere(scripts, "plugin.ts"), ...everywhere(scripts, "plugin-tui.ts")].filter((file) => file !== `${host}/platform/entries.ts` && !file.endsWith(".test-helpers.ts")), read);
    fail(offenders,
      `Start the server's own code with entryCommand(name) from ${host}/platform/entries.ts (add the entry to ENTRIES), never with process.execPath and a .ts path: the compiled binary has no such file.`);
    fail(stale, `These files no longer start a file by path: remove them from ALLOWED in ${host}/conventions.test.ts.`);
  });

  it("refuses a start by path outside ALLOWED, and takes out an entry whose file no longer makes one", () => {
    const [listed, other] = Object.keys(ALLOWED);
    const { offenders, stale } = startsByPath([listed!, `${host}/routes/x.ts`], () => `Bun.spawn([process.execPath, "${host}/index.ts"]);`);
    expect(filesOf(offenders)).toEqual([`${host}/routes/x.ts`]);
    expect(stale).toEqual([other!]);
  });

  it("knows a start by path from other uses of process.execPath", () => {
    expect(START_BY_PATH.test(`Bun.spawn([process.execPath, "${host}/index.ts"], {`)).toBe(true);
    expect(START_BY_PATH.test("Bun.spawn(entryCommand(\"machine\"), {")).toBe(false);
  });
});

describe(`${host}/core/`, () => {
  // apps/host/core/index.ts is the one way in, so what stands behind it can move or split without its callers changing.
  const pastTheDoor = (file: string, code: string): string[] => relativeImports(file, code)
    .filter(({ target }) => target.startsWith(`${host}/core/`) && target !== `${host}/core/index.ts`).map(({ line, specifier }) => `${file}:${line}: ${specifier}`);

  it(`is imported from outside only through ${host}/core/index.ts`, () => {
    // every folder the server is imported from, by role, so a move of tui, telemetry or the integrations keeps them scanned
    const outside = [...new Set(under([host, hc, web, shared, scripts, site, telemetry, integrations, tui], "**/*.{ts,tsx,mjs,js}"))]
      .filter((file) => !file.startsWith(`${host}/core/`) && !isTestCode(file));
    fail(outside.flatMap((file) => {
      const code = read(file);
      return code.includes("/core/") ? pastTheDoor(file, code) : [];
    }), `Import ${host}/core/ through ${host}/core/index.ts: export what you need there (\`export { … } from "./status.ts"\`) and import it from "…/core/index.ts", never from a file behind it. A type counts as well.`);
  });

  it(`tells an import through ${host}/core/index.ts from one past it`, () => {
    expect(pastTheDoor(`${host}/x/y.ts`, "import { a } from \"../core/index.ts\";\nimport type { B } from \"../core/status.ts\";\nimport { c } from \"../herdr-core/core.ts\";\nconst d = require(\"../core/pending.ts\");")).toEqual([`${host}/x/y.ts:2: ../core/status.ts`, `${host}/x/y.ts:4: ../core/pending.ts`]);
  });
});

describe("process.env writes", () => {
  // A write changes what every later read in the process sees: only these starts and the modules they run first make one.
  const WRITERS: Record<string, string> = {
    [`${host}/index.ts`]: "the server's start: points HERDR_SOCKET at no socket for a machine without herdr, and keeps the window's secret from what it starts",
    [`${host}/remote-entry.ts`]: "a remote PC's start: sets OVIS_REMOTE, HOME on Windows, PATH to the bundle's bin, and HERDR_SOCKET to the chosen session",
    [`${host}/supervisor.ts`]: "the supervisor's start: keeps OVIS_TS_LAUNCHER from the update chain it starts",
    [`${host}/platform/launcher-channel.ts`]: "imported first by the server: keeps the Rust launcher's channel and token from what it starts",
    [`${host}/services/machines/machine-profile.ts`]: "picks the herdr socket a machine serves (HERDR_SOCKET) while the server starts",
    [`${host}/herdr-core/runtime.ts`]: "points HERDR_SOCKET at herdr-core's adapter, for the herdr client and what the server starts",
  };
  const WRITE_CALL = /^(?:Object\.(?:assign|defineProperty|defineProperties)|Reflect\.(?:set|deleteProperty|defineProperty))$/;
  /** Each assignment to process.env (or Bun.env) or one of its keys, delete of a key, and Object.assign or Reflect write to it. */
  function envWrites(file: string, code: string): string[] {
    const source = parseSourceFile(file, code);
    const isEnv = (node: ts.Node): boolean =>
      ts.isPropertyAccessExpression(node) && node.name.text === "env" && ts.isIdentifier(node.expression) && /^(?:process|Bun)$/.test(node.expression.text);
    const inEnv = (node: ts.Node): boolean =>
      isEnv(node) || ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isEnv(node.expression));
    /** `x = default` elements of the destructuring targets read so far: the target they sit in reports them. */
    const defaults = new Set<ts.Node>();
    // a destructuring target writes each env key it assigns to, ({ X: process.env.X } = v), [process.env.Y] = w, and
    // only those: a default value and a computed key are read
    const writesEnv = (target: ts.Expression): boolean => {
      if (ts.isParenthesizedExpression(target)) return writesEnv(target.expression);
      if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        defaults.add(target);
        return writesEnv(target.left);
      }
      const destinations = ts.isObjectLiteralExpression(target)
        ? target.properties.flatMap((property) => ts.isPropertyAssignment(property) ? [property.initializer] : ts.isSpreadAssignment(property) ? [property.expression] : [])
        : ts.isArrayLiteralExpression(target) ? target.elements.map((element) => ts.isSpreadElement(element) ? element.expression : element) : null;
      // every destination, so that each default in the target is known before the walk reaches it
      return destinations === null ? inEnv(target) : destinations.map(writesEnv).includes(true);
    };
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if ((ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && !defaults.has(node) && writesEnv(node.left))
        || (ts.isDeleteExpression(node) && inEnv(node.expression))
        || (ts.isCallExpression(node) && WRITE_CALL.test(node.expression.getText(source)) && node.arguments[0] !== undefined && isEnv(node.arguments[0]))) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${node.getText(source).slice(0, 120)}`);
      }
      node.forEachChild(visit);
    };
    visit(source);
    return found;
  }

  const envWriteRule = (files: readonly string[], source: (file: string) => string) => {
    const writes = files.flatMap((file) => {
      const code = source(file);
      return /\b(?:process|Bun)\.env\b/.test(code) ? envWrites(file, code) : [];
    });
    return {
      offenders: writes.filter((write) => !(write.slice(0, write.indexOf(":")) in WRITERS)),
      stale: staleEntries(WRITERS, (file) => writes.some((write) => write.startsWith(`${file}:`))),
    };
  };

  it("happen only in the listed starts", () => {
    const { offenders, stale } = envWriteRule([...ofRoles([host, hc, shared], "**/*.{ts,tsx,mjs,js}"), within(scripts, "main.ts")].sort().filter((file) => !isTestCode(file)), read);
    fail(offenders,
      `Read process.env, do not write it: pass the value to what needs it (an option, an argument, the env of the child you spawn: \`Bun.spawn(cmd, { env: { ...process.env, X: value } })\`). Only the starts in WRITERS (${host}/conventions.test.ts) write it.`);
    fail(stale,
      `These files no longer write process.env: take them out of WRITERS in ${host}/conventions.test.ts.`);
  });

  it("refuses a write outside WRITERS, and takes out an entry whose file no longer writes", () => {
    const [listed, other] = Object.keys(WRITERS);
    const { offenders, stale } = envWriteRule([listed!, `${host}/routes/x.ts`], () => "process.env.A = \"1\";");
    expect(filesOf(offenders)).toEqual([`${host}/routes/x.ts`]);
    expect([stale.includes(listed!), stale.includes(other!)]).toEqual([false, true]);
  });

  it("tells a write from a read", () => {
    const code = [
      "process.env.A = \"1\";", "process.env[\"B\"] ??= \"2\";", "delete process.env.C;", "Object.assign(process.env, { D: \"4\" });", "Bun.env.E = \"5\";",
      "const f = process.env.F;", "const g = Object.entries(process.env);", "spawn(cmd, { env: { ...process.env, H: \"8\" } });",
      "({ I: process.env.I } = v);", "[process.env.J] = w;", "const { K } = process.env;",
      "({ value = process.env.L } = options);", "({ [process.env.M]: m } = v);", "[n = process.env.N] = w;",
      "({ o: process.env.O = \"15\" } = v);", "[...process.env.P] = w;", "({ q: { r: process.env.R } } = v);",
      "({ s = (process.env.S = \"18\") } = v);",
    ].join("\n");
    expect(envWrites(`${host}/x.ts`, code).map((write) => write.split(":")[1])).toEqual(["1", "2", "3", "4", "5", "9", "10", "15", "16", "17", "18"]);
  });
});

describe("herdr focus", () => {
  const SENDS: Record<string, number> = { [`${host}/herdr/client.ts`]: 3 };
  const CALLERS: Record<string, string> = {
    [`${host}/routes/pane-routes.ts`]: "POST /api/pane/focus, the request a person's own action sends",
  };
  const RULE = `Selecting a pane or tab in the browser never moves herdr's own focus. \`pane.focus\` is sent by paneFocus (POST /api/pane/focus) and by the two restores in ${host}/herdr/client.ts that put herdr's focus back after a swap or a move took it.`;

  const focusSends = (files: readonly string[], source: (file: string) => string) => {
    const { offenders, counts } = scan(files, source, FOCUS_SEND, (file, count) => count === SENDS[file]);
    return { offenders, stale: staleEntries(SENDS, (file, pinned) => counts.get(file) === pinned) };
  };
  const focusCalls = (files: readonly string[], source: (file: string) => string) => {
    const { offenders, counts } = scan(files, source, FOCUS_CALL, (file) => file in CALLERS);
    return { offenders, stale: staleEntries(CALLERS, (file) => counts.has(file)) };
  };

  it("sends pane.focus only from the focus route and the two restores", () => {
    const { offenders, stale } = focusSends([...ofRoles([host, hc, shared], "**/*.{ts,mjs,js}"), within(scripts, "main.ts")].sort().filter((file) => !/\.test\.ts$|\.fake\.ts$|\.generated\.ts$/.test(file)), read);
    fail(offenders,
      `${RULE} A new sender is an explicit action that needs herdr to show the pane: route it through paneFocus, or raise the file's count in SENDS in ${host}/conventions.test.ts with that reason in the pull request.`);
    fail(stale,
      `These files no longer send pane.focus that many times: set their count in SENDS in ${host}/conventions.test.ts.`);
  });

  it("calls paneFocus only from the focus route", () => {
    const { offenders, stale } = focusCalls(serverCode().filter((file) => file !== `${host}/herdr/client.ts`), read);
    fail(offenders,
      `${RULE} A new caller is an explicit action that needs herdr to show the pane: list its file in CALLERS in ${host}/conventions.test.ts with that action.`);
    fail(stale,
      `These files no longer call paneFocus: remove them from CALLERS in ${host}/conventions.test.ts.`);
  });

  it("refuses pane.focus from an unlisted sender or past a sender's count, and paneFocus from an unlisted caller", () => {
    const send = (times: number) => Array.from({ length: times }, () => "await call(\"pane.focus\", { pane_id });").join("\n");
    const sources: Record<string, string> = { [`${host}/herdr/client.ts`]: send(3), [`${host}/routes/x.ts`]: send(1) };
    expect(filesOf(focusSends(Object.keys(sources), (file) => sources[file]!).offenders)).toEqual([`${host}/routes/x.ts`]);
    const fewer = focusSends([`${host}/herdr/client.ts`], () => send(4));
    expect([fewer.offenders.length, fewer.stale]).toEqual([4, [`${host}/herdr/client.ts`]]);
    const [caller] = Object.keys(CALLERS);
    expect(filesOf(focusCalls([caller!, `${host}/routes/x.ts`], () => "await paneFocus(paneId);").offenders)).toEqual([`${host}/routes/x.ts`]);
    expect(focusCalls([`${host}/routes/x.ts`], () => "").stale).toEqual([caller!]);
  });
});

describe("pane writes", () => {
  const LEDGER = `${host}/terminal/input-ledger.ts`;
  const CONTROLLER = `${host}/terminal/input-controller.ts`;
  const RAW_CALLERS: Record<string, string> = {
    [`${host}/herdr/client.ts`]: "where the raw sinks are defined",
    [CONTROLLER]: "the only caller of the raw herdr input operations",
    [LEDGER]: "the ledger marks native requests at the gate",
  };
  const RAW_SINK = /\b(?:paneSendText|paneSendKeys|agentPrompt|agentStart)\s*\(|\.handOff\s*\(/;
  const RAW_IMPORT = /\b(?:import|export)\s*\{[^}]*?(?<!type )\b(?:paneSendText|paneSendKeys|agentPrompt|agentStart|sendText|sendKeys|startAgent|promptAgent|liveRequest)\b[^}]*\}\s*from\s*["'][^"']*(?:herdr\/client|input-ledger)\.ts["']/;
  /** Where bytes reach a pane's owner: hc's channel, hc's own typing calls, an attach's input. */
  const SINK = /\bchannel!?\.(?:write|writeAutomatic)\s*\(|["']terminal\.(?:send|keys)["']\s*,|\.typeLiterally\s*\(|\b(?:process|session)[!?]*\.write\s*\(|\b(?:process|session)\s+as\s+[^)]*\)\s*\.write\s*\(/;
  /** A sink's line that tells the input ledger: it hands over through handOver/handOverAs/handOverHeld, or passes a hand-off or a Writer on. */
  const TOLD = /\bhand(?:Off|Over|OverAs|OverHeld)?\b|\bwriter\b/;
  const UNTOLD: Record<string, number> = {
    [`${host}/core/terminal-process.ts`]: 1,
  };
  /** The files whose sinks the self-check below strips of their hand-overs: every production hand-over there. */
  const SINK_FILES = [`${host}/herdr-core/core-wire-answers.ts`, `${host}/herdr-core/attach-session.ts`, CONTROLLER, `${host}/core/terminals.ts`];
  const RULE = `Every write into a pane is told to the input ledger (${LEDGER}) where its bytes reach the pane's owner, so each viewer's output is stamped with whether anyone else wrote. Write through inputController from ${CONTROLLER} with a Writer (typingOf for a connection's own typing, ovisWriter for the server's): herdr's client carries the hand-off to the runtime, which tells it at the hand-over. A sink of your own goes through handOver (a write that takes the bytes at once) or handOverHeld (one its owner may hold until it answers) from ${host}/herdr/channel.ts, or passes a hand-off to one that does.`;

  const rawCalls = (files: readonly string[], source: (file: string) => string) => {
    const { offenders, counts } = scan(files, source, RAW_SINK, (file) => file in RAW_CALLERS);
    offenders.push(...scan(files, source, RAW_IMPORT, file => file === CONTROLLER).offenders);
    return { offenders, stale: staleEntries(RAW_CALLERS, (file) => counts.has(file)) };
  };
  const untoldSinks = (files: readonly string[], source: (file: string) => string) => {
    const found = files.flatMap((file) => matchesIn(file, source(file), SINK))
      .filter((use) => !TOLD.test(use.code.split("\n")[lineOf(use.code, use.index) - 1]!));
    const counts = new Map<string, number>();
    for (const use of found) counts.set(use.file, (counts.get(use.file) ?? 0) + 1);
    return { offenders: found.filter((use) => counts.get(use.file) !== UNTOLD[use.file]).map((use) => use.at), stale: staleEntries(UNTOLD, (file, kept) => counts.get(file) === kept) };
  };

  it("keeps raw writes and input hand-offs behind the native input controller", () => {
    // a *.test-helpers.ts drives a test's own pane, as a script at the PC would: no viewer's output is stamped from it
    const { offenders, stale } = rawCalls(serverCode().filter((file) => !file.endsWith(".test-helpers.ts")), read);
    fail(offenders, `${RULE} A raw paneSendText, paneSendKeys, agentPrompt or agentStart here writes without a writer.`);
    fail(stale, `These files no longer call a raw sink: remove them from RAW_CALLERS in ${host}/conventions.test.ts.`);
  });

  it("tells the ledger at every sink that hands bytes to a pane's owner", () => {
    const { offenders, stale } = untoldSinks(serverCode(), read);
    fail(offenders, `${RULE} terminal-process.ts keeps one untold write: the answers to herdr's attach client's startup questions, which herdr reads and the pane's program never does.`);
    fail(stale, `These files no longer keep that many untold writes: set their count in UNTOLD in ${host}/conventions.test.ts.`);
  });

  /** The line at `index` of `source` with every mark of its hand-off taken out, as if only that sink lost it. */
  const untold = (source: string, index: number): string => {
    const from = source.lastIndexOf("\n", index) + 1;
    const to = source.indexOf("\n", index);
    const line = source.slice(from, to === -1 ? undefined : to)
      .replace(/\bhandOver(?:Held|As)?\(\s*\w+\s*,\s*(?:\(\)|begin)\s*=>\s*/g, "(").replace(/\binputLedger\.handOff\b/g, "nobody").replace(/\bhand(?:Off)?\b|\bwriter\b/g, "nobody");
    return source.slice(0, from) + line + (to === -1 ? "" : source.slice(to));
  };

  it("fails when any one production sink alone loses its hand-over, and sees every hand-over's sink", () => {
    for (const file of SINK_FILES) {
      const source = read(file);
      const baseline = untoldSinks([file], () => source).offenders.length;
      const sinks = matchesIn(file, source, SINK).filter((use) => TOLD.test(use.code.split("\n")[lineOf(use.code, use.index) - 1]!));
      expect([file, sinks.length > 0]).toEqual([file, true]);
      for (const sink of sinks) {
        expect([sink.at, untoldSinks([file], () => untold(source, sink.index)).offenders.length > baseline]).toEqual([sink.at, true]);
      }
      // a hand-over on a line the sink pattern does not see (a new receiver, a cast) would leave that sink unguarded
      const sinkLines = new Set(sinks.map((sink) => lineOf(sink.code, sink.index)));
      const unseen = matchesIn(file, source, /\bhandOver(?:Held|As)?\(/).filter((use) => !sinkLines.has(lineOf(use.code, use.index))).map((use) => use.at);
      expect(unseen).toEqual([]);
    }
    const x = `${host}/routes/x.ts`;
    expect(filesOf(untoldSinks([x], () => 'await hc.call("terminal.send", { terminal, text });').offenders)).toEqual([x]);
    expect(filesOf(untoldSinks([x], () => 'await handOverHeld(hand, () => hc.call("terminal.send", { terminal, text }));').offenders)).toEqual([]);
    expect(filesOf(untoldSinks([x], () => '(process as PtyAttachment["process"]).write(data);').offenders)).toEqual([x]);
    expect(filesOf(rawCalls([CONTROLLER, x], () => "await paneSendText(paneId, text);").offenders)).toEqual([x]);
    expect(filesOf(rawCalls([LEDGER, CONTROLLER, x], () => "inputLedger.handOff(pane, writer)").offenders)).toEqual([x]);
    expect(filesOf(rawCalls([x], () => "const ledger = inputLedger; ledger.handOff(pane, writer)").offenders)).toEqual([x]);
    expect(filesOf(rawCalls([x], () => "await inputController.sendText(ovisWriter(\"http\"), paneId, text);").offenders)).toEqual([]);
    for (const statement of [
      'import { sendKeys as press } from "../terminal/input-ledger.ts";',
      'import { agentPrompt as prompt } from "../herdr/client.ts";',
      'export { startAgent } from "../terminal/input-ledger.ts";',
    ]) expect(filesOf(rawCalls([x], () => statement).offenders)).toEqual([x]);
    // the move service's stop key is the server's own write like any: a raw one there is caught
    const move = `${host}/services/machines/runtime-move-service.ts`;
    expect(filesOf(rawCalls([move], () => "sendKeys: (paneId, keys, guard) => paneSendKeys(paneId, keys, undefined, guard),").offenders)).toEqual([move]);
  });

  /**
   * Where a HandOff is made: UNNAMED's, the ledger's, which the typing lease's write gate admits
   * (apps/host/terminal/typing-lease.ts), and the served runtime's, which asks the sender again after the ledger's admits.
   */
  const HAND_MAKERS: Record<string, number> = { [`${host}/herdr/channel.ts`]: 1, [LEDGER]: 1, [`${host}/herdr/wire.ts`]: 1 };
  const HAND_MADE = /\benter\s*:\s*\(\s*\)\s*=>/;
  /** The ledger's recorders, which only an Admission calls: called anywhere else, a write is told without passing the gate. */
  const RECORDED = /\binputLedger\.(?:record|begin)\s*\(/;
  /** A sink's fallback to UNNAMED, the hand-off of no writer and no gate: only where a test or a script at the PC drives it. */
  const GATELESS: Record<string, number> = {
    [`${host}/herdr-core/attach-session.ts`]: 2,
    [`${host}/herdr-core/core-wire-answers.ts`]: 1,
    [`${host}/terminal/windows-control.ts`]: 1,
  };
  const UNNAMED_USE = /(?:=|\?\?)\s*UNNAMED\b/;
  const GATE_RULE = `Every write into a pane passes the typing lease's write gate before its bytes go: a sink gets its admission from a HandOff (enter or admit, ${host}/herdr/channel.ts), and only an Admission tells the ledger. Make hand-offs with inputLedger.handOff (${LEDGER}), never by hand, and never call its record or begin yourself.`;
  const gateBypasses = (files: readonly string[], source: (file: string) => string) => {
    const made = scan(files, source, HAND_MADE, (file, count) => HAND_MAKERS[file] === count);
    const recorded = scan(files, source, RECORDED, (file) => file === LEDGER);
    const gateless = scan(files, source, UNNAMED_USE, (file, count) => GATELESS[file] === count);
    return {
      offenders: [...made.offenders, ...recorded.offenders, ...gateless.offenders],
      stale: [...staleEntries(HAND_MAKERS, (file, kept) => made.counts.get(file) === kept), ...staleEntries(GATELESS, (file, kept) => gateless.counts.get(file) === kept)],
    };
  };

  it("records a write only through an admission the typing lease's write gate gave", () => {
    const { offenders, stale } = gateBypasses(serverCode(), read);
    fail(offenders, GATE_RULE);
    fail(stale, `These files no longer make that many hand-offs or UNNAMED fallbacks: set their count in HAND_MAKERS or GATELESS in ${host}/conventions.test.ts.`);
    const x = `${host}/routes/x.ts`;
    expect(filesOf(gateBypasses([x], () => "const hand = { enter: () => open, admit: async () => open };").offenders)).toEqual([x]);
    expect(filesOf(gateBypasses([x], () => "inputLedger.record(paneId, ovisWriter(\"http\"));").offenders)).toEqual([x]);
    expect(filesOf(gateBypasses([x], () => "write(data: string, hand: HandOff = UNNAMED): boolean {").offenders)).toEqual([x]);
    expect(filesOf(gateBypasses([x], () => "handOver(inputLedger.handOff(paneId, writer), () => channel.write(data));").offenders)).toEqual([]);
  });
});

describe("a sink decides its write only once the write gate admitted it", () => {
  /**
   * The checks each sink decides its write by (a screen, a prompt, an agent's box or approvals, what runs in front): a
   * typing lease's holder can change any of them while the write waits at the gate for its revoke. Each is asked inside
   * an admitted(...) call (apps/host/terminal/input-ledger.ts, or channel.ts's decided for a sink handed a HandOff):
   * in its decide, or in its write, where the admission is still held, so no lease is granted between them. A helper
   * made of such checks is one itself.
   */
  const DECISIONS: Record<string, readonly string[]> = {
    [`${host}/pane-models/type-command.ts`]: ["inputEmpty", "freeInput", "heldApprovals", "getTerminal"],
    // the card's own read and its id check (a plan's revision included) decide every key-driven answer
    [`${host}/panes/prompt-answer.ts`]: ["readPrompt", "withPlanFile", "verifyDialog", "verifyThenSend", "guardKey", "customEditorReady", "onRow"],
    [`${host}/herdr-core/core-wire-answers.ts`]: ["startShellOf"],
    [`${host}/core/composer.ts`]: ["claudeBoxReads", "claudeInputReady", "freeClaudeBox", "freeAgentInput", "freeHermesInput", "freeCodexInput"],
    [`${host}/core/pending-dispatch.ts`]: ["pendingContext", "claudeInputReady", "freeClaudeBox", "freeAgentInput", "freeHermesInput"],
    [`${host}/core/server-core.ts`]: ["claudeBoxReads", "freeClaudeBox", "freeAgentInput", "inputEmpty"],
    [`${host}/core/input.ts`]: ["paneRead"],
    [`${host}/core/agent-controller.ts`]: ["claudeRewindOpen", "paneProcessInfo"],
    [`${host}/agents/shell-agents.ts`]: ["plainPosixShell", "paneShell"],
    [`${host}/services/usage/usage-login.ts`]: ["paneShell"],
    [`${host}/panes/agent-catalog-install.ts`]: ["shellOf"],
  };
  /**
   * The callbacks of an admission: admitted(pane, writer, decide, write), decided(hand, decide, write), and the input
   * lane's gated(pane, writer, work), its admission in the lane's turn.
   */
  const ADMITTED: Record<string, readonly number[]> = { admitted: [2, 3], decided: [1, 2], gated: [2] };
  const nameOf = (called: ts.Expression): string | null => ts.isIdentifier(called) ? called.text : ts.isPropertyAccessExpression(called) ? called.name.text : null;
  /** The name a function is made under: `const x = async () => {}`, `function x() {}`, `x: () => {}`. */
  const madeAs = (node: ts.Node): string | null => {
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name !== undefined && ts.isIdentifier(node.name) ? node.name.text : null;
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent)) && ts.isIdentifier(node.parent.name)) return node.parent.name.text;
    return null;
  };
  const undecided = (file: string, code: string, names: readonly string[]): string[] => {
    const source = parseSourceFile(file, code);
    const found: string[] = [];
    const admittedHere = (call: ts.CallExpression): boolean => {
      for (let node: ts.Node = call; node.parent !== undefined; node = node.parent) {
        const made = madeAs(node);
        if (made !== null && names.includes(made)) return true;
        const parent = node.parent;
        if (ts.isCallExpression(parent) && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) {
          const at = ADMITTED[nameOf(parent.expression) ?? ""];
          if (at?.includes(parent.arguments.indexOf(node as ts.Expression))) return true;
        }
      }
      return false;
    };
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const name = nameOf(node.expression);
        if (name !== null && names.includes(name) && !admittedHere(node)) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${name}`);
      }
      node.forEachChild(visit);
    };
    visit(source);
    return found;
  };
  const RULE = `A sink decides its write only once the pane's write gate admitted it: a typing lease's holder can change the screen, the prompt or what runs in front while the write waits for its revoke. Ask each such check inside an admitted(pane, writer, decide, write) call (${host}/terminal/input-ledger.ts): in decide before the first byte, or in write while the admission is held; never before it.`;

  it("asks every check a sink decides its write by inside its admission", () => {
    fail(Object.entries(DECISIONS).flatMap(([file, names]) => undecided(file, read(file), names)), RULE);
  });

  it("fails a check asked before the admission, and passes one asked in its decide or write, or in a check of its own", () => {
    const names = ["inputEmpty", "screenSame"];
    const x = `${host}/routes/x.ts`;
    expect(undecided(x, "if (!await deps.inputEmpty(pane)) return refused;\nawait admitted(pane, writer, async () => undefined, write);", names)).toEqual([`${x}:1: inputEmpty`]);
    expect(undecided(x, "await admitted(pane, writer, async () => await deps.inputEmpty(pane) ? undefined : refused, write);", names)).toEqual([]);
    expect(undecided(x, "await admitted(pane, writer, async () => undefined, async () => { await keys(); if (await screenSame()) await keys(); });", names)).toEqual([]);
    expect(undecided(x, "await decided(hand, async () => await screenSame() ? undefined : refused, write);", names)).toEqual([]);
    expect(undecided(x, "const screenSame = async () => await inputEmpty(pane);\nawait screenSame();", names)).toEqual([`${x}:2: screenSame`]);
    expect(undecided(x, "const core = { screenSame(pane) { return inputEmpty(pane); } };", names)).toEqual([]);
    // the card's real list: its plan-revision check before the admission fails, the same inside the held callback passes
    const card = `${host}/panes/prompt-answer.ts`;
    const planCheck = "(await withPlanFile(prompt, transcript))!.id !== body.prompt_id";
    expect(undecided(card, `if (${planCheck}) return promptChanged();\nreturn await admitted(pane, CARD, () => undefined, keys);`, DECISIONS[card]!)).toEqual([`${card}:1: withPlanFile`]);
    expect(undecided(card, `return await admitted(pane, CARD, () => undefined, async () => { if (${planCheck}) return promptChanged(); return keys(); });`, DECISIONS[card]!)).toEqual([]);
    // passed as a value it is not asked there: only a call counts, wherever the callee runs it
    expect(undecided(x, "await admitted(pane, writer, decideBy(inputEmpty), write);", names)).toEqual([]);
  });
});

describe("herdr update", () => {
  const REAL = `${host}/index.ts`;
  const STAND_IN = /^new HerdrUpdater\(\s*\{(?:[^}]*,)?\s*bin\s*[:,}]/;

  it("builds a HerdrUpdater for the real herdr only in the server's own start", () => {
    const code = ofRoles([host, hc, web, shared, scripts], "**/*.{ts,tsx,mjs,js}").filter((file) => file !== REAL && file !== `${host}/conventions.test.ts`);
    const builds = matches(code, /new HerdrUpdater\(/).filter((build) => !STAND_IN.test(build.code.slice(build.index, build.index + 400)));
    fail(builds.map((build) => build.at),
      `A test never runs the real \`herdr update\`: it would update the herdr of whoever runs the tests. Give the updater a stand-in, \`new HerdrUpdater({ bin: <a script the test wrote> })\`, as ${host}/services/updates/herdr-update.test.ts does. Only ${host}/index.ts builds one for the real herdr.`);
  });

  it("knows a stand-in binary from the real herdr", () => {
    expect(STAND_IN.test("new HerdrUpdater({ bin: herdr.path, socketPath: \"/srv/herdr.sock\" })")).toBe(true);
    expect(STAND_IN.test("new HerdrUpdater()")).toBe(false);
  });
});

describe("test servers", () => {
  // the host's index.ts, from a test beside it or from another top-level folder
  const FROM_INDEX = new RegExp(`import\\s*\\{[^}]*\\bcreateServer\\b[^}]*\\}\\s*from\\s*["'](?:\\.\\.?/)+(?:${host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/)?index\\.ts["']`);
  const CALL = /(?<![.\w$])createServer\(/g;
  const OWN: Record<string, { calls: number; why: string }> = {
    [`${host}/agents/copilot/copilot.contract.test.ts`]: { calls: 1, why: "node's net.createServer, inside the text of the stand-in Copilot script" },
    [`${host}/device-access.contract.test.ts`]: { calls: 1, why: "the default state folder, under an XDG_CONFIG_HOME the test made" },
    [`${host}/ipv6-loopback.contract.test.ts`]: { calls: 1, why: "a port the test took itself, to see the start fail" },
  };

  function closing(code: string, open: number): number {
    let depth = 1;
    let end = open + 1;
    for (; depth > 0 && end < code.length; end++) depth += "({[".includes(code[end]!) ? 1 : ")}]".includes(code[end]!) ? -1 : 0;
    return end;
  }

  function ownProperties(object: string): string {
    let depth = 0;
    let own = "";
    for (const char of object) {
      if ("({[".includes(char)) depth += 1;
      if (depth <= 1) own += char;
      if (")}]".includes(char)) depth -= 1;
    }
    return own;
  }

  function serverCalls(file: string, code: string): { at: string; isolated: boolean }[] {
    if (!FROM_INDEX.test(code)) return [];
    return [...code.matchAll(CALL)].map((match) => {
      const open = match.index + match[0].length - 1;
      const args = code.slice(open + 1, closing(code, open) - 1).trim();
      const before = code.slice(0, match.index);
      const declared = (name: string): string => {
        const at = before.lastIndexOf(`const ${name} = {`);
        return at < 0 ? "" : ownProperties(code.slice(code.indexOf("{", at), closing(code, code.indexOf("{", at))));
      };
      const literal = args.startsWith("{") ? ownProperties(args) : "";
      const named = literal ? [...literal.matchAll(/\.\.\.([A-Za-z_$][\w$]*)/g)].map((spread) => declared(spread[1]!)).join("") : /^[A-Za-z_$][\w$]*$/.test(args) ? declared(args) : "";
      const port = /\bport:\s*([^,}\s]+)/.exec(literal) ?? /\bport:\s*([^,}\s]+)/.exec(named);
      const line = lineOf(code, match.index);
      return { at: `${file}:${line}: ${code.split("\n")[line - 1]!.trim().slice(0, 160)}`, isolated: port?.[1] === "0" && /(?<![\w$.])stateDir\b/.test(literal + named) };
    });
  }

  const openServers = (files: readonly string[], source: (file: string) => string) => {
    const open = files.flatMap((file) => serverCalls(file, stripComments(source(file))).filter((call) => !call.isolated).map((call) => ({ file, at: call.at })));
    const counts = new Map<string, number>();
    for (const call of open) counts.set(call.file, (counts.get(call.file) ?? 0) + 1);
    return {
      offenders: open.filter((call) => counts.get(call.file) !== OWN[call.file]?.calls).map((call) => call.at),
      stale: staleEntries(OWN, (file, { calls }) => counts.get(file) === calls),
    };
  };

  it("start on a free port with a state folder of their own", () => {
    const { offenders, stale } = openServers(ofRoles([host, hc, web, shared, scripts], "**/*.{ts,tsx}").filter((file) => /\.test\.tsx?$|test-helpers\.ts$/.test(file) || file.startsWith(`${scripts}/`)), read);
    fail(offenders,
      `A test's createServer takes \`port: 0\` and a \`stateDir\` the test made (\`mkdtempSync(join(tmpdir(), "ovis-…"))\`), in the call or in the \`const\` object it passes or spreads: without them it binds the port and reads and writes the state folder of whoever runs the tests. A call that cannot is counted in OWN in ${host}/conventions.test.ts with its reason.`);
    fail(stale,
      `These files no longer hold that many createServer calls without port: 0 and a stateDir: set their count in OWN in ${host}/conventions.test.ts, or remove them.`);
  });

  it("checks for a free port and state folder in test server options", () => {
    const from = "import { createServer } from \"./index.ts\";\n";
    const isolated = (code: string): boolean[] => serverCalls("x.test.ts", from + code).map((call) => call.isolated);
    expect(isolated("createServer({ port: 0, stateDir: dir, token: \"\" });")).toEqual([true]);
    expect(isolated("createServer({ port: 7317, stateDir: dir });")).toEqual([false]);
  });

  it("refuses an open server in an unlisted file, and takes out a count the file no longer holds", () => {
    const [listed, other] = Object.keys(OWN);
    const open = "import { createServer } from \"./index.ts\";\nconst server = createServer({ port: 7317 });";
    const isolated = "import { createServer } from \"./index.ts\";\nconst server = createServer({ port: 0, stateDir: dir });";
    const { offenders, stale } = openServers([listed!, `${host}/x.test.ts`, `${host}/y.test.ts`], (file) => file === `${host}/y.test.ts` ? isolated : open);
    expect(filesOf(offenders)).toEqual([`${host}/x.test.ts`]);
    expect([stale.includes(listed!), stale.includes(other!)]).toEqual([false, true]);
  });
});

describe("message writers carry the unified target guard", () => {
  const TARGET_GUARD = `${host}/core/target-guard.ts`;
  const CONTROLLER = `${host}/terminal/input-controller.ts`;
  const LEDGER = `${host}/terminal/input-ledger.ts`;
  const RAW_MESSAGE_WRITER = /\bovisWriter\s*\(\s*["'](?:composer|pending)["']/;
  const MESSAGE_WRITER_ALLOWED: Record<string, number> = {
    // fallback default when submitText is invoked standalone without a caller-supplied writer
    [`${host}/core/composer.ts`]: 1,
  };

  it("builds composer and pending writers through core/target-guard.ts rather than raw ovisWriter", () => {
    const files = [`${host}/core/pending.ts`, `${host}/core/pending-frames.ts`, `${host}/core/pending-dispatch.ts`, `${host}/core/composer.ts`];
    const { offenders, counts } = scan(files, read, RAW_MESSAGE_WRITER, (file, count) => MESSAGE_WRITER_ALLOWED[file] === count);
    fail(offenders, `Build composer/pending writers via createTargetWriter (${TARGET_GUARD}) so every write path inherits foreground, Codex, OmO, Agy, Claude and Pi target guards at the transport boundary.`);
    fail(staleEntries(MESSAGE_WRITER_ALLOWED, (file, kept) => counts.get(file) === kept),
      `Update MESSAGE_WRITER_ALLOWED in ${host}/conventions.test.ts.`);
  });

  it("enforces targetGuard across every InputController write sink and covers all session-bound agents in target-guard.ts", () => {
    const controller = stripComments(read(CONTROLLER));
    for (const sink of ["sendText", "sendKeys", "promptAgent"]) {
      const body = controller.slice(controller.indexOf(`${sink}(`), controller.indexOf(`${sink}(`) + 450);
      expect([sink, /\bguardWrite\s*\(/.test(body) && /\bconfirmWrite\s*\(/.test(body)]).toEqual([sink, true]);
    }
    const ledger = stripComments(read(LEDGER));
    const liveReq = ledger.slice(ledger.indexOf("liveRequest("), ledger.indexOf("liveRequest(") + 300);
    expect(/\btargetGuard\?\.stillCurrent\b/.test(liveReq)).toBe(true);

    const guard = stripComments(read(TARGET_GUARD));
    for (const invariant of ["confirmCodexMessage", "servedSelection", "verifyLiveOmoOwner", "omoSessionOf", "windowsShellIdle", "agySelection", "agyVisit", "claudeWriteTarget", "stillInFront", "piConflict", "checkPiTarget"]) {
      expect([invariant, guard.includes(invariant)]).toEqual([invariant, true]);
    }
  });
});

describe("the allowance tables above", () => {
  it("take out an allowance entry whose file no longer does what it allows", () => {
    expect(staleEntries({ [`${host}/a.ts`]: 2, [`${host}/b.ts`]: 1 }, (file, pinned) => file === `${host}/a.ts` && pinned === 2)).toEqual([`${host}/b.ts`]);
  });
});
