import { afterEach, expect, it, jest, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { closeFieldScript, noteListsScript, type Script, toldFieldScript, WORLD } from "../../../../packages/browser/page-scripts.ts";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { AgentCdp } from "./agent-cdp.ts";
import type { CdpReply } from "./chrome-cdp.ts";
import { type ControlledPage, IsFile, NotStarted, type PageWindow } from "./controlled-page.ts";
import { AgentBrowser } from "./headless-page.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { clicked, type InputCall, wheeled } from "./page-input.ts";
import { bytesOf, dotsOf, frameOf, mimeOf } from "./page-pictures.ts";

// of a test that fell while the clock stood still
afterEach(() => { jest.useRealTimers(); });

const webpChunk = (chunk: string, body: readonly number[]): Uint8Array => {
  const bytes = new Uint8Array(20 + body.length + (body.length & 1));
  bytes.set(Buffer.from("RIFF"), 0);
  bytes.set(Buffer.from("WEBP"), 8);
  bytes.set(Buffer.from(chunk), 12);
  new DataView(bytes.buffer).setUint32(16, body.length, true);
  bytes.set(body, 20);
  return bytes;
};

it("reads WebP dimensions and keeps frame bytes binary until its data URL is read", () => {
  expect(dotsOf(webpChunk("VP8X", [0, 0, 0, 0, 2, 0, 0, 3, 0, 0]))).toEqual({ width: 3, height: 4 });
  expect(dotsOf(webpChunk("VP8L", [0x2f, 4, 0x40, 1, 0]))).toEqual({ width: 5, height: 6 });
  expect(dotsOf(webpChunk("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 7, 0, 8, 0]))).toEqual({ width: 7, height: 8 });
  const frame = frameOf(Uint8Array.from([1, 2, 3]), "image/webp", 10, 20);
  expect([frame.width, frame.height, mimeOf(frame), [...bytesOf(frame)], frame.data]).toEqual([10, 20, "image/webp", [1, 2, 3], "data:image/webp;base64,AQID"]);
});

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
    const open = () => browser.openPage({ onFrame: () => undefined, onExit: () => exits.push("exit") }).then(() => null, (error: unknown) => error as NotStarted);
    for (const failure of [await open(), await open()]) {
      expect(failure).toBeInstanceOf(NotStarted);
      expect([failure?.browser, failure?.message]).toEqual(["Chrome", "Chrome did not start: the browser could not be started (EACCES)"]);
    }
    expect(exits).toEqual([]);
    // the agent's sign-ins are this user's alone
    if (process.platform !== "win32") expect(statSync(profile).mode & 0o777).toBe(0o700);
  });
}));

/**
 * A browser as the launcher meets one, on the pipe Chrome speaks on (commands on its descriptor 3, answers on 4). As
 * Chrome on Linux was measured to do, it keeps a lock in its profile, which names the PC and its own process, and a
 * socket in a folder of `tmp` beside that while it runs, takes both away when it is asked to close or its pipe ends, and
 * leaves both behind when a signal ends it. A lock an earlier one left gives way to its own, unless it names another
 * PC or a process that runs on this one: the browser then ends as it starts, with Chrome's code for a profile that
 * another browser has (21). It writes the arguments it was started with, what it found of an earlier browser as it
 * started, each call it heard (with the session it named) and a SIGTERM to `heard.log` beside the profile. Each attach
 * opens a session of its own, whose events (a screencast's frames, Runtime.enable's context) come with its ID. A script
 * is the number of times it changes the page (`5`) or has it drawn again as it was (`5 same`), each a frame of its own:
 * as Chrome was measured to do, it drops those it draws while three wait for their acknowledgement, and a screenshot has
 * it draw the page as it is once more. A page given another size than its first is drawn as a JPEG that says so in its
 * header, one change of it in a size of its own as a script asks (`1 900x600`). Each frame says when it was drawn: `1 still` has one
 * drawn so soon after the page came that it may be of the one before.
 * It writes each call on a session to `asked.log` too, as JSON: when, the session, the method and what it named.
 * As Chrome does: a page or a window of one comes with a session on it, and waits for the word to run. The script `window`
 * opens one, `window slow` one whose page takes long to come and that shows nothing before, and `window left` one that names
 * nobody as its opener, as a click with Ctrl does, and `window link` one that cannot reach it, as a link does. The page of `window late` never
 * comes: Chrome does not even answer the word to run. `end` closes the one it runs in. Each has pictures and an address of its own.
 * `window Target.attachToTarget` opens one that closes with the answer to that call, both in one go. As Chrome does, it takes a
 * moment to close one that it is told to, and answers nothing there meanwhile.
 * As Chrome does, `dialog confirm Really?` is not answered before that dialog is closed, nor is anything else that was asked
 * meanwhile of its page or of a window of that, but where it has been. Another address closes it. An answer from a session that
 * did not enable `Page` finds none. A page whose address says
 * `unsaved` asks whether it may be left. What had to wait is written down as `held`. The script `dialogs alert Hello` asks on, `Hello 1`
 * and the next one as that is closed, until it is ended (`Runtime.terminateExecution`); `dialogs alert Hello 200` hears that 200 ms later.
 * The script `frame ads session-1` puts a frame `ads` of another site into what that session is on, with a session of its own, and
 * `leaves ads` takes it away. `open` and a list as JSON says what the scripts of another world find open, one after the other,
 * and which frame each finds that is none: they are asked in one named by its frame. `asks ads` and what a field says of itself,
 * as JSON, has one in that frame ask for a file, or one of the page itself as `asks here`; with `null` a script asks that has none.
 * `saves ads a.zip` begins to save that file for the frame, or `saves here a.zip` for the page, into the folder that it was told, and is
 * done with it by `saved a.zip`. An address that says `file` leads to one, and the page stays where it is.
 * As Chrome does, too: a page whose address says `slow` stays on its way until it is stopped, and does not say meanwhile where
 * it is scrolled to. One that says `awaited` is told of, and what stood there before has gone, but it comes only by the script `arrives`; of one that says `belated` only its address is told by that. One that says `endless` loads for ever, one that says `empty` paints nothing, and one that says `held` does both, as it waits
 * for its style sheet. The script `paints ads` paints for the first time in the frame `ads`. Whoever goes back finds a page as it was
 * left, of which nothing more is told than that it came. A wheel of 404 pixels and a size as wide get no answer, as some that is under way as another page
 * comes, nor a file of that name, nor does one that is sent to the address `404`, as by a server that says nothing, nor the text `404` in a prompt. A picture
 * of a page whose address says `long` is taken until the next script, ends with the page in the size it began in, and is
 * never answered where another page comes first, unless that one's address says `overlaps`. The first one of a page whose address says
 * `unable` fails.
 * The script `moves` and an address gives the page that one, as the same document. The script `acknowledged` is over once no frame waits for its acknowledgement.
 * The script `drags` has what the last move of the mouse began to drag told, as it is where that is asked for.
 * The script `cookie` and a list as JSON has a site give those. Several come in together or not at all, and none that is `odd`.
 * By what the file `how` beside its profile says, `no-sandbox` and `leaves` end it as it starts, whatever lock is there; `hangs` keeps it running when
 * it is asked to close or sent a SIGTERM; `plain` draws no page sharper than one dot to a pixel, as an older one; `loses` has
 * no frame of a page by itself, as happens to the only one of a page that is there at once, and its pictures say where that is; `brings back` has pages open in it
 * as it starts that were open in it last, beside its own empty one; a call's name ends it at that call, as a crash would.
 */
