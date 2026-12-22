import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { herdrRpc, paneMoveToNewTab, sessionSnapshot, tabRename, type TabCreateResult } from "../apps/host/herdr/client.ts";
import { TAB_MIN_WIDTH, TAB_PINNED_WIDTH } from "../apps/web/src/lib/tabOverflow.ts";
import { sidebarPinKey } from "../packages/protocol/attention.ts";
import { LOCAL_MACHINE } from "../packages/protocol/machines.ts";
import type { SharedPreferences } from "../packages/protocol/preferences.ts";
import { appContext } from "./app-context.ts";
import { gotoFirstLoad, saveEvidence, waitUntil } from "./browser-page.ts";
import { withLiveBrowser, type LiveBrowserSession } from "./live-browser-harness.ts";

// Two browsers and a phone on one Ovis server, over the isolated test herdr: a tab pinned in one is drawn pinned in
// the others without a reload, and Close other tabs and Close tabs to the right close only what they may, through the
// tab close route alone. Screenshots go to UI_EVIDENCE_DIR when it is set.
const WORKSPACE = "ovis-test-tab-pins";
const OTHER_WORKSPACE = "ovis-test-tab-pins-other";

interface Device { context: BrowserContext; page: Page; errors: string[]; closes: string[]; otherCloses: string[] }
interface Made { tabId: string; paneId: string }

async function openDevice(browser: Browser, origin: string, paneId: string, options: { viewport: { width: number; height: number }; phoneTabs?: "header" | "row" }): Promise<Device> {
  const context = await appContext(browser, { viewport: options.viewport, ...(options.phoneTabs ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript((phoneTabs) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", alertsOn: false }));
    if (phoneTabs !== null) localStorage.setItem("ovis:phone-tabs", JSON.stringify(phoneTabs));
  }, options.phoneTabs ?? null);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const device: Device = { context, page, errors: [], closes: [], otherCloses: [] };
  page.on("pageerror", (error) => device.errors.push(error.message));
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/tab/close")) device.closes.push((request.postDataJSON() as { tab_id: string }).tab_id);
    else if (/\/(?:pane|workspace)\/close$/.test(path)) device.otherCloses.push(path);
  });
  await gotoFirstLoad(page, `${origin}/?pane=${encodeURIComponent(paneId)}`, { waitFor: ".conn-live", state: "attached" });
  return device;
}

const strip = (page: Page): Locator => page.locator(".header-tabs .tab-strip");
const tabOf = (page: Page, name: string): Locator => strip(page).getByRole("tab", { name, exact: true });
const ids = (tabs: Locator): Promise<string[]> => tabs.evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset["tabId"] ?? ""));
const drawn = (page: Page): Promise<string[]> => ids(strip(page).getByRole("tab"));
const pinned = (page: Page): Promise<string[]> => ids(strip(page).locator('.tab-strip-item.is-pinned [role="tab"]'));
const openTabs = (page: Page): Promise<string[]> => ids(strip(page).locator('[role="tab"][aria-selected="true"]'));
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((value, at) => value === b[at]);
const sorted = (values: readonly string[]): string[] => [...values].sort((a, b) => a.localeCompare(b));

async function tabMenu(page: Page, name: string): Promise<Locator> {
  await tabOf(page, name).click({ button: "right" });
  const menu = page.getByRole("menu", { name, exact: true });
  await menu.waitFor();
  return menu;
}
const itemsOf = (menu: Locator): Promise<string[]> => menu.getByRole("menuitem").allTextContents();
async function choose(page: Page, tab: string, item: string): Promise<void> {
  const menu = await tabMenu(page, tab);
  await menu.getByRole("menuitem", { name: item, exact: true }).click();
  await menu.waitFor({ state: "detached" });
}
async function offered(page: Page, tab: string): Promise<string[]> {
  const menu = await tabMenu(page, tab);
  const items = await itemsOf(menu);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  return items;
}

async function sharedPins(origin: string): Promise<string[]> {
  const answer = await fetch(`${origin}/api/preferences`);
  assert.equal(answer.status, 200, "the server answers its shared preferences");
  const pins = ((await answer.json()) as SharedPreferences).settings.pinnedTabs;
  return Array.isArray(pins) ? pins as string[] : [];
}

