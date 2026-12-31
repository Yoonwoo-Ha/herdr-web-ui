import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInThisContext } from "node:vm";

import { stampServiceWorker, withNewScreens } from "./service-worker-build.ts";

const publicDir = join(import.meta.dir, "../apps/web/public");

/** Runs `source` with these in the place of what a worker has of its own. */
function start(source: string, given: Record<string, unknown>): void {
  (runInThisContext(`(function (${Object.keys(given).join(", ")}) {${source}\n})`) as (...values: unknown[]) => void)(...Object.values(given));
}

function serviceWorkerFetch(): (request: { method: string; url: string; mode: string }) => boolean {
  const listeners = new Map<string, (event: unknown) => void>();
  const self = { location: { origin: "https://app.test" }, addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) };
  const caches = { match: async () => new Response("cached"), open: async () => ({ match: async () => undefined, put: async () => undefined }) };
  const fetch = async () => new Response("network");
  start(readFileSync(join(publicDir, "sw.js"), "utf8"), { self, caches, fetch });
  const listener = listeners.get("fetch")!;
  return (request) => {
    let answered = false;
    listener({ request, respondWith: () => { answered = true; }, waitUntil: () => undefined });
    return answered;
  };
}

describe("installed app", () => {
  it("leaves the screen orientation to the device's rotation lock", () => {
    // Chrome for Android before mid-2026 ran an `orientation: "any"` app full-sensor,
    // rotating it even with auto-rotate off; no orientation follows the system setting
    const manifest = JSON.parse(readFileSync(join(publicDir, "manifest.webmanifest"), "utf8")) as Record<string, unknown>;
    expect(manifest["orientation"]).toBeUndefined();
  });

  it("rereads the web manifest from the network while static assets stay cache-first", () => {
    const answers = serviceWorkerFetch();
    const get = (path: string) => ({ method: "GET", url: `https://app.test${path}`, mode: "no-cors" });
    expect(answers(get("/manifest.webmanifest"))).toBe(false);
    expect(answers(get("/icons/icon-192.png?v=sheep2"))).toBe(true);
    expect(answers(get("/assets/index-abc123.js"))).toBe(true);
  });
});

type WorkerRequest = { method: string; url: string; mode: string };

const FILES = /const FILES = "([^"]+)"/.exec(readFileSync(join(publicDir, "sw.js"), "utf8"))![1]!;

type Kept = { body: string; type: string | null };
const kept = (entry: Kept): Response => new Response(entry.body, entry.type ? { headers: { "content-type": entry.type } } : undefined);

