/** Demo-only regression for libghostty output, input and inline pictures. */
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { appContext } from "./app-context.ts";
import { installGhosttyFixture } from "./ghostty-demo-fixture.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { DEFAULT_DARK_ANSI } from "../apps/web/src/lib/ghostty/ansiPalette.ts";
import { readableColor } from "../apps/web/src/lib/terminalFold.ts";
import { openSettingsPage } from "./settings-page.ts";
import { checkGhosttySixel, ghosttyPicture as picture, squarePng } from "./terminal-demo-pictures.ts";

const kittySquare = (id: number, rgb: [number, number, number]): string => {
  const pixels = Buffer.alloc(4 * 4 * 4);
  for (let i = 0; i < 16; i++) pixels.set([...rgb, 255], i * 4);
  return `\x1b_Ga=T,f=32,s=4,v=4,i=${id},c=4,r=2,q=2;${pixels.toString("base64")}\x1b\\`;
};

const itermSquare = (): string => {
  const png = squarePng([0, 128, 0]);
  return `\x1b]1337;File=inline=1;size=${png.length}:${png.toString("base64")}\x07`;
};

const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

/** the renderer this run asked for (scripts/app-context.ts): a run that asked for WebGL2 must draw with it */
const WANT_GL = process.env["OVIS_TEST_RENDERER"] === "webgl2";

/** whether the current pane draws its text with WebGL2, its rows then a text mirror; read at each measurement */
async function drawnWithGl(page: Page): Promise<boolean> {
  const kind = await page.evaluate(() => document.querySelector(".pane-frame.is-current .pane-terminal")?.getAttribute("data-renderer-kind") ?? null);
  if (WANT_GL) assert.equal(kind, "webgl2", "the pane draws with the WebGL2 this run asked for");
  return kind === "webgl2";
}

/** a row's ink as drawn on screen, per cell: pixels unlike the row's blank background, whichever renderer drew them */
interface RowInk { readonly cols: number; readonly height: number; readonly cell: number; readonly ink: (column: number, from?: number, to?: number) => { count: number; top: number; bottom: number; colour: number[] | null }; readonly line: (from: number, to: number) => { y: number; colour: number[] } | null }
async function rowInk(page: Page, has: string, cols: number): Promise<RowInk> {
  // A refit can replace the WebGL mirror between locating a row and measuring it. Find the row and
  // take its measurements in the same frame, waiting for the rebuilt mirror to have text again.
  const measurement = await page.waitForFunction((has) => {
    const layer = document.querySelector(".pane-frame.is-current .ghostty-layer");
    if (!layer) return null;
    const row = [...layer.querySelectorAll(".ghostty-text > .ghostty-row")].find((r) => r.textContent?.includes(has));
    if (!row) return null;
    const style = getComputedStyle(layer);
    return { x: layer.getBoundingClientRect().left, y: row.getBoundingClientRect().top, dpr: window.devicePixelRatio, cw: parseFloat(style.getPropertyValue("--ghostty-cw")), ch: parseFloat(style.getPropertyValue("--ghostty-ch")) };
  }, has);
  const at = await measurement.jsonValue();
  await measurement.dispose();
  assert.ok(at);
  // a blank strip past the text tells the background
  const png = (await page.screenshot({ clip: { x: at.x, y: at.y, width: at.cw * (cols + 4), height: at.ch } })).toString("base64");
  const shot = await page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    return { width: bitmap.width, height: bitmap.height, rgba: [...ctx.getImageData(0, 0, bitmap.width, bitmap.height).data] };
  }, png);
  const pixel = (x: number, y: number) => [0, 1, 2].map((c) => shot.rgba[(y * shot.width + x) * 4 + c]!);
  const background = pixel(shot.width - 2, Math.floor(shot.height / 2));
  // Match the renderer's rounded column edges. The screenshot clips to whole pixels,
  // so dividing its width back into cells can move the last boundary a pixel left.
  const cell = at.cw * at.dpr;
  const far = (rgb: number[]) => rgb.reduce((sum, value, i) => sum + Math.abs(value - background[i]!), 0);
  return {
    cols, height: shot.height, cell,
    // the lowest pixel row whose ink covers most of columns from..to (a line drawn across them), -1 for none
    line(from, to) {
      for (let y = shot.height - 1; y >= 0; y--) {
        let inked = 0, all = 0;
        for (let x = Math.round(from * cell); x < Math.round(to * cell); x++, all++) if (far(pixel(x, y)) >= 60) inked++;
        if (inked >= all * 0.8) return { y, colour: pixel(Math.round(((from + to) / 2) * cell), y) };
      }
      return null;
    },
    // rows from..to (pixel rows of the cell, to excluded): a band, so a glyph and its underline are sampled apart
    ink(column, from = 0, to = shot.height) {
      let count = 0, top = shot.height, bottom = -1, colour: number[] | null = null;
      for (let y = from; y < to; y++) {
        for (let x = Math.round(column * cell); x < Math.round((column + 1) * cell); x++) {
          const rgb = pixel(x, y);
          if (far(rgb) < 60) continue;
          count++;
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          if (colour === null || far(rgb) > far(colour)) colour = rgb;
        }
      }
      return { count, top, bottom, colour };
    },
  };
}
const print = async (page: Page, data: string, marker: string) => {
  await page.evaluate((data) => window.ghosttyFixture.print(data), `${data}${marker}\r\n`);
  await page.waitForFunction((marker) => [...document.querySelectorAll(".pane-frame.is-current .ghostty-row")].some((row) => row.textContent?.includes(marker)), marker);
  await settled(page);
};

