/**
 * The row over a page an agent drives (BrowserControlView: who holds the page, what was last done to it, and the
 * button that hands it back) in a real browser, in the three places the app draws it: the window's own panel at 320
 * and 560 px, a tab of a pane's document panel from 160 to 720 px, and a phone's popup at 320, 360 and 390 px (touch),
 * in every language (scripts/browser-control-status-layout-fixture.tsx).
 *
 * - no part of the row leaves it, the row does not leave its panel, and no two parts are drawn over each other;
 * - the sentence that says who holds the page is never cut, and breaks only once it has the row's whole width;
 * - what was last done stays on one line;
 * - the button is whole and takes a click wherever its row is wide enough for it, and every other control of the
 *   panel is inside the panel and takes a click.
 *
 * Read in the page from boxes and hit tests, on the app's own sheets and faces. Nothing here needs a server.
 *
 *   bun scripts/browser-control-status-layout-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of each page.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { waitForAnimations } from "./browser-page.ts";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

interface Box { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
interface Part {
  readonly box: Box;
  /** its width on one line, with nothing beside it */
  readonly natural: number;
  readonly cut: boolean;
  readonly lines: number;
}
interface Case {
  readonly name: string;
  /** what clips the panel's rows: the panel's own frame */
  readonly frame: Box;
  /** the row inside its padding */
  readonly row: Box;
  readonly holder: Part;
  readonly action: Part | null;
  readonly button: Part | null;
  /** every control the panel shows, with whether a click at its middle reaches it */
  readonly controls: readonly { readonly name: string; readonly box: Box; readonly hit: boolean }[];
}

/** How far two boxes are drawn over each other, in px, on the axis where they overlap least; 0 when apart. */
const over = (a: Box, b: Box): number => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
const px = (value: number): string => `${Math.round(value * 10) / 10} px`;
const width = (box: Box): number => box.right - box.left;

const read = (page: Page): Promise<Case[]> => page.evaluate((): Case[] => {
  const box = (rect: DOMRect): Box => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  const part = (element: HTMLElement): Part => {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.style.cssText = "position:absolute;left:0;top:0;visibility:hidden;flex:none;width:max-content;min-width:0;max-width:none;white-space:nowrap";
    element.parentElement!.append(copy);
    const natural = copy.getBoundingClientRect().width;
    copy.remove();
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size;
    const cut = [element, ...element.querySelectorAll<HTMLElement>("*")].some((one) => one.scrollWidth > one.clientWidth + 1);
    return { box: box(element.getBoundingClientRect()), natural, cut, lines };
  };
  return [...document.querySelectorAll<HTMLElement>("[data-case]")].map((shown) => {
    const frame = shown.querySelector<HTMLElement>(".web-panel-popup") ?? shown.querySelector<HTMLElement>(".file-panel") ?? shown;
    const status = shown.querySelector<HTMLElement>(".browser-control-status")!;
    status.scrollIntoView({ block: "center" });
    const style = getComputedStyle(status);
    const outer = status.getBoundingClientRect();
    const row: Box = {
      left: outer.left + parseFloat(style.paddingLeft), right: outer.right - parseFloat(style.paddingRight),
      top: outer.top + parseFloat(style.paddingTop), bottom: outer.bottom - parseFloat(style.paddingBottom),
    };
    const action = status.querySelector<HTMLElement>(".browser-control-action");
    const button = status.querySelector<HTMLElement>("button");
    const parts = { holder: part(status.querySelector<HTMLElement>("span")!), action: action && part(action), button: button && part(button) };
    const frameBox = box(frame.getBoundingClientRect());
    const controls = [...shown.querySelectorAll<HTMLElement>("button, a[href]")].filter((control) => control.getClientRects().length > 0 && getComputedStyle(control).visibility === "visible").map((control) => {
      const before = control.getBoundingClientRect();
      const offset = { left: before.left - frame.getBoundingClientRect().left, top: before.top - frame.getBoundingClientRect().top };
      control.scrollIntoView({ block: "center" });
      const at = control.getBoundingClientRect();
      const under = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
      // its box is told against the frame as the row was read, wherever the page has scrolled to since
      const placed: Box = { left: frameBox.left + offset.left, right: frameBox.left + offset.left + at.width, top: frameBox.top + offset.top, bottom: frameBox.top + offset.top + at.height };
      return { name: control.getAttribute("aria-label") ?? control.textContent ?? "", box: placed, hit: under !== null && control.contains(under) };
    });
    return { name: shown.dataset["case"]!, frame: frameBox, row, ...parts, controls };
  });
});

const LANGUAGES = ["en", "ko", "ja", "zh"] as const;
const failures: string[] = [];

