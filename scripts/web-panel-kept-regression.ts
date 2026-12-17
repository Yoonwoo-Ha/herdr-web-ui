/**
 * A page this PC serves on its own localhost, opened from a pane, is the browser panel of that pane's tab
 * (packages/protocol/browser-panel.ts). The server keeps it: the same page stays through a dropped connection, comes
 * back after a reload and shows in a window opened anew, with nothing opened again. It follows its tab, says which
 * PC serves it and which tab holds it, and ends on the server when its tab closes it, in the header or with Back.
 * Run under `bun run check run --build bun scripts/web-panel-kept-regression.ts`.
 */
import assert from "node:assert/strict";
import type { Page, WebSocketRoute } from "playwright-core";
import { tabCreate } from "../apps/host/herdr/client.ts";
import { BROWSER_PANELS_PATH, type BrowserPanel, type BrowserPanelList, type BrowserPanelOpened } from "../packages/protocol/browser-panel.ts";
import type { MachineRoster } from "../packages/protocol/machines.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

const DEV_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Dev server</title></head>
<body><h1>Dev server</h1><p>A page served on this PC's own localhost.</p></body></html>`;
const LABEL = "ovis-test-web-panel-kept";

/** every request the page makes about panels that changes one, as `METHOD path` */
function changesOf(page: Page, origin: string): string[] {
  const changes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname.startsWith(BROWSER_PANELS_PATH) && request.method() !== "GET") changes.push(`${request.method()} ${url.pathname}`);
  });
  return changes;
}

const answered = (page: Page, method: string, path = BROWSER_PANELS_PATH) =>
  page.waitForResponse((response) => response.request().method() === method && new URL(response.url()).pathname.startsWith(path));

/** past the effects of what the page just heard: two frames drawn */
const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));

