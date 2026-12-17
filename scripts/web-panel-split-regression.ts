/**
 * With Settings > Chat > Open files > In a split, a page a PC serves on its own localhost opens in the tab of the pane
 * it was opened from, as a tab of that pane's own panel next to its files (apps/web/src/lib/docPanels.ts), and no longer
 * beside the whole pane column. It is still the browser panel of that pane's tab (packages/protocol/browser-panel.ts):
 * the server keeps it, a reload and a browser that never showed it find it beside its pane, and closing its tab ends
 * it on the server. Only opening it asks the server to keep it: a page another device closed stays closed, also in a
 * browser that still has it in its own layout and reloads. The other windows of the same browser show it, and lose
 * it, as soon as one of them opens or closes it, also where they read the server's panels before the server has heard
 * of the close. A narrow window keeps its popup.
 * Run under `bun run check run --build bun scripts/web-panel-split-regression.ts`.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { tabCreate } from "../apps/host/herdr/client.ts";
import { BROWSER_PANELS_PATH, type BrowserPanel, type BrowserPanelList, type BrowserPanelOpened } from "../packages/protocol/browser-panel.ts";
import type { MachineRoster } from "../packages/protocol/machines.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

const DEV_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Dev server</title></head>
<body><h1>Dev server</h1><p>A page served on this PC's own localhost.</p></body></html>`;
const LABEL = "ovis-test-web-panel-split";

function panelChangesOf(page: Page, origin: string): string[] {
  const changes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname.startsWith(BROWSER_PANELS_PATH) && request.method() !== "GET") changes.push(`${request.method()} ${url.pathname}`);
  });
  return changes;
}

const answered = (page: Page, method: string) =>
  page.waitForResponse((response) => response.request().method() === method && new URL(response.url()).pathname.startsWith(BROWSER_PANELS_PATH));

/** the framed page has loaded: what the app does when a page loads has been started by then */
const loaded = (heading: Locator): Promise<void> => heading.evaluate(() => new Promise<void>((resolve) => {
  if (document.readyState === "complete") resolve();
  else window.addEventListener("load", () => resolve(), { once: true });
}));

/** past the effects of what the page just heard: two frames drawn */
const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));

