import { beforeEach, expect, it } from "bun:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { Alert } from "../../../packages/wire/v1.ts";

interface Shown { title: string; body: string; tag: string; silent: boolean; actions?: { action: string; title: string }[]; data: { mark?: string }; closed: boolean }
type Handler = (event: object) => void;

/** The worker in a browser that shows what it is told, as Chrome does: one alert for each tag, which a handle from before closes too. */
let shown: Shown[], handlers: Record<string, Handler>, pages: { url: string; visibilityState: string; focused: boolean; heard: unknown[]; postMessage(said: unknown): void; focus(): Promise<void> }[], opened: string[], begun: (typeof pages)[number] | Promise<(typeof pages)[number]> | undefined, asked: { path: string; body: Record<string, unknown> }[], answer: () => Response | Promise<Response>, told: object | null, turn: Promise<unknown>, keeping: Promise<unknown>, kept: string[], files: Map<string, Response>, speed: number;
const source = await Bun.file(join(import.meta.dir, "sw.js")).text();

beforeEach(() => {
  [shown, handlers, pages, opened, asked, told, turn, keeping, kept, files, speed, answer] = [[], {}, [], [], [], null, Promise.resolve(), Promise.resolve(), [], new Map(), Infinity, () => Response.json({ request: "r", result: "delivered" })];
  const standing = (): Shown[] => shown.filter(({ closed }) => !closed);
  const self = {
    skipWaiting: async () => {},
    addEventListener: (name: string, handler: Handler) => { handlers[name] = handler; },
    clients: { matchAll: async () => pages, openWindow: async (url: string) => { opened.push(url); return begun; } },
    registration: {
      pushManager: { subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) => ({ toJSON: () => ({ endpoint: "https://push/new", keys: { auth: `for ${applicationServerKey}` } }) }) },
      getNotifications: async ({ tag }: { tag?: string } = {}) => standing().filter((one) => tag === undefined || one.tag === tag).map((one) => ({ ...one, close: () => { for (const now of standing()) if (now.tag === one.tag) now.closed = true; } })),
      showNotification: async (title: string, options: Omit<Shown, "title">) => {
        for (const old of standing()) if (old.tag === options.tag) old.closed = true;
        shown.push({ ...options, title, closed: false });
      },
    },
  };
  const at = (of: string | Request): string => new URL(typeof of === "string" ? of : of.url, "https://pc").pathname;
  const ask = async (what: string | Request, { body }: { body?: string } = {}): Promise<Response> => { asked.push({ path: typeof what === "string" ? what : at(what), body: JSON.parse(body ?? "null") as Record<string, unknown> }); return answer(); };
  const cache = {
    match: async (of: string | Request) => at(of) === "/v1/alerts" ? told && Response.json(told) : files.get(at(of))?.clone(),
    put: (of: string | Request, file: Response) => { kept.push(at(of)); files.set(at(of), file); return keeping; },
    keys: async () => [...files.keys()].map((path) => ({ url: `https://pc${path}` })),
    delete: async (url: string) => files.delete(at(url)),
  };
  runInNewContext(source, { self, URL, Response, crypto, AbortController, clearTimeout, navigator: { locks: { request: async (_: string, work: () => Promise<unknown>) => turn = turn.then(work) } }, caches: { open: async () => cache }, location: { origin: "https://pc" }, fetch: ask, setTimeout: (go: () => void, ms: number) => setTimeout(go, ms / speed) });
});

const happen = async (name: string, event: object): Promise<void> => { let done: unknown; handlers[name]!({ ...event, waitUntil: (work: unknown) => { done = work; } }); await done; };
const push = (alert: Alert) => happen("push", { data: { json: () => alert } });
const tap = (at: number, action = "") => happen("notificationclick", { notification: { ...shown[at], close: () => { shown[at]!.closed = true; } }, action });
const standing = () => shown.filter(({ closed }) => !closed).map(({ tag, body }) => `${tag}: ${body}`);
const call = (tag: string, mark: string, since?: number): Alert => ({ kind: "call", since, language: "en", tag, mark, pane: tag, title: "Fix", text: `Run ${mark}?`, question: `q-${mark}`, buttons: [{ option: "0", label: "Yes" }, { option: "2", label: "No" }] });
/** Somebody opens these screens, and sees this. */
const visit = async () => await (await new Promise<Response>((given) => { void happen("fetch", { request: { method: "GET", mode: "navigate", url: "https://pc/" }, respondWith: given }); })).text();
const over = (tag: string, mark: string): Alert => ({ kind: "over", language: "en", tag, mark });
/** What a window was told of where to go. That an alert came is no word of that. */
const led = ({ heard }: { heard: unknown[] }) => heard.filter((said) => "open" in (said as object)) as Record<string, unknown>[];

