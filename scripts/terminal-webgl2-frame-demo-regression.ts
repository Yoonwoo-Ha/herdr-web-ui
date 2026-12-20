/**
 * Demo-only regression for the WebGL2 text layer: forced with `?renderer=webgl2` on Chrome's software GPU, a pane draws
 * a frame through WebGL2 (a red cell's pixel is red, a Hangul cell has ink); the same page unforced draws with DOM; and a
 * context lost for good drops the pane to DOM, its rows filled again.
 */
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { join } from "node:path";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { installGhosttyFixture } from "./ghostty-demo-fixture.ts";
import { squarePng } from "./terminal-demo-pictures.ts";

declare global { interface Window { ovisRendererTest?: { lose(): Promise<void>; restore(): Promise<void>; stats(): { encoded: number; mirrorWrites: number }; clearAtlas(): void; refuseGlyph(text: string): void } } }

const PANE = ".pane-frame.is-current .pane-terminal[data-renderer='ghostty']";

/** a desktop window, or a phone-wide one (a fine pointer still, so the pane keeps its own scroller and the backdrop) */
const DESKTOP = { width: 1000, height: 700, deviceScaleFactor: 1 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2 };

async function open(browser: Browser, server: number, prefix: string, renderer: string | null, screen = DESKTOP, pane = panes.shell): Promise<Page> {
  // this script picks the renderer itself, Auto included: a run's OVIS_TEST_RENDERER does not apply
  const context = await appContext(browser, { viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: screen.deviceScaleFactor }, { testRenderer: false });
  await context.addInitScript(() => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", alertsOn: false }));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const force = renderer ? `&renderer=${renderer}` : "";
  await page.goto(`http://127.0.0.1:${server}${prefix}?pane=${encodeURIComponent(pane)}&view=terminal&server=core${force}`);
  await page.locator(`${PANE} .ghostty-row`, { hasText: "BEFORE-LOAD" }).first().waitFor();
  return page;
}

const kind = (page: Page) => page.evaluate((pane) => document.querySelector(pane)?.getAttribute("data-renderer-kind") ?? null, PANE);

/** prints `data`, then waits for the row text and two frames, so the canvas holds the frame that drew it */
async function print(page: Page, data: string, marker: string): Promise<void> {
  await page.evaluate((text) => window.ghosttyFixture.print(text), `${data}${marker}\r\n`);
  await page.locator(`${PANE} .ghostty-row`, { hasText: marker }).first().waitFor();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** the screen's pixels over one cell (column, row) as the compositor drew them, read from a screenshot of the pane */
async function cellPixels(page: Page, column: number, row: number, pane = PANE): Promise<number[][]> {
  return (await cellImage(page, column, row, pane)).pixels;
}

/** the same, with the crop's width in device pixels, so a column or a row of it can be read */
async function cellImage(page: Page, column: number, row: number, pane = PANE, rows = 1): Promise<{ width: number; pixels: number[][] }> {
  const box = await page.evaluate((pane) => {
    const layer = document.querySelector(`${pane} .ghostty-layer`)!;
    const style = getComputedStyle(layer);
    const rect = layer.getBoundingClientRect();
    return { x: rect.left, y: rect.top, w: parseFloat(style.getPropertyValue("--ghostty-cw")), h: parseFloat(style.getPropertyValue("--ghostty-ch")) };
  }, pane);
  const clip = { x: box.x + column * box.w, y: box.y + row * box.h, width: box.w, height: rows * box.h };
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data: rgba } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const out: number[][] = [];
    for (let i = 0; i < rgba.length; i += 4) out.push([rgba[i]!, rgba[i + 1]!, rgba[i + 2]!]);
    return { width: bitmap.width, pixels: out };
  }, png);
}

/**
 * a point in cell (column, row) on the page, in CSS pixels, `across` of the way from its left edge: a drag starts at a
 * quarter, away from the half where the selection's anchor flips to the next column
 */
async function cellPoint(page: Page, column: number, row: number, across = 0.5): Promise<{ x: number; y: number }> {
  return page.evaluate(([pane, c, r, a]) => {
    const layer = document.querySelector(`${pane} .ghostty-layer`)!;
    const style = getComputedStyle(layer);
    const rect = layer.getBoundingClientRect();
    const w = parseFloat(style.getPropertyValue("--ghostty-cw")), h = parseFloat(style.getPropertyValue("--ghostty-ch"));
    return { x: rect.left + (c + a) * w, y: rect.top + (r + 0.5) * h };
  }, [PANE, column, row, across] as const);
}

const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function fittedRows(page: Page): Promise<void> {
  // A resize is debounced. Wait for exactly the rows that fit, even when a
  // stale screen could be centered inside the new height too.
  await page.waitForFunction((selector) => {
    const pane = document.querySelector(selector)!;
    const layer = pane.querySelector(".ghostty-layer")!;
    const cell = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-ch"));
    const padding = getComputedStyle(pane.querySelector(".xterm")!);
    const available = pane.clientHeight - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom);
    return layer.getBoundingClientRect().height === Math.floor(available / cell) * cell;
  }, PANE);
}

const backdropFits = (page: Page) => page.waitForFunction(() => {
  const canvas = document.querySelector<HTMLCanvasElement>("canvas.ghostty-backdrop");
  const box = canvas?.getBoundingClientRect();
  return !!canvas && !!box && canvas.width === Math.round(box.width * devicePixelRatio) && canvas.height === Math.round(box.height * devicePixelRatio);
});

const centre = (pixels: number[][]): number[] => pixels[Math.floor(pixels.length / 2)]!;
const differs = (a: number[], b: number[]): boolean => a.some((value, i) => Math.abs(value - b[i]!) > 40);

/** A fullscreen Codex reply moves the transcript three rows between two fixed green bars.
 * Sample the visible layer while the first draw is still on the stack, even on a slow software GPU. */
