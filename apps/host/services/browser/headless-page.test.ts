import { expect, it, jest } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { AgentCdp } from "./agent-cdp.ts";
import { AgentBrowser, wheeled, type PageWindow } from "./headless-page.ts";

it("refuses at once a browser that cannot be started, rather than waiting on it, and tries again for the next page", () => withTempDir("ovis-headless-", async (dir) => {
  const chrome = join(dir, "chrome");
  writeFileSync(chrome, "#!/bin/sh\n");
  chmodSync(chrome, 0o600);
  await withEnv({ OVIS_CHROME_PATH: chrome }, async () => {
    const profile = join(dir, "agent-browser");
    // a folder left open to others, by an earlier release or by hand
    mkdirSync(profile, { mode: 0o755 });
    chmodSync(profile, 0o755);
    const browser = new AgentBrowser(profile);
    const exits: string[] = [];
    const open = () => browser.openPage({ onFrame: () => undefined, onExit: () => exits.push("exit") }).then(() => null, (error: unknown) => error as Error & { cause?: { code?: string } });
    for (const failure of [await open(), await open()]) {
      expect(failure?.message).toBe("the browser could not be started (EACCES)");
      expect(failure?.cause?.code).toBe("EACCES");
    }
    expect(exits).toEqual([]);
    // the agent's sign-ins are this user's alone
    if (process.platform !== "win32") expect(statSync(profile).mode & 0o777).toBe(0o700);
  });
}));

/**
 * A browser as the launcher meets one, on the pipe Chrome speaks on (commands on its descriptor 3, answers on 4). As
 * Chrome on Linux was measured to do, it keeps a lock in its profile, which names the PC and its own process, and a
 * socket in a folder of the temp folder while it runs, takes both away when it is asked to close or its pipe ends, and
 * leaves both behind when a signal ends it. A lock an earlier one left gives way to its own, unless it names another
 * PC or a process that runs on this one: the browser then ends as it starts, with Chrome's code for a profile that
 * another browser has (21). It writes the arguments it was started with, what it found of an earlier browser as it
 * started, each call it heard (with the session it named) and a SIGTERM to `heard.log` beside the profile. Each attach
 * opens a session of its own, whose events (a screencast's frames, Runtime.enable's context) come with its ID. A script
 * is the number of times it changes the page (`5`) or has it drawn again as it was (`5 same`), each a frame of its own:
 * as Chrome was measured to do, it drops those it draws while three wait for their acknowledgement, and a screenshot has
 * it draw the page as it is once more. A page given another size than its first is drawn as a JPEG that says so in its
 * header, one change of it in a size of its own as a script asks (`1 900x600`).
 * It writes each call on a session to `asked.log` too, as JSON: when, the session, the method and what it named.
 * As Chrome does: a page or a window of one comes with a session on it, and waits for the word to run. The script `window`
 * opens one, `window slow` one whose page takes long to come and that shows nothing before, and `window left` one that names
 * nobody as its opener, as a click with Ctrl does; `end` closes the one it runs in. Each has pictures and an address of its own.
 * `window Target.attachToTarget` opens one that closes with the answer to that call, both in one go.
 * As Chrome does, too: a page whose address says `slow` stays on its way until it is stopped, and does not say meanwhile where
 * it is scrolled to. A wheel of 404 pixels and a size as wide get no answer, as some that is under way as another page
 * comes, nor does one that is sent to the address `404`, as by a server that says nothing. A picture
 * of a page whose address says `long` is taken until the next script, ends with the page in the size it began in, and is
 * never answered where another page comes first.
 * OVIS_FAKE_BROWSER: `no-sandbox` and `leaves` end it as it starts, whatever lock is there; `hangs` keeps it running when
 * it is asked to close or sent a SIGTERM; `plain` draws no page sharper than one dot to a pixel, as an older one; a call's
 * name ends it at that call, as a crash would.
 */
