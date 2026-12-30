// The web page beside a pane as a person has it in the new screens: a stack of this run's own, a real Chrome that has the
// pages, and another one that shows the built client. An agent opens a page and works in it; the person sees it, takes
// it over, writes Korean in it with an input method, copies and pastes, and gives it back. It hands the page to them with
// a reason and waits, wherever they are and also once its turn is over, until they have done it: they also sign in there with
// another site (sign-in-sites.ts), in the window that this opens, end a word where they began it as another one comes, paste a
// password over one that has closed as their connection was lost, answer what a form asks, give it their files, also where a
// window comes in front of the field that wants them, and save one of its own (form-site.ts). They open a site themselves,
// and find a page again that they had when its terminal was closed. browser-page-live.ts has the line between the two.
// Then it times what they feel: from a key to the picture that shows it.
//
//   bun scripts/check.ts run --build bun scripts/browser-panel-live.ts
//
// Prints one JSON report; exits 1 when a check fails. UI_EVIDENCE_DIR keeps pictures of the screen.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { BrowserInput, BrowserWord } from "../packages/wire/v1.ts";
import { createOvisClient } from "../packages/sdk/index.ts";
import { appContext } from "./app-context.ts";
import { withLiveStack } from "./bench/live-stack.ts";
import { summarize } from "./bench/stats.ts";
import { ensureEvidenceDir, saveEvidence, withBrowser } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";
import { formSite } from "./form-site.ts";
import { signInSites } from "./sign-in-sites.ts";

interface Check { name: string; ok: boolean; detail?: string }
const checks: Check[] = [];
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await run();
    checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const done = checks.at(-1)!;
  console.error(`[panel] ${done.ok ? "ok" : "FAIL"}: ${done.name}${done.detail ? ` (${done.detail.slice(0, 400)})` : ""}`);
}
async function until(what: string, so: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!await so()) {
    if (Date.now() > deadline) throw new Error(`not within 8 s: ${what}`);
    await Bun.sleep(20);
  }
}

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start (headless-page.ts)
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";

// ---- the site: a form that tells what it hears

interface Heard { n: number; type: string; id: string; page: string; text?: string; at?: [number, number]; trusted?: boolean; room?: [number, number, number] }
let heard: Heard[] = [];
/** Until then the window of `/opens` stays open, and `/before` where it is. */
let ends = Promise.withResolvers<void>();
const goes = Promise.withResolvers<void>();
const FORM = String.raw`<!doctype html><meta charset="utf-8"><title>지원서</title><style>
  body { margin: 0; font: 16px "Noto Sans KR", sans-serif; background: #f4f6fb; color: #1c2430; } body > * { position: absolute; left: 20px; box-sizing: border-box; margin: 0; }
  input, textarea { font: inherit; border: 1px solid #cfd5de; border-radius: 8px; padding: 0 12px; background: #fff; }
  #name { top: 40px; width: 320px; height: 40px; caret-color: transparent; } #note { top: 110px; width: 320px; height: 90px; padding-top: 8px; } #words { top: 230px; } #next { top: 270px; }
  #go { top: 310px; width: 320px; height: 44px; border: 0; border-radius: 8px; background: #1d4fd7; color: #fff; font: inherit; } #count { top: 0; left: 0; width: 24px; height: 24px; background: #000; }
</style><i id="count"></i><input id="name" autocomplete="off"><textarea id="note"></textarea><p id="words">one two three</p><a id="next" href="/second">Next</a><button id="go">지원하기</button>
<script>
  let n = 0;
  const tell = (type, id, more = {}) => fetch("/heard", { method: "POST", body: JSON.stringify({ n: n++, type, id, page: location.pathname, ...more }) });
  for (const one of [document.querySelector("#name"), note]) one.addEventListener("input", () => tell("value", one.id, { text: one.value }));
  for (const type of ["mousedown", "click"]) addEventListener(type, (e) => tell(type, e.target.id, { at: [Math.round(e.clientX), Math.round(e.clientY)], trusted: e.isTrusted, room: [innerWidth, innerHeight, devicePixelRatio] }));
  for (const type of ["compositionstart", "compositionupdate", "compositionend"]) addEventListener(type, (e) => tell(type, e.target.id, { text: e.data }));
  // one that opens a window while somebody writes in it, as that is allowed for a while after a press
  let one;
  if (location.pathname === "/opens") addEventListener("compositionupdate", (e) => {
    if (one || e.data !== "하") return;
    one = open("/window", "window", "popup");
    const looks = setInterval(() => { if (one.closed) { clearInterval(looks); tell("closed", ""); } }, 20);
  });
  if (location.pathname === "/window") fetch("/ends").then(() => close(), () => {});
  if (location.pathname === "/before") fetch("/goes").then(() => { location.href = "/after"; }, () => {});
  // each key turns the corner white or black
  addEventListener("keydown", () => { count.dataset.on ^= 1; count.style.background = count.dataset.on === "1" ? "#fff" : "#000"; tell("corner", "", { text: count.dataset.on }); });
  tell("here", "", { text: location.href, room: [innerWidth, innerHeight, devicePixelRatio] });
</script>`;
/**
 * A form with a draft in it. `held` writes itself anew from what it was told, as React does: a change that it has not heard of is
 * taken back. `rich` is one that is written in place, and `keys` keeps its shortcuts and what a person marks to itself. `one` and `two` are
 * parts of one editor, `writes` writes by itself what it is sent, and `inner` is an editor in another one. The others are not replaced: `outer` and `holds` as what is in them would go too, `shuts` as it lets nobody write by then, `deaf` and `stern` as they take nothing, `back` as it puts back what it had, the `first` one as another has its place, `list`, `day` and `fixed` as they are no such field, `leads` gives the keyboard to another one, and
 * `moves` marks nothing for long.
 */