async function codexWheel(page: Page, renderer: string): Promise<void> {
  const row = (label: string, color: string) => `\x1b[2K\x1b[48;2;${color}m     \x1b[0m ${label}`;
  const redraw = (first: number) => "\x1b[?2026h\x1b[H" + row("HEADER", "4;255;25") + "\r\n"
    + Array.from({ length: 14 }, (_, i) => row(`item-${first + i}`, first + i === 8 ? "255;4;25" : "4;25;255")).join("\r\n")
    + "\r\n" + row("PROMPT", "4;255;25") + "\x1b[?2026l";
  await page.evaluate(data => window.ghosttyFixture.print(data), "\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[2J" + redraw(3));
  await page.locator(`${PANE} .ghostty-row`, { hasText: "PROMPT" }).first().waitFor();
  await page.locator(`${PANE} .xterm-screen`).hover();
  for (const reduced of [false, true]) {
    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    await page.locator(PANE).evaluate((host, data) => {
      const text = host.querySelector<HTMLElement>(".ghostty-text")!;
      const grid = text.getBoundingClientRect();
      const cell = parseFloat(getComputedStyle(text).getPropertyValue("--ghostty-ch"));
      const canvas = document.querySelector<HTMLCanvasElement>("canvas.ghostty-backdrop");
      const gl = canvas?.getContext("webgl2");
      const sample = () => {
        if (!gl || !canvas) {
          const rows = [...text.querySelectorAll(".ghostty-row")];
          return ["HEADER", "item-8", "PROMPT"].map(name =>
            (rows.find(r => r.textContent?.trim() === name)!.getBoundingClientRect().top - grid.top) / cell);
        }
        // The transparent mirror text can be hundreds of milliseconds behind the actual WebGL rows.
        const box = canvas.getBoundingClientRect();
        const pixels = new Uint8Array(canvas.height * 4);
        gl.readPixels(Math.round(grid.left + 18 - box.left), 0, 1, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const starts: number[] = [];
        let inBar = false;
        for (let y = 0; y < canvas.height; y++) {
          const at = (canvas.height - y - 1) * 4;
          const colored = pixels[at]! > 225 || pixels[at + 1]! > 225;
          if (colored && !inBar) starts.push((y + box.top - grid.top) / cell);
          inBar = colored;
        }
        return starts;
      };
      delete host.dataset["wheelSample"];
      window.ghosttyFixture.inputs.length = 0;
      window.addEventListener("wheel", () => {
        host.addEventListener("ovis-ghostty-drew", () => {
          host.dataset["wheelSample"] = JSON.stringify(sample());
        }, { once: true });
        window.ghosttyFixture.print(data);
      }, { capture: true, once: true });
    }, redraw(reduced ? 3 : 0));
    await page.mouse.wheel(0, reduced ? 120 : -120);
    const sample = page.locator(`${PANE}[data-wheel-sample]`);
    await sample.waitFor();
    const positions = JSON.parse((await sample.getAttribute("data-wheel-sample"))!) as number[];
    assert.equal(positions.length, 3);
    assert.ok(Math.abs(positions[0]!) < 0.1 && Math.abs(positions[2]! - 15) < 0.1, `stationary header and prompt: ${positions.join(",")}`);
    assert.ok(reduced ? Math.abs(positions[1]! - 6) < 0.1 : positions[1]! > 6 && positions[1]! < 9, `wheel position: ${positions.join(",")}`);
    assert.equal(await page.evaluate(() => window.ghosttyFixture.inputs.map(i => i.text ?? "").join("").match(/\[<6[45];/g)?.length), 3);
  }
  assert.equal(await kind(page), renderer);
  console.log(`PASS ${renderer} Codex wheel motion, stationary prompt, reduced motion and unchanged wheel reports`);
}

await withDemoBrowser({
  tempPrefix: "terminal-webgl2-frame-demo-",
  afterTransport: `\n<script>(${installGhosttyFixture.toString()})()</script>`,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
}, async ({ browser, port, evidence }) => {
  const prefix = "/herdr-web-ui/demo/app/";
  for (const renderer of ["dom", "webgl2"]) {
    const page = await open(browser, port, prefix, renderer, DESKTOP, panes.web);
    try {
      await codexWheel(page, renderer);
      for (const height of [DESKTOP.height, DESKTOP.height + 37]) {
        await page.setViewportSize({ width: DESKTOP.width, height });
        await fittedRows(page);
        const space = await page.locator(PANE).evaluate((pane) => {
          const host = pane.getBoundingClientRect();
          const grid = pane.querySelector(".xterm-screen")!.getBoundingClientRect();
          const padding = getComputedStyle(pane.querySelector(".xterm")!);
          return {
            left: grid.left - host.left,
            top: grid.top - host.top,
            bottom: host.bottom - grid.bottom,
            paddingTop: parseFloat(padding.paddingTop),
            paddingBottom: parseFloat(padding.paddingBottom),
          };
        });
        assert.equal(space.left, 8, renderer + " horizontal padding");
        assert.equal(space.paddingTop, 8, renderer + " vertical top padding");
        assert.equal(space.paddingBottom, 8, renderer + " vertical bottom padding");
        assert.ok(space.top >= 8 && Math.abs(space.top - space.bottom) <= 1, renderer + " balances space around whole rows " + JSON.stringify(space));
      }
    } finally { await page.context().close(); }
  }
  {
    // At 125% the top bar leaves the backdrop half a device pixel down. The compositor must keep the
    // boundary between two solid rows sharp, just as it must keep the edges of a glyph sharp.
    const page = await open(browser, port, prefix, "webgl2", { ...DESKTOP, deviceScaleFactor: 1.25 });
    await page.locator(".pane-canvas").evaluate((grid) => { grid.style.width = "676.4375px"; });
    const blocks = "\x1b[48;2;0;0;0;38;2;255;255;255m███";
    await print(page, "\x1b[2J\x1b[H\x1b[48;2;255;0;0m    " + blocks + "\r\n\x1b[48;2;0;0;255m    " + blocks + "\x1b[0m\r\n", "CRISP");
    await backdropFits(page);
    const { width, pixels } = await cellImage(page, 1, 0, PANE, 2);
    const line = pixels.filter((_, i) => i % width === Math.floor(width / 2)).slice(3, -3);
    assert.ok(line[0]![0]! > 250 && line.at(-1)![2]! > 250, "the sample crosses from red to blue");
    assert.ok(line.every(([r, , b]) => r! > 250 || b! > 250), "the compositor must not blur adjacent device pixels together");
    const mask = await cellImage(page, 5, 0, PANE, 2);
    assert.ok(mask.pixels.slice(3 * mask.width, -3 * mask.width).every(pixel => pixel.every(channel => channel > 250)),
      "full blocks meet across rows without sampling the atlas gutter at fractional scale");
    await page.context().close();
    console.log("PASS WebGL2 fractional scale: the backdrop fits its fractional width and preserves a one-pixel edge");
  }
  {
    const page = await open(browser, port, prefix, "webgl2");
    assert.equal(await kind(page), "webgl2", "forced: the pane draws with WebGL2");
    await print(page, "\x1b[2J\x1b[H\x1b[48;2;255;0;0m \x1b[0m 한  \r\n", "FRAME-DRAWN");
    const red = centre(await cellPixels(page, 0, 0));
    assert.ok(red.every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), `forced: cell (0, 0) is drawn red (${red.join(",")})`);
    const empty = centre(await cellPixels(page, 6, 0));
    // a Hangul syllable fills both of its columns: ink in each, not a narrow mark in one
    for (const column of [2, 3]) {
      const half = await cellPixels(page, column, 0);
      assert.ok(half.filter((pixel) => differs(pixel, empty)).length >= 3, `forced: the Hangul cell holds ink in column ${column}`);
    }
    const backdrop = await page.evaluate(() => {
      const canvas = document.querySelector(".pane-canvas > canvas.ghostty-backdrop");
      return {
        count: document.querySelectorAll("canvas.ghostty-backdrop").length,
        first: canvas !== null && canvas.parentElement?.firstElementChild === canvas,
        pointer: canvas ? getComputedStyle(canvas).pointerEvents : null,
        marked: document.querySelectorAll(".pane-canvas[data-backdrop]").length,
      };
    });
    assert.deepEqual(backdrop, { count: 1, first: true, pointer: "none", marked: 1 }, "forced: one backdrop, first in the pane grid, under every pane and taking no pointer");
    assert.equal(await kind(page), "webgl2", "forced: still WebGL2 at the end");
    console.log(`PASS WebGL2 forced: a red cell is red (${red.join(",")}), a Hangul cell has ink, one backdrop under the panes, data-renderer-kind=webgl2 at start and end`);

    // a menu opened over the text sits above it and takes the click: the backdrop is under every pane element. A red block
    // is drawn away from the cursor (saved and restored), the menu opened inside it, and a point inside the menu read
    await page.evaluate((text) => window.ghosttyFixture.print(text), `\x1b7${Array.from({ length: 8 }, (_, i) => `\x1b[${6 + i};1H\x1b[48;2;255;0;0m${" ".repeat(30)}\x1b[0m`).join("")}\x1b[6;1H\x1b[48;2;255;0;0mMENU-BLOCK\x1b[0m\x1b8`);
    await page.locator(`${PANE} .ghostty-row`, { hasText: "MENU-BLOCK" }).first().waitFor();
    await twoFrames(page);
    const opener = await cellPoint(page, 2, 6);
    const probe = { x: Math.round(opener.x + 40), y: Math.round(opener.y + 40) };
    const pixelAt = async (point: { x: number; y: number }): Promise<number[]> => {
      const png = (await page.screenshot({ clip: { x: point.x, y: point.y, width: 1, height: 1 } })).toString("base64");
      return page.evaluate(async (data) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      }, png);
    };
    const before = await pixelAt(probe);
    assert.ok(before.every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), `stacking: the point is red text before the menu opens (${before.join(",")})`);
    await page.mouse.click(opener.x, opener.y, { button: "right" });
    const menu = page.locator("[role='menu']").first();
    await menu.waitFor();
    // the menu fades in: its pixels are read once its animations finished
    await menu.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    await twoFrames(page);
    const hit = await page.evaluate(([x, y]) => {
      const menu = document.querySelector("[role='menu']");
      return menu !== null && document.elementFromPoint(x, y)?.closest("[role='menu']") === menu;
    }, [probe.x, probe.y] as const);
    assert.ok(hit, `stacking: the menu is over the probed point and takes the pointer (${JSON.stringify({ probe, box: await menu.boundingBox() })})`);
    const menuPixel = await pixelAt(probe);
    assert.ok(differs(menuPixel, before), `stacking: over the red text the menu is drawn, not the text under it (${menuPixel.join(",")})`);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    console.log(`PASS WebGL2 stacking: a menu opened over the text is drawn over it (${menuPixel.join(",")}) and takes the pointer`);

    // the grid resized: the backdrop starts empty at its new size and every pane draws again where it is now
    await page.setViewportSize({ width: 820, height: 600 });
    await backdropFits(page);
    await fittedRows(page);
    await twoFrames(page);
    const resized = centre(await cellPixels(page, 0, 0));
    assert.ok(resized.every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), `resized: cell (0, 0) is drawn red where the pane is now (${resized.join(",")})`);
    await page.setViewportSize({ width: 1000, height: 700 });
    await backdropFits(page);
    await fittedRows(page);
    await twoFrames(page);
    console.log("PASS WebGL2 resized: the backdrop draws every pane again at its new place");

    // a selection made with no output after it: the canvas draws the selected cell without its background, so the
    // selection under the canvas shows; clearing it brings the background back
    const from = await cellPoint(page, 0, 0, 0.25), to = await cellPoint(page, 4, 0);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await twoFrames(page);
    const selected = centre(await cellPixels(page, 0, 0));
    assert.ok(differs(selected, red), `selected with no output: cell (0, 0) shows the selection, not its red (${selected.join(",")})`);
    const away = await cellPoint(page, 10, 4);
    await page.mouse.click(away.x, away.y);
    await twoFrames(page);
    const cleared = centre(await cellPixels(page, 0, 0));
    assert.ok(cleared.every((value, i) => Math.abs(value - red[i]!) <= 2), `selection cleared with no output: cell (0, 0) is red again (${cleared.join(",")})`);
    console.log(`PASS WebGL2 selection with no output: selected ${selected.join(",")}, cleared ${cleared.join(",")}`);

    // a context that comes back at once keeps WebGL2, and the pane draws through it again
    await page.evaluate(async () => { await window.ovisRendererTest!.lose(); await window.ovisRendererTest!.restore(); });
    await print(page, "\x1b[48;2;0;0;255m \x1b[0mAFTER-RESTORE\r\n", "RESTORED");
    assert.equal(await kind(page), "webgl2", "lost and restored: still WebGL2");
    const blue = centre(await cellPixels(page, 0, 2));
    assert.ok(blue.every((value, i) => Math.abs(value - [0, 0, 255][i]!) <= 2), `lost and restored: a blue cell is drawn blue (${blue.join(",")})`);
    console.log("PASS WebGL2 context lost and restored at once: the pane stays WebGL2 and draws");

    await page.evaluate(() => window.ovisRendererTest!.lose());
    // lost again within the minute: two losses drop the page to DOM for good, without waiting for it to come back
    await page.waitForFunction((pane) => document.querySelector(pane)?.getAttribute("data-renderer-kind") === "dom", PANE, { timeout: 5000 });
    // a page that forced WebGL2 leaves Auto's session alone: Auto may try the GPU again after a reload
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis:renderer-lost")), null, "lost for good under a forced choice: Auto's session flag is not set");
    await page.locator(`${PANE} .ghostty-row`, { hasText: "FRAME-DRAWN" }).first().waitFor();
    const rows = await page.evaluate((pane) => ({
      rows: document.querySelectorAll(`${pane} .ghostty-text > .ghostty-row`).length,
      grid: Math.round(parseFloat(getComputedStyle(document.querySelector(`${pane} .ghostty-layer`)!).height) / parseFloat(getComputedStyle(document.querySelector(`${pane} .ghostty-layer`)!).getPropertyValue("--ghostty-ch"))),
      canvases: document.querySelectorAll("canvas.ghostty-backdrop").length + document.querySelectorAll(".pane-canvas[data-backdrop]").length,
    }), PANE);
    assert.equal(rows.canvases, 0, "lost for good: the backdrop is gone and the frames take their background again");
    assert.equal(rows.rows, rows.grid, `lost for good: one DOM row per grid row again (${JSON.stringify(rows)})`);
    await print(page, "AFTER-DROP\r\n", "DROP-DONE");
    assert.equal(await kind(page), "dom", "lost for good: it stays DOM");
    console.log(`PASS WebGL2 context lost for good: the pane drops to DOM with ${rows.rows} rows and draws on`);
    // a pane opened after that names the same reason: the page asked for WebGL2 and cannot draw it any more
    const splitStatus = await page.evaluate(async (pane) => (await fetch("/api/pane/split", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pane_id: pane, direction: "right", focus: true }) })).status, panes.shell);
    assert.equal(splitStatus, 200, "lost for good: the demo splits the pane");
    await page.waitForFunction(() => document.querySelectorAll("[data-layout-pane] .pane-terminal[data-renderer-kind]").length === 2);
    const reasons = await page.evaluate(() => [...document.querySelectorAll("[data-layout-pane] .pane-terminal[data-renderer-kind]")].map((pane) => `${pane.getAttribute("data-renderer-kind")}/${pane.getAttribute("data-renderer-fallback")}`));
    assert.deepEqual(reasons, ["dom/context-lost", "dom/context-lost"], "lost for good: a pane opened later says why it draws with DOM too");
    await page.context().close();
  }
  {
    // one loss on a fresh page that is not given back: past the second's wait the page drops to DOM
    const page = await open(browser, port, prefix, "webgl2");
    assert.equal(await kind(page), "webgl2", "one loss: forced WebGL2");
    await page.evaluate(() => window.ovisRendererTest!.lose());
    await page.waitForFunction((pane) => document.querySelector(pane)?.getAttribute("data-renderer-kind") === "dom", PANE, { timeout: 5000 });
    assert.equal(await page.evaluate((pane) => document.querySelector(pane)?.getAttribute("data-renderer-fallback"), PANE), "context-lost", "one loss not given back: the pane says why");
    console.log("PASS WebGL2 one loss not given back within a second: the pane drops to DOM and says why");
    await page.context().close();
  }
  {
    // under Auto, a session that lost its context again and again draws with DOM and says why, after a reload as well
    const page = await open(browser, port, prefix, null);
    await page.evaluate(() => sessionStorage.setItem("ovis:renderer-lost", "1"));
    await page.reload();
    await page.locator(`${PANE} .ghostty-row`, { hasText: "BEFORE-LOAD" }).first().waitFor();
    const shown = await page.evaluate((pane) => `${document.querySelector(pane)?.getAttribute("data-renderer-kind")}/${document.querySelector(pane)?.getAttribute("data-renderer-fallback")}`, PANE);
    assert.equal(shown, "dom/context-lost", "Auto after repeated loss this session: DOM, and the pane says why");
    console.log("PASS WebGL2 Auto after repeated loss: the session draws with DOM and the pane says why, after a reload too");
    await page.context().close();
  }
  {
    // a scroll keeps the rows already drawn: one new line costs a row or two encoded and mirror rows written, not the
    // screen, and every row still shows, on the canvas and in the mirror, where the engine has it
    const page = await open(browser, port, prefix, "webgl2");
    assert.equal(await kind(page), "webgl2", "scroll: forced WebGL2");
    const draws = await page.evaluateHandle((pane) => {
      const gl = document.querySelector<HTMLCanvasElement>("canvas.ghostty-backdrop")!.getContext("webgl2")!;
      const layer = getComputedStyle(document.querySelector(`${pane} .ghostty-layer`)!);
      const cols = Math.round(parseFloat(layer.width) / parseFloat(layer.getPropertyValue("--ghostty-cw")));
      const instances: number[] = [];
      const draw = gl.drawArraysInstanced.bind(gl);
      gl.drawArraysInstanced = (mode, first, count, n) => {
        instances.push(n);
        draw(mode, first, count, n);
      };
      return () => { gl.drawArraysInstanced = draw; return { instances, cols }; };
    }, PANE);
    await print(page, "\x1b[2J\x1b[H", "SHORT-PROMPT");
    const { instances, cols } = await draws.evaluate((stop) => stop());
    await draws.dispose();
    assert.ok(instances.length > 0, "the short prompt reached WebGL2");
    assert.ok(Math.max(...instances) <= cols, `one short prompt drew more than a row of ${cols} cells: ${instances.join(", ")}`);

    const decorated = "\x1b[4;48;2;255;0;0m";
    const blank = await cellPixels(page, 5, 1);
    await print(page, `\x1b[2J\x1b[H${decorated}MMMMMM\x1b[8;1HX\x1b[0m\r\n`, "LONG-ROW");
    const hasInk = async (x: number, y: number) => (await cellPixels(page, x, y)).some((pixel) => differs(pixel, blank[0]!));
    assert.ok(await hasInk(5, 0), "long row: the last cell is painted");
    await print(page, `\x1b[H\x1b[2K${decorated}M\x1b[0m\x1b[9;1H`, "SHORT-ROW");
    assert.ok(await hasInk(0, 0), "short row: the first cell remains");
    assert.ok(!await hasInk(5, 0), "short row: no old background, glyph or underline survives");
    await print(page, "\x1b[H\x1b[2K\x1b[9;1H", "EMPTY-ROW");
    assert.ok(!await hasInk(0, 0), "empty row: the last painted cell is erased");
    assert.ok(await hasInk(0, 7), "sparse rows: the later row still draws");
    assert.equal(await kind(page), "webgl2", "sparse rows: still WebGL2");

    const rows = await page.evaluate((pane) => {
      const style = getComputedStyle(document.querySelector(`${pane} .ghostty-layer`)!);
      return Math.round(parseFloat(style.height) / parseFloat(style.getPropertyValue("--ghostty-ch")));
    }, PANE);
    let fill = "\x1b[2J\x1b[H";
    for (let i = 0; i < rows + 4; i++) fill += `line ${i} ${"x".repeat(20)}\r\n`;
    await print(page, fill, "FILLED");
    // a font face that loads late draws every row again: the counts are taken once every face is in
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await print(page, "", "FONTS-IN");
    const sameTextNodes = await page.evaluateHandle((pane) => {
      const nodes = () => {
        const mirror = document.querySelector(`${pane} .ghostty-text.is-mirror`)!;
        const walker = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
        const found: Node[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node);
        return found;
      };
      const original = new Set(nodes());
      return () => {
        const current = nodes();
        return original.size > 0 && current.length === original.size && current.every((node) => original.has(node));
      };
    }, PANE);
    const before = await page.evaluate(() => window.ovisRendererTest!.stats());
    await print(page, "", "ONE-LINE");
    assert.ok(await sameTextNodes.evaluate((unchanged) => unchanged()), "scrolling updates mirror text without replacing text nodes");
    await sameTextNodes.dispose();
    const after = await page.evaluate(() => window.ovisRendererTest!.stats());
    const encoded = after.encoded - before.encoded, mirrored = after.mirrorWrites - before.mirrorWrites;
    assert.ok(encoded <= 3, `scroll by one line: ${encoded} rows encoded of ${rows}`);
    assert.ok(mirrored <= 3, `scroll by one line: ${mirrored} mirror rows written of ${rows}`);
    // the same letters drawn again in another colour: every row is encoded again, and the mirror, which holds only text,
    // writes none of them
    // (rows - 2 lines and the marker leave the cursor on the last row: neither write scrolls)
    const lines = (colour: string): string => Array.from({ length: rows - 2 }, (_, i) => `${colour}tint ${i} ${"y".repeat(20)}\x1b[0m\r\n`).join("");
    await print(page, `\x1b[2J\x1b[H${lines("")}`, "PLAIN");
    const recoloured = await page.evaluate(() => window.ovisRendererTest!.stats());
    await print(page, `\x1b[H${lines("\x1b[32m")}`, "PLAIN");
    const afterTint = await page.evaluate(() => window.ovisRendererTest!.stats());
    assert.ok(afterTint.encoded - recoloured.encoded >= rows - 3, `recoloured: the rows are encoded again (${afterTint.encoded - recoloured.encoded})`);
    assert.ok(afterTint.mirrorWrites - recoloured.mirrorWrites <= 1, `recoloured: the mirror writes no row whose text is the same (${afterTint.mirrorWrites - recoloured.mirrorWrites} of ${rows})`);
    const markerRow = () => page.evaluate((pane) => [...document.querySelectorAll(`${pane} .ghostty-text > .ghostty-row`)].findIndex((row) => row.textContent?.includes("red-marker")), PANE);
    await print(page, "\x1b[48;2;255;0;0m \x1b[0m red-marker\r\n", "MARKED");
    const was = await markerRow();
    assert.ok(was > 3, `scroll: the marked row is on screen (${was})`);
    assert.ok(centre(await cellPixels(page, 0, was)).every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), "scroll: the marked cell is red");
    // the glyph "r" of the marker: its pixels move with its row, ink and all
    const glyphWas = await cellPixels(page, 2, was);
    const sameGlyph = (a: number[][], b: number[][]): boolean => a.length === b.length && a.every((pixel, i) => pixel.every((value, j) => Math.abs(value - b[i]![j]!) <= 2));
    // the sample holds ink: a blank cell of the same row differs from it
    const blankCell = await cellPixels(page, 30, was);
    assert.ok(glyphWas.filter((pixel, i) => differs(pixel, blankCell[i]!)).length >= 3, "scroll: the marker's glyph sample holds ink");
    await print(page, "a\r\nb\r\n", "SCROLLED");
    const now = await markerRow();
    assert.equal(now, was - 3, "scroll: the mirror moved the marked row up three");
    const order = await page.evaluate(([pane, from]) => [...document.querySelectorAll(`${pane} .ghostty-text > .ghostty-row`)].slice(from, from + 4).map((row) => (row.textContent ?? "").trim().slice(0, 12)), [PANE, now] as const);
    assert.deepEqual(order.map((text) => text.split(" ")[0]), ["red-marker", "MARKED", "a", "b"], `scroll: the mirror rows are in screen order (${JSON.stringify(order)})`);
    const moved = centre(await cellPixels(page, 0, now)), left = centre(await cellPixels(page, 0, was));
    assert.ok(moved.every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), `scroll: the red cell is drawn three rows up (${moved.join(",")})`);
    assert.ok(differs(left, [255, 0, 0]), `scroll: the row it left is not red (${left.join(",")})`);
    assert.ok(sameGlyph(await cellPixels(page, 2, now), glyphWas), "scroll: the marker's glyph is drawn three rows up, ink and all");
    assert.ok(!sameGlyph(await cellPixels(page, 2, was), glyphWas), "scroll: the marker's glyph is gone from the row it left");

    // the atlas starts over (another pane's font, or a full atlas): rows already on the GPU point at its old glyphs, so
    // the next frame encodes them again; a row that only moved still shows its own glyph, not the one drawn over it
    await page.evaluate(() => window.ovisRendererTest!.clearAtlas());
    // enough new glyphs to be written over the atlas places the marker's glyphs had: a stale place then shows another glyph
    const fresh = Array.from({ length: 75 }, (_, i) => String.fromCharCode(48 + i)).join("");
    await print(page, `${fresh.slice(0, 40)}\r\n${fresh.slice(40)}\r\n`, "ATLAS-NEW");
    const after3 = await markerRow();
    assert.equal(after3, now - 3, "atlas: the marked row moved up three more");
    assert.ok(sameGlyph(await cellPixels(page, 2, after3), glyphWas), "atlas: after the atlas started over, the marker's glyph is still its own");
    console.log(`PASS WebGL2 scroll: one line encoded ${encoded} and mirrored ${mirrored} of ${rows} rows; a red cell moved up three rows on the canvas and in the mirror`);
    await page.context().close();
  }
  {
    // a selection looks the same drawn by WebGL2 as by DOM: the same cells take the selection's colour (a cell's own
    // background gives way to it), and the selected text keeps the same readable ink
    type SelectionLook = { redCell: number[]; blankCell: number[]; outside: number[]; ink: number[]; edge: number[][]; inked: number };
    const selectionLook = async (renderer: string): Promise<SelectionLook> => {
      const page = await open(browser, port, prefix, renderer);
      assert.equal(await kind(page), renderer, `selection parity: the pane draws with ${renderer}`);
      // Sample the red background away from the subpixel edges of the R in the next cell.
      await print(page, "\x1b[2J\x1b[H\x1b[48;2;255;0;0m R\x1b[0m sel EEEE here\r\n", "PARITY");
      const before = centre(await cellPixels(page, 0, 0));
      assert.ok(before.every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), "the first cell starts red");
      const unselected = centre(await cellPixels(page, 19, 0));
      const from = await cellPoint(page, 0, 0, 0.25), to = await cellPoint(page, 21, 0);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
      await twoFrames(page);
      const blankCell = centre(await cellPixels(page, 19, 0));
      assert.ok(differs(blankCell, unselected), `selection parity, ${renderer}: the selected blank cell changed (${blankCell.join(",")} from ${unselected.join(",")})`);
      // the ink of a selected letter: its pixel farthest from the selection's colour
      const letter = await cellPixels(page, 8, 0);
      const distance = (pixel: number[]): number => pixel.reduce((sum, value, i) => sum + Math.abs(value - blankCell[i]!), 0);
      const ink = letter.reduce((best, pixel) => (distance(pixel) > distance(best) ? pixel : best), letter[0]!);
      const inked = letter.filter((pixel) => differs(pixel, blankCell)).length;
      // the cells around the selection's end: where it stops must match too
      const edge = [];
      for (const column of [20, 21, 22, 23]) edge.push(centre(await cellPixels(page, column, 0)));
      const look = { redCell: centre(await cellPixels(page, 0, 0)), blankCell, outside: centre(await cellPixels(page, 30, 0)), ink, edge, inked };
      assert.equal(await kind(page), renderer, `selection parity: the pane still draws with ${renderer} when sampled`);
      if (renderer === "webgl2") {
        // while the context is away the backdrop draws nothing: the DOM selection shows instead, and hides once it is back
        const shown = () => page.evaluate((pane) => getComputedStyle(document.querySelector(`${pane} .xterm-selection`)!).visibility, PANE);
        assert.equal(await shown(), "hidden", "selection parity: the backdrop owns the selection");
        await page.evaluate(() => window.ovisRendererTest!.lose());
        assert.equal(await shown(), "visible", "selection, context lost: the DOM selection shows");
        await page.evaluate(() => window.ovisRendererTest!.restore());
        assert.equal(await shown(), "hidden", "selection, context back: the backdrop owns the selection again");
      }
      await page.context().close();
      return look;
    };
    const dom = await selectionLook("dom"), gl = await selectionLook("webgl2");
    const near = (a: number[], b: number[], tolerance: number): boolean => a.every((value, i) => Math.abs(value - b[i]!) <= tolerance);
    assert.ok(near(gl.blankCell, dom.blankCell, 3), `selection parity: a selected blank cell (${gl.blankCell.join(",")} vs DOM ${dom.blankCell.join(",")})`);
    assert.ok(near(gl.redCell, dom.redCell, 3), `selection parity: a selected red cell takes the selection's colour (${gl.redCell.join(",")} vs DOM ${dom.redCell.join(",")})`);
    assert.ok(near(gl.outside, dom.outside, 3), `selection parity: a cell outside the selection (${gl.outside.join(",")} vs DOM ${dom.outside.join(",")})`);
    assert.ok(near(gl.ink, dom.ink, 48), `selection parity: selected text keeps its readable ink over the selection (${gl.ink.join(",")} vs DOM ${dom.ink.join(",")})`);
    assert.ok(gl.inked >= 3 && dom.inked >= 3, `selection parity: the selected letter holds ink in both (${gl.inked} / ${dom.inked})`);
    gl.edge.forEach((pixel, i) => assert.ok(near(pixel, dom.edge[i]!, 3), `selection parity: column ${20 + i} at the selection's end (${pixel.join(",")} vs DOM ${dom.edge[i]!.join(",")})`));
    console.log(`PASS WebGL2 selection parity with DOM: blank ${gl.blankCell.join(",")}, red ${gl.redCell.join(",")}, outside ${gl.outside.join(",")}, ink ${gl.ink.join(",")} vs DOM ${dom.ink.join(",")}`);
  }
  {
    // a pane that needs what the backdrop cannot draw drops to DOM alone and says why, while its neighbour keeps WebGL2
    // and keeps drawing: a picture under its text (z -1), its glyphs overflowing even an empty atlas, a peek over the
    // chat (the stack marked as the app marks a peek, PaneTerminal.tsx, with no output after it)
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    const fallbackCase = async (label: string, reason: string, trigger: (page: Page, right: string) => Promise<void>): Promise<void> => {
      const page = await open(browser, port, prefix, "webgl2");
      const left = panes.shell;
      await print(page, "\x1b[2J\x1b[H\x1b[48;2;255;0;0m   \x1b[0m LEFT\r\n", "LEFT-DRAWN");
      const status = await page.evaluate(async (pane) => (await fetch("/api/pane/split", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pane_id: pane, direction: "right", focus: true }) })).status, left);
      assert.equal(status, 200, `${label}: the demo splits the pane`);
      await page.waitForFunction(() => document.querySelectorAll("[data-layout-pane] .pane-terminal[data-renderer-kind='webgl2']").length === 2);
      const right = await page.evaluate((id) => [...document.querySelectorAll("[data-layout-pane]")].map((frame) => frame.getAttribute("data-layout-pane")!).find((pane) => pane !== id)!, left);
      const leftPane = `[data-layout-pane="${left}"] .pane-terminal[data-renderer='ghostty']`, rightPane = `[data-layout-pane="${right}"] .pane-terminal[data-renderer='ghostty']`;
      // the fixture prints to the pane attached last: the new one
      await page.evaluate((text) => window.ghosttyFixture.print(text), "RIGHT-READY\r\n");
      await page.locator(`${rightPane} .ghostty-row`, { hasText: "RIGHT-READY" }).first().waitFor();
      await trigger(page, rightPane);
      await page.waitForFunction((pane) => document.querySelector(pane)?.getAttribute("data-renderer-kind") === "dom", rightPane, { timeout: 5000 });
      const state = await page.evaluate(([l, r]) => ({ reason: document.querySelector(r)?.getAttribute("data-renderer-fallback"), left: document.querySelector(l)?.getAttribute("data-renderer-kind"), leftReason: document.querySelector(l)?.getAttribute("data-renderer-fallback") ?? null }), [leftPane, rightPane] as const);
      assert.deepEqual(state, { reason, left: "webgl2", leftReason: null }, `${label}: that pane alone draws with DOM and names why`);
      // the pane's own rows come back as DOM rows, with no output after the swap
      await page.locator(`${rightPane} .ghostty-text:not(.is-mirror) > .ghostty-row`, { hasText: "RIGHT-READY" }).first().waitFor();
      await twoFrames(page);
      const red = centre(await cellPixels(page, 1, 0, leftPane));
      assert.ok(red.every((value, i) => Math.abs(value - [255, 0, 0][i]!) <= 2), `${label}: the neighbour still draws on the backdrop (${red.join(",")})`);
      console.log(`PASS WebGL2 per-pane fallback: ${label} drops that pane to DOM with data-renderer-fallback=${reason}, its neighbour stays WebGL2 and drawn`);
      await page.context().close();
    };
    await fallbackCase("a picture under the text", "pictures-below-text", async (page, right) => {
      await page.evaluate((text) => window.ghosttyFixture.print(text), `ABOVE \x1b_Gf=100,a=T,i=31,c=2,r=1,z=0;${png}\x1b\\\r\nABOVE-DRAWN\r\n`);
      await page.locator(`${right} .ghostty-row`, { hasText: "ABOVE-DRAWN" }).first().waitFor();
      assert.equal(await page.evaluate((pane) => document.querySelector(pane)?.getAttribute("data-renderer-kind"), right), "webgl2", "a picture above the text keeps WebGL2");
      await page.evaluate((text) => window.ghosttyFixture.print(text), `BELOW \x1b_Gf=100,a=T,i=32,c=2,r=1,z=-1;${png}\x1b\\\r\n`);
    });
    await fallbackCase("glyphs that overflow an empty atlas", "atlas-full", async (page) => {
      // one glyph that finds room in no atlas, not even an empty one: only the pane that draws it cannot use the backdrop
      await page.evaluate(() => window.ovisRendererTest!.refuseGlyph("\u4E00"));
      await page.evaluate((text) => window.ghosttyFixture.print(text), "OVERFLOW-\u4E00\r\n");
    });
    await fallbackCase("a terminal peeked over the chat, with no output", "chat-peek", async (page, right) => {
      await page.evaluate((pane) => document.querySelector(pane)!.closest(".terminal-stack")!.classList.add("is-chat", "is-peek"), right);
    });
  }
  {
    // R-04's visual cases drawn by WebGL2 and by DOM side by side, at a desktop and a phone width: a CJK syllable fills its
    // two cells, low-contrast text gets the same readable ink, a Powerline separator spans the row, Kitty, iTerm2 and
    // sixel pictures show their colour over the text, and an IME composition sits above the text and takes the pointer.
    // Each look is saved beside the other in the evidence folder
    const png = (rgb: [number, number, number]) => squarePng(rgb).toString("base64");
    const sixel = `\x1bP0;1q"1;1;24;48#1;2;100;0;100${Array(8).fill("!24~").join("-")}\x1b\\`;
    const cases = [
      "\x1b[2J\x1b[H\uD55C\uAD6D \u6F22\u5B57",
      "\x1b[2;1H\x1b[38;2;120;120;120;48;2;100;100;100mLOWCONTRAST\x1b[0m",
      "\x1b[3;1H\x1b[38;2;0;128;255;48;2;40;40;40mA\x1b[38;2;40;40;40;48;2;0;128;255m\ue0b0\x1b[0m \uf07c",
      "\x1b[4;1H\x1b[3md\x1b[0m\x1b[4;11H\x1b[3md\x1b[0;48;2;200;0;0m \x1b[0m",
      `\x1b[5;1H\x1b_Gf=100,a=T,i=41,c=4,r=2,z=0;${png([0, 200, 0])}\x1b\\`,
      `\x1b[5;11H\x1b]1337;File=inline=1;width=4;height=2;preserveAspectRatio=0:${png([0, 0, 220])}\x07`,
      `\x1b[5;21H${sixel}`,
      "\x1b[9;1H\x1b[38;2;255;255;255;48;2;0;0;0m W한 \x1b[0m",
      "\x1b[10;1H\x1b[48;2;0;255;0m \u{1f600} \x1b[0m",
      "\x1b[12;1H",
    ].join("");
    type Look = { cjk: number[]; lcd: number[]; ink: number[]; powerline: { height: number; amount: number }; icon: number[]; italic: number[]; covered: number; pictures: number[][]; ime: boolean };
    const look = async (renderer: string, screen: typeof DESKTOP, name: string): Promise<Look> => {
      const page = await open(browser, port, prefix, renderer, screen);
      assert.equal(await kind(page), renderer, `R-04 ${name}: the pane draws with ${renderer}`);
      await print(page, cases, "R04-CASES");
      // the cases are drawn by the renderer asked for, not by a DOM fallback they set off
      const drawnBy = () => page.evaluate((pane) => `${document.querySelector(pane)?.getAttribute("data-renderer-kind")}/${document.querySelector(pane)?.getAttribute("data-renderer-fallback") ?? ""}`, PANE);
      assert.equal(await drawnBy(), `${renderer}/`, `R-04 ${name}: the cases are drawn with ${renderer}`);
      const blank = await cellPixels(page, 30, 0);
      const inked = (pixels: number[][]): number => pixels.filter((pixel, i) => differs(pixel, blank[i] ?? blank[0]!)).length;
      const cjk = [];
      for (const column of [0, 1, 2, 3]) cjk.push(inked(await cellPixels(page, column, 0)));
      // White on black has unequal RGB channels only where the browser smoothed an edge with subpixels.
      // Compare with DOM on this machine: some systems use greyscale smoothing for all text.
      const lcd = [];
      for (const column of [1, 2]) lcd.push((await cellPixels(page, column, 8)).filter((pixel) => Math.max(...pixel) - Math.min(...pixel) > 30).length);
      // An emoji uploaded from the opaque mask canvas would have a solid black box around it.
      const emoji = await cellPixels(page, 1, 9);
      const green = emoji.filter((pixel) => !differs(pixel, [0, 255, 0])).length;
      assert.ok(green > emoji.length / 4, "the green cell shows through the emoji's transparent pixels");
      assert.ok(emoji.length - green >= 3, "the emoji itself is visible over the green cell");
      const letter = await cellPixels(page, 0, 1);
      const distance = (pixel: number[]): number => pixel.reduce((sum, value) => sum + Math.abs(value - 100), 0);
      const ink = letter.reduce((best, pixel) => (distance(pixel) > distance(best) ? pixel : best), letter[0]!);
      // the separator's ink (its colour, 40,40,40, on the blue background): the share of the row's height it reaches,
      // and how much of the cell it fills
      const separator = await cellImage(page, 1, 2);
      const isInk = (pixel: number[]): boolean => !differs(pixel, [40, 40, 40]);
      const lines = separator.pixels.length / separator.width;
      let reached = 0;
      for (let y = 0; y < lines; y++) if (separator.pixels.slice(y * separator.width, (y + 1) * separator.width).some(isInk)) reached++;
      const powerline = { height: reached / lines, amount: separator.pixels.filter(isInk).length / separator.pixels.length };
      // a Nerd icon (1em wide) fitted to its cell: ink in it, none spilt into the next one
      const icon = [inked(await cellPixels(page, 3, 2)), inked(await cellPixels(page, 4, 2))];
      // an italic d, whose ascender leans over the next cell: its ink there, not cut at the cell's edge
      const italic = [inked(await cellPixels(page, 0, 3)), inked(await cellPixels(page, 1, 3))];
      // the same d before a red space: the red box is drawn over its lean, so the red cell holds none of its ink
      const covered = (await cellPixels(page, 11, 3)).filter((pixel) => differs(pixel, [200, 0, 0])).length;
      const pictures = [centre(await cellPixels(page, 1, 4)), centre(await cellPixels(page, 11, 4)), centre(await cellPixels(page, 20, 4))];
      await page.screenshot(evidence ? { path: join(evidence, `webgl2-r04-${name}-${renderer}.png`) } : {});
      // an IME composition at the cursor: drawn above the text and the hit target there
      await page.locator(`${PANE} .xterm-helper-textarea`).focus();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", { text: "\uD55C", selectionStart: 1, selectionEnd: 1 });
      const view = page.locator(`${PANE} .composition-view.active`);
      await view.waitFor();
      const ime = await view.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
      if (evidence) await page.screenshot({ path: join(evidence, `webgl2-r04-${name}-${renderer}-ime.png`) });
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      assert.equal(await drawnBy(), `${renderer}/`, `R-04 ${name}: still drawn with ${renderer} after the composition`);
      await page.context().close();
      return { cjk, lcd, ink, powerline, icon, italic, covered, pictures, ime };
    };
    for (const [name, screen] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
      const dom = await look("dom", screen, name), gl = await look("webgl2", screen, name);
      const at = `R-04 ${name}`;
      dom.lcd.forEach((pixels, i) => {
        if (pixels >= 4) assert.ok(gl.lcd[i]! >= pixels / 2, `${at}: preserve subpixel edges on ${i ? "한" : "W"} (${gl.lcd[i]} vs DOM ${pixels})`);
      });
      for (const column of [0, 1, 2, 3]) {
        assert.ok(gl.cjk[column]! >= 3 && gl.cjk[column]! >= dom.cjk[column]! / 2, `${at}: each Hangul syllable holds ink in column ${column} as DOM's does (${gl.cjk[column]} vs ${dom.cjk[column]})`);
      }
      assert.ok(gl.ink.every((value, i) => Math.abs(value - dom.ink[i]!) <= 12), `${at}: low-contrast text gets DOM's readable ink (${gl.ink.join(",")} vs ${dom.ink.join(",")})`);
      assert.ok(gl.powerline.height >= dom.powerline.height - 0.1, `${at}: the Powerline separator reaches as much of the row's height as DOM's (${JSON.stringify({ gl: gl.powerline, dom: dom.powerline })})`);
      assert.ok(Math.abs(gl.powerline.amount - dom.powerline.amount) <= 0.2, `${at}: the Powerline separator fills its cell as DOM's does (${JSON.stringify({ gl: gl.powerline, dom: dom.powerline })})`);
      assert.ok(gl.icon[0]! >= 3 && gl.icon[0]! >= dom.icon[0]! / 2 && gl.icon[0]! <= dom.icon[0]! * 2 && gl.icon[1]! <= dom.icon[1]! + 3, `${at}: a Nerd icon is fitted to its cell as DOM's is (${gl.icon.join("/")} vs ${dom.icon.join("/")})`);
      // the lean is a pixel or two wide at a desktop's scale, where hinting can move it: the DOM row must show it on the
      // phone's (twice the pixels), and wherever it does, WebGL2 shows as much; where it does not, WebGL2 adds none
      if (screen.deviceScaleFactor > 1) assert.ok(dom.italic[1]! >= 3, `${at}: DOM draws an italic d's ascender over the next cell (${dom.italic.join("/")})`);
      assert.ok(dom.italic[1]! >= 3 ? gl.italic[1]! >= dom.italic[1]! / 2 && gl.italic[1]! <= dom.italic[1]! * 2 : gl.italic[1]! <= dom.italic[1]! + 3, `${at}: an italic d's ascender leans into the next cell as DOM's does (${gl.italic.join("/")} vs ${dom.italic.join("/")})`);
      assert.ok(gl.covered <= dom.covered + 2, `${at}: a later cell's own background covers an italic d's lean as DOM's does (${gl.covered} vs ${dom.covered} pixels of ink in the red cell)`);
      for (const [i, expected] of [[0, 200, 0], [0, 0, 220], [255, 0, 255]].entries()) {
        assert.ok(gl.pictures[i]!.every((value, j) => Math.abs(value - expected[j]!) <= 8) && gl.pictures[i]!.every((value, j) => Math.abs(value - dom.pictures[i]![j]!) <= 8), `${at}: picture ${i} (Kitty, iTerm2, sixel) shows its colour (${gl.pictures[i]!.join(",")} vs DOM ${dom.pictures[i]!.join(",")})`);
      }
      assert.ok(gl.ime && dom.ime, `${at}: the IME composition is above the text and takes the pointer (webgl2 ${gl.ime}, dom ${dom.ime})`);
      console.log(`PASS WebGL2 R-04 ${name}: CJK ink ${gl.cjk.join("/")} vs ${dom.cjk.join("/")}, italic ink ${gl.italic.join("/")} vs ${dom.italic.join("/")}, covered ${gl.covered} vs ${dom.covered}, contrast ink ${gl.ink.join(",")} vs ${dom.ink.join(",")}, Powerline height ${gl.powerline.height.toFixed(2)} vs ${dom.powerline.height.toFixed(2)} and fill ${gl.powerline.amount.toFixed(2)} vs ${dom.powerline.amount.toFixed(2)}, pictures and IME as DOM`);
    }
  }
  {
    // two panes, each with its own marker, swapped and one zoomed with no new output: each is drawn where it is now,
    // and nothing stays where a pane was. Only one pane is drawn at a time, so a pane drawn later must not wipe one
    // drawn before it
    const page = await open(browser, port, prefix, "webgl2");
    const ids = () => page.evaluate(() => [...document.querySelectorAll("[data-layout-pane]:not(.is-hidden)")].map((frame) => frame.getAttribute("data-layout-pane")!));
    const paneOf = (id: string) => `[data-layout-pane="${id}"] .pane-terminal[data-renderer='ghostty']`;
    const left = panes.shell;
    await print(page, "\x1b[2J\x1b[H\x1b[48;2;255;0;0m   \x1b[0m LEFT-PANE\r\n", "LEFT-DRAWN");
    const api = (path: string, body: Record<string, unknown>) => page.evaluate(async ([path, body]) => (await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status, [path, body] as const);
    assert.equal(await api("/api/pane/split", { pane_id: left, direction: "right", focus: true }), 200, "two panes: the demo splits the pane");
    await page.waitForFunction(() => document.querySelectorAll("[data-layout-pane] .pane-terminal[data-renderer-kind='webgl2']").length === 2);
    const right = (await ids()).find((id) => id !== left)!;
    // the fixture prints to the pane attached last: the new one
    await page.evaluate((text) => window.ghosttyFixture.print(text), "\x1b[2J\x1b[H\x1b[48;2;0;0;255m   \x1b[0m RIGHT-PANE\r\nRIGHT-DRAWN\r\n");
    await page.locator(`${paneOf(right)} .ghostty-row`, { hasText: "RIGHT-DRAWN" }).first().waitFor();
    await twoFrames(page);
    const near = (pixel: number[], rgb: number[]) => pixel.every((value, i) => Math.abs(value - rgb[i]!) <= 2);
    const showsBoth = async (when: string) => {
      const red = centre(await cellPixels(page, 1, 0, paneOf(left))), blue = centre(await cellPixels(page, 1, 0, paneOf(right)));
      assert.ok(near(red, [255, 0, 0]) && near(blue, [0, 0, 255]), `two panes, ${when}: each pane's marker is drawn where the pane is (${red.join(",")} / ${blue.join(",")})`);
    };
    await showsBoth("split");
    const frames = await page.locator("[data-layout-pane]:not(.is-hidden)").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        const grid = node.querySelector(".xterm-screen")!.getBoundingClientRect();
        const at = (x: number) => node.contains(document.elementFromPoint(x, grid.top + 5));
        return { left: box.left, right: box.right, shadow: getComputedStyle(node).boxShadow,
          ownsEdges: at(grid.left + 0.5) && at(grid.right - 0.5) };
      }).sort((a, b) => a.left - b.left));
    assert.equal(frames[1]!.left - frames[0]!.right, 1, "one CSS pixel separates the pane borders");
    assert.ok(frames.every((frame) => frame.shadow === "none"), "the active border has no extra ring");
    assert.ok(frames.every((frame) => frame.ownsEdges), "the divider leaves both edge cells selectable");
    const divider = page.locator(".pane-divider.is-vertical").first();
    assert.ok(await divider.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const hit = (x: number, y: number) => document.elementFromPoint(x, y) === el;
      return box.width >= 24 && hit(box.right - 1, box.top + 10)
        && hit(box.left + box.width / 2, box.top + box.height / 2);
    }), "the divider keeps its wide header target and the seam still takes the pointer");
    // the left pane stays idle while the shared atlas starts over and the right one fills it with other glyphs: once the
    // panes move, the left one is drawn again with its own glyphs, not with what took their places in the atlas
    const glyphLeft = await cellPixels(page, 4, 0, paneOf(left));
    const blankLeft = await cellPixels(page, 40, 0, paneOf(left));
    assert.ok(glyphLeft.filter((pixel, i) => differs(pixel, blankLeft[i]!)).length >= 3, "two panes: the left pane's glyph sample holds ink");
    await page.evaluate(() => window.ovisRendererTest!.clearAtlas());
    const fresh = Array.from({ length: 75 }, (_, i) => String.fromCharCode(48 + i)).join("");
    await page.evaluate((text) => window.ghosttyFixture.print(text), `${fresh}\r\nATLAS-REFILLED\r\n`);
    await page.locator(`${paneOf(right)} .ghostty-row`, { hasText: "ATLAS-REFILLED" }).first().waitFor();
    await twoFrames(page);
    const leftAt = () => page.evaluate((id) => document.querySelector(`[data-layout-pane="${id}"]`)!.getBoundingClientRect().left, left);
    const before = await leftAt();
    assert.equal(await api("/api/pane/swap", { pane_id: left, target_pane_id: right }), 200, "two panes: the demo swaps them");
    await page.waitForFunction(([id, x]) => document.querySelector(`[data-layout-pane="${id}"]`)!.getBoundingClientRect().left !== x, [left, before] as const);
    await twoFrames(page);
    await twoFrames(page);
    await showsBoth("swapped");
    const glyphMoved = await cellPixels(page, 4, 0, paneOf(left));
    assert.ok(glyphMoved.length === glyphLeft.length && glyphMoved.every((pixel, i) => pixel.every((value, j) => Math.abs(value - glyphLeft[i]![j]!) <= 2)), "two panes, swapped after the atlas started over: the idle pane shows its own glyph");
    // zoomed: the right-hand pane fills the grid, and the other's marker is nowhere
    const redSpot = await cellPoint(page, 1, 0);
    const redPlace = await page.evaluate((id) => { const box = document.querySelector(`[data-layout-pane="${id}"] .ghostty-layer`)!.getBoundingClientRect(); return { x: box.left, y: box.top }; }, left);
    assert.equal(await api("/api/pane/zoom", { pane_id: right, mode: "on" }), 200, "two panes: the demo zooms one");
    await page.waitForFunction((id) => document.querySelector(`[data-layout-pane="${id}"]`)?.classList.contains("is-hidden") === true, left);
    await twoFrames(page);
    await twoFrames(page);
    const blueZoomed = centre(await cellPixels(page, 1, 0, paneOf(right)));
    const png = (await page.screenshot({ clip: { x: Math.round(redPlace.x + 4), y: Math.round(redPlace.y + 4), width: 1, height: 1 } })).toString("base64");
    const leftover = await page.evaluate(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    }, png);
    assert.ok(near(blueZoomed, [0, 0, 255]), `two panes, zoomed: the zoomed pane's marker is drawn (${blueZoomed.join(",")})`);
    assert.ok(!near(leftover, [255, 0, 0]), `two panes, zoomed: the hidden pane's marker is gone from where it was (${leftover.join(",")}, ${JSON.stringify(redSpot)})`);
    assert.equal(await api("/api/pane/zoom", { pane_id: right, mode: "off" }), 200, "two panes: the demo unzooms");
    await page.waitForFunction((id) => document.querySelector(`[data-layout-pane="${id}"]`)?.classList.contains("is-hidden") === false, left);
    await twoFrames(page);
    await twoFrames(page);
    await showsBoth("unzoomed");
    console.log("PASS WebGL2 two panes: split, swapped, zoomed and unzoomed with no output, each pane drawn where it is and nothing left behind");
    await page.context().close();
  }
  {
    const page = await open(browser, port, prefix, null);
    assert.equal(await kind(page), "dom", "unforced: the same software GPU draws with DOM");
    assert.equal(await page.locator("canvas.ghostty-backdrop, .pane-canvas[data-backdrop]").count(), 0, "unforced: no backdrop");
    console.log("PASS WebGL2 not forced: the pane draws with DOM");
    await page.context().close();
  }
});