const FAKE_BROWSER = String.raw`
const { appendFileSync, createReadStream, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync, writeSync } = require("node:fs");
const { hostname } = require("node:os");
const { dirname, join } = require("node:path");
const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const how = process.env.OVIS_FAKE_BROWSER;
const note = (line) => appendFileSync(join(dirname(profile), "heard.log"), line + "\n");
const links = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
note("args " + JSON.stringify(process.argv.slice(2)));
note("found " + JSON.stringify({ profile: readdirSync(profile).filter((name) => links.includes(name)), temp: readdirSync(process.env.TMPDIR) }));
if (how === "no-sandbox") { process.stderr.write("[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox!\n"); process.exit(1); }
if (how === "leaves") process.exit(0);
const runs = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let held = null;
try { held = readlinkSync(join(profile, "SingletonLock")); } catch {}
if (held !== null && (held.slice(0, held.lastIndexOf("-")) !== hostname() || runs(Number(held.slice(held.lastIndexOf("-") + 1))))) process.exit(21);
for (const name of links) rmSync(join(profile, name), { force: true });
const folder = mkdtempSync(join(process.env.TMPDIR, "org.chromium.Chromium."));
writeFileSync(join(folder, "SingletonSocket"), "");
symlinkSync("cookie", join(folder, "SingletonCookie"));
symlinkSync(hostname() + "-" + process.pid, join(profile, "SingletonLock"));
symlinkSync(join(folder, "SingletonSocket"), join(profile, "SingletonSocket"));
symlinkSync("cookie", join(profile, "SingletonCookie"));
const closed = () => {
  for (const name of links) rmSync(join(profile, name), { force: true });
  rmSync(folder, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", () => { note("SIGTERM"); if (how !== "hangs") process.exit(0); });
const answers = {
  "Browser.getVersion": { protocolVersion: "1.3", product: (how === "shell" ? "Headless" : "") + "Chrome/159.0.8154.6", revision: "@1", userAgent: "HeadlessChrome/159.0.0.0", jsVersion: "15.9" },
  "Runtime.evaluate": { result: { type: "undefined" } },
  "Page.getLayoutMetrics": { cssVisualViewport: { pageX: 0, pageY: 300 } },
};
let sessions = 0;
let together = null;
const send = (message) => { const text = JSON.stringify(message) + "\0"; if (together === null) writeSync(4, text); else together += text; };
/** how many dots the screen has to a pixel */
let ratio = 1;
/**
 * A page: its changes, how large it is shown, where it was and is, and its title, which Chrome tells by itself only as the page comes: its
 * address, that is. By each session, its screencast by the frames that wait for their acknowledgement; the pictures that are being taken;
 * and the sessions that asked to hear of it.
 */
const pages = new Map(), on = new Map();
const make = (targetId, url, openerId) => {
  const page = { targetId, openerId, changes: 0, room: [1280, 800], past: { currentIndex: 0, entries: [{ id: 1, url }] }, title: "", casts: new Map(), taking: [], hear: new Set() };
  pages.set(targetId, page);
  return page;
};
const attach = (page) => { const sessionId = "session-" + ++sessions; on.set(sessionId, page); return sessionId; };
const dots = (page) => page.room.map((pixels) => Math.ceil(pixels * ratio)).join("x");
const info = (page, as = page.title) => ({ targetInfo: { targetId: page.targetId, type: "page", url: page.past.entries[page.past.currentIndex].url, title: as, attached: true, browserContextId: "context-1", ...(page.openerId && { openerId: page.openerId }) } });
/** as Chrome does with Target.setAutoAttach, which has it wait */
const comes = (page) => {
  send({ method: "Target.targetCreated", params: info(page) });
  send({ method: "Target.attachedToTarget", params: { sessionId: attach(page), waitingForDebugger: true, ...info(page) } });
};
const sized = (text) => { const [w, h] = text.split("x").map(Number); return Buffer.from([255, 216, 255, 192, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255]); };
const picture = (sessionId, as = dots(on.get(sessionId))) => Buffer.concat([...(as === "1280x800" ? [] : [sized(as)]), Buffer.from(sessionId + (on.get(sessionId).changes > 0 ? " change " + on.get(sessionId).changes : ""))]).toString("base64");
const draw = (sessionId, as) => {
  const { casts } = on.get(sessionId), waiting = casts.get(sessionId);
  if (waiting === 3) return;
  casts.set(sessionId, waiting + 1);
  send({ method: "Page.screencastFrame", params: { data: picture(sessionId, as), sessionId: 1, metadata: { deviceWidth: 1280, deviceHeight: 800, scrollOffsetX: 0, scrollOffsetY: 200 } }, sessionId });
};
const say = (page, method, params) => { for (const sessionId of page.hear) send({ method, params, sessionId }); };
const arrive = (page, named) => {
  const { url } = page.past.entries[page.past.currentIndex], frameId = page.targetId;
  page.title = named;
  page.taking.length = 0;
  send({ method: "Target.targetInfoChanged", params: info(page, url) });
  say(page, "Page.frameStartedLoading", { frameId });
  say(page, "Page.frameNavigated", { frame: { id: frameId, url } });
  if (!url.includes("slow")) say(page, "Page.frameStoppedLoading", { frameId });
};
/** a page that is closed: its sessions end, and what they were asked last is not answered */
const ends = (page) => {
  if (!pages.delete(page.targetId)) return;
  for (const [sessionId, its] of on) if (its === page) { on.delete(sessionId); send({ method: "Target.detachedFromTarget", params: { sessionId, targetId: page.targetId } }); }
  send({ method: "Target.targetDestroyed", params: { targetId: page.targetId } });
};
let made = 0;
let buffer = "";
const input = createReadStream(null, { fd: 3, encoding: "utf8" });
input.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
    const { id, method, params, sessionId } = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    // a call on a session names it, and a detach the session it ends
    note(method + (sessionId ? " @" + sessionId : "") + (method === "Target.detachFromTarget" ? " " + params.sessionId : ""));
    if (sessionId || /^(Emulation|Target)/.test(method)) appendFileSync(join(dirname(profile), "asked.log"), JSON.stringify([Date.now(), sessionId ?? "browser", method, params]) + "\n");
    if (method === how && !method.endsWith("Screen")) process.kill(process.pid, "SIGKILL");
    if (method === how || (how === "Emulation.addScreen" && method === "Emulation.updateScreen")) { send({ id, error: { code: -32601, message: "'" + method + "' wasn't found" } }); continue; }
    if (method === "Emulation.addScreen") { send({ id, result: { screenInfo: { id: "screen at " + params.left } } }); continue; }
    if (method === "Emulation.updateScreen" && how !== "blurred") ratio = params.devicePixelRatio;
    const page = on.get(sessionId);
    if (sessionId && !page) { send({ id, error: { code: -32001, message: "Session with given id not found." } }); continue; }
    if (method === "Target.createTarget") { const { targetId } = make("page-" + ++made, "about:blank"); comes(pages.get(targetId)); send({ id, result: { targetId } }); continue; }
    if (method === "Target.closeTarget") { send({ id, result: { success: true } }); if (pages.has(params.targetId)) ends(pages.get(params.targetId)); continue; }
    const brief = pages.get(params?.targetId);
    if (brief?.past.entries[0].url === method) {
      together = "";
      send({ id, result: method === "Target.attachToTarget" ? { sessionId: attach(brief) } : info(brief) });
      ends(brief);
      writeSync(4, together);
      together = null;
      continue;
    }
    if (method === "Target.attachToTarget") { send({ id, result: { sessionId: attach(pages.get(params.targetId)) } }); continue; }
    if (method === "Target.getTargetInfo") { if (pages.has(params.targetId)) send({ id, result: info(pages.get(params.targetId)) }); else send({ id, error: { code: -32602, message: "No target with given id found" } }); continue; }
    if (method === "Emulation.setVisibleSize" || (method === "Emulation.setDeviceMetricsOverride" && !params.dontSetVisibleSize)) page.room = [params.width, params.height];
    if (method === "Page.enable") page.hear.add(sessionId);
    const { past, casts, taking } = page ?? {}, url = past?.entries[past.currentIndex].url ?? "";
    if (method === "Page.getNavigationHistory") { send({ id, result: past }); continue; }
    if (params?.deltaY === 404 || params?.width === 404 || params?.url === "https://example.com/404" || (method === "Browser.close" && how === "hangs")) continue;
    if (method === "Page.getLayoutMetrics" && url.includes("slow")) continue;
    // each session's events come with its ID: a frame for a screencast, a context for Runtime.enable before its answer
    if (method === "Runtime.enable" && sessionId) send({ method: "Runtime.executionContextCreated", params: { context: { id: 1 } }, sessionId });
    // a call Chrome leaves unanswered, as a promise that never settles leaves Runtime.awaitPromise
    if (method === "Runtime.awaitPromise") continue;
    if (method === "Page.captureScreenshot") {
      const before = page.room;
      taking.push(() => {
        page.room = before;
        for (const session of casts.keys()) draw(session);
        send({ id, result: { data: picture(sessionId) } });
      });
    }
    if (page && (method === "Runtime.evaluate" || !url.includes("long"))) for (const done of taking.splice(0)) done();
    if (method === "Page.captureScreenshot") continue;
    // what a script does that closes its window is not answered any more
    if (method === "Runtime.evaluate" && params.expression === "end") { ends(page); continue; }
    if (method === "Runtime.evaluate" && params.expression.startsWith("window")) {
      const kind = params.expression.split(" ")[1];
      if (kind === "left") say(page, "Page.frameRequestedNavigation", { frameId: page.targetId, disposition: "newTab", url: "https://example.com/left" });
      comes(make("window-" + ++made, kind ?? "", kind === "left" ? undefined : page.targetId));
    }
    send({ id, result: answers[method] ?? {} });
    // a navigation of any session changes the page's target, its address and its title
    if (method === "Page.navigate") {
      past.entries.splice(++past.currentIndex, Infinity, { id: past.entries.length + 1, url: params.url });
      arrive(page, "Opened " + params.url);
    }
    if (method === "Page.navigateToHistoryEntry") {
      past.currentIndex = past.entries.findIndex((entry) => entry.id === params.entryId);
      arrive(page, "Back at " + past.entries[past.currentIndex].url);
    }
    if (method === "Page.stopLoading") say(page, "Page.frameStoppedLoading", { frameId: page.targetId });
    if (method === "Page.startScreencast") { casts.set(sessionId, 0); if (!url.includes("slow")) draw(sessionId); }
    if (method === "Page.screencastFrameAck" && casts.has(sessionId)) casts.set(sessionId, casts.get(sessionId) - 1);
    if (method === "Runtime.evaluate") {
      const [times, as] = params.expression.split(" ");
      for (let left = Number(times); left > 0; left--) {
        if (as !== "same") page.changes += 1;
        for (const session of casts.keys()) draw(session, as === "same" ? undefined : as);
      }
    }
    if (method === "Browser.close") closed();
  }
});
input.on("end", closed);
`;

