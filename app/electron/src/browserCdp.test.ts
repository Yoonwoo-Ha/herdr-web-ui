import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { BrowserCdpDoor } from "./browserCdp.ts";
import { grantedPanes, tokenOwner } from "../../../shared/browser-cdp-door.ts";

/**
 * The built-in browser's agent endpoint in a real Electron (Linux, without a display), driven by Playwright as an
 * agent's own browser tool would: a launch's token opens its own tabs only, a web page or another Host is refused,
 * blocked sites stay blocked, a command waits while the person holds the tab, and a token taken back ends the connection.
 */
const linux = process.platform === "linux";
const keyA = `claude-${"a".repeat(32)}`, keyB = `codex-${"b".repeat(32)}`;
const tokens = { a: "A".repeat(43), b: "B".repeat(43) };
let root: string;
let port: number;
let site: ReturnType<typeof Bun.serve>;
let run: ReturnType<typeof Bun.spawn<"pipe", "pipe", "ignore">>;
let lines: AsyncIterator<string>;

const PAGE = `<!doctype html><title>Form</title><h1>Hello</h1><input aria-label="Search"><button onclick="document.title = 'clicked'">Press me</button>`;

async function* stdoutLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let buffered = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffered.indexOf("\n")) >= 0) {
      yield buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
    }
  }
}

async function until(prefix: string): Promise<string> {
  for (;;) {
    const next = await lines.next();
    if (next.done) throw new Error(`The harness ended before ${prefix}`);
    if (next.value.startsWith(prefix)) return next.value;
  }
}

async function harness(line: string): Promise<void> {
  run.stdin.write(`${line}\n`);
  await until(`DONE ${line}`);
}

async function tabIds(): Promise<number[]> {
  run.stdin.write("list\n");
  const listed = JSON.parse((await until("TABS ")).slice("TABS ".length)) as { id: number; profile: string }[];
  await until("DONE list");
  return listed.filter((tab) => tab.profile === "agent").map((tab) => tab.id);
}

const writeToken = (key: string, token: string, pane: string) => {
  writeFileSync(join(root, "tokens", `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(root, "tokens", `${key}.pane`), pane, { mode: 0o600 });
};
const connect = (token: string): Promise<Browser> => chromium.connectOverCDP(`http://127.0.0.1:${port}`, { headers: { Authorization: `Bearer ${token}` }, timeout: 20_000 });

beforeAll(async () => {
  if (!linux) return;
  root = mkdtempSync(join(tmpdir(), "ovis-browser-cdp-"));
  mkdirSync(join(root, "tokens"));
  writeToken(keyA, tokens.a, "pa");
  writeToken(keyB, tokens.b, "pb");
  site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/profile") {
      const signedIn = request.headers.get("cookie")?.includes("fixture=1");
      return new Response(signedIn ? "<title>Signed in</title>" : "<title>Signed out</title>", { headers: { "content-type": "text/html", ...(url.searchParams.has("signIn") ? { "set-cookie": "fixture=1; Path=/" } : {}) } });
    }
    if (url.pathname === "/alert") return new Response("<!doctype html><title>Alert</title><script>alert('Saved!')</script><p>after the alert</p>", { headers: { "content-type": "text/html" } });
    if (url.pathname === "/confirm") return new Response(`<!doctype html><title>Delete</title><button onclick="document.title = confirm('Delete everything?') ? 'deleted' : 'kept'">Delete</button>`, { headers: { "content-type": "text/html" } });
    return new Response(PAGE, { headers: { "content-type": "text/html" } });
  } });
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "browserCdp.harness.ts")], outdir: join(root, "build"), target: "node", format: "cjs", external: ["electron"] });
  if (!built.success) throw new Error(built.logs.join("\n"));
  const electron = resolve(import.meta.dir, "..", "node_modules", "electron", "dist", "electron");
  run = Bun.spawn([electron, "--no-sandbox", "--ozone-platform=headless", "--disable-gpu", join(root, "build", "browserCdp.harness.js")], {
    env: { ...process.env, XDG_SESSION_TYPE: "x11", WAYLAND_DISPLAY: "", OVIS_TEST_ROOT: root, ELECTRON_ENABLE_LOGGING: "" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 120_000,
  });
  lines = stdoutLines(run.stdout)[Symbol.asyncIterator]();
  port = Number((await until("READY ")).slice("READY ".length));
}, 60_000);

