import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { composerFitDemo, draft, drawn, LONG_MODEL, measure, setComposerDraft, upload, type Case, type Draw } from "./composer-fit-harness.ts";
import { assertSearchFocusLine } from "./search-focus-line.ts";
import { openSettingsPage } from "./settings-page.ts";
import { chromePath } from "./chrome-path.ts";
import { partUnits } from "./script-parts.ts";

/** Count the composer's height-measure body: scrollHeight reads on the hidden measure field, and
 *  the textarea's height writes. The body reads scrollHeight (a property, not a method) and never
 *  calls getBoundingClientRect on the textarea, so the count is taken at the read and the write. */
const countMeasures = (page: Page) => page.evaluate(() => {
  const measure = document.querySelector<HTMLTextAreaElement>(".composer-measure")!;
  const text = document.querySelector<HTMLTextAreaElement>(".composer-text")!;
  const counts = { reads: 0, writes: 0 };
  Object.assign(window, { fitMeasureCounts: counts });
  let proto: object | null = measure;
  let descriptor: PropertyDescriptor | undefined;
  while (proto !== null && (descriptor = Object.getOwnPropertyDescriptor(proto, "scrollHeight")) === undefined) proto = Object.getPrototypeOf(proto);
  if (descriptor === undefined || descriptor.get === undefined) throw new Error("scrollHeight is not an accessor");
  const read = descriptor.get;
  Object.defineProperty(proto!, "scrollHeight", { configurable: true, get(this: Element) {
    if (this === measure) counts.reads++;
    return read.call(this);
  } });
  const style = CSSStyleDeclaration.prototype;
  const height = Object.getOwnPropertyDescriptor(style, "height");
  const get = height?.get ?? function(this: CSSStyleDeclaration) { return this.getPropertyValue("height"); };
  const set = height?.set ?? function(this: CSSStyleDeclaration, value: string) { this.setProperty("height", value); };
  Object.defineProperty(style, "height", { configurable: true, get, set(this: CSSStyleDeclaration, value: string) {
    set.call(this, value);
    if (this === text.style) counts.writes++;
  } });
});

type Box = { left: number; top: number; right: number; bottom: number };

/** Where an element's `::before` or `::after` is drawn (no DOM call measures a pseudo-element), in viewport px; null while it draws none. */
const pseudoBox = async (page: Page, selector: string, part: "before" | "after"): Promise<Box | null> => {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { node } = await cdp.send("DOM.describeNode", { nodeId, depth: 1 });
    const drawn = node.pseudoElements?.find((pseudo) => pseudo.pseudoType === part);
    if (drawn === undefined) return null;
    const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: drawn.backendNodeId });
    const [left = 0, top = 0, right = 0, , , bottom = 0] = model.border;
    return { left, top, right, bottom };
  } finally {
    await cdp.detach();
  }
};

/** The context ring's number, which is its `::after`. */
const ringNumberBox = (page: Page): Promise<Box | null> => pseudoBox(page, ".composer-context", "after");

/**
 * A tap on a phone's context ring, with a draft written (#5020). A touch screen has no hover and no focus to read the
 * number by: the tap opens it over the ring's row and inside the card, takes no room in the row and leaves the focus
 * where it is, so the keyboard stays up. A tap outside the ring then only takes the number away: Send, under that tap,
 * sends nothing.
 */
const ringTap = async (page: Page, what: string): Promise<void> => {
  const ring = page.locator(".composer-context");
  const text = page.getByRole("textbox", { name: "Message", exact: true });
  const sends = (): Promise<number> => page.evaluate(() => (window as unknown as { fitSubmitCount?: number }).fitSubmitCount ?? 0);
  const row = await measure(page);
  await ring.tap();
  await page.locator('.composer-context[aria-expanded="true"]').waitFor();
  assert.deepEqual(await ring.evaluate((node) => [getComputedStyle(node, "::after").content === JSON.stringify(node.getAttribute("data-tooltip")), document.activeElement?.classList.contains("composer-text") === true]),
    [true, true], `${what}: a tap draws the ring's number and leaves the focus in the message box`);
  assert.equal(await ring.evaluate((node) => {
    for (let box: Element | null = node; box && !box.classList.contains("composer-surface"); box = box.parentElement) if (getComputedStyle(box).position !== "static") return false;
    return true;
  }), true, `${what}: the card places the number: neither the ring nor a box between them is positioned, so none of them clips it or bounds its width`);
  const [number, glyph, card] = [await ringNumberBox(page), await ring.boundingBox(), await page.locator(".composer-surface").boundingBox()];
  assert.ok(number && glyph && card && number.left >= card.x && number.right <= card.x + card.width && number.top >= card.y && number.bottom <= glyph.y,
    `${what}: the number stands over the ring's row and inside the card: ${JSON.stringify({ number, glyph, card })}`);
  const open = await measure(page);
  assert.equal(open.draw, row.draw, `${what}: the open number leaves the row as drawn`);
  assert.equal(open.card.height, row.card.height);
  const held = [await text.inputValue(), await sends()];
  await page.locator(".composer-send").tap();
  await page.locator('.composer-context[aria-expanded="false"]').waitFor();
  assert.equal(await ringNumberBox(page), null, `${what}: a tap outside the ring takes its number away`);
  assert.deepEqual([await text.inputValue(), await sends()], held, `${what}: and does nothing else: Send, under that tap, sent nothing`);
};

/**
 * A phone's model switch and its context ring, side by side in one pill, with a draft written (#5020). Each answers its
 * own tap: one on the model's name opens the picker and no number, one on the ring shows its number and no picker. What
 * a finger reaches of each is its `::before`, drawn no larger than the control: the two share no point, the ring's none
 * with Send either, and each is as tall as Send, the row's touch target.
 */