it("has what changes something at the PC go past it, and is put in also where a browser cannot do that", async () => {
  const routes: unknown[] = [];
  await happen("install", { addRoutes: async (all: unknown[]) => { routes.push(...all); } });
  expect(routes).toEqual(["POST", "PUT", "PATCH", "DELETE"].map((requestMethod) => ({ condition: { requestMethod }, source: "network" })));
  await happen("install", {});
  await happen("install", { addRoutes: async () => { throw new TypeError("It knows no methods"); } });
});

it("takes back only the call that is over, and shows a push that would leave nothing a word of its own for a while", async () => {
  await push(call("a", "1"));
  await push(call("b", "2"));
  await push(over("a", "1"));
  expect(standing()).toEqual(["b: Run 2?"]);
  // the pane asks something else already, and the word of the first comes late
  await push(call("b", "3"));
  await push(over("b", "2"));
  expect(standing()).toEqual(["b: Run 3?"]);
  await push(over("b", "3"));
  // the browser finds something there when the push is over, and it goes away by itself
  expect(standing()).toEqual(["b: Answered elsewhere."]);
  await Bun.sleep(5);
  expect(standing()).toEqual([]);
  expect(shown.at(-1)).toMatchObject({ title: "Fix", body: "Answered elsewhere.", silent: true });
  // also where the person had wiped the call away
  await push(over("c", "9"));
  await Bun.sleep(5);
  expect(shown.at(-1)).toMatchObject({ body: "Answered elsewhere.", tag: "c", closed: true });
});

it("answers with the button's option, the same request again where nobody replied, and says so when it did not arrive", async () => {
  await push(call("a:1", "1"));
  expect(shown[0]!.actions).toEqual([{ action: "0", title: "Yes" }, { action: "2", title: "No" }]);
  let tries = 0;
  answer = () => { if (++tries === 1) throw new Error("offline"); return Response.json({ request: "r", result: "delivered" }); };
  await tap(0, "2");
  expect(asked).toEqual([1, 2].map(() => ({ path: "/v1/panes/a%3A1/answer", body: { request: asked[0]!.body["request"], question: "q-1", options: ["2"], text: null } })));
  expect(standing()).toEqual([]);
  await push(call("a", "2"));
  answer = () => Response.json({ request: "r", result: "gone", now: null });
  await tap(1, "0");
  expect(standing()).toEqual(["a: The question changed or was answered already. Tap to see it."]);
  expect(asked).toHaveLength(3);
  // somebody else answered in the PC's place
  await push(call("b", "3"));
  answer = () => new Response("<h1>Sign in</h1>");
  await tap(3, "0");
  expect(standing().at(-1)).toBe("b: The answer may not have arrived. Tap to see the question.");
});

it("leads to the second of two alerts that are tapped one right after the other, though the window comes to the front for the first one later", async () => {
  const comes: (() => void)[] = [], heard: unknown[] = [];
  pages = [{ url: "https://pc/pane/z", visibilityState: "hidden", focused: false, heard, postMessage(said: unknown) { heard.push(said); }, focus: () => new Promise<void>((done) => { comes.push(done); }) }];
  await push(call("a", "1"));
  await push(call("b", "2"));
  const first = tap(0), second = tap(1);
  while (comes.length < 2) await Bun.sleep(1);
  comes[1]!();
  await second;
  comes[0]!();
  await first;
  expect(led({ heard }).at(-1)).toMatchObject({ open: "/pane/b" });
  expect(opened).toEqual([]);
});