function serviceWorker(stored: Record<string, Record<string, string | Kept>>, source = readFileSync(join(publicDir, "sw.js"), "utf8")) {
  const origin = "https://app.test";
  const keyOf = (request: string | WorkerRequest): string => (typeof request === "string" ? request : request.url.slice(origin.length));
  const store = new Map(Object.entries(stored).map(([name, entries]) =>
    [name, new Map(Object.entries(entries).map(([key, entry]) => [key, typeof entry === "string" ? { body: entry, type: null } : entry]))]));
  const cacheOf = (entries: Map<string, Kept>) => ({
    keys: async () => [...entries.keys()].map((key) => ({ url: `${origin}${key}` })),
    match: async (request: string | WorkerRequest) => (entries.has(keyOf(request)) ? kept(entries.get(keyOf(request))!) : undefined),
    put: async (request: string | WorkerRequest, response: Response) => {
      await disk.ready;
      entries.set(keyOf(request), { body: await response.text(), type: response.headers.get("content-type") });
    },
    delete: async (request: string | WorkerRequest) => entries.delete(keyOf(request)),
  });
  const caches = {
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      return cacheOf(store.get(name)!);
    },
    // every cache, oldest first, as the browser's does
    match: async (request: string | WorkerRequest) => {
      for (const entries of store.values()) if (entries.has(keyOf(request))) return kept(entries.get(keyOf(request))!);
      return undefined;
    },
  };
  const disk = { ready: Promise.resolve() as Promise<void> };
  const network = { online: true, shell: "shell", status: 200, fetched: [] as string[], gone: new Set<string>(), goneAs: "404" as "404" | "shell" };
  const fetch = async (request: WorkerRequest) => {
    if (!network.online) throw new TypeError("Failed to fetch");
    network.fetched.push(keyOf(request));
    const page = () => new Response(network.shell, { status: network.status, headers: { "content-type": "text/html; charset=utf-8" } });
    const response = request.mode === "navigate" ? page()
      : !network.gone.has(keyOf(request)) ? new Response(`network ${keyOf(request)}`)
      : network.goneAs === "shell" ? page() : new Response(null, { status: 404 });
    // a same-origin answer, which is all the worker keeps
    Object.defineProperty(response, "type", { value: "basic" });
    return response;
  };
  const listeners = new Map<string, (event: unknown) => void>();
  const self = { location: { origin }, registration: { scope: `${origin}/` }, clients: { claim: async () => undefined }, skipWaiting: () => undefined, addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) };
  start(source, { self, caches, fetch });
  const fire = (type: string, event: Record<string, unknown> = {}): { answer: Promise<Response> | undefined; kept: () => Promise<void> } => {
    let answer: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    listeners.get(type)!({ ...event, respondWith: (response: Promise<Response>) => { answer = response; }, waitUntil: (work: Promise<unknown>) => { waits.push(work); } });
    const kept = async (): Promise<void> => { for (let seen = -1; seen !== waits.length;) { seen = waits.length; await Promise.all(waits); } };
    return { answer, kept };
  };
  const dispatch = async (type: string, event: Record<string, unknown> = {}): Promise<Response | undefined> => {
    const { answer, kept } = fire(type, event);
    const response = await answer;
    await kept();
    return response;
  };
  const text = async (request: WorkerRequest): Promise<string | null> => {
    // a rejected answer is what the page sees as a network error
    const response = await dispatch("fetch", { request }).catch(() => undefined);
    const body = response === undefined || response.type === "error" ? null : await response.text();
    await new Promise((done) => setTimeout(done, 0));
    return body;
  };
  return {
    network,
    disk,
    fire: (path = "/") => fire("fetch", { request: { method: "GET", url: `${origin}${path}`, mode: "navigate" } }),
    names: () => [...store.keys()],
    entries: (name: string) => [...(store.get(name)?.keys() ?? [])],
    update: async () => { await dispatch("install"); await dispatch("activate"); },
    navigate: (path = "/") => text({ method: "GET", url: `${origin}${path}`, mode: "navigate" }),
    get: (path: string) => text({ method: "GET", url: `${origin}${path}`, mode: "no-cors" }),
    ask: (path: string) => fire("fetch", { request: { method: "GET", url: `${origin}${path}`, mode: "no-cors" } }),
  };
}