const modelAndRingTaps = async (page: Page, what: string): Promise<void> => {
  const ring = page.locator(".composer-context");
  const picker = page.locator(".composer-model-menu");
  await page.locator(".composer-model-switch").waitFor();
  await drawn(page, (await measure(page)).draw as Draw, `${what}, a model to pick`);
  await page.locator(".composer-model").tap({ timeout: 5_000 });
  await picker.waitFor({ timeout: 5_000 }).catch(async () => assert.fail(`${what}: a tap on the model's name opens no picker; the ring's number is ${await ring.getAttribute("aria-expanded") === "true" ? "shown" : "not shown"}`));
  assert.equal(await ring.getAttribute("aria-expanded"), "false", `${what}: a tap on the model's name opens the picker and no number`);
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  await ring.tap({ timeout: 5_000 });
  await page.locator('.composer-context[aria-expanded="true"]').waitFor({ timeout: 5_000 }).catch(async () => assert.fail(`${what}: a tap on the ring shows no number; the picker is ${await picker.count() > 0 ? "open" : "closed"}`));
  assert.equal(await picker.count(), 0, `${what}: a tap on the ring shows its number and opens no picker`);
  const [model, context, send] = [await pseudoBox(page, ".composer-model-switch", "before"), await pseudoBox(page, ".composer-context", "before"), await page.locator(".composer-send").boundingBox()];
  assert.ok(model && context && send, `${what}: the model switch and the ring each draw a hit area, beside Send: ${JSON.stringify({ model, context, send })}`);
  const shared = (one: Box, other: Box): boolean => Math.min(one.right, other.right) - Math.max(one.left, other.left) > 0.5 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 0.5;
  assert.equal(shared(model, context), false, `${what}: the model switch's hit area and the ring's share no point: ${JSON.stringify({ model, context })}`);
  assert.equal(shared(context, { left: send.x, top: send.y, right: send.x + send.width, bottom: send.y + send.height }), false, `${what}: nor do the ring's and Send: ${JSON.stringify({ context, send })}`);
  assert.ok(model.bottom - model.top >= send.height - 0.5 && context.bottom - context.top >= send.height - 0.5, `${what}: each hit area is as tall as Send: ${JSON.stringify({ model, context, send })}`);
};