const FAKE_BROWSER = String.raw`
const { appendFileSync, createReadStream, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync, writeSync } = require("node:fs");
const { hostname } = require("node:os");
const { dirname, join } = require("node:path");
const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const [temp, log, calls] = ["tmp", "heard.log", "asked.log"].map((name) => join(dirname(profile), name));
const how = readFileSync(join(dirname(profile), "how"), "utf8");
const note = (line) => appendFileSync(log, line + "\n");
const links = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
note("args " + JSON.stringify(process.argv.slice(2)));
note("display " + process.env.DISPLAY + " " + process.env.WAYLAND_DISPLAY + " " + process.env.DBUS_SESSION_BUS_ADDRESS);
note("locale " + ["LC_ALL", "LC_CTYPE", "LANG"].flatMap((name) => process.env[name] ? [name + "=" + process.env[name]] : []).join(" "));
note("found " + JSON.stringify({ profile: readdirSync(profile).filter((name) => links.includes(name)), temp: readdirSync(temp) }));
if (how === "no-sandbox") { process.stderr.write("[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox!\n" + "#0 0x5623a43b76f2 base::debug::CollectStackTrace()\n".repeat(200)); process.exit(1); }
if (how === "leaves") { process.stderr.write("Failed to create a lock: Permission denied (13)\n"); process.exit(0); }
const runs = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let held = null;
try { held = readlinkSync(join(profile, "SingletonLock")); } catch {}
if (held !== null && (held.slice(0, held.lastIndexOf("-")) !== hostname() || runs(Number(held.slice(held.lastIndexOf("-") + 1))))) process.exit(21);
for (const name of links) rmSync(join(profile, name), { force: true });
const folder = mkdtempSync(join(temp, "org.chromium.Chromium."));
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
  "Target.createBrowserContext": { browserContextId: "context-1" },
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
 * and the sessions that asked to hear of it, and of what is painted first.
 */
const pages = new Map(), on = new Map();
const make = (targetId, url, openerId) => {
  const page = { targetId, openerId, changes: 0, room: [1280, 800], past: { currentIndex: 0, entries: [{ id: 1, url }] }, title: "", came: 0, casts: new Map(), taking: [], hear: new Set(), first: new Set(), quiet: [] };
  pages.set(targetId, page);
  return page;
};
const attach = (page) => { const sessionId = "session-" + ++sessions; on.set(sessionId, page); return sessionId; };
const dots = (page) => page.room.map((pixels) => Math.ceil(pixels * ratio)).join("x");
const info = (page, as = page.title, { url } = page.past.entries[page.past.currentIndex]) => ({ targetInfo: { targetId: page.targetId, type: "page", url, title: as, attached: true, browserContextId: "context-1", ...(page.openerId && { openerId: page.openerId, canAccessOpener: url !== "link" && url !== "late" }) } });
/** as Chrome does with Target.setAutoAttach, which has it wait */
const comes = (page) => {
  send({ method: "Target.targetCreated", params: info(page) });
  send({ method: "Target.attachedToTarget", params: { sessionId: attach(page), waitingForDebugger: true, ...info(page) } });
};
const sized = (text) => { const [w, h] = text.split("x").map(Number); return Buffer.from([255, 216, 255, 192, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255]); };
const picture = (sessionId, as = dots(on.get(sessionId))) => Buffer.concat([...(as === "1280x800" ? [] : [sized(as)]), Buffer.from(sessionId + (on.get(sessionId).changes > 0 ? " change " + on.get(sessionId).changes : "") + (how === "loses" ? " at " + info(on.get(sessionId)).targetInfo.url : ""))]).toString("base64");
const draw = (sessionId, as, still = false) => {
  const { casts, came } = on.get(sessionId), waiting = casts.get(sessionId);
  if (waiting === 3) return;
  casts.set(sessionId, waiting + 1);
  send({ method: "Page.screencastFrame", params: { data: picture(sessionId, as), sessionId: 1, metadata: { deviceWidth: 1280, deviceHeight: 800, scrollOffsetX: 0, scrollOffsetY: 200, timestamp: (came + (still ? 15 : 10_000)) / 1_000 } }, sessionId });
};
const say = (page, method, params) => { for (const sessionId of page.hear) send({ method, params, sessionId }); };
const paint = (sessions, frameId) => { for (const sessionId of sessions) send({ method: "Page.lifecycleEvent", params: { frameId, name: "firstPaint" }, sessionId }); };
const arrive = (page, named, kept = false) => {
  const { url } = page.past.entries[page.past.currentIndex], frameId = page.targetId, over = () => say(page, "Page.frameStoppedLoading", { frameId });
  const taking = page.taking.splice(0);
  page.title = named;
  page.came = Date.now();
  page.document = ++documents;
  const tells = () => { page.known = undefined; send({ method: "Target.targetInfoChanged", params: info(page, url) }); };
  if (url.includes("belated")) { page.known = { url: page.before }; page.arrives = tells; } else tells();
  page.before = url;
  say(page, "Page.frameStartedLoading", { frameId });
  if (url.includes("slow")) return;
  if (kept) over();
  const comes = () => say(page, "Page.frameNavigated", { frame: { id: frameId, loaderId: "document-" + page.document, url }, type: kept ? "BackForwardCacheRestore" : "Navigation" });
  if (url.includes("awaited")) { page.arrives = comes; return; }
  comes();
  if (url.includes("overlaps")) for (const done of taking) done(false);
  if (kept || url.includes("held")) return;
  if (!url.includes("endless")) over();
  if (!url.includes("empty")) paint(page.first, frameId);
};
/** a page that is closed: its sessions end, and what they were asked last is not answered */
const ends = (page) => {
  if (!pages.delete(page.targetId)) return;
  for (const [sessionId, its] of on) if (its === page) { on.delete(sessionId); send({ method: "Target.detachedFromTarget", params: { sessionId, targetId: page.targetId } }); }
  send({ method: "Target.targetDestroyed", params: { targetId: page.targetId } });
  if (dialogs.delete(page)) goOn();
};
/** by frame, the session on it and the one that told of it */
const frames = new Map();
let finds = [], wants = null, nodes = 0;
/** by the name that a field has here, the document that it stands in */
const fields = new Map();
let made = 0, documents = 0, folderOf = "", cookies = [];
let buffer = "";
/** the dialogs that are open, by page, and all that waits for one of them */
const dialogs = new Map(), late = [];
const family = (page) => pages.has(page.openerId) ? family(pages.get(page.openerId)) : page;
const asks = (page, type, message, over) => {
  dialogs.set(page, over);
  const [says, defaultPrompt = ""] = message.split("|");
  say(page, "Page.javascriptDialogOpening", { url: page.past.entries[page.past.currentIndex].url, frameId: page.targetId, message: says, type, hasBrowserHandler: false, defaultPrompt });
};
/** all that had to wait has its turn before whatever came since */
const goOn = () => { buffer = late.splice(0).join("") + buffer; };
const closes = (page, accept, text = "") => {
  const over = dialogs.get(page);
  dialogs.delete(page);
  say(page, "Page.javascriptDialogClosed", { frameId: page.targetId, result: accept, userInput: text });
  over(accept, text);
  if (!dialogs.has(page)) goOn();
};
const input = createReadStream(null, { fd: 3, encoding: "utf8" });
input.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
    const text = buffer.slice(0, at + 1), { id, method, params, sessionId } = JSON.parse(text.slice(0, -1));
    buffer = buffer.slice(at + 1);
    const its = on.get(sessionId), open = its && [...dialogs.keys()].find((one) => family(one) === family(its));
    if (open && !["Page.handleJavaScriptDialog", "Page.getNavigationHistory", "Page.navigate", "Page.navigateToHistoryEntry", "Runtime.terminateExecution"].includes(method)) { if (!open.closes) note("held " + method); late.push(text); continue; }
    // a call on a session names it, and a detach the session it ends
    note(method + (sessionId ? " @" + sessionId : "") + (method === "Target.detachFromTarget" ? " " + params.sessionId : ""));
    if (method === "Browser.setDownloadBehavior") folderOf = params.downloadPath;
    if (sessionId || /^(Emulation|Target|Storage|Browser.set)/.test(method)) appendFileSync(calls, JSON.stringify([Date.now(), sessionId ?? "browser", method, params]) + "\n");
    if (method === how && !method.endsWith("Screen")) process.kill(process.pid, "SIGKILL");
    if (method === how || (how === "Emulation.addScreen" && method === "Emulation.updateScreen")) { send({ id, error: { code: -32601, message: "'" + method + "' wasn't found" } }); continue; }
    if (method === "Emulation.addScreen") { send({ id, result: { screenInfo: { id: "screen at " + params.left } } }); continue; }
    if (method === "Emulation.updateScreen" && how !== "blurred") ratio = params.devicePixelRatio;
    const page = on.get(sessionId);
    if (sessionId && !page) { send({ id, error: { code: -32001, message: "Session with given id not found." } }); continue; }
    if (method === "Storage.setCookies") { const taken = params.cookies.every(({ name }) => name !== "odd"); if (taken) cookies.push(...params.cookies); send({ id, ...(taken ? { result: {} } : { error: { code: -32602, message: "Invalid cookie fields" } }) }); continue; }
    if (method === "Storage.getCookies") { send({ id, result: { cookies } }); continue; }
    if (method === "Target.setAutoAttach" && !sessionId) for (const [targetId, url] of how === "brings back" ? [["old-1", "https://example.com/"], ["old-2", "about:blank"], ["old-3", "about:blank"]] : [["old-1", "about:blank"]]) send({ method: "Target.attachedToTarget", params: { sessionId: "session of " + targetId, waitingForDebugger: false, targetInfo: { targetId, type: "page", url, title: "", attached: true } } });
    if (method === "Target.createTarget") { const { targetId } = make("page-" + ++made, "about:blank"); comes(pages.get(targetId)); send({ id, result: { targetId } }); continue; }
    if (page?.closes) continue;
    if (method === "Target.closeTarget") {
      const its = pages.get(params.targetId);
      send({ id, result: { success: true } });
      if (its) { its.closes = true; setTimeout(() => ends(its), 5); }
      continue;
    }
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
    if (method === "Target.getTargetInfo") { if (pages.has(params.targetId)) send({ id, result: info(pages.get(params.targetId), undefined, pages.get(params.targetId).known) }); else send({ id, error: { code: -32602, message: "No target with given id found" } }); continue; }
    if (method === "Emulation.setVisibleSize" || (method === "Emulation.setDeviceMetricsOverride" && !params.dontSetVisibleSize)) page.room = [params.width, params.height];
    if (method === "Page.enable") page.hear.add(sessionId);
    if (method === "Page.setLifecycleEventsEnabled") page.first.add(sessionId);
    const { past, casts, taking } = page ?? {}, url = past?.entries[past.currentIndex].url ?? "";
    if (method === "Page.getNavigationHistory") { send({ id, result: past }); continue; }
    if (params?.deltaY === 404 || params?.width === 404 || params?.promptText === "404" || params?.url === "https://example.com/404" || (method === "Browser.close" && how === "hangs")) continue;
    if ((method === "Page.getLayoutMetrics" && url.includes("slow")) || (method === "Runtime.runIfWaitingForDebugger" && url === "late")) continue;
    // each session's events come with its ID: a frame for a screencast, a context for Runtime.enable before its answer
    if (method === "Runtime.enable" && sessionId) send({ method: "Runtime.executionContextCreated", params: { context: { id: 1 } }, sessionId });
    // a call Chrome leaves unanswered, as a promise that never settles leaves Runtime.awaitPromise
    if (method === "Runtime.awaitPromise") continue;
    if (method === "Page.captureScreenshot" && url.includes("unable") && !page.failed) {
      page.failed = true;
      send({ id, error: { code: -32000, message: "Unable to capture screenshot" } });
      continue;
    }
    if (method === "Page.captureScreenshot") {
      const before = page.room, data = picture(sessionId);
      taking.push((draws = true) => {
        page.room = before;
        if (draws) for (const session of casts.keys()) draw(session);
        send({ id, result: { data } });
      });
    }
    if (page && (method === "Runtime.evaluate" || !url.includes("long"))) for (const done of taking.splice(0)) done();
    if (method === "Page.captureScreenshot") continue;
    if (method === "Page.handleJavaScriptDialog") {
      if (!dialogs.has(page) || !page.hear.has(sessionId)) { send({ id, error: { code: -32602, message: "No dialog is showing" } }); continue; }
      closes(page, params.accept, params.promptText);
      send({ id, result: {} });
      continue;
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("dialog")) {
      const [, on, type, message] = /^dialog(s?) (\w+) (.*)$/s.exec(params.expression), says = (value) => send({ id, result: { result: { type: "string", value } } });
      const [words, later = 0] = message.split(" ");
      let nth = 0;
      const next = () => { if (Date.now() - page.ended >= later) says("ended"); else asks(page, type, words + " " + ++nth, next); };
      delete page.ended;
      if (on) next(); else asks(page, type, message, (accept, text) => says(accept + " " + text));
      continue;
    }
    if (method === "Runtime.terminateExecution") page.ended ??= Date.now();
    if (method === "Page.navigate" && params.url.includes("file")) { send({ id, result: { frameId: page.targetId, errorText: "net::ERR_ABORTED", isDownload: true } }); continue; }
    if (/^Page\.navigate/.test(method)) {
      if (dialogs.has(page)) closes(page, false);
      if (dialogs.delete(page)) goOn();
      if (url.includes("unsaved") && page.leaves !== id) {
        asks(page, "beforeunload", "", (accept) => { if (accept) { page.leaves = id; late.unshift(text); } else send({ id, result: { frameId: page.targetId, errorText: "net::ERR_ABORTED" } }); });
        continue;
      }
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("[location")) { send({ id, result: { result: { value: [url, page.title] } } }); continue; }
    // what a script does that closes its window is not answered any more
    if (method === "Runtime.evaluate" && params.expression === "end") { ends(page); continue; }
    if (method === "Page.createIsolatedWorld") { send({ id, result: { executionContextId: params.frameId } }); continue; }
    if (method === "DOM.describeNode") { send({ id, result: { node: { frameId: params.objectId } } }); continue; }
    if (params?.contextId) {
      const { expression } = params, found = /^\(\(\) => \{\s+const finds/.test(expression) ? finds.shift() : undefined;
      if (found?.frame) page.at = found.frame;
      send({ id, result: { result: expression === "ovis.frame" ? { objectId: page.at } : { value: found ?? null } } });
      continue;
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("open")) finds = JSON.parse(params.expression.slice("open".length));
    if (method === "Runtime.evaluate" && params.expression.startsWith("moves")) {
      const url = page.before = past.entries[past.currentIndex].url = params.expression.split(" ")[1];
      say(page, "Page.navigatedWithinDocument", { frameId: page.targetId, url, navigationType: "historyApi" });
      send({ method: "Target.targetInfoChanged", params: info(page) });
    }
    if (method === "Runtime.evaluate" && params.expression === "drags") send({ method: "Input.dragIntercepted", params: { data: { items: [], dragOperationsMask: 1 } }, sessionId });
    if (method === "Runtime.evaluate" && params.expression.startsWith("cookie")) cookies = JSON.parse(params.expression.slice("cookie".length));
    if (method === "DOM.resolveNode") { const objectId = "node " + params.backendNodeId + " in " + params.executionContextId; fields.set(objectId, page.document); send({ id, result: { object: { objectId } } }); continue; }
    if (method === "DOM.setFileInputFiles" && params.files.includes("/a/404")) continue;
    // a number may be that of another field by then, which takes it
    if (method === "DOM.setFileInputFiles" && params.objectId && fields.get(params.objectId) !== page.document) { send({ id, error: { code: -32000, message: "Cannot find context with specified id" } }); continue; }
    if (method === "Runtime.evaluate" && params.expression === "arrives") page.arrives();
    if (method === "Runtime.callFunctionOn") { send({ id, result: { result: params.returnByValue ? { value: wants } : {} } }); continue; }
    if (method === "Runtime.evaluate" && params.expression.startsWith("asks")) {
      const [, frame, what] = params.expression.split(" ");
      wants = JSON.parse(what);
      send({ method: "Page.fileChooserOpened", params: { frameId: frame === "here" ? page.targetId : frame, mode: "selectSingle", ...(wants && { backendNodeId: ++nodes }) }, sessionId: frames.get(frame)?.sessionId ?? sessionId });
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("frame")) {
      const [, frame, under] = params.expression.split(" "), sessionId = attach(page);
      frames.set(frame, { sessionId, under });
      send({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { targetId: frame, type: "iframe", url: "https://ads.example/", attached: true }, waitingForDebugger: false }, sessionId: under });
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("paints")) {
      const frame = params.expression.split(" ")[1], { sessionId } = frames.get(frame);
      if (page.first.has(sessionId)) paint([sessionId], frame);
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("leaves")) {
      const { sessionId, under } = frames.get(params.expression.split(" ")[1]);
      send({ method: "Target.detachedFromTarget", params: { sessionId }, sessionId: under });
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("saves")) {
      const [, frame, name] = params.expression.split(" "), begun = { frameId: frame === "here" ? page.targetId : frame, guid: "guid of " + name, url: "https://example.com/" + name, suggestedFilename: name };
      send({ method: "Page.downloadWillBegin", params: begun, sessionId: frames.get(frame)?.sessionId ?? sessionId });
      send({ method: "Browser.downloadWillBegin", params: begun });
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("saved")) {
      const guid = "guid of " + params.expression.split(" ")[1];
      writeFileSync(join(folderOf, guid), guid);
      send({ method: "Browser.downloadProgress", params: { guid, state: "completed", receivedBytes: 1, totalBytes: 1 } });
    }
    if (method === "Runtime.evaluate" && params.expression.startsWith("window")) {
      const kind = params.expression.split(" ")[1];
      if (kind === "left") say(page, "Page.frameRequestedNavigation", { frameId: page.targetId, disposition: "newTab", url: "https://example.com/left" });
      comes(make("window-" + ++made, kind ?? "", kind === "left" ? undefined : page.targetId));
    }
    if (method === "Runtime.evaluate" && params.expression === "acknowledged" && [...casts.values()].some((waiting) => waiting > 0)) { page.quiet.push(id); continue; }
    send({ id, result: answers[method] ?? {} });
    // a navigation of any session changes the page's target, its address and its title
    if (method === "Page.navigate") {
      past.entries.splice(++past.currentIndex, Infinity, { id: past.entries.length + 1, url: params.url });
      arrive(page, "Opened " + params.url);
    }
    if (method === "Page.navigateToHistoryEntry") {
      past.currentIndex = past.entries.findIndex((entry) => entry.id === params.entryId);
      arrive(page, "Back at " + past.entries[past.currentIndex].url, true);
    }
    if (method === "Page.stopLoading") say(page, "Page.frameStoppedLoading", { frameId: page.targetId });
    if (method === "Page.startScreencast") { casts.set(sessionId, 0); if (!url.includes("slow") && how !== "loses") draw(sessionId); }
    if (method === "Page.screencastFrameAck" && casts.has(sessionId)) {
      casts.set(sessionId, casts.get(sessionId) - 1);
      if ([...casts.values()].every((waiting) => waiting <= 0)) for (const id of page.quiet.splice(0)) send({ id, result: answers["Runtime.evaluate"] });
    }
    if (method === "Runtime.evaluate") {
      const [times, as] = params.expression.split(" ");
      // all in one go: none is acknowledged before the last is there
      together = "";
      for (let left = Number(times); left > 0; left--) {
        if (as !== "same") page.changes += 1;
        for (const session of casts.keys()) draw(session, as?.includes("x") ? as : undefined, as === "still");
      }
      if (together) writeSync(4, together);
      together = null;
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
/** What the server says and asks by itself whenever that is due: that a picture has come, one of a page that rests, and where the page is by now. */
const BY_ITSELF = /Page\.(?:screencastFrameAck|captureScreenshot|getNavigationHistory|getLayoutMetrics)|Target\.getTargetInfo/;

interface Leftovers { profile: string[]; temp: string[] }

interface FakeBrowser {
  browser: AgentBrowser;
  /** how many of the screens that it had windows on are closed */
  screens: { readonly closed: number };
  /** the folder that its pages save into */
  saves: string;
  /** what the profile and the temp folder hold of a browser now */
  left: () => Leftovers;
  /** what each browser found of an earlier one as it started, the first one first */
  found: () => Leftovers[];
  /** what each was started with, the first one first */
  started: () => string[][];
  heard: () => string[];
  /** each call of that kind, `Input.` say, on a session, the server's own unless it is named, or the "browser" itself: when, which, and what it named */
  asked: (kind: string, session?: string) => { at: number; method: string; params: Record<string, unknown> }[];
  /** who has the profile, as its lock says */
  lock: () => string | null;
  /** puts another browser's lock on the profile, in place of the one that is there */
  hold: (theirs: string) => void;
  /** has the next one that starts do as that says, in place of what this one was made with */
  does: (how: string) => void;
  /** has Ovis find it by that path */
  at: (path: string) => void;
  /** waits until the browser closed last is gone: the next start waits for it, and its own browser ends as it starts */
  gone: () => Promise<void>;
}

function withFakeBrowser(how: string, run: (fake: FakeBrowser) => Promise<void>): Promise<void> {
  return withTempDir("ovis-headless-", (dir) => {
    const script = join(dir, "browser.js"), temp = join(dir, "tmp"), profile = join(dir, "agent-browser"), does = (as: string): void => writeFileSync(join(dir, "how"), as);
    let chrome = join(dir, how === "edge" ? "microsoft-edge" : "chrome");
    does(how);
    writeFileSync(script, FAKE_BROWSER);
    // exec: the launcher's child is the browser itself, as Chrome's own launcher script makes it
    writeFileSync(chrome, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(chrome, 0o755);
    mkdirSync(temp);
    const log = join(dir, "heard.log"), lock = join(profile, "SingletonLock"), saves = join(dir, "Downloads");
    mkdirSync(saves);
    const shown = { env: { DISPLAY: ":2999", XAUTHORITY: join(profile, "cookie") }, close: () => { screens.closed += 1; } }, screens = { closed: 0 };
    const browser = new AgentBrowser(profile, how === "mac", saves, () => chrome, null, how.startsWith("window") ? () => Promise.resolve(how === "windowless" ? null : shown) : null);
    // what stands behind the last end of a line is one that is being written
    const lines = (path: string): string[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").slice(0, -1) : [];
    const heard = (): string[] => lines(log);
    // nothing of it is in the environment, which the other tests share: one that runs over its time is still there as the next ones run
    return run({
      browser, saves, heard, does, screens,
      at: (path) => { chrome = path; },
      asked: (kind, on = "session-1") => lines(join(dir, "asked.log")).map((line) => JSON.parse(line) as [number, string, string, Record<string, unknown>])
        .filter(([, session, method]) => session === on && method.startsWith(kind)).map(([at, , method, params]) => ({ at, method, params })),
      left: () => ({ profile: readdirSync(profile).filter((name) => LINKS.includes(name)).sort(), temp: readdirSync(temp) }),
      found: () => heard().filter((line) => line.startsWith("found ")).map((line) => JSON.parse(line.slice("found ".length)) as Leftovers),
      started: () => heard().filter((line) => line.startsWith("args ")).map((line) => JSON.parse(line.slice("args ".length)) as string[]),
      lock: () => { try { return readlinkSync(lock); } catch { return null; } },
      hold: (theirs) => { mkdirSync(profile, { recursive: true }); rmSync(lock, { force: true }); symlinkSync(theirs, lock); },
      gone: async () => {
        does("leaves");
        await browser.openPage(EVENTS).catch(() => undefined);
      },
    });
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

it.skipIf(process.platform === "win32")("gives the next browser the cookies that the one before had until it closes, though it does not take each, and none of them once more after a crash", () => withFakeBrowser("", async ({ browser, asked, does, gone }) => {
  const given = (): unknown[] => asked("Storage.setCookies", "browser").map(({ params }) => params["cookies"]), cookie = (name: string, session = true) => ({ name, session });
  const first = await browser.openPage(EVENTS);
  await first.evaluate(`cookie ${JSON.stringify([cookie("sign-in"), cookie("until June", false), cookie("odd"), cookie("basket")])}`);
  first.close();
  const next = await browser.openPage(EVENTS);
  expect(given()).toEqual([[cookie("sign-in")], [cookie("odd")], [cookie("basket")]]);
  // another page of the browser that runs is no start
  (await browser.openPage(EVENTS)).close();
  next.close();
  does("Page.captureScreenshot");
  await (await browser.openPage(EVENTS)).screenshot().catch(() => undefined);
  expect(given().slice(3)).toEqual([[cookie("sign-in")], [cookie("basket")]]);
  await gone();
  does("");
  (await browser.openPage(EVENTS)).close();
  expect(given()).toHaveLength(5);
}));

it.skipIf(process.platform === "win32")("has windows on the screen that it is given, one to a page, and does there as a headless one: it says no to what would ask on that screen, and prints nothing", () => withFakeBrowser("windows", async ({ browser, asked, started, heard, screens, saves, gone }) => {
  const preferences = join(dirname(saves), "agent-browser", "Default", "Preferences");
  mkdirSync(dirname(preferences), { recursive: true });
  writeFileSync(preferences, JSON.stringify({ printing: { print_header_footer: false }, profile: { name: "Agent" } }));
  const page = await browser.openPage(EVENTS);
  expect(started()[0]!.filter((arg) => /^--(?:headless|ozone|force)/.test(arg))).toEqual(["--ozone-platform=x11", "--force-device-scale-factor=2"]);
  expect(heard()).toContain("display :2999 undefined disabled:");
  expect(JSON.parse(readFileSync(preferences, "utf8"))).toEqual({ printing: { print_header_footer: false, enabled: false }, profile: { name: "Agent" } });
  expect(asked("Target.createTarget", "browser").map(({ params }) => params)).toEqual([{ url: "about:blank", newWindow: true, width: 1280, height: 800 }]);
  expect(asked("Emulation.addScreen", "browser")).toEqual([]);
  const denied = asked("Browser.setPermission", "browser").map(({ params }) => params as { permission: { name: string }; setting: string });
  expect(new Set(denied.map(({ setting }) => setting))).toEqual(new Set(["denied"]));
  const names = denied.map(({ permission }) => permission.name);
  expect(names).toContain("notifications");
  // a page may copy, and an embedded one be signed in, without anybody being asked
  for (const given of ["clipboard-write", "storage-access"]) expect(names).not.toContain(given);
  expect(screens.closed).toBe(0);
  page.close();
  await gone();
  expect(screens.closed).toBe(2);
}));

it.skipIf(process.platform === "win32")("is headless where there is no screen for its windows", () => withFakeBrowser("windowless", async ({ browser, asked, started }) => {
  (await browser.openPage(EVENTS)).close();
  expect(started()[0]).toContain("--headless=new");
  expect([asked("Emulation.addScreen", "browser").length, asked("Browser.setPermission", "browser").length, asked("Input.setInterceptDrags").length]).toEqual([1, 0, 0]);
}));

it.skipIf(process.platform === "win32")("carries what is dragged in a window to where the mouse is let go, and the next press is one again", () => withFakeBrowser("windows", async ({ browser, asked }) => {
  const page = await browser.openPage(EVENTS), mouse = (type: string, x: number): InputCall => ["Input.dispatchMouseEvent", { type, x, y: 10, button: "left", buttons: type === "mouseReleased" ? 0 : 1 }];
  const heard = (): unknown[] => asked("Input.dispatch").map(({ params }) => [params["type"], params["x"]]);
  expect(asked("Input.setInterceptDrags").map(({ params }) => params)).toEqual([{ enabled: true }]);
  await page.input([mouse("mousePressed", 10)]);
  await page.input([mouse("mouseMoved", 20)]);
  await page.evaluate("drags");
  await page.input([mouse("mouseMoved", 30)]);
  await page.input([mouse("mouseMoved", 40)]);
  await page.input([mouse("mouseReleased", 40)]);
  await page.input([mouse("mousePressed", 50)]);
  await page.input([mouse("mouseMoved", 60)]);
  await page.input([mouse("mouseReleased", 60)]);
  expect(heard()).toEqual([["mousePressed", 10], ["mouseMoved", 20], ["dragEnter", 30], ["dragOver", 30], ["dragOver", 40], ["dragOver", 40], ["drop", 40], ["mouseReleased", 40], ["mousePressed", 50], ["mouseMoved", 60], ["mouseReleased", 60]]);
  page.close();
}));

it.skipIf(process.platform === "win32")("starts no screen where another browser has the profile, does where one left its lock, and closes the one of a browser that cannot start", () => withFakeBrowser("windows", async ({ browser, hold, started, screens, saves }) => {
  const profile = join(dirname(saves), "agent-browser"), prints = (): boolean => existsSync(join(profile, "Default", "Preferences")), how = () => started().at(-1)!.includes("--headless=new");
  for (const theirs of [`${hostname()}-${process.pid}`, "another-pc-1"]) {
    hold(theirs);
    await browser.openPage(EVENTS).catch(() => undefined);
    expect([how(), prints(), screens.closed]).toEqual([true, false, 0]);
  }
  // more than any PC has
  hold(`${hostname()}-99999999`);
  (await browser.openPage(EVENTS)).close();
  expect([how(), prints()]).toEqual([false, true]);
  await until(() => screens.closed === 1);
  writeFileSync(join(profile, "Default", "Preferences"), "{}");
  mkdirSync(join(profile, "Default", "Preferences.ovis"));
  expect(await browser.openPage(EVENTS).then(() => null, (error: unknown) => error)).toBeInstanceOf(NotStarted);
  expect(screens.closed).toBe(2);
}));

it.skipIf(process.platform === "win32")("draws a page in a window as large as it is, and has its pictures come in the size of what shows it, once no load is under way", () => withFakeBrowser("windows", async ({ browser, asked }) => {
  const page = await browser.openPage(EVENTS), sizes = () => asked("Page.startScreencast").map(({ params }) => [params["maxWidth"], params["maxHeight"]]), last = () => asked("Emulation.setDeviceMetricsOverride").at(-1)!.params;
  expect(sizes()).toEqual([[1280, 800]]);
  await page.view({ width: 701, height: 501, sharpness: 1.25 });
  await until(() => sizes().length === 2);
  // always by the dots of its screen: by others Chrome loses presses on some frames
  expect([last(), sizes().at(-1), asked("Emulation.setVisibleSize")]).toEqual([{ width: 701, height: 501, deviceScaleFactor: 2, mobile: false }, [876, 626], []]);
  expect(asked("Page.st").map(({ method }) => method).slice(-2)).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
  // no sharper than their screen
  await page.view({ width: 390, height: 700, sharpness: 3 });
  await until(() => sizes().length === 3);
  expect([last()["deviceScaleFactor"], sizes().at(-1)]).toEqual([2, [780, 1400]]);
  await page.go({ url: "https://example.com/slow" });
  await until(() => page.way().loading);
  await page.view({ width: 500, height: 400, sharpness: 1 });
  await page.evaluate("1 same");
  expect(sizes()).toHaveLength(3);
  page.wire.stopLoading();
  await until(() => sizes().length === 4);
  expect(sizes().at(-1)).toEqual([500, 400]);
  page.close();
}));

it.skipIf(process.platform === "win32")("closes the pages of before that a browser brings back as it starts, but for an empty one", () => withFakeBrowser("brings back", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), closed = (): unknown[] => asked("Target.closeTarget", "browser").map(({ params }) => params["targetId"]);
  expect(closed()).toEqual(["old-3", "old-1"]);
  page.close();
  await gone();
  expect(closed().slice(2)).toEqual([page.targetId]);
}));

it.skipIf(process.platform !== "linux")("has the browser take files whatever their names, also where Ovis runs in a locale without UTF-8", () => withFakeBrowser("", async ({ browser, heard }) => {
  for (const env of [{}, { LC_ALL: "C", LANG: "ko_KR.UTF-8" }, { LANG: "ko_KR.eucKR" }, { LANG: "ko_KR.UTF-8" }, { LC_ALL: "en_GB.utf8", LC_CTYPE: "C" }])
    await withEnv({ LC_ALL: undefined, LC_CTYPE: undefined, LANG: undefined, ...env }, async () => { (await browser.openPage(EVENTS)).close(); });
  expect(heard().filter((line) => line.startsWith("locale "))).toEqual([
    "locale LC_CTYPE=C.UTF-8", "locale LC_CTYPE=C.UTF-8 LANG=ko_KR.UTF-8", "locale LC_CTYPE=C.UTF-8 LANG=ko_KR.eucKR", "locale LANG=ko_KR.UTF-8", "locale LC_ALL=en_GB.utf8 LC_CTYPE=C",
  ]);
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
  const said = (): string[] => heard().filter((line) => !/^(?:args|found) /.test(line) && !BY_ITSELF.test(line));
  await until(() => said().at(-1)!.startsWith("Emulation."));
  page.close();
  await gone();
  const calls = said();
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
  const page = await browser.openPage({ onFrame: (frame) => frames.push(Buffer.from(frame!.data.slice(frame!.data.indexOf(",") + 1), "base64").toString()), onExit: () => undefined });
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
  await Promise.all([page.evaluate("3 same"), page.evaluate("1")]);
  await acknowledged(10);
  expect(frames.slice(6)).toEqual(["session-1 change 7"]);
  expect(calls("Page.captureScreenshot")).toBe(2);
  page.close();
  await gone();
}));

/** what a frame of the stand-in browser shows, without the header that a size of its own gave it */
const drawn = ({ data }: ControlFrame): string => Buffer.from(data.slice(data.indexOf(",") + 1), "base64").toString("latin1").replace(/^\xff\xd8.{9}/s, "");
const metrics = (width: number, height: number, sharpness = 1, scale = 1) => ({
  method: "Emulation.setDeviceMetricsOverride", params: { width, height, deviceScaleFactor: sharpness, mobile: false, ...(scale === 1 ? {} : { scale, dontSetVisibleSize: true }) },
});
const visible = (width: number, height: number) => ({ method: "Emulation.setVisibleSize", params: { width, height } });
/** the sizes the page was given after its first, by the calls that give them */
const sizes = (asked: FakeBrowser["asked"]) => asked("Emulation.").slice(2).map(({ method, params }) => ({ method, params }));
/** what the screen was changed to that the first page is on */
const screens = (asked: FakeBrowser["asked"]) => asked("Emulation.updateScreen", "browser").map(({ params }) => params);
const screen = (devicePixelRatio: number) => ({ screenId: "screen at 1280", width: 1280 * devicePixelRatio, height: 800 * devicePixelRatio, devicePixelRatio });

it.skipIf(process.platform === "win32")("shows each page as it is once there is something to see of it, though Chrome lost the only frame of it, and asks for no picture before", () => withFakeBrowser("loses", async ({ browser, asked, gone }) => {
  const frames: string[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => { if (frame) frames.push(drawn(frame)); } });
  const at = (name: string): string => `https://example.com/${name}`;
  const shows = async (name: string): Promise<void> => {
    await until(() => frames.at(-1)?.endsWith(` at ${at(name)}`) === true);
    expect(frames.at(-1)).toEndWith(` at ${at(name)}`);
  };
  for (const name of ["first", "next", "endless", "empty"]) {
    await page.go({ url: at(name) });
    await shows(name);
  }
  await page.go("back");
  await shows("endless");
  // Chrome would give none of one that is held up: neither frames of the page before that it may have dropped have it asked for one, nor its own, which are empty
  const other = await browser.openPage(EVENTS), taken = (session?: string): number => asked("Page.captureScreenshot", session).length, before = taken();
  await page.evaluate("2");
  await page.go({ url: at("held") });
  for (const own of ["0", "2"]) {
    await page.evaluate(own);
    const others = taken("session-2");
    // rests from later on
    await other.evaluate("2");
    await until(() => taken("session-2") > others);
    expect([taken("session-2"), taken()]).toEqual([others + 1, before]);
  }
  await page.evaluate("frame ads session-1");
  await until(() => asked("Page.setLifecycleEventsEnabled", "session-3").length > 0);
  await page.evaluate("paints ads");
  await until(() => taken() > before);
  expect(taken()).toBe(before + 1);
  page.close();
  other.close();
  await gone();
}), 20_000);