describe("a service worker under a new cache name", () => {
  const sw = readFileSync(join(publicDir, "sw.js"), "utf8");
  const current = /const CACHE_NAME = "([^"]+)"/.exec(sw)![1]!;
  const before = "herdr-web-ui-v3-ram";
  const old = () => ({ [before]: { "/": "old shell", "/assets/index-old.js": "old bundle", "/assets/PretendardVariable.subset.91-old.woff2": "old chunk" } });

  it("starts offline from the shell and the files the worker before it kept", async () => {
    expect(current).not.toBe(before);
    const worker = serviceWorker(old());
    await worker.update();
    worker.network.online = false;
    expect(await worker.navigate()).toBe("old shell");
    expect(await worker.get("/assets/index-old.js")).toBe("old bundle");
    expect(await worker.get("/assets/PretendardVariable.subset.91-old.woff2")).toBe("old chunk");
    expect(worker.network.fetched).toEqual([]);
    expect(worker.names()).toContain(before);
  });

  it("drops that cache once its own holds a shell, and carries over only its typefaces", async () => {
    const worker = serviceWorker(old());
    await worker.update();
    worker.network.shell = "new shell";
    expect(await worker.navigate("/?pane=p_1")).toBe("new shell");
    expect(worker.names()).toEqual([current, FILES]);
    expect(worker.entries(current)).toEqual(["/"]);
    expect(worker.entries(FILES)).toEqual(["/assets/PretendardVariable.subset.91-old.woff2"]);
    expect(await worker.get("/assets/index-new.js")).toBe("network /assets/index-new.js");
    expect(worker.entries(current)).toEqual(["/", "/assets/index-new.js"]);
    worker.network.online = false;
    expect(await worker.navigate()).toBe("new shell");
    expect(await worker.get("/assets/index-new.js")).toBe("network /assets/index-new.js");
    expect(await worker.get("/assets/index-old.js")).toBeNull();
    expect(await worker.get("/assets/PretendardVariable.subset.91-old.woff2")).toBe("old chunk");
  });

  it("keeps the page and files of before when the PC hands out the new screens, for whoever goes back to an Ovis without them", async () => {
    const before = { "/": "old shell", "/assets/index-1.js": "1" };
    const worker = serviceWorker({ "ovis-v6-sheep-aaaaaaaaaaaa": before }, stampServiceWorker(sw, "bbbbbbbbbbbb", []).replace("const HAS_SCREENS = false;", "const HAS_SCREENS = true;"));
    await worker.update();
    worker.network.shell = '<script type="module" src="/next/assets/index-2.js"></script>';
    expect(await worker.navigate("/?today=1")).toBe(worker.network.shell);
    expect(worker.entries("ovis-v6-sheep-aaaaaaaaaaaa")).toEqual(expect.arrayContaining(Object.keys(before)));
    worker.network.online = false;
    expect(await worker.navigate("/?today=1")).toBe("old shell");
  });

  it("gives the page its shell without waiting for the copy to be kept", async () => {
    const worker = serviceWorker(old());
    await worker.update();
    worker.network.shell = "new shell";
    let written = (): void => undefined;
    worker.disk.ready = new Promise<void>((done) => { written = done; });
    const { answer, kept } = worker.fire();
    expect(await (await answer)!.text()).toBe("new shell");
    expect(worker.entries(current)).toEqual([]);
    expect(worker.names()).toContain(before);
    written();
    await kept();
    expect(worker.entries(current)).toEqual(["/"]);
    expect(worker.names()).toEqual([current, FILES]);
  });

  it("keeps a file the old cache answered while the new shell's copy was still being kept", async () => {
    const worker = serviceWorker(old());
    await worker.update();
    worker.network.shell = "new shell";
    let written = (): void => undefined;
    worker.disk.ready = new Promise<void>((done) => { written = done; });
    const { answer, kept } = worker.fire();
    expect(await (await answer)!.text()).toBe("new shell");
    const asked = worker.ask("/assets/index-old.js");
    expect(await (await asked.answer)!.text()).toBe("old bundle");
    written();
    await kept();
    await asked.kept();
    expect(worker.names()).toEqual([current, FILES]);
    expect(worker.entries(current)).toEqual(["/", "/assets/index-old.js"]);
    worker.network.online = false;
    expect(await worker.get("/assets/index-old.js")).toBe("old bundle");
  });

  it("keeps the old cache through a navigation the server refused", async () => {
    const worker = serviceWorker(old());
    await worker.update();
    worker.network.shell = "sign in";
    worker.network.status = 401;
    expect(await worker.navigate()).toBe("sign in");
    expect(worker.names()).toContain(before);
    expect(worker.entries(before)).toContain("/");
    worker.network.online = false;
    expect(await worker.navigate()).toBe("old shell");
  });

  it("leaves the new Ovis on the same address alone, so its page never becomes this app's shell", () => {
    const worker = serviceWorker(old());
    expect(["/next", "/next/pane/p", "/v1/events"].map((path) => worker.fire(path).answer)).toEqual([undefined, undefined, undefined]);
    expect(worker.fire("/nextcloud").answer).toBeDefined();
  });

  it("has no shell to give a device that never loaded the app online", async () => {
    const worker = serviceWorker({});
    await worker.update();
    worker.network.online = false;
    expect(await worker.navigate()).toBeNull();
  });
});

describe("a file the server no longer has", () => {
  const sw = readFileSync(join(publicDir, "sw.js"), "utf8");
  const current = /const CACHE_NAME = "([^"]+)"/.exec(sw)![1]!;

  for (const goneAs of ["404", "shell"] as const) {
    it(`is not kept when the server answers it with ${goneAs === "404" ? "a 404" : "its shell"}`, async () => {
      const worker = serviceWorker({});
      await worker.update();
      expect(await worker.navigate()).toBe("shell");
      worker.network.gone.add("/assets/katex-old.js");
      worker.network.goneAs = goneAs;
      await worker.get("/assets/katex-old.js");
      expect(worker.entries(current)).toEqual(["/"]);
      worker.network.gone.clear();
      expect(await worker.get("/assets/katex-old.js")).toBe("network /assets/katex-old.js");
      expect(worker.entries(current)).toEqual(["/", "/assets/katex-old.js"]);
    });
  }

  it("is not served from a shell an older worker kept under its URL", async () => {
    const worker = serviceWorker({ [current]: { "/": "shell", "/assets/katex-old.js": { body: "shell", type: "text/html; charset=utf-8" } } },
      stampServiceWorker(sw, "0123456789ab"));
    await worker.update();
    expect(await worker.get("/assets/katex-old.js")).toBe("network /assets/katex-old.js");
  });
});

