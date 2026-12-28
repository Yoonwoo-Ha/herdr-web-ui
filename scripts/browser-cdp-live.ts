// An agent drives a real site (https://example.com/ unless B4_SITE names another) with Playwright's connectOverCDP, at
// the DevTools Protocol address its control names, on a stack of this run's own: the page runs in the host's agent
// browser and the app's panel shows it. The agent navigates, reads the title and the first link, and clicks it, and
// browser.state follows it there. The person takes the page over in the panel: every command of the agent's fails with
// browser_control_paused, reads too, and so does a new connection, and a page it was still waiting for does not come;
// once the page is handed back the connection closes, and the agent connects anew and drives again. A wrong key is
// refused, no cookie is read, no other page opens and the view keeps its size; a window that the page opens to sign in
// (sign-in-sites.ts) comes to it as a popup; it answers what a form asks (form-site.ts), and what a window of that asks as it
// begins, which a second tool hears too, and one that is open as the person takes the page over is theirs to answer; a window
// that a tool closes before it runs leaves the page going; a PDF of the page prints; closing the browser in Playwright leaves
// the control, and ending the control closes the connection.
//
//   bun scripts/check.ts run --build bun scripts/browser-cdp-live.ts
//
// Needs the internet. Prints one JSON report; exits 1 when a check fails. UI_EVIDENCE_DIR keeps screenshots of the
// panel while the agent drives and while the person holds the page.
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";
import { createOvisClient } from "../packages/sdk/index.ts";
import { withBrowser } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";
import { repo } from "./bench/machine.ts";
import { withScene } from "./bench/speed-scene.ts";
import { formSite } from "./form-site.ts";
import { signInSites } from "./sign-in-sites.ts";

const SITE = new URL(process.env["B4_SITE"] ?? "https://example.com/").href;

interface Check { name: string; ok: boolean; detail?: string }
const checks: Check[] = [];
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  console.error(`[b4] check: ${name}`);
  try {
    const detail = await run();
    checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const done = checks.at(-1)!;
  console.error(`[b4] ${done.ok ? "ok" : "FAIL"}: ${done.name}${done.detail ? ` (${done.detail.slice(0, 300)})` : ""}`);
}
/** what a call failed with, or `ok` */
const failure = async (run: Promise<unknown>): Promise<string> => run.then(() => "ok", (error: unknown) => error instanceof Error ? error.message : String(error));

/** A tool of few words, for which each window waits until it is ready there. */
async function plainTool({ url, headers }: { readonly url: string; readonly headers: Readonly<Record<string, string>> }) {
  interface Said { id?: number; method?: string; sessionId?: string; params?: { sessionId?: string; targetInfo?: { targetId: string } } }
  const socket = new WebSocket(url, { headers } as unknown as string[]), said: Said[] = [];
  socket.addEventListener("message", ({ data }) => { said.push(JSON.parse(String(data)) as Said); });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("the connection was refused")), { once: true });
  });
  /** the last that it was told of the kind, which it waits for */
  const hears = async (is: (one: Said) => boolean): Promise<Said> => {
    for (let tries = 0; tries < 500 && !said.some(is); tries++) await Bun.sleep(10);
    const one = said.findLast(is);
    assert.ok(one, "the tool heard nothing of it for 5 s");
    return one;
  };
  let next = 0;
  const call = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Said> => {
    const id = ++next;
    socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    return hears((one) => one.id === id);
  };
  await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  said.length = 0;
  const window = async () => (await hears(({ method }) => method === "Target.attachedToTarget")).params!;
  return { call, hears, window, forgets: () => { said.length = 0; }, close: () => socket.close() };
}

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start (headless-page.ts)
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";

// a page of this PC that never answers: `asked` once the agent's browser wants it, `dropped` once it no longer does
const asked = Promise.withResolvers<void>();
const dropped = Promise.withResolvers<void>();
const never = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 0,
  fetch(request): Promise<Response> {
    request.signal.addEventListener("abort", () => dropped.resolve(), { once: true });
    asked.resolve();
    return new Promise(() => undefined);
  },
});

