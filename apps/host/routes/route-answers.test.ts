/**
 * What this host answers for every path it serves (served-routes.test-helpers.ts) and for the paths beside them, held
 * byte for byte to apps/host/fixtures/route-answers.txt: who may read it, what another PC may be asked and how long it
 * is waited for, and the answer to a method the route does not take. This is the permission boundary, so a change to a
 * line here is a change of who gets in: look at each one. After a change that is meant,
 * `OVIS_RECORD_ROUTES=1 bun test apps/host/routes/route-answers.test.ts` writes the file again.
 *
 * The file starts with what any other path gets. Under a route, a line that says the same as there is left out:
 *   lists  what the path lists say of it. pc: how this server asks another PC for it. local: whether
 *          /api/machines/local/<path> is this PC's own route. held: the seconds the browser's request is held. slow: whether
 *          that PC is waited for the long time. watch: a watching device's GET as admission answers it, here / through
 *          the local alias / for another PC; hub: the check made again before another PC is asked. panel: a PC's panels.
 *   hub    what handleMachineRequest does with it for another PC, by caller (guest: drives, but is no owner) and method:
 *          `sent 75s` is a request that PC gets, with how long its answer is waited for.
 *   wrong  the server's answer to the owner for every method the route does not take.
 *   beside for each path of BESIDE made from this one, the number of its answer at the end of the file: its lists, the
 *          hub's answer to an owner's GET and POST, and the server's to a GET. `a route`: it is another way to write a
 *          route that takes a GET, which is not this test's to run; every other path is asked of the server.
 */
import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { join } from "node:path";
import { withTestServer } from "../server-test-helpers.ts";
import type { Access } from "../services/access/access.ts";
import { PermissionManager, proxyReadNeedsDrive } from "../services/access/permission-manager.ts";
import { forwardKind, type HostTarget, machineRoute, slowMachinePath } from "../services/machines/machine-routing.ts";
import type { MachineManager } from "../services/machines/machines.ts";
import { pcPanelRequest } from "../services/machines/pc-browser-panels.ts";
import { handleRequest, type ServerContext } from "./dispatch.ts";
import { handleMachineRequest } from "./machine-api.ts";
import { RETIRED, SERVED } from "./served-routes.test-helpers.ts";

const RECORD = join(import.meta.dir, "../fixtures/route-answers.txt");
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
const PC = "desk";

const PANEL = "bp_0123456789abcdef01234567";
/** One value for each parameter a route's path has. */
const VALUES: Readonly<Record<string, string>> = {
  ":panel_id": PANEL, ":device_id": "0123456789abcdef", ":file": "a.woff2", ":media_id": "m".repeat(32),
  ":machine_id": PC, ":job_id": "job1", ":id": "pc1",
};
const asked = (route: string): string => route.replace(/:[a-z_]+/g, (name) => VALUES[name]!);

/** The paths beside a route: each must get what an unknown path gets, unless the recording says otherwise. */
const BESIDE: readonly (readonly [string, (path: string) => string])[] = [
  ["a trailing slash", (path) => `${path}/`],
  ["a longer path", (path) => `${path}/extra`],
  ["a longer last word", (path) => `${path}x`],
  ["the path above it", (path) => path.split("/").slice(0, -1).join("/")],
  ["upper case", (path) => path.toUpperCase()],
  ["a capital first letter", (path) => path[0]!.toUpperCase() + path.slice(1)],
  ["an encoded slash", (path) => path.includes("/") ? path.replace("/", "%2F") : `${path}%2Fextra`],
  ["an encoded backslash", (path) => path.includes("/") ? path.replace("/", "%5c") : `${path}%5cextra`],
  ["a double slash", (path) => path.includes("/") ? path.replace("/", "//") : `/${path}`],
  ["a way up", (path) => `${path}/../auth`],
  ["an encoded way up", (path) => `${path}/%2e%2e/auth`],
  ["an encoded first letter", (path) => `%${path.charCodeAt(0).toString(16)}${path.slice(1)}`],
  ["a query", (path) => `${path}?x=1`],
  ["a line break", (path) => `${path}\n`],
  ["a space", (path) => `${path}%20`],
];

