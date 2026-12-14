// UI calm: how much of the resting screen asks for attention. The seeded demo app (no herdr, no account) is opened as
// Chat and as Terminal, at a desktop and a phone size, in light and dark; each page is measured in place and
// photographed. The screenshots go to <out>/shots, and are compared with a baseline's when one is given.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import panes from "../../apps/web/site/demo/fixtures/panes.json";
import { waitForAnimations } from "../browser-page.ts";
import { withDemoBrowser } from "../demo-browser.ts";
import { SURFACES, THEMES, type DimensionResult, type Gap, type Surface } from "./definition.ts";
import { dimensionOptions, printDimension, sameFolder } from "./dimension.ts";
import { single, type Summary } from "./stats.ts";

/** How far a pixel's channels may lie from the accent colour, or from the baseline's pixel, and still count as it. */
const COLOUR_TOLERANCE = 24;

interface Layout {
  readonly bannerPx: number;
  readonly banners: readonly string[];
  readonly chromeRows: number;
  readonly chromePx: number;
  /** the theme's accent as `[red, green, blue]`, or null when the page defines none */
  readonly accent: readonly [number, number, number] | null;
}

/** In the page: what stands above and around the content, read from the elements as they are laid out. */
function readLayout(): Layout {
  const seen = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight
      && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
  };
  const outermost = (elements: Element[]): Element[] => elements.filter((element) => !elements.some((other) => other !== element && other.contains(element)));
  const banners = outermost([...document.querySelectorAll('[class*="banner"], [class*="notice"]')].filter(seen));
  const chrome = outermost([...document.querySelectorAll('.app-header, .tab-strip, [class*="pane-head"], [class*="chat-head"]')].filter(seen))
    .map((element) => element.getBoundingClientRect()).sort((a, b) => a.top - b.top);
  // elements that share a horizontal band are one row of chrome
  const rows: { top: number; bottom: number }[] = [];
  for (const box of chrome) {
    const last = rows.at(-1);
    if (last && box.top < last.bottom - 1) last.bottom = Math.max(last.bottom, box.bottom);
    else rows.push({ top: box.top, bottom: box.bottom });
  }
  const swatch = document.createElement("span");
  swatch.style.color = "var(--accent)";
  document.body.append(swatch);
  const colour = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(swatch).color);
  swatch.remove();
  const declared = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() !== "";
  return {
    bannerPx: Math.round(banners.reduce((sum, element) => sum + element.getBoundingClientRect().height, 0)),
    banners: banners.map((element) => element.getAttribute("class") ?? element.tagName),
    chromeRows: rows.length,
    chromePx: Math.round(rows.reduce((sum, row) => sum + row.bottom - row.top, 0)),
    accent: declared && colour ? [Number(colour[1]), Number(colour[2]), Number(colour[3])] : null,
  };
}

interface Pixels { readonly accentShare: number | null; readonly changedShare: number | null }

/** In a blank page: the screenshot's pixels counted on a canvas, so no image library is needed. Shares are percentages. */
async function countPixels({ shot, baseline, accent, tolerance }: { shot: string; baseline: string | null; accent: readonly number[] | null; tolerance: number }): Promise<Pixels> {
  const pixelsOf = async (png: string): Promise<ImageData> => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const drawing = canvas.getContext("2d");
    if (!drawing) throw new Error("no 2D canvas");
    drawing.drawImage(image, 0, 0);
    return drawing.getImageData(0, 0, canvas.width, canvas.height);
  };
  const now = await pixelsOf(shot);
  const total = now.width * now.height;
  const near = (data: Uint8ClampedArray, at: number, red: number, green: number, blue: number): boolean =>
    Math.abs(data[at]! - red) <= tolerance && Math.abs(data[at + 1]! - green) <= tolerance && Math.abs(data[at + 2]! - blue) <= tolerance;
  let accented = 0;
  if (accent) for (let at = 0; at < now.data.length; at += 4) if (near(now.data, at, accent[0]!, accent[1]!, accent[2]!)) accented++;
  let changedShare: number | null = null;
  if (baseline !== null) {
    const before = await pixelsOf(baseline);
    if (before.width !== now.width || before.height !== now.height) changedShare = 100;
    else {
      let changed = 0;
      for (let at = 0; at < now.data.length; at += 4) if (!near(now.data, at, before.data[at]!, before.data[at + 1]!, before.data[at + 2]!)) changed++;
      changedShare = (100 * changed) / total;
    }
  }
  return { accentShare: accent ? (100 * accented) / total : null, changedShare };
}

const viewOf = (surface: Surface): "chat" | "terminal" => surface.startsWith("chat") ? "chat" : "terminal";

/**
 * Until the page shows its content: the conversation down to the turn the demo holds open (Chat mounts before its
 * conversation is read, and a loading state is no screen to judge), or a terminal row that holds text.
 */
