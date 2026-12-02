import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { chromeProgram } from "./chrome.ts";
import { IDLE_MS, MAX_AGENT_TABS, PICTURE_WIDTH, ServerBrowser } from "./host.ts";
import { DIRECT, RELAY } from "./live.ts";

/** a JPEG's width, from its frame header */
function jpegWidth(bytes: Uint8Array): number {
  for (let at = 2; at + 9 < bytes.length;) {
    const marker = bytes[at + 1]!, length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if (marker >= 0xc0 && marker <= 0xc2) return (bytes[at + 7]! << 8) | bytes[at + 8]!;
    at += 2 + length;
  }
  return 0;
}

/**
 * A server's own browser in a real headless Chrome of this PC, driven by Playwright as an agent's browser tool would be
 * (connectOverCDP on the endpoint, the token in its path): a launch sees its own tabs only, blocked sites and Ovis's
 * own ports stay out for every request of a page, nothing reaches past its tabs, and the browser stops when unused.
 */
const program = chromeProgram(process.platform, process.env);
/** this PC's "own address" in the test: a second loopback address, or on a Mac, which has none, one of its own on its network */
const OWN = process.platform === "darwin"
  ? Object.values(networkInterfaces()).flat().find((each) => each?.family === "IPv4" && !each.internal)?.address ?? "127.0.0.2"
  : "127.0.0.2";
const keyA = `claude-${"a".repeat(32)}`, keyB = `codex-${"b".repeat(32)}`;
const tokens = { a: "A".repeat(43), b: "B".repeat(43) };
/** the largest download the test's browser keeps, and how many */
const LARGEST = 64 * 1024;
const KEPT = 3;
const PAGE = `<!doctype html><title>Form</title><input aria-label="Search"><button onclick="document.title = 'clicked'">Press me</button>`;
let root: string;
let site: ReturnType<typeof Bun.serve>;
let own: ReturnType<typeof Bun.serve>;
let host: ServerBrowser;
let enabled = true;
let clock = 0;
let port: number;

const writeToken = (key: string, token: string, pane: string) => {
  writeFileSync(join(root, "tokens", `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(root, "tokens", `${key}.pane`), pane, { mode: 0o600 });
};
/** one browser-level command on a connection of its own, as any CDP client may send it: its error's message */
/** `method`'s answer on a connection of its own, `before` sent ahead of it as they are */
async function raw(method: string, before: string[] = []): Promise<string> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/devtools/browser/${tokens.a}`);
  try {
    await new Promise((open, failed) => { socket.onopen = open; socket.onerror = failed; });
    const answer = new Promise<{ error?: { message: string } }>((heard) => { socket.onmessage = (event) => heard(JSON.parse(String(event.data))); });
    for (const text of before) socket.send(text);
    socket.send(JSON.stringify({ id: 1, method }));
    return (await answer).error?.message ?? "answered";
  } finally {
    socket.close();
  }
}
const connect = (token: string): Promise<Browser> => chromium.connectOverCDP(`http://127.0.0.1:${port}/${token}`, { timeout: 30_000 });

beforeAll(async () => {
  if (program === null) return;
  root = mkdtempSync(join(tmpdir(), "ovis-server-browser-"));
  mkdirSync(join(root, "tokens"), { mode: 0o700 });
  writeToken(keyA, tokens.a, "pa");
  writeToken(keyB, tokens.b, "pb");
  site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/report.txt") return new Response("the agent's report\n", { headers: { "content-type": "text/plain", "content-disposition": "attachment; filename=report.txt" } });
    // a download whose bytes stop after the first: it stays downloading
    if (path === "/slow.bin") return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(1024)), pull: () => new Promise(() => {}) }), { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=slow.bin" } });
    if (path === "/alert") return new Response("<!doctype html><title>Alert</title><script>alert('Saved!')</script><p>after the alert</p>", { headers: { "content-type": "text/html" } });
    if (path === "/confirm") return new Response(`<!doctype html><title>Delete</title><button onclick="document.title = confirm('Delete everything?') ? 'deleted' : 'kept'">Delete</button>`, { headers: { "content-type": "text/html" } });
    if (path === "/framed") return new Response(`<!doctype html><title>Framed</title><iframe src="/inner"></iframe>`, { headers: { "content-type": "text/html" } });
    if (path === "/inner") return new Response(`<!doctype html><a id="get" href="/report.txt">report</a>`, { headers: { "content-type": "text/html" } });
    // a file past the largest download the test's browser keeps
    if (path === "/huge.bin") return new Response(new Uint8Array(LARGEST * 2), { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=huge.bin" } });
    return new Response(PAGE, { headers: { "content-type": "text/html" } });
  } });
  // this PC's "own address" in the test, serving the same page
  own = Bun.serve({ port: 0, hostname: OWN, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
  host = new ServerBrowser({
    dir: join(root, "browser"), tokensDir: join(root, "tokens"), program: () => program, enabled: () => enabled, now: () => clock, maxDownloadBytes: LARGEST, maxDownloads: KEPT,
    rules: { policy: () => ({ blocked: ["b.localhost"], ovis: [] }), ownAddresses: () => [OWN] },
  });
  await host.start();
  port = host.door.address!;
});