await withLiveBrowser({ tempPrefix: "ovis-web-panel-split-" }, async (live) => {
  let served = 0;
  using dev = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { served += 1; return new Response(DEV_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } }); } });
  const work = join(live.root, "work");
  mkdirSync(work);
  writeFileSync(join(work, "notes.txt"), "Plain notes for the release.\n");
  const created = await live.createWorkspace({ cwd: work, label: LABEL });
  const pane = created.root_pane;
  const other = await tabCreate({ workspaceId: created.workspace.workspace_id, cwd: work });
  const address = `http://localhost:${dev.port}/`;
  const framed = `http://127.0.0.1:${dev.port}/`;
  const name = `127.0.0.1:${dev.port}`;
  const url = `${live.origin}/?pane=${encodeURIComponent(pane.pane_id)}`;
  const settings = { language: "en", webLinks: "panel", fileOpen: "split" };
  const kept = async (): Promise<BrowserPanel[]> => (await (await fetch(`${live.origin}${BROWSER_PANELS_PATH}`)).json() as BrowserPanelList).panels;
  const pc = (await (await fetch(`${live.origin}/api/machines`)).json() as MachineRoster).machines.find((machine) => machine.id === "local")!.name;
  const tab = (page: Page, tabId: string): Locator => page.locator(`.tab-strip [role="tab"][data-tab-id="${tabId}"]`);
  const docs = (page: Page): Locator => page.locator(`.doc-panel[data-doc-panel="${pane.pane_id}"]`);
  const heading = (page: Page): Locator => docs(page).frameLocator(".web-panel-page").getByRole("heading", { name: "Dev server", exact: true });
  const tabs = (page: Page): Promise<string[]> => docs(page).getByRole("tab").allTextContents();
  const since = (page: Page): Promise<number | undefined> => heading(page).evaluate(() => (window as unknown as { keptSince?: number }).keptSince);
  const outside = async (page: Page): Promise<number> => await page.locator(".file-panel").count() + await page.getByRole("dialog").count();
  const fromPalette = async (page: Page): Promise<void> => {
    await page.keyboard.press("ControlOrMeta+Shift+K");
    const search = page.getByRole("dialog", { name: "Command palette" }).getByRole("searchbox", { name: "Search panes and actions", exact: true });
    await search.fill(`localhost:${dev.port}`);
    await page.getByRole("option", { name: `Open localhost:${dev.port}`, exact: true }).waitFor();
    await search.press("Enter");
  };

  await live.openPage({ width: 1440, height: 900, settings, url, waitForLive: true, timeoutMs: 20_000, checkErrors: "the first window" }, async ({ page, context }) => {
    const changes = panelChangesOf(page, live.origin);
    const frame = page.locator(`.pane-frame[data-layout-pane="${pane.pane_id}"]`);
    const whole = (await frame.boundingBox())!;
    const opened = answered(page, "POST");
    await fromPalette(page);
    await heading(page).waitFor();
    const held = (await (await opened).json() as BrowserPanelOpened).panel;
    assert.deepEqual({ machine_id: held.machine_id, url: held.url, runs_in: held.runs_in, profile: held.profile }, { machine_id: "local", url: address, runs_in: "viewer", profile: "viewer" });
    assert.deepEqual(held.owners.map((owner) => [owner.tab_id, owner.pane_id]), [[pane.tab_id, pane.pane_id]], "the tab of the pane it was opened from holds it");
    assert.deepEqual(await kept(), [held]);
    const beside = { pane: (await frame.boundingBox())!, panel: (await docs(page).boundingBox())! };
    assert.ok(beside.panel.x >= beside.pane.x + beside.pane.width - 1, `the page stands right of its pane: ${JSON.stringify(beside)}`);
    assert.ok(Math.abs(beside.panel.y - beside.pane.y) <= 1 && Math.abs(beside.panel.height - beside.pane.height) <= 1, `it is as tall as its pane: ${JSON.stringify(beside)}`);
    assert.ok(beside.panel.x + beside.panel.width <= whole.x + whole.width + 1, `the two share the cell the pane had alone: ${JSON.stringify({ whole, beside })}`);
    assert.equal(await outside(page), 0, "the page takes neither the panel beside the pane column nor a popup");
    assert.equal(await page.evaluate(() => (history.state as Record<string, unknown> | null)?.["ovis:web-panel"] ?? (history.state as Record<string, unknown> | null)?.["ovis:web-panel-docked"]), undefined, "and no history entry");
    assert.deepEqual(await tabs(page), [name]);
    assert.equal(await docs(page).locator(".web-panel-page").getAttribute("src"), framed);
    await live.shot(page, "web-panel-split-beside-pane.png");
    console.log("PASS a page opened from a pane stands in that pane's tab, right of it, and is its tab's panel on the server");

    await docs(page).getByRole("button", { name: "About this page", exact: true }).click();
    const facts = page.getByRole("region", { name: "About this page", exact: true });
    await facts.waitFor();
    const said = await facts.innerText();
    assert.ok(said.includes(pc), `the card names the PC that serves the page (${pc}): ${said}`);
    assert.ok(said.includes(LABEL), `the card names the tab that holds it by its workspace (${LABEL}): ${said}`);
    assert.equal(await facts.evaluate((card) => {
      const box = card.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return box.left >= 0 && box.right <= window.innerWidth && card.contains(top);
    }), true, "the card is whole and over the panel, not cut by it");
    await live.shot(page, "web-panel-split-details.png");
    await page.keyboard.press("Escape");
    await facts.waitFor({ state: "detached" });
    assert.equal(await docs(page).locator(".web-panel-page").count(), 1, "Escape closes the card, not the page");
    console.log("PASS the page says which PC serves it and which tab holds it, in a card the panel does not cut");

    await heading(page).evaluate(() => { (window as unknown as { keptSince?: number }).keptSince = 1; });
    const loads = served;
    await page.locator(".header-files-button").click();
    const files = page.getByRole("dialog", { name: "Files", exact: true });
    await files.getByRole("button", { name: "notes.txt", exact: false }).click();
    await files.waitFor({ state: "detached" });
    await docs(page).getByText("Plain notes for the release.", { exact: true }).waitFor();
    assert.deepEqual(await tabs(page), [name, "notes.txt"], "a file takes a tab next to the page's, in the same panel");
    assert.deepEqual(await kept(), [held], "and closes no page");
    await live.shot(page, "web-panel-split-file-tab.png");
    await docs(page).getByRole("tab", { name, exact: true }).click();
    await heading(page).waitFor();
    assert.equal(await since(page), 1, "the page is the one from before, not loaded again");
    assert.equal(served, loads, "and nothing asked its server for it again");
    console.log("PASS a file opened beside the pane takes a tab next to the page's, which stays as it was");

    await tab(page, other.tab.tab_id).click();
    await docs(page).waitFor({ state: "hidden" });
    assert.deepEqual(await kept(), [held], "its own tab still holds it");
    await tab(page, pane.tab_id).click();
    await heading(page).waitFor();
    assert.equal(await since(page), 1, "the page waited with its tab: it is not loaded again");
    assert.equal(served, loads);
    assert.deepEqual(changes, [`POST ${BROWSER_PANELS_PATH}`], "nothing was opened or closed to follow the tab");
    console.log("PASS the page stays with its tab while another is in front, and is there as it was left");

    const read = answered(page, "GET");
    await page.reload();
    await page.locator(".conn-live").waitFor();
    await heading(page).waitFor();
    await read;
    await loaded(heading(page));
    await drawn(page);
    assert.deepEqual(await tabs(page), [name, "notes.txt"]);
    assert.equal(await outside(page), 0);
    assert.deepEqual(await kept(), [held], "the page a reload shows is the same panel");
    assert.deepEqual(changes, [`POST ${BROWSER_PANELS_PATH}`], "and the server, which kept it all along, was asked for nothing");
    console.log("PASS the same page stands beside its pane again after a reload, and the server is asked to keep nothing again");

    const second = await context.newPage();
    second.setDefaultTimeout(20_000);
    const errors: string[] = [];
    second.on("pageerror", (error) => errors.push(error.message));
    await second.goto(url);
    await second.locator(".conn-live").waitFor();
    await heading(second).waitFor();
    assert.deepEqual(await tabs(second), [name, "notes.txt"]);
    console.log("PASS another window of the same browser shows the page beside its pane");

    // the server hears of the close only once the first window has read its panels again: the list it reads still names the page
    const heard = Promise.withResolvers<void>();
    const closes = (address: URL): boolean => address.pathname.startsWith(BROWSER_PANELS_PATH);
    await second.route(closes, async (route) => {
      if (route.request().method() === "DELETE") await heard.promise;
      await route.continue();
    });
    const early = answered(page, "GET");
    const ended = answered(second, "DELETE");
    await docs(second).getByRole("button", { name: `Close ${name}`, exact: true }).click();
    await docs(page).locator(".web-panel-page").waitFor({ state: "detached" });
    assert.deepEqual(((await (await early).json()) as BrowserPanelList).panels.map((panel) => panel.id), [held.id], "the first window read its panels before the server heard of the close");
    await drawn(page);
    assert.deepEqual(await tabs(page), ["notes.txt"], "a list from before the close brings no closed page back");
    assert.deepEqual(await tabs(second), ["notes.txt"]);
    heard.resolve();
    assert.equal((await ended).status(), 200);
    await second.unroute(closes);
    assert.deepEqual(await kept(), [], "its tab closed it: the server keeps nothing");
    assert.deepEqual(await tabs(page), ["notes.txt"]);
    console.log("PASS closing its tab in one window ends it on the server and takes it out of the other window at once, whichever the server hears of first");

    await page.bringToFront();
    const reopened = answered(page, "POST");
    await fromPalette(page);
    await heading(page).waitFor();
    const back = (await (await reopened).json() as BrowserPanelOpened).panel;
    await heading(second).waitFor();
    assert.deepEqual(await tabs(second), ["notes.txt", name]);
    assert.deepEqual((await kept()).map((panel) => panel.id), [back.id]);
    assert.deepEqual(errors, [], "the second window: no page errors");
    await second.close();
    console.log("PASS a page opened in one window shows in the other at once");

    // another device: a browser with a storage of its own, while the first still has the page in its layout
    const fresh: { changes: string[] } = { changes: [] };
    const watched = (other: Page): Promise<void> => {
      fresh.changes = panelChangesOf(other, live.origin);
      return Promise.resolve();
    };
    await live.openPage({ width: 1440, height: 900, settings, url, waitForLive: true, timeoutMs: 20_000, checkErrors: "a browser that never showed it", beforeGoto: watched }, async ({ page: other }) => {
      const [panel] = await kept();
      assert.ok(panel);
      await heading(other).waitFor();
      await loaded(heading(other));
      await drawn(other);
      assert.deepEqual(await tabs(other), [name], "the page is placed from what the server keeps, beside the pane the server names");
      assert.equal(await outside(other), 0);
      assert.deepEqual((await kept()).map((held) => held.id), [panel.id], "and is the same panel");
      assert.equal(fresh.changes.length, 0, "which the server was not asked for again");
      console.log("PASS a browser that never showed the page places it beside its pane from what the server keeps, and asks for nothing");

      const gone = answered(other, "DELETE");
      await docs(other).getByRole("button", { name: "Close documents", exact: true }).click();
      await docs(other).waitFor({ state: "detached" });
      assert.equal((await gone).status(), 200);
      assert.deepEqual(await kept(), []);

      // the first browser still names the page in its layout, as its reload finds it in storage
      const sent = changes.length;
      const listed = answered(page, "GET");
      await page.reload();
      await page.locator(".conn-live").waitFor();
      await listed;
      await docs(page).getByRole("tab", { name, exact: true }).waitFor({ state: "detached" });
      assert.deepEqual(await tabs(page), ["notes.txt"], "the page another device closed leaves the layout of a browser that still had it");
      assert.deepEqual(changes.slice(sent), [], "and nothing is sent to bring it back");
      assert.deepEqual(await kept(), [], "the server keeps nothing of it");
      const again = answered(other, "GET");
      await other.reload();
      await other.locator(".conn-live").waitFor();
      await again;
      await drawn(other);
      assert.equal(await other.locator(".web-panel").count(), 0, "and the device that closed it does not see it again");
      assert.deepEqual(await kept(), []);
      console.log("PASS a page another device closed stays closed: the browser that still had it in its layout drops it on a reload and asks the server for nothing");

      for (let round = 0; round < 10; round++) {
        const asked = answered(other, "POST");
        await fromPalette(other);
        await heading(other).waitFor();
        await asked;
        const told = answered(other, "DELETE");
        await docs(other).getByRole("button", { name: "Close documents", exact: true }).click();
        await docs(other).waitFor({ state: "detached" });
        await told;
      }
      assert.deepEqual(await kept(), []);
      assert.equal(other.frames().length, 1, "no frame of a closed page is left");
      assert.equal(fresh.changes.filter((change) => change.startsWith("DELETE")).length, 11, "each close told the server once");
      const reread = answered(other, "GET");
      await other.reload();
      await other.locator(".conn-live").waitFor();
      await reread;
      await drawn(other);
      assert.equal(await other.locator(".web-panel").count(), 0, "a closed page does not come back");
      console.log("PASS ten opens and closes leave no panel, no frame and nothing to come back");
    });
  });

  await live.openPage({ phone: true, settings, url, waitForLive: true, timeoutMs: 20_000, checkErrors: "the phone page" }, async ({ page }) => {
    const opened = answered(page, "POST");
    await fromPalette(page);
    const popup = page.getByRole("dialog", { name, exact: true });
    await popup.waitFor();
    await page.frameLocator(".web-panel-page").getByRole("heading", { name: "Dev server", exact: true }).waitFor();
    await opened;
    assert.equal(await page.locator(".doc-panel").count(), 0, "a narrow window has no panel beside a pane: the page is a popup, as before");
    const ended = answered(page, "DELETE");
    await page.goBack();
    await popup.waitFor({ state: "detached" });
    await ended;
    assert.deepEqual(await kept(), [], "Back closed the popup, and its tab let go of the panel");
    console.log("PASS a narrow window still shows the page as a popup, and Back ends it");
  });
});