function check(where: string, shown: Case): void {
  const fail = (what: string): void => { failures.push(`${where}, ${shown.name}: ${what}`); };
  const { frame, row, holder, action, button } = shown;
  const parts = Object.entries({ "sentence": holder, "last action": action, "button": button }).flatMap(([name, part]) => part === null ? [] : [[name, part] as const]);
  if (row.left < frame.left - 0.5 || row.right > frame.right + 0.5) fail(`the row leaves its panel (${px(row.left)} to ${px(row.right)}, the panel ${px(frame.left)} to ${px(frame.right)})`);
  for (const [index, [name, part]] of parts.entries()) {
    if (part.box.left < row.left - 0.5 || part.box.right > row.right + 0.5) fail(`the ${name} leaves its row (${px(part.box.left)} to ${px(part.box.right)}, the row ${px(row.left)} to ${px(row.right)})`);
    if (part.box.top < row.top - 0.5 || part.box.bottom > row.bottom + 0.5) fail(`the ${name} leaves its row (${px(part.box.top)} to ${px(part.box.bottom)} down, the row ${px(row.top)} to ${px(row.bottom)})`);
    for (const [other, otherPart] of parts.slice(index + 1)) {
      if (over(part.box, otherPart.box) > 0.5) fail(`the ${name} and the ${other} are drawn over each other by ${px(over(part.box, otherPart.box))}`);
    }
  }
  if (holder.cut) fail("the sentence is cut");
  const room = Math.min(holder.natural, width(row));
  if (width(holder.box) < room - 1) fail(`the sentence is ${px(width(holder.box))} wide on ${holder.lines} lines, where it has ${px(room)} to itself`);
  if (action !== null && action.lines > 1) fail(`what was last done is drawn on ${action.lines} lines`);
  if (button !== null && button.cut && button.natural <= width(row) + 0.5) fail(`the button is cut (${px(width(button.box))} of ${px(button.natural)}) in a row of ${px(width(row))}`);
  for (const control of shown.controls) {
    if (control.box.left < frame.left - 0.5 || control.box.right > frame.right + 0.5) fail(`"${control.name}" leaves the panel (${px(control.box.left)} to ${px(control.box.right)}, the panel ${px(frame.left)} to ${px(frame.right)})`);
    if (!control.hit) fail(`"${control.name}" takes no click at its middle`);
  }
}

await withViteFixtureBrowser({ tempPrefix: "ovis-browser-control-status-", fixture: "scripts/browser-control-status-layout-fixture.tsx" }, async (fixture) => {
  const settled = async (page: Page): Promise<void> => {
    await page.locator(".browser-control-status").first().waitFor();
    // the app's own face, whose widths the row is laid out by, then a popup's rise, then the frame that lays it out
    await page.evaluate(async () => {
      await document.fonts.load('13px "Pretendard Variable"', document.body.textContent ?? "");
      await document.fonts.ready;
    });
    await waitForAnimations(page);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  };
  // the row is laid out alike in both themes: every language is read in the light one, and the dark one shows the first
  for (const [theme, languages] of [["light", LANGUAGES], ["dark", LANGUAGES.slice(0, 1)]] as const) {
    for (const language of languages) {
      const where = `${language}, ${theme}`;
      await fixture.openPage({ width: 1440, height: 900, language, theme, timeoutMs: 15_000, checkErrors: where }, async ({ page }) => {
        await settled(page);
        await fixture.shot(page, `browser-control-status-panels-${language}-${theme}.png`, { animations: "disabled", fullPage: true });
        const shown = await read(page);
        assert.equal(shown.length, 21, `${where}: the page holds each panel`);
        for (const one of shown) check(where, one);
      });
      // one phone's popup, shown at each width and in each state in turn: the state is the address's, after `#`
      await fixture.openPage({ width: 320, height: 844, phone: true, language, theme, url: `${fixture.origin}/?popup#agent`, timeoutMs: 15_000, checkErrors: `${where}, a phone` }, async ({ page }) => {
        for (const phone of [320, 360, 390] as const) {
          await page.setViewportSize({ width: phone, height: 844 });
          for (const held of ["agent", "person"] as const) {
            const at = `${where}, ${phone} px`;
            await page.evaluate((state) => { window.location.hash = state; }, held);
            // attached, not visible: the popup lies over the page, and what holds it there has no size of its own
            await page.locator(`[data-case="popup-${held}"]`).waitFor({ state: "attached" });
            await settled(page);
            await fixture.shot(page, `browser-control-status-popup-${phone}-${held}-${language}-${theme}.png`, { animations: "disabled" });
            const shown = await read(page);
            assert.deepEqual(shown.map((one) => one.name), [`popup-${held}`], `${at}: the page holds the popup`);
            for (const one of shown) check(at, one);
            const sideways = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
            if (sideways.scroll > sideways.client) failures.push(`${at}: the page scrolls sideways (${sideways.scroll} px of content in ${sideways.client} px)`);
          }
        }
      });
    }
  }
});

assert.deepEqual(failures, [], "the row over an agent's page keeps its parts whole, apart and inside the panel");
console.log("PASS browser-control-status-layout: in a panel from 160 to 720 px wide and a phone's popup from 320 to 390 px, in every language, the row over an agent's page keeps its sentence whole, what was last done on one line and its button whole, apart from each other and inside the panel");
