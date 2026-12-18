// An agent drives a real site (https://example.com/ unless B4_SITE names another) with Playwright's connectOverCDP, at
// the DevTools Protocol address its control names, on a stack of this run's own: the page runs in the host's agent
// browser and the app's panel shows it. The agent navigates, reads the title and the first link, and clicks it, and
// browser.state follows it there. The person takes the page over in the panel: the agent's clicks, keys, navigations
// and scripts fail with browser_control_paused while its reads still answer, and it drives again once the page is
// handed back. A wrong key is refused, no cookie is read, no other page opens and the view keeps its size; a PDF of the
// page prints; closing the browser in Playwright leaves the control, and ending the control closes the connection.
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

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start (headless-page.ts)
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";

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
    for (let tries = 0; tries < 100 && (await frame.getAttribute("src")) === before; tries++) await Bun.sleep(100);
    assert.notEqual(await frame.getAttribute("src"), before, "the panel drew no new frame in 10 s");
  };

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

  await check("the person takes the page over in the panel: the agent's clicks, keys, navigations and scripts fail with browser_control_paused, and its reads still answer", async () => {
    assert.ok(site !== null);
    await site.goto(SITE, { waitUntil: "load" });
    const box = await frame.boundingBox();
    assert.ok(box !== null);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByText("You have this page. The agent waits.").waitFor();
    assert.equal((await sdk.browser.controlState(panelId)).control?.holder, "person");
    await shot("b4-person-holds.png");
    const asked = performance.now();
    const refused = {
      click: await failure(site.mouse.click(10, 10)),
      key: await failure(site.keyboard.press("Tab")),
      navigate: await failure(site.goto(`${SITE}?b4=paused`)),
      script: await failure(site.evaluate(() => document.title)),
      // a locator's action stops at once, rather than trying again until its timeout
      locator: await failure(site.locator("a").first().click({ timeout: 8_000 })),
    };
    const took = performance.now() - asked;
    for (const [what, said] of Object.entries(refused)) assert.match(said, /browser_control_paused/, `${what}: ${said}`);
    assert.ok(took < 8_000, `the refusals took ${Math.round(took)} ms`);
    const session = await site.context().newCDPSession(site);
    const raw = await failure(session.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 10, y: 10, button: "left", clickCount: 1 }));
    assert.match(raw, /browser_control_paused/);
    const screenshot = await session.send("Page.captureScreenshot", { format: "png" });
    assert.ok(screenshot.data.length > 1_000, "a screenshot of the page");
    const { root } = await session.send("DOM.getDocument", { depth: 1 });
    assert.ok(root.nodeId > 0);
    assert.equal(new URL(site.url()).href, SITE, "nothing moved the page");
    // the page goes back to the agent with the button, or on its own once the person has left it alone long enough
    if ((await sdk.browser.controlState(panelId)).control?.holder === "person") await page.getByRole("button", { name: "Let the agent continue" }).click();
    await page.getByText("An agent is using this page").first().waitFor();
    await site.goto(SITE, { waitUntil: "load" });
    assert.equal(await site.evaluate(() => document.title !== ""), true);
    await session.detach();
    return refused.click.split("\n")[0];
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
    // the panel draws the page, and maps the person's clicks, at 1280x800: no other size
    assert.match(await failure(site.setViewportSize({ width: 800, height: 600 })), /1280x800/);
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

  await check("ending the control closes the connection, and the panel stays for the person", async () => {
    assert.ok(agent !== null);
    const connected = agent;
    const gone = new Promise<void>((resolve) => connected.on("disconnected", () => resolve()));
    await driver.end();
    const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("still connected 10 s after the control ended")), 10_000));
    await Promise.race([gone, late]);
    assert.equal(connected.isConnected(), false);
    assert.ok((await sdk.browser.list()).some((panel) => panel.id === panelId), "the panel stays");
    assert.equal((await sdk.browser.controlState(panelId)).control, null);
  });

  return { site: SITE, checks };
}));
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