describe("the page of the new screens in the hosted shell", () => {
  const sw = readFileSync(join(publicDir, "sw.js"), "utf8");
  const current = /const CACHE_NAME = "([^"]+)"/.exec(sw)![1]!, next = `/s/${"a".repeat(32)}/next/`;
  const stamped = (build: string): string => stampServiceWorker(sw, build, undefined, true);

  it("is kept beside today's, and each opens without a network", async () => {
    const worker = serviceWorker({}, stamped("aaaaaaaaaaaa"));
    await worker.update();
    const today = 'today\'s<meta name="ovis-next" content="1" />';
    worker.network.shell = today;
    await worker.navigate(`/s/${"a".repeat(32)}/`);
    // until the new one was here once, today's stands in for it
    worker.network.online = false;
    expect(await worker.navigate(next)).toBe(today);
    worker.network.online = true;
    worker.network.shell = "the new one";
    expect(await worker.navigate(next)).toBe("the new one");
    worker.network.online = false;
    expect(await worker.navigate(next)).toBe("the new one");
    expect(await worker.navigate(`/s/${"a".repeat(32)}/`)).toBe(today);
  });

  it("keeps that of 0.5.19 beside them too, and opens it without a network", async () => {
    const worker = serviceWorker({}, stamped("aaaaaaaaaaaa")), before = `/s/${"a".repeat(32)}/before/`;
    await worker.update();
    worker.network.shell = 'the first page<meta name="ovis-before" content="1" />';
    await worker.navigate(`/s/${"a".repeat(32)}/`);
    worker.network.shell = "that of 0.5.19";
    expect(await worker.navigate(before)).toBe("that of 0.5.19");
    worker.network.online = false;
    expect(await worker.navigate(before)).toBe("that of 0.5.19");
    expect(await worker.navigate(`/s/${"a".repeat(32)}/`)).toContain("the first page");
  });

  it("keeps the build before until both pages have come anew", async () => {
    const before = `${current}-aaaaaaaaaaaa`;
    const worker = serviceWorker({ [before]: { "/": "old", "/next/": "old new one" } }, stamped("bbbbbbbbbbbb"));
    await worker.update();
    worker.network.shell = '<meta name="ovis-next" content="1" />';
    await worker.navigate(`/s/${"a".repeat(32)}/`);
    expect(worker.names()).toContain(before);
    worker.network.online = false;
    expect(await worker.navigate(next)).toBe("old new one");
    worker.network.online = true;
    await worker.navigate(next);
    expect(worker.names()).not.toContain(before);
  });

  it("goes with the build before once a build has none", async () => {
    const before = `${current}-aaaaaaaaaaaa`, worker = serviceWorker({ [before]: { "/": "old", "/next/": "old new one" } }, stamped("bbbbbbbbbbbb"));
    await worker.update();
    await worker.navigate(`/s/${"a".repeat(32)}/`);
    expect(worker.names()).not.toContain(before);
  });
});