it("opens the pane in the window that is there, and never in one of today's Ovis", async () => {
  const page = (url: string) => ({ url, visibilityState: "hidden", focused: false, heard: [] as unknown[], postMessage(said: unknown) { this.heard.push(said); }, focus: async () => {} });
  pages = [page("https://pc/?settings=agents&today=1")];
  await push(call("a", "1"));
  answer = () => new Response(null, { status: 204 });
  await tap(0);
  expect(opened).toEqual(["/pane/a"]);
  // an app that was ended starts at its first page all the same, and looks here
  expect(await files.get("/~tapped")!.json()).toEqual({ open: "/pane/a", at: expect.any(Number) });
  // sent while nothing was counted, a tap on it is told nobody
  expect(asked).toEqual([]);
  // the phone may say which page that is, which had looked there too early
  for (const [url, heard] of [["https://pc/", 1], ["https://pc/pane/a", 0]] as const) {
    const one = begun = page(url);
    await push(call("a", url));
    await tap(shown.length - 1);
    expect([url, one.heard.length]).toEqual([url, heard]);
  }
  // another alert is tapped before the browser hands that page over: it goes there, and is not led back
  const { promise, resolve } = Promise.withResolvers<(typeof pages)[number]>(), late = page("https://pc/pane/b");
  begun = promise;
  await push(call("a", "slow"));
  const first = tap(shown.length - 1);
  while (opened.length < 4) await Promise.resolve();
  pages.push(late);
  await push(call("b", "next"));
  await tap(shown.length - 1);
  resolve(late);
  await first;
  expect(led(late).map((said) => said["open"])).toEqual(["/pane/b", "/pane/b"]);
  pages.pop();
  begun = undefined;
  [opened, shown] = [["/pane/a"], shown.slice(0, 1)];
  pages.push(page("https://pc/pane/b"));
  await push(call("a", "2", 4));
  await tap(1);
  expect(asked).toEqual([{ path: "/v1/alerts/opened", body: { since: 4 } }]);
  expect([opened.length, pages[0]!.heard.length, led(pages[1]!)[0]]).toEqual([1, 0, { open: "/pane/a", type: "select-pane", pane_id: "a", machine_id: "local", workspace_id: null, view: "chat" }]);
  // one of another PC opens and is answered there
  await push({ ...call("b a", "3"), pc: "b", pane: "a" } as Alert);
  await tap(2);
  await tap(2, "0");
  expect([(pages[1]!.heard.at(-1) as { open: string }).open, asked.at(-1)?.path]).toEqual(["/pc/b/pane/a", "/pc/b/v1/panes/a/answer"]);
  // and one for a page that an agent handed over in that page
  await push({ kind: "call", language: "en", tag: "b a", mark: "page 1", pc: "b", pane: "a", title: "Apply", text: "“Press Apply”", page: true });
  await tap(shown.length - 1);
  expect(pages[1]!.heard.at(-1)).toMatchObject({ open: "/pc/b/pane/a/web/-" });
});

it("tells the PC the new address a browser gave this device, with the wishes it had, and nothing where alerts are off", async () => {
  answer = () => Response.json({ key: "k" });
  await happen("pushsubscriptionchange", {});
  expect(asked).toEqual([]);
  told = { endpoint: "https://push/old", keys: { auth: "old" }, language: "ko" };
  await happen("pushsubscriptionchange", {});
  expect(asked.at(-1)).toEqual({ path: "/v1/alerts", body: { endpoint: "https://push/new", keys: { auth: "for k" }, language: "ko" } });
  // a page turns them off, and the worker is next
  asked = [];
  turn = turn.then(() => { told = null; });
  await happen("pushsubscriptionchange", {});
  expect(asked).toEqual([]);
});

it("gives the page a file as it comes, and does not hold it back until it is kept", async () => {
  let written!: () => void, given: Promise<Response> | undefined;
  keeping = new Promise<void>((done) => { written = done; });
  answer = () => new Response("code");
  const work = happen("fetch", { request: new Request("https://pc/next/assets/a.js"), respondWith: (response: Promise<Response>) => { given = response; } });
  expect(await (await given!).text()).toBe("code");
  expect(kept).toEqual(["/next/assets/a.js"]);
  written();
  await work;
});

/** A page of one version of the client, which names these files. */
const page = (...names: string[]) => new Response(names.map((name) => `<script src="/next/assets/${name}"></script>`).join(""), { headers: { "content-type": "text/html" } });
const GONE = () => new Response(null, { status: 502 });
const isPage = () => asked.at(-1)!.path === "/";
const keptPage = async () => await files.get("/~screens")!.clone().text();

