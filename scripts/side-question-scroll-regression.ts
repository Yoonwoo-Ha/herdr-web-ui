/**
 * A side question's long answer (#7033) in a real browser, in the composer's frame (scripts/side-question-scroll-fixture.tsx),
 * once alone and once below an earlier long answer, at a PC's width (1280) and a phone's (390, touch). After Show more:
 *
 * - the answer draws all of itself: its own box does not cut it, and no two parts of the card are drawn over each other;
 * - the wheel over the card scrolls the card to the answer's last paragraph, which is then drawn inside the card;
 * - at the card's end the follow-up box, and back at its top the header's Close, still take a click.
 *
 * Read in the page from boxes and hit tests, on the app's own sheets and faces. Nothing here needs a server.
 *
 *   bun scripts/side-question-scroll-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of each case, scrolled to the answer's end.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

interface Card {
  readonly card: { readonly top: number; readonly bottom: number; readonly scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number };
  readonly answer: { readonly scrollHeight: number; readonly clientHeight: number };
  /** the parts of the card drawn over each other */
  readonly overlaps: readonly string[];
  /** the middle of the answer's last paragraph, and whether a point there hits it */
  readonly last: { readonly middle: number; readonly hit: boolean };
  readonly replyHit: boolean;
  readonly closeHit: boolean;
}

const px = (value: number): string => `${Math.round(value * 10) / 10} px`;

const read = (page: Page): Promise<Card> => page.evaluate((): Card => {
  const card = document.querySelector<HTMLElement>(".side-question")!;
  const answer = card.querySelector<HTMLElement>(".side-question-answer")!;
  const hit = (element: Element | null): boolean => {
    if (element === null) return false;
    const box = element.getBoundingClientRect();
    const under = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return under !== null && element.contains(under);
  };
  const parts = [...card.children].map((part) => ({ name: part.className.split(" ")[0]!, box: part.getBoundingClientRect() }));
  const overlaps = parts.slice(1).flatMap((part, index) => {
    const above = parts[index]!;
    return above.box.bottom > part.box.top + 0.5 ? [`${above.name} over ${part.name} by ${Math.round(above.box.bottom - part.box.top)} px`] : [];
  });
  const box = card.getBoundingClientRect();
  const last = [...answer.querySelectorAll("p")].at(-1)!.getBoundingClientRect();
  return {
    card: { top: box.top, bottom: box.bottom, scrollTop: card.scrollTop, scrollHeight: card.scrollHeight, clientHeight: card.clientHeight },
    answer: { scrollHeight: answer.scrollHeight, clientHeight: answer.clientHeight },
    overlaps,
    last: { middle: last.top + last.height / 2, hit: hit([...answer.querySelectorAll("p")].at(-1)!) },
    replyHit: hit(card.querySelector(".side-question-reply-text")),
    closeHit: hit(card.querySelector('[aria-label="Close"]')),
  };
});

/** Turns the wheel over the card's middle, then waits until the card has scrolled to that end (300 frames at most). */
async function wheel(page: Page, by: number): Promise<void> {
  const box = (await page.locator(".side-question").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, by);
  await page.evaluate((down) => new Promise<void>((resolve) => {
    const card = document.querySelector<HTMLElement>(".side-question")!;
    const there = (): boolean => down ? card.scrollTop + card.clientHeight >= card.scrollHeight - 1 : card.scrollTop <= 0;
    let frames = 0;
    const next = (): void => { if (there() || ++frames > 300) resolve(); else requestAnimationFrame(next); };
    requestAnimationFrame(next);
  }), by > 0);
}

const failures: string[] = [];

await withViteFixtureBrowser({ tempPrefix: "ovis-side-question-scroll-", fixture: "scripts/side-question-scroll-fixture.tsx" }, async (fixture) => {
  for (const follow of [false, true]) {
    for (const width of [1280, 390] as const) {
      const where = `${follow ? "below an earlier answer" : "alone"}, ${width} px`;
      const fail = (what: string): void => { failures.push(`${where}: ${what}`); };
      const phone = width < 600;
      await fixture.openPage({ url: `${fixture.origin}/${follow ? "?follow" : ""}`, width, height: phone ? 844 : 900, phone, language: "en", timeoutMs: 15_000, checkErrors: where }, async ({ page }) => {
        await page.getByText(`This is the last paragraph of the ${follow ? "follow-up" : "first"} answer.`).waitFor({ state: "attached" });
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.getByRole("button", { name: "Show more" }).click();

        const shown = await read(page);
        if (shown.answer.scrollHeight > shown.answer.clientHeight + 1) fail(`the answer's own box cuts it: ${shown.answer.clientHeight} of its ${shown.answer.scrollHeight} px are drawn`);
        for (const overlap of shown.overlaps) fail(`the card's parts are drawn over each other: ${overlap}`);

        await wheel(page, 20_000);
        const end = await read(page);
        await fixture.shot(page, `side-question-scroll-${follow ? "follow" : "alone"}-${width}.png`);
        if (!end.last.hit || end.last.middle > end.card.bottom) {
          fail(`the wheel does not reach the answer's last paragraph: its middle is at ${px(end.last.middle)}, the card ends at ${px(end.card.bottom)}, scrolled ${end.card.scrollTop} of ${end.card.scrollHeight - end.card.clientHeight} px`);
        }
        if (!end.replyHit) fail("the follow-up box takes no click at the card's end");

        await wheel(page, -20_000);
        const top = await read(page);
        if (!top.closeHit) fail("the header's Close takes no click at the card's top");
      });
    }
  }
});

assert.deepEqual(failures, [], "a side question's long answer is read to its end inside its card");
console.log("PASS side-question-scroll: alone and below an earlier answer, at 1280 and 390 px, a side question's answer opened with Show more is drawn whole, the wheel scrolls its card to the answer's last paragraph, and the follow-up box and the header's Close still take a click");
