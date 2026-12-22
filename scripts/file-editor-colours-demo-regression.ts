/**
 * The colours of a file being edited (EditorColours.tsx) lie over the text box, whose own text is transparent: every
 * character stands where the box has it, at each scroll position, size and with Hangul, emoji and tabs; a key's text is
 * there before the next paint, colours or not; a word an input method composes is seen once; undo, a selection and
 * forced colours are the box's own. The two are compared as pictures: the box's text alone, then the colours alone in
 * the text's one colour.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";

const BLOCK = [
  "// 결제 키를 하루 동안 보관한다 🙂 it's kept",
  "export async function lookup(client: string, key = \"없음\"): Promise<Reply | null> {",
  "\tconst cached = await store.get(`${client}:${key}`);\t// 탭\tand tabs",
  "\tif (cached !== null && cached.at >= 1_000) return cached; /* a => b */",
  "",
  `\tthrow new Error("${"a long line that runs past the view, ".repeat(8)}끝");`,
  "}",
  "",
];
const SOURCE = Array.from({ length: 1_600 }, (_, index) => BLOCK[index % BLOCK.length]).join("\n");
// the phone has no Files button in its header: it opens the file the chat links
const LINKED = "src/lib/idempotency.ts";
// so many lines that a thousandth of a pixel in the height of one is a row at the end
const MANY = "x=1\n".repeat(60_000) + Array.from({ length: 80 }, (_, index) => `const line${index} = "끝 ${index}";`).join("\n");
const FILES: Record<string, string> = { "keys.ts": SOURCE, "many.ts": MANY, "idempotency.ts": SOURCE, "notes.txt": "plain\nwords\n" };

const FILES_SCRIPT = `<script>window.testFiles = ${JSON.stringify(FILES).replaceAll("<", "\\u003c")};(${(() => {
  const demoFetch = window.fetch;
  const files = (window as unknown as { testFiles: Record<string, string> }).testFiles;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.pathname.endsWith("/workspace/directories") && (init?.method ?? "GET") === "GET") {
      const listing = await (await demoFetch(input, init)).json();
      return Response.json({ ...listing, files: Object.entries(files).map(([name, text]) => ({ name, size: text.length })) });
    }
    // the demo names no role, and only a device that drives its PC may edit
    if (url.pathname.endsWith("/api/health")) {
      const health = await (await demoFetch(input, init)).json();
      return Response.json({ ...health, auth: { ...health.auth, via: "local", role: "drive" } });
    }
    const path = url.searchParams.get("path") ?? "";
    const name = path.split("/").pop() ?? path;
    const text = files[name] ?? "";
    if (url.pathname.endsWith("/fs/stat")) return Response.json({ path, name, kind: "text", mime: "text/plain", size: text.length });
    if (url.pathname.endsWith("/fs/file")) return new Response(text, { headers: { "content-type": "text/plain" } });
    if (url.pathname.endsWith("/fs/text")) return Response.json({ path, text, revision: "1", line_endings: "lf", size: text.length, modified: "2026-01-01T00:00:00.000Z" });
    return demoFetch(input, init);
  }) as typeof window.fetch;
}).toString()})();</script>`;

const SHAPES = [
  { name: "desktop", context: { viewport: { width: 1500, height: 800 } }, size: null, file: "keys.ts" },
  { name: "desktop at an odd size and 1.5 pixels", context: { viewport: { width: 1300, height: 700 }, deviceScaleFactor: 1.5 }, size: 17, file: "keys.ts" },
  { name: "phone", context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }, size: null, file: LINKED },
];