afterAll(async () => {
  if (!linux) return;
  run.stdin.write("quit\n");
  await run.exited;
  site.stop(true);
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!linux)("the built-in browser's agent endpoint in Electron", () => {
  it("answers only a launch's token, from this PC's own address, never a web page", async () => {
    const get = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers });
    expect((await get("/json/version")).status).toBe(404);
    expect((await get("/json/version", { authorization: `Bearer ${"f".repeat(43)}` })).status).toBe(404);
    expect((await get("/json/version", { authorization: `Bearer ${tokens.a}`, origin: "https://example.com" })).status).toBe(404);
    expect((await get("/json/version", { authorization: `Bearer ${tokens.a}`, host: `ovis.example:${port}` })).status).toBe(404);
    const version = await (await get(`/${tokens.a}/json/version`)).json() as { webSocketDebuggerUrl: string };
    expect(version.webSocketDebuggerUrl).toBe(`ws://127.0.0.1:${port}/devtools/browser/${tokens.a}`);
    // named in a header, the token is never put in an address the client may print
    const byHeader = await (await get("/json/version", { authorization: `Bearer ${tokens.a}` })).json() as { webSocketDebuggerUrl: string };
    expect(byHeader.webSocketDebuggerUrl).toBe(`ws://127.0.0.1:${port}/devtools/browser`);
    expect(statSync(join(root, "user-data", "browser", "cdp.json")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(root, "user-data", "browser", "cdp.json"), "utf8"))).toEqual({ port });
  });

  it("lets Playwright drive its own tabs, opening them as agent tabs, and keeps blocked sites and another launch's tabs out", async () => {
    // as Playwright MCP is handed it (server/browser-cdp.ts): the token in the endpoint's path
    const a = await chromium.connectOverCDP(`http://127.0.0.1:${port}/${tokens.a}`, { timeout: 20_000 });
    try {
      const page = await a.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/form`);
      expect(await page.title()).toBe("Form");
      await page.getByLabel("Search").fill("typed by the agent");
      expect(await page.getByLabel("Search").inputValue()).toBe("typed by the agent");
      await page.getByRole("button", { name: "Press me" }).click();
      expect(await page.title()).toBe("clicked");
      const [driven] = await tabIds();
      expect(driven).toBeNumber();
      // the right panel's card of a tab an agent drives out of sight is still a picture of it
      run.stdin.write(`thumb ${driven}\n`);
      expect(Number((await until("THUMB ")).slice("THUMB ".length))).toBeGreaterThan(1000);
      await expect(page.goto(`http://b.localhost:${site.port}/`)).rejects.toThrow();
      const b = await connect(tokens.b);
      try {
        expect(b.contexts()[0]!.pages()).toHaveLength(0);
        expect(await (await fetch(`http://127.0.0.1:${port}/json/list`, { headers: { authorization: `Bearer ${tokens.b}` } })).json()).toEqual([]);
      } finally {
        await b.close();
      }
      expect(grantedPanes(join(root, "tokens")).sort((x, y) => x.pane.localeCompare(y.pane))).toEqual([{ pane: "pa", kind: "claude" }, { pane: "pb", kind: "codex" }]);
    } finally {
      await a.close();
    }
  }, 60_000);

  it("answers a page's dialogs at once, never OK to a confirm, so the agent does not wait on one nobody sees", async () => {
    const a = await connect(tokens.a);
    try {
      const page = await a.contexts()[0]!.newPage();
      // as Playwright MCP does: it hears each dialog and leaves it up until the agent answers
      const met: string[] = [];
      page.on("dialog", (dialog) => { met.push(`${dialog.type()}: ${dialog.message()}`); });
      /** `done`, or why not: a page under a dialog nobody answers runs no script */
      const within = <T>(done: Promise<T>) => Promise.race([done, new Promise<never>((_, failed) => setTimeout(() => failed(new Error("the page waited on its dialog")), 10_000))]);
      await page.goto(`http://a.localhost:${site.port}/alert`);
      expect(await within(page.evaluate(() => document.body.textContent))).toBe("after the alert");
      await page.goto(`http://a.localhost:${site.port}/confirm`);
      await page.getByRole("button", { name: "Delete" }).click();
      expect(await within(page.evaluate(() => document.title))).toBe("kept");
      expect(met).toEqual(["alert: Saved!", "confirm: Delete everything?"]);
      // a tool that answers it itself, after Ovis did (Playwright with no listener of its own): told it did, never an error
      const raw = new WebSocket(`ws://127.0.0.1:${port}/devtools/browser/${tokens.a}`);
      await new Promise((open, failed) => { raw.onopen = open; raw.onerror = failed; });
      let next = 0;
      const answers = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();
      const events: { method: string; sessionId?: string }[] = [];
      let heard: (() => void) | null = null;
      raw.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; method?: string; sessionId?: string; result?: unknown; error?: { message: string } };
        if (message.id !== undefined) answers.get(message.id)?.(message);
        else if (message.method) { events.push({ method: message.method, sessionId: message.sessionId }); heard?.(); }
      };
      const call = (method: string, params: object = {}, sessionId?: string) => new Promise<{ result?: unknown; error?: { message: string } }>((done) => {
        const id = ++next;
        answers.set(id, done);
        raw.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
      try {
        const { targetInfos } = (await call("Target.getTargets")).result as { targetInfos: { targetId: string; url: string }[] };
        const { sessionId } = (await call("Target.attachToTarget", { targetId: targetInfos.find((info) => info.url === `http://a.localhost:${site.port}/confirm`)!.targetId, flatten: true })).result as { sessionId: string };
        await call("Page.enable", {}, sessionId);
        const closed = new Promise<void>((done) => { heard = () => { if (events.some((each) => each.method === "Page.javascriptDialogClosed" && each.sessionId === sessionId)) done(); }; });
        await page.evaluate(() => { setTimeout(() => alert("Again"), 0); });
        await within(closed);
        expect(await call("Page.handleJavaScriptDialog", { accept: true }, sessionId)).toMatchObject({ result: {} });
      } finally {
        raw.close();
      }
    } finally {
      await a.close();
    }
  }, 60_000);

  it("keeps a tab's own session from finding or reaching any other page of the app", async () => {
    run.stdin.write("window\n");
    const windowTarget = (await until("WINDOW ")).slice("WINDOW ".length);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/devtools/browser/${tokens.a}`);
    const answers = new Map<number, (answer: { result?: Record<string, unknown>; error?: unknown }) => void>();
    const events: { method: string; params: Record<string, unknown> }[] = [];
    socket.addEventListener("message", (message) => {
      const parsed = JSON.parse(String(message.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };
      if (parsed.id !== undefined) answers.get(parsed.id)?.(parsed);
      else if (parsed.method !== undefined) events.push({ method: parsed.method, params: parsed.params ?? {} });
    });
    await new Promise((open) => socket.addEventListener("open", open, { once: true }));
    let next = 0;
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => new Promise<{ result?: Record<string, unknown>; error?: unknown }>((answered) => {
      const id = ++next;
      answers.set(id, answered);
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    try {
      const { result: created } = await send("Target.createTarget", { url: "about:blank" });
      const own = created!["targetId"] as string;
      const { result: attached } = await send("Target.attachToTarget", { targetId: own, flatten: true });
      const sessionId = attached!["sessionId"] as string;
      expect((await send("Target.setDiscoverTargets", { discover: true }, sessionId)).error).toBeDefined();
      expect((await send("Target.attachToTarget", { targetId: windowTarget, flatten: true }, sessionId)).error).toBeDefined();
      expect((await send("Target.getTargetInfo", { targetId: windowTarget }, sessionId)).error).toBeDefined();
      expect((await send("Target.sendMessageToTarget", { targetId: windowTarget, message: "{}" }, sessionId)).error).toBeDefined();
      expect((await send("Target.getTargetInfo", {}, sessionId)).result?.["targetInfo"]).toMatchObject({ targetId: own });
      expect(events.some((event) => JSON.stringify(event.params).includes(windowTarget))).toBe(false);
      // nor does it close its tab while the person holds it
      const held = (await tabIds()).at(-1)!;
      await harness(`hold ${held}`);
      expect((await send("Target.closeTarget", { targetId: own })).error).toBeDefined();
      await harness(`release ${held}`);
      expect((await send("Target.closeTarget", { targetId: own })).result).toEqual({ success: true });
    } finally {
      socket.close();
    }
  }, 60_000);

  it("shares a website's sign-in within a launch, never with another launch", async () => {
    const [a, b] = [await connect(tokens.a), await connect(tokens.b)];
    const profile = `http://a.localhost:${site.port}/profile`;
    try {
      const signIn = await a.contexts()[0]!.newPage();
      await signIn.goto(`${profile}?signIn`);
      const same = await a.contexts()[0]!.newPage();
      await same.goto(profile);
      const other = await b.contexts()[0]!.newPage();
      await other.goto(profile);
      expect([await same.title(), await other.title()]).toEqual(["Signed in", "Signed out"]);
      for (const page of [signIn, same, other]) await page.close();
    } finally {
      await a.close();
      await b.close();
    }
  }, 60_000);

  it("closes a launch's tabs when its token is taken back, making room for the next agent's", async () => {
    const key = `claude-${"c".repeat(32)}`, token = "C".repeat(43);
    writeToken(key, token, "pc");
    const full = await connect(token);
    const b = await connect(tokens.b);
    const profile = `http://a.localhost:${site.port}/profile`;
    try {
      // every agent tab there may be, the ones earlier tests left included
      while ((await tabIds()).length < 8) await (await full.contexts()[0]!.newPage()).goto(profile);
      await expect(b.contexts()[0]!.newPage()).rejects.toThrow();
      const ended = new Promise<void>((done) => full.once("disconnected", () => done()));
      rmSync(join(root, "tokens", `${key}.token`));
      await ended;
      const next = await b.contexts()[0]!.newPage();
      await next.goto(profile);
      expect(await next.title()).toBe("Signed out");
      await next.close();
    } finally {
      await b.close();
    }
  }, 60_000);

  it("holds an agent's command while the person holds its tab, and goes on once they hand it back", async () => {
    const a = await connect(tokens.a);
    try {
      const page = a.contexts()[0]!.pages()[0] ?? await a.contexts()[0]!.newPage();
      const [id] = await tabIds();
      await harness(`hold ${id}`);
      let settled = false;
      const title = page.evaluate(() => document.title).finally(() => { settled = true; });
      // a round trip through the app's main process, after which an unheld command would have had its answer
      await tabIds();
      expect(settled).toBe(false);
      await harness(`release ${id}`);
      expect(typeof await title).toBe("string");
    } finally {
      await a.close();
    }
  }, 60_000);

  it("ends a connection the moment its token is taken back, a command waiting on a held tab included", async () => {
    const a = await connect(tokens.a);
    const page = a.contexts()[0]!.pages()[0] ?? await a.contexts()[0]!.newPage();
    const [id] = await tabIds();
    await harness(`hold ${id}`);
    const waiting = page.evaluate(() => document.title).then(() => "answered", () => "ended");
    const ended = new Promise<void>((done) => a.once("disconnected", () => done()));
    rmSync(join(root, "tokens", `${keyA}.token`));
    await ended;
    expect(await waiting).toBe("ended");
    await harness(`release ${id}`);
    expect((await fetch(`http://127.0.0.1:${port}/json/version`, { headers: { authorization: `Bearer ${tokens.a}` } })).status).toBe(404);
  }, 60_000);
});