async function shown(page: Page, view: "chat" | "terminal"): Promise<void> {
  await page.locator(".conn-live").waitFor({ state: "attached" });
  if (view === "chat") await page.locator(".pane-frame.is-current [data-chat-row] .work-block.is-live").first().waitFor();
  else await page.waitForFunction(() => [...document.querySelectorAll(".pane-frame.is-current .ghostty-row")].some((row) => (row.textContent ?? "").trim() !== ""));
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await waitForAnimations(page);
}

async function measureCalm(out: string, shotsBaseline: string | null): Promise<DimensionResult> {
  const shots = join(out, "shots");
  // the baseline's files are read after this run's are written: the same folder, by any name, would compare each picture with itself
  if (shotsBaseline !== null && sameFolder(shotsBaseline, shots)) throw new Error(`--shots-baseline names this run's own screenshot folder (${shots}): give the folder of an earlier run, or another --out`);
  mkdirSync(shots, { recursive: true });
  const metrics: Record<string, Summary> = {};
  const unmeasured: Gap[] = [];
  const failed: Gap[] = [];
  const details: Record<string, unknown> = {};
  // the demo's agents stay where their script starts them, so two runs photograph the same screen
  await withDemoBrowser({ tempPrefix: "ovis-bench-calm-", beforeTransport: "<script>window.__ovisDemoHoldTurn = true;</script>" }, async (demo) => {
    for (const surface of SURFACES) {
      const view = viewOf(surface);
      const phone = surface.endsWith("phone");
      const layouts: Layout[] = [];
      for (const theme of THEMES) {
        const name = `${surface}.${theme}`;
        // a page that fails costs its own metrics, not the ones already measured
        const opened = demo.openPage({
          // one agent's pane as Chat and as Terminal: the demo's shell pane starts with nothing on it
          url: `${demo.baseUrl}?pane=${encodeURIComponent(panes.api)}&view=${view}&server=core`, theme, timeoutMs: 30_000,
          ...(phone ? { phone: true } : { viewport: { width: 1440, height: 900 } }),
          settings: { language: "en", defaultView: view, alertsOn: false },
        }, async ({ page, context }) => {
          await shown(page, view);
          const layout = await page.evaluate(readLayout);
          layouts.push(layout);
          const png = await page.screenshot();
          writeFileSync(join(shots, `${name}.png`), png);
          const before = shotsBaseline === null ? null : join(shotsBaseline, `${name}.png`);
          const pixels = await onBlankPage(context, (blank) => blank.evaluate(countPixels, {
            shot: png.toString("base64"), baseline: before !== null && existsSync(before) ? readFileSync(before).toString("base64") : null,
            accent: layout.accent, tolerance: COLOUR_TOLERANCE,
          }));
          if (pixels.accentShare !== null) metrics[`calm.accent_share.${name}`] = single(pixels.accentShare);
          else unmeasured.push({ id: `calm.accent_share.${name}`, reason: "the page defines no --accent colour" });
          if (pixels.changedShare !== null) metrics[`calm.shot_changed_share.${name}`] = single(pixels.changedShare);
          else unmeasured.push({ id: `calm.shot_changed_share.${name}`, reason: "no baseline screenshot was given (--shots-baseline)" });
          details[name] = { ...layout, screenshot: join(shots, `${name}.png`), ...(pixels.changedShare === null ? {} : { changedShare: pixels.changedShare }) };
        });
        await opened.catch((error: unknown) => {
          const reason = `the page stopped: ${error instanceof Error ? error.message : String(error)}`;
          failed.push({ id: `calm.accent_share.${name}`, reason }, { id: `calm.shot_changed_share.${name}`, reason });
        });
      }
      if (layouts.length === THEMES.length) {
        metrics[`calm.banner_stack_px.${surface}`] = single(Math.max(...layouts.map((layout) => layout.bannerPx)));
        metrics[`calm.chrome_rows.${surface}`] = single(Math.max(...layouts.map((layout) => layout.chromeRows)));
      } else {
        const reason = `only ${layouts.length} of its ${THEMES.length} pages were measured`;
        failed.push({ id: `calm.banner_stack_px.${surface}`, reason }, { id: `calm.chrome_rows.${surface}`, reason });
      }
    }
  });
  return { metrics, unmeasured, ...(failed.length > 0 ? { failed } : {}), details };
}

async function onBlankPage<T>(context: BrowserContext, run: (page: Page) => Promise<T>): Promise<T> {
  const blank = await context.newPage();
  try { return await run(blank); } finally { await blank.close(); }
}

if (import.meta.main) {
  const { out, shotsBaseline } = dimensionOptions();
  printDimension(await measureCalm(out, shotsBaseline));
}