describe("a service worker of a new build", () => {
  const sw = readFileSync(join(publicDir, "sw.js"), "utf8");
  const current = /const CACHE_NAME = "([^"]+)"/.exec(sw)![1]!;

  it("drops every file of the build before once its own cache holds a shell", async () => {
    const first = serviceWorker({}, stampServiceWorker(sw, "aaaaaaaaaaaa"));
    await first.update();
    expect(await first.navigate()).toBe("shell");
    await first.get("/assets/index-a.js");
    await first.get("/assets/katex-a.js");
    expect(first.names()).toEqual([`${current}-aaaaaaaaaaaa`, FILES]);

    const kept = Object.fromEntries(first.names().map((name) => [name, Object.fromEntries(first.entries(name).map((key) => [key, `kept ${key}`]))]));
    const next = serviceWorker(kept, stampServiceWorker(sw, "bbbbbbbbbbbb"));
    await next.update();
    next.network.online = false;
    expect(await next.navigate()).toBe("kept /");
    next.network.online = true;
    next.network.shell = "new shell";
    expect(await next.navigate()).toBe("new shell");
    expect(next.names().sort()).toEqual([`${current}-bbbbbbbbbbbb`, FILES].sort());
    expect(next.entries(`${current}-bbbbbbbbbbbb`)).toEqual(["/"]);
  });

  it("retires the unstamped cache every release used to share", async () => {
    const worker = serviceWorker({ [current]: { "/": "old shell", "/assets/index-1.js": "1", "/assets/index-2.js": "2", "/assets/index-3.js": "3" } },
      stampServiceWorker(sw, "cccccccccccc"));
    await worker.update();
    worker.network.shell = "new shell";
    expect(await worker.navigate()).toBe("new shell");
    expect(worker.names()).toEqual([`${current}-cccccccccccc`, FILES]);
    expect(worker.entries(`${current}-cccccccccccc`)).toEqual(["/"]);
  });

  const shellB = '<script type="module" crossorigin src="/assets/index-b.js"></script><link rel="stylesheet" crossorigin href="/assets/index-b.css">';
  const before = () => ({ [`${current}-aaaaaaaaaaaa`]: { "/": "shell a", "/assets/index-b.js": "b script", "/assets/index-b.css": "b style", "/assets/index-a.js": "a script" } });

  it("carries the files its shell starts with over from the cache it retires", async () => {
    const worker = serviceWorker(before(), stampServiceWorker(sw, "bbbbbbbbbbbb"));
    await worker.update();
    worker.network.shell = shellB;
    const { answer, kept } = worker.fire();
    expect(await (await answer)!.text()).toBe(shellB);
    worker.network.online = false;
    await kept();
    expect(worker.names().sort()).toEqual([`${current}-bbbbbbbbbbbb`, FILES].sort());
    expect(worker.entries(`${current}-bbbbbbbbbbbb`).sort()).toEqual(["/", "/assets/index-b.css", "/assets/index-b.js"]);
    expect(await worker.navigate()).toBe(shellB);
    expect(await worker.get("/assets/index-b.js")).toBe("b script");
    expect(await worker.get("/assets/index-b.css")).toBe("b style");
    expect(await worker.get("/assets/index-a.js")).toBeNull();
  });

  it("keeps the cache before while a file its shell starts with can be had from nowhere", async () => {
    const stored = before();
    delete (stored[`${current}-aaaaaaaaaaaa`] as Record<string, string>)["/assets/index-b.css"];
    const worker = serviceWorker(stored, stampServiceWorker(sw, "bbbbbbbbbbbb"));
    await worker.update();
    worker.network.shell = shellB;
    const { answer, kept } = worker.fire();
    expect(await (await answer)!.text()).toBe(shellB);
    worker.network.online = false;
    await kept();
    expect(worker.names()).toContain(`${current}-aaaaaaaaaaaa`);
    expect(await worker.navigate()).toBe("shell a");
    expect(await worker.get("/assets/index-a.js")).toBe("a script");
    expect(await worker.get("/assets/index-b.css")).toBeNull();
    worker.network.online = true;
    expect(await worker.navigate()).toBe(shellB);
    expect(worker.names().sort()).toEqual([`${current}-bbbbbbbbbbbb`, FILES].sort());
    expect(worker.entries(`${current}-bbbbbbbbbbbb`).sort()).toEqual(["/", "/assets/index-a.js", "/assets/index-b.css", "/assets/index-b.js"]);
  });

  it("keeps the typefaces and icons a phone already has across an update", async () => {
    const font = "/assets/PretendardVariable.subset.40-abc.woff2";
    const first = serviceWorker({}, stampServiceWorker(sw, "aaaaaaaaaaaa"));
    await first.update();
    expect(await first.navigate()).toBe("shell");
    await first.get(font);
    await first.get("/icons/icon-192.png?v=sheep2");
    await first.get("/assets/index-a.js");
    const kept = Object.fromEntries(first.names().map((name) => [name, Object.fromEntries(first.entries(name).map((key) => [key, `kept ${key}`]))]));
    const next = serviceWorker(kept, stampServiceWorker(sw, "bbbbbbbbbbbb"));
    await next.update();
    next.network.shell = "new shell";
    expect(await next.navigate()).toBe("new shell");
    next.network.online = false;
    expect(await next.get(font)).toBe(`kept ${font}`);
    expect(await next.get("/icons/icon-192.png?v=sheep2")).toBe("kept /icons/icon-192.png?v=sheep2");
    expect(await next.get("/assets/index-a.js")).toBeNull();
  });

  it("moves the typefaces of the unstamped cache into the one no build retires", async () => {
    const font = "/assets/PretendardVariable.subset.40-abc.woff2";
    const worker = serviceWorker({ [current]: { "/": "old shell", "/assets/index-1.js": "1", [font]: "chunk" } }, stampServiceWorker(sw, "cccccccccccc"));
    await worker.update();
    worker.network.shell = "new shell";
    expect(await worker.navigate()).toBe("new shell");
    expect(worker.entries(FILES)).toEqual([font]);
    worker.network.online = false;
    expect(await worker.get(font)).toBe("chunk");
  });

  it("moves the files of its build the worker before kept, and only those", async () => {
    const worker = serviceWorker({ [`${current}-aaaaaaaaaaaa`]: { "/": "shell a", "/assets/katex-b.js": "b katex", "/assets/index-a.js": "a script" } },
      stampServiceWorker(sw, "bbbbbbbbbbbb", ["/assets/index-b.js", "/assets/katex-b.js"]));
    await worker.update();
    worker.network.shell = "new shell";
    let written = (): void => undefined;
    worker.disk.ready = new Promise<void>((done) => { written = done; });
    const { answer, kept } = worker.fire();
    expect(await (await answer)!.text()).toBe("new shell");
    const asked = worker.ask("/assets/index-a.js");
    expect(await (await asked.answer)!.text()).toBe("a script");
    written();
    await kept();
    await asked.kept();
    expect(worker.names().sort()).toEqual([`${current}-bbbbbbbbbbbb`, FILES].sort());
    expect(worker.entries(`${current}-bbbbbbbbbbbb`).sort()).toEqual(["/", "/assets/katex-b.js"]);
    worker.network.online = false;
    expect(await worker.get("/assets/katex-b.js")).toBe("b katex");
    expect(await worker.get("/assets/index-a.js")).toBeNull();
  });

  it("keeps the entry files of the shell it retires, for a page that started from it and has not asked yet", async () => {
    const shellA = '<script type="module" crossorigin src="/assets/index-a.js"></script><link rel="stylesheet" crossorigin href="/assets/index-a.css">';
    const worker = serviceWorker({ [`${current}-aaaaaaaaaaaa`]: { "/": shellA, "/assets/index-a.js": "a script", "/assets/index-a.css": "a style", "/assets/katex-a.js": "a katex" } },
      stampServiceWorker(sw, "bbbbbbbbbbbb", ["/assets/index-b.js"]));
    await worker.update();
    worker.network.online = false;
    expect(await worker.navigate()).toBe(shellA);
    worker.network.online = true;
    worker.network.shell = "new shell";
    worker.network.gone = new Set(["/assets/index-a.js", "/assets/index-a.css", "/assets/katex-a.js"]);
    expect(await worker.navigate()).toBe("new shell");
    expect(worker.names().sort()).toEqual([`${current}-bbbbbbbbbbbb`, FILES].sort());
    expect(await worker.get("/assets/index-a.js")).toBe("a script");
    expect(await worker.get("/assets/index-a.css")).toBe("a style");
    expect(await worker.get("/assets/katex-a.js")).toBe("");
  });
});

