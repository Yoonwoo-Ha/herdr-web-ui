/** Usage: bun scripts/sidebar-multi-pc-demo-regression.ts [--before] (UI_EVIDENCE_DIR saves PNGs). */
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { withDemoBrowser } from "./demo-browser.ts";
import { desktopBridge, desktopTransport, offlinePcs, onlinePcs, seedDesktopAccount } from "./sidebar-multi-pc-fixture.ts";

const before = process.argv.includes("--before");
const scenarios = [
  { width: 1280, height: 900, touch: false },
  { width: 390, height: 844, touch: true },
] as const;
const pcGroup = (page: Page, name: string) => page.locator(`.machine-group[aria-label="PC ${name}"]`);
const foldButton = (group: Locator) => group.locator("button.machine-title[aria-expanded]");
const workspaceRows = (group: Locator) => group.locator(".workspace-select");
const offSummary = (page: Page) => page.locator(".machine-list").getByRole("button", { name: "2 PCs off", exact: true });
const press = (locator: Locator, touch: boolean) => touch ? locator.tap() : locator.click();

async function baselineReady(page: Page): Promise<void> {
  for (const { name } of onlinePcs) {
    const row = page.locator('.shell-pc[data-pc-state="on"]').filter({ hasText: name });
    await row.locator('a[href^="/s/"] .status-dot[data-state="ready"]').waitFor();
  }
  for (const name of offlinePcs) {
    const row = page.locator('.shell-pc[data-pc-state="off"]').filter({ hasText: name });
    await row.getByText("Off", { exact: true }).waitFor();
    await row.getByRole("button", { name: "Check again", exact: true }).waitFor();
  }
}

async function branchReady(page: Page, touch: boolean): Promise<void> {
  for (const pc of onlinePcs) {
    const group = pcGroup(page, pc.name);
    const fold = foldButton(group);
    await fold.waitFor();
    if (await fold.getAttribute("aria-expanded") === "false") await press(fold, touch);
    await workspaceRows(group).getByText(pc.workspaces[0], { exact: true }).waitFor();
  }
  await offSummary(page).waitFor();
}

async function checkTree(page: Page, touch: boolean): Promise<void> {
  const failures: string[] = [];
  const links = page.locator('.machine-list a[href^="/s/"]');
  for (const pc of onlinePcs) {
    const group = pcGroup(page, pc.name);
    const folds = await foldButton(group).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-expanded")));
    if (folds.length !== 1 || folds[0] !== "true") failures.push(`${pc.name}: expected one expanded fold button, found ${JSON.stringify(folds)}`);
    const labels = await workspaceRows(group).filter({ visible: true }).locator(".workspace-name").allTextContents();
    if (labels.sort().join("\n") !== [...pc.workspaces].sort().join("\n")) failures.push(`${pc.name}: visible workspaces ${JSON.stringify(labels)}, expected ${JSON.stringify(pc.workspaces)}`);
    if (await links.filter({ hasText: pc.name }).count() !== 0) failures.push(`${pc.name}: a separate /s/ link remains`);
  }
  // The collapsed offline group may retain its hidden links for when it is opened.
  const visibleLinks = await links.filter({ visible: true }).count();
  if (visibleLinks !== 0) failures.push(`expected no visible /s/ link rows, found ${visibleLinks}`);
  const offline = offSummary(page);
  const offlineCount = await offline.count();
  if (offlineCount !== 1) failures.push(`expected one “2 PCs off” row, found ${offlineCount}`);
  else if (await offline.getAttribute("aria-expanded") !== "false") failures.push("the off-PC row is not folded by default");

  // each PC's + opens a new workspace on it: a pointer shows it on the row it is over, a touch screen always
  const plusOpacity = (name: string) => pcGroup(page, name).locator(".machine-header > button.machine-new").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity));
  const firstHeader = pcGroup(page, onlinePcs[0].name).locator(".machine-header");
  if (!touch && await firstHeader.count() === 1) await firstHeader.hover();
  for (const [index, pc] of onlinePcs.entries()) {
    const shown = await plusOpacity(pc.name);
    const expected = touch || index === 0 ? "1" : "0";
    if (shown.length !== 1 || shown[0] !== expected) failures.push(`${pc.name}: expected one + at opacity ${expected}, found ${JSON.stringify(shown)}`);
  }

  const [windows] = onlinePcs;
  const selection = workspaceRows(pcGroup(page, windows.name)).filter({ hasText: windows.workspaces[1], visible: true });
  if (await selection.count() !== 1) failures.push(`${windows.name}: no workspace to select in this window`);
  else {
    const path = new URL(page.url()).pathname;
    await press(selection, touch);
    // Wait for selection, not just the absence of an immediate navigation or a click that did nothing.
    await page.waitForFunction(({ path, pcName, workspace }) =>
      location.pathname !== path || Array.from(document.querySelectorAll(".machine-group")).some((group) =>
        group.getAttribute("aria-label") === `PC ${pcName}` &&
        Array.from(group.querySelectorAll('.workspace-select[aria-current="true"] .workspace-name')).some((name) => name.textContent === workspace)),
    { path, pcName: windows.name, workspace: windows.workspaces[1] });
    const after = await page.evaluate(() => location.pathname);
    if (after !== path) failures.push(`${windows.name}: workspace selection changed pathname from ${path} to ${after}`);
  }
  assert.equal(failures.length, 0, failures.join("\n"));
}

const checks = await withDemoBrowser({
  tempPrefix: "ovis-sidebar-multi-pc-",
  prefix: "/",
  beforeTransport: desktopBridge,
  afterTransport: desktopTransport,
}, async ({ newContext, baseUrl, origin, evidence }) => {
  const failures: Error[] = [];
  for (const { width, height, touch } of scenarios) {
    const context = await newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, colorScheme: "light", reducedMotion: "reduce", deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedDesktopAccount(page, origin);
      await page.goto(baseUrl);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      if (touch) {
        await page.locator(".drawer-toggle").tap();
        await page.locator(".sidebar.is-open").waitFor();
      }
      if (before) await baselineReady(page);
      else await branchReady(page, touch);
      const host = pcGroup(page, "This PC");
      await host.getByText("Host", { exact: true }).waitFor();
      assert.equal(await workspaceRows(host).filter({ visible: true }).count(), 3, "This PC has three visible workspaces");
      // the desktop shot shows a PC's + as the pointer finds it
      if (!before && !touch) await pcGroup(page, "Windows PC").locator(".machine-header").hover();
      if (evidence !== null) {
        const path = join(evidence, `${before ? "before" : "after"}-${width}.png`);
        await page.screenshot({ path, animations: "disabled" });
        console.log(`SHOT ${path}`);
      }
      assert.deepEqual(errors, [], `${width}px: no uncaught browser errors`);
      try {
        await checkTree(page, touch);
        console.log(`PASS ${width}px: both PC trees expanded, no links, workspace selected without navigation, one folded off row`);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(error);
        console.error(`FAIL ${width}px sidebar multi-PC tree:\n${error.message}`);
      }
      assert.deepEqual(errors, [], `${width}px: no uncaught browser errors after selecting a workspace`);
    } finally {
      await context.close();
    }
  }
  return failures;
});

assert.equal(checks.length, 0, `Sidebar multi-PC tree failed at ${checks.length} viewport(s)`);