const DRAFT = String.raw`<!doctype html><meta charset="utf-8"><title>Draft</title><style>body > * { display: block; box-sizing: border-box; width: 400px; height: 60px; margin: 10px; font: 16px sans-serif; }</style>
<input id="line" value="old line"><textarea id="area">old one
old two</textarea><input id="held"><div id="rich" contenteditable><p>old <b>bold</b></p><p>second</p></div><textarea id="keys">old keys</textarea><input id="empty"><div id="shade"></div><input id="mail" type="email" value="a@xn--bcher-kva.de"><input id="many" type="number" value="12"><input id="secret" type="password" value="old secret">
<div id="editor" contenteditable><p id="one">old one</p><p id="two">old two</p></div><div id="outer" contenteditable><p>old outer</p><div id="inner" contenteditable style="width: 80px">old inner</div></div><div id="holds" contenteditable>A<span contenteditable="false"><input value="keep"></span>B</div><pre id="spaces" contenteditable>  old</pre><input id="shuts" value="old shuts"><input class="first" value="A"><input class="first" type="password" value="saved">
<div id="writes" contenteditable>old writes</div><form id="sends"><input id="deaf" value="old deaf"></form><form id="cuts"><input id="short" maxlength="2" value="ab"></form><form id="returns"><input id="back" value="old back"></form><div id="stern" contenteditable>old stern</div><p id="error"></p>
<select id="list" multiple><option>a</option><option>b</option></select><input id="day" type="date" value="2026-01-02"><input id="fixed" readonly value="old fixed">
<input id="leads" value="old leads"><input id="other" value="old other"><form id="form"><input id="moves" value="old moves"></form>
<script>
  const tell = (id, text) => fetch("/heard", { method: "POST", body: JSON.stringify({ n: n++, type: "draft", id, page: "/draft", text }) }), own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  let n = 0, state = "old state", known = state;
  // as React's own: what a script writes there is known already, and is no change
  Object.defineProperty(held, "value", { get() { return own.get.call(this); }, set(text) { known = text; own.set.call(this, text); } });
  held.value = state;
  held.addEventListener("input", () => { const now = own.get.call(held); if (now !== known) { known = now; state = now; } });
  setInterval(() => { if (held.value !== state) held.value = state; }, 5);
  keys.addEventListener("keydown", (e) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); });
  keys.addEventListener("selectstart", (e) => e.preventDefault());
  leads.addEventListener("click", () => other.focus());
  moves.addEventListener("select", () => moves.setSelectionRange(0, 0));
  shuts.addEventListener("select", () => { shuts.readOnly = true; });
  document.querySelector(".first").addEventListener("click", (e) => { e.target.nextElementSibling.focus(); e.target.remove(); });
  document.querySelector(".first[type=password]").addEventListener("input", () => tell("first", "written"));
  shade.attachShadow({ mode: "open" }).innerHTML = '<input aria-label="Shadowed" value="old shadowed">';
  shade.shadowRoot.firstChild.addEventListener("input", (e) => { e.stopPropagation(); tell("shadowed", e.target.value); });
  for (const one of [form, sends, returns, cuts]) one.addEventListener("submit", (e) => { e.preventDefault(); tell("form", "submitted"); });
  deaf.addEventListener("beforeinput", (e) => e.preventDefault());
  back.addEventListener("input", () => { back.value = "old back"; });
  stern.addEventListener("beforeinput", (e) => { e.preventDefault(); error.textContent = "Too long"; });
  stern.addEventListener("keydown", (e) => { if (e.key === "Enter") tell("stern", "sent"); });
  writes.addEventListener("beforeinput", (e) => { e.preventDefault(); writes.textContent = e.data; tell("writes", e.data); });
  list.addEventListener("change", () => tell("list", "changed"));
  for (const one of document.querySelectorAll("[id]")) one.addEventListener("input", () => tell(one.id, one.id === "held" ? state : one.value ?? one.innerText));
</script>`;
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 0,
  async fetch(request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/heard") { heard.push(await request.json() as Heard); return new Response(); }
    if (pathname === "/ends") { await ends.promise; return new Response(); }
    if (pathname === "/goes") { await goes.promise; return new Response(); }
    return new Response(pathname === "/second" ? "<title>Second</title><p>second" : pathname === "/draft" ? DRAFT : FORM, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
const at = (path: string): string => `http://127.0.0.1:${site.port}${path}`;
/** The same site under a name that the client does not know for one of this PC. */
const elsewhere = `localhost.:${site.port}/`;
const told = (type: string): Heard[] => heard.filter((one) => one.type === type).sort((a, b) => a.n - b.n);
const last = (type: string): Heard | undefined => told(type).at(-1);

// ---- the client, as a person sees it

const SCREEN = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, locale: "ko-KR" }, KEYS = 30;
const evidence = ensureEvidenceDir();
const picture = (page: Page): Locator => page.locator("canvas[role=img]");
const button = (page: Page, name: string): Locator => page.getByRole("button", { name, exact: true });
/** Where a pixel of the page is on the screen. */
async function on(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = (await picture(page).boundingBox())!;
  return [box.x + x, box.y + y];
}
/** The name in the page as the client has drawn it: how many of its dots are dark, as letters are, and how many yellow, as Chrome marks what is still being written. */
const name = (page: Page): Promise<{ dark: number; open: number }> => picture(page).evaluate((canvas) => {
  const picture = canvas as HTMLCanvasElement, by = picture.width / picture.clientWidth, { data } = picture.getContext("2d")!.getImageData(24 * by, 46 * by, 200 * by, 28 * by);
  let dark = 0, open = 0;
  for (let dot = 0; dot < data.length; dot += 4) {
    const [red, green, blue] = [data[dot]!, data[dot + 1]!, data[dot + 2]!];
    if (red + green + blue < 300) dark += 1; else if (red > 200 && green > 180 && blue < 150) open += 1;
  }
  return { dark, open };
});
/** The picture has a dot of it for each dot of the screen, over all of its box. */
const sharp = (page: Page): Promise<boolean> => picture(page).evaluate((canvas) => { const { width, height, clientWidth, clientHeight, parentElement } = canvas as HTMLCanvasElement; return clientWidth === parentElement!.clientWidth && clientHeight === parentElement!.clientHeight && width === Math.round(clientWidth * devicePixelRatio) && height === Math.round(clientHeight * devicePixelRatio); });

/** What befalls the line that shows a page: it is `away`, the pictures that come are `held` and not read yet, and the PC is not told that one was seen while a window is in front (`unheard`). */
interface Trouble { away: boolean; held?: ReturnType<typeof Promise.withResolvers<void>> | undefined; unheard: boolean; /** The connection on which something was said last. */ line?: WebSocket }
async function troubles(page: Page): Promise<{ unheard(is: boolean): Promise<void>; away(is: boolean): Promise<void>; held(is: boolean): Promise<void>; cuts(): Promise<void> }> {
  const now = await page.evaluateHandle((closes) => {
    const Socket = WebSocket, send = Reflect.get(Socket.prototype, "send") as (this: WebSocket, said: unknown) => void, read = createImageBitmap;
    const trouble: Trouble = { away: false, unheard: false }, isLine = (url: string | URL): boolean => String(url).includes("/browser?");
    Socket.prototype.send = function (said) {
      if (isLine(this.url)) {
        if (trouble.unheard && typeof said === "string" && said.includes('"seen"') && [...document.querySelectorAll("button")].some(({ textContent }) => textContent === closes)) return;
        trouble.line = this;
      }
      send.call(this, said);
    };
    Object.assign(globalThis, {
      // the PC has no such line, and lets nobody in
      WebSocket: class extends Socket { constructor(url: string | URL) { super(trouble.away && isLine(url) ? String(url).replace("/browser?", "/nowhere?") : url); } },
      createImageBitmap: async (picture: Blob) => { await trouble.held?.promise; return read(picture); },
    });
    return trouble;
  }, "창 닫기");
  return {
    unheard: (is) => now.evaluate((trouble, is) => { trouble.unheard = is; }, is),
    away: (is) => now.evaluate((trouble, is) => { trouble.away = is; if (is) trouble.line!.close(); }, is),
    held: (is) => now.evaluate((trouble, is) => { trouble.held?.resolve(); trouble.held = is ? Promise.withResolvers<void>() : undefined; }, is),
    /** It is lost, and another one follows, on which the PC has heard that a picture was seen. */
    async cuts() {
      const before = await now.evaluateHandle((trouble) => { trouble.line!.close(); return trouble.line; });
      await page.waitForFunction(([trouble, before]) => trouble.line !== before, [now, before] as const);
    },
  };
}

/** `ovis sdk follow` of a page, as an agent waits for it: what it says once it ends, and whether it has. */
function follows(origin: string, panel: string): { ended(): boolean; says: Promise<string> } {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../apps/cli/main.ts"), "sdk", "follow", panel], { env: { ...process.env, OVIS_URL: origin }, stdout: "pipe", stderr: "inherit" });
  return { ended: () => run.exitCode !== null, says: new Response(run.stdout).text() };
}

const report = await withBrowser(undefined, (browser) => withLiveStack("panel", async (hub) => {
  const context = await appContext(browser, { ...SCREEN, permissions: ["clipboard-read", "clipboard-write"] }), page = await context.newPage(), faults: string[] = [];
  page.on("pageerror", (error) => faults.push(String(error)));
  // from the first listener on its browser leaves the picking of a file to this script, some time after: a key pressed at once was too early
  page.on("filechooser", () => undefined);
  const paneOf = async (label: string): Promise<string> => (await hub.post<{ pane_id: string }>("/api/workspace/create", { cwd: hub.home, label, agent: null })).pane_id;
  const pane = await paneOf("apply"), other = await paneOf("other"), screenOf = (pane: string): string => `${hub.origin}/pane/${encodeURIComponent(pane)}/web/-`;
  const sdk = createOvisClient({ url: hub.origin });
  let driver!: Awaited<ReturnType<typeof sdk.browser.control>>["driver"], id = "", asked = 0;
  /**
   * What the last picture is of that they have before them: the `document` that the PC had named as it sent that. And `there`: what a
   * picture is of that shows the page which the PC has by now, once there is one; null without a page.
   */
  let seen: string | undefined, there: string | null | undefined;
  page.on("websocket", (socket) => {
    if (!socket.url().includes("/browser?")) return;
    let named: string | undefined;
    there = null;
    const pictures: (string | undefined)[] = [], read = <Word>(payload: string | Buffer): Word => JSON.parse(String(payload)) as Word;
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return void pictures.push(named);
      const word = read<BrowserWord>(payload);
      if (word.type !== "page") return;
      named = word.page?.document;
      there = word.page && (word.page.pictured === undefined ? named : undefined);
    });
    socket.on("framesent", ({ payload }) => { const word = read<BrowserInput>(payload); if (word.type === "seen") seen = pictures[word.frames - 1]; });
  });
  /** By that another page comes, and they see it: what somebody presses on the picture of the one before does nothing. */
  const comes = async (by: () => Promise<unknown>): Promise<void> => {
    const sees = async (): Promise<boolean> => !!seen && seen === there && await sharp(page);
    // the one that is there may have come only now: its picture is not the next one's
    if (there !== null) await until("a picture of the page", sees);
    const before = seen;
    await by();
    await until("a picture of the next page", async () => seen !== before && await sees());
  };

  await check("the page an agent works in shows beside its pane, as sharp as the screen, with who has it", async () => {
    // a program in the pane says of itself that it is an agent, and at work until a key ends its turn
    await Bun.write(join(hub.home, "agent.js"), String.raw`const say = (state) => process.stdout.write("\x1b]7501;state=" + state + ":app=claude-code\x1b\\"); say("working"); process.stdin.once("data", () => { say("idle"); console.log("its turn is over"); }); setInterval(() => {}, 1000);`);
    await sdk.terminals.get(pane).send(`'${process.execPath}' agent.js`, { key: "enter" });
    await until("the agent is there", async () => (await sdk.terminals.list()).some(({ pane_id, agent }) => pane_id === pane && agent === "claude"));
    const opened = await sdk.browser.open(pane, at("/"));
    ({ id } = opened.panel);
    ({ driver } = await sdk.browser.control(id, pane));
    await page.goto(screenOf(pane));
    await picture(page).waitFor();
    await page.getByText("Claude Code가 쓰는 중").waitFor();
    await until("a picture of its size", () => sharp(page));
    await driver.click("#go");
    await until("the agent's press", () => last("click")?.id === "go");
    const size = await picture(page).evaluate(({ parentElement }) => [parentElement!.clientWidth, parentElement!.clientHeight]);
    assert.deepEqual(last("click")!.room, [...size, 1.5]);
    await saveEvidence(page, evidence, "live-agent.png");
    return `${size.join("x")}, 1.5 dots each`;
  });
  await check("the person takes it over, and what they compose in Korean shows in the page as it is written", async () => {
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await assert.rejects(driver.read());
    await page.mouse.click(...await on(page, 100, 60));
    await until("the press", () => last("click")?.id === "name");
    const { at: [x, y] = [0, 0], trusted } = last("click")!;
    // a browser tells whole pixels of the mouse, and the box may begin between two
    assert.ok(trusted && Math.abs(x - 100) <= 1 && Math.abs(y - 60) <= 1, `pressed at ${x}, ${y}`);
    const method = await context.newCDPSession(page), shown = [(await name(page)).dark];
    assert.deepEqual(shown, [0]);
    const compose = async (...parts: string[]): Promise<void> => {
      for (const text of parts) {
        // the key itself: with an input method a browser has only this number of it
        await method.send("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: 229, key: "Process" });
        await method.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await until(`${text} is being written, and shows so`, async () => { const { dark, open } = await name(page); return last("compositionupdate")?.text === text && open > 100 && dark !== shown.at(-1); });
        shown.push((await name(page)).dark);
      }
    };
    await compose("ㅎ", "하", "한");
    await saveEvidence(page, evidence, "live-composing.png");
    assert.equal(last("value")?.text, "한");
    await method.send("Input.insertText", { text: "한" });
    await compose("ㄱ", "그", "글");
    await method.send("Input.insertText", { text: "글" });
    await until("both are there, and show", async () => last("compositionend")?.text === "글" && last("value")?.text === "한글" && (await name(page)).open === 0);
    await saveEvidence(page, evidence, "live-person.png");
    assert.deepEqual(told("compositionend").map(({ text }) => text), ["한", "글"]);
    return `dark dots in the field, from one step to the next: ${shown.join(", ")}`;
  });
  await check("what is marked there goes to their clipboard, and what they have there is pasted with a key", async () => {
    await page.mouse.dblclick(...await on(page, 30, 240));
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    await page.keyboard.press("Control+c");
    await until("it is copied", async () => (await page.evaluate(() => navigator.clipboard.readText())).trim() === "one");
    await page.mouse.click(...await on(page, 100, 150));
    await page.keyboard.press("Control+v");
    await until("it is pasted", () => last("value")?.id === "note" && last("value")?.text?.trim() === "one");
    await page.keyboard.press("Control+a");
    await page.evaluate(() => navigator.clipboard.writeText("첫 줄\n둘째 줄"));
    await page.keyboard.press("Control+v");
    await until("two lines are", () => last("value")?.text === "첫 줄\n둘째 줄");
    // cut: read there before it is gone
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+x");
    await until("it is cut", async () => last("value")?.text === "" && await page.evaluate(() => navigator.clipboard.readText()) === "첫 줄\n둘째 줄");
  });
  /** They have the mouse there, and see by its shape that the page has it there too. */
  const points = async (x: number, y: number, is: "pointer" | "text" | "default"): Promise<void> => {
    await page.mouse.move(...await on(page, x, y));
    await until(is, async () => await picture(page).evaluate((canvas) => getComputedStyle(canvas).cursor) === is);
  };
  await check("the mouse has the shape of what is under it", async () => {
    await points(30, 280, "pointer");
    await points(100, 60, "text");
    await points(500, 500, "default");
  });
  const echo: number[] = [];
  await check("a key shows in the picture at once", async () => {
    await page.mouse.click(...await on(page, 100, 60));
    // when the corner of the page is drawn in the other colour, by the clock of the client
    await page.evaluate(() => {
      const draw = Reflect.get(CanvasRenderingContext2D.prototype, "drawImage") as (this: CanvasRenderingContext2D, ...given: unknown[]) => void, echoes = { corner: "", turned: [] as number[], pressed: [] as number[] };
      CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...given: unknown[]) {
        draw.apply(this, given);
        const corner = this.getImageData(6, 6, 1, 1).data[0]! > 127 ? "1" : "0";
        if (corner !== echoes.corner) echoes.turned.push(performance.now());
        echoes.corner = corner;
      } as never;
      addEventListener("keydown", ({ timeStamp }) => echoes.pressed.push(timeStamp), true);
      Object.assign(globalThis, { echoes });
    });
    const echoes = (): Promise<{ corner: string; turned: number[]; pressed: number[] }> => page.evaluate("echoes");
    // the first one tells which colour it is by now
    heard = [];
    await page.keyboard.press("End");
    await until("the first key shows", async () => (await echoes()).corner === last("corner")?.text);
    const from = await echoes();
    for (let n = 0; n < KEYS; n++) {
      await Bun.sleep(120 + n * 37 % 90);
      await page.keyboard.press("a");
    }
    await until("the last key shows", async () => (await echoes()).turned.length === from.turned.length + KEYS);
    const { turned, pressed } = await echoes();
    for (let n = 0; n < KEYS; n++) echo.push(turned[from.turned.length + n]! - pressed[from.pressed.length + n]!);
  });
  await check("given back, the agent goes on in it with what they wrote", async () => {
    await button(page, "돌려주기").click();
    await page.getByText("Claude Code가 쓰는 중").waitFor();
    assert.ok((await driver.read()).elements.some(({ selector }) => selector === "#name"));
    await driver.press("Escape");
  });
  await check("an agent adds to a draft that a form has, or replaces it with one change, whatever kind of field has it", async () => {
    await comes(() => driver.navigate(at("/draft")));
    const drafts = async (id: string, change: () => Promise<unknown>, whole: string): Promise<(string | undefined)[]> => {
      const before = told("draft").length, all = () => told("draft").slice(before).filter((one) => one.id === id).map(({ text }) => text);
      await change();
      await until(`${id} has "${whole}": ${JSON.stringify(all())}`, () => all().at(-1) === whole);
      return all();
    };
    // without it, as before
    assert.deepEqual(await drafts("line", () => driver.type(" more", { selector: "#line" }), "old line more"), ["old line more"]);
    assert.deepEqual(await drafts("area", () => driver.type(" more", { selector: "#area", clear: false }), "old one\nold two more"), ["old one\nold two more"]);
    for (const id of ["line", "area", "held", "rich", "keys", "empty", "mail", "secret", "spaces", "writes"]) assert.deepEqual([id, await drafts(id, () => driver.type("new", { selector: `#${id}`, clear: true }), "new")], [id, ["new"]]);
    // by its ref, and longer than what goes there at once
    const { elements } = await driver.read(), ref = elements.find(({ selector }) => selector === "#held")!.ref!, long = "a longer draft, ".repeat(5);
    assert.deepEqual(await drafts("held", () => driver.type(long, { ref, clear: true }), long), [long]);
    // in the one that has the keyboard
    assert.deepEqual(await drafts("held", () => driver.type("last", { clear: true }), "last"), ["last"]);
    // by a ref of the accessibility tree, which is another one than that of the read before
    const tree = await driver.read({ accessibility: true }), [node] = /@e\d+(?= textbox "Shadowed")/.exec(tree.snapshot!)!;
    assert.deepEqual(await drafts("shadowed", () => driver.type("new", { ref: node, clear: true }), "new"), ["new"]);
    assert.deepEqual(await drafts("many", () => driver.type("345", { selector: "#many", clear: true }), "345"), ["345"]);
    // one that shows something which is no number yet
    await drafts("many", () => driver.press("e"), "");
    assert.deepEqual(await drafts("many", () => driver.type("6", { selector: "#many", clear: true }), "6"), ["6"]);
    // a part of an editor, and the part beside it stays
    assert.deepEqual((await drafts("editor", () => driver.type("new", { selector: "#one", clear: true }), "new\n\nold two")), ["new\n\nold two"]);
    // an editor in another one goes alone: Chrome says of the outer one that it has changed
    assert.deepEqual(await drafts("outer", () => driver.type("new", { selector: "#inner", clear: true }), "old outer\n\nnew"), ["old outer\n\nnew"]);
    // what cannot be replaced stays as it is, and nothing is sent
    const before = told("draft").length;
    for (const [selector, why] of [["#outer", /has other editors or fields/], ["#holds", /has other editors or fields/], ["#short", /only the beginning/], ["#deaf", /did not take the text/], ["#back", /did not take the text/], ["#stern", /did not take the text/], [".first", /does not have the keyboard/], ["#list", /no text field/], ["#day", /no text field/], ["#fixed", /only be read/], ["#leads", /does not have the keyboard/]] as const) {
      assert.match(await driver.type("new", { selector, clear: true, submit: true }).then(() => `${selector} was typed into`, String), why);
    }
    // whatever those had said would have come before this: one told of what it took back, and so did the form around it. None was sent
    assert.deepEqual(await drafts("other", () => driver.type("!", { selector: "#other" }), "old other!"), ["old other!"]);
    assert.deepEqual(told("draft").slice(before).map(({ id }) => id), ["short", "cuts", "back", "returns", "other"]);
    // what these do as they are drawn next may come a moment too late: they have the new text alone then, or nothing was typed
    for (const [id, why] of [["moves", /did not let all|did not take the text/], ["shuts", /only be read|did not take the text/]] as const) {
      const typed = await driver.type("new", { selector: `#${id}`, clear: true }).then(() => "typed", String), has = (): string | undefined => told("draft").filter((one) => one.id === id).at(-1)?.text;
      if (typed === "typed") await until(`${id} has the new text alone`, () => has() === "new");
      else { assert.match(typed, why); assert.equal(has(), undefined); }
    }
    // the next page counts what it tells from the start
    heard = [];
    await comes(() => driver.navigate(at("/")));
  });
  await check("a page that the agent hands over waits for the person who is at another pane, also once its turn is over", async () => {
    const terminal = sdk.terminals.get(pane), group = page.locator(".agents h3", { hasText: /^응답 필요\s*1$/ }), note = page.getByRole("region", { name: "다른 패널의 소식" }), done = page.locator(".agents h3", { hasText: /^완료/ });
    await page.goto(`${hub.origin}/pane/${encodeURIComponent(other)}`);
    await page.locator(".agents h3", { hasText: /^작업 중\s*1$/ }).waitFor();
    const from = performance.now();
    await driver.handOver("확인하고 지원하기를 눌러 주세요");
    await note.getByText("“확인하고 지원하기를 눌러 주세요”").waitFor();
    asked = performance.now() - from;
    await group.waitFor();
    await saveEvidence(page, evidence, "live-asked.png");
    await terminal.keys(["enter"]);
    await until("its turn is over", async () => /^its turn is over/m.test((await terminal.read()).text));
    // the news of that has come once something later has
    await paneOf("later");
    await page.getByRole("link", { name: "later" }).first().waitFor();
    assert.equal(await group.count(), 1);
    assert.equal(await done.count(), 0);
  });
  await check("the person does what it asks for there and says so, and only then it hears of the page again", async () => {
    const waits = follows(hub.origin, id), { seq } = await sdk.browser.controlState(id), hears = sdk.browser.controlState(id, { after: seq });
    let heardOf = false;
    void hears.then(() => { heardOf = true; });
    const note = page.getByRole("region", { name: "다른 패널의 소식" });
    // a press on what came only now is not taken for one that was meant, and the note says so for as long
    await until("the note takes a press", async () => await note.locator("a[aria-disabled]").count() === 0);
    await note.getByRole("link", { name: "보기" }).click();
    await page.getByText("그동안 Claude Code는 이 화면을 보지 못해요").waitFor();
    await until("a picture of its size", () => sharp(page));
    await saveEvidence(page, evidence, "live-your-turn.png");
    await page.mouse.click(...await on(page, 100, 150));
    await page.keyboard.type("done by hand", { delay: 30 });
    await until("the words are there", () => last("value")?.text === "done by hand");
    await page.mouse.click(...await on(page, 100, 330));
    await until("the last press", () => last("click")?.id === "go");
    await assert.rejects(driver.read());
    assert.deepEqual([heardOf, waits.ended()], [false, false]);
    await button(page, "다 했어요").click();
    const from = performance.now(), { control } = await hears, after = Math.round(performance.now() - from);
    assert.equal(control?.holder, "agent");
    const says = await waits.says;
    assert.match(says, /is yours again/);
    await until("nothing waits there any more", async () => await page.locator(".agents h3", { hasText: /^응답 필요/ }).count() === 0);
    await driver.press("Escape");
    return `asked for ${Math.round(asked)} ms after the call; heard ${after} ms after the press: ${says.trim().split("\n")[0]}`;
  });
  const sites = signInSites(), windows = (): Promise<number> => button(page, "창 닫기").count();
  await check("the agent hands over a sign-in with another site, the person signs in in its window, and the agent goes on as who they are", async () => {
    await driver.navigate(sites.shop);
    const led = await driver.click("#leads");
    assert.ok(led.kind === "done" && led.window, "a window came with the press");
    await until("the page of the window", async () => { const { url, window } = await driver.read(); return window === true && url.startsWith(sites.accounts); });
    await driver.handOver("Example 계정으로 로그인해 주세요");
    await page.goto(screenOf(pane));
    await page.getByText("“Example 계정으로 로그인해 주세요”").waitFor();
    await page.getByRole("heading", { name: "Example accounts" }).waitFor();
    assert.ok((await page.getByRole("textbox", { name: "주소", exact: true }).inputValue()).startsWith(sites.accounts.slice("http://".length)), "the window's own address");
    await until("a picture of its size", () => sharp(page));
    await saveEvidence(page, evidence, "live-window.png");
    await page.mouse.click(...await on(page, 100, 130));
    await page.keyboard.type("Kim");
    await page.keyboard.press("Tab");
    await page.keyboard.type("hunter2");
    await page.keyboard.press("Enter");
    // it leads back to the shop, which is told, and is gone by itself
    await page.getByRole("heading", { name: "Shop" }).waitFor();
    await until("the shop knows who they are", () => sites.signed.length === 1);
    assert.deepEqual(sites.signed[0], { name: "Kim", told: sites.shop });
    await until("its window is gone", async () => await windows() === 0);
    await until("a picture of the page", () => sharp(page));
    await saveEvidence(page, evidence, "live-signed-in.png");
    await button(page, "다 했어요").click();
    await button(page, "넘겨받기").waitFor();
    const { text, window } = await driver.read();
    assert.match(text, /Kim is signed in/);
    assert.equal(window, undefined);
    // the accounts know them by now: the next window asks nothing, and tells the shop itself, from its own origin
    await driver.click("#tells");
    await until("signed in once more", () => sites.signed.length === 2);
    assert.deepEqual(sites.signed[1], { name: "Kim", told: sites.accounts });
    await until("no window is left", async () => (await driver.state()).control?.window === false);
  });
  await check("a window that the person closes leads back to the page, which hears of it as in any browser", async () => {
    sites.forget();
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await until("a picture of its size", () => sharp(page));
    await page.mouse.click(...await on(page, 100, 130));
    await page.getByRole("heading", { name: "Example accounts" }).waitFor();
    await button(page, "창 닫기").click();
    await page.getByRole("heading", { name: "Shop, and its window is closed" }).waitFor();
    assert.equal(await windows(), 0);
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
  });
  const names = (path: string): (string | undefined)[] => told("value").filter((one) => one.page === path).map(({ text }) => text);
  /** They see that page, by its picture and not by what the PC has said of it. */
  const sees = (path: string): Promise<void> => until(`the picture of ${path}`, async () => (await page.getByRole("textbox", { name: "주소", exact: true }).inputValue()).endsWith(path) && await sharp(page));
  /** They write in a page, which opens a window as they do. */
  const writes = async () => {
    const method = await context.newCDPSession(page), composes = (text: string) => method.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await comes(() => driver.navigate(at("/opens")));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await sees("/opens");
    heard = [];
    await page.mouse.click(...await on(page, 100, 60));
    await until("the press", () => last("click")?.id === "name");
    return { composes, ends: (text: string) => method.send("Input.insertText", { text }) };
  };
  const line = await troubles(page);
  await check("a word that they are writing as a window comes ends whole in the page, though they see the window by then and the connection was lost, and the next one is the window's", async () => {
    const { composes, ends } = await writes();
    for (const text of ["ㅎ", "하"]) await composes(text);
    await sees("/window");
    await line.cuts();
    await composes("한");
    await ends("한");
    await until("it is whole", () => told("compositionend").length === 1);
    assert.deepEqual([names("/opens"), names("/window")], [["ㅎ", "하", "한", "한"], []]);
    await page.mouse.click(...await on(page, 100, 60));
    await until("the press there", () => last("click")?.page === "/window");
    await composes("글");
    await ends("글");
    await until("the next one is there", () => names("/window").at(-1) === "글" && told("compositionend").length === 2);
    assert.equal(names("/opens").length, 4);
    await button(page, "창 닫기").click();
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
  });
  await check("a password that they paste over the picture of a window goes nowhere once that has closed, though the PC heard of nothing that they saw", async () => {
    const word = await writes(), pastes = async (text: string): Promise<void> => { await page.evaluate((text) => navigator.clipboard.writeText(text), text); await page.keyboard.press("Control+v"); };
    await line.unheard(true);
    for (const text of ["ㅎ", "하"]) await word.composes(text);
    await sees("/window");
    await word.ends("하");
    await until("the word is whole", () => told("compositionend").length === 1);
    // it closes while there is no connection, and once there is one, there is no picture yet of what is behind it
    await line.away(true);
    ends.resolve();
    await until("the window has closed", () => told("closed").length === 1);
    await line.unheard(false);
    await line.held(true);
    await line.away(false);
    await until("they are told", async () => await windows() === 0);
    await pastes("hunter2");
    await line.held(false);
    await sees("/opens");
    await pastes("mine");
    await until("what they paste now is there", () => names("/opens").at(-1)?.endsWith("mine") === true);
    assert.deepEqual([names("/opens"), names("/window")], [["ㅎ", "하", "하", "하mine"], []]);
    ends = Promise.withResolvers();
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
  });
  await check("a press on the picture of a page does nothing in the one that has come in its place, and what they type goes on there", async () => {
    const press = async (): Promise<void> => page.mouse.click(...await on(page, 100, 330)), pressed = (): string[] => told("click").map((one) => `${one.id} ${one.page}`);
    await comes(() => driver.navigate(at("/before")));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await sees("/before");
    heard = [];
    await press();
    await until("the press", () => pressed().length === 1);
    // the next page is there at once, and its picture a while later
    await line.held(true);
    goes.resolve();
    await until("the next page", () => last("here")?.page === "/after");
    await press();
    await page.keyboard.press("a");
    await until("the key", () => last("corner")?.page === "/after");
    assert.deepEqual(told("mousedown").map((one) => one.page), ["/before"]);
    await line.held(false);
    // that key has turned its corner white
    await until("its picture", () => picture(page).evaluate((canvas) => (canvas as HTMLCanvasElement).getContext("2d")!.getImageData(6, 6, 1, 1).data[0]! > 127));
    await press();
    await until("the press there", () => pressed().length === 2);
    assert.deepEqual(pressed(), ["go /before", "go /after"]);
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
  });
  const form = formSite(), asks = page.getByRole("alertdialog"), said = async (): Promise<string> => /^(?:Nothing yet|Paid|Not paid|For .*)$/m.exec((await driver.read()).text)?.[0] ?? "";
  await check("what a form asks is told to its agent with the press, shows as the page's words, and is answered by the person who takes it over", async () => {
    await comes(() => driver.navigate(form.url));
    const pressed = await driver.click("#pays");
    assert.ok(pressed.kind === "done" && pressed.dialog?.kind === "confirm" && pressed.dialog.says.startsWith("30,000원을 결제할까요?"), JSON.stringify(pressed));
    await assert.rejects(driver.read(), { code: "browser_dialog_open" });
    await asks.getByText(`${new URL(form.url).host}의 메시지`).waitFor();
    assert.equal(await asks.getByRole("button").count(), 0);
    await button(page, "넘겨받기").click();
    await button(page, "확인").waitFor();
    await until("a picture of its size", () => sharp(page));
    await saveEvidence(page, evidence, "live-confirm.png");
    await page.keyboard.press("Enter");
    await asks.waitFor({ state: "detached" });
    // the keyboard is the page's again, and a prompt takes it with the press
    await page.mouse.click(...await on(page, 100, 180));
    await page.getByRole("textbox", { name: "답" }).waitFor();
    await page.keyboard.type("Lee");
    await saveEvidence(page, evidence, "live-prompt.png");
    await page.keyboard.press("Enter");
    await asks.waitFor({ state: "detached" });
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    assert.equal(await said(), "For Lee");
    const again = await driver.click("#pays");
    assert.ok(again.kind === "done" && again.dialog);
    await driver.answerDialog(again.dialog.id, false);
    assert.equal(await said(), "Not paid");
  });
  await check("a form with something written in it asks whether it may be left, and one that asks without end is left by its address", async () => {
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await page.mouse.click(...await on(page, 100, 280));
    await page.keyboard.type("ring twice");
    const address = page.getByRole("textbox", { name: "주소", exact: true }), goes = async (url: string): Promise<void> => { await address.fill(url); await page.keyboard.press("Enter"); };
    await goes(at("/second"));
    await asks.getByText("이 페이지에서 나갈까요?").waitFor();
    await saveEvidence(page, evidence, "live-leave.png");
    await button(page, "머무르기").click();
    await asks.waitFor({ state: "detached" });
    await until("it stays", async () => await address.inputValue() === form.url.replace(/^http:\/\/|\/$/g, ""));
    const before = form.loads;
    await comes(async () => {
      await goes(form.url);
      await button(page, "나가기").click();
      await asks.waitFor({ state: "detached" });
    });
    // Chrome closes an alert by itself that opens before the page is there whole
    await until("it is empty again", () => form.loads > before);
    await page.mouse.click(...await on(page, 100, 230));
    for (const n of [1, 2, 3]) {
      await asks.getByText(`Hello ${n}`, { exact: true }).waitFor();
      await button(page, "확인").click();
    }
    // another site: one of the same runs beside this one, and would wait for it
    await goes(`http://localhost:${site.port}/second`);
    await page.getByRole("heading", { name: "Second" }).waitFor();
    assert.equal(await asks.count(), 0);
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
  });
  await check("what a list, a date and a colour open stands over their place in the page, and it gets what the person chooses there, by keys and by the mouse", async () => {
    await comes(() => driver.navigate(form.url));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await until("a picture of its size", () => sharp(page));
    const list = page.getByRole("listbox", { name: "고르기" }), option = (name: string): Locator => list.getByRole("option", { name, exact: true }), field = page.locator("input[aria-label=고르기]"), before = form.said.length;
    const says = async (...all: string[]): Promise<void> => { await until(all.join(), () => form.said.length >= before + all.length).catch(() => undefined); assert.deepEqual(form.said.slice(before), all); };
    const from = performance.now();
    await page.mouse.click(...await on(page, 100, 330));
    await list.waitFor();
    const took = Math.round(performance.now() - from), under = async (bottom: number): Promise<void> => {
      const [left, top] = await on(page, 20, bottom), [right] = await on(page, 340, bottom), { x, y, width } = (await list.boundingBox())!;
      assert.ok([x - left, y - top, width - (right - left)].every((off) => Math.abs(off) < 2), `right under its field, and as wide: ${JSON.stringify([x, y, width, left, top, right])}`);
    };
    await under(350);
    assert.deepEqual(await list.getByRole("option").allTextContents(), ["받을 곳", "서울", "인천", "수원", "대전", "부산", "제주"]);
    for (const key of ["ArrowDown", "ArrowDown"]) await page.keyboard.press(key);
    await saveEvidence(page, evidence, "live-list.png");
    await page.keyboard.press("Enter");
    await says("where 인천");
    await list.waitFor({ state: "detached" });
    // the keyboard is the page's again, whose field has it still
    await page.keyboard.press("Space");
    await option("인천").and(page.locator("[aria-selected=true]")).waitFor();
    // one that cannot be had stays where it is
    await option("제주").click({ force: true });
    await option("부산").click();
    await says("where 인천", "where 부산");
    await page.mouse.click(...await on(page, 100, 330));
    await list.waitFor();
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "detached" });
    // its sign alone opens the calendar of a date, as in any browser
    await page.mouse.click(...await on(page, 320, 380));
    await field.waitFor();
    assert.deepEqual(await field.evaluate((one) => { const { type, value, min } = one as unknown as Record<"type" | "value" | "min", string>; return [type, value, min]; }), ["date", "2026-12-27", "2026-12-01"]);
    // by the days of the open calendar, which has the keyboard: it takes nothing over that is written into the field meanwhile, and closes as a picture is taken
    for (let day = 27; day < 31; day++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await says("where 인천", "where 부산", "day 2026-12-31");
    await saveEvidence(page, evidence, "live-date.png");
    await page.keyboard.press("Enter");
    await field.waitFor({ state: "detached" });
    await page.mouse.click(...await on(page, 100, 430));
    await field.fill("#2f6f4e");
    // the first one closes the palette of this browser
    await until("the field is closed", async () => { await page.keyboard.press("Escape"); return await field.count() === 0; });
    // the page hears the next key, and no palette that is open still where nobody sees it
    await page.keyboard.press("F2");
    await says("where 인천", "where 부산", "day 2026-12-31", "tint #2f6f4e", "F2");
    await page.keyboard.press("Space");
    await field.waitFor();
    await page.mouse.click(...await on(page, 50, 36));
    await field.waitFor({ state: "detached" });
    // they are not as quick as this script: some milliseconds after a press beside it, Chrome now and then gives one in a frame of another site to the page around that
    await points(50, 36, "text");
    await points(100, 480, "default");
    await page.mouse.down();
    await page.mouse.up();
    await list.waitFor();
    await under(500);
    await option("오후").click();
    await says("where 인천", "where 부산", "day 2026-12-31", "tint #2f6f4e", "F2", "beside 오후");
    await until("it shows them", () => sharp(page));
    await saveEvidence(page, evidence, "live-chosen.png");
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
    return `the list was there ${took} ms after the press`;
  });
  await check("a list of which they can choose several is in the picture as Chrome draws it, whether it opens or stands open, and they use it there: none of ours comes over it", async () => {
    await comes(() => driver.navigate(form.url));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await until("a picture of its size", () => sharp(page));
    const before = form.said.length, all: string[] = [], says = async (what: string): Promise<void> => {
      all.push(what);
      await until(what, () => form.said.length >= before + all.length).catch(() => undefined);
      assert.deepEqual([form.said.slice(before), await page.getByRole("listbox", { name: "고르기" }).count()], [all, 0]);
    };
    /** a press on that row of the list whose first one begins there */
    const row = async (top: number, nth: number): Promise<void> => page.mouse.click(...await on(page, 420, top + (nth + 0.5) * 24)), DAYS = 21, EXTRAS = 151;
    await row(DAYS, 0);
    await says("days 월요일");
    await page.keyboard.down("Control");
    await row(DAYS, 2);
    await says("days 월요일 수요일");
    await row(DAYS, 0);
    await page.keyboard.up("Control");
    await says("days 수요일");
    // this one opens with what is chosen by now, and stays until it is closed
    await page.mouse.click(...await on(page, 420, 130));
    await row(EXTRAS, 1);
    await says("extras 포장 카드 리본");
    await saveEvidence(page, evidence, "live-several.png");
    await row(EXTRAS, 0);
    await says("extras 카드 리본");
    // by keys as well, from there on; one that cannot be had stays as it is
    for (const key of ["ArrowDown", "ArrowDown", "Space"]) await page.keyboard.press(key);
    await says("extras 카드");
    await row(EXTRAS, 3);
    await page.keyboard.press("Escape");
    await row(DAYS, 1);
    await says("days 화요일");
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
  });
  const lent = (): string[] => { const folder = join(hub.stateDir, "next-page-files"); return existsSync(folder) ? readdirSync(folder).flatMap((server) => readdirSync(join(folder, server))) : []; };
  await check("a file that a form wants is picked by the person whom its agent asks for that, on their device or of the PC, and the page reads it", async () => {
    const card = (site: string): Locator => page.getByRole("dialog", { name: new URL(site).host }), wants = card(form.url), before = form.said.length, row = (card: Locator): Locator => card.getByRole("option", { name: /이력서\.pdf/ });
    const says = async (...all: string[]): Promise<void> => { await until(all.join(), () => form.said.length >= before + all.length).catch(() => undefined); assert.deepEqual(form.said.slice(before), all); };
    await Bun.write(join(hub.home, "서류", "이력서.pdf"), "on the PC");
    await comes(() => driver.navigate(form.url));
    const pressed = await driver.click("#cv");
    assert.ok(pressed.kind === "done" && pressed.file?.takes === ".pdf" && pressed.file.many, JSON.stringify(pressed));
    await driver.handOver("이력서를 골라 주세요");
    await button(page, "이 기기에서…").waitFor();
    await until("a picture of its size", () => sharp(page));
    await saveEvidence(page, evidence, "live-file.png");
    // the keyboard is there, as it was in the page
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.keyboard.press("Enter")]);
    assert.equal(chooser.isMultiple(), true);
    await chooser.setFiles(["이력서 (최종).pdf", "표.pdf"].map((name) => ({ name, mimeType: "application/pdf", buffer: Buffer.from("on my laptop") })));
    await says("cv 이력서 (최종).pdf says on my laptop, 표.pdf says on my laptop");
    await wants.waitFor({ state: "detached" });
    assert.equal(lent().length, 2);
    const given = ["cv 이력서 (최종).pdf says on my laptop, 표.pdf says on my laptop", "cv 이력서.pdf says on the PC", "no cv", "beside 이력서.pdf says on the PC"];
    await page.mouse.click(...await on(page, 60, 580));
    await wants.getByRole("combobox").fill("이력서");
    await row(wants).waitFor();
    await saveEvidence(page, evidence, "live-file-pc.png");
    await page.keyboard.press("Enter");
    await says(...given.slice(0, 2));
    await wants.waitFor({ state: "detached" });
    await page.mouse.click(...await on(page, 60, 580));
    await wants.waitFor();
    await page.keyboard.press("Escape");
    await says(...given.slice(0, 3));
    // the page hears of it before they do: a press meanwhile is one beside the card
    await wants.waitFor({ state: "detached" });
    // in a frame of another site, whose name it has
    const framed = card(form.url.replace("127.0.0.1", "localhost"));
    await page.mouse.click(...await on(page, 60, 530));
    await framed.getByRole("combobox").fill("이력서");
    await row(framed).click();
    await says(...given);
    await framed.waitFor({ state: "detached" });
    await button(page, "다 했어요").click();
    await button(page, "넘겨받기").waitFor();
    assert.match((await driver.read({ selector: "#says" })).text, /beside 이력서\.pdf/);
    await comes(() => driver.navigate(at("/")));
    await until("nothing waits there any more", async () => await page.locator(".agents h3", { hasText: /^응답 필요/ }).count() === 0);
  });
  await check("an agent gives a form the files that it asks for, in a frame of another site too, and none that Ovis keeps to itself", async () => {
    const before = form.said.length, says = async (...all: string[]): Promise<void> => { await until(all.join(), () => form.said.length >= before + all.length).catch(() => undefined); assert.deepEqual(form.said.slice(before), all); };
    const cv = join(hub.home, "서류", "이력서.pdf"), secret = join(hub.home, "서류", ".env");
    await Bun.write(cv, "on the PC");
    await Bun.write(secret, "KEY=1");
    await comes(() => driver.navigate(form.url));
    const asks = async (): Promise<string> => { const pressed = await driver.click("#cv"); assert.ok(pressed.kind === "done" && pressed.file, JSON.stringify(pressed)); return pressed.file.id; };
    const id = await asks();
    await assert.rejects(driver.giveFiles(id, [secret]), /gives no page keys/);
    const given = await driver.giveFiles(id, [cv]);
    assert.ok(given.kind === "done" && !given.file, JSON.stringify(given));
    await says("cv 이력서.pdf says on the PC");
    await assert.rejects(driver.giveFiles(id, [cv]), /asks for that file any more/);
    await driver.screenshot();
    const framed = await driver.click({ x: 60, y: 530 });
    assert.ok(framed.kind === "done" && framed.file, JSON.stringify(framed));
    assert.match(framed.file.from, /^localhost/);
    await driver.giveFiles(framed.file.id, [cv]);
    await says("cv 이력서.pdf says on the PC", "beside 이력서.pdf says on the PC");
    await comes(() => driver.navigate(at("/")));
  });
  await check("a file on its way gets to the field that they chose it for, though a window comes in front meanwhile and asks something", async () => {
    const card = page.getByRole("dialog", { name: new URL(form.url).host }), before = form.said.length, held = Promise.withResolvers<void>(), pieces = "**/browser/pieces?*";
    await comes(() => driver.navigate(`${form.url}#hurries`));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await until("a picture of its size", () => sharp(page));
    await page.route(pieces, async (route) => { await held.promise; await route.continue(); });
    await page.mouse.click(...await on(page, 60, 580));
    await card.locator("input[type=file]").setInputFiles({ name: "이력서.pdf", mimeType: "application/pdf", buffer: Buffer.from("on my laptop") });
    await card.getByText("올리는 중").waitFor();
    // one thing at a time: the question first
    await asks.getByText("약관에 동의할까요?").waitFor();
    assert.deepEqual([await windows(), await card.count()], [1, 0]);
    const given = page.waitForRequest((request) => request.url().includes("/browser/pieces?") && request.url().includes("at="));
    held.resolve();
    await (await (await given).response())!.finished();
    await button(page, "확인").click();
    await until("the page has read it", () => form.said.length > before);
    assert.deepEqual(form.said.slice(before), ["cv 이력서.pdf says on my laptop"]);
    await card.waitFor({ state: "detached" });
    await page.unroute(pieces);
    await page.getByRole("heading", { name: "Terms" }).waitFor();
    await button(page, "창 닫기").click();
    await page.getByRole("heading", { name: "Order" }).waitFor();
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
  });
  await check("a file that the page saves lands in the PC's folder for downloads, under its own name and beside those that are there, and the person is told so in one line", async () => {
    const folder = join(hub.home, "Downloads"), address = page.getByRole("textbox", { name: "주소", exact: true }), read = page.locator(".box").getByRole("button", { name: "닫기", exact: true }).last();
    const saved = async (name: string): Promise<void> => {
      await page.getByText(new RegExp(`^${RegExp.escape(name)} 파일을 .+의 ~/Downloads에 저장했어요$`)).waitFor();
      assert.equal(await Bun.file(join(folder, name)).text(), "30,000원");
    };
    await comes(() => driver.navigate(form.url));
    // the agent hears where to look, and the person what came of it
    await assert.rejects(driver.navigate(`${form.url}receipt`), { code: "browser_leads_to_file" });
    await saved("영수증 12_27.pdf");
    assert.ok((await driver.read()).url.startsWith(form.url));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await until("a picture of its size", () => sharp(page));
    // the window that this opens is gone again by itself
    await page.mouse.click(...await on(page, 60, 625));
    await saved("영수증 12_27 (1).pdf");
    await saveEvidence(page, evidence, "live-saved.png");
    await until("its window is gone", async () => await windows() === 0);
    await read.click();
    await page.getByText(/저장했어요$/).waitFor({ state: "detached" });
    await address.fill(`${form.url}receipt`);
    await page.keyboard.press("Enter");
    await saved("영수증 12_27 (2).pdf");
    await until("the page is where it was", async () => await address.inputValue() === form.url.replace(/^http:\/\/|\/$/g, ""));
    assert.deepEqual(readdirSync(folder).sort(), ["영수증 12_27 (1).pdf", "영수증 12_27 (2).pdf", "영수증 12_27.pdf"]);
    await button(page, "돌려주기").click();
    await button(page, "넘겨받기").waitFor();
    await comes(() => driver.navigate(at("/")));
  });
  await check("the person opens a site themselves, goes back and on, and it ends with its box", async () => {
    await page.goto(screenOf(other));
    await page.getByText("아직 열린 페이지가 없어요").waitFor();
    await saveEvidence(page, evidence, "live-empty.png");
    const address = page.getByRole("textbox", { name: "주소", exact: true });
    heard = [];
    await comes(async () => {
      await address.fill(elsewhere);
      await page.keyboard.press("Enter");
      await page.getByRole("heading", { name: "지원서" }).waitFor();
    });
    await page.mouse.click(...await on(page, 30, 280));
    await page.getByRole("heading", { name: "Second" }).waitFor();
    assert.equal(await address.inputValue(), `localhost.:${site.port}/second`);
    await button(page, "이전 페이지").click();
    await page.getByRole("heading", { name: "지원서" }).waitFor();
    await button(page, "다음 페이지").click();
    await page.getByRole("heading", { name: "Second" }).waitFor();
    assert.equal((await sdk.browser.list()).length, 1);
    await button(page, "닫기").last().click();
    await picture(page).waitFor({ state: "detached" });
    // it was nobody else's: another window finds none there
    await page.goto(screenOf(other));
    await page.getByText("아직 열린 페이지가 없어요").waitFor();
  });
  await check("a page they have outlives its terminal, is named in the list, and is found from another window", async () => {
    await page.goto(screenOf(pane));
    await button(page, "넘겨받기").click();
    await page.getByText("내가 쓰고 있어요").waitFor();
    await sdk.terminals.get(pane).close();
    const second = await (await appContext(browser, SCREEN)).newPage();
    await second.goto(`${hub.origin}/pane/${encodeURIComponent(other)}`);
    await second.getByRole("link", { name: "지원서" }).click();
    await second.getByText("이 페이지를 연 터미널은 닫혔어요").waitFor();
    await until("a picture of its size", () => sharp(second));
    await saveEvidence(second, evidence, "live-left.png");
    await button(second, "페이지 닫기").click();
    await second.getByText("닫힌 페이지예요.").waitFor();
    assert.deepEqual(await sdk.browser.list(), []);
    await second.context().close();
    // nor is anything of their own device kept here for it
    await until("their files are gone with it", () => lent().length === 0);
  });
  await check("no script of the client failed", async () => assert.deepEqual(faults, []));
  await context.close();
  await Promise.all([sites.stop(), form.stop()]);
  return { checks, key_to_drawn_ms: echo.length > 0 ? summarize(echo) : null };
}));
await site.stop(true);
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