async function open(browser: Browser, server: number, prefix: string, kind: "core" | "herdr", { legacyEngine = false, images = false } = {}): Promise<{ page: Page; wasm: string[]; errors: string[] }> {
  const context = await appContext(browser, { viewport: { width: 1280, height: 900 } });
  await context.addInitScript(([legacyEngine, images]) => {
    if (legacyEngine) localStorage.setItem("ovis:terminal-engine", "xterm");
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", alertsOn: false }));
    localStorage.setItem("ovis:terminal-pictures", JSON.stringify(images));
  }, [legacyEngine, images] as const);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const wasm: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => { if (request.url().endsWith(".wasm")) wasm.push(request.url()); });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "warning" && message.text().includes("libghostty")) errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server}${prefix}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=${kind}`);
  await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "BEFORE-LOAD" }).filter({ visible: true }).first().waitFor();
  return { page, wasm, errors };
}

await withDemoBrowser({ tempPrefix: "terminal-ghostty-demo-", afterTransport: `\n<script>(${installGhosttyFixture.toString()})()</script>` }, async ({ browser, port, baseUrl }) => {
  const prefix = "/herdr-web-ui/demo/app/";
  {
    const { page, wasm, errors } = await open(browser, port, prefix, "core");
    await page.locator(".pane-frame.is-current .pane-terminal[data-renderer='ghostty']").waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".pane-frame.is-current .ghostty-row")].some((row) => row.textContent?.includes("BEFORE-LOAD")));
    assert.equal(wasm.length, 1, "core: the module is fetched once");

    const announced = () => page.evaluate(() => document.querySelector(".pane-frame.is-current .ghostty-layer [aria-live]")?.textContent ?? null);
    assert.equal(await announced(), "", "core: the screen a pane opens on is not announced");
    await print(page, "SPOKEN-LINE\r\n", "SPOKEN-DONE");
    assert.ok((await announced())?.includes("SPOKEN-LINE"), `core: a line the program writes is announced (${JSON.stringify(await announced())})`);
    await print(page, Array.from({ length: 60 }, (_, i) => `OLD-${String(i).padStart(2, "0")}`).join("\r\n") + "\r\n", "FILL-DONE");
    await print(page, "NEW-ONLY-LINE\r\n", "NEW-DONE");
    const scrolled = await announced();
    assert.ok(scrolled?.includes("NEW-ONLY-LINE") && !scrolled.includes("OLD-"), `core: a scroll announces only the new line (${JSON.stringify(scrolled)})`);

    const topRow = () => page.evaluate(() => document.querySelector(".pane-frame.is-current .ghostty-row")?.textContent ?? "");
    const screenBox = (await page.locator(".pane-frame.is-current .xterm-screen").boundingBox())!;
    await page.mouse.move(screenBox.x + screenBox.width / 2, screenBox.y + screenBox.height / 3);
    const shownTop = await topRow();
    await page.mouse.wheel(0, -600);
    await page.waitForFunction((top) => document.querySelector(".pane-frame.is-current .ghostty-row")?.textContent !== top, shownTop);
    await settled(page);
    assert.equal(await announced(), scrolled, "core: scrolling back announces nothing");
    await page.mouse.wheel(0, 20000);
    await page.waitForFunction((top) => document.querySelector(".pane-frame.is-current .ghostty-row")?.textContent === top, shownTop);
    await settled(page);
    assert.equal(await announced(), scrolled, "core: scrolling back down announces nothing");

    await print(page, `\x1b[5;3H${kittySquare(7, [255, 0, 0])}`, "RED-PLACED");
    const red = await picture(page);
    assert.deepEqual(red?.rgb, [255, 0, 0], `core: the Kitty picture is drawn (${JSON.stringify(red)})`);
    const cell = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".pane-frame.is-current .ghostty-layer")!).getPropertyValue("--ghostty-ch")));
    assert.equal(red?.top, `${4 * cell}px`, "core: at the row it was placed on");

    await print(page, "\x1b[31mRED-TEXT\x1b[0m\r\n", "COLOURED");
    // read off the screen, whichever renderer drew it: the ink of the first letter against the row's blank background
    const letter = await page.evaluate((defaultRed) => {
      const row = [...document.querySelectorAll<HTMLElement>(".pane-frame.is-current .ghostty-text > .ghostty-row")].find((r) => r.textContent?.includes("RED-TEXT"))!;
      const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        const at = node.textContent!.indexOf("RED-TEXT");
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left, y: box.top, width: box.width, height: box.height, token: getComputedStyle(document.documentElement).getPropertyValue("--term-red").trim() || defaultRed };
      }
      throw new Error("no RED-TEXT in the rows");
    }, DEFAULT_DARK_ANSI[1]);
    const shot = async (x: number): Promise<number[][]> => {
      const png = (await page.screenshot({ clip: { x, y: letter.y, width: letter.width, height: letter.height } })).toString("base64");
      return page.evaluate(async (data) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        const out: number[][] = [];
        for (let i = 0; i < rgba.length; i += 4) out.push([rgba[i]!, rgba[i + 1]!, rgba[i + 2]!]);
        return out;
      }, png);
    };
    const background = (await shot(letter.x + letter.width * 20))[0]!;
    const far = (pixel: number[]) => pixel.reduce((sum, value, i) => sum + Math.abs(value - background[i]!), 0);
    const ink = (await shot(letter.x)).reduce((best, pixel) => (far(pixel) > far(best) ? pixel : best));
    const hex = (rgb: readonly number[]) => `#${rgb.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    const expected = readableColor(letter.token, hex(background), 4.5);
    const want = [1, 3, 5].map((at) => parseInt(expected.slice(at, at + 2), 16));
    assert.ok(ink.every((value, i) => Math.abs(value - want[i]!) <= 28), `core: ANSI red follows the theme token (or xterm's default), made readable as xterm makes it (${hex(ink)} drawn, ${expected} wanted)`);

    // (the X in blue, so the screen tells it by colour, and a plain e after it, unaccented, for the screen's measure)
    await print(page, "e\u0301\u754c\x1b[38;2;0;0;220mX\x1b[0me\r\n", "COMBINED");
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    // the DOM rows are measured by their markup; under WebGL2, where the rows are a mirror, by the ink on screen
    let plainX = 0;
    if (await drawnWithGl(page)) {
      // (the line is written over an older one without clearing it: what lies past the plain e is that line's)
      const combined = await rowInk(page, "\u754cXe", 5);
      const counts = [0, 1, 2, 3, 4].map((column) => combined.ink(column).count);
      plainX = counts[3]!;
      const blue = combined.ink(3).colour;
      assert.ok(counts[1]! > 0 && counts[2]! > 0 && blue !== null && blue[2]! > blue[0]! + 40 && blue[2]! > blue[1]! + 40, `core: the CJK character fills columns 1 and 2, and the blue X is at column 3 (ink by column ${counts.join(",")}, column 3 ${blue?.join(",") ?? "blank"})`);
      // an accented e holds more ink than the plain e after the X: the accent is drawn, on its letter
      assert.ok(counts[0]! >= counts[4]! + 3, `core: the accent is drawn on its letter (${counts[0]} pixels of ink against an unaccented e's ${counts[4]})`);
    } else {
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".pane-frame.is-current .ghostty-wide")].map((cell) => cell.textContent)), ["\u754c"], "core: the wide cell is the CJK character, not the accent");
    }

    // an emoji ZWJ sequence is one two-column cell, as xterm (the cursor, selection and links) counts it
    await print(page, "ABC\u{1F468}\u200D\u{1F469}\u200D\u{1F467}XYZ\r\n", "ZWJ");
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const zwjGl = await drawnWithGl(page);
    if (zwjGl) {
      const family = await rowInk(page, "XYZ", 8);
      const counts = Array.from({ length: 8 }, (_, column) => family.ink(column).count);
      assert.ok(counts[3]! > 0 && counts[4]! > 0, `core: the ZWJ family fills columns 3 and 4 (ink by column ${counts.join(",")})`);
      assert.ok(Math.abs(counts[5]! - plainX) <= plainX * 0.25, `core: the text after a ZWJ family starts at xterm's column 5 (${counts[5]} pixels of ink there, the X at column 3 of the row before has ${plainX})`);
    }
    const zwj = zwjGl ? null : await page.evaluate(() => {
      const layer = document.querySelector(".pane-frame.is-current .ghostty-layer")!;
      const span = [...layer.querySelectorAll<HTMLElement>(".ghostty-row > span")].find((s) => s.textContent?.includes("XYZ"))!;
      const node = [...span.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.startsWith("XYZ"))!;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 1);
      const cw = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-cw"));
      return { column: (range.getBoundingClientRect().left - layer.getBoundingClientRect().left) / cw, wide: [...span.querySelectorAll(".ghostty-wide")].map((cell) => cell.textContent) };
    });
    if (zwj) {
      assert.deepEqual(zwj.wide, ["\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"], "core: the ZWJ family is one wide cell");
      assert.ok(Math.abs(zwj.column - 5) < 0.1, `core: the text after a ZWJ family starts at xterm's column 5 (${zwj.column})`);
    }

    // Claude Code's ⎿ comes from a fallback face whose advance is not one cell: the rest of its run stays on the grid
    await print(page, "  ⎿  Wrote \x1b[1m71\x1b[0m lines\r\n", "MISFIT");
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const misfit = await drawnWithGl(page) ? null : await page.evaluate(() => {
      const layer = document.querySelector(".pane-frame.is-current .ghostty-layer")!;
      const row = [...layer.querySelectorAll<HTMLElement>(".ghostty-row")].find((r) => r.textContent?.includes("Wrote 71"))!;
      const cw = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-cw"));
      const column = (letter: string): number => {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent!.indexOf(letter);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          return (range.getBoundingClientRect().left - layer.getBoundingClientRect().left) / cw;
        }
        return Number.NaN;
      };
      return { wrote: column("W"), bold: column("7") };
    });
    if (misfit) {
      assert.ok(Math.abs(misfit.wrote - 5) < 0.1 && Math.abs(misfit.bold - 11) < 0.1, `core: the text after a ⎿ keeps its columns, Wrote at 5 and the bold 71 at 11 (${misfit.wrote}, ${misfit.bold})`);
    }

    await page.locator(".pane-frame.is-current .xterm-helper-textarea").focus();
    const cursor = page.locator(".pane-frame.is-current .terminal.focus .ghostty-cursor");
    await page.evaluate(() => window.ghosttyFixture.print("\x1b[1 q"));
    await page.waitForFunction(() => document.querySelector('.pane-frame.is-current .ghostty-cursor[data-blink="true"]'));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const animation = () => cursor.evaluate((node) => getComputedStyle(node).animationName);
    assert.equal(await animation(), "ghostty-cursor-blink");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await animation(), "none", "reduced motion suppresses even a focused blinking cursor");
    await page.emulateMedia({ reducedMotion: null });
    await page.evaluate(() => window.ghosttyFixture.print("\x1b[2 q"));
    await page.waitForFunction(() => document.querySelector('.pane-frame.is-current .ghostty-cursor[data-blink="false"]'));
    assert.equal(await animation(), "none", "the program requested a steady block");

    const cursorLeft = () => page.evaluate(() => parseFloat(document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-cursor")!.style.left));
    await page.evaluate(() => window.ghosttyFixture.print("ab"));
    await page.waitForFunction(() => parseFloat(document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-cursor")!.style.left) > 0);
    const afterText = await cursorLeft();
    await page.evaluate(() => window.ghosttyFixture.print("\x1b[D"));
    await page.waitForFunction((left) => parseFloat(document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-cursor")!.style.left) < left, afterText);
    assert.ok(Math.abs(await cursorLeft() - afterText / 2) < 0.5, `core: a Left arrow moves the drawn cursor back one cell (${afterText} -> ${await cursorLeft()})`);
    await print(page, "\r\n", "ARROWS");

    // (the Q after the icon in red, so the screen tells it from any of the icon's ink by colour)
    await print(page, "\x1b[4m\uD55C\x1b[24m\ue0a0\x1b[38;2;220;0;0mQ\x1b[0m|\ue0b0\r\nPLAIN-\x1b[38;2;220;0;0mQ\x1b[0m\r\n", "GLYPHS");
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const glyphsGl = await drawnWithGl(page);
    if (glyphsGl) {
      const row = await rowInk(page, "Q|", 6), plain = await rowInk(page, "PLAIN-Q", 7);
      // the underline is a line across both of the syllable's cells; the syllable's own ink is above it in both
      const underline = row.line(0, 2);
      assert.ok(underline !== null && underline.y >= row.height / 2, `core: an underlined Hangul syllable is underlined (${JSON.stringify(underline)})`);
      const [hangulLeft, hangulRight] = [row.ink(0, 0, underline.y - 1), row.ink(1, 0, underline.y - 1)];
      assert.ok(hangulLeft.count >= 3 && hangulRight.count >= 3, `core: a Hangul syllable fills its two cells (${hangulLeft.count}/${hangulRight.count} pixels above its underline)`);
      const [icon, q, separator, plainQ] = [row.ink(2), row.ink(3), row.ink(5), plain.ink(6)];
      // inside its row, untouched by either edge, and centred in it as a glyph fitted to its cell is (not pushed down)
      const iconMiddle = (icon.top + icon.bottom) / 2 / row.height;
      assert.ok(icon.count > 0 && icon.top > 0 && icon.bottom < row.height - 1 && iconMiddle >= 0.3 && iconMiddle <= 0.7, `core: a fitted icon stands inside its row (${icon.top} to ${icon.bottom} of ${row.height})`);
      assert.ok((separator.bottom - separator.top + 1) / row.height >= 0.75, `core: a Powerline separator keeps the row's full height (${separator.bottom - separator.top + 1} of ${row.height})`);
      // the cell after the icon holds a Q and nothing of the icon: as much ink as a plain Q, on the same baseline
      const red = (rgb: number[] | null) => rgb !== null && rgb[0]! > rgb[1]! + 40 && rgb[0]! > rgb[2]! + 40;
      assert.ok(red(q.colour) && !red(icon.colour), `core: the red Q is at column 3, apart from the icon (${q.colour?.join(",") ?? "blank"} against ${icon.colour?.join(",") ?? "blank"})`);
      assert.ok(Math.abs(q.count - plainQ.count) <= plainQ.count * 0.25 && Math.abs(q.bottom - plainQ.bottom) <= 1, `core: the text after them starts at xterm's column 3, on the row's baseline (Q ${q.count} pixels to ${q.bottom}, a plain Q ${plainQ.count} to ${plainQ.bottom})`);
    }
    const glyphs = glyphsGl ? null : await page.evaluate(() => {
      const layer = document.querySelector(".pane-frame.is-current .ghostty-layer")!;
      const cw = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-cw"));
      const row = [...layer.querySelectorAll<HTMLElement>(".ghostty-row")].find((r) => r.textContent?.includes("Q|"))!;
      const plain = [...layer.querySelectorAll<HTMLElement>(".ghostty-row")].find((r) => r.textContent?.includes("PLAIN-Q"))!;
      const box = (char: string, within = row) => {
        const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent?.indexOf(char) ?? -1;
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + char.length);
          return { rect: range.getBoundingClientRect(), parent: node.parentElement! };
        }
        throw new Error(`no ${char} in the row`);
      };
      const hangul = box("\uD55C");
      const icon = box("\ue0a0");
      const left = layer.getBoundingClientRect().left;
      const top = row.getBoundingClientRect().top;
      const ch = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-ch"));
      return {
        fill: hangul.rect.width / (2 * cw),
        centre: (hangul.rect.left + hangul.rect.width / 2 - left) / cw,
        scale: parseFloat(getComputedStyle(hangul.parent).fontSize) / parseFloat(getComputedStyle(layer).fontSize),
        transform: getComputedStyle(hangul.parent).transform,
        underline: getComputedStyle(hangul.parent).textDecorationLine,
        icon: icon.rect.width / cw,
        iconInRow: icon.rect.top >= top - 0.5 && icon.rect.bottom <= top + ch + 0.5,
        separator: box("\ue0b0").rect.height / ch,
        textDrop: (box("Q").rect.top - top) - (box("Q", plain).rect.top - plain.getBoundingClientRect().top),
        column: (box("Q").rect.left - left) / cw,
      };
    });
    if (glyphs) {
      assert.ok(glyphs.fill >= 0.82 && glyphs.fill <= 1 && Math.abs(glyphs.centre - 1) < 0.05,
        `core: Hangul is centred within two cells (${JSON.stringify(glyphs)})`);
      assert.equal(glyphs.transform, "none", "Hangul is never stretched horizontally");
      assert.ok(Math.abs(glyphs.scale - 1.16) < 0.001, `core: narrow Hangul grows uniformly by 16% (${JSON.stringify(glyphs)})`);
      assert.ok(glyphs.underline.includes("underline"), `core: an underlined Hangul syllable is underlined (${glyphs.underline})`);
      assert.ok(glyphs.icon <= 1.05, `core: a Nerd Font icon stays in its one cell (${glyphs.icon} cells)`);
      assert.ok(glyphs.iconInRow, "core: a fitted icon stands inside its row, not on its clipped box's bottom edge");
      assert.ok(glyphs.separator >= 0.75, `core: a Powerline separator keeps the row's full height (${glyphs.separator} rows)`);
      assert.ok(Math.abs(glyphs.textDrop) < 0.5, `core: the text after an icon stands on the row's baseline (${glyphs.textDrop}px lower)`);
      assert.ok(Math.abs(glyphs.column - 3) < 0.1, `core: the text after them starts at xterm's column 3 (${glyphs.column})`);
    }

    // a bold, coloured, underlined wide cell: bold (xterm's own rule would set its box to normal), and its underline in its colour
    await print(page, "\x1b[1;32;4m\uAC00\x1b[0m|\r\n", "BOLDLINE");
    const boldGl = await drawnWithGl(page);
    if (boldGl) {
      // the same syllable, underlined in the same colour but not bold: the glyphs are compared above their underlines
      await print(page, "\x1b[32;4m\uAC00\x1b[0m!\r\n", "THINLINE");
      const bold = await rowInk(page, "\uAC00|", 3), thin = await rowInk(page, "\uAC00!", 3);
      const boldLine = bold.line(0, 2), thinLine = thin.line(0, 2);
      assert.ok(boldLine !== null && thinLine !== null, `core: both syllables are underlined (${JSON.stringify([boldLine, thinLine])})`);
      const above = (row: RowInk, y: number) => row.ink(0, 0, y - 1).count + row.ink(1, 0, y - 1).count;
      assert.ok(above(bold, boldLine.y) > above(thin, thinLine.y) * 1.1, `core: a bold wide cell is drawn bold (${above(bold, boldLine.y)} against ${above(thin, thinLine.y)} pixels above the underline)`);
      // the underline's own pixels against the glyph's above it
      const glyph = bold.ink(0, 0, boldLine.y - 1).colour;
      assert.ok(glyph !== null && boldLine.colour.every((value, i) => Math.abs(value - glyph[i]!) <= 40), `core: an underline is in its text's colour (${boldLine.colour.join(",")} against ${glyph?.join(",") ?? "none"})`);
    }
    const boldLine = boldGl ? null : await page.evaluate(() => {
      const glyph = [...document.querySelectorAll<HTMLElement>(".pane-frame.is-current .ghostty-wide, .pane-frame.is-current .ghostty-fit")].filter((el) => el.textContent === "\uAC00").at(-1)!;
      const lined = glyph.closest<HTMLElement>("[style*='text-decoration']")!;
      return { weight: getComputedStyle(glyph).fontWeight, glyph: getComputedStyle(glyph).color, line: getComputedStyle(lined).textDecorationColor, lineColor: getComputedStyle(lined).color };
    });
    if (boldLine) {
      assert.ok(Number(boldLine.weight) >= 600, `core: a bold wide cell is drawn bold (${boldLine.weight})`);
      assert.equal(boldLine.line === "currentcolor" ? boldLine.lineColor : boldLine.line, boldLine.glyph, "core: an underline is in its text's colour");
    }

    await print(page, "\x1b_Ga=d,d=I,i=7,q=2\x1b\\", "RED-DELETED");
    assert.equal(await picture(page), null, "core: a picture the program deletes goes");

    // j, the syllable and ~ each in a colour of its own, so the screen tells which is where
    await print(page, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi\x1b[38;2;220;0;0mj\x1b[38;2;0;150;0m\uAC00\x1b[38;2;0;0;220m~\x1b[0m\r\n", "RULER");
    await page.evaluate(() => { window.ghosttyRuler = () => {
      const layer = document.querySelector(".pane-frame.is-current .ghostty-layer")!;
      const cw = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-cw"));
      const row = [...layer.querySelectorAll<HTMLElement>(".ghostty-row")].find((r) => r.textContent?.startsWith("ABCDEFGHIJ"))!;
      const at = (char: string) => {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const index = node.textContent?.indexOf(char) ?? -1;
          if (index < 0) continue;
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const cell = node.parentElement?.closest(".ghostty-wide");
          return ((cell ?? range).getBoundingClientRect().left - row.getBoundingClientRect().left) / cw;
        }
        throw new Error(`no ${char} in the ruler`);
      };
      return { latin: at("j"), hangul: at("\uAC00"), after: at("~") };
    }; });
    const columnsKept = async (when: string) => {
      if (await drawnWithGl(page)) {
        // under WebGL2 the rows are a mirror whose wide characters keep their font's width: the columns are read off the
        // screen by colour (j red at 35, the syllable green at 36 and 37, ~ blue at 38, nothing at 39), a frame at a time
        // until the refit has drawn (bounded)
        const hue = (rgb: number[] | null): string => rgb === null ? "-" : rgb[0]! > rgb[1]! + 40 && rgb[0]! > rgb[2]! + 40 ? "r" : rgb[1]! > rgb[0]! + 30 && rgb[1]! > rgb[2]! + 30 ? "g" : rgb[2]! > rgb[0]! + 40 && rgb[2]! > rgb[1]! + 40 ? "b" : "?";
        let seen = "";
        for (let frame = 0; frame < 120; frame++) {
          await settled(page);
          const ruler = await rowInk(page, "ABCDEFGHIJ", 40);
          seen = [35, 36, 37, 38, 39].map((column) => hue(ruler.ink(column).colour)).join("");
          if (seen === "rggb-") return;
        }
        assert.fail(`core, ${when}: Latin keeps xterm's cells, and the Hangul and Latin after it their columns (colours in columns 35 to 39: ${seen}, wanted rggb-)`);
      }
      const kept = await page.waitForFunction(() => {
        const columns = window.ghosttyRuler!();
        return Math.abs(columns.latin - 35) < 0.2 && Math.abs(columns.hangul - 36) < 0.2 && Math.abs(columns.after - 38) < 0.2;
      }, undefined, { timeout: 5000 }).then(() => true, () => false);
      assert.ok(kept, `core, ${when}: Latin keeps xterm's cells, and the Hangul and Latin after it their columns (${JSON.stringify(await page.evaluate(() => window.ghosttyRuler!()))})`);
    };
    // the spacing a fit taken against xterm's old screen leaves behind (the cell read as 928px over 110 columns instead of
    // 119): the next fit, at the new grid, must space the layer from the font alone, not from what is left
    const staleFit = () => page.evaluate(() => { document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-layer")!.style.letterSpacing = "0.64px"; });
    for (const width of [1100, 1137, 1174, 1211]) {
      await staleFit();
      await page.setViewportSize({ width, height: 900 });
      await columnsKept(`a ${width}px window after a fit against the old screen`);
    }
    for (const view of ["Chat", "Terminal", "Chat", "Terminal"]) {
      await page.getByRole("radio", { name: view, exact: true }).or(page.getByRole("button", { name: view, exact: true })).first().click();
      if (view === "Terminal") {
        await page.locator(".pane-frame.is-current .pane-terminal[data-renderer='ghostty']").waitFor();
        await columnsKept("back from Chat");
      }
    }
    // the chat lens adopts the pane's grid as another device sizes it. xterm's renderer is paused under it: it tells a resize
    // at once but resizes its screen from an idle task, and the screen sits in a `content-visibility: hidden` subtree where
    // no ResizeObserver fires. A grid widened and given back under Chat left a layer sized from the screen measuring the
    // wide screen against this device's columns, every cell three times its glyph once back (#3366)
    const grid = await page.evaluate(() => {
      const layer = document.querySelector(".pane-frame.is-current .ghostty-layer")!;
      const screen = document.querySelector<HTMLElement>(".pane-frame.is-current .xterm-screen")!;
      const cell = (name: string) => parseFloat(getComputedStyle(layer).getPropertyValue(name));
      return { cols: Math.round(screen.offsetWidth / cell("--ghostty-cw")), rows: Math.round(screen.offsetHeight / cell("--ghostty-ch")), width: screen.style.width };
    });
    await page.getByRole("radio", { name: "Chat", exact: true }).or(page.getByRole("button", { name: "Chat", exact: true })).first().click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".pane-frame.is-current .pane-terminal")!).contentVisibility === "hidden", undefined, { timeout: 5000 });
    await settled(page);
    await page.evaluate(({ cols, rows }) => window.ghosttyFixture.geometry(cols * 3, rows), grid);
    await page.waitForFunction((width) => document.querySelector<HTMLElement>(".pane-frame.is-current .xterm-screen")!.style.width !== width, grid.width);
    await page.evaluate(({ cols, rows }) => window.ghosttyFixture.geometry(cols, rows), grid);
    await page.getByRole("radio", { name: "Terminal", exact: true }).or(page.getByRole("button", { name: "Terminal", exact: true })).first().click();
    await page.locator(".pane-frame.is-current .pane-terminal[data-renderer='ghostty']").waitFor();
    // xterm resizes its screen from an idle task: compare cells once the screen is the given-back grid's again
    await page.waitForFunction((width) => document.querySelector<HTMLElement>(".pane-frame.is-current .xterm-screen")!.style.width === width, grid.width, { timeout: 5000 });
    const cells = await page.evaluate((cols) => ({
      layer: parseFloat(getComputedStyle(document.querySelector(".pane-frame.is-current .ghostty-layer")!).getPropertyValue("--ghostty-cw")),
      xterm: document.querySelector<HTMLElement>(".pane-frame.is-current .xterm-screen")!.offsetWidth / cols,
    }), grid.cols);
    assert.ok(Math.abs(cells.layer - cells.xterm) < 0.01, `core, back from Chat after a grid widened and given back there: the layer's cell is xterm's (${JSON.stringify(cells)})`);
    await columnsKept("back from Chat, where another device widened the grid and gave it back");
    // Settings covers the pane: under WebGL2, whose columns are read off the screen, it is closed after each step
    const closeEach = await drawnWithGl(page);
    const steps = ["Increase", "Increase", "Increase", "Decrease", "Decrease"];
    const cellHeight = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".pane-frame.is-current .ghostty-layer")!).getPropertyValue("--ghostty-ch")));
    for (const [index, step] of steps.entries()) {
      if (index === 0 || closeEach) {
        await page.getByRole("button", { name: "Settings", exact: true }).first().click();
        await openSettingsPage(page, "Appearance");
      }
      const before = await cellHeight();
      await staleFit();
      await page.getByRole("button", { name: `${step} terminal font size`, exact: true }).click();
      if (closeEach) {
        await page.keyboard.press("Escape");
        await page.locator(".settings-dialog").waitFor({ state: "detached" });
      }
      // the terminal took the new size: its cells grew or shrank, so the ruler is read at the new cells, never off a
      // frame drawn at the old ones
      const resized = await page.waitForFunction(([was, grow]) => {
        const now = parseFloat(getComputedStyle(document.querySelector(".pane-frame.is-current .ghostty-layer")!).getPropertyValue("--ghostty-ch"));
        return grow ? now > was : now < was;
      }, [before, step === "Increase"] as const, { timeout: 5000 }).then(() => true, () => false);
      assert.ok(resized, `core, ${step} terminal font size: the terminal's cells change size (${before}px, then ${await cellHeight()}px)`);
      await columnsKept(`${step} terminal font size after a fit against the old screen`);
    }
    if (!closeEach) {
      await page.keyboard.press("Escape");
      await page.locator(".settings-dialog").waitFor({ state: "detached" });
    }

    await page.locator(".pane-frame.is-current .pane-terminal").click();
    await page.keyboard.type("x");
    await page.waitForFunction(() => window.ghosttyFixture.inputs.some((frame) => frame.type === "input" && frame.text === "x"));
    assert.deepEqual(errors, [], "core: no page errors");
    await page.context().close();
  }
  {
    const { page, errors } = await open(browser, port, prefix, "core", { images: true });
    const marker = "IT2-AFTER";
    await print(page, "\x1b[2J\x1b[H" + itermSquare(), marker);
    const placement = await page.evaluate((marker) => {
      const layer = document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-layer");
      if (!layer) return null;
      const rows = [...layer.querySelectorAll(".ghostty-row")];
      const row = rows.findIndex((line) => line.textContent?.includes(marker));
      return { row, col: rows[row]?.textContent?.indexOf(marker), height: parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-ch")) };
    }, marker);
    assert.ok(placement && placement.row === Math.ceil(24 / placement.height) - 1 && placement.col === 0,
      "core, iTerm2 picture: following text starts at the left of the last picture row: " + JSON.stringify(placement));
    assert.deepEqual((await picture(page))?.rgb, [0, 128, 0], "core, iTerm2 picture: the picture is drawn where it was placed");

    // Seeing the marker and the new colour together proves the GIF decoded before the following text.
    const gif = Buffer.from("474946383961010001008000000000ffffff002c00000000010001000002024401003b", "hex").toString("base64");
    await print(page, "\x1b_Ga=d,d=A\x1b\\\x1b[H\x1b]1337;File=inline=1;width=2:" + gif + "\x07", "GIF-AFTER");
    assert.deepEqual((await picture(page))?.rgb, [0, 0, 255], "core, iTerm2 GIF: libghostty draws the browser-converted picture");
    await checkGhosttySixel(page, print);
    assert.deepEqual(errors, [], "core, inline pictures: no page errors");
    await page.context().close();
  }
  {
    const { page, wasm, errors } = await open(browser, port, prefix, "herdr");
    await page.locator(".pane-frame.is-current .pane-terminal[data-renderer='ghostty']").waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".pane-frame.is-current .ghostty-row")].some((row) => row.textContent?.includes("BEFORE-LOAD")));
    await print(page, "HERDR-LINE\r\n", "HERDR-DONE");
    assert.equal(wasm.length, 1, "herdr: the module is fetched once");
    await page.locator(".pane-frame.is-current .pane-terminal").click();
    await page.keyboard.type("y");
    await page.waitForFunction(() => window.ghosttyFixture.inputs.some((frame) => frame.type === "input" && frame.text === "y"));
    assert.deepEqual(errors, [], "herdr: no page errors");
    await page.context().close();
  }
  {
    // libghostty stops while the pane is shown: a new engine starts and the pane is attached again, so the server
    // (here the fixture, which paints BEFORE-LOAD on every attach) draws it anew without the program writing anything
    const { page, errors } = await open(browser, port, prefix, "core");
    await page.locator(".pane-frame.is-current .pane-terminal[data-renderer='ghostty']").waitFor();
    await print(page, "\x1b[H\x1b[2JBEFORE-STOP\r\n", "STOP-READY");
    await page.waitForFunction(() => ![...document.querySelectorAll(".pane-frame.is-current .ghostty-row")].some((row) => row.textContent?.includes("BEFORE-LOAD")));
    await page.evaluate(() => (document.querySelector(".pane-frame.is-current .pane-terminal") as HTMLElement & { failTerminal(): void }).failTerminal());
    await page.waitForFunction(() => [...document.querySelectorAll(".pane-frame.is-current .ghostty-row")].some((row) => row.textContent?.includes("BEFORE-LOAD")), undefined, { timeout: 10000 });
    await page.locator(".pane-frame.is-current .pane-terminal").click();
    await page.keyboard.type("r");
    await page.waitForFunction(() => window.ghosttyFixture.inputs.some((frame) => frame.type === "input" && frame.text === "r"));
    assert.deepEqual(errors.filter((error) => !error.includes("libghostty")), [], "restart: no page errors");
    await page.context().close();
    console.log("PASS libghostty stopping mid-session: a new engine draws the pane again and takes typing");
  }
  {
    // the module never loads: the terminal starts over a few times, then the pane says so instead of staying blank
    const context = await appContext(browser, { viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", alertsOn: false })));
    await context.route(/\.wasm$/, (route) => route.abort());
    const page = await context.newPage();
    await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core`);
    await page.getByText("This terminal could not be drawn. Reload the page to try again.").waitFor({ timeout: 15000 });
    assert.equal(await page.locator(".pane-frame.is-current .xterm-helper-textarea").evaluate((field: HTMLTextAreaElement) => field.readOnly), true, "no module: the blank grid takes no typing");
    await context.close();
    console.log("PASS libghostty that never loads: the pane says so and takes no typing");
  }
  for (const kind of ["herdr", "core"] as const) {
    const { page, wasm, errors } = await open(browser, port, prefix, kind, { legacyEngine: true });
    await page.locator(".pane-frame.is-current .pane-terminal[data-renderer='ghostty']").waitFor();
    await print(page, "STORED-OFF\r\n", "STORED-OFF-DONE");
    assert.equal(wasm.length, 1, `${kind}, legacy engine preference ignored: the module is fetched`);
    assert.deepEqual(errors, [], `${kind}, legacy engine preference ignored: no page errors`);
    await page.context().close();
  }
  console.log("PASS libghostty: draws every pane, a herdr-core one from its first byte with Kitty pictures, herdr's own too, also where the old engine preference was set");
});