const report = await withBrowser(undefined, (browser) => withScene({ browser, tree: repo, label: "b4-cdp-live", renderer: "dom", runs: 1 }, async (scene) => {
  if ("reason" in scene) throw new Error(scene.reason);
  const { stack, page } = scene;
  const sdk = createOvisClient({ url: stack.origin });
  const paneA = (await stack.snapshot()).panes.find((pane) => pane.tab_id === scene.tabA)!.pane_id;
  const evidence = process.env["UI_EVIDENCE_DIR"];
  const shot = async (name: string): Promise<void> => { if (evidence) await page.screenshot({ path: `${evidence}/${name}` }); };
  const frame = page.locator(".browser-control-page img").first();
  /** the panel's frame once it differs from `before`: the page it draws changed */
  const redrawn = async (before: string | null): Promise<void> => {
    let now = before;
    for (let tries = 0; tries < 100 && (now = await frame.getAttribute("src")) === before; tries++) await Bun.sleep(100);
    assert.notEqual(now, before, "the panel drew no new frame in 10 s");
  };

  /** resolves once the tool's connection has closed, which it must within 10 s */
  const disconnected = (tool: Browser): Promise<void> => new Promise((resolve, reject) => {
    if (!tool.isConnected()) return resolve();
    tool.on("disconnected", () => resolve());
    setTimeout(() => reject(new Error("still connected after 10 s")), 10_000);
  });

  const opened = await sdk.browser.open(paneA, SITE);
  const panelId = opened.panel.id;
  const { driver } = await sdk.browser.control(panelId, paneA);
  const cdp = driver.cdp;
  let agent: Browser | null = null;
  let site: Page | null = null;
  const connect = async (): Promise<{ agent: Browser; site: Page }> => {
    assert.ok(cdp !== null, "browser.control named no DevTools Protocol address");
    const connected = await chromium.connectOverCDP(cdp.url, { headers: { ...cdp.headers }, timeout: 30_000 });
    const contexts = connected.contexts();
    assert.equal(contexts.length, 1, "one browser context");
    const pages = contexts[0]!.pages();
    assert.equal(pages.length, 1, "one page");
    return { agent: connected, site: pages[0]! };
  };

  await check("the control names the page's DevTools Protocol, on this PC's loopback, with the key in its header", async () => {
    assert.ok(cdp !== null, "browser.control named no DevTools Protocol address");
    assert.match(cdp.url, new RegExp(`^ws://127\\.0\\.0\\.1:\\d+/cdp/${panelId}$`));
    assert.deepEqual(Object.keys(cdp.headers), ["x-ovis-browser-key"]);
    return cdp.url.replace(/:\d+\//, ":PORT/");
  });

  await check("a wrong key is refused", async () => {
    assert.ok(cdp !== null);
    const refused = await failure(chromium.connectOverCDP(cdp.url, { headers: { "x-ovis-browser-key": "a guess" }, timeout: 15_000 }));
    assert.match(refused, /403/);
    const none = await failure(chromium.connectOverCDP(cdp.url, { timeout: 15_000 }));
    assert.match(none, /403/);
    return refused.split("\n")[0];
  });

  await check("Playwright connects over CDP and finds one browser context with one page, the control's", async () => {
    ({ agent, site } = await connect());
    assert.equal(new URL(site.url()).host, new URL(SITE).host);
    return `Chrome ${agent.version()}: ${site.url()}`;
  });

  await check("it navigates, reads the title and the first link, and clicks it, and the panel draws where the page went", async () => {
    assert.ok(site !== null);
    await site.goto(SITE, { waitUntil: "load" });
    const title = await site.title();
    const link = site.locator("a").first();
    const [text, href] = [(await link.textContent())?.trim(), await link.getAttribute("href")];
    assert.ok(title !== "", "the site has a title");
    assert.ok(href, "the site has a link");
    await frame.waitFor({ timeout: 30_000 });
    const before = await frame.getAttribute("src");
    await Promise.all([site.waitForURL((url) => url.href !== SITE, { timeout: 30_000 }), link.click()]);
    await redrawn(before);
    await shot("b4-agent-drives.png");
    const state = await sdk.browser.controlState(panelId);
    assert.deepEqual([state.control?.holder, state.control?.last_action?.by], ["agent", "agent"]);
    // the control says where the page went, though the agent's own connection took it there
    let shown = state.control?.url;
    for (let tries = 0; tries < 50 && shown !== site.url(); tries++) {
      await Bun.sleep(100);
      shown = (await sdk.browser.controlState(panelId)).control?.url;
    }
    assert.equal(shown, site.url(), "browser.state names the page the agent's connection opened");
    return `"${title}", first link "${text}" (${href}), clicked to ${site.url()}, which browser.state names`;
  });

  await check("the person takes the page over in the panel: every command of the agent's fails with browser_control_paused, reads and a new connection too", async () => {
    assert.ok(site !== null);
    await site.goto(SITE, { waitUntil: "load" });
    // the size the page has anyway, set by the agent's own session: it ends as the person takes the page
    await site.setViewportSize({ width: 1_280, height: 800 });
    const session = await site.context().newCDPSession(site);
    const underWay = failure(site.goto(never.url.href));
    await asked.promise;
    const box = await frame.boundingBox();
    assert.ok(box !== null);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByText("You have this page. The agent waits.").waitFor();
    const { control: told } = await sdk.browser.controlState(panelId);
    assert.deepEqual([told?.holder, told?.url, told?.title], ["person", "", ""], "browser.state says who holds the page alone");
    await Promise.race([dropped.promise, Bun.sleep(5_000).then(() => { throw new Error("the page the agent waited for is still on its way"); })]);
    const from = performance.now();
    const refused = {
      "a page under way": await underWay,
      click: await failure(site.mouse.click(10, 10)),
      key: await failure(site.keyboard.press("Tab")),
      navigate: await failure(site.goto(`${SITE}?b4=paused`)),
      script: await failure(site.evaluate(() => document.title)),
      // a locator's action stops at once, rather than trying again until its timeout
      locator: await failure(site.locator("a").first().click({ timeout: 8_000 })),
      text: await failure(site.locator("body").innerText({ timeout: 8_000 })),
      screenshot: await failure(site.screenshot({ timeout: 8_000 })),
      "raw input": await failure(session.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 10, y: 10, button: "left", clickCount: 1 })),
      "raw screenshot": await failure(session.send("Page.captureScreenshot", { format: "png" })),
      "raw document": await failure(session.send("DOM.getDocument", { depth: 1 })),
      "new session": await failure(site.context().newCDPSession(site)),
      "new connection": await failure(connect()),
    };
    const took = performance.now() - from;
    for (const [what, said] of Object.entries(refused)) assert.match(said, /browser_control_paused/, `${what}: ${said}`);
    assert.ok(took < 8_000, `the refusals took ${Math.round(took)} ms`);
    // the person's Tab marks the first link, so the panel draws the page anew: at its whole height, though the session that set it is gone
    const before = await frame.getAttribute("src"), drawn = (): Promise<[anew: boolean, width: number, height: number]> => frame.evaluate((one, before) => {
      const image = one as HTMLImageElement;
      return [image.complete && image.getAttribute("src") !== before, image.naturalWidth, image.naturalHeight];
    }, before);
    await page.keyboard.press("Tab");
    let now = await drawn();
    // as that session ends, the page is drawn in Chrome's own size for a moment, and then as before once more
    for (let tries = 0; tries < 100 && !(now[0] && now[2] === 800); tries++) { await Bun.sleep(100); now = await drawn(); }
    assert.deepEqual(now, [true, 1_280, 800], "the panel draws the page anew, and all of it");
    await shot("b4-person-holds.png");
    return `${Object.keys(refused).length} ways refused in ${Math.round(took)} ms: ${refused["new connection"].split("\n")[0]}`;
  });

  await check("handed back, the agent's connection closes, and it connects anew and drives again", async () => {
    assert.ok(agent !== null);
    const closed = disconnected(agent);
    // the page goes back to the agent with the button, or on its own once the person has left it alone long enough
    if ((await sdk.browser.controlState(panelId)).control?.holder === "person") await page.getByRole("button", { name: "Let the agent continue" }).click();
    await page.getByText("An agent is using this page").first().waitFor();
    await closed;
    ({ agent, site } = await connect());
    assert.equal(new URL(site.url()).href, SITE, "nothing of the agent's moved the page");
    await site.goto(SITE, { waitUntil: "load" });
    assert.equal(await site.evaluate(() => document.title !== ""), true);
  });

  await check("it reads no cookie, sends no file and opens no other page", async () => {
    assert.ok(site !== null);
    assert.match(await failure(site.context().cookies()), /reads no cookie/);
    assert.match(await failure(site.context().newPage()), /one page/);
    const session = await site.context().newCDPSession(site);
    assert.match(await failure(session.send("Network.getAllCookies")), /reads no cookie/);
    assert.match(await failure(session.send("DOM.setFileInputFiles", { files: ["/etc/hostname"], nodeId: 1 })), /sends no file/);
    assert.match(await failure(session.send("Fetch.enable")), /wasn't found/);
    await session.detach();
    assert.equal(site.context().pages().length, 1);
    // no window shows the page: it is 1280x800, and no other size is a tool's to set
    assert.match(await failure(site.setViewportSize({ width: 800, height: 600 })), /1280x800/);
  });

  const sites = signInSites();
  await check("a window that the page opens is a popup to it, which it signs in with, and the page behind gets no input meanwhile", async () => {
    assert.ok(site !== null && agent !== null);
    await site.goto(sites.shop);
    const closed: string[] = [];
    const [popup] = await Promise.all([site.waitForEvent("popup"), site.click("#leads")]);
    popup.on("close", () => closed.push("popup"));
    assert.equal(await popup.opener(), site);
    await popup.locator("#name").fill("Kim");
    assert.ok(popup.url().startsWith(sites.accounts));
    // one that connects by now finds both
    const other = await chromium.connectOverCDP(cdp!.url, { headers: { ...cdp!.headers } });
    assert.deepEqual(other.contexts()[0]!.pages().map((page) => new URL(page.url()).origin), [sites.shop, sites.accounts]);
    await other.close();
    assert.match(await failure(site.mouse.click(100, 130)), /stands in front of this one/);
    assert.match(await failure(site.goto(SITE)), /stands in front of this one/);
    assert.equal(await site.locator("#who").innerText(), "Nobody is signed in");
    assert.match(await failure(popup.context().cookies()), /reads no cookie/);
    assert.equal((await popup.screenshot()).subarray(1, 4).toString(), "PNG");
    assert.deepEqual([(await sdk.browser.controlState(panelId)).control?.window, new URL((await sdk.browser.controlState(panelId)).control!.url).origin], [true, sites.accounts]);
    await popup.locator("#password").fill("hunter2");
    await Promise.all([popup.waitForEvent("close"), popup.locator("#go").click()]);
    await site.getByText("Kim is signed in").waitFor();
    assert.deepEqual([sites.signed, closed, site.context().pages().length], [[{ name: "Kim", told: sites.shop }], ["popup"], 1]);
    // it knows them by now, and closes by itself; and one is closed from here
    await Promise.all([site.waitForEvent("popup"), site.click("#tells")]);
    await site.waitForFunction(() => document.title === "Shop, and its window is closed");
    assert.deepEqual(sites.signed[1], { name: "Kim", told: sites.accounts });
    sites.forget();
    const [again] = await Promise.all([site.waitForEvent("popup"), site.click("#leads")]);
    await again.close();
    assert.equal((await sdk.browser.controlState(panelId)).control?.window, false);
    await site.click("#who");
    await site.goto(SITE, { waitUntil: "load" });
  });

  const form = formSite();
  await check("it answers a dialog of the page itself, and one that is open as the person takes the page over stays for them", async () => {
    assert.ok(site !== null && agent !== null);
    await site.goto(form.url);
    const heard: string[] = [], says = site.locator("#says"), pays = site.locator("#pays"), dialog = page.locator(".browser-control-dialog");
    site.once("dialog", (one) => { heard.push(`${one.type()} ${one.message().split("\n")[0]}`); void one.accept(); });
    await pays.click();
    assert.deepEqual([heard, await says.innerText()], [["confirm 30,000원을 결제할까요?"], "Paid"]);
    // this one it leaves open
    const opened = site.waitForEvent("dialog"), pressed = failure(pays.click());
    await opened;
    await dialog.getByText("30,000원을 결제할까요?").waitFor();
    assert.match(await failure(connect()), /browser_dialog_open/);
    const closed = disconnected(agent);
    await dialog.getByRole("button", { name: "OK" }).click();
    await page.getByText("You have this page. The agent waits.").waitFor();
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Let the agent continue" }).click();
    await closed;
    await pressed;
    ({ agent, site } = await connect());
    assert.equal(await site.locator("#says").innerText(), "Paid");
  });

  await check("it hears what a window asks before anything else, whether a link or a script opened that, or the agent finds it in browser.state", async () => {
    assert.ok(site !== null);
    const its = site;
    for (const [opens, held] of [[() => its.click("#terms"), true], [() => its.click("#terms", { modifiers: ["ControlOrMeta"] }), false], [() => its.evaluate(() => { void open("/terms"); }), true]] as const) {
      const came = its.context().waitForEvent("page"), asked = its.context().waitForEvent("dialog", { timeout: held ? 30_000 : 3_000 }), opened = failure(opens());
      const dialog = await asked.catch((error: unknown) => { if (held) throw error; return null; });
      if (dialog) {
        assert.equal(`${dialog.type()} ${dialog.message()}`, "confirm 약관에 동의할까요?");
        await dialog.accept();
      } else {
        // Chrome lets go of one that is opened with Ctrl: now and then its page asks before the tool is ready there, and the agent answers it by itself
        const missed = (await sdk.browser.controlState(panelId)).control?.dialog;
        assert.equal(`${missed?.kind} ${missed?.says}`, "confirm 약관에 동의할까요?");
        await driver.answerDialog(missed!.id, true);
      }
      const terms = await came;
      await terms.getByText("Agreed", { exact: true }).waitFor();
      await terms.close();
      assert.equal(await opened, "ok");
    }
  });

  await check("a window waits until a second tool is ready there too, and one that this closes before it runs leaves the page going", async () => {
    assert.ok(site !== null && cdp !== null);
    const its = site, second = await plainTool(cdp), closes = async () => { await second.call("Target.closeTarget", { targetId: (await second.window()).targetInfo!.targetId }); second.forgets(); };
    let asks = false;
    const asked = its.context().waitForEvent("dialog").finally(() => { asks = true; }), opened = failure(its.click("#terms")), { sessionId } = await second.window();
    // Playwright is ready long before that
    for (const till = Date.now() + 1_000; Date.now() < till; await Bun.sleep(20)) assert.ok(!asks, "the window ran before the second tool was ready there");
    for (const method of ["Page.enable", "Runtime.runIfWaitingForDebugger"]) await second.call(method, {}, sessionId);
    await second.hears((one) => one.method === "Page.javascriptDialogOpening" && one.sessionId === sessionId);
    await (await asked).accept();
    assert.equal(await opened, "ok");
    await closes();
    const opens = failure(its.evaluate(() => { void open("/terms"); }));
    await closes();
    await its.getByRole("heading", { name: "Order" }).click({ timeout: 5_000 });
    assert.equal(await opens, "ok");
    second.close();
    await its.goto(SITE, { waitUntil: "load" });
  });

  await check("it prints the page to a PDF, through the stream its own printToPDF was given", async () => {
    assert.ok(site !== null);
    const pdf = await site.pdf();
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    return `${pdf.length} bytes`;
  });

  await check("closing the browser in Playwright ends the connection alone: the control stays, and the agent connects again", async () => {
    assert.ok(agent !== null);
    await agent.close();
    assert.equal((await sdk.browser.controlState(panelId)).control?.holder, "agent");
    ({ agent, site } = await connect());
    assert.equal(new URL(site.url()).host, new URL(SITE).host);
  });

  await check("ending the control closes the connection, and the page and panel stay open for the person", async () => {
    assert.ok(agent !== null);
    const closed = disconnected(agent);
    await driver.end();
    await closed;
    assert.equal(agent.isConnected(), false);
    assert.ok((await sdk.browser.list()).some((panel) => panel.id === panelId), "the panel stays");
    assert.notEqual((await sdk.browser.controlState(panelId)).control, null, "the page stays open");
    await assert.rejects(driver.read(), { code: "browser_control_ended" });
    await sdk.browser.close(panelId);
  });

  await Promise.all([sites.stop(), form.stop()]);
  return { site: SITE, checks };
}));
await never.stop(true);
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