const app = mkdtempSync(join(tmpdir(), "herdr-composer-fit-demo-"));
try {
  const { server, url, withCard } = await composerFitDemo(app);
  try {
    const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
    try {
      const part = partUnits();
      // whether this part runs the unit begun last: a unit's PASS line is printed only by the part that ran it
      let own: boolean;
      if (part.next()) await withCard(browser, 390, { agent: "claude", model: "claude-opus-5-5", status: "working" }, async (page) => {
        await page.evaluate(() => { (window as any).fitHoldSend = true; });
        await draft(page);
        await page.locator(".composer-send").click();
        await page.waitForFunction(() => document.querySelector(".composer-send")?.getAttribute("aria-busy") === "true");
        await page.getByRole("textbox", { name: "Message", exact: true }).fill("");
        assert.equal(await page.locator('.composer-send[aria-busy="true"]').count(), 1, "editing a working send to empty does not replace progress with Stop");
        await page.evaluate(() => (window as any).fitReply(true));
        await page.locator(".composer-stop").waitFor();
      });
      // A burst of characters within one frame is measured once, not once per keystroke: the composer
      // coalesces the text-driven measure into a single requestAnimationFrame. The measure body reads
      // scrollHeight on the hidden measurement field (it never calls getBoundingClientRect on the
      // textarea), so the count is taken there, with the textarea's height write as a cross-check.
      own = part.next();
      if (own) for (const width of [390, 1440]) await withCard(browser, width, { model: LONG_MODEL }, async (page) => {
        const box = page.getByRole("textbox", { name: "Message", exact: true });
        // start non-empty: the empty↔non-empty transition is a rare path (the placeholder dep) and is
        // measured synchronously by design, so the burst must be incremental typing
        await box.fill("seed");
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await countMeasures(page);
        // ten characters in one task, inside one frame: no inter-input wait, so a burst spread across
        // frames cannot pass this
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => {
          const text = document.querySelector<HTMLTextAreaElement>(".composer-text")!;
          const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
          const base = text.value;
          for (let i = 1; i <= 10; i++) {
            set.call(text, base + "x".repeat(i));
            text.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
          }
          done();
        })));
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const counts = await page.evaluate(() => (window as unknown as { fitMeasureCounts: { reads: number; writes: number } }).fitMeasureCounts);
        assert.equal(counts.reads, 1, `${width}px: a ten-character burst measures the composer once, not once per keystroke`);
        assert.equal(counts.writes, 1, `${width}px: and writes the textarea's height once`);
        // the final height is the one the un-coalesced code would produce: a fresh measure of the final text
        const final = await page.evaluate(() => {
          const text = document.querySelector<HTMLTextAreaElement>(".composer-text")!;
          const measure = document.querySelector<HTMLTextAreaElement>(".composer-measure")!;
          const clone = measure.cloneNode(true) as HTMLTextAreaElement;
          clone.value = text.value;
          measure.parentElement!.appendChild(clone);
          const height = clone.scrollHeight;
          clone.remove();
          return { style: text.style.height, manual: `${height}px`, value: text.value };
        });
        assert.ok(final.style !== "", `${width}px: the burst leaves a height on the textarea`);
        assert.equal(final.style, final.manual, `${width}px: the burst's final height is a fresh measure of its text`);
        // the id is cleared inside the frame's own callback, so the next keystroke re-arms
        await page.evaluate(() => {
          const text = document.querySelector<HTMLTextAreaElement>(".composer-text")!;
          const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
          set.call(text, text.value + "y");
          text.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "y" }));
        });
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const after = await page.evaluate(() => (window as unknown as { fitMeasureCounts: { reads: number } }).fitMeasureCounts);
        assert.equal(after.reads, 2, `${width}px: a keystroke after the frame re-arms the coalesced measure`);
      });
      if (own) console.log("PASS a keystroke burst is measured once per frame, its final height is a fresh measure, and the next keystroke re-arms");

      // The rare paths stay synchronous: a placeholder change (the empty box's suggestion) writes the
      // height in the commit's layout phase, before the next frame, not through the coalesced frame.
      own = part.next();
      if (own) await withCard(browser, 390, { model: LONG_MODEL, suggestion: null }, async (page) => {
        const box = page.getByRole("textbox", { name: "Message", exact: true });
        await box.fill("");
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await page.evaluate(() => {
          const text = document.querySelector<HTMLTextAreaElement>(".composer-text")!;
          const measure = document.querySelector<HTMLTextAreaElement>(".composer-measure")!;
          const writes: string[] = [];
          Object.assign(window, { fitPlaceholderWrites: writes, fitPlaceholderSync: -1 });
          const style = CSSStyleDeclaration.prototype;
          const height = Object.getOwnPropertyDescriptor(style, "height");
          const get = height?.get ?? function(this: CSSStyleDeclaration) { return this.getPropertyValue("height"); };
          const set = height?.set ?? function(this: CSSStyleDeclaration, value: string) { this.setProperty("height", value); };
          Object.defineProperty(style, "height", { configurable: true, get, set(this: CSSStyleDeclaration, value: string) {
            set.call(this, value);
            if (this === text.style) writes.push(value);
          } });
          // the observer's callback is a microtask after the placeholder mutation and before the next
          // frame: a write it can already see was made in the commit's layout phase
          new MutationObserver(() => { (window as unknown as { fitPlaceholderSync: number }).fitPlaceholderSync = writes.length; })
            .observe(measure, { attributes: true, attributeFilter: ["placeholder"] });
        });
        await page.evaluate(() => { (window as unknown as { fitCase: Case }).fitCase.suggestion = "A much longer suggestion that wraps onto more than one line in the composer box"; });
        await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".composer-measure")?.placeholder.startsWith("A much longer"), undefined, { timeout: 5_000 });
        const sync = await page.evaluate(() => (window as unknown as { fitPlaceholderSync: number }).fitPlaceholderSync);
        assert.ok(sync >= 1, `a placeholder change writes the height synchronously, in the commit's layout phase: ${sync}`);
      });
      if (own) console.log("PASS a placeholder change resizes the composer synchronously, not through the coalesced frame");

      // A synchronous rare path drops a pending coalesced frame: the empty→non-empty transition changes
      // the placeholder dep, so the rare effect measures once and cancels the frame the text effect
      // scheduled. Without the cancel the frame would measure a second time.
      own = part.next();
      if (own) await withCard(browser, 390, { model: LONG_MODEL }, async (page) => {
        const box = page.getByRole("textbox", { name: "Message", exact: true });
        await box.fill("");
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await countMeasures(page);
        await page.evaluate(() => {
          const text = document.querySelector<HTMLTextAreaElement>(".composer-text")!;
          const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
          set.call(text, "x");
          text.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
        });
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const reads = await page.evaluate(() => (window as unknown as { fitMeasureCounts: { reads: number } }).fitMeasureCounts.reads);
        assert.equal(reads, 1, "the empty→non-empty rare path measures once and cancels the pending coalesced frame");
      });
      if (own) console.log("PASS a synchronous rare path cancels the pending coalesced frame instead of measuring twice");

      // plan mode is the one mode drawn: on a phone an icon named for it, on a desktop its name in words, whole in the row
      // at every width, with or without the plan chip, also with the chip's step in progress (which steps out where the
      // mode needs its room); every other mode draws nothing
      for (const width of [320, 360, 390, 800, 1280]) for (const chip of ["none", "idle", "step"] as const) for (const mode of ["plan", "default", "acceptEdits", "auto", "bypassPermissions", "dontAsk"]) {
        if (mode !== "plan" && (width !== 390 || chip !== "idle")) continue;
        if (part.next()) await withCard(browser, width, { agent: "claude", model: "claude-opus-5-5", status: "idle", pending: false, mode, noChip: chip === "none", step: chip === "step" }, async (page) => {
          const what = `${mode} at ${width}px, plan chip ${chip}`;
          await page.waitForFunction((want) => (document.querySelector(".bg-tasks-toggle") !== null) === (want !== "none")
            && (want !== "step" || document.querySelector(".bg-tasks-current") !== null), chip, { timeout: 5_000 });
          const phone = width <= 640;
          const icon = () => page.evaluate(() => {
            const item = document.querySelector<HTMLElement>(".composer-mode");
            if (!item) return null;
            const status = document.querySelector(".composer-status")!.getBoundingClientRect();
            const box = (item.querySelector("svg") ?? item).getBoundingClientRect();
            return { name: item.getAttribute("aria-label") ?? item.textContent?.replace("·", "").trim() ?? null, icon: item.querySelector("svg") !== null, clipped: item.scrollWidth > item.clientWidth + 0.5,
              width: box.width, inRow: box.left >= status.left - 0.5 && box.right <= status.right + 0.5 && box.top >= status.top - 0.5 && box.bottom <= status.bottom + 0.5 };
          });
          if (mode === "plan") {
            // the fit answers a frame after the chip's step is drawn: wait for the mode to stand whole, never a fixed time
            await page.waitForFunction(() => {
              const item = document.querySelector<HTMLElement>(".composer-mode");
              const box = (item?.querySelector("svg") ?? item)?.getBoundingClientRect(), status = document.querySelector(".composer-status")!.getBoundingClientRect();
              return box !== undefined && box.width > 1.5 && box.left >= status.left - 0.5 && box.right <= status.right + 0.5;
            }, undefined, { timeout: 5_000 }).catch(async () => assert.fail(`${what}: the plan mode is not drawn whole in the row: ${JSON.stringify(await icon())}`));
            const drawn = await icon();
            assert.equal(drawn?.name, "Plan mode", `${what}: the mode is named`);
            assert.equal(drawn?.icon, phone, `${what}: an icon on a phone, words on a desktop`);
            assert.equal(drawn?.clipped, false, `${what}: the mode is not cut short`);
          } else assert.equal(await icon(), null, `${what}: no mode is drawn`);
          const row = await measure(page);
          assert.deepEqual(row.overlaps, [], `${what}: nothing overlaps its neighbour`);
          assert.equal(row.overflowing, false, `${what}: the page does not scroll sideways`);
        });
      }
      // the model's name is never cut or hidden (owner, 2026-12-08), also beside the plan chip's step and background count
      // on a phone: the chip gives way to it a step at a time (its step, its background part, its counts), then the pill's
      // own room, and only a name too long for the row alone wraps. Where both fit (a desktop) both stand whole
      for (const width of [320, 360, 390, 1440]) for (const model of ["omo", "claude-opus-5-5", "Gemini 4 Neon", "gpt-6.2-astra", LONG_MODEL]) {
        if (part.next()) await withCard(browser, width, { agent: "omo", model, status: "working", step: true }, async (page) => {
          const what = `${model} at ${width}px beside the plan chip's step and background count`;
          await page.locator(".bg-tasks-current").waitFor({ state: "attached" });
          // the fit answers a frame after the step is drawn: wait for the name to stand whole in the row, never a fixed time
          await page.waitForFunction(() => {
            const name = document.querySelector<HTMLElement>(".composer-model"), status = document.querySelector(".composer-status")!.getBoundingClientRect();
            const box = name?.getBoundingClientRect();
            return name != null && box !== undefined && box.width > 1.5 && name.scrollWidth <= name.clientWidth && box.left >= status.left - 0.5 && box.right <= status.right + 0.5;
          }, undefined, { timeout: 5_000 }).catch(async () => assert.fail(`${what}: the model's name is not drawn whole in the row: ${JSON.stringify(await measure(page))}`));
          const row = await drawn(page, (await measure(page)).draw as Draw, what);
          const chip = await page.evaluate(() => ({
            out: document.querySelector(".composer-surface")!.getAttribute("data-step-out")?.split(" ") ?? [],
            toggle: document.querySelector(".bg-tasks-toggle")!.getBoundingClientRect().width,
            step: document.querySelector(".bg-tasks-current")!.getBoundingClientRect().width,
            count: document.querySelector(".bg-tasks-plan")!.getBoundingClientRect().width,
            tasks: document.querySelector(".bg-tasks-sep ~ .bg-tasks-count")?.getBoundingClientRect().width ?? 0,
          }));
          assert.ok(chip.toggle > 1.5, `${what}: the chip stays, at least its icon: ${JSON.stringify(chip)}`);
          assert.deepEqual(chip.out, ["step", "tasks", "counts"].slice(0, chip.out.length), `${what}: the chip gives way in order: ${JSON.stringify(chip)}`);
          assert.deepEqual([chip.step > 1.5, chip.tasks > 1.5, chip.count > 1.5], ["step", "tasks", "counts"].map((part) => !chip.out.includes(part)), `${what}: what gave way is not drawn, the rest is: ${JSON.stringify(chip)}`);
          if (row.draw === "tight" || row.draw === "wrap") assert.equal(chip.out.length, 3, `${what}: the pill's own room goes only after the chip's: ${JSON.stringify(chip)}`);
          if (width > 640) assert.ok(row.draw === "full" && chip.out.length === 0, `${what}: with room for both nothing gives way: ${JSON.stringify({ row, chip })}`);
          // a name too long for the narrowest row even alone wraps, whole inside its pill (drawn: the pill holds it)
          if (model === LONG_MODEL && width === 320) assert.equal(row.draw, "wrap", `${what}: the long id wraps: ${JSON.stringify(row)}`);
        });
      }
      console.log("PASS the model's name stands whole beside the plan chip at 320, 360, 390 and 1440px; the chip, then the pill's room, gives way to it in order");

      // Typography is applied by SettingsProvider after the render. At this fixed card width,
      // the larger interface font must step effort out without needing a viewport resize.
      own = part.next();
      if (own) await withCard(browser, 1075, { agent: "codex", model: LONG_MODEL }, async (page) => {
        const before = await measure(page);
        assert.equal(before.draw, "full");
        assert.equal(before.model?.clipped, false);
        const chooseSize = async (size: number) => {
          await page.keyboard.press("ControlOrMeta+Shift+Comma");
          await openSettingsPage(page, "Appearance");
          const current = Number.parseInt(await page.locator('.settings-stepper[aria-label="Interface font size"] output').innerText(), 10);
          const button = page.getByRole("button", { name: size > current ? "Increase interface font size" : "Decrease interface font size", exact: true });
          for (let step = 0; step < Math.abs(size - current); step++) await button.click();
          await page.getByRole("button", { name: "Close settings", exact: true }).click();
          await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        };
        await chooseSize(20);
        const large = await measure(page);
        assert.equal(large.card.width, before.card.width, "the card did not resize to trigger a width observer");
        assert.equal(large.draw, "no-effort", "interface font changes refit after the new typography is applied");
        assert.equal(large.model?.clipped, false, "the model stays whole at the larger font size");
        await chooseSize(14);
        const restored = await measure(page);
        assert.equal(restored.draw, "full", "shrinking the interface font restores the effort label");
        assert.equal(restored.effort?.clipped, false);
      });
      if (own) console.log("PASS live interface typography changes refit status labels at a fixed card width");

      // the mic, which never gives way, keeps the row short: as it narrows at a 15px interface font the name is never cut,
      // the rest gives way to it step by step and never comes back while the row only narrows
      own = part.next();
      if (own) await withCard(browser, 330, { agent: "claude", model: "claude-opus-5-5", status: "idle", pending: false, uiFontSize: 15, mic: true }, async (page) => {
        const order: Draw[] = ["full", "no-effort", "tight", "wrap"];
        const draws: Draw[] = [];
        for (let width = 330; width >= 304; width -= 2) {
          await page.setViewportSize({ width, height: 844 });
          await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
          const row = await measure(page);
          await drawn(page, row.draw as Draw, `${width}px at a 15px interface font`);
          draws.push(row.draw as Draw);
        }
        assert.ok(draws.every((draw, index) => index === 0 || order.indexOf(draw) >= order.indexOf(draws[index - 1]!)) && draws.at(-1) !== "full",
          `the row gives way to the name in order as it narrows: ${draws.join(", ")}`);
      });
      if (own) console.log("PASS a narrowing row gives way to the model's name in order and never cuts it");

      own = part.next();
      if (own) for (const width of [390, 1440]) await withCard(browser, width, { model: LONG_MODEL }, async (page) => {
        const box = page.getByRole("textbox", { name: "Message", exact: true });
        await setComposerDraft(box, "Keep the draft at its insertion point.\n".repeat(80));
        await upload(page);
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const before = await box.evaluate((node: HTMLTextAreaElement) => {
          node.focus(); node.setSelectionRange(600, 600); node.scrollTop = 300;
          return { value: node.value, start: node.selectionStart, end: node.selectionEnd, scroll: node.scrollTop, height: node.getBoundingClientRect().height, top: node.getBoundingClientRect().top, offsetTop: node.offsetTop };
        });
        await box.evaluate((node) => {
          const remove = Element.prototype.removeAttribute;
          const samples: number[] = [];
          Object.assign(window, { draftTopSamples: samples });
          Element.prototype.removeAttribute = function(name) {
            remove.call(this, name);
            if (this.classList.contains("composer-status")) samples.push(node.getBoundingClientRect().top);
          };
        });
        await page.evaluate((paneId) => {
          const fixture = window as unknown as { fitCase: Case; fitSocket: { push(message: unknown): void } };
          fixture.fitCase.contextUsed = 160_000;
          fixture.fitCase.stream = 1;
          fixture.fitSocket.push({ type: "conversation-changed", pane_id: paneId, signature: "composer-stream-update" });
        }, panes.api);
        await page.waitForFunction(() => { const ring = document.querySelector(".composer-context"); return `${ring?.getAttribute("aria-label")} ${ring?.textContent}`.includes("160k"); }, undefined, { timeout: 5_000 });
        await page.getByText("Streamed update 1", { exact: true }).waitFor({ state: "attached" });
        await page.evaluate((paneId) => {
          const fixture = window as unknown as { fitCase: Case; fitSocket: { push(message: unknown): void } };
          fixture.fitCase.effort = "high";
          fixture.fitSocket.push({ type: "conversation-changed", pane_id: paneId, signature: "composer-model-update" });
        }, panes.api);
        await page.waitForFunction(() => document.querySelector(".composer-reasoning-short")?.textContent === "high", undefined, { timeout: 5_000 });
        const samples = await page.evaluate(() => (window as unknown as { draftTopSamples: number[] }).draftTopSamples);
        assert.ok(samples.every((top) => Math.abs(top - before.top) <= 1), `${width}px: streaming context updates never move the focused textarea during status fitting: ${before.top} -> ${samples.join(", ")}`);
        const after = await box.evaluate((node: HTMLTextAreaElement) => ({ value: node.value, start: node.selectionStart, end: node.selectionEnd, scroll: node.scrollTop, height: node.getBoundingClientRect().height, top: node.getBoundingClientRect().top, offsetTop: node.offsetTop }));
        assert.deepEqual(after, before);
      });
      if (own) console.log("PASS streaming context updates preserve draft geometry and selection while an upload hint is visible");

      own = part.next();
      if (own) for (const width of [390, 1440]) await withCard(browser, width, { model: LONG_MODEL, suggestion: null }, async (page) => {
        const box = page.getByRole("textbox", { name: "Message", exact: true });
        await setComposerDraft(box, Array.from({ length: 80 }, (_, i) => `Draft line ${i}: keep this text while the agent works.`).join("\n"));
        await box.evaluate((node: HTMLTextAreaElement) => {
          node.focus();
          node.setSelectionRange(Math.floor(node.value.length / 2), Math.floor(node.value.length / 2));
          node.scrollTop = Math.floor((node.scrollHeight - node.clientHeight) / 2);
        });
        const snapshot = () => box.evaluate((node: HTMLTextAreaElement) => ({ value: node.value, start: node.selectionStart, end: node.selectionEnd, scroll: node.scrollTop, height: node.getBoundingClientRect().height, top: node.getBoundingClientRect().top, offsetTop: node.offsetTop, focused: document.activeElement === node }));
        const before = await snapshot();
        // Record the real DOM geometry at height writes as well as after the update. Reading
        // scrollHeight in auto-sizing forces this intermediate layout before the next paint;
        // a final snapshot alone misses the collapse that native caret scrolling can react to.
        await box.evaluate((node) => {
          const prototype = CSSStyleDeclaration.prototype;
          const samples: number[] = [];
          Object.assign(window, { draftHeightSamples: samples });
          Object.defineProperty(prototype, "height", { configurable: true, get() { return this.getPropertyValue("height"); }, set(value: string) {
            this.setProperty("height", value);
            if (this === node.style) samples.push(node.getBoundingClientRect().height);
          } });
        });
        assert.ok(before.scroll > 0 && before.start > 0 && before.start < before.value.length);
        await page.evaluate(() => { (window as unknown as { fitCase: Case }).fitCase.suggestion = "A new suggestion from the agent"; });
        await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".composer-text")?.placeholder === "A new suggestion from the agent", undefined, { timeout: 5_000 });
        const heightSamples = await page.evaluate(() => (window as unknown as { draftHeightSamples: number[] }).draftHeightSamples);
        assert.ok(heightSamples.every((height) => Math.abs(height - before.height) <= 1), `${width}px: an agent prompt update never collapses the populated textarea: ${before.height} -> ${heightSamples.join(", ")}`);
        assert.deepEqual(await snapshot(), before, `${width}px: an agent prompt update preserves the focused draft's geometry, scroll and selection`);
      });
      if (own) console.log("PASS prompt updates preserve a focused, internally scrolled draft and its mid-text caret at 390 and 1440px");

      for (const agent of ["claude", "codex"] as const) for (const width of [350, 390, 800, 1440]) for (const mic of [false, true]) if (part.next()) await withCard(browser, width, { agent, model: "gpt-5.6", mic }, async (page) => {
        const rest = await measure(page);
        assert.ok(rest.stop && !rest.send && !rest.sendOptions && !rest.queue, JSON.stringify(rest));
        assert.equal(await page.locator(".composer-context").evaluate((node, desktop) => node.getAttribute("title")?.includes("%") === true && (desktop
          ? node.tagName === "SPAN" && !node.hasAttribute("aria-expanded") && node.hasAttribute("tabindex") && node.tabIndex === 0
          : node.tagName === "BUTTON" && node.getAttribute("aria-expanded") === "false" && node.textContent?.includes("%") === true), width >= 800), true,
          width >= 800 ? "the context ring is keyboard-focusable without expanding inline" : "a phone's context ring is a button named by its number, closed until it is pressed");
        await draft(page);
        const row = await measure(page);
        await drawn(page, row.draw as Draw, `${agent} ${width}px, a written follow-up`);
        assert.ok(row.send && !row.stop && !row.sendOptions && !row.queue && row.ring, JSON.stringify(row));
        assert.equal(row.card.height, rest.card.height, "Send replaces Stop on the same row");
        if (width >= 800) {
          // reached as a keyboard reaches it, back from Send, so its focus is a visible one
          await page.locator(".composer-send").focus();
          await page.keyboard.press("Shift+Tab");
          assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("composer-context") === true), true, `${agent} ${width}px: desktop context ring is reachable by keyboard`);
          assert.equal(await page.locator(".composer-context").evaluate((node) => {
            if (!node.matches(":focus-visible") || getComputedStyle(node, "::after").content !== JSON.stringify(node.getAttribute("data-tooltip"))) return false;
            for (let up = node.parentElement; up && !up.classList.contains("composer-surface"); up = up.parentElement) {
              const style = getComputedStyle(up);
              if (style.display !== "contents" && (style.overflowX !== "visible" || style.overflowY !== "visible")) return false;
            }
            return true;
          }), true, `${agent} ${width}px: the focused ring draws its number above it, clipped by no box around it`);
          const focused = await measure(page);
          assert.equal(focused.draw, row.draw, `${agent} ${width}px: focusing the ring leaves the row as drawn`);
          assert.equal(focused.card.height, row.card.height);
          await page.locator(".composer-context").evaluate((node) => (node as HTMLElement).blur());
          await page.locator(".composer-context").click();
          const pressed = await measure(page);
          assert.equal(pressed.draw, row.draw, `${agent} ${width}px: a press on the ring leaves the row as drawn`);
          assert.equal(pressed.card.height, row.card.height);
          assert.equal(await page.locator(".composer-context-text").count(), 0, "a press opens no context number");
        } else {
          await ringTap(page, `${agent} ${width}px`);
        }
        await page.getByRole("textbox", { name: "Message", exact: true }).fill("");
        assert.equal((await measure(page)).stop, true);
      });
      // the narrowest phone, beside the mic (which never gives way): the model's name stands whole and the ring beside Send
      if (part.next()) await withCard(browser, 320, { model: LONG_MODEL, mic: true }, async (page) => {
        await draft(page);
        await drawn(page, (await measure(page)).draw as Draw, "320px with the mic");
        await ringTap(page, "320px");
      });
      console.log("PASS a tap opens a phone's context ring over its row and inside the card at 320, 350 and 390px, and a tap outside it only closes it");
      // an agent that lists its models (a Codex Ovis started): the name is then a button, next to the ring. The Flip's
      // cover screen is the shortest of the three
      own = part.next();
      if (own) for (const [width, height] of [[390, 844], [360, 800], [360, 374]] as const) await withCard(browser, width, { agent: "codex", model: "gpt-5.6", models: [{ id: "gpt-5.6", label: "GPT-5.6" }, { id: "gpt-5.6-mini", label: "GPT-5.6 mini" }], height }, async (page) => {
        await draft(page);
        await modelAndRingTaps(page, `${width}x${height}px`);
      });
      if (own) console.log("PASS a phone's model switch and context ring each answer their own tap at 390x844, 360x800 and 360x374px, and their hit areas share no point");
      // Distinct providers can publish the same name. The ID must survive wrapping and filtering.
      if (part.next()) for (const width of [320, 1280]) {
        const models = ["one", "two"].map((provider) => ({ id: `${provider}/org/large`, label: "Large" }));
        models.push(...Array.from({ length: 6 }, (_, n) => ({ id: `other/m${n}`, label: `Model ${n}` })));
        await withCard(browser, width, { agent: "pi", model: "two/org/large", models, status: "idle", pending: false }, async (page) => {
          const menu = page.locator(".composer-model-menu");
          const before = await page.evaluate(() => history.length);
          await page.locator(".composer-model-switch").click();
          await menu.waitFor();
          assert.equal(await page.locator(".composer-model").textContent(), "Large · two");
          assert.deepEqual(await menu.locator(".composer-model-detail").allTextContents(), ["one/org/large", "two/org/large"]);
          assert.equal(await menu.locator(".composer-model-more").evaluate((more) => {
            const list = more.parentElement!;
            return list.scrollWidth <= list.clientWidth && more.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1;
          }), true, `${width}px: the folded list shows IDs and the full Show more row`);
          const star = menu.locator('[data-model-id="one/org/large"]').locator("..").locator(".picker-star");
          await star.click();
          await menu.getByRole("button", { name: "Favorites", exact: true }).click();
          assert.deepEqual(await menu.locator(".composer-model-detail").allTextContents(), ["one/org/large"]);
          await menu.getByRole("button", { name: "other", exact: true }).click();
          assert.equal(await menu.locator("[data-model-id]").count(), 6);
          assert.equal(await page.locator(".composer-model").textContent(), "Large · two", "starring and filtering leave the model alone");
          if (width === 320) assert.equal(await menu.locator("input").evaluate((field) => document.activeElement === field), false,
            "tapping a provider leaves the phone keyboard closed");
          await menu.locator("input").fill("two/ large");
          assert.deepEqual(await menu.locator(".composer-model-detail").allTextContents(), ["two/org/large"]);
          for (const colorScheme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme });
            await menu.locator("input").focus();
            await assertSearchFocusLine(page, menu.locator(".composer-model-search"), menu.locator('[data-model-id="two/org/large"]'), `model picker ${width} ${colorScheme}`);
          }
          await menu.locator(".picker-clear").click();
          assert.equal(await menu.locator("[data-model-id]").count(), 6, "clearing search returns to the selected source");
          await menu.getByRole("button", { name: "Favorites", exact: true }).click();
          await star.click();
          await menu.getByRole("status").waitFor();
          if (width === 320) {
            assert.equal(await page.evaluate(() => history.length), before + 1, "both choice groups share one Back entry");
            await page.goBack();
          } else {
            await page.keyboard.press("Escape");
          }
          await menu.waitFor({ state: "detached" });
          await page.locator(".composer-model-switch").waitFor();
        });
      }
      // Launch lists also have a default row and a manual-entry button around the folded models.
      if (part.next()) for (const width of [390, 1280]) {
        const launchModels = Array.from({ length: 12 }, (_, index) => ({ id: `model-${index}`, label: `Model ${index}` }));
        await withCard(browser, width, { agent: "codex", model: "gpt-6", launchModels }, async (page) => {
          await page.goto(`${url}&new=workspace&agent=codex`);
          await page.locator("button#new-session-model").click();
          const more = page.locator(".composer-model-menu .composer-model-more");
          await more.waitFor();
          assert.equal(await more.evaluate((row) => {
            const list = row.closest(".composer-model-rows")!.getBoundingClientRect();
            const custom = row.closest(".composer-model-menu")!.querySelector(".picker-custom")!.getBoundingClientRect();
            return row.getBoundingClientRect().bottom <= list.bottom + 1 && list.bottom <= custom.top + 1;
          }), true, `${width}px: Show more is fully visible above Other model without scrolling`);
          await more.click();
          await page.locator('[data-model-id="model-11"]').waitFor({ state: "attached" });
        });
      }
      own = part.next();
      if (own) for (const agent of ["pi", "omo"] as const) await withCard(browser, 390, { agent, model: LONG_MODEL, mic: true }, async (page) => {
        await draft(page);
        const row = await measure(page);
        await drawn(page, row.draw as Draw, `${agent}, a long model identifier`);
        assert.ok(row.send && !row.queue && !row.sendOptions);
      });
      if (own) console.log("PASS agents at 350, 390, 800 and 1440px use one Stop/Send control with no Queue or dropdown");

      if (part.next()) for (const width of [320, 330, 350, 390]) await withCard(browser, width, { agent: "codex", model: LONG_MODEL, mic: true }, async (page) => {
        await draft(page);
        await upload(page);
        const row = await measure(page);
        await drawn(page, row.draw as Draw, `${width}px, a pending upload`);
        assert.ok(row.send && !row.queue && !row.sendOptions && row.hint && !row.hint.clipped, JSON.stringify(row));
        // the sentence puts the status on a line of its own: the chip, on the controls' line, takes no room from the name
        // there and gives nothing; at 320px the long id wraps in the pill, which grows with it
        assert.equal(await page.locator(".composer-surface").getAttribute("data-step-out"), null, `${width}px, a pending upload: the chip off the status row gives nothing`);
        if (width === 320) assert.equal(row.draw, "wrap", `${width}px, a pending upload: the long id wraps: ${JSON.stringify(row)}`);
        assert.equal(await page.getByRole("button", { name: "Send message", exact: true }).isDisabled(), true, "an upload cannot enqueue an incomplete mention");
        assert.equal(await page.locator(".pending-message-bubble").count(), 0);
      });

      own = part.next();
      if (own) for (const agent of ["claude", "codex"] as const) for (const width of [350, 390, 1440]) await withCard(browser, width, { agent, model: "gpt-5.6" }, async (page) => {
        const box = page.getByRole("textbox", { name: "Message", exact: true });
        await box.fill("check the first pending change");
        await page.getByRole("button", { name: "Send message", exact: true }).click();
        const strip = page.locator(".pending-messages");
        await strip.waitFor();
        assert.equal(await box.inputValue(), "", "an accepted pending request clears its acknowledged draft");
        assert.equal(await page.locator(".pending-message-bubble").first().textContent(), "check the first pending change");
        const before = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.ok(!JSON.stringify(before).includes("check the first pending change"), "pending text has not been typed");
        await box.fill("discard this second pending change");
        await page.getByRole("button", { name: "Send message", exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll(".pending-message-bubble").length === 2);
        const geometry = await strip.evaluate((node) => {
          const edge = node.getBoundingClientRect();
          return { width: edge.width, height: edge.height, fits: edge.left >= 0 && edge.right <= innerWidth,
            actionsFit: !matchMedia("(pointer: coarse)").matches || [...node.querySelectorAll(".pending-message-action")].every((item) => { const r = item.getBoundingClientRect(), size = parseFloat(getComputedStyle(item).getPropertyValue("--touch-target")); return r.width >= size && r.height >= size; }),
            bubblesFit: [...node.querySelectorAll(".pending-message-bubble")].every((item) => { const r = item.getBoundingClientRect(); return r.left >= edge.left && r.right <= edge.right + 0.5; }) };
        });
        assert.ok(geometry.fits && geometry.bubblesFit && geometry.actionsFit && geometry.height <= 844 * 0.2 + 0.5, JSON.stringify(geometry));
        const bubbles = page.locator(".pending-message-bubble");
        assert.equal(await bubbles.first().evaluate((node) => node.tagName), "DIV", "pending text is selectable, without a click action");
        await bubbles.first().click();
        assert.equal(await bubbles.count(), 2, "clicking message text does not send it");
        const untouched = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.ok(!JSON.stringify(untouched).includes("check the first pending change"));
        await strip.getByRole("button", { name: "Send now: check the first pending change", exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll(".pending-message-bubble").length === 1);
        const after = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.equal(JSON.stringify(after).split("check the first pending change").length - 1, 1, "Send now delivers this ID once");
        await strip.getByRole("button", { name: "Discard", exact: true }).click();
        await strip.waitFor({ state: "hidden" });
        const discarded = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.ok(!JSON.stringify(discarded).includes("discard this second pending change"));
      });
      if (own) console.log("PASS selectable pending bubbles fit phones; explicit Send now and Discard act on IDs");

      // With automatic sending turned off, a follow-up sent while the agent works is held by the PC at once, at its
      // sender's request: a reconnect leaves it held and sends nothing, and only Send now delivers it.
      own = part.next();
      if (own) await withCard(browser, 390, { agent: "codex", model: "gpt-5.6", autoSend: false }, async (page) => {
        const text = "held at once follow-up";
        await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
        await page.getByRole("button", { name: "Send message", exact: true }).click();
        await page.locator('.pending-message[data-state="held"]').waitFor();
        await page.evaluate(() => (window as unknown as { fitSocket: { close: () => void } }).fitSocket.close());
        await page.waitForFunction(() => (window as unknown as { fitSocket?: { readyState: number } }).fitSocket?.readyState === 1);
        await page.waitForFunction(() => !(document.querySelector(".pending-message-send") as HTMLButtonElement | null)?.disabled);
        assert.equal(await page.locator(".pending-message").getAttribute("data-state"), "held", "a reconnect leaves a held follow-up held");
        const notSent = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.ok(!JSON.stringify(notSent).includes(text), "a held follow-up is not sent by the reconnect");
        // A hold its sender asked for needs no receipt: with the page off for longer than the bridge keeps one (the same
        // ten minutes after which the queued copy below is uncertain), it is still held, and still goes only on Send now.
        await page.evaluate(() => { const fit = window as unknown as { fitSocket: { close: () => void }; fitOffline?: boolean }; fit.fitOffline = true; fit.fitSocket.close(); });
        await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 10 * 60 * 1000 + 1000);
        await page.evaluate(() => { (window as unknown as { fitOffline?: boolean }).fitOffline = false; });
        await page.waitForFunction(() => (window as unknown as { fitSocket?: { readyState: number } }).fitSocket?.readyState === 1);
        await page.waitForFunction(() => !(document.querySelector(".pending-message-send") as HTMLButtonElement | null)?.disabled);
        assert.equal(await page.locator(".pending-message").getAttribute("data-state"), "held", "past the receipt's ten minutes a hold its sender asked for is still held");
        const stillNotSent = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.ok(!JSON.stringify(stillNotSent).includes(text), "nor is it sent by that reconnect");
        await page.getByRole("button", { name: `Send now: ${text}`, exact: true }).click();
        await page.locator(".pending-message-bubble").waitFor({ state: "hidden" });
        const sent = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.equal(JSON.stringify(sent).split(text).length - 1, 1, "Send now delivers it once");
      });
      // With automatic sending on, a follow-up is queued. One the bridge holds untyped as its connection closes comes
      // back held on the bridge's receipt, sent only by an explicit Send now on the new connection. Past the receipt's
      // ten minutes it proves nothing: the copy is uncertain and never offers an automatic or explicit retry.
      if (own) for (const held of [false, true]) await withCard(browser, 390, { agent: "codex", model: "gpt-5.6", autoSend: true }, async (page) => {
        const text = held ? "confirmed held follow-up" : "follow-up past its receipt";
        await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
        await page.getByRole("button", { name: "Send message", exact: true }).click();
        await page.locator(".pending-message-bubble").waitFor();
        await page.evaluate(({ held, paneId }) => {
          const fit = window as unknown as { fitSocket: { holdPending: (pane: string) => void; close: () => void }; fitOffline?: boolean };
          if (held) fit.fitSocket.holdPending(paneId);
          // the page stays off while its clock passes the receipt's ten minutes
          else fit.fitOffline = true;
          fit.fitSocket.close();
        }, { held, paneId: panes.api });
        if (!held) {
          await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 10 * 60 * 1000 + 1000);
          await page.evaluate(() => { (window as unknown as { fitOffline?: boolean }).fitOffline = false; });
        }
        await page.waitForFunction(() => (window as unknown as { fitSocket?: { readyState: number } }).fitSocket?.readyState === 1);
        const bubble = page.locator(".pending-message-bubble");
        await page.waitForFunction((state) => document.querySelector(".pending-message")?.getAttribute("data-state") === state, held ? "held" : "uncertain");
        const notSent = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
        assert.ok(!JSON.stringify(notSent).includes(text), "reconnection never sends a stored copy");
        if (held) {
          await page.waitForFunction(() => !(document.querySelector(".pending-message-send") as HTMLButtonElement).disabled);
          await page.getByRole("button", { name: `Send now: ${text}`, exact: true }).click();
          await bubble.waitFor({ state: "hidden" });
          const sent = await page.evaluate(async (paneId) => await (await fetch(`/api/pane/conversation?pane_id=${encodeURIComponent(paneId)}`)).json(), panes.api);
          assert.equal(JSON.stringify(sent).split(text).length - 1, 1);
        } else {
          assert.equal(await page.locator(".pending-message-send").count(), 0, "uncertain text has no Send now action");
          assert.equal(await page.locator(".pending-message-action").evaluateAll((items) => items.every((item) => {
            const r = item.getBoundingClientRect(), size = parseFloat(getComputedStyle(item).getPropertyValue("--touch-target"));
            return r.width >= size && r.height >= size;
          })), true, "Copy and Discard keep the full touch target");
          await page.getByRole("button", { name: "Discard saved copy", exact: true }).click();
          await bubble.waitFor({ state: "hidden" });
        }
      });
      if (own) await withCard(browser, 800, { agent: "codex", pending: false, model: "gpt-5.6" }, async (page) => {
        await draft(page);
        await page.getByRole("button", { name: "Send message", exact: true }).click();
        await page.locator(".composer-note").waitFor();
        assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "hold this");
        assert.equal(await page.locator(".pending-message-bubble").count(), 0);
        assert.match(await page.locator(".composer-note").textContent() ?? "", /Update this PC/);
        const [noteBox, surfaceBox] = await Promise.all([page.locator(".composer-note").boundingBox(), page.locator(".composer-surface").boundingBox()]);
        assert.ok(noteBox && surfaceBox && noteBox.y + noteBox.height <= surfaceBox.y + 1, "the note is above the message box");
        assert.ok(noteBox && surfaceBox && Math.abs(noteBox.width - surfaceBox.width) <= 1 && Math.abs(noteBox.x - surfaceBox.x) <= 1, "and as wide as it");
      });
      if (own) console.log("PASS connection loss suspends pending items, confirmed holds need Send now, and old bridges keep the draft");

      own = part.next();
      if (own) for (const weeklyOnly of [false, true]) await withCard(browser, 1440, { agent: "codex", model: "gpt-5.6", showUsage: true, weeklyOnly }, async (page) => {
        const usage = page.locator(".composer-status .composer-usage");
        await usage.waitFor();
        assert.equal(await usage.evaluate((node) => node.tagName === "SPAN" && !node.hasAttribute("tabindex")), true, "desktop quota is a read-only glance");
        assert.equal(await usage.locator('span[aria-hidden="true"]').textContent(), weeklyOnly ? "Weekly 84%" : "5h 22%", "the session precedes the tighter week; no session falls back to the week");
        assert.equal(await usage.evaluate((node) => node.classList.contains("is-high")), weeklyOnly);
        assert.match(await usage.getAttribute("title") ?? "", /sam@work\.example/);
      });
      if (own) await withCard(browser, 390, { agent: "codex", model: "gpt-5.6", showUsage: true }, async (page) => {
        assert.equal(await page.locator(".composer-status .composer-usage").count(), 0, "mobile omits the desktop quota even when sidebar limits are enabled");
        assert.equal(await page.locator(".composer-context").evaluate((node) => node.tagName === "BUTTON" && node.getAttribute("aria-expanded") === "false"), true);
      });
      if (own) for (const [agent, provider, text, account] of [["pi", "openai-codex", "5h 22%", /sam@work\.example/], ["omo", "anthropic-subscription", "5h 38%", /Claude · sam@example\.com/]] as const) {
        await withCard(browser, 1440, { agent, model: "gpt-5.6", provider, showUsage: true }, async (page) => {
          const usage = page.locator(".composer-status .composer-usage");
          await usage.waitFor();
          assert.equal(await usage.locator('span[aria-hidden="true"]').textContent(), text);
          assert.match(await usage.getAttribute("title") ?? "", account);
        });
      }
      // a plain `anthropic` is recorded the same for a Claude sign-in and an API key
      if (own) for (const provider of [undefined, "zai", "anthropic"]) await withCard(browser, 1440, { agent: "pi", model: "gpt-5.6", ...(provider ? { provider } : {}), showUsage: true }, async (page) => {
        await page.locator(".composer-status").waitFor();
        assert.equal(await page.locator(".composer-status .composer-usage").count(), 0, "no plan without a provider that names one");
      });
      if (own) console.log("PASS desktop quota is read-only and session-first with weekly fallback; mobile keeps only the context ring; a pi pane follows its provider's plan");
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop(true);
  }
} finally {
  rmSync(app, { recursive: true, force: true });
}
