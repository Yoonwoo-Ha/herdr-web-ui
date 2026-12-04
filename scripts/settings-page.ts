import type { Locator, Page } from "playwright-core";

/**
 * Waits for a sheet (Settings by default, or the palette) to finish rising: on a phone it rises from
 * the bottom edge, and a click aimed at it while it rises lands where its control was, not where it
 * is (on a loaded runner, the X's click landed on Settings' header under it, and Settings stayed open).
 */
export async function sheetRisen(page: Page, selector = ".settings-dialog"): Promise<void> {
  await page.waitForFunction((selector) => document.querySelector(selector)?.getAnimations().length === 0, selector);
}

/**
 * Presses a control in Settings once the press can reach it. A settings row the pointer rests on shows its help
 * sentence, which can lie over a control outside that row (a long one in Korean or Japanese, on Back to settings or
 * a button below); a pointer going to the control leaves the row, which hides the sentence, so the pointer goes
 * there first; the click then re-finds the control and retries its hit test until nothing lies over it.
 */
export async function pressInSettings(control: Locator): Promise<void> {
  await control.hover({ force: true });
  await control.click();
}

export async function openSettingsPage(page: Page, name: string, backName = "Back to settings"): Promise<void> {
  const dialog = page.locator(".settings-dialog");
  await dialog.waitFor();
  await sheetRisen(page);
  const tab = dialog.getByRole("tab", { name, exact: true });
  if (await tab.count() === 0) await pressInSettings(dialog.getByRole("button", { name: backName, exact: true }));
  await pressInSettings(tab);
  const panel = dialog.getByRole("tabpanel", { name, exact: true });
  await panel.waitFor();
  await openSettingsFolds(page);
}

export async function openSettingsFolds(page: Page): Promise<void> {
  // Settings arrives in its own chunk: a page opened by the address (?settings=) is drawn after the app is live
  await page.locator(".settings-body:not([hidden])").first().waitFor();
  const closed = page.locator(".settings-body:not([hidden]) details.settings-fold:not([open]) > summary");
  while (await closed.count() > 0) await closed.first().click();
}

/**
 * One side of Appearance's theme strip: the strip shows the mode in use, and one button beside it (Show dark themes or
 * Show light themes) shows the other mode's themes.
 */
export function themeSide(page: Page, side: "dark" | "light") {
  const cards = page.getByRole("radiogroup", { name: side === "dark" ? "Dark theme" : "Light theme", exact: true });
  const switchTo = async (): Promise<void> => {
    const show = page.getByRole("button", { name: side === "dark" ? "Show dark themes" : "Show light themes", exact: true });
    await cards.or(show).first().waitFor();
    if (await cards.count() === 0) await show.click();
    await cards.waitFor();
  };
  return {
    async selectOption(id: string): Promise<void> {
      await switchTo();
      await cards.locator(`[data-theme-card="${id}"]`).click();
      await cards.locator(`[data-theme-card="${id}"][aria-checked="true"]`).waitFor();
    },
    async inputValue(): Promise<string> {
      await switchTo();
      return (await cards.locator('[role="radio"][aria-checked="true"]').getAttribute("data-theme-card")) ?? "";
    },
    async listed(): Promise<string[]> {
      await switchTo();
      return cards.locator("[data-theme-card]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-theme-card") ?? ""));
    },
  };
}
