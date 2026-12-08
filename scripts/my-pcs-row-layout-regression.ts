/**
 * A row of Your PCs (ConnectStart PcRow) in a real browser, laid out as the hosted front page lays it out: at a phone's
 * widths (360 and 390, touch) and a PC's (1440, the list beside Add PC), light and dark, with one row per state word and two pairs
 * of twins told apart by their relay-ID tails, one pair with a short name and one with a long one
 * (scripts/my-pcs-row-layout-fixture.tsx).
 *
 * - no two parts of a row are drawn over each other: its name, way tag, state word, chevron and button;
 * - every part stays inside its row, and the page does not scroll sideways;
 * - a name's tail is drawn whole however long the name is: the name is what gets cut;
 * - a name that fits its row is not cut, whatever state word the row says, and no state word is cut.
 *
 * Read in the page from boxes and hit tests, on the app's own sheets and faces. Nothing here needs a server.
 *
 *   bun scripts/my-pcs-row-layout-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of each width and theme.
 */
import assert from "node:assert/strict";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

const LONG = "devswha-threadripper-pro-workstation";
/** each row's whole name and its state word, in the list's order */
const ROWS: readonly (readonly [name: string, word: string])[] = [
  ["cursor · 2ee5", "Off"], ["cursor · 4cf0", "Could not reach this machine"],
  [`${LONG} · 7c3d`, "Off"], [`${LONG} · 9a1b`, "Could not reach this machine"],
  ["Mac mini", "On"], ["Studio", "Checking…"], ["Old desk", "Removed"],
];
/** the names short enough for a row at either width: none of them is cut */
const FITS = new Set(["cursor · 2ee5", "cursor · 4cf0", "Mac mini", "Studio", "Old desk"]);

interface Box { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
interface Row {
  readonly name: string;
  readonly word: string | null;
  readonly row: Box;
  /** what the row draws, by part */
  readonly parts: Readonly<Record<string, Box>>;
  /** the name's tail (" · 4cf0"), where it has one: its box, and whether a point in its middle hits the name */
  readonly tail: { readonly box: Box; readonly hit: boolean } | null;
  /** the text the row cuts with an ellipsis, by part */
  readonly cut: readonly string[];
}

/** How far two boxes are drawn over each other, in px, on the axis where they overlap least; 0 when apart. */
const over = (a: Box, b: Box): number => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
const px = (value: number): string => `${Math.round(value * 10) / 10} px`;

const failures: string[] = [];

await withViteFixtureBrowser({ tempPrefix: "ovis-my-pcs-row-", fixture: "scripts/my-pcs-row-layout-fixture.tsx" }, async ({ openPage, shot }) => {
  for (const width of [360, 390, 1440] as const) {
    for (const theme of ["light", "dark"] as const) {
      const where = `${width} px, ${theme}`;
      const phone = width < 600;
      await openPage({ width, height: phone ? 844 : 900, phone, language: "en", theme, timeoutMs: 15_000, checkErrors: where }, async ({ page }) => {
        await page.locator("li.my-pc").nth(ROWS.length - 1).waitFor();
        // the app's own face, whose widths the row is laid out by, then the frame that lays it out
        await page.evaluate(async (text) => {
          await document.fonts.load('14px "Pretendard Variable"', text);
          await document.fonts.ready;
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }, ROWS.flat().join(" "));
        await shot(page, `my-pcs-row-${width}-${theme}.png`, { animations: "disabled" });

        const rows = await page.evaluate((): Row[] => {
          const box = (rect: DOMRect): Box => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
          return [...document.querySelectorAll<HTMLElement>("li.my-pc")].map((row) => {
            const name = row.querySelector<HTMLElement>(".relay-add-saved-name")!;
            const label = name.textContent ?? "";
            const found: Record<string, Element | null> = {
              name, "way tag": row.querySelector(".phone-pc-tag"), "state word": row.querySelector(".my-pc-state"),
              chevron: row.querySelector(".relay-shell-pc-glyph"), button: row.querySelector(":scope > button:not(.relay-add-saved-pc)"),
            };
            const parts = Object.fromEntries(Object.entries(found).flatMap(([part, element]) => element === null ? [] : [[part, box(element.getBoundingClientRect())]]));
            // the tail's own letters, wherever the markup keeps them: the text after the name's last " · "
            const at = label.lastIndexOf(" · ");
            let tail: Row["tail"] = null;
            if (at >= 0) {
              const range = document.createRange();
              const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
              let seen = 0;
              for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                const length = node.textContent?.length ?? 0;
                if (at + 3 >= seen && at + 3 < seen + length) range.setStart(node, at + 3 - seen);
                if (label.length > seen && label.length <= seen + length) range.setEnd(node, label.length - seen);
                seen += length;
              }
              const rect = range.getBoundingClientRect();
              const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              tail = { box: box(rect), hit: hit !== null && name.contains(hit) };
            }
            const cut = Object.entries(found).flatMap(([part, element]) => element === null ? [] : [element, ...element.querySelectorAll("*")]
              .some((el) => getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) ? [part] : []);
            return { name: label, word: found["state word"]?.textContent ?? null, row: box(row.getBoundingClientRect()), parts, tail, cut };
          });
        });
        assert.deepEqual(rows.map((row) => [row.name, row.word]), ROWS, `${where}: the list holds each state's row`);

        const fail = (row: Row, what: string): void => { failures.push(`${where}: ${row.name} (${row.word}): ${what}`); };
        for (const row of rows) {
          const parts = Object.entries(row.parts);
          for (const [index, [part, box]] of parts.entries()) {
            for (const [other, otherBox] of parts.slice(index + 1)) {
              if (over(box, otherBox) > 0.5) fail(row, `the ${part} and the ${other} are drawn over each other by ${px(over(box, otherBox))}`);
            }
            if (box.left < row.row.left - 0.5 || box.right > row.row.right + 0.5) fail(row, `the ${part} leaves its row (${px(box.left)} to ${px(box.right)}, the row ${px(row.row.left)} to ${px(row.row.right)})`);
          }
          if (row.tail !== null && (!row.tail.hit || row.tail.box.right > row.parts["name"]!.right + 0.5)) fail(row, "the name's tail is cut");
          if (FITS.has(row.name) && row.cut.includes("name")) fail(row, "the name is cut though it fits its row");
          if (row.cut.includes("state word")) fail(row, "the state word is cut");
        }
        const page_ = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        if (page_.scroll > page_.client) failures.push(`${where}: the page scrolls sideways (${page_.scroll} px of content in ${page_.client} px)`);
      });
    }
  }
});

assert.deepEqual(failures, [], "each row of Your PCs keeps its parts apart and its name's tail whole");
console.log("PASS my-pcs-row-layout: at 360, 390 and 1440 px, light and dark, every state's row keeps its name, way tag, state word, chevron and button apart and inside the row; a twin's tail is whole and a name that fits is not cut");