const EVENTS = { onFrame: () => undefined, onExit: () => undefined };
/** waits, for at most 5 s, until it is so */
const until = async (so: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 500 && !so(); tries++) await Bun.sleep(10);
};
const LINKS = ["SingletonCookie", "SingletonLock", "SingletonSocket"];

interface Leftovers { profile: string[]; temp: string[] }

interface FakeBrowser {
  browser: AgentBrowser;
  /** what the profile and the temp folder hold of a browser now */
  left: () => Leftovers;
  /** what each browser found of an earlier one as it started, the first one first */
  found: () => Leftovers[];
  heard: () => string[];
  /** each call of that kind, `Input.` say, on a session, the server's own unless it is named, or the "browser" itself: when, which, and what it named */
  asked: (kind: string, session?: string) => { at: number; method: string; params: Record<string, unknown> }[];
  /** who has the profile, as its lock says */
  lock: () => string | null;
  /** puts another browser's lock on the profile, in place of the one that is there */
  hold: (theirs: string) => void;
  /** waits until the browser closed last is gone: the next start waits for it, and its own browser ends as it starts */
  gone: () => Promise<void>;
}

function withFakeBrowser(how: string, run: (fake: FakeBrowser) => Promise<void>): Promise<void> {
  return withTempDir("ovis-headless-", (dir) => {
    const chrome = join(dir, "chrome"), script = join(dir, "browser.js"), temp = join(dir, "tmp"), profile = join(dir, "agent-browser");
    writeFileSync(script, FAKE_BROWSER);
    // exec: the launcher's child is the browser itself, as Chrome's own launcher script makes it
    writeFileSync(chrome, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(chrome, 0o755);
    mkdirSync(temp);
    const log = join(dir, "heard.log"), lock = join(profile, "SingletonLock");
    const browser = new AgentBrowser(profile, how === "mac");
    const lines = (path: string): string[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "") : [];
    const heard = (): string[] => lines(log);
    return withEnv({ OVIS_CHROME_PATH: chrome, OVIS_FAKE_BROWSER: how, TMPDIR: temp }, () => run({
      browser, heard,
      asked: (kind, on = "session-1") => lines(join(dir, "asked.log")).map((line) => JSON.parse(line) as [number, string, string, Record<string, unknown>])
        .filter(([, session, method]) => session === on && method.startsWith(kind)).map(([at, , method, params]) => ({ at, method, params })),
      left: () => ({ profile: readdirSync(profile).filter((name) => LINKS.includes(name)).sort(), temp: readdirSync(temp) }),
      found: () => heard().filter((line) => line.startsWith("found ")).map((line) => JSON.parse(line.slice("found ".length)) as Leftovers),
      lock: () => { try { return readlinkSync(lock); } catch { return null; } },
      hold: (theirs) => { mkdirSync(profile, { recursive: true }); rmSync(lock, { force: true }); symlinkSync(theirs, lock); },
      gone: async () => {
        process.env["OVIS_FAKE_BROWSER"] = "leaves";
        await browser.openPage(EVENTS).catch(() => undefined);
      },
    }));
  });
}

it.skipIf(process.platform === "win32")("closes the browser over its pipe, with no signal, so that it leaves nothing in the profile or the temp folder for the next one", () => withFakeBrowser("", async ({ browser, left, found, heard, gone }) => {
  (await browser.openPage(EVENTS)).close();
  // the next browser starts once the one before it is gone: what it finds is what that one left
  const next = await browser.openPage(EVENTS);
  expect(found()[1]).toEqual({ profile: [], temp: [] });
  expect(heard().filter((line) => line === "Browser.close" || line === "SIGTERM")).toEqual(["Browser.close"]);
  next.close();
  await gone();
  expect(heard().filter((line) => line === "Browser.close" || line === "SIGTERM")).toEqual(["Browser.close", "Browser.close"]);
  expect(left()).toEqual({ profile: [], temp: [] });
}));

it.skipIf(process.platform === "win32")("gives an agent's own connection a session of its own on the page: it hears none of the panel's frames, and the panel none of its events", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  const frames: ControlFrame[] = [];
  const page = await browser.openPage({ onFrame: (frame) => frames.push(frame!), onExit: () => undefined });
  const sent: { id?: number; method?: string; sessionId?: string; result?: unknown; error?: { code: number } }[] = [];
  const agent = new AgentCdp(page, { did: () => undefined }, { send: (text) => sent.push(JSON.parse(text)), close: () => undefined });
  /** waits, for at most 2 s, until `done` says the agent was sent what it waits for */
  const told = async (done: () => boolean): Promise<void> => {
    for (let tries = 0; tries < 200 && !done(); tries++) await Bun.sleep(10);
  };
  const answered = (id: number) => told(() => sent.some((message) => message.id === id));
  agent.handle(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } }));
  await answered(1);
  // the server's own session is the first; the agent's is another
  const own = sent.find((message) => message.method === "Target.attachedToTarget") as { params: { sessionId: string; targetInfo: { browserContextId: string } } } | undefined;
  expect(own?.params.sessionId).toBe("session-2");
  expect(own?.params.targetInfo.browserContextId).toBe("context-1");
  agent.handle(JSON.stringify({ id: 2, method: "Runtime.enable", sessionId: "session-2" }));
  agent.handle(JSON.stringify({ id: 3, method: "Page.startScreencast", params: { format: "jpeg" }, sessionId: "session-2" }));
  agent.handle(JSON.stringify({ id: 4, method: "Page.stopScreencast", sessionId: "session-1" }));
  await answered(3);
  await told(() => sent.some((message) => message.method === "Page.screencastFrame"));
  // the server's session is refused at once; the agent's own answers come in their place among its events
  expect(sent.map((message) => message.id ?? `${message.method} ${message.sessionId ?? ""}`)).toEqual([
    "Target.attachedToTarget ", 1, 4, "Runtime.executionContextCreated session-2", 2, 3, "Page.screencastFrame session-2",
  ]);
  expect(sent.find((message) => message.id === 4)?.error?.code).toBe(-32001);
  // the panel's frames are the server's session's alone
  expect(frames.map((frame) => frame.data)).toEqual([`data:image/jpeg;base64,${Buffer.from("session-1").toString("base64")}`]);
  agent.close();
  await until(() => heard().at(-1)!.startsWith("Emulation."));
  page.close();
  await gone();
  const calls = heard().filter((line) => !line.startsWith("args ") && !line.startsWith("found "));
  expect(calls).toContain("Page.startScreencast @session-2");
  // a session that ends undoes the size of the view it may have set: the server sets its own again
  expect(calls.slice(calls.indexOf("Target.detachFromTarget session-2")).slice(0, 2)).toEqual(["Target.detachFromTarget session-2", "Emulation.setDeviceMetricsOverride @session-1"]);
  expect(calls).not.toContain("Page.stopScreencast @session-1");
}));