describe("a PC's worker in the hosted shell", () => {
  const ID = "0123456789abcdef0123456789abcdef";
  const OTHER = "fedcba9876543210fedcba9876543210";
  type Window = { url: string; focused: boolean; visibilityState: string; told: unknown[]; postMessage(data: unknown): void; focus(): Promise<void> };
  const windowAt = (path: string, visibilityState = "hidden"): Window => ({
    url: `https://app.test${path}`, focused: false, visibilityState, told: [],
    postMessage(data) { this.told.push(data); }, focus: async () => undefined,
  });

  const today = readFileSync(join(publicDir, "sw.js"), "utf8");
  /** The worker `source` registered at `scope`, with `windows` open on the origin (every PC's). */
  function scoped(windows: Window[], scope = `/s/${ID}/`, source = today) {
    const listeners: [type: string, listener: (event: unknown) => void][] = [];
    const opened: string[] = [];
    const shown: { silent: boolean; body: string }[] = [];
    const self = {
      registration: { scope: `https://app.test${scope}`, getNotifications: async () => [], showNotification: async (_title: string, options: { silent: boolean; body: string }) => { shown.push(options); } },
      clients: { matchAll: async () => windows, openWindow: async (url: string) => { opened.push(url); return null; } },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.push([type, listener]),
      location: { origin: "https://app.test" },
    };
    start(source, { self, caches: { open: async () => ({}) }, location: { origin: "https://app.test" } });
    const fire = async (type: string, event: Record<string, unknown>): Promise<void> => {
      const done: unknown[] = [];
      for (const [name, listener] of listeners) if (name === type) listener({ ...event, waitUntil: (work: unknown) => { done.push(work); } });
      await Promise.all(done);
    };
    /** Whether the worker answers for the page at `path`, or leaves it to the PC. */
    const answers = async (path: string): Promise<boolean> => {
      let answered = false;
      await fire("fetch", { request: { method: "GET", mode: "navigate", url: `https://app.test${path}` }, respondWith: (page: Promise<unknown>) => { answered = true; page.catch(() => {}); } });
      return answered;
    };
    const tap = (data: object) => fire("notificationclick", { notification: { data, close: () => undefined } });
    return { tap, answers, click: (paneId: string | null) => tap({ pane_id: paneId, machine_id: "local" }), push: (alert: object = { title: "t" }) => fire("push", { data: { json: () => alert } }), opened, shown };
  }

  it("opens a tap in the PC's own scope, not the shell's front page", async () => {
    const worker = scoped([]);
    await worker.click("w1:p1");
    await worker.click(null);
    expect(worker.opened).toEqual([`/s/${ID}/#machine=local&pane=w1%3Ap1&view=chat`, `/s/${ID}/`]);
  });

  it("never hands a tap to another PC's window on the same origin", async () => {
    const other = windowAt(`/s/${OTHER}/`);
    const front = windowAt("/");
    const worker = scoped([other, front]);
    await worker.click("w1:p1");
    expect(other.told).toEqual([]);
    expect(front.told).toEqual([]);
    expect(worker.opened).toEqual([`/s/${ID}/#machine=local&pane=w1%3Ap1&view=chat`]);

    const own = windowAt(`/s/${ID}/`);
    const open = scoped([other, own]);
    await open.click("w1:p1");
    expect(own.told).toHaveLength(2);
    expect(open.opened).toEqual([]);
  });

  it("rings for its PC's alert while only another PC's window is in view", async () => {
    const watchingOther = scoped([windowAt(`/s/${OTHER}/`, "visible")]);
    await watchingOther.push();
    const watchingOwn = scoped([windowAt(`/s/${ID}/`, "visible")]);
    await watchingOwn.push();
    expect([watchingOther.shown[0]!.silent, watchingOwn.shown[0]!.silent]).toEqual([false, true]);
  });

  it("shows and opens an alert of either screens once, by the part it is for, in the worker that a build makes of both", async () => {
    const next = windowAt("/pane/p");
    const worker = scoped([next], "/", withNewScreens(today));
    const theirs = { kind: "call", language: "en", tag: "w1:p1", mark: "m", pane: "w1:p1", title: "Fix", text: "Run?", buttons: [] };
    await worker.push();
    await worker.push(theirs);
    expect(worker.shown.map(({ body }) => body)).toEqual(["", "Run?"]);
    await worker.click("w1:p2");
    await worker.tap(theirs);
    expect(worker.opened).toEqual([]);
    // that one came is told as well, and leads nowhere
    const led = next.told.filter((said) => !("shown" in (said as object)));
    expect([led[0], led.at(-1)]).toMatchObject([{ type: "select-pane", pane_id: "w1:p2" }, { open: "/pane/w1%3Ap1" }]);
  });

  it("answers in that worker for the pages of either screens, and never for a file, an API or the return from a sign-in", async () => {
    const worker = scoped([], "/", withNewScreens(today));
    const pages = ["/", "/pane/p", "/next/pane/p", "/?settings=agents&today=1"], others = ["/api/fs/file?path=a.pdf", "/v1/files?path=a.pdf", "/pc/b/v1/files?path=a.pdf", "/callback?code=1"];
    expect(await Promise.all([...pages, ...others].map(worker.answers))).toEqual([true, true, true, true, false, false, false, false]);
  });

  it("opens an alert of before in the window that shows the new screens", async () => {
    const next = windowAt("/pane/p", "visible"), worker = scoped([next], "/");
    await worker.push();
    await worker.click("w1:p1");
    expect([worker.shown[0]!.silent, worker.opened]).toEqual([true, []]);
    expect(next.told[0]).toMatchObject({ type: "select-pane", pane_id: "w1:p1" });
  });
});
