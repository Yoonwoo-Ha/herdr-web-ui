import assert from "node:assert/strict";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";

const EVIDENCE = process.env.UI_EVIDENCE_DIR;

/**
 * Forced colors repaint every border alike: the line under a search row must still tell a focused field from one at
 * rest, and nothing under the row may move with it. `row` holds the focused field; `rest` takes the focus from it.
 */
export async function assertSearchFocusLine(page: Page, row: Locator, rest: Locator, what: string): Promise<void> {
  await page.emulateMedia({ forcedColors: "active" });
  const read = (): Promise<{ focused: boolean; line: string; below: number }> => row.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focused: element.querySelector("input")!.matches(":focus-visible"),
      line: `${style.borderBottomWidth} ${style.borderBottomColor}`,
      below: element.nextElementSibling!.getBoundingClientRect().top - element.getBoundingClientRect().top,
    };
  });
  const shot = async (state: string): Promise<void> => {
    if (EVIDENCE) await page.screenshot({ path: join(EVIDENCE, `${what.replace(/\W+/g, "-")}-${state}.png`), animations: "disabled" });
  };
  const focused = await read();
  await shot("focused");
  await rest.focus();
  const resting = await read();
  await shot("resting");
  assert.deepEqual([focused.focused, resting.focused], [true, false], `${what}: the field has the focus, then does not`);
  assert.notEqual(focused.line, resting.line, `${what}: with forced colors the search row's line shows the focus`);
  // a sheet still sliding in leaves float dust in what it measures
  assert.ok(Math.abs(focused.below - resting.below) < 0.1, `${what}: and moves nothing below it (${focused.below}px focused, ${resting.below}px at rest)`);
  await page.emulateMedia({ forcedColors: "none" });
}