describe("the endpoint's tokens and port", () => {
  it("knows a token only with its pane beside it, and tells each holder's agent by its key", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-cdp-tokens-"));
    try {
      writeFileSync(join(dir, `${keyA}.token`), tokens.a);
      writeFileSync(join(dir, `${keyA}.pane`), "w1-p1");
      writeFileSync(join(dir, "loose.token"), tokens.b);
      expect(tokenOwner(dir, tokens.a)).toEqual({ grant: keyA, pane: "w1-p1" });
      expect(tokenOwner(dir, tokens.b)).toBeNull();
      expect(tokenOwner(dir, "short")).toBeNull();
      expect(grantedPanes(dir)).toEqual([{ pane: "w1-p1", kind: "claude" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("opens again on the port it had, and forgets it and every token only when turned off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-cdp-port-"));
    const portFile = join(dir, "browser", "cdp.json");
    mkdirSync(join(dir, "tokens"));
    writeFileSync(join(dir, "tokens", `${keyA}.token`), tokens.a);
    writeFileSync(join(dir, "tokens", `${keyA}.pane`), "p");
    try {
      const door = new BrowserCdpDoor(() => null, join(dir, "tokens"), portFile);
      await door.start();
      const first = door.address;
      if (process.platform !== "win32") expect(statSync(join(dir, "browser")).mode & 0o777).toBe(0o700);
      // the app quitting: its agents keep their tokens and endpoint
      door.stop(true);
      expect([existsSync(portFile), existsSync(join(dir, "tokens", `${keyA}.token`))]).toEqual([true, true]);
      const again = new BrowserCdpDoor(() => null, join(dir, "tokens"), portFile);
      await again.start();
      expect(again.address).toBe(first);
      again.stop();
      expect([existsSync(portFile), existsSync(join(dir, "tokens", `${keyA}.token`)), existsSync(join(dir, "tokens", `${keyA}.pane`))]).toEqual([false, false, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