it.skipIf(process.platform === "win32")("tells an agent's tool of no window that has closed by then, and of the end of one that closed as soon as it had a session there", () => withFakeBrowser("", async ({ browser, gone }) => {
  const sent: { id?: number; method?: string; params?: { targetInfo?: { targetId: string }; targetId?: string } }[] = [];
  const page = await browser.openPage({ ...EVENTS, onWindow: (window) => agent.came(window) });
  const agent = new AgentCdp(page, { did: () => undefined }, { send: (text) => sent.push(JSON.parse(text)), close: () => undefined });
  const told = (targetId: string): string[] => sent.flatMap(({ method, params }) => method && (params?.targetInfo?.targetId ?? params?.targetId) === targetId ? [method] : []);
  agent.handle(JSON.stringify({ id: 1, method: "Target.setDiscoverTargets", params: { discover: true } }));
  await until(() => sent.some(({ id }) => id === 1));
  await page.evaluate("window Target.getTargetInfo");
  agent.handle(JSON.stringify({ id: 2, method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } }));
  await until(() => sent.some(({ id }) => id === 2));
  await page.evaluate("window Target.attachToTarget");
  await until(() => told("window-3").includes("Target.detachedFromTarget"));
  expect([page.windows(), told("window-2"), told("window-3")]).toEqual([[], [], ["Target.targetCreated", "Target.attachedToTarget", "Target.detachedFromTarget", "Target.targetDestroyed"]]);
  agent.close();
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("shows a page that rests as it is, though Chrome dropped its last changes, and asks for it only after frames that came close together", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  const frames: string[] = [];
  const page = await browser.openPage({ onFrame: (frame) => frames.push(Buffer.from(frame!.data.slice("data:image/jpeg;base64,".length), "base64").toString()), onExit: () => undefined });
  const calls = (method: string): number => heard().filter((line) => line === `${method} @session-1`).length;
  /** waits until the browser heard `count` acknowledgements, and what the server sent with the last of them */
  const acknowledged = async (count: number): Promise<void> => {
    for (let tries = 0; tries < 200 && calls("Page.screencastFrameAck") < count; tries++) await Bun.sleep(10);
    await page.evaluate("0");
  };
  await acknowledged(1);
  await page.evaluate("1");
  await acknowledged(2);
  expect(frames).toEqual(["session-1", "session-1 change 1"]);
  expect(calls("Page.captureScreenshot")).toBe(0);
  await page.evaluate("5");
  // the three that waited, and the one drawn for the screenshot, which is shown once
  await acknowledged(6);
  expect(frames.slice(2)).toEqual(["session-1 change 2", "session-1 change 3", "session-1 change 4", "session-1 change 6"]);
  expect(calls("Page.captureScreenshot")).toBe(1);
  // the change after three frames that showed nothing new is dropped too
  await page.evaluate("3 same");
  await page.evaluate("1");
  await acknowledged(10);
  expect(frames.slice(6)).toEqual(["session-1 change 7"]);
  expect(calls("Page.captureScreenshot")).toBe(2);
  page.close();
  await gone();
}));

/** what a frame of the stand-in browser shows, without the header that a size of its own gave it */
const drawn = ({ data }: ControlFrame): string => Buffer.from(data.slice("data:image/jpeg;base64,".length), "base64").toString("latin1").replace(/^\xff\xd8.{9}/s, "");
const metrics = (width: number, height: number, sharpness = 1, scale = 1) => ({
  method: "Emulation.setDeviceMetricsOverride", params: { width, height, deviceScaleFactor: sharpness, mobile: false, ...(scale === 1 ? {} : { scale, dontSetVisibleSize: true }) },
});
const visible = (width: number, height: number) => ({ method: "Emulation.setVisibleSize", params: { width, height } });
/** the sizes the page was given after its first, by the calls that give them */
const sizes = (asked: FakeBrowser["asked"]) => asked("Emulation.").slice(2).map(({ method, params }) => ({ method, params }));
/** what the screen was changed to that the first page is on */
const screens = (asked: FakeBrowser["asked"]) => asked("Emulation.updateScreen", "browser").map(({ params }) => params);
const screen = (devicePixelRatio: number) => ({ screenId: "screen at 1280", width: 1280 * devicePixelRatio, height: 800 * devicePixelRatio, devicePixelRatio });