it.skipIf(process.platform === "win32")("says of which document each picture is and where that was, by when Chrome drew it, and says it anew once the page rests", () => withFakeBrowser("loses", async ({ browser, asked, gone }) => {
  const told: (string | undefined)[][] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame, at, document) => { if (frame) told.push([drawn(frame), at, document]); } });
  const at = (name: string): string => `https://example.com/${name}`, looks = (name: string, changes: number): string => `session-1${changes ? ` change ${changes}` : ""} at ${at(name)}`;
  const come = async (...pictures: string[][]): Promise<void> => { await until(() => told.length >= pictures.length); expect(told.splice(0)).toEqual(pictures); };
  const all = (kind: string): number => asked(kind).length;
  // one that looks the same is another one
  for (const document of ["document-1", "document-2"]) {
    await page.go({ url: at("first") });
    await come([looks("first", 0), at("first"), document]);
  }
  // the page before may be drawn still after the load of the next one has ended, and after one that Chrome had kept is there
  for (const [to, looked, before, after] of [[{ url: at("empty") }, looks("empty", 1), [at("first"), "document-2"], [at("empty"), "document-3"]], ["back", looks("first", 2), [at("empty"), "document-3"], [at("first"), "document-4"]]] as const) {
    // no frame waits, so that none counts as dropped, for which the page is taken as it is too
    await until(() => all("Page.screencastFrameAck") === all("Page.captureScreenshot") + all("Runtime.evaluate"));
    await page.go(to);
    await page.evaluate("1 still");
    await come([looked, ...before], [looked, ...after]);
  }
  // and not for long, though nothing is told of what there is to see
  await page.go({ url: at("held") });
  await page.evaluate("1 still");
  await page.evaluate("1");
  await come([looks("held", 3), at("first"), "document-4"], [looks("held", 4), at("held"), "document-5"]);
  // one that went on while a window stood in front is shown as it was, and then as it is
  await page.evaluate("window");
  await until(() => page.windows().length === 1);
  await page.go({ url: at("behind") });
  page.windows()[0]!.close();
  await come([looks("held", 4), at("held"), "document-5"], [looks("behind", 4), at("behind"), "document-6"]);
  // a picture that was asked for of the page before may come after the next one
  const taken = all("Page.captureScreenshot");
  await page.go({ url: at("long") });
  await until(() => all("Page.captureScreenshot") > taken);
  await page.go({ url: at("overlaps") });
  await come([looks("overlaps", 4), at("overlaps"), "document-8"]);
  // and one that fails is taken once more
  await until(() => all("Page.screencastFrameAck") >= all("Runtime.evaluate"));
  await page.go({ url: at("unable") });
  await page.evaluate("1 still");
  await come([looks("unable", 5), at("overlaps"), "document-8"], [looks("unable", 5), at("unable"), "document-9"]);
  // one that was there for a moment alone has its first picture once the next one is there
  for (const name of ["held", "empty"]) await page.go({ url: at(name) });
  await page.evaluate("1 still");
  await come([looks("empty", 6), at("held"), "document-10"], [looks("empty", 6), at("empty"), "document-11"]);
  // and one that has got another address since it came is left at that
  await page.evaluate(`moves ${at("moved")}`);
  await page.evaluate("1");
  await come([looks("moved", 7), at("moved"), "document-11"]);
  await until(() => all("Page.screencastFrameAck") >= all("Runtime.evaluate"));
  await page.go({ url: at("last") });
  await page.evaluate("1 still");
  await come([looks("last", 8), at("moved"), "document-11"], [looks("last", 8), at("last"), "document-12"]);
  // so is one that has it before its first picture
  await until(() => all("Page.screencastFrameAck") >= all("Runtime.evaluate"));
  await page.go({ url: at("held") });
  await page.evaluate(`moves ${at("again")}`);
  await page.go({ url: at("empty") });
  await page.evaluate("1 still");
  await come([looks("empty", 9), at("again"), "document-13"], [looks("empty", 9), at("empty"), "document-14"]);
  page.close();
  await gone();
}), 20_000);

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

