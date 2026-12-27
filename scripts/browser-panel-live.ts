// The web page beside a pane as a person has it in the new screens: a stack of this run's own, a real Chrome that has the
// pages, and another one that shows the built client. An agent opens a page and works in it; the person sees it, takes
// it over, writes Korean in it with an input method, copies and pastes, and gives it back. It hands the page to them with
// a reason and waits, wherever they are and also once its turn is over, until they have done it: they also sign in there with
// another site (sign-in-sites.ts), in the window that this opens, end a word where they began it as another one comes, and paste
// a password over one that has closed as their connection was lost. They open a site themselves, and find a page again that they
// had when its terminal was closed. browser-page-live.ts has the line between the two.
// Then it times what they feel: from a key to the picture that shows it.
//
//   bun scripts/check.ts run --build bun scripts/browser-panel-live.ts
//
// Prints one JSON report; exits 1 when a check fails. UI_EVIDENCE_DIR keeps pictures of the screen.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { createOvisClient } from "../packages/sdk/index.ts";
import { appContext } from "./app-context.ts";
import { withLiveStack } from "./bench/live-stack.ts";
import { summarize } from "./bench/stats.ts";
import { ensureEvidenceDir, saveEvidence, withBrowser } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";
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
/** Until then the window of `/opens` stays open. */
let ends = Promise.withResolvers<void>();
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
  // each key turns the corner white or black
  addEventListener("keydown", () => { count.dataset.on ^= 1; count.style.background = count.dataset.on === "1" ? "#fff" : "#000"; tell("corner", "", { text: count.dataset.on }); });
  tell("here", "", { text: location.href, room: [innerWidth, innerHeight, devicePixelRatio] });
</script>`;
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 0,
  async fetch(request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/heard") { heard.push(await request.json() as Heard); return new Response(); }
    if (pathname === "/ends") { await ends.promise; return new Response(); }
    return new Response(pathname === "/second" ? "<title>Second</title><p>second" : FORM, { headers: { "content-type": "text/html; charset=utf-8" } });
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
  const paneOf = async (label: string): Promise<string> => (await hub.post<{ pane_id: string }>("/api/workspace/create", { cwd: hub.home, label, agent: null })).pane_id;
  const pane = await paneOf("apply"), other = await paneOf("other"), screenOf = (pane: string): string => `${hub.origin}/next/pane/${encodeURIComponent(pane)}/web/-`;
  const sdk = createOvisClient({ url: hub.origin });
  let driver!: Awaited<ReturnType<typeof sdk.browser.control>>["driver"], id = "", asked = 0;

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
  await check("the mouse has the shape of what is under it", async () => {
    const shape = (): Promise<string> => picture(page).evaluate((canvas) => getComputedStyle(canvas).cursor);
    for (const [x, y, is] of [[30, 280, "pointer"], [100, 60, "text"], [500, 500, "default"]] as const) {
      await page.mouse.move(...await on(page, x, y));
      await until(is, async () => await shape() === is);
    }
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
  await check("a page that the agent hands over waits for the person who is at another pane, also once its turn is over", async () => {
    const terminal = sdk.terminals.get(pane), group = page.locator(".agents h3", { hasText: /^응답 필요\s*1$/ }), note = page.getByRole("region", { name: "다른 패널의 소식" }), done = page.locator(".agents h3", { hasText: /^완료/ });
    await page.goto(`${hub.origin}/next/pane/${encodeURIComponent(other)}`);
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
    assert.deepEqual([sites.signed[0], await windows()], [{ name: "Kim", told: sites.shop }, 0]);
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
    await driver.navigate(at("/opens"));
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
    await driver.navigate(at("/"));
  });
  await check("the person opens a site themselves, goes back and on, and it ends with its box", async () => {
    await page.goto(screenOf(other));
    await page.getByText("아직 열린 페이지가 없어요").waitFor();
    await saveEvidence(page, evidence, "live-empty.png");
    const address = page.getByRole("textbox", { name: "주소", exact: true });
    heard = [];
    await address.fill(elsewhere);
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "지원서" }).waitFor();
    await until("a picture of its size", () => sharp(page));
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
    await second.goto(`${hub.origin}/next/pane/${encodeURIComponent(other)}`);
    await second.getByRole("link", { name: "지원서" }).click();
    await second.getByText("이 페이지를 연 터미널은 닫혔어요").waitFor();
    await until("a picture of its size", () => sharp(second));
    await saveEvidence(second, evidence, "live-left.png");
    await button(second, "페이지 닫기").click();
    await second.getByText("닫힌 페이지예요.").waitFor();
    assert.deepEqual(await sdk.browser.list(), []);
    await second.context().close();
  });
  await check("no script of the client failed", async () => assert.deepEqual(faults, []));
  await context.close();
  await sites.stop();
  return { checks, key_to_drawn_ms: echo.length > 0 ? summarize(echo) : null };
}));
await site.stop(true);
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
