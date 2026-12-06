/**
 * The connection map of Settings → PCs & devices in a real browser, in its place on the page and opened over the app:
 * a node a press picks keeps the keyboard and draws no ring, and a node the keyboard reaches by Tab draws the ring the
 * map's own button draws. Only a browser can say the first: Chromium's own sheet for SVG rings whatever holds the
 * focus, however it took it (`:focus`), and no DOM a unit test runs in carries a browser's sheet.
 *
 * The real client over the demo's fixture transport and its three devices (`?demo_devices=list`), in a disposable
 * loopback copy; no herdr session is opened. A PC's window (1440, a mouse) and a phone (390, touch).
 */
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { withDemoBrowser } from "./demo-browser.ts";
import { sheetRisen } from "./settings-page.ts";

const CASES = [
  { name: "a PC's window", width: 1440, height: 900, phone: false },
  { name: "a phone", width: 390, height: 844, phone: true },
] as const;

interface Focus { active: boolean; focusVisible: boolean; outline: string }
const NO_RING: Focus = { active: true, focusVisible: false, outline: "none" };

const focusOf = (target: Locator): Promise<Focus> => target.evaluate((node) => {
  const style = getComputedStyle(node);
  return {
    active: document.activeElement === node,
    focusVisible: node.matches(":focus-visible"),
    outline: style.outlineStyle === "none" ? "none" : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}, offset ${style.outlineOffset}`,
  };
});

/**
 * One drawing of the map: its card on the page, or the map over the app. Tab reaches the two buttons above the
 * drawing (Agents & motion, then Open map or Close) and then the first node.
 */
async function check(page: Page, surface: Locator, where: string, phone: boolean, pick: number): Promise<void> {
  await surface.locator("[data-orbit-node]").first().waitFor();
  const ids = await surface.locator("[data-orbit-node]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-orbit-node")));
  assert.equal(ids.length, 3, `${where}: the demo's three devices are drawn`);
  const node = (index: number): Locator => surface.locator(`[data-orbit-node="${ids[index]}"]`);

  const picked = node(pick);
  if (phone) await picked.tap(); else await picked.click();
  await surface.locator(`[data-orbit-node="${ids[pick]}"][aria-pressed="true"]`).waitFor();
  assert.deepEqual(await focusOf(picked), NO_RING, `${where}: a node a press picked keeps the keyboard and draws no ring`);

  // a finger's drag gives no node the keyboard; a mouse's press does, before it moves
  if (!phone) {
    const dragged = node(2);
    await dragged.scrollIntoViewIfNeeded();
    const circle = (await dragged.locator(".relay-orbit-node-ring").boundingBox())!;
    const at = { x: circle.x + circle.width / 2, y: circle.y + circle.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 48, at.y + 12, { steps: 6 });
    assert.deepEqual(await focusOf(dragged), NO_RING, `${where}: a node the mouse holds draws no ring`);
    await page.mouse.up();
    assert.deepEqual(await focusOf(dragged), NO_RING, `${where}: a node the mouse dragged and let go draws no ring`);
    assert.equal(await dragged.getAttribute("aria-pressed"), "false", `${where}: a drag picks nothing`);
  }

  const buttons = surface.locator(".relay-orbit-actions button");
  await buttons.first().focus();
  await page.keyboard.press("Tab");
  const ring = await focusOf(buttons.nth(1));
  assert.ok(ring.active && ring.focusVisible && ring.outline !== "none", `${where}: Tab reaches the map's button with a ring: ${JSON.stringify(ring)}`);
  await page.keyboard.press("Tab");
  assert.deepEqual(await focusOf(node(0)), ring, `${where}: a node the keyboard reaches draws the ring the map's button draws`);
}

await withDemoBrowser({ tempPrefix: "ovis-relay-orbit-map-demo-" }, async ({ newContext, baseUrl }) => {
  for (const { name, width, height, phone } of CASES) {
    const context = await newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    try {
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" })));
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}?settings=devices&demo_devices=list`);
      await page.locator(".settings-dialog").waitFor();
      await sheetRisen(page);

      await check(page, page.locator('[data-testid="relay-orbit-map"]'), "on the page", phone, 0);
      const opener = page.locator('[data-testid="relay-orbit-open"]');
      if (phone) await opener.tap(); else await opener.click();
      const over = page.locator('[data-testid="relay-orbit-fullscreen"]');
      await check(page, over, "over the app", phone, 1);
      await page.keyboard.press("Escape");
      await over.waitFor({ state: "detached" });
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}px ${name}: a node a press picked draws no ring, and one the keyboard reaches draws the app's, on the page and over the app`);
    } finally {
      await context.close();
    }
  }
});