await withDemoBrowser({ tempPrefix: "ovis-editor-colours-", afterTransport: FILES_SCRIPT }, async ({ newContext, baseUrl }) => {
  const box = (page: Page) => page.locator("textarea.file-editor-text").filter({ visible: true });
  const colours = (page: Page) => page.locator(".file-editor-colours").filter({ visible: true });

  const edit = async (page: Page, name: string): Promise<void> => {
    await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}&view=chat`);
    if (name === LINKED) await page.locator("button.markdown-file", { hasText: LINKED }).first().click();
    else {
      await page.locator(".header-files-button").click();
      await page.getByRole("treeitem", { name, exact: true }).click();
    }
    await page.locator(".file-viewer-text, .virtual-source").filter({ visible: true }).first().waitFor();
    if (name === LINKED) await page.getByRole("button", { name: "Edit file" }).click();
    else {
      await page.locator(".file-viewer-more").getByRole("button", { name: "More", exact: true }).filter({ visible: true }).first().click();
      await page.getByRole("menuitem", { name: "Edit file" }).click();
    }
    await box(page).waitFor();
  };

  /**
   * How many screen pixels the colours have to move to lie on the box's own text, both in one colour, and how many
   * pixels the text inks. The match is by brightness: the edges of the two may be smoothed differently.
   */
  const apart = async (page: Page): Promise<{ right: number; down: number; inked: number }> => {
    const picture = async (css: string): Promise<string> => {
      const style = await page.addStyleTag({ content: `textarea { caret-color: transparent !important; } ${css}` });
      const image = await box(page).screenshot({ animations: "disabled" });
      await style.evaluate((node) => (node as Element).remove());
      return image.toString("base64");
    };
    const pictures = [
      await picture(".file-editor-colours { visibility: hidden !important; } .file-editor-text { -webkit-text-fill-color: currentcolor !important; background: var(--bg-input) !important; }"),
      await picture(".file-editor-colours * { color: var(--text) !important; }"),
      await picture(".file-editor-colours { visibility: hidden !important; }"),
    ];
    return await page.evaluate(async (images) => {
      const pixels = await Promise.all(images.map(async (image) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
        const { width, height } = bitmap;
        const canvas = new OffscreenCanvas(width, height).getContext("2d")!;
        canvas.drawImage(bitmap, 0, 0);
        const { data } = canvas.getImageData(0, 0, width, height);
        return { width, height, light: Float32Array.from({ length: width * height }, (_, at) => (data[at * 4]! + data[at * 4 + 1]! + data[at * 4 + 2]!) / 3) };
      }));
      const [own, coloured, empty] = pixels as [typeof pixels[0], typeof pixels[0], typeof pixels[0]];
      const { width, height } = own;
      const differs = (right: number, down: number): number => {
        let sum = 0;
        for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) sum += Math.abs(own.light[y * width + x]! - coloured.light[(y + down) * width + x + right]!);
        return sum;
      };
      const moves = [-3, -2, -1, 0, 1, 2, 3].flatMap((right) => [-3, -2, -1, 0, 1, 2, 3].map((down) => ({ right, down, sum: differs(right, down) })));
      const best = moves.reduce((least, move) => move.sum < least.sum ? move : least);
      return { right: best.right, down: best.down, inked: own.light.reduce((count, light, at) => count + (Math.abs(light - empty.light[at]!) > 40 ? 1 : 0), 0) };
    }, pictures);
  };
  const together = async (page: Page, label: string): Promise<void> => {
    const { right, down, inked } = await apart(page);
    assert.ok(inked > 300, `${label}: the box shows text (${inked} inked pixels)`);
    // where a CSS pixel is no whole number of the screen's, the browser may round the scrolled box and what lies over it apart
    const rounded = await page.evaluate(() => devicePixelRatio % 1 === 0 ? 0 : 1);
    assert.ok(Math.max(Math.abs(right), Math.abs(down)) <= rounded, `${label}: the colours stand ${right}, ${down} screen pixels off the box's text`);
    console.log(`editor colours: ${label}: ${right}, ${down} screen pixels off`);
  };
  /** The colours' text for the lines they draw is the box's. */
  const sameText = (page: Page) => page.evaluate(() => {
    const area = [...document.querySelectorAll<HTMLTextAreaElement>("textarea.file-editor-text")].find((item) => item.checkVisibility())!;
    const drawn = area.parentElement!.querySelector(".file-editor-colours > :last-child")!.textContent!;
    return `${area.value}\n`.includes(drawn);
  });

  for (const shape of SHAPES) {
    const context = await newContext(shape.context);
    await context.addInitScript((size) => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", editTextFiles: true }));
      if (size !== null) localStorage.setItem("ovis:file-font-size", String(size));
    }, shape.size);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await edit(page, shape.file);
    await colours(page).locator(".hl-keyword").first().waitFor();
    await together(page, `${shape.name}, top`);
    const scrollTo = async (top: number, left: number): Promise<void> => {
      await box(page).evaluate((area: HTMLTextAreaElement, to) => { area.scrollTop = to.top; area.scrollLeft = to.left; }, { top, left });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    await scrollTo(9_137, 0);
    await together(page, `${shape.name}, middle`);
    await scrollTo(9_137, 611);
    await together(page, `${shape.name}, to the side`);
    await scrollTo(1e9, 0);
    await together(page, `${shape.name}, end`);

    // a key's text is drawn by the frame after it, so no paint shows the box without it
    await box(page).evaluate((area: HTMLTextAreaElement) => { area.focus(); area.setSelectionRange(3, 3); area.scrollTop = 0; });
    await page.evaluate(() => {
      const area = document.activeElement as HTMLTextAreaElement;
      const seen: boolean[] = (window as unknown as { seen: boolean[] }).seen = [];
      area.addEventListener("input", () => requestAnimationFrame(() => {
        const drawn = area.parentElement!.querySelector(".file-editor-colours > :last-child")!.textContent!;
        seen.push(drawn.startsWith(area.value.slice(0, 30)));
      }));
    });
    await page.keyboard.type("abc한 ");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => (window as unknown as { seen: boolean[] }).seen.length === 7);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen), Array.from({ length: 7 }, () => true), `${shape.name}: each key's text is drawn at once`);
    assert.equal(await sameText(page), true);

    // a syllable being composed is in the box and in the colours once, and stands where the box has it
    const session = await context.newCDPSession(page);
    for (const text of ["ㅎ", "하", "한"]) {
      await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      assert.equal(await box(page).evaluate((area: HTMLTextAreaElement, part) => area.value.slice(0, 12).split(part).length - 1, text), text === "한" ? 2 : 1, `${shape.name}: ${text} is in the box once`);
      assert.equal(await sameText(page), true, `${shape.name}: ${text} is in the colours`);
    }
    // this composition has a solid background, as an input method may give it: the syllable is seen on it
    const composed = async (css: string): Promise<string> => {
      const style = await page.addStyleTag({ content: css });
      const { x, y } = await box(page).evaluate((area) => { const at = area.getBoundingClientRect(); const { paddingLeft, paddingTop } = getComputedStyle(area); return { x: at.x + Number.parseFloat(paddingLeft), y: at.y + Number.parseFloat(paddingTop) }; });
      const image = await page.screenshot({ clip: { x: x + 1, y, width: 10, height: 20 } });
      await style.evaluate((node) => (node as Element).remove());
      return image.toString("base64");
    };
    await session.send("Input.insertText", { text: "한" });
    await box(page).evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(0, 0));
    await session.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
    assert.notEqual(await composed("/* as it is */"), await composed(".file-editor-colours { visibility: hidden !important; }"), `${shape.name}: a composed syllable is seen on its background`);
    await session.send("Input.insertText", { text: "하" });
    await together(page, `${shape.name}, after typing`);

    const typed = await box(page).evaluate((area: HTMLTextAreaElement) => area.value);
    await page.keyboard.press("ControlOrMeta+z");
    assert.notEqual(await box(page).evaluate((area: HTMLTextAreaElement) => area.value), typed, `${shape.name}: undo is the box's own`);
    assert.equal(await sameText(page), true, `${shape.name}: the colours follow an undo`);
    await page.keyboard.press("ControlOrMeta+a");
    assert.equal(await box(page).evaluate((area: HTMLTextAreaElement) => area.selectionEnd - area.selectionStart === area.value.length), true);
    assert.equal(await box(page).evaluate((area) => getComputedStyle(area, "::selection").color), "rgba(0, 0, 0, 0)", `${shape.name}: selected text is drawn once`);

    await page.emulateMedia({ forcedColors: "active" });
    assert.equal(await page.locator(".file-editor-colours").filter({ visible: true }).count(), 0, `${shape.name}: forced colours show the box's own text`);
    assert.equal(await box(page).evaluate((area: HTMLTextAreaElement) => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "FieldText";
      const system = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(area).webkitTextFillColor === system;
    }), true, `${shape.name}: in the system's colour`);
    await page.emulateMedia({ forcedColors: "none" });

    if (shape.file === LINKED) {
      assert.deepEqual(errors, [], shape.name);
      await context.close();
      continue;
    }
    await edit(page, "notes.txt");
    assert.equal(await page.locator(".file-editor-colours").filter({ visible: true }).count(), 0, `${shape.name}: a file with no language is a plain box`);
    assert.equal(await box(page).getAttribute("data-coloured"), null);
    assert.deepEqual(errors, [], shape.name);
    await context.close();
  }

  const context = await newContext({ viewport: { width: 1400, height: 950 } });
  await context.addInitScript(() => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", editTextFiles: true }));
    localStorage.setItem("ovis:file-font-size", "16");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await edit(page, "many.ts");
  await colours(page).waitFor();
  await box(page).evaluate((area) => { area.scrollTop = 1e9; });
  await colours(page).locator(".hl-keyword").first().waitFor();
  await together(page, "60,000 lines, end");
  await context.close();
});
