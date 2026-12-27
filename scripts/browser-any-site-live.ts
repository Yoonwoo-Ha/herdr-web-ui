// An agent opens a real site (https://example.com/ unless B3_SITE names another) through the SDK on a stack of this
// run's own, beside its pane, in a split and in a new tab, and drives it in the host's agent browser while the app's
// panels show its frames: the site refuses nothing for being framed, since no window frames it. The person takes the
// page over in the panel and the agent waits, told nothing of where they go in it. The cookies set in one control, one that
// lasts and one that a browser forgets as it closes, are there in the next one, after the browser closed between them, and
// not in a fresh profile.
//
//   bun scripts/check.ts run --build bun scripts/browser-any-site-live.ts
//
// Needs the internet. Prints one JSON report; exits 1 when a check fails. UI_EVIDENCE_DIR keeps a screenshot of each
// placement.
import assert from "node:assert/strict";
import { createOvisClient } from "../packages/sdk/index.ts";
import { withBrowser } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";
import { repo } from "./bench/machine.ts";
import { withScene } from "./bench/speed-scene.ts";

const SITE = process.env["B3_SITE"] ?? "https://example.com/";

interface Check { name: string; ok: boolean; detail?: string }
const checks: Check[] = [];
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  console.error(`[b3] check: ${name}`);
  try {
    const detail = await run();
    checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const done = checks.at(-1)!;
  console.error(`[b3] ${done.ok ? "ok" : "FAIL"}: ${done.name}${done.detail ? ` (${done.detail.slice(0, 300)})` : ""}`);
}
const code = async (run: Promise<unknown>): Promise<string> => run.then(() => "ok", (error: unknown) => (error as { code?: string }).code ?? String(error));

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start (headless-page.ts)
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";

// a page of this PC that sets a lasting cookie and one without a date, and one that shows the cookies it is sent
const cookies = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(request): Response {
    const set = new URL(request.url).pathname === "/set";
    const headers = new Headers({ "content-type": "text/html" });
    if (set) for (const cookie of ["b3=kept; Max-Age=3600; Path=/", "b3-session=kept; HttpOnly; SameSite=Strict; Path=/"]) headers.append("set-cookie", cookie);
    return new Response(`<!doctype html><title>cookies</title><p id="sent">sent: ${request.headers.get("cookie") ?? "none"}</p>`, { headers });
  },
});
const cookiePage = `http://127.0.0.1:${cookies.port}`;

