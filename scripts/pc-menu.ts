import type { Locator, Page } from "playwright-core";

import { pressWitness } from "./press-witness.ts";

export const pcHeaderOf = (page: Page, pc: string): Locator => page.locator(`section.machine-group[aria-label="PC ${pc}"] .machine-header`);

/**
 * Opens a PC's menu the way its device can: a right click with a mouse, a press held on the name under a finger
 * (in a touch context; held until the menu shows, so its lift sends nothing to the row), or Shift+F10 with the
 * focus on the title. Answers the menu: a popover (.row-menu), or a sheet (.row-sheet) at a phone's width.
 */
export async function openPcMenu(header: Locator, how: "right-click" | "hold" | "keys" = "right-click"): Promise<Locator> {
  const page = header.page();
  const menu = page.locator(".row-menu, .row-sheet");
  await header.scrollIntoViewIfNeeded();
  if (how === "hold") {
    const box = await header.locator(".machine-name").boundingBox();
    if (box === null) throw new Error("the PC's name is not on screen to hold");
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    const told = await pressWitness(page);
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await menu.waitFor().catch(async (error: unknown) => {
        const now = await header.locator(".machine-name").boundingBox({ timeout: 1_000 }).catch(() => null);
        throw new Error(`The menu did not open for a hold at ${JSON.stringify(point)}; the name is now at ${JSON.stringify(now)}; ${await told()}`, { cause: error });
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally { await cdp.detach(); }
  } else if (how === "keys") {
    await header.locator("button.machine-title").focus();
    await page.keyboard.press("Shift+F10");
  } else await header.click({ button: "right" });
  await menu.waitFor();
  return menu;
}

export const pcMenuItems = (menu: Locator): Promise<(string | null)[]> => menu.locator("[data-item]").evaluateAll((items) => items.map((item) => item.getAttribute("data-item")));