for (const [does, how, asks, window] of [["gives no screen", "shell", 0, false], ["knows of none", "Emulation.addScreen", 0, false], ["cannot make it sharper", "Emulation.updateScreen", 1, true], ["takes that and draws it as before", "blurred", 2, true]] as const) it.skipIf(process.platform === "win32")(`draws none sharper than one dot to a pixel where Chrome ${does}`, () => withFakeBrowser(how, async ({ browser, asked, gone }) => {
  const frames: ControlFrame[] = [], page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!) });
  for (const [width, height] of [[700, 500], [800, 500], [4000, 4000]] as const) {
    void page.view({ width, height, sharpness: 2 });
    await until(() => frames.at(-1)?.width === width);
    expect(frames.at(-1)?.width).toBe(width);
  }
  await page.input([["Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20 }]]);
  expect([sizes(asked), screens(asked)]).toEqual([[...(asks ? [metrics(700, 500, 2)] : []), metrics(700, 500), metrics(800, 500), metrics(4000, 4000, 0.5, 0.5), visible(2000, 2000)], [screen(2), screen(1)].slice(0, asks)]);
  expect(asked("Input.")[0]?.params).toEqual({ type: "mouseMoved", x: 5, y: 10 });
  expect(asked("Target.createTarget", "browser")[0]?.params["newWindow"]).toBe(window ? true : undefined);
  page.close();
  await gone();
}));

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