it.skipIf(process.platform === "win32")("gives the page the size of the window that shows it, on a screen as sharp as that one's, and its own again", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const frames: ControlFrame[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!) });
  const shown = () => frames.map((frame) => [frame.width, frame.height, drawn(frame)]);
  await until(() => frames.length === 1);
  void page.view({ width: 700, height: 500, sharpness: 2 });
  await until(() => page.size().width === 700);
  expect(page.size()).toEqual({ width: 700, height: 500 });
  await page.evaluate("1");
  await until(() => frames.length === 2);
  // one of another size, as they come on the way from one size to the next, is not the page as the window has it
  await page.evaluate("1 900x600");
  await until(() => frames.length === 3);
  expect(shown()).toEqual([[1280, 800, "session-1"], [700, 500, "session-1 change 1"], [700, 500, "session-1 change 2"]]);
  expect(asked("Page.captureScreenshot")).toHaveLength(1);
  await page.input([["Input.dispatchMouseEvent", { type: "mouseWheel", x: 10, y: 20.5, deltaX: 0, deltaY: 120 }], ["Input.insertText", { text: "hi" }]]);
  void page.view(null);
  await until(() => page.size().width === 1280);
  expect(page.size()).toEqual({ width: 1280, height: 800 });
  await page.evaluate("1");
  await until(() => frames.length === 4);
  expect(shown()[3]).toEqual([1280, 800, "session-1 change 3"]);
  expect(asked("Input.").map(({ params }) => params)).toEqual([{ type: "mouseWheel", x: 10, y: 20.5, deltaX: 0, deltaY: 120 }, { text: "hi" }]);
  expect([sizes(asked), screens(asked)]).toEqual([[metrics(700, 500, 2), metrics(1280, 800)], [screen(2), screen(1)]]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives each page a window on a screen of its own, and the place of one that is closed to the next", () => withFakeBrowser("", async ({ browser, asked, heard, gone }) => {
  const [first, second] = [await browser.openPage(EVENTS), await browser.openPage(EVENTS)];
  first.close();
  await until(() => heard().includes("Emulation.removeScreen"));
  expect(asked("Emulation.removeScreen", "browser")[0]?.params).toEqual({ screenId: "screen at 1280" });
  await second.evaluate("0");
  const third = await browser.openPage(EVENTS), at = (left: number) => ({ left, top: 0, width: 1280, height: 800 });
  expect(asked("Emulation.addScreen", "browser").map(({ params }) => params)).toEqual([at(1280), at(2560), at(1280)]);
  expect(asked("Target.createTarget", "browser").map(({ params }) => params)).toEqual([1280, 2560, 1280].map((left) => ({ url: "about:blank", newWindow: true, ...at(left) })));
  second.close();
  third.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("draws a very large window less sharp, shown smaller on its screen, and takes a picture for the page's that Chrome made a dot larger", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const frames: ControlFrame[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!) });
  for (const view of [{ width: 2000, height: 500, sharpness: 3 }, { width: 4000, height: 4000, sharpness: 2 }, { width: 1000, height: 900, sharpness: 0.75 }, { width: 561, height: 705, sharpness: 1.25 }]) {
    void page.view(view);
    await until(() => frames.at(-1)?.width === view.width);
  }
  expect(sizes(asked)).toEqual([
    metrics(2000, 500, 2), metrics(4000, 4000, 0.5, 0.5), visible(2000, 2000), metrics(1000, 900, 0.75, 0.75), visible(750, 675), metrics(561, 705, 1.25),
  ]);
  expect(screens(asked)).toEqual([screen(2), screen(1), screen(1.25)]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("shows the page smaller on a screen sharper than the window where that has to have a whole number, as on a Mac, and never larger", () => withFakeBrowser("mac", async ({ browser, asked, gone }) => {
  const frames: ControlFrame[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!) });
  void page.view({ width: 700, height: 500, sharpness: 1.5 });
  await until(() => frames.at(-1)?.width === 700);
  await page.input([["Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20 }]]);
  void page.view({ width: 700, height: 500, sharpness: 2 });
  await until(() => sizes(asked).length === 3);
  await page.input([["Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20 }]]);
  expect([sizes(asked), screens(asked)]).toEqual([[metrics(700, 500, 1.5, 0.75), visible(525, 375), metrics(700, 500, 2)], [screen(2)]]);
  expect(asked("Input.").map(({ params }) => params)).toEqual([{ type: "mouseMoved", x: 7.5, y: 15 }, { type: "mouseMoved", x: 10, y: 20 }]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("draws none sharper than one dot to a pixel where Chrome gives no screen, cannot make it sharper, or takes that and draws it as before", async () => {
  for (const [how, asks, window] of [["shell", 0, false], ["Emulation.addScreen", 0, false], ["Emulation.updateScreen", 1, true], ["blurred", 2, true]] as const) await withFakeBrowser(how, async ({ browser, asked, gone }) => {
    const frames: ControlFrame[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!) });
    for (const [width, height] of [[700, 500], [800, 500], [4000, 4000]] as const) {
      void page.view({ width, height, sharpness: 2 });
      await until(() => frames.at(-1)?.width === width);
      expect([how, frames.at(-1)?.width]).toEqual([how, width]);
    }
    await page.input([["Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20 }]]);
    expect([how, sizes(asked), screens(asked)]).toEqual([how, [...(asks ? [metrics(700, 500, 2)] : []), metrics(700, 500), metrics(800, 500), metrics(4000, 4000, 0.5, 0.5), visible(2000, 2000)], [screen(2), screen(1)].slice(0, asks)]);
    expect(asked("Input.")[0]?.params).toEqual({ type: "mouseMoved", x: 5, y: 10 });
    expect(asked("Target.createTarget", "browser")[0]?.params["newWindow"]).toBe(window ? true : undefined);
    page.close();
    await gone();
  });
});

it.skipIf(process.platform === "win32")("gives the page a size that comes while a picture is taken of it only after that, as Chrome sets it back then, and counts input in the one it has", () => withFakeBrowser("mac", async ({ browser, asked, gone }) => {
  const frames: ControlFrame[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!) });
  void page.go({ url: "https://example.com/long" });
  await until(() => page.url() !== "about:blank");
  void page.view({ width: 700, height: 500, sharpness: 1.5 });
  // it rests in that size, and is taken as it is
  await until(() => asked("Page.captureScreenshot").length === 1);
  void page.view({ width: 800, height: 600, sharpness: 1 });
  await page.input([["Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20 }]]);
  expect(page.size()).toEqual({ width: 700, height: 500 });
  expect(asked("Input.")[0]?.params).toEqual({ type: "mouseMoved", x: 7.5, y: 15 });
  await page.evaluate("0");
  await until(() => page.size().width === 800);
  await page.evaluate("1");
  await until(() => frames.at(-1)?.width === 800);
  expect(frames.at(-1)).toMatchObject({ width: 800, height: 600 });
  expect(drawn(frames.at(-1)!)).toBe("session-1 change 1");
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("takes an agent's picture of the page as it is by its turn, and says how large that is", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS);
  void page.go({ url: "https://example.com/long" });
  await until(() => page.url() !== "about:blank");
  void page.view({ width: 700, height: 500, sharpness: 2 });
  await until(() => asked("Page.captureScreenshot").length === 1);
  void page.view({ width: 800, height: 600, sharpness: 2 });
  const picture = page.screenshot();
  await page.input([["Input.insertText", { text: "a" }]]);
  // it may be scrolled elsewhere before that
  expect(asked("Page.getLayoutMetrics")).toEqual([]);
  await page.evaluate("0");
  await until(() => asked("Page.captureScreenshot").length === 2);
  await page.evaluate("0");
  expect(await picture).toMatchObject({ width: 800, height: 600 });
  expect(asked("Page.captureScreenshot")[1]?.params).toEqual({ format: "png", clip: { x: 0, y: 300, width: 800, height: 600, scale: 0.5 } });
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives up a picture that another page left unanswered, sizes the page again and takes the next one of that page", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS);
  void page.go({ url: "https://example.com/long" });
  await until(() => page.url() !== "about:blank");
  const lost = page.screenshot().catch((error: Error) => error.message);
  await until(() => asked("Page.captureScreenshot").length === 1);
  void page.go({ url: "https://example.com/" });
  expect(await lost).toBe("another page came");
  expect(Buffer.from((await page.screenshot()).data, "base64").toString()).toBe("session-1");
  expect(sizes(asked)).toEqual([metrics(1280, 800)]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("lets an agent's own connection count in the page's pixels while a window shows the page sharper, and not take its size from it", () => withFakeBrowser("mac", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS);
  const session = await page.wire.attach((id) => id);
  const ask = (method: string, params: Record<string, unknown> = {}) => new Promise<unknown>((resolve) => page.wire.forward(method, params, session, resolve));
  const point = { type: "mouseMoved", x: 10, y: 20 }, touch = { type: "touchStart", touchPoints: [{ x: 1, y: 2, force: 1 }] }, drag = { type: "drop", x: 10, y: 20, data: {} };
  // as it asks for them, while no window does
  await ask("Input.dispatchMouseEvent", point);
  await ask("Page.captureScreenshot", { format: "png" });
  void page.view({ width: 700, height: 500, sharpness: 1.25 });
  await until(() => page.size().width === 700);
  expect([await ask("Emulation.setDeviceMetricsOverride", { width: 1, height: 1 }), await ask("Emulation.clearDeviceMetricsOverride")]).toEqual([{ result: {} }, { result: {} }]);
  await ask("Input.dispatchMouseEvent", point);
  await ask("Input.dispatchTouchEvent", touch);
  await ask("Input.dispatchDragEvent", drag);
  expect(asked("", session).map(({ params }) => params)).toEqual([
    point, { format: "png" }, { ...point, x: 6.25, y: 12.5 }, { ...touch, touchPoints: [{ x: 0.625, y: 1.25, force: 1 }] }, drag,
  ]);
  // its picture is taken on the server's own session, one dot to a pixel as the page counts them
  const clip = { x: 1, y: 2, width: 3, height: 4, scale: 1 }, answers = [await ask("Page.captureScreenshot", { format: "png" }), await ask("Page.captureScreenshot", { clip })];
  expect(answers).toEqual([{ result: { data: expect.any(String) } }, { result: { data: expect.any(String) } }]);
  const heard: unknown[] = [];
  page.wire.forward("Page.captureScreenshot", {}, session, (reply) => heard.push(reply))();
  await page.screenshot();
  const whole = { x: 0, y: 300, width: 700, height: 500, scale: 0.8 };
  expect(asked("Page.captureScreenshot").map(({ params }) => params).filter((params) => params["format"] !== "jpeg")).toEqual([{ format: "png", clip: whole }, { clip: { ...clip, scale: 0.8 } }, { clip: whole }, { format: "png", clip: whole }]);
  expect(heard).toEqual([]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("takes a picture for an agent in a window sharper than its own while another page is on its way too, of where the last frame was", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS);
  void page.view({ width: 700, height: 500, sharpness: 2 });
  await until(() => page.size().width === 700);
  void page.go({ url: "https://example.com/slow" });
  await until(() => page.way().loading);
  await page.screenshot();
  expect(asked("Page.captureScreenshot").map(({ params }) => params).find(({ format }) => format === "png")).toEqual({ format: "png", clip: { x: 0, y: 200, width: 700, height: 500, scale: 0.5 } });
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("shows a window that the page opens in front of it, in the page's size from before it runs, until it closes: then the page is shown as it is by then", () => withFakeBrowser("", async ({ browser, asked, heard, gone }) => {
  const frames: ControlFrame[] = [], opened: PageWindow[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!), onWindow: (window) => opened.push(window) });
  void page.view({ width: 700, height: 500, sharpness: 2 });
  await page.evaluate("1");
  await until(() => drawn(frames.at(-1)!) === "session-1 change 1");
  await page.evaluate("window");
  await until(() => page.front() !== page);
  const window = page.front();
  expect([opened, page.windows()]).toEqual([[window], [window]]);
  await until(() => drawn(frames.at(-1)!) === "session-2");
  // it stands still until its last word, and with it the page that opened it: it was asked nothing whose answer is waited for
  const calls = heard().filter((line) => line.endsWith(" @session-2")).map((line) => line.split(" ")[0]);
  expect(calls.slice(0, 5)).toEqual(["Page.enable", "Emulation.setFocusEmulationEnabled", "Emulation.setDeviceMetricsOverride", "Page.startScreencast", "Runtime.runIfWaitingForDebugger"]);
  expect(asked("Emulation.setDeviceMetricsOverride", "session-2").map(({ method, params }) => ({ method, params }))).toEqual([metrics(700, 500, 2)]);
  // the page behind goes on and is not shown; its pictures are not acknowledged either, for which Chrome draws three more at most
  const acknowledged = asked("Page.screencastFrameAck").length;
  for (let change = 0; change < 9; change++) await page.evaluate("1");
  await window.evaluate("1");
  await until(() => drawn(frames.at(-1)!) === "session-2 change 1");
  await until(() => asked("Page.screencastFrameAck", "session-2").length === 2);
  expect(frames.map(drawn).filter((shown) => shown.startsWith("session-1"))).toEqual(["session-1", "session-1 change 1"]);
  expect(asked("Page.screencastFrameAck").length - acknowledged).toBe(0);
  // what it was asked as it closed is over
  void page.view({ width: 800, height: 600, sharpness: 2 });
  const input = window.input([wheeled(1, 1, 0, 404)]);
  expect(await window.evaluate("end").catch(({ message }: Error) => message)).toBe("the window closed");
  await input;
  expect([page.front(), page.windows()]).toEqual([page, []]);
  await until(() => drawn(frames.at(-1)!) === "session-1 change 10" && frames.at(-1)!.width === 800);
  expect([drawn(frames.at(-1)!), page.size()]).toEqual(["session-1 change 10", { width: 800, height: 600 }]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("says that a window whose page takes long to come shows nothing yet, and shows the one that is in front once that closed", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const frames: (string | null)[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame && drawn(frame)) });
  await until(() => frames.length === 1);
  await page.evaluate("window");
  await until(() => frames.at(-1) === "session-2");
  await page.evaluate("window slow");
  await until(() => frames.at(-1) === null);
  // it would say nothing before its page has come, and everything after that would wait for it
  expect(asked("Page.captureScreenshot", "session-3")).toEqual([]);
  expect(page.windows().map(({ targetId }) => targetId)).toEqual(["window-2", "window-3"]);
  page.front().close();
  expect(frames).toEqual(["session-1", "session-2", null, "session-2"]);
  page.windows()[0]!.close();
  expect(frames.at(-1)).toBe("session-1");
  await until(() => asked("Target.closeTarget", "browser").length === 2);
  expect(asked("Target.closeTarget", "browser").map(({ params }) => params["targetId"])).toEqual(["window-3", "window-2"]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("shows no picture of the page any more for a window that has drawn none of its own size yet, however many others that draws", () => withFakeBrowser("", async ({ browser, gone }) => {
  const frames: (ControlFrame | null)[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame) });
  void page.view({ width: 700, height: 500, sharpness: 1 });
  await until(() => frames.at(-1)?.width === 700);
  await page.evaluate("window slow");
  await until(() => page.front() !== page);
  // they come one after another, as while somebody makes the panel larger
  for (let tries = 0; tries < 200 && frames.at(-1) !== null; tries++) { await page.front().evaluate("1 900x600"); await Bun.sleep(10); }
  expect(frames.at(-1)).toBeNull();
  await page.front().evaluate("1");
  await until(() => frames.at(-1) !== null);
  expect(frames.at(-1)?.width).toBe(700);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("shows a window where Chrome draws none sharper, whether it came before that was found out or after", () => withFakeBrowser("blurred", async ({ browser, gone }) => {
  const frames: (string | null)[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame && drawn(frame)) });
  void page.view({ width: 700, height: 500, sharpness: 2 });
  for (const session of ["session-2", "session-3"]) {
    await page.evaluate("window");
    await until(() => frames.at(-1) === session);
    expect(frames.at(-1)).toBe(session);
  }
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("says where the page was as its picture was drawn that is shown again once a window has closed", () => withFakeBrowser("", async ({ browser, gone }) => {
  const frames: [shown: string | null, at?: string | undefined][] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame, at) => frames.push([frame && drawn(frame), at]) });
  const goes = async (url: string): Promise<void> => { void page.go({ url }); await until(() => page.url() === url); }, [first, next] = ["https://example.com/", "https://example.com/signed-in"];
  await goes(first);
  await page.evaluate("1");
  await until(() => frames.at(-1)![0] === "session-1 change 1");
  await page.evaluate("window");
  await until(() => page.front() !== page);
  await goes(next);
  page.front().close();
  expect([page.front().url(), frames.at(-1)]).toEqual([next, ["session-1 change 1", first]]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("keeps nothing of a window that has closed", () => withFakeBrowser("", async ({ browser, gone }) => {
  const page = await browser.openPage(EVENTS), { pipe, tabs } = (await browser["current"])!, kept = (): number[] => [pipe["listeners"].size, ...[...tabs].map(({ known }) => known.size)], before = kept();
  for (let times = 0; times < 3; times++) {
    await page.evaluate("window");
    await until(() => page.front() !== page);
    expect(kept()[0]).toBeGreaterThan(before[0]!);
    jest.useFakeTimers();
    page.front().close();
    // what it opened last may still come for a while
    jest.advanceTimersByTime(2_000);
    jest.useRealTimers();
    expect(kept()).toEqual(before);
  }
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives a window that names no page to the only one that has just asked for one, and closes one that may be another's, or one too many, only once it runs", () => withFakeBrowser("", async ({ browser, heard, asked, gone }) => {
  const [first, second] = [await browser.openPage(EVENTS), await browser.openPage(EVENTS)];
  const refused = (): string[] => asked("Target.closeTarget", "browser").map(({ params }) => params["targetId"] as string);
  await first.evaluate("window left");
  await until(() => first.windows().length === 1);
  // of these two it is not known whose it is
  await second.evaluate("window left");
  await until(() => refused().length === 1);
  expect([first.windows().length, second.windows().length, refused()]).toEqual([1, 0, ["window-4"]]);
  // what one of its windows opens is the page's too
  await first.front().evaluate("window");
  for (let more = 0; more < 4; more++) await first.evaluate("window");
  await until(() => refused().length === 2);
  expect([first.windows().length, second.windows().length, refused()]).toEqual([5, 0, ["window-4", "window-9"]]);
  // closed while it stands still, it would leave the page that opened it so for good
  expect(heard().filter((line) => line.startsWith("Target.closeTarget") || line.endsWith("@session-9"))).toEqual(["Target.closeTarget", "Runtime.runIfWaitingForDebugger @session-9", "Target.closeTarget"]);
  first.close();
  await until(() => asked("Target.closeTarget", "browser").length === 8);
  second.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("goes where a person has it go, back and on again, and tells of its way there", () => withFakeBrowser("", async ({ browser, gone }) => {
  const heard: string[] = [];
  const page = await browser.openPage({ ...EVENTS, onChange: () => heard.push(page.url()) });
  const at = async (url: string, way: ReturnType<typeof page.way>): Promise<void> => {
    await until(() => page.url() === url && JSON.stringify(page.way()) === JSON.stringify(way));
    expect([page.url(), page.way()]).toEqual([url, way]);
  };
  const [first, slow] = ["https://example.com/", "https://example.com/slow"];
  void page.go({ url: first });
  // the empty page it began as is none to go back to
  await at(first, { loading: false, back: false, forward: false });
  void page.go("back");
  void page.go({ url: slow });
  await at(slow, { loading: true, back: true, forward: false });
  page.wire.stopLoading();
  await at(slow, { loading: false, back: true, forward: false });
  void page.go("back");
  await at(first, { loading: false, back: false, forward: true });
  await until(() => page.title() === `Back at ${first}`);
  expect(page.title()).toBe(`Back at ${first}`);
  void page.go("forward");
  await at(slow, { loading: true, back: true, forward: false });
  expect(new Set(heard)).toEqual(new Set([first, slow]));
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("counts what a person asked for as under way until Chrome has taken it, however long that is, another page has come or this one is closed, and gives up only what was to fail by then", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const other = await browser.openPage(EVENTS), page = await browser.openPage(EVENTS);
  /** those of them that are over */
  const over: string[] = [], asks = () => {
    void page.input([wheeled(1, 1, 0, 404)]).then(() => over.push("input"));
    void page.view({ width: 404, height: 500 + over.length, sharpness: 1 }).then(() => over.push("size"));
    void page.go({ url: "https://example.com/404" }).then(() => over.push("address"));
  };
  jest.useFakeTimers();
  asks();
  // as an agent's, which is told after half a minute that it was not taken
  const late = page.input([wheeled(1, 1, 0, 404)], 30_000).catch(({ message }: Error) => message);
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  jest.advanceTimersByTime(60 * 60_000);
  jest.useRealTimers();
  await page.input([wheeled(1, 1, 0, 120)], 30_000);
  expect([await late, over]).toEqual(["Input.dispatchMouseEvent got no answer", []]);
  await page.go({ url: "https://example.com/next" });
  await until(() => over.length === 3);
  expect(over.sort()).toEqual(["address", "input", "size"]);
  await until(() => page.url() === "https://example.com/next");
  asks();
  await until(() => asked("Input.", "session-2").length === 4);
  page.close();
  await until(() => over.length === 6);
  expect(over).toHaveLength(6);
  other.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("takes a page that draws the same picture again and again less and less often, and loses no last one by that", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const frames: string[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(drawn(frame!)) });
  /** how long after these scripts the page was taken as it is, as the browser saw it */
  const taken = async (...scripts: string[]): Promise<number> => {
    const [before, from] = [asked("Page.captureScreenshot").length, asked("Runtime.evaluate").length];
    for (const script of scripts) await page.evaluate(script);
    await until(() => asked("Page.captureScreenshot").length > before);
    return asked("Page.captureScreenshot")[before]!.at - asked("Runtime.evaluate")[from]!.at;
  };
  // a clock that counts whole milliseconds may show one less
  for (const rest of [200, 400, 800]) expect(await taken("3 same")).toBeGreaterThanOrEqual(rest - 2);
  expect(frames).toEqual(["session-1"]);
  // the change is dropped, as three frames wait
  expect(await taken("3 same", "1")).toBeGreaterThanOrEqual(1_598);
  await until(() => frames.length === 2);
  expect(frames).toEqual(["session-1", "session-1 change 1"]);
  // with something new to see it is taken as soon as at first
  expect(await taken("3 same")).toBeLessThan(1_598);
  page.close();
  await gone();
}), 20_000);

it.skipIf(process.platform === "win32")("follows the page's address as Chrome tells of it, after a navigation of an agent's own connection too, and asks for the title it then has", () => withFakeBrowser("", async ({ browser, gone }) => {
  const page = await browser.openPage(EVENTS);
  const session = await page.wire.attach((id) => id);
  const answered = Promise.withResolvers<void>();
  page.wire.forward("Page.navigate", { url: "https://example.com/next" }, session, () => answered.resolve());
  await answered.promise;
  const next = "https://example.com/next";
  await until(() => page.title() === `Opened ${next}`);
  expect([page.url(), page.title()]).toEqual([next, `Opened ${next}`]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("drops an agent's call it was told to cancel: no answer comes for it, not even the browser's end", () => withFakeBrowser("", async ({ browser, gone }) => {
  const page = await browser.openPage(EVENTS);
  const session = await page.wire.attach((id) => id);
  const heard: string[] = [];
  const cancel = page.wire.forward("Runtime.awaitPromise", { promiseObjectId: "1" }, session, () => heard.push("cancelled"));
  page.wire.forward("Runtime.awaitPromise", { promiseObjectId: "2" }, session, (reply) => heard.push("error" in reply ? reply.error.message : "answered"));
  cancel();
  page.close();
  await gone();
  expect(heard).toEqual(["the browser ended"]);
}));

it.skipIf(process.platform === "win32")("takes away the lock and the socket folder a browser that ended on its own left behind, before it says that the page is gone", () => withFakeBrowser("Page.captureScreenshot", async ({ browser, left }) => {
  const exited = Promise.withResolvers<Leftovers>();
  const page = await browser.openPage({ onFrame: () => undefined, onExit: () => exited.resolve(left()) });
  expect(left().profile).toEqual(LINKS);
  await page.screenshot().catch(() => undefined);
  expect(await exited.promise).toEqual({ profile: [], temp: [] });
  page.close();
}));

for (const [whose, other] of [
  ["a browser of the same process number on another PC", (pid: number) => `another-pc-${pid}`],
  ["another process on this PC", (pid: number) => `${hostname()}-${pid + 1}`],
] as const) it.skipIf(process.platform === "win32")(`takes nothing away when its browser ends on a profile that ${whose} has taken`, () => withFakeBrowser("Page.captureScreenshot", async ({ browser, left, lock, hold }) => {
  const exited = Promise.withResolvers<Leftovers & { lock: string | null }>();
  const page = await browser.openPage({ onFrame: () => undefined, onExit: () => exited.resolve({ lock: lock(), ...left() }) });
  // by the time this browser ends, the lock on the profile is the other's, with the socket and the cookie beside it
  const theirs = other(Number(lock()?.split("-").at(-1)));
  hold(theirs);
  const held = { lock: theirs, ...left() };
  expect(held.profile).toEqual(LINKS);
  await page.screenshot().catch(() => undefined);
  expect(await exited.promise).toEqual(held);
  page.close();
}));

it.skipIf(process.platform === "win32")("kills a browser that does not close when it is asked to, once that one has had its time to, and takes away what it left", () => withFakeBrowser("hangs", async ({ browser, found, gone }) => {
  const page = await browser.openPage(EVENTS);
  const asked = performance.now();
  page.close();
  // the 5 s a browser has to close in, and twice as long again for a busy PC to hear of its end and start the next one
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error("the browser that does not close is still there after 15 s")), 15_000);
  await Promise.race([gone(), late.promise]).finally(() => clearTimeout(timer));
  // it had its time to write its profile out
  expect(performance.now() - asked).toBeGreaterThanOrEqual(4_000);
  expect(found()[1]).toEqual({ profile: [], temp: [] });
}), 30_000);

it.skipIf(process.platform !== "linux")("starts Chrome on Linux with a key of its own for the profile's cookies, never waiting on the desktop keyring", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  (await browser.openPage(EVENTS)).close();
  await gone();
  const started = heard().filter((line) => line.startsWith("args ")).map((line) => JSON.parse(line.slice("args ".length)) as string[]);
  expect(started.length).toBeGreaterThan(0);
  for (const args of started) expect(args).toContain("--password-store=basic");
}));

it.skipIf(process.platform === "win32")("names the setting that runs the browser without a sandbox where Chrome said it has none", () => withFakeBrowser("no-sandbox", async ({ browser }) => {
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure?.message).toContain("OVIS_BROWSER_NO_SANDBOX=1");
}));

for (const [whose, theirs] of [
  ["a browser on another PC", "another-pc-4242"],
  ["a process that runs on this PC", `${hostname()}-${process.pid}`],
] as const) it.skipIf(process.platform === "win32")(`names the lock of ${whose} where Chrome left the profile to it, and leaves that lock there`, () => withFakeBrowser("", async ({ browser, lock, hold }) => {
  hold(theirs);
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure?.message).toContain(theirs);
  expect(lock()).toBe(theirs);
}));

it.skipIf(process.platform === "win32")("does not blame a lock that lies on the profile for a start that failed for another reason", () => withFakeBrowser("leaves", async ({ browser, lock, hold }) => {
  hold("another-pc-4242");
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure?.message).not.toContain("another-pc-4242");
  expect(lock()).toBe("another-pc-4242");
}));