afterAll(async () => {
  if (program === null) return;
  await host.stop(false);
  site.stop(true);
  own.stop(true);
  // Windows lets go of the profile once the browser's last helper process ended, a moment after the browser itself
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || Date.now() > deadline) throw error;
      await Bun.sleep(25);
    }
  }
});

describe.skipIf(program === null)("a server's own browser behind the agents' endpoint", () => {
  it("starts the browser only when an agent comes, and answers only a launch's token", async () => {
    expect(host.started).toBe(false);
    expect((await fetch(`http://127.0.0.1:${port}/json/version`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/json/version`, { headers: { authorization: `Bearer ${tokens.a}`, origin: "https://example.com" } })).status).toBe(404);
    expect(host.started).toBe(false);
    const version = await (await fetch(`http://127.0.0.1:${port}/${tokens.a}/json/version`)).json() as { Browser: string; webSocketDebuggerUrl: string };
    expect(version.Browser).toMatch(/Chrome|Edg/);
    expect(version.webSocketDebuggerUrl).toBe(`ws://127.0.0.1:${port}/devtools/browser/${tokens.a}`);
    expect(host.started).toBe(true);
  }, 60_000);

  it("lets Playwright drive its own tabs and keeps another launch's tabs, blocked sites and Ovis's ports out", async () => {
    const a = await connect(tokens.a);
    try {
      const page = await a.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/form`);
      expect(await page.title()).toBe("Form");
      await page.getByLabel("Search").fill("typed by the agent");
      await page.getByRole("button", { name: "Press me" }).click();
      expect(await page.title()).toBe("clicked");
      // the page going there itself, which no CDP command carries: only the proxy stands between it and a blocked
      // site, the endpoint, or this PC's own address
      const visit = async (url: string) => {
        await Promise.all([page.waitForEvent("load"), page.evaluate((target) => { location.href = target; }, url)]);
        return page.title();
      };
      expect(await visit(`http://a.localhost:${site.port}/again`)).toBe("Form");
      expect(await visit(`http://b.localhost:${site.port}/`)).not.toBe("Form");
      expect(await visit(`http://${OWN}:${own.port}/`)).not.toBe("Form");
      expect(await page.content()).toContain("Ovis does not load this address");
      expect(await visit(`http://localhost:${port}/${tokens.a}/json/version`)).not.toContain("webSocketDebuggerUrl");
      expect(await page.content()).not.toContain("webSocketDebuggerUrl");
      await expect(page.goto(`http://b.localhost:${site.port}/`)).rejects.toThrow();
      await expect(page.goto("file:///etc/hostname")).rejects.toThrow();
      const b = await connect(tokens.b);
      try {
        expect(b.contexts()[0]!.pages()).toHaveLength(0);
        expect(await (await fetch(`http://127.0.0.1:${port}/json/list`, { headers: { authorization: `Bearer ${tokens.b}` } })).json()).toEqual([]);
        expect(await (await fetch(`http://127.0.0.1:${port}/json/list`, { headers: { authorization: `Bearer ${tokens.a}` } })).json()).toHaveLength(1);
      } finally {
        await b.close();
      }
    } finally {
      await a.close();
    }
  }, 60_000);

  it("lists the agents' tabs for the right panel without their query, and pictures each small", async () => {
    expect(await host.picture("nothing")).toBeNull();
    const a = await connect(tokens.a);
    try {
      const page = await a.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/cards?token=secret#part`);
      // the browser's pipe is read in order: the tab's new address was taken in before the load Playwright waited for
      const listed = (await host.tabs()).find((tab) => tab.address === `http://a.localhost:${site.port}/cards`);
      expect(listed).toMatchObject({ owner: "pa", agent: "claude" });
      expect(listed!.title === "" || listed!.title === "Form").toBe(true);
      const picture = await host.picture(listed!.id);
      expect(picture?.type).toBe("image/jpeg");
      expect(jpegWidth(new Uint8Array(await picture!.arrayBuffer()))).toBeLessThanOrEqual(PICTURE_WIDTH);
      // a page busy in a long script holds the tab: the picture is given up rather than waited for as long as the request
      const started = page.waitForEvent("console", (said) => said.text() === "busy");
      const busy = page.evaluate(() => { console.log("busy"); const until = Date.now() + 4500; while (Date.now() < until); });
      await started;
      const asked = performance.now();
      expect(await host.picture(listed!.id)).toBeNull();
      expect(performance.now() - asked).toBeLessThan(5000);
      await busy;
    } finally {
      await a.close();
    }
  }, 60_000);

  it("draws a watched tab's pictures one taken at a time, for at most four viewers, and tells them when the tab goes", async () => {
    const a = await connect(tokens.a);
    try {
      const page = await a.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/live`);
      // a page that keeps changing, so the browser keeps drawing
      await page.evaluate(() => { let n = 0; setInterval(() => { document.title = String(n++); document.body.style.background = n % 2 ? "#fff" : "#eee"; }, 50); });
      const id = (await host.tabs()).find((tab) => tab.address === `http://a.localhost:${site.port}/live`)!.id;
      const watchers = [0, 1, 2, 3, 4].map(() => {
        const got: (string | Uint8Array)[] = [];
        let heard: () => void = () => {};
        const viewer = host.viewer(id, DIRECT);
        viewer.open({ send: (message) => { got.push(message); heard(); }, close: () => {}, getBufferedAmount: () => 0 });
        const until = (told: () => boolean) => told() ? Promise.resolve() : new Promise<void>((done, failed) => {
          const timer = setTimeout(() => failed(new Error(`not told: ${JSON.stringify(got.map((each) => typeof each === "string" ? each : each.length))}`)), 10_000);
          heard = () => { if (told()) { clearTimeout(timer); done(); } };
        });
        const next = (count: number) => until(() => got.length >= count);
        return { viewer, got, next, until };
      });
      const hello = JSON.stringify({ type: "hello", ack: true });
      expect(watchers[4]!.got).toEqual([hello, JSON.stringify({ type: "ended", reason: "busy" })]);
      const [first] = watchers;
      await first!.next(2);
      const shot = first!.got[1] as Uint8Array;
      expect([shot[0], shot[1]]).toEqual([0xff, 0xd8]);
      // nothing more until it is taken
      await watchers[1]!.next(2);
      expect(first!.got).toHaveLength(2);
      first!.viewer.message(JSON.stringify({ type: "ack" }));
      await first!.next(3);
      expect(first!.got[2]).toBeInstanceOf(Uint8Array);
      await page.close();
      for (const each of watchers.slice(0, 4)) await each.until(() => each.got.at(-1) === JSON.stringify({ type: "ended", reason: "closed" }));
    } finally {
      await a.close();
    }
  }, 60_000);

  it("gives a viewer of a page that does not change its last picture, and ends a relay watch of one too large at the smallest", async () => {
    const a = await connect(tokens.a);
    const watcher = (limits: typeof DIRECT) => {
      const got: (string | Uint8Array)[] = [];
      let heard = () => {};
      const viewer = host.viewer(listedId, limits);
      const until = (told: () => boolean) => told() ? Promise.resolve() : new Promise<void>((done, failed) => {
        const timer = setTimeout(() => failed(new Error(`not told: ${JSON.stringify(got.map((each) => typeof each === "string" ? each : each.length))}`)), 20_000);
        heard = () => { if (told()) { clearTimeout(timer); done(); } };
      });
      viewer.open({ send: (message) => { got.push(message); heard(); }, close: () => {}, getBufferedAmount: () => 0 });
      return { viewer, got, until };
    };
    let listedId = "";
    try {
      const page = await a.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/still`);
      listedId = (await host.tabs()).find((tab) => tab.address === `http://a.localhost:${site.port}/still`)!.id;
      const first = watcher(DIRECT);
      await first.until(() => first.got.some((each) => typeof each !== "string"));
      const second = watcher(DIRECT);
      await second.until(() => second.got.some((each) => typeof each !== "string"));
      first.viewer.close();
      second.viewer.close();
      // noise no JPEG makes small, against a size this test makes smaller than the relay's: past it even at the smallest
      await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 1280; canvas.height = 800;
        document.body.replaceChildren(canvas);
        const draw = () => {
          const context = canvas.getContext("2d")!, image = context.createImageData(1280, 800);
          for (let at = 0; at < image.data.length; at++) image.data[at] = Math.random() * 256;
          context.putImageData(image, 0, 0);
          requestAnimationFrame(draw);
        };
        draw();
      });
      const relayed = watcher({ ...RELAY, maxFrameBytes: 4096 });
      // the still page's last picture may come first; the noise never does, and the watch ends saying why
      await relayed.until(() => relayed.got.includes(JSON.stringify({ type: "ended", reason: "large" })));
      expect(relayed.got.filter((each) => typeof each !== "string" && each.length > 4096)).toEqual([]);
    } finally {
      await a.close();
    }
  }, 90_000);

  it("keeps what an agent's tab downloads on this PC for the right panel, and cancels one past the largest", async () => {
    const a = await connect(tokens.a);
    try {
      const page = await a.contexts()[0]!.newPage();
      await page.goto(`http://a.localhost:${site.port}/form`);
      const click = (href: string) => page.evaluate((target) => { const link = document.createElement("a"); link.href = target; document.body.append(link); link.click(); }, href);
      // the agent's own tool hears the download too, as Playwright waits for it; this PC took it in before telling it
      const report = page.waitForEvent("download");
      await click(`http://a.localhost:${site.port}/report.txt`);
      expect(await (await report).failure()).toBeNull();
      const [result] = await host.results();
      expect(result).toMatchObject({ name: "report.txt", done: true, bytes: 19, owner: "pa", agent: "claude" });
      const file = await host.resultFile(result!.id);
      expect(await Bun.file(file!.path).text()).toBe("the agent's report\n");
      // past the largest: cancelled, and gone from the list
      const huge = page.waitForEvent("download");
      await click(`http://a.localhost:${site.port}/huge.bin`);
      expect(await (await huge).failure()).toBeString();
      expect((await host.results()).map((each) => each.name)).toEqual(["report.txt"]);
      // the agent's own Playwright finds the file where it asked downloads to go
      const again = page.waitForEvent("download");
      await click(`http://a.localhost:${site.port}/report.txt`);
      expect(await Bun.file(await (await again).path()).text()).toBe("the agent's report\n");
      // one a frame of the page began, and a data: one the page made: kept as the page's
      await page.goto(`http://a.localhost:${site.port}/framed`);
      const framed = page.waitForEvent("download");
      await page.frames().find((frame) => frame.url().endsWith("/inner"))!.click("#get");
      expect(await (await framed).failure()).toBeNull();
      const made = page.waitForEvent("download");
      await page.evaluate(() => { const link = document.createElement("a"); link.href = "data:text/plain,made%20here"; link.download = "made.txt"; document.body.append(link); link.click(); });
      expect(await (await made).failure()).toBeNull();
      expect((await host.results()).map((each) => each.name)).toEqual(["made.txt", "report.txt", "report.txt"]);
      // full of finished ones, the oldest goes; full of ones still downloading, a new one is cancelled, never let run past the limits
      const begin = async (href: string) => { const begun = page.waitForEvent("download"); await click(href); return begun; };
      await begin(`http://a.localhost:${site.port}/slow.bin`);
      expect((await host.results()).map((each) => each.name)).toEqual(["slow.bin", "made.txt", "report.txt"]);
      await begin(`http://a.localhost:${site.port}/slow.bin?2`);
      await begin(`http://a.localhost:${site.port}/slow.bin?3`);
      const fourth = await begin(`http://a.localhost:${site.port}/slow.bin?4`);
      expect(await fourth.failure()).toBeString();
      expect((await host.results()).map((each) => each.name)).toEqual(["slow.bin", "slow.bin", "slow.bin"]);
    } finally {
      await a.close();
    }
  }, 60_000);

  it("answers a page's dialogs at once, never OK to a confirm, so neither the agent nor the tab's picture waits on one", async () => {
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
      const id = (await host.tabs()).find((tab) => tab.address === `http://a.localhost:${site.port}/alert`)!.id;
      expect(await within(host.picture(id))).not.toBeNull();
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

  it("refuses what reaches past a launch's tabs: closing the browser, a new profile, more tabs than its share", async () => {
    const a = await connect(tokens.a);
    try {
      for (const method of ["Browser.close", "Target.createBrowserContext", "Target.attachToBrowserTarget"]) expect(await raw(method)).toMatch(/not offered/);
      // any JSON value parses: one that is no command is passed over, and the connection goes on
      expect(await raw("Browser.getVersion", ["null", "5", "[]"])).toBe("answered");
      await expect(a.newContext()).rejects.toThrow();
      const context = a.contexts()[0]!;
      // asked for all at once, as many as its share open and the rest are refused
      const before = context.pages().length;
      const asked = await Promise.allSettled(Array.from({ length: MAX_AGENT_TABS + 4 }, () => context.newPage()));
      expect(asked.filter((each) => each.status === "fulfilled")).toHaveLength(MAX_AGENT_TABS - before);
      for (const each of asked) if (each.status === "rejected") expect(String(each.reason)).toMatch(/most tabs/);
      await expect(context.newPage()).rejects.toThrow(/most tabs/);
      expect(host.started).toBe(true);
    } finally {
      await a.close();
    }
  }, 60_000);

  it("ends a connection whose token was taken back, and closes that launch's tabs", async () => {
    const a = await connect(tokens.a);
    const ended = new Promise<void>((done) => a.once("disconnected", () => done()));
    rmSync(join(root, "tokens", `${keyA}.token`));
    await expect(a.contexts()[0]!.newPage()).rejects.toThrow();
    await ended;
    await host.sweep();
    writeToken(keyA, tokens.a, "pa");
    const again = await connect(tokens.a);
    try {
      expect(again.contexts()[0]!.pages()).toHaveLength(0);
    } finally {
      await again.close();
    }
  }, 60_000);

  it("closes the browser once nothing used it for a while, or when the setting goes off, and starts it again for the next agent", async () => {
    await host.sweep();
    clock += IDLE_MS;
    await host.sweep();
    expect(host.started).toBe(false);
    const a = await connect(tokens.a);
    expect(host.started).toBe(true);
    await a.close();
    enabled = false;
    await host.sweep();
    expect(host.started).toBe(false);
    expect((await fetch(`http://127.0.0.1:${port}/json/version`, { headers: { authorization: `Bearer ${tokens.a}` } })).status).toBe(404);
    enabled = true;
  }, 60_000);
});