it.skipIf(process.platform === "win32")("has the page or a window of it stand in front as somebody chooses, and lasts for as long as one of them is not closed", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const frames: ControlFrame[] = [];
  let ended = 0, told = 0;
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!), onChange: () => { told = page?.tabs().length ?? 0; }, onExit: () => { ended += 1; } });
  const opens = async (): Promise<PageWindow> => { const before = page.windows().length; await page.evaluate("window"); await until(() => page.windows().length > before); return page.windows().at(-1)!; };
  const first = await opens();
  page.shows(page.targetId);
  expect([page.front() === page, page.tabs()]).toEqual([true, [page, first]]);
  await until(() => drawn(frames.at(-1)!).startsWith("session-1"));
  // one more comes in front, whatever was chosen before
  const second = await opens();
  expect(page.front()).toBe(second);
  page.shows(first.targetId);
  expect(page.front()).toBe(first);
  // whoever shows them hears of one that closes behind it, too
  const third = await opens();
  page.shows(first.targetId);
  page.drops(third.targetId);
  await until(() => told === 3);
  expect(page.front()).toBe(first);
  // the page itself goes from their sight alone: its windows may still speak to it
  expect(page.drops(page.targetId)).toBe(true);
  expect([page.tabs(), page.front()]).toEqual([[first, second], first]);
  expect(asked("Target.closeTarget").map(({ params }) => params["targetId"])).not.toContain(page.targetId);
  expect(page.drops(first.targetId)).toBe(true);
  await until(() => page.tabs().length === 1);
  expect([page.front(), page.drops(second.targetId), ended]).toEqual([second, false, 0]);
  // that one closes by itself
  await second.evaluate("end").catch(() => undefined);
  await until(() => ended === 1);
  page.close();
  await gone();
}));
it.skipIf(process.platform === "win32")("shows a window that the page opens in front of it, in the page's size from before it runs, until it closes: then the page is shown as it is by then", () => withFakeBrowser("", async ({ browser, asked, heard, gone }) => {
  const frames: ControlFrame[] = [], opened: PageWindow[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(frame!), onWindow: (window) => { opened.push(window); } });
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
  expect(calls.slice(0, 8)).toEqual(["Page.enable", "Page.setInterceptFileChooserDialog", "Page.setLifecycleEventsEnabled", "Target.setAutoAttach", "Emulation.setFocusEmulationEnabled", "Emulation.setDeviceMetricsOverride", "Page.startScreencast", "Runtime.runIfWaitingForDebugger"]);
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

it.skipIf(process.platform === "win32")("has a window run once whoever is to see it begin is ready, or after 5 s", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const ready: PromiseWithResolvers<void>[] = [], page = await browser.openPage({ ...EVENTS, onWindow: (window) => { const one = Promise.withResolvers<void>(); ready.push(one); window.waitsFor(one.promise); } });
  /** which words of that kind each window had, once Chrome has heard all that it was told by now */
  const words = async (): Promise<string[]> => {
    for (let times = 0; times < 2; times++) await page.evaluate("0");
    return ready.map((_, nth) => asked("", `session-${nth + 2}`).flatMap(({ method }) => /(run|wait)\w*Debugger/.exec(method)?.[1] ?? []).join());
  };
  jest.useFakeTimers();
  for (const kind of ["window", "window", "window link", "window link", "window late"]) await page.evaluate(kind);
  // one of a link says nothing before its page has come: it goes there, and stands still there
  expect([page.windows().length, await words()]).toEqual([5, ["", "", "run,wait", "run,wait", "run,wait"]]);
  for (const nth of [0, 2]) ready[nth]!.resolve();
  expect(await words()).toEqual(["run", "", "run,wait,run", "run,wait", "run,wait"]);
  jest.advanceTimersByTime(4_999);
  expect(await words()).toEqual(["run", "", "run,wait,run", "run,wait", "run,wait"]);
  jest.advanceTimersByTime(1);
  expect(await words()).toEqual(["run", "run", "run,wait,run", "run,wait,run", "run,wait"]);
  // its time begins as its page has come, or is given up
  jest.advanceTimersByTime(29_999 - 5_000);
  expect((await words()).at(-1)).toBe("run,wait");
  jest.advanceTimersByTime(1);
  expect((await words()).at(-1)).toBe("run,wait");
  jest.advanceTimersByTime(5_000);
  expect((await words()).at(-1)).toBe("run,wait,run");
  jest.useRealTimers();
  page.close();
  await gone();
}));