async function checkTabPins(session: LiveBrowserSession, opened: Device[]): Promise<void> {
  const { root, browser, origin, evidence } = session;
  const cwd = join(root, "project");
  mkdirSync(cwd);
  const created = await session.createWorkspace({ cwd, label: WORKSPACE });
  const workspaceId = created.workspace.workspace_id;
  await tabRename(created.tab.tab_id, "alpha");
  const made: Record<string, Made> = { alpha: { tabId: created.tab.tab_id, paneId: created.root_pane.pane_id } };
  const addTab = async (label: string): Promise<void> => {
    const tab = await herdrRpc<TabCreateResult>("tab.create", { workspace_id: workspaceId, label, focus: false });
    made[label] = { tabId: tab.tab.tab_id, paneId: tab.root_pane.pane_id };
  };
  const id = (...labels: string[]): string[] => labels.map((label) => made[label]!.tabId);
  const inHerdr = async (): Promise<string[]> => (await sessionSnapshot()).tabs.filter((tab) => tab.workspace_id === workspaceId).map((tab) => tab.label);
  const shot = (page: Page, name: string): Promise<void> => saveEvidence(page, evidence, `tab-pins-${name}.png`, { animations: "disabled" });
  const open = async (label: string, options: Parameters<typeof openDevice>[3]): Promise<Device> => {
    const device = await openDevice(browser, origin, made[label]!.paneId, options);
    opened.push(device);
    return device;
  };
  for (const label of ["beta", "gamma", "delta", "epsilon"]) await addTab(label);

  // wide enough that the header's row draws every tab of the run: a tab left to the More list is not a tab of the row
  const first = await open("alpha", { viewport: { width: 1680, height: 900 } });
  const second = await open("alpha", { viewport: { width: 1520, height: 860 } });
  const devices = [first, second];
  const both = async (check: (page: Page) => Promise<boolean>, label: string): Promise<void> => {
    await waitUntil(() => check(first.page), `the first browser: ${label}`);
    await waitUntil(() => check(second.page), `the second browser: ${label}`);
  };
  const draws = (order: string[], pins: string[]) => async (page: Page): Promise<boolean> => same(await drawn(page), order) && same(await pinned(page), pins);
  for (const device of devices) await tabOf(device.page, "epsilon").waitFor();
  await both(draws(id("alpha", "beta", "gamma", "delta", "epsilon"), []), "draws herdr's five tabs in herdr's order, none pinned");

  const menu = await tabMenu(first.page, "gamma");
  assert.deepEqual((await itemsOf(menu)).slice(-4), ["Pin tab", "Close tab", "Close other tabs", "Close tabs to the right"], "a tab among others offers its pin, its close and both bulk closes");
  await shot(first.page, "desktop-menu");
  await menu.getByRole("menuitem", { name: "Pin tab", exact: true }).click();
  await both(draws(id("gamma", "alpha", "beta", "delta", "epsilon"), id("gamma")), "draws the tab pinned in the first browser first, with no reload");
  assert.equal((await sharedPins(origin)).length, 1, "the server's shared preferences hold the pin");
  for (const device of devices) {
    const chip = (await strip(device.page).locator(".tab-strip-item.is-pinned").boundingBox())!;
    const full = (await strip(device.page).locator(".tab-strip-item:not(.is-pinned)").first().boundingBox())!;
    assert.ok(chip.width >= TAB_PINNED_WIDTH && chip.width < TAB_PINNED_WIDTH + 8, `a pinned tab is as narrow as its icon and status need: ${chip.width}px`);
    assert.ok(full.width >= TAB_MIN_WIDTH, `a tab that is not pinned keeps a full tab's width: ${full.width}px`);
    assert.ok((await tabOf(device.page, "gamma").locator(".tab-strip-label").boundingBox())!.width <= 1, "the pinned tab draws no name");
    assert.match(await tabOf(device.page, "gamma").getAttribute("title") ?? "", /gamma/, "its name is still its tooltip");
    assert.equal(await strip(device.page).locator(".tab-strip-item.is-pinned .tab-strip-agent svg").count(), 1, "a pinned shell tab draws the shell's icon");
  }
  await shot(first.page, "desktop-pinned");
  await shot(second.page, "second-browser-pinned");

  await choose(second.page, "delta", "Pin tab");
  await both(draws(id("gamma", "delta", "alpha", "beta", "epsilon"), id("gamma", "delta")), "draws the pin made in the second browser too, both pins in herdr's order");
  assert.equal((await sharedPins(origin)).length, 2, "the server holds both browsers' pins");

  const lastPinned = await offered(first.page, "delta");
  assert.ok(lastPinned.includes("Move tab left") && !lastPinned.includes("Move tab right"), "the last pinned tab moves only among the pinned");
  assert.ok(!(await offered(first.page, "alpha")).includes("Move tab left"), "the first tab after the pinned ones does not move among them");
  await choose(first.page, "delta", "Move tab left");
  await both(draws(id("delta", "gamma", "alpha", "beta", "epsilon"), id("delta", "gamma")), "draws the pinned tabs in their new order");
  assert.deepEqual(await inHerdr(), ["alpha", "beta", "delta", "gamma", "epsilon"], "herdr moved the tab in its own order, beside its pinned neighbour");
  await waitUntil(async () => await strip(first.page).getAttribute("aria-busy") === "false", "the move is acknowledged");

  await first.page.keyboard.press("ControlOrMeta+Shift+BracketLeft");
  await waitUntil(async () => same(await openTabs(first.page), id("gamma")), "Previous tab opens the tab drawn before the open one, a pinned tab, where herdr's order has none before it");
  await first.page.keyboard.press("ControlOrMeta+Shift+BracketRight");
  await waitUntil(async () => same(await openTabs(first.page), id("alpha")), "Next tab opens the tab drawn after the pinned ones");

  const dragged = (await tabOf(first.page, "beta").boundingBox())!;
  const overPinned = (await tabOf(first.page, "delta").boundingBox())!;
  await first.page.mouse.move(dragged.x + dragged.width / 2, dragged.y + dragged.height / 2);
  await first.page.mouse.down();
  await first.page.mouse.move(overPinned.x + 2, overPinned.y + overPinned.height / 2, { steps: 8 });
  await first.page.mouse.up();
  await both(draws(id("delta", "gamma", "beta", "alpha", "epsilon"), id("delta", "gamma")), "draws a tab dropped over the pinned ones first among the tabs that are not pinned");
  assert.deepEqual(await inHerdr(), ["beta", "alpha", "delta", "gamma", "epsilon"], "herdr moved it before the first tab that is not pinned, and moved no pinned tab");
  await waitUntil(async () => await strip(first.page).getAttribute("aria-busy") === "false", "the drop is acknowledged");

  await herdrRpc("pane.report_agent", { pane_id: made["epsilon"]!.paneId, source: "manual", agent: "claude", state: "working" });
  await strip(first.page).locator(`[data-tab-id=${JSON.stringify(made["epsilon"]!.tabId)}] .tab-strip-dot[data-status="working"]`).waitFor();
  const question = first.page.getByRole("alertdialog");
  await choose(first.page, "beta", "Close other tabs");
  await question.waitFor();
  const asked = await question.locator("p").first().textContent() ?? "";
  assert.match(asked, /2/, "one question says how many tabs close");
  assert.match(asked, /1/, "and how many of them hold an agent: herdr tells this one's status and names no agent for it");
  await shot(first.page, "desktop-question");
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  await question.waitFor({ state: "detached" });
  assert.deepEqual(first.closes, [], "a no closes nothing");
  assert.equal((await inHerdr()).length, 5, "herdr still has every tab");
  await choose(first.page, "beta", "Close other tabs");
  await question.getByRole("button", { name: "Close 2 tabs", exact: true }).click();
  await waitUntil(async () => same(await inHerdr(), ["beta", "delta", "gamma"]), "herdr closed the two tabs that were neither pinned nor the menu's own");
  assert.deepEqual(sorted(first.closes), sorted(id("alpha", "epsilon")), "each closed tab was asked of the tab close route, once");
  await both(draws(id("delta", "gamma", "beta"), id("delta", "gamma")), "keeps both pinned tabs after Close other tabs");
  await waitUntil(async () => same(await openTabs(first.page), id("beta")), "the tab that stayed is open in place of the open tab that closed");

  // a tab that comes while a tab's menu is open is none of the tabs its bulk close was offered over
  await addTab("zeta");
  await tabOf(first.page, "zeta").waitFor();
  const stillOpen = await tabMenu(first.page, "beta");
  await addTab("eta");
  await strip(first.page).locator(`[data-tab-id=${JSON.stringify(made["eta"]!.tabId)}]`).waitFor();
  await stillOpen.getByRole("menuitem", { name: "Close tabs to the right", exact: true }).click();
  await question.getByRole("button", { name: "Close tab", exact: true }).click();
  await waitUntil(async () => same(await inHerdr(), ["beta", "delta", "gamma", "eta"]), "Close tabs to the right closed the one tab that was there when the menu opened");
  assert.deepEqual(first.closes.slice(2), id("zeta"), "the tab that came while the menu was open was never asked to close");

  await first.page.keyboard.press("ControlOrMeta+Shift+k");
  const palette = first.page.getByRole("dialog", { name: "Command palette", exact: true });
  await palette.getByRole("searchbox", { name: "Search panes and actions", exact: true }).fill("Close tabs to the right");
  await palette.getByRole("option", { name: "Close tabs to the right", exact: true }).click();
  await question.waitFor();
  assert.equal(first.closes.length, 3, "the command palette's bulk close asks first too, though the tab holds a shell alone");
  await question.getByRole("button", { name: "Close tab", exact: true }).click();
  await waitUntil(async () => same(await inHerdr(), ["beta", "delta", "gamma"]), "the command palette's Close tabs to the right closed the tab drawn after the open tab");
  assert.deepEqual(first.closes.slice(3), id("eta"), "only the tab to the right was asked to close");
  await both(draws(id("delta", "gamma", "beta"), id("delta", "gamma")), "keeps the pinned tabs after Close tabs to the right");
  const onlyPinnedLeft = await offered(first.page, "beta");
  assert.ok(!onlyPinnedLeft.includes("Close other tabs") && !onlyPinnedLeft.includes("Close tabs to the right"), "no bulk close is offered where only pinned tabs are left");

  for (const label of ["theta", "iota"]) await addTab(label);
  await tabOf(first.page, "iota").waitFor();
  const locked = sidebarPinKey(LOCAL_MACHINE, made["theta"]!.paneId);
  const saved = await fetch(`${origin}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: { agentLocks: true, lockedAgents: [locked] }, pins: [locked] }) });
  assert.equal(saved.status, 200, "the lock is saved in the shared preferences");
  await waitUntil(async () => !(await offered(first.page, "theta")).includes("Close tab"), "the first browser takes the lock: the locked agent's tab offers no Close");
  await choose(first.page, "beta", "Close other tabs");
  await question.getByRole("button", { name: "Close tab", exact: true }).click();
  await waitUntil(async () => same(await inHerdr(), ["beta", "delta", "gamma", "theta"]), "herdr closed the one tab that was neither pinned nor holding a locked agent");
  assert.deepEqual(first.closes.slice(4), id("iota"), "the tab holding a locked agent was never asked to close");

  await choose(second.page, "gamma", "Unpin tab");
  await both(draws(id("delta", "beta", "gamma", "theta"), id("delta")), "draws the tab unpinned in the second browser back in herdr's order");
  await choose(second.page, "delta", "Close tab");
  const pinnedQuestion = second.page.getByRole("alertdialog");
  await pinnedQuestion.waitFor();
  assert.equal((await inHerdr()).length, 4, "a pinned tab's own Close asks before it closes anything");
  await pinnedQuestion.getByRole("button", { name: "Close tab", exact: true }).click();
  await waitUntil(async () => same(await inHerdr(), ["beta", "gamma", "theta"]), "a pinned tab closes by its own Close, once its question is answered");
  await waitUntil(async () => (await sharedPins(origin)).length === 0, "the closed tab's pin leaves the shared preferences");
  await addTab("kappa");
  for (const device of devices) await tabOf(device.page, "kappa").waitFor();
  await both(draws(id("beta", "gamma", "theta", "kappa"), []), "draws a tab made after the pinned one closed with no pin");
  for (const device of devices) assert.deepEqual(device.otherCloses, [], "no pane or workspace close was asked: every close went through the tab's own route");

  await choose(first.page, "gamma", "Pin tab");
  await both(draws(id("gamma", "beta", "theta", "kappa"), id("gamma")), "draws the pin made for the phone");
  const phone = await open("beta", { viewport: { width: 390, height: 844 }, phoneTabs: "header" });
  await phone.page.locator(".app-header .header-tabs-sheet").tap();
  const list = phone.page.getByRole("dialog", { name: `Tabs of ${WORKSPACE}`, exact: true });
  await list.waitFor();
  const rows = await list.locator(".row-sheet-item .row-sheet-label").allTextContents();
  assert.deepEqual(rows.slice(0, 4), ["gamma", "beta", "theta", "kappa"], "a phone's tab list holds the pinned tab first");
  assert.ok(rows.includes("Pin tab") && rows.includes("Close other tabs"), "and the open tab's pin and bulk close");
  await shot(phone.page, "phone-list");
  await list.getByRole("button", { name: "Pin tab", exact: true }).tap();
  await both(draws(id("beta", "gamma", "theta", "kappa"), id("beta", "gamma")), "draws the pin made on the phone");

  const row = await open("theta", { viewport: { width: 390, height: 844 }, phoneTabs: "row" });
  const chips = row.page.locator(".tab-strip-item.is-pinned");
  await waitUntil(async () => await chips.count() === 2, "a phone's tab row draws both pinned tabs");
  assert.deepEqual(await ids(row.page.locator('.tab-strip [role="tab"]')), id("beta", "gamma", "theta", "kappa"), "the row holds the pinned tabs first");
  for (const chip of await chips.all()) {
    const box = (await chip.boundingBox())!;
    assert.ok(box.width >= TAB_PINNED_WIDTH && box.height >= TAB_PINNED_WIDTH, `a pinned tab on a phone is a finger's target: ${box.width}x${box.height}`);
    assert.ok(box.width < TAB_PINNED_WIDTH + 8, `and no wider than its icon needs: ${box.width}px`);
  }
  await shot(row.page, "phone-row");

  // herdr itself moves a pinned tab to another workspace, as its own window or an older Ovis would: the tab and its
  // pane get new ids, no browser is told to carry the pin, and every browser still draws the tab pinned there
  const other = await session.createWorkspace({ cwd, label: OTHER_WORKSPACE });
  const pinsBefore = await sharedPins(origin);
  const moved = (await paneMoveToNewTab(made["gamma"]!.paneId, other.workspace.workspace_id, "gamma")).pane;
  assert.notEqual(moved.tab_id, made["gamma"]!.tabId, "herdr gives the moved tab a new id");
  await both(draws(id("beta", "theta", "kappa"), id("beta")), "draws the row the pinned tab left without it");
  await second.page.goto(`${origin}/?pane=${encodeURIComponent(moved.pane_id)}`);
  await second.page.locator(".conn-live").waitFor({ state: "attached" });
  await waitUntil(async () => same(await pinned(second.page), [moved.tab_id]), "a browser that opens the tab's new workspace draws it pinned there");
  assert.equal((await drawn(second.page))[0], moved.tab_id, "and first in that workspace's row");
  assert.deepEqual(await sharedPins(origin), pinsBefore, "the move wrote nothing to the shared pins");

  for (const device of opened) assert.deepEqual(device.errors, [], "no page error");
  console.log("PASS a tab pinned in one browser is drawn first and narrow in the other and on a phone with no reload, pins move only among themselves and go with a tab to another workspace, a pinned tab's Close asks first, and Close other tabs and Close tabs to the right ask each time, keep pinned tabs, a locked agent's tab and a tab that came while their menu was open, and close through the tab route alone");
}

await withLiveBrowser({ tempPrefix: "ovis-tab-pins-", cleanupLabel: "Tab pins regression" }, async (session) => {
  const opened: Device[] = [];
  try {
    await checkTabPins(session, opened);
  } catch (error) {
    for (const [at, device] of opened.entries()) await saveEvidence(device.page, session.evidence, `tab-pins-failure-${at + 1}.png`).catch(() => undefined);
    throw error;
  } finally {
    for (const device of opened) await device.context.close().catch(() => undefined);
  }
});