/** Paths no route is made from: unknown ones, words every object answers to, and a panel ID one letter too short or long. */
const STRAY = [
  "", "nothing-here", "constructor", "__proto__", "prototype", "toString", "hasOwnProperty", "api/session", "local/session",
  "machines/local/nothing-here", "machines/local/pane/other", "machines/local/fs/file", "machines/local/system", "machines/local/runtime/move",
  "pane", "pane/", "pane/other", "tab/other", "workspace/other", "workspace/diff", "workspace/diff/", "workspace/diff/other", "workspace/git", "workspace/git/other",
  "workspace/github", "workspace/github/other", "workspace/pr/other", "workspace/prs/other", "worktree/other", "fs", "fs/", "fs/other", "session-other", "sessions", "sessions/other",
  "agent/other", "agents-other", "agents/other", "integrations-other", "integrations/other", "layout/other", "commands", "commands/other", "delegations/other",
  "plugin/other", "plugins/other", "usage/other", "relay/other", "runtime/other", "runtime/move/other", "runtime/move-all", "fleet",
  ...RETIRED, "account/other",
  ...[7, 8, 64, 65].flatMap((length) => [`browser-panels/${"p".repeat(length)}`, `browser-panels/${"p".repeat(length)}/control`]),
  "browser-panels/bp.0123456789", `browser-panels/${PANEL}/other`, `browser-panels/${PANEL}/control/other`,
] as const;

const device = { id: "d1", label: "Phone", role: "watch" as const };
const watching: Access = { level: "full", role: "watch", via: "device", device };
const watcher = new PermissionManager(watching, { loopback: false, forwarded: false, portalRecheckMs: undefined, untilRefused: undefined });
const watched = (pathname: string, target: HostTarget): string =>
  watcher.refusal(pathname, "GET", target, { bridgeAuthorized: false, funnel: false, provisional: false })?.code ?? "read";

/** `GET HEAD: this | POST: that`: the methods in order under each answer, the answer alone when all have one. */
function byMethod(answers: readonly (readonly [string, string])[]): string {
  const methods = new Map<string, string[]>();
  for (const [method, answer] of answers) methods.set(answer, [...methods.get(answer) ?? [], method]);
  return methods.size === 1 ? [...methods.keys()][0]! : [...methods].map(([answer, under]) => `${under.join(" ")}: ${answer}`).join(" | ");
}

function lists(path: string): string {
  const to = (id: string): HostTarget & { kind: "machines" } => machineRoute(`/api/machines/${id}/${path}`);
  // with the account on, and off: only one path is asked by method, and only with it on
  const kinds = [true, false].map((account) => byMethod(METHODS.map((method) => [method, forwardKind(to(PC), method, account) ?? "no"] as const)));
  const panel = byMethod(METHODS.map((method) => {
    const request = pcPanelRequest(path, method);
    return [method, request === null || request === "refused" ? request ?? "no" : `${request.route}${request.person ? " by a person" : ""}${request.control ? " as a control" : ""}`] as const;
  }));
  const local = to("local").localPath;
  const watch = [watched(`/api/${path}`, { kind: "host" }), watched(`/api/machines/local/${path}`, to("local")), watched(`/api/machines/${PC}/${path}`, to(PC))];
  return [
    `pc=${kinds[0] === kinds[1] ? kinds[0] : `(${kinds[0]}, with no account ${kinds[1]})`}`, `local=${local === null ? "no" : local === `/api/${path}` ? "yes" : local}`,
    `held=${to(PC).timeoutSeconds}`, `slow=${slowMachinePath(path) ? "yes" : "no"}`,
    `watch=${watch.join("/")}`, `hub=${proxyReadNeedsDrive(path) ? "read_only" : "read"}`, `panel=${panel === "no" ? panel : `(${panel})`}`,
  ].join(" ");
}

const CALLERS = ["owner", "guest", "watch"] as const;
type Caller = (typeof CALLERS)[number];
let sent: string | null = null;
let wait = "unlimited";