await withLiveBrowser({ tempPrefix: "ovis-web-panel-kept-" }, async (live) => {
  let served = 0;
  using dev = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { served += 1; return new Response(DEV_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } }); } });
  const created = await live.createWorkspace({ cwd: live.root, label: LABEL });
  const pane = created.root_pane;
  const other = await tabCreate({ workspaceId: created.workspace.workspace_id, cwd: live.root });
  const address = `http://localhost:${dev.port}/`;
  const framed = `http://127.0.0.1:${dev.port}/`;
  const url = `${live.origin}/?pane=${encodeURIComponent(pane.pane_id)}`;
  const settings = { language: "en", webLinks: "panel" };
  const kept = async (): Promise<BrowserPanel[]> => (await (await fetch(`${live.origin}${BROWSER_PANELS_PATH}`)).json() as BrowserPanelList).panels;
  const ask = async (method: string, path: string, body?: unknown): Promise<{ status: number; code: string | undefined }> => {
    const response = await fetch(`${live.origin}${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const answer = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    return { status: response.status, code: answer?.error?.code };
  };
  const pc = (await (await fetch(`${live.origin}/api/machines`)).json() as MachineRoster).machines.find((machine) => machine.id === "local")!.name;
  const tab = (page: Page, tabId: string) => page.locator(`.tab-strip [role="tab"][data-tab-id="${tabId}"]`);
  const heading = (page: Page) => page.frameLocator(".web-panel-page").getByRole("heading", { name: "Dev server", exact: true });
  const facts = (page: Page) => page.getByRole("region", { name: "About this page", exact: true });
  const fromPalette = async (page: Page): Promise<void> => {
    await page.keyboard.press("ControlOrMeta+Shift+K");
    const search = page.getByRole("dialog", { name: "Command palette" }).getByRole("searchbox", { name: "Search panes and actions", exact: true });
    await search.fill(`localhost:${dev.port}`);
    await page.getByRole("option", { name: `Open localhost:${dev.port}`, exact: true }).waitFor();
    await search.press("Enter");
  };

  const wire: { socket?: WebSocketRoute; admit: boolean } = { admit: true };
  const routed = (page: Page): Promise<void> => page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
    if (!wire.admit) { void route.close(); return; }
    route.connectToServer();
    wire.socket = route;
  });
  let panel: BrowserPanel | undefined;
  await live.openPage({ width: 1440, height: 900, settings, url, waitForLive: true, timeoutMs: 20_000, checkErrors: "the wide page", beforeGoto: routed }, async ({ page }) => {
    const changes = changesOf(page, live.origin);
    const opened = answered(page, "POST");
    await fromPalette(page);
    await heading(page).waitFor();
    const held = (await (await opened).json() as BrowserPanelOpened).panel;
    panel = held;
    assert.deepEqual({ machine_id: held.machine_id, url: held.url, runs_in: held.runs_in, profile: held.profile }, { machine_id: "local", url: address, runs_in: "viewer", profile: "viewer" });
    assert.deepEqual(held.owners.map((owner) => [owner.tab_id, owner.pane_id]), [[pane.tab_id, pane.pane_id]], "the tab of the pane it was opened from holds it");
    assert.deepEqual(await kept(), [held]);
    assert.equal(await page.locator(".web-panel-page").getAttribute("src"), framed);
    assert.equal(await page.getByRole("dialog").count(), 0, "a wide window docks the page beside the pane");
    console.log("PASS a page opened from a pane is kept by the server as the panel of that pane's tab");

    await page.getByRole("button", { name: "About this page", exact: true }).click();
    await facts(page).waitFor();
    const said = await facts(page).innerText();
    assert.ok(said.includes(pc), `the card names the PC that serves the page (${pc}): ${said}`);
    assert.ok(said.includes(LABEL), `the card names the tab that holds it by its workspace (${LABEL}): ${said}`);
    await live.shot(page, "web-panel-kept-details-wide.png");
    await page.keyboard.press("Escape");
    await facts(page).waitFor({ state: "detached" });
    assert.equal(await page.locator(".web-panel-page").count(), 1, "Escape closes the card, not the page");
    console.log("PASS the panel says which PC serves it and which tab holds it");

    const loads = served;
    await heading(page).evaluate(() => { (window as unknown as { keptSince?: number }).keptSince = 1; });
    wire.admit = false;
    await wire.socket!.close();
    await page.waitForFunction(() => document.querySelector(".conn-live") === null);
    assert.equal(await page.locator(".web-panel-page").count(), 1, "the page stays while the connection is down");
    const read = answered(page, "GET");
    wire.admit = true;
    await page.locator(".conn-live").waitFor();
    await read;
    await drawn(page);
    assert.equal(await heading(page).evaluate(() => (window as unknown as { keptSince?: number }).keptSince), 1, "the page in the frame is the one from before, not loaded again");
    assert.equal(served, loads, "and nothing asked its server for it again");
    assert.deepEqual(await kept(), [held]);
    console.log("PASS the same page stays through a dropped connection");

    await tab(page, other.tab.tab_id).click();
    await page.locator(".web-panel").waitFor({ state: "detached" });
    assert.deepEqual(await kept(), [held], "its own tab still holds it");
    await tab(page, pane.tab_id).click();
    await heading(page).waitFor();
    assert.deepEqual(changes, [`POST ${BROWSER_PANELS_PATH}`], "nothing was opened or closed to follow the tab");
    console.log("PASS the panel leaves the window with its tab and is back with it");

    await page.reload();
    await page.locator(".conn-live").waitFor();
    await heading(page).waitFor();
    assert.equal(await page.locator(".web-panel-page").getAttribute("src"), framed);
    assert.deepEqual(await kept(), [held]);
    console.log("PASS the same page shows again after a reload");
  });
  assert.ok(panel);
  const closedId = panel.id;

  const anew: { changes: string[]; read?: Promise<unknown> } = { changes: [] };
  const watched = (page: Page): Promise<void> => {
    anew.changes = changesOf(page, live.origin);
    anew.read = answered(page, "GET");
    return Promise.resolve();
  };
  await live.openPage({ width: 1440, height: 900, settings, url: `${live.origin}/?pane=${encodeURIComponent(other.root_pane.pane_id)}`, waitForLive: true, timeoutMs: 20_000, checkErrors: "the window opened anew", beforeGoto: watched }, async ({ page }) => {
    const { changes } = anew;
    await anew.read;
    await drawn(page);
    assert.equal(await page.locator(".web-panel").count(), 0, "a window in front of another tab shows none");
    await tab(page, pane.tab_id).click();
    await heading(page).waitFor();
    assert.equal(await page.locator(".web-panel-page").getAttribute("src"), framed);
    assert.deepEqual(changes, [], "the window shows what the server keeps, and opens nothing");
    console.log("PASS a window opened anew shows the panel its tab already has");

    const closed = answered(page, "DELETE");
    await page.getByRole("button", { name: "Close page", exact: true }).click();
    await page.locator(".web-panel").waitFor({ state: "detached" });
    assert.equal((await closed).status(), 200);
    assert.deepEqual(await kept(), [], "its last owner closed it: the server keeps nothing");
    assert.deepEqual(await ask("GET", `${BROWSER_PANELS_PATH}/${closedId}`), { status: 404, code: "browser_panel_closed" });
    assert.deepEqual(await ask("POST", `${BROWSER_PANELS_PATH}/${closedId}/display`), { status: 404, code: "browser_panel_closed" });
    assert.deepEqual(await ask("POST", BROWSER_PANELS_PATH, { pane_id: pane.pane_id, url: "http://192.168.0.9:5173/" }), { status: 400, code: "browser_wrong_pc" });
    assert.deepEqual(await ask("POST", BROWSER_PANELS_PATH, { pane_id: pane.pane_id, url: address, profile: "work" }), { status: 403, code: "browser_profile_not_shared" });
    assert.deepEqual(await kept(), [], "a refusal keeps nothing");
    console.log("PASS closing it ends it on the server, and a closed panel, another computer's address and a profile not shared are refused");

    for (let round = 0; round < 10; round++) {
      const opened = answered(page, "POST");
      await fromPalette(page);
      await heading(page).waitFor();
      await opened;
      const ended = answered(page, "DELETE");
      await page.getByRole("button", { name: "Close page", exact: true }).click();
      await page.locator(".web-panel").waitFor({ state: "detached" });
      await ended;
    }
    assert.deepEqual(await kept(), []);
    assert.equal(page.frames().length, 1, "no frame of a closed page is left");
    const read = answered(page, "GET");
    await page.reload();
    await page.locator(".conn-live").waitFor();
    await read;
    await drawn(page);
    assert.equal(await page.locator(".web-panel").count(), 0, "a closed page does not come back");
    console.log("PASS ten opens and closes leave no panel and no frame");
  });

  await live.openPage({ phone: true, settings, url, waitForLive: true, timeoutMs: 20_000, checkErrors: "the phone page" }, async ({ page }) => {
    const opened = answered(page, "POST");
    await fromPalette(page);
    const popup = page.getByRole("dialog", { name: `127.0.0.1:${dev.port}`, exact: true });
    await popup.waitFor();
    await heading(page).waitFor();
    const held = (await (await opened).json() as BrowserPanelOpened).panel;
    await page.getByRole("button", { name: "About this page", exact: true }).click();
    await facts(page).waitFor();
    const box = (await facts(page).boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= 390, `the card fits the phone's width: ${JSON.stringify(box)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no sideways scroll");
    await live.shot(page, "web-panel-kept-details-phone.png");
    await page.keyboard.press("Escape");
    await facts(page).waitFor({ state: "detached" });
    assert.equal(await popup.count(), 1, "Escape closes the card first, and the popup stays");

    await page.reload();
    await page.locator(".conn-live").waitFor();
    await heading(page).waitFor();
    assert.deepEqual((await kept()).map((kept) => kept.id), [held.id], "the popup a reload shows again is the same panel");
    const ended = answered(page, "DELETE");
    await page.goBack();
    await popup.waitFor({ state: "detached" });
    await ended;
    assert.deepEqual(await kept(), [], "Back closed the popup, and its tab let go of the panel");
    console.log("PASS a phone's popup is the tab's panel too, and Back ends it");
  });
});