/** An agent's tool on that page, as Playwright is one: it wants each window to wait for it. */
async function toolOf(page: ControlledPage) {
  interface Said { id?: number; method?: string; params?: { sessionId?: string; waitingForDebugger?: boolean; targetInfo?: { targetId: string } }; result?: { sessionId?: string } }
  const said: Said[] = [], agent = new AgentCdp(page, { did: () => undefined }, { send: (text) => said.push(JSON.parse(text) as Said), close: () => undefined });
  let id = 0;
  const call = async (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Said["result"]> => {
    const its = ++id;
    agent.handle(JSON.stringify({ id: its, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    await until(() => said.some((one) => one.id === its));
    return said.find((one) => one.id === its)!.result;
  };
  /** the first session that it was told of there, and whether that waits for it */
  const on = async (targetId: string): Promise<[session: string, waits: boolean]> => {
    const its = () => said.find(({ method, params }) => method === "Target.attachedToTarget" && params!.targetInfo!.targetId === targetId)?.params;
    await until(() => its() !== undefined);
    return [its()!.sessionId!, its()!.waitingForDebugger!];
  };
  await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  return { agent, call, on };
}
const RUN = "Runtime.runIfWaitingForDebugger";

it.skipIf(process.platform === "win32")("has a window run by its own word alone, once every tool is ready on the session that it was brought there", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  const page = await browser.openPage({ ...EVENTS, onWindow: (window) => { for (const { agent } of tools) agent.came(window); } });
  const tools = [await toolOf(page), await toolOf(page)] as const, [first, second] = tools, words = () => heard().filter((line) => line.startsWith(RUN));
  await page.evaluate("window");
  const [[ready, waits], [slow, waitsToo]] = [await first.on("window-2"), await second.on("window-2")];
  expect([waits, waitsToo]).toEqual([true, true]);
  await first.call(RUN, {}, ready);
  // Chrome would take the word of any session on it, or on the page that opened it
  const { sessionId: other } = (await second.call("Target.attachToTarget", { targetId: "window-2", flatten: true }))!;
  for (const session of [other, (await second.on("page-1"))[0]]) await second.call(RUN, {}, session);
  await second.call("Target.detachFromTarget", { sessionId: other });
  await page.evaluate("0");
  expect(words()).toEqual([`${RUN} @session-1`]);
  await second.call(RUN, {}, slow);
  await until(() => words().length > 1);
  expect(words()).toEqual([`${RUN} @session-1`, `${RUN} @session-4`]);
  for (const { agent } of tools) agent.close();
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("has a window run after 5 s for a tool that has no session there yet, and tells that of one which runs", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage({ ...EVENTS, onWindow: (window) => {
    tool.agent.came(window);
    // before Chrome has answered anything
    queueMicrotask(() => { jest.advanceTimersByTime(5_000); jest.useRealTimers(); });
  } });
  const tool = await toolOf(page);
  jest.useFakeTimers();
  void page.evaluate("window");
  await until(() => page.windows().length > 0);
  expect((await tool.on("window-2"))[1]).toBe(false);
  expect(asked(RUN, "session-3").length).toBe(1);
  tool.agent.close();
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("has a window run before it is closed, as itself or with its page, so that this does not stand still for good", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  const page = await browser.openPage({ ...EVENTS, onWindow: (window) => { window.waitsFor(new Promise(() => undefined)); } }), opens = async () => { await page.evaluate("window"); await until(() => page.front() !== page); };
  const said = (): string[] => heard().filter((line) => line === "Target.closeTarget" || line.startsWith(RUN));
  await opens();
  page.front().close();
  await opens();
  page.close();
  await until(() => said().length === 7);
  expect(said()).toEqual([`${RUN} @session-1`, `${RUN} @session-2`, "Target.closeTarget", `${RUN} @session-3`, "Target.closeTarget", `${RUN} @session-1`, "Target.closeTarget"]);
  await gone();
}));

it.skipIf(process.platform === "win32")("waits for no answer of a window that it has closed", () => withFakeBrowser("", async ({ browser, gone }) => {
  const page = await browser.openPage(EVENTS);
  await page.evaluate("window");
  await until(() => page.front() !== page);
  const window = page.front(), under = window.look();
  window.close();
  for (const over of [under, window.look(), window.opened(() => false), window.input([wheeled(1, 1, 0, 120)])].map(came)) expect(await over).toBe("the window closed");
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
  const page = await browser.openPage(EVENTS), { cdp, tabs } = (await browser["current"])!, kept = (): number[] => [cdp["listeners"].size, ...[...tabs].map(({ known }) => known.size)], before = kept();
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

it.skipIf(process.platform === "win32")("has what a page saves in the folder of the PC, whatever profile it is on, and tells of it until somebody has read that or goes on there", () => withFakeBrowser("", async ({ browser, saves, asked, gone }) => {
  const told: (string | undefined)[] = [], says = (): string | undefined => { const { kind, name } = page.note() ?? {}; return kind && [kind, name].filter(Boolean).join(" "); };
  const page: ControlledPage = await browser.openPage({ ...EVENTS, onChange: () => { const now = says(); if (now !== told.at(-1)) told.push(now); } }, { fresh: true });
  expect(asked("Browser.setDownloadBehavior", "browser").map(({ params }) => params)).toEqual([undefined, "context-1"].map((browserContextId) => ({ behavior: "allowAndName", downloadPath: saves, eventsEnabled: true, ...(browserContextId && { browserContextId }) })));
  await page.evaluate("frame ads session-1");
  // once for all that Chrome tells of it, though that names a frame of another site
  await page.evaluate("saves ads a.zip");
  await page.evaluate("saved a.zip");
  await until(() => says() === "saved a.zip");
  await page.evaluate("window");
  await until(() => page.front() !== page);
  expect(page.isSaving()).toBe(false);
  await page.front().evaluate("saves here c.zip");
  await page.front().evaluate("saves here b.zip");
  expect(says()).toBe("saving b.zip");
  await page.evaluate("saved b.zip");
  await until(() => says() === "saved b.zip");
  // the last that is told of is there, and another one still on its way
  expect(page.isSaving()).toBe(true);
  await page.evaluate("saved c.zip");
  await until(() => says() === "saved c.zip");
  expect(page.isSaving()).toBe(false);
  expect([told.splice(0), readdirSync(saves).sort()]).toEqual([["saving a.zip", "saved a.zip", "saving c.zip", "saving b.zip", "saved b.zip", "saved c.zip"], ["a.zip", "b.zip", "c.zip"]]);
  const { id } = page.note()!;
  expect(page.note()).toEqual({ id, kind: "saved", name: "c.zip", folder: saves });
  page.reads("another");
  // whoever goes on at once may not have read it yet
  page.reads();
  expect(told).toEqual([]);
  page.reads(id);
  expect([told, page.note()]).toEqual([[undefined], undefined]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("tells that a file or a window was refused though others go well after it, until somebody does something there, and lets ten more files come then", () => withFakeBrowser("", async ({ browser, saves, gone }) => {
  const page = await browser.openPage(EVENTS), says = (): string | undefined => page.note()?.kind;
  let n = 0;
  /** what is told of it once it has begun to save so many more */
  const more = async (files: number): Promise<string | undefined> => { for (; files > 0; files--) await page.evaluate(`saves here ${++n}.txt`); return says(); };
  expect([await more(10), await more(1)]).toEqual(["saving", "many"]);
  expect(page.note()).toMatchObject({ name: "11.txt", most: 10 });
  await page.evaluate("saved 1.txt");
  await until(() => readdirSync(saves).includes("1.txt"));
  await page.evaluate("1");
  expect(says()).toBe("many");
  // the mouse on its way there is nothing that somebody does
  await page.input([["Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }]]);
  expect(await more(1)).toBe("many");
  const tool = (method: string, params: Record<string, unknown>) => new Promise((resolve) => { page.wire.forward(method, params, "session-1", resolve); });
  for (const does of [() => page.input(clicked(1, 1)), () => page.go("reload"), () => page.navigate("https://example.com/"), () => tool("Input.dispatchKeyEvent", { type: "keyDown" }), () => tool("Page.navigate", { url: "https://example.com/" })]) {
    await does();
    expect([await more(10), await more(1)]).toEqual(["saving", "many"]);
  }
  for (let more = 0; more < 6; more++) await page.evaluate("window");
  await until(() => says() === "windows");
  expect(page.note()).toMatchObject({ kind: "windows", most: 5 });
  // read by whoever goes on some time after that
  const now = Date.now(), clock = spyOn(Date, "now").mockImplementation(() => now + 11_000);
  try { page.reads(); } finally { clock.mockRestore(); }
  expect(page.note()).toBeUndefined();
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("stays for a file that is still coming as its last page closes, and says of an address that it leads to one", () => withFakeBrowser("", async ({ browser, saves, heard, gone }) => {
  const page = await browser.openPage(EVENTS), other = await browser.openPage(EVENTS), isClosed = (): boolean => heard().includes("Browser.close");
  expect(await page.navigate("https://example.com/file").then(() => null, (error: unknown) => error)).toBeInstanceOf(IsFile);
  expect(await page.navigate("https://example.com/dialog").then(() => page.url())).toBe("https://example.com/dialog");
  await page.evaluate("saves here a.zip");
  page.close();
  const session = (await browser["current"])!;
  await other.evaluate("1");
  other.close();
  expect([isClosed(), browser["current"] === null]).toEqual([false, false]);
  // no page is left to ask for it
  writeFileSync(join(saves, "guid of a.zip"), "all");
  session.cdp.hears(JSON.stringify({ method: "Browser.downloadProgress", params: { guid: "guid of a.zip", state: "completed", receivedBytes: 3, totalBytes: 3 } }));
  await until(isClosed);
  expect([isClosed(), readdirSync(saves)]).toEqual([true, ["a.zip"]]);
  await gone();
}));

/** what became of it */
const came = (given: Promise<unknown>): Promise<unknown> => given.then((value) => value ?? "done", (error: Error) => error instanceof DialogOpen ? "a dialog is open" : error.message);

it.skipIf(process.platform === "win32")("stands still while the page has a dialog open: it tells what that asks, asks only what the page need not answer itself, and goes on once it is answered", () => withFakeBrowser("", async ({ browser, asked, heard, gone }) => {
  const frames: string[] = [], told: (string | undefined)[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(drawn(frame!)), onChange: () => { const now = page.dialog()?.says; if (now !== told.at(-1)) told.push(now); } });
  await page.navigate("https://shop.example/cart", new AbortController().signal);
  expect([page.dialog(), await page.answer("1", true)]).toEqual([undefined, false]);
  const script = came(page.evaluate("dialog confirm Empty the cart?"));
  await until(() => page.dialog() !== undefined);
  const { id, ...dialog } = page.dialog()!;
  expect([await script, dialog]).toEqual(["a dialog is open", { kind: "confirm", from: "shop.example", says: "Empty the cart?" }]);
  // each of them would have hung, and what came of a press would have come after the answer
  expect(await Promise.all([page.evaluate("1"), page.screenshot(), page.look(), page.input([wheeled(1, 1, 0, 120)]), page.input([wheeled(1, 1, 0, 120)], 30_000)].map(came))).toEqual(Array(5).fill("a dialog is open"));
  expect([page.url(), page.title(), page.way().loading]).toEqual(["https://shop.example/cart", "Opened https://shop.example/cart", false]);
  expect(heard().filter((line) => line.startsWith("held") && !line.endsWith("Ack"))).toEqual([]);
  // that one is not open
  expect([await page.answer("0", true), page.dialog()?.id, asked("Page.handleJavaScriptDialog")]).toEqual([false, id, []]);
  expect([await page.answer(id, true), page.dialog(), await page.answer(id, true)]).toEqual([true, undefined, false]);
  expect(asked("Page.handleJavaScriptDialog").map(({ params }) => params)).toEqual([{ accept: true }]);
  await page.evaluate("1");
  await until(() => frames.at(-1) === "session-1 change 1");
  expect([frames.at(-1), told]).toEqual(["session-1 change 1", ["Empty the cart?", undefined]]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives a dialog one answer, a person's or a tool's, and none of the others to the one that comes after it", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), tool = await page.wire.attach((id) => id), answers = () => ["session-1", tool].flatMap((session) => asked("Page.handleJavaScriptDialog", session)).length;
  page.wire.forward("Page.enable", {}, tool, () => undefined);
  /** a tool's own answer */
  const its = () => new Promise<CdpReply>((resolve) => { page.wire.forward("Page.handleJavaScriptDialog", { accept: true }, tool, resolve); });
  const none = { error: { code: -32602, message: "No dialog is showing" } };
  expect(await its()).toEqual(none);
  const open = async (says: string): Promise<string> => { await until(() => page.dialog()?.says === says); return page.dialog()!.id; };
  const asks = (says: string) => page.wire.forward("Runtime.evaluate", { expression: `dialog confirm ${says}` }, tool, () => undefined);
  asks("Empty the cart?");
  const first = await open("Empty the cart?");
  // the script goes on with that one once this is answered
  asks("Delete the account?");
  expect(await Promise.all([page.answer(first, true), page.answer(first, true), its()])).toEqual([true, false, none]);
  const second = await open("Delete the account?");
  expect(answers()).toBe(1);
  asks("Really?");
  expect(await Promise.all([its(), its(), page.answer(second, true)])).toEqual([{ result: {} }, none, false]);
  await open("Really?");
  expect(answers()).toBe(2);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("takes another answer to a dialog where Chrome has refused the one before, and none where it has said nothing: it may take that yet", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), tool = await page.wire.attach((id) => id), answers = () => ["session-1", tool].map((session) => asked("Page.handleJavaScriptDialog", session).map(({ params }) => params["promptText"]));
  const its = () => new Promise<CdpReply>((resolve) => { page.wire.forward("Page.handleJavaScriptDialog", { accept: true, promptText: "Lee" }, tool, resolve); });
  void came(page.evaluate("dialog prompt Your name?"));
  await until(() => page.dialog() !== undefined);
  const { id } = page.dialog()!, none = { error: { code: -32602, message: "No dialog is showing" } };
  // it did not ask to hear of any
  expect([await its(), answers()]).toEqual([none, [[], ["Lee"]]]);
  jest.useFakeTimers();
  const lost = came(page.answer(id, true, "404"));
  jest.advanceTimersByTime(30_000);
  jest.useRealTimers();
  expect(await lost).toBe("it was not said in time");
  expect([await page.answer(id, true, "Kim"), await its(), page.dialog()?.id]).toEqual([false, none, id]);
  // the page can still be left
  await page.go({ url: "https://example.com/" });
  await until(() => page.dialog() === undefined);
  expect([page.dialog(), answers()]).toEqual([undefined, [["404"], ["Lee"]]]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives a tool the picture that it asked for while a dialog was open once that is closed, as Chrome does, whether a window shows the page or not", () => withFakeBrowser("", async ({ browser, gone }) => {
  const page = await browser.openPage(EVENTS), tool = await page.wire.attach((id) => id);
  for (const view of [null, { width: 700, height: 500, sharpness: 2 }]) {
    void page.view(view);
    void came(page.evaluate("dialog confirm Really?"));
    await until(() => page.dialog() !== undefined);
    const pictures: CdpReply[] = [];
    page.wire.forward("Page.captureScreenshot", { format: "png" }, tool, (reply) => { pictures.push(reply); });
    expect(await came(page.screenshot())).toBe("a dialog is open");
    expect(pictures).toEqual([]);
    await page.answer(page.dialog()!.id, true);
    await until(() => pictures.length > 0);
    expect(pictures).toEqual([{ result: { data: expect.any(String) } }]);
  }
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("tells what a prompt has in its field and answers it with a text or without, and shows only the beginning of what goes on for long", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS);
  /** opens it, and answers that one */
  const asks = async (what: string, ...answer: [accept: boolean, text?: string]) => {
    void came(page.evaluate(`dialog ${what}`));
    await until(() => page.dialog() !== undefined);
    const { id, ...dialog } = page.dialog()!;
    await page.answer(id, ...answer);
    return dialog;
  };
  expect(await asks("prompt Your name?|Kim", true, "Lee")).toEqual({ kind: "prompt", from: "", says: "Your name?", value: "Kim" });
  expect(await asks("prompt Your name?|Kim", true)).toMatchObject({ value: "Kim" });
  expect(await asks("prompt Your name?", true)).toEqual({ kind: "prompt", from: "", says: "Your name?", value: "" });
  const long = "a".repeat(5_000), short = `${"a".repeat(2_000)}…`;
  expect(await asks(`alert ${long}`, false)).toEqual({ kind: "alert", from: "", says: short });
  // what nobody changed is still what the page wrote, though it was told in part
  expect((await asks(`prompt Your text?|${long}`, true, short)).value).toBe(short);
  expect(asked("Page.handleJavaScriptDialog").map(({ params }) => params)).toEqual([...["Lee", "Kim", ""].map((promptText) => ({ accept: true, promptText })), { accept: false }, { accept: true, promptText: long }]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("asks whether a page may be left, which takes no longer than any other way there, and goes or stays as it is answered", () => withFakeBrowser("", async ({ browser, gone }) => {
  const page = await browser.openPage(EVENTS), { signal } = new AbortController(), [form, next] = ["https://example.com/unsaved", "https://example.com/next"];
  const asks = async (): Promise<string> => { await until(() => page.dialog() !== undefined); expect(page.dialog()).toMatchObject({ kind: "leave", from: "example.com", says: "" }); return page.dialog()!.id; };
  await page.navigate(form, signal);
  const agents = came(page.navigate(next, signal));
  const first = await asks();
  expect([await agents, await page.answer(first, false), page.dialog()]).toEqual(["a dialog is open", true, undefined]);
  await page.look().catch(() => undefined);
  expect(page.url()).toBe(form);
  // the way there of a person is over too: what they do next waits for nothing
  const persons = came(page.go({ url: next }));
  const second = await asks();
  expect([await persons, await page.answer(second, true)]).toEqual(["done", true]);
  await until(() => page.url() === next);
  expect(page.url()).toBe(next);
  page.close();
  await gone();
}));

const [FIRST, NEXT, ELSEWHERE] = ["https://example.com/first", "https://example.com/next", "https://shop.example/"], [NO, ENDS] = ["Page.handleJavaScriptDialog", "Runtime.terminateExecution"];

/** A page that asks something, and the ways to leave it for an address: a person `goes`, a tool of its agent has it `wired`, and its agent `opened`. */
async function asking({ browser, heard }: FakeBrowser) {
  const told: string[] = [], page = await browser.openPage({ ...EVENTS, onChange: () => { told.push(page.dialog()?.says ?? ""); } }), tool = await page.wire.attach((id) => id), { signal } = new AbortController();
  const asks = async (script: string): Promise<void> => { void came(page.evaluate(script)); await until(() => page.dialog() !== undefined); };
  /** what Chrome is told as somebody leaves so a page that asks that: nobody hears of what it asks then, but of what the next one does */
  const left = async (script: string, way: () => unknown, before = FIRST): Promise<string> => {
    for (const url of [before, `${FIRST}?${script}`]) await page.navigate(url, signal);
    await asks(script);
    const from = heard().length;
    told.length = 0;
    await way();
    await until(() => page.url() !== `${FIRST}?${script}` || heard().slice(from).some((line) => line.startsWith("Page.reload")));
    expect([told.filter(Boolean), page.dialog(), await came(page.evaluate("1"))]).toEqual([[], undefined, "done"]);
    const calls = heard().slice(from).flatMap((line) => /^(?:held )?(?:Page\.(?:handle|navigate|reload)\w*|Runtime\.terminateExecution)/.exec(line) ?? []);
    return calls.join(" ").replace(new RegExp(`(?: ${ENDS} ${NO})+`), " and on");
  };
  const sends = (method: string, params = {}) => new Promise<Record<string, unknown>>((resolve) => { page.wire.forward(method, params, tool, (reply) => { resolve({ ...("result" in reply && reply.result) }); }); });
  return { page, tool, asks, left, sends, goes: (url: string) => () => page.go({ url }), wired: (url: string) => () => sends("Page.navigate", { url }), opened: (url: string) => () => came(page.navigate(url, signal)) };
}

it.skipIf(process.platform === "win32")("leaves a page that asks something with no for an answer, as Chrome does, and ends a script that asks on after that: it would never hear that it is left", () => withFakeBrowser("", async (fake) => {
  const { page, left, sends, goes, wired } = await asking(fake), wiredBack = async () => {
    const { currentIndex, entries } = await sends("Page.getNavigationHistory") as { currentIndex: number; entries: { id: number }[] };
    return sends("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1]!.id });
  };
  for (const [call, way] of [["Page.navigate", goes(NEXT)], ["Page.navigateToHistoryEntry", () => page.go("back")], ["Page.reload", () => page.go("reload")], ["Page.navigate", wired(NEXT)]] as const) {
    // one that asks once goes on to its end: it may be gone back to
    expect(await left("dialog confirm Really?", way)).toBe(`${NO} ${call}`);
    expect(await left("dialogs alert Hello", way)).toBe(`${NO} and on ${call}`);
  }
  // however long that takes, the next page of its own site would never come before
  expect(await left("dialogs alert Hello 400", () => page.go("reload"))).toBe(`${NO} and on Page.reload`);
  // one of another site does, also where that end never comes
  for (const way of [goes(ELSEWHERE), wired(ELSEWHERE)]) expect(await left("dialogs alert Hello Infinity", way)).toStartWith(`${NO} and on Page.navigate`);
  for (const way of [() => page.go("back"), wiredBack]) expect(await left("dialogs alert Hello Infinity", way, ELSEWHERE)).toStartWith(`${NO} and on Page.navigateToHistoryEntry`);
  page.close();
  await fake.gone();
}));

for (const [whose, before, answer] of [["a person", "goes", undefined], ["a tool of its agent", "wired", "net::ERR_ABORTED"], ["its agent", "opened", "net::ERR_ABORTED"]] as const) it.skipIf(process.platform === "win32")(`takes a page that asks on only to where it was sent last, though ${whose} had just sent it elsewhere`, () => withFakeBrowser("", async (fake) => {
  const { page, left, ...ways } = await asking(fake);
  for (const [url, way] of [[FIRST, "goes"], [ELSEWHERE, "goes"], [ELSEWHERE, "wired"], [ELSEWHERE, "opened"]] as const) {
    let said: { errorText?: string } | string | undefined;
    const calls = await left("dialogs alert Hello 400", async () => {
      const one = page.go({ url: NEXT });
      await until(() => page.dialog() === undefined);
      const two = ways[before](NEXT)();
      await ways[way](url)();
      await one;
      said = await two as typeof said;
    });
    expect([calls.match(/Page\.navigate/g), page.url(), typeof said === "object" ? said.errorText : said]).toEqual([["Page.navigate"], url, answer]);
  }
  page.close();
  await fake.gone();
}));

it.skipIf(process.platform === "win32")("does not leave a page that asks something to where there is nothing, nor as a frame of it goes elsewhere, and ends its script as it is closed", () => withFakeBrowser("", async (fake) => {
  const { page, tool, asks } = await asking(fake), other = await fake.browser.openPage(EVENTS);
  const heard = (): string[] => fake.heard().filter((line) => !BY_ITSELF.test(line));
  /** what Chrome hears first of that */
  const hears = async (does: () => unknown): Promise<string | undefined> => { const from = heard().length; does(); await until(() => heard().length > from); return heard()[from]; };
  await asks("dialog confirm Really?");
  const from = heard().length;
  await page.go("forward");
  expect([heard().slice(from), page.dialog()?.says]).toEqual([[], "Really?"]);
  expect(await hears(() => page.wire.forward("Page.navigate", { url: ELSEWHERE, frameId: "ads" }, tool, () => undefined))).toBe(`Page.navigate @${tool}`);
  await until(() => page.dialog() === undefined);
  await asks("dialogs alert Hello");
  expect(await hears(() => page.close())).toBe(`${ENDS} @session-1`);
  other.close();
  await fake.gone();
}));

it.skipIf(process.platform === "win32")("takes a page and its windows to wait for a dialog of any of them, and that to be gone with the one that asked, or as another page comes there", () => withFakeBrowser("", async ({ browser, heard, gone }) => {
  const page = await browser.openPage(EVENTS), other = await browser.openPage(EVENTS);
  await page.evaluate("window");
  await until(() => page.windows().length === 1);
  const [window] = page.windows();
  void came(window!.evaluate("dialog confirm Allow?"));
  await until(() => page.dialog() !== undefined);
  expect([await came(page.evaluate("1")), await came(window!.screenshot()), await came(other.evaluate("1"))]).toEqual(["a dialog is open", "a dialog is open", "done"]);
  // the page asks as well, and is heard once the first is answered
  window!.close();
  await until(() => page.dialog() === undefined);
  expect([page.dialog(), page.windows(), await came(page.evaluate("1"))]).toEqual([undefined, [], "done"]);
  void came(page.evaluate("dialog alert Again"));
  await until(() => page.dialog() !== undefined);
  await page.go({ url: "https://example.com/elsewhere" });
  await until(() => page.url() === "https://example.com/elsewhere");
  expect([page.dialog(), await came(page.evaluate("1"))]).toEqual([undefined, "done"]);
  // but for the word that each has before it is closed
  expect(heard().filter((line) => line.startsWith("held") && !/(?:Ack|Debugger)$/.test(line))).toEqual([]);
  // one that is closed with a dialog open is closed
  void came(page.evaluate("dialog alert Again"));
  await until(() => page.dialog() !== undefined);
  page.close();
  other.close();
  await gone();
}));

/** where that script of the other world ran, by the frame */
const ran = (asked: FakeBrowser["asked"], script: Script, session?: string): unknown[] => asked("Runtime.evaluate", session).filter(({ params }) => params["expression"] === String(script)).map(({ params }) => params["contextId"]);
/** what is done to a page once somebody has pressed there right as a look asked whether anybody looks anew, and had to hear no */
async function behind(page: ControlledPage, asked: FakeBrowser["asked"], finds: object): Promise<unknown[]> {
  await page.evaluate(`open ${JSON.stringify([finds])}`);
  const { promise: pressed, resolve } = Promise.withResolvers<void>(), before = asked("").length;
  expect(await page.opened(() => { queueMicrotask(() => { resolve(page.input(clicked(10, 10))); }); return false; })).not.toBeNull();
  await pressed;
  const all = asked("").slice(before).map(({ method, params }) => params["expression"] ?? method), press = "Input.dispatchMouseEvent";
  // the word that a picture has come goes whenever it is due
  return all.slice(all.indexOf(press)).filter((one) => one !== press && one !== "Page.screencastFrameAck");
}

it.skipIf(process.platform === "win32")("tells of the field whose list is open and closes that, and gives the field what is chosen, wherever the frame runs that it stands in", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), list = { x: 160, y: 100, width: 320, height: 50, kind: "list", value: "0", options: [{ label: "one" }, { label: "two" }] };
  /** what the scripts of the other world find then, and what is told of it; and where they chose, by the session and the frame */
  const opened = async (...finds: object[]) => { await page.evaluate(`open ${JSON.stringify(finds)}`); return page.opened(() => false); };
  const chose = (session: string): unknown[] => asked("Runtime.evaluate", session).filter(({ params }) => String(params["expression"]).includes(`value = "1"`)).map(({ params }) => params["contextId"]);
  const closed = (session: string): unknown[] => ran(asked, closeFieldScript, session);
  expect(await opened()).toBeNull();
  const own = await opened(list);
  expect(own!.pick).toEqual({ ...list, kind: "list", x: 0.125, y: 0.125, width: 0.25, height: 0.0625 });
  expect(closed("session-1")).toEqual(["page-1"]);
  await own!.choose("1");
  expect(chose("session-1")).toEqual(["page-1"]);
  // it stays open for whoever looks anew by the time it is found
  await page.evaluate(`open ${JSON.stringify([list, list])}`);
  expect([await page.opened(() => true), closed("session-1").length, (await page.opened(() => false))!.pick, closed("session-1").length]).toEqual([null, 1, own!.pick, 2]);
  // and what they press right then comes to a page to which nothing more is done
  expect(await behind(page, asked, list)).toEqual([]);

  // one of another site, and in that another one: each is asked where it runs, and one of the same site where the page is
  await page.evaluate("frame ads session-1");
  await page.evaluate("frame deep session-2");
  await until(() => asked("Target.setAutoAttach", "session-3").length === 1);
  const as = { wide: 1, high: 1 }, within = await opened({ frame: "ads", x: 100, y: 200, ...as }, { frame: "deep", x: 60, y: 100, ...as }, list);
  expect(within!.pick).toMatchObject({ x: 0.25, y: 0.5, width: 0.25 });
  await within!.choose("1");
  expect([chose("session-2"), chose("session-3"), closed("session-2"), closed("session-3")]).toEqual([[], ["deep"], [], ["deep"]]);
  // they are the page's own by now
  await page.evaluate("leaves ads");
  const near = await opened({ frame: "ads", x: 0, y: 0, ...as }, { frame: "deep", x: 0, y: 0, ...as }, { ...list, x: -160, y: 775 });
  await near!.choose("1");
  expect([chose("session-1"), chose("session-3")]).toEqual([["page-1", "deep"], ["deep"]]);
  // as much of it as is seen
  expect(near!.pick).toMatchObject({ x: 0, y: 0.96875, width: 0.125, height: 0.03125 });
  // a frame may be shown larger than it is, or flatter, and all in it with it
  const larger = await opened({ frame: "ads", x: 128, y: 80, wide: 2, high: 0.5 }, { frame: "deep", x: 64, y: 160, wide: 0.5, high: 2 }, { ...list, x: 128, y: 80, width: 320, height: 40 });
  expect((["x", "y", "width", "height"] as const).map((side) => larger!.pick[side].toFixed(3))).toEqual(["0.300", "0.300", "0.250", "0.050"]);

  void came(page.evaluate("dialog alert Hello"));
  await until(() => page.dialog() !== undefined);
  expect(await came(page.opened(() => false))).toBe("a dialog is open");
  expect(asked("Page.addScript")).toEqual([]);
  // no key goes to the page for it: that would close whatever is open by then
  expect(asked("Input.").filter(({ method }) => method.includes("Key"))).toEqual([]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("has each frame note its lists on a Mac, where they close by themselves, and closes there what does not", () => withFakeBrowser("mac", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), of = { x: 160, y: 100, width: 320, height: 50, value: "" }, closed = (): unknown[] => ran(asked, closeFieldScript);
  await page.evaluate("frame ads session-1");
  await until(() => asked("Page.addScript", "session-2").length > 0);
  for (const session of ["session-1", "session-2"]) expect(asked("Page.addScript", session).map(({ params }) => [params["source"], params["worldName"], params["runImmediately"]])).toEqual([[String(noteListsScript), WORLD, true]]);
  const opened = async (kind: string, anew = false) => { await page.evaluate(`open ${JSON.stringify([{ ...of, kind }])}`); return (await page.opened(() => anew))?.pick.kind; };
  // one that was noted is told of once, by whoever looks last
  const told = () => ran(asked, toldFieldScript);
  expect([await opened("list", true), told(), await opened("list"), told(), closed()]).toEqual([undefined, [], "list", ["page-1"], []]);
  expect([await opened("date"), closed()]).toEqual(["date", ["page-1"]]);
  for (const kind of ["list", "date"]) expect([kind, await behind(page, asked, { ...of, kind })]).toEqual([kind, []]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("has another name for each document that comes, though that has the same address", () => withFakeBrowser("", async ({ browser, gone }) => {
  const heard: string[] = [], page = await browser.openPage({ ...EVENTS, onChange: () => heard.push(page.document()) }), { signal } = new AbortController(), names = [page.document()];
  for (let times = 0; times < 2; times++) { await page.navigate("https://example.com/", signal); names.push(page.document()); }
  expect([new Set(names).size, names.slice(1).filter((name) => !heard.includes(name))]).toEqual([3, []]);
  page.close();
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

it.skipIf(process.platform === "win32")("tells of the file that a field asks for, in a frame of another site too, and gives it to that field alone", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  let told = 0;
  const page = await browser.openPage({ ...EVENTS, onChange: () => { told += 1; } }), wants = { from: "jobs.example", takes: ".pdf", many: true, folder: false }, one = { ...wants, from: "ads.example", takes: "", many: false };
  /** what is asked for as the page has said where it is, which an agent's action waits for */
  const now = async () => { await page.look(); return page.file(); };
  await page.evaluate(`asks here ${JSON.stringify(wants)}`);
  const first = await now();
  expect([first, told]).toEqual([{ id: expect.any(String), from: "jobs.example", takes: ".pdf", many: true }, 1]);
  expect(await page.gives(first!.id, ["/a/cv.pdf", "/a/b.pdf"], () => undefined)).toBe(true);
  expect([page.file(), told, asked("DOM.setFileInputFiles")]).toMatchObject([undefined, 2, [{ params: { files: ["/a/cv.pdf", "/a/b.pdf"], objectId: "node 1 in page-1" } }]]);
  expect(await page.gives(first!.id, ["/a/cv.pdf"], () => undefined)).toBe(false);
  // Chrome tells it on the session that the frame is on, which has to have asked for that
  await page.evaluate("frame ads session-1");
  await page.evaluate(`asks ads ${JSON.stringify(one)}`);
  const second = await now();
  expect(second).toEqual({ id: expect.any(String), from: "ads.example" });
  for (const session of ["session-1", "session-2"]) expect(asked("Page.", session).filter(({ method }) => method !== "Page.screencastFrameAck").slice(0, 2)).toMatchObject([{ method: "Page.enable" }, { method: "Page.setInterceptFileChooserDialog", params: { enabled: true } }]);
  expect(await page.gives(second!.id, ["/a/cv.pdf", "/a/b.pdf"], () => undefined)).toBe(false);
  expect(await page.gives(second!.id, ["/a/cv.pdf"], () => undefined)).toBe(true);
  expect(asked("DOM.setFileInputFiles", "session-2").map(({ params }) => params)).toEqual([{ files: ["/a/cv.pdf"], objectId: "node 2 in ads" }]);
  // it goes with its frame, and one of a script without a field is none
  await page.evaluate(`asks ads ${JSON.stringify(one)}`);
  expect(await now()).toBeDefined();
  await page.evaluate("leaves ads");
  expect(page.file()).toBeUndefined();
  await page.evaluate("asks here null");
  expect(await now()).toBeUndefined();
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("goes on asking for a file though a window comes in front or a dialog opens, and gives it to the window that asked, once there is no dialog", () => withFakeBrowser("", async ({ browser, asked, heard, gone }) => {
  let told = 0;
  const page = await browser.openPage({ ...EVENTS, onChange: () => { told += 1; } }), wants = { takes: "", many: false, folder: false }, had = () => ["session-1", "session-2", "session-3"].flatMap((on) => asked("DOM.setFileInputFiles", on).map(({ params }) => [on, params["files"]]));
  const opens = async (): Promise<PageWindow> => { const before = page.front(); await page.evaluate("window"); await until(() => page.front() !== before); return page.front(); };
  const asks = async (window: PageWindow, from: string): Promise<void> => { await window.evaluate(`asks here ${JSON.stringify({ ...wants, from })}`); await window.look(); };
  const first = await opens();
  await asks(first, "first.example");
  const file = page.file()!, front = await opens();
  // of several it is the first one still, whichever stands in front
  await asks(page, "page.example");
  expect([file.from, page.file()]).toEqual(["first.example", file]);
  void came(front.evaluate("dialog alert Welcome"));
  await until(() => page.dialog() !== undefined);
  let over = false;
  const given = page.gives(file.id, ["/a/cv.pdf"], () => undefined).finally(() => { over = true; });
  await until(() => heard().includes("held DOM.setFileInputFiles"));
  expect([over, page.file()?.from, had()]).toEqual([false, "page.example", []]);
  await page.answer(page.dialog()!.id, true);
  expect([await given, had(), page.file()?.from]).toEqual([true, [["session-2", ["/a/cv.pdf"]]], "page.example"]);
  // of one that is behind it is told as well that it asks no more
  const before = told;
  await page.go({ url: "https://example.com/next" });
  await until(() => told > before);
  expect(page.file()).toBeUndefined();
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives a field no file once whoever has the page does something else there, and tells it so, as a browser does whose window for files is closed", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), ask = async () => { await page.evaluate(`asks here ${JSON.stringify({ from: "jobs.example", takes: "", many: false, folder: false })}`); await page.look(); return page.file(); };
  const mouse = (type: string): InputCall => ["Input.dispatchMouseEvent", { type, x: 1, y: 1 }], cancels = (): number => asked("Runtime.callFunctionOn").filter(({ params }) => String(params["functionDeclaration"]).includes('"cancel"')).length;
  const file = await ask();
  // the end of the press that it asks for, and the mouse on its way over it
  await page.input([mouse("mouseReleased"), mouse("mouseMoved"), mouse("mouseWheel"), ["Input.dispatchKeyEvent", { type: "keyUp", key: "Enter" }]]);
  expect([page.file(), cancels()]).toEqual([file, 0]);
  await page.input([mouse("mousePressed")]);
  await page.look();
  expect([page.file(), cancels()]).toEqual([undefined, 1]);
  // an agent's own tool goes on just so
  await ask();
  const session = await page.wire.attach((id) => id);
  page.wire.forward("Input.insertText", { text: "hi" }, session, () => undefined);
  await page.look();
  expect([page.file(), cancels()]).toEqual([undefined, 2]);
  expect(await page.gives((await ask())!.id, [], () => undefined)).toBe(true);
  await page.look();
  expect([page.file(), cancels()]).toEqual([undefined, 3]);
  // with another page there is nobody to tell it to
  await ask();
  await page.go({ url: "https://example.com/next" });
  // its address may be told a moment before it is there
  await until(() => page.file() === undefined);
  expect([page.url(), page.file(), cancels()]).toEqual(["https://example.com/next", undefined, 3]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("gives a file to the field that asked for it or to none, though another page is just coming, and says that it was given only where Chrome does", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS), ask = async () => { await page.evaluate(`asks here ${JSON.stringify({ from: "jobs.example", takes: "", many: false, folder: false })}`); await page.look(); return page.file()!; }, given = () => asked("DOM.setFileInputFiles").map(({ params }) => Object.keys(params).sort());
  let left = 0;
  const gives = (id: string) => page.gives(id, ["/a/cv.pdf"], () => { left += 1; });
  // under way to another page: that comes before Chrome's word that the field has gone
  const first = await ask(), goes = page.go({ url: NEXT });
  expect(await gives(first.id)).toBe(false);
  await goes;
  await until(() => page.file() === undefined);
  // of the same site it may be the same page still, so that it is asked for until another one is there
  const second = await ask();
  await page.go({ url: `${FIRST}?awaited` });
  await until(() => page.url() === `${FIRST}?awaited`);
  expect([page.file()?.id, await gives(second.id)]).toEqual([second.id, false]);
  await page.evaluate("arrives");
  await until(() => page.file() === undefined);
  const third = await ask();
  await page.evaluate(`moves ${NEXT}`);
  await until(() => page.url() === NEXT);
  expect(page.file()).toEqual(third);
  // another site has no part in it from the first word of it on
  await page.go({ url: `${ELSEWHERE}awaited` });
  await until(() => page.url() === `${ELSEWHERE}awaited`);
  expect([page.file(), await gives(third.id)]).toEqual([undefined, false]);
  await page.evaluate("arrives");
  expect(await gives((await ask()).id)).toBe(true);
  // what a page asks for that is there before its address is told stays
  const before = page.document();
  await page.go({ url: `${FIRST}?belated` });
  await until(() => page.document() !== before);
  await page.evaluate(`asks here ${JSON.stringify({ from: "jobs.example", takes: "", many: false, folder: false })}`);
  await until(() => page.file() !== undefined);
  const early = page.file();
  expect([page.url(), early]).toEqual([`${ELSEWHERE}awaited`, expect.anything()]);
  await page.evaluate("arrives");
  await until(() => page.url() === `${FIRST}?belated`);
  expect([page.url(), page.file()]).toEqual([`${FIRST}?belated`, early]);
  // a frame that goes takes the answer with it
  await page.evaluate("frame ads session-1");
  await page.evaluate(`asks ads ${JSON.stringify({ from: "ads.example", takes: "", many: false, folder: false })}`);
  await page.look();
  const never = page.gives(page.file()!.id, ["/a/404"], () => undefined);
  await until(() => asked("DOM.setFileInputFiles", "session-2").length === 1);
  await page.evaluate("leaves ads");
  expect(await never).toBe(false);
  // never by a number, which may be that of another field by then
  expect([given(), left]).toEqual([Array.from({ length: 3 }, () => ["files", "objectId"]), 0]);
  page.close();
  await gone();
}));

it.skipIf(process.platform === "win32")("takes a page that draws the same picture again and again less and less often, and loses no last one by that", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const frames: string[] = [];
  const page = await browser.openPage({ ...EVENTS, onFrame: (frame) => frames.push(drawn(frame!)) });
  /** how long after these scripts the page was taken as it is, as the browser saw it */
  const taken = async (...scripts: string[]): Promise<number> => {
    // else Chrome draws fewer than three, as one from before waits there still
    await page.evaluate("acknowledged");
    const [before, from] = [asked("Page.captureScreenshot").length, asked("Runtime.evaluate").length];
    // the later ones are there before any picture of the first is acknowledged
    await Promise.all(scripts.map((script) => page.evaluate(script)));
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

it.skipIf(process.platform === "win32")("has no browser take over the account of the computer, as Edge does by itself in a new profile", () => withFakeBrowser("", async ({ browser, started, gone }) => {
  (await browser.openPage(EVENTS)).close();
  await gone();
  const [args = []] = started(), off = args.filter((arg) => arg.startsWith("--disable-features="));
  // of several only the last one counts
  expect(off).toHaveLength(1);
  // that it signs in with it; that a profile without an account uses it at the sites of Microsoft, one of work or school and one of a person; and that it asks for it on Linux
  for (const name of ["msImplicitSignin", "msAutoToggleAADPrtSSOForNonAADProfile", "msAutoToggleMSAPrtSSOForNonMSAProfile", "msEnableAADSignInOnLinux"]) expect(off[0]!.slice("--disable-features=".length).split(",")).toContain(name);
}));

it.skipIf(process.platform === "win32")("gives Edge a folder of its own, and each of the others where Edge has had theirs, which stays as it is; and tells with each page that one has to sign in once more, until somebody has read it", async () => {
  // whose the shared one was, by what its browser keeps of itself there, and which runs now
  for (const [had, how, its] of [["edge", "edge", "edge"], ["browser", "edge", "edge"], ["edge", "", "chrome"]] as const) await withFakeBrowser(how, async ({ browser, saves, started, does, gone }) => {
    const before = join(dirname(saves), "agent-browser"), told = (page: ControlledPage): string | undefined => page.note()?.kind;
    mkdirSync(before);
    for (const [name, text] of [["Local State", JSON.stringify({ [had]: {} })], ["Cookies", ""]] as const) writeFileSync(join(before, name), text);
    const first = await browser.openPage(EVENTS), another = await browser.openPage(EVENTS, { fresh: true });
    // nobody was signed in to anything in an empty one
    expect([told(first), told(another)]).toEqual(["anew", undefined]);
    // who has read what the page of a control did, or what was told before that, has not read this
    await another.evaluate("saves here a.zip");
    await another.evaluate("saved a.zip");
    await until(() => told(another) === "saved");
    another.reads(another.note()!.id);
    first.reads("of before");
    first.reads();
    expect([told(first), told(another)]).toEqual(["anew", undefined]);
    // nor has who has read what the page did over it, and goes on there as soon as it is back
    await first.evaluate("saves here b.zip");
    await first.evaluate("saved b.zip");
    await until(() => told(first) === "saved");
    const now = Date.now(), clock = spyOn(Date, "now").mockImplementation(() => now + 11_000);
    try { first.reads(first.note()!.id); first.reads(); } finally { clock.mockRestore(); }
    expect(told(first)).toBe("anew");
    first.close();
    another.close();
    let changes = 0;
    const next = await browser.openPage(EVENTS), beside = await browser.openPage({ ...EVENTS, onChange: () => { changes += 1; } });
    expect([told(next), told(beside)]).toEqual(["anew", "anew"]);
    changes = 0;
    next.reads(next.note()!.id);
    // whoever has read it on one page has on each that is open, which says so
    expect([told(next), told(beside), changes]).toEqual([undefined, undefined, 1]);
    const after = await browser.openPage(EVENTS);
    expect(told(after)).toBeUndefined();
    for (const page of [next, beside, after]) page.close();
    const last = await browser.openPage(EVENTS);
    expect(told(last)).toBeUndefined();
    last.close();
    await gone();
    expect(readdirSync(before).sort()).toEqual(["Cookies", "Local State"]);
    // it keeps its own once somebody has deleted the one from before
    rmSync(before, { recursive: true });
    does(how);
    (await browser.openPage(EVENTS)).close();
    await gone();
    expect([...new Set(started().flat().filter((arg) => arg.startsWith("--user-data-dir=")))]).toEqual([`--user-data-dir=${before}-${its}`]);
  });
}, 20_000);

it.skipIf(process.platform === "win32")("knows Edge by the name of a link and by that of the file it leads to", async () => {
  for (const [link, file] of [["browser", "microsoft-edge"], ["microsoft-edge", "browser"]] as const) await withFakeBrowser("", async ({ browser, saves, started, at, gone }) => {
    const [chrome, from, to] = ["chrome", link, file].map((name) => join(dirname(saves), name)) as [string, string, string];
    renameSync(chrome, to);
    symlinkSync(to, from);
    at(from);
    (await browser.openPage(EVENTS)).close();
    await gone();
    expect(started().flat()).toContain(`--user-data-dir=${join(dirname(saves), "agent-browser-edge")}`);
  });
});

it.skipIf(process.platform === "win32")("says nothing of that to whoever had no browser of Ovis before, or has one that is not Edge and never was", async () => {
  for (const [how, state, its] of [["edge", undefined, "-edge"], ["", undefined, ""], ["", '{"browser":{}}', ""], ["", "damaged", ""]] as const) await withFakeBrowser(how, async ({ browser, saves, started, gone }) => {
    const before = join(dirname(saves), "agent-browser");
    if (state) { mkdirSync(before); writeFileSync(join(before, "Local State"), state); }
    const page = await browser.openPage(EVENTS);
    expect(page.note()).toBeUndefined();
    page.close();
    await gone();
    expect(started().flat()).toContain(`--user-data-dir=${before}${its}`);
  });
}, 20_000);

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

it.skipIf(process.platform !== "linux")("starts Chrome on Linux with a key of its own for the profile's cookies, never waiting on the desktop keyring", () => withFakeBrowser("", async ({ browser, started, gone }) => {
  (await browser.openPage(EVENTS)).close();
  await gone();
  expect(started().length).toBeGreaterThan(0);
  for (const args of started()) expect(args).toContain("--password-store=basic");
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

it.skipIf(process.platform === "win32")("does not blame a lock that lies on the profile for a start that failed for another reason, and tells what the browser said", () => withFakeBrowser("leaves", async ({ browser, lock, hold }) => {
  hold("another-pc-4242");
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure?.message).toBe("Chrome did not start: the browser ended as it started. It said: Failed to create a lock: Permission denied (13)");
  expect(lock()).toBe("another-pc-4242");
}));

it.skipIf(process.platform === "win32")("adjusts only moving JPEGs and restarts the encoder once per quality change", () => withFakeBrowser("", async ({ browser, asked, gone }) => {
  const page = await browser.openPage(EVENTS);
  try {
    let now = 0;
    using _clock = spyOn(performance, "now").mockImplementation(() => now);
    const quality = () => asked("Page.startScreencast").map(({ params }) => params["quality"]);
    page.setCongested!(true);
    await page.look();
    expect(quality()).toEqual([65, 40]);
    page.setCongested!(false);
    await page.look();
    expect(quality()).toEqual([65, 40]);
    now = 2_100;
    page.setCongested!(false);
    await page.look();
    expect(quality()).toEqual([65, 40, 65]);
    expect(asked("Page.stopScreencast")).toHaveLength(2);
  } finally { page.close(); await gone(); }
}));
