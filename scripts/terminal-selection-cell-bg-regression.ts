/** Selection over a cell with its own background must remain visible. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { herdrRpc } from "../apps/host/herdr/client.ts";
import { COPY_PULSE_CLASS } from "../apps/web/src/lib/copyPulse.ts";
import { contrastRatio } from "../apps/web/src/lib/terminalFold.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRow, shownRows } from "./shown-rows.ts";

type Rgb = readonly [number, number, number];
interface Probe { readonly name: string; readonly row: string; readonly column: number; readonly own: Rgb | null }

const LINES = [
  "\x1b[48;2;50;60;70mCOLORED-TEST-TEXT     \x1b[0m NORMAL-TEST-TEXT",
  "\x1b[44mPALETTE-TEST-TEXT     \x1b[0m NORMAL-TEST-TEXT",
  "\x1b[38;2;0;0;0;48;2;230;230;230mDARK-ON-LIGHT-TEXT    \x1b[0m NORMAL-TEST-TEXT",
  "\x1b[48;2;50;60;70mWIDE-ROW-TEXT \u3000\u3000\uAC00  \x1b[0m NORMAL-TEST-TEXT",
];
const MINIMUM_CONTRAST = 4.5;
const PROBES: readonly Probe[] = [
  { name: "truecolor cell", row: "COLORED-TEST-TEXT", column: 19, own: [50, 60, 70] },
  { name: "palette cell", row: "PALETTE-TEST-TEXT", column: 19, own: null },
  { name: "uncoloured cell", row: "COLORED-TEST-TEXT", column: 22, own: null },
];
const TOLERANCE = 3;
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const near = (a: Rgb, b: Rgb): boolean => a.every((channel, index) => Math.abs(channel - b[index]!) <= TOLERANCE);

await withLiveBrowser({ tempPrefix: "terminal-selection-cell-bg-" }, async ({ root: state, origin, createWorkspace, openPage }) => {
  const evidence = process.env["CHECK_BROWSER_EVIDENCE_DIR"] || state;
  mkdirSync(evidence, { recursive: true });
  const failures: string[] = [];
  const check = (ok: boolean, message: string): void => { if (!ok) failures.push(message); };

  const program = join(state, "rows.mjs");
  writeFileSync(program, `process.stdout.write(${JSON.stringify(`\x1b[2J\x1b[H${LINES.join("\r\n")}\r\nROWS_READY\r\n`)});
setInterval(() => {}, 1 << 30);
`);
  const made = await createWorkspace({ cwd: state, label: "ovis-test-selection-cell-bg" });
  const pane = made.root_pane.pane_id;
  const ready = herdrRpc("pane.wait_for_output", {
    pane_id: pane, source: "visible", match: { type: "substring", value: "ROWS_READY" }, timeout_ms: 10000,
  }, undefined, 12000);
  await herdrRpc("pane.send_input", { pane_id: pane, text: `exec ${quote(process.execPath)} ${quote(program)}`, keys: ["enter"] });
  await ready;

  await openPage({
    viewport: { width: 1280, height: 800 },
    settings: { defaultView: "terminal", alertsOn: false },
    timeoutMs: 10000,
    url: `${origin}/?pane=${encodeURIComponent(pane)}`,
    waitForLive: true,
    checkErrors: true,
  }, async ({ context, page }) => {
    // libghostty's layer attaches after xterm's first rows: measured before it, xterm's own selection was measured
    await page.locator(".pane-terminal[data-renderer='ghostty']").waitFor();
    await page.locator(shownRows(), { hasText: "ROWS_READY" }).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))));

    // a cell's centre from the grid's own cell size and the row's place, whichever renderer draws the text: the rows'
    // text is laid out by the browser, and under WebGL2 it is a mirror whose wide characters keep their font's width
    const cellCentre = (row: string, column: number) => page.evaluate(([text, at, rowSelector]) => {
      const element = [...document.querySelectorAll<HTMLElement>(rowSelector)].find((candidate) => candidate.textContent?.includes(text))!;
      const layer = element.closest(".ghostty-layer") ?? document.querySelector(".pane-terminal .ghostty-layer")!;
      const width = parseFloat(getComputedStyle(layer).getPropertyValue("--ghostty-cw"));
      const left = layer.getBoundingClientRect().left, box = element.getBoundingClientRect();
      return { x: left + width * (at + 0.5), y: box.top + box.height / 2, width };
    }, [row, column, shownRow()] as const);

    // the app's CSP refuses a data: URL, so the screenshot is decoded in a blank page of its own
    const decoder = await context.newPage();
    const pixels = async (points: readonly { x: number; y: number }[]): Promise<Rgb[]> => {
      // xterm's own renderer highlights coloured cells: measured after a fallback to it, the test would prove nothing
      assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>(".pane-terminal")?.dataset["renderer"]), "ghostty",
        "libghostty draws the pane at every measurement");
      // and with the text layer the run asked for (scripts/app-context.ts), at every measurement
      const asked = process.env["OVIS_TEST_RENDERER"];
      if (asked === "webgl2" || asked === "dom") {
        assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>(".pane-terminal")?.dataset["rendererKind"]), asked,
          `the pane draws with the ${asked} this run asked for`);
      }
      const shot = (await page.screenshot()).toString("base64");
      return decoder.evaluate(async ([data, at]) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        return at.map(({ x, y }) => {
          const [r, g, b] = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
          return [r!, g!, b!] as const;
        });
      }, [shot, points] as const);
    };

    const centres = await Promise.all(PROBES.map((probe) => cellCentre(probe.row, probe.column)));
    const outside = await cellCentre("COLORED-TEST-TEXT", 17);
    const before = await pixels([...centres, outside]);
    /** two frames: libghostty's layer draws on the frame after xterm's change. Letting go of a drag copies, and a copy
     * flashes the selection's rectangles over the rows for a moment (lib/copyPulse.ts), a wide glyph's unselected half
     * among them: the colours are read once the flash is gone */
    const drawn = async () => {
      await page.waitForFunction((pulse) => document.querySelector(`.pane-terminal .${pulse}`) === null, COPY_PULSE_CLASS);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    };

    const selectionShown = () => page.waitForFunction(() => document.querySelector(".pane-terminal .xterm-selection div") !== null);
    const truecolor = PROBES.findIndex((probe) => probe.own !== null);
    check(near(before[truecolor]!, PROBES[truecolor]!.own!), `the truecolor cell is drawn in its own colour before the drag (${before[truecolor]})`);

    const top = await cellCentre("COLORED-TEST-TEXT", 18);
    const bottom = await cellCentre("DARK-ON-LIGHT-TEXT", 40);
    await page.mouse.move(top.x - top.width / 2 + 1, top.y);
    await page.mouse.down();
    await page.mouse.move(bottom.x, bottom.y, { steps: 6 });
    await selectionShown();
    await drawn();
    const box = await page.evaluate(() => getComputedStyle(document.querySelector(".pane-terminal .xterm-selection div")!).backgroundColor);
    const boxRgb = box.match(/\d+/g)!.slice(0, 3).map(Number) as unknown as Rgb;
    const [dragging] = await pixels([centres[truecolor]!]);
    await page.screenshot({ path: join(evidence, "terminal-selection-cell-bg-dragging.png") });
    check(near(dragging!, boxRgb), `mid-drag, the truecolor cell shows the selection ${boxRgb}, not ${dragging}`);
    await page.mouse.up();
    await drawn();
    const selected = await pixels([...centres, outside]);
    await page.screenshot({ path: join(evidence, "terminal-selection-cell-bg.png") });
    console.log(JSON.stringify({ selectionBox: box,
      cells: PROBES.map((probe, index) => ({ cell: probe.name, before: before[index], selected: selected[index] })) }));

    const plain = selected[PROBES.length - 1]!;
    check(!near(plain, before[PROBES.length - 1]!), `the uncoloured cell shows the selection (${before.at(-1)} -> ${plain})`);
    PROBES.forEach((probe, index) => {
      check(!near(selected[index]!, before[index]!), `the ${probe.name} changes under the selection (${before[index]} -> ${selected[index]})`);
      check(near(selected[index]!, plain), `the ${probe.name} shows the selection colour ${plain}, not ${selected[index]}`);
    });
    check(near(selected[PROBES.length]!, PROBES[truecolor]!.own!), `a coloured cell outside the selection keeps its colour (${selected[PROBES.length]})`);
    // the selected letter's ink as drawn, whichever renderer drew it. A blank selected cell of the same light run shows
    // the selection, not the run's own light background; the letter's cell then holds ink unlike that background, and
    // its darkest pixels are the ink read against it
    const [blankSelected] = await pixels([await cellCentre("DARK-ON-LIGHT-TEXT", 19)]);
    check(near(blankSelected!, boxRgb), `a blank selected cell of the light run shows the selection ${boxRgb.join(",")}, not ${blankSelected!.join(",")}`);
    const letterCell = await cellCentre("DARK-ON-LIGHT-TEXT", 0);
    const letterPixels = await pixels(Array.from({ length: 49 }, (_, i) => ({ x: letterCell.x + ((i % 7) - 3) * letterCell.width / 8, y: letterCell.y + (Math.floor(i / 7) - 3) * letterCell.width / 5 })));
    const far = (pixel: Rgb): number => pixel.reduce((sum, value, i) => sum + Math.abs(value - blankSelected![i]!), 0);
    const inked = letterPixels.filter((pixel) => far(pixel) >= 60);
    // a drawn letter leaves the selection showing around its strokes: a cell all of one other colour is a fill, not ink
    const around = letterPixels.filter((pixel) => far(pixel) <= 9).length;
    check(inked.length >= 3 && around >= 10, `the selected letter is drawn on the selection: ${inked.length} of its cell's samples are ink, ${around} show the selection`);
    check(!letterPixels.some((pixel) => near(pixel, [230, 230, 230])), "no light fill is left in the selected letter's cell");
    const luminance = (pixel: Rgb): number => 0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2];
    const inkRgb = inked.length > 0 ? inked.reduce((best, pixel) => (luminance(pixel) < luminance(best) ? pixel : best)) : blankSelected!;
    const dark = `rgb(${inkRgb.join(", ")})`;
    const hex = (rgb: string): string => `#${rgb.match(/\d+/g)!.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
    // against the selection as drawn next to it
    const darkContrast = contrastRatio(hex(dark), hex(`rgb(${blankSelected!.join(", ")})`))!;
    check(darkContrast >= MINIMUM_CONTRAST - 0.05, `selected text is readable on the selection: ${dark} on ${box} is ${darkContrast.toFixed(2)}:1`);

    await page.mouse.click(bottom.x, bottom.y + bottom.width * 6);
    await page.waitForFunction(() => document.querySelector(".pane-terminal .xterm-selection div") === null);
    await drawn();
    const [cleared] = await pixels([centres[truecolor]!]);
    check(near(cleared!, PROBES[truecolor]!.own!), `the truecolor cell is its own colour once the selection is gone (${cleared})`);

    // an Alt drag selects a column (xterm's column select): the same columns on every row, and no others
    const [colTop, colBottom] = [await cellCentre("COLORED-TEST-TEXT", 18), await cellCentre("PALETTE-TEST-TEXT", 20)];
    const columnProbes = [
      { name: "first row's selected cell", at: await cellCentre("COLORED-TEST-TEXT", 19), selected: true },
      { name: "second row's selected cell", at: await cellCentre("PALETTE-TEST-TEXT", 19), selected: true },
      { name: "first row's cell right of the column", at: await cellCentre("COLORED-TEST-TEXT", 21), selected: false },
      { name: "second row's cell left of the column", at: await cellCentre("PALETTE-TEST-TEXT", 17), selected: false },
    ];
    const columnBefore = await pixels(columnProbes.map((probe) => probe.at));
    await page.keyboard.down("Alt");
    await page.mouse.move(colTop.x - colTop.width / 2 + 1, colTop.y);
    await page.mouse.down();
    await page.mouse.move(colBottom.x, colBottom.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await selectionShown();
    await drawn();
    const columnAfter = await pixels(columnProbes.map((probe) => probe.at));
    await page.screenshot({ path: join(evidence, "terminal-selection-cell-bg-column.png") });
    columnProbes.forEach((probe, index) => {
      const expected = probe.selected ? boxRgb : columnBefore[index]!;
      check(near(columnAfter[index]!, expected), `column select: the ${probe.name} is ${columnAfter[index]}, expected ${expected}`);
    });

    // a column whose edge falls inside a wide glyph: xterm tells a wide cell selected by its first column alone
    // (DomRendererRowFactory) and copies only that, so a glyph whose first column is left of the column stays unselected
    await page.mouse.click(bottom.x, bottom.y + bottom.width * 6);
    await page.waitForFunction(() => document.querySelector(".pane-terminal .xterm-selection div") === null);
    await drawn();
    const wideProbes = [
      { name: "unselected wide glyph's half left of the column", at: await cellCentre("WIDE-ROW-TEXT", 14), selected: false },
      { name: "unselected wide glyph's half inside the column", at: await cellCentre("WIDE-ROW-TEXT", 15), selected: false },
      { name: "selected wide glyph's first half", at: await cellCentre("WIDE-ROW-TEXT", 16), selected: true },
      { name: "selected wide glyph's second half", at: await cellCentre("WIDE-ROW-TEXT", 17), selected: true },
    ];
    const wideBefore = await pixels(wideProbes.map((probe) => probe.at));
    wideProbes.forEach((probe, index) => check(near(wideBefore[index]!, PROBES[truecolor]!.own!),
      `the ${probe.name} is drawn in its own colour before the drag (${wideBefore[index]})`));
    // the column starts a row up, on text: a column of blanks alone copies nothing, and xterm takes it for an Alt click
    // that moves the cursor (altClickMovesCursor)
    const [wideFrom, wideTo] = [await cellCentre("DARK-ON-LIGHT-TEXT", 15), wideProbes[3]!.at];
    await page.keyboard.down("Alt");
    await page.mouse.move(wideFrom.x - wideFrom.width / 2 + 1, wideFrom.y);
    await page.mouse.down();
    await page.mouse.move(wideTo.x, wideTo.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await selectionShown();
    await drawn();
    const wideAfter = await pixels(wideProbes.map((probe) => probe.at));
    await page.screenshot({ path: join(evidence, "terminal-selection-cell-bg-wide.png") });
    wideProbes.forEach((probe, index) => {
      const expected = probe.selected ? boxRgb : PROBES[truecolor]!.own!;
      check(near(wideAfter[index]!, expected), `wide column select: the ${probe.name} is ${wideAfter[index]}, expected ${expected}`);
    });
    assert.deepEqual(failures, []);
    console.log("PASS a drag selection is seen over truecolor, palette and uncoloured cells alike, and only there");
  });
});