/** Another PC that answers everything with an empty object, and what it was asked. */
function anotherPc(): void {
  spyOn(AbortSignal, "timeout").mockImplementation((ms) => { wait = `${ms / 1000}s`; return new AbortController().signal; });
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL) => {
    sent = new URL(input).pathname.replace(/^\/api\//, "");
    return Response.json({});
  }) as typeof fetch);
}
const manager = {
  endpoint: () => ({ url: "http://pc.invalid", token: "t" }), kindOf: () => "relay", list: () => [{ id: PC, kind: "relay" }],
  trackTerminal: () => () => {}, refreshAfterMove: () => () => {}, moveOfferSoon: () => {}, retryNow: () => {},
} as unknown as MachineManager;

/** What becomes of a request for `path` of another PC; `route`: the route it was made from, when it was not that one. */
async function hub(path: string, method: string, caller: Caller, route = path): Promise<string> {
  sent = null;
  wait = "unlimited";
  const response = await handleMachineRequest(new Request(`https://app.example/api/machines/${PC}/${path}`, {
    method, headers: { origin: "https://app.example", "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
  }), manager, { readOnly: caller === "watch", owner: caller === "owner", accountOpensAll: true, person: true });
  const to = sent as string | null;
  if (to !== null) return `sent ${wait}${path === to ? "" : ` as ${to === route ? "the route" : to}`}`;
  const { error } = await response.json() as { error: { code: string } };
  return `${response.status} ${error.code}`;
}
/** The callers under each answer that is not the one any other path gets. */
async function hubLines(path: string, unknown?: ReadonlyMap<Caller, string>): Promise<string[]> {
  const callers = new Map<string, Caller[]>();
  for (const caller of CALLERS) {
    const answers: [string, string][] = [];
    for (const method of METHODS) answers.push([method, await hub(path, method, caller)]);
    const line = byMethod(answers);
    if (line !== unknown?.get(caller)) callers.set(line, [...callers.get(line) ?? [], caller]);
  }
  return [...callers].map(([line, who]) => `  hub    ${who.join(" ")}: ${line}`);
}

const TOKEN = "route-answers-token";
async function server(context: ServerContext, path: string, method: string): Promise<string> {
  const origin = `http://127.0.0.1:${context.port}`;
  const request = new Request(`${origin}/api/${path}`, {
    method, headers: { host: new URL(origin).host, origin, authorization: `Bearer ${TOKEN}`, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
  });
  const response = await handleRequest(request, context);
  if (response === undefined) return "upgraded";
  const text = await response.text();
  const allow = response.headers.get("allow");
  let error: { code?: string; message?: string } | undefined;
  try { error = (JSON.parse(text) as { error?: typeof error }).error; } catch { /* an answer that is no refusal */ }
  const { pathname } = new URL(request.url);
  return `${response.status}${error ? ` ${error.code} "${error.message?.replaceAll(pathname, "<path>").replaceAll("\n", " ")}"` : ""}${allow === null ? "" : ` allow=${allow}`}`;
}

/** The routes that take a GET, but for those with a parameter: whether a value fits one is the server's to say. */
const GETS = new Set(Object.entries(SERVED).filter(([route, methods]) => !route.includes(":") && (methods === "*" || methods.split(" ").includes("GET"))).map(([route]) => `/api/${route}`));
const isGet = (path: string): boolean => GETS.has(new URL(`http://localhost/api/${path}`).pathname);

const withServer = (run: (context: ServerContext) => Promise<void>): Promise<void> =>
  withTestServer({ token: TOKEN, tailscaleOwner: null, machines: true, sidecar: false, accountService: { url: "off" } }, ({ context }) =>
    run({ ...context, requestIP: () => ({ address: "127.0.0.1" }), timeout: () => {}, upgrade: () => false }));

afterEach(() => { mock.restore(); });

it("answers every route, every method it does not take and every path beside it as recorded", async () => {
  const routes = Object.entries(SERVED).map(([route, methods]) => ({ route, methods, path: asked(route) }));
  const OTHER = "nothing-here";
  const other = lists(OTHER);
  const listLine = (path: string): string[] => lists(path) === other ? [] : [`  lists  ${lists(path)}`];
  // another PC's answers first, on their own: the stand-in for `fetch` is gone before a real server runs
  anotherPc();
  const otherHub = await hubLines(OTHER);
  const unknown = new Map<Caller, string>();
  for (const line of otherHub) {
    const [who, answer] = [line.slice(9, line.indexOf(":")), line.slice(line.indexOf(":") + 2)];
    for (const caller of CALLERS) if (who.split(" ").includes(caller)) unknown.set(caller, answer);
  }
  const hubs = new Map<string, string[]>();
  for (const path of [...routes.map((route) => route.path), ...STRAY]) hubs.set(path, await hubLines(path, unknown));
  const besides = new Map<string, string[]>();
  for (const { route, path } of routes) {
    const answers: string[] = [];
    for (const [, make] of BESIDE) {
      const beside = make(path);
      answers.push(`${lists(beside)} | hub GET ${await hub(beside, "GET", "owner", path)}, POST ${await hub(beside, "POST", "owner", path)}`);
    }
    besides.set(route, answers);
  }
  mock.restore();

  const out: string[] = [];
  const numbers = new Map<string, number>();
  const number = (answer: string): number => {
    if (!numbers.has(answer)) numbers.set(answer, numbers.size + 1);
    return numbers.get(answer)!;
  };
  await withServer(async (context) => {
    const get = (path: string): Promise<string> | string => isGet(path) ? "a route" : server(context, path, "GET");
    out.push("(any other path)", `  lists  ${other}`, ...otherHub, `  GET    ${await get(OTHER)}`);
    for (const { route, methods, path } of routes) {
      out.push("", `${route}  ${methods}`, ...listLine(path), ...hubs.get(path)!);
      const wrong: [string, string][] = [];
      for (const method of METHODS) if (methods !== "*" && !methods.split(" ").includes(method)) wrong.push([method, await server(context, path, method)]);
      if (wrong.length > 0) out.push(`  wrong  ${byMethod(wrong)}`);
      const beside: number[] = [];
      for (const [at, [, make]] of BESIDE.entries()) beside.push(number(`${besides.get(route)![at]!} | server GET ${await get(make(path))}`));
      out.push(`  beside ${beside.join(" ")}`);
    }
    out.push("", "No route has these paths:");
    for (const path of STRAY) out.push("", JSON.stringify(path), ...listLine(path), ...hubs.get(path)!, `  GET    ${await get(path)}`);
  });
  out.push("", "Beside a route, in this order:", ...BESIDE.map(([name], at) => `  ${at + 1} ${name}`), "", "The answers by their number:", ...[...numbers].map(([answer, at]) => `  ${at} ${answer}`), "");
  const now = out.join("\n");
  if (process.env["OVIS_RECORD_ROUTES"] === "1") await Bun.write(RECORD, now);
  expect(now).toBe(await Bun.file(RECORD).text());
}, 60_000);

it("refuses a panel ID that is none, whatever is asked of it, before it looks for a panel", () => withServer(async (context) => {
  const answers = async (id: string): Promise<string[]> => {
    const all: string[] = [];
    for (const under of ["", "/control", "/control/input", "/control/hand-back", "/control/act", "/display"]) {
      for (const method of METHODS) all.push(await server(context, `browser-panels/${id}${under}`, method));
    }
    return all;
  };
  const refused = new Array(6 * METHODS.length).fill(`404 not_found "not found"`);
  for (const id of ["p".repeat(7), "p".repeat(65), "bp.0123456789", "bp%2e0123456789", "bp%2F0123456789", "bp%5c0123456789", "bp%200123456789", "bp:0123456789"]) {
    expect([id, await answers(id)]).toEqual([id, refused]);
  }
  for (const id of ["p".repeat(8), "p".repeat(64)]) expect(await answers(id)).not.toContain(`404 not_found "not found"`);
}), 60_000);

it("answers a retired path as one there never was, whatever the method", () => withServer(async (context) => {
  for (const path of RETIRED) for (const method of METHODS) {
    expect([method, path, await server(context, path, method)]).toEqual([method, path, `404 not_found "unknown endpoint <path>"`]);
  }
}), 60_000);