const report = await withBrowser(undefined, (browser) => withScene({ browser, tree: repo, label: "b3-live", renderer: "dom", runs: 1 }, async (scene) => {
  if ("reason" in scene) throw new Error(scene.reason);
  const { stack, page } = scene;
  const sdk = createOvisClient({ url: stack.origin });
  const paneA = (await stack.snapshot()).panes.find((pane) => pane.tab_id === scene.tabA)!.pane_id;
  const evidence = process.env["UI_EVIDENCE_DIR"];
  const shot = async (name: string): Promise<void> => { if (evidence) await page.screenshot({ path: `${evidence}/${name}` }); };
  const frames = page.locator(".browser-control-page img");
  /** the agent browser's processes under the host: none once no control is left */
  const browsers = (): string => {
    const found = Bun.spawnSync(["pgrep", "-P", String(stack.hostPid), "-f", "remote-debugging-pipe"]);
    if (found.exitCode !== 0 && found.exitCode !== 1) throw new Error(`pgrep failed (${found.exitCode})`);
    return found.stdout.toString().trim();
  };
  // nothing tells this process when another one's child is reaped: ask, for at most 10 s (the browser has 5 s to close)
  const noBrowser = async (): Promise<void> => {
    for (let tries = 0; tries < 100 && browsers() !== ""; tries++) await Bun.sleep(100);
    assert.equal(browsers(), "", "the agent's browser still runs");
  };

  const beside = await sdk.browser.open(paneA, SITE);
  const first = await sdk.browser.control(beside.panel.id, paneA);
  const home = new URL(SITE).href;
  /** where the page is now; a read in the middle of a load fails (browser_action_failed) and counts as not moved yet */
  const where = (): Promise<string> => first.driver.read().then((read) => read.url, () => home);
  /**
   * The page's address once it has left `home`, or `home` after 30 s. Between two reads it waits for the control's next
   * change after the read (a frame the page draws, at most 25 s apart), so a read's own change never counts as one.
   */
  const leaves = async (): Promise<string> => {
    const deadline = Date.now() + 30_000;
    for (let url = await where(); ; url = await where()) {
      if (new URL(url).href !== home || Date.now() > deadline) return url;
      const { seq } = await sdk.browser.controlState(beside.panel.id);
      await fetch(`${stack.origin}/api/browser-panels/${beside.panel.id}/control?after=${seq}&frame=0`, { headers: { "x-herdr-machine": "1" } }).then((response) => response.body?.cancel());
    }
  };
  await check("a site opens beside the agent's pane, in the agent browser, and the panel shows it with no reload", async () => {
    assert.equal(beside.panel.runs_in, "pc");
    assert.deepEqual([beside.tabId, beside.paneId], [scene.tabA, paneA]);
    assert.equal(first.control.profile, "agent");
    const read = await first.driver.read();
    assert.equal(new URL(read.url).host, new URL(SITE).host);
    await frames.first().waitFor({ timeout: 30_000 });
    await page.locator(".doc-panel .browser-control-page img").waitFor({ timeout: 30_000 });
    await shot("b3-beside-desktop.png");
    return `${read.title}: ${read.elements.length} elements`;
  });

  await check("the agent clicks a link of the site, and the page follows it", async () => {
    const link = (await first.driver.read()).elements.find((element) => element.href !== undefined);
    assert.ok(link, "the site has a link");
    await first.driver.click(link.selector);
    const url = await leaves();
    assert.notEqual(new URL(url).href, home, "the link did not move the page in 30 s");
    await first.driver.navigate(SITE);
    return `followed ${link.name} to ${url}`;
  });

  await check("the person takes the site over in the panel: their keys reach the page and their window says where it went, the agent hears of it once it is handed back", async () => {
    const box = await frames.first().boundingBox();
    assert.ok(box !== null);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByText("You have this page. The agent waits.").waitFor();
    assert.equal(await code(first.driver.click("a")), "browser_control_paused");
    assert.equal((await sdk.browser.controlState(beside.panel.id)).control?.holder, "person");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    // the control's own record, as the app's window reads it
    const shown = (): Promise<string> => page.evaluate(async (path) => {
      const response = await fetch(path, { headers: { "x-request-id": crypto.randomUUID() } });
      return (await response.json() as { control: { url: string } }).control.url;
    }, `/api/browser-panels/${beside.panel.id}/control?frame=0`);
    let url = home;
    for (let tries = 0; tries < 80 && new URL(url).href === home; tries++) {
      await Bun.sleep(100);
      url = await shown();
      const { control } = await sdk.browser.controlState(beside.panel.id);
      if (control?.holder === "person") assert.equal(control.url, "", "the agent is not told where the person is");
    }
    assert.notEqual(new URL(url).href, home, "the person's Tab and Enter followed the link");
    // the page goes back to the agent with the button, or on its own once the person left it alone long enough
    if ((await sdk.browser.controlState(beside.panel.id)).control?.holder === "person") await page.getByRole("button", { name: "Let the agent continue" }).click();
    await page.getByText("An agent is using this page").first().waitFor();
    const { control } = await sdk.browser.controlState(beside.panel.id);
    assert.equal(control?.holder, "agent");
    assert.notEqual(new URL(control.url).href, home, "the agent hears where the page went");
    await first.driver.navigate(SITE);
    return `the person's keys opened ${url}`;
  });

  const split = await sdk.browser.open(paneA, `${SITE}?b3=split`, { place: "split" });
  const second = await sdk.browser.control(split.panel.id, paneA);
  await check("a site opens in a split: beside a new pane of the agent's tab", async () => {
    assert.equal(split.tabId, scene.tabA);
    assert.notEqual(split.paneId, paneA);
    assert.equal(new URL((await second.driver.read()).url).host, new URL(SITE).host);
    await page.locator(".doc-panel .browser-control-page img").nth(1).waitFor({ timeout: 30_000 });
    await shot("b3-split-desktop.png");
  });

  const tab = await sdk.browser.open(paneA, `${SITE}?b3=tab`, { place: "tab" });
  const third = await sdk.browser.control(tab.panel.id, paneA);
  await check("a site opens in a new tab of the agent's workspace", async () => {
    assert.ok(tab.tabId !== scene.tabA && tab.tabId !== scene.tabB);
    assert.equal(new URL((await third.driver.read()).url).host, new URL(SITE).host);
    await page.locator(`[role="tab"][data-tab-id="${tab.tabId}"]`).click();
    await page.locator(".doc-panel .browser-control-page img").first().waitFor({ timeout: 30_000 });
    await shot("b3-tab-desktop.png");
  });

  await check("the browser closes once every panel is closed", async () => {
    for (const control of [first, second, third]) await control.driver.end();
    for (const panel of [beside.panel, split.panel, tab.panel]) await sdk.browser.close(panel.id);
    await noBrowser();
  });

  await check("the cookies set in one control are sent in the next, one without a date too, after the browser closed between them, and not in a fresh one", async () => {
    const firstCookie = await sdk.browser.open(paneA, `${cookiePage}/set`);
    const setting = await sdk.browser.control(firstCookie.panel.id, paneA);
    await setting.driver.navigate(`${cookiePage}/set`);
    await sdk.browser.close(firstCookie.panel.id);
    await noBrowser();
    const secondCookie = await sdk.browser.open(paneA, `${cookiePage}/get`);
    const kept = await sdk.browser.control(secondCookie.panel.id, paneA);
    await kept.driver.navigate(`${cookiePage}/get`);
    const sent = (await kept.driver.read({ selector: "#sent" })).text;
    await kept.driver.end();
    assert.match(sent, /b3=kept/);
    assert.match(sent, /b3-session=kept/);
    const fresh = await sdk.browser.control(secondCookie.panel.id, paneA, { fresh: true });
    assert.equal(fresh.control.profile, "fresh");
    await fresh.driver.navigate(`${cookiePage}/get`);
    const none = (await fresh.driver.read({ selector: "#sent" })).text;
    await sdk.browser.close(secondCookie.panel.id);
    assert.match(none, /sent: none/);
    await noBrowser();
    return `${sent.trim()} / fresh: ${none.trim()}`;
  });

  return { site: SITE, checks };
}));
await cookies.stop(true);
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