it("keeps a page once it says that it stands, two files at a time and none that is here, goes on where the PC went away, and lets go of those of the one before", async () => {
  let now = 0, most = 0, names = ["a.js"], left = 5;
  answer = async () => {
    const { path } = asked.at(-1)!, comes = left-- > 0;
    if (isPage()) return comes ? page(...names) : GONE();
    most = Math.max(most, now += 1);
    await Bun.sleep(1);
    now -= 1;
    if (!comes || path.endsWith("/lost.js")) return GONE();
    if (path.endsWith("/cut.js")) return new Response(new ReadableStream({ start: (line) => { line.enqueue(new Uint8Array(3)); line.error(new Error("cut")); } }));
    return path.endsWith("/none.js") ? new Response(null, { status: 404 }) : new Response(path.endsWith("/a.js") ? '"./engine-1.wasm" "./1.js" "./2.js" "./3.js" "./4.js" "./diagram-1.js"' : path.endsWith("/b.js") ? '"./lost.js" "./cut.js" "./5.js"' : "");
  };
  const keep = async () => { asked = []; await happen("message", { data: { keep: "/" } }); while (now) await Bun.sleep(1); return asked.map(({ path }) => path.split("/").at(-1)); };
  // at a first visit it opens without a connection as soon as its own files are here
  expect((await keep()).slice(0, 6)).toEqual(["", "a.js", "1.js", "2.js", "3.js", "4.js"]);
  expect(await keptPage()).toMatch(/a\.js.* $/);
  left = 99;
  // the engine of the terminals is the last, and what few ever need waits until they do
  expect(await keep()).toEqual(["", "4.js", "engine-1.wasm"]);
  expect([await keep(), most]).toEqual([[""], 2]);
  // one that is opened is not read once more for that
  await visit();
  expect(await keep()).toEqual([]);
  expect(await keep()).toEqual([""]);
  // the page of the next version takes the place of this one once its files are here, but for those that alone are not to be had
  names = ["b.js"];
  left = 1;
  await keep();
  expect(await keptPage()).toContain("a.js");
  left = 99;
  await keep();
  expect([...files.keys()]).toEqual(["/~screens", "/next/assets/b.js", "/next/assets/5.js"]);
  // without a file of its own a page is none to keep
  names = ["b.js", "none.js"];
  await keep();
  expect(await keptPage()).not.toContain("none.js");
  files.clear();
  await keep();
  expect(files.has("/~screens")).toBe(false);
});

it("shows the page that is kept where the PC is off or slow, one that is not all here only once it is as good as off, and none for good that never says that it stands", async () => {
  let there = (): Response | Promise<Response> => GONE();
  answer = async () => { const what = isPage() ? there : () => new Response(""); await Bun.sleep(4); return what(); };
  // a second is a thousandth of one
  speed = 1_000;
  files.set("/~screens", page("a.js"));
  expect(await visit()).toContain("a.js");
  there = () => page("b.js");
  expect(await visit()).toContain("a.js");
  while (!(await keptPage()).includes("b.js")) await Bun.sleep(1);
  files.set("/~screens", new Response(`${await page("a.js").text()} `));
  expect(await visit()).toContain("b.js");
  there = () => new Promise(() => {});
  expect(await visit()).toContain("a.js");
});

it("drops old woff2 fonts when a new page is kept, keeps those named by the new page's files, and prefetches none", async () => {
  const assets: Record<string, string> = {
    "/next/assets/b.css": '@font-face{src:url(/next/assets/mono-2.woff2)}',
    "/next/assets/b.js": '"./font-2.css" "./maths-2.js"',
    "/next/assets/font-2.css": '@font-face{src:url("./sans-2.woff2")}@font-face{src:url(/next/assets/unfetched-2.woff2)}',
  };
  answer = () => isPage() ? page("b.css", "b.js") : new Response(assets[asked.at(-1)!.path] ?? "");
  // previously cached files from an older version plus already-used fonts of the new version
  for (const path of ["/next/assets/old-mono.woff2", "/next/assets/old-sans.woff2", "/next/assets/old-katex.woff2", "/next/assets/mono-2.woff2", "/next/assets/sans-2.woff2", "/next/assets/katex-2.woff2"]) {
    files.set(path, new Response("font"));
  }
  // a LARGE chunk already cached from an earlier visit whose fonts still belong to this page
  files.set("/next/assets/maths-2.js", new Response('url(/next/assets/katex-2.woff2)'));
  files.set("/~screens", page("a.js"));

  await happen("message", { data: { keep: "/" } });

  // no woff2 file was prefetched
  expect(asked.some(({ path }) => path.endsWith(".woff2"))).toBe(false);
  // old woff2 files are gone; current woff2 files (from html css, font css, and cached maths chunk) stay
  expect([...files.keys()].sort()).toEqual([
    "/next/assets/b.css",
    "/next/assets/b.js",
    "/next/assets/font-2.css",
    "/next/assets/katex-2.woff2",
    "/next/assets/maths-2.js",
    "/next/assets/mono-2.woff2",
    "/next/assets/sans-2.woff2",
    "/~screens",
  ]);
});
